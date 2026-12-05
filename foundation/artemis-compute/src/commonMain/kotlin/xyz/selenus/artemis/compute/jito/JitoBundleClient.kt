/*
 * Copyright (c) 2024-2026 Selenus Technologies. All rights reserved.
 * Licensed under the Apache License, Version 2.0.
 */
package xyz.selenus.artemis.compute.jito

import com.selenus.artemis.rpc.HttpTransport
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.currentTimeMillis
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.vtx.WireTransaction
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlin.random.Random
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds

/**
 * Client for the Jito block engine's JSON-RPC API: bundles, bundle status
 * and the low-latency `sendTransaction` path.
 *
 * A bundle is up to five signed transactions that land in order, in the
 * same slot, all or none. The block engine only considers bundles that pay
 * a tip to one of its tip accounts, and drops the rest without an error, so
 * [sendBundle] checks for a tip before anything is sent (see
 * [JitoConfig.requireTip]). Build the tip with [JitoTips.instruction] and
 * put it in the transaction that carries the bundle's main work, so a
 * bundle that is broken up cannot cost the tip alone.
 *
 * ```kotlin
 * val jito = JitoBundleClient(OkHttpTransport())
 * val bundleId = jito.sendBundle(listOf(swapTx, settleTx))
 * val final = jito.awaitBundle(bundleId)   // LANDED, FAILED, or the last status seen
 * ```
 *
 * [landBundle] goes further: it rebuilds and resends with a higher tip until
 * the bundle lands, and only rebuilds once the previous attempt can no
 * longer land, so a retry never executes the same work twice.
 *
 * The default limit on the public block engine is one request per second
 * per IP and region; a rate-limited call throws [JitoException] with
 * [JitoException.isRateLimited] set.
 */
class JitoBundleClient(
    private val transport: HttpTransport,
    val config: JitoConfig = JitoConfig.MAINNET,
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default
) {

    private val tipAccountLock = Mutex()
    private var tipAccounts: List<Pubkey>? = config.tipAccounts

    /** Collects signed transactions into a [Bundle]. */
    fun createBundle(block: BundleBuilder.() -> Unit): Bundle = BundleBuilder().apply(block).build()

    // ── Sending ─────────────────────────────────────────────────────────────

    /** Send signed transactions as one bundle. Returns the bundle id the block engine assigns. */
    suspend fun sendBundle(transactions: List<ByteArray>): String = sendBundle(Bundle.of(transactions))

    /**
     * Send [bundle]. Returns the bundle id the block engine assigns.
     * Acceptance means the block engine took the bundle, not that it landed:
     * follow it with [awaitBundle] or [trackBundle].
     *
     * @throws IllegalArgumentException when [JitoConfig.requireTip] is set and
     *   the bundle pays less than [JitoConfig.minimumTip] to a tip account.
     * @throws JitoException when the block engine refuses the bundle or cannot be reached.
     */
    suspend fun sendBundle(bundle: Bundle): String {
        if (config.requireTip) {
            val tip = bundle.tipLamports(tipAccounts())
            require(tip >= config.minimumTip) {
                if (tip == 0L) {
                    "The bundle pays no tip to a Jito tip account, so the block engine would drop it. " +
                        "Add JitoTips.instruction(...) to the transaction that carries the bundle's main work, " +
                        "or set requireTip = false if the tip is paid through a program call."
                } else {
                    "The bundle tips $tip lamports; the block engine requires at least ${config.minimumTip}"
                }
            }
        }
        val params = buildJsonArray {
            add(JsonArray(bundle.transactions.map { JsonPrimitive(PlatformBase64.encode(it)) }))
            add(buildJsonObject { put("encoding", "base64") })
        }
        return call(BUNDLES_PATH, "sendBundle", params).result.jsonPrimitive.content
    }

    /**
     * [sendBundle] that reports the outcome instead of throwing.
     */
    suspend fun submitBundle(bundle: Bundle): BundleSubmissionResult = try {
        BundleSubmissionResult.Accepted(sendBundle(bundle), bundle.tipLamports(tipAccounts()))
    } catch (e: IllegalArgumentException) {
        BundleSubmissionResult.Rejected(e.message ?: "Invalid bundle", code = null)
    } catch (e: JitoException) {
        if (e.code != null) BundleSubmissionResult.Rejected(e.message ?: "Rejected", e.code)
        else BundleSubmissionResult.Failed(e.message ?: "Request failed", e.httpStatus)
    }

    /**
     * Send one signed transaction through the block engine. With [bundleOnly]
     * it is sent as a single-transaction bundle, with revert protection, and
     * the bundle id is returned as well. The block engine skips preflight on
     * this path. Returns the transaction signature.
     */
    suspend fun sendTransaction(signedTransaction: ByteArray, bundleOnly: Boolean = false): JitoSendResult {
        val params = buildJsonArray {
            add(JsonPrimitive(PlatformBase64.encode(signedTransaction)))
            add(buildJsonObject { put("encoding", "base64") })
        }
        val path = if (bundleOnly) "$TRANSACTIONS_PATH?bundleOnly=true" else TRANSACTIONS_PATH
        val response = call(path, "sendTransaction", params)
        return JitoSendResult(
            signature = response.result.jsonPrimitive.content,
            bundleId = response.headers.entries.firstOrNull { it.key.equals("x-bundle-id", ignoreCase = true) }?.value
        )
    }

    // ── Tip accounts ────────────────────────────────────────────────────────

    /**
     * The block engine's tip accounts. Fetched once and kept, unless the
     * config already lists them; pass [refresh] to fetch again.
     */
    suspend fun getTipAccounts(refresh: Boolean = false): List<Pubkey> {
        if (!refresh) tipAccountLock.withLock { tipAccounts }?.let { return it }
        val fetched = call(BUNDLES_PATH, "getTipAccounts", JsonArray(emptyList()))
            .result.jsonArray.map { Pubkey.fromBase58(it.jsonPrimitive.content) }
        check(fetched.isNotEmpty()) { "The block engine returned no tip accounts" }
        tipAccountLock.withLock { tipAccounts = fetched }
        return fetched
    }

    /** One tip account picked at random, which spreads write locks across them. */
    suspend fun randomTipAccount(random: Random = Random.Default): Pubkey = getTipAccounts().random(random)

    private suspend fun tipAccounts(): List<Pubkey> = getTipAccounts()

    // ── Status ──────────────────────────────────────────────────────────────

    /**
     * Status of bundles sent in the last five minutes, at most five ids per
     * call. A bundle the block engine does not know, or that is older than
     * that, is [BundleStatus.INVALID].
     */
    suspend fun getInflightBundleStatuses(bundleIds: List<String>): List<InflightBundleStatus> {
        require(bundleIds.size in 1..MAX_STATUS_IDS) { "Between 1 and $MAX_STATUS_IDS bundle ids per call" }
        val result = call(BUNDLES_PATH, "getInflightBundleStatuses", idParams(bundleIds)).result
        return result.jsonObject["value"]?.jsonArray.orEmpty().filterIsInstance<JsonObject>().map { entry ->
            InflightBundleStatus(
                bundleId = entry.string("bundle_id") ?: "",
                status = when (entry.string("status")) {
                    "Pending" -> BundleStatus.PENDING
                    "Landed" -> BundleStatus.LANDED
                    "Failed" -> BundleStatus.FAILED
                    else -> BundleStatus.INVALID
                },
                landedSlot = entry["landed_slot"]?.jsonPrimitive?.longOrNull
            )
        }
    }

    /**
     * On-chain record of landed bundles, at most five ids per call, in the
     * order asked. Null for a bundle that has not landed or is not known.
     */
    suspend fun getBundleStatuses(bundleIds: List<String>): List<LandedBundle?> {
        require(bundleIds.size in 1..MAX_STATUS_IDS) { "Between 1 and $MAX_STATUS_IDS bundle ids per call" }
        val result = call(BUNDLES_PATH, "getBundleStatuses", idParams(bundleIds)).result
        if (result is JsonNull) return bundleIds.map { null }
        val byId = result.jsonObject["value"]?.jsonArray.orEmpty().filterIsInstance<JsonObject>().associate { entry ->
            val id = entry.string("bundle_id") ?: ""
            id to LandedBundle(
                bundleId = id,
                transactions = entry["transactions"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content },
                slot = entry["slot"]?.jsonPrimitive?.longOrNull,
                confirmationStatus = entry.string("confirmation_status") ?: entry.string("confirmationStatus"),
                err = entry["err"]?.takeUnless { it is JsonNull || it.isOkMarker() }
            )
        }
        return bundleIds.map { byId[it] }
    }

    /**
     * Status changes of [bundleId] as the block engine reports them, until it
     * lands or fails or [JitoConfig.statusTimeout] passes. Polls every
     * [JitoConfig.pollingInterval]; keep that at a second or more on the
     * public rate limit. A rate-limited poll is skipped, not fatal.
     */
    fun trackBundle(bundleId: String): Flow<BundleStatusUpdate> = flow {
        val deadline = currentTimeMillis() + config.statusTimeout.inWholeMilliseconds
        var last: BundleStatus? = null
        while (true) {
            val status = try {
                getInflightBundleStatuses(listOf(bundleId)).firstOrNull()
            } catch (e: JitoException) {
                if (!e.isRateLimited) throw e
                null
            }
            if (status != null && status.status != last) {
                emit(BundleStatusUpdate(bundleId, status.status, status.landedSlot, currentTimeMillis()))
                last = status.status
                if (status.status.isFinal) return@flow
            }
            if (currentTimeMillis() >= deadline) return@flow
            delay(config.pollingInterval)
        }
    }

    /**
     * Wait for [bundleId] to land or fail. Returns the last status seen,
     * which is [BundleStatus.PENDING] or [BundleStatus.INVALID] when
     * [JitoConfig.statusTimeout] passed first.
     */
    suspend fun awaitBundle(bundleId: String): BundleStatusUpdate {
        var last = BundleStatusUpdate(bundleId, BundleStatus.INVALID, null, currentTimeMillis())
        trackBundle(bundleId).collect { last = it }
        return last
    }

    // ── Landing with retries ────────────────────────────────────────────────

    /**
     * Send a bundle and see it land, raising the tip on each new attempt.
     *
     * [build] makes the signed transactions for a given tip; it is called
     * again for each attempt and should fetch a fresh blockhash. A new
     * attempt is only built once the previous one cannot land any more: the
     * block engine reported it failed, or its blockhash has expired (checked
     * through [rpc]) and none of its transactions is on chain. A bundle that
     * uses a durable nonce has no such expiry, so when one of those times out
     * the result is [BundleLandingResult.Unresolved] rather than a retry.
     */
    suspend fun landBundle(
        rpc: RpcApi,
        initialTipLamports: Long,
        retry: BundleRetryConfig = BundleRetryConfig.DEFAULT,
        build: suspend (tipLamports: Long) -> List<ByteArray>
    ): BundleLandingResult {
        require(initialTipLamports >= config.minimumTip || !config.requireTip) {
            "The tip has to be at least ${config.minimumTip} lamports"
        }
        val attempts = ArrayList<BundleAttempt>()
        var tip = initialTipLamports
        for (attempt in 1..retry.maxAttempts) {
            val bundle = Bundle.of(build(tip))
            val bundleId = try {
                sendBundle(bundle)
            } catch (e: JitoException) {
                attempts.add(BundleAttempt(null, tip, null, e.message))
                if (!e.isRateLimited) return BundleLandingResult.NotLanded(attempts, e.message ?: "Rejected")
                delay(retry.rateLimitDelay)
                continue
            }
            val final = awaitBundle(bundleId)
            attempts.add(BundleAttempt(bundleId, tip, final.status, null))
            when (final.status) {
                BundleStatus.LANDED -> return BundleLandingResult.Landed(bundleId, final.landedSlot, tip, attempts)
                BundleStatus.FAILED -> Unit
                else -> when (val settled = settle(rpc, bundle, retry)) {
                    is Settled.Expired -> Unit
                    is Settled.OnChain -> return if (settled.all) {
                        BundleLandingResult.Landed(bundleId, settled.slot, tip, attempts)
                    } else {
                        BundleLandingResult.Unresolved(
                            bundleId, attempts,
                            "Some of the bundle's transactions are on chain without the rest"
                        )
                    }
                    is Settled.Unknown -> return BundleLandingResult.Unresolved(bundleId, attempts, settled.reason)
                }
            }
            tip = maxOf(tip + 1, (tip * retry.tipEscalationFactor).toLong()).coerceAtMost(retry.maxTip)
        }
        return BundleLandingResult.NotLanded(attempts, "Not landed after ${retry.maxAttempts} attempts")
    }

    private sealed class Settled {
        object Expired : Settled()
        data class OnChain(val all: Boolean, val slot: Long?) : Settled()
        data class Unknown(val reason: String) : Settled()
    }

    /** Waits until [bundle] can no longer land, then says whether any of it did. */
    private suspend fun settle(rpc: RpcApi, bundle: Bundle, retry: BundleRetryConfig): Settled {
        if (bundle.decoded.any { it.usesDurableNonce() }) {
            return Settled.Unknown("The bundle uses a durable nonce, so it may still land; not retrying")
        }
        val deadline = currentTimeMillis() + retry.expiryTimeout.inWholeMilliseconds
        for (blockhash in bundle.decoded.map { it.recentBlockhash }.distinct()) {
            while (rpc.isBlockhashValid(blockhash)) {
                if (currentTimeMillis() >= deadline) {
                    return Settled.Unknown("Blockhash $blockhash is still valid after ${retry.expiryTimeout}")
                }
                delay(retry.expiryPollInterval)
            }
        }
        val statuses = rpc.getSignatureStatusesTyped(bundle.signatures)
        val landed = statuses.filterNotNull()
        return when {
            landed.isEmpty() -> Settled.Expired
            else -> Settled.OnChain(all = landed.size == statuses.size, slot = landed.maxOf { it.slot })
        }
    }

    // ── Transport ───────────────────────────────────────────────────────────

    private class Response(val result: JsonElement, val headers: Map<String, String>)

    private suspend fun call(path: String, method: String, params: JsonElement): Response {
        val body = buildJsonObject {
            put("jsonrpc", "2.0")
            put("id", 1)
            put("method", method)
            put("params", params)
        }.toString()
        val headers = buildMap {
            put("Content-Type", "application/json")
            config.uuid?.let { put("x-jito-auth", it) }
        }
        val url = config.blockEngineUrl.trimEnd('/') + path
        val response = try {
            withContext(dispatcher) { transport.postJson(url, body, headers) }
        } catch (e: Exception) {
            throw JitoException("$method: ${e.message ?: e::class.simpleName}", cause = e)
        }
        if (response.code == 429) {
            throw JitoException("$method: rate limited by the block engine", httpStatus = 429)
        }
        val json = try {
            Json.parseToJsonElement(response.body).jsonObject
        } catch (e: Exception) {
            throw JitoException("$method: HTTP ${response.code}, not a JSON-RPC response", httpStatus = response.code, cause = e)
        }
        (json["error"] as? JsonObject)?.let { error ->
            throw JitoException(
                "$method: ${error.string("message") ?: error.toString()}",
                code = error["code"]?.jsonPrimitive?.int,
                httpStatus = response.code
            )
        }
        if (response.code !in 200..299) throw JitoException("$method: HTTP ${response.code}", httpStatus = response.code)
        return Response(json["result"] ?: JsonNull, response.headers)
    }

    private fun idParams(ids: List<String>) = buildJsonArray { add(JsonArray(ids.map(::JsonPrimitive))) }

    companion object {
        /** Bundles sent at once; the block engine's limit. */
        const val MAX_BUNDLE_TRANSACTIONS: Int = 5

        /** Bundle ids per status request. */
        const val MAX_STATUS_IDS: Int = 5

        private const val BUNDLES_PATH = "/api/v1/bundles"
        private const val TRANSACTIONS_PATH = "/api/v1/transactions"

        fun create(transport: HttpTransport, config: JitoConfig = JitoConfig.MAINNET): JitoBundleClient =
            JitoBundleClient(transport, config)
    }
}

private fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull

/** `{"Ok": null}` is how the block engine says a landed bundle had no error. */
private fun JsonElement.isOkMarker(): Boolean =
    this is JsonObject && keys == setOf("Ok") && this["Ok"] is JsonNull

private fun WireTransaction.usesDurableNonce(): Boolean {
    val first = instructions.firstOrNull() ?: return false
    if (staticAccountKeys.getOrNull(first.programIdIndex) != JitoTips.SYSTEM_PROGRAM) return false
    val data = first.data
    return data.size >= 4 && data[0].toInt() == 4 && data[1].toInt() == 0 && data[2].toInt() == 0 && data[3].toInt() == 0
}

/**
 * Collects signed transactions for [JitoBundleClient.createBundle].
 */
class BundleBuilder {
    private val transactions = mutableListOf<ByteArray>()

    /** Add a signed, serialized transaction. */
    fun transaction(signedTransaction: ByteArray) {
        transactions.add(signedTransaction)
    }

    /** Add a signed transaction. */
    fun transaction(signedTransaction: WireTransaction) {
        transactions.add(signedTransaction.serialize())
    }

    /** Add several signed, serialized transactions in order. */
    fun transactions(vararg signedTransactions: ByteArray) {
        transactions.addAll(signedTransactions)
    }

    internal fun build(): Bundle = Bundle.of(transactions)
}

/**
 * Up to [JitoBundleClient.MAX_BUNDLE_TRANSACTIONS] signed transactions that
 * land in order, in one slot, all or none. Every transaction is decoded and
 * has to carry all its signatures.
 */
class Bundle private constructor(
    val transactions: List<ByteArray>,
    internal val decoded: List<WireTransaction>
) {
    /** First signature of each transaction, base58, in bundle order. */
    val signatures: List<String> get() = decoded.map { requireNotNull(it.signature) }

    /** Lamports the bundle pays to [tipAccounts] in top-level transfers. */
    fun tipLamports(tipAccounts: Collection<Pubkey> = JitoTips.MAINNET_ACCOUNTS): Long =
        decoded.sumOf { JitoTips.paidIn(it, tipAccounts) }

    companion object {
        fun of(transactions: List<ByteArray>): Bundle {
            require(transactions.isNotEmpty()) { "A bundle needs at least one transaction" }
            require(transactions.size <= JitoBundleClient.MAX_BUNDLE_TRANSACTIONS) {
                "A bundle holds at most ${JitoBundleClient.MAX_BUNDLE_TRANSACTIONS} transactions, not ${transactions.size}"
            }
            val decoded = transactions.mapIndexed { i, bytes ->
                val tx = try {
                    WireTransaction.decode(bytes)
                } catch (e: RuntimeException) {
                    throw IllegalArgumentException("Transaction $i of the bundle is not a valid transaction: ${e.message}", e)
                }
                require(tx.isFullySigned) {
                    "Transaction $i of the bundle is missing signatures from ${tx.missingSigners().joinToString()}"
                }
                tx
            }
            return Bundle(transactions.toList(), decoded)
        }
    }
}

/**
 * Jito tip accounts and the transfer that pays them.
 */
object JitoTips {
    internal val SYSTEM_PROGRAM = Pubkey(ByteArray(32))

    /** Lowest tip the block engine accepts, in lamports. */
    const val MINIMUM_TIP_LAMPORTS: Long = 1_000L

    /** Mainnet tip accounts, as `getTipAccounts` lists them. */
    val MAINNET_ACCOUNTS: List<Pubkey> = listOf(
        "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
        "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe",
        "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY",
        "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49",
        "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh",
        "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt",
        "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL",
        "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT"
    ).map(Pubkey::fromBase58)

    /**
     * A System Program transfer of [lamports] from [from] to [tipAccount].
     * Reference the tip account directly, not through a lookup table: the
     * block engine does not count tips to accounts loaded from a table.
     */
    fun instruction(
        from: Pubkey,
        lamports: Long,
        tipAccount: Pubkey = MAINNET_ACCOUNTS.random()
    ): Instruction {
        require(lamports > 0) { "A tip has to be positive" }
        val data = ByteArray(12)
        data[0] = 2
        for (i in 0 until 8) data[4 + i] = ((lamports ushr (8 * i)) and 0xFF).toByte()
        return Instruction(
            SYSTEM_PROGRAM,
            listOf(AccountMeta.signerAndWritable(from), AccountMeta.writable(tipAccount)),
            data
        )
    }

    /**
     * Lamports [transaction] pays to [tipAccounts] in top-level System
     * Program transfers whose destination is a static account key. Tips paid
     * from inside another program are not visible here.
     */
    fun paidIn(transaction: WireTransaction, tipAccounts: Collection<Pubkey> = MAINNET_ACCOUNTS): Long {
        val keys = transaction.staticAccountKeys
        var total = 0L
        for (ix in transaction.instructions) {
            if (keys.getOrNull(ix.programIdIndex) != SYSTEM_PROGRAM) continue
            val data = ix.data
            if (data.size != 12 || data[0].toInt() != 2 || data[1].toInt() != 0 || data[2].toInt() != 0 || data[3].toInt() != 0) continue
            val destination = ix.accountIndexes.getOrNull(1)?.let { keys.getOrNull(it.toInt() and 0xFF) } ?: continue
            if (destination !in tipAccounts) continue
            var lamports = 0L
            for (i in 0 until 8) lamports = lamports or ((data[4 + i].toLong() and 0xFF) shl (8 * i))
            total += lamports
        }
        return total
    }
}

/** Where a bundle stands, as the block engine reports it. */
enum class BundleStatus {
    /** The block engine has it; it has neither landed nor failed. */
    PENDING,

    /** Landed on chain. */
    LANDED,

    /** Every region that received it marked it failed; it was not forwarded. */
    FAILED,

    /** Not known to the block engine, or sent more than five minutes ago. */
    INVALID;

    val isFinal: Boolean get() = this == LANDED || this == FAILED
}

/** One bundle in a `getInflightBundleStatuses` reply. */
data class InflightBundleStatus(val bundleId: String, val status: BundleStatus, val landedSlot: Long?)

/** One landed bundle in a `getBundleStatuses` reply. [err] is null when it succeeded. */
data class LandedBundle(
    val bundleId: String,
    val transactions: List<String>,
    val slot: Long?,
    val confirmationStatus: String?,
    val err: JsonElement?
)

/** A status change seen by [JitoBundleClient.trackBundle]. */
data class BundleStatusUpdate(
    val bundleId: String,
    val status: BundleStatus,
    val landedSlot: Long?,
    val timestamp: Long
)

/** Result of [JitoBundleClient.sendTransaction]. [bundleId] is set for a bundle-only send. */
data class JitoSendResult(val signature: String, val bundleId: String?)

/** Outcome of [JitoBundleClient.submitBundle]. */
sealed class BundleSubmissionResult {
    /** The block engine took the bundle. It has not necessarily landed. */
    data class Accepted(val bundleId: String, val tipLamports: Long) : BundleSubmissionResult()

    /** Refused by the block engine ([code] is its JSON-RPC error code) or by the local checks ([code] null). */
    data class Rejected(val reason: String, val code: Int?) : BundleSubmissionResult()

    /** The request did not complete; [httpStatus] is 429 when rate limited. */
    data class Failed(val error: String, val httpStatus: Int?) : BundleSubmissionResult()
}

/** One try in [JitoBundleClient.landBundle]. [bundleId] is null when the send itself failed. */
data class BundleAttempt(
    val bundleId: String?,
    val tipLamports: Long,
    val status: BundleStatus?,
    val error: String?
)

/** Outcome of [JitoBundleClient.landBundle]. */
sealed class BundleLandingResult {
    abstract val attempts: List<BundleAttempt>

    data class Landed(
        val bundleId: String,
        val slot: Long?,
        val tipLamports: Long,
        override val attempts: List<BundleAttempt>
    ) : BundleLandingResult()

    /** No attempt landed, and none of them can land any more. */
    data class NotLanded(override val attempts: List<BundleAttempt>, val reason: String) : BundleLandingResult()

    /**
     * Stopped without knowing whether [bundleId] will land, or with only part
     * of it on chain. Check its signatures before doing the work again.
     */
    data class Unresolved(
        val bundleId: String,
        override val attempts: List<BundleAttempt>,
        val reason: String
    ) : BundleLandingResult()
}

/** A block engine call failed. [code] is the JSON-RPC error code when the block engine answered with one. */
class JitoException(
    message: String,
    val code: Int? = null,
    val httpStatus: Int? = null,
    cause: Throwable? = null
) : RuntimeException(message, cause) {
    val isRateLimited: Boolean get() = httpStatus == 429
}

/**
 * Block engine settings.
 *
 * @property uuid Optional key for a raised rate limit, sent as `x-jito-auth`.
 * @property tipAccounts Known tip accounts; null to fetch them with `getTipAccounts`.
 * @property requireTip Refuse to send a bundle that pays less than [minimumTip]
 *   in top-level transfers. Turn off when the tip is paid from inside a program.
 */
data class JitoConfig(
    val blockEngineUrl: String,
    val minimumTip: Long = JitoTips.MINIMUM_TIP_LAMPORTS,
    val statusTimeout: Duration = 60.seconds,
    val pollingInterval: Duration = 2.seconds,
    val uuid: String? = null,
    val tipAccounts: List<Pubkey>? = null,
    val requireTip: Boolean = true
) {
    companion object {
        val MAINNET = JitoConfig(
            blockEngineUrl = "https://mainnet.block-engine.jito.wtf",
            tipAccounts = JitoTips.MAINNET_ACCOUNTS
        )

        /** Testnet tip accounts differ from mainnet's and are fetched on first use. */
        val TESTNET = JitoConfig(blockEngineUrl = "https://testnet.block-engine.jito.wtf")

        /** Mainnet through one region's block engine. */
        fun region(region: JitoRegion): JitoConfig = MAINNET.copy(blockEngineUrl = "https://${region.host}")
    }
}

/** Mainnet block engine regions. */
enum class JitoRegion(val host: String) {
    AMSTERDAM("amsterdam.mainnet.block-engine.jito.wtf"),
    DUBLIN("dublin.mainnet.block-engine.jito.wtf"),
    FRANKFURT("frankfurt.mainnet.block-engine.jito.wtf"),
    LONDON("london.mainnet.block-engine.jito.wtf"),
    NEW_YORK("ny.mainnet.block-engine.jito.wtf"),
    SALT_LAKE_CITY("slc.mainnet.block-engine.jito.wtf"),
    SINGAPORE("singapore.mainnet.block-engine.jito.wtf"),
    TOKYO("tokyo.mainnet.block-engine.jito.wtf")
}

/**
 * Retry policy for [JitoBundleClient.landBundle].
 *
 * @property expiryTimeout How long to wait for an unlanded attempt's blockhash to expire.
 */
data class BundleRetryConfig(
    val maxAttempts: Int = 3,
    val tipEscalationFactor: Double = 1.5,
    val maxTip: Long = 1_000_000L,
    val rateLimitDelay: Duration = 1.seconds,
    val expiryTimeout: Duration = 3.minutes,
    val expiryPollInterval: Duration = 2.seconds
) {
    init {
        require(maxAttempts >= 1) { "maxAttempts must be at least 1" }
        require(tipEscalationFactor >= 1.0) { "tipEscalationFactor must be at least 1" }
    }

    companion object {
        val DEFAULT = BundleRetryConfig()

        val AGGRESSIVE = BundleRetryConfig(maxAttempts = 5, tipEscalationFactor = 2.0, maxTip = 10_000_000L)
    }
}

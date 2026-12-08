/*
 * Drop-in source compatibility with org.sol4k.Connection.
 *
 * Implementation strategy: every RPC method delegates to the Artemis `RpcApi`
 * and converts the Artemis return type into the sol4k shape at the boundary.
 * Applications that held a `org.sol4k.Connection` handle recompile against the
 * Artemis-backed version without touching any call site.
 *
 * The transport seam accepts sol4k-shaped networking implementations;
 * request construction, retries and native RPC calls remain Artemis-owned.
 */
package org.sol4k

import com.selenus.artemis.rpc.HttpTransport
import com.selenus.artemis.rpc.JsonRpcClient
import com.selenus.artemis.rpc.RpcResponseException
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.runtime.PlatformBase64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import org.sol4k.exception.RpcException
import org.sol4k.transport.HttpUrlConnectionTransport
import org.sol4k.transport.RpcTransport
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.math.BigInteger

/**
 * sol4k-compatible `Connection` class.
 *
 * Construction matches the sol4k shape:
 *
 * ```kotlin
 * val connection = Connection("https://api.mainnet-beta.solana.com", Commitment.CONFIRMED)
 * val balance = connection.getBalance(pubkey)
 * ```
 *
 * The shim is synchronous because sol4k's API is synchronous. Internally it
 * wraps the Artemis async `RpcApi` in a `runBlocking` call. Callers that want
 * to stay on a coroutine scope can reach the native API through [asArtemis].
 */
class Connection @JvmOverloads constructor(
    private val rpcUrl: String,
    val commitment: Commitment = Commitment.FINALIZED,
    transport: RpcTransport = HttpUrlConnectionTransport(),
    headers: Map<String, String> = emptyMap()
) {

    /**
     * Convenience constructor matching sol4k's `Connection(RpcUrl, Commitment)`.
     *
     * Using the enum variant lets callers stay on the cluster preset layer
     * without having to know the actual URL string.
     */
    @JvmOverloads
    constructor(
        rpcUrl: RpcUrl,
        commitment: Commitment = Commitment.FINALIZED,
        transport: RpcTransport = HttpUrlConnectionTransport(),
        headers: Map<String, String> = emptyMap()
    ) : this(rpcUrl.value, commitment, transport, headers)

    private val requestHeaders = headers.toMap()
    private val client = JsonRpcClient(rpcUrl, transport = object : HttpTransport {
        override fun postJson(url: String, body: String, headers: Map<String, String>): HttpTransport.Response =
            HttpTransport.Response(200, transport.post(url, body, requestHeaders))
    })
    private val rpc: RpcApi = RpcApi(client)

    private fun <T> blocking(block: suspend CoroutineScope.() -> T): T = try {
        runBlocking(block = block)
    } catch (e: RpcResponseException) {
        throw RpcException(e.code, e.rpcMessage, e.rawResponse).also { it.initCause(e) }
    }

    /** Escape hatch: return the native Artemis RPC client. */
    fun asArtemis(): RpcApi = rpc

    /** Return the balance of [walletAddress] in lamports. */
    fun getBalance(walletAddress: PublicKey): BigInteger = blocking {
        val params = buildJsonArray {
            add(JsonPrimitive(walletAddress.toBase58()))
            add(buildJsonObject { put("commitment", JsonPrimitive(commitment.value)) })
        }
        val response = rpc.callRaw("getBalance", params)
        unsigned64(requireNotNull(response["result"]).jsonObject, "value")
    }

    /** Return the token account balance of [accountAddress]. */
    @JvmOverloads
    fun getTokenAccountBalance(accountAddress: PublicKey, commitment: Commitment = this.commitment): TokenAccountBalance = blocking {
        val json = rpc.getTokenAccountBalance(accountAddress.toBase58(), commitment.value)
        val context = json["context"]?.jsonObject
            ?: error("Malformed getTokenAccountBalance response: missing 'context'")
        val value = json["value"]?.jsonObject
            ?: error("Malformed getTokenAccountBalance response: missing 'value'")
        val slot = context["slot"]?.jsonPrimitive?.long
            ?: error("Malformed getTokenAccountBalance response: missing 'context.slot'")
        TokenAccountBalance(
            context = TokenAccountBalance.Context(slot = slot),
            value = parseTokenAmount(value)
        )
    }

    /** Return the latest blockhash as a base58 string. */
    @JvmOverloads
    fun getLatestBlockhash(commitment: Commitment = this.commitment): String = blocking {
        rpc.getLatestBlockhash(commitment.value).blockhash
    }

    /** Return the latest blockhash with its validity window. */
    @JvmOverloads
    fun getLatestBlockhashExtended(commitment: Commitment = this.commitment): Blockhash = blocking {
        val result = rpc.getLatestBlockhash(commitment.value)
        Blockhash(
            blockhash = result.blockhash,
            slot = requireNotNull(result.contextSlot) { "Missing blockhash context slot" },
            lastValidBlockHeight = result.lastValidBlockHeight
        )
    }

    /** Return whether [blockhash] is still valid on the cluster. */
    @JvmOverloads
    fun isBlockhashValid(blockhash: String, commitment: Commitment = this.commitment): Boolean = blocking {
        rpc.isBlockhashValid(blockhash, commitment.value)
    }

    /** Return the cluster health status. */
    fun getHealth(): Health = blocking {
        if (rpc.getHealth().equals("ok", ignoreCase = true)) Health.OK else Health.ERROR
    }

    /** Return the current epoch info. */
    fun getEpochInfo(): EpochInfo = blocking {
        val typed = rpc.getEpochInfoTyped(commitment.value)
        EpochInfo(
            absoluteSlot = typed.absoluteSlot,
            blockHeight = typed.blockHeight,
            epoch = typed.epoch,
            slotIndex = typed.slotIndex,
            slotsInEpoch = typed.slotsInEpoch,
            transactionCount = typed.transactionCount
        )
    }

    /** Return the validator identity public key. */
    fun getIdentity(): PublicKey = blocking {
        PublicKey(rpc.getIdentity())
    }

    /** Return the validator version string. */
    fun getVersion(): Version = blocking {
        val typed = rpc.getVersionTyped()
        Version(solanaCore = typed.solanaCore, featureSet = typed.featureSet?.toLong())
    }

    /** Return the current total number of transactions processed. */
    fun getTransactionCount(): Long = blocking {
        rpc.getTransactionCount(commitment.value)
    }

    /** Return the [AccountInfo] for [accountAddress], or `null` if it does not exist. */
    fun getAccountInfo(accountAddress: PublicKey): AccountInfo? = blocking {
        val response = rpc.getAccountInfo(accountAddress.toBase58(), commitment.value)
        parseAccount(requireNotNull(response["value"]) { "Missing account value" })
    }

    /** Return [AccountInfo] records for each pubkey in [accountAddresses]. */
    fun getMultipleAccounts(accountAddresses: List<PublicKey>): List<AccountInfo?> = blocking {
        val json = rpc.getMultipleAccounts(accountAddresses.map { it.toBase58() }, commitment.value)
        val values = requireNotNull(json["value"]) { "Missing account values" }.jsonArray
        require(values.size == accountAddresses.size) { "Account response count does not match request" }
        values.map(::parseAccount)
    }

    /** Return the minimum lamports required to make a [space]-byte account rent-exempt. */
    fun getMinimumBalanceForRentExemption(space: Int): Long = blocking {
        rpc.getMinimumBalanceForRentExemption(space.toLong(), commitment.value)
    }

    /** Return the token supply for [tokenPubkey]. */
    fun getTokenSupply(tokenPubkey: String): TokenAmount = blocking {
        val typed = rpc.getTokenSupplyTyped(tokenPubkey, commitment.value)
        TokenAmount(
            amount = typed.amount,
            decimals = typed.decimals,
            uiAmount = typed.uiAmount,
            uiAmountString = typed.uiAmountString ?: typed.amount
        )
    }

    /** Request [amount] lamports from the faucet for [pubkey] (devnet / testnet only). */
    fun requestAirdrop(pubkey: PublicKey, amount: Long): String = blocking {
        rpc.requestAirdrop(pubkey.toBase58(), amount, commitment.value)
    }

    /** Send a base64-encoded raw transaction. */
    fun sendTransaction(rawTransaction: ByteArray): String = blocking {
        rpc.sendRawTransaction(rawTransaction, skipPreflight = false)
    }

    /** Send a [Transaction] that has already been signed. Matches upstream sol4k. */
    fun sendTransaction(transaction: Transaction): String = sendTransaction(transaction.serialize())

    /** Send a [VersionedTransaction] that has already been signed. */
    fun sendTransaction(transaction: VersionedTransaction): String =
        sendTransaction(transaction.serialize())

    /** Simulate a base64-encoded raw transaction. */
    fun simulateTransaction(rawTransaction: ByteArray): TransactionSimulation = blocking {
        val json = rpc.simulateTransaction(
            PlatformBase64.encode(rawTransaction),
            replaceRecentBlockhash = false
        )
        parseSimulation(json)
    }

    /** Simulate a built [Transaction] without submitting. */
    fun simulateTransaction(transaction: Transaction): TransactionSimulation =
        simulateTransaction(transaction.serialize())

    /** Simulate a built [VersionedTransaction] without submitting. */
    fun simulateTransaction(transaction: VersionedTransaction): TransactionSimulation =
        simulateTransaction(transaction.serialize())

    /**
     * Return the fee in lamports for a serialized message, or `null` when the
     * RPC cannot price it. Matches upstream sol4k's `Long?` return shape.
     * Accepts either a [TransactionMessage] or a pre-serialized message blob.
     */
    fun getFeeForMessage(message: TransactionMessage): Long? = getFeeForMessage(message.serialize())

    fun getFeeForMessage(serializedMessage: ByteArray): Long? = blocking {
        val encoded = PlatformBase64.encode(serializedMessage)
        rpc.getFeeForMessageOrNull(encoded, commitment.value)
    }

    /** Return the list of recent prioritization fees. */
    @JvmOverloads
    fun getRecentPrioritizationFees(accountAddresses: List<PublicKey> = emptyList()): List<PrioritizationFee> = blocking {
        val addresses = if (accountAddresses.isEmpty()) null else accountAddresses.map { it.toBase58() }
        val array = rpc.getRecentPrioritizationFees(addresses)
        array.map { element ->
            val obj = element.jsonObject
            PrioritizationFee(
                slot = obj["slot"]?.jsonPrimitive?.long
                    ?: error("Malformed prioritization fee entry: missing 'slot'"),
                prioritizationFee = obj["prioritizationFee"]?.jsonPrimitive?.long
                    ?: error("Malformed prioritization fee entry: missing 'prioritizationFee'")
            )
        }
    }

    /**
     * Return the list of signatures that touched [address], newest first.
     *
     * [before] and [until] pagination cursors match sol4k.
     */
    @JvmOverloads
    fun getSignaturesForAddress(
        address: PublicKey,
        limit: Int = 1000,
        commitment: Commitment = this.commitment,
        before: String? = null,
        until: String? = null
    ): List<TransactionSignature> = blocking {
        require(limit in 1..1000) { "Limit must be between 1 and 1000" }
        val array = rpc.getSignaturesForAddress(
            address = address.toBase58(),
            limit = limit,
            before = before,
            until = until,
            commitment = commitment.value
        )
        array.map { entry ->
            val obj = entry.jsonObject
            TransactionSignature(
                signature = obj["signature"]?.jsonPrimitive?.content
                    ?: error("Malformed signature entry: missing 'signature'"),
                slot = obj["slot"]?.jsonPrimitive?.long
                    ?: error("Malformed signature entry: missing 'slot'"),
                err = obj["err"]?.takeUnless { it is JsonNull }?.toString(),
                memo = obj["memo"]?.takeUnless { it is JsonNull }?.jsonPrimitive?.content,
                blockTime = obj["blockTime"]?.takeUnless { it is JsonNull }?.jsonPrimitive?.long,
                confirmationStatus = obj["confirmationStatus"]?.takeUnless { it is JsonNull }?.jsonPrimitive?.content
            )
        }
    }

    // ─── helpers ────────────────────────────────────────────────────────────

    private fun unsigned64(obj: JsonObject, key: String): BigInteger {
        val number = BigInteger(requireNotNull(obj[key]) { "Missing $key" }.jsonPrimitive.content)
        require(number.signum() >= 0 && number.bitLength() <= 64) { "$key is not an unsigned 64-bit integer" }
        return number
    }

    private fun parseAccount(entry: JsonElement): AccountInfo? {
        if (entry is JsonNull) return null
        val account = entry.jsonObject
        val payload = requireNotNull(account["data"]) { "Missing account data" }.jsonArray
        require(payload.size == 2 && payload[1].jsonPrimitive.content == "base64") { "Expected base64 account data" }
        val data = PlatformBase64.decode(payload[0].jsonPrimitive.content)
        return AccountInfo(
            data = data,
            executable = requireNotNull(account["executable"]).jsonPrimitive.boolean,
            lamports = unsigned64(account, "lamports"),
            owner = PublicKey(requireNotNull(account["owner"]).jsonPrimitive.content),
            rentEpoch = unsigned64(account, "rentEpoch"),
            space = account["space"]?.takeUnless { it is JsonNull }?.jsonPrimitive?.content?.toInt() ?: data.size
        )
    }

    private fun parseTokenAmount(obj: JsonObject): TokenAmount {
        val amount = obj["amount"]?.jsonPrimitive?.content
            ?: error("Malformed token amount: missing 'amount'")
        val decimals = obj["decimals"]?.jsonPrimitive?.content?.toIntOrNull()
            ?: error("Malformed token amount: missing or non-numeric 'decimals'")
        return TokenAmount(
            amount = amount,
            decimals = decimals,
            uiAmount = obj["uiAmount"]?.takeUnless { it is JsonNull }?.jsonPrimitive?.content?.toDoubleOrNull(),
            uiAmountString = obj["uiAmountString"]?.jsonPrimitive?.content ?: amount
        )
    }

    private fun parseSimulation(json: JsonObject): TransactionSimulation {
        val value = requireNotNull(json["value"]) { "Missing simulation value" }.jsonObject
        val err = value["err"]?.takeUnless { it is JsonNull }
        val logs = (value["logs"] as? JsonArray)?.map { it.jsonPrimitive.content }
        if (err != null) {
            return TransactionSimulationError(
                if (err is JsonPrimitive) err.content else err.toString(),
                logs
            )
        }
        val unitsConsumed = value["unitsConsumed"]?.takeUnless { it is JsonNull }?.jsonPrimitive?.long
        val returnData = value["returnData"]?.takeUnless { it is JsonNull }?.jsonObject?.let { rd ->
            val programId = rd["programId"]?.jsonPrimitive?.content
                ?: error("Malformed simulation returnData: missing 'programId'")
            val dataArr = rd["data"]?.jsonArray
            val dataStr = dataArr?.firstOrNull()?.jsonPrimitive?.content ?: ""
            TransactionSimulation.ReturnData(programId = programId, data = dataStr)
        }
        return TransactionSimulationSuccess(
            logs = requireNotNull(logs) { "Missing simulation logs" },
            unitsConsumed = unitsConsumed,
            returnData = returnData
        )
    }

    @Suppress("unused")
    private fun buildParams(block: () -> Unit) = buildJsonArray { block() }

    @Suppress("unused")
    private fun stringPrimitive(value: String) = JsonPrimitive(value)
}

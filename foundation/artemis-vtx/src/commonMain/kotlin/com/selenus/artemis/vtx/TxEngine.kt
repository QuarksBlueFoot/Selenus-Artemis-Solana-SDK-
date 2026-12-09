package com.selenus.artemis.vtx

import com.selenus.artemis.core.ArtemisEvent
import com.selenus.artemis.core.ArtemisEventBus
import com.selenus.artemis.rpc.BlockhashCache
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcHttpException
import com.selenus.artemis.rpc.RpcProtocolException
import com.selenus.artemis.rpc.RpcResponseException
import com.selenus.artemis.rpc.TransactionSimulationResult
import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.Transaction
import com.selenus.artemis.tx.TransactionVersion
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Staged transaction execution pipeline: prepare, simulate, sign, send, confirm.
 *
 * Manages blockhash refresh, simulation safety, and retry logic so callers do
 * not have to drive each stage manually.
 *
 * ```kotlin
 * val engine = TxEngine(rpc)
 *
 * // Fluent builder API
 * val result = engine.builder()
 *     .add(transferIx)
 *     .add(memoIx)
 *     .feePayer(wallet)
 *     .config { retries = 3; awaitConfirmation = true }
 *     .send(signer)
 *
 * // Direct execution
 * val result = engine.execute(listOf(ix), signer, feePayer.publicKey)
 * ```
 *
 * The transaction format is chosen with [TxConfig.version]. With
 * [TxVersion.V1] the engine sizes the compute unit and loaded-accounts
 * limits from the simulation, which v1 requires and legacy formats did not:
 *
 * ```kotlin
 * engine.builder()
 *     .add(instructions)
 *     .config { version = TxVersion.V1; computeUnitPrice = 5_000 }
 *     .send(signer)
 * ```
 */
class TxEngine(
    val rpc: RpcApi,
    private val blockhashCache: BlockhashCache? = null,
    internal val defaultConfig: TxConfig = TxConfig()
) {

    /**
     * Create a fluent transaction builder.
     */
    fun builder(): TxBuilder = TxBuilder(this, defaultConfig)

    /**
     * A planner that splits instruction plans into transactions this engine
     * will build the same way: same format, compute budget, durable nonce
     * and lookup tables. Run the result with [execute].
     *
     * @param maxTransactionSize Optional byte cap below the format's limit,
     *   for plans whose instructions are heavy on compute.
     */
    fun planner(
        feePayer: Pubkey,
        config: TxConfig = defaultConfig,
        lookupTables: List<AddressLookupTableAccount> = emptyList(),
        maxTransactionSize: Int? = null
    ): TransactionPlanner = TransactionPlanner(
        this, feePayer, config, lookupTables, maxTransactionSize
    )

    /**
     * Execute a transaction through the full pipeline.
     */
    suspend fun execute(
        instructions: List<Instruction>,
        signers: List<Signer>,
        feePayer: Pubkey = signers.first().publicKey,
        config: TxConfig = defaultConfig,
        lookupTables: List<AddressLookupTableAccount> = emptyList()
    ): TxResult {
        val ctx = TxContext(
            instructions = instructions,
            signers = signers,
            feePayer = feePayer,
            config = config,
            lookupTables = lookupTables
        )

        return TxPipeline(this).run(ctx)
    }

    /**
     * Convenience: execute with a single signer (most common case).
     */
    suspend fun execute(
        instructions: List<Instruction>,
        signer: Signer,
        config: TxConfig = defaultConfig
    ): TxResult = execute(instructions, listOf(signer), signer.publicKey, config)

    /**
     * Execute a transaction with an external (async) signer.
     *
     * Used by WalletSession when the signing source is a WalletAdapter (MWA, Seed Vault)
     * where signing is suspend-based rather than synchronous.
     *
     * The callback receives the serialized unsigned transaction, with one
     * zero-filled 64-byte slot per required signature, in the layout of its
     * format: slots before the message for v0, after it for v1. It returns
     * either the signed transaction bytes or just the fee payer's 64-byte
     * signature. This matches the MWA sign_transactions and Seed Vault
     * signTransactions protocols.
     *
     * @param instructions Transaction instructions
     * @param feePayer Fee payer's public key
     * @param externalSign Suspend function that signs a serialized transaction and returns signed bytes
     * @param config Transaction configuration
     * @param lookupTables Address lookup tables for v0 transactions
     */
    suspend fun execute(
        instructions: List<Instruction>,
        feePayer: Pubkey,
        externalSign: suspend (unsignedTxBytes: ByteArray) -> ByteArray,
        config: TxConfig = defaultConfig,
        lookupTables: List<AddressLookupTableAccount> = emptyList()
    ): TxResult {
        val ctx = TxContext(
            instructions = instructions,
            signers = emptyList(),
            feePayer = feePayer,
            config = config,
            lookupTables = lookupTables,
            externalSign = externalSign
        )
        return TxPipeline(this).run(ctx)
    }

    /**
     * Build the unsigned transaction the pipeline would send, without
     * simulating, signing or sending it. Useful to inspect the format the
     * engine picks, the size, or to hand the bytes to a signer yourself.
     */
    suspend fun buildUnsigned(
        instructions: List<Instruction>,
        feePayer: Pubkey,
        config: TxConfig = defaultConfig,
        lookupTables: List<AddressLookupTableAccount> = emptyList()
    ): WireTransaction {
        val ctx = TxContext(
            instructions = instructions,
            signers = emptyList(),
            feePayer = feePayer,
            config = config,
            lookupTables = lookupTables
        )
        TxPipeline(this).prepare(ctx)
        return ctx.requireTransaction()
    }

    /**
     * Run every stage before signing: blockhash, format choice, simulation
     * and, for v1, limits sized from the simulation. Returns the unsigned
     * transaction exactly as the pipeline would sign it.
     *
     * Use it when something else signs and sends, for example an MWA 2
     * wallet through sign_and_send_transactions:
     *
     * ```kotlin
     * when (val prepared = engine.prepare(instructions, wallet.publicKey, TxConfig(version = TxVersion.V1))) {
     *     is TxPrepareResult.Ready -> wallet.signAndSendTransaction(prepared.transaction.serialize())
     *     is TxPrepareResult.SimulationFailed -> showError(prepared.logs)
     * }
     * ```
     */
    suspend fun prepare(
        instructions: List<Instruction>,
        feePayer: Pubkey,
        config: TxConfig = defaultConfig,
        lookupTables: List<AddressLookupTableAccount> = emptyList()
    ): TxPrepareResult {
        val ctx = TxContext(
            instructions = instructions,
            signers = emptyList(),
            feePayer = feePayer,
            config = config,
            lookupTables = lookupTables
        )
        return TxPipeline(this).prepareForSigning(ctx)
    }

    /**
     * Get a fresh blockhash, using cache if available.
     */
    internal suspend fun getBlockhash(commitment: String = "finalized", forceRefresh: Boolean = false): Lifetime {
        blockhashCache?.takeIf { it.commitment == commitment }?.let { cache ->
            val entry = if (forceRefresh) cache.refresh() else cache.get()
            return Lifetime(entry.blockhash, entry.lastValidBlockHeight, entry.contextSlot)
        }
        val latest = rpc.getLatestBlockhash(commitment)
        return Lifetime(latest.blockhash, latest.lastValidBlockHeight, latest.contextSlot)
    }

    /**
     * Simulate a transaction and return typed result.
     */
    internal suspend fun simulate(txBase64: String): TransactionSimulationResult {
        return rpc.simulateTransactionTyped(txBase64, replaceRecentBlockhash = true)
    }

    /**
     * Send a raw transaction.
     */
    internal suspend fun send(txBase64: String, skipPreflight: Boolean, minContextSlot: Long? = null): String {
        return rpc.sendTransactionAtContext(txBase64, minContextSlot, skipPreflight = skipPreflight)
    }

    /**
     * Confirm a transaction signature.
     */
    internal suspend fun confirm(
        signature: String,
        maxAttempts: Int = 30,
        sleepMs: Long = 500
    ): Boolean {
        return rpc.confirmTransaction(signature, maxAttempts, sleepMs)
    }

    /**
     * Estimate the fee for a set of instructions.
     *
     * Builds the message the pipeline would build, then calls getFeeForMessage.
     * Returns the fee in lamports, or null if estimation fails.
     */
    suspend fun estimateFee(
        instructions: List<Instruction>,
        feePayer: Pubkey,
        commitment: String = "processed",
        config: TxConfig = defaultConfig
    ): Long? {
        return try {
            val unsigned = buildUnsigned(instructions, feePayer, config.copy(commitment = commitment))
            rpc.getFeeForMessage(PlatformBase64.encode(unsigned.messageBytes), commitment)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            null
        }
    }

    /**
     * Get recommended priority fee based on recent network activity.
     *
     * @param accounts Account addresses involved in the transaction
     * @return Median priority fee in micro-lamports, or 0 if unavailable
     */
    suspend fun getRecommendedPriorityFee(accounts: List<String>? = null): Long {
        return try {
            val fees = rpc.getRecentPrioritizationFeesTyped(accounts)
            if (fees.isEmpty()) return 0L
            val sorted = fees.map { it.prioritizationFee }.sorted()
            sorted[sorted.size / 2] // median
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            0L
        }
    }

    /** A blockhash and the last block height at which it is still accepted. */
    internal data class Lifetime(val blockhash: String, val lastValidBlockHeight: Long?, val contextSlot: Long?)
}

// ═══════════════════════════════════════════════════════════════════════════════
// TxVersion - Which transaction format the engine builds
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Transaction format built by [TxEngine].
 */
enum class TxVersion {
    /**
     * Versioned v0 transaction: 1232 bytes, address lookup tables supported.
     * The default, and what every wallet signs today.
     */
    V0,

    /**
     * v1 transaction: 4096 bytes, up to 64 accounts listed directly, no
     * lookup tables, compute budget in the header. The wallet or signer
     * must support v1.
     */
    V1,

    /**
     * Select a permitted format according to [TxConfig.preferV1].
     * A legacy-only wallet can use legacy; a v1-capable wallet can
     * send larger transactions without lookup tables.
     */
    AUTO,

    /** Legacy transaction with no version prefix or address lookup tables. */
    LEGACY;

    val wireVersion: TransactionVersion?
        get() = when (this) {
            V0 -> TransactionVersion.V0
            V1 -> TransactionVersion.V1
            LEGACY -> TransactionVersion.LEGACY
            AUTO -> null
        }
}

/** No permitted wire format matches the requested transaction format. */
class UnsupportedTransactionVersionException(
    val requested: TxVersion,
    val permitted: Set<TransactionVersion>
) : IllegalArgumentException("Transaction format $requested is not supported; permitted formats: $permitted")

// ═══════════════════════════════════════════════════════════════════════════════
// TxConfig - Transaction execution configuration
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Configuration for transaction execution.
 *
 * ```kotlin
 * val config = TxConfig(
 *     simulate = true,           // Simulate before send
 *     retries = 3,               // Retry on failure
 *     awaitConfirmation = true,  // Wait for confirmation
 *     computeUnitLimit = 200_000 // Set compute budget
 * )
 * ```
 */
data class TxConfig(
    /** If true, simulate the transaction before sending. Catches errors early. */
    val simulate: Boolean = true,
    /** If true, abort on simulation failure. */
    val requireSimulationSuccess: Boolean = true,
    /** If true, wait for transaction confirmation after send. */
    val awaitConfirmation: Boolean = false,
    /** Rebuild attempts before possible submission, including a definite preflight blockhash rejection. */
    val retries: Int = 2,
    /** Skip RPC preflight checks (faster but less safe). */
    val skipPreflight: Boolean = false,
    /** Compute unit limit (null = don't set; for v1 it is then sized from the simulation). */
    val computeUnitLimit: Int? = null,
    /** Priority fee in micro-lamports per compute unit (null = don't set). */
    val computeUnitPrice: Long? = null,
    /** Commitment level for blockhash. */
    val commitment: String = "finalized",
    /** Max confirmation attempts. */
    val confirmMaxAttempts: Int = 30,
    /** Delay between confirmation polls (ms). */
    val confirmSleepMs: Long = 500,
    /**
     * Durable nonce account pubkey. When set, the pipeline uses the nonce value
     * as the blockhash and puts an AdvanceNonceAccount instruction first.
     * This makes transactions survive past the normal blockhash window of about 30 seconds.
     */
    val durableNonce: Pubkey? = null,
    /** Authority for the durable nonce account (required if durableNonce is set). */
    val nonceAuthority: Pubkey? = null,
    /** Select V1 first by default, within the application's allowed formats. */
    val version: TxVersion = TxVersion.AUTO,
    /**
     * Total priority fee in lamports. This is how v1 states its fee; when
     * set it takes precedence over [computeUnitPrice]. For v0 it is turned
     * into a price using [computeUnitLimit], so it needs that to be set.
     */
    val priorityFeeLamports: Long? = null,
    /** Maximum bytes of account data the transaction may load (null = don't set; for v1 it is then sized from the simulation). */
    val loadedAccountsDataSizeLimit: Int? = null,
    /**
     * For v1, size any limit the caller did not set from what the
     * simulation measured, plus [resourceLimitMarginPercent]. Needs
     * [simulate]; without it the legacy-equivalent defaults are used.
     */
    val autoResourceLimits: Boolean = true,
    /**
     * Headroom added on top of measured resource usage, in percent. The
     * loaded-accounts limit always gets at least 10 KiB of room as well.
     */
    val resourceLimitMarginPercent: Int = 10,
    /** Wire formats permitted by the signer, cluster and application policy. */
    val allowedTransactionVersions: Set<TransactionVersion> = TransactionVersion.entries.toSet(),
    /** Active V1 limits for the target cluster. Do not enable proposed limits before activation. */
    val v1Limits: V1Limits = V1Limits.CURRENT,
    /** Prefer V1 in AUTO when wallet and application policy permit it. */
    val preferV1: Boolean = true,
    /**
     * Wallet-controlled submission must be confirmed with the exact prepared
     * message before reporting success. Does not prevent a wallet from
     * broadcasting modified bytes; prefer sign-only for that guarantee.
     */
    val verifyWalletSubmission: Boolean = false
) {
    init {
        require(v1Limits.maxTransactionSize > 0) { "Invalid V1 transaction size limit" }
        require(v1Limits.maxAccounts in 1..255 && v1Limits.maxSignatures in 1..255 &&
            v1Limits.maxInstructions in 1..255) { "V1 limits exceed wire-format capacity" }
    }

    /** Validate before RPC, simulation or signing. AUTO must have at least one candidate. */
    fun requireSupportedVersion() {
        val requested = version.wireVersion
        if (allowedTransactionVersions.isEmpty() ||
            (requested != null && requested !in allowedTransactionVersions)
        ) {
            throw UnsupportedTransactionVersionException(version, allowedTransactionVersions)
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// TxContext - Mutable state machine for the pipeline
// ═══════════════════════════════════════════════════════════════════════════════

internal data class TxContext(
    val instructions: List<Instruction>,
    val signers: List<Signer>,
    val feePayer: Pubkey,
    val config: TxConfig,
    val lookupTables: List<AddressLookupTableAccount> = emptyList(),
    val externalSign: (suspend (ByteArray) -> ByteArray)? = null,

    var blockhash: String? = null,
    var lastValidBlockHeight: Long? = null,
    var minContextSlot: Long? = null,
    var transaction: WireTransaction? = null,
    var txBase64: String? = null,
    var signature: String? = null,
    var simulationResult: TransactionSimulationResult? = null,
    var logs: List<String>? = null,
    var confirmed: Boolean = false,
    var attempts: Int = 0,
    /** True once the signed bytes may have reached the cluster in the current attempt. */
    var submitted: Boolean = false,
    /** Ask for a blockhash that is not served from the cache on the next prepare. */
    var needsFreshBlockhash: Boolean = false,
    /** Instructions as compiled: nonce advance first, compute budget instructions lifted out. */
    var body: List<Instruction> = emptyList(),
    /** Compute budget asked for by the config and by inline instructions, config first. */
    var requestedBudget: ComputeBudgetSettings = ComputeBudgetSettings()
) {
    /** Pipeline-stage accessors that throw a descriptive error if invoked
     *  out of order, rather than producing an opaque NPE from `!!`. */
    fun requireBlockhash(): String = blockhash
        ?: throw IllegalStateException("TxContext.blockhash not set; prepare() must run before sign()")
    fun requireTransaction(): WireTransaction = transaction
        ?: throw IllegalStateException("TxContext.transaction not built; prepare() must run before sign()/send()")
    fun requireTxBase64(): String = txBase64
        ?: throw IllegalStateException("TxContext.txBase64 not set; sign() must run before send()")
    fun requireSignature(): String = signature
        ?: throw IllegalStateException("TxContext.signature not set; send() must run before confirm()")
}

// ═══════════════════════════════════════════════════════════════════════════════
// TxResult - Sealed result hierarchy
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Result of a transaction execution.
 *
 * ```kotlin
 * when (val result = engine.execute(ixs, signer)) {
 *     is TxResult.Success -> println("Sig: ${result.signature}")
 *     is TxResult.SimulationFailed -> println("Sim error: ${result.logs}")
 *     is TxResult.SendFailed -> println("Send error: ${result.error}")
 *     is TxResult.ConfirmationFailed -> println("Unconfirmed: ${result.signature}")
 * }
 * ```
 */
/**
 * Outcome of [TxEngine.prepare].
 */
sealed class TxPrepareResult {
    /**
     * Ready to sign. [transaction] has empty signature slots; [simulation]
     * is null when simulation was turned off. [lastValidBlockHeight] is the
     * height after which the blockhash expires, null for a durable nonce.
     */
    data class Ready(
        val transaction: WireTransaction,
        val simulation: TransactionSimulationResult?,
        val lastValidBlockHeight: Long?,
        /** Context of the selected blockhash, not a later unrelated slot query. */
        val minContextSlot: Long? = null
    ) : TxPrepareResult()

    /** The simulation failed; nothing should be signed. */
    data class SimulationFailed(
        val error: String?,
        val logs: List<String>?,
        val unitsConsumed: Long? = null
    ) : TxPrepareResult()
}

sealed class TxResult {
    /** Transaction sent, and confirmed if confirmation was requested. */
    data class Success(
        val signature: String,
        val attempts: Int,
        val simulationLogs: List<String>? = null,
        /** Format the transaction was sent in. */
        val version: TransactionVersion? = null,
        /** True only after a wallet-controlled confirmed receipt was checked. */
        val walletMessageVerified: Boolean = false
    ) : TxResult()

    /** Pre-send simulation detected an error. Transaction was NOT sent. */
    data class SimulationFailed(
        val error: String?,
        val logs: List<String>?,
        val unitsConsumed: Long? = null
    ) : TxResult()

    /**
     * Submission or verification did not succeed. The transaction may have
     * landed; inspect the typed error and known signature before retrying.
     */
    data class SendFailed(
        val error: Throwable,
        val attempts: Int
    ) : TxResult()

    /**
     * Transaction sent but its outcome is not known yet. It may still land
     * until its blockhash expires, so check [signature] before sending the
     * same action again.
     */
    data class ConfirmationFailed(
        val signature: String,
        val attempts: Int
    ) : TxResult()

    /** Whether the transaction was successfully sent and (optionally) confirmed. */
    val isSuccess: Boolean get() = this is Success

    /** Get the known signature, including failures after possible submission. */
    val signatureOrNull: String? get() = when (this) {
        is Success -> signature
        is ConfirmationFailed -> signature
        is SendFailed -> when (val failure = error) {
            is UnconfirmedSendException -> failure.signature
            is WalletSubmissionIntegrityException -> failure.signature
            is TransactionExecutionException -> failure.signature
            is BlockhashExpiredException -> failure.signature
            else -> null
        }
        else -> null
    }
}

/** The transaction was included in a block and its execution failed. Fees were charged. */
class TransactionExecutionException(val signature: String, val err: String) :
    RuntimeException("Transaction $signature failed on chain: $err")

/** The validity window ended without a known execution outcome. The transaction may already have landed. */
class BlockhashExpiredException(val signature: String) :
    RuntimeException("Transaction $signature passed its validity window; reconcile its execution outcome before replacing it")

/**
 * The RPC did not acknowledge the send, so whether the transaction reached
 * the cluster is unknown. [signature] identifies it if it did.
 */
class UnconfirmedSendException(val signature: String?, cause: Throwable?) :
    RuntimeException("Could not confirm that transaction ${signature ?: "(unsigned)"} was accepted by the RPC", cause)

/** RPC acknowledged a signature other than the signature of the submitted bytes. */
class RpcSignatureMismatchException(val expected: String, val received: String) :
    IllegalStateException("RPC acknowledgement did not match the submitted transaction signature")

/** A wallet may already have broadcast; this failure must never trigger automatic resubmission. */
class WalletSubmissionIntegrityException(val signature: String, val reason: Reason) :
    IllegalStateException("Wallet submission $signature could not be verified: $reason") {
    enum class Reason { RECEIPT_UNAVAILABLE, INVALID_RECEIPT, MESSAGE_MISMATCH }
}

/** The compiled transaction is larger than its format allows. */
class TransactionTooLargeException(message: String) : IllegalArgumentException(message)

// ═══════════════════════════════════════════════════════════════════════════════
// TxPipeline - Staged execution pipeline
// ═══════════════════════════════════════════════════════════════════════════════

internal class TxPipeline(private val engine: TxEngine) {

    private sealed class Confirmation {
        class Confirmed(val slot: Long?) : Confirmation()
        class Failed(val err: String) : Confirmation()
        object Expired : Confirmation()
        object Unknown : Confirmation()
    }

    suspend fun run(ctx: TxContext): TxResult {
        var lastError: Throwable? = null

        for (attempt in 1..ctx.config.retries + 1) {
            ctx.attempts = attempt
            ctx.submitted = false
            ctx.signature = null
            try {
                prepare(ctx)
                if (ctx.config.simulate) {
                    val simResult = simulate(ctx)
                    if (simResult != null) {
                        ArtemisEventBus.emit(
                            ArtemisEvent.Tx.Failed(
                                signature = null,
                                message = "simulation failed: ${(simResult as? TxResult.SimulationFailed)?.error ?: "unknown"}"
                            )
                        )
                        return simResult
                    }
                    applyMeasuredLimits(ctx)
                }
                sign(ctx)
                send(ctx)
                val signature = ctx.requireSignature()
                ArtemisEventBus.emit(ArtemisEvent.Tx.Sent(signature = signature))

                if (ctx.config.awaitConfirmation) {
                    when (val outcome = confirm(ctx)) {
                        is Confirmation.Confirmed -> {
                            ctx.confirmed = true
                            ArtemisEventBus.emit(ArtemisEvent.Tx.Confirmed(signature = signature, slot = outcome.slot))
                        }
                        is Confirmation.Failed ->
                            return fail(ctx, TransactionExecutionException(signature, outcome.err))
                        Confirmation.Expired ->
                            // Expiry prevents future landing, not past execution.
                            // A partial history index cannot prove non-inclusion.
                            return fail(ctx, BlockhashExpiredException(signature))
                        Confirmation.Unknown -> {
                            ArtemisEventBus.emit(
                                ArtemisEvent.Tx.Failed(signature = signature, message = "confirmation timed out")
                            )
                            return TxResult.ConfirmationFailed(signature = signature, attempts = attempt)
                        }
                    }
                }
                return TxResult.Success(
                    signature = signature,
                    attempts = attempt,
                    simulationLogs = ctx.logs,
                    version = ctx.transaction?.version
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                lastError = e
                if (ctx.submitted) {
                    // Something failed after the bytes may have reached the
                    // cluster. Re-signing with a new blockhash here could run
                    // the same action twice, so stop and report what we know.
                    val signature = ctx.signature
                    return if (signature != null && e !is UnconfirmedSendException) {
                        TxResult.ConfirmationFailed(signature = signature, attempts = attempt)
                    } else {
                        fail(ctx, e)
                    }
                }
                if (attempt <= ctx.config.retries && isRetryable(e)) {
                    if (isBlockhashRejection(e)) ctx.needsFreshBlockhash = true
                    emitRetrying(ctx, attempt, e)
                    delay(RETRY_BACKOFF_MS * attempt)
                    continue
                }
                break
            }
        }

        return fail(ctx, lastError ?: RuntimeException("Transaction failed"))
    }

    private suspend fun fail(ctx: TxContext, error: Throwable): TxResult {
        ArtemisEventBus.emit(
            ArtemisEvent.Tx.Failed(
                signature = ctx.signature,
                message = error.message ?: "transaction failed"
            )
        )
        return TxResult.SendFailed(error = error, attempts = ctx.attempts)
    }

    private suspend fun emitRetrying(ctx: TxContext, attempt: Int, error: Throwable) {
        ArtemisEventBus.emit(
            ArtemisEvent.Tx.Retrying(
                signature = ctx.signature,
                attempt = attempt,
                reason = error.message ?: error::class.simpleName ?: "unknown"
            )
        )
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Prepare: blockhash, format choice, compile
    // ═══════════════════════════════════════════════════════════════════════

    suspend fun prepareForSigning(ctx: TxContext): TxPrepareResult {
        prepare(ctx)
        if (ctx.config.simulate) {
            val failed = simulate(ctx) as TxResult.SimulationFailed?
            if (failed != null) {
                return TxPrepareResult.SimulationFailed(failed.error, failed.logs, failed.unitsConsumed)
            }
            applyMeasuredLimits(ctx)
        }
        return TxPrepareResult.Ready(ctx.requireTransaction(), ctx.simulationResult, ctx.lastValidBlockHeight, ctx.minContextSlot)
    }

    internal suspend fun prepare(ctx: TxContext) {
        val config = ctx.config
        config.requireSupportedVersion()
        val nonceAccount = config.durableNonce
        if (nonceAccount != null) {
            requireNotNull(config.nonceAuthority) { "nonceAuthority is required when using durableNonce" }
            ctx.blockhash = fetchNonceValue(nonceAccount)
            ctx.lastValidBlockHeight = null
            ctx.minContextSlot = null
        } else {
            val lifetime = engine.getBlockhash(config.commitment, forceRefresh = ctx.needsFreshBlockhash)
            ctx.needsFreshBlockhash = false
            ctx.blockhash = lifetime.blockhash
            ctx.lastValidBlockHeight = lifetime.lastValidBlockHeight
            ctx.minContextSlot = lifetime.contextSlot
        }
        compile(ctx, provisional = config.simulate && config.autoResourceLimits)
    }

    /**
     * Everything in [prepare] after the lifetime is known: no network.
     * [TransactionPlanner] calls this with a placeholder blockhash to size
     * transactions exactly as the engine will build them.
     */
    internal fun compile(ctx: TxContext, provisional: Boolean) {
        ctx.transaction = compileCandidate(ctx, provisional).materialize()
    }

    /** Exact measurement avoids materializing V1 account indexes and messages. */
    internal fun measure(ctx: TxContext): TransactionFootprint {
        configureCandidate(ctx)
        return selectFormat(ctx.config) { version ->
            val footprint = when (version) {
                TransactionVersion.V1 -> {
                    val budget = v1Budget(ctx, measured = null, provisional = false)
                    V1MessageCompiler.measure(
                        feePayer = ctx.feePayer,
                        instructions = ctx.body,
                        config = budget.header,
                        computeUnitPrice = budget.price,
                        liftComputeBudget = false,
                        limits = ctx.config.v1Limits
                    )
                }
                TransactionVersion.V0 -> buildV0(ctx, ctx.body, ctx.requestedBudget).footprint
                TransactionVersion.LEGACY -> buildLegacy(ctx, ctx.body, ctx.requestedBudget).footprint
            }
            requireFits(footprint, ctx.config)
            footprint
        }
    }

    private fun configureCandidate(ctx: TxContext) {
        val config = ctx.config
        config.requireSupportedVersion()
        val lead = ArrayList<Instruction>(1)

        // Durable nonce: AdvanceNonceAccount has to be the very first
        // instruction or the cluster does not treat the transaction as a
        // nonce transaction.
        config.durableNonce?.let { nonceAccount ->
            val authority = config.nonceAuthority
                ?: throw IllegalArgumentException("nonceAuthority is required when using durableNonce")
            lead.add(advanceNonceInstruction(nonceAccount, authority))
        }

        // Compute budget settings can come from the config and from
        // instructions already in the list (a swap API response, say). Merge
        // them so each setting appears once; the config wins.
        val extraction = ComputeBudgetSettings.extract(ctx.instructions)
        val body = lead + extraction.instructions
        val requested = ComputeBudgetSettings(
            computeUnitLimit = config.computeUnitLimit?.toLong(),
            computeUnitPrice = config.computeUnitPrice,
            loadedAccountsDataSizeLimit = config.loadedAccountsDataSizeLimit?.toLong()
        ).orElse(extraction.settings)

        ctx.body = body
        ctx.requestedBudget = requested

    }

    private fun compileCandidate(ctx: TxContext, provisional: Boolean): CompiledCandidate {
        configureCandidate(ctx)
        return selectFormat(ctx.config) { version ->
            val candidate = when (version) {
                TransactionVersion.V1 -> {
                    val built = buildV1(ctx, measured = null, provisional = provisional)
                    // Provisional simulation omits a price-derived fee when
                    // the compute limit is unknown. Reserve its eight bytes
                    // before selecting a format; never discover a larger
                    // final wire size after simulation.
                    if (provisional && ctx.body.isNotEmpty() &&
                        ctx.config.priorityFeeLamports == null &&
                        ctx.requestedBudget.computeUnitLimit == null &&
                        (ctx.requestedBudget.computeUnitPrice ?: 0L) > 0L) {
                        requireFits(built.footprint.copy(serializedBytes = built.footprint.serializedBytes + 8), ctx.config)
                    }
                    built
                }
                TransactionVersion.V0 -> buildV0(ctx, ctx.body, ctx.requestedBudget)
                TransactionVersion.LEGACY -> buildLegacy(ctx, ctx.body, ctx.requestedBudget)
            }
            requireFits(candidate.footprint, ctx.config)
            candidate
        }
    }

    private inline fun <T> selectFormat(config: TxConfig, build: (TransactionVersion) -> T): T {
        config.version.wireVersion?.let { return build(it) }
        val preference = if (config.preferV1) {
            listOf(TransactionVersion.V1, TransactionVersion.V0, TransactionVersion.LEGACY)
        } else {
            listOf(TransactionVersion.V0, TransactionVersion.V1, TransactionVersion.LEGACY)
        }
        val failures = ArrayList<String>(3)
        for (version in preference) {
            if (version !in config.allowedTransactionVersions) continue
            try {
                return build(version)
            } catch (e: IllegalArgumentException) {
                failures.add("${version.name}: ${e.message}")
            }
        }
        throw TransactionTooLargeException("No permitted format fits: " + failures.joinToString("; "))
    }

    private fun budgetInstructions(
        ctx: TxContext,
        body: List<Instruction>,
        requested: ComputeBudgetSettings
    ): List<Instruction> {
        var settings = requested
        val fee = ctx.config.priorityFeeLamports
        val limit = settings.computeUnitLimit
        if (fee != null) {
            require(limit != null && limit > 0) {
                "priorityFeeLamports needs computeUnitLimit to be set for legacy or v0; " +
                    "these formats price fees per compute unit"
            }
            settings = settings.copy(computeUnitPrice = V1TransactionConfig.priceFromPriorityFee(fee, limit))
        }

        // AdvanceNonceAccount, when present, stays ahead of the budget instructions.
        val nonceCount = if (ctx.config.durableNonce != null) 1 else 0
        return body.take(nonceCount) + settings.toInstructions() + body.drop(nonceCount)
    }

    private fun buildLegacy(ctx: TxContext, body: List<Instruction>, requested: ComputeBudgetSettings): CompiledCandidate {
        val instructions = budgetInstructions(ctx, body, requested)
        require(instructions.isNotEmpty()) { "instructions must not be empty" }
        val message = Transaction(ctx.feePayer, ctx.requireBlockhash(), instructions).compileMessage()
        return CompiledCandidate.Legacy(message)
    }

    private fun buildV0(ctx: TxContext, body: List<Instruction>, requested: ComputeBudgetSettings): CompiledCandidate {
        val instructions = budgetInstructions(ctx, body, requested)
        val result = V0MessageCompiler.compile(
            feePayer = PublicKeyOnly(ctx.feePayer),
            recentBlockhash = ctx.requireBlockhash(),
            instructions = instructions,
            addressLookupTables = ctx.lookupTables
        )
        return CompiledCandidate.V0(result.message)
    }

    private class V1Budget(val header: V1TransactionConfig, val price: Long?)

    private fun v1Budget(ctx: TxContext, measured: Measured?, provisional: Boolean): V1Budget {
        val config = ctx.config
        val requested = ctx.requestedBudget
        val margin = config.resourceLimitMarginPercent.coerceAtLeast(0)

        // A limit the caller set is used as is. One they left out is taken
        // from the simulation when there is one, and otherwise falls back to
        // the legacy-equivalent default inside the compiler.
        val computeUnitLimit = requested.computeUnitLimit
            ?: measured?.unitsConsumed?.takeIf { it > 0 }?.let {
                withMargin(it, margin).coerceIn(1, V1TransactionConfig.MAX_COMPUTE_UNIT_LIMIT)
            }
            ?: if (provisional) V1TransactionConfig.MAX_COMPUTE_UNIT_LIMIT else null
        val loadedLimit = requested.loadedAccountsDataSizeLimit
            ?: measured?.loadedAccountsDataSize?.takeIf { it > 0 }?.let {
                // An account can grow between the simulation and the block
                // the transaction lands in, so small totals get a fixed
                // amount of room and not just a percentage.
                maxOf(withMargin(it, margin), it + LOADED_SIZE_HEADROOM)
                    .coerceIn(1, V1TransactionConfig.MAX_LOADED_ACCOUNTS_DATA_SIZE)
            }
            ?: if (provisional) V1TransactionConfig.MAX_LOADED_ACCOUNTS_DATA_SIZE else null
        // A price bid is a fee per unit of the limit. Against the provisional
        // maximum it would overstate the fee the payer has to cover in the
        // simulation, so it is applied once the real limit is known.
        val price = requested.computeUnitPrice
            .takeUnless { provisional && requested.computeUnitLimit == null }

        return V1Budget(V1TransactionConfig(
            priorityFeeLamports = config.priorityFeeLamports,
            computeUnitLimit = computeUnitLimit,
            loadedAccountsDataSizeLimit = loadedLimit,
            heapSize = requested.heapSize
        ), price)
    }

    private fun buildV1(ctx: TxContext, measured: Measured?, provisional: Boolean): CompiledCandidate {
        val budget = v1Budget(ctx, measured, provisional)
        val message = V1MessageCompiler.compile(
            feePayer = ctx.feePayer,
            recentBlockhash = ctx.requireBlockhash(),
            instructions = ctx.body,
            config = budget.header,
            computeUnitPrice = budget.price,
            liftComputeBudget = false,
            limits = ctx.config.v1Limits
        )
        return CompiledCandidate.V1(message)
    }

    private fun requireFits(footprint: TransactionFootprint, config: TxConfig) {
        val maxBytes = if (footprint.version == TransactionVersion.V1)
            config.v1Limits.maxTransactionSize else footprint.version.maxTransactionSize
        val maxAccounts = if (footprint.version == TransactionVersion.V1)
            config.v1Limits.maxAccounts else TransactionPlanner.DEFAULT_MAX_ACCOUNTS
        if (footprint.serializedBytes > maxBytes || footprint.accounts > maxAccounts) {
            throw TransactionTooLargeException(
                "${footprint.version.name} requires ${footprint.serializedBytes} bytes and ${footprint.accounts} accounts " +
                    "(limits: $maxBytes bytes, $maxAccounts accounts). Use TxVersion.V1 or TxVersion.AUTO, " +
                    "or split the instruction plan."
            )
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Simulate
    // ═══════════════════════════════════════════════════════════════════════

    private suspend fun simulate(ctx: TxContext): TxResult? {
        // Unsigned bytes with zeroed signature slots; the node replaces the
        // blockhash and does not verify signatures.
        val result = engine.simulate(ctx.requireTransaction().toBase64())
        ctx.simulationResult = result
        ctx.logs = result.logs

        if (result.isError && ctx.config.requireSimulationSuccess) {
            return TxResult.SimulationFailed(
                error = result.err?.toString(),
                logs = result.logs,
                unitsConsumed = result.unitsConsumed
            )
        }
        return null
    }

    /**
     * For v1, rebuild the message with limits sized from the simulation.
     *
     * The first build carries generous limits so the simulation can run at
     * all. What gets signed carries what the transaction needs plus a
     * margin, which keeps the fee and the block space it claims honest.
     */
    private fun applyMeasuredLimits(ctx: TxContext) {
        if (ctx.transaction !is WireTransaction.V1) return
        if (!ctx.config.autoResourceLimits) return
        val requested = ctx.requestedBudget
        if (requested.computeUnitLimit != null && requested.loadedAccountsDataSizeLimit != null) return

        // A failed simulation the caller chose to ignore measured nothing
        // useful; the compiler defaults apply in that case.
        val result = ctx.simulationResult?.takeUnless { it.isError }
        val measured = result?.let { Measured(it.unitsConsumed, it.loadedAccountsDataSize) }
        val candidate = buildV1(ctx, measured, provisional = false)
        requireFits(candidate.footprint, ctx.config)
        ctx.transaction = candidate.materialize()
    }

    private class Measured(val unitsConsumed: Long?, val loadedAccountsDataSize: Long?)

    private fun withMargin(value: Long, marginPercent: Int): Long =
        value + (value * marginPercent + 99) / 100

    // ═══════════════════════════════════════════════════════════════════════
    // Sign
    // ═══════════════════════════════════════════════════════════════════════

    private suspend fun sign(ctx: TxContext) {
        val unsigned = ctx.requireTransaction()
        val signed = if (ctx.externalSign != null) {
            // External / async signing path (MWA, Seed Vault).
            //
            // The wallet is handed the full transaction with zero-filled
            // signature slots. Upstream has a known bug
            // (solana-mobile/mobile-wallet-adapter #1371) where callers
            // serialize with `requireAllSignatures=true` and fail before the
            // wallet UI even opens; emitting the zero-filled layout avoids
            // that. The slots sit where the format puts them, which for v1
            // is after the message.
            //
            // The response may be the signed transaction or a bare
            // signature; either way every signature in it is verified here,
            // so one made over the wrong bytes fails now and clearly.
            val returned = ctx.externalSign.invoke(unsigned.serialize())
            WalletSigning.accept(unsigned, returned)
        } else {
            unsigned.signedBy(ctx.signers)
        }

        val missing = signed.missingSigners()
        if (missing.isNotEmpty()) {
            throw IllegalStateException(
                "Transaction is missing signatures for: " + missing.joinToString { it.toBase58() }
            )
        }
        ctx.transaction = signed
        ctx.txBase64 = signed.toBase64()
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Send
    // ═══════════════════════════════════════════════════════════════════════

    private suspend fun send(ctx: TxContext) {
        val base64 = ctx.requireTxBase64()
        // The id is known before sending: it is the fee payer's signature.
        val expected = requireNotNull(ctx.requireTransaction().signature)
        var lastError: Throwable? = null

        for (i in 1..SAME_BYTES_SEND_ATTEMPTS) {
            val acknowledged = try {
                engine.send(base64, ctx.config.skipPreflight, ctx.minContextSlot)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                val rejection = !ctx.config.skipPreflight && isDefinitePreflightRejection(e)
                val action = submissionFailureAction(ctx.submitted, rejection,
                    e !is RpcProtocolException && isTransient(e), i < SAME_BYTES_SEND_ATTEMPTS)
                if (action == SubmissionFailureAction.REJECTED) throw e
                // Once a send may have reached the cluster, retain its ID even
                // if a later dispatch returns a definite preflight rejection.
                ctx.submitted = true
                ctx.signature = expected
                lastError = e
                if (action == SubmissionFailureAction.RECONCILE) throw UnconfirmedSendException(expected, e)
                delay(RETRY_BACKOFF_MS * i)
                continue
            }
            ctx.submitted = true
            ctx.signature = expected
            if (acknowledged != expected) {
                throw UnconfirmedSendException(expected, RpcSignatureMismatchException(expected, acknowledged))
            }
            return
        }
        throw UnconfirmedSendException(expected, lastError)
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Confirm
    // ═══════════════════════════════════════════════════════════════════════

    private suspend fun confirm(ctx: TxContext): Confirmation {
        val signature = ctx.requireSignature()
        val base64 = ctx.requireTxBase64()
        val lastValid = ctx.lastValidBlockHeight

        for (poll in 1..ctx.config.confirmMaxAttempts) {
            statusOf(signature)?.let { return it }

            if (poll % REBROADCAST_EVERY_POLLS == 0) {
                if (lastValid != null) {
                    val height = try {
                        engine.rpc.getBlockHeight("finalized")
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Throwable) {
                        null
                    }
                    if (height != null && height > lastValid) {
                        // Stop rebroadcast after finalized height passes the
                        // validity window. Missing history is not a verdict.
                        return statusOf(signature) ?: Confirmation.Expired
                    }
                }
                // Same bytes, same signature: a resend cannot double-execute.
                try {
                    engine.send(base64, skipPreflight = true, minContextSlot = ctx.minContextSlot)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Throwable) {
                    // Best effort; the poll loop decides the outcome.
                }
            }
            delay(ctx.config.confirmSleepMs)
        }
        return Confirmation.Unknown
    }

    /** Confirmed, failed on chain, or null when the cluster has no final word yet. */
    private suspend fun statusOf(signature: String): Confirmation? {
        val status = try {
            engine.rpc.getSignatureStatusesTyped(listOf(signature), searchTransactionHistory = true).firstOrNull()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            null
        } ?: return null
        if (status.isConfirmed) {
            if (status.hasError) return Confirmation.Failed(status.err.toString())
            return Confirmation.Confirmed(status.slot)
        }
        return null
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Error classification
    // ═══════════════════════════════════════════════════════════════════════

    private fun isRetryable(e: Throwable): Boolean =
        if (isDefinitePreflightRejection(e)) isBlockhashRejection(e) else isTransient(e)

    private fun preflightError(e: Throwable): kotlinx.serialization.json.JsonElement? {
        if (e !is RpcResponseException || !e.requestCorrelated || e.code != -32002) return null
        return (e.data as? JsonObject)?.get("err")?.takeUnless { it is JsonNull }
    }

    /** Only a correlated, structured simulation rejection establishes this boundary. */
    private fun isDefinitePreflightRejection(e: Throwable): Boolean {
        val error = preflightError(e)
        return error is JsonObject || (error is JsonPrimitive && error.isString)
    }

    private fun isBlockhashRejection(e: Throwable): Boolean =
        preflightError(e) == JsonPrimitive("BlockhashNotFound")

    /** A failure of the transport or the endpoint, not a verdict on the transaction. */
    private fun isTransient(e: Throwable): Boolean {
        if (e is RpcHttpException) return e.code == 429 || e.code in 500..599
        if (e is RpcResponseException && e.code == -32005) return true
        if (isDefinitePreflightRejection(e)) return false
        val msg = e.message?.lowercase() ?: return false
        return msg.contains("timeout") ||
            msg.contains("timed out") ||
            msg.contains("connection") ||
            msg.contains("429") ||
            msg.contains("too many requests") ||
            msg.contains("node is behind") ||
            msg.contains("unavailable")
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Durable nonce helpers (inline to avoid circular dep on artemis-programs)
    // ═══════════════════════════════════════════════════════════════════════

    private val SYSTEM_PROGRAM = Pubkey.fromBase58("11111111111111111111111111111111")
    // Deprecated as a sysvar but still a required account of AdvanceNonceAccount.
    private val SYSVAR_RECENT_BLOCKHASHES = Pubkey.fromBase58("SysvarRecentB1ockHashes11111111111111111111")

    /**
     * Fetch the stored nonce value from a nonce account.
     * Nonce account layout: 4 version + 4 state + 32 authority + 32 nonce + 8 fee = 80 bytes.
     * The nonce value (used as the blockhash) is at offset 40.
     */
    private suspend fun fetchNonceValue(nonceAccount: Pubkey): String {
        val data = engine.rpc.getAccountInfoBase64(nonceAccount.toBase58())
            ?: throw IllegalStateException("Nonce account ${nonceAccount.toBase58()} not found")
        if (data.size < 72) {
            throw IllegalStateException("Nonce account data too small (${data.size} bytes, expected >= 72)")
        }
        // Extract 32 bytes at offset 40, encode as base58
        val nonceBytes = data.copyOfRange(40, 72)
        return Base58.encode(nonceBytes)
    }

    /**
     * Build an AdvanceNonceAccount instruction.
     * Instruction index 4 in SystemProgram, with 3 accounts:
     *   [0] nonce account (writable)
     *   [1] RecentBlockhashes sysvar
     *   [2] nonce authority (signer)
     */
    private fun advanceNonceInstruction(nonceAccount: Pubkey, authority: Pubkey): Instruction {
        val data = ByteArray(4)
        data[0] = 0x04 // AdvanceNonceAccount instruction index
        return Instruction(
            programId = SYSTEM_PROGRAM,
            accounts = listOf(
                AccountMeta(nonceAccount, isSigner = false, isWritable = true),
                AccountMeta(SYSVAR_RECENT_BLOCKHASHES, isSigner = false, isWritable = false),
                AccountMeta(authority, isSigner = true, isWritable = false)
            ),
            data = data
        )
    }

    /** Stands in for a signer where only the fee payer's address is needed to compile. */
    private class PublicKeyOnly(override val publicKey: Pubkey) : Signer {
        override fun sign(message: ByteArray): ByteArray =
            throw IllegalStateException("This placeholder cannot sign; it only carries the fee payer address")
    }

    private companion object {
        const val RETRY_BACKOFF_MS = 300L
        const val SAME_BYTES_SEND_ATTEMPTS = 3
        const val REBROADCAST_EVERY_POLLS = 4
        /** The most a single instruction may grow one account by. */
        const val LOADED_SIZE_HEADROOM = 10_240L
    }
}

internal class ConfirmationTimeoutException(val signature: String) :
    RuntimeException("Transaction $signature was not confirmed in time")

// ═══════════════════════════════════════════════════════════════════════════════
// TxBuilder - Fluent developer-facing API
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Fluent transaction builder. This is the developer-facing API.
 *
 * ```kotlin
 * engine.builder()
 *     .add(SystemProgram.transfer(from, to, lamports))
 *     .add(MemoProgram.memo("hello"))
 *     .feePayer(wallet)
 *     .config { retries = 3 }
 *     .send(signer)
 * ```
 */
class TxBuilder internal constructor(private val engine: TxEngine, defaultConfig: TxConfig = TxConfig()) {
    private val instructions = mutableListOf<Instruction>()
    private var config = defaultConfig
    private var feePayerPubkey: Pubkey? = null
    private val signerList = mutableListOf<Signer>()
    private val lookupTables = mutableListOf<AddressLookupTableAccount>()

    /** Add a single instruction. */
    fun add(ix: Instruction): TxBuilder {
        instructions.add(ix)
        return this
    }

    /** Add multiple instructions. */
    fun add(vararg ixs: Instruction): TxBuilder {
        instructions.addAll(ixs)
        return this
    }

    /** Add a list of instructions. */
    fun addAll(ixs: List<Instruction>): TxBuilder {
        instructions.addAll(ixs)
        return this
    }

    /** Set the fee payer explicitly. */
    fun feePayer(signer: Signer): TxBuilder {
        feePayerPubkey = signer.publicKey
        if (signer !in signerList) signerList.add(0, signer)
        return this
    }

    /** Set the fee payer by pubkey (signer must still be added separately). */
    fun feePayer(pubkey: Pubkey): TxBuilder {
        feePayerPubkey = pubkey
        return this
    }

    /** Add a signer (for multisig / partial signing). */
    fun sign(signer: Signer): TxBuilder {
        if (signer !in signerList) signerList.add(signer)
        return this
    }

    /** Configure transaction execution parameters. */
    fun config(block: TxConfigBuilder.() -> Unit): TxBuilder {
        val builder = TxConfigBuilder(config)
        builder.block()
        config = builder.build()
        return this
    }

    /** Choose the transaction format. Shorthand for `config { version = ... }`. */
    fun version(version: TxVersion): TxBuilder {
        config = config.copy(version = version)
        return this
    }

    /** Add address lookup tables for v0 transaction optimization. */
    fun withLookupTables(vararg tables: AddressLookupTableAccount): TxBuilder {
        lookupTables.addAll(tables)
        return this
    }

    /**
     * Execute the transaction through the pipeline.
     * If no signer has been added yet, uses the provided signer as both fee payer and signer.
     */
    suspend fun send(signer: Signer): TxResult {
        if (signer !in signerList) signerList.add(signer)
        val feePayer = feePayerPubkey ?: signer.publicKey
        return engine.execute(instructions, signerList, feePayer, config, lookupTables)
    }

    /**
     * Execute using previously added signers (via [sign] or [feePayer]).
     */
    suspend fun send(): TxResult {
        require(signerList.isNotEmpty()) { "At least one signer is required. Use send(signer) or call sign(signer) first." }
        val feePayer = feePayerPubkey ?: signerList.first().publicKey
        return engine.execute(instructions, signerList, feePayer, config, lookupTables)
    }

    /**
     * Build the unsigned transaction without sending it. Needs a fee payer
     * set through [feePayer] or a signer added through [sign].
     */
    suspend fun buildUnsigned(): WireTransaction {
        val feePayer = feePayerPubkey ?: signerList.firstOrNull()?.publicKey
            ?: throw IllegalArgumentException("A fee payer is required. Call feePayer(...) first.")
        return engine.buildUnsigned(instructions, feePayer, config, lookupTables)
    }
}

/**
 * Mutable builder for [TxConfig] - used inside [TxBuilder.config] blocks.
 */
class TxConfigBuilder internal constructor(base: TxConfig) {
    var simulate: Boolean = base.simulate
    var requireSimulationSuccess: Boolean = base.requireSimulationSuccess
    var awaitConfirmation: Boolean = base.awaitConfirmation
    var retries: Int = base.retries
    var skipPreflight: Boolean = base.skipPreflight
    var computeUnitLimit: Int? = base.computeUnitLimit
    var computeUnitPrice: Long? = base.computeUnitPrice
    var commitment: String = base.commitment
    var confirmMaxAttempts: Int = base.confirmMaxAttempts
    var confirmSleepMs: Long = base.confirmSleepMs
    var durableNonce: Pubkey? = base.durableNonce
    var nonceAuthority: Pubkey? = base.nonceAuthority
    var version: TxVersion = base.version
    var priorityFeeLamports: Long? = base.priorityFeeLamports
    var loadedAccountsDataSizeLimit: Int? = base.loadedAccountsDataSizeLimit
    var autoResourceLimits: Boolean = base.autoResourceLimits
    var resourceLimitMarginPercent: Int = base.resourceLimitMarginPercent
    var allowedTransactionVersions: Set<TransactionVersion> = base.allowedTransactionVersions
    var v1Limits: V1Limits = base.v1Limits
    var preferV1: Boolean = base.preferV1
    var verifyWalletSubmission: Boolean = base.verifyWalletSubmission

    internal fun build(): TxConfig = TxConfig(
        simulate = simulate,
        requireSimulationSuccess = requireSimulationSuccess,
        awaitConfirmation = awaitConfirmation,
        retries = retries,
        skipPreflight = skipPreflight,
        computeUnitLimit = computeUnitLimit,
        computeUnitPrice = computeUnitPrice,
        commitment = commitment,
        confirmMaxAttempts = confirmMaxAttempts,
        confirmSleepMs = confirmSleepMs,
        durableNonce = durableNonce,
        nonceAuthority = nonceAuthority,
        version = version,
        priorityFeeLamports = priorityFeeLamports,
        loadedAccountsDataSizeLimit = loadedAccountsDataSizeLimit,
        autoResourceLimits = autoResourceLimits,
        resourceLimitMarginPercent = resourceLimitMarginPercent,
        allowedTransactionVersions = allowedTransactionVersions,
        v1Limits = v1Limits,
        preferV1 = preferV1,
        verifyWalletSubmission = verifyWalletSubmission
    )
}

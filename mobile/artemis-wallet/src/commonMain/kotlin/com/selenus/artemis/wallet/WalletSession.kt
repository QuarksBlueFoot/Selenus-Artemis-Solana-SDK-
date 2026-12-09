package com.selenus.artemis.wallet

import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.vtx.TransactionExecutionException
import com.selenus.artemis.vtx.TxConfig
import com.selenus.artemis.vtx.TxEngine
import com.selenus.artemis.vtx.TxPrepareResult
import com.selenus.artemis.vtx.TxResult
import com.selenus.artemis.vtx.TxVersion
import com.selenus.artemis.vtx.UnsupportedTransactionVersionException
import com.selenus.artemis.vtx.UnconfirmedSendException
import com.selenus.artemis.vtx.WalletSubmissionIntegrityException
import com.selenus.artemis.vtx.WireTransaction
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/**
 * WalletSession - Unified signing session for any wallet type.
 *
 * This is the "one interface, any wallet, zero mental overhead" abstraction.
 * Devs never care what wallet type is being used - MWA, Seed Vault, or local
 * keypair all look the same.
 *
 * ```kotlin
 * // Create from keypair (dev mode)
 * val session = WalletSession.local(keypair, txEngine)
 *
 * // Create from WalletAdapter (mobile)
 * val session = WalletSession.fromAdapter(mwaAdapter, txEngine)
 *
 * // Use identically regardless of source:
 * val result = session.send(transferIx)
 * val result = session.sendBatch(listOf(ix1, ix2))
 * val sig = session.signMessage(message)
 * ```
 */
class WalletSession private constructor(
    private val strategy: SignerStrategy,
    private val txEngine: TxEngine?
) {
    /** The public key of the connected wallet. */
    val publicKey: Pubkey get() = strategy.publicKey

    /**
     * Send a single instruction through the transaction pipeline.
     */
    suspend fun send(
        ix: Instruction,
        config: TxConfig = TxConfig(version = TxVersion.AUTO, preferV1 = true)
    ): TxResult {
        requireEngine()
        return executeWithStrategy(listOf(ix), config)
    }

    /**
     * Send multiple instructions as a single transaction.
     */
    suspend fun sendBatch(
        instructions: List<Instruction>,
        config: TxConfig = TxConfig(version = TxVersion.AUTO, preferV1 = true)
    ): TxResult {
        requireEngine()
        return executeWithStrategy(instructions, config)
    }

    /**
     * Get the underlying Signer for use with TxBuilder or other APIs.
     * Throws for adapter-backed wallets where sync signing is not possible.
     */
    fun signer(): Signer = strategy.asSigner()

    /**
     * Sign an arbitrary off-chain message.
     */
    suspend fun signMessage(message: ByteArray): ByteArray {
        return strategy.signMessage(message)
    }

    /**
     * Send SOL to a recipient.
     *
     * @param to Recipient's public key
     * @param lamports Amount in lamports (1 SOL = 1_000_000_000 lamports)
     * @param config Transaction configuration
     */
    suspend fun sendSol(
        to: Pubkey,
        lamports: Long,
        config: TxConfig = TxConfig(version = TxVersion.AUTO, preferV1 = true)
    ): TxResult {
        requireEngine()
        val ix = systemTransfer(publicKey, to, lamports)
        return executeWithStrategy(listOf(ix), config)
    }

    /**
     * Send SPL tokens to a recipient's token account.
     *
     * @param source Source token account
     * @param destination Destination token account
     * @param amount Token amount (in smallest units)
     * @param config Transaction configuration
     */
    suspend fun sendToken(
        source: Pubkey,
        destination: Pubkey,
        amount: Long,
        config: TxConfig = TxConfig(version = TxVersion.AUTO, preferV1 = true)
    ): TxResult {
        requireEngine()
        val ix = tokenTransfer(source, destination, publicKey, amount)
        return executeWithStrategy(listOf(ix), config)
    }

    private suspend fun executeWithStrategy(
        instructions: List<Instruction>,
        config: TxConfig
    ): TxResult {
        val engine = requireEngine()
        return when (strategy) {
            is SignerStrategy.Adapter -> {
                val capabilities = strategy.capabilities()
                val negotiated = config.copy(
                    allowedTransactionVersions = config.allowedTransactionVersions intersect capabilities.supportedTransactionVersions
                )
                try {
                    negotiated.requireSupportedVersion()
                } catch (e: UnsupportedTransactionVersionException) {
                    return TxResult.SendFailed(e, attempts = 0)
                }
                if (strategy.sendsThroughWallet(capabilities)) {
                    sendThroughWallet(engine, strategy, instructions, negotiated)
                } else if (capabilities.supportsSignTransactions) {
                    engine.execute(
                        instructions,
                        strategy.publicKey,
                        externalSign = { unsignedTx -> strategy.signTransaction(unsignedTx) },
                        negotiated
                    )
                } else {
                    TxResult.SendFailed(IllegalStateException("Wallet does not support an enabled transaction signing method"), attempts = 0)
                }
            }
            else -> engine.execute(instructions, strategy.asSigner(), config)
        }
    }

    /**
     * MWA 2 path: the engine builds, simulates and sizes the transaction,
     * and the wallet signs and submits it with sign_and_send_transactions.
     * The wallet is told the slot the transaction was built against, so its
     * RPC does not reject a blockhash it has not seen yet. Confirmation is
     * read back by signature, since the wallet may have changed the
     * transaction before sending it.
     */
    private suspend fun sendThroughWallet(
        engine: TxEngine,
        strategy: SignerStrategy.Adapter,
        instructions: List<Instruction>,
        config: TxConfig
    ): TxResult {
        val prepared = try {
            when (val result = engine.prepare(instructions, strategy.publicKey, config)) {
                is TxPrepareResult.SimulationFailed -> return TxResult.SimulationFailed(result.error, result.logs, result.unitsConsumed)
                is TxPrepareResult.Ready -> result
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: IllegalArgumentException) {
            return TxResult.SendFailed(e, attempts = 0)
        }
        val sent = try {
            strategy.signAndSend(
                prepared.transaction.serialize(),
                SendTransactionOptions(
                    minContextSlot = prepared.minContextSlot,
                    skipPreflight = config.skipPreflight,
                    waitForConfirmation = false
                )
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return TxResult.SendFailed(e, attempts = 1)
        }
        if (sent.error != null) {
            val cause = IllegalStateException(sent.error)
            val error = if (sent.signature.isNotEmpty()) UnconfirmedSendException(sent.signature, cause) else cause
            return TxResult.SendFailed(error, attempts = 1)
        }
        if (sent.signature.isEmpty()) {
            return TxResult.SendFailed(IllegalStateException("The wallet did not return a signature"), attempts = 1)
        }
        val logs = prepared.simulation?.logs
        if (config.verifyWalletSubmission) {
            return verifyWalletReceipt(engine, prepared, sent.signature, config)
        }
        if (!config.awaitConfirmation) {
            return TxResult.Success(sent.signature, attempts = 1, simulationLogs = logs, version = prepared.transaction.version)
        }
        repeat(config.confirmMaxAttempts) {
            val status = try {
                engine.rpc.getSignatureStatusesTyped(listOf(sent.signature)).firstOrNull()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            if (status != null) {
                if (status.hasError) {
                    return TxResult.SendFailed(TransactionExecutionException(sent.signature, status.err.toString()), attempts = 1)
                }
                if (status.isConfirmed) {
                    return TxResult.Success(sent.signature, attempts = 1, simulationLogs = logs, version = prepared.transaction.version)
                }
            }
            delay(config.confirmSleepMs)
        }
        return TxResult.ConfirmationFailed(sent.signature, attempts = 1)
    }

    /**
     * A confirmed base64 receipt establishes both the actual signed message
     * and its execution outcome, without a separate signature-status poll.
     * Missing receipts are retried read-only. Never broadcast a replacement.
     */
    private suspend fun verifyWalletReceipt(
        engine: TxEngine,
        prepared: TxPrepareResult.Ready,
        signature: String,
        config: TxConfig
    ): TxResult {
        fun failure(reason: WalletSubmissionIntegrityException.Reason): TxResult =
            TxResult.SendFailed(WalletSubmissionIntegrityException(signature, reason), attempts = 1)

        repeat(config.confirmMaxAttempts) { poll ->
            val receipt = try {
                engine.rpc.getTransaction(signature, commitment = "confirmed", encoding = "base64")
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            if (receipt != null) {
                val encoded = receipt["transaction"] as? JsonArray
                val payload = encoded?.getOrNull(0) as? JsonPrimitive
                val encoding = encoded?.getOrNull(1) as? JsonPrimitive
                val actual = if (payload?.isString == true && encoding?.content == "base64") {
                    try {
                        WireTransaction.decodeBase64(payload.content)
                    } catch (_: Exception) {
                        null
                    }
                } else null
                if (actual == null || actual.signature != signature || !actual.verifySignatures()) {
                    return failure(WalletSubmissionIntegrityException.Reason.INVALID_RECEIPT)
                }
                if (!actual.messageBytes.contentEquals(prepared.transaction.messageBytes)) {
                    return failure(WalletSubmissionIntegrityException.Reason.MESSAGE_MISMATCH)
                }
                val meta = receipt["meta"] as? JsonObject
                val executionError = meta?.get("err")
                if (executionError != null) {
                    if (executionError !is JsonNull) {
                        return TxResult.SendFailed(TransactionExecutionException(signature, executionError.toString()), attempts = 1)
                    }
                    return TxResult.Success(signature, attempts = 1,
                        simulationLogs = prepared.simulation?.logs,
                        version = actual.version, walletMessageVerified = true)
                }
            }
            if (poll + 1 < config.confirmMaxAttempts) delay(config.confirmSleepMs)
        }
        return failure(WalletSubmissionIntegrityException.Reason.RECEIPT_UNAVAILABLE)
    }

    private fun requireEngine(): TxEngine = requireNotNull(txEngine) {
        "TxEngine is required for send operations. Create WalletSession with a TxEngine."
    }

    companion object {
        /**
         * Create a session from a local keypair (dev mode / server-side).
         */
        fun local(keypair: Keypair, txEngine: TxEngine? = null): WalletSession {
            return WalletSession(SignerStrategy.Local(keypair), txEngine)
        }

        /**
         * Create a session from a WalletAdapter (MWA, Seed Vault, or any adapter).
         */
        fun fromAdapter(adapter: WalletAdapter, txEngine: TxEngine? = null): WalletSession {
            return WalletSession(SignerStrategy.Adapter(adapter), txEngine)
        }

        /**
         * Like [fromAdapter], choosing how transactions reach the cluster.
         * With [sendThroughWallet] (the default for [fromAdapter]) a wallet
         * that supports sign_and_send_transactions submits them itself, as
         * MWA 2 recommends; without it the wallet only signs and the engine
         * sends.
         */
        fun fromAdapter(adapter: WalletAdapter, txEngine: TxEngine?, sendThroughWallet: Boolean): WalletSession {
            return WalletSession(SignerStrategy.Adapter(adapter, sendThroughWallet), txEngine)
        }

        /**
         * Create a session from a raw Signer.
         */
        fun fromSigner(signer: Signer, txEngine: TxEngine? = null): WalletSession {
            return WalletSession(SignerStrategy.Raw(signer), txEngine)
        }
    }
}

/**
 * Signing strategy - internal abstraction that normalizes different wallet types.
 *
 * Each variant adapts a different signing source into the common `Signer` interface
 * used by TxEngine. This is the strategy pattern that makes WalletSession work.
 */
sealed class SignerStrategy {
    abstract val publicKey: Pubkey

    /** Convert this strategy to a standard Signer for use with TxEngine. */
    abstract fun asSigner(): Signer

    /** Sign an arbitrary off-chain message. */
    abstract suspend fun signMessage(message: ByteArray): ByteArray

    /**
     * Local keypair signer - for dev mode, server-side, and testing.
     */
    class Local(private val keypair: Keypair) : SignerStrategy() {
        override val publicKey: Pubkey = keypair.publicKey

        override fun asSigner(): Signer = keypair

        override suspend fun signMessage(message: ByteArray): ByteArray =
            keypair.sign(message)
    }

    /**
     * WalletAdapter-based signer - wraps MWA, Seed Vault, or any WalletAdapter.
     *
     * This bridges the WalletAdapter interface (async, request-based) to the
     * Signer interface (sync, direct) that TxEngine expects.
     */
    class Adapter(
        private val adapter: WalletAdapter,
        private val preferWalletSend: Boolean = true
    ) : SignerStrategy() {
        override val publicKey: Pubkey = adapter.publicKey

        /** Whether transactions go through the wallet's sign_and_send_transactions. */
        internal suspend fun capabilities(): WalletCapabilities = adapter.getCapabilities()

        internal fun sendsThroughWallet(capabilities: WalletCapabilities): Boolean =
            preferWalletSend && adapter is WalletAdapterSignAndSend && capabilities.supportsSignAndSend

        internal suspend fun signAndSend(transaction: ByteArray, options: SendTransactionOptions): SendTransactionResult =
            (adapter as WalletAdapterSignAndSend).signAndSendTransaction(transaction, options)

        override fun asSigner(): Signer = object : Signer {
            override val publicKey: Pubkey = adapter.publicKey
            override fun sign(message: ByteArray): ByteArray {
                // WalletAdapter.signMessage is suspend, but Signer.sign is not.
                // For adapter-based signing, use WalletSession.send() which
                // routes through TxEngine's external signing path.
                throw UnsupportedOperationException(
                    "Adapter-based signing requires async flow. Use WalletSession.send() instead."
                )
            }
        }

        override suspend fun signMessage(message: ByteArray): ByteArray =
            adapter.signMessage(message, SignTxRequest(purpose = "signMessage"))

        /** Sign a serialized transaction via the adapter (MWA sign_transactions / Seed Vault). */
        suspend fun signTransaction(transactionBytes: ByteArray): ByteArray =
            adapter.signMessage(transactionBytes, SignTxRequest(purpose = "signTransaction"))
    }

    /**
     * Raw Signer wrapper - for any existing Signer implementation.
     */
    class Raw(private val signer: Signer) : SignerStrategy() {
        override val publicKey: Pubkey = signer.publicKey

        override fun asSigner(): Signer = signer

        override suspend fun signMessage(message: ByteArray): ByteArray =
            signer.sign(message)
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Inline instruction helpers (avoids circular dep on artemis-programs)
// ═══════════════════════════════════════════════════════════════════════════════

private val SYSTEM_PROGRAM = Pubkey.fromBase58("11111111111111111111111111111111")
private val TOKEN_PROGRAM = Pubkey.fromBase58("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")

/** SystemProgram.transfer instruction (index 2). */
private fun systemTransfer(from: Pubkey, to: Pubkey, lamports: Long): Instruction {
    val data = ByteArray(12)
    // Instruction index 2 = Transfer (little-endian u32)
    data[0] = 0x02
    // lamports as little-endian u64
    for (i in 0..7) data[i + 4] = ((lamports shr (i * 8)) and 0xFF).toByte()
    return Instruction(
        programId = SYSTEM_PROGRAM,
        accounts = listOf(
            AccountMeta(from, isSigner = true, isWritable = true),
            AccountMeta(to, isSigner = false, isWritable = true)
        ),
        data = data
    )
}

/** TokenProgram.transfer instruction (index 3). */
private fun tokenTransfer(source: Pubkey, destination: Pubkey, owner: Pubkey, amount: Long): Instruction {
    val data = ByteArray(9)
    data[0] = 0x03 // Transfer instruction index
    for (i in 0..7) data[i + 1] = ((amount shr (i * 8)) and 0xFF).toByte()
    return Instruction(
        programId = TOKEN_PROGRAM,
        accounts = listOf(
            AccountMeta(source, isSigner = false, isWritable = true),
            AccountMeta(destination, isSigner = false, isWritable = true),
            AccountMeta(owner, isSigner = true, isWritable = false)
        ),
        data = data
    )
}

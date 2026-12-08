package com.selenus.artemis.vtx

import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcHttpException
import com.selenus.artemis.rpc.RpcProtocolException
import com.selenus.artemis.rpc.RpcResponseException
import com.selenus.artemis.runtime.Pubkey
import kotlinx.coroutines.CancellationException

/** A compiled message and its complete, address-keyed signature-slot map. */
data class CompiledSigningInput(
    val messageBytes: ByteArray,
    val signatures: Map<Pubkey, ByteArray?>
)

enum class CompiledSubmissionState {
    ACKNOWLEDGED,
    UNCERTAIN,
    NOT_ATTEMPTED
}

/**
 * The signature is known before submission, including on uncertain outcomes.
 *
 * [error] says why an outcome is [CompiledSubmissionState.UNCERTAIN]: what
 * the node answered, or what went wrong reaching it. A node's refusal is
 * still reported as uncertain, because an earlier delivery of the same
 * bytes may have been accepted; check [signature] on chain before deciding.
 */
data class CompiledSubmissionOutcome(
    val signature: String,
    val state: CompiledSubmissionState,
    val error: Throwable? = null
) {
    /**
     * [error] in a form that is safe to log or pass across a bridge. Only a
     * node's own answer and this SDK's protocol checks keep their message;
     * a transport failure is named by its type, because its message can
     * contain the RPC URL and with it an API key.
     */
    val errorInfo: CompiledSubmissionErrorInfo?
        get() = when (val e = error) {
            null -> null
            is RpcResponseException -> CompiledSubmissionErrorInfo(CompiledSubmissionErrorKind.RPC, e.code, e.rpcMessage)
            is RpcProtocolException ->
                CompiledSubmissionErrorInfo(CompiledSubmissionErrorKind.PROTOCOL, null, e.message ?: "Invalid RPC response")
            is RpcHttpException -> CompiledSubmissionErrorInfo(CompiledSubmissionErrorKind.HTTP, e.code, "HTTP ${e.code}")
            else -> CompiledSubmissionErrorInfo(
                CompiledSubmissionErrorKind.TRANSPORT, null, e::class.simpleName ?: "Transport failure"
            )
        }
}

enum class CompiledSubmissionErrorKind {
    /** The node answered with a JSON-RPC error; [CompiledSubmissionErrorInfo.code] is its code. */
    RPC,
    /** The endpoint answered with a non-2xx status; [CompiledSubmissionErrorInfo.code] is the status. */
    HTTP,
    /** An answer arrived but was not a valid acknowledgement of this transaction. */
    PROTOCOL,
    /** No answer arrived: a timeout, a dropped connection, a DNS failure. */
    TRANSPORT
}

data class CompiledSubmissionErrorInfo(
    val kind: CompiledSubmissionErrorKind,
    val code: Int?,
    val message: String
)

/**
 * Submit exactly the signed messages supplied by a caller. The whole batch
 * is structurally and cryptographically checked before the first RPC send.
 * This path never obtains a new blockhash, requests another signature, or
 * converts a failure into a new transaction.
 */
class CompiledTransactionSubmission(private val rpc: RpcApi) {
    suspend fun submit(
        inputs: List<CompiledSigningInput>,
        signer: Pubkey,
        minContextSlot: Long? = null
    ): List<CompiledSubmissionOutcome> {
        require(minContextSlot == null || minContextSlot >= 0) { "Invalid minimum context slot" }
        val prepared = inputs.map { input ->
            val tx = WalletSigning.preparePartialSigning(input.messageBytes, input.signatures, signer)
            require(tx.isFullySigned) { "Every required signature must be present before submission" }
            Prepared(requireNotNull(tx.signature), tx.toBase64())
        }
        val outcomes = ArrayList<CompiledSubmissionOutcome>(prepared.size)
        var stopped = false
        for (tx in prepared) {
            if (stopped) {
                outcomes.add(CompiledSubmissionOutcome(tx.signature, CompiledSubmissionState.NOT_ATTEMPTED))
                continue
            }
            val error: Throwable? = try {
                val acknowledged = rpc.sendTransactionAtContext(tx.base64, minContextSlot)
                if (acknowledged == tx.signature) null
                else RpcProtocolException("sendTransaction acknowledged a different signature")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                e
            }
            if (error != null) stopped = true
            outcomes.add(CompiledSubmissionOutcome(
                tx.signature,
                if (error == null) CompiledSubmissionState.ACKNOWLEDGED else CompiledSubmissionState.UNCERTAIN,
                error
            ))
        }
        return outcomes
    }

    private data class Prepared(val signature: String, val base64: String)
}

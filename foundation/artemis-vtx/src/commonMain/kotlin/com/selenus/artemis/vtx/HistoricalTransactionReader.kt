package com.selenus.artemis.vtx

import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcProtocolException
import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.TransactionVersion
import kotlinx.serialization.json.*

enum class HistoricalExecutionOutcome { SUCCEEDED, FAILED, METADATA_UNAVAILABLE }

sealed class HistoricalTransactionResult {
    /** This RPC cannot return the transaction at the requested commitment. Not proof of non-inclusion. */
    data class NotFound(val signature: String) : HistoricalTransactionResult()
    data class Found(val receipt: HistoricalTransactionReceipt) : HistoricalTransactionResult()
}

/**
 * An RPC-reported receipt with verified transaction signatures, not a proof
 * of inclusion or authenticity of metadata. Lookup addresses and execution
 * metadata are supplied by the RPC. Keep the exposed transaction bytes stable.
 */
class HistoricalTransactionReceipt internal constructor(
    val transaction: WireTransaction,
    val slot: ULong,
    val metadata: JsonObject?,
    val executionError: JsonElement?,
    val feeLamports: ULong?,
    val computeUnitsConsumed: ULong?,
    val accounts: List<HistoricalAccount>?
) {
    val executionOutcome: HistoricalExecutionOutcome get() = when {
        metadata == null -> HistoricalExecutionOutcome.METADATA_UNAVAILABLE
        executionError is JsonNull -> HistoricalExecutionOutcome.SUCCEEDED
        else -> HistoricalExecutionOutcome.FAILED
    }

    /** Null when a V0 message requires historical addresses the RPC did not supply. */
    fun inspectInstructions(): List<HistoricalInstruction>? =
        accounts?.let { HistoricalAccountLayout.inspect(it, transaction.instructions) }

    /** Compare signed message bytes, not a recompiled instruction list. */
    fun matchesMessage(expectedMessage: ByteArray): Boolean =
        transaction.messageBytes.contentEquals(expectedMessage)
}

/**
 * Read legacy, V0 or V1 history in one getTransaction request. Historical
 * V0 lookup accounts come from receipt metadata, never today's ALT contents.
 * The wire byte cap is a local read bound, not an activated network limit.
 */
class HistoricalTransactionReader(
    private val rpc: RpcApi,
    private val maxWireBytes: Int = TransactionVersion.V1.maxTransactionSize
) {
    init {
        require(maxWireBytes in 1..65_536) { "Invalid historical wire read bound" }
    }

    suspend fun fetch(signature: String, commitment: String = "confirmed"): HistoricalTransactionResult {
        require(commitment == "confirmed" || commitment == "finalized") { "Historical commitment must be confirmed or finalized" }
        require(signature.length in 64..88 && Base58.decode(signature).size == WireTransaction.SIGNATURE_LENGTH) {
            "Invalid transaction signature"
        }
        val result = rpc.getTransactionOrNull(signature, commitment, "base64")
            ?: return HistoricalTransactionResult.NotFound(signature)
        return HistoricalTransactionResult.Found(decode(signature, result))
    }

    /** Inspect a raw base64 getTransaction result obtained from a trusted source. */
    fun decode(signature: String, result: JsonObject): HistoricalTransactionReceipt {
        try {
            val tuple = result["transaction"] as? JsonArray
                ?: throw RpcProtocolException("Expected historical transaction tuple")
            require(tuple.size == 2) { "Invalid historical transaction tuple length" }
            val encoded = requiredString(tuple[0], "transaction")
            require(requiredString(tuple[1], "encoding") == "base64") { "Expected base64 transaction encoding" }
            require(encoded.length <= ((maxWireBytes + 2) / 3) * 4) { "Historical transaction exceeds read bound" }
            val bytes = PlatformBase64.decode(encoded)
            require(bytes.size <= maxWireBytes) { "Historical transaction exceeds read bound" }
            val tx = WireTransaction.decode(bytes)
            // Check declared version when present; older historical responses may omit it.
            result["version"]?.let { value ->
                val token = value as? JsonPrimitive ?: throw RpcProtocolException("Invalid historical version")
                require(when (tx.version) {
                    TransactionVersion.LEGACY -> token.isString && token.content == "legacy"
                    TransactionVersion.V0 -> !token.isString && token.content == "0"
                    TransactionVersion.V1 -> !token.isString && token.content == "1"
                }) { "Historical transaction version mismatch" }
            }
            require(tx.signature == signature && tx.isFullySigned && tx.verifySignatures()) {
                "Historical transaction signature verification failed"
            }
            val slot = unsigned(result["slot"], "slot")
            val metadata = when (val value = result["meta"]) {
                JsonNull -> null
                is JsonObject -> value
                else -> throw RpcProtocolException("Missing or invalid historical metadata")
            }
            val error = metadata?.let {
                val value = it["err"] ?: throw RpcProtocolException("Missing historical execution outcome")
                require(value is JsonNull || value is JsonObject ||
                    (value is JsonPrimitive && value.isString)) { "Invalid historical execution outcome" }
                value
            }
            val loaded = metadata?.get("loadedAddresses")?.takeUnless { it is JsonNull }?.let {
                val addresses = it as? JsonObject ?: throw RpcProtocolException("Invalid historical loaded addresses")
                HistoricalLoadedAddresses(keys(addresses["writable"]), keys(addresses["readonly"]))
            }
            val accounts = HistoricalAccountLayout.resolve(tx.header, tx.staticAccountKeys, tx.addressTableLookups,
                tx.instructions, loaded)
            return HistoricalTransactionReceipt(tx, slot, metadata, error,
                optionalUnsigned(metadata?.get("fee"), "fee"),
                optionalUnsigned(metadata?.get("computeUnitsConsumed"), "computeUnitsConsumed"), accounts)
        } catch (_: IllegalArgumentException) {
            throw RpcProtocolException("Invalid historical transaction or metadata")
        } catch (_: IndexOutOfBoundsException) {
            throw RpcProtocolException("Truncated historical transaction")
        }
    }

    private fun keys(value: JsonElement?): List<Pubkey> {
        val array = value as? JsonArray ?: throw RpcProtocolException("Expected historical loaded-address list")
        require(array.size <= 256) { "Too many historical loaded addresses" }
        return array.map {
            val address = requiredString(it, "loaded address")
            require(address.length in 32..44) { "Invalid historical public key length" }
            Pubkey.fromBase58(address).also { key -> require(key.toBase58() == address) { "Noncanonical historical public key" } }
        }
    }

    private fun requiredString(value: JsonElement?, field: String): String {
        val token = value as? JsonPrimitive
        if (token == null || !token.isString) throw RpcProtocolException("Invalid historical $field")
        return token.content
    }

    private fun optionalUnsigned(value: JsonElement?, field: String): ULong? =
        if (value == null || value is JsonNull) null else unsigned(value, field)

    private fun unsigned(value: JsonElement?, field: String): ULong {
        val token = value as? JsonPrimitive ?: throw RpcProtocolException("Invalid historical $field")
        val decimal = token.content
        if (token.isString || decimal.length !in 1..20 || decimal.any { it !in '0'..'9' }) {
            throw RpcProtocolException("Invalid historical $field")
        }
        return decimal.toULongOrNull() ?: throw RpcProtocolException("Historical $field exceeds u64")
    }
}

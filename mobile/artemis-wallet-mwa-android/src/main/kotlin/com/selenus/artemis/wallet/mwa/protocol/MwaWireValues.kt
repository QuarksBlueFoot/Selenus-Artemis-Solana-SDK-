package com.selenus.artemis.wallet.mwa.protocol

import java.util.Base64

/** Transaction capability tokens, independent of MWA session protocol versions. */
enum class MwaTransactionFormat(val wireValue: Any) {
    LEGACY("legacy"), V0(0), V1(1);

    companion object {
        /** Unknown future tokens are not aliases for any supported format. */
        fun fromWireValue(value: Any?): MwaTransactionFormat? = when (value) {
            "legacy" -> LEGACY
            0, 0L, "0" -> V0
            1, 1L, "1" -> V1
            else -> null
        }
    }
}

/** Strict, bounded conversion at the wallet RPC signature boundary. */
object MwaSignatureCodec {
    private val decoder = Base64.getDecoder()
    private val encoder = Base64.getEncoder()
    private val unpaddedEncoder = encoder.withoutPadding()

    /** Read a 64-byte transaction signature in canonical RFC 4648 Base64. */
    fun decode(value: String): ByteArray {
        require(value.length == 88 || value.length == 86) { "Invalid MWA signature length" }
        val bytes = decoder.decode(value)
        require(bytes.size == 64 && bytes.any { it != 0.toByte() }) { "Invalid MWA signature" }
        val canonical = if (value.length == 88) encoder.encodeToString(bytes) else unpaddedEncoder.encodeToString(bytes)
        require(value == canonical) { "Noncanonical MWA signature encoding" }
        return bytes
    }

    /** Preserve response order and reject missing or extra signatures. */
    fun decodeBatch(values: List<String>, expectedCount: Int): List<ByteArray> {
        require(expectedCount >= 0 && values.size == expectedCount) { "Wallet returned an unexpected signature count" }
        return values.map(::decode)
    }
}

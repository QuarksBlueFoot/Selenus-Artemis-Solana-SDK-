package com.selenus.artemis.tx

/** Canonical Solana compact-u16. One to three bytes, with no alias encodings. */
object ShortVec {
    const val MAX_BYTES: Int = 3

    fun encodedSize(value: Int): Int {
        require(value in 0..0xffff) { "compact-u16 out of range: $value" }
        return when {
            value < 128 -> 1
            value < 16384 -> 2
            else -> 3
        }
    }

    fun encodeLen(len: Int): ByteArray =
        ByteArray(encodedSize(len)).also { encodeLenInto(len, it, 0) }

    /** Write directly into a caller-owned buffer. Returns the bytes written. */
    fun encodeLenInto(len: Int, destination: ByteArray, offset: Int): Int {
        val size = encodedSize(len)
        require(offset >= 0 && offset <= destination.size - size) { "compact-u16 output range out of bounds" }
        var remaining = len
        for (i in 0 until size) {
            val continuation = if (i + 1 < size) 0x80 else 0
            destination[offset + i] = ((remaining and 0x7f) or continuation).toByte()
            remaining = remaining ushr 7
        }
        return size
    }

    fun decodeLen(bytes: ByteArray): Pair<Int, Int> = decodeLen(bytes, 0, bytes.size)

    fun decodeLen(bytes: ByteArray, offset: Int): Pair<Int, Int> =
        decodeLen(bytes, offset, bytes.size)

    /** Read within an exclusive end offset, never into the following field. */
    fun decodeLen(bytes: ByteArray, offset: Int, endOffset: Int): Pair<Int, Int> {
        require(offset >= 0 && endOffset in offset..bytes.size) { "compact-u16 input range out of bounds" }
        var value = 0
        for (i in 0 until MAX_BYTES) {
            require(i < endOffset - offset) { "Truncated compact-u16 at offset $offset" }
            val octet = bytes[offset + i].toInt() and 0xff
            if (i == 2) require(octet <= 3) { "compact-u16 overflow at offset $offset" }
            value = value or ((octet and 0x7f) shl (7 * i))
            if (octet and 0x80 == 0) {
                require(i == 0 || octet != 0) { "Noncanonical compact-u16 at offset $offset" }
                return value to (i + 1)
            }
        }
        throw IllegalArgumentException("Overlong compact-u16 at offset $offset")
    }
}

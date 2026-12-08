package com.selenus.artemis.runtime

/**
 * Read-only, bounded view of caller-owned bytes. Slices share the backing
 * array; no payload is copied until [copyBytes] or [copyInto] is requested.
 * Keep the backing bytes stable while parsing or retaining a validated view.
 * Use [snapshot] to isolate a view from subsequent caller mutations.
 */
class WireView private constructor(
    private val source: ByteArray,
    private val start: Int,
    val size: Int
) {
    private fun checkRange(offset: Int, length: Int) {
        require(offset >= 0 && length >= 0 && offset <= size - length) {
            "Wire range outside view: offset=$offset length=$length size=$size"
        }
    }

    operator fun get(offset: Int): Byte {
        checkRange(offset, 1)
        return source[start + offset]
    }

    fun u8(offset: Int): Int = get(offset).toInt() and 255

    fun u16(offset: Int): Int {
        checkRange(offset, 2)
        val p = start + offset
        return (source[p].toInt() and 255) or ((source[p + 1].toInt() and 255) shl 8)
    }

    fun u32(offset: Int): UInt {
        checkRange(offset, 4)
        val p = start + offset
        var value = 0u
        for (i in 0 until 4) value = value or ((source[p + i].toUInt() and 255u) shl (8 * i))
        return value
    }

    fun u64(offset: Int): ULong {
        checkRange(offset, 8)
        val p = start + offset
        var value = 0uL
        for (i in 0 until 8) value = value or ((source[p + i].toULong() and 255uL) shl (8 * i))
        return value
    }

    fun i64(offset: Int): Long = u64(offset).toLong()

    fun bool(offset: Int): Boolean = when (val value = u8(offset)) {
        0 -> false
        1 -> true
        else -> throw IllegalArgumentException("Invalid wire boolean: $value")
    }

    fun slice(offset: Int, length: Int): WireView {
        checkRange(offset, length)
        return WireView(source, start + offset, length)
    }

    fun isZero(): Boolean {
        for (i in start until start + size) if (source[i] != 0.toByte()) return false
        return true
    }

    fun contentEquals(other: WireView): Boolean {
        if (size != other.size) return false
        for (i in 0 until size) if (source[start + i] != other.source[other.start + i]) return false
        return true
    }

    fun copyBytes(): ByteArray = source.copyOfRange(start, start + size)

    fun copyInto(destination: ByteArray, destinationOffset: Int = 0) {
        require(destinationOffset >= 0 && destinationOffset <= destination.size - size) {
            "Destination outside buffer"
        }
        source.copyInto(destination, destinationOffset, start, start + size)
    }

    fun snapshot(): WireView = borrow(copyBytes())

    companion object {
        fun borrow(source: ByteArray, offset: Int = 0, length: Int = source.size): WireView {
            require(offset >= 0 && length >= 0 && offset <= source.size - length) {
                "Wire view outside backing buffer"
            }
            return WireView(source, offset, length)
        }
    }
}

/** Sequential reads advance only after the requested field is valid. */
class WireCursor(private val view: WireView) {
    var position: Int = 0
        private set
    val remaining: Int get() = view.size - position

    fun readU8(): Int = view.u8(position).also { position++ }
    fun readU16(): Int = view.u16(position).also { position += 2 }
    fun readU32(): UInt = view.u32(position).also { position += 4 }
    fun readU64(): ULong = view.u64(position).also { position += 8 }
    fun readI64(): Long = view.i64(position).also { position += 8 }
    fun readBool(): Boolean = view.bool(position).also { position++ }
    fun readSlice(length: Int): WireView = view.slice(position, length).also { position += length }

    fun skip(length: Int) {
        require(length in 0..remaining) { "Cannot skip past wire view" }
        position += length
    }

    fun requireExhausted() {
        require(remaining == 0) { "Unexpected trailing wire bytes: $remaining" }
    }
}

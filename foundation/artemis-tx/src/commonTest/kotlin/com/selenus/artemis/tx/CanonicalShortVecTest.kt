package com.selenus.artemis.tx

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertContentEquals

class CanonicalShortVecTest {
    @Test
    fun entireUnsignedDomainRoundTrips() {
        val destination = ByteArray(5)
        for (value in 0..65535) {
            val size = ShortVec.encodeLenInto(value, destination, 1)
            assertEquals(ShortVec.encodedSize(value), size)
            assertEquals(value to size, ShortVec.decodeLen(destination, 1, 1 + size))
            assertContentEquals(ShortVec.encodeLen(value), destination.copyOfRange(1, 1 + size))
        }
    }

    @Test
    fun rejectsAliasesTruncationAndOverflow() {
        val invalid = listOf(
            byteArrayOf(), byteArrayOf(0x80.toByte()), byteArrayOf(0x80.toByte(), 0),
            byteArrayOf(0xff.toByte(), 0),
            byteArrayOf(0x81.toByte(), 0x80.toByte(), 0),
            byteArrayOf(0xff.toByte(), 0xff.toByte(), 4),
            byteArrayOf(0x80.toByte(), 0x80.toByte(), 0x80.toByte(), 0)
        )
        for (bytes in invalid) assertFailsWith<IllegalArgumentException> { ShortVec.decodeLen(bytes) }
        assertFailsWith<IllegalArgumentException> { ShortVec.encodeLen(-1) }
        assertFailsWith<IllegalArgumentException> { ShortVec.encodeLen(65536) }
        assertFailsWith<IllegalArgumentException> { ShortVec.decodeLen(byteArrayOf(0x80.toByte(), 1), 0, 1) }
        assertFailsWith<IllegalArgumentException> { ShortVec.encodeLenInto(128, ByteArray(1), 0) }
    }
}

package com.selenus.artemis.wallet.mwa.protocol

import org.junit.Assert.*
import org.junit.Test

class SignedMessagesTest {
    @Test fun signedBytesMustContainTheExactMessageAndAllSignatures() {
        val message = byteArrayOf(5, 4, 3)
        val first = ByteArray(64) { 1 }
        val second = ByteArray(64) { 2 }
        val packed = message + first + second
        val signatures = splitMessageSignatures(message, packed, 2)
        assertArrayEquals(first, signatures[0])
        assertArrayEquals(second, signatures[1])
        for (wire in listOf(first, message + second, packed + 0, packed.copyOf().apply { this[1] = 0 })) {
            assertThrows(IllegalStateException::class.java) { splitMessageSignatures(message, wire, 2) }
        }
    }
}

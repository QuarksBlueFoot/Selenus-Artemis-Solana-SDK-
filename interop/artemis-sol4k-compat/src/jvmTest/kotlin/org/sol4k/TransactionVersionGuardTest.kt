package org.sol4k

import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

/**
 * A v1 transaction starts with its message (first byte 0x81) and carries its
 * signatures at the end. Read as a signatures-first transaction, that first
 * byte would be taken for a signature count and the rest for garbage, so the
 * decoders refuse it and say why.
 */
class TransactionVersionGuardTest {

    private fun v1Bytes(): String {
        val bytes = ByteArray(236)
        bytes[0] = 0x81.toByte()
        bytes[1] = 1
        return Base64.getEncoder().encodeToString(bytes)
    }

    @Test
    fun `Transaction from names the version it cannot read`() {
        val error = assertThrows(IllegalArgumentException::class.java) { Transaction.from(v1Bytes()) }
        assertTrue(error.message!!.contains("version 1"))
    }

    @Test
    fun `VersionedTransaction from names the version it cannot read`() {
        val error = assertThrows(IllegalArgumentException::class.java) { VersionedTransaction.from(v1Bytes()) }
        assertTrue(error.message!!.contains("version 1"))
    }
}

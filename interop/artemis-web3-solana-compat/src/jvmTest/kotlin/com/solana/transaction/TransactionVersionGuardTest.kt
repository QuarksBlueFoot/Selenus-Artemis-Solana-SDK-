package com.solana.transaction

import kotlin.test.Test
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/**
 * Only legacy and v0 are read by these types. A newer version is refused
 * with its number, where it used to be parsed with the v0 layout.
 */
class TransactionVersionGuardTest {

    private fun v1Bytes(): ByteArray = ByteArray(236).also {
        it[0] = 0x81.toByte()
        it[1] = 1
    }

    @Test
    fun `Message from refuses a v1 message`() {
        val error = assertFailsWith<IllegalArgumentException> { Message.from(v1Bytes()) }
        assertTrue(error.message!!.contains("version 1"))
    }

    @Test
    fun `Transaction from refuses a v1 transaction`() {
        val error = assertFailsWith<IllegalArgumentException> { Transaction.from(v1Bytes()) }
        assertTrue(error.message!!.contains("version 1"))
    }

    @Test
    fun `empty input is refused`() {
        assertFailsWith<IllegalArgumentException> { Message.from(ByteArray(0)) }
        assertFailsWith<IllegalArgumentException> { Transaction.from(ByteArray(0)) }
    }
}

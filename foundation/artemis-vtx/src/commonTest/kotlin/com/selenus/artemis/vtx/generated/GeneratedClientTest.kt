package com.selenus.artemis.vtx.generated

import com.selenus.artemis.runtime.Pubkey
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class GeneratedClientTest {
    private val program = Pubkey.fromBase58("11111111111111111111111111111112")
    private val vault = Pubkey(ByteArray(32) { 3 })
    private val authority = Pubkey(ByteArray(32) { 4 })

    private fun state(): ByteArray = ByteArray(57).also {
        it[0] = 7
        it[1] = 1
        for (i in 0 until 8) {
            it[4 + i] = (i + 1).toByte()
            it[16 + i] = -1
        }
        authority.bytes.copyInto(it, 24)
        it[56] = 1
    }

    @Test
    fun generatedInstructionsPreserveExactBytesAndAccountRoles() {
        val memo = byteArrayOf(9, 8, 7)
        val instruction = buildDeposit(vault, authority, ULong.MAX_VALUE, memo, true)
        assertEquals(program, instruction.programId)
        assertEquals(listOf(vault, authority, Pubkey(ByteArray(32))), instruction.accounts.map { it.pubkey })
        assertTrue(instruction.accounts[0].isWritable)
        assertFalse(instruction.accounts[0].isSigner)
        assertTrue(instruction.accounts[1].isSigner)
        assertFalse(instruction.accounts[1].isWritable)
        assertContentEquals(byteArrayOf(7, -1, -1, -1, -1, -1, -1, -1, -1, -1, 9, 8, 7, 1), instruction.data)
        memo[0] = 0
        assertEquals(9.toByte(), instruction.data[10])
        assertFailsWith<IllegalArgumentException> { buildDeposit(vault, authority, 1uL, byteArrayOf(1), false) }
    }

    @Test
    fun generatedViewChecksOwnerSizeAndEveryLayoutDiscriminator() {
        val data = state()
        val view = VaultStateAccountView.open(program, data)
        assertEquals(ULong.MAX_VALUE, view.amount)
        assertContentEquals(authority.bytes, view.authority.copyBytes())
        assertTrue(view.active)
        data[16] = 0
        assertEquals(ULong.MAX_VALUE - 255uL, view.amount)
        assertFailsWith<IllegalArgumentException> { VaultStateAccountView.open(vault, data) }
        assertFailsWith<IllegalArgumentException> { VaultStateAccountView.open(program, data.copyOf(56)) }
        for (offset in listOf(0, 1) + (4..11)) {
            val invalid = state().also { it[offset] = 0 }
            assertFailsWith<IllegalArgumentException> { VaultStateAccountView.open(program, invalid) }
        }
        data[56] = 2
        assertFailsWith<IllegalArgumentException> { view.active }
    }
}

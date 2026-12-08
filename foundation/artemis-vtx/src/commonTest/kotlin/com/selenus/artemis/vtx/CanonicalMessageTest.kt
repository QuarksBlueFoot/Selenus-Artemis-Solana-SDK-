package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.Message
import com.selenus.artemis.tx.Transaction
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertContentEquals

class CanonicalMessageTest {
    private fun key(value: Int) = Pubkey(ByteArray(32) { value.toByte() })
    private val payer = Keypair.fromSeed(ByteArray(32) { 1 })
    private val blockhash = key(7).toBase58()
    private val ix = Instruction(key(8), listOf(AccountMeta.writable(key(9))), ByteArray(130))

    @Test
    fun legacyAndV0SizesAreExactAndAliasesAreRejected() {
        val legacy = Transaction(payer.publicKey, blockhash, listOf(ix)).compileMessage()
        val v0 = V0MessageCompiler.compile(payer, blockhash, listOf(ix)).message
        val legacyBytes = legacy.serialize()
        val v0Bytes = v0.serialize()
        assertEquals(legacyBytes.size, legacy.serializedSize)
        assertEquals(v0Bytes.size, v0.serializedSize)
        fun alias(bytes: ByteArray, offset: Int): ByteArray =
            bytes.copyOfRange(0, offset) + byteArrayOf((bytes[offset].toInt() or 128).toByte(), 0) +
                bytes.copyOfRange(offset + 1, bytes.size)
        assertFailsWith<IllegalArgumentException> { Message.deserialize(alias(legacyBytes, 3)) }
        assertFailsWith<IllegalArgumentException> { MessageV0.deserialize(alias(v0Bytes, 4)) }
        assertFailsWith<IllegalArgumentException> { Message.deserialize(legacyBytes, Int.MAX_VALUE, 2) }
    }

    @Test
    fun multipleLookupTablesResolveAllWritableKeysBeforeReadonlyKeys() {
        val first = AddressLookupTableAccount(key(10), listOf(key(11), key(12)))
        val second = AddressLookupTableAccount(key(20), listOf(key(21), key(22)))
        val instruction = Instruction(key(8), listOf(
            AccountMeta.writable(key(11)), AccountMeta.readOnly(key(12)),
            AccountMeta.writable(key(21)), AccountMeta.readOnly(key(22))
        ), byteArrayOf(1))
        val message = V0MessageCompiler.compile(payer, blockhash, listOf(instruction), listOf(first, second)).message
        val resolved = message.resolveAccountKeys(mapOf(first.key to first, second.key to second))
        assertEquals(listOf(key(11), key(21), key(12), key(22)), resolved.drop(message.staticAccountKeys.size))
        assertEquals(instruction.accounts.map { it.pubkey }, message.instructions.single().accountIndexes.map { resolved[it.toInt() and 255] })
        assertEquals(message.serializedSize, message.serialize().size)
    }

    @Test
    fun olderV0EntryPointUsesTheStrictWireDecoder() {
        val message = V0MessageCompiler.compile(payer, blockhash, listOf(ix)).message
        val original = WireTransaction.unsigned(message).signedBy(listOf(payer)).serialize()
        assertContentEquals(original, VersionedTransaction.deserialize(original).serialize())
        assertFailsWith<IllegalArgumentException> { VersionedTransaction.deserialize(original + byteArrayOf(0)) }
        assertFailsWith<IllegalArgumentException> { VersionedTransaction.deserialize(byteArrayOf(0x81.toByte(), 0)) }
    }
}

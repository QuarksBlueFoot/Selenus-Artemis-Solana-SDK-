package com.selenus.artemis.tx

import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertContentEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class LegacyWirePreservationTest {
    private val payer = Keypair.fromSeed(ByteArray(32) { 1 })
    private val unusedSigner = Keypair.fromSeed(ByteArray(32) { 2 })
    private fun key(value: Int) = Pubkey(ByteArray(32) { value.toByte() })

    private fun source(): ByteArray {
        // Deliberately noncanonical account order with unused signer/account
        // and a writable program account. The signed layout must survive.
        val message = Message(
            MessageHeader(2, 1, 1),
            listOf(payer.publicKey, unusedSigner.publicKey, key(90), key(8), key(20)),
            key(7).toBase58(),
            listOf(CompiledInstruction(3, byteArrayOf(2), byteArrayOf(5, 6)))
        ).serialize()
        return SignedTransaction(listOf(payer.sign(message), unusedSigner.sign(message)), message).serialize()
    }

    @Test
    fun unchangedSignedLayoutRoundTripsExactly() {
        val wire = source()
        val transaction = Transaction.from(wire)
        assertContentEquals(wire, transaction.serialize())
        assertContentEquals(wire.copyOfRange(129, wire.size), transaction.compileMessage().serialize())
        assertTrue(payer.publicKey.verify(transaction.signatures.getValue(payer.publicKey), transaction.compileMessage().serialize()))
        assertTrue(unusedSigner.publicKey.verify(transaction.signatures.getValue(unusedSigner.publicKey), transaction.compileMessage().serialize()))
        // A returned mutable message is not the retained signed layout.
        transaction.compileMessage().instructions[0].data[0] = 99
        assertContentEquals(wire, transaction.serialize())
    }

    @Test
    fun changingDecodedIntentClearsOldSignaturesBeforeRecompiling() {
        val transaction = Transaction.from(source())
        transaction.instructions[0].data[0] = 7
        val message = transaction.compileMessage()
        assertTrue(transaction.signatures.isEmpty())
        assertEquals(1, message.header.numRequiredSignatures)
        assertEquals(7.toByte(), message.instructions.single().data[0])
        val signed = transaction.sign(listOf(payer))
        assertTrue(payer.publicKey.verify(signed.signatures.single(), signed.messageBytes))
    }

    @Test
    fun malformedEnvelopeCannotBeReconstructedAsValid() {
        val wire = source()
        assertFailsWith<IllegalArgumentException> { Transaction.from(wire + byteArrayOf(0)) }
        assertFailsWith<IllegalArgumentException> { Transaction.from(byteArrayOf(1) + wire.copyOfRange(1, 65) + wire.copyOfRange(129, wire.size)) }
    }
}

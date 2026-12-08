package org.sol4k

import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.CompiledInstruction
import com.selenus.artemis.tx.Message
import com.selenus.artemis.tx.MessageHeader
import com.selenus.artemis.tx.TransactionVersion
import com.selenus.artemis.vtx.WireTransaction
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class TransactionVersionGuardTest {
    private val payer = Keypair.fromSeed(ByteArray(32) { 1 })
    private val cosigner = Keypair.fromSeed(ByteArray(32) { 2 })
    private val program = PublicKey(ByteArray(32) { 3 })
    private val lifetime = PublicKey(ByteArray(32) { 7 }).toBase58()
    private val instructions = listOf(BaseInstruction(program, listOf(
        AccountMeta.signer(cosigner.publicKey)), byteArrayOf(1, 2)))

    @Test
    fun legacyRoundTripKeepsUnusedAccountsSignersAndProgramPrivileges() {
        val native = Message(
            MessageHeader(2, 1, 1),
            listOf(payer.publicKey.toArtemis(), cosigner.publicKey.toArtemis(),
                program.toArtemis(), Pubkey(ByteArray(32) { 9 })),
            lifetime,
            listOf(CompiledInstruction(2, byteArrayOf(), byteArrayOf(5)))
        )
        val wire = WireTransaction.unsigned(native).signedBy(listOf(payer.asArtemis(), cosigner.asArtemis()))
        val original = wire.serialize()
        val restored = Transaction.from(PlatformBase64.encode(original))
        assertContentEquals(original, restored.serialize())
        assertTrue(WireTransaction.decode(restored.serialize()).verifySignatures())
        val projection = restored.message.instructions.single()
        projection.data[0] = 9
        assertContentEquals(original, restored.serialize())
        val changed = restored.message.withNewBlockhash(PublicKey(ByteArray(32) { 8 }).toBase58()).asArtemisWire()
        assertEquals(native.accountKeys, changed.staticAccountKeys)
        assertEquals(native.header, changed.header)
    }

    @Test
    fun versionedFactoryAndNativeV1UseCorrectEnvelopesAndSignerSlots() {
        val messages = listOf(
            TransactionMessage.newMessage(payer.publicKey, lifetime, instructions),
            TransactionMessage.newV1Message(payer.publicKey, lifetime, instructions)
        )
        assertEquals(listOf(TransactionVersion.V0, TransactionVersion.V1), messages.map { it.version })
        for (message in messages) {
            val tx = VersionedTransaction(message)
            tx.sign(cosigner)
            tx.sign(payer)
            assertEquals(2, tx.signatures.size)
            val wire = WireTransaction.decode(tx.serialize())
            assertTrue(wire.verifySignatures())
            assertContentEquals(tx.serialize(), VersionedTransaction.from(tx.serialize().let(PlatformBase64::encode)).serialize())
            assertFailsWith<IllegalArgumentException> { Transaction.from(PlatformBase64.encode(tx.serialize())) }
        }
    }

    @Test
    fun nativeDecoderRejectsMalformedEnvelopes() {
        val message = TransactionMessage.newMessage(payer.publicKey, lifetime, instructions)
        val bytes = VersionedTransaction(message).serialize()
        assertFailsWith<IllegalArgumentException> { VersionedTransaction.from(PlatformBase64.encode(bytes + byteArrayOf(0))) }
        val wrongVersion = bytes.copyOf().also { it[1 + 2 * 64] = 0x82.toByte() }
        assertFailsWith<IllegalArgumentException> { VersionedTransaction.from(PlatformBase64.encode(wrongVersion)) }
        val nonCanonical = byteArrayOf(0x82.toByte(), 0) + bytes.copyOfRange(1, bytes.size)
        assertFailsWith<IllegalArgumentException> { VersionedTransaction.from(PlatformBase64.encode(nonCanonical)) }
    }

    @Test
    fun lookupBackedV0RequiresResolvedAddressesOnlyForEditableProjection() {
        val first = PublicKey(ByteArray(32) { 10 })
        val second = PublicKey(ByteArray(32) { 11 })
        val table = AddressLookupTableAccount(PublicKey(ByteArray(32) { 12 }), listOf(first, second))
        val ix = BaseInstruction(program, listOf(AccountMeta.writable(first), AccountMeta.readonly(second)), byteArrayOf(8))
        val message = TransactionMessage.newMessage(payer.publicKey, lifetime, ix, listOf(table))
        val restored = TransactionMessage.deserialize(message.serialize())
        assertContentEquals(message.serialize(), restored.serialize())
        assertTrue(restored.asArtemisWire().addressTableLookups.isNotEmpty())
        assertFailsWith<IllegalArgumentException> { restored.instructions }
        assertEquals(listOf(first, second), restored.withResolvedLookupTables(listOf(table)).instructions.single().keys.map { it.publicKey })
    }
}

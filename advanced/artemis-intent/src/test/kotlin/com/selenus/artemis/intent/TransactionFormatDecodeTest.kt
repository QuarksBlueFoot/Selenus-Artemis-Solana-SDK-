package com.selenus.artemis.intent

import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.vtx.V1MessageCompiler
import com.selenus.artemis.vtx.V1TransactionConfig
import com.selenus.artemis.vtx.WireTransaction
import com.selenus.artemis.vtx.V0MessageCompiler
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The decoder has to read each wire format by its own layout. A v1
 * transaction read as v0 produces intents for instructions that are not in
 * the transaction, which is the worst outcome for an approval screen.
 */
class TransactionFormatDecodeTest {

    private val systemProgram = "11111111111111111111111111111111"
    private val payer = Keypair.fromSeed(ByteArray(32) { 1 })
    private val recipient = Pubkey(ByteArray(32) { 9 })
    private val blockhash = Pubkey(ByteArray(32) { 7 }).toBase58()

    private fun transfer(lamports: Long): Instruction {
        val data = ByteArray(12)
        data[0] = 2
        for (i in 0 until 8) data[4 + i] = ((lamports shr (8 * i)) and 0xFF).toByte()
        return Instruction(
            Pubkey.fromBase58(systemProgram),
            listOf(AccountMeta.signerAndWritable(payer.publicKey), AccountMeta.writable(recipient)),
            data
        )
    }

    @Test
    fun `v1 transaction decodes to the instructions it contains`() {
        val tx = V1MessageCompiler.compileAndSign(
            feePayer = payer,
            recentBlockhash = blockhash,
            instructions = listOf(transfer(1_500_000_000)),
            config = V1TransactionConfig(
                priorityFeeLamports = 2_000,
                computeUnitLimit = 450,
                loadedAccountsDataSizeLimit = 4096,
                heapSize = null
            )
        )

        val analysis = TransactionIntentDecoder.decodeFromBytes(tx.serialize())

        assertEquals(1, analysis.intents.size)
        val intent = analysis.intents.single()
        assertEquals(systemProgram, intent.programId)
        assertEquals(
            listOf(payer.publicKey.toBase58(), recipient.toBase58()),
            intent.accounts.map { it.pubkey }
        )
        assertEquals(listOf("System Program"), analysis.programsInvolved)
        // One signature at 5000 lamports plus the priority fee in the header.
        assertEquals(7_000L, analysis.estimatedFee)
        assertTrue(analysis.warnings.none { it.contains("parsing failed") }, analysis.warnings.toString())
        assertTrue(analysis.warnings.none { it.contains("expected to fail") }, analysis.warnings.toString())
    }

    @Test
    fun `v1 and v0 builds of the same instructions decode to the same intent`() {
        val v1 = V1MessageCompiler.compileAndSign(
            feePayer = payer,
            recentBlockhash = blockhash,
            instructions = listOf(transfer(42))
        )
        val v0 = WireTransaction.unsigned(
            V0MessageCompiler.compile(payer, blockhash, listOf(transfer(42)), emptyList()).message
        ).signedBy(listOf(payer))

        val fromV1 = TransactionIntentDecoder.decodeFromBytes(v1.serialize()).intents.single()
        val fromV0 = TransactionIntentDecoder.decodeFromBytes(v0.serialize()).intents.single()

        assertEquals(fromV0.summary, fromV1.summary)
        assertEquals(fromV0.programId, fromV1.programId)
        assertEquals(fromV0.accounts.map { it.pubkey }, fromV1.accounts.map { it.pubkey })
    }

    @Test
    fun `v1 transaction with no execution limits carries a warning`() {
        val message = V1MessageCompiler.compile(
            feePayer = payer.publicKey,
            recentBlockhash = blockhash,
            instructions = listOf(transfer(42)),
            fillDefaultLimits = false,
            limits = null
        )
        val analysis = TransactionIntentDecoder.decodeFromBytes(WireTransaction.unsigned(message).serialize())

        assertEquals(1, analysis.intents.size)
        assertTrue(analysis.warnings.any { it.contains("expected to fail") })
    }

    @Test
    fun `unknown version is reported as undecodable and yields no intents`() {
        val bytes = V1MessageCompiler.compileAndSign(
            feePayer = payer,
            recentBlockhash = blockhash,
            instructions = listOf(transfer(42))
        ).serialize()
        bytes[0] = 0x82.toByte()

        val analysis = TransactionIntentDecoder.decodeFromBytes(bytes)

        assertTrue(analysis.intents.isEmpty())
        assertNull(analysis.estimatedFee)
        assertTrue(analysis.warnings.any { it.contains("parsing failed") })
    }
}

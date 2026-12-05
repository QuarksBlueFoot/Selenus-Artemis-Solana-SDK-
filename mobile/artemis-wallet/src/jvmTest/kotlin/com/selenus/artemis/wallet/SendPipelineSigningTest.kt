package com.selenus.artemis.wallet

import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.Transaction
import com.selenus.artemis.vtx.WireTransaction
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * SendPipeline hands the wallet a transaction, as MWA and Seed Vault expect,
 * and sends only a transaction whose signature checks out.
 */
class SendPipelineSigningTest {

    private val key = Keypair.fromSeed(ByteArray(32) { 2 })
    private val blockhash = Pubkey(ByteArray(32) { 7 }).toBase58()

    private fun transfer(): Instruction {
        val data = ByteArray(12).also { it[0] = 2; it[4] = 5 }
        return Instruction(
            Pubkey.fromBase58("11111111111111111111111111111111"),
            listOf(AccountMeta.signerAndWritable(key.publicKey), AccountMeta.writable(Pubkey(ByteArray(32) { 9 }))),
            data
        )
    }

    /** A wallet that answers like MWA (the signed transaction) or like a bare signer (64 bytes). */
    private inner class Wallet(private val returnsTransaction: Boolean, private val signer: Keypair = key) : WalletAdapter {
        val received = ArrayList<ByteArray>()
        override val publicKey: Pubkey = key.publicKey
        override suspend fun getCapabilities() = WalletCapabilities()
        override suspend fun signMessage(message: ByteArray, request: WalletRequest): ByteArray {
            received.add(message)
            val tx = WireTransaction.decode(message)
            val signature = signer.sign(tx.messageBytes)
            return if (returnsTransaction) tx.withSignature(key.publicKey, signature).serialize() else signature
        }
    }

    private suspend fun run(wallet: WalletAdapter): ByteArray {
        var sent: ByteArray? = null
        SendPipeline.send(
            config = SendPipeline.Config(maxAttempts = 1, allowRetry = false),
            adapter = wallet,
            getLatestBlockhash = { blockhash },
            compileLegacyMessage = { hash, computeIxs ->
                Transaction(key.publicKey, hash, computeIxs + transfer()).compileMessage()
            },
            sendSigned = { sent = it; "sig" },
            isBlockhashFailure = { false }
        )
        return assertNotNull(sent)
    }

    @Test
    fun `the wallet is given a transaction and a signed transaction is sent`() = runBlocking {
        for (returnsTransaction in listOf(true, false)) {
            val wallet = Wallet(returnsTransaction)
            val sent = WireTransaction.decode(run(wallet))

            val asked = WireTransaction.decode(wallet.received.single())
            assertTrue(asked.missingSigners().contains(key.publicKey), "the wallet got an unsigned transaction")
            assertTrue(sent.verifySignatures(), "returnsTransaction=$returnsTransaction")
            assertEquals(key.publicKey, sent.feePayer)
        }
    }

    @Test
    fun `a signature from the wrong key is not sent`(): Unit = runBlocking {
        val wallet = Wallet(returnsTransaction = false, signer = Keypair.fromSeed(ByteArray(32) { 3 }))
        assertFailsWith<IllegalStateException> { run(wallet) }
    }
}

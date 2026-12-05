package com.selenus.artemis.wallet

import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.vtx.V0MessageCompiler
import com.selenus.artemis.vtx.V1MessageCompiler
import com.selenus.artemis.vtx.WireTransaction
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertTrue

/** The reference adapter returns a transaction it is asked to sign the way an MWA wallet does. */
class LocalSignerTransactionTest {

    private val key = Keypair.fromSeed(ByteArray(32) { 1 })
    private val blockhash = Pubkey(ByteArray(32) { 7 }).toBase58()

    private fun transfer(): Instruction {
        val data = ByteArray(12).also { it[0] = 2; it[4] = 5 }
        return Instruction(
            Pubkey.fromBase58("11111111111111111111111111111111"),
            listOf(AccountMeta.signerAndWritable(key.publicKey), AccountMeta.writable(Pubkey(ByteArray(32) { 9 }))),
            data
        )
    }

    @Test
    fun `v0 and v1 transactions come back signed in their own format`() = runBlocking {
        val adapter = LocalSignerWalletAdapter(key)
        val unsigned = listOf(
            WireTransaction.unsigned(V0MessageCompiler.compile(key, blockhash, listOf(transfer()), emptyList()).message),
            WireTransaction.unsigned(V1MessageCompiler.compile(key.publicKey, blockhash, listOf(transfer())))
        )
        for (tx in unsigned) {
            val signed = WireTransaction.decode(adapter.signMessage(tx.serialize(), SignTxRequest("signTransaction")))
            assertContentEquals(tx.messageBytes, signed.messageBytes)
            assertTrue(signed.verifySignatures())
        }
    }
}

package com.selenus.artemis.seedvault

import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.vtx.V0MessageCompiler
import com.selenus.artemis.vtx.V1MessageCompiler
import com.selenus.artemis.vtx.WireTransaction
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * Seed Vault signs exactly the bytes it receives. These tests stand in for
 * Seed Vault with a key that does the same and check that what comes back
 * is a transaction the cluster would accept.
 */
class SeedVaultPayloadsTest {

    private val key = Keypair.fromSeed(ByteArray(32) { 1 })
    private val blockhash = Pubkey(ByteArray(32) { 7 }).toBase58()
    private val received = ArrayList<ByteArray>()
    private val vault: suspend (List<ByteArray>) -> List<ByteArray> = { payloads ->
        received.addAll(payloads)
        payloads.map { key.sign(it) }
    }

    private fun transfer(): Instruction {
        val data = ByteArray(12).also { it[0] = 2; it[4] = 5 }
        return Instruction(
            Pubkey.fromBase58("11111111111111111111111111111111"),
            listOf(AccountMeta.signerAndWritable(key.publicKey), AccountMeta.writable(Pubkey(ByteArray(32) { 9 }))),
            data
        )
    }

    @Test
    fun `transactions are signed over their message and returned signed`() = runBlocking {
        val v0 = WireTransaction.unsigned(V0MessageCompiler.compile(key, blockhash, listOf(transfer()), emptyList()).message)
        val v1 = WireTransaction.unsigned(V1MessageCompiler.compile(key.publicKey, blockhash, listOf(transfer())))

        val out = SeedVaultPayloads.sign(listOf(v0.serialize(), v1.serialize()), key.publicKey, vault)

        assertArrayEquals(v0.messageBytes, received[0])
        assertArrayEquals(v1.messageBytes, received[1])
        for (bytes in out) assertTrue(WireTransaction.decode(bytes).verifySignatures())
    }

    @Test
    fun `other payloads are signed as given and return a bare signature`() = runBlocking {
        val message = "sign in".encodeToByteArray()
        val out = SeedVaultPayloads.sign(listOf(message), key.publicKey, vault).single()
        assertEquals(64, out.size)
        assertArrayEquals(message, received.single())
    }

    @Test
    fun `a transaction the key is not a signer of is refused before Seed Vault is asked`() {
        val other = Keypair.fromSeed(ByteArray(32) { 2 })
        val tx = WireTransaction.unsigned(V1MessageCompiler.compile(key.publicKey, blockhash, listOf(transfer())))
        assertThrows(SeedVaultException.InvalidRequest::class.java) {
            runBlocking { SeedVaultPayloads.sign(listOf(tx.serialize()), other.publicKey, vault) }
        }
        assertTrue(received.isEmpty())
    }
}

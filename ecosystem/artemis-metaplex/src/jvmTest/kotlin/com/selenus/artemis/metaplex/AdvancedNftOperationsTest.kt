package com.selenus.artemis.metaplex

import com.selenus.artemis.programs.AssociatedToken
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcClient
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.vtx.TxConfig
import com.selenus.artemis.vtx.TxEngine
import com.selenus.artemis.vtx.TxVersion
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertSame
import kotlin.test.assertTrue

class AdvancedNftOperationsTest {

    private val payer = Keypair.fromSeed(ByteArray(32) { 5 })
    private val authority = Keypair.fromSeed(ByteArray(32) { 6 })
    private val collection = Pubkey(ByteArray(32) { 9 })

    private fun nft(n: Int, mint: Keypair? = null) = AdvancedNftOperations.BatchMintConfig.MintConfig(
        name = "Artemis #$n",
        symbol = "ART",
        uri = "https://example.com/nft/$n.json",
        sellerFeeBasisPoints = 500,
        creators = null,
        recipient = Pubkey(ByteArray(32) { (100 + n).toByte() }),
        mint = mint
    )

    private fun config(count: Int, collection: Pubkey? = null, perTx: Int = 1) = AdvancedNftOperations.BatchMintConfig(
        mints = (1..count).map { nft(it) },
        collection = collection,
        payer = payer.publicKey,
        updateAuthority = authority.publicKey,
        mintsPerTransaction = perTx
    )

    @Test
    fun `token accounts are the real associated token addresses`() {
        val owner = Pubkey(ByteArray(32) { 3 })
        val mint = Pubkey(ByteArray(32) { 4 })
        assertEquals(AssociatedToken.address(owner, mint), AdvancedNftOperations.deriveAta(owner, mint))
    }

    @Test
    fun `each mint is a fresh keypair that signs its own creation`() {
        val results = AdvancedNftOperations.prepareBatchMint(config(3))
        assertEquals(3, results.size)
        val signers = results.flatMap { it.mintSigners }
        assertEquals(3, signers.map { it.publicKey }.toSet().size)
        for (result in results) {
            val createAccount = result.instructions.first()
            val mint = result.mintSigners.single().publicKey
            assertEquals(listOf(mint), result.mints)
            assertTrue(createAccount.accounts.any { it.pubkey == mint && it.isSigner && it.isWritable })
        }
    }

    @Test
    fun `a supplied mint keypair is used`() {
        val mint = Keypair.fromSeed(ByteArray(32) { 42 })
        val result = AdvancedNftOperations.prepareBatchMint(config(1).copy(mints = listOf(nft(1, mint)))).single()
        assertSame(mint, result.mintSigners.single())
        assertEquals(mint.publicKey, result.mints.single())
    }

    @Test
    fun `the mint is initialized before anything refers to it`() {
        val result = AdvancedNftOperations.prepareBatchMint(config(1, collection)).single()
        val programs = result.instructions.map { it.programId.toBase58() to it.data.firstOrNull()?.toInt() }
        assertEquals(
            listOf(
                SYSTEM to 0,          // CreateAccount
                TOKEN to 0,           // InitializeMint
                ATA to null,          // Create associated token account
                METADATA to 33,       // CreateMetadataAccountV3
                TOKEN to 7,           // MintTo
                METADATA to 30        // VerifySizedCollectionItem
            ),
            programs
        )
        val rent = result.instructions[0].data.copyOfRange(4, 12)
        assertContentEquals(le64(AdvancedNftOperations.MINT_RENT_EXEMPT_LAMPORTS), rent)
    }

    @Test
    fun `an unsized collection gets the unsized verify instruction`() {
        val result = AdvancedNftOperations.prepareBatchMint(config(1, collection).copy(sizedCollection = false)).single()
        assertEquals(18, result.instructions.last().data[0].toInt())
    }

    @Test
    fun `a planned batch packs more mints into v1 than v0 and keeps each mint whole`() {
        val engine = TxEngine(RpcApi(Unreachable))
        val batch = AdvancedNftOperations.planBatchMint(config(12))
        val groups = AdvancedNftOperations.prepareBatchMint(config(12)).map { it.instructions.size }.distinct()
        val perMint = groups.single()

        val counts = listOf(TxVersion.V0, TxVersion.V1).associateWith { version ->
            val plan = engine.planner(payer.publicKey, TxConfig(version = version)).plan(batch.plan)
            for (tx in plan.transactions()) assertEquals(0, tx.size % perMint, "a mint was split across transactions")
            plan.transactionCount
        }
        assertTrue(counts.getValue(TxVersion.V1) < counts.getValue(TxVersion.V0), "$counts")
        assertEquals(12, batch.mintSigners.size)
    }

    @Test
    fun `updating the uri keeps the rest of the record`() {
        val current = TokenMetadataInstructions.DataV2(
            name = "Keep Me",
            symbol = "KEEP",
            uri = "https://example.com/old.json",
            sellerFeeBasisPoints = 750,
            creators = listOf(TokenMetadataInstructions.Creator(authority.publicKey, verified = true, share = 100))
        )
        val dynamic = AdvancedNftOperations.DynamicMetadata("https://example.com/new.json", ByteArray(32) { 1 }, emptyMap())

        val ix = AdvancedNftOperations.updateDynamicMetadata(Pubkey(ByteArray(32) { 8 }), authority.publicKey, current, dynamic)

        val expected = TokenMetadataInstructions.updateMetadataAccountV2(
            Pubkey(ByteArray(32) { 8 }), authority.publicKey, current.copy(uri = dynamic.currentUri())
        )
        assertContentEquals(expected.data, ix.data)
        assertTrue(String(ix.data, Charsets.ISO_8859_1).contains("Keep Me"))
    }

    private fun le64(value: Long) = ByteArray(8) { ((value shr (8 * it)) and 0xFF).toByte() }

    private object Unreachable : RpcClient {
        override suspend fun call(method: String, params: JsonElement?): JsonObject = error("no RPC in this test")
        override suspend fun callBatch(requests: List<Pair<String, JsonElement?>>): List<JsonObject> = error("no RPC in this test")
    }

    private companion object {
        const val SYSTEM = "11111111111111111111111111111111"
        const val TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        const val ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        const val METADATA = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
    }
}

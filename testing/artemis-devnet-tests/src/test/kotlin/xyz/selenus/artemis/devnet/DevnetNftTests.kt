package xyz.selenus.artemis.devnet

import com.selenus.artemis.metaplex.AdvancedNftOperations
import com.selenus.artemis.metaplex.TokenMetadataInstructions
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.TransactionSimulationResult
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.vtx.TxConfig
import com.selenus.artemis.vtx.TxEngine
import com.selenus.artemis.vtx.TxPrepareResult
import com.selenus.artemis.vtx.TxVersion
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestInstance

/**
 * NFT minting against the Token Metadata program on devnet, simulated so
 * nothing is spent. The fee payer and authority is a funded validator
 * identity; the simulation does not check signatures, so no key for it is
 * needed. Runs when `ARTEMIS_DEVNET_LIVE=1`.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DevnetNftTests {

    private lateinit var rpc: RpcApi
    private lateinit var payer: Pubkey

    @BeforeAll
    fun setUp() = runBlocking {
        assumeTrue(System.getenv("ARTEMIS_DEVNET_LIVE") == "1", "Set ARTEMIS_DEVNET_LIVE=1 to run tests against devnet")
        rpc = DevnetWallet.rpc()
        payer = fundedSystemAccount()
    }

    @Test
    fun `a sized collection and a verified member are minted in one v1 transaction`() = runBlocking {
        val collectionMint = Keypair.generate().publicKey
        val collection = AdvancedNftOperations.createCollection(
            config = AdvancedNftOperations.CollectionConfig(
                name = "Artemis Devnet",
                symbol = "ARTD",
                uri = "https://example.com/collection.json",
                sellerFeeBasisPoints = 500,
                maxSupply = 0,
                creators = listOf(TokenMetadataInstructions.Creator(payer, verified = true, share = 100))
            ),
            payer = payer,
            updateAuthority = payer,
            collectionMint = collectionMint
        )
        val member = AdvancedNftOperations.prepareBatchMint(
            AdvancedNftOperations.BatchMintConfig(
                mints = listOf(nft(1)),
                collection = collectionMint,
                payer = payer,
                updateAuthority = payer
            )
        ).single()

        val sim = simulate(collection + member.instructions, TxConfig(version = TxVersion.V1))

        assertNull(sim.err, "simulation failed: ${sim.logs?.takeLast(12)}")
        val logs = sim.logs.orEmpty()
        assertTrue(logs.any { it.contains("VerifySizedCollectionItem") || it.contains("Verify") }, logs.joinToString("\n"))
        assertTrue(logs.count { it == "Program $METADATA success" } >= 3, logs.joinToString("\n"))
    }

    @Test
    fun `every transaction of a planned batch runs`() = runBlocking {
        val batch = AdvancedNftOperations.planBatchMint(
            AdvancedNftOperations.BatchMintConfig(
                mints = (1..4).map(::nft),
                collection = null,
                payer = payer,
                updateAuthority = payer
            )
        )
        val config = TxConfig(version = TxVersion.V0)
        val plan = TxEngine(rpc).planner(payer, config).plan(batch.plan)
        assertTrue(plan.transactionCount in 1..4)

        for (instructions in plan.transactions()) {
            val sim = simulate(instructions, config)
            assertNull(sim.err, "simulation failed: ${sim.logs?.takeLast(12)}")
        }
    }

    private fun nft(n: Int) = AdvancedNftOperations.BatchMintConfig.MintConfig(
        name = "Artemis #$n",
        symbol = "ARTD",
        uri = "https://example.com/nft/$n.json",
        sellerFeeBasisPoints = 500,
        creators = null,
        recipient = Keypair.generate().publicKey
    )

    /** Builds what the engine would sign, then has devnet simulate exactly that. */
    private suspend fun simulate(instructions: List<Instruction>, config: TxConfig): TransactionSimulationResult {
        val prepared = TxEngine(rpc).prepare(instructions, payer, config)
        if (prepared is TxPrepareResult.SimulationFailed) {
            throw AssertionError("simulation failed: ${prepared.error}\n${prepared.logs?.takeLast(15)?.joinToString("\n")}")
        }
        prepared as TxPrepareResult.Ready
        return rpc.simulateTransactionTyped(prepared.transaction.toBase64(), sigVerify = false, replaceRecentBlockhash = false)
    }

    private suspend fun fundedSystemAccount(): Pubkey {
        val votes = rpc.callRaw("getVoteAccounts")["result"]!!.jsonObject["current"]!!.jsonArray
        for (vote in votes.take(15)) {
            val identity = vote.jsonObject["nodePubkey"]!!.jsonPrimitive.content
            if (rpc.getBalance(identity).lamports > 5_000_000_000L) return Pubkey.fromBase58(identity)
        }
        throw AssertionError("no funded validator identity found on ${DevnetWallet.endpoint}")
    }

    private companion object {
        const val METADATA = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
    }
}

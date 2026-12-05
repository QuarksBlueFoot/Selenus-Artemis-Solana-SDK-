package xyz.selenus.artemis.devnet

import com.selenus.artemis.programs.AssociatedTokenProgram
import com.selenus.artemis.programs.MemoProgram
import com.selenus.artemis.programs.ProgramIds
import com.selenus.artemis.programs.SystemProgram
import com.selenus.artemis.programs.Token2022Program
import com.selenus.artemis.programs.TokenProgram
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.TransactionSimulationResult
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.TransactionVersion
import com.selenus.artemis.vtx.InstructionPlan
import com.selenus.artemis.vtx.TxConfig
import com.selenus.artemis.vtx.TxEngine
import com.selenus.artemis.vtx.TxPrepareResult
import com.selenus.artemis.vtx.TxVersion
import com.selenus.artemis.vtx.V1MessageCompiler
import com.selenus.artemis.vtx.V1TransactionConfig
import com.selenus.artemis.vtx.WireTransaction
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestInstance

/**
 * Checks Artemis against a devnet node without spending anything.
 *
 * [TxEngine.prepare] runs against devnet: blockhash, simulation and limit
 * sizing. The node then simulates exactly the transaction the engine would
 * have signed. The fee payer is a funded validator identity found on the
 * cluster; no key for it is needed because that last simulation does not
 * check signatures. A separate test checks signatures with a local key.
 *
 * Runs when `ARTEMIS_DEVNET_LIVE=1` or `ARTEMIS_DEVNET_RPC` is set.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DevnetClusterTests {

    private lateinit var rpc: RpcApi
    private lateinit var feePayer: Pubkey

    @BeforeAll
    fun setUp() = runBlocking {
        val live = System.getenv("ARTEMIS_DEVNET_LIVE") == "1" || !System.getenv("ARTEMIS_DEVNET_RPC").isNullOrBlank()
        assumeTrue(live, "Set ARTEMIS_DEVNET_LIVE=1 to run tests against devnet")
        rpc = DevnetWallet.rpc()
        feePayer = fundedSystemAccount()
        println("Simulating on ${DevnetWallet.endpoint} with fee payer ${feePayer.toBase58()}")
    }

    // ── The engine pipeline, held before send ───────────────────────────────

    @Test
    fun `v1 transfer built by the engine is accepted with limits sized from the simulation`() = devnet {
        val run = dryRun(listOf(SystemProgram.transfer(feePayer, feePayer, 1)), TxConfig(version = TxVersion.V1, computeUnitPrice = 10_000))

        val tx = run.transaction as WireTransaction.V1
        val sim = run.simulation
        println("v1 transfer: units=${sim.unitsConsumed} loaded=${sim.loadedAccountsDataSize} config=${tx.config}")
        assertTrue(sim.isSuccess, "devnet rejected the transaction: ${sim.err} ${sim.logs}")
        assertEquals(150L, sim.unitsConsumed)
        assertTightLimits(tx, sim)
    }

    @Test
    fun `SPL Token flow built as v1 is accepted`() = devnet { tokenFlow(ProgramIds.TOKEN_PROGRAM, TxVersion.V1) }

    @Test
    fun `Token-2022 flow built as v1 is accepted`() = devnet { tokenFlow(ProgramIds.TOKEN_2022_PROGRAM, TxVersion.V1) }

    @Test
    fun `the same token flow built as v0 is accepted`() = devnet { tokenFlow(ProgramIds.TOKEN_PROGRAM, TxVersion.V0) }

    @Test
    fun `auto moves an oversized transaction to v1 and devnet accepts it`() = devnet {
        val memo = MemoProgram.memo("artemis ".repeat(188).take(1500))
        val run = dryRun(listOf(memo, SystemProgram.transfer(feePayer, feePayer, 1)), TxConfig(version = TxVersion.AUTO))

        assertEquals(TransactionVersion.V1, run.transaction.version)
        assertTrue(run.transaction.serializedSize > TransactionVersion.V0.maxTransactionSize)
        assertTrue(run.simulation.isSuccess, "devnet rejected the transaction: ${run.simulation.err} ${run.simulation.logs}")
        assertTightLimits(run.transaction as WireTransaction.V1, run.simulation)
    }

    @Test
    fun `transactions planned to the byte limit are accepted by devnet`() = devnet {
        // 9000 bytes of memo split into chunks as large as v1 allows. Each
        // planned transaction is prepared and simulated by the node, so a
        // sizing error in the planner shows up as a rejection here.
        val text = "artemis-".repeat(1125)
        val config = TxConfig(version = TxVersion.V1)
        val plan = TxEngine(rpc).planner(feePayer, config).plan(
            InstructionPlan.packed(text.length) { offset, length -> MemoProgram.memo(text.substring(offset, offset + length)) }
        )
        println("planned ${text.length} bytes of memo into ${plan.transactionCount} v1 transactions")
        assertTrue(plan.transactionCount in 2..4, "${plan.transactionCount} transactions")

        val transactions = plan.transactions()
        for ((i, instructions) in transactions.withIndex()) {
            val run = dryRun(instructions, config)
            println("  ${run.transaction.serializedSize} bytes, units=${run.simulation.unitsConsumed}")
            if (i < transactions.lastIndex) {
                assertEquals(4096, run.transaction.serializedSize, "every chunk but the last fills the transaction")
            }
            assertTrue(run.simulation.isSuccess, "devnet rejected a planned transaction: ${run.simulation.err} ${run.simulation.logs}")
        }
    }

    // ── Signatures and fees ─────────────────────────────────────────────────

    @Test
    fun `devnet verifies the signature of a v1 transaction signed here`() = devnet {
        val signer = Keypair.generate()
        val tx = V1MessageCompiler.compileAndSign(
            feePayer = signer,
            recentBlockhash = rpc.getLatestBlockhash().blockhash,
            instructions = listOf(SystemProgram.transfer(signer.publicKey, feePayer, 1))
        )
        val sim = rpc.simulateTransactionTyped(tx.toBase64(), sigVerify = true)

        // The signer holds nothing, so the node stops at the fee payer. It
        // only gets there after the bytes parse and the signature checks out.
        val err = sim.err?.toString().orEmpty()
        println("v1 sigVerify on devnet: $err")
        assertFalse(err.contains("SignatureFailure"), err)
        assertFalse(err.contains("SanitizeFailure"), err)
        assertFalse(err.contains("Unsupported"), err)
    }

    @Test
    fun `getFeeForMessage prices a v1 message as the base fee plus the header fee`() = devnet {
        val unsigned = TxEngine(rpc).buildUnsigned(
            instructions = listOf(SystemProgram.transfer(feePayer, feePayer, 1)),
            feePayer = feePayer,
            config = TxConfig(version = TxVersion.V1, simulate = false, priorityFeeLamports = 777)
        )
        val fee = rpc.getFeeForMessage(PlatformBase64.encode(unsigned.messageBytes), "confirmed")
        println("getFeeForMessage(v1) = $fee")
        assertEquals(5_000L + 777L, fee)
    }

    // ── Reading what is on chain ────────────────────────────────────────────

    @Test
    fun `the rent schedule read from the sysvar prices accounts as the node does`() = devnet {
        val schedule = rpc.getRentSchedule()
        println("devnet rent: $schedule")
        for (space in listOf(0L, 82L, 165L, 683L, 10_240L)) {
            assertEquals(rpc.getMinimumBalanceForRentExemption(space), schedule.minimumBalance(space), "space $space")
        }
    }

    @Test
    fun `every transaction in recent devnet blocks decodes, re-encodes and verifies`() = devnet {
        val counts = HashMap<String, Int>()
        var blocks = 0
        var slot = rpc.getSlot("confirmed") - 2
        while (blocks < 3 && slot > 0) {
            val block = runCatching {
                rpc.getBlock(slot, encoding = "base64", transactionDetails = "full")
            }.getOrNull()
            slot--
            val transactions = block?.get("transactions")?.jsonArray ?: continue
            blocks++
            for (entry in transactions) {
                val obj = entry.jsonObject
                val bytes = PlatformBase64.decode(obj["transaction"]!!.jsonArray[0].jsonPrimitive.content)
                val tx = WireTransaction.decode(bytes)
                val reported = obj["version"]!!.jsonPrimitive.content
                assertEquals(TransactionVersion.fromRpcValue(reported), tx.version, "version of ${tx.signature}")
                assertArrayEquals(bytes, tx.serialize(), "re-encoding ${tx.signature}")
                assertTrue(tx.verifySignatures(), "signatures of ${tx.signature}")
                counts[reported] = (counts[reported] ?: 0) + 1
            }
        }
        println("decoded devnet transactions by version over $blocks blocks: $counts")
        assertTrue(blocks > 0, "no block could be read")
        assertTrue(counts.values.sum() > 0, "the blocks held no transactions")
    }

    // ── Helpers ─────────────────────────────────────────────────────────────

    private suspend fun tokenFlow(tokenProgram: Pubkey, version: TxVersion) {
        val mint = Keypair.generate().publicKey
        val recipient = Keypair.generate().publicKey
        val legacy = tokenProgram == ProgramIds.TOKEN_PROGRAM
        val decimals = 6
        val rent = rpc.getMinimumBalanceForRentExemption(82)
        val source = AssociatedTokenProgram.address(feePayer, mint, tokenProgram)
        val destination = AssociatedTokenProgram.address(recipient, mint, tokenProgram)
        val instructions = listOf(
            SystemProgram.createAccount(feePayer, mint, rent, 82, tokenProgram),
            if (legacy) TokenProgram.initializeMint2(mint, decimals, feePayer)
            else Token2022Program.initializeMint2(mint, decimals, feePayer),
            AssociatedTokenProgram.createAssociatedTokenAccountIdempotent(feePayer, source, feePayer, mint, tokenProgram),
            AssociatedTokenProgram.createAssociatedTokenAccountIdempotent(feePayer, destination, recipient, mint, tokenProgram),
            if (legacy) TokenProgram.mintTo(mint, source, feePayer, 5_000_000)
            else Token2022Program.mintToChecked(mint, source, feePayer, 5_000_000, decimals),
            if (legacy) TokenProgram.transferChecked(source, mint, destination, feePayer, 1_250_000, decimals)
            else Token2022Program.transferChecked(source, mint, destination, feePayer, 1_250_000, decimals)
        )
        val config = TxConfig(version = version, computeUnitPrice = 1_000, computeUnitLimit = if (version == TxVersion.V0) 200_000 else null)
        val run = dryRun(instructions, config)
        val sim = run.simulation
        println("token flow ${tokenProgram.toBase58().take(8)} as ${run.transaction.version}: units=${sim.unitsConsumed} loaded=${sim.loadedAccountsDataSize} size=${run.transaction.serializedSize}")
        assertTrue(sim.isSuccess, "devnet rejected the token flow: ${sim.err} ${sim.logs}")
        // Instruction names are not logged by every token program build, so
        // check that the token program ran rather than what it printed.
        val tokenRuns = sim.logs.orEmpty().count { it == "Program ${tokenProgram.toBase58()} success" }
        assertTrue(tokenRuns >= 3, "token program ran for initialize, mint and transfer: ${sim.logs}")
        (run.transaction as? WireTransaction.V1)?.let { assertTightLimits(it, sim) }
    }

    /** The limits in the signed transaction cover what it used, with little to spare. */
    private fun assertTightLimits(tx: WireTransaction.V1, sim: TransactionSimulationResult) {
        val limit = requireNotNull(tx.config.computeUnitLimit)
        val consumed = sim.unitsConsumed!!
        assertTrue(limit >= consumed, "limit $limit covers $consumed units")
        assertTrue(limit <= consumed * 2 + 1_000, "limit $limit is sized to the $consumed units used")
        val loadedLimit = tx.config.loadedAccountsDataSizeLimit!!
        sim.loadedAccountsDataSize?.let { loaded ->
            assertTrue(loadedLimit >= loaded, "loaded limit $loadedLimit covers $loaded bytes")
        }
        assertTrue(loadedLimit < V1TransactionConfig.MAX_LOADED_ACCOUNTS_DATA_SIZE, "loaded limit is sized, not the maximum")
    }

    private class DryRun(val transaction: WireTransaction, val simulation: TransactionSimulationResult)

    /**
     * Run the engine up to signing, then have devnet simulate exactly the
     * transaction it would have signed, with the blockhash it was built on.
     */
    private suspend fun dryRun(instructions: List<Instruction>, config: TxConfig): DryRun {
        val prepared = TxEngine(rpc).prepare(instructions, feePayer, config)
        if (prepared !is TxPrepareResult.Ready) throw AssertionError("engine did not get to signing: $prepared")
        val tx = prepared.transaction
        val sim = rpc.simulateTransactionTyped(tx.toBase64(), sigVerify = false, replaceRecentBlockhash = false)
        return DryRun(tx, sim)
    }

    /** A validator identity with enough SOL to pay for any of these simulations. */
    private suspend fun fundedSystemAccount(): Pubkey {
        val votes = rpc.callRaw("getVoteAccounts")["result"]!!.jsonObject["current"]!!.jsonArray
        for (vote in votes.take(15)) {
            val identity = vote.jsonObject["nodePubkey"]!!.jsonPrimitive.content
            if (rpc.getBalance(identity).lamports > 5_000_000_000L) return Pubkey.fromBase58(identity)
        }
        throw AssertionError("no funded validator identity found on ${DevnetWallet.endpoint}")
    }

    private fun devnet(block: suspend () -> Unit) = runBlocking { block() }
}

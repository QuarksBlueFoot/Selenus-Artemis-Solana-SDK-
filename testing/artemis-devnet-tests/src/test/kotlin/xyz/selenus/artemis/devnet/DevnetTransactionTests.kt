package xyz.selenus.artemis.devnet

import com.selenus.artemis.programs.AssociatedTokenProgram
import com.selenus.artemis.programs.MemoProgram
import com.selenus.artemis.programs.ProgramIds
import com.selenus.artemis.programs.SystemProgram
import com.selenus.artemis.programs.Token2022Program
import com.selenus.artemis.programs.TokenProgram
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.DurableNonce
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.TransactionVersion
import com.selenus.artemis.vtx.TransactionExecutionException
import com.selenus.artemis.vtx.TxConfig
import com.selenus.artemis.vtx.TxEngine
import com.selenus.artemis.vtx.TxResult
import com.selenus.artemis.vtx.TxVersion
import com.selenus.artemis.vtx.WireTransaction
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.MethodOrderer
import org.junit.jupiter.api.Order
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestInstance
import org.junit.jupiter.api.TestMethodOrder

/**
 * Sends real transactions to devnet and checks what the cluster recorded.
 *
 * Unit tests prove the bytes are what Artemis meant to write. These prove a
 * validator accepts them, executes them, charges what the transaction said
 * it would pay, and returns them through RPC in a form Artemis reads back.
 *
 * Skipped unless a funded wallet is configured; see [DevnetWallet].
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
@TestMethodOrder(MethodOrderer.OrderAnnotation::class)
class DevnetTransactionTests {

    private lateinit var rpc: RpcApi
    private lateinit var engine: TxEngine
    private lateinit var payer: Keypair

    private val nonceAccount = Keypair.generate()
    private var nonceCreated = false

    /** Confirmation settings sized for a public endpoint. */
    private val confirmed = TxConfig(awaitConfirmation = true, confirmMaxAttempts = 80, confirmSleepMs = 400,
        version = TxVersion.V0, preferV1 = false)

    @BeforeAll
    fun setUp() = runBlocking {
        val wallet = DevnetWallet.load()
        assumeTrue(wallet != null, "No devnet wallet configured (ARTEMIS_DEVNET_KEYPAIR or DEVNET_WALLET_SEED)")
        payer = wallet!!
        rpc = DevnetWallet.rpc()
        engine = TxEngine(rpc)

        val balance = DevnetWallet.ensureFunded(rpc, payer, MIN_BALANCE)
        println("Devnet wallet ${payer.publicKey.toBase58()} holds $balance lamports on ${DevnetWallet.endpoint}")
        assumeTrue(
            balance >= MIN_BALANCE,
            "Wallet ${payer.publicKey.toBase58()} needs at least $MIN_BALANCE lamports of devnet SOL"
        )
    }

    // ── Plain transfers in each format ──────────────────────────────────────

    @Test
    @Order(1)
    fun `v0 transfer lands and is recorded as version 0`() = devnet {
        val result = engine.execute(listOf(selfTransfer(1)), payer, confirmed)

        val success = landed(result)
        assertEquals(TransactionVersion.V0, success.version)
        val recorded = fetch(success.signature)
        assertEquals(JsonPrimitive(0), recorded["version"])
        assertEquals(BASE_FEE, fee(recorded))
        assertEquals(TransactionVersion.V0, onChainBytes(recorded).version)
    }

    @Test
    @Order(2)
    fun `v1 transfer lands with limits taken from the simulation`() = devnet {
        val config = confirmed.copy(version = TxVersion.V1, computeUnitPrice = 10_000)
        val result = engine.execute(listOf(selfTransfer(1)), payer, config)

        val success = landed(result)
        assertEquals(TransactionVersion.V1, success.version)
        val recorded = fetch(success.signature)
        assertEquals(JsonPrimitive(1), recorded["version"])

        val onChain = onChainBytes(recorded) as WireTransaction.V1
        assertTrue(onChain.verifySignatures())
        val consumed = meta(recorded)["computeUnitsConsumed"]!!.jsonPrimitive.long
        val limit = onChain.config.computeUnitLimit!!
        println("v1 transfer: consumed=$consumed limit=$limit loadedLimit=${onChain.config.loadedAccountsDataSizeLimit} fee=${fee(recorded)}")
        assertTrue(consumed <= limit, "limit $limit covers the $consumed units used")
        assertTrue(limit < 1_000, "limit is sized to the transaction, not left at a default")

        // The fee charged is the base fee plus exactly what the header states.
        assertEquals(BASE_FEE + (onChain.config.priorityFeeLamports ?: 0), fee(recorded))
    }

    @Test
    @Order(3)
    fun `v1 priority fee stated in lamports is charged to the lamport`() = devnet {
        val config = confirmed.copy(version = TxVersion.V1, priorityFeeLamports = 1_234)
        val success = landed(engine.execute(listOf(selfTransfer(1)), payer, config))

        assertEquals(BASE_FEE + 1_234, fee(fetch(success.signature)))
    }

    @Test
    @Order(4)
    fun `auto sends v1 when the transaction is too large for v0`() = devnet {
        // One memo of 1500 bytes cannot fit a 1232 byte packet.
        val memo = MemoProgram.memo("artemis ".repeat(188).take(1500))
        val config = confirmed.copy(version = TxVersion.AUTO)

        val small = landed(engine.execute(listOf(selfTransfer(1)), payer, config))
        assertEquals(TransactionVersion.V0, small.version)

        val large = landed(engine.execute(listOf(memo, selfTransfer(1)), payer, config))
        assertEquals(TransactionVersion.V1, large.version)
        val onChain = onChainBytes(fetch(large.signature))
        assertTrue(onChain.serializedSize > TransactionVersion.V0.maxTransactionSize)
        println("auto: ${onChain.serializedSize} byte transaction landed as v1")
    }

    @Test
    @Order(5)
    fun `externally signed v1 transaction lands`() = devnet {
        val config = confirmed.copy(version = TxVersion.V1)

        // A wallet that returns the whole signed transaction.
        val full = engine.execute(
            instructions = listOf(selfTransfer(1)),
            feePayer = payer.publicKey,
            externalSign = { unsigned -> WireTransaction.decode(unsigned).signedBy(listOf(payer)).serialize() },
            config = config
        )
        assertEquals(TransactionVersion.V1, landed(full).version)

        // A signer that returns only the 64 byte signature.
        val bare = engine.execute(
            instructions = listOf(selfTransfer(2)),
            feePayer = payer.publicKey,
            externalSign = { unsigned -> payer.sign(WireTransaction.decode(unsigned).messageBytes) },
            config = config
        )
        landed(bare)
    }

    // ── Several signers, and durable nonces ─────────────────────────────────

    @Test
    @Order(6)
    fun `v1 transaction with two signers creates a nonce account`() = devnet {
        val rent = rpc.getMinimumBalanceForRentExemption(NONCE_SPACE)
        val instructions = listOf(
            SystemProgram.createAccount(payer.publicKey, nonceAccount.publicKey, rent, NONCE_SPACE, ProgramIds.SYSTEM_PROGRAM),
            SystemProgram.initializeNonceAccount(nonceAccount.publicKey, payer.publicKey)
        )
        val result = engine.execute(
            instructions, listOf(payer, nonceAccount), payer.publicKey, confirmed.copy(version = TxVersion.V1)
        )

        val success = landed(result)
        nonceCreated = true
        val recorded = fetch(success.signature)
        assertEquals(2 * BASE_FEE, fee(recorded), "two signatures, no priority fee")
        assertEquals(2, onChainBytes(recorded).signatures.size)

        val state = readNonce()
        assertEquals(DurableNonce.NonceState.INITIALIZED, state.state)
        assertEquals(payer.publicKey, state.authority)
    }

    @Test
    @Order(7)
    fun `v0 transaction with a durable nonce lands and advances the nonce`() = devnet {
        assumeTrue(nonceCreated, "nonce account was not created")
        val before = readNonce().nonce
        val config = confirmed.copy(
            durableNonce = nonceAccount.publicKey,
            nonceAuthority = payer.publicKey,
            computeUnitPrice = 1_000,
            computeUnitLimit = 5_000
        )
        val success = landed(engine.execute(listOf(selfTransfer(1)), payer, config))

        val onChain = onChainBytes(fetch(success.signature))
        assertEquals(before, onChain.recentBlockhash, "the stored nonce stands in for the blockhash")
        assertNotEquals(before, readNonce().nonce, "the nonce advanced")
    }

    @Test
    @Order(8)
    fun `v1 transaction with a durable nonce lands and advances the nonce`() = devnet {
        assumeTrue(nonceCreated, "nonce account was not created")
        val before = readNonce().nonce
        val config = confirmed.copy(
            version = TxVersion.V1,
            durableNonce = nonceAccount.publicKey,
            nonceAuthority = payer.publicKey
        )
        val success = landed(engine.execute(listOf(selfTransfer(1)), payer, config))

        val onChain = onChainBytes(fetch(success.signature))
        assertEquals(TransactionVersion.V1, onChain.version)
        assertEquals(before, onChain.recentBlockhash)
        assertNotEquals(before, readNonce().nonce)
    }

    @Test
    @Order(9)
    fun `nonce account is closed and its rent returned`() = devnet {
        assumeTrue(nonceCreated, "nonce account was not created")
        val lamports = rpc.getBalance(nonceAccount.publicKey.toBase58()).lamports
        val withdraw = SystemProgram.withdrawNonceAccount(
            nonceAccount.publicKey, payer.publicKey, payer.publicKey, lamports
        )
        landed(engine.execute(listOf(withdraw), payer, confirmed))
        assertEquals(0L, rpc.getBalance(nonceAccount.publicKey.toBase58()).lamports)
    }

    // ── Token programs ──────────────────────────────────────────────────────

    @Test
    @Order(10)
    fun `SPL token mint, associated accounts, mint and transfer in one v1 transaction`() = devnet {
        tokenFlow(ProgramIds.TOKEN_PROGRAM)
    }

    @Test
    @Order(11)
    fun `Token-2022 mint, associated accounts, mint and transfer in one v1 transaction`() = devnet {
        tokenFlow(ProgramIds.TOKEN_2022_PROGRAM)
    }

    private suspend fun tokenFlow(tokenProgram: Pubkey) {
        val mint = Keypair.generate()
        val recipient = Keypair.generate().publicKey
        val decimals = 6
        val rent = rpc.getMinimumBalanceForRentExemption(MINT_SPACE)
        val source = AssociatedTokenProgram.address(payer.publicKey, mint.publicKey, tokenProgram)
        val destination = AssociatedTokenProgram.address(recipient, mint.publicKey, tokenProgram)
        val legacy = tokenProgram == ProgramIds.TOKEN_PROGRAM

        val instructions = listOf(
            SystemProgram.createAccount(payer.publicKey, mint.publicKey, rent, MINT_SPACE, tokenProgram),
            if (legacy) TokenProgram.initializeMint2(mint.publicKey, decimals, payer.publicKey)
            else Token2022Program.initializeMint2(mint.publicKey, decimals, payer.publicKey),
            AssociatedTokenProgram.createAssociatedTokenAccountIdempotent(
                payer.publicKey, source, payer.publicKey, mint.publicKey, tokenProgram
            ),
            AssociatedTokenProgram.createAssociatedTokenAccountIdempotent(
                payer.publicKey, destination, recipient, mint.publicKey, tokenProgram
            ),
            if (legacy) TokenProgram.mintTo(mint.publicKey, source, payer.publicKey, 5_000_000)
            else Token2022Program.mintToChecked(mint.publicKey, source, payer.publicKey, 5_000_000, decimals),
            if (legacy) TokenProgram.transferChecked(source, mint.publicKey, destination, payer.publicKey, 1_250_000, decimals)
            else Token2022Program.transferChecked(source, mint.publicKey, destination, payer.publicKey, 1_250_000, decimals)
        )
        val result = engine.execute(
            instructions, listOf(payer, mint), payer.publicKey,
            confirmed.copy(version = TxVersion.V1, computeUnitPrice = 1_000)
        )

        val success = landed(result)
        val onChain = onChainBytes(fetch(success.signature)) as WireTransaction.V1
        println(
            "token flow (${if (legacy) "SPL Token" else "Token-2022"}): ${onChain.serializedSize} bytes, " +
                "limit=${onChain.config.computeUnitLimit}, loaded=${onChain.config.loadedAccountsDataSizeLimit}"
        )
        assertEquals("3750000", rpc.getTokenAccountBalanceTyped(source.toBase58()).amount)
        assertEquals("1250000", rpc.getTokenAccountBalanceTyped(destination.toBase58()).amount)
    }

    // ── Failure handling against a real cluster ─────────────────────────────

    @Test
    @Order(12)
    fun `simulation failure is returned before anything is signed or sent`() = devnet {
        val tooMuch = rpc.getBalance(payer.publicKey.toBase58()).lamports + 1_000_000_000L
        val broke = Keypair.generate().publicKey
        val result = engine.execute(
            listOf(SystemProgram.transfer(payer.publicKey, broke, tooMuch)), payer,
            confirmed.copy(version = TxVersion.V1)
        )

        assertTrue(result is TxResult.SimulationFailed, "got $result")
        val logs = (result as TxResult.SimulationFailed).logs.orEmpty()
        assertTrue(logs.any { it.contains("insufficient lamports") }, logs.toString())
    }

    @Test
    @Order(13)
    fun `a transaction that fails on chain is reported with its error and not sent again`() = devnet {
        val tooMuch = rpc.getBalance(payer.publicKey.toBase58()).lamports + 1_000_000_000L
        val broke = Keypair.generate().publicKey
        val before = rpc.getBalance(payer.publicKey.toBase58()).lamports
        val config = confirmed.copy(version = TxVersion.V1, simulate = false, skipPreflight = true)
        val result = engine.execute(listOf(SystemProgram.transfer(payer.publicKey, broke, tooMuch)), payer, config)

        assertTrue(result is TxResult.SendFailed, "got $result")
        val failed = result as TxResult.SendFailed
        assertEquals(1, failed.attempts)
        val error = failed.error
        assertTrue(error is TransactionExecutionException, "got $error")
        assertTrue((error as TransactionExecutionException).err.contains("InstructionError"), error.err)

        // It landed once and paid one fee: nothing was signed a second time.
        assertEquals(before - BASE_FEE, rpc.getBalance(payer.publicKey.toBase58()).lamports)
        assertNotNull(meta(fetch(error.signature))["err"].takeUnless { it is JsonNull })
    }

    // ── Reading v1 back through RPC ─────────────────────────────────────────

    @Test
    @Order(14)
    fun `blocks and transactions containing v1 are readable with the default settings`() = devnet {
        val success = landed(
            engine.execute(listOf(selfTransfer(1)), payer, confirmed.copy(version = TxVersion.V1))
        )
        val recorded = fetch(success.signature)
        val slot = recorded["slot"]!!.jsonPrimitive.long

        val block = rpc.getBlock(slot, transactionDetails = "signatures")
        val signatures = block["signatures"]!!.jsonArray.map { it.jsonPrimitive.content }
        assertTrue(success.signature in signatures)

        // A client that still asks for version 0 is refused by the node.
        val refused = runCatching { rpc.getTransaction(success.signature, maxSupportedTransactionVersion = 0) }
        assertTrue(refused.isFailure, "a node refuses to return a v1 transaction to a version 0 client")
    }

    // ── Helpers ─────────────────────────────────────────────────────────────

    private fun devnet(block: suspend () -> Unit) = runBlocking { block() }

    private fun selfTransfer(lamports: Long): Instruction =
        SystemProgram.transfer(payer.publicKey, payer.publicKey, lamports)

    private fun landed(result: TxResult): TxResult.Success {
        if (result !is TxResult.Success) {
            val detail = when (result) {
                is TxResult.SimulationFailed -> "simulation failed: ${result.error} ${result.logs}"
                is TxResult.SendFailed -> "send failed after ${result.attempts} attempt(s): ${result.error}"
                is TxResult.ConfirmationFailed -> "not confirmed: ${result.signature}"
                else -> result.toString()
            }
            throw AssertionError(detail)
        }
        println("  landed ${result.version} ${result.signature}")
        return result
    }

    /** The transaction as the cluster recorded it. Retries while the node catches up. */
    private suspend fun fetch(signature: String): JsonObject {
        var last: Throwable? = null
        repeat(20) {
            try {
                return rpc.getTransaction(signature, commitment = "confirmed", encoding = "base64")
            } catch (e: Exception) {
                last = e
                delay(500)
            }
        }
        throw AssertionError("transaction $signature not returned by getTransaction", last)
    }

    private fun meta(recorded: JsonObject): JsonObject = recorded["meta"]!!.jsonObject

    private fun fee(recorded: JsonObject): Long = meta(recorded)["fee"]!!.jsonPrimitive.long

    private fun onChainBytes(recorded: JsonObject): WireTransaction {
        val bytes = PlatformBase64.decode(recorded["transaction"]!!.jsonArray[0].jsonPrimitive.content)
        val decoded = WireTransaction.decode(bytes)
        assertArrayEquals(bytes, decoded.serialize(), "decoding and re-encoding returns the recorded bytes")
        return decoded
    }

    private suspend fun readNonce(): DurableNonce.NonceAccountData {
        val data = rpc.getAccountInfoBase64(nonceAccount.publicKey.toBase58())
        assertNotNull(data, "nonce account exists")
        return DurableNonce.parseNonceAccount(data!!) ?: throw AssertionError("nonce account did not parse")
    }

    private companion object {
        const val BASE_FEE = 5_000L
        const val MIN_BALANCE = 50_000_000L
        const val NONCE_SPACE = 80L
        const val MINT_SPACE = 82L
    }
}

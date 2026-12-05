package xyz.selenus.artemis.devnet

import com.selenus.artemis.programs.SystemProgram
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.TransactionSimulationResult
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.token2022.AdvancedToken2022Extensions
import com.selenus.artemis.token2022.AdvancedToken2022Extensions.AccountState
import com.selenus.artemis.token2022.AdvancedToken2022Extensions.MintExtension
import com.selenus.artemis.token2022.Token2022Extensions
import com.selenus.artemis.token2022.Token2022Program
import com.selenus.artemis.token2022.Token2022Tlv.ExtensionType
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.vtx.TxConfig
import com.selenus.artemis.vtx.TxEngine
import com.selenus.artemis.vtx.TxPrepareResult
import com.selenus.artemis.vtx.TxVersion
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestInstance
import com.selenus.artemis.programs.Token2022Program as Token2022Accounts

/**
 * Checks the `artemis-token2022` instruction builders against the Token-2022
 * program deployed on devnet, without spending anything.
 *
 * Each test builds a v1 transaction with [TxEngine.prepare] and has devnet
 * simulate exactly that transaction with signature checks off. The fee payer
 * is a funded validator identity found on the cluster, as in
 * [DevnetClusterTests]; every other account is a freshly generated key.
 * Where an instruction changes state, the simulation returns the accounts
 * afterwards and the test decodes them, so a field written at the wrong
 * offset fails even when the program accepts the instruction.
 *
 * Runs when `ARTEMIS_DEVNET_LIVE=1` or `ARTEMIS_DEVNET_RPC` is set.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DevnetToken2022Tests {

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

    // ── Mint creation ───────────────────────────────────────────────────────

    @Test
    fun `a mint with nine extensions is created exactly as prepareMintWithExtensions builds it`() = devnet {
        val mint = newKey()
        val mintAuthority = newKey()
        val freezeAuthority = newKey()
        val feeConfigAuthority = newKey()
        val withdrawAuthority = newKey()
        val rateAuthority = newKey()
        val delegate = newKey()
        val closeAuthority = newKey()
        val pointerAuthority = newKey()
        val hookAuthority = newKey()
        val extensions = listOf(
            MintExtension.TransferFee(feeConfigAuthority, withdrawAuthority, 50, 5_000),
            MintExtension.InterestBearing(rateAuthority, 300),
            MintExtension.PermanentDelegate(delegate),
            MintExtension.MintCloseAuthority(closeAuthority),
            MintExtension.MetadataPointer(pointerAuthority, mint),
            MintExtension.DefaultAccountState(AccountState.INITIALIZED),
            MintExtension.TransferHook(hookAuthority, NONE),
            MintExtension.GroupPointer(pointerAuthority, mint),
            MintExtension.GroupMemberPointer(pointerAuthority, mint)
        )
        val space = AdvancedToken2022Extensions.calculateMintSpace(extensions)
        val rent = rpc.getMinimumBalanceForRentExemption(space.toLong())
        assertEquals(683, space)
        // The cluster's figure is (128 + space) times its per-byte rate, and the
        // mainnet-rate default never funds less than the cluster asks for.
        val lamportsPerByte = rpc.getMinimumBalanceForRentExemption(0) / 128
        println("devnet rent: $lamportsPerByte lamports per byte, $rent for $space bytes")
        assertEquals(rent, AdvancedToken2022Extensions.rentExemptMinimum(space, lamportsPerByte), "rent-exempt minimum at the cluster's rate")
        assertTrue(AdvancedToken2022Extensions.rentExemptMinimum(space) >= rent, "the default covers the cluster's minimum")

        val run = simulate(
            AdvancedToken2022Extensions.prepareMintWithExtensions(
                mint, 6, mintAuthority, freezeAuthority, feePayer, extensions, lamports = rent
            ),
            watch = listOf(mint)
        )
        run.assertSuccess("nine-extension mint")
        assertEquals(1 + extensions.size, run.tokenProgramSuccesses, "every extension and InitializeMint2 ran")

        val data = run.account(mint)
        assertEquals(space, data.size)
        assertMintBase(data, mintAuthority, freezeAuthority, decimals = 6, supply = 0)

        val fee = extension(data, ExtensionType.TRANSFER_FEE_CONFIG)
        assertEquals(feeConfigAuthority, pubkeyAt(fee, 0))
        assertEquals(withdrawAuthority, pubkeyAt(fee, 32))
        assertEquals(5_000L, u64At(fee, NEWER_FEE_MAXIMUM))
        assertEquals(50, u16At(fee, NEWER_FEE_BPS))
        val interest = extension(data, ExtensionType.INTEREST_BEARING_CONFIG)
        assertEquals(rateAuthority, pubkeyAt(interest, 0))
        assertEquals(300, i16At(interest, CURRENT_RATE))
        assertEquals(delegate, pubkeyAt(extension(data, ExtensionType.PERMANENT_DELEGATE), 0))
        assertEquals(closeAuthority, pubkeyAt(extension(data, ExtensionType.MINT_CLOSE_AUTHORITY), 0))
        assertArrayEquals(byteArrayOf(AccountState.INITIALIZED.value), extension(data, ExtensionType.DEFAULT_ACCOUNT_STATE))
        assertPointer(data, ExtensionType.METADATA_POINTER, pointerAuthority, mint)
        assertPointer(data, ExtensionType.TRANSFER_HOOK, hookAuthority, NONE)
        assertPointer(data, ExtensionType.GROUP_POINTER, pointerAuthority, mint)
        assertPointer(data, ExtensionType.GROUP_MEMBER_POINTER, pointerAuthority, mint)
    }

    @Test
    fun `confidential and non-transferable mints with absent authorities and a frozen default state are created`() = devnet {
        val mint = newKey()
        val soulboundMint = newKey()
        val mintAuthority = newKey()
        val freezeAuthority = newKey()
        val confidentialAuthority = newKey()
        val delegate = newKey()
        val owner = newKey()
        val account = newKey()
        val extensions = listOf(
            MintExtension.ConfidentialTransfer(confidentialAuthority, autoApprove = true, auditorPubkey = null),
            MintExtension.InterestBearing(rateAuthority = null, rate = -25),
            MintExtension.MetadataPointer(authority = null, metadataAddress = mint),
            MintExtension.DefaultAccountState(AccountState.FROZEN),
            MintExtension.MintCloseAuthority(authority = null),
            MintExtension.PermanentDelegate(delegate)
        )
        // Devnet rejects NonTransferable together with ConfidentialTransfer, so it gets its own mint.
        val soulboundExtensions = listOf(MintExtension.NonTransferable, MintExtension.DefaultAccountState(AccountState.FROZEN))
        val space = AdvancedToken2022Extensions.calculateMintSpace(extensions)
        val soulboundSpace = AdvancedToken2022Extensions.calculateMintSpace(soulboundExtensions)
        assertEquals(436, space)
        assertEquals(175, soulboundSpace)
        // A non-transferable mint's accounts carry ImmutableOwner and NonTransferableAccount.
        val accountSpace = accountSpace(ExtensionType.IMMUTABLE_OWNER, ExtensionType.NON_TRANSFERABLE_ACCOUNT)

        val run = simulate(
            AdvancedToken2022Extensions.prepareMintWithExtensions(
                mint, 0, mintAuthority, freezeAuthority, feePayer, extensions, lamports = rent(space)
            ) + AdvancedToken2022Extensions.prepareMintWithExtensions(
                soulboundMint, 0, mintAuthority, freezeAuthority, feePayer, soulboundExtensions, lamports = rent(soulboundSpace)
            ) + listOf(
                SystemProgram.createAccount(feePayer, account, rent(accountSpace), accountSpace.toLong(), Token2022Program.PROGRAM_ID),
                AdvancedToken2022Extensions.initializeImmutableOwner(account),
                Token2022Accounts.initializeAccount3(account, soulboundMint, owner)
            ),
            watch = listOf(mint, soulboundMint, account)
        )
        run.assertSuccess("confidential and non-transferable mints")

        val data = run.account(mint)
        assertEquals(space, data.size)
        assertMintBase(data, mintAuthority, freezeAuthority, decimals = 0, supply = 0)
        val confidential = extension(data, ExtensionType.CONFIDENTIAL_TRANSFER_MINT)
        assertEquals(65, confidential.size)
        assertEquals(confidentialAuthority, pubkeyAt(confidential, 0))
        assertEquals(1, confidential[32].toInt(), "auto-approve new accounts")
        assertEquals(NONE, pubkeyAt(confidential, 33), "no auditor")
        val soulbound = run.account(soulboundMint)
        assertEquals(soulboundSpace, soulbound.size)
        assertEquals(0, extension(soulbound, ExtensionType.NON_TRANSFERABLE).size)
        assertArrayEquals(byteArrayOf(AccountState.FROZEN.value), extension(soulbound, ExtensionType.DEFAULT_ACCOUNT_STATE))
        val interest = extension(data, ExtensionType.INTEREST_BEARING_CONFIG)
        assertEquals(NONE, pubkeyAt(interest, 0))
        assertEquals(-25, i16At(interest, CURRENT_RATE))
        assertPointer(data, ExtensionType.METADATA_POINTER, NONE, mint)
        assertArrayEquals(byteArrayOf(AccountState.FROZEN.value), extension(data, ExtensionType.DEFAULT_ACCOUNT_STATE))
        assertEquals(NONE, pubkeyAt(extension(data, ExtensionType.MINT_CLOSE_AUTHORITY), 0))
        assertEquals(delegate, pubkeyAt(extension(data, ExtensionType.PERMANENT_DELEGATE), 0))

        val tokenAccount = run.account(account)
        assertEquals(accountSpace, tokenAccount.size)
        assertEquals(AccountState.FROZEN.value, tokenAccount[ACCOUNT_STATE], "new accounts start frozen")
    }

    @Test
    fun `a mint whose size would equal a multisig gets two more bytes and is created`() = devnet {
        val mint = newKey()
        val withdrawAuthority = newKey()
        val extensions = listOf(
            MintExtension.TransferFee(transferFeeConfigAuthority = null, withdrawWithheldAuthority = withdrawAuthority, transferFeeBasisPoints = 10_000, maximumFee = 1),
            MintExtension.MintCloseAuthority(newKey()),
            MintExtension.PermanentDelegate(newKey()),
            MintExtension.DefaultAccountState(AccountState.INITIALIZED)
        )
        val space = AdvancedToken2022Extensions.calculateMintSpace(extensions)
        assertEquals(357, space)

        val run = simulate(
            AdvancedToken2022Extensions.prepareMintWithExtensions(mint, 9, newKey(), null, feePayer, extensions, lamports = rent(space)),
            watch = listOf(mint)
        )
        run.assertSuccess("357-byte mint")

        val fee = extension(run.account(mint), ExtensionType.TRANSFER_FEE_CONFIG)
        assertEquals(NONE, pubkeyAt(fee, 0), "absent config authority")
        assertEquals(withdrawAuthority, pubkeyAt(fee, 32))
        assertEquals(1L, u64At(fee, NEWER_FEE_MAXIMUM))
        assertEquals(10_000, u16At(fee, NEWER_FEE_BPS))
    }

    @Test
    fun `a mint one byte larger than calculateMintSpace is rejected`() = devnet {
        val mint = newKey()
        val extensions = listOf(MintExtension.MetadataPointer(newKey(), mint))
        val space = AdvancedToken2022Extensions.calculateMintSpace(extensions) + 1
        val instructions = AdvancedToken2022Extensions.prepareMintWithExtensions(mint, 6, newKey(), null, feePayer, extensions).toMutableList()
        instructions[0] = SystemProgram.createAccount(feePayer, mint, rent(space), space.toLong(), Token2022Program.PROGRAM_ID)

        val failure = simulateFailure(instructions)
        println("oversized mint: ${failure.error}")
        assertTrue(failure.error.orEmpty().contains("InvalidAccountData"), "${failure.error} ${failure.logs}")
    }

    @Test
    fun `devnet rejects the confidential transfer pairings validateExtensions refuses`() = devnet {
        val confidential = MintExtension.ConfidentialTransfer(newKey(), autoApprove = true, auditorPubkey = null)
        val pairings = listOf(
            listOf(confidential, MintExtension.NonTransferable),
            listOf(confidential, MintExtension.TransferFee(newKey(), newKey(), 10, 100))
        )
        for (extensions in pairings) {
            assertEquals(1, AdvancedToken2022Extensions.validateExtensions(extensions).size, "validateExtensions refuses $extensions")
            // Built without prepareMintWithExtensions, which would refuse it before devnet sees it.
            val mint = newKey()
            val space = AdvancedToken2022Extensions.calculateMintSpace(extensions)
            val instructions = listOf(SystemProgram.createAccount(feePayer, mint, rent(space), space.toLong(), Token2022Program.PROGRAM_ID)) +
                extensions.map { extension ->
                    when (extension) {
                        is MintExtension.ConfidentialTransfer -> AdvancedToken2022Extensions.initializeConfidentialTransferMint(
                            mint, extension.authority, extension.autoApprove, extension.auditorPubkey
                        )
                        is MintExtension.TransferFee -> AdvancedToken2022Extensions.initializeTransferFeeConfig(
                            mint, extension.transferFeeConfigAuthority, extension.withdrawWithheldAuthority,
                            extension.transferFeeBasisPoints, extension.maximumFee
                        )
                        else -> AdvancedToken2022Extensions.initializeNonTransferableMint(mint)
                    }
                } +
                Token2022Program.initializeMint2(mint, 0, newKey(), null)

            val failure = simulateFailure(instructions)
            println("${extensions.map { it::class.simpleName }}: ${failure.error}")
            // TokenError::InvalidExtensionCombination, raised by InitializeMint2
            assertTrue(failure.error.orEmpty().contains("[${instructions.lastIndex},{\"Custom\":51}]"), "${failure.error} ${failure.logs}")
        }
    }

    // ── Operations on a mint created in the same transaction ────────────────

    @Test
    fun `account, CPI guard, memo, rate, fee, withdraw, pointer and default-state instructions run on a new mint`() = devnet {
        val mint = newKey()
        val mintAuthority = newKey()
        val freezeAuthority = newKey()
        val feeConfigAuthority = newKey()
        val withdrawAuthority = newKey()
        val rateAuthority = newKey()
        val pointerAuthority = newKey()
        val hookAuthority = newKey()
        val owner = newKey()
        val accountA = newKey()
        val accountB = newKey()
        val newMetadata = newKey()
        val hookProgram = newKey()
        val decimals = 6

        val extensions = listOf(
            MintExtension.TransferFee(feeConfigAuthority, withdrawAuthority, 50, 5_000),
            MintExtension.InterestBearing(rateAuthority, 300),
            MintExtension.PermanentDelegate(newKey()),
            MintExtension.MintCloseAuthority(newKey()),
            MintExtension.MetadataPointer(pointerAuthority, mint),
            MintExtension.DefaultAccountState(AccountState.INITIALIZED),
            MintExtension.TransferHook(hookAuthority, NONE),
            MintExtension.GroupPointer(pointerAuthority, mint),
            MintExtension.GroupMemberPointer(pointerAuthority, mint)
        )
        val mintSpace = AdvancedToken2022Extensions.calculateMintSpace(extensions)
        // Accounts of this mint carry TransferFeeAmount and TransferHookAccount;
        // A also gets room for ImmutableOwner, MemoTransfer and CpiGuard.
        val spaceA = accountSpace(
            ExtensionType.IMMUTABLE_OWNER, ExtensionType.TRANSFER_FEE_AMOUNT, ExtensionType.TRANSFER_HOOK_ACCOUNT,
            ExtensionType.MEMO_TRANSFER, ExtensionType.CPI_GUARD
        )
        val spaceB = accountSpace(ExtensionType.TRANSFER_FEE_AMOUNT, ExtensionType.TRANSFER_HOOK_ACCOUNT)

        val instructions = AdvancedToken2022Extensions.prepareMintWithExtensions(
            mint, decimals, mintAuthority, freezeAuthority, feePayer, extensions, lamports = rent(mintSpace)
        ) + listOf(
            SystemProgram.createAccount(feePayer, accountA, rent(spaceA), spaceA.toLong(), Token2022Program.PROGRAM_ID),
            AdvancedToken2022Extensions.initializeImmutableOwner(accountA),
            Token2022Accounts.initializeAccount3(accountA, mint, owner),
            SystemProgram.createAccount(feePayer, accountB, rent(spaceB), spaceB.toLong(), Token2022Program.PROGRAM_ID),
            Token2022Accounts.initializeAccount3(accountB, mint, owner),
            Token2022Program.mintTo(mint, accountA, mintAuthority, 2_000_000),
            AdvancedToken2022Extensions.enableCpiGuard(accountA, owner),
            AdvancedToken2022Extensions.disableCpiGuard(accountA, owner),
            // 0.5% of 1,000,000 is 5,000, withheld in B
            Token2022Program.transferChecked(accountA, mint, accountB, owner, 1_000_000, decimals),
            Token2022Program.withdrawWithheldTokensFromAccounts(mint, accountA, withdrawAuthority, listOf(accountB)),
            Token2022Program.withdrawWithheldTokensFromMint(mint, accountA, withdrawAuthority),
            Token2022Extensions.setMemoTransferRequired(accountA, owner, enabled = true),
            AdvancedToken2022Extensions.updateInterestRate(mint, rateAuthority, -100),
            Token2022Extensions.setTransferFee(mint, feeConfigAuthority, 120, 9_000),
            AdvancedToken2022Extensions.updateMetadataPointer(mint, pointerAuthority, newMetadata),
            AdvancedToken2022Extensions.updateDefaultAccountState(mint, freezeAuthority, AccountState.FROZEN),
            Token2022Program.burn(accountB, mint, owner, 995_000),
            Token2022Program.closeAccount(accountB, feePayer, owner),
            AdvancedToken2022Extensions.updateTransferHook(mint, hookAuthority, hookProgram)
        )

        val run = simulate(instructions, watch = listOf(mint, accountA, accountB))
        run.assertSuccess("operations on a new mint")
        assertEquals(instructions.count { it.programId == Token2022Program.PROGRAM_ID }, run.tokenProgramSuccesses)

        val mintData = run.account(mint)
        assertMintBase(mintData, mintAuthority, freezeAuthority, decimals = decimals, supply = 1_005_000)
        val fee = extension(mintData, ExtensionType.TRANSFER_FEE_CONFIG)
        assertEquals(0L, u64At(fee, WITHHELD_AMOUNT), "nothing withheld on the mint")
        assertEquals(5_000L, u64At(fee, OLDER_FEE_MAXIMUM))
        assertEquals(50, u16At(fee, OLDER_FEE_BPS))
        assertEquals(9_000L, u64At(fee, NEWER_FEE_MAXIMUM))
        assertEquals(120, u16At(fee, NEWER_FEE_BPS))
        assertEquals(u64At(fee, OLDER_FEE_EPOCH) + 2, u64At(fee, NEWER_FEE_EPOCH), "new fee applies two epochs on")
        assertEquals(-100, i16At(extension(mintData, ExtensionType.INTEREST_BEARING_CONFIG), CURRENT_RATE))
        assertPointer(mintData, ExtensionType.METADATA_POINTER, pointerAuthority, newMetadata)
        assertPointer(mintData, ExtensionType.TRANSFER_HOOK, hookAuthority, hookProgram)
        assertArrayEquals(byteArrayOf(AccountState.FROZEN.value), extension(mintData, ExtensionType.DEFAULT_ACCOUNT_STATE))

        val a = run.account(accountA)
        assertEquals(spaceA, a.size)
        assertEquals(mint, pubkeyAt(a, 0))
        assertEquals(owner, pubkeyAt(a, 32))
        assertEquals(1_005_000L, u64At(a, ACCOUNT_AMOUNT), "kept 1,000,000 and received the 5,000 withheld in B")
        assertEquals(AccountState.INITIALIZED.value, a[ACCOUNT_STATE])
        assertEquals(0L, u64At(extension(a, ExtensionType.TRANSFER_FEE_AMOUNT), 0))
        assertArrayEquals(byteArrayOf(1), extension(a, ExtensionType.MEMO_TRANSFER), "memo required")
        assertArrayEquals(byteArrayOf(0), extension(a, ExtensionType.CPI_GUARD), "CPI guard off again")
        assertEquals(0, extension(a, ExtensionType.IMMUTABLE_OWNER).size)
        assertEquals(0, run.accountOrNull(accountB)?.size ?: 0, "B was closed")
    }

    // ── Confidential transfer account configuration ─────────────────────────

    @Test
    fun `configure account is decoded and reaches the proof check`() = devnet {
        // Proofs come from the ZK ElGamal proof program, so this cannot be run to
        // success here. With a proof instruction offset of 0 the program decodes
        // the 45-byte payload and then requires the proof account to belong to the
        // proof program; a payload of the wrong length fails earlier with
        // InvalidInstructionData.
        val mint = newKey()
        val owner = newKey()
        val account = newKey()
        val extensions = listOf(MintExtension.ConfidentialTransfer(null, autoApprove = true, auditorPubkey = null))
        val accountSpace = accountSpace(ExtensionType.CONFIDENTIAL_TRANSFER_ACCOUNT)
        val instructions = AdvancedToken2022Extensions.prepareMintWithExtensions(
            mint, 2, newKey(), null, feePayer, extensions,
            lamports = rent(AdvancedToken2022Extensions.calculateMintSpace(extensions))
        ) + listOf(
            SystemProgram.createAccount(feePayer, account, rent(accountSpace), accountSpace.toLong(), Token2022Program.PROGRAM_ID),
            Token2022Accounts.initializeAccount3(account, mint, owner),
            AdvancedToken2022Extensions.configureConfidentialTransferAccount(
                tokenAccount = account,
                mint = mint,
                owner = owner,
                decryptableZeroBalance = ByteArray(36),
                maximumPendingBalanceCreditCounter = 65_536,
                proofInstructionOffset = 0,
                proofAccount = newKey()
            )
        )

        val failure = simulateFailure(instructions)
        println("configure account: ${failure.error}")
        failure.logs.orEmpty().forEach { println("  $it") }
        val configureIndex = instructions.lastIndex
        assertTrue(failure.error.orEmpty().contains("IncorrectProgramId"), "${failure.error} ${failure.logs}")
        assertTrue(failure.error.orEmpty().contains("[$configureIndex,"), "failed at ConfigureAccount: ${failure.error}")
    }

    // ── Helpers ─────────────────────────────────────────────────────────────

    private class Simulation(
        val result: TransactionSimulationResult,
        private val accounts: Map<String, ByteArray?>,
        val serializedSize: Int
    ) {
        val tokenProgramSuccesses: Int
            get() = result.logs.orEmpty().count { it == "Program ${Token2022Program.PROGRAM_ID.toBase58()} success" }

        fun assertSuccess(what: String) {
            println("$what: units=${result.unitsConsumed} loaded=${result.loadedAccountsDataSize} size=$serializedSize")
            assertTrue(result.isSuccess, "devnet rejected the $what: ${result.err} ${result.logs}")
        }

        fun accountOrNull(address: Pubkey): ByteArray? = accounts[address.toBase58()]

        fun account(address: Pubkey): ByteArray =
            accountOrNull(address) ?: throw AssertionError("the simulation returned no data for ${address.toBase58()}")
    }

    /**
     * Run the engine up to signing as a v1 transaction, then have devnet
     * simulate exactly that transaction and return [watch] as they are after it.
     */
    private suspend fun simulate(instructions: List<Instruction>, watch: List<Pubkey>): Simulation {
        val prepared = TxEngine(rpc).prepare(instructions, feePayer, TxConfig(version = TxVersion.V1))
        if (prepared !is TxPrepareResult.Ready) throw AssertionError("engine did not get to signing: $prepared")
        val tx = prepared.transaction
        val params = buildJsonArray {
            add(JsonPrimitive(tx.toBase64()))
            add(buildJsonObject {
                put("encoding", "base64")
                put("sigVerify", false)
                put("replaceRecentBlockhash", false)
                put("commitment", "processed")
                put("accounts", buildJsonObject {
                    put("encoding", "base64")
                    put("addresses", JsonArray(watch.map { JsonPrimitive(it.toBase58()) }))
                })
            })
        }
        val value = rpc.callRaw("simulateTransaction", params)["result"]!!.jsonObject["value"]!!.jsonObject
        val returned = value["accounts"] as? JsonArray
        val accounts = watch.withIndex().associate { (i, address) ->
            val data = (returned?.getOrNull(i) as? JsonObject)?.get("data")?.jsonArray?.get(0)?.jsonPrimitive?.content
            address.toBase58() to data?.let { PlatformBase64.decode(it) }
        }
        return Simulation(TransactionSimulationResult.fromJson(value), accounts, tx.serializedSize)
    }

    /** Run the engine on a transaction devnet is expected to reject, and return the rejection. */
    private suspend fun simulateFailure(instructions: List<Instruction>): TxPrepareResult.SimulationFailed {
        val prepared = TxEngine(rpc).prepare(instructions, feePayer, TxConfig(version = TxVersion.V1))
        return prepared as? TxPrepareResult.SimulationFailed
            ?: throw AssertionError("devnet accepted a transaction it should reject: $prepared")
    }

    private fun rent(space: Int): Long = AdvancedToken2022Extensions.rentExemptMinimum(space)

    /** Size of a token account carrying [extensions], as spl-token-2022 computes it. */
    private fun accountSpace(vararg extensions: Int): Int {
        val space = ACCOUNT_TLV_BASE + extensions.sumOf { 4 + ACCOUNT_EXTENSION_LENGTHS.getValue(it) }
        return if (space == 355) space + 2 else space
    }

    private fun assertMintBase(data: ByteArray, mintAuthority: Pubkey, freezeAuthority: Pubkey?, decimals: Int, supply: Long) {
        assertEquals(1L, u32At(data, 0), "mint authority present")
        assertEquals(mintAuthority, pubkeyAt(data, 4))
        assertEquals(supply, u64At(data, 36))
        assertEquals(decimals, data[44].toInt())
        assertEquals(1, data[45].toInt(), "initialized")
        assertEquals(if (freezeAuthority == null) 0L else 1L, u32At(data, 46))
        freezeAuthority?.let { assertEquals(it, pubkeyAt(data, 50)) }
        assertEquals(1, data[165].toInt(), "account type Mint")
    }

    private fun assertPointer(data: ByteArray, type: Int, authority: Pubkey, address: Pubkey) {
        val value = extension(data, type)
        assertEquals(64, value.size)
        assertEquals(authority, pubkeyAt(value, 0), "authority of extension $type")
        assertEquals(address, pubkeyAt(value, 32), "address of extension $type")
    }

    /** Value of the TLV entry of [type] in a Token-2022 account, read the way the program lays it out. */
    private fun extension(data: ByteArray, type: Int): ByteArray {
        val seen = ArrayList<String>()
        var offset = ACCOUNT_TLV_BASE
        while (offset + 4 <= data.size) {
            val entryType = u16At(data, offset)
            val length = u16At(data, offset + 2)
            if (entryType == 0) break
            if (entryType == type) return data.copyOfRange(offset + 4, offset + 4 + length)
            seen += "$entryType:$length"
            offset += 4 + length
        }
        throw AssertionError("extension $type not found in ${data.size} bytes; entries (type:length) $seen")
    }

    private fun newKey(): Pubkey = Keypair.generate().publicKey

    private fun pubkeyAt(data: ByteArray, offset: Int) = Pubkey(data.copyOfRange(offset, offset + 32))

    private fun u16At(data: ByteArray, offset: Int): Int =
        (data[offset].toInt() and 0xFF) or ((data[offset + 1].toInt() and 0xFF) shl 8)

    private fun i16At(data: ByteArray, offset: Int): Int = u16At(data, offset).toShort().toInt()

    private fun u32At(data: ByteArray, offset: Int): Long =
        (0 until 4).fold(0L) { acc, i -> acc or ((data[offset + i].toLong() and 0xFF) shl (8 * i)) }

    private fun u64At(data: ByteArray, offset: Int): Long =
        (0 until 8).fold(0L) { acc, i -> acc or ((data[offset + i].toLong() and 0xFF) shl (8 * i)) }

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

    private companion object {
        val NONE = Pubkey(ByteArray(32))

        /** TLV entries start after the 165-byte base and the account type byte, for mints and accounts alike. */
        const val ACCOUNT_TLV_BASE = 166

        // Token account base layout
        const val ACCOUNT_AMOUNT = 64
        const val ACCOUNT_STATE = 108

        // TransferFeeConfig: authorities, withheld amount, then older and newer fees (epoch, maximum, bps)
        const val WITHHELD_AMOUNT = 64
        const val OLDER_FEE_EPOCH = 72
        const val OLDER_FEE_MAXIMUM = 80
        const val OLDER_FEE_BPS = 88
        const val NEWER_FEE_EPOCH = 90
        const val NEWER_FEE_MAXIMUM = 98
        const val NEWER_FEE_BPS = 106

        // InterestBearingConfig: authority, initialization timestamp, average rate, last update, current rate
        const val CURRENT_RATE = 50

        val ACCOUNT_EXTENSION_LENGTHS = mapOf(
            ExtensionType.TRANSFER_FEE_AMOUNT to 8,
            ExtensionType.CONFIDENTIAL_TRANSFER_ACCOUNT to 295,
            ExtensionType.IMMUTABLE_OWNER to 0,
            ExtensionType.MEMO_TRANSFER to 1,
            ExtensionType.CPI_GUARD to 1,
            ExtensionType.NON_TRANSFERABLE_ACCOUNT to 0,
            ExtensionType.TRANSFER_HOOK_ACCOUNT to 1
        )
    }
}

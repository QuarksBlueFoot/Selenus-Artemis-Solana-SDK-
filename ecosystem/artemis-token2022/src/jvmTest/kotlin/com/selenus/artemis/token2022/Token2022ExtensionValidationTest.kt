package com.selenus.artemis.token2022

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.token2022.AdvancedToken2022Extensions.MintExtension
import com.selenus.artemis.tx.Instruction
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.test.assertFailsWith

/**
 * Tests for [AdvancedToken2022Extensions]: extension validation, mint sizing,
 * and the exact bytes and accounts of each instruction builder.
 */
class Token2022ExtensionValidationTest {

    private val dummyKey = Pubkey(ByteArray(32) { 0x42 })

    // ════════════════════════════════════════════════════════════════════════
    // validateExtensions tests
    // ════════════════════════════════════════════════════════════════════════

    @Test
    fun `valid single extension passes`() {
        val errors = AdvancedToken2022Extensions.validateExtensions(
            listOf(AdvancedToken2022Extensions.MintExtension.NonTransferable)
        )
        assertTrue(errors.isEmpty())
    }

    @Test
    fun `compatible extensions pass validation`() {
        val errors = AdvancedToken2022Extensions.validateExtensions(listOf(
            AdvancedToken2022Extensions.MintExtension.TransferFee(
                transferFeeConfigAuthority = dummyKey,
                withdrawWithheldAuthority = dummyKey,
                transferFeeBasisPoints = 100,
                maximumFee = 1_000_000
            ),
            AdvancedToken2022Extensions.MintExtension.TransferHook(
                authority = dummyKey,
                programId = dummyKey
            )
        ))
        assertTrue(errors.isEmpty())
    }

    @Test
    fun `NonTransferable + TransferFee is incompatible`() {
        val errors = AdvancedToken2022Extensions.validateExtensions(listOf(
            AdvancedToken2022Extensions.MintExtension.NonTransferable,
            AdvancedToken2022Extensions.MintExtension.TransferFee(
                transferFeeConfigAuthority = dummyKey,
                withdrawWithheldAuthority = dummyKey,
                transferFeeBasisPoints = 100,
                maximumFee = 1_000_000
            )
        ))
        assertEquals(1, errors.size)
        assertTrue(errors[0].contains("NonTransferable"))
        assertTrue(errors[0].contains("TransferFee"))
    }

    @Test
    fun `NonTransferable + TransferHook is incompatible`() {
        val errors = AdvancedToken2022Extensions.validateExtensions(listOf(
            AdvancedToken2022Extensions.MintExtension.NonTransferable,
            AdvancedToken2022Extensions.MintExtension.TransferHook(
                authority = dummyKey,
                programId = dummyKey
            )
        ))
        assertEquals(1, errors.size)
        assertTrue(errors[0].contains("NonTransferable"))
        assertTrue(errors[0].contains("TransferHook"))
    }

    @Test
    fun `duplicate extensions detected`() {
        val errors = AdvancedToken2022Extensions.validateExtensions(listOf(
            AdvancedToken2022Extensions.MintExtension.InterestBearing(
                rateAuthority = dummyKey, rate = 10
            ),
            AdvancedToken2022Extensions.MintExtension.InterestBearing(
                rateAuthority = dummyKey, rate = 20
            )
        ))
        assertEquals(1, errors.size)
        assertTrue(errors[0].contains("Duplicate"))
    }

    @Test
    fun `all three errors detected at once`() {
        val errors = AdvancedToken2022Extensions.validateExtensions(listOf(
            AdvancedToken2022Extensions.MintExtension.NonTransferable,
            AdvancedToken2022Extensions.MintExtension.TransferFee(
                transferFeeConfigAuthority = dummyKey,
                withdrawWithheldAuthority = dummyKey,
                transferFeeBasisPoints = 100,
                maximumFee = 1_000_000
            ),
            AdvancedToken2022Extensions.MintExtension.TransferHook(
                authority = dummyKey,
                programId = dummyKey
            ),
            AdvancedToken2022Extensions.MintExtension.TransferFee(
                transferFeeConfigAuthority = dummyKey,
                withdrawWithheldAuthority = dummyKey,
                transferFeeBasisPoints = 200,
                maximumFee = 2_000_000
            )
        ))
        // NonTransferable+TransferFee, NonTransferable+TransferHook, Duplicate TransferFee
        assertEquals(3, errors.size)
    }

    @Test
    fun `empty extensions list is valid`() {
        val errors = AdvancedToken2022Extensions.validateExtensions(emptyList())
        assertTrue(errors.isEmpty())
    }

    // ════════════════════════════════════════════════════════════════════════
    // prepareMintWithExtensions validation integration
    // ════════════════════════════════════════════════════════════════════════

    @Test
    fun `prepareMintWithExtensions rejects incompatible extensions`() {
        assertFailsWith<IllegalArgumentException> {
            AdvancedToken2022Extensions.prepareMintWithExtensions(
                mint = dummyKey,
                decimals = 6,
                mintAuthority = dummyKey,
                freezeAuthority = null,
                payer = dummyKey,
                extensions = listOf(
                    AdvancedToken2022Extensions.MintExtension.NonTransferable,
                    AdvancedToken2022Extensions.MintExtension.TransferFee(
                        transferFeeConfigAuthority = dummyKey,
                        withdrawWithheldAuthority = dummyKey,
                        transferFeeBasisPoints = 100,
                        maximumFee = 1_000_000
                    )
                )
            )
        }
    }

    // ════════════════════════════════════════════════════════════════════════
    // calculateMintSpace tests
    // ════════════════════════════════════════════════════════════════════════

    @Test
    fun `calculateMintSpace returns base for no extensions`() {
        val space = AdvancedToken2022Extensions.calculateMintSpace(emptyList())
        assertEquals(82, space)
    }

    @Test
    fun `calculateMintSpace accounts for transfer fee extension`() {
        val space = AdvancedToken2022Extensions.calculateMintSpace(listOf(
            AdvancedToken2022Extensions.MintExtension.TransferFee(
                transferFeeConfigAuthority = dummyKey,
                withdrawWithheldAuthority = dummyKey,
                transferFeeBasisPoints = 100,
                maximumFee = 1_000_000
            )
        ))
        // 165 padded base + 1 account type + 4 TLV header + 108 TransferFeeConfig
        assertEquals(278, space)
    }

    @Test
    fun `calculateMintSpace pads the base, adds the account type and a TLV header per extension`() {
        assertEquals(170, AdvancedToken2022Extensions.calculateMintSpace(listOf(MintExtension.NonTransferable)))
        assertEquals(234, AdvancedToken2022Extensions.calculateMintSpace(listOf(MintExtension.MetadataPointer(null, key1))))
        assertEquals(235, AdvancedToken2022Extensions.calculateMintSpace(listOf(MintExtension.ConfidentialTransfer(key1, true, null))))
        assertEquals(683, AdvancedToken2022Extensions.calculateMintSpace(nineExtensions))
    }

    @Test
    fun `calculateMintSpace counts a repeated extension once`() {
        val space = AdvancedToken2022Extensions.calculateMintSpace(listOf(
            MintExtension.InterestBearing(key1, 10),
            MintExtension.InterestBearing(key2, 20)
        ))
        assertEquals(166 + 4 + 52, space)
    }

    @Test
    fun `calculateMintSpace adds two bytes when the size would equal a multisig`() {
        // 166 + 112 + 36 + 36 + 5 = 355, the multisig length
        val space = AdvancedToken2022Extensions.calculateMintSpace(listOf(
            MintExtension.TransferFee(key1, key2, 10, 100),
            MintExtension.MintCloseAuthority(key1),
            MintExtension.PermanentDelegate(key2),
            MintExtension.DefaultAccountState(AdvancedToken2022Extensions.AccountState.INITIALIZED)
        ))
        assertEquals(357, space)
    }

    @Test
    fun `rentExemptMinimum matches the mainnet rate for mints and token accounts`() {
        // getMinimumBalanceForRentExemption on mainnet, December 2026
        assertEquals(1_066_800L, AdvancedToken2022Extensions.rentExemptMinimum(82))
        assertEquals(1_488_440L, AdvancedToken2022Extensions.rentExemptMinimum(165))
        assertEquals((128L + 683L) * 5_080L, AdvancedToken2022Extensions.rentExemptMinimum(683))
    }

    @Test
    fun `rentExemptMinimum takes another per-byte rate`() {
        // devnet's rent sysvar reports 2,575 lamports per byte; its RPC returns 2,088,325 for 683 bytes
        assertEquals(2_088_325L, AdvancedToken2022Extensions.rentExemptMinimum(683, lamportsPerByte = 2_575))
    }

    // ════════════════════════════════════════════════════════════════════════
    // prepareMintWithExtensions output
    // ════════════════════════════════════════════════════════════════════════

    @Test
    fun `prepareMintWithExtensions creates the account, initializes extensions, then the mint`() {
        val mint = Pubkey(ByteArray(32) { 0x07 })
        val payer = Pubkey(ByteArray(32) { 0x08 })
        val ixs = AdvancedToken2022Extensions.prepareMintWithExtensions(
            mint = mint,
            decimals = 6,
            mintAuthority = key1,
            freezeAuthority = key2,
            payer = payer,
            extensions = nineExtensions
        )

        assertEquals(1 + nineExtensions.size + 1, ixs.size)
        val create = ixs.first()
        assertEquals(Pubkey.fromBase58("11111111111111111111111111111111"), create.programId)
        assertEquals(listOf(payer, mint), create.accounts.map { it.pubkey })
        assertContentEquals(
            hex("00000000" + u64(AdvancedToken2022Extensions.rentExemptMinimum(683)) + u64(683)) + Token2022Program.PROGRAM_ID.bytes,
            create.data
        )
        assertEquals(
            listOf(0x1a, 0x21, 0x23, 0x19, 0x27, 0x1c, 0x24, 0x28, 0x29, 0x14),
            ixs.drop(1).map { it.data[0].toInt() and 0xFF }
        )
        assertTrue(ixs.drop(1).all { it.programId == Token2022Program.PROGRAM_ID && it.accounts.first().pubkey == mint })
    }

    @Test
    fun `prepareMintWithExtensions uses the lamports it is given`() {
        val ixs = AdvancedToken2022Extensions.prepareMintWithExtensions(
            mint = key1,
            decimals = 0,
            mintAuthority = key2,
            freezeAuthority = null,
            payer = key3,
            extensions = listOf(MintExtension.NonTransferable),
            lamports = 42L
        )
        assertContentEquals(hex(u64(42) + u64(170)), ixs.first().data.copyOfRange(4, 20))
    }

    @Test
    fun `prepareMintWithExtensions rejects a frozen default state without a freeze authority`() {
        assertFailsWith<IllegalArgumentException> {
            AdvancedToken2022Extensions.prepareMintWithExtensions(
                mint = key1,
                decimals = 0,
                mintAuthority = key2,
                freezeAuthority = null,
                payer = key3,
                extensions = listOf(MintExtension.DefaultAccountState(AdvancedToken2022Extensions.AccountState.FROZEN))
            )
        }
    }

    @Test
    fun `ConfidentialTransfer with TransferFee is rejected`() {
        val errors = AdvancedToken2022Extensions.validateExtensions(listOf(
            MintExtension.ConfidentialTransfer(key1, true, null),
            MintExtension.TransferFee(key1, key1, 10, 100)
        ))
        assertEquals(1, errors.size)
        assertTrue(errors[0].contains("ConfidentialTransferFeeConfig"))
    }

    @Test
    fun `NonTransferable with ConfidentialTransfer is rejected`() {
        val errors = AdvancedToken2022Extensions.validateExtensions(listOf(
            MintExtension.NonTransferable,
            MintExtension.ConfidentialTransfer(key1, true, null)
        ))
        assertEquals(1, errors.size)
        assertTrue(errors[0].contains("NonTransferable"))
        assertTrue(errors[0].contains("ConfidentialTransfer"))
    }

    // ════════════════════════════════════════════════════════════════════════
    // Instruction bytes
    // ════════════════════════════════════════════════════════════════════════

    @Test
    fun `transfer fee config encodes COption authorities, bps and maximum fee`() {
        val both = AdvancedToken2022Extensions.initializeTransferFeeConfig(mint, key1, key2, 100, 5_000)
        assertContentEquals(hex("1a00" + "01" + k1 + "01" + k2 + "6400" + "8813000000000000"), both.data)
        assertMintOnly(both)

        val configOnly = AdvancedToken2022Extensions.initializeTransferFeeConfig(mint, key1, null, 100, 5_000)
        assertContentEquals(hex("1a00" + "01" + k1 + "00" + "6400" + "8813000000000000"), configOnly.data)

        val none = AdvancedToken2022Extensions.initializeTransferFeeConfig(mint, null, null, 10_000, -1)
        assertContentEquals(hex("1a00" + "00" + "00" + "1027" + "ffffffffffffffff"), none.data)
    }

    @Test
    fun `interest bearing initialize and update rate`() {
        val init = AdvancedToken2022Extensions.initializeInterestBearingMint(mint, key1, 500)
        assertContentEquals(hex("2100" + k1 + "f401"), init.data)
        assertMintOnly(init)

        val noAuthority = AdvancedToken2022Extensions.initializeInterestBearingMint(mint, null, -25)
        assertContentEquals(hex("2100" + zero + "e7ff"), noAuthority.data)

        val update = AdvancedToken2022Extensions.updateInterestRate(mint, key1, -25)
        assertContentEquals(hex("2101" + "e7ff"), update.data)
        assertMintAndSigner(update, key1)
    }

    @Test
    fun `non-transferable, permanent delegate, immutable owner and close authority`() {
        assertContentEquals(hex("20"), AdvancedToken2022Extensions.initializeNonTransferableMint(mint).data)
        assertMintOnly(AdvancedToken2022Extensions.initializeNonTransferableMint(mint))

        assertContentEquals(hex("23" + k2), AdvancedToken2022Extensions.initializePermanentDelegate(mint, key2).data)

        val immutableOwner = AdvancedToken2022Extensions.initializeImmutableOwner(key3)
        assertContentEquals(hex("16"), immutableOwner.data)
        assertEquals(listOf(key3), immutableOwner.accounts.map { it.pubkey })
        assertTrue(immutableOwner.accounts.single().isWritable)

        assertContentEquals(hex("1901" + k1), AdvancedToken2022Extensions.initializeMintCloseAuthority(mint, key1).data)
        assertContentEquals(hex("1900"), AdvancedToken2022Extensions.initializeMintCloseAuthority(mint, null).data)
    }

    @Test
    fun `default account state initialize and update`() {
        val frozen = AdvancedToken2022Extensions.initializeDefaultAccountState(mint, AdvancedToken2022Extensions.AccountState.FROZEN)
        assertContentEquals(hex("1c0002"), frozen.data)
        assertMintOnly(frozen)

        val update = AdvancedToken2022Extensions.updateDefaultAccountState(mint, key2, AdvancedToken2022Extensions.AccountState.INITIALIZED)
        assertContentEquals(hex("1c0101"), update.data)
        assertMintAndSigner(update, key2)

        assertFailsWith<IllegalArgumentException> {
            AdvancedToken2022Extensions.initializeDefaultAccountState(mint, AdvancedToken2022Extensions.AccountState.UNINITIALIZED)
        }
    }

    @Test
    fun `pointer extensions use their own tags with initialize 0 and update 1`() {
        val metadata = AdvancedToken2022Extensions.initializeMetadataPointer(mint, null, key2)
        assertContentEquals(hex("2700" + zero + k2), metadata.data)
        assertMintOnly(metadata)

        val metadataUpdate = AdvancedToken2022Extensions.updateMetadataPointer(mint, key1, key3)
        assertContentEquals(hex("2701" + k3), metadataUpdate.data)
        assertMintAndSigner(metadataUpdate, key1)
        assertContentEquals(hex("2701" + zero), AdvancedToken2022Extensions.updateMetadataPointer(mint, key1, null).data)

        assertContentEquals(hex("2800" + k1 + k2), AdvancedToken2022Extensions.initializeGroupPointer(mint, key1, key2).data)
        assertContentEquals(hex("2900" + k1 + k3), AdvancedToken2022Extensions.initializeMemberPointer(mint, key1, key3).data)

        assertContentEquals(hex("2400" + k1 + zero), AdvancedToken2022Extensions.initializeTransferHook(mint, key1, Pubkey(ByteArray(32))).data)
        val hookUpdate = AdvancedToken2022Extensions.updateTransferHook(mint, key1, key3)
        assertContentEquals(hex("2401" + k3), hookUpdate.data)
        assertMintAndSigner(hookUpdate, key1)
    }

    @Test
    fun `confidential transfer mint encodes authority, auto-approve and auditor in 65 bytes`() {
        val withAuthority = AdvancedToken2022Extensions.initializeConfidentialTransferMint(mint, key1, true, null)
        assertContentEquals(hex("1b00" + k1 + "01" + zero), withAuthority.data)
        assertMintOnly(withAuthority)

        val withAuditor = AdvancedToken2022Extensions.initializeConfidentialTransferMint(mint, null, false, ByteArray(32) { 0x55 })
        assertContentEquals(hex("1b00" + zero + "00" + "55".repeat(32)), withAuditor.data)

        assertFailsWith<IllegalArgumentException> {
            AdvancedToken2022Extensions.initializeConfidentialTransferMint(mint, null, false, ByteArray(33))
        }
    }

    @Test
    fun `confidential transfer configure account encodes ciphertext, counter and proof offset`() {
        val ciphertext = ByteArray(36) { 0x44 }
        val ix = AdvancedToken2022Extensions.configureConfidentialTransferAccount(
            tokenAccount = key3,
            mint = mint,
            owner = key1,
            decryptableZeroBalance = ciphertext,
            maximumPendingBalanceCreditCounter = 65_536,
            proofInstructionOffset = 1
        )
        assertContentEquals(hex("1b02" + "44".repeat(36) + "0000010000000000" + "01"), ix.data)
        assertEquals(listOf(key3, mint, AdvancedToken2022Extensions.INSTRUCTIONS_SYSVAR_ID, key1), ix.accounts.map { it.pubkey })
        assertEquals(listOf(true, false, false, false), ix.accounts.map { it.isWritable })
        assertEquals(listOf(false, false, false, true), ix.accounts.map { it.isSigner })

        val context = Pubkey(ByteArray(32) { 0x66 })
        val record = Pubkey(ByteArray(32) { 0x77 })
        val fromContext = AdvancedToken2022Extensions.configureConfidentialTransferAccount(
            key3, mint, key1, ciphertext, 8, 0, proofAccount = context, recordAccount = record
        )
        assertEquals(0, fromContext.data.last().toInt())
        assertEquals(listOf(key3, mint, context, record, key1), fromContext.accounts.map { it.pubkey })

        assertFailsWith<IllegalArgumentException> {
            AdvancedToken2022Extensions.configureConfidentialTransferAccount(key3, mint, key1, ByteArray(64), 8, 1)
        }
        assertFailsWith<IllegalArgumentException> {
            AdvancedToken2022Extensions.configureConfidentialTransferAccount(key3, mint, key1, ciphertext, 8, 0)
        }
    }

    @Test
    fun `cpi guard enable 0 and disable 1 signed by the owner`() {
        val enable = AdvancedToken2022Extensions.enableCpiGuard(key3, key1)
        val disable = AdvancedToken2022Extensions.disableCpiGuard(key3, key1)
        assertContentEquals(hex("2200"), enable.data)
        assertContentEquals(hex("2201"), disable.data)
        assertEquals(listOf(key3, key1), enable.accounts.map { it.pubkey })
        assertTrue(enable.accounts[0].isWritable)
        assertTrue(enable.accounts[1].isSigner)
    }

    // ════════════════════════════════════════════════════════════════════════
    // Helpers
    // ════════════════════════════════════════════════════════════════════════

    private val mint = Pubkey(ByteArray(32) { 0x0A })
    private val key1 = Pubkey(ByteArray(32) { 0x11 })
    private val key2 = Pubkey(ByteArray(32) { 0x22 })
    private val key3 = Pubkey(ByteArray(32) { 0x33 })
    private val k1 = "11".repeat(32)
    private val k2 = "22".repeat(32)
    private val k3 = "33".repeat(32)
    private val zero = "00".repeat(32)

    private val nineExtensions = listOf(
        MintExtension.TransferFee(key1, key2, 50, 5_000),
        MintExtension.InterestBearing(key1, 500),
        MintExtension.PermanentDelegate(key2),
        MintExtension.MintCloseAuthority(key1),
        MintExtension.MetadataPointer(key1, key3),
        MintExtension.DefaultAccountState(AdvancedToken2022Extensions.AccountState.INITIALIZED),
        MintExtension.TransferHook(key1, Pubkey(ByteArray(32))),
        MintExtension.GroupPointer(key1, key3),
        MintExtension.GroupMemberPointer(key1, key3)
    )

    private fun assertMintOnly(ix: Instruction) {
        assertEquals(Token2022Program.PROGRAM_ID, ix.programId)
        assertEquals(listOf(mint), ix.accounts.map { it.pubkey })
        assertTrue(ix.accounts.single().isWritable)
        assertFalse(ix.accounts.single().isSigner)
    }

    private fun assertMintAndSigner(ix: Instruction, signer: Pubkey) {
        assertEquals(Token2022Program.PROGRAM_ID, ix.programId)
        assertEquals(listOf(mint, signer), ix.accounts.map { it.pubkey })
        assertEquals(listOf(true, false), ix.accounts.map { it.isWritable })
        assertEquals(listOf(false, true), ix.accounts.map { it.isSigner })
    }

    private fun u64(value: Long): String =
        (0 until 8).joinToString("") { "%02x".format((value ushr (it * 8)) and 0xFF) }

    private fun u64(value: Int): String = u64(value.toLong())

    private fun hex(value: String): ByteArray =
        ByteArray(value.length / 2) { value.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
}

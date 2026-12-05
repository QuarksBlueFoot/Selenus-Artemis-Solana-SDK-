package com.selenus.artemis.token2022

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction

/**
 * Artemis Advanced Token-2022 Extensions
 *
 * Instruction builders for the Token Extensions (Token-2022) program, encoded
 * the way spl-token-2022 decodes them: a one-byte `TokenInstruction` tag,
 * then for extensions with several instructions a one-byte sub-instruction,
 * then the payload.
 *
 * Two optional-key encodings appear in the payloads:
 * - `COption<Pubkey>` (InitializeMintCloseAuthority, InitializeTransferFeeConfig):
 *   one tag byte, followed by the 32 key bytes only when the tag is 1.
 * - `OptionalNonZeroPubkey` (every Pod-encoded extension): always 32 bytes,
 *   all zeros meaning none.
 *
 * Covers:
 * - Transfer Fees (royalties on every transfer)
 * - Interest-Bearing Tokens
 * - Non-Transferable Tokens (soulbound)
 * - Confidential Transfers (mint setup and account configuration)
 * - Default Account State (frozen by default)
 * - Permanent Delegate (always delegated)
 * - Transfer Hook (custom logic)
 * - Metadata Pointer (on-chain metadata)
 * - Group/Member Pointers (collection support)
 * - CPI Guard, Immutable Owner, Mint Close Authority
 *
 * Mint extensions are initialized after the account is created and before
 * InitializeMint; [prepareMintWithExtensions] builds that sequence.
 */
object AdvancedToken2022Extensions {

    private val SYSTEM_PROGRAM = Pubkey.fromBase58("11111111111111111111111111111111")
    private val TOKEN_2022_PROGRAM = Token2022Program.PROGRAM_ID

    /** Instructions sysvar, read by instructions that check a proof in the same transaction. */
    val INSTRUCTIONS_SYSVAR_ID: Pubkey = Pubkey.fromBase58("Sysvar1nstructions1111111111111111111111111")

    // ========================================================================
    // Interest-Bearing Tokens
    // ========================================================================

    /**
     * Interest-bearing token configuration.
     */
    data class InterestBearingConfig(
        val rateAuthority: Pubkey?,
        val initializationTimestamp: Long,
        val preUpdateAverageRate: Short,
        val lastUpdateTimestamp: Long,
        val currentRate: Short
    ) {
        /**
         * Calculate accumulated interest.
         */
        fun calculateInterest(principal: Long, currentTime: Long): Long {
            if (currentRate == 0.toShort()) return 0

            val elapsedSeconds = currentTime / 1000 - lastUpdateTimestamp / 1000
            val elapsedYears = elapsedSeconds.toDouble() / (365.25 * 24 * 60 * 60)

            // Rate is in basis points (1/100th of a percent)
            val rateDecimal = currentRate.toDouble() / 10000

            // Simple interest: P * r * t
            return (principal * rateDecimal * elapsedYears).toLong()
        }
    }

    /**
     * Initialize the interest-bearing extension on a mint that is not yet initialized.
     *
     * Data: `[33, 0]` + rate authority (32 bytes, zeros for none) + rate in basis points (i16 LE).
     * Accounts: mint (writable).
     */
    fun initializeInterestBearingMint(
        mint: Pubkey,
        rateAuthority: Pubkey?,
        rate: Short
    ): Instruction {
        val data = ByteArray(2 + 32 + 2)
        data[0] = INTEREST_BEARING_MINT_EXTENSION
        data[1] = INTEREST_BEARING_INITIALIZE
        copyNullablePubkey(rateAuthority, data, 2)
        putI16LE(data, 34, rate)
        return mintOnlyInstruction(mint, data)
    }

    /**
     * Change the interest rate.
     *
     * Data: `[33, 1]` + rate in basis points (i16 LE).
     * Accounts: mint (writable), rate authority (signer).
     */
    fun updateInterestRate(
        mint: Pubkey,
        rateAuthority: Pubkey,
        newRate: Short
    ): Instruction {
        val data = ByteArray(2 + 2)
        data[0] = INTEREST_BEARING_MINT_EXTENSION
        data[1] = INTEREST_BEARING_UPDATE_RATE
        putI16LE(data, 2, newRate)

        return Instruction(
            programId = TOKEN_2022_PROGRAM,
            accounts = listOf(
                AccountMeta(mint, isSigner = false, isWritable = true),
                AccountMeta(rateAuthority, isSigner = true, isWritable = false)
            ),
            data = data
        )
    }

    // ========================================================================
    // Non-Transferable Tokens (Soulbound)
    // ========================================================================

    /**
     * Initialize the non-transferable extension on a mint that is not yet initialized.
     * Tokens from this mint cannot be transferred.
     *
     * Data: `[32]`. Accounts: mint (writable).
     */
    fun initializeNonTransferableMint(mint: Pubkey): Instruction =
        mintOnlyInstruction(mint, byteArrayOf(INITIALIZE_NON_TRANSFERABLE_MINT))

    // ========================================================================
    // Permanent Delegate
    // ========================================================================

    /**
     * Initialize the permanent delegate extension on a mint that is not yet initialized.
     * The delegate can always transfer or burn tokens of this mint.
     *
     * Data: `[35]` + delegate (32 bytes). Accounts: mint (writable).
     */
    fun initializePermanentDelegate(
        mint: Pubkey,
        delegate: Pubkey
    ): Instruction {
        val data = ByteArray(1 + 32)
        data[0] = INITIALIZE_PERMANENT_DELEGATE
        delegate.bytes.copyInto(data, destinationOffset = 1)
        return mintOnlyInstruction(mint, data)
    }

    // ========================================================================
    // Default Account State
    // ========================================================================

    /**
     * Account states for default account state extension.
     */
    enum class AccountState(val value: Byte) {
        UNINITIALIZED(0),
        INITIALIZED(1),
        FROZEN(2)
    }

    /**
     * Initialize the default account state extension on a mint that is not yet initialized.
     * New token accounts start in this state. [AccountState.FROZEN] needs the mint to
     * have a freeze authority.
     *
     * Data: `[28, 0, state]`. Accounts: mint (writable).
     */
    fun initializeDefaultAccountState(
        mint: Pubkey,
        state: AccountState
    ): Instruction {
        require(state != AccountState.UNINITIALIZED) { "the default account state must be INITIALIZED or FROZEN" }
        val data = byteArrayOf(DEFAULT_ACCOUNT_STATE_EXTENSION, DEFAULT_ACCOUNT_STATE_INITIALIZE, state.value)
        return mintOnlyInstruction(mint, data)
    }

    /**
     * Change the state new token accounts start in.
     *
     * Data: `[28, 1, state]`. Accounts: mint (writable), freeze authority (signer).
     */
    fun updateDefaultAccountState(
        mint: Pubkey,
        freezeAuthority: Pubkey,
        state: AccountState
    ): Instruction {
        require(state != AccountState.UNINITIALIZED) { "the default account state must be INITIALIZED or FROZEN" }
        val data = byteArrayOf(DEFAULT_ACCOUNT_STATE_EXTENSION, DEFAULT_ACCOUNT_STATE_UPDATE, state.value)

        return Instruction(
            programId = TOKEN_2022_PROGRAM,
            accounts = listOf(
                AccountMeta(mint, isSigner = false, isWritable = true),
                AccountMeta(freezeAuthority, isSigner = true, isWritable = false)
            ),
            data = data
        )
    }

    // ========================================================================
    // Transfer Hook
    // ========================================================================

    /**
     * Transfer hook configuration.
     */
    data class TransferHookConfig(
        val authority: Pubkey?,
        val programId: Pubkey
    )

    /**
     * Initialize the transfer hook extension on a mint that is not yet initialized.
     * The hook program is invoked on every checked transfer. An all-zero
     * [hookProgramId] leaves the hook unset.
     *
     * Data: `[36, 0]` + authority (32 bytes, zeros for none) + hook program id (32 bytes).
     * Accounts: mint (writable).
     */
    fun initializeTransferHook(
        mint: Pubkey,
        authority: Pubkey?,
        hookProgramId: Pubkey
    ): Instruction = pointerInitialize(TRANSFER_HOOK_EXTENSION, mint, authority, hookProgramId)

    /**
     * Change the transfer hook program.
     *
     * Data: `[36, 1]` + program id (32 bytes). Accounts: mint (writable), authority (signer).
     */
    fun updateTransferHook(
        mint: Pubkey,
        authority: Pubkey,
        newProgramId: Pubkey
    ): Instruction = updateTransferHook(mint, authority, newProgramId, emptyList())

    /**
     * Change the transfer hook program; a null [newProgramId] clears it. When
     * [signers] is not empty, [authority] is a multisig and [signers] sign for it.
     *
     * Data: `[36, 1]` + program id (32 bytes, zeros for none).
     * Accounts: mint (writable), authority (signer unless multisig), signers.
     */
    fun updateTransferHook(
        mint: Pubkey,
        authority: Pubkey,
        newProgramId: Pubkey?,
        signers: List<Pubkey>
    ): Instruction = pointerUpdate(TRANSFER_HOOK_EXTENSION, mint, authority, newProgramId, signers)

    // ========================================================================
    // Metadata Pointer
    // ========================================================================

    /**
     * Initialize the metadata pointer extension on a mint that is not yet initialized.
     * Points to the account holding the token metadata (often the mint itself).
     *
     * Data: `[39, 0]` + authority (32 bytes, zeros for none) + metadata address (32 bytes).
     * Accounts: mint (writable).
     */
    fun initializeMetadataPointer(
        mint: Pubkey,
        authority: Pubkey?,
        metadataAddress: Pubkey
    ): Instruction = pointerInitialize(METADATA_POINTER_EXTENSION, mint, authority, metadataAddress)

    /**
     * Change the metadata address; a null [newMetadataAddress] clears it.
     *
     * Data: `[39, 1]` + metadata address (32 bytes, zeros for none).
     * Accounts: mint (writable), authority (signer).
     */
    fun updateMetadataPointer(
        mint: Pubkey,
        authority: Pubkey,
        newMetadataAddress: Pubkey?
    ): Instruction = pointerUpdate(METADATA_POINTER_EXTENSION, mint, authority, newMetadataAddress, emptyList())

    // ========================================================================
    // Group and Member Pointers (Collections)
    // ========================================================================

    /**
     * Initialize the group pointer extension on a mint that is not yet initialized.
     * For collection/group mints.
     *
     * Data: `[40, 0]` + authority (32 bytes, zeros for none) + group address (32 bytes).
     * Accounts: mint (writable).
     */
    fun initializeGroupPointer(
        mint: Pubkey,
        authority: Pubkey?,
        groupAddress: Pubkey
    ): Instruction = pointerInitialize(GROUP_POINTER_EXTENSION, mint, authority, groupAddress)

    /**
     * Initialize the group member pointer extension on a mint that is not yet initialized.
     * For mints that belong to a collection.
     *
     * Data: `[41, 0]` + authority (32 bytes, zeros for none) + member address (32 bytes).
     * Accounts: mint (writable).
     */
    fun initializeMemberPointer(
        mint: Pubkey,
        authority: Pubkey?,
        memberAddress: Pubkey
    ): Instruction = pointerInitialize(GROUP_MEMBER_POINTER_EXTENSION, mint, authority, memberAddress)

    // ========================================================================
    // Confidential Transfers
    // ========================================================================

    /**
     * Confidential transfer state.
     */
    enum class ConfidentialTransferAccountState(val value: Byte) {
        UNINITIALIZED(0),
        INITIALIZED(1)
    }

    /**
     * Initialize the confidential transfer extension on a mint that is not yet initialized.
     *
     * Data: `[27, 0]` + authority (32 bytes, zeros for none) + auto-approve flag (1 byte)
     * + auditor ElGamal public key (32 bytes, zeros for none).
     * Accounts: mint (writable).
     */
    fun initializeConfidentialTransferMint(
        mint: Pubkey,
        authority: Pubkey?,
        autoApproveNewAccounts: Boolean,
        auditorElgamalPubkey: ByteArray?
    ): Instruction {
        require(auditorElgamalPubkey == null || auditorElgamalPubkey.size == ELGAMAL_PUBKEY_SIZE) {
            "auditor ElGamal public key must be $ELGAMAL_PUBKEY_SIZE bytes"
        }
        val data = ByteArray(2 + 32 + 1 + ELGAMAL_PUBKEY_SIZE)
        data[0] = CONFIDENTIAL_TRANSFER_EXTENSION
        data[1] = CONFIDENTIAL_TRANSFER_INITIALIZE_MINT
        copyNullablePubkey(authority, data, 2)
        data[34] = if (autoApproveNewAccounts) 1 else 0
        auditorElgamalPubkey?.copyInto(data, destinationOffset = 35)
        return mintOnlyInstruction(mint, data)
    }

    /**
     * Configure a token account for confidential transfers. The account must already
     * have room for the ConfidentialTransferAccount extension.
     *
     * The ElGamal public key comes from a PubkeyValidity proof. With a non-zero
     * [proofInstructionOffset] the proof is the instruction at that offset in the same
     * transaction and [proofAccount] is the instructions sysvar (plus [recordAccount] when
     * that proof instruction reads from a record account). With an offset of 0,
     * [proofAccount] is a context state account that already holds the verified proof.
     *
     * Data: `[27, 2]` + decryptable zero balance (36-byte AE ciphertext)
     * + maximum pending balance credit counter (u64 LE) + proof instruction offset (i8).
     * Accounts: token account (writable), mint, [proofAccount], [recordAccount] if given,
     * owner (signer).
     */
    fun configureConfidentialTransferAccount(
        tokenAccount: Pubkey,
        mint: Pubkey,
        owner: Pubkey,
        decryptableZeroBalance: ByteArray,
        maximumPendingBalanceCreditCounter: Long,
        proofInstructionOffset: Byte,
        proofAccount: Pubkey = INSTRUCTIONS_SYSVAR_ID,
        recordAccount: Pubkey? = null
    ): Instruction {
        require(decryptableZeroBalance.size == AE_CIPHERTEXT_SIZE) {
            "decryptable zero balance must be a $AE_CIPHERTEXT_SIZE-byte AE ciphertext"
        }
        require(proofInstructionOffset != 0.toByte() || proofAccount != INSTRUCTIONS_SYSVAR_ID) {
            "a proof instruction offset of 0 reads the proof from a context state account; pass it as proofAccount"
        }
        val data = ByteArray(2 + AE_CIPHERTEXT_SIZE + 8 + 1)
        data[0] = CONFIDENTIAL_TRANSFER_EXTENSION
        data[1] = CONFIDENTIAL_TRANSFER_CONFIGURE_ACCOUNT
        decryptableZeroBalance.copyInto(data, destinationOffset = 2)
        putU64LE(data, 2 + AE_CIPHERTEXT_SIZE, maximumPendingBalanceCreditCounter)
        data[2 + AE_CIPHERTEXT_SIZE + 8] = proofInstructionOffset

        val accounts = mutableListOf(
            AccountMeta(tokenAccount, isSigner = false, isWritable = true),
            AccountMeta(mint, isSigner = false, isWritable = false),
            AccountMeta(proofAccount, isSigner = false, isWritable = false)
        )
        if (recordAccount != null) {
            accounts.add(AccountMeta(recordAccount, isSigner = false, isWritable = false))
        }
        accounts.add(AccountMeta(owner, isSigner = true, isWritable = false))

        return Instruction(
            programId = TOKEN_2022_PROGRAM,
            accounts = accounts,
            data = data
        )
    }

    // ========================================================================
    // CPI Guard
    // ========================================================================

    /**
     * Enable CPI guard, which stops programs from moving or delegating the
     * account's tokens through cross-program invocation. Adds the CpiGuard
     * extension if the account has room for it and does not have it yet.
     *
     * Data: `[34, 0]`. Accounts: token account (writable), owner (signer).
     */
    fun enableCpiGuard(
        tokenAccount: Pubkey,
        owner: Pubkey
    ): Instruction = ownerToggle(tokenAccount, owner, CPI_GUARD_EXTENSION, CPI_GUARD_ENABLE)

    /**
     * Disable CPI guard.
     *
     * Data: `[34, 1]`. Accounts: token account (writable), owner (signer).
     */
    fun disableCpiGuard(
        tokenAccount: Pubkey,
        owner: Pubkey
    ): Instruction = ownerToggle(tokenAccount, owner, CPI_GUARD_EXTENSION, CPI_GUARD_DISABLE)

    // ========================================================================
    // Immutable Owner
    // ========================================================================

    /**
     * Initialize the immutable owner extension on a token account that is not yet
     * initialized. The account owner cannot be changed afterwards.
     *
     * Data: `[22]`. Accounts: token account (writable).
     */
    fun initializeImmutableOwner(tokenAccount: Pubkey): Instruction =
        Instruction(
            programId = TOKEN_2022_PROGRAM,
            accounts = listOf(
                AccountMeta(tokenAccount, isSigner = false, isWritable = true)
            ),
            data = byteArrayOf(INITIALIZE_IMMUTABLE_OWNER)
        )

    // ========================================================================
    // Close Authority
    // ========================================================================

    /**
     * Initialize the mint close authority extension on a mint that is not yet
     * initialized. The close authority can close the mint once its supply is zero.
     *
     * Data: `[25, 0]` for none, `[25, 1]` + close authority (32 bytes) otherwise.
     * Accounts: mint (writable).
     */
    fun initializeMintCloseAuthority(
        mint: Pubkey,
        closeAuthority: Pubkey?
    ): Instruction {
        val data = ByteArray(1 + cOptionPubkeySize(closeAuthority))
        data[0] = INITIALIZE_MINT_CLOSE_AUTHORITY
        putCOptionPubkey(closeAuthority, data, 1)
        return mintOnlyInstruction(mint, data)
    }

    // ========================================================================
    // Transfer Fees
    // ========================================================================

    /**
     * Initialize the transfer fee extension on a mint that is not yet initialized.
     *
     * Data: `[26, 0]` + config authority + withdraw authority (each `COption<Pubkey>`:
     * a tag byte, then 32 bytes only when present) + fee basis points (u16 LE)
     * + maximum fee (u64 LE). Accounts: mint (writable).
     */
    fun initializeTransferFeeConfig(
        mint: Pubkey,
        transferFeeConfigAuthority: Pubkey?,
        withdrawWithheldAuthority: Pubkey?,
        basisPoints: Int,
        maximumFee: Long
    ): Instruction {
        require(basisPoints in 0..MAX_FEE_BASIS_POINTS) { "transfer fee basis points must be in 0..$MAX_FEE_BASIS_POINTS" }
        val data = ByteArray(
            2 + cOptionPubkeySize(transferFeeConfigAuthority) + cOptionPubkeySize(withdrawWithheldAuthority) + 2 + 8
        )
        data[0] = TRANSFER_FEE_EXTENSION
        data[1] = TRANSFER_FEE_INITIALIZE
        var offset = putCOptionPubkey(transferFeeConfigAuthority, data, 2)
        offset = putCOptionPubkey(withdrawWithheldAuthority, data, offset)
        putU16LE(data, offset, basisPoints)
        putU64LE(data, offset + 2, maximumFee)
        return mintOnlyInstruction(mint, data)
    }

    // ========================================================================
    // Helper: Create Mint with Extensions
    // ========================================================================

    /**
     * Extension types for mint creation.
     */
    sealed class MintExtension {
        data class TransferFee(
            val transferFeeConfigAuthority: Pubkey?,
            val withdrawWithheldAuthority: Pubkey?,
            val transferFeeBasisPoints: Int,
            val maximumFee: Long
        ) : MintExtension()

        data class InterestBearing(
            val rateAuthority: Pubkey?,
            val rate: Short
        ) : MintExtension()

        object NonTransferable : MintExtension()

        data class PermanentDelegate(val delegate: Pubkey) : MintExtension()

        data class DefaultAccountState(val state: AccountState) : MintExtension()

        data class TransferHook(
            val authority: Pubkey?,
            val programId: Pubkey
        ) : MintExtension()

        data class MetadataPointer(
            val authority: Pubkey?,
            val metadataAddress: Pubkey
        ) : MintExtension()

        data class GroupPointer(
            val authority: Pubkey?,
            val groupAddress: Pubkey
        ) : MintExtension()

        data class GroupMemberPointer(
            val authority: Pubkey?,
            val memberAddress: Pubkey
        ) : MintExtension()

        data class MintCloseAuthority(val authority: Pubkey?) : MintExtension()

        data class ConfidentialTransfer(
            val authority: Pubkey?,
            val autoApprove: Boolean,
            val auditorPubkey: ByteArray?
        ) : MintExtension()
    }

    /**
     * Account size, in bytes, of a mint with [extensions], as spl-token-2022 computes it.
     *
     * Without extensions this is the 82-byte base mint. With any, the base is padded
     * to 165 bytes, followed by a one-byte account type and, per distinct extension,
     * a 4-byte type-length header and the extension's value. A total of 355 bytes
     * (the multisig size) gets 2 more bytes so the account cannot be read as a multisig.
     * InitializeMint rejects a mint whose size does not match exactly.
     */
    fun calculateMintSpace(extensions: List<MintExtension>): Int {
        val distinct = extensions.distinctBy { it::class }
        if (distinct.isEmpty()) return Token2022StateLayout.MINT_BASE_LENGTH

        val space = Token2022StateLayout.BASE_ACCOUNT_LENGTH + ACCOUNT_TYPE_SIZE +
            distinct.sumOf { TLV_HEADER_SIZE + extensionValueLength(it) }
        return if (space == MULTISIG_SIZE) space + EXTENSION_TYPE_SIZE else space
    }

    /**
     * Rent-exempt minimum balance for an account holding [space] bytes:
     * `(128 + space) * lamportsPerByte`, the 128 bytes being per-account overhead.
     *
     * [lamportsPerByte] defaults to 5,080, mainnet's rate as of December 2026.
     * Devnet charges 2,575, and rent can change, so a fixed rate over-funds on
     * some clusters and could under-fund after an increase. The runtime checks
     * against the cluster's Rent sysvar; when an RPC connection is available,
     * read it once with `RpcApi.getRentSchedule()` and pass its
     * `lamportsPerByte`, or call `minimumBalance(space)` on it directly.
     */
    fun rentExemptMinimum(space: Int, lamportsPerByte: Long = MAINNET_RENT_LAMPORTS_PER_BYTE): Long {
        require(space >= 0) { "space must not be negative" }
        require(lamportsPerByte >= 0) { "lamportsPerByte must not be negative" }
        return (ACCOUNT_STORAGE_OVERHEAD + space.toLong()) * lamportsPerByte
    }

    /**
     * Validate that a set of extensions is compatible.
     *
     * Certain Token-2022 extensions cannot be combined. This method checks known
     * incompatibilities and returns a list of error messages (empty if valid).
     */
    fun validateExtensions(extensions: List<MintExtension>): List<String> {
        val errors = mutableListOf<String>()
        val types = extensions.map { it::class }

        // NonTransferable + TransferFee makes no sense (can't charge fees on non-transfers)
        if (MintExtension.NonTransferable::class in types && MintExtension.TransferFee::class in types) {
            errors.add("NonTransferable and TransferFee are incompatible: fees cannot apply to non-transferable tokens")
        }

        // NonTransferable + TransferHook is contradictory
        if (MintExtension.NonTransferable::class in types && MintExtension.TransferHook::class in types) {
            errors.add("NonTransferable and TransferHook are incompatible: hooks cannot trigger on non-transferable tokens")
        }

        // The program rejects confidential transfers on a non-transferable mint
        if (MintExtension.NonTransferable::class in types && MintExtension.ConfidentialTransfer::class in types) {
            errors.add("NonTransferable and ConfidentialTransfer are incompatible: the program rejects the combination")
        }

        // The program only accepts TransferFee with ConfidentialTransfer when the
        // ConfidentialTransferFeeConfig extension is also present.
        if (MintExtension.ConfidentialTransfer::class in types && MintExtension.TransferFee::class in types) {
            errors.add("ConfidentialTransfer and TransferFee need the ConfidentialTransferFeeConfig extension, which is not supported here")
        }

        // Duplicate extension types
        val duplicates = types.groupBy { it }.filter { it.value.size > 1 }
        for ((type, _) in duplicates) {
            errors.add("Duplicate extension: ${type.simpleName}")
        }

        return errors
    }

    /**
     * Prepares all instructions for creating a mint with extensions: CreateAccount sized
     * by [calculateMintSpace], one initialize instruction per extension, then
     * InitializeMint2 last.
     *
     * [lamports] funds the new account. It defaults to [rentExemptMinimum] for the
     * computed size at the mainnet rate; pass
     * `RpcApi.getMinimumBalanceForRentExemption(calculateMintSpace(extensions))`
     * to use the cluster's own figure.
     *
     * Validates extension compatibility before building. Throws if incompatible
     * extensions are detected.
     */
    fun prepareMintWithExtensions(
        mint: Pubkey,
        decimals: Int,
        mintAuthority: Pubkey,
        freezeAuthority: Pubkey?,
        payer: Pubkey,
        extensions: List<MintExtension>,
        lamports: Long = rentExemptMinimum(calculateMintSpace(extensions))
    ): List<Instruction> {
        // Validate extension compatibility
        val errors = validateExtensions(extensions)
        require(errors.isEmpty()) { "Incompatible extensions: ${errors.joinToString("; ")}" }
        require(freezeAuthority != null || extensions.none { it is MintExtension.DefaultAccountState && it.state == AccountState.FROZEN }) {
            "a FROZEN default account state needs a freeze authority"
        }

        val instructions = mutableListOf<Instruction>()

        val space = calculateMintSpace(extensions)

        // Create account
        instructions.add(createAccountInstruction(
            payer = payer,
            newAccount = mint,
            lamports = lamports,
            space = space.toLong(),
            owner = TOKEN_2022_PROGRAM
        ))

        // Initialize extensions (must be before InitializeMint)
        for (ext in extensions) {
            val extInstruction = when (ext) {
                is MintExtension.TransferFee -> {
                    initializeTransferFeeConfig(
                        mint, ext.transferFeeConfigAuthority,
                        ext.withdrawWithheldAuthority,
                        ext.transferFeeBasisPoints, ext.maximumFee
                    )
                }
                is MintExtension.InterestBearing -> {
                    initializeInterestBearingMint(mint, ext.rateAuthority, ext.rate)
                }
                MintExtension.NonTransferable -> {
                    initializeNonTransferableMint(mint)
                }
                is MintExtension.PermanentDelegate -> {
                    initializePermanentDelegate(mint, ext.delegate)
                }
                is MintExtension.DefaultAccountState -> {
                    initializeDefaultAccountState(mint, ext.state)
                }
                is MintExtension.TransferHook -> {
                    initializeTransferHook(mint, ext.authority, ext.programId)
                }
                is MintExtension.MetadataPointer -> {
                    initializeMetadataPointer(mint, ext.authority, ext.metadataAddress)
                }
                is MintExtension.GroupPointer -> {
                    initializeGroupPointer(mint, ext.authority, ext.groupAddress)
                }
                is MintExtension.GroupMemberPointer -> {
                    initializeMemberPointer(mint, ext.authority, ext.memberAddress)
                }
                is MintExtension.MintCloseAuthority -> {
                    initializeMintCloseAuthority(mint, ext.authority)
                }
                is MintExtension.ConfidentialTransfer -> {
                    initializeConfidentialTransferMint(
                        mint, ext.authority, ext.autoApprove, ext.auditorPubkey
                    )
                }
            }
            instructions.add(extInstruction)
        }

        // Initialize mint (last)
        instructions.add(Token2022Program.initializeMint2(
            mint = mint,
            decimals = decimals,
            mintAuthority = mintAuthority,
            freezeAuthority = freezeAuthority
        ))

        return instructions
    }

    // ========================================================================
    // Internal Helpers
    // ========================================================================

    private fun extensionValueLength(extension: MintExtension): Int = when (extension) {
        is MintExtension.TransferFee -> 108
        is MintExtension.InterestBearing -> 52
        MintExtension.NonTransferable -> 0
        is MintExtension.PermanentDelegate -> 32
        is MintExtension.DefaultAccountState -> 1
        is MintExtension.TransferHook -> 64
        is MintExtension.MetadataPointer -> 64
        is MintExtension.GroupPointer -> 64
        is MintExtension.GroupMemberPointer -> 64
        is MintExtension.MintCloseAuthority -> 32
        is MintExtension.ConfidentialTransfer -> 65
    }

    private fun mintOnlyInstruction(mint: Pubkey, data: ByteArray): Instruction =
        Instruction(
            programId = TOKEN_2022_PROGRAM,
            accounts = listOf(
                AccountMeta(mint, isSigner = false, isWritable = true)
            ),
            data = data
        )

    /** `[tag, 0]` + authority (32 bytes, zeros for none) + address (32 bytes, zeros for none). */
    private fun pointerInitialize(tag: Byte, mint: Pubkey, authority: Pubkey?, address: Pubkey?): Instruction {
        val data = ByteArray(2 + 32 + 32)
        data[0] = tag
        data[1] = POINTER_INITIALIZE
        copyNullablePubkey(authority, data, 2)
        copyNullablePubkey(address, data, 34)
        return mintOnlyInstruction(mint, data)
    }

    /** `[tag, 1]` + address (32 bytes, zeros for none), signed by the extension's authority. */
    private fun pointerUpdate(
        tag: Byte,
        mint: Pubkey,
        authority: Pubkey,
        address: Pubkey?,
        signers: List<Pubkey>
    ): Instruction {
        val data = ByteArray(2 + 32)
        data[0] = tag
        data[1] = POINTER_UPDATE
        copyNullablePubkey(address, data, 2)
        val authorityMeta = AccountMeta(authority, isSigner = signers.isEmpty(), isWritable = false)

        return Instruction(
            programId = TOKEN_2022_PROGRAM,
            accounts = listOf(AccountMeta(mint, isSigner = false, isWritable = true), authorityMeta) +
                signers.map { AccountMeta(it, isSigner = true, isWritable = false) },
            data = data
        )
    }

    /** `[tag, subInstruction]` on a token account, signed by its owner. */
    private fun ownerToggle(tokenAccount: Pubkey, owner: Pubkey, tag: Byte, subInstruction: Byte): Instruction =
        Instruction(
            programId = TOKEN_2022_PROGRAM,
            accounts = listOf(
                AccountMeta(tokenAccount, isSigner = false, isWritable = true),
                AccountMeta(owner, isSigner = true, isWritable = false)
            ),
            data = byteArrayOf(tag, subInstruction)
        )

    private fun createAccountInstruction(
        payer: Pubkey,
        newAccount: Pubkey,
        lamports: Long,
        space: Long,
        owner: Pubkey
    ): Instruction {
        val data = ByteArray(52)

        // Instruction 0: CreateAccount
        putU32LE(data, 0, 0)
        putU64LE(data, 4, lamports)
        putU64LE(data, 12, space)
        owner.bytes.copyInto(data, destinationOffset = 20)

        return Instruction(
            programId = SYSTEM_PROGRAM,
            accounts = listOf(
                AccountMeta(payer, isSigner = true, isWritable = true),
                AccountMeta(newAccount, isSigner = true, isWritable = true)
            ),
            data = data
        )
    }

    private fun copyNullablePubkey(pubkey: Pubkey?, destination: ByteArray, offset: Int) {
        pubkey?.bytes?.copyInto(destination, destinationOffset = offset)
    }

    private fun cOptionPubkeySize(pubkey: Pubkey?): Int = if (pubkey == null) 1 else 33

    /** Writes a `COption<Pubkey>` and returns the offset just past it. */
    private fun putCOptionPubkey(pubkey: Pubkey?, destination: ByteArray, offset: Int): Int {
        if (pubkey == null) {
            destination[offset] = 0
            return offset + 1
        }
        destination[offset] = 1
        pubkey.bytes.copyInto(destination, destinationOffset = offset + 1)
        return offset + 33
    }

    // TokenInstruction tags
    private const val INITIALIZE_IMMUTABLE_OWNER: Byte = 22
    private const val INITIALIZE_MINT_CLOSE_AUTHORITY: Byte = 25
    private const val TRANSFER_FEE_EXTENSION: Byte = 26
    private const val CONFIDENTIAL_TRANSFER_EXTENSION: Byte = 27
    private const val DEFAULT_ACCOUNT_STATE_EXTENSION: Byte = 28
    private const val INITIALIZE_NON_TRANSFERABLE_MINT: Byte = 32
    private const val INTEREST_BEARING_MINT_EXTENSION: Byte = 33
    private const val CPI_GUARD_EXTENSION: Byte = 34
    private const val INITIALIZE_PERMANENT_DELEGATE: Byte = 35
    private const val TRANSFER_HOOK_EXTENSION: Byte = 36
    private const val METADATA_POINTER_EXTENSION: Byte = 39
    private const val GROUP_POINTER_EXTENSION: Byte = 40
    private const val GROUP_MEMBER_POINTER_EXTENSION: Byte = 41

    // Sub-instructions (second byte)
    private const val TRANSFER_FEE_INITIALIZE: Byte = 0
    private const val CONFIDENTIAL_TRANSFER_INITIALIZE_MINT: Byte = 0
    private const val CONFIDENTIAL_TRANSFER_CONFIGURE_ACCOUNT: Byte = 2
    private const val DEFAULT_ACCOUNT_STATE_INITIALIZE: Byte = 0
    private const val DEFAULT_ACCOUNT_STATE_UPDATE: Byte = 1
    private const val INTEREST_BEARING_INITIALIZE: Byte = 0
    private const val INTEREST_BEARING_UPDATE_RATE: Byte = 1
    private const val CPI_GUARD_ENABLE: Byte = 0
    private const val CPI_GUARD_DISABLE: Byte = 1
    private const val POINTER_INITIALIZE: Byte = 0
    private const val POINTER_UPDATE: Byte = 1

    private const val MAX_FEE_BASIS_POINTS = 10_000
    private const val ELGAMAL_PUBKEY_SIZE = 32
    private const val AE_CIPHERTEXT_SIZE = 36

    // Account layout
    private const val ACCOUNT_TYPE_SIZE = 1
    private const val TLV_HEADER_SIZE = 4
    private const val EXTENSION_TYPE_SIZE = 2
    private const val MULTISIG_SIZE = 355

    // Rent
    private const val ACCOUNT_STORAGE_OVERHEAD = 128L
    private const val MAINNET_RENT_LAMPORTS_PER_BYTE = 5_080L

    private fun putU64LE(dst: ByteArray, off: Int, v: Long) {
        var x = v
        for (i in 0 until 8) {
            dst[off + i] = (x and 0xff).toByte()
            x = x ushr 8
        }
    }

    private fun putU32LE(dst: ByteArray, off: Int, v: Int) {
        dst[off] = (v and 0xff).toByte()
        dst[off + 1] = ((v ushr 8) and 0xff).toByte()
        dst[off + 2] = ((v ushr 16) and 0xff).toByte()
        dst[off + 3] = ((v ushr 24) and 0xff).toByte()
    }

    private fun putU16LE(dst: ByteArray, off: Int, v: Int) {
        dst[off] = (v and 0xff).toByte()
        dst[off + 1] = ((v ushr 8) and 0xff).toByte()
    }

    private fun putI16LE(dst: ByteArray, off: Int, v: Short) {
        dst[off] = (v.toInt() and 0xff).toByte()
        dst[off + 1] = ((v.toInt() ushr 8) and 0xff).toByte()
    }
}

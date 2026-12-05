package com.selenus.artemis.tx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Base58

/**
 * Artemis Durable Nonce Transaction Support
 * 
 * Implements durable transaction nonces for offline signing scenarios
 * where transactions need to remain valid beyond the ~2 minute blockhash window.
 * 
 * The Solana Mobile SDK lacks native durable nonce support, requiring apps
 * to manually handle nonce accounts. Artemis provides:
 * 
 * - Nonce account creation and management
 * - Automatic nonce instruction insertion
 * - Nonce advancement detection
 * - Offline signing workflows
 */
object DurableNonce {
    
    /** System Program ID */
    val SYSTEM_PROGRAM_ID = Pubkey.fromBase58("11111111111111111111111111111111")
    
    /** RecentBlockhashes sysvar, required by the nonce instructions. */
    val RECENT_BLOCKHASHES_SYSVAR_ID = Pubkey.fromBase58("SysvarRecentB1ockHashes11111111111111111111")

    /** Rent sysvar, required when initializing or withdrawing from a nonce account. */
    val RENT_SYSVAR_ID = Pubkey.fromBase58("SysvarRent111111111111111111111111111111111")

    /** Size in bytes of a nonce account: version, state, authority, nonce, fee calculator. */
    const val NONCE_ACCOUNT_SIZE = 80L
    
    /**
     * System instruction discriminators.
     */
    private object SystemInstruction {
        const val CREATE_ACCOUNT = 0
        const val ADVANCE_NONCE_ACCOUNT = 4
        const val WITHDRAW_NONCE_ACCOUNT = 5
        const val INITIALIZE_NONCE_ACCOUNT = 6
        const val AUTHORIZE_NONCE_ACCOUNT = 7
    }
    
    /**
     * Nonce account state.
     */
    enum class NonceState {
        UNINITIALIZED,
        INITIALIZED
    }
    
    /**
     * Represents a nonce account's data.
     */
    data class NonceAccountData(
        val state: NonceState,
        val authority: Pubkey,
        val nonce: String, // The durable nonce (blockhash to use)
        val feeCalculator: Long? = null // lamports per signature
    )
    
    /**
     * Configuration for a durable nonce transaction.
     */
    data class NonceConfig(
        val nonceAccount: Pubkey,
        val nonceAuthority: Pubkey,
        val nonce: String // The current nonce value to use as blockhash
    )
    
    // ========================================================================
    // Instruction Builders
    // ========================================================================
    
    /**
     * Creates an AdvanceNonceAccount instruction.
     * This MUST be the first instruction in a durable nonce transaction.
     */
    fun advanceNonceInstruction(
        nonceAccount: Pubkey,
        nonceAuthority: Pubkey
    ): Instruction {
        return Instruction(
            programId = SYSTEM_PROGRAM_ID,
            accounts = listOf(
                AccountMeta(nonceAccount, isSigner = false, isWritable = true),
                AccountMeta(RECENT_BLOCKHASHES_SYSVAR_ID, isSigner = false, isWritable = false),
                AccountMeta(nonceAuthority, isSigner = true, isWritable = false)
            ),
            // System instructions carry a u32 little-endian discriminator.
            data = u32le(SystemInstruction.ADVANCE_NONCE_ACCOUNT)
        )
    }
    
    /**
     * Creates instructions to create and initialize a nonce account.
     */
    fun createNonceAccountInstructions(
        fromPubkey: Pubkey,
        nonceAccount: Pubkey,
        authority: Pubkey,
        lamports: Long
    ): List<Instruction> {
        val createAccountIx = createAccountInstruction(
            fromPubkey = fromPubkey,
            newAccountPubkey = nonceAccount,
            lamports = lamports,
            space = NONCE_ACCOUNT_SIZE,
            owner = SYSTEM_PROGRAM_ID
        )
        
        val initializeNonceIx = initializeNonceInstruction(
            nonceAccount = nonceAccount,
            authority = authority
        )
        
        return listOf(createAccountIx, initializeNonceIx)
    }
    
    /**
     * Creates a CreateAccount instruction.
     */
    private fun createAccountInstruction(
        fromPubkey: Pubkey,
        newAccountPubkey: Pubkey,
        lamports: Long,
        space: Long,
        owner: Pubkey
    ): Instruction {
        val data = ByteArray(4 + 8 + 8 + 32)
        var offset = 0
        
        // Instruction type (0 = CreateAccount)
        data[offset++] = SystemInstruction.CREATE_ACCOUNT.toByte()
        offset += 3 // padding
        
        // Lamports (u64 LE)
        for (i in 0 until 8) {
            data[offset + i] = ((lamports shr (i * 8)) and 0xFF).toByte()
        }
        offset += 8
        
        // Space (u64 LE)
        for (i in 0 until 8) {
            data[offset + i] = ((space shr (i * 8)) and 0xFF).toByte()
        }
        offset += 8
        
        // Owner pubkey
        owner.bytes.copyInto(data, offset)
        
        return Instruction(
            programId = SYSTEM_PROGRAM_ID,
            accounts = listOf(
                AccountMeta(fromPubkey, isSigner = true, isWritable = true),
                AccountMeta(newAccountPubkey, isSigner = true, isWritable = true)
            ),
            data = data
        )
    }
    
    /**
     * Creates an InitializeNonceAccount instruction.
     */
    private fun initializeNonceInstruction(
        nonceAccount: Pubkey,
        authority: Pubkey
    ): Instruction {
        val recentBlockhashesSysvar = RECENT_BLOCKHASHES_SYSVAR_ID
        val rentSysvar = RENT_SYSVAR_ID

        val data = ByteArray(4 + 32)
        data[0] = SystemInstruction.INITIALIZE_NONCE_ACCOUNT.toByte()
        authority.bytes.copyInto(data, 4)
        
        return Instruction(
            programId = SYSTEM_PROGRAM_ID,
            accounts = listOf(
                AccountMeta(nonceAccount, isSigner = false, isWritable = true),
                AccountMeta(recentBlockhashesSysvar, isSigner = false, isWritable = false),
                AccountMeta(rentSysvar, isSigner = false, isWritable = false)
            ),
            data = data
        )
    }
    
    /**
     * Creates a WithdrawNonceAccount instruction.
     */
    fun withdrawNonceInstruction(
        nonceAccount: Pubkey,
        authority: Pubkey,
        toPubkey: Pubkey,
        lamports: Long
    ): Instruction {
        val recentBlockhashesSysvar = RECENT_BLOCKHASHES_SYSVAR_ID
        val rentSysvar = RENT_SYSVAR_ID

        val data = ByteArray(4 + 8)
        data[0] = SystemInstruction.WITHDRAW_NONCE_ACCOUNT.toByte()
        for (i in 0 until 8) {
            data[4 + i] = ((lamports shr (i * 8)) and 0xFF).toByte()
        }
        
        return Instruction(
            programId = SYSTEM_PROGRAM_ID,
            accounts = listOf(
                AccountMeta(nonceAccount, isSigner = false, isWritable = true),
                AccountMeta(toPubkey, isSigner = false, isWritable = true),
                AccountMeta(recentBlockhashesSysvar, isSigner = false, isWritable = false),
                AccountMeta(rentSysvar, isSigner = false, isWritable = false),
                AccountMeta(authority, isSigner = true, isWritable = false)
            ),
            data = data
        )
    }
    
    /**
     * Creates an AuthorizeNonceAccount instruction.
     */
    fun authorizeNonceInstruction(
        nonceAccount: Pubkey,
        currentAuthority: Pubkey,
        newAuthority: Pubkey
    ): Instruction {
        val data = ByteArray(4 + 32)
        data[0] = SystemInstruction.AUTHORIZE_NONCE_ACCOUNT.toByte()
        newAuthority.bytes.copyInto(data, 4)
        
        return Instruction(
            programId = SYSTEM_PROGRAM_ID,
            accounts = listOf(
                AccountMeta(nonceAccount, isSigner = false, isWritable = true),
                AccountMeta(currentAuthority, isSigner = true, isWritable = false)
            ),
            data = data
        )
    }
    
    // ========================================================================
    // Transaction Helpers
    // ========================================================================
    
    /**
     * Prepends the AdvanceNonce instruction to make a transaction durable.
     * The transaction's blockhash should be set to the nonce value.
     */
    fun makeDurable(
        instructions: List<Instruction>,
        nonceConfig: NonceConfig
    ): List<Instruction> {
        val advanceIx = advanceNonceInstruction(
            nonceAccount = nonceConfig.nonceAccount,
            nonceAuthority = nonceConfig.nonceAuthority
        )
        return listOf(advanceIx) + instructions
    }
    
    /**
     * Checks if a transaction uses a durable nonce.
     */
    fun isDurableNonceTransaction(instructions: List<Instruction>): Boolean {
        if (instructions.isEmpty()) return false
        val first = instructions.first()
        
        return first.programId == SYSTEM_PROGRAM_ID &&
               first.data.size >= 4 &&
               readU32LE(first.data, 0) == SystemInstruction.ADVANCE_NONCE_ACCOUNT.toLong()
    }
    
    /**
     * Extracts nonce account from a durable transaction's first instruction.
     */
    fun extractNonceAccount(instructions: List<Instruction>): Pubkey? {
        if (!isDurableNonceTransaction(instructions)) return null
        return instructions.first().accounts.firstOrNull()?.pubkey
    }
    
    // ========================================================================
    // Nonce Account Parsing
    // ========================================================================
    
    /**
     * Parses nonce account data from account bytes.
     *
     * Layout (bincode, little-endian):
     * - `0..4`   version: 0 = legacy, 1 = current
     * - `4..8`   state: 0 = uninitialized, 1 = initialized
     * - `8..40`  authority
     * - `40..72` durable nonce, used in place of a recent blockhash
     * - `72..80` fee calculator, lamports per signature
     *
     * Returns null when the bytes are too short or carry an unknown state.
     */
    fun parseNonceAccount(data: ByteArray): NonceAccountData? {
        if (data.size < NONCE_ACCOUNT_SIZE) return null

        val version = readU32LE(data, 0)
        if (version != 0L && version != 1L) return null

        return when (readU32LE(data, 4)) {
            0L -> NonceAccountData(
                state = NonceState.UNINITIALIZED,
                authority = Pubkey(ByteArray(32)),
                nonce = ""
            )
            1L -> NonceAccountData(
                state = NonceState.INITIALIZED,
                authority = Pubkey(data.copyOfRange(8, 40)),
                nonce = Base58.encode(data.copyOfRange(40, 72)),
                feeCalculator = readU64LE(data, 72)
            )
            else -> null
        }
    }

    private fun u32le(value: Int): ByteArray = byteArrayOf(
        (value and 0xFF).toByte(),
        ((value shr 8) and 0xFF).toByte(),
        ((value shr 16) and 0xFF).toByte(),
        ((value shr 24) and 0xFF).toByte()
    )

    private fun readU32LE(data: ByteArray, offset: Int): Long {
        return ((data[offset].toLong() and 0xFF)) or
               ((data[offset + 1].toLong() and 0xFF) shl 8) or
               ((data[offset + 2].toLong() and 0xFF) shl 16) or
               ((data[offset + 3].toLong() and 0xFF) shl 24)
    }
    
    private fun readU64LE(data: ByteArray, offset: Int): Long {
        var result = 0L
        for (i in 0 until 8) {
            result = result or ((data[offset + i].toLong() and 0xFF) shl (i * 8))
        }
        return result
    }
}

// Extension function removed - Message uses CompiledInstruction which is a different format.
// Use DurableNonce.makeDurable() with uncompiled Instructions before message compilation.

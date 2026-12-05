/*
 * Copyright (c) 2024-2026 Bluefoot Labs. All rights reserved.
 * Licensed under the Apache License, Version 2.0.
 * 
 * TransactionValidator - Pre-signing transaction analysis and safety checks.
 * 
 * Addresses Seed Vault Issue #36: Validate incoming transactions/messages
 * 
 * Provides:
 * - Transaction parsing without external dependencies
 * - Known program detection
 * - Malicious pattern heuristics
 * - Clear warnings for users before signing
 * 
 * This is a critical security feature not available in the base Seed Vault SDK.
 */
package com.selenus.artemis.seedvault

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.TransactionVersion
import com.selenus.artemis.vtx.MessageV1
import com.selenus.artemis.vtx.V1Limits
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Transaction validation results.
 */
sealed class ValidationResult {
    /** Transaction appears safe */
    data class Safe(val summary: TransactionSummary) : ValidationResult()
    
    /** Transaction has warnings but can proceed */
    data class Warning(val summary: TransactionSummary, val warnings: List<TransactionWarning>) : ValidationResult()
    
    /** Transaction is dangerous and should be blocked */
    data class Dangerous(val summary: TransactionSummary, val reasons: List<DangerReason>) : ValidationResult()
    
    /** Could not parse transaction */
    data class ParseError(val message: String) : ValidationResult()
}

/**
 * Summary of parsed transaction.
 */
data class TransactionSummary(
    val numInstructions: Int,
    val programs: List<ProgramInfo>,
    val estimatedFee: Long?,
    val isVersioned: Boolean,
    val requiresSigners: Int
)

/**
 * Information about a program in the transaction.
 */
data class ProgramInfo(
    val programId: Pubkey,
    val name: String?,
    val isKnown: Boolean,
    val instructionCount: Int
)

/**
 * Warning about potential issues.
 */
data class TransactionWarning(
    val level: WarningLevel,
    val message: String,
    val programId: Pubkey?
)

enum class WarningLevel {
    INFO,
    CAUTION,
    HIGH_RISK
}

/**
 * Reasons why a transaction is considered dangerous.
 */
sealed class DangerReason {
    data class KnownScamProgram(val programId: Pubkey) : DangerReason()
    data class UnauthorizedTokenApproval(val mint: Pubkey, val spender: Pubkey) : DangerReason()
    data class ExcessiveTokenTransfer(val amount: Long, val mint: Pubkey) : DangerReason()
    data class SuspiciousPattern(val description: String) : DangerReason()
    data object DrainerSignature : DangerReason()
    /** Transaction references an unknown/unverified program. */
    data object UNKNOWN_PROGRAM : DangerReason()
    /** Transaction has an empty program list. */
    data object EMPTY_TRANSACTION : DangerReason()
}

/**
 * High-level transaction category.
 */
enum class TransactionCategory {
    TRANSFER,
    SWAP,
    NFT,
    DEFI,
    GOVERNANCE,
    STAKE,
    UNKNOWN
}

/**
 * Result of program-level validation (simplified API).
 */
data class ProgramValidationResult(
    val isSafe: Boolean,
    val programs: List<ProgramDetail>,
    val dangerReasons: List<DangerReason>
)

/**
 * Details about a program in a transaction (for simplified API).
 */
data class ProgramDetail(
    val id: String,
    val name: String,
    val isKnown: Boolean
)

/**
 * Transaction summary with category (for simplified API).
 */
data class TransactionSummaryResult(
    val category: TransactionCategory,
    val requiresExtraScrutiny: Boolean,
    val warnings: List<String>
)

/**
 * Compute budget analysis result.
 */
data class ComputeBudgetAnalysis(
    val computeUnits: Long,
    val priorityFee: Long,
    val isHighRisk: Boolean,
    val reason: String? = null
)

/**
 * Drainer pattern check result.
 */
data class DrainerCheckResult(
    val isPotentialDrainer: Boolean,
    val reasons: List<String>
)

/**
 * Transaction validator that analyzes transactions before signing.
 * 
 * Usage:
 * ```kotlin
 * val validator = TransactionValidator()
 * 
 * when (val result = validator.validate(messageBytes)) {
 *     is ValidationResult.Safe -> proceed()
 *     is ValidationResult.Warning -> showWarningsAndProceed(result.warnings)
 *     is ValidationResult.Dangerous -> blockTransaction(result.reasons)
 *     is ValidationResult.ParseError -> showError(result.message)
 * }
 * ```
 */
class TransactionValidator {
    
    companion object {
        // Known system programs
        val SYSTEM_PROGRAM = Pubkey.fromBase58("11111111111111111111111111111111")
        val TOKEN_PROGRAM = Pubkey.fromBase58("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
        val TOKEN_2022_PROGRAM = Pubkey.fromBase58("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb")
        val ASSOCIATED_TOKEN_PROGRAM = Pubkey.fromBase58("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL")
        val MEMO_PROGRAM = Pubkey.fromBase58("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr")
        val COMPUTE_BUDGET = Pubkey.fromBase58("ComputeBudget111111111111111111111111111111")
        
        // Known DeFi programs
        val JUPITER_V6 = Pubkey.fromBase58("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4")
        val RAYDIUM_AMM = Pubkey.fromBase58("675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8")
        val MARINADE_FINANCE = Pubkey.fromBase58("MarBmsSgKXdrN1egZf5sqe1TMai9K1rChYNDJgjq7aD")
        
        // Program names
        private val PROGRAM_NAMES = mapOf(
            SYSTEM_PROGRAM to "System Program",
            TOKEN_PROGRAM to "Token Program",
            TOKEN_2022_PROGRAM to "Token-2022",
            ASSOCIATED_TOKEN_PROGRAM to "Associated Token",
            MEMO_PROGRAM to "Memo",
            COMPUTE_BUDGET to "Compute Budget",
            JUPITER_V6 to "Jupiter",
            RAYDIUM_AMM to "Raydium",
            MARINADE_FINANCE to "Marinade"
        )
        
        // Known scam program patterns (example addresses - real list would be larger)
        private val KNOWN_SCAM_PROGRAMS = setOf<String>(
            // These would be populated from a blocklist
        )
    }
    
    /**
     * Validate a transaction message before signing.
     */
    fun validate(messageBytes: ByteArray): ValidationResult {
        return try {
            val parsed = parseMessage(messageBytes)
            analyzeTransaction(parsed)
        } catch (e: Exception) {
            ValidationResult.ParseError("Failed to parse transaction: ${e.message}")
        }
    }
    
    /**
     * Parse a transaction message: legacy, v0 or v1.
     *
     * The three formats share nothing past the first byte, so a message is
     * only read by the parser for its own version. A version this validator
     * does not know is an error; guessing would show the user programs and
     * accounts that are not the ones being signed.
     */
    fun parseMessage(messageBytes: ByteArray): ParsedMessage {
        if (messageBytes.isEmpty()) {
            throw SeedVaultException.InvalidRequest("Transaction message is empty")
        }
        val firstByte = messageBytes[0].toInt() and 0xFF
        return when {
            (firstByte and 0x80) == 0 ->
                parseLegacyMessage(ByteBuffer.wrap(messageBytes).order(ByteOrder.LITTLE_ENDIAN))
            firstByte == TransactionVersion.V0_PREFIX -> parseVersionedMessage(messageBytes)
            firstByte == TransactionVersion.V1_PREFIX -> parseV1Message(messageBytes)
            else -> throw SeedVaultException.InvalidRequest(
                "Unsupported transaction version ${firstByte and 0x7F}"
            )
        }
    }

    /**
     * v1 lists every account in the message and carries its fee and
     * resource limits in the header, so nothing about it is left unresolved.
     */
    private fun parseV1Message(messageBytes: ByteArray): ParsedMessage {
        val message = try {
            MessageV1.deserialize(messageBytes)
        } catch (e: IllegalArgumentException) {
            throw SeedVaultException.InvalidRequest("Malformed v1 transaction message: ${e.message}")
        }
        val accounts = message.accountKeys
        val instructions = message.instructions.map { ix ->
            val programId = accounts.getOrNull(ix.programIdIndex)
                ?: throw SeedVaultException.InvalidRequest(
                    "Transaction references program account index ${ix.programIdIndex} but only ${accounts.size} accounts provided"
                )
            ParsedInstruction(
                programId = programId,
                accountIndexes = ix.accountIndexes.map { it.toInt() and 0xFF },
                data = ix.data
            )
        }
        return ParsedMessage(
            isVersioned = true,
            numRequiredSignatures = message.header.numRequiredSignatures,
            accounts = accounts,
            instructions = instructions,
            version = TransactionVersion.V1,
            priorityFeeLamports = message.config.priorityFeeLamports ?: 0L,
            // Checked against what the format allows, not against today's
            // cluster limits, so a later limit increase is not flagged here.
            rejectionReasons = message.problems(V1Limits.FORMAT)
        )
    }
    
    private fun parseLegacyMessage(buffer: ByteBuffer): ParsedMessage {
        // Header
        val numRequiredSignatures = buffer.get().toInt() and 0xFF
        val numReadonlySignedAccounts = buffer.get().toInt() and 0xFF
        val numReadonlyUnsignedAccounts = buffer.get().toInt() and 0xFF
        
        // Account keys
        val numAccounts = readCompactU16(buffer)
        val accounts = (0 until numAccounts).map {
            val keyBytes = ByteArray(32)
            buffer.get(keyBytes)
            Pubkey(keyBytes)
        }
        
        // Recent blockhash
        val blockhash = ByteArray(32)
        buffer.get(blockhash)
        
        // Instructions
        val numInstructions = readCompactU16(buffer)
        val instructions = (0 until numInstructions).map {
            parseInstruction(buffer, accounts)
        }
        
        return ParsedMessage(
            isVersioned = false,
            numRequiredSignatures = numRequiredSignatures,
            accounts = accounts,
            instructions = instructions
        )
    }
    
    private fun parseVersionedMessage(messageBytes: ByteArray): ParsedMessage {
        val buffer = ByteBuffer.wrap(messageBytes).order(ByteOrder.LITTLE_ENDIAN)
        
        // Version prefix
        val prefix = buffer.get().toInt() and 0xFF
        val version = prefix and 0x7F
        
        // Header
        val numRequiredSignatures = buffer.get().toInt() and 0xFF
        val numReadonlySignedAccounts = buffer.get().toInt() and 0xFF
        val numReadonlyUnsignedAccounts = buffer.get().toInt() and 0xFF
        
        // Static account keys
        val numStaticAccounts = readCompactU16(buffer)
        val accounts = (0 until numStaticAccounts).map {
            val keyBytes = ByteArray(32)
            buffer.get(keyBytes)
            Pubkey(keyBytes)
        }.toMutableList()
        
        // Recent blockhash
        val blockhash = ByteArray(32)
        buffer.get(blockhash)
        
        // Instructions
        val numInstructions = readCompactU16(buffer)
        val instructions = (0 until numInstructions).map {
            parseInstruction(buffer, accounts)
        }
        
        // Address lookup table descriptors: each entry is
        //   accountKey(32) || compact-u16 writable indexes || compact-u16 readonly indexes
        //
        // The descriptor payload is parsed so any corrupt entry raises an error
        // instead of silently passing the validator. The validator intentionally
        // does not resolve the referenced ATL accounts to their actual keys
        // because it has no RPC surface; callers that need full resolution run
        // the tx through TxEngine with the ATL accounts supplied separately.
        val numLookups = readCompactU16(buffer)
        val lookupDescriptors = (0 until numLookups).map {
            val key = ByteArray(32)
            buffer.get(key)
            val writableCount = readCompactU16(buffer)
            val writableIndexes = IntArray(writableCount) { buffer.get().toInt() and 0xFF }
            val readonlyCount = readCompactU16(buffer)
            val readonlyIndexes = IntArray(readonlyCount) { buffer.get().toInt() and 0xFF }
            LookupDescriptor(
                accountKey = Pubkey(key),
                writableIndexes = writableIndexes.toList(),
                readonlyIndexes = readonlyIndexes.toList()
            )
        }

        return ParsedMessage(
            isVersioned = true,
            numRequiredSignatures = numRequiredSignatures,
            accounts = accounts,
            instructions = instructions,
            hasLookupTables = numLookups > 0,
            lookupDescriptors = lookupDescriptors
        )
    }

    /**
     * Parsed address lookup table descriptor from a v0 transaction message.
     *
     * The validator captures the referenced lookup table key plus the writable
     * and readonly index vectors so downstream code can reason about them
     * without reparsing the raw message bytes.
     */
    data class LookupDescriptor(
        val accountKey: Pubkey,
        val writableIndexes: List<Int>,
        val readonlyIndexes: List<Int>
    )
    
    private fun parseInstruction(buffer: ByteBuffer, accounts: List<Pubkey>): ParsedInstruction {
        val programIdIndex = buffer.get().toInt() and 0xFF
        
        val numAccountIndexes = readCompactU16(buffer)
        val accountIndexes = (0 until numAccountIndexes).map {
            buffer.get().toInt() and 0xFF
        }
        
        val dataLen = readCompactU16(buffer)
        val data = ByteArray(dataLen)
        buffer.get(data)
        
        val resolvedProgramId = accounts.getOrNull(programIdIndex)
            ?: throw SeedVaultException.InvalidRequest(
                "Transaction references program account index $programIdIndex but only ${accounts.size} accounts provided"
            )

        return ParsedInstruction(
            programId = resolvedProgramId,
            accountIndexes = accountIndexes,
            data = data
        )
    }
    
    private val BASE_FEE_LAMPORTS_PER_SIGNATURE = 5_000L

    private fun readCompactU16(buffer: ByteBuffer): Int {
        var value = 0
        var shift = 0
        while (true) {
            val b = buffer.get().toInt() and 0xFF
            value = value or ((b and 0x7F) shl shift)
            if ((b and 0x80) == 0) break
            shift += 7
        }
        return value
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // SIMPLIFIED API - Program-level validation without raw bytes
    // ═══════════════════════════════════════════════════════════════════════════
    
    /**
     * Validate a list of program IDs (simplified API without raw transaction bytes).
     * 
     * @param programs List of program ID strings (base58)
     * @return Validation result with safety assessment
     */
    fun validatePrograms(programs: List<String>): ProgramValidationResult {
        if (programs.isEmpty()) {
            return ProgramValidationResult(
                isSafe = false,
                programs = emptyList(),
                dangerReasons = listOf(DangerReason.EMPTY_TRANSACTION)
            )
        }
        
        val details = programs.map { programId ->
            val pubkey = try { Pubkey.fromBase58(programId) } catch (e: Exception) { null }
            val name = pubkey?.let { PROGRAM_NAMES[it] } ?: "Unknown"
            val isKnown = pubkey != null && pubkey in PROGRAM_NAMES
            ProgramDetail(
                id = programId,
                name = name,
                isKnown = isKnown
            )
        }
        
        val dangers = mutableListOf<DangerReason>()
        val hasUnknown = details.any { !it.isKnown }
        if (hasUnknown) {
            dangers.add(DangerReason.UNKNOWN_PROGRAM)
        }
        
        return ProgramValidationResult(
            isSafe = dangers.isEmpty(),
            programs = details,
            dangerReasons = dangers
        )
    }
    
    /**
     * Categorize and summarize a transaction by its programs (simplified API).
     */
    fun summarizeTransaction(programs: List<String>): TransactionSummaryResult {
        val warnings = mutableListOf<String>()
        var requiresExtraScrutiny = false
        
        val knownProgramIds = programs.mapNotNull { id ->
            try { Pubkey.fromBase58(id) } catch (e: Exception) { null }
        }
        
        // Check for unknown programs
        val unknownCount = programs.count { id ->
            val pubkey = try { Pubkey.fromBase58(id) } catch (e: Exception) { null }
            pubkey == null || pubkey !in PROGRAM_NAMES
        }
        if (unknownCount > 0) {
            warnings.add("Transaction references $unknownCount unknown program(s)")
            requiresExtraScrutiny = true
        }
        
        // Many programs = suspicious
        if (programs.size > 10) {
            warnings.add("Unusually high number of programs (${programs.size})")
            requiresExtraScrutiny = true
        }
        
        // Categorize
        val category = categorizeTransaction(knownProgramIds)
        
        return TransactionSummaryResult(
            category = category,
            requiresExtraScrutiny = requiresExtraScrutiny,
            warnings = warnings
        )
    }
    
    /**
     * Analyze compute budget parameters for risk assessment.
     */
    fun analyzeComputeBudget(computeUnits: Long, priorityFee: Long): ComputeBudgetAnalysis {
        val isHighRisk = computeUnits >= 1_400_000 && priorityFee == 0L
        val reason = if (isHighRisk) "Max compute budget with zero priority fee" else null
        
        return ComputeBudgetAnalysis(
            computeUnits = computeUnits,
            priorityFee = priorityFee,
            isHighRisk = isHighRisk,
            reason = reason
        )
    }
    
    /**
     * Check for common drainer/scam patterns in token operations.
     */
    fun checkDrainerPattern(
        programId: String,
        instruction: String,
        delegateAddress: String,
        amount: Long
    ): DrainerCheckResult {
        val reasons = mutableListOf<String>()
        
        // Check for unlimited approvals
        if (instruction == "approve" && (amount == Long.MAX_VALUE || amount < 0)) {
            reasons.add("Unlimited token approval detected")
        }
        
        // Check if delegate is a known program (legitimate)
        val delegatePubkey = try { Pubkey.fromBase58(delegateAddress) } catch (e: Exception) { null }
        val isKnownDelegate = delegatePubkey != null && delegatePubkey in PROGRAM_NAMES
        
        if (instruction == "approve" && !isKnownDelegate && amount > 0) {
            reasons.add("Token approval to unknown address")
        }
        
        return DrainerCheckResult(
            isPotentialDrainer = reasons.isNotEmpty(),
            reasons = reasons
        )
    }
    
    private fun categorizeTransaction(programIds: List<Pubkey>): TransactionCategory {
        val hasJupiter = JUPITER_V6 in programIds
        val hasRaydium = RAYDIUM_AMM in programIds
        val hasMetaplex = programIds.any { it.toBase58().startsWith("metaqbxx") }
        val hasSystemOnly = programIds.all { it == SYSTEM_PROGRAM || it == COMPUTE_BUDGET }
        val hasTokenProgram = TOKEN_PROGRAM in programIds || TOKEN_2022_PROGRAM in programIds
        
        return when {
            hasJupiter || hasRaydium -> TransactionCategory.SWAP
            hasMetaplex -> TransactionCategory.NFT
            hasSystemOnly -> TransactionCategory.TRANSFER
            hasTokenProgram && !hasJupiter && !hasRaydium -> TransactionCategory.TRANSFER
            else -> TransactionCategory.UNKNOWN
        }
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    
    private fun analyzeTransaction(parsed: ParsedMessage): ValidationResult {
        val warnings = mutableListOf<TransactionWarning>()
        val dangers = mutableListOf<DangerReason>()
        
        // Analyze each program
        val programInfos = mutableMapOf<Pubkey, Int>()
        for (ix in parsed.instructions) {
            programInfos[ix.programId] = (programInfos[ix.programId] ?: 0) + 1
            
            // Check for known scams
            if (ix.programId.toBase58() in KNOWN_SCAM_PROGRAMS) {
                dangers.add(DangerReason.KnownScamProgram(ix.programId))
            }
            
            // Check for suspicious patterns
            analyzeInstruction(ix, parsed.accounts, warnings, dangers)
        }
        
        val programs = programInfos.map { (programId, count) ->
            ProgramInfo(
                programId = programId,
                name = PROGRAM_NAMES[programId],
                isKnown = programId in PROGRAM_NAMES,
                instructionCount = count
            )
        }
        
        // A message the cluster will refuse or fail still costs the user a
        // signature prompt, and a fee if it gets as far as executing.
        for (reason in parsed.rejectionReasons) {
            warnings.add(TransactionWarning(
                level = WarningLevel.CAUTION,
                message = "This transaction is expected to fail: $reason",
                programId = null
            ))
        }

        // Warn about unknown programs
        val unknownPrograms = programs.filter { !it.isKnown }
        if (unknownPrograms.isNotEmpty()) {
            for (prog in unknownPrograms) {
                warnings.add(TransactionWarning(
                    level = WarningLevel.CAUTION,
                    message = "Unknown program: ${prog.programId.toBase58().take(8)}...",
                    programId = prog.programId
                ))
            }
        }
        
        val summary = TransactionSummary(
            numInstructions = parsed.instructions.size,
            programs = programs,
            // A v1 message states its whole fee: the per-signature base fee
            // plus the priority fee in its header. Legacy and v0 price the
            // priority fee per compute unit, which needs the limit to resolve.
            estimatedFee = parsed.priorityFeeLamports?.let { priority ->
                BASE_FEE_LAMPORTS_PER_SIGNATURE * parsed.numRequiredSignatures + priority
            },
            isVersioned = parsed.isVersioned,
            requiresSigners = parsed.numRequiredSignatures
        )
        
        return when {
            dangers.isNotEmpty() -> ValidationResult.Dangerous(summary, dangers)
            warnings.isNotEmpty() -> ValidationResult.Warning(summary, warnings)
            else -> ValidationResult.Safe(summary)
        }
    }
    
    private fun analyzeInstruction(
        ix: ParsedInstruction,
        accounts: List<Pubkey>,
        warnings: MutableList<TransactionWarning>,
        dangers: MutableList<DangerReason>
    ) {
        // Token program checks
        if (ix.programId == TOKEN_PROGRAM || ix.programId == TOKEN_2022_PROGRAM) {
            analyzeTokenInstruction(ix, accounts, warnings, dangers)
        }
    }
    
    private fun analyzeTokenInstruction(
        ix: ParsedInstruction,
        accounts: List<Pubkey>,
        warnings: MutableList<TransactionWarning>,
        dangers: MutableList<DangerReason>
    ) {
        if (ix.data.isEmpty()) return
        
        val discriminator = ix.data[0].toInt() and 0xFF
        
        // Approve (discriminator 4) - delegating tokens to another account
        if (discriminator == 4 && ix.data.size >= 9) {
            val amount = ByteBuffer.wrap(ix.data, 1, 8).order(ByteOrder.LITTLE_ENDIAN).long
            val delegate = accounts.getOrNull(ix.accountIndexes.getOrNull(2) ?: -1)
            
            if (amount == Long.MAX_VALUE || amount == -1L) {
                // Unlimited approval - very dangerous
                dangers.add(DangerReason.SuspiciousPattern("Unlimited token approval detected"))
            } else if (amount > 1_000_000_000_000) { // More than 1M tokens (assuming 6 decimals)
                warnings.add(TransactionWarning(
                    level = WarningLevel.HIGH_RISK,
                    message = "Large token approval: $amount",
                    programId = ix.programId
                ))
            }
        }
        
        // Transfer (discriminator 3)
        if (discriminator == 3 && ix.data.size >= 9) {
            val amount = ByteBuffer.wrap(ix.data, 1, 8).order(ByteOrder.LITTLE_ENDIAN).long
            if (amount > 1_000_000_000_000_000) { // Extremely large transfer
                warnings.add(TransactionWarning(
                    level = WarningLevel.CAUTION,
                    message = "Large token transfer: $amount",
                    programId = ix.programId
                ))
            }
        }
    }
}

/**
 * Parsed transaction message.
 *
 * For v0 messages, [lookupDescriptors] holds the full list of referenced
 * address lookup tables including writable and readonly index vectors.
 * Legacy and v1 messages always have an empty list.
 */
data class ParsedMessage(
    val isVersioned: Boolean,
    val numRequiredSignatures: Int,
    val accounts: List<Pubkey>,
    val instructions: List<ParsedInstruction>,
    val hasLookupTables: Boolean = false,
    val lookupDescriptors: List<TransactionValidator.LookupDescriptor> = emptyList(),
    /** Format of the message. */
    val version: TransactionVersion = if (isVersioned) TransactionVersion.V0 else TransactionVersion.LEGACY,
    /** Total priority fee stated in a v1 header. Null for formats that do not state one. */
    val priorityFeeLamports: Long? = null,
    /** Reasons the cluster would refuse or fail this message as written. */
    val rejectionReasons: List<String> = emptyList()
)

/**
 * Parsed instruction.
 */
data class ParsedInstruction(
    val programId: Pubkey,
    val accountIndexes: List<Int>,
    val data: ByteArray
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is ParsedInstruction) return false
        return programId == other.programId && 
               accountIndexes == other.accountIndexes && 
               data.contentEquals(other.data)
    }
    
    override fun hashCode(): Int {
        var result = programId.hashCode()
        result = 31 * result + accountIndexes.hashCode()
        result = 31 * result + data.contentHashCode()
        return result
    }
}

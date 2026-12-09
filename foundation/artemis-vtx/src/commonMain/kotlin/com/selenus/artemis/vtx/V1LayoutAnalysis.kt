package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.MessageHeader
import com.selenus.artemis.tx.TransactionVersion

/** One structural scan shared by measurement and compilation. */
internal class V1LayoutAnalysis private constructor(
    private val flags: LinkedHashMap<Pubkey, Int>,
    private val payerInvoked: Boolean,
    private val instructionBytes: Long,
    private val instructionCount: Int,
    private val signerCount: Int,
    private val readonlySignerCount: Int,
    private val readonlyUnsignedCount: Int
) {
    fun footprint(config: V1TransactionConfig, limits: V1Limits?): TransactionFootprint =
        measureCounts(flags.size, signerCount, instructionCount, instructionBytes, payerInvoked, config, limits)

    /** Isolated mutable summary for planner probes; the compiler's order is untouched. */
    fun planningTopology(): V1PlanningTopology = V1PlanningTopology(
        flags.keys.first(), HashMap(flags), payerInvoked, instructionBytes, instructionCount, signerCount
    )

    class Ordered(val keys: List<Pubkey>, val header: MessageHeader, private val indexes: Map<Pubkey, Int>) {
        fun indexOf(key: Pubkey): Int = checkNotNull(indexes[key]) { "Missing compiled account" }
    }

    /** Only selected candidates need ordered keys and an index map. */
    fun order(): Ordered {
        val keys = ArrayList<Pubkey>(flags.size)
        val indexes = HashMap<Pubkey, Int>(flags.size * 2)
        for (group in intArrayOf(SIGNER or WRITABLE, SIGNER, WRITABLE, 0)) {
            for ((key, role) in flags) {
                if (role == group) {
                    indexes[key] = keys.size
                    keys.add(key)
                }
            }
        }
        return Ordered(keys, MessageHeader(signerCount, readonlySignerCount, readonlyUnsignedCount), indexes)
    }

    companion object {
        private const val SIGNER = 1
        private const val WRITABLE = 2

        /** The compiler and incremental planner share these exact wire constraints. */
        internal fun measureCounts(
            accounts: Int, signers: Int, instructions: Int, instructionBytes: Long,
            payerInvoked: Boolean, config: V1TransactionConfig, limits: V1Limits?
        ): TransactionFootprint {
            require(accounts <= 255 && instructions <= 255) { "V1 layout exceeds wire capacity" }
            val bytes = MessageV1.FIXED_SIZE.toLong() + 32L * accounts + config.encodedSize +
                instructionBytes + MessageV1.SIGNATURE_LENGTH.toLong() * signers
            require(bytes <= Int.MAX_VALUE) { "V1 wire size exceeds Int range" }
            if (limits != null) {
                require(signers <= limits.maxSignatures) { "$signers signatures exceeds the limit of ${limits.maxSignatures}" }
                require(accounts <= limits.maxAccounts) { "$accounts accounts exceeds the limit of ${limits.maxAccounts}" }
                require(instructions <= limits.maxInstructions) { "$instructions instructions exceeds the limit of ${limits.maxInstructions}" }
                require(!payerInvoked) { "An instruction uses the fee payer as its program" }
                val problems = config.problems()
                require(problems.isEmpty()) { "Invalid v1 config: ${problems.joinToString("; ")}" }
                require(instructions == 0 || config.hasExecutionLimits) {
                    "computeUnitLimit and loadedAccountsDataSizeLimit must both be set and non-zero"
                }
                require(bytes <= limits.maxTransactionSize) {
                    "transaction is $bytes bytes, over the ${limits.maxTransactionSize} byte limit"
                }
            }
            return TransactionFootprint(TransactionVersion.V1, bytes.toInt(), accounts, signers, instructions)
        }

        fun scan(payer: Pubkey, instructions: List<Instruction>): V1LayoutAnalysis {
            require(instructions.size <= 255) { "V1 instruction count exceeds wire capacity" }
            val flags = LinkedHashMap<Pubkey, Int>()
            flags[payer] = SIGNER or WRITABLE
            var instructionBytes = 0L
            var payerInvoked = false
            for (ix in instructions) {
                require(ix.accounts.size <= 255) { "V1 instruction account count exceeds wire capacity" }
                require(ix.data.size <= 65535) { "V1 instruction data exceeds wire capacity" }
                instructionBytes += MessageV1.INSTRUCTION_HEADER_SIZE.toLong() + ix.accounts.size + ix.data.size
                if (ix.programId == payer) payerInvoked = true
                for (meta in ix.accounts) {
                    val role = (if (meta.isSigner) SIGNER else 0) or (if (meta.isWritable) WRITABLE else 0)
                    val previous = flags[meta.pubkey]
                    if (previous == null || previous or role != previous) flags[meta.pubkey] = (previous ?: 0) or role
                }
                require(flags.size <= 255) { "V1 account count exceeds wire capacity" }
            }
            // Program-only accounts retain their original first-seen order,
            // after explicit metas. Explicit privileges always win.
            for (ix in instructions) if (!flags.containsKey(ix.programId)) flags[ix.programId] = 0
            require(flags.size <= 255) { "V1 account count exceeds wire capacity" }
            var signerCount = 0
            var readonlySignerCount = 0
            var readonlyUnsignedCount = 0
            for (role in flags.values) {
                if (role and SIGNER != 0) signerCount++
                if (role == SIGNER) readonlySignerCount++
                if (role == 0) readonlyUnsignedCount++
            }
            return V1LayoutAnalysis(flags, payerInvoked, instructionBytes, instructions.size,
                signerCount, readonlySignerCount, readonlyUnsignedCount)
        }
    }
}

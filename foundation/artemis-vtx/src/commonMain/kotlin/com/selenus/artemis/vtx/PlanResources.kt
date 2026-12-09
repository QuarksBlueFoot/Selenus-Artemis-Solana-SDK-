package com.selenus.artemis.vtx

import com.selenus.artemis.tx.Instruction

/** Caller-supplied estimates, not proof of actual runtime consumption. */
data class InstructionResourceEstimate(
    val computeUnits: Long,
    val loadedAccountBytes: Long? = null
) {
    init {
        require(computeUnits >= 0) { "Negative compute estimate" }
        require(loadedAccountBytes == null || loadedAccountBytes >= 0) { "Negative loaded-account estimate" }
    }
}

class MissingInstructionResourceEstimateException(val instruction: Instruction) :
    IllegalArgumentException("Missing resource estimate for instruction in ${instruction.programId.toBase58()}")

/**
 * Optional packing ceilings. Loaded bytes are summed conservatively, even for
 * shared accounts. Estimates must be deterministic for a planning operation.
 * Include any synthesized budget/nonce overhead in [reserve]. These ceilings
 * do not alter the transaction header or replace execution simulation.
 */
class PlanResourcePolicy(
    val maxComputeUnits: Long = V1TransactionConfig.MAX_COMPUTE_UNIT_LIMIT,
    val maxLoadedAccountBytes: Long? = null,
    val reserve: InstructionResourceEstimate = InstructionResourceEstimate(0, 0),
    val unknownEstimate: InstructionResourceEstimate? = null,
    private val estimate: (Instruction) -> InstructionResourceEstimate?
) {
    init {
        require(maxComputeUnits in 1..V1TransactionConfig.MAX_COMPUTE_UNIT_LIMIT) { "Invalid compute planning ceiling" }
        require(maxLoadedAccountBytes == null || maxLoadedAccountBytes in 1..V1TransactionConfig.MAX_LOADED_ACCOUNTS_DATA_SIZE) {
            "Invalid loaded-account planning ceiling"
        }
        require(reserve.computeUnits <= maxComputeUnits) { "Compute reserve exceeds ceiling" }
        if (maxLoadedAccountBytes != null) {
            require(reserve.loadedAccountBytes != null && reserve.loadedAccountBytes <= maxLoadedAccountBytes) {
                "Loaded-account reserve must be known and within ceiling"
            }
        }
    }

    internal fun summarize(instructions: List<Instruction>): ResourceUsage {
        var total = ResourceUsage.ZERO
        for (instruction in instructions) {
            val hint = estimate(instruction) ?: unknownEstimate
                ?: throw MissingInstructionResourceEstimateException(instruction)
            val loaded = if (maxLoadedAccountBytes == null) 0L else
                hint.loadedAccountBytes ?: unknownEstimate?.loadedAccountBytes
                    ?: throw MissingInstructionResourceEstimateException(instruction)
            total += ResourceUsage(hint.computeUnits, loaded)
        }
        return total
    }

    /** No allocation or mutation is needed to test a union. */
    internal fun fits(base: ResourceUsage, unit: ResourceUsage, config: TxConfig): Boolean {
        val computeCap = minOf(maxComputeUnits, config.computeUnitLimit?.toLong() ?: maxComputeUnits)
        if (!within(computeCap, reserve.computeUnits, base.computeUnits, unit.computeUnits)) return false
        val loadedCap = maxLoadedAccountBytes ?: return true
        return within(minOf(loadedCap, config.loadedAccountsDataSizeLimit?.toLong() ?: loadedCap),
            requireNotNull(reserve.loadedAccountBytes), base.loadedBytes, unit.loadedBytes)
    }

    private fun within(cap: Long, reserve: Long, base: Long, unit: Long): Boolean =
        cap >= reserve && base <= cap - reserve && unit <= cap - reserve - base
}

/** Saturating nonnegative sums prevent overflow from turning a rejected candidate into a fit. */
internal data class ResourceUsage(val computeUnits: Long, val loadedBytes: Long) {
    operator fun plus(other: ResourceUsage): ResourceUsage = ResourceUsage(
        add(computeUnits, other.computeUnits), add(loadedBytes, other.loadedBytes)
    )

    companion object {
        val ZERO = ResourceUsage(0, 0)
        private fun add(a: Long, b: Long): Long = if (a > Long.MAX_VALUE - b) Long.MAX_VALUE else a + b
    }
}

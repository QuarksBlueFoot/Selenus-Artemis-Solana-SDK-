package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey

/** Mutable per-bin account summary. No compiled indices or payloads are retained. */
internal class V1PlanningTopology(
    private val payer: Pubkey,
    private val roles: HashMap<Pubkey, Int>,
    private var payerInvoked: Boolean,
    private var instructionBytes: Long,
    var instructionCount: Int,
    private var signerCount: Int
) {
    /** Probe a union without mutating the accepted bin or copying its map. */
    fun measureWith(other: V1PlanningTopology, config: V1TransactionConfig, limits: V1Limits?): TransactionFootprint {
        require(payer == other.payer) { "Cannot combine different fee payers" }
        var accounts = roles.size
        var signers = signerCount
        for ((key, role) in other.roles) {
            val old = roles[key]
            if (old == null) accounts++
            if (role and SIGNER != 0 && (old == null || old and SIGNER == 0)) signers++
        }
        return V1LayoutAnalysis.measureCounts(accounts, signers, instructionCount + other.instructionCount,
            instructionBytes + other.instructionBytes, payerInvoked || other.payerInvoked, config, limits)
    }

    /** Commit the winning union once. Rejected probes never change state. */
    fun append(other: V1PlanningTopology) {
        require(payer == other.payer) { "Cannot combine different fee payers" }
        require(this !== other) { "Cannot append a topology to itself" }
        for ((key, role) in other.roles) {
            val old = roles[key] ?: 0
            if (role and SIGNER != 0 && old and SIGNER == 0) signerCount++
            roles[key] = old or role
        }
        instructionBytes += other.instructionBytes
        instructionCount += other.instructionCount
        payerInvoked = payerInvoked || other.payerInvoked
    }

    companion object {
        private const val SIGNER = 1
    }
}

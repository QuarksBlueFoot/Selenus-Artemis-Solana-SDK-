package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.Instruction

/** An explicit estimate for an instruction identified by program and wire prefix. */
class InstructionResourceProfile(
    val programId: Pubkey,
    val discriminator: ByteArray,
    val estimate: InstructionResourceEstimate
) {
    init {
        require(discriminator.size in 1..64) { "Resource profile discriminator must contain 1 to 64 bytes" }
    }
}

/**
 * Immutable lookup of measured instruction profiles. Build once, then match
 * directly against instruction data without allocating a discriminator slice.
 * Prefix overlaps within a program are rejected rather than guessed. Profiles
 * are application data and must be refreshed when program behavior changes.
 */
class InstructionResourceProfiles(profiles: List<InstructionResourceProfile>) {
    private class Node {
        val children = HashMap<Byte, Node>()
        var estimate: InstructionResourceEstimate? = null
    }

    private val roots = HashMap<Pubkey, Node>()

    init {
        for (profile in profiles) {
            val root = roots.getOrPut(Pubkey(profile.programId.bytes.copyOf())) { Node() }
            var node = root
            for (byte in profile.discriminator) {
                require(node.estimate == null) { "Overlapping instruction resource profiles" }
                node = node.children.getOrPut(byte) { Node() }
            }
            require(node.estimate == null && node.children.isEmpty()) { "Duplicate or overlapping instruction resource profiles" }
            node.estimate = profile.estimate
        }
    }

    /** Null means unknown; [PlanResourcePolicy] decides whether to reserve or reject it. */
    fun estimate(instruction: Instruction): InstructionResourceEstimate? {
        var node = roots[instruction.programId] ?: return null
        for (byte in instruction.data) {
            node = node.children[byte] ?: return null
            node.estimate?.let { return it }
        }
        return null
    }
}

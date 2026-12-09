package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class V1PlanningTopologyTest {
    private fun key(n: Int) = Pubkey(ByteArray(32) { i -> (n shr ((i % 4) * 8)).toByte() })
    private val payer = key(1)
    private val program = key(2)
    private val keys = (3..58).map(::key)
    private val config = V1TransactionConfig.MAX_LIMITS

    private fun scan(instructions: List<Instruction>) = V1LayoutAnalysis.scan(payer, instructions)
    private fun topology(instructions: List<Instruction>) = scan(instructions).planningTopology()

    @Test
    fun repeatedProbeAndCommitMatchFreshScans() {
        val random = Random(932)
        repeat(10_000) {
            var accepted = emptyList<Instruction>()
            val current = topology(accepted)
            repeat(4) {
                val unit = List(random.nextInt(1, 5)) {
                    Instruction(program, List(random.nextInt(0, 12)) {
                        AccountMeta(keys[random.nextInt(keys.size)], random.nextInt(14) == 0, random.nextBoolean())
                    }, ByteArray(random.nextInt(0, 48)))
                }
                val delta = topology(unit)
                val expected = scan(accepted + unit).footprint(config, null)
                assertEquals(expected, current.measureWith(delta, config, null))
                assertEquals(expected, current.measureWith(delta, config, null))
                if (random.nextBoolean()) {
                    current.append(delta)
                    accepted = accepted + unit
                }
                assertEquals(scan(accepted).footprint(config, null), current.measureWith(topology(emptyList()), config, null))
            }
        }
    }

    @Test
    fun rejectedCandidatesCannotPolluteAnAcceptedBin() {
        val base = listOf(Instruction(program, listOf(AccountMeta.readOnly(key(3))), byteArrayOf(1)))
        val oversized = listOf(Instruction(program, listOf(AccountMeta(key(3), true, true)), ByteArray(4096)))
        val acc = topology(base)
        assertFailsWith<IllegalArgumentException> { acc.measureWith(topology(oversized), config, V1Limits.CURRENT) }
        assertEquals(scan(base).footprint(config, V1Limits.CURRENT),
            acc.measureWith(topology(emptyList()), config, V1Limits.CURRENT))
        val promotion = listOf(Instruction(program, listOf(AccountMeta(key(3), true, true)), byteArrayOf(2)))
        assertEquals(2, acc.measureWith(topology(promotion), config, V1Limits.CURRENT).signatures)
        acc.append(topology(promotion))
        assertEquals(scan(base + promotion).footprint(config, V1Limits.CURRENT),
            acc.measureWith(topology(emptyList()), config, V1Limits.CURRENT))
    }
}

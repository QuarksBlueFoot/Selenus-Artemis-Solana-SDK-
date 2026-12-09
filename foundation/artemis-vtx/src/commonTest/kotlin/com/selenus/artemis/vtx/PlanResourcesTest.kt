package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.Instruction
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.random.Random

class PlanResourcesTest {
    private val instruction = Instruction(Pubkey(ByteArray(32) { 2 }), emptyList(), byteArrayOf(1))

    @Test
    fun missingFieldsFailUnlessExplicitlyReserved() {
        val strict = PlanResourcePolicy(maxLoadedAccountBytes = 600) { InstructionResourceEstimate(100) }
        assertFailsWith<MissingInstructionResourceEstimateException> { strict.summarize(listOf(instruction)) }
        val fallback = PlanResourcePolicy(maxLoadedAccountBytes = 600,
            unknownEstimate = InstructionResourceEstimate(70, 80)) { InstructionResourceEstimate(100) }
        assertEquals(ResourceUsage(100, 80), fallback.summarize(listOf(instruction)))
    }

    @Test
    fun resourceReservesApplyExactlyOnceAndExplicitCapsWin() {
        val policy = PlanResourcePolicy(500, 600, InstructionResourceEstimate(50, 100)) {
            InstructionResourceEstimate(100, 150)
        }
        val a = policy.summarize(listOf(instruction))
        val b = a + a
        assertTrue(policy.fits(a, b, TxConfig()))
        assertFalse(policy.fits(b, b, TxConfig()))
        assertFalse(policy.fits(a, b, TxConfig(computeUnitLimit = 349)))
        assertFalse(policy.fits(a, b, TxConfig(loadedAccountsDataSizeLimit = 549)))
    }

    @Test
    fun overflowingCostsCannotBecomeFits() {
        val policy = PlanResourcePolicy(1000, 1000) { InstructionResourceEstimate(Long.MAX_VALUE, Long.MAX_VALUE) }
        val a = policy.summarize(listOf(instruction))
        assertEquals(a, a + a)
        assertFalse(policy.fits(a, a, TxConfig()))
        assertFailsWith<IllegalArgumentException> { PlanResourcePolicy(maxComputeUnits = 0) { null } }
        assertFailsWith<IllegalArgumentException> { InstructionResourceEstimate(-1) }
    }

    @Test
    fun randomizedIncrementalBudgetsMatchDirectSums() {
        val random = Random(20261209)
        repeat(10000) {
            val cap = random.nextLong(1, 1_400_001)
            val loaded = random.nextLong(1, 67_108_865)
            val reserve = random.nextLong(0, cap + 1)
            val loadedReserve = random.nextLong(0, loaded + 1)
            val policy = PlanResourcePolicy(cap, loaded, InstructionResourceEstimate(reserve, loadedReserve)) { null }
            val a = ResourceUsage(random.nextLong(0, 1_400_001), random.nextLong(0, 67_108_865))
            val b = ResourceUsage(random.nextLong(0, 1_400_001), random.nextLong(0, 67_108_865))
            assertEquals(reserve + a.computeUnits + b.computeUnits <= cap &&
                loadedReserve + a.loadedBytes + b.loadedBytes <= loaded, policy.fits(a, b, TxConfig()))
        }
    }
}

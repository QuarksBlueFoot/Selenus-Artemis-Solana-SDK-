package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.Instruction
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

class InstructionResourceProfilesTest {
    private fun key(n: Int) = Pubkey(ByteArray(32) { n.toByte() })
    private fun instruction(program: Int, vararg data: Byte) = Instruction(key(program), emptyList(), data)

    @Test
    fun matchesByProgramAndCompletePrefixWithoutBorrowingRegistrationBytes() {
        val program = key(1)
        val prefix = byteArrayOf(7, -1)
        val measured = InstructionResourceEstimate(123_456, 2048)
        val registry = InstructionResourceProfiles(listOf(
            InstructionResourceProfile(program, prefix, measured),
            InstructionResourceProfile(key(2), prefix, InstructionResourceEstimate(200))
        ))
        program.bytes.fill(0)
        prefix.fill(0)
        assertEquals(measured, registry.estimate(instruction(1, 7, -1, 9, 0)))
        assertEquals(InstructionResourceEstimate(200), registry.estimate(instruction(2, 7, -1)))
        assertNull(registry.estimate(instruction(1, 7)))
        assertNull(registry.estimate(instruction(1, 7, 0)))
        assertNull(registry.estimate(instruction(1)))
        assertNull(registry.estimate(instruction(3, 7, -1)))
    }

    @Test
    fun rejectsAmbiguousPrefixesInEitherOrder() {
        fun profile(vararg data: Byte) = InstructionResourceProfile(key(1), data, InstructionResourceEstimate(1))
        val short = profile(7)
        val long = profile(7, -1)
        for (entries in listOf(listOf(short, long), listOf(long, short), listOf(short, short))) {
            assertFailsWith<IllegalArgumentException> { InstructionResourceProfiles(entries) }
        }
        assertFailsWith<IllegalArgumentException> { profile() }
        assertFailsWith<IllegalArgumentException> {
            InstructionResourceProfile(key(1), ByteArray(65), InstructionResourceEstimate(1))
        }
    }

    @Test
    fun randomizedLookupMatchesLinearReference() {
        val profiles = (1..4).flatMap { program ->
            (1..100).map { tag ->
                InstructionResourceProfile(key(program),
                    if (tag % 2 == 0) byteArrayOf(tag.toByte(), 99) else byteArrayOf(tag.toByte()),
                    InstructionResourceEstimate((program * 100 + tag).toLong(), 1024))
            }
        }
        val registry = InstructionResourceProfiles(profiles)
        val random = Random(20261209)
        repeat(10000) {
            val program = key(random.nextInt(1, 6))
            val data = random.nextBytes(random.nextInt(0, 10))
            if (data.isNotEmpty()) data[0] = random.nextInt(0, 120).toByte()
            if (data.size >= 2 && random.nextBoolean()) data[1] = 99
            val expected = profiles.singleOrNull { profile ->
                profile.programId == program && data.size >= profile.discriminator.size &&
                    profile.discriminator.indices.all { i -> data[i] == profile.discriminator[i] }
            }?.estimate
            assertEquals(expected, registry.estimate(Instruction(program, emptyList(), data)))
        }
    }
}

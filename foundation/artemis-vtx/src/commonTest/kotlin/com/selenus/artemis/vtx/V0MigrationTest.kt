package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.CompiledInstruction
import com.selenus.artemis.tx.MessageHeader
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class V0MigrationTest {
    private fun key(value: Int) = Pubkey(ByteArray(32) { value.toByte() })
    private val lifetime = key(7).toBase58()
    private val first = AddressLookupTableAccount(key(10), listOf(key(11), key(12)))
    private val second = AddressLookupTableAccount(key(20), listOf(key(21), key(22)))
    private val tables = mapOf(first.key to first, second.key to second)
    private val budgetProgram = ComputeBudgetSettings.COMPUTE_BUDGET_PROGRAM_ID

    private fun source(): MessageV0 {
        val budget = ComputeBudgetSettings(computeUnitLimit = 123_456, computeUnitPrice = 1000)
            .toInstructions().map { CompiledInstruction(4, byteArrayOf(), it.data) }
        return MessageV0(
            MessageHeader(2, 1, 2), listOf(key(1), key(2), key(3), key(4), budgetProgram), lifetime,
            budget + CompiledInstruction(3, byteArrayOf(2, 5, 6, 7, 8), byteArrayOf(42, 99)),
            listOf(AddressTableLookup(first.key, byteArrayOf(0), byteArrayOf(1)),
                AddressTableLookup(second.key, byteArrayOf(0), byteArrayOf(1)))
        )
    }

    @Test
    fun preservesUnusedSignerAndRemapsMixedLookupPrivileges() {
        val source = source()
        val migrated = V0Migration.toV1(source, tables, key(8).toBase58())
        assertEquals(listOf(key(1), key(2), key(3), key(11), key(21), key(4), budgetProgram, key(12), key(22)), migrated.accountKeys)
        assertEquals(MessageHeader(2, 1, 4), migrated.header)
        assertEquals(source.staticAccountKeys.take(2), migrated.signerKeys)
        assertEquals(5, migrated.instructions.single().programIdIndex)
        assertContentEquals(byteArrayOf(2, 3, 4, 7, 8), migrated.instructions.single().accountIndexes)
        assertContentEquals(byteArrayOf(42, 99), migrated.instructions.single().data)
        assertEquals(123_456L, migrated.config.computeUnitLimit)
        assertEquals(124L, migrated.config.priorityFeeLamports)
        assertTrue(WireTransaction.unsigned(migrated).missingSigners().size == 2)
        assertEquals(key(8).toBase58(), migrated.recentBlockhash)
    }

    @Test
    fun unresolvedAndDuplicateAddressesAreRejected() {
        assertFailsWith<IllegalArgumentException> { V0Migration.toV1(source(), mapOf(first.key to first), lifetime) }
        val duplicate = AddressLookupTableAccount(second.key, listOf(key(11), key(22)))
        assertFailsWith<IllegalArgumentException> { V0Migration.toV1(source(), tables + (second.key to duplicate), lifetime) }
    }

    @Test
    fun implicitComputeBudgetRequiresExplicitLimitAndDuplicateBudgetFails() {
        val source = source()
        val implicit = source.copy(instructions = listOf(source.instructions.last()))
        assertFailsWith<IllegalArgumentException> { V0Migration.toV1(implicit, tables, lifetime) }
        assertEquals(100_000L, V0Migration.toV1(implicit, tables, lifetime,
            V1TransactionConfig(computeUnitLimit = 100_000)).config.computeUnitLimit)
        val duplicate = source.copy(instructions = listOf(source.instructions.first()) + source.instructions)
        assertFailsWith<IllegalArgumentException> { V0Migration.toV1(duplicate, tables, lifetime) }
    }

    @Test
    fun feeRoundingCannotOverflowAtLongBoundary() {
        assertEquals(9_223_372_036_855L, V1TransactionConfig.priorityFeeFromPrice(Long.MAX_VALUE, 1))
        assertEquals(1L, V1TransactionConfig.priorityFeeFromPrice(1, 1))
        assertEquals(2L, V1TransactionConfig.priorityFeeFromPrice(2_000_000, 1))
    }
}

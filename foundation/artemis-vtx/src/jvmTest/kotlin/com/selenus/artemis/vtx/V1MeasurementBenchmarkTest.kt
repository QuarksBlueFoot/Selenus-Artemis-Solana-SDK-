package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import java.lang.management.ManagementFactory
import kotlin.test.Test
import kotlin.test.assertEquals

/** Opt-in workload. No timing threshold in unit CI. */
class V1MeasurementBenchmarkTest {
    @Test
    fun measureComparedWithMaterialization() {
        if (System.getenv("ARTEMIS_BENCH") != "1") return
        val payer = Pubkey(ByteArray(32) { 1 })
        val program = Pubkey(ByteArray(32) { 2 })
        val keys = (3..42).map { value -> Pubkey(ByteArray(32) { value.toByte() }) }
        val blockhash = Pubkey(ByteArray(32) { 99 }).toBase58()
        val instructions = List(24) { i ->
            Instruction(program, List(8) { j ->
                AccountMeta(keys[(i + j) % keys.size], isSigner = false, isWritable = j % 3 == 0)
            }, ByteArray(24))
        }
        val config = V1TransactionConfig(computeUnitLimit = 200_000, loadedAccountsDataSizeLimit = 900_000)
        val expected = V1MessageCompiler.compile(payer, blockhash, instructions, config).transactionSize
        assertEquals(expected, V1MessageCompiler.measure(payer, instructions, config).serializedBytes)
        val allocation = (ManagementFactory.getThreadMXBean() as? com.sun.management.ThreadMXBean)
            ?.takeIf { it.isThreadAllocatedMemorySupported }
        if (allocation != null && !allocation.isThreadAllocatedMemoryEnabled) {
            allocation.isThreadAllocatedMemoryEnabled = true
        }
        val thread = Thread.currentThread().id
        var sink = 0L
        fun sample(materialize: Boolean, count: Int): Pair<Double, Double?> {
            val beforeBytes = allocation?.getThreadAllocatedBytes(thread)
            val before = System.nanoTime()
            repeat(count) {
                sink += if (materialize) {
                    V1MessageCompiler.compile(payer, blockhash, instructions, config).transactionSize
                } else {
                    V1MessageCompiler.measure(payer, instructions, config).serializedBytes
                }
            }
            val elapsed = System.nanoTime() - before
            val afterBytes = allocation?.getThreadAllocatedBytes(thread)
            return elapsed.toDouble() / count to
                if (beforeBytes != null && afterBytes != null && beforeBytes >= 0 && afterBytes >= beforeBytes) {
                    (afterBytes - beforeBytes).toDouble() / count
                } else null
        }
        repeat(3) {
            sample(true, 10_000)
            sample(false, 10_000)
        }
        val compiled = ArrayList<Pair<Double, Double?>>()
        val measured = ArrayList<Pair<Double, Double?>>()
        repeat(5) { round ->
            if (round % 2 == 0) {
                compiled.add(sample(true, 100_000))
                measured.add(sample(false, 100_000))
            } else {
                measured.add(sample(false, 100_000))
                compiled.add(sample(true, 100_000))
            }
        }
        fun report(label: String, samples: List<Pair<Double, Double?>>) {
            val bytes = samples.mapNotNull { it.second }.sorted()
            println("v1_measurement,$label,ns_per_op=${samples.map { it.first }.sorted()[2]},allocated_bytes_per_op=${bytes.getOrNull(bytes.size / 2) ?: "unavailable"}")
        }
        report("compile", compiled)
        report("measure", measured)
        println("v1_measurement,jvm=${System.getProperty("java.version")},sink=$sink")
        assertEquals(expected.toLong() * 1_060_000L, sink)
    }
}

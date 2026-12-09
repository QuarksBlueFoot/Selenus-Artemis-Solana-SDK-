package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.TimeoutCancellationException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlin.test.assertNull

class PlanSchedulingTest {
    private fun key(value: Int) = Pubkey(ByteArray(32) { value.toByte() })
    private val payer = key(1)
    private fun task(id: Int, vararg accounts: AccountMeta) =
        TransactionPlan.Single(listOf(Instruction(key(90), accounts.toList(), byteArrayOf(id.toByte()))))
    private fun parallel(vararg plans: TransactionPlan) = TransactionPlan.Parallel(plans.toList())
    private fun sequence(vararg plans: TransactionPlan) = TransactionPlan.Sequential(plans.toList())
    private fun List<Instruction>.id() = single().data[0].toInt() and 255
    private fun success(id: Int) = TxResult.Success(id.toString(), attempts = 1)
    private fun failure() = TxResult.SendFailed(IllegalStateException("scripted failure"), attempts = 1)

    @Test
    fun thousandTasksRespectTheGlobalAdmissionBound(): Unit = runBlocking {
        var active = 0
        var peak = 0
        var count = 0
        val plan = TransactionPlan.Parallel(List(1000) { task(it % 250) })
        val result = runScheduledPlan(plan, payer, TxConfig(), emptyList(), PlanExecutionPolicy(5)) { ix, cfg ->
            assertTrue(cfg.awaitConfirmation)
            active++
            peak = maxOf(peak, active)
            delay(1)
            active--
            count++
            success(ix.id())
        }
        assertEquals(5, peak)
        assertEquals(1000, count)
        assertEquals(1000, result.outcomes().size)
        assertEquals(List(1000) { (it % 250).toString() }, result.signatures)
    }

    @Test
    fun forkJoinPreservesDependenciesAndIndependentSiblingProgress(): Unit = runBlocking {
        val started = mutableListOf<Int>()
        val ended = mutableListOf<Int>()
        val plan = sequence(task(1), parallel(sequence(task(2), task(3)), sequence(task(4), task(5))), task(6))
        val result = runScheduledPlan(plan, payer, TxConfig(), emptyList(), PlanExecutionPolicy(4)) { ix, _ ->
            val id = ix.id()
            started.add(id)
            if (id == 2 || id == 4) assertTrue(1 in ended)
            if (id == 5) assertTrue(4 in ended)
            check(id != 3 && id != 6) { "Dependent task was not skipped" }
            delay(2)
            ended.add(id)
            if (id == 2) failure() else success(id)
        }
        assertEquals(setOf(1, 2, 4, 5), started.toSet())
        assertEquals(listOf("1", null, null, "4", "5", null),
            result.outcomes().map { (it as? TxResult.Success)?.signature })
        assertTrue(result.outcomes()[1] is TxResult.SendFailed)
        assertNull(result.outcomes()[2])
        assertNull(result.outcomes()[5])
    }

    @Test
    fun stateAwareAdmissionAllowsSharedReadsButNotWritesOrExplicitPayerUse(): Unit = runBlocking {
        val running = mutableSetOf<Int>()
        val overlaps = mutableSetOf<Set<Int>>()
        val plan = parallel(task(1, AccountMeta.writable(key(2))), task(2, AccountMeta.readOnly(key(2))),
            task(3, AccountMeta.readOnly(key(3))), task(4, AccountMeta.readOnly(key(3))),
            task(5, AccountMeta.readOnly(payer)))
        runScheduledPlan(plan, payer, TxConfig(), emptyList(),
            PlanExecutionPolicy(4, PlanAccountPolicy.STATE_AWARE)) { ix, _ ->
            val id = ix.id()
            assertTrue(!(id == 1 && 2 in running) && !(id == 2 && 1 in running))
            assertTrue(!(id == 5 && running.isNotEmpty()) && !(id != 5 && 5 in running))
            running.forEach { overlaps.add(setOf(it, id)) }
            running.add(id)
            delay(5)
            running.remove(id)
            success(id)
        }
        assertTrue(setOf(3, 4) in overlaps)
        assertTrue(overlaps.none { it == setOf(1, 2) || 5 in it })
    }

    @Test
    fun sharedNonceIsSerialAndStopsAfterFailure(): Unit = runBlocking {
        var active = 0
        var count = 0
        val result = runScheduledPlan(parallel(task(1), task(2), task(3)), payer,
            TxConfig(durableNonce = key(10)), emptyList(), PlanExecutionPolicy(8)) { ix, _ ->
            count++
            active++
            assertEquals(1, active)
            delay(2)
            active--
            if (ix.id() == 2) failure() else success(ix.id())
        }
        assertEquals(2, count)
        assertNull(result.outcomes().last())
    }

    @Test
    fun allAccountsPolicyIncludesImplicitFeeWrites(): Unit = runBlocking {
        var active = 0
        val result = runScheduledPlan(parallel(task(1), task(2), task(3)), payer, TxConfig(), emptyList(),
            PlanExecutionPolicy(8, PlanAccountPolicy.ALL_ACCOUNTS)) { ix, _ ->
            active++
            assertEquals(1, active)
            delay(1)
            active--
            success(ix.id())
        }
        assertEquals(listOf("1", "2", "3"), result.signatures)
    }

    @Test
    fun independentChildCancellationStopsAdmissionAndCleansUpSiblings(): Unit = runBlocking {
        repeat(20) { round ->
            val siblingStarted = CompletableDeferred<Unit>()
            var siblingCleaned = false
            val cause = assertFailsWith<CancellationException> {
                withTimeout(2000) {
                    runScheduledPlan(parallel(task(1), task(2), task(3)), payer, TxConfig(), emptyList(),
                        PlanExecutionPolicy(2)) { instructions, _ ->
                        when (instructions.id()) {
                            1 -> {
                                siblingStarted.await()
                                if (round % 2 == 0) throw CancellationException("wallet approval cancelled")
                                currentCoroutineContext().cancel(CancellationException("wallet approval cancelled"))
                                success(1)
                            }
                            2 -> {
                                try {
                                    siblingStarted.complete(Unit)
                                    awaitCancellation()
                                } finally {
                                    siblingCleaned = true
                                }
                            }
                            else -> error("A new task must not be admitted after cancellation")
                        }
                    }
                }
            }
            assertTrue(cause !is TimeoutCancellationException, "Cancellation must propagate before the outer deadline")
            assertTrue(siblingCleaned, "The plan must await structured sibling cleanup")
        }
    }

    @Test
    fun emptyBarriersAndCancellation(): Unit = runBlocking {
        val result = runScheduledPlan(sequence(parallel(), sequence(), task(1)), payer,
            TxConfig(), emptyList(), PlanExecutionPolicy()) { ix, _ -> success(ix.id()) }
        assertEquals(listOf("1"), result.signatures)
        assertFailsWith<TimeoutCancellationException> {
            withTimeout(20) {
                runScheduledPlan(parallel(task(1), task(2), task(3)), payer, TxConfig(), emptyList(),
                    PlanExecutionPolicy(2)) { ix, _ -> delay(1000); success(ix.id()) }
            }
        }
    }
}

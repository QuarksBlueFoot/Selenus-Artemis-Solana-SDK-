package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.SolanaPrograms
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** How explicit parallel branches compete for admission. */
enum class PlanAccountPolicy {
    /** Bound concurrency without adding account-based ordering. */
    BOUNDED,
    /** Avoid declared read/write conflicts, except between fee-only payer uses. */
    STATE_AWARE,
    /** Include all fee-payer writes; a shared payer serializes the plan. */
    ALL_ACCOUNTS
}

/** Per-execution admission policy. A shared durable nonce always forces serial admission. */
data class PlanExecutionPolicy(
    val maxInFlight: Int = 8,
    val accountPolicy: PlanAccountPolicy = PlanAccountPolicy.BOUNDED,
    val serializeExternalSigning: Boolean = true
) {
    init {
        require(maxInFlight in 1..256) { "maxInFlight must be between 1 and 256" }
    }
}

private enum class Access { READ, FEE_ONLY, WRITE }

/** Conservative instruction-level access set, not the validator's exact lock set. */
private fun accessFor(
    instructions: List<Instruction>,
    payer: Pubkey,
    tables: List<AddressLookupTableAccount>,
    policy: PlanAccountPolicy
): Map<Pubkey, Access> {
    val access = LinkedHashMap<Pubkey, Access>()
    fun add(key: Pubkey, mode: Access) {
        val previous = access[key]
        if (previous == null || mode.ordinal > previous.ordinal) {
            access[Pubkey(key.bytes.copyOf())] = mode
        }
    }
    add(payer, if (policy == PlanAccountPolicy.ALL_ACCOUNTS) Access.WRITE else Access.FEE_ONLY)
    // Conservatively include candidate lookup tables and synthesized budget program.
    for (table in tables) add(table.key, Access.READ)
    add(SolanaPrograms.COMPUTE_BUDGET_PROGRAM, Access.READ)
    for (ix in instructions) {
        add(ix.programId, if (ix.programId == payer) Access.WRITE else Access.READ)
        for (meta in ix.accounts) {
            add(meta.pubkey, if (meta.isWritable || meta.pubkey == payer) Access.WRITE else Access.READ)
        }
    }
    return access
}

/** Only the dispatcher mutates these counters; admission is O(declared accounts). */
private class AccountAdmission {
    private class Counts(var readers: Int = 0, var fees: Int = 0, var writers: Int = 0)
    private val active = HashMap<Pubkey, Counts>()

    fun allows(access: Map<Pubkey, Access>): Boolean = access.all { (key, mode) ->
        val count = active[key] ?: return@all true
        when (mode) {
            Access.READ -> count.writers == 0 && count.fees == 0
            Access.FEE_ONLY -> count.writers == 0 && count.readers == 0
            Access.WRITE -> count.writers == 0 && count.readers == 0 && count.fees == 0
        }
    }

    fun change(access: Map<Pubkey, Access>, delta: Int) {
        for ((key, mode) in access) {
            val count = active.getOrPut(key) { Counts() }
            when (mode) {
                Access.READ -> count.readers += delta
                Access.FEE_ONLY -> count.fees += delta
                Access.WRITE -> count.writers += delta
            }
            if (count.readers == 0 && count.fees == 0 && count.writers == 0) active.remove(key)
        }
    }
}

/**
 * Linear-size dependency graph. Fork/join barriers preserve the semantics of
 * nested parallel and sequential nodes without all-pairs prerequisite edges.
 * A failed prerequisite skips its descendants; independent siblings survive.
 */
private class DependencyGraph(plan: TransactionPlan) {
    private class Node(val task: Int = -1) {
        val successors = ArrayList<Int>()
        var pending = 0
        var failed = false
    }
    private data class Span(val entry: Int, val exit: Int)
    private val nodes = ArrayList<Node>()
    val tasks = ArrayList<List<Instruction>>()
    private val taskNodes = ArrayList<Int>()
    private val ready = ArrayDeque<Int>()
    var finished = 0
        private set

    init { activate(compile(plan).entry) }

    private fun node(task: Int = -1): Int = nodes.size.also { nodes.add(Node(task)) }

    private fun edge(from: Int, to: Int) {
        nodes[from].successors.add(to)
        nodes[to].pending++
    }

    private fun compile(plan: TransactionPlan): Span = when (plan) {
        is TransactionPlan.Single -> {
            val task = tasks.size
            tasks.add(plan.instructions)
            val id = node(task)
            taskNodes.add(id)
            Span(id, id)
        }
        is TransactionPlan.Sequential -> {
            val entry = node()
            var exit = entry
            for (child in plan.plans) {
                val span = compile(child)
                edge(exit, span.entry)
                exit = span.exit
            }
            Span(entry, exit)
        }
        is TransactionPlan.Parallel -> {
            val entry = node()
            val exit = node()
            if (plan.plans.isEmpty()) edge(entry, exit)
            for (child in plan.plans) {
                val span = compile(child)
                edge(entry, span.entry)
                edge(span.exit, exit)
            }
            Span(entry, exit)
        }
    }

    private fun activate(id: Int) {
        val queue = ArrayDeque<Int>()
        queue.add(id)
        while (queue.isNotEmpty()) {
            val current = nodes[queue.removeFirst()]
            if (current.task >= 0 && !current.failed) {
                ready.add(current.task)
                continue
            }
            if (current.task >= 0) finished++
            for (next in current.successors) {
                val target = nodes[next]
                target.failed = target.failed || current.failed
                if (--target.pending == 0) queue.add(next)
            }
        }
    }

    fun takeReady(lookahead: Int, allows: (Int) -> Boolean): Int? {
        repeat(minOf(lookahead, ready.size)) {
            val task = ready.removeFirst()
            if (allows(task)) return task
            ready.add(task)
        }
        return null
    }

    fun complete(task: Int, success: Boolean) {
        finished++
        val current = nodes[taskNodes[task]]
        for (next in current.successors) {
            val target = nodes[next]
            target.failed = target.failed || !success
            if (--target.pending == 0) activate(next)
        }
    }
}

private data class CompletedTask(val index: Int, val result: TxResult)

/** A single dispatcher, bounded live children, and stable plan-order outcomes. */
internal suspend fun runScheduledPlan(
    plan: TransactionPlan,
    feePayer: Pubkey,
    config: TxConfig,
    lookupTables: List<AddressLookupTableAccount>,
    policy: PlanExecutionPolicy,
    send: suspend (List<Instruction>, TxConfig) -> TxResult
): TransactionPlanResult = coroutineScope {
    val graph = DependencyGraph(plan)
    val outcomes = arrayOfNulls<TxResult>(graph.tasks.size)
    val confirmed = config.copy(awaitConfirmation = true)
    val limit = if (config.durableNonce != null || policy.accountPolicy == PlanAccountPolicy.ALL_ACCOUNTS) 1
        else minOf(policy.maxInFlight, maxOf(1, graph.tasks.size))
    val lookahead = maxOf(32, limit * 4)
    val admission = AccountAdmission()
    val accesses = if (policy.accountPolicy == PlanAccountPolicy.STATE_AWARE && limit > 1) {
        graph.tasks.map { accessFor(it, feePayer, lookupTables, policy.accountPolicy) }
    } else null
    val completions = Channel<CompletedTask>(limit)
    var inFlight = 0
    var nonceBlocked = false

    while (graph.finished < graph.tasks.size) {
        while (inFlight < limit) {
            currentCoroutineContext().ensureActive()
            val task = graph.takeReady(lookahead) { index ->
                nonceBlocked || accesses == null || admission.allows(accesses[index])
            } ?: break
            if (nonceBlocked) {
                graph.complete(task, false)
                continue
            }
            accesses?.let { admission.change(it[task], 1) }
            inFlight++
            launch {
                try {
                    val result = send(graph.tasks[task], confirmed)
                    currentCoroutineContext().ensureActive()
                    completions.send(CompletedTask(task, result))
                } catch (cancelled: CancellationException) {
                    // Child cancellation alone does not cancel coroutineScope.
                    // Without a completion the dispatcher would wait forever.
                    // Propagate cancellation, not a fabricated send outcome.
                    this@coroutineScope.cancel(cancelled)
                    throw cancelled
                }
            }
        }
        if (graph.finished == graph.tasks.size) break
        check(inFlight > 0) { "Transaction plan has no runnable task" }
        val completion = completions.receive()
        inFlight--
        accesses?.let { admission.change(it[completion.index], -1) }
        outcomes[completion.index] = completion.result
        if (config.durableNonce != null && !completion.result.isSuccess) nonceBlocked = true
        graph.complete(completion.index, completion.result.isSuccess)
    }
    completions.close()

    var index = 0
    fun restore(node: TransactionPlan): TransactionPlanResult = when (node) {
        is TransactionPlan.Single -> TransactionPlanResult.Single(node.instructions, outcomes[index++])
        is TransactionPlan.Sequential -> TransactionPlanResult.Sequential(node.plans.map(::restore))
        is TransactionPlan.Parallel -> TransactionPlanResult.Parallel(node.plans.map(::restore))
    }
    restore(plan)
}

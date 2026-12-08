package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.TransactionVersion

/**
 * Splits an [InstructionPlan] into the fewest transactions that fit.
 *
 * Every candidate is sized by compiling it with the same code [TxEngine]
 * uses to send it, with the same compute budget, durable nonce and lookup
 * tables, so a planned transaction fits when it is built for real. The
 * limits are those of [TxConfig.version]: 1232 bytes for v0, 4096 bytes
 * and 64 accounts for v1, and either for [TxVersion.AUTO].
 *
 * Packing is greedy and keeps order: an instruction joins the open
 * transaction when it fits there and starts the next one when it does
 * not. Atomic groups are never split. Parallel branches small enough to
 * share a transaction are packed together, first fit.
 *
 * Planning sees bytes and accounts, not compute: what an instruction costs
 * is only known once it runs. The engine simulates every transaction before
 * sending it, so one that would exceed its compute limit stops the plan as a
 * simulation failure instead of landing and failing. For compute-heavy
 * packed writes, lower [maxTransactionSize] to get smaller transactions.
 *
 * Get one from [TxEngine.planner].
 */
class TransactionPlanner internal constructor(
  private val engine: TxEngine,
  private val feePayer: Pubkey,
  private val config: TxConfig,
  private val lookupTables: List<AddressLookupTableAccount>,
  /**
   * Most accounts one transaction may reference, lookup table entries
   * included. 64 is the account lock limit every cluster enforces today.
   */
  private val maxAccounts: Int = DEFAULT_MAX_ACCOUNTS,
  /** Byte limit per transaction, below the format's own limit. Null for the format limit. */
  private val maxTransactionSize: Int? = null
) {

  /** Plan [plan] into transactions. */
  fun plan(plan: InstructionPlan): TransactionPlan {
    config.requireSupportedVersion()
    val out = when (plan) {
      is InstructionPlan.Parallel -> planParallel(plan)
      else -> planSequence(listOf(plan))
    }
    return simplify(out) ?: throw IllegalArgumentException("The plan holds no instructions")
  }

  /** Plan a flat list of instructions to run in order. */
  fun plan(instructions: List<Instruction>): TransactionPlan = plan(InstructionPlan.sequence(instructions))

  /** Whether [instructions] fit in one transaction as the engine would build it. */
  fun fits(instructions: List<Instruction>): Boolean = measure(instructions) != null

  /**
   * Serialized size of [instructions] as one transaction, or null when they
   * do not fit. The format is the one the engine would pick.
   */
  fun measure(instructions: List<Instruction>): Int? {
    if (instructions.isEmpty()) return 0
    val ctx = TxContext(
      instructions = instructions,
      signers = emptyList(),
      feePayer = feePayer,
      config = config,
      lookupTables = lookupTables,
      blockhash = PLACEHOLDER_BLOCKHASH
    )
    val tx = try {
      TxPipeline(engine).compile(ctx, provisional = false)
      ctx.requireTransaction()
    } catch (_: IllegalArgumentException) {
      return null
    } catch (_: IllegalStateException) {
      return null
    }
    if (!tx.fitsSizeLimit) return null
    if (maxTransactionSize != null && tx.serializedSize > maxTransactionSize) return null
    if (accountCount(tx) > maxAccounts) return null
    return tx.serializedSize
  }

  // ── Sequential ──────────────────────────────────────────────────────────

  /** Packs [plans] in order into transactions sent one after another. */
  private fun planSequence(plans: List<InstructionPlan>): TransactionPlan {
    val steps = ArrayList<TransactionPlan>()
    var open = ArrayList<Instruction>()

    fun close() {
      if (open.isNotEmpty()) steps.add(TransactionPlan.Single(open))
      open = ArrayList()
    }

    fun addUnit(unit: List<Instruction>, what: () -> String) {
      if (fits(open + unit)) {
        open.addAll(unit)
        return
      }
      close()
      if (!fits(unit)) throw tooLarge(what())
      open.addAll(unit)
    }

    fun visit(plan: InstructionPlan) {
      when (plan) {
        is InstructionPlan.Single -> addUnit(listOf(plan.instruction)) { "An instruction" }
        is InstructionPlan.Sequential ->
          if (plan.divisible) {
            plan.plans.forEach(::visit)
          } else {
            addUnit(flatten(plan)) { "An atomic group of ${plan.size} instructions" }
          }
        is InstructionPlan.Parallel -> {
          // Joins the open transaction whole when it fits; otherwise it is
          // planned on its own and everything after it waits for all of it.
          val all = flatten(plan)
          if (fits(open + all)) {
            open.addAll(all)
          } else {
            close()
            steps.add(planParallel(plan))
          }
        }
        is InstructionPlan.Packed -> {
          var offset = 0
          while (offset < plan.totalLength) {
            val length = largestChunk(open, plan, offset)
            if (length == 0) {
              if (open.isEmpty()) throw tooLarge("The smallest piece of a packed plan")
              close()
              continue
            }
            open.add(plan.build(offset, length))
            offset += length
          }
        }
      }
    }

    plans.forEach(::visit)
    close()
    return TransactionPlan.Sequential(steps)
  }

  /** Longest piece of [plan] from [offset] that still fits after [open]. */
  private fun largestChunk(open: List<Instruction>, plan: InstructionPlan.Packed, offset: Int): Int {
    val remaining = plan.totalLength - offset
    if (fits(open + plan.build(offset, remaining))) return remaining
    var low = 0
    var high = remaining
    while (low + 1 < high) {
      val mid = (low + high) / 2
      if (fits(open + plan.build(offset, mid))) low = mid else high = mid
    }
    return low
  }

  // ── Parallel ────────────────────────────────────────────────────────────

  /**
   * Branches that fit in one transaction are packed together first fit;
   * the rest are planned as sequences of their own. All of them may be
   * sent at the same time.
   */
  private fun planParallel(plan: InstructionPlan.Parallel): TransactionPlan {
    val bins = ArrayList<MutableList<Instruction>>()
    val branches = ArrayList<TransactionPlan>()

    for (branch in plan.plans) {
      if (branch is InstructionPlan.Parallel) {
        // Nested parallel plans are the same as one flat parallel plan.
        when (val nested = planParallel(branch)) {
          is TransactionPlan.Parallel -> branches.addAll(nested.plans)
          else -> branches.add(nested)
        }
        continue
      }
      val unit = if (branch is InstructionPlan.Packed) null else flatten(branch)
      if (unit != null && fits(unit)) {
        val bin = bins.firstOrNull { fits(it + unit) }
        if (bin != null) bin.addAll(unit) else bins.add(unit.toMutableList())
      } else {
        branches.add(planSequence(listOf(branch)))
      }
    }
    return TransactionPlan.Parallel(bins.map { TransactionPlan.Single(it) } + branches)
  }

  // ── Helpers ─────────────────────────────────────────────────────────────

  private fun flatten(plan: InstructionPlan): List<Instruction> = when (plan) {
    is InstructionPlan.Single -> listOf(plan.instruction)
    is InstructionPlan.Sequential -> plan.plans.flatMap(::flatten)
    is InstructionPlan.Parallel -> plan.plans.flatMap(::flatten)
    is InstructionPlan.Packed -> throw IllegalArgumentException(
      "A packed plan cannot be part of an atomic group; its size is only known when it is split"
    )
  }

  private fun accountCount(tx: WireTransaction): Int =
    tx.staticAccountKeys.size + tx.addressTableLookups.sumOf { it.writableIndexes.size + it.readonlyIndexes.size }

  private fun tooLarge(what: String): IllegalArgumentException {
    val limits = when (config.version) {
      TxVersion.LEGACY -> "${TransactionVersion.LEGACY.maxTransactionSize} bytes (legacy)"
      TxVersion.V0 -> "${TransactionVersion.V0.maxTransactionSize} bytes (v0). TxVersion.V1 allows ${TransactionVersion.V1.maxTransactionSize}"
      TxVersion.V1 -> "${TransactionVersion.V1.maxTransactionSize} bytes and ${V1Limits.CURRENT.maxAccounts} accounts (v1)"
      TxVersion.AUTO -> config.allowedTransactionVersions.joinToString { "${it.maxTransactionSize} bytes (${it.rpcValue})" }
    }
    return TransactionTooLargeException("$what does not fit in a single transaction: the limit is $limits")
  }

  /** Drops empty nodes and collapses nodes with one child. */
  private fun simplify(plan: TransactionPlan): TransactionPlan? = when (plan) {
    is TransactionPlan.Single -> plan.takeIf { it.instructions.isNotEmpty() }
    is TransactionPlan.Sequential -> collapse(plan.plans.mapNotNull(::simplify).flatMap {
      if (it is TransactionPlan.Sequential) it.plans else listOf(it)
    }) { TransactionPlan.Sequential(it) }
    is TransactionPlan.Parallel -> collapse(plan.plans.mapNotNull(::simplify).flatMap {
      if (it is TransactionPlan.Parallel) it.plans else listOf(it)
    }) { TransactionPlan.Parallel(it) }
  }

  private inline fun collapse(children: List<TransactionPlan>, wrap: (List<TransactionPlan>) -> TransactionPlan): TransactionPlan? =
    when (children.size) {
      0 -> null
      1 -> children.single()
      else -> wrap(children)
    }

  companion object {
    const val DEFAULT_MAX_ACCOUNTS: Int = 64

    /** Sizing does not depend on the blockhash value, only on its 32 bytes. */
    private val PLACEHOLDER_BLOCKHASH = Pubkey(ByteArray(32) { 1 }).toBase58()
  }
}

package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.TransactionVersion

/**
 * Packs an [InstructionPlan] into transactions that fit the active constraints.
 *
 * Candidates use the execution compiler's structural footprint without
 * serializing intermediate messages. Ordinary V1 candidates reuse per-bin
 * account summaries; nonce and inline budget cases retain full measurement. The same configured protocol limits,
 * compute budget, nonce and lookup tables apply to planning and execution.
 *
 * Packing is greedy and keeps order: an instruction joins the open
 * transaction when it fits there and starts the next one when it does
 * not. Atomic groups are never split. Parallel branches small enough to
 * share a transaction are packed by marginal wire cost, favoring reuse of
 * account and signer slots. The packing is heuristic, not globally optimal.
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
  fun measure(instructions: List<Instruction>): Int? =
    if (instructions.isEmpty()) 0 else footprint(instructions)?.serializedBytes

  /** Exact wire size and account, signature and instruction counts without a serialized message. */
  fun footprint(instructions: List<Instruction>): TransactionFootprint? {
    if (instructions.isEmpty()) return null
    val ctx = TxContext(
      instructions = instructions,
      signers = emptyList(),
      feePayer = feePayer,
      config = config,
      lookupTables = lookupTables,
      blockhash = PLACEHOLDER_BLOCKHASH
    )
    val footprint = try {
      TxPipeline(engine).measure(ctx)
    } catch (_: IllegalArgumentException) {
      return null
    } catch (_: IllegalStateException) {
      return null
    }
    if (maxTransactionSize != null && footprint.serializedBytes > maxTransactionSize) return null
    return footprint
  }

  // Summaries live only for one planning operation. No identity cache of
  // mutable instruction buffers survives a call to plan.
  private val incrementalV1: Boolean =
    config.durableNonce == null && TransactionVersion.V1 in config.allowedTransactionVersions &&
      (config.version == TxVersion.V1 || (config.version == TxVersion.AUTO && config.preferV1))

  private fun summarize(instructions: List<Instruction>): V1PlanningTopology? {
    if (!incrementalV1 || instructions.any { it.programId == ComputeBudgetSettings.COMPUTE_BUDGET_PROGRAM_ID }) return null
    return try {
      V1LayoutAnalysis.scan(feePayer, instructions).planningTopology()
    } catch (_: IllegalArgumentException) {
      null
    }
  }

  private fun appendTopology(base: V1PlanningTopology?, unit: V1PlanningTopology?): V1PlanningTopology? {
    if (base == null || unit == null) return null
    base.append(unit)
    return base
  }

  private fun measureTogether(
    open: List<Instruction>, openTopology: V1PlanningTopology?,
    unit: List<Instruction>, unitTopology: V1PlanningTopology?
  ): TransactionFootprint? {
    if (open.isEmpty() && unit.isEmpty()) return null
    if (openTopology != null && unitTopology != null) {
      val measured = try {
        val header = V1MessageCompiler.resolveConfig(
          openTopology.instructionCount + unitTopology.instructionCount,
          V1TransactionConfig(
            priorityFeeLamports = config.priorityFeeLamports,
            computeUnitLimit = config.computeUnitLimit?.toLong(),
            loadedAccountsDataSizeLimit = config.loadedAccountsDataSizeLimit?.toLong()
          ),
          config.computeUnitPrice
        )
        openTopology.measureWith(unitTopology, header, config.v1Limits)
      } catch (_: IllegalArgumentException) {
        null
      }
      if (measured != null) {
        return measured.takeIf { maxTransactionSize == null || it.serializedBytes <= maxTransactionSize }
      }
      // AUTO may still choose a different permitted format (e.g. a V0
      // candidate with lookup tables). Do not change that selection policy.
      if (config.version == TxVersion.V1) return null
    }
    return footprint(if (open.isEmpty()) unit else open + unit)
  }

  // ── Sequential ──────────────────────────────────────────────────────────

  /** Packs [plans] in order into transactions sent one after another. */
  private fun planSequence(plans: List<InstructionPlan>): TransactionPlan {
    val steps = ArrayList<TransactionPlan>()
    var open = ArrayList<Instruction>()
    var openTopology = summarize(emptyList())

    fun close() {
      if (open.isNotEmpty()) steps.add(TransactionPlan.Single(open))
      open = ArrayList()
      openTopology = summarize(emptyList())
    }

    fun append(unit: List<Instruction>, topology: V1PlanningTopology?) {
      open.addAll(unit)
      openTopology = appendTopology(openTopology, topology)
    }

    fun addUnit(unit: List<Instruction>, what: () -> String) {
      if (unit.isEmpty()) return
      val topology = summarize(unit)
      if (measureTogether(open, openTopology, unit, topology) != null) {
        append(unit, topology)
        return
      }
      close()
      if (measureTogether(open, openTopology, unit, topology) == null) throw tooLarge(what())
      append(unit, topology)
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
          val all = flattenOrNull(plan)
          if (all != null && all.isEmpty()) return
          val topology = all?.let(::summarize)
          if (all != null && measureTogether(open, openTopology, all, topology) != null) {
            append(all, topology)
          } else {
            close()
            steps.add(planParallel(plan))
          }
        }
        is InstructionPlan.Packed -> {
          var offset = 0
          while (offset < plan.totalLength) {
            val chunk = largestChunk(open, openTopology, plan, offset)
            if (chunk == null) {
              if (open.isEmpty()) throw tooLarge("The smallest piece of a packed plan")
              close()
              continue
            }
            open.add(chunk.instruction)
            openTopology = appendTopology(openTopology, chunk.topology)
            offset += chunk.length
          }
        }
      }
    }

    plans.forEach(::visit)
    close()
    return TransactionPlan.Sequential(steps)
  }

  private data class Chunk(val length: Int, val instruction: Instruction, val topology: V1PlanningTopology?)

  /**
   * Exponential probing finds a failing upper bound without first building
   * the entire remaining payload. Binary refinement retains the winning
   * instruction rather than constructing it again. Requires monotonic fit
   * as specified by Packed's builder contract.
   */
  private fun largestChunk(open: List<Instruction>, openTopology: V1PlanningTopology?, plan: InstructionPlan.Packed, offset: Int): Chunk? {
    fun candidate(length: Int): Chunk? {
      val instruction = plan.build(offset, length)
      val unit = listOf(instruction)
      val topology = summarize(unit)
      return if (measureTogether(open, openTopology, unit, topology) != null)
        Chunk(length, instruction, topology) else null
    }
    val remaining = plan.totalLength - offset
    var best: Chunk? = null
    var probe = 1
    var high: Int
    while (true) {
      val next = candidate(probe)
      if (next == null) {
        high = probe
        break
      }
      best = next
      if (probe == remaining) return best
      probe = minOf(remaining.toLong(), probe.toLong() * 2).toInt()
    }
    var low = best?.length ?: 0
    while (high - low > 1) {
      val mid = low + (high - low) / 2
      val next = candidate(mid)
      if (next != null) {
        low = mid
        best = next
      } else {
        high = mid
      }
    }
    return best
  }

  private class Bin(
    val instructions: MutableList<Instruction>,
    var footprint: TransactionFootprint,
    var topology: V1PlanningTopology?
  )

  /**
   * Choose the feasible bin with the smallest additional wire size. Account
   * reuse is reflected in the compiler's exact footprint, including signature
   * slots, lookup tables and transaction configuration. Ties prefer fewer
   * additional accounts, then the earlier bin for deterministic output.
   */
  private fun planParallel(plan: InstructionPlan.Parallel): TransactionPlan {
    val bins = ArrayList<Bin>()
    val branches = ArrayList<TransactionPlan>()
    val emptyTopology = summarize(emptyList())

    fun visit(branch: InstructionPlan) {
      if (branch is InstructionPlan.Parallel) {
        branch.plans.forEach(::visit)
        return
      }
      val unit = flattenOrNull(branch)
      if (unit != null && unit.isEmpty()) return
      val topology = unit?.let(::summarize)
      val own = unit?.let { measureTogether(emptyList(), emptyTopology, it, topology) }
      if (unit == null || own == null) {
        branches.add(planSequence(listOf(branch)))
        return
      }
      var chosen: Bin? = null
      var chosenFootprint: TransactionFootprint? = null
      var bestBytes = Int.MAX_VALUE
      var bestAccounts = Int.MAX_VALUE
      for (bin in bins) {
        val combined = measureTogether(bin.instructions, bin.topology, unit, topology) ?: continue
        val extraBytes = combined.serializedBytes - bin.footprint.serializedBytes
        val extraAccounts = combined.accounts - bin.footprint.accounts
        if (extraBytes < bestBytes || (extraBytes == bestBytes && extraAccounts < bestAccounts)) {
          chosen = bin
          chosenFootprint = combined
          bestBytes = extraBytes
          bestAccounts = extraAccounts
        }
      }
      if (chosen == null) {
        bins.add(Bin(unit.toMutableList(), own, topology))
      } else {
        chosen.instructions.addAll(unit)
        chosen.footprint = checkNotNull(chosenFootprint)
        chosen.topology = appendTopology(chosen.topology, topology)
      }
    }

    plan.plans.forEach(::visit)
    return TransactionPlan.Parallel(bins.map { TransactionPlan.Single(it.instructions.toList()) } + branches)
  }

  private fun flatten(plan: InstructionPlan): List<Instruction> =
    requireNotNull(flattenOrNull(plan)) {
      "A packed plan cannot be part of an atomic group; its size is only known when it is split"
    }

  /** Packed descendants require their own planning pass, including inside parallel branches. */
  private fun flattenOrNull(plan: InstructionPlan): List<Instruction>? {
    val result = ArrayList<Instruction>()
    fun append(node: InstructionPlan): Boolean = when (node) {
      is InstructionPlan.Single -> { result.add(node.instruction); true }
      is InstructionPlan.Sequential -> node.plans.all(::append)
      is InstructionPlan.Parallel -> node.plans.all(::append)
      is InstructionPlan.Packed -> false
    }
    return if (append(plan)) result else null
  }

  private fun tooLarge(what: String): IllegalArgumentException {
    val limits = when (config.version) {
      TxVersion.LEGACY -> "${TransactionVersion.LEGACY.maxTransactionSize} bytes (legacy)"
      TxVersion.V0 -> "${TransactionVersion.V0.maxTransactionSize} bytes (v0). TxVersion.V1 allows ${config.v1Limits.maxTransactionSize}"
      TxVersion.V1 -> "${config.v1Limits.maxTransactionSize} bytes and ${config.v1Limits.maxAccounts} accounts (v1)"
      TxVersion.AUTO -> config.allowedTransactionVersions.joinToString {
        val size = if (it == TransactionVersion.V1) config.v1Limits.maxTransactionSize else it.maxTransactionSize
        "$size bytes (${it.rpcValue})"
      }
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

package com.selenus.artemis.vtx

import com.selenus.artemis.tx.Instruction

/**
 * What has to run, and in what order, without deciding how it is split
 * into transactions.
 *
 * A plan describes intent: these steps in order, these in any order, these
 * together or not at all, and this much data written in pieces.
 * [TransactionPlanner] packs it into transactions that fit the chosen
 * format, and [TxEngine.execute] runs the result.
 *
 * ```kotlin
 * val plan = InstructionPlan.sequence(
 *     InstructionPlan.atomic(createMint, initializeMint),     // same transaction or none
 *     InstructionPlan.parallel(recipients.map { airdropTo(it) }),
 *     InstructionPlan.single(closeAuthority)
 * )
 * val transactions = engine.planner(payer.publicKey, TxConfig(version = TxVersion.V1)).plan(plan)
 * val result = engine.execute(transactions, payer)
 * ```
 */
sealed class InstructionPlan {

  /** One instruction. */
  data class Single(val instruction: Instruction) : InstructionPlan()

  /**
   * [plans] run in order. When [divisible], they may be spread over several
   * transactions sent one after another. When not, every instruction lands
   * in the same transaction, so they all succeed or none do.
   */
  data class Sequential(val plans: List<InstructionPlan>, val divisible: Boolean = true) : InstructionPlan()

  /** [plans] in any order. Transactions holding them may be sent at the same time. */
  data class Parallel(val plans: List<InstructionPlan>) : InstructionPlan()

  /**
   * [totalLength] units of data written in pieces, in order, as large as
   * each transaction allows. [build] makes the instruction for the piece
   * that starts at `offset` and covers `length` units. The builder must be
   * deterministic, with fit monotonic in length for each offset and open
   * transaction; it may be called for probes that are not selected.
   * Typical use is writing a buffer or account in chunks.
   */
  class Packed(val totalLength: Int, val build: (offset: Int, length: Int) -> Instruction) : InstructionPlan() {
    init {
      require(totalLength > 0) { "totalLength must be positive" }
    }

    override fun toString(): String = "Packed(totalLength=$totalLength)"
  }

  /** Number of instructions, counting a packed plan as one. */
  val size: Int
    get() = when (this) {
      is Single -> 1
      is Sequential -> plans.sumOf { it.size }
      is Parallel -> plans.sumOf { it.size }
      is Packed -> 1
    }

  companion object {
    fun single(instruction: Instruction): InstructionPlan = Single(instruction)

    /** Run in order, over as many transactions as needed. */
    fun sequence(vararg plans: InstructionPlan): InstructionPlan = Sequential(plans.toList())

    /** Run in order, over as many transactions as needed. */
    fun sequence(instructions: List<Instruction>): InstructionPlan = Sequential(instructions.map(::Single))

    /** All in one transaction: they succeed together or not at all. */
    fun atomic(vararg instructions: Instruction): InstructionPlan = Sequential(instructions.map(::Single), divisible = false)

    /** All in one transaction: they succeed together or not at all. */
    fun atomic(instructions: List<Instruction>): InstructionPlan = Sequential(instructions.map(::Single), divisible = false)

    /** In any order. */
    fun parallel(vararg plans: InstructionPlan): InstructionPlan = Parallel(plans.toList())

    /** Each instruction on its own, in any order. */
    fun parallel(instructions: List<Instruction>): InstructionPlan = Parallel(instructions.map(::Single))

    /** Data written in chunks as large as each transaction allows. */
    fun packed(totalLength: Int, build: (offset: Int, length: Int) -> Instruction): InstructionPlan =
      Packed(totalLength, build)
  }
}

/**
 * Transactions to send, and the order they have to be sent in. Made by
 * [TransactionPlanner.plan].
 */
sealed class TransactionPlan {

  /** One transaction holding [instructions]. */
  data class Single(val instructions: List<Instruction>) : TransactionPlan()

  /** Each plan only after the one before it has succeeded. */
  data class Sequential(val plans: List<TransactionPlan>) : TransactionPlan()

  /** Plans that may be sent at the same time. */
  data class Parallel(val plans: List<TransactionPlan>) : TransactionPlan()

  /** Every transaction, in an order that respects the plan. */
  fun transactions(): List<List<Instruction>> = when (this) {
    is Single -> listOf(instructions)
    is Sequential -> plans.flatMap { it.transactions() }
    is Parallel -> plans.flatMap { it.transactions() }
  }

  val transactionCount: Int get() = transactions().size

  /**
   * The largest number of transactions that must wait for one another. On
   * a wallet that approves one request at a time this is the number of
   * rounds; [transactionCount] is the number of signatures.
   */
  val depth: Int
    get() = when (this) {
      is Single -> 1
      is Sequential -> plans.sumOf { it.depth }
      is Parallel -> plans.maxOfOrNull { it.depth } ?: 0
    }
}

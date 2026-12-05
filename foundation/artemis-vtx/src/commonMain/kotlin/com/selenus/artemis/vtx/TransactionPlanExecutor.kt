package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer
import com.selenus.artemis.tx.Instruction
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

/**
 * Outcome of running a [TransactionPlan], shaped like the plan.
 */
sealed class TransactionPlanResult {

  /**
   * One transaction. [result] is null when it was not sent because a
   * transaction it had to wait for did not succeed.
   */
  data class Single(val instructions: List<Instruction>, val result: TxResult?) : TransactionPlanResult()

  data class Sequential(val results: List<TransactionPlanResult>) : TransactionPlanResult()

  data class Parallel(val results: List<TransactionPlanResult>) : TransactionPlanResult()

  /** Every transaction's outcome in plan order; null for one that was not sent. */
  fun outcomes(): List<TxResult?> = when (this) {
    is Single -> listOf(result)
    is Sequential -> results.flatMap { it.outcomes() }
    is Parallel -> results.flatMap { it.outcomes() }
  }

  /** True when every transaction in the plan succeeded. */
  val isSuccess: Boolean get() = outcomes().all { it is TxResult.Success }

  /** Signatures of the transactions that were sent, whether or not they were confirmed. */
  val signatures: List<String> get() = outcomes().mapNotNull { it?.signatureOrNull }

  /** Outcomes that were not a success, and transactions that were not sent. */
  val failures: List<TxResult?> get() = outcomes().filter { it !is TxResult.Success }
}

/**
 * Run [plan] with local signers.
 *
 * A transaction in a sequence is sent only after the one before it is
 * confirmed, so it is built and simulated against the state the earlier one
 * left; confirmation is therefore always awaited. A sequence stops at the
 * first transaction that does not succeed, and the rest are reported as
 * not sent. Parallel branches are sent at the same time.
 */
suspend fun TxEngine.execute(
  plan: TransactionPlan,
  signers: List<Signer>,
  feePayer: Pubkey = signers.first().publicKey,
  config: TxConfig = defaultConfig,
  lookupTables: List<AddressLookupTableAccount> = emptyList()
): TransactionPlanResult = runPlan(plan, config) { instructions, cfg ->
  execute(instructions, signers, feePayer, cfg, lookupTables)
}

/**
 * Run [plan] with an external signer, such as a wallet adapter. Same rules
 * as the local-signer overload. Branches of a parallel plan call
 * [externalSign] concurrently; serialize inside it if the signer needs that.
 */
suspend fun TxEngine.execute(
  plan: TransactionPlan,
  feePayer: Pubkey,
  externalSign: suspend (unsignedTxBytes: ByteArray) -> ByteArray,
  config: TxConfig = defaultConfig,
  lookupTables: List<AddressLookupTableAccount> = emptyList()
): TransactionPlanResult = runPlan(plan, config) { instructions, cfg ->
  execute(instructions, feePayer, externalSign, cfg, lookupTables)
}

private suspend fun runPlan(
  plan: TransactionPlan,
  config: TxConfig,
  send: suspend (List<Instruction>, TxConfig) -> TxResult
): TransactionPlanResult {
  val confirmed = config.copy(awaitConfirmation = true)

  suspend fun run(node: TransactionPlan): TransactionPlanResult = when (node) {
    is TransactionPlan.Single -> TransactionPlanResult.Single(node.instructions, send(node.instructions, confirmed))
    is TransactionPlan.Sequential -> {
      val results = ArrayList<TransactionPlanResult>(node.plans.size)
      var stopped = false
      for (child in node.plans) {
        if (stopped) {
          results.add(skipped(child))
          continue
        }
        val result = run(child)
        results.add(result)
        if (!result.isSuccess) stopped = true
      }
      TransactionPlanResult.Sequential(results)
    }
    is TransactionPlan.Parallel -> coroutineScope {
      TransactionPlanResult.Parallel(node.plans.map { async { run(it) } }.awaitAll())
    }
  }

  return run(plan)
}

private fun skipped(plan: TransactionPlan): TransactionPlanResult = when (plan) {
  is TransactionPlan.Single -> TransactionPlanResult.Single(plan.instructions, null)
  is TransactionPlan.Sequential -> TransactionPlanResult.Sequential(plan.plans.map(::skipped))
  is TransactionPlan.Parallel -> TransactionPlanResult.Parallel(plan.plans.map(::skipped))
}

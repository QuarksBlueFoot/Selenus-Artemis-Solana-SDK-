package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer
import com.selenus.artemis.tx.Instruction
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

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
 * not sent. Parallel branches are admitted by a bounded dispatcher.
 * A cancelled child cancels the entire execution, including in-flight siblings.
 * Cancellation does not establish whether a transaction already reached the
 * network; reconcile known transaction IDs before resuming.
 * Keep plan instructions, account keys, and configuration stable while executing.
 */
suspend fun TxEngine.execute(
  plan: TransactionPlan,
  signers: List<Signer>,
  feePayer: Pubkey = signers.first().publicKey,
  config: TxConfig = defaultConfig,
  lookupTables: List<AddressLookupTableAccount> = emptyList(),
  policy: PlanExecutionPolicy = PlanExecutionPolicy()
): TransactionPlanResult = runScheduledPlan(plan, feePayer, config, lookupTables, policy) { instructions, cfg ->
  execute(instructions, signers, feePayer, cfg, lookupTables)
}

/**
 * Run [plan] with an external signer, such as a wallet adapter. By default
 * only one approval callback runs at a time while independent RPC stages
 * may overlap. Set serializeExternalSigning to false for concurrent signers.
 */
suspend fun TxEngine.execute(
  plan: TransactionPlan,
  feePayer: Pubkey,
  externalSign: suspend (unsignedTxBytes: ByteArray) -> ByteArray,
  config: TxConfig = defaultConfig,
  lookupTables: List<AddressLookupTableAccount> = emptyList(),
  policy: PlanExecutionPolicy = PlanExecutionPolicy()
): TransactionPlanResult {
  val approval = Mutex()
  val sign: suspend (ByteArray) -> ByteArray = { bytes ->
    if (policy.serializeExternalSigning) approval.withLock { externalSign(bytes) }
    else externalSign(bytes)
  }
  return runScheduledPlan(plan, feePayer, config, lookupTables, policy) { instructions, cfg ->
    execute(instructions, feePayer, sign, cfg, lookupTables)
  }
}

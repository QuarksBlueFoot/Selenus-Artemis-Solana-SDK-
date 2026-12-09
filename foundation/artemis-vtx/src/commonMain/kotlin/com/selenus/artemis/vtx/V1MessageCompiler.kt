package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer
import com.selenus.artemis.tx.CompiledInstruction
import com.selenus.artemis.tx.Instruction

/**
 * Compiles instructions into a v1 message.
 *
 * Input is the same `Instruction` list used for legacy and v0, so moving a
 * call site to v1 does not mean rebuilding its instructions:
 *
 * ```kotlin
 * val message = V1MessageCompiler.compile(
 *     feePayer = wallet.publicKey,
 *     recentBlockhash = blockhash,
 *     instructions = instructions
 * )
 * val tx = TransactionV1(message).sign(wallet)
 * ```
 *
 * Two things are handled that the v1 format would otherwise leave to the caller:
 *
 * - ComputeBudget instructions in the list are moved into the header.
 *   v1 ignores them for configuration but still executes and charges for
 *   them, so leaving them in place wastes compute units and silently drops
 *   the limits the caller asked for.
 * - The compute unit and loaded-accounts limits are filled in when nothing
 *   sets them. v1 defaults both to zero, which fails every transaction
 *   that runs a program.
 */
object V1MessageCompiler {

  /**
   * @param feePayer Account that pays fees. Always the first address and first signer.
   * @param recentBlockhash Recent blockhash, or the stored nonce of a durable-nonce account.
   * @param instructions Instructions to run, optionally including ComputeBudget instructions.
   * @param config Header settings. A field set here overrides the matching ComputeBudget instruction.
   * @param computeUnitPrice Priority bid in micro-lamports per compute unit. Converted to a
   *   total fee using the final compute unit limit. Ignored when `config.priorityFeeLamports` is set.
   * @param liftComputeBudget Move ComputeBudget instructions into the header. Turn off only to
   *   reproduce a message byte for byte that kept them inline.
   * @param fillDefaultLimits Fill a missing compute unit or loaded-accounts limit with the
   *   legacy-equivalent default instead of leaving it at the v1 default of zero.
   * @param limits Protocol limits to validate against. Pass null to skip validation.
   */
  fun compile(
    feePayer: Pubkey,
    recentBlockhash: String,
    instructions: List<Instruction>,
    config: V1TransactionConfig = V1TransactionConfig.NONE,
    computeUnitPrice: Long? = null,
    liftComputeBudget: Boolean = true,
    fillDefaultLimits: Boolean = true,
    limits: V1Limits? = V1Limits.CURRENT
  ): MessageV1 {
    val prepared = prepare(instructions, config, computeUnitPrice, liftComputeBudget, fillDefaultLimits)
    val analysis = V1LayoutAnalysis.scan(feePayer, prepared.instructions)
    analysis.footprint(prepared.config, limits)
    val layout = analysis.order()
    val compiled = prepared.instructions.map { ix ->
      CompiledInstruction(
        programIdIndex = layout.indexOf(ix.programId),
        accountIndexes = ByteArray(ix.accounts.size) { i -> layout.indexOf(ix.accounts[i].pubkey).toByte() },
        data = ix.data
      )
    }
    return MessageV1(layout.header, prepared.config, recentBlockhash, layout.keys, compiled)
  }

  /**
   * Measure the exact signed wire footprint without sorting accounts,
   * constructing compiled instructions, or materializing the message.
   * This uses the same config resolution and structural validation as compile.
   */
  fun measure(
    feePayer: Pubkey,
    instructions: List<Instruction>,
    config: V1TransactionConfig = V1TransactionConfig.NONE,
    computeUnitPrice: Long? = null,
    liftComputeBudget: Boolean = true,
    fillDefaultLimits: Boolean = true,
    limits: V1Limits? = V1Limits.CURRENT
  ): TransactionFootprint {
    val prepared = prepare(instructions, config, computeUnitPrice, liftComputeBudget, fillDefaultLimits)
    return V1LayoutAnalysis.scan(feePayer, prepared.instructions).footprint(prepared.config, limits)
  }

  private class Prepared(val instructions: List<Instruction>, val config: V1TransactionConfig)

  private fun prepare(
    instructions: List<Instruction>,
    config: V1TransactionConfig,
    computeUnitPrice: Long?,
    liftComputeBudget: Boolean,
    fillDefaultLimits: Boolean
  ): Prepared {
    val extraction = if (liftComputeBudget) {
      ComputeBudgetSettings.extract(instructions)
    } else {
      ComputeBudgetSettings.Extraction(ComputeBudgetSettings(), instructions)
    }
    val body = extraction.instructions
    return Prepared(body, resolveConfig(body.size, config, computeUnitPrice, extraction.settings, fillDefaultLimits))
  }

  /** Shared budget resolution for compiled messages and incremental V1 probes. */
  internal fun resolveConfig(
    instructionCount: Int,
    config: V1TransactionConfig,
    computeUnitPrice: Long?,
    lifted: ComputeBudgetSettings = ComputeBudgetSettings(),
    fillDefaultLimits: Boolean = true
  ): V1TransactionConfig {
    var resolved = V1TransactionConfig(
      priorityFeeLamports = config.priorityFeeLamports,
      computeUnitLimit = config.computeUnitLimit ?: lifted.computeUnitLimit,
      loadedAccountsDataSizeLimit = config.loadedAccountsDataSizeLimit ?: lifted.loadedAccountsDataSizeLimit,
      heapSize = config.heapSize ?: lifted.heapSize
    )
    if (fillDefaultLimits && instructionCount > 0) {
      resolved = resolved.withDefaults(instructionCount)
    }
    if (resolved.priorityFeeLamports == null) {
      val price = computeUnitPrice ?: lifted.computeUnitPrice
      val limit = resolved.computeUnitLimit
      if (price != null && price > 0 && limit != null) {
        resolved = resolved.copy(
          priorityFeeLamports = V1TransactionConfig.priorityFeeFromPrice(price, limit)
        )
      }
    }

    return resolved
  }

  /**
   * Compile and sign in one step.
   *
   * @throws IllegalArgumentException if a required signer is not provided.
   */
  fun compileAndSign(
    feePayer: Signer,
    additionalSigners: List<Signer> = emptyList(),
    recentBlockhash: String,
    instructions: List<Instruction>,
    config: V1TransactionConfig = V1TransactionConfig.NONE,
    computeUnitPrice: Long? = null
  ): TransactionV1 {
    val message = compile(feePayer.publicKey, recentBlockhash, instructions, config, computeUnitPrice)
    val signers = listOf(feePayer) + additionalSigners
    val provided = signers.map { it.publicKey }.toSet()
    val missing = message.signerKeys.filterNot { it in provided }
    require(missing.isEmpty()) {
      "Missing signers: " + missing.joinToString { it.toBase58() }
    }
    return TransactionV1(message).sign(signers.filter { it.publicKey in message.signerKeys })
  }
}

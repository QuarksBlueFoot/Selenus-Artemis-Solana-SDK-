package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer
import com.selenus.artemis.tx.CompiledInstruction
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.MessageHeader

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
    val extraction = if (liftComputeBudget) {
      ComputeBudgetSettings.extract(instructions)
    } else {
      ComputeBudgetSettings.Extraction(ComputeBudgetSettings(), instructions)
    }
    val body = extraction.instructions
    val lifted = extraction.settings

    var resolved = V1TransactionConfig(
      priorityFeeLamports = config.priorityFeeLamports,
      computeUnitLimit = config.computeUnitLimit ?: lifted.computeUnitLimit,
      loadedAccountsDataSizeLimit = config.loadedAccountsDataSizeLimit ?: lifted.loadedAccountsDataSizeLimit,
      heapSize = config.heapSize ?: lifted.heapSize
    )
    if (fillDefaultLimits && body.isNotEmpty()) {
      resolved = resolved.withDefaults(body.size)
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

    val layout = StaticAccountLayout.of(feePayer, body)
    val compiled = body.map { ix ->
      CompiledInstruction(
        programIdIndex = layout.indexOf(ix.programId),
        accountIndexes = ByteArray(ix.accounts.size) { i -> layout.indexOf(ix.accounts[i].pubkey).toByte() },
        data = ix.data
      )
    }

    val message = MessageV1(
      header = layout.header,
      config = resolved,
      recentBlockhash = recentBlockhash,
      accountKeys = layout.keys,
      instructions = compiled
    )
    if (limits != null) message.validate(limits)
    return message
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

/**
 * Orders the static account keys of a message and derives its header.
 *
 * The order is the one every Solana message format requires: writable
 * signers with the fee payer first, readonly signers, writable
 * non-signers, readonly non-signers. Within a group, accounts keep the
 * order in which the instructions first mention them, and programs that
 * are only invoked go last.
 */
internal object StaticAccountLayout {

  class Layout(val keys: List<Pubkey>, val header: MessageHeader) {
    private val indexes: Map<Pubkey, Int> = HashMap<Pubkey, Int>(keys.size * 2).also { map ->
      for ((i, key) in keys.withIndex()) map[key] = i
    }

    fun indexOf(key: Pubkey): Int =
      indexes[key] ?: throw IllegalStateException("Account ${key.toBase58()} is missing from the compiled key list")
  }

  private class Flags(var signer: Boolean, var writable: Boolean)

  fun of(feePayer: Pubkey, instructions: List<Instruction>): Layout {
    val accounts = LinkedHashMap<Pubkey, Flags>()
    accounts[feePayer] = Flags(signer = true, writable = true)

    for (ix in instructions) {
      for (meta in ix.accounts) {
        val flags = accounts[meta.pubkey]
        if (flags == null) {
          accounts[meta.pubkey] = Flags(meta.isSigner, meta.isWritable)
        } else {
          flags.signer = flags.signer || meta.isSigner
          flags.writable = flags.writable || meta.isWritable
        }
      }
    }
    // Programs go after every account an instruction names, and only if
    // they were not already listed with stronger privileges.
    for (ix in instructions) {
      if (ix.programId !in accounts) accounts[ix.programId] = Flags(signer = false, writable = false)
    }

    val writableSigners = ArrayList<Pubkey>()
    val readonlySigners = ArrayList<Pubkey>()
    val writableOthers = ArrayList<Pubkey>()
    val readonlyOthers = ArrayList<Pubkey>()
    for ((key, flags) in accounts) {
      when {
        flags.signer && flags.writable -> writableSigners.add(key)
        flags.signer -> readonlySigners.add(key)
        flags.writable -> writableOthers.add(key)
        else -> readonlyOthers.add(key)
      }
    }

    val keys = ArrayList<Pubkey>(accounts.size)
    keys.addAll(writableSigners)
    keys.addAll(readonlySigners)
    keys.addAll(writableOthers)
    keys.addAll(readonlyOthers)

    val header = MessageHeader(
      numRequiredSignatures = writableSigners.size + readonlySigners.size,
      numReadonlySigned = readonlySigners.size,
      numReadonlyUnsigned = readonlyOthers.size
    )
    return Layout(keys, header)
  }
}

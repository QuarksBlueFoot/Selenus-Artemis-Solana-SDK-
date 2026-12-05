package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.Instruction

/**
 * The resource and fee settings of a transaction, independent of how the
 * wire format carries them.
 *
 * Legacy and v0 transactions express these as ComputeBudget program
 * instructions; v1 transactions express them in the message header. This
 * type converts between the two, which is what lets one list of
 * instructions (for example a swap route returned by an API, with its
 * ComputeBudget instructions already in place) be compiled to either
 * format without the caller rewriting anything.
 *
 * @property computeUnitPrice Price in micro-lamports per compute unit, the
 *   legacy way to bid a priority fee.
 */
data class ComputeBudgetSettings(
  val computeUnitLimit: Long? = null,
  val computeUnitPrice: Long? = null,
  val heapSize: Long? = null,
  val loadedAccountsDataSizeLimit: Long? = null
) {
  val isEmpty: Boolean
    get() = computeUnitLimit == null && computeUnitPrice == null && heapSize == null &&
      loadedAccountsDataSizeLimit == null

  /** Settings present here win; anything unset falls back to [other]. */
  fun orElse(other: ComputeBudgetSettings): ComputeBudgetSettings = ComputeBudgetSettings(
    computeUnitLimit = computeUnitLimit ?: other.computeUnitLimit,
    computeUnitPrice = computeUnitPrice ?: other.computeUnitPrice,
    heapSize = heapSize ?: other.heapSize,
    loadedAccountsDataSizeLimit = loadedAccountsDataSizeLimit ?: other.loadedAccountsDataSizeLimit
  )

  /**
   * The ComputeBudget instructions that express these settings in a legacy
   * or v0 transaction, in the conventional order.
   */
  fun toInstructions(): List<Instruction> {
    val out = ArrayList<Instruction>(4)
    heapSize?.let { out.add(budgetInstruction(REQUEST_HEAP_FRAME, u32(it))) }
    computeUnitLimit?.let { out.add(budgetInstruction(SET_COMPUTE_UNIT_LIMIT, u32(it))) }
    computeUnitPrice?.let { out.add(budgetInstruction(SET_COMPUTE_UNIT_PRICE, u64(it))) }
    loadedAccountsDataSizeLimit?.let { out.add(budgetInstruction(SET_LOADED_ACCOUNTS_DATA_SIZE_LIMIT, u32(it))) }
    return out
  }

  /**
   * The v1 header config that expresses these settings.
   *
   * The compute unit price becomes a total fee using [computeUnitLimit],
   * so a price without a limit contributes nothing here; resolve the limit
   * first (see [V1TransactionConfig.withDefaults]).
   */
  fun toV1Config(): V1TransactionConfig {
    val limit = computeUnitLimit
    val price = computeUnitPrice
    val fee = if (price != null && limit != null) {
      V1TransactionConfig.priorityFeeFromPrice(price, limit)
    } else {
      null
    }
    return V1TransactionConfig(
      priorityFeeLamports = fee,
      computeUnitLimit = limit,
      loadedAccountsDataSizeLimit = loadedAccountsDataSizeLimit,
      heapSize = heapSize
    )
  }

  /** Result of [extract]: the settings found and the instructions left over. */
  data class Extraction(
    val settings: ComputeBudgetSettings,
    val instructions: List<Instruction>
  )

  companion object {
    val COMPUTE_BUDGET_PROGRAM_ID: Pubkey = Pubkey.fromBase58("ComputeBudget111111111111111111111111111111")

    private const val REQUEST_HEAP_FRAME = 1
    private const val SET_COMPUTE_UNIT_LIMIT = 2
    private const val SET_COMPUTE_UNIT_PRICE = 3
    private const val SET_LOADED_ACCOUNTS_DATA_SIZE_LIMIT = 4

    /** Settings carried by a v1 header. The price is derived from the fee and the limit. */
    fun fromV1Config(config: V1TransactionConfig): ComputeBudgetSettings {
      val fee = config.priorityFeeLamports
      val limit = config.computeUnitLimit
      val price = if (fee != null && limit != null && limit > 0) {
        V1TransactionConfig.priceFromPriorityFee(fee, limit)
      } else {
        null
      }
      return ComputeBudgetSettings(
        computeUnitLimit = limit,
        computeUnitPrice = price,
        heapSize = config.heapSize,
        loadedAccountsDataSizeLimit = config.loadedAccountsDataSizeLimit
      )
    }

    /**
     * Pull the ComputeBudget instructions out of [instructions].
     *
     * Only well-formed instructions of the four current kinds are
     * recognized. Anything else addressed to the ComputeBudget program (a
     * deprecated variant, a wrong length) is left in place untouched, so
     * nothing is silently dropped. When a kind appears twice the first one
     * is kept, matching how the runtime would reject the duplicate anyway.
     */
    fun extract(instructions: List<Instruction>): Extraction {
      var limit: Long? = null
      var price: Long? = null
      var heap: Long? = null
      var loaded: Long? = null
      val rest = ArrayList<Instruction>(instructions.size)

      for (ix in instructions) {
        if (ix.programId != COMPUTE_BUDGET_PROGRAM_ID || ix.data.isEmpty()) {
          rest.add(ix)
          continue
        }
        val data = ix.data
        when (data[0].toInt() and 0xFF) {
          REQUEST_HEAP_FRAME ->
            if (data.size == 5 && heap == null) heap = readU32(data, 1) else rest.add(ix)
          SET_COMPUTE_UNIT_LIMIT ->
            if (data.size == 5 && limit == null) limit = readU32(data, 1) else rest.add(ix)
          SET_COMPUTE_UNIT_PRICE ->
            if (data.size == 9 && price == null) price = readU64(data, 1) else rest.add(ix)
          SET_LOADED_ACCOUNTS_DATA_SIZE_LIMIT ->
            if (data.size == 5 && loaded == null) loaded = readU32(data, 1) else rest.add(ix)
          else -> rest.add(ix)
        }
      }
      return Extraction(ComputeBudgetSettings(limit, price, heap, loaded), rest)
    }

    private fun budgetInstruction(discriminator: Int, payload: ByteArray): Instruction =
      Instruction(COMPUTE_BUDGET_PROGRAM_ID, emptyList(), byteArrayOf(discriminator.toByte()) + payload)

    private fun u32(value: Long): ByteArray = ByteArray(4) { i -> ((value shr (8 * i)) and 0xFF).toByte() }

    private fun u64(value: Long): ByteArray = ByteArray(8) { i -> ((value shr (8 * i)) and 0xFF).toByte() }

    private fun readU32(bytes: ByteArray, offset: Int): Long {
      var result = 0L
      for (i in 0 until 4) result = result or ((bytes[offset + i].toLong() and 0xFF) shl (8 * i))
      return result
    }

    private fun readU64(bytes: ByteArray, offset: Int): Long {
      var result = 0L
      for (i in 0 until 8) result = result or ((bytes[offset + i].toLong() and 0xFF) shl (8 * i))
      return result
    }
  }
}

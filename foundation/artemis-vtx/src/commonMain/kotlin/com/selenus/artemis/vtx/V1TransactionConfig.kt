package com.selenus.artemis.vtx

import com.selenus.artemis.tx.ByteArrayBuilder

/**
 * Resource and fee settings carried in the header of a v1 transaction.
 *
 * In legacy and v0 transactions these are ComputeBudget program
 * instructions. A v1 transaction states them once in its header and the
 * runtime ignores ComputeBudget instructions for configuration.
 *
 * A null field leaves its mask bit clear, and the cluster then applies the
 * v1 default, which is not the legacy default:
 *
 * | Field | Value when absent |
 * |---|---|
 * | [priorityFeeLamports] | 0 |
 * | [computeUnitLimit] | 0, so the transaction fails with `ComputationalBudgetExceeded` |
 * | [loadedAccountsDataSizeLimit] | 0, so the transaction fails with `MaxLoadedAccountsDataSizeExceeded` |
 * | [heapSize] | 32 KiB |
 *
 * A transaction that runs any program therefore needs both
 * [computeUnitLimit] and [loadedAccountsDataSizeLimit]. Use [withDefaults]
 * for values equivalent to what a legacy transaction got implicitly, or
 * let `TxEngine` size them from a simulation.
 *
 * @property priorityFeeLamports Total priority fee in lamports for the whole
 *   transaction. This is not a price per compute unit: a legacy price of
 *   `p` micro-lamports with limit `u` corresponds to `ceil(p * u / 1e6)`
 *   lamports, see [priorityFeeFromPrice]. Unsigned 64-bit, stored in a Long.
 * @property computeUnitLimit Maximum compute units the transaction may use. Unsigned 32-bit.
 * @property loadedAccountsDataSizeLimit Maximum total bytes of account data
 *   the transaction may load. Unsigned 32-bit.
 * @property heapSize Requested heap in bytes: a multiple of 1024 from 32 KiB
 *   to 256 KiB. Unsigned 32-bit.
 */
data class V1TransactionConfig(
  val priorityFeeLamports: Long? = null,
  val computeUnitLimit: Long? = null,
  val loadedAccountsDataSizeLimit: Long? = null,
  val heapSize: Long? = null
) {
  init {
    requireU32(computeUnitLimit, "computeUnitLimit")
    requireU32(loadedAccountsDataSizeLimit, "loadedAccountsDataSizeLimit")
    requireU32(heapSize, "heapSize")
  }

  /** The `TransactionConfigMask` this config encodes to. */
  val mask: Int
    get() {
      var m = 0
      if (priorityFeeLamports != null) m = m or PRIORITY_FEE_MASK
      if (computeUnitLimit != null) m = m or COMPUTE_UNIT_LIMIT_MASK
      if (loadedAccountsDataSizeLimit != null) m = m or LOADED_ACCOUNTS_DATA_SIZE_LIMIT_MASK
      if (heapSize != null) m = m or HEAP_SIZE_MASK
      return m
    }

  /** Number of bytes the config values occupy after the address list. */
  val encodedSize: Int get() = 4 * mask.countOneBits()

  /** True when no field is set. */
  val isEmpty: Boolean get() = mask == 0

  /**
   * True when the cluster will be able to execute a program with this
   * config, i.e. both limits that default to zero are present and non-zero.
   */
  val hasExecutionLimits: Boolean
    get() = (computeUnitLimit ?: 0L) > 0L && (loadedAccountsDataSizeLimit ?: 0L) > 0L

  /**
   * Fill unset limits with values equivalent to the implicit legacy
   * defaults: 200,000 compute units per instruction capped at 1,400,000,
   * and a 64 MiB loaded-accounts budget. Set fields are kept as they are.
   */
  fun withDefaults(instructionCount: Int): V1TransactionConfig = copy(
    computeUnitLimit = computeUnitLimit ?: defaultComputeUnitLimit(instructionCount),
    loadedAccountsDataSizeLimit = loadedAccountsDataSizeLimit ?: MAX_LOADED_ACCOUNTS_DATA_SIZE
  )

  /** Fields set here win; anything unset falls back to [other]. */
  fun orElse(other: V1TransactionConfig): V1TransactionConfig = V1TransactionConfig(
    priorityFeeLamports = priorityFeeLamports ?: other.priorityFeeLamports,
    computeUnitLimit = computeUnitLimit ?: other.computeUnitLimit,
    loadedAccountsDataSizeLimit = loadedAccountsDataSizeLimit ?: other.loadedAccountsDataSizeLimit,
    heapSize = heapSize ?: other.heapSize
  )

  /**
   * Problems that make the cluster reject or fail a transaction carrying
   * this config. Empty when the config is sound.
   */
  fun problems(): List<String> {
    val out = ArrayList<String>(2)
    heapSize?.let { heap ->
      if (heap < MIN_HEAP_SIZE || heap > MAX_HEAP_SIZE || heap % HEAP_SIZE_STEP != 0L) {
        out.add("heapSize $heap must be a multiple of $HEAP_SIZE_STEP between $MIN_HEAP_SIZE and $MAX_HEAP_SIZE")
      }
    }
    computeUnitLimit?.let { limit ->
      if (limit > MAX_COMPUTE_UNIT_LIMIT) {
        out.add("computeUnitLimit $limit exceeds the per-transaction maximum $MAX_COMPUTE_UNIT_LIMIT")
      }
    }
    loadedAccountsDataSizeLimit?.let { limit ->
      if (limit > MAX_LOADED_ACCOUNTS_DATA_SIZE) {
        out.add("loadedAccountsDataSizeLimit $limit exceeds the maximum $MAX_LOADED_ACCOUNTS_DATA_SIZE")
      }
    }
    return out
  }

  internal fun writeValues(out: ByteArrayBuilder) {
    priorityFeeLamports?.let { out.putLongLE(it) }
    computeUnitLimit?.let { out.putIntLE(it.toInt()) }
    loadedAccountsDataSizeLimit?.let { out.putIntLE(it.toInt()) }
    heapSize?.let { out.putIntLE(it.toInt()) }
  }

  companion object {
    /** Bits 0 and 1 together mark the 8-byte priority fee. Setting only one is invalid. */
    const val PRIORITY_FEE_MASK: Int = 0b00011
    const val COMPUTE_UNIT_LIMIT_MASK: Int = 0b00100
    const val LOADED_ACCOUNTS_DATA_SIZE_LIMIT_MASK: Int = 0b01000
    const val HEAP_SIZE_MASK: Int = 0b10000

    /** Every bit the format defines. Any other bit is rejected on decode. */
    const val KNOWN_MASK: Int =
      PRIORITY_FEE_MASK or COMPUTE_UNIT_LIMIT_MASK or LOADED_ACCOUNTS_DATA_SIZE_LIMIT_MASK or HEAP_SIZE_MASK

    const val MAX_COMPUTE_UNIT_LIMIT: Long = 1_400_000
    const val DEFAULT_COMPUTE_UNITS_PER_INSTRUCTION: Long = 200_000
    const val MAX_LOADED_ACCOUNTS_DATA_SIZE: Long = 64L * 1024 * 1024
    const val MIN_HEAP_SIZE: Long = 32L * 1024
    const val MAX_HEAP_SIZE: Long = 256L * 1024
    const val HEAP_SIZE_STEP: Long = 1024

    private const val MICRO_LAMPORTS_PER_LAMPORT: Long = 1_000_000
    private const val U32_MAX: Long = 0xFFFF_FFFFL

    /** An empty config: every mask bit clear. */
    val NONE: V1TransactionConfig = V1TransactionConfig()

    /**
     * The largest limits the cluster accepts. Use for a first simulation
     * whose only purpose is to measure what the transaction really needs.
     */
    val MAX_LIMITS: V1TransactionConfig = V1TransactionConfig(
      computeUnitLimit = MAX_COMPUTE_UNIT_LIMIT,
      loadedAccountsDataSizeLimit = MAX_LOADED_ACCOUNTS_DATA_SIZE
    )

    /** The compute unit limit a legacy transaction with [instructionCount] instructions got by default. */
    fun defaultComputeUnitLimit(instructionCount: Int): Long =
      (DEFAULT_COMPUTE_UNITS_PER_INSTRUCTION * maxOf(instructionCount, 1)).coerceAtMost(MAX_COMPUTE_UNIT_LIMIT)

    /**
     * Convert a legacy compute unit price into the total priority fee a v1
     * transaction pays for the same bid: `ceil(microLamports * units / 1e6)`.
     *
     * @throws ArithmeticException if the product does not fit in 64 bits.
     */
    fun priorityFeeFromPrice(microLamportsPerComputeUnit: Long, computeUnitLimit: Long): Long {
      require(microLamportsPerComputeUnit >= 0) { "microLamportsPerComputeUnit must be >= 0" }
      require(computeUnitLimit >= 0) { "computeUnitLimit must be >= 0" }
      if (microLamportsPerComputeUnit == 0L || computeUnitLimit == 0L) return 0L
      if (microLamportsPerComputeUnit > Long.MAX_VALUE / computeUnitLimit) {
        throw ArithmeticException("priority fee overflows: $microLamportsPerComputeUnit micro-lamports x $computeUnitLimit units")
      }
      val microLamports = microLamportsPerComputeUnit * computeUnitLimit
      // Round upward without overflowing the product near Long.MAX_VALUE.
      return microLamports / MICRO_LAMPORTS_PER_LAMPORT +
        if (microLamports % MICRO_LAMPORTS_PER_LAMPORT == 0L) 0L else 1L
    }

    /**
     * The compute unit price, in micro-lamports, that a total priority fee
     * works out to. This is how RPC reports v1 fees through
     * `getRecentPrioritizationFees`. Returns 0 when the limit is 0.
     */
    fun priceFromPriorityFee(priorityFeeLamports: Long, computeUnitLimit: Long): Long {
      if (computeUnitLimit <= 0L || priorityFeeLamports <= 0L) return 0L
      if (priorityFeeLamports > Long.MAX_VALUE / MICRO_LAMPORTS_PER_LAMPORT) return Long.MAX_VALUE
      return priorityFeeLamports * MICRO_LAMPORTS_PER_LAMPORT / computeUnitLimit
    }

    /**
     * Read the config values selected by [mask] from [bytes] at [offset].
     *
     * @throws IllegalArgumentException for mask bits the format does not
     *   define, a half-set priority fee pair, or truncated input.
     */
    internal fun read(mask: Int, bytes: ByteArray, offset: Int, end: Int): V1TransactionConfig {
      requireValidMask(mask)
      val needed = 4 * mask.countOneBits()
      require(needed <= end - offset) { "v1 message truncated in config values" }
      var pos = offset
      var priorityFee: Long? = null
      var computeUnitLimit: Long? = null
      var loadedSize: Long? = null
      var heap: Long? = null
      if (mask and PRIORITY_FEE_MASK != 0) {
        priorityFee = readU64(bytes, pos)
        pos += 8
      }
      if (mask and COMPUTE_UNIT_LIMIT_MASK != 0) {
        computeUnitLimit = readU32(bytes, pos)
        pos += 4
      }
      if (mask and LOADED_ACCOUNTS_DATA_SIZE_LIMIT_MASK != 0) {
        loadedSize = readU32(bytes, pos)
        pos += 4
      }
      if (mask and HEAP_SIZE_MASK != 0) {
        heap = readU32(bytes, pos)
      }
      return V1TransactionConfig(priorityFee, computeUnitLimit, loadedSize, heap)
    }

    /** Reject masks the cluster rejects: undefined bits, or only one of the two priority fee bits. */
    fun requireValidMask(mask: Int) {
      require(mask and KNOWN_MASK.inv() == 0) {
        "Invalid transaction config mask 0x${mask.toUInt().toString(16)}: unknown bits set"
      }
      val priorityBits = mask and PRIORITY_FEE_MASK
      require(priorityBits == 0 || priorityBits == PRIORITY_FEE_MASK) {
        "Invalid transaction config mask 0x${mask.toUInt().toString(16)}: priority fee needs bits 0 and 1 together"
      }
    }

    private fun requireU32(value: Long?, name: String) {
      require(value == null || value in 0..U32_MAX) { "$name must fit in an unsigned 32-bit integer, got $value" }
    }

    private fun readU32(bytes: ByteArray, offset: Int): Long =
      (bytes[offset].toLong() and 0xFF) or
        ((bytes[offset + 1].toLong() and 0xFF) shl 8) or
        ((bytes[offset + 2].toLong() and 0xFF) shl 16) or
        ((bytes[offset + 3].toLong() and 0xFF) shl 24)

    private fun readU64(bytes: ByteArray, offset: Int): Long {
      var result = 0L
      for (i in 0 until 8) result = result or ((bytes[offset + i].toLong() and 0xFF) shl (8 * i))
      return result
    }
  }
}

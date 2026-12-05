package com.selenus.artemis.rpc

/**
 * The cluster's rent parameters, as the Rent sysvar holds them.
 *
 * Rent is not a constant. Mainnet charged 6,960 lamports per byte for
 * years, charges 5,080 at the end of 2026, and devnet charges 2,575, so a
 * balance computed from a hard-coded rate is wrong on some cluster. Read
 * the schedule once with [RpcApi.getRentSchedule] and size any account
 * locally with [minimumBalance]; it gives the same answer as
 * `getMinimumBalanceForRentExemption` without a call per size.
 *
 * @property lamportsPerByte Lamports per byte, including the 128-byte account overhead.
 *   The sysvar field is still named `lamports_per_byte_year`.
 * @property exemptionThreshold Multiplier for the rent-exempt minimum.
 * @property burnPercent Share of collected rent that is burned.
 */
data class RentSchedule(
  val lamportsPerByte: Long,
  val exemptionThreshold: Double,
  val burnPercent: Int
) {
  /** Lowest balance at which an account holding [dataLength] bytes is rent exempt. */
  fun minimumBalance(dataLength: Long): Long {
    require(dataLength >= 0) { "dataLength must not be negative" }
    return (((ACCOUNT_STORAGE_OVERHEAD + dataLength) * lamportsPerByte).toDouble() * exemptionThreshold).toLong()
  }

  companion object {
    /** Bytes every account is charged for on top of its data. */
    const val ACCOUNT_STORAGE_OVERHEAD: Long = 128

    /** Address of the Rent sysvar. */
    const val SYSVAR_ADDRESS: String = "SysvarRent111111111111111111111111111111111"

    /**
     * Mainnet's schedule as of December 2026. Use it only where no RPC is at
     * hand: it overpays on clusters that charge less and underpays if
     * mainnet raises rent.
     */
    val MAINNET_DECEMBER_2026: RentSchedule = RentSchedule(lamportsPerByte = 5_080, exemptionThreshold = 1.0, burnPercent = 50)

    /** Decodes the 17-byte Rent sysvar: u64 lamports per byte, f64 threshold, u8 burn percent. */
    fun decode(data: ByteArray): RentSchedule {
      require(data.size >= 17) { "The Rent sysvar holds 17 bytes, got ${data.size}" }
      var perByte = 0L
      var thresholdBits = 0L
      for (i in 0 until 8) {
        perByte = perByte or ((data[i].toLong() and 0xFF) shl (8 * i))
        thresholdBits = thresholdBits or ((data[8 + i].toLong() and 0xFF) shl (8 * i))
      }
      return RentSchedule(perByte, Double.fromBits(thresholdBits), data[16].toInt() and 0xFF)
    }
  }
}

package com.selenus.artemis.mplcore

import com.selenus.artemis.runtime.Pubkey

/**
 * MPL Core program ids.
 *
 * If your environment uses a different program id (devnet/testnet/custom),
 * pass it explicitly to instruction builders.
 */
object MplCorePrograms {
  val DEFAULT_PROGRAM_ID: Pubkey = Pubkey.fromBase58("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d")
}

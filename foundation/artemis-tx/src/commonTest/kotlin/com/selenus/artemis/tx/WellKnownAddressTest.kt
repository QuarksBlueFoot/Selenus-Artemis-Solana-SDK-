package com.selenus.artemis.tx

import com.selenus.artemis.runtime.Pubkey
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * Pins well-known addresses to their raw on-chain bytes.
 *
 * Base58 is case sensitive, so a one-letter slip in a hard-coded address
 * still decodes to 32 bytes and only fails once a transaction reaches the
 * cluster. Comparing against the raw bytes catches that at build time.
 */
class WellKnownAddressTest {

  @Test
  fun `recent blockhashes sysvar matches the on-chain account`() {
    assertEquals(
      "06a7d517192c568ee08a845f73d29788cf035c3145b21ab344d8062ea9400000",
      SolanaPrograms.SYSVAR_RECENT_BLOCKHASHES.bytes.toHex()
    )
    assertEquals(
      "SysvarRecentB1ockHashes11111111111111111111",
      SolanaPrograms.SYSVAR_RECENT_BLOCKHASHES.toBase58()
    )
  }

  @Test
  fun `advance nonce instruction references the recent blockhashes sysvar`() {
    val nonceAccount = Pubkey(ByteArray(32) { 7 })
    val authority = Pubkey(ByteArray(32) { 9 })

    val ix = DurableNonce.advanceNonceInstruction(nonceAccount, authority)

    assertEquals(SolanaPrograms.SYSTEM_PROGRAM, ix.programId)
    assertEquals(3, ix.accounts.size)
    assertEquals(nonceAccount, ix.accounts[0].pubkey)
    assertEquals(SolanaPrograms.SYSVAR_RECENT_BLOCKHASHES, ix.accounts[1].pubkey)
    assertEquals(authority, ix.accounts[2].pubkey)
  }

  @Test
  fun `sysvar addresses share the sysvar prefix bytes`() {
    // Every sysvar id starts with the same four bytes; a typo in the
    // base58 text almost always breaks this prefix.
    val sysvars = listOf(
      SolanaPrograms.SYSVAR_RENT,
      SolanaPrograms.SYSVAR_CLOCK,
      SolanaPrograms.SYSVAR_RECENT_BLOCKHASHES,
      SolanaPrograms.SYSVAR_INSTRUCTIONS,
      SolanaPrograms.SYSVAR_STAKE_HISTORY
    )
    for (sysvar in sysvars) {
      assertEquals("06a7d517", sysvar.bytes.copyOfRange(0, 4).toHex(), "prefix of ${sysvar.toBase58()}")
    }
  }

  private fun ByteArray.toHex(): String =
    joinToString("") { (it.toInt() and 0xFF).toString(16).padStart(2, '0') }
}

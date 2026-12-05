package com.selenus.artemis.tx

import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.Pubkey
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DurableNonceTest {
  private val nonceAccount = Pubkey(ByteArray(32) { 7 })
  private val authority = Pubkey(ByteArray(32) { 9 })

  @Test
  fun `advance nonce data is the four byte system discriminator`() {
    val ix = DurableNonce.advanceNonceInstruction(nonceAccount, authority)

    assertContentEquals(byteArrayOf(4, 0, 0, 0), ix.data)
    assertTrue(ix.accounts[0].isWritable)
    assertFalse(ix.accounts[0].isSigner)
    assertTrue(ix.accounts[2].isSigner)
  }

  @Test
  fun `makeDurable prepends advance nonce and is detected`() {
    val transfer = Instruction(DurableNonce.SYSTEM_PROGRAM_ID, emptyList(), byteArrayOf(2, 0, 0, 0))
    val config = DurableNonce.NonceConfig(nonceAccount, authority, "11111111111111111111111111111111")

    val durable = DurableNonce.makeDurable(listOf(transfer), config)

    assertEquals(2, durable.size)
    assertTrue(DurableNonce.isDurableNonceTransaction(durable))
    assertEquals(nonceAccount, DurableNonce.extractNonceAccount(durable))
    assertFalse(DurableNonce.isDurableNonceTransaction(listOf(transfer)))
  }

  @Test
  fun `a one byte discriminator is not treated as advance nonce`() {
    val truncated = Instruction(DurableNonce.SYSTEM_PROGRAM_ID, emptyList(), byteArrayOf(4))
    assertFalse(DurableNonce.isDurableNonceTransaction(listOf(truncated)))
  }

  @Test
  fun `parses an initialized nonce account`() {
    val nonce = ByteArray(32) { (it + 100).toByte() }
    val data = nonceAccountBytes(version = 1, state = 1, authority = authority.bytes, nonce = nonce, fee = 5000)

    val parsed = assertNotNull(DurableNonce.parseNonceAccount(data))

    assertEquals(DurableNonce.NonceState.INITIALIZED, parsed.state)
    assertEquals(authority, parsed.authority)
    assertEquals(Base58.encode(nonce), parsed.nonce)
    assertEquals(5000L, parsed.feeCalculator)
  }

  @Test
  fun `parses a legacy version nonce account as initialized`() {
    val nonce = ByteArray(32) { 3 }
    val data = nonceAccountBytes(version = 0, state = 1, authority = authority.bytes, nonce = nonce, fee = 5000)

    val parsed = assertNotNull(DurableNonce.parseNonceAccount(data))

    assertEquals(DurableNonce.NonceState.INITIALIZED, parsed.state)
    assertEquals(Base58.encode(nonce), parsed.nonce)
  }

  @Test
  fun `parses an uninitialized nonce account`() {
    val data = nonceAccountBytes(version = 1, state = 0, authority = ByteArray(32), nonce = ByteArray(32), fee = 0)

    val parsed = assertNotNull(DurableNonce.parseNonceAccount(data))

    assertEquals(DurableNonce.NonceState.UNINITIALIZED, parsed.state)
  }

  @Test
  fun `rejects short or unknown nonce account data`() {
    assertNull(DurableNonce.parseNonceAccount(ByteArray(79)))
    assertNull(
      DurableNonce.parseNonceAccount(
        nonceAccountBytes(version = 1, state = 9, authority = ByteArray(32), nonce = ByteArray(32), fee = 0)
      )
    )
  }

  private fun nonceAccountBytes(version: Int, state: Int, authority: ByteArray, nonce: ByteArray, fee: Long): ByteArray {
    val out = ByteArray(80)
    out[0] = version.toByte()
    out[4] = state.toByte()
    authority.copyInto(out, 8)
    nonce.copyInto(out, 40)
    for (i in 0 until 8) out[72 + i] = ((fee shr (8 * i)) and 0xFF).toByte()
    return out
  }
}

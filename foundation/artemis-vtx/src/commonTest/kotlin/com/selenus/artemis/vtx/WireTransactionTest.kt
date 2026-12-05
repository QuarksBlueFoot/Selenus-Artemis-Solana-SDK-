package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.Message
import com.selenus.artemis.tx.MessageHeader
import com.selenus.artemis.tx.Transaction
import com.selenus.artemis.tx.TransactionVersion
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** One decoder for legacy, v0 and v1 bytes, using fixtures from other SDKs and from mainnet. */
class WireTransactionTest {
  private val payer = Keypair.fromSeed(ByteArray(32) { (it + 1).toByte() })

  // ── Format detection ────────────────────────────────────────────────────

  @Test
  fun `detects each format from transaction bytes`() {
    assertEquals(TransactionVersion.LEGACY, TransactionVersion.detect(hex(LEGACY_TX_HEX)))
    assertEquals(TransactionVersion.V0, TransactionVersion.detect(hex(V0_TX_HEX)))
    assertEquals(TransactionVersion.V1, TransactionVersion.detect(hex(V1_TX_HEX)))
  }

  @Test
  fun `detects each format from message bytes`() {
    assertEquals(TransactionVersion.LEGACY, TransactionVersion.detectMessage(hex(LEGACY_MESSAGE_HEX)))
    assertEquals(TransactionVersion.V0, TransactionVersion.detectMessage(hex(V0_MESSAGE_HEX)))
    assertEquals(TransactionVersion.V1, TransactionVersion.detectMessage(hex(V1_TX_HEX).copyOfRange(0, 172)))
  }

  @Test
  fun `a single signer legacy transaction is not mistaken for v1`() {
    // Both a one-signer legacy transaction and its message start with 0x01.
    val bytes = hex(LEGACY_TX_HEX)
    assertEquals(1, bytes[0].toInt())
    assertEquals(1, bytes[65].toInt())
    assertIs<WireTransaction.Legacy>(WireTransaction.decode(bytes))
  }

  @Test
  fun `a v1 message inside a signatures-first envelope is rejected`() {
    val v1 = hex(V1_TX_HEX)
    val message = v1.copyOfRange(0, 172)
    val signature = v1.copyOfRange(172, 236)
    val wrapped = byteArrayOf(1) + signature + message

    val error = assertFailsWith<IllegalArgumentException> { WireTransaction.decode(wrapped) }
    assertTrue(error.message!!.contains("signatures-first"), error.message)
  }

  @Test
  fun `unknown versions and empty input are rejected`() {
    assertFailsWith<IllegalArgumentException> { TransactionVersion.detect(ByteArray(0)) }
    assertFailsWith<IllegalArgumentException> { TransactionVersion.detect(byteArrayOf(0x85.toByte(), 1, 0, 0)) }
    val v2Message = byteArrayOf(1) + ByteArray(64) + byteArrayOf(0x82.toByte(), 1, 0, 0)
    assertFailsWith<IllegalArgumentException> { TransactionVersion.detect(v2Message) }
    assertFailsWith<IllegalArgumentException> { TransactionVersion.detectMessage(byteArrayOf(0x82.toByte())) }
  }

  @Test
  fun `the legacy decoder points v1 bytes at the right decoder`() {
    val error = assertFailsWith<IllegalArgumentException> { Transaction.from(hex(V1_TX_HEX)) }
    assertTrue(error.message!!.contains("v1"), error.message)
  }

  // ── Decoding ────────────────────────────────────────────────────────────

  @Test
  fun `decodes a legacy transaction and re-encodes it unchanged`() {
    val bytes = hex(LEGACY_TX_HEX)
    val tx = WireTransaction.decode(bytes)

    assertEquals(TransactionVersion.LEGACY, tx.version)
    assertEquals(payer.publicKey, tx.feePayer)
    assertEquals(MessageHeader(1, 0, 1), tx.header)
    assertEquals(4, tx.staticAccountKeys.size)
    assertEquals(1, tx.instructions.size)
    assertContentEquals(hex(LEGACY_MESSAGE_HEX), tx.messageBytes)
    assertContentEquals(bytes, tx.serialize())
    assertTrue(tx.verifySignatures())
    assertTrue(tx.fitsSizeLimit)
  }

  @Test
  fun `decodes a v0 transaction and re-encodes it unchanged`() {
    val bytes = hex(V0_TX_HEX)
    val tx = WireTransaction.decode(bytes)

    assertEquals(TransactionVersion.V0, tx.version)
    assertEquals(payer.publicKey, tx.feePayer)
    assertContentEquals(hex(V0_MESSAGE_HEX), tx.messageBytes)
    assertContentEquals(bytes, tx.serialize())
    assertTrue(tx.verifySignatures())
    assertTrue(tx.addressTableLookups.isEmpty())
  }

  @Test
  fun `decodes a v1 transaction and re-encodes it unchanged`() {
    val bytes = hex(V1_TX_HEX)
    val tx = assertIs<WireTransaction.V1>(WireTransaction.decode(bytes))

    assertEquals(TransactionVersion.V1, tx.version)
    assertEquals(172, tx.messageBytes.size)
    assertEquals(1000L, tx.config.priorityFeeLamports)
    assertContentEquals(bytes, tx.serialize())
    assertEquals(bytes.size, tx.serializedSize)
    assertTrue(tx.verifySignatures())
    assertEquals(Base58.encode(bytes.copyOfRange(172, 236)), tx.signature)
  }

  @Test
  fun `decodes a v0 transaction that uses a lookup table`() {
    val table = AddressLookupTableAccount(
      key = Pubkey(ByteArray(32) { 50 }),
      addresses = (0 until 6).map { Pubkey(ByteArray(32) { _ -> (60 + it).toByte() }) }
    )
    val ix = Instruction(
      PROGRAM,
      listOf(AccountMeta.writable(table.addresses[1]), AccountMeta.readOnly(table.addresses[4])),
      byteArrayOf(5)
    )
    val built = V0MessageCompiler.compileAndSign(payer, emptyList(), BLOCKHASH, listOf(ix), listOf(table))
    val bytes = built.serialize()

    val tx = assertIs<WireTransaction.V0>(WireTransaction.decode(bytes))

    assertEquals(1, tx.addressTableLookups.size)
    assertEquals(table.key, tx.addressTableLookups[0].accountKey)
    assertContentEquals(bytes, tx.serialize())
    assertTrue(tx.verifySignatures())
  }

  @Test
  fun `a signature count that disagrees with the header is rejected`() {
    val bytes = hex(LEGACY_TX_HEX)
    val twoSignatures = byteArrayOf(2) + bytes.copyOfRange(1, 65) + ByteArray(64) + bytes.copyOfRange(65, bytes.size)
    assertFailsWith<IllegalArgumentException> { WireTransaction.decode(twoSignatures) }
  }

  @Test
  fun `trailing bytes are rejected for every format`() {
    for (fixture in listOf(LEGACY_TX_HEX, V0_TX_HEX, V1_TX_HEX)) {
      assertFailsWith<IllegalArgumentException> { WireTransaction.decode(hex(fixture) + byteArrayOf(0)) }
    }
  }

  // ── Signing through the common surface ──────────────────────────────────

  @Test
  fun `an unsigned message of any format becomes a signable payload`() {
    val v1Message = hex(V1_TX_HEX).copyOfRange(0, 172)
    for (message in listOf(hex(LEGACY_MESSAGE_HEX), hex(V0_MESSAGE_HEX), v1Message)) {
      val unsigned = WireTransaction.fromMessage(message)

      assertFalse(unsigned.isFullySigned)
      assertNull(unsigned.signature)
      assertEquals(1, unsigned.missingSigners().size)
      assertEquals(message.size + 64 + (if (unsigned.version.signaturesFirst) 1 else 0), unsigned.serialize().size)
    }
  }

  @Test
  fun `withSignature writes to the position each format uses`() {
    val signature = ByteArray(64) { 0x5A }

    val legacy = WireTransaction.fromMessage(hex(LEGACY_MESSAGE_HEX)).withSignature(payer.publicKey, signature).serialize()
    assertEquals(1, legacy[0].toInt())
    assertContentEquals(signature, legacy.copyOfRange(1, 65))

    val v1Payer = Keypair.fromSeed(hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"))
    val v1 = WireTransaction.fromMessage(hex(V1_TX_HEX).copyOfRange(0, 172))
      .withSignature(v1Payer.publicKey, signature)
      .serialize()
    assertEquals(0x81, v1[0].toInt() and 0xFF)
    assertContentEquals(signature, v1.copyOfRange(172, 236))
  }

  @Test
  fun `signedBy reproduces the original signatures for every format`() {
    val v1Payer = Keypair.fromSeed(hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"))
    val cases = listOf(LEGACY_TX_HEX to payer, V0_TX_HEX to payer, V1_TX_HEX to v1Payer)
    for ((fixture, signer) in cases) {
      val original = WireTransaction.decode(hex(fixture))
      val resigned = WireTransaction.fromMessage(original.messageBytes).signedBy(listOf(signer))

      assertContentEquals(hex(fixture), resigned.serialize())
      assertTrue(resigned.isFullySigned)
    }
  }

  @Test
  fun `withSignature rejects a key that is not a signer`() {
    val tx = WireTransaction.decode(hex(V0_TX_HEX))
    assertFailsWith<IllegalArgumentException> { tx.withSignature(PROGRAM, ByteArray(64)) }
    assertFailsWith<IllegalArgumentException> { tx.withSignature(payer.publicKey, ByteArray(63)) }
  }

  // ── Compute budget, read the same way for every format ──────────────────

  @Test
  fun `compute budget settings are read from instructions or from the header`() {
    val budget = ComputeBudgetSettings(computeUnitLimit = 300_000, computeUnitPrice = 5_000)
    val instructions = budget.toInstructions() + Instruction(PROGRAM, listOf(AccountMeta.writable(OTHER)), byteArrayOf(1))

    val v0 = WireTransaction.decode(
      V0MessageCompiler.compileAndSign(payer, emptyList(), BLOCKHASH, instructions).serialize()
    )
    val v1 = WireTransaction.decode(
      V1MessageCompiler.compileAndSign(payer, emptyList(), BLOCKHASH, instructions).serialize()
    )

    assertEquals(300_000L, v0.computeBudget.computeUnitLimit)
    assertEquals(5_000L, v0.computeBudget.computeUnitPrice)
    assertEquals(300_000L, v1.computeBudget.computeUnitLimit)
    assertEquals(5_000L, v1.computeBudget.computeUnitPrice)
    assertTrue(v0.invokes(ComputeBudgetSettings.COMPUTE_BUDGET_PROGRAM_ID))
    assertFalse(v1.invokes(ComputeBudgetSettings.COMPUTE_BUDGET_PROGRAM_ID))
    assertTrue(v1.invokes(PROGRAM))
  }

  // ── Legacy message decoder ──────────────────────────────────────────────

  @Test
  fun `legacy message decodes and re-encodes unchanged`() {
    val bytes = hex(LEGACY_MESSAGE_HEX)
    val message = Message.deserialize(bytes)

    assertEquals(4, message.accountKeys.size)
    assertContentEquals(bytes, message.serialize())
  }

  @Test
  fun `legacy message decoder rejects truncation trailing bytes and versioned input`() {
    val bytes = hex(LEGACY_MESSAGE_HEX)
    for (length in 0 until bytes.size) {
      assertFailsWith<IllegalArgumentException>("length $length") {
        Message.deserialize(bytes.copyOfRange(0, length))
      }
    }
    assertFailsWith<IllegalArgumentException> { Message.deserialize(bytes + byteArrayOf(0)) }
    assertFailsWith<IllegalArgumentException> { Message.deserialize(hex(V0_MESSAGE_HEX)) }
  }

  // ── v0 compiler signer ordering ─────────────────────────────────────────

  @Test
  fun `v0 compiler places writable signers before readonly signers`() {
    val readonlySigner = Keypair.fromSeed(ByteArray(32) { 21 })
    val writableSigner = Keypair.fromSeed(ByteArray(32) { 22 })
    val ix = Instruction(
      PROGRAM,
      listOf(AccountMeta.signer(readonlySigner.publicKey), AccountMeta.signerAndWritable(writableSigner.publicKey)),
      byteArrayOf(1)
    )

    val message = V0MessageCompiler.compile(payer, BLOCKHASH, listOf(ix)).message

    assertEquals(MessageHeader(3, 1, 1), message.header)
    assertEquals(
      listOf(payer.publicKey, writableSigner.publicKey, readonlySigner.publicKey),
      message.staticAccountKeys.take(3)
    )
    // Same inputs, same account order in both versioned formats.
    val v1 = V1MessageCompiler.compile(payer.publicKey, BLOCKHASH, listOf(ix))
    assertEquals(message.staticAccountKeys, v1.accountKeys)
    assertEquals(message.header, v1.header)
  }

  @Test
  fun `an address in two lookup tables is loaded once`() {
    val shared = Pubkey(ByteArray(32) { 70 })
    val onlyInSecond = Pubkey(ByteArray(32) { 71 })
    val onlyInFirst = Pubkey(ByteArray(32) { 72 })
    val first = AddressLookupTableAccount(Pubkey(ByteArray(32) { 80 }), listOf(shared, onlyInFirst))
    val second = AddressLookupTableAccount(Pubkey(ByteArray(32) { 81 }), listOf(shared, onlyInSecond))
    val ix = Instruction(
      PROGRAM,
      listOf(AccountMeta.writable(shared), AccountMeta.writable(onlyInFirst), AccountMeta.writable(onlyInSecond)),
      byteArrayOf(1)
    )

    val message = V0MessageCompiler.compile(payer, BLOCKHASH, listOf(ix), listOf(first, second)).message
    val resolved = message.resolveAccountKeys(mapOf(first.key to first, second.key to second))

    assertEquals(resolved.size, resolved.toSet().size, "resolved account keys must be unique")
    assertEquals(3, message.addressTableLookups.sumOf { it.writableIndexes.size })
  }

  private fun hex(value: String): ByteArray {
    require(value.length % 2 == 0) { "hex length must be even" }
    return ByteArray(value.length / 2) { i -> value.substring(2 * i, 2 * i + 2).toInt(16).toByte() }
  }

  private companion object {
    val PROGRAM = Pubkey(ByteArray(32) { 9 })
    val OTHER = Pubkey(ByteArray(32) { 8 })
    val BLOCKHASH: String = Base58.encode(ByteArray(32) { 7 })

    // Generated with @solana/web3.js 1.98.4.
    const val LEGACY_MESSAGE_HEX =
      "0100010479b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664" +
        "0202020202020202020202020202020202020202020202020202020202020202" +
        "0303030303030303030303030303030303030303030303030303030303030303" +
        "0404040404040404040404040404040404040404040404040404040404040404" +
        "0000000000000000000000000000000000000000000000000000000000000000" +
        "010302020103090807"

    const val LEGACY_TX_HEX =
      "012d6f3e0ef7a807a1341f12dfb22fa672b6b8e7c7d626c8f18597e134567d6c37" +
        "d86552e18df6eddde85f6a60af555afafc4962a593127c6fd46309a46e07c305" +
        LEGACY_MESSAGE_HEX

    // Generated with @solana/web3.js 1.98.4.
    const val V0_MESSAGE_HEX =
      "800100010479b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664" +
        "0303030303030303030303030303030303030303030303030303030303030303" +
        "0202020202020202020202020202020202020202020202020202020202020202" +
        "0404040404040404040404040404040404040404040404040404040404040404" +
        "0000000000000000000000000000000000000000000000000000000000000000" +
        "01030201020309080700"

    const val V0_TX_HEX =
      "01847742859319478fa833f7ecf9a7df0ab2e01ec7867ecef904904f4664cfc9db824" +
        "d076eabdf01cb884a030651935d05c8085cf442543b695eb48021fe3f190e" +
        V0_MESSAGE_HEX

    // System transfer; see TransactionV1Test for how it was produced and checked.
    const val V1_TX_HEX =
      "810100010f000000" +
        "0707070707070707070707070707070707070707070707070707070707070707" +
        "0103" +
        "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a" +
        "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c" +
        "0000000000000000000000000000000000000000000000000000000000000000" +
        "e803000000000000" + "c2010000" + "00100000" +
        "02020c00" +
        "0001" + "0200000040420f0000000000" +
        "4731af5d75795bc49cbabd496e4b7dc362ef39ba6b26a13236a7fe119a0622aa" +
        "f15858b31b0b49591ee77180f48a5bbddf97162d4a495add05b288b19d77a907"
  }
}

package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.MessageHeader
import com.selenus.artemis.tx.TransactionVersion
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * v1 transaction codec, checked against two byte-level vectors:
 *
 * - [MAINNET_TX_HEX] is a transaction confirmed on mainnet-beta. Decoding
 *   it, verifying its Ed25519 signature over the decoded message and
 *   re-encoding it to identical bytes proves the layout and what is signed.
 * - [TRANSFER_TX_HEX] is a System transfer built from fixed keys. Compiling
 *   and signing the same inputs here must reproduce it exactly.
 */
class TransactionV1Test {

  // ── Decoding a real transaction ─────────────────────────────────────────

  @Test
  fun `decodes a confirmed mainnet v1 transaction`() {
    val bytes = hex(MAINNET_TX_HEX)
    val tx = TransactionV1.deserialize(bytes)
    val message = tx.message

    assertEquals(MessageHeader(1, 0, 1), message.header)
    assertEquals(4, message.accountKeys.size)
    assertEquals(2, message.instructions.size)
    assertEquals(
      V1TransactionConfig(priorityFeeLamports = 348, computeUnitLimit = 48, loadedAccountsDataSizeLimit = 977),
      message.config
    )
    assertEquals(0x0F, message.config.mask)
    assertNull(message.config.heapSize)
    for (ix in message.instructions) {
      assertEquals(3, ix.programIdIndex)
      assertEquals(2, ix.accountIndexes.size)
      assertEquals(33, ix.data.size)
    }
    assertEquals(264, message.serializedSize)
    assertEquals(328, tx.serializedSize)
  }

  @Test
  fun `re-encodes the mainnet transaction to identical bytes`() {
    val bytes = hex(MAINNET_TX_HEX)
    assertContentEquals(bytes, TransactionV1.deserialize(bytes).serialize())
  }

  @Test
  fun `mainnet signature verifies over the message including the version byte`() {
    val tx = TransactionV1.deserialize(hex(MAINNET_TX_HEX))

    assertTrue(tx.verifySignatures())
    assertTrue(tx.isFullySigned)
    assertEquals(MAINNET_TX_ID, tx.signature)

    // The version byte is part of what is signed.
    val withoutPrefix = tx.message.serialize().copyOfRange(1, 264)
    assertFalse(tx.message.feePayer.verify(tx.signatures[0], withoutPrefix))
  }

  // ── Building ────────────────────────────────────────────────────────────

  @Test
  fun `compiled and signed transfer matches the reference bytes`() {
    val payer = Keypair.fromSeed(hex(PAYER_SEED_HEX))
    assertEquals(PAYER_PUBKEY_HEX, payer.publicKey.bytes.toHex())

    val tx = V1MessageCompiler.compileAndSign(
      feePayer = payer,
      recentBlockhash = BLOCKHASH,
      instructions = listOf(transfer(payer.publicKey, RECIPIENT, 1_000_000)),
      config = V1TransactionConfig(
        priorityFeeLamports = 1000,
        computeUnitLimit = 450,
        loadedAccountsDataSizeLimit = 4096
      )
    )

    assertEquals(172, tx.message.serializedSize)
    assertContentEquals(hex(TRANSFER_TX_HEX), tx.serialize())
    assertTrue(tx.verifySignatures())
  }

  @Test
  fun `unsigned transaction serializes with zeroed signature slots after the message`() {
    val payer = Keypair.fromSeed(hex(PAYER_SEED_HEX))
    val message = V1MessageCompiler.compile(payer.publicKey, BLOCKHASH, listOf(transfer(payer.publicKey, RECIPIENT, 1)))
    val tx = TransactionV1(message)

    val bytes = tx.serialize()
    val messageBytes = message.serialize()

    assertEquals(messageBytes.size + 64, bytes.size)
    assertContentEquals(messageBytes, bytes.copyOfRange(0, messageBytes.size))
    assertContentEquals(ByteArray(64), bytes.copyOfRange(messageBytes.size, bytes.size))
    assertFalse(tx.isFullySigned)
    assertNull(tx.signature)
    assertEquals(listOf(payer.publicKey), tx.missingSigners())
    assertFalse(tx.verifySignatures())
  }

  @Test
  fun `addSignature places an external signature in the signer's slot`() {
    val payer = Keypair.fromSeed(ByteArray(32) { 1 })
    val cosigner = Keypair.fromSeed(ByteArray(32) { 2 })
    val ix = Instruction(
      PROGRAM,
      listOf(AccountMeta.signerAndWritable(payer.publicKey), AccountMeta.signer(cosigner.publicKey)),
      byteArrayOf(1)
    )
    val message = V1MessageCompiler.compile(payer.publicKey, BLOCKHASH, listOf(ix))
    val tx = TransactionV1(message)
    val messageBytes = message.serialize()

    tx.addSignature(cosigner.publicKey, cosigner.sign(messageBytes))
    assertEquals(listOf(payer.publicKey), tx.missingSigners())

    tx.addSignature(payer.publicKey, payer.sign(messageBytes))
    assertTrue(tx.verifySignatures())

    // Slots follow the message: payer first, cosigner second.
    val wire = tx.serialize()
    assertContentEquals(payer.sign(messageBytes), wire.copyOfRange(messageBytes.size, messageBytes.size + 64))
    assertContentEquals(cosigner.sign(messageBytes), wire.copyOfRange(messageBytes.size + 64, wire.size))

    val stranger = Keypair.fromSeed(ByteArray(32) { 3 })
    assertFailsWith<IllegalArgumentException> { tx.addSignature(stranger.publicKey, ByteArray(64)) }
    assertFailsWith<IllegalArgumentException> { TransactionV1(message).sign(stranger) }
  }

  // ── Account ordering ────────────────────────────────────────────────────

  @Test
  fun `accounts are ordered by privilege with the payer first`() {
    val payer = key(1)
    val readonlySigner = key(2)
    val writableSigner = key(3)
    val readonly = key(4)
    val writable = key(5)
    val ix = Instruction(
      PROGRAM,
      listOf(
        AccountMeta.readOnly(readonly),
        AccountMeta.signer(readonlySigner),
        AccountMeta.writable(writable),
        AccountMeta.signerAndWritable(writableSigner)
      ),
      byteArrayOf(7)
    )

    val message = V1MessageCompiler.compile(payer, BLOCKHASH, listOf(ix))

    assertEquals(listOf(payer, writableSigner, readonlySigner, writable, readonly, PROGRAM), message.accountKeys)
    assertEquals(MessageHeader(3, 1, 2), message.header)
    assertContentEquals(byteArrayOf(4, 2, 3, 1), message.instructions[0].accountIndexes)
    assertEquals(5, message.instructions[0].programIdIndex)

    assertTrue(message.isSigner(1) && message.isWritable(1))
    assertTrue(message.isSigner(2) && !message.isWritable(2))
    assertTrue(!message.isSigner(3) && message.isWritable(3))
    assertTrue(!message.isSigner(4) && !message.isWritable(4))
  }

  @Test
  fun `an account named twice keeps its strongest privileges`() {
    val payer = key(1)
    val shared = key(2)
    val first = Instruction(PROGRAM, listOf(AccountMeta.readOnly(shared)), byteArrayOf(1))
    val second = Instruction(PROGRAM, listOf(AccountMeta.signerAndWritable(shared)), byteArrayOf(2))

    val message = V1MessageCompiler.compile(payer, BLOCKHASH, listOf(first, second))

    assertEquals(listOf(payer, shared, PROGRAM), message.accountKeys)
    assertEquals(MessageHeader(2, 0, 1), message.header)
  }

  // ── Compute budget handling ─────────────────────────────────────────────

  @Test
  fun `compute budget instructions move into the header`() {
    val payer = key(1)
    val budget = ComputeBudgetSettings(
      computeUnitLimit = 300_000,
      computeUnitPrice = 5_000,
      heapSize = 64 * 1024,
      loadedAccountsDataSizeLimit = 100_000
    )
    val instructions = budget.toInstructions() + transfer(payer, RECIPIENT, 10)

    val message = V1MessageCompiler.compile(payer, BLOCKHASH, instructions)

    assertEquals(1, message.instructions.size)
    assertFalse(message.accountKeys.contains(ComputeBudgetSettings.COMPUTE_BUDGET_PROGRAM_ID))
    assertEquals(
      V1TransactionConfig(
        // 5,000 micro-lamports x 300,000 units = 1,500 lamports
        priorityFeeLamports = 1_500,
        computeUnitLimit = 300_000,
        loadedAccountsDataSizeLimit = 100_000,
        heapSize = 64 * 1024
      ),
      message.config
    )
  }

  @Test
  fun `explicit config overrides inline compute budget instructions`() {
    val payer = key(1)
    val instructions = ComputeBudgetSettings(computeUnitLimit = 300_000, computeUnitPrice = 5_000).toInstructions() +
      transfer(payer, RECIPIENT, 10)

    val message = V1MessageCompiler.compile(
      payer, BLOCKHASH, instructions,
      config = V1TransactionConfig(priorityFeeLamports = 42, computeUnitLimit = 9_000)
    )

    assertEquals(42L, message.config.priorityFeeLamports)
    assertEquals(9_000L, message.config.computeUnitLimit)
  }

  @Test
  fun `missing limits are filled so the transaction can execute`() {
    val payer = key(1)
    val two = listOf(transfer(payer, RECIPIENT, 1), transfer(payer, RECIPIENT, 2))

    val message = V1MessageCompiler.compile(payer, BLOCKHASH, two)

    assertEquals(400_000L, message.config.computeUnitLimit)
    assertEquals(V1TransactionConfig.MAX_LOADED_ACCOUNTS_DATA_SIZE, message.config.loadedAccountsDataSizeLimit)
    assertNull(message.config.priorityFeeLamports)
    assertTrue(message.config.hasExecutionLimits)
  }

  @Test
  fun `a price without a limit is converted using the default limit`() {
    val payer = key(1)

    val message = V1MessageCompiler.compile(
      payer, BLOCKHASH, listOf(transfer(payer, RECIPIENT, 1)), computeUnitPrice = 1_000
    )

    // 1,000 micro-lamports x 200,000 units = 200 lamports
    assertEquals(200L, message.config.priorityFeeLamports)
  }

  @Test
  fun `compiling without limits is rejected when defaults are turned off`() {
    val payer = key(1)
    val error = assertFailsWith<IllegalArgumentException> {
      V1MessageCompiler.compile(
        payer, BLOCKHASH, listOf(transfer(payer, RECIPIENT, 1)), fillDefaultLimits = false
      )
    }
    assertTrue(error.message!!.contains("computeUnitLimit"))
  }

  @Test
  fun `malformed compute budget instructions are left in place`() {
    val payer = key(1)
    val malformed = Instruction(ComputeBudgetSettings.COMPUTE_BUDGET_PROGRAM_ID, emptyList(), byteArrayOf(2, 1))

    val extraction = ComputeBudgetSettings.extract(listOf(malformed, transfer(payer, RECIPIENT, 1)))

    assertTrue(extraction.settings.isEmpty)
    assertEquals(2, extraction.instructions.size)
  }

  @Test
  fun `priority fee conversion rounds up and inverts`() {
    assertEquals(0L, V1TransactionConfig.priorityFeeFromPrice(0, 200_000))
    assertEquals(1L, V1TransactionConfig.priorityFeeFromPrice(1, 1))
    assertEquals(200L, V1TransactionConfig.priorityFeeFromPrice(1_000, 200_000))
    assertEquals(201L, V1TransactionConfig.priorityFeeFromPrice(1_001, 200_000))
    assertEquals(1_000L, V1TransactionConfig.priceFromPriorityFee(200, 200_000))
    assertEquals(0L, V1TransactionConfig.priceFromPriorityFee(200, 0))
    assertFailsWith<ArithmeticException> {
      V1TransactionConfig.priorityFeeFromPrice(Long.MAX_VALUE, 1_400_000)
    }
  }

  @Test
  fun `v1 config converts back to compute budget instructions for a v0 fallback`() {
    val config = V1TransactionConfig(
      priorityFeeLamports = 1_500,
      computeUnitLimit = 300_000,
      loadedAccountsDataSizeLimit = 100_000,
      heapSize = 64 * 1024
    )

    val settings = ComputeBudgetSettings.fromV1Config(config)

    assertEquals(5_000L, settings.computeUnitPrice)
    assertEquals(settings, ComputeBudgetSettings.extract(settings.toInstructions()).settings)
    assertEquals(config, settings.toV1Config())
  }

  // ── Strict decoding ─────────────────────────────────────────────────────

  @Test
  fun `rejects config mask bits the format does not define`() {
    for (bit in listOf(5, 31)) {
      val bytes = hex(TRANSFER_TX_HEX)
      val mask = 0x0F or (1 shl bit)
      for (i in 0 until 4) bytes[4 + i] = ((mask ushr (8 * i)) and 0xFF).toByte()
      val error = assertFailsWith<IllegalArgumentException> { TransactionV1.deserialize(bytes) }
      assertTrue(error.message!!.contains("mask"), "bit $bit: ${error.message}")
    }
  }

  @Test
  fun `rejects a half-set priority fee mask`() {
    for (mask in listOf(0b01, 0b10, 0b1101)) {
      val bytes = hex(TRANSFER_TX_HEX)
      bytes[4] = mask.toByte()
      assertFailsWith<IllegalArgumentException> { TransactionV1.deserialize(bytes) }
    }
  }

  @Test
  fun `rejects trailing bytes after the last signature`() {
    val bytes = hex(TRANSFER_TX_HEX) + byteArrayOf(0)
    val error = assertFailsWith<IllegalArgumentException> { TransactionV1.deserialize(bytes) }
    assertTrue(error.message!!.contains("trailing"))
    assertFailsWith<IllegalArgumentException> { WireTransaction.decode(bytes) }
  }

  @Test
  fun `rejects truncated input at every length`() {
    val bytes = hex(TRANSFER_TX_HEX)
    for (length in 0 until bytes.size) {
      assertFailsWith<IllegalArgumentException>("length $length") {
        TransactionV1.deserialize(bytes.copyOfRange(0, length))
      }
    }
  }

  @Test
  fun `rejects a non v1 version byte`() {
    val bytes = hex(TRANSFER_TX_HEX)
    bytes[0] = 0x80.toByte()
    assertFailsWith<IllegalArgumentException> { TransactionV1.deserialize(bytes) }
    bytes[0] = 0x82.toByte()
    assertFailsWith<IllegalArgumentException> { TransactionVersion.detect(bytes) }
  }

  // ── Validation against protocol limits ──────────────────────────────────

  @Test
  fun `validation reports accounts over the limit`() {
    val payer = key(1)
    val metas = (0 until 70).map { AccountMeta.readOnly(Pubkey(ByteArray(32) { i -> if (i == 0) 100 else it.toByte() })) }
    val ix = Instruction(PROGRAM, metas, byteArrayOf(1))

    val error = assertFailsWith<IllegalArgumentException> { V1MessageCompiler.compile(payer, BLOCKHASH, listOf(ix)) }
    assertTrue(error.message!!.contains("exceeds the limit of 64"), error.message)

    // The same message is fine once the account limit is raised.
    val raised = V1Limits.CURRENT.copy(maxAccounts = 96)
    val message = V1MessageCompiler.compile(payer, BLOCKHASH, listOf(ix), limits = raised)
    assertEquals(72, message.accountKeys.size)
  }

  @Test
  fun `validation reports a transaction over the size limit`() {
    val payer = key(1)
    val big = Instruction(PROGRAM, emptyList(), ByteArray(4100))

    val error = assertFailsWith<IllegalArgumentException> { V1MessageCompiler.compile(payer, BLOCKHASH, listOf(big)) }
    assertTrue(error.message!!.contains("4096"), error.message)
  }

  @Test
  fun `a v1 transaction carries what does not fit in a v0 packet`() {
    val payer = Keypair.fromSeed(ByteArray(32) { 1 })
    val big = Instruction(PROGRAM, listOf(AccountMeta.writable(RECIPIENT)), ByteArray(3000) { it.toByte() })

    val tx = V1MessageCompiler.compileAndSign(payer, emptyList(), BLOCKHASH, listOf(big))

    assertTrue(tx.serializedSize > 1232)
    assertTrue(tx.serializedSize <= 4096)
    val decoded = TransactionV1.deserialize(tx.serialize())
    assertContentEquals(big.data, decoded.message.instructions[0].data)
    assertTrue(decoded.verifySignatures())
  }

  @Test
  fun `validation reports structural problems in a hand-built message`() {
    val a = key(1)
    val message = MessageV1(
      header = MessageHeader(1, 1, 0),
      config = V1TransactionConfig(computeUnitLimit = 1, loadedAccountsDataSizeLimit = 1, heapSize = 1000),
      recentBlockhash = BLOCKHASH,
      accountKeys = listOf(a, a),
      instructions = listOf(com.selenus.artemis.tx.CompiledInstruction(0, byteArrayOf(9), byteArrayOf()))
    )

    val problems = message.problems()

    assertTrue(problems.any { it.contains("fee payer must be writable") })
    assertTrue(problems.any { it.contains("listed more than once") })
    assertTrue(problems.any { it.contains("uses the fee payer as its program") })
    assertTrue(problems.any { it.contains("account index that is out of range") })
    assertTrue(problems.any { it.contains("heapSize") })
  }

  // ── Helpers ─────────────────────────────────────────────────────────────

  private fun key(fill: Int): Pubkey = Pubkey(ByteArray(32) { fill.toByte() })

  private fun transfer(from: Pubkey, to: Pubkey, lamports: Long): Instruction {
    val data = ByteArray(12)
    data[0] = 2
    for (i in 0 until 8) data[4 + i] = ((lamports shr (8 * i)) and 0xFF).toByte()
    return Instruction(
      SYSTEM_PROGRAM,
      listOf(AccountMeta.signerAndWritable(from), AccountMeta.writable(to)),
      data
    )
  }

  private fun hex(value: String): ByteArray {
    require(value.length % 2 == 0) { "hex length must be even" }
    return ByteArray(value.length / 2) { i -> value.substring(2 * i, 2 * i + 2).toInt(16).toByte() }
  }

  private fun ByteArray.toHex(): String = joinToString("") { (it.toInt() and 0xFF).toString(16).padStart(2, '0') }

  private companion object {
    val SYSTEM_PROGRAM = Pubkey(ByteArray(32))
    val PROGRAM = Pubkey(ByteArray(32) { 9 })

    /** Blockhash of 32 bytes of 0x07. */
    val BLOCKHASH: String = Base58.encode(ByteArray(32) { 7 })

    // RFC 8032 section 7.1 test 1 secret key and public key.
    const val PAYER_SEED_HEX = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"
    const val PAYER_PUBKEY_HEX = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"

    // RFC 8032 section 7.1 test 2 public key.
    val RECIPIENT = Pubkey(
      ByteArray(32) { i ->
        "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c".substring(2 * i, 2 * i + 2).toInt(16).toByte()
      }
    )

    /**
     * System transfer of 1,000,000 lamports, priority fee 1,000 lamports,
     * 450 compute units, 4,096 bytes of loaded account data. Accepted by
     * `simulateTransaction` with signature verification on.
     */
    const val TRANSFER_TX_HEX =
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

    /** Mainnet-beta, slot 477730746. */
    const val MAINNET_TX_ID =
      "62MGjpe1zibHizngPgg74PamNejN8ny15RzcjXukwpSE21K3zPStmFpqRkVK5tX7KDxuABeqtpcsh4TTxrpoa1kZ"

    const val MAINNET_TX_HEX =
      "810100010f000000" +
        "1a695f75df0221e2b7cfceb548c5a360f557fc9ef84434aa334f6dc1b22f87b2" +
        "0204" +
        "c319cdc5ffffffffc592784759720de2dee78810e1d599b7309f30dc953afaef" +
        "25ed0b64ba422c69040f6e044e7d6c5e2ba0a7c42f3a1c785372533a5aa51c8b" +
        "67a92b8601a5dee9c94d0664e42387fc9223acdc9fff03089b1d7277ef8902c2" +
        "096819f64a02f757247a1e27336863988d6ca813da311c27f95995276b9051e8" +
        "5c01000000000000" + "30000000" + "d1030000" +
        "03022100" + "03022100" +
        "00012e92d107000000005399d10700000000b997791c40420f001e5e9645a2010000ff" +
        "00029b71670300000000f277670300000000b997791c8d420f001e5e9645a2010000ff" +
        "fb3fae63469d86a671a3de30bbe5388df28087d75bd8a21f8735dd917e930991" +
        "d35fa63eca2f351f17226c509075c5c4171f3406d70e5158be7246016ca95806"
  }
}

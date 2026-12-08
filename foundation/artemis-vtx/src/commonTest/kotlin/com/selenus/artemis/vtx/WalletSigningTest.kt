package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class WalletSigningTest {

  private val payer = Keypair.fromSeed(ByteArray(32) { 1 })
  private val cosigner = Keypair.fromSeed(ByteArray(32) { 2 })
  private val blockhash = Pubkey(ByteArray(32) { 7 }).toBase58()
  private val system = Pubkey.fromBase58("11111111111111111111111111111111")

  private fun transfer(from: Pubkey, lamports: Long = 5): Instruction {
    val data = ByteArray(12)
    data[0] = 2
    for (i in 0 until 8) data[4 + i] = ((lamports shr (8 * i)) and 0xFF).toByte()
    return Instruction(system, listOf(AccountMeta.signerAndWritable(from), AccountMeta.writable(Pubkey(ByteArray(32) { 9 }))), data)
  }

  private fun v1(vararg ixs: Instruction): WireTransaction =
    WireTransaction.unsigned(V1MessageCompiler.compile(payer.publicKey, blockhash, ixs.toList()))

  private fun v0(vararg ixs: Instruction): WireTransaction =
    WireTransaction.unsigned(V0MessageCompiler.compile(payer, blockhash, ixs.toList(), emptyList()).message)

  @Test
  fun `a signed transaction with the same message is merged and verified`() {
    for (unsigned in listOf(v0(transfer(payer.publicKey)), v1(transfer(payer.publicKey)))) {
      val response = unsigned.signedBy(listOf(payer)).serialize()
      val accepted = WalletSigning.accept(unsigned, response)
      assertTrue(accepted.verifySignatures())
      assertContentEquals(unsigned.messageBytes, accepted.messageBytes)
    }
  }

  @Test
  fun `compiled messages preserve cosigner slots for every wire format`() {
    val instructions = listOf(transfer(payer.publicKey), transfer(cosigner.publicKey))
    val legacy = WireTransaction.unsigned(com.selenus.artemis.tx.Transaction(
      payer.publicKey, blockhash, instructions
    ).compileMessage())
    for (message in listOf(legacy, v0(*instructions.toTypedArray()), v1(*instructions.toTypedArray()))) {
      val prior = cosigner.sign(message.messageBytes)
      val prepared = WalletSigning.preparePartialSigning(
        message.messageBytes, mapOf(payer.publicKey to null, cosigner.publicKey to prior), payer.publicKey
      )
      assertContentEquals(message.messageBytes, prepared.messageBytes)
      assertContentEquals(prior, prepared.signatures[prepared.signerKeys.indexOf(cosigner.publicKey)])
      val response = prepared.signedBy(listOf(payer)).serialize()
      assertContentEquals(payer.sign(message.messageBytes),
        WalletSigning.signatureForSigner(prepared, response, payer.publicKey))
      assertFailsWith<IllegalStateException> { WalletSigning.signatureForSigner(prepared, prior, payer.publicKey) }
      assertFailsWith<IllegalStateException> { WalletSigning.signatureForSigner(prepared, prepared.serialize(), payer.publicKey) }
    }
  }

  @Test
  fun `partial signing rejects missing slots invalid cosignatures and message substitution`() {
    val tx = v1(transfer(payer.publicKey), transfer(cosigner.publicKey))
    assertFailsWith<IllegalArgumentException> {
      WalletSigning.preparePartialSigning(tx.messageBytes, mapOf(payer.publicKey to null), payer.publicKey)
    }
    assertFailsWith<IllegalStateException> {
      WalletSigning.preparePartialSigning(tx.messageBytes,
        mapOf(payer.publicKey to null, cosigner.publicKey to ByteArray(64) { 3 }), payer.publicKey)
    }
    val replacement = v1(transfer(payer.publicKey, 100), transfer(cosigner.publicKey)).signedBy(listOf(payer))
    assertFailsWith<WalletMessageChangedException> {
      WalletSigning.signatureForSigner(tx, replacement.serialize(), payer.publicKey)
    }
  }

  @Test
  fun `compiled signing refuses malformed account layouts before wallet approval`() {
    val legacy = com.selenus.artemis.tx.Transaction(
      payer.publicKey, blockhash, listOf(transfer(payer.publicKey))
    ).compileMessage()
    val badIndex = legacy.copy(instructions = legacy.instructions.map {
      it.copy(accountIndexes = byteArrayOf(255.toByte()))
    })
    val duplicate = legacy.copy(accountKeys = legacy.accountKeys + legacy.accountKeys.last())
    for (message in listOf(badIndex, duplicate)) {
      assertFailsWith<IllegalArgumentException> {
        WalletSigning.preparePartialSigning(message.serialize(), mapOf(payer.publicKey to null), payer.publicKey)
      }
    }
    val noBudget = (v1(transfer(payer.publicKey)) as WireTransaction.V1).message.copy(config = V1TransactionConfig.NONE)
    assertFailsWith<IllegalArgumentException> {
      WalletSigning.preparePartialSigning(noBudget.serialize(), mapOf(payer.publicKey to null), payer.publicKey)
    }
  }

  @Test
  fun `a bare signature is placed in the slot of the key it verifies for`() {
    val unsigned = v1(transfer(payer.publicKey), transfer(cosigner.publicKey))
    val afterCosigner = WalletSigning.accept(unsigned, cosigner.sign(unsigned.messageBytes))
    assertEquals(listOf(payer.publicKey), afterCosigner.missingSigners())

    val complete = WalletSigning.accept(afterCosigner, payer.sign(unsigned.messageBytes))
    assertTrue(complete.verifySignatures())
  }

  @Test
  fun `a signature over the serialized transaction is refused with the reason`() {
    for (unsigned in listOf(v0(transfer(payer.publicKey)), v1(transfer(payer.publicKey)))) {
      val wrong = payer.sign(unsigned.serialize())
      val error = assertFailsWith<IllegalStateException> { WalletSigning.accept(unsigned, wrong) }
      assertTrue(error.message!!.contains("instead of its message"), error.message)
    }
  }

  @Test
  fun `a transaction carrying a signature that does not verify is refused`() {
    val unsigned = v1(transfer(payer.publicKey))
    val forged = unsigned.withSignature(payer.publicKey, ByteArray(64) { 3 }).serialize()
    assertFailsWith<IllegalStateException> { WalletSigning.accept(unsigned, forged) }
  }

  @Test
  fun `a transaction the wallet changed is rejected unless explicitly authorized`() {
    val unsigned = v1(transfer(payer.publicKey, 5))
    val changed = v1(transfer(payer.publicKey, 5), transfer(payer.publicKey, 1)).signedBy(listOf(payer))

    assertFailsWith<WalletMessageChangedException> { WalletSigning.accept(unsigned, changed.serialize()) }
    assertFailsWith<WalletMessageChangedException> {
      WalletSigning.accept(unsigned, changed.serialize()) { _, _ -> false }
    }
    val accepted = WalletSigning.accept(unsigned, changed.serialize()) { original, returned ->
      original.messageBytes.contentEquals(unsigned.messageBytes) &&
        returned.messageBytes.contentEquals(changed.messageBytes)
    }
    assertTrue(WalletSigning.wasModified(unsigned, accepted))
    assertEquals(2, accepted.instructions.size)
    assertTrue(accepted.verifySignatures())
  }

  @Test
  fun `a valid detached signature does not hide an invalid existing signature`() {
    val unsigned = v1(transfer(payer.publicKey), transfer(cosigner.publicKey))
    val forged = unsigned.withSignature(cosigner.publicKey, ByteArray(64) { 3 })
    assertFailsWith<IllegalStateException> {
      WalletSigning.accept(forged, payer.sign(unsigned.messageBytes))
    }
  }

  @Test
  fun `a fully signed replacement with a different payer is rejected`() {
    val unsigned = v1(transfer(payer.publicKey))
    val replacement = WireTransaction.unsigned(
      V1MessageCompiler.compile(cosigner.publicKey, blockhash, listOf(transfer(cosigner.publicKey)))
    ).signedBy(listOf(cosigner))
    assertTrue(replacement.verifySignatures())
    assertFailsWith<WalletMessageChangedException> {
      WalletSigning.accept(unsigned, replacement.serialize())
    }
  }

  @Test
  fun `bytes that are neither a signature nor a transaction are refused`() {
    val unsigned = v1(transfer(payer.publicKey))
    assertFailsWith<IllegalStateException> { WalletSigning.accept(unsigned, ByteArray(10)) }
  }

  @Test
  fun `bare messages are not mistaken for transactions`() {
    val legacyMessage = com.selenus.artemis.tx.Transaction(
      feePayer = payer.publicKey, recentBlockhash = blockhash, instructions = listOf(transfer(payer.publicKey))
    ).compileMessage().serialize()
    val v0Message = v0(transfer(payer.publicKey)).messageBytes
    val v1Message = v1(transfer(payer.publicKey)).messageBytes

    assertNull(WalletSigning.transactionOrNull(legacyMessage))
    assertNull(WalletSigning.transactionOrNull(v0Message))
    assertNull(WalletSigning.transactionOrNull(v1Message))
    assertNull(WalletSigning.transactionOrNull("hello".encodeToByteArray()))
    assertNotNull(WalletSigning.transactionOrNull(v1(transfer(payer.publicKey)).serialize()))
  }

  @Test
  fun `sign returns a signed transaction for a transaction and a signature for anything else`() {
    val unsigned = v1(transfer(payer.publicKey))
    val signed = WireTransaction.decode(WalletSigning.sign(unsigned.serialize(), payer))
    assertTrue(signed.verifySignatures())

    val message = "off-chain".encodeToByteArray()
    assertContentEquals(payer.sign(message), WalletSigning.sign(message, payer))
    assertFailsWith<IllegalArgumentException> { WalletSigning.sign(unsigned.serialize(), cosigner) }
  }
}

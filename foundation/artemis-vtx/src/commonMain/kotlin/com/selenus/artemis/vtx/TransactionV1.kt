package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer

/**
 * A v1 transaction: the message followed by one 64-byte signature per
 * required signer.
 *
 * Differences from legacy and v0 that matter to callers:
 *
 * - The message comes first and the signatures last, with no count prefix.
 *   Code that patches a signature into serialized bytes must write at
 *   `messageLength + 64 * index`, not at offset 1. Use [addSignature].
 * - The transaction id is still the first signature, which now sits after
 *   the message. Use [signature].
 * - The size limit is 4096 bytes, and there are no address lookup tables.
 *
 * Signature slots always exist, one per required signer; an unsigned slot
 * holds 64 zero bytes. That is the layout wallets expect when asked to
 * sign, so [serialize] works before, during and after signing.
 */
class TransactionV1(
  val message: MessageV1,
  signatures: List<ByteArray> = emptyList()
) {
  /** One slot per required signer, in the order of `message.signerKeys`. */
  val signatures: MutableList<ByteArray>

  init {
    val required = message.header.numRequiredSignatures
    require(signatures.isEmpty() || signatures.size == required) {
      "Expected $required signatures (from the header), got ${signatures.size}"
    }
    for (sig in signatures) require(sig.size == SIGNATURE_LENGTH) { "Signature must be 64 bytes" }
    this.signatures = if (signatures.isEmpty()) {
      MutableList(required) { ByteArray(SIGNATURE_LENGTH) }
    } else {
      signatures.map { it.copyOf() }.toMutableList()
    }
  }

  /**
   * Sign with every signer given. Slots for signers that are not provided
   * are left as they are, so this also serves partial signing.
   *
   * @throws IllegalArgumentException if a signer is not required by the message.
   */
  fun sign(signers: List<Signer>): TransactionV1 {
    val messageBytes = message.serialize()
    val required = message.signerKeys
    for (signer in signers) {
      val index = required.indexOf(signer.publicKey)
      require(index >= 0) {
        "Signer ${signer.publicKey.toBase58()} is not a required signer for this message"
      }
      val sig = signer.sign(messageBytes)
      require(sig.size == SIGNATURE_LENGTH) { "Signer returned ${sig.size} bytes, expected 64" }
      signatures[index] = sig
    }
    return this
  }

  fun sign(vararg signers: Signer): TransactionV1 = sign(signers.toList())

  /**
   * Place a signature produced elsewhere (a wallet, a hardware device, a
   * co-signer) into the slot that belongs to [publicKey].
   */
  fun addSignature(publicKey: Pubkey, signature: ByteArray): TransactionV1 {
    require(signature.size == SIGNATURE_LENGTH) { "Signature must be 64 bytes" }
    val index = message.signerKeys.indexOf(publicKey)
    require(index >= 0) {
      "Public key ${publicKey.toBase58()} is not a required signer for this message"
    }
    signatures[index] = signature.copyOf()
    return this
  }

  /** Required signers whose slot is still empty. */
  fun missingSigners(): List<Pubkey> =
    message.signerKeys.filterIndexed { i, _ -> signatures[i].all { it == 0.toByte() } }

  /** True when every required signer has a non-empty signature. */
  val isFullySigned: Boolean get() = missingSigners().isEmpty()

  /** The transaction id: the fee payer's signature in base58, or null before it signs. */
  val signature: String?
    get() = signatures.firstOrNull()?.takeIf { sig -> sig.any { it != 0.toByte() } }?.let { Base58.encode(it) }

  /**
   * Check every signature against the message bytes. Returns false if any
   * slot is empty or does not verify.
   */
  fun verifySignatures(): Boolean {
    val messageBytes = message.serialize()
    val required = message.signerKeys
    if (required.isEmpty()) return false
    for ((i, key) in required.withIndex()) {
      if (!key.verify(signatures[i], messageBytes)) return false
    }
    return true
  }

  /**
   * Serialize to wire bytes: message, then signatures. Unsigned slots are
   * written as zeros.
   */
  fun serialize(): ByteArray {
    val messageBytes = message.serialize()
    val out = ByteArray(messageBytes.size + SIGNATURE_LENGTH * signatures.size)
    messageBytes.copyInto(out, 0)
    var pos = messageBytes.size
    for (sig in signatures) {
      sig.copyInto(out, pos)
      pos += SIGNATURE_LENGTH
    }
    return out
  }

  /** Size in bytes of [serialize]'s output. */
  val serializedSize: Int get() = message.transactionSize

  fun toBase64(): String = PlatformBase64.encode(serialize())

  companion object {
    const val SIGNATURE_LENGTH: Int = 64

    /**
     * Decode a v1 transaction.
     *
     * Strict by design: the bytes must be exactly one message followed by
     * exactly the number of signatures its header declares. Input that is
     * short, or that carries anything after the last signature, is rejected.
     */
    fun deserialize(bytes: ByteArray): TransactionV1 {
      val decoded = MessageV1.decode(bytes, 0)
      val message = decoded.message
      val required = message.header.numRequiredSignatures
      val expected = decoded.length + SIGNATURE_LENGTH * required
      require(bytes.size >= expected) {
        "v1 transaction truncated in signatures: need $expected bytes, got ${bytes.size}"
      }
      require(bytes.size == expected) {
        "v1 transaction has ${bytes.size - expected} trailing bytes after the last signature"
      }
      val signatures = ArrayList<ByteArray>(required)
      var pos = decoded.length
      repeat(required) {
        signatures.add(bytes.copyOfRange(pos, pos + SIGNATURE_LENGTH))
        pos += SIGNATURE_LENGTH
      }
      return TransactionV1(message, signatures)
    }

    /** Alias for [deserialize]. */
    fun from(bytes: ByteArray): TransactionV1 = deserialize(bytes)

    fun fromBase64(base64: String): TransactionV1 = deserialize(PlatformBase64.decode(base64))
  }
}

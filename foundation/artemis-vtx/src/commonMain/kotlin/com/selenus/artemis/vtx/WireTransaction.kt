package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer
import com.selenus.artemis.tx.CompiledInstruction
import com.selenus.artemis.tx.Message
import com.selenus.artemis.tx.MessageHeader
import com.selenus.artemis.tx.TransactionVersion

/**
 * A serialized transaction of any format, decoded without changing a byte.
 *
 * Bytes arrive from many places: a wallet returning a signed payload, a
 * swap API, a Solana Pay or Actions endpoint, `getTransaction`. They may be
 * legacy, v0 or v1, and the three formats do not even agree on where the
 * signatures are. [decode] works out the format and returns one type with
 * the same accessors for all of them, so calling code does not branch on
 * version to find the fee payer, add a signature, or read the instructions.
 *
 * The original message bytes are kept and reused by [serialize]. Decoding
 * and re-serializing a signed transaction therefore never invalidates its
 * signatures, which re-compiling from instructions can.
 */
sealed class WireTransaction {
  abstract val version: TransactionVersion

  /** The exact bytes the signers signed. */
  abstract val messageBytes: ByteArray

  /** One 64-byte slot per required signer; an unsigned slot is all zeros. */
  abstract val signatures: List<ByteArray>

  abstract val header: MessageHeader

  /** Accounts listed in the message itself. For v0 this excludes accounts loaded from lookup tables. */
  abstract val staticAccountKeys: List<Pubkey>

  /** Recent blockhash or durable nonce, base58. */
  abstract val recentBlockhash: String

  abstract val instructions: List<CompiledInstruction>

  /** Lookup tables referenced by the message. Empty for legacy and v1. */
  open val addressTableLookups: List<AddressTableLookup> get() = emptyList()

  /**
   * Resource and fee settings. For v1 these are read from the header; for
   * legacy and v0 they are collected from ComputeBudget instructions.
   */
  abstract val computeBudget: ComputeBudgetSettings

  val feePayer: Pubkey get() = staticAccountKeys.first()

  /** Accounts that must sign, in signature order. */
  val signerKeys: List<Pubkey> get() = staticAccountKeys.take(header.numRequiredSignatures)

  /** Required signers whose slot is still empty. */
  fun missingSigners(): List<Pubkey> =
    signerKeys.filterIndexed { i, _ -> i >= signatures.size || signatures[i].all { it == 0.toByte() } }

  val isFullySigned: Boolean get() = signerKeys.isNotEmpty() && missingSigners().isEmpty()

  /** The transaction id: the fee payer's signature in base58, or null before it signs. */
  val signature: String?
    get() = signatures.firstOrNull()?.takeIf { sig -> sig.any { it != 0.toByte() } }?.let { Base58.encode(it) }

  /** Check every signature against [messageBytes]. False if any slot is empty or wrong. */
  fun verifySignatures(): Boolean {
    val keys = signerKeys
    if (keys.isEmpty() || signatures.size != keys.size) return false
    for ((i, key) in keys.withIndex()) {
      if (!key.verify(signatures[i], messageBytes)) return false
    }
    return true
  }

  /** True when any instruction invokes [programId]. Only programs in the static keys are visible. */
  fun invokes(programId: Pubkey): Boolean =
    instructions.any { staticAccountKeys.getOrNull(it.programIdIndex) == programId }

  /** A copy with [signature] placed in the slot that belongs to [publicKey]. */
  fun withSignature(publicKey: Pubkey, signature: ByteArray): WireTransaction {
    require(signature.size == SIGNATURE_LENGTH) { "Signature must be 64 bytes" }
    val index = signerKeys.indexOf(publicKey)
    require(index >= 0) { "Public key ${publicKey.toBase58()} is not a required signer for this transaction" }
    val slots = paddedSignatures()
    slots[index] = signature.copyOf()
    return withSignatures(slots)
  }

  /** A copy signed by every signer in [signers] that the message requires. Others are ignored. */
  fun signedBy(signers: List<Signer>): WireTransaction {
    val keys = signerKeys
    val slots = paddedSignatures()
    for (signer in signers) {
      val index = keys.indexOf(signer.publicKey)
      if (index >= 0) slots[index] = signer.sign(messageBytes)
    }
    return withSignatures(slots)
  }

  /** Wire bytes in the envelope this format uses. */
  fun serialize(): ByteArray {
    val slots = paddedSignatures()
    return if (version.signaturesFirst) {
      // Signature counts are below 128, so the compact-u16 prefix is one byte.
      val out = ByteArray(1 + SIGNATURE_LENGTH * slots.size + messageBytes.size)
      out[0] = slots.size.toByte()
      var pos = 1
      for (sig in slots) {
        sig.copyInto(out, pos)
        pos += SIGNATURE_LENGTH
      }
      messageBytes.copyInto(out, pos)
      out
    } else {
      val out = ByteArray(messageBytes.size + SIGNATURE_LENGTH * slots.size)
      messageBytes.copyInto(out, 0)
      var pos = messageBytes.size
      for (sig in slots) {
        sig.copyInto(out, pos)
        pos += SIGNATURE_LENGTH
      }
      out
    }
  }

  fun toBase64(): String = PlatformBase64.encode(serialize())

  /** Serialized size, and whether it fits the limit for this format. */
  val serializedSize: Int
    get() = messageBytes.size + SIGNATURE_LENGTH * header.numRequiredSignatures +
      (if (version.signaturesFirst) 1 else 0)

  val fitsSizeLimit: Boolean get() = serializedSize <= version.maxTransactionSize

  /**
   * Replace every signature slot in native signer order. A null entry becomes
   * an empty slot. This copies each supplied signature once and retains the
   * compiled message. It does not attest that a historical signature verifies.
   */
  fun withSignatureSlots(slots: List<ByteArray?>): WireTransaction {
    require(slots.size == header.numRequiredSignatures) { "Signature slots must match the message header" }
    return withOwnedSignatureSlots(slots.map { signature ->
      if (signature == null) ByteArray(SIGNATURE_LENGTH) else {
        require(signature.size == SIGNATURE_LENGTH) { "Signature must be 64 bytes" }
        signature.copyOf()
      }
    })
  }

  /** Internal fast path: the caller owns a complete, validated set of slots. */
  internal fun withOwnedSignatureSlots(slots: List<ByteArray>): WireTransaction {
    require(slots.size == header.numRequiredSignatures && slots.all { it.size == SIGNATURE_LENGTH })
    return withSignatures(slots)
  }

  protected abstract fun withSignatures(signatures: List<ByteArray>): WireTransaction

  private fun paddedSignatures(): MutableList<ByteArray> {
    val required = header.numRequiredSignatures
    return MutableList(required) { i -> signatures.getOrNull(i) ?: ByteArray(SIGNATURE_LENGTH) }
  }

  class Legacy internal constructor(
    val message: Message,
    override val messageBytes: ByteArray,
    override val signatures: List<ByteArray>
  ) : WireTransaction() {
    override val version: TransactionVersion get() = TransactionVersion.LEGACY
    override val header: MessageHeader get() = message.header
    override val staticAccountKeys: List<Pubkey> get() = message.accountKeys
    override val recentBlockhash: String get() = message.recentBlockhash
    override val instructions: List<CompiledInstruction> get() = message.instructions
    override val computeBudget: ComputeBudgetSettings by lazy { inlineBudget(staticAccountKeys, instructions) }
    override fun withSignatures(signatures: List<ByteArray>): WireTransaction =
      Legacy(message, messageBytes, signatures)
  }

  class V0 internal constructor(
    val message: MessageV0,
    override val messageBytes: ByteArray,
    override val signatures: List<ByteArray>
  ) : WireTransaction() {
    override val version: TransactionVersion get() = TransactionVersion.V0
    override val header: MessageHeader get() = message.header
    override val staticAccountKeys: List<Pubkey> get() = message.staticAccountKeys
    override val recentBlockhash: String get() = message.recentBlockhash
    override val instructions: List<CompiledInstruction> get() = message.instructions
    override val addressTableLookups: List<AddressTableLookup> get() = message.addressTableLookups
    override val computeBudget: ComputeBudgetSettings by lazy { inlineBudget(staticAccountKeys, instructions) }
    override fun withSignatures(signatures: List<ByteArray>): WireTransaction =
      V0(message, messageBytes, signatures)
  }

  class V1 internal constructor(
    val message: MessageV1,
    override val messageBytes: ByteArray,
    override val signatures: List<ByteArray>
  ) : WireTransaction() {
    override val version: TransactionVersion get() = TransactionVersion.V1
    override val header: MessageHeader get() = message.header
    override val staticAccountKeys: List<Pubkey> get() = message.accountKeys
    override val recentBlockhash: String get() = message.recentBlockhash
    override val instructions: List<CompiledInstruction> get() = message.instructions

    /** The header config exactly as encoded. */
    val config: V1TransactionConfig get() = message.config
    override val computeBudget: ComputeBudgetSettings by lazy { ComputeBudgetSettings.fromV1Config(message.config) }
    override fun withSignatures(signatures: List<ByteArray>): WireTransaction =
      V1(message, messageBytes, signatures)
  }

  companion object {
    const val SIGNATURE_LENGTH: Int = 64

    /**
     * Decode serialized transaction bytes of any supported format.
     *
     * @throws IllegalArgumentException if the bytes are not a well-formed
     *   legacy, v0 or v1 transaction. Trailing bytes are an error.
     */
    fun decode(bytes: ByteArray): WireTransaction = when (TransactionVersion.detect(bytes)) {
      TransactionVersion.V1 -> {
        val decoded = MessageV1.decode(bytes, 0)
        val required = decoded.message.header.numRequiredSignatures
        val expected = decoded.length + SIGNATURE_LENGTH * required
        require(bytes.size >= expected) {
          "v1 transaction truncated in signatures: need $expected bytes, got ${bytes.size}"
        }
        require(bytes.size == expected) {
          "v1 transaction has ${bytes.size - expected} trailing bytes after the last signature"
        }
        V1(
          message = decoded.message,
          messageBytes = bytes.copyOfRange(0, decoded.length),
          signatures = readSignatures(bytes, decoded.length, required)
        )
      }
      TransactionVersion.V0 -> {
        val count = bytes[0].toInt() and 0xFF
        val messageOffset = 1 + SIGNATURE_LENGTH * count
        val message = MessageV0.deserialize(bytes, messageOffset, bytes.size - messageOffset)
        requireSignatureCount(count, message.header)
        V0(message, bytes.copyOfRange(messageOffset, bytes.size), readSignatures(bytes, 1, count))
      }
      TransactionVersion.LEGACY -> {
        val count = bytes[0].toInt() and 0xFF
        val messageOffset = 1 + SIGNATURE_LENGTH * count
        val message = Message.deserialize(bytes, messageOffset, bytes.size - messageOffset)
        requireSignatureCount(count, message.header)
        Legacy(message, bytes.copyOfRange(messageOffset, bytes.size), readSignatures(bytes, 1, count))
      }
    }

    fun decodeBase64(base64: String): WireTransaction = decode(PlatformBase64.decode(base64))

    /**
     * Wrap message bytes (no signatures) of any format as an unsigned
     * transaction with empty signature slots. This is the payload a wallet
     * expects when asked to sign.
     */
    fun fromMessage(messageBytes: ByteArray): WireTransaction = when (TransactionVersion.detectMessage(messageBytes)) {
      TransactionVersion.V1 -> V1(MessageV1.deserialize(messageBytes), messageBytes.copyOf(), emptyList())
      TransactionVersion.V0 -> V0(MessageV0.deserialize(messageBytes), messageBytes.copyOf(), emptyList())
      TransactionVersion.LEGACY -> Legacy(Message.deserialize(messageBytes), messageBytes.copyOf(), emptyList())
    }

    /** An unsigned transaction for a compiled v0 message. */
    fun unsigned(message: MessageV0): WireTransaction = V0(message, message.serialize(), emptyList())

    /** An unsigned transaction for a compiled v1 message. */
    fun unsigned(message: MessageV1): WireTransaction = V1(message, message.serialize(), emptyList())

    /** An unsigned transaction for a compiled legacy message. */
    fun unsigned(message: Message): WireTransaction = Legacy(message, message.serialize(), emptyList())

    private fun requireSignatureCount(count: Int, header: MessageHeader) {
      require(count == header.numRequiredSignatures) {
        "Transaction carries $count signatures but its message requires ${header.numRequiredSignatures}"
      }
    }

    private fun readSignatures(bytes: ByteArray, offset: Int, count: Int): List<ByteArray> {
      val out = ArrayList<ByteArray>(count)
      var pos = offset
      repeat(count) {
        out.add(bytes.copyOfRange(pos, pos + SIGNATURE_LENGTH))
        pos += SIGNATURE_LENGTH
      }
      return out
    }

    private fun inlineBudget(keys: List<Pubkey>, instructions: List<CompiledInstruction>): ComputeBudgetSettings {
      val budgetIndex = keys.indexOf(ComputeBudgetSettings.COMPUTE_BUDGET_PROGRAM_ID)
      if (budgetIndex < 0) return ComputeBudgetSettings()
      val candidates = instructions
        .filter { it.programIdIndex == budgetIndex }
        .map { com.selenus.artemis.tx.Instruction(ComputeBudgetSettings.COMPUTE_BUDGET_PROGRAM_ID, emptyList(), it.data) }
      return ComputeBudgetSettings.extract(candidates).settings
    }
  }
}

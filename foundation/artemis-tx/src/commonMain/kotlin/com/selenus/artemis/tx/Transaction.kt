package com.selenus.artemis.tx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer

class Transaction(
  var feePayer: Pubkey? = null,
  var recentBlockhash: String? = null,
  instructions: List<Instruction> = emptyList()
) {
  val instructions = ArrayList(instructions)
  val signatures = LinkedHashMap<Pubkey, ByteArray>()

  private data class WireLayout(val message: Message, val bytes: ByteArray)
  private var originalLayout: WireLayout? = null

  /**
   * A decoded transaction retains its original account order, unused accounts
   * and signer slots. Editing its intent invalidates that layout and every
   * signature over it; callers can then sign the newly compiled message.
   */
  private fun retainedLayout(): WireLayout? {
    val original = originalLayout ?: return null
    val message = original.message
    if (feePayer == message.accountKeys.firstOrNull() &&
      recentBlockhash == message.recentBlockhash &&
      instructions.size == message.instructions.size &&
      instructions.indices.all { i ->
        val instruction = instructions[i]
        val compiled = message.instructions[i]
        instruction.programId == message.accountKeys[compiled.programIdIndex] &&
          instruction.data.contentEquals(compiled.data) &&
          instruction.accounts.size == compiled.accountIndexes.size &&
          instruction.accounts.indices.all { j ->
            val account = instruction.accounts[j]
            val index = compiled.accountIndexes[j].toInt() and 0xff
            account.pubkey == message.accountKeys[index] &&
              account.isSigner == (index < message.header.numRequiredSignatures) &&
              account.isWritable == message.isWritable(index)
          }
      }
    ) return original

    originalLayout = null
    signatures.clear()
    return null
  }

  private fun wireLayout(): WireLayout {
    retainedLayout()?.let { return it }
    val compiled = compileNewMessage()
    return WireLayout(compiled, compiled.serialize())
  }

  fun addInstruction(instruction: Instruction) {
    instructions.add(instruction)
  }

  fun compileMessage(): Message =
    retainedLayout()?.let { Message.deserialize(it.bytes) } ?: compileNewMessage()

  private fun compileNewMessage(): Message {
    val currentFeePayer = requireNotNull(feePayer) { "feePayer must be set before compiling" }
    val currentRecentBlockhash = requireNotNull(recentBlockhash) { "recentBlockhash must be set before compiling" }

    val metas = LinkedHashMap<Pubkey, AccountMeta>()
    fun upsert(meta: AccountMeta) {
      val k = meta.pubkey
      val existing = metas[k]
      if (existing == null) metas[k] = meta
      else metas[k] = existing.copy(
        isSigner = existing.isSigner || meta.isSigner,
        isWritable = existing.isWritable || meta.isWritable
      )
    }

    // fee payer must be signer + writable
    upsert(AccountMeta(currentFeePayer, isSigner = true, isWritable = true))

    for (ix in instructions) {
      for (m in ix.accounts) upsert(m)
      upsert(AccountMeta(ix.programId, isSigner = false, isWritable = false))
    }

    // Sort accounts according to Solana rules:
    // 1. Fee Payer (must be first)
    // 2. Signers, Writable
    // 3. Signers, Read-only
    // 4. Non-signers, Writable
    // 5. Non-signers, Read-only
    val sortedMetas = metas.values.sortedWith(Comparator { a, b ->
      // Fee payer always first
      if (a.pubkey == b.pubkey) return@Comparator 0
      if (a.pubkey == currentFeePayer) return@Comparator -1
      if (b.pubkey == currentFeePayer) return@Comparator 1

      // Signers before non-signers
      if (a.isSigner != b.isSigner) return@Comparator if (a.isSigner) -1 else 1

      // Writable before read-only
      if (a.isWritable != b.isWritable) return@Comparator if (a.isWritable) -1 else 1

      // Lexicographic tiebreak on pubkey bytes. Matches solana-web3.js's
      // legacy transaction ordering so transactions built in Artemis hash
      // to the same bytes as ones built in JS for the same instructions.
      // Without this, two clients can produce wire-different but
      // semantically equivalent messages, which busts tx caches.
      for (i in 0 until 32) {
        val ai = a.pubkey.bytes[i].toInt() and 0xFF
        val bi = b.pubkey.bytes[i].toInt() and 0xFF
        if (ai != bi) return@Comparator ai - bi
      }
      0
    })

    val accountKeys = sortedMetas.map { it.pubkey }
    val signerCount = sortedMetas.count { it.isSigner }
    require(accountKeys.size <= 256) { "Legacy message has more than 256 addressable accounts" }
    require(signerCount in 1..127) { "Invalid legacy signer count" }
    val readonlySigned = sortedMetas.take(signerCount).count { !it.isWritable }
    val readonlyUnsigned = sortedMetas.drop(signerCount).count { !it.isWritable }

    val header = MessageHeader(signerCount, readonlySigned, readonlyUnsigned)

    val indexes = HashMap<Pubkey, Int>(accountKeys.size * 2)
    accountKeys.forEachIndexed { index, key -> indexes[key] = index }
    val compiledIxs = instructions.map { ix ->
      val programIndex = indexes.getValue(ix.programId)
      val accIdx = ByteArray(ix.accounts.size) { i ->
        indexes.getValue(ix.accounts[i].pubkey).toByte()
      }
      CompiledInstruction(programIndex, accIdx, ix.data)
    }

    return Message(header, accountKeys, currentRecentBlockhash, compiledIxs)
  }

  fun sign(signers: List<Signer>): SignedTransaction {
    val layout = wireLayout()
    val msg = layout.message
    val msgBytes = layout.bytes.copyOf()

    for (signer in signers) {
      val signature = signer.sign(msgBytes.copyOf())
      require(signature.size == 64) { "Signature must be 64 bytes" }
      signatures[signer.publicKey] = signature.copyOf()
    }

    val signerKeys = msg.accountKeys.take(msg.header.numRequiredSignatures)
    val orderedSignatures = signerKeys.map { pk ->
      signatures[pk] ?: throw IllegalArgumentException("Missing signer for $pk")
    }

    return SignedTransaction(orderedSignatures, msgBytes)
  }

  fun partialSign(signers: List<Signer>) {
    val msgBytes = wireLayout().bytes
    for (signer in signers) {
      val signature = signer.sign(msgBytes.copyOf())
      require(signature.size == 64) { "Signature must be 64 bytes" }
      signatures[signer.publicKey] = signature.copyOf()
    }
  }

  /**
   * Compatibility helper for single-signer signing (often used in solana-kt).
   * Note: This adds a signature to the transaction but does not return a SignedTransaction wrapper immediately.
   */
  fun sign(signer: Signer) {
    partialSign(listOf(signer))
  }

  fun addSignature(pubkey: Pubkey, signature: ByteArray) {
    require(signature.size == 64) { "Signature must be 64 bytes" }
    retainedLayout()
    signatures[pubkey] = signature.copyOf()
  }

  fun serialize(): ByteArray {
    val layout = wireLayout()
    val msg = layout.message
    val msgBytes = layout.bytes
    val requiredSigners = msg.accountKeys.take(msg.header.numRequiredSignatures)

    // Pre-size the builder for the exact wire length so the hot signing path
    // never reallocates the backing buffer.
    val out = ByteArrayBuilder(initialCapacity = ShortVec.MAX_BYTES + requiredSigners.size * 64 + msgBytes.size)
    out.writeShortVec(requiredSigners.size)
    for (pk in requiredSigners) {
      val sig = signatures[pk] ?: ByteArray(64)
      require(sig.size == 64) { "Signature must be 64 bytes" }
      out.write(sig)
    }
    out.write(msgBytes)
    return out.toByteArray()
  }

  companion object {
    /** Decode the signed wire layout without reconstructing its account order. */
    fun from(bytes: ByteArray): Transaction {
      require(bytes.isNotEmpty()) { "Transaction is empty" }
      require(bytes[0].toInt() and 0x80 == 0) {
        "Versioned transaction (v${bytes[0].toInt() and 0x7f}); this decoder reads legacy transactions only"
      }
      val (count, prefixSize) = ShortVec.decodeLen(bytes)
      require(count in 1..127 && count <= (bytes.size - prefixSize) / 64) {
        "Invalid or truncated legacy signature count"
      }
      val messageOffset = prefixSize + count * 64
      require(messageOffset < bytes.size) { "Transaction is missing its message" }
      val messageBytes = bytes.copyOfRange(messageOffset, bytes.size)
      val message = Message.deserialize(messageBytes)
      require(count == message.header.numRequiredSignatures) { "Signature count does not match the message header" }
      val instructions = message.decompileInstructions()
      val payer = Pubkey(message.accountKeys.first().bytes.copyOf())
      val transaction = Transaction(payer, message.recentBlockhash, instructions)
      transaction.originalLayout = WireLayout(message, messageBytes)
      for (i in 0 until count) {
        val key = Pubkey(message.accountKeys[i].bytes.copyOf())
        val start = prefixSize + i * 64
        transaction.signatures[key] = bytes.copyOfRange(start, start + 64)
      }
      return transaction
    }
  }
}

data class SignedTransaction(val signatures: List<ByteArray>, val messageBytes: ByteArray) {
  fun serialize(): ByteArray {
    val out = ByteArrayBuilder(
      initialCapacity = ShortVec.MAX_BYTES + signatures.size * 64 + messageBytes.size
    )
    out.writeShortVec(signatures.size)
    for (sig in signatures) out.write(sig)
    out.write(messageBytes)
    return out.toByteArray()
  }

  fun toBase64(): String = com.selenus.artemis.runtime.PlatformBase64.encode(serialize())
}

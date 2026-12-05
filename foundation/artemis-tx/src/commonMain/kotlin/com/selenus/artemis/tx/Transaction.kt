package com.selenus.artemis.tx

import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer

class Transaction(
  var feePayer: Pubkey? = null,
  var recentBlockhash: String? = null,
  instructions: List<Instruction> = emptyList()
) {
  val instructions = ArrayList(instructions)
  val signatures = LinkedHashMap<Pubkey, ByteArray>()

  fun addInstruction(instruction: Instruction) {
    instructions.add(instruction)
  }

  fun compileMessage(): Message {
    val currentFeePayer = requireNotNull(feePayer) { "feePayer must be set before compiling" }
    val currentRecentBlockhash = requireNotNull(recentBlockhash) { "recentBlockhash must be set before compiling" }

    val metas = LinkedHashMap<String, AccountMeta>()
    fun upsert(meta: AccountMeta) {
      val k = meta.pubkey.toString()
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
    val readonlySigned = sortedMetas.take(signerCount).count { !it.isWritable }
    val readonlyUnsigned = sortedMetas.drop(signerCount).count { !it.isWritable }

    val header = MessageHeader(signerCount, readonlySigned, readonlyUnsigned)

    val compiledIxs = instructions.map { ix ->
      val programIndex = accountKeys.indexOfFirst { it.bytes.contentEquals(ix.programId.bytes) }
      val accIdx = ix.accounts.map { m ->
        accountKeys.indexOfFirst { it.bytes.contentEquals(m.pubkey.bytes) }.toByte()
      }.toByteArray()
      CompiledInstruction(programIndex, accIdx, ix.data)
    }

    return Message(header, accountKeys, currentRecentBlockhash, compiledIxs)
  }

  fun sign(signers: List<Signer>): SignedTransaction {
    val msg = compileMessage()
    val msgBytes = msg.serialize()
    
    for (signer in signers) {
      signatures[signer.publicKey] = signer.sign(msgBytes)
    }

    val signerKeys = msg.accountKeys.take(msg.header.numRequiredSignatures)
    val orderedSignatures = signerKeys.map { pk ->
      signatures[pk] ?: throw IllegalArgumentException("Missing signer for $pk")
    }

    return SignedTransaction(orderedSignatures, msgBytes)
  }

  fun partialSign(signers: List<Signer>) {
    val msg = compileMessage()
    val msgBytes = msg.serialize()
    for (signer in signers) {
      signatures[signer.publicKey] = signer.sign(msgBytes)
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
    signatures[pubkey] = signature
  }

  fun serialize(): ByteArray {
    val msg = compileMessage()
    val msgBytes = msg.serialize()
    val requiredSigners = msg.accountKeys.take(msg.header.numRequiredSignatures)

    // Pre-size the builder for the exact wire length so the hot signing path
    // never reallocates the backing buffer.
    val out = ByteArrayBuilder(initialCapacity = ShortVec.MAX_BYTES + requiredSigners.size * 64 + msgBytes.size)
    out.writeShortVec(requiredSigners.size)
    for (pk in requiredSigners) {
      val sig = signatures[pk] ?: ByteArray(64)
      out.write(sig)
    }
    out.write(msgBytes)
    return out.toByteArray()
  }

  companion object {
    fun from(bytes: ByteArray): Transaction {
      var offset = 0

      // A v1 transaction starts with its message (0x81), not a signature
      // count. Read as a compact-u16 that byte would be the first half of a
      // huge length, so reject it here with a pointer to the right decoder.
      require(bytes.isNotEmpty()) { "Transaction is empty" }
      if (bytes[0].toInt() and 0x80 != 0) {
        throw IllegalArgumentException(
          "Versioned transaction (v${bytes[0].toInt() and 0x7F}); this decoder reads legacy transactions only"
        )
      }

      val (numSigs, sigLenBytes) = ShortVec.decodeLen(bytes)
      offset += sigLenBytes
      require(offset + numSigs * 64 < bytes.size) { "Transaction is truncated in signatures" }
      
      val rawSignatures = ArrayList<ByteArray>()
      for (i in 0 until numSigs) {
        rawSignatures.add(bytes.copyOfRange(offset, offset + 64))
        offset += 64
      }

      // The high bit of the first message byte signals a versioned tx
      // (v0 sets 0x80). Reject so callers route to VersionedTransaction.from.
      // Without this guard, a v0 tx parses with numRequiredSignatures=128
      // and produces nonsense.
      val firstMsgByte = bytes[offset].toInt() and 0xFF
      if (firstMsgByte and 0x80 != 0) {
        throw IllegalArgumentException(
          "Versioned transaction (v${firstMsgByte and 0x7F}); use VersionedTransaction.from(bytes)"
        )
      }
      val numRequiredSignatures = firstMsgByte
      val numReadonlySigned = bytes[offset + 1].toInt() and 0xFF
      val numReadonlyUnsigned = bytes[offset + 2].toInt() and 0xFF
      offset += 3

      val (numKeys, keysLenBytes) = ShortVec.decodeLen(bytes.copyOfRange(offset, bytes.size))
      offset += keysLenBytes

      val accountKeys = ArrayList<Pubkey>()
      for (i in 0 until numKeys) {
        accountKeys.add(Pubkey(bytes.copyOfRange(offset, offset + 32)))
        offset += 32
      }

      val recentBlockhash = Base58.encode(bytes.copyOfRange(offset, offset + 32))
      offset += 32

      val (numIxs, ixsLenBytes) = ShortVec.decodeLen(bytes.copyOfRange(offset, bytes.size))
      offset += ixsLenBytes

      val instructions = ArrayList<Instruction>()
      for (i in 0 until numIxs) {
        val programIdIndex = bytes[offset].toInt() and 0xFF
        offset += 1

        val (numAccounts, accLenBytes) = ShortVec.decodeLen(bytes.copyOfRange(offset, bytes.size))
        offset += accLenBytes

        val accounts = ArrayList<AccountMeta>()
        for (j in 0 until numAccounts) {
          val accountIndex = bytes[offset].toInt() and 0xFF
          offset += 1

          val pubkey = accountKeys[accountIndex]
          val isSigner = accountIndex < numRequiredSignatures
          val isWritable = if (isSigner) {
            accountIndex < (numRequiredSignatures - numReadonlySigned)
          } else {
            accountIndex < (accountKeys.size - numReadonlyUnsigned)
          }
          accounts.add(AccountMeta(pubkey, isSigner, isWritable))
        }

        val (dataLen, dataLenBytes) = ShortVec.decodeLen(bytes.copyOfRange(offset, bytes.size))
        offset += dataLenBytes

        val data = bytes.copyOfRange(offset, offset + dataLen)
        offset += dataLen

        instructions.add(Instruction(accountKeys[programIdIndex], accounts, data))
      }

      val feePayer = accountKeys.firstOrNull() ?: throw IllegalArgumentException("Transaction has no accounts")
      val tx = Transaction(feePayer, recentBlockhash, instructions)
      
      for (i in 0 until numSigs) {
        if (i < accountKeys.size) {
          tx.signatures[accountKeys[i]] = rawSignatures[i]
        }
      }
      
      return tx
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

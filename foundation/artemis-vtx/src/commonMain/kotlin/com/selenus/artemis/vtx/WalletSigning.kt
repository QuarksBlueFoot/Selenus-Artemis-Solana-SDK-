package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer

/**
 * The two sides of handing a transaction to something else to sign: a
 * wallet, a hardware key, a remote signer.
 *
 * Signers disagree on what they take and what they give back. MWA wallets
 * take a whole transaction and return it signed. Seed Vault and most key
 * stores sign exactly the bytes they are given and return a bare 64-byte
 * signature. Signatures are checked against the message they cover.
 * A changed message is rejected unless the caller explicitly validates it.
 *
 * ```kotlin
 * // Signer side: sign what the message requires, whatever the format.
 * val payload = WalletSigning.transactionOrNull(bytes)
 *     ?: return keypair.sign(bytes)            // not a transaction: plain message
 * return payload.signedBy(listOf(keypair)).serialize()
 *
 * // Caller side: merge whatever came back.
 * val signed = WalletSigning.accept(unsigned, walletResponse)
 * ```
 */
object WalletSigning {

  /**
   * The transaction in [payload], or null when [payload] is not a complete
   * serialized transaction (a bare message, an off-chain message).
   *
   * Decoding is strict: every byte has to be accounted for and the signature
   * count has to match the header, so a bare legacy, v0 or v1 message is
   * not mistaken for a transaction.
   */
  fun transactionOrNull(payload: ByteArray): WireTransaction? =
    try {
      WireTransaction.decode(payload)
    } catch (_: IllegalArgumentException) {
      null
    } catch (_: IndexOutOfBoundsException) {
      null
    }

  /**
   * Merge a signer's [response] into [unsigned].
   *
   * Accepted responses:
   * - The transaction with the same message, signed. Its signatures are
   *   taken; slots it left empty keep what [unsigned] had.
   * A different message is rejected. Use the explicit validation overload
   * when an application authorizes a wallet to modify the message.
   *
   * - A bare 64-byte signature over the message by one of the required
   *   signers. Each required signer is tried, unfilled slots first.
   *
   * Every signature taken from the response is verified against the message
   * it signs.
   *
   * @throws IllegalStateException when the response is none of the above or
   *   carries a signature that does not verify.
   */
  fun accept(unsigned: WireTransaction, response: ByteArray): WireTransaction =
    accept(unsigned, response) { _, _ -> false }

  /**
   * Accept a changed message only after [validateChange] approves the exact
   * returned transaction. The validator must check instructions, accounts,
   * fees, signers and lifetime against application policy. Valid signatures
   * alone do not authorize changes. Existing signatures are never copied
   * from a different message.
   */
  fun accept(
    unsigned: WireTransaction,
    response: ByteArray,
    validateChange: (original: WireTransaction, returned: WireTransaction) -> Boolean
  ): WireTransaction {
    if (response.size == WireTransaction.SIGNATURE_LENGTH) {
      val merged = acceptSignature(unsigned, response)
      requireValidSignatures(merged, "the signed transaction")
      return merged
    }

    val returned = transactionOrNull(response)
      ?: throw IllegalStateException(
        "Signer returned ${response.size} bytes that are neither a 64-byte signature nor a transaction"
      )
    if (!returned.messageBytes.contentEquals(unsigned.messageBytes)) {
      requireValidSignatures(returned, "the transaction the signer returned")
      if (!validateChange(unsigned, returned)) {
        throw WalletMessageChangedException()
      }
      return returned
    }

    var merged = unsigned
    for ((i, key) in returned.signerKeys.withIndex()) {
      val signature = returned.signatures.getOrNull(i) ?: continue
      if (signature.all { it == 0.toByte() }) continue
      merged = merged.withSignature(key, signature)
    }
    requireValidSignatures(merged, "the signed transaction")
    return merged
  }

  /**
   * Assemble a partially signed transaction directly from compiled message
   * bytes and address-keyed signature slots. Every slot must be accounted for.
   */
  fun preparePartialSigning(
    messageBytes: ByteArray,
    signatures: Map<Pubkey, ByteArray?>,
    signer: Pubkey
  ): WireTransaction {
    require(messageBytes.size <= V1Limits.CURRENT.maxTransactionSize) { "Message exceeds active wire size limit" }
    val transaction = WireTransaction.fromMessage(messageBytes)
    requireValidSigningLayout(transaction)
    val required = transaction.signerKeys
    require(signer in required) { "Requested wallet is not a required signer" }
    require(signatures.keys == required.toSet()) { "Signature slots do not match the compiled message" }

    val slots = required.map { key ->
      val signature = signatures[key] ?: return@map ByteArray(WireTransaction.SIGNATURE_LENGTH)
      require(signature.size == WireTransaction.SIGNATURE_LENGTH && signature.any { it != 0.toByte() }) {
        "Use null for an empty signature slot"
      }
      check(key.verify(signature, transaction.messageBytes)) {
        "The signature for ${key.toBase58()} in the input transaction does not verify against its message"
      }
      signature.copyOf()
    }
    return transaction.withOwnedSignatureSlots(slots)
  }

  /**
   * Validate structural signing constraints separately from historical
   * decoding. V0 addresses loaded from tables still require on-chain
   * resolution; this checks only their declared index layout.
   */
  private fun requireValidSigningLayout(transaction: WireTransaction) {
    require(transaction.fitsSizeLimit) { "Transaction exceeds the active wire size limit" }
    if (transaction is WireTransaction.V1) {
      transaction.message.validate(V1Limits.CURRENT)
      return
    }
    val static = transaction.staticAccountKeys
    val required = transaction.header.numRequiredSignatures
    require(required in 1..minOf(127, static.size)) { "Invalid signer layout" }
    require(static.toSet().size == static.size) { "Duplicate static account" }
    require(transaction.header.numReadonlySigned in 0 until required) { "Fee payer must be writable" }
    require(transaction.header.numReadonlyUnsigned in 0..(static.size - required)) {
      "Invalid readonly account count"
    }
    var accountCount = static.size
    val lookupIndexes = HashSet<Pair<Pubkey, Int>>()
    for (lookup in transaction.addressTableLookups) {
      require(lookup.writableIndexes.isNotEmpty() || lookup.readonlyIndexes.isNotEmpty()) {
        "Empty lookup descriptor"
      }
      for (indexes in listOf(lookup.writableIndexes, lookup.readonlyIndexes)) {
        accountCount += indexes.size
        for (index in indexes) {
          require(lookupIndexes.add(lookup.accountKey to (index.toInt() and 255))) {
            "Duplicate lookup index"
          }
        }
      }
    }
    require(accountCount <= TransactionPlanner.DEFAULT_MAX_ACCOUNTS) { "Account lock limit exceeded" }
    for (instruction in transaction.instructions) {
      require(instruction.programIdIndex in 1 until static.size) { "Invalid program index" }
      require(instruction.accountIndexes.all { (it.toInt() and 255) < accountCount }) {
        "Instruction account index out of range"
      }
    }
  }

  /**
   * Extract only the requested wallet's signature from a strict response.
   * A signature already present in the input does not count as a response,
   * and signatures from another account cannot satisfy the requested slot.
   */
  fun signatureForSigner(unsigned: WireTransaction, response: ByteArray, signer: Pubkey): ByteArray {
    val index = unsigned.signerKeys.indexOf(signer)
    require(index >= 0) { "Requested wallet is not a required signer" }
    val signature = if (response.size == WireTransaction.SIGNATURE_LENGTH) {
      response
    } else {
      val returned = WireTransaction.decode(response)
      if (!returned.messageBytes.contentEquals(unsigned.messageBytes)) throw WalletMessageChangedException()
      requireValidSignatures(returned, "the returned transaction")
      returned.signatures[index]
    }
    check(signature.any { it != 0.toByte() } && signer.verify(signature, unsigned.messageBytes)) {
      "Wallet did not return a valid signature for the requested account"
    }
    return signature.copyOf()
  }

  /** True when [response] carries a different message than [unsigned]: the signer changed the transaction. */
  fun wasModified(unsigned: WireTransaction, signed: WireTransaction): Boolean =
    !unsigned.messageBytes.contentEquals(signed.messageBytes)

  /**
   * Sign [payload] with [signer], whatever it is.
   *
   * A serialized transaction of any format comes back as the same
   * transaction with the signer's signature in its slot. Anything else is
   * treated as a message and comes back as a bare signature over it.
   */
  fun sign(payload: ByteArray, signer: Signer): ByteArray {
    val tx = transactionOrNull(payload) ?: return signer.sign(payload)
    require(signer.publicKey in tx.signerKeys) {
      "${signer.publicKey.toBase58()} is not a required signer of this transaction"
    }
    return tx.signedBy(listOf(signer)).serialize()
  }

  private fun acceptSignature(unsigned: WireTransaction, signature: ByteArray): WireTransaction {
    val candidates = unsigned.missingSigners() + unsigned.signerKeys
    val signer: Pubkey = candidates.firstOrNull { it.verify(signature, unsigned.messageBytes) }
      ?: throw IllegalStateException(
        "The signature returned does not match the transaction message for any required signer. " +
          "This happens when a signer signs the serialized transaction instead of its message."
      )
    return unsigned.withSignature(signer, signature)
  }

  private fun requireValidSignatures(tx: WireTransaction, what: String) {
    for ((i, key) in tx.signerKeys.withIndex()) {
      val signature = tx.signatures.getOrNull(i) ?: continue
      if (signature.all { it == 0.toByte() }) continue
      check(key.verify(signature, tx.messageBytes)) {
        "The signature for ${key.toBase58()} in $what does not verify against its message"
      }
    }
  }
}

/** A signer returned a message that the application did not authorize. */
class WalletMessageChangedException : IllegalStateException("Signer changed the transaction message without authorization")

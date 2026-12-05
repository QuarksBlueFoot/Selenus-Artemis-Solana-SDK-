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
 * signature. Some wallets add instructions before signing. The functions
 * here accept all of these and check the result, so a signature over the
 * wrong bytes is caught here with a clear message rather than rejected by
 * the cluster later as a bare `SignatureFailure`.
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
   * - A transaction with a different message: the signer changed the
   *   transaction, as some wallets do to add a fee or an assertion. It is
   *   returned as the signer sent it.
   * - A bare 64-byte signature over the message by one of the required
   *   signers. Each required signer is tried, unfilled slots first.
   *
   * Every signature taken from the response is verified against the message
   * it signs.
   *
   * @throws IllegalStateException when the response is none of the above or
   *   carries a signature that does not verify.
   */
  fun accept(unsigned: WireTransaction, response: ByteArray): WireTransaction {
    if (response.size == WireTransaction.SIGNATURE_LENGTH) return acceptSignature(unsigned, response)

    val returned = transactionOrNull(response)
      ?: throw IllegalStateException(
        "Signer returned ${response.size} bytes that are neither a 64-byte signature nor a transaction"
      )
    if (!returned.messageBytes.contentEquals(unsigned.messageBytes)) {
      requireValidSignatures(returned, "the transaction the signer returned")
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

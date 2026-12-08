package com.selenus.artemis.wallet

import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.vtx.WalletSigning

/**
 * LocalSignerWalletAdapter
 *
 * Reference WalletAdapter for server-side or test environments.
 * Uses an in-memory Ed25519 keypair.
 */
class LocalSignerWalletAdapter(
  private val keypair: Keypair
) : WalletAdapter {

  override val publicKey: Pubkey = keypair.publicKey

  override suspend fun getCapabilities(): WalletCapabilities {
    return WalletCapabilities(
      supportsReSign = true,
      supportsPartialSign = true,
      supportsFeePayerSwap = true,
      supportsMultipleMessages = true,
      supportsPreAuthorize = false,
      supportsVersionedTransactions = true,
      supportsV1Transactions = true,
      supportsSignAndSend = false
    )
  }

  override suspend fun signMessage(message: ByteArray, request: WalletRequest): ByteArray {
    // A serialized transaction (legacy, v0 or v1) comes back signed, in its
    // own format, as an MWA wallet would return it.
    WalletSigning.transactionOrNull(message)?.let { tx ->
      return tx.signedBy(listOf(keypair)).serialize()
    }
    // Local signing returns a detached signature + original message packed as:
    // [sigLen(2)][sig][msgLen(4)][msg]
    val sig = keypair.sign(message)
    val out = ByteArray(2 + sig.size + 4 + message.size)
    out[0] = ((sig.size shr 8) and 0xff).toByte()
    out[1] = (sig.size and 0xff).toByte()
    sig.copyInto(out, destinationOffset = 2)
    val ml = message.size
    val o = 2 + sig.size
    out[o] = ((ml shr 24) and 0xff).toByte()
    out[o + 1] = ((ml shr 16) and 0xff).toByte()
    out[o + 2] = ((ml shr 8) and 0xff).toByte()
    out[o + 3] = (ml and 0xff).toByte()
    message.copyInto(out, destinationOffset = o + 4)
    return out
  }

  companion object {
    fun generate(): LocalSignerWalletAdapter = LocalSignerWalletAdapter(Keypair.generate())
  }
}

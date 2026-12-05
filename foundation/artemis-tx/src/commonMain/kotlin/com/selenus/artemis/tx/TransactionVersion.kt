package com.selenus.artemis.tx

/**
 * Wire format of a Solana transaction.
 *
 * The three formats do not share an envelope:
 *
 * - [LEGACY] and [V0] start with a compact-u16 signature count, then the
 *   signatures, then the message. A v0 message starts with `0x80`.
 * - [V1] starts with the message, whose first byte is `0x81`, and the
 *   signatures follow it with no length prefix.
 *
 * Use [detect] on full transaction bytes and [detectMessage] on message
 * bytes before choosing a decoder.
 */
enum class TransactionVersion(
  /** Value reported by RPC in the `version` field: `"legacy"`, `0` or `1`. */
  val rpcValue: String,
  /** Maximum serialized transaction size the cluster accepts for this format. */
  val maxTransactionSize: Int
) {
  LEGACY("legacy", 1232),
  V0("0", 1232),
  V1("1", 4096);

  /** True when signatures precede the message on the wire. */
  val signaturesFirst: Boolean get() = this != V1

  /** True when the format can load accounts from address lookup tables. */
  val supportsAddressLookupTables: Boolean get() = this == V0

  companion object {
    /** First byte of a v0 message. */
    const val V0_PREFIX: Int = 0x80

    /** First byte of a v1 message, which is also the first byte of a v1 transaction. */
    const val V1_PREFIX: Int = 0x81

    private const val VERSION_FLAG: Int = 0x80
    private const val SIGNATURE_LENGTH: Int = 64

    /**
     * Identify the format of serialized transaction bytes.
     *
     * The high bit of the first byte is checked before anything else. A
     * legacy transaction with one signer starts with `0x01`, and so does
     * the header of many messages, so comparing against small integers
     * without looking at the high bit misclassifies transactions.
     *
     * @throws IllegalArgumentException for empty input, an unknown version,
     *   or a v1 message placed inside a signatures-first envelope.
     */
    fun detect(transaction: ByteArray): TransactionVersion {
      require(transaction.isNotEmpty()) { "Transaction is empty" }
      val first = transaction[0].toInt() and 0xFF
      if (first and VERSION_FLAG != 0) {
        require(first == V1_PREFIX) {
          "Unsupported transaction version ${first and 0x7F} (first byte 0x${first.toString(16)})"
        }
        return V1
      }

      // Signatures-first envelope. A count below 128 always fits one byte.
      val messageOffset = 1 + first * SIGNATURE_LENGTH
      require(messageOffset < transaction.size) {
        "Transaction is truncated: $first signatures declared, ${transaction.size} bytes present"
      }
      val messageFirst = transaction[messageOffset].toInt() and 0xFF
      if (messageFirst and VERSION_FLAG == 0) return LEGACY
      return when (val version = messageFirst and 0x7F) {
        0 -> V0
        1 -> throw IllegalArgumentException(
          "A v1 message cannot be wrapped in a signatures-first envelope; v1 signatures follow the message"
        )
        else -> throw IllegalArgumentException("Unsupported transaction version $version")
      }
    }

    /**
     * Identify the format of serialized message bytes (no signatures).
     *
     * @throws IllegalArgumentException for empty input or an unknown version.
     */
    fun detectMessage(message: ByteArray): TransactionVersion {
      require(message.isNotEmpty()) { "Message is empty" }
      val first = message[0].toInt() and 0xFF
      if (first and VERSION_FLAG == 0) return LEGACY
      return when (first) {
        V0_PREFIX -> V0
        V1_PREFIX -> V1
        else -> throw IllegalArgumentException("Unsupported message version ${first and 0x7F}")
      }
    }

    /** Map the RPC `version` field (`"legacy"`, `0`, `1`) to a format, or null if unknown. */
    fun fromRpcValue(value: String?): TransactionVersion? = when (value) {
      null, "legacy" -> LEGACY
      "0" -> V0
      "1" -> V1
      else -> null
    }
  }
}

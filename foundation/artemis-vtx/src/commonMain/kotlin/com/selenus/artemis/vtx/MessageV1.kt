package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.ByteArrayBuilder
import com.selenus.artemis.tx.CompiledInstruction
import com.selenus.artemis.tx.MessageHeader
import com.selenus.artemis.tx.TransactionVersion

/**
 * Protocol limits for v1 transactions.
 *
 * The wire format allows more than the cluster currently accepts, and the
 * account limit is scheduled to rise, so the limits are data and not
 * constants baked into the codec.
 */
data class V1Limits(
  val maxTransactionSize: Int,
  val maxSignatures: Int,
  val maxAccounts: Int,
  val maxInstructions: Int
) {
  companion object {
    /** Limits enforced on mainnet-beta, devnet and testnet today. */
    val CURRENT: V1Limits = V1Limits(
      maxTransactionSize = 4096,
      maxSignatures = 12,
      maxAccounts = 64,
      maxInstructions = 64
    )

    /** What the format can express, with no cluster policy applied. */
    val FORMAT: V1Limits = V1Limits(
      maxTransactionSize = Int.MAX_VALUE,
      maxSignatures = 255,
      maxAccounts = 255,
      maxInstructions = 255
    )
  }
}

/**
 * Solana v1 transaction message.
 *
 * A v1 message is one flat buffer with fixed-width fields and no
 * compact-u16 lengths:
 *
 * | Offset | Size | Field |
 * |---|---|---|
 * | 0 | 1 | version byte, `0x81` |
 * | 1 | 3 | header: required signatures, readonly signed, readonly unsigned |
 * | 4 | 4 | config mask, u32 little-endian |
 * | 8 | 32 | lifetime specifier: recent blockhash or durable nonce |
 * | 40 | 1 | instruction count |
 * | 41 | 1 | address count |
 * | 42 | 32 x N | addresses |
 * | ... | 4 x popcount(mask) | config values, in bit order |
 * | ... | 4 x I | instruction headers: program index u8, account count u8, data length u16 |
 * | ... | variable | instruction payloads: account indexes, then data |
 *
 * There are no address lookup tables: every account is listed in
 * [accountKeys], ordered writable signers (fee payer first), readonly
 * signers, writable non-signers, readonly non-signers.
 *
 * Signatures cover the whole message including the version byte and are
 * appended after it, see [TransactionV1].
 *
 * @property recentBlockhash The lifetime specifier in base58: a recent
 *   blockhash, or the stored nonce for a durable-nonce transaction.
 */
data class MessageV1(
  val header: MessageHeader,
  val config: V1TransactionConfig,
  val recentBlockhash: String,
  val accountKeys: List<Pubkey>,
  val instructions: List<CompiledInstruction>
) {

  /** The account that pays fees: always the first address. */
  val feePayer: Pubkey get() = accountKeys.first()

  /** Addresses that must sign, in signature order. */
  val signerKeys: List<Pubkey> get() = accountKeys.take(header.numRequiredSignatures)

  /** True when the account at [index] must sign the transaction. */
  fun isSigner(index: Int): Boolean = index < header.numRequiredSignatures

  /** True when the account at [index] is loaded writable. */
  fun isWritable(index: Int): Boolean =
    if (index < header.numRequiredSignatures) {
      index < header.numRequiredSignatures - header.numReadonlySigned
    } else {
      index < accountKeys.size - header.numReadonlyUnsigned
    }

  /** Size in bytes of [serialize]'s output, computed without serializing. */
  val serializedSize: Int
    get() {
      var size = FIXED_SIZE + 32 * accountKeys.size + config.encodedSize + INSTRUCTION_HEADER_SIZE * instructions.size
      for (ix in instructions) size += ix.accountIndexes.size + ix.data.size
      return size
    }

  /** Size in bytes of the signed transaction this message produces. */
  val transactionSize: Int get() = serializedSize + SIGNATURE_LENGTH * header.numRequiredSignatures

  /**
   * Serialize to wire bytes. These are also the exact bytes each signer signs.
   *
   * @throws IllegalArgumentException if a count does not fit its fixed-width field.
   */
  fun serialize(): ByteArray {
    requireEncodable()
    val out = ByteArrayBuilder(initialCapacity = serializedSize)
    out.write(TransactionVersion.V1_PREFIX)
    out.write(header.numRequiredSignatures)
    out.write(header.numReadonlySigned)
    out.write(header.numReadonlyUnsigned)
    out.putIntLE(config.mask)

    val blockhash = Base58.decode(recentBlockhash)
    require(blockhash.size == 32) { "recentBlockhash must decode to 32 bytes" }
    out.write(blockhash)

    out.write(instructions.size)
    out.write(accountKeys.size)
    for (key in accountKeys) out.write(key.bytes)

    config.writeValues(out)

    for (ix in instructions) {
      out.write(ix.programIdIndex)
      out.write(ix.accountIndexes.size)
      out.putShortLE(ix.data.size)
    }
    for (ix in instructions) {
      out.write(ix.accountIndexes)
      out.write(ix.data)
    }
    return out.toByteArray()
  }

  /**
   * Everything about this message the cluster would reject, checked against
   * [limits]. Empty when the message is sound.
   *
   * Decoding does not run these checks, so a message read from the network
   * can be inspected even when it breaks a rule.
   */
  fun problems(limits: V1Limits = V1Limits.CURRENT): List<String> {
    val out = ArrayList<String>()
    val signers = header.numRequiredSignatures
    val accounts = accountKeys.size

    if (signers < 1) out.add("a transaction needs at least one signer (the fee payer)")
    if (signers > limits.maxSignatures) out.add("$signers signatures exceeds the limit of ${limits.maxSignatures}")
    if (header.numReadonlySigned >= signers && signers > 0) {
      out.add("the fee payer must be writable: readonly signers (${header.numReadonlySigned}) must be fewer than signers ($signers)")
    }
    if (signers + header.numReadonlyUnsigned > accounts) {
      out.add("header counts ($signers signers + ${header.numReadonlyUnsigned} readonly unsigned) exceed the $accounts addresses listed")
    }
    if (accounts > limits.maxAccounts) out.add("$accounts accounts exceeds the limit of ${limits.maxAccounts}")
    if (instructions.size > limits.maxInstructions) {
      out.add("${instructions.size} instructions exceeds the limit of ${limits.maxInstructions}")
    }
    if (accountKeys.toSet().size != accounts) out.add("an address is listed more than once")

    for ((i, ix) in instructions.withIndex()) {
      if (ix.programIdIndex == 0) out.add("instruction $i uses the fee payer as its program")
      if (ix.programIdIndex >= accounts) out.add("instruction $i program index ${ix.programIdIndex} is out of range")
      if (ix.accountIndexes.any { (it.toInt() and 0xFF) >= accounts }) {
        out.add("instruction $i references an account index that is out of range")
      }
    }

    out.addAll(config.problems())
    if (instructions.isNotEmpty() && !config.hasExecutionLimits) {
      out.add(
        "computeUnitLimit and loadedAccountsDataSizeLimit must both be set and non-zero: " +
          "v1 defaults them to 0, which fails any transaction that runs a program"
      )
    }

    val size = transactionSize
    if (size > limits.maxTransactionSize) {
      out.add("transaction is $size bytes, over the ${limits.maxTransactionSize} byte limit")
    }
    return out
  }

  /** Throw if [problems] reports anything. */
  fun validate(limits: V1Limits = V1Limits.CURRENT) {
    val found = problems(limits)
    require(found.isEmpty()) { "Invalid v1 message: " + found.joinToString("; ") }
  }

  private fun requireEncodable() {
    require(header.numRequiredSignatures in 0..0xFF) { "numRequiredSignatures does not fit in one byte" }
    require(header.numReadonlySigned in 0..0xFF) { "numReadonlySigned does not fit in one byte" }
    require(header.numReadonlyUnsigned in 0..0xFF) { "numReadonlyUnsigned does not fit in one byte" }
    require(accountKeys.size <= 0xFF) { "a v1 message holds at most 255 addresses, got ${accountKeys.size}" }
    require(instructions.size <= 0xFF) { "a v1 message holds at most 255 instructions, got ${instructions.size}" }
    for ((i, ix) in instructions.withIndex()) {
      require(ix.programIdIndex in 0..0xFF) { "instruction $i program index does not fit in one byte" }
      require(ix.accountIndexes.size <= 0xFF) {
        "instruction $i has ${ix.accountIndexes.size} accounts; a v1 instruction holds at most 255"
      }
      require(ix.data.size <= 0xFFFF) {
        "instruction $i has ${ix.data.size} bytes of data; a v1 instruction holds at most 65535"
      }
    }
  }

  /** A decoded message together with the number of bytes it occupied. */
  data class Decoded(val message: MessageV1, val length: Int)

  companion object {
    /** Bytes before the address list, including the version byte. */
    const val FIXED_SIZE: Int = 42
    const val INSTRUCTION_HEADER_SIZE: Int = 4
    const val SIGNATURE_LENGTH: Int = 64

    /**
     * Decode a message that occupies all of [bytes].
     *
     * @throws IllegalArgumentException on a wrong version byte, an invalid
     *   config mask, truncated input, or trailing bytes.
     */
    fun deserialize(bytes: ByteArray): MessageV1 {
      val decoded = decode(bytes, 0)
      require(decoded.length == bytes.size) { "v1 message has ${bytes.size - decoded.length} trailing bytes" }
      return decoded.message
    }

    /**
     * Decode a message starting at [offset] and report how long it was.
     *
     * A v1 message has no length prefix and is followed directly by the
     * signatures, so its end is only known once it has been parsed.
     */
    fun decode(bytes: ByteArray, offset: Int = 0): Decoded {
      require(offset >= 0 && offset <= bytes.size) { "offset out of bounds" }
      val end = bytes.size
      require(end - offset >= FIXED_SIZE) { "v1 message truncated in fixed header" }

      val version = bytes[offset].toInt() and 0xFF
      require(version == TransactionVersion.V1_PREFIX) {
        "Not a v1 message: first byte is 0x${version.toString(16)}, expected 0x81"
      }
      val header = MessageHeader(
        numRequiredSignatures = bytes[offset + 1].toInt() and 0xFF,
        numReadonlySigned = bytes[offset + 2].toInt() and 0xFF,
        numReadonlyUnsigned = bytes[offset + 3].toInt() and 0xFF
      )
      val mask = (bytes[offset + 4].toInt() and 0xFF) or
        ((bytes[offset + 5].toInt() and 0xFF) shl 8) or
        ((bytes[offset + 6].toInt() and 0xFF) shl 16) or
        ((bytes[offset + 7].toInt() and 0xFF) shl 24)
      V1TransactionConfig.requireValidMask(mask)

      val recentBlockhash = Base58.encode(bytes.copyOfRange(offset + 8, offset + 40))
      val numInstructions = bytes[offset + 40].toInt() and 0xFF
      val numAddresses = bytes[offset + 41].toInt() and 0xFF
      var pos = offset + FIXED_SIZE

      require(32 * numAddresses <= end - pos) { "v1 message truncated in addresses" }
      val accountKeys = ArrayList<Pubkey>(numAddresses)
      repeat(numAddresses) {
        accountKeys.add(Pubkey(bytes.copyOfRange(pos, pos + 32)))
        pos += 32
      }

      val config = V1TransactionConfig.read(mask, bytes, pos, end)
      pos += config.encodedSize

      require(INSTRUCTION_HEADER_SIZE * numInstructions <= end - pos) {
        "v1 message truncated in instruction headers"
      }
      val programIndexes = IntArray(numInstructions)
      val accountCounts = IntArray(numInstructions)
      val dataLengths = IntArray(numInstructions)
      for (i in 0 until numInstructions) {
        programIndexes[i] = bytes[pos].toInt() and 0xFF
        accountCounts[i] = bytes[pos + 1].toInt() and 0xFF
        dataLengths[i] = (bytes[pos + 2].toInt() and 0xFF) or ((bytes[pos + 3].toInt() and 0xFF) shl 8)
        pos += INSTRUCTION_HEADER_SIZE
      }

      val instructions = ArrayList<CompiledInstruction>(numInstructions)
      for (i in 0 until numInstructions) {
        require(accountCounts[i] + dataLengths[i] <= end - pos) {
          "v1 message truncated in payload of instruction $i"
        }
        val accountIndexes = bytes.copyOfRange(pos, pos + accountCounts[i])
        pos += accountCounts[i]
        val data = bytes.copyOfRange(pos, pos + dataLengths[i])
        pos += dataLengths[i]
        instructions.add(CompiledInstruction(programIndexes[i], accountIndexes, data))
      }

      return Decoded(MessageV1(header, config, recentBlockhash, accountKeys, instructions), pos - offset)
    }
  }
}

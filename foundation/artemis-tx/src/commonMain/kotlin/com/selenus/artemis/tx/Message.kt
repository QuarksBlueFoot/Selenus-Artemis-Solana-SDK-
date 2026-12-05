package com.selenus.artemis.tx

import com.selenus.artemis.runtime.Pubkey

data class MessageHeader(val numRequiredSignatures: Int, val numReadonlySigned: Int, val numReadonlyUnsigned: Int)

data class Message(
  val header: MessageHeader,
  val accountKeys: List<Pubkey>,
  val recentBlockhash: String,
  val instructions: List<CompiledInstruction>
) {
  fun serialize(): ByteArray {
    val out = ByteArrayBuilder(initialCapacity = estimateSize())
    out.write(header.numRequiredSignatures)
    out.write(header.numReadonlySigned)
    out.write(header.numReadonlyUnsigned)
    out.writeShortVec(accountKeys.size)
    for (k in accountKeys) out.write(k.bytes)
    out.write(com.selenus.artemis.runtime.Base58.decode(recentBlockhash))
    out.writeShortVec(instructions.size)
    for (ix in instructions) ix.serializeInto(out)
    return out.toByteArray()
  }

  /**
   * Estimate a reasonable initial capacity so the builder rarely needs to
   * regrow on the hot serialization path. The constants are tuned for typical
   * mobile transactions (a few accounts, one or two instructions).
   */
  private fun estimateSize(): Int {
    var bytes = 3 // header
    bytes += ShortVec.MAX_BYTES + accountKeys.size * 32
    bytes += 32 // recent blockhash
    bytes += ShortVec.MAX_BYTES
    for (ix in instructions) {
      bytes += 1 // programIdIndex
      bytes += ShortVec.MAX_BYTES + ix.accountIndexes.size
      bytes += ShortVec.MAX_BYTES + ix.data.size
    }
    return bytes
  }

  companion object {
    /** Decode a legacy message. Rejects versioned messages, truncated input and trailing bytes. */
    fun deserialize(bytes: ByteArray): Message = deserialize(bytes, 0, bytes.size)

    /**
     * Decode a legacy message from `bytes[startOffset, startOffset + length)`.
     *
     * Every length is bounds-checked against the range, and the range must
     * be consumed exactly, so a message followed by unexpected bytes is an
     * error and not a silently accepted prefix.
     */
    fun deserialize(bytes: ByteArray, startOffset: Int, length: Int): Message {
      require(startOffset >= 0 && length >= 0 && startOffset + length <= bytes.size) {
        "Message range out of bounds"
      }
      val end = startOffset + length
      var offset = startOffset

      require(offset + 3 <= end) { "Legacy message truncated in header" }
      val numRequiredSignatures = bytes[offset].toInt() and 0xFF
      require(numRequiredSignatures and 0x80 == 0) {
        "Versioned message (v${numRequiredSignatures and 0x7F}); use the matching versioned decoder"
      }
      val header = MessageHeader(
        numRequiredSignatures,
        bytes[offset + 1].toInt() and 0xFF,
        bytes[offset + 2].toInt() and 0xFF
      )
      offset += 3

      val (numKeys, keysLen) = readLen(bytes, offset, end)
      offset += keysLen
      require(numKeys <= (end - offset) / 32) { "Legacy message truncated in account keys" }
      val accountKeys = ArrayList<Pubkey>(numKeys)
      repeat(numKeys) {
        accountKeys.add(Pubkey(bytes.copyOfRange(offset, offset + 32)))
        offset += 32
      }

      require(offset + 32 <= end) { "Legacy message truncated in recent blockhash" }
      val recentBlockhash = com.selenus.artemis.runtime.Base58.encode(bytes.copyOfRange(offset, offset + 32))
      offset += 32

      val (numInstructions, ixLen) = readLen(bytes, offset, end)
      offset += ixLen
      val instructions = ArrayList<CompiledInstruction>(minOf(numInstructions, 64))
      repeat(numInstructions) {
        require(offset < end) { "Legacy message truncated in instruction header" }
        val programIdIndex = bytes[offset].toInt() and 0xFF
        offset += 1

        val (numAccounts, accountsLen) = readLen(bytes, offset, end)
        offset += accountsLen
        require(numAccounts <= end - offset) { "Legacy message truncated in instruction accounts" }
        val accountIndexes = bytes.copyOfRange(offset, offset + numAccounts)
        offset += numAccounts

        val (dataSize, dataLen) = readLen(bytes, offset, end)
        offset += dataLen
        require(dataSize <= end - offset) { "Legacy message truncated in instruction data" }
        val data = bytes.copyOfRange(offset, offset + dataSize)
        offset += dataSize

        instructions.add(CompiledInstruction(programIdIndex, accountIndexes, data))
      }

      require(offset == end) { "Legacy message has ${end - offset} trailing bytes" }
      return Message(header, accountKeys, recentBlockhash, instructions)
    }

    /** Bounds-checked compact-u16 read. Returns the value and the bytes consumed. */
    private fun readLen(bytes: ByteArray, offset: Int, end: Int): Pair<Int, Int> {
      var value = 0
      var read = 0
      while (true) {
        require(offset + read < end) { "compact-u16 truncated at offset ${offset + read}" }
        require(read < ShortVec.MAX_BYTES) { "compact-u16 longer than ${ShortVec.MAX_BYTES} bytes" }
        val byte = bytes[offset + read].toInt() and 0xFF
        value = value or ((byte and 0x7F) shl (7 * read))
        read++
        if (byte and 0x80 == 0) break
      }
      require(value <= 0xFFFF) { "compact-u16 value $value out of range" }
      return value to read
    }
  }
}

data class CompiledInstruction(val programIdIndex: Int, val accountIndexes: ByteArray, val data: ByteArray) {
  fun serialize(): ByteArray {
    val out = ByteArrayBuilder(
      initialCapacity = 1 + ShortVec.MAX_BYTES + accountIndexes.size + ShortVec.MAX_BYTES + data.size
    )
    serializeInto(out)
    return out.toByteArray()
  }

  /**
   * Serialize directly into the parent builder. Avoids the intermediate
   * `ByteArray` that the message-level serializer would otherwise allocate
   * and copy back through [ByteArrayBuilder.write].
   */
  internal fun serializeInto(out: ByteArrayBuilder) {
    out.write(programIdIndex)
    out.writeShortVec(accountIndexes.size)
    out.write(accountIndexes)
    out.writeShortVec(data.size)
    out.write(data)
  }
}

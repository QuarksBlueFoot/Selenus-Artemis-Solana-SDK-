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
    val out = ByteArrayBuilder(initialCapacity = serializedSize)
    out.write(header.numRequiredSignatures)
    out.write(header.numReadonlySigned)
    out.write(header.numReadonlyUnsigned)
    out.writeShortVec(accountKeys.size)
    for (k in accountKeys) out.write(k.bytes)
    val blockhash = com.selenus.artemis.runtime.Base58.decode(recentBlockhash)
    require(blockhash.size == 32) { "recentBlockhash must decode to 32 bytes" }
    out.write(blockhash)
    out.writeShortVec(instructions.size)
    for (ix in instructions) ix.serializeInto(out)
    return out.toByteArray()
  }

  /** Exact encoded length without allocating a message buffer. */
  val serializedSize: Int
    get() = 3 + ShortVec.encodedSize(accountKeys.size) + 32 * accountKeys.size +
      32 + ShortVec.encodedSize(instructions.size) + instructions.sumOf { it.serializedSize }

  /** Whether the static account at [index] has writable privileges. */
  fun isWritable(index: Int): Boolean {
    require(index in accountKeys.indices) { "Account index out of range: $index" }
    val signed = header.numRequiredSignatures
    return if (index < signed) index < signed - header.numReadonlySigned
      else index < accountKeys.size - header.numReadonlyUnsigned
  }

  /**
   * Project compiled instructions into editable instructions. This is not
   * a round-trip representation: unused accounts and original order belong
   * to the compiled message. Keys and data are copied for caller ownership.
   */
  fun decompileInstructions(): List<Instruction> {
    val required = header.numRequiredSignatures
    require(required in 1..minOf(127, accountKeys.size)) { "Invalid legacy signer count" }
    require(header.numReadonlySigned in 0 until required) { "Fee payer must be writable" }
    require(header.numReadonlyUnsigned in 0..(accountKeys.size - required)) { "Invalid readonly account count" }
    return instructions.map { instruction ->
      require(instruction.programIdIndex in accountKeys.indices) { "Program index out of range" }
      val program = Pubkey(accountKeys[instruction.programIdIndex].bytes.copyOf())
      val accounts = instruction.accountIndexes.map { octet ->
        val index = octet.toInt() and 0xff
        require(index in accountKeys.indices) { "Instruction account index out of range" }
        AccountMeta(Pubkey(accountKeys[index].bytes.copyOf()), index < required, isWritable(index))
      }
      Instruction(program, accounts, instruction.data.copyOf())
    }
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
      require(startOffset >= 0 && length >= 0 && startOffset <= bytes.size - length) {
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
      require(numKeys <= 256) { "Legacy message has more than 256 accounts" }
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

    private fun readLen(bytes: ByteArray, offset: Int, end: Int): Pair<Int, Int> =
      ShortVec.decodeLen(bytes, offset, end)
  }
}

data class CompiledInstruction(val programIdIndex: Int, val accountIndexes: ByteArray, val data: ByteArray) {
  val serializedSize: Int
    get() = 1 + ShortVec.encodedSize(accountIndexes.size) + accountIndexes.size +
      ShortVec.encodedSize(data.size) + data.size

  fun serialize(): ByteArray {
    val out = ByteArrayBuilder(
      initialCapacity = serializedSize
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

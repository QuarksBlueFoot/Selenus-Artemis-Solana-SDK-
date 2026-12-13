package com.selenus.artemis.vtx

import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer
import com.selenus.artemis.tx.Instruction
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.JsonNull

/**
 * ALT selection optimizer.
 *
 * Two modes:
 * - SIZE: chooses LUT subset that yields smallest serialized v0 message.
 * - SIZE_AND_COMPUTE: uses simulateTransaction(replaceRecentBlockhash=true) to also minimize compute units.
 *
 * Note:
 * - Search considers up to four tables. Simulation makes one RPC call per subset.
 */
object AltOptimizer {

  enum class Mode { SIZE, SIZE_AND_COMPUTE }

  data class Result(
    val selectedTables: List<AddressLookupTableAccount>,
    val messageSizeBytes: Int,
    val loadedAddressCount: Int,
    val unitsConsumed: Long
  )

  private class DummySigner(override val publicKey: Pubkey) : Signer {
    override fun sign(message: ByteArray): ByteArray = ByteArray(64)
  }

  suspend fun optimize(
    feePayerKey: Pubkey,
    recentBlockhash: String,
    instructions: List<Instruction>,
    candidates: List<AddressLookupTableAccount>,
    maxTablesToTry: Int = 4,
    topCandidates: Int = 12
  ): Result {
    return optimizeInternal(
      rpc = null,
      mode = Mode.SIZE,
      feePayerKey = feePayerKey,
      recentBlockhash = recentBlockhash,
      instructions = instructions,
      candidates = candidates,
      maxTablesToTry = maxTablesToTry,
      topCandidates = topCandidates
    )
  }

  suspend fun optimizeWithSimulation(
    rpc: RpcApi,
    feePayerKey: Pubkey,
    recentBlockhash: String,
    instructions: List<Instruction>,
    candidates: List<AddressLookupTableAccount>,
    maxTablesToTry: Int = 4,
    topCandidates: Int = 12
  ): Result {
    return optimizeInternal(
      rpc = rpc,
      mode = Mode.SIZE_AND_COMPUTE,
      feePayerKey = feePayerKey,
      recentBlockhash = recentBlockhash,
      instructions = instructions,
      candidates = candidates,
      maxTablesToTry = maxTablesToTry,
      topCandidates = topCandidates
    )
  }

  private suspend fun optimizeInternal(
    rpc: RpcApi?,
    mode: Mode,
    feePayerKey: Pubkey,
    recentBlockhash: String,
    instructions: List<Instruction>,
    candidates: List<AddressLookupTableAccount>,
    maxTablesToTry: Int,
    topCandidates: Int
  ): Result {
    require(maxTablesToTry >= 0 && topCandidates >= 0) { "Lookup table limits must be nonnegative" }
    val signer = DummySigner(feePayerKey)
    val base = V0MessageCompiler.compile(signer, recentBlockhash, instructions).message
    require(Base58.decode(recentBlockhash).size == 32) { "Invalid recent blockhash" }
    val eligible = linkedMapOf<Pubkey, Int>()
    val excluded = base.staticAccountKeys.take(base.header.numRequiredSignatures).toMutableSet()
    instructions.mapTo(excluded) { it.programId }
    for (key in base.staticAccountKeys) {
      if (key !in excluded) eligible[key] = eligible.size
    }

    data class Candidate(val table: AddressLookupTableAccount, val covered: Set<Int>)
    val ranked = candidates.map { table ->
      val covered = table.addresses.asSequence().take(256).mapNotNull { eligible[it] }.toSet()
      Candidate(table, covered)
    }.filter { it.covered.isNotEmpty() }
      .sortedByDescending { it.covered.size }
      .take(topCandidates)

    suspend fun evaluate(subset: List<AddressLookupTableAccount>, message: MessageV0): Result {
      val loaded = message.addressTableLookups.sumOf { it.writableIndexes.size + it.readonlyIndexes.size }
      val units = if (mode == Mode.SIZE_AND_COMPUTE && rpc != null) {
        val tx = WireTransaction.unsigned(message)
        val sim = rpc.simulateTransaction(base64Tx = tx.toBase64(), sigVerify = false, replaceRecentBlockhash = true)
        val value = sim["value"]?.jsonObject
        val err = value?.get("err")
        val consumed = value?.get("unitsConsumed")?.jsonPrimitive?.longOrNull
        if ((err == null || err == JsonNull) && consumed != null) consumed else Long.MAX_VALUE
      } else -1L
      return Result(subset, message.serializedSize, loaded, units)
    }

    var best = evaluate(emptyList(), base)
    val limit = minOf(4, maxTablesToTry, ranked.size)
    if (limit == 0) return best

    // With one-byte counts, each distinct loaded key saves 31 bytes and
    // each table costs 34. A table adding fewer than two keys cannot help.
    if (mode == Mode.SIZE && base.staticAccountKeys.size < 128) {
      val baseSize = base.serializedSize
      val masks = ranked.map { candidate ->
        val words = LongArray(2)
        for (i in candidate.covered) words[i / 64] = words[i / 64] or (1L shl (i % 64))
        words
      }
      val chosen = IntArray(limit)
      fun search(start: Int, depth: Int, lo: Long, hi: Long, loaded: Int) {
        for (i in start until ranked.size) {
          val mask = masks[i]
          val added = (mask[0] and lo.inv()).countOneBits() + (mask[1] and hi.inv()).countOneBits()
          if (added < 2) continue
          chosen[depth] = i
          val count = loaded + added
          val size = baseSize + 34 * (depth + 1) - 31 * count
          if (size < best.messageSizeBytes || (size == best.messageSizeBytes && count > best.loadedAddressCount)) {
            best = Result(List(depth + 1) { ranked[chosen[it]].table }, size, count, -1L)
          }
          if (depth + 1 < limit) search(i + 1, depth + 1, lo or mask[0], hi or mask[1], count)
        }
      }
      search(0, 0, 0L, 0L, 0)
      return best
    }

    // Simulation and multi-byte vector lengths depend on the actual layout.
    val chosen = ArrayList<AddressLookupTableAccount>(limit)
    suspend fun search(start: Int, remaining: Int) {
      for (i in start..ranked.size - remaining) {
        chosen.add(ranked[i].table)
        if (remaining > 1) {
          search(i + 1, remaining - 1)
        } else {
          val message = V0MessageCompiler.compile(signer, recentBlockhash, instructions, chosen).message
          val result = evaluate(chosen.toList(), message)
          if (result.unitsConsumed < best.unitsConsumed ||
            (result.unitsConsumed == best.unitsConsumed && (result.messageSizeBytes < best.messageSizeBytes ||
              (result.messageSizeBytes == best.messageSizeBytes && mode == Mode.SIZE &&
                result.loadedAddressCount > best.loadedAddressCount)))) {
            best = result
          }
        }
        chosen.removeAt(chosen.lastIndex)
      }
    }
    for (size in 1..limit) search(0, size)
    return best
  }
}

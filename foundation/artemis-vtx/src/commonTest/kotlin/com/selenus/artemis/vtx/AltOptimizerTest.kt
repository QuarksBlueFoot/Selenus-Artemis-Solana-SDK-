package com.selenus.artemis.vtx

import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import kotlinx.coroutines.runBlocking
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class AltOptimizerTest {
  private fun key(i: Int) = Pubkey(ByteArray(32) { i.toByte() })
  private val payer = Keypair.fromSeed(ByteArray(32) { 1 })
  private val hash = key(42).toBase58()

  @Test
  fun `mask search agrees with exhaustive serialization including the second word`() = runBlocking {
    val random = Random(31415)
    for (count in listOf(8, 64, 65, 100, 125, 126, 137)) {
      val keys = List(count) { key(it + 1) }
      val instructions = listOf(Instruction(key(0), keys.map { AccountMeta.writable(it) }, byteArrayOf(7)))
      repeat(4) {
        val tables = List(6) { i ->
          val hits = keys.filter { random.nextInt(4) == 0 }
          AddressLookupTableAccount(key(200 + i), hits + hits.take(2))
        }
        fun size(subset: List<AddressLookupTableAccount>) =
          V0MessageCompiler.compile(payer, hash, instructions, subset).message.serialize().size
        val limit = it + 1
        val expected = (0 until (1 shl tables.size))
          .filter { mask -> mask.countOneBits() <= limit }
          .minOf { mask -> size(tables.filterIndexed { i, _ -> mask and (1 shl i) != 0 }) }
        val result = AltOptimizer.optimize(payer.publicKey, hash, instructions, tables, maxTablesToTry = limit)
        assertEquals(expected, result.messageSizeBytes)
        assertEquals(expected, size(result.selectedTables))
        assertTrue(result.selectedTables.size <= limit)
        val loaded = result.selectedTables.flatMap { table -> table.addresses }.toSet().size
        assertEquals(loaded, result.loadedAddressCount)
      }
    }
  }

  @Test
  fun `only unique loadable addresses count toward the candidate budget`() = runBlocking {
    val program = key(11)
    val signer = key(12)
    val metas = listOf(AccountMeta.signer(signer), AccountMeta.readOnly(signer),
      AccountMeta.writable(key(1)), AccountMeta.readOnly(key(2)))
    val instructions = listOf(Instruction(program, metas, byteArrayOf()))
    val excluded = AddressLookupTableAccount(key(51), listOf(program, payer.publicKey, signer, signer, key(1), key(1)))
    val useful = AddressLookupTableAccount(key(52), listOf(key(1), key(2)))
    val tables = listOf(excluded, useful)
    val result = AltOptimizer.optimize(payer.publicKey, hash, instructions, tables, topCandidates = 1)
    assertEquals(listOf(useful), result.selectedTables)
    assertEquals(2, result.loadedAddressCount)
    val empty = AltOptimizer.optimize(payer.publicKey, hash, instructions, tables, maxTablesToTry = 0)
    assertTrue(empty.selectedTables.isEmpty())
    assertEquals(28, empty.messageSizeBytes - result.messageSizeBytes)
    assertFailsWith<IllegalArgumentException> {
      AltOptimizer.optimize(payer.publicKey, "bad", instructions, tables)
    }
    Unit
  }

  @Test
  fun `simulation visits the empty choice once and pads every signer slot`() = runBlocking {
    val rpc = ScriptedRpc()
    val metas = listOf(AccountMeta.signer(key(8)), AccountMeta.writable(key(1)), AccountMeta.readOnly(key(2)))
    val instructions = listOf(Instruction(key(0), metas, byteArrayOf(7)))
    val table = AddressLookupTableAccount(key(55), listOf(key(1), key(2)))
    val result = AltOptimizer.optimizeWithSimulation(RpcApi(rpc), payer.publicKey, hash, instructions, listOf(table))
    assertEquals(2, rpc.simulated.size)
    for (tx in rpc.simulated) {
      assertEquals(2, tx.signatures.size)
      assertTrue(tx.signatures.all { sig -> sig.size == 64 && sig.all { it == 0.toByte() } })
    }
    assertEquals(listOf(table), result.selectedTables)
    assertEquals(rpc.unitsConsumed, result.unitsConsumed)
    assertEquals(rpc.simulated.last().messageBytes.size, result.messageSizeBytes)
  }
}

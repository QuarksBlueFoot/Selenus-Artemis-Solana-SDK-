package com.selenus.artemis.vtx

import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcException
import com.selenus.artemis.rpc.RpcResponseException
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class TransactionPlannerTest {

  private val payer = Keypair.fromSeed(ByteArray(32) { 1 })
  private val engine = TxEngine(RpcApi(ScriptedRpc()))

  private fun planner(version: TxVersion, config: TxConfig = TxConfig()) =
    engine.planner(payer.publicKey, config.copy(version = version))

  // ── Splitting ───────────────────────────────────────────────────────────

  @Test
  fun `a sequence is split into transactions that each fit, in order`() {
    val instructions = (0 until 30).map { transfer(100 + it) }
    val plan = planner(TxVersion.V0).plan(instructions)

    assertTrue(plan.transactionCount > 1, "30 transfers do not fit one v0 transaction")
    assertIs<TransactionPlan.Sequential>(plan)
    assertEquals(instructions, plan.transactions().flatten())
    for (tx in plan.transactions()) assertTrue(planner(TxVersion.V0).fits(tx))
  }

  @Test
  fun `v1 holds what v0 has to split`() {
    val instructions = (0 until 30).map { transfer(100 + it) }
    val v0 = planner(TxVersion.V0).plan(instructions)
    val v1 = planner(TxVersion.V1).plan(instructions)

    assertEquals(1, v1.transactionCount)
    assertTrue(v0.transactionCount > v1.transactionCount)
  }

  @Test
  fun `v1 splits on the account limit as well as on size`() {
    // 70 recipients: small in bytes, but more than 64 accounts.
    val instructions = (0 until 70).map { transfer(100 + it) }
    val plan = planner(TxVersion.V1).plan(instructions)

    assertEquals(2, plan.transactionCount)
    for (tx in plan.transactions()) {
      val accounts = tx.flatMap { ix -> ix.accounts.map { it.pubkey } + ix.programId }.toSet() + payer.publicKey
      assertTrue(accounts.size <= 64, "${accounts.size} accounts")
    }
  }

  @Test
  fun `sizing counts the compute budget and durable nonce the engine adds`() {
    val plain = planner(TxVersion.V0)
    val withBudget = planner(TxVersion.V0, TxConfig(computeUnitLimit = 200_000, computeUnitPrice = 1))
    val withNonce = planner(TxVersion.V0, TxConfig(durableNonce = key(50), nonceAuthority = payer.publicKey))
    val ix = listOf(transfer(9))

    val base = plain.measure(ix)!!
    assertTrue(withBudget.measure(ix)!! > base)
    assertTrue(withNonce.measure(ix)!! > base)
  }

  // ── Atomic, parallel, packed ────────────────────────────────────────────

  @Test
  fun `an atomic group is never split`() {
    val group = (0 until 6).map { transfer(200 + it) }
    val plan = planner(TxVersion.V0).plan(
      InstructionPlan.sequence(
        InstructionPlan.sequence((0 until 20).map { transfer(100 + it) }),
        InstructionPlan.atomic(group)
      )
    )
    assertTrue(plan.transactions().any { tx -> tx.containsAll(group) })
  }

  @Test
  fun `an atomic group too large for one transaction is refused`() {
    val group = (0 until 40).map { transfer(100 + it) }
    val error = assertFailsWith<TransactionTooLargeException> {
      planner(TxVersion.V0).plan(InstructionPlan.atomic(group))
    }
    assertTrue(error.message!!.contains("TxVersion.V1"), error.message)
    assertEquals(1, planner(TxVersion.V1).plan(InstructionPlan.atomic(group)).transactionCount)
  }

  @Test
  fun `small parallel branches share transactions`() {
    val plan = planner(TxVersion.V1).plan(InstructionPlan.parallel((0 until 10).map { transfer(100 + it) }))
    assertEquals(1, plan.transactionCount)
    assertEquals(1, plan.depth)
  }

  @Test
  fun `parallel branches that cannot share are sent side by side`() {
    // 35 recipients each: any two together exceed 64 accounts.
    val branches = (0 until 3).map { b -> InstructionPlan.atomic((0 until 35).map { transfer(10 + b * 35 + it) }) }
    val plan = planner(TxVersion.V1).plan(InstructionPlan.Parallel(branches))

    assertIs<TransactionPlan.Parallel>(plan)
    assertEquals(3, plan.transactionCount)
    assertEquals(1, plan.depth)
  }

  @Test
  fun `a packed plan fills each transaction and covers the data in order`() {
    val total = 10_000
    val written = ArrayList<Pair<Int, Int>>()
    val packed = InstructionPlan.packed(total) { offset, length -> write(offset, length) }

    for (version in listOf(TxVersion.V0, TxVersion.V1)) {
      written.clear()
      val p = planner(version)
      val plan = p.plan(packed)
      for (tx in plan.transactions()) {
        assertTrue(p.fits(tx))
        written.addAll(tx.map { decodeWrite(it) })
      }
      assertEquals(0, written.first().first)
      assertEquals(total, written.sumOf { it.second })
      for (i in 1 until written.size) assertEquals(written[i - 1].first + written[i - 1].second, written[i].first)
      println("$version packs $total bytes into ${plan.transactionCount} transactions")
    }
    val v0 = planner(TxVersion.V0).plan(packed).transactionCount
    val v1 = planner(TxVersion.V1).plan(packed).transactionCount
    assertTrue(v1 * 3 <= v0, "v1 needs $v1 transactions, v0 $v0")
  }

  @Test
  fun `a byte cap gives smaller transactions`() {
    val packed = InstructionPlan.packed(8_000) { offset, length -> write(offset, length) }
    val capped = engine.planner(payer.publicKey, TxConfig(version = TxVersion.V1), maxTransactionSize = 1_500)
    val plan = capped.plan(packed)
    assertTrue(plan.transactionCount >= 6, "${plan.transactionCount} transactions")
    for (tx in plan.transactions()) assertTrue(capped.measure(tx)!! <= 1_500)
  }

  @Test
  fun `a packed plan continues in the transaction before it`() {
    val plan = planner(TxVersion.V1).plan(
      InstructionPlan.sequence(InstructionPlan.single(transfer(9)), InstructionPlan.packed(100) { o, l -> write(o, l) })
    )
    assertEquals(1, plan.transactionCount)
  }

  @Test
  fun `parallel packing prefers the bin with shared accounts`() {
    val p = engine.planner(payer.publicKey, TxConfig(version = TxVersion.V1), maxTransactionSize = 1600)
    val left = Instruction(WRITER, (10..19).map { AccountMeta.readOnly(key(it)) }, ByteArray(800))
    val right = Instruction(WRITER, (30..39).map { AccountMeta.readOnly(key(it)) }, ByteArray(800))
    val shared = Instruction(WRITER, (30..34).map { AccountMeta.readOnly(key(it)) }, byteArrayOf(1))
    assertTrue(p.fits(listOf(left, shared)))
    assertTrue(p.fits(listOf(right, shared)))
    assertTrue(!p.fits(listOf(left, right)))
    val plan = p.plan(InstructionPlan.parallel(listOf(left, right, shared)))
    assertEquals(listOf(listOf(left), listOf(right, shared)), plan.transactions())
  }

  @Test
  fun `incremental v1 plans preserve exact footprint with shared signers and inline budget fallback`() {
    val config = TxConfig(version = TxVersion.V1, computeUnitPrice = 5000)
    val planner = engine.planner(payer.publicKey, config, maxTransactionSize = 1300)
    val account = key(35)
    val body = List(20) { i ->
      Instruction(WRITER, listOf(AccountMeta(account, i % 3 == 0, i % 2 == 0),
        AccountMeta.readOnly(key(70 + i))), ByteArray(45) { i.toByte() })
    }
    val budget = ComputeBudgetSettings(computeUnitLimit = 100_000).toInstructions()
    val plan = planner.plan(InstructionPlan.parallel(body + budget))
    for (instructions in plan.transactions()) {
      val footprint = requireNotNull(planner.footprint(instructions))
      assertTrue(footprint.serializedBytes <= 1300)
      assertEquals(com.selenus.artemis.tx.TransactionVersion.V1, footprint.version)
      assertEquals(V1MessageCompiler.measure(payer.publicKey, instructions,
        config = V1TransactionConfig(priorityFeeLamports = config.priorityFeeLamports),
        computeUnitPrice = config.computeUnitPrice).serializedBytes, footprint.serializedBytes)
    }
    assertEquals((body + budget).size, plan.transactions().sumOf { it.size })
  }

  @Test
  fun `resource policy splits sequence and parallel plans without changing wire footprints`() {
    val instructions = (1..10).map(::transfer)
    val plain = planner(TxVersion.V1)
    var estimates = 0
    val constrained = plain.withResourcePolicy(PlanResourcePolicy(
      maxComputeUnits = 350_000, maxLoadedAccountBytes = 3500,
      reserve = InstructionResourceEstimate(50_000, 500)
    ) {
      estimates++
      InstructionResourceEstimate(100_000, 1000)
    })
    val ordered = constrained.plan(instructions)
    assertEquals(listOf(3, 3, 3, 1), ordered.transactions().map { it.size })
    assertEquals(instructions, ordered.transactions().flatten())
    assertEquals(10, estimates, "accepted prefix must not be estimated again")
    estimates = 0
    val parallel = constrained.plan(InstructionPlan.parallel(instructions))
    assertEquals(4, parallel.transactionCount)
    assertEquals(1, parallel.depth)
    assertEquals(10, estimates, "all parallel bin probes share candidate estimates")
    for (tx in parallel.transactions()) {
      assertTrue(tx.size <= 3)
      assertEquals(plain.footprint(tx), constrained.footprint(tx))
    }
    assertNull(constrained.footprint(instructions))
    assertTrue(plain.fits(instructions))
  }

  @Test
  fun `resource constraints reject atomic groups and unknown instructions before execution`() {
    val plain = planner(TxVersion.V1)
    val strict = plain.withResourcePolicy(PlanResourcePolicy(maxComputeUnits = 200_000) {
      if (it.programId == SYSTEM_PROGRAM) InstructionResourceEstimate(150_000) else null
    })
    assertFailsWith<TransactionTooLargeException> { strict.plan(InstructionPlan.atomic(transfer(1), transfer(2))) }
    assertFailsWith<MissingInstructionResourceEstimateException> { strict.plan(listOf(write(0, 1))) }
    val fallback = plain.withResourcePolicy(PlanResourcePolicy(maxComputeUnits = 200_000,
      unknownEstimate = InstructionResourceEstimate(150_000)) { null })
    assertEquals(2, fallback.plan(listOf(transfer(1), write(0, 1))).transactionCount)
  }

  @Test
  fun `packed writes respect monotonic compute hints and preserve their full range`() {
    val p = planner(TxVersion.V1).withResourcePolicy(PlanResourcePolicy(maxComputeUnits = 1000,
      reserve = InstructionResourceEstimate(100)) { InstructionResourceEstimate(it.data.size.toLong() - 4) })
    val plan = p.plan(InstructionPlan.packed(2500, ::write))
    val pieces = plan.transactions().flatten().map(::decodeWrite)
    assertEquals(listOf(0 to 900, 900 to 900, 1800 to 700), pieces)
    assertEquals(3, plan.transactionCount)
  }

  @Test
  fun `resource caps remain enforced on the explicit v0 fallback path`() {
    val p = planner(TxVersion.V0, TxConfig(computeUnitLimit = 100_000))
      .withResourcePolicy(PlanResourcePolicy(maxComputeUnits = 250_000) { InstructionResourceEstimate(60_000) })
    assertEquals(2, p.plan(listOf(transfer(1), transfer(2))).transactionCount)
  }

  @Test
  fun `packed probes do not allocate the entire remaining payload`() {
    var largest = 0
    val total = 100_000
    val packed = InstructionPlan.packed(total) { offset, length ->
      largest = maxOf(largest, length)
      check(length <= 8192) { "probe exceeded twice the active packet size" }
      write(offset, length)
    }
    val p = planner(TxVersion.V1)
    val plan = p.plan(packed)
    assertTrue(largest <= 8192)
    val pieces = plan.transactions().flatten().map(::decodeWrite)
    assertEquals(total, pieces.sumOf { it.second })
    var next = 0
    for ((offset, length) in pieces) {
      assertEquals(next, offset)
      next += length
    }
  }

  @Test
  fun `nested packed branches preserve the enclosing sequence`() {
    val packed = InstructionPlan.packed(9000) { offset, length -> write(offset, length) }
    val before = transfer(9)
    val after = transfer(10)
    val plan = planner(TxVersion.V1).plan(InstructionPlan.sequence(
      InstructionPlan.single(before),
      InstructionPlan.parallel(InstructionPlan.sequence(packed, InstructionPlan.single(after))),
      InstructionPlan.single(transfer(11))
    ))
    val instructions = plan.transactions().flatten()
    assertEquals(before, instructions.first())
    val writes = instructions.filter { it.programId == WRITER }.map(::decodeWrite)
    assertEquals(9000, writes.sumOf { it.second })
    assertTrue(instructions.indexOf(after) > instructions.indexOfLast { it.programId == WRITER })
    assertEquals(transfer(11).programId, instructions.last().programId)
  }

  // ── Running a plan ──────────────────────────────────────────────────────

  @Test
  fun `a sequence waits for confirmation and stops at the first failure`() = runBlocking {
    val rpc = ScriptedRpc()
    rpc.status = { confirmedStatus() }
    var sends = 0
    val engine = TxEngine(RpcApi(rpc))
    val plan = TransactionPlan.Sequential(
      listOf(
        TransactionPlan.Single(listOf(transfer(1))),
        TransactionPlan.Single(listOf(transfer(2))),
        TransactionPlan.Single(listOf(transfer(3)))
      )
    )
    rpc.onSend = {
      sends++
      if (sends == 2) throw preflightRejection()
    }

    val result = engine.execute(plan, listOf(payer), config = TxConfig(confirmSleepMs = 1))

    val outcomes = result.outcomes()
    assertIs<TxResult.Success>(outcomes[0])
    assertIs<TxResult.SendFailed>(outcomes[1])
    assertNull(outcomes[2], "not sent after the failure")
    assertTrue(rpc.statusRequests > 0, "confirmation was awaited")
    assertEquals(1, result.signatures.size)
    assertEquals(2, sends)
  }

  @Test
  fun `a send the node never classified keeps its signature and still stops the sequence`() = runBlocking {
    val rpc = ScriptedRpc()
    rpc.status = { confirmedStatus() }
    var sends = 0
    val plan = TransactionPlan.Sequential(
      listOf(
        TransactionPlan.Single(listOf(transfer(1))),
        TransactionPlan.Single(listOf(transfer(2))),
        TransactionPlan.Single(listOf(transfer(3)))
      )
    )
    rpc.onSend = {
      sends++
      // No structured preflight verdict: the node may have taken the bytes.
      if (sends == 2) throw RpcException("Transaction simulation failed: custom program error: 0x1")
    }

    val result = TxEngine(RpcApi(rpc)).execute(plan, listOf(payer), config = TxConfig(confirmSleepMs = 1))

    val outcomes = result.outcomes()
    assertIs<TxResult.Success>(outcomes[0])
    assertIs<UnconfirmedSendException>(assertIs<TxResult.SendFailed>(outcomes[1]).error)
    assertNull(outcomes[2], "not sent after the uncertain send")
    assertEquals(2, result.signatures.size, "the uncertain signature is kept for reconciliation")
    assertEquals(2, sends)
  }

  private fun preflightRejection(): RpcResponseException =
    RpcResponseException(buildJsonObject {
      put("code", -32002)
      put("message", "Transaction simulation failed")
      put("data", buildJsonObject { put("err", buildJsonObject { put("InstructionError", "Custom") }) })
    }, "", requestCorrelated = true)

  @Test
  fun `parallel transactions are all sent`() = runBlocking {
    val rpc = ScriptedRpc()
    rpc.status = { confirmedStatus() }
    val plan = TransactionPlan.Parallel((1..4).map { TransactionPlan.Single(listOf(transfer(it))) })

    val result = TxEngine(RpcApi(rpc)).execute(plan, listOf(payer), config = TxConfig(confirmSleepMs = 1))

    assertTrue(result.isSuccess)
    assertEquals(4, rpc.sent.size)
  }

  @Test
  fun `plan then run end to end with v1`() = runBlocking {
    val rpc = ScriptedRpc()
    rpc.status = { confirmedStatus() }
    val engine = TxEngine(RpcApi(rpc))
    val config = TxConfig(version = TxVersion.V1, confirmSleepMs = 1)
    val plan = engine.planner(payer.publicKey, config).plan((0 until 70).map { transfer(100 + it) })

    val result = engine.execute(plan, listOf(payer), config = config)

    assertTrue(result.isSuccess)
    assertEquals(plan.transactionCount, rpc.sent.size)
    assertTrue(rpc.sent.all { it is WireTransaction.V1 && it.verifySignatures() })
  }

  // ── Fixtures ────────────────────────────────────────────────────────────

  private fun key(fill: Int): Pubkey = Pubkey(ByteArray(32) { fill.toByte() })

  private fun transfer(recipient: Int): Instruction {
    val data = ByteArray(12).also { it[0] = 2; it[4] = 1 }
    return Instruction(
      SYSTEM_PROGRAM,
      listOf(AccountMeta.signerAndWritable(payer.publicKey), AccountMeta.writable(key(recipient))),
      data
    )
  }

  /** A stand-in for a buffer write: 4-byte offset, then [length] bytes of payload. */
  private fun write(offset: Int, length: Int): Instruction {
    val data = ByteArray(4 + length)
    for (i in 0 until 4) data[i] = ((offset shr (8 * i)) and 0xFF).toByte()
    return Instruction(WRITER, listOf(AccountMeta.writable(key(77))), data)
  }

  private fun decodeWrite(ix: Instruction): Pair<Int, Int> {
    var offset = 0
    for (i in 0 until 4) offset = offset or ((ix.data[i].toInt() and 0xFF) shl (8 * i))
    return offset to ix.data.size - 4
  }

  private fun confirmedStatus() = kotlinx.serialization.json.buildJsonObject {
    put("slot", kotlinx.serialization.json.JsonPrimitive(1))
    put("confirmations", kotlinx.serialization.json.JsonNull)
    put("err", kotlinx.serialization.json.JsonNull)
    put("confirmationStatus", kotlinx.serialization.json.JsonPrimitive("confirmed"))
  }

  private companion object {
    val SYSTEM_PROGRAM = Pubkey.fromBase58("11111111111111111111111111111111")
    val WRITER = Pubkey(ByteArray(32) { 66 })
  }
}

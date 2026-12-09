package com.selenus.artemis.vtx

import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcClient
import com.selenus.artemis.rpc.RpcException
import com.selenus.artemis.rpc.RpcHttpException
import com.selenus.artemis.rpc.RpcProtocolException
import com.selenus.artemis.rpc.RpcResponseException
import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.TransactionVersion
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Runs the engine pipeline end to end against a scripted RPC, so each test
 * can inspect the exact bytes that were simulated and sent.
 */
class TxEnginePipelineTest {

  // ── v0 ──────────────────────────────────────────────────────────────────

  @Test
  fun `v0 simulates unsigned bytes then sends a signed transaction`() = pipeline {
    val rpc = ScriptedRpc()
    val result = engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, TxConfig(version = TxVersion.V0))

    val success = assertIs<TxResult.Success>(result)
    assertEquals(TransactionVersion.V0, success.version)
    assertEquals(1, success.attempts)

    val simulated = rpc.simulated.single()
    assertEquals(TransactionVersion.V0, simulated.version)
    assertTrue(simulated.missingSigners().isNotEmpty(), "simulation runs before signing")

    val sent = rpc.sent.single()
    assertTrue(sent.verifySignatures())
    assertEquals(sent.signature, success.signature)
    assertContentEquals(simulated.messageBytes, sent.messageBytes)
  }

  @Test
  fun `v0 places compute budget once with the config overriding inline instructions`() = pipeline {
    val rpc = ScriptedRpc()
    val instructions = listOf(
      computeUnitLimit(300_000),
      transfer(payer.publicKey, key(9), 5)
    )
    val config = TxConfig(version = TxVersion.V0, computeUnitLimit = 100_000, computeUnitPrice = 7)
    assertIs<TxResult.Success>(engine(rpc).execute(instructions, payer, config))

    val sent = rpc.sent.single()
    assertEquals(3, sent.instructions.size)
    assertEquals(100_000L, sent.computeBudget.computeUnitLimit)
    assertEquals(7L, sent.computeBudget.computeUnitPrice)
    val budgetCount = sent.instructions.count { sent.staticAccountKeys[it.programIdIndex] == COMPUTE_BUDGET }
    assertEquals(2, budgetCount)
  }

  @Test
  fun `v0 over the packet size fails before anything is sent and says how to fix it`() = pipeline {
    val rpc = ScriptedRpc()
    val result = engine(rpc).execute(manyTransfers(30), payer, TxConfig(version = TxVersion.V0))

    val failed = assertIs<TxResult.SendFailed>(result)
    val error = assertIs<TransactionTooLargeException>(failed.error)
    assertTrue(error.message!!.contains("TxVersion.V1"))
    assertTrue(rpc.sent.isEmpty())
    assertTrue(rpc.simulated.isEmpty())
  }

  // ── v1 ──────────────────────────────────────────────────────────────────

  @Test
  fun `v1 sizes its limits and fee from the simulation`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.unitsConsumed = 450
    rpc.loadedAccountsDataSize = 4096
    val config = TxConfig(version = TxVersion.V1, computeUnitPrice = 5_000)
    val result = engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, config)

    assertEquals(TransactionVersion.V1, assertIs<TxResult.Success>(result).version)

    // The simulated build asks for the maximum so the node can measure usage.
    val simulated = assertIs<WireTransaction.V1>(rpc.simulated.single())
    assertEquals(V1TransactionConfig.MAX_COMPUTE_UNIT_LIMIT, simulated.config.computeUnitLimit)
    assertEquals(V1TransactionConfig.MAX_LOADED_ACCOUNTS_DATA_SIZE, simulated.config.loadedAccountsDataSizeLimit)
    assertNull(simulated.config.priorityFeeLamports)

    // What is signed carries the measured usage plus the 10% margin.
    val sent = assertIs<WireTransaction.V1>(rpc.sent.single())
    assertEquals(495L, sent.config.computeUnitLimit)
    // 10% of 4096 is less than the fixed 10 KiB of room, so that applies.
    assertEquals(4096L + 10_240L, sent.config.loadedAccountsDataSizeLimit)
    // 495 units at 5000 micro-lamports is 2.475 lamports, rounded up.
    assertEquals(3L, sent.config.priorityFeeLamports)
    assertTrue(sent.verifySignatures())
    assertEquals(1, sent.instructions.size, "no ComputeBudget instructions in a v1 body")
  }

  @Test
  fun `provisional simulation reserves the final v1 fee width before dispatch`() = pipeline {
    val rpc = ScriptedRpc()
    val engine = engine(rpc)
    val instructions = listOf(transfer(payer.publicKey, key(9), 5))
    val config = TxConfig(version = TxVersion.V1, computeUnitPrice = 5000)
    val full = requireNotNull(engine.planner(payer.publicKey, config).footprint(instructions))
    val capped = config.copy(v1Limits = config.v1Limits.copy(maxTransactionSize = full.serializedBytes - 1))
    assertNull(engine.planner(payer.publicKey, capped).footprint(instructions))
    assertIs<TxResult.SendFailed>(engine.execute(instructions, payer, capped))
    assertTrue(rpc.simulated.isEmpty())
    assertTrue(rpc.sent.isEmpty())
  }

  @Test
  fun `v1 loaded size margin is proportional for large transactions`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.loadedAccountsDataSize = 2_000_000
    val config = TxConfig(version = TxVersion.V1, resourceLimitMarginPercent = 20)
    assertIs<TxResult.Success>(engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, config))

    val sent = assertIs<WireTransaction.V1>(rpc.sent.single())
    assertEquals(2_400_000L, sent.config.loadedAccountsDataSizeLimit)
    assertEquals(180L, sent.config.computeUnitLimit)
  }

  @Test
  fun `v1 keeps limits the caller set`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.unitsConsumed = 450
    rpc.loadedAccountsDataSize = 4096
    val config = TxConfig(
      version = TxVersion.V1,
      computeUnitLimit = 9_000,
      loadedAccountsDataSizeLimit = 70_000,
      priorityFeeLamports = 1234
    )
    assertIs<TxResult.Success>(engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, config))

    val sent = assertIs<WireTransaction.V1>(rpc.sent.single())
    assertEquals(9_000L, sent.config.computeUnitLimit)
    assertEquals(70_000L, sent.config.loadedAccountsDataSizeLimit)
    assertEquals(1234L, sent.config.priorityFeeLamports)
    assertContentEquals(rpc.simulated.single().messageBytes, sent.messageBytes)
  }

  @Test
  fun `v1 without simulation falls back to defaults that let the transaction run`() = pipeline {
    val rpc = ScriptedRpc()
    val config = TxConfig(version = TxVersion.V1, simulate = false)
    assertIs<TxResult.Success>(engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, config))

    val sent = assertIs<WireTransaction.V1>(rpc.sent.single())
    assertEquals(200_000L, sent.config.computeUnitLimit)
    assertEquals(V1TransactionConfig.MAX_LOADED_ACCOUNTS_DATA_SIZE, sent.config.loadedAccountsDataSizeLimit)
    assertTrue(rpc.simulated.isEmpty())
  }

  @Test
  fun `v1 lifts inline compute budget instructions into the header`() = pipeline {
    val rpc = ScriptedRpc()
    val instructions = listOf(computeUnitLimit(77_000), transfer(payer.publicKey, key(9), 5))
    val config = TxConfig(version = TxVersion.V1, loadedAccountsDataSizeLimit = 50_000)
    assertIs<TxResult.Success>(engine(rpc).execute(instructions, payer, config))

    val sent = assertIs<WireTransaction.V1>(rpc.sent.single())
    assertEquals(77_000L, sent.config.computeUnitLimit)
    assertEquals(1, sent.instructions.size)
    assertFalse(sent.staticAccountKeys.contains(COMPUTE_BUDGET))
  }

  // ── AUTO ────────────────────────────────────────────────────────────────

  @Test
  fun `explicit v0-first auto stays on v0 when the transaction fits`() = pipeline {
    val rpc = ScriptedRpc()
    val config = TxConfig(version = TxVersion.AUTO, preferV1 = false)
    val result = engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, config)
    assertEquals(TransactionVersion.V0, assertIs<TxResult.Success>(result).version)
  }

  @Test
  fun `v0-first auto moves to v1 when the transaction outgrows a v0 packet`() = pipeline {
    val rpc = ScriptedRpc()
    val config = TxConfig(version = TxVersion.AUTO, preferV1 = false)
    val result = engine(rpc).execute(manyTransfers(30), payer, config)

    assertEquals(TransactionVersion.V1, assertIs<TxResult.Success>(result).version)
    val sent = rpc.sent.single()
    assertTrue(sent.serializedSize > TransactionVersion.V0.maxTransactionSize)
    assertTrue(sent.fitsSizeLimit)
    assertEquals(30, sent.instructions.size)
  }

  @Test
  fun `native defaults choose v1 and explicit legacy remains legacy`() = pipeline {
    val instructions = listOf(transfer(payer.publicKey, key(9), 5))
    val rpc = ScriptedRpc()
    val result = assertIs<TxResult.Success>(engine(rpc).execute(instructions, payer))
    assertEquals(TransactionVersion.V1, result.version)
    assertIs<WireTransaction.V1>(rpc.sent.single())
    val legacyRpc = ScriptedRpc()
    val legacy = assertIs<TxResult.Success>(engine(legacyRpc).execute(instructions, payer, TxConfig(version = TxVersion.LEGACY)))
    assertEquals(TransactionVersion.LEGACY, legacy.version)
    assertIs<WireTransaction.Legacy>(legacyRpc.sent.single())
  }

  @Test
  fun `auto reports both limits when the transaction fits neither format`() = pipeline {
    val rpc = ScriptedRpc()
    val config = TxConfig(version = TxVersion.AUTO)
    val failed = assertIs<TxResult.SendFailed>(engine(rpc).execute(manyTransfers(70), payer, config))
    assertIs<TransactionTooLargeException>(failed.error)
    assertTrue(rpc.sent.isEmpty())
  }

  @Test
  fun `auto can build legacy for a legacy only signer`() = pipeline {
    val rpc = ScriptedRpc()
    val config = TxConfig(version = TxVersion.AUTO, allowedTransactionVersions = setOf(com.selenus.artemis.tx.TransactionVersion.LEGACY))
    assertIs<TxResult.Success>(engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, config))
    assertIs<WireTransaction.Legacy>(rpc.sent.single())
    assertTrue(rpc.sent.single().verifySignatures())
  }

  @Test
  fun `explicit unsupported formats fail before the rpc or signer`() = pipeline {
    val rpc = ScriptedRpc()
    val config = TxConfig(version = TxVersion.V1, allowedTransactionVersions = setOf(com.selenus.artemis.tx.TransactionVersion.V0))
    val result = engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, config)
    assertIs<UnsupportedTransactionVersionException>(assertIs<TxResult.SendFailed>(result).error)
    assertTrue(rpc.sendAttempts.isEmpty())
  }

  @Test
  fun `auto cannot promote an oversized transaction to an unsupported format`() = pipeline {
    val rpc = ScriptedRpc()
    val config = TxConfig(version = TxVersion.AUTO, allowedTransactionVersions = setOf(com.selenus.artemis.tx.TransactionVersion.V0))
    assertIs<TransactionTooLargeException>(assertIs<TxResult.SendFailed>(engine(rpc).execute(manyTransfers(35), payer, config)).error)
    assertTrue(rpc.sendAttempts.isEmpty())
  }

  // ── External signing ────────────────────────────────────────────────────

  @Test
  fun `external signer receives zero filled slots where the format puts them`() = pipeline {
    for (version in listOf(TxVersion.V0, TxVersion.V1)) {
      val rpc = ScriptedRpc()
      var handed: ByteArray? = null
      val result = engine(rpc).execute(
        instructions = listOf(transfer(payer.publicKey, key(9), 5)),
        feePayer = payer.publicKey,
        externalSign = { unsigned ->
          handed = unsigned
          WireTransaction.decode(unsigned).signedBy(listOf(payer)).serialize()
        },
        config = TxConfig(version = version)
      )
      assertIs<TxResult.Success>(result)

      val unsigned = handed!!
      val zeros = ByteArray(64)
      if (version == TxVersion.V0) {
        assertEquals(1, unsigned[0].toInt())
        assertContentEquals(zeros, unsigned.copyOfRange(1, 65))
      } else {
        assertEquals(0x81, unsigned[0].toInt() and 0xFF)
        assertContentEquals(zeros, unsigned.copyOfRange(unsigned.size - 64, unsigned.size))
      }
      assertTrue(rpc.sent.single().verifySignatures())
    }
  }

  @Test
  fun `external signer may return only the signature`() = pipeline {
    val rpc = ScriptedRpc()
    val result = engine(rpc).execute(
      instructions = listOf(transfer(payer.publicKey, key(9), 5)),
      feePayer = payer.publicKey,
      externalSign = { unsigned -> payer.sign(WireTransaction.decode(unsigned).messageBytes) },
      config = TxConfig(version = TxVersion.V1)
    )
    assertIs<TxResult.Success>(result)
    assertTrue(rpc.sent.single().verifySignatures())
  }

  @Test
  fun `a signer that signs the serialized transaction is caught before sending`() = pipeline {
    for (version in listOf(TxVersion.V0, TxVersion.V1)) {
      val rpc = ScriptedRpc()
      val result = engine(rpc).execute(
        instructions = listOf(transfer(payer.publicKey, key(9), 5)),
        feePayer = payer.publicKey,
        externalSign = { unsigned -> payer.sign(unsigned) },
        config = TxConfig(version = version)
      )
      val failed = assertIs<TxResult.SendFailed>(result)
      assertTrue(failed.error.message!!.contains("instead of its message"), failed.error.message)
      assertTrue(rpc.sendAttempts.isEmpty())
    }
  }

  @Test
  fun `a signed substitution cannot reach the rpc`() = pipeline {
    val rpc = ScriptedRpc()
    val result = engine(rpc).execute(
      instructions = listOf(transfer(payer.publicKey, key(9), 5)),
      feePayer = payer.publicKey,
      externalSign = { unsigned ->
        val original = WireTransaction.decode(unsigned)
        WireTransaction.unsigned(V1MessageCompiler.compile(
          payer.publicKey, original.recentBlockhash, listOf(transfer(payer.publicKey, key(10), 500))
        )).signedBy(listOf(payer)).serialize()
      },
      config = TxConfig(version = TxVersion.V1)
    )
    assertIs<WalletMessageChangedException>(assertIs<TxResult.SendFailed>(result).error)
    assertTrue(rpc.sendAttempts.isEmpty())
  }

  @Test
  fun `a missing signature is reported and nothing is sent`() = pipeline {
    val rpc = ScriptedRpc()
    val cosigner = Keypair.fromSeed(ByteArray(32) { 2 })
    val instructions = listOf(transfer(payer.publicKey, key(9), 5), transfer(cosigner.publicKey, key(9), 5))
    val failed = assertIs<TxResult.SendFailed>(engine(rpc).execute(instructions, payer))
    assertTrue(failed.error.message!!.contains(cosigner.publicKey.toBase58()))
    assertTrue(rpc.sent.isEmpty())
  }

  // ── Simulation ──────────────────────────────────────────────────────────

  @Test
  fun `a failed simulation stops the pipeline`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.simulationError = JsonPrimitive("AccountNotFound")
    rpc.unitsConsumed = 12
    val result = engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer)

    val failed = assertIs<TxResult.SimulationFailed>(result)
    assertTrue(failed.error!!.contains("AccountNotFound"))
    assertEquals(12L, failed.unitsConsumed)
    assertTrue(rpc.sent.isEmpty())
  }

  // ── Send and retry ──────────────────────────────────────────────────────

  @Test
  fun `a rejected blockhash is replaced and the transaction rebuilt`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.sendFailures.add(preflightFailure(JsonPrimitive("BlockhashNotFound")))
    val result = engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer)

    val success = assertIs<TxResult.Success>(result)
    assertEquals(2, success.attempts)
    assertEquals(2, rpc.sendAttempts.size)
    assertNotEquals(rpc.sendAttempts[0].recentBlockhash, rpc.sendAttempts[1].recentBlockhash)
  }

  @Test
  fun `a dropped connection resends the same bytes instead of signing again`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.sendFailures.add(RpcHttpException(503))
    val result = engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer)

    val success = assertIs<TxResult.Success>(result)
    assertEquals(1, success.attempts)
    assertEquals(2, rpc.sendAttempts.size)
    assertEquals(rpc.sendAttempts[0].signature, rpc.sendAttempts[1].signature)
    assertEquals(1, rpc.blockhashRequests)
  }

  @Test
  fun `a later preflight rejection cannot erase a previous uncertain send`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.sendFailures.add(RpcHttpException(503))
    rpc.sendFailures.add(preflightFailure(JsonPrimitive("BlockhashNotFound")))
    val result = assertIs<TxResult.SendFailed>(engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer))
    assertIs<UnconfirmedSendException>(result.error)
    assertEquals(1, rpc.blockhashRequests)
    assertEquals(2, rpc.sendAttempts.size)
    assertEquals(1, rpc.sendAttempts.map { it.signature }.distinct().size)
    assertEquals(rpc.sendAttempts.first().signature, result.signatureOrNull)
  }

  @Test
  fun `an unidentified rejection or unclassified transport exception remains uncertain`() = pipeline {
    for (failure in listOf(preflightFailure(JsonPrimitive("BlockhashNotFound"), correlated = false),
        IllegalStateException("broken pipe"))) {
      val rpc = ScriptedRpc()
      rpc.sendFailures.add(failure)
      val result = assertIs<TxResult.SendFailed>(engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer))
      assertIs<UnconfirmedSendException>(result.error)
      assertEquals(rpc.sendAttempts.single().signature, result.signatureOrNull)
      assertEquals(1, rpc.blockhashRequests)
    }
  }

  private fun preflightFailure(err: JsonElement, correlated: Boolean = true): RpcResponseException =
    RpcResponseException(buildJsonObject {
      put("code", -32002)
      put("message", "Transaction simulation failed")
      put("data", buildJsonObject { put("err", err) })
    }, "", requestCorrelated = correlated)

  @Test
  fun `an rpc that never acknowledges the send is reported with the signature to check`() = pipeline {
    val rpc = ScriptedRpc()
    repeat(5) { rpc.sendFailures.add(RpcHttpException(502)) }
    val failed = assertIs<TxResult.SendFailed>(
      engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer)
    )
    val error = assertIs<UnconfirmedSendException>(failed.error)
    assertEquals(rpc.sendAttempts.first().signature, error.signature)
    assertEquals(1, rpc.sendAttempts.map { it.signature }.distinct().size, "never signed a second transaction")
  }

  @Test
  fun `malformed rpc acknowledgement is uncertain and keeps original context and signature`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.sendFailures.add(RpcProtocolException("Response ID mismatch"))
    val result = assertIs<TxResult.SendFailed>(
      engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, confirming)
    )
    val failure = assertIs<UnconfirmedSendException>(result.error)
    assertIs<RpcProtocolException>(failure.cause)
    assertEquals(rpc.sendAttempts.single().signature, result.signatureOrNull)
    assertEquals(listOf<Long?>(701L), rpc.sendContextSlots)
    assertEquals(1, rpc.blockhashRequests)
  }

  @Test
  fun `an unexpected rpc acknowledgement retains the actual signature and never re-signs`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.acknowledgement = "unexpected-signature"
    val result = assertIs<TxResult.SendFailed>(
      engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, confirming)
    )
    val error = assertIs<UnconfirmedSendException>(result.error)
    val mismatch = assertIs<RpcSignatureMismatchException>(error.cause)
    assertEquals(rpc.sendAttempts.single().signature, mismatch.expected)
    assertEquals("unexpected-signature", mismatch.received)
    assertEquals(mismatch.expected, result.signatureOrNull)
    assertEquals(1, rpc.blockhashRequests)
    assertEquals(0, rpc.statusRequests)
  }

  @Test
  fun `a program error from preflight is not retried`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.sendFailures.add(preflightFailure(buildJsonObject { put("InstructionError", JsonArray(listOf(JsonPrimitive(0), JsonPrimitive("Custom")))) }))
    val failed = assertIs<TxResult.SendFailed>(
      engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer)
    )
    assertEquals(1, failed.attempts)
    assertEquals(1, rpc.sendAttempts.size)
  }

  // ── Confirmation ────────────────────────────────────────────────────────

  @Test
  fun `confirmation success`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.status = { confirmed() }
    val result = engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, confirming)
    assertIs<TxResult.Success>(result)
  }

  @Test
  fun `a transaction that fails on chain is not signed again`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.status = { failedOnChain() }
    val result = engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, confirming)

    val failed = assertIs<TxResult.SendFailed>(result)
    val error = assertIs<TransactionExecutionException>(failed.error)
    assertEquals(rpc.sent.single().signature, error.signature)
    assertTrue(error.err.contains("InstructionError"))
    assertEquals(1, rpc.blockhashRequests)
  }

  @Test
  fun `an unknown outcome returns ConfirmationFailed and never signs a replacement`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.status = { JsonNull }
    val result = engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, confirming)

    val unconfirmed = assertIs<TxResult.ConfirmationFailed>(result)
    val signatures = rpc.sendAttempts.map { it.signature }.distinct()
    assertEquals(listOf<String?>(unconfirmed.signature), signatures)
    assertTrue(rpc.sendAttempts.size > 1, "the same bytes are rebroadcast while waiting")
    assertEquals(1, rpc.blockhashRequests)
  }

  @Test
  fun `expired blockhash and absent history retain the id without signing a replacement`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.status = { JsonNull }
    rpc.blockHeight = { ScriptedRpc.FIRST_LAST_VALID + 1 }
    val result = assertIs<TxResult.SendFailed>(
      engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, confirming)
    )
    assertIs<BlockhashExpiredException>(result.error)
    assertEquals(rpc.sent.single().signature, result.signatureOrNull)
    assertEquals(1, rpc.blockhashRequests)
    assertEquals(1, rpc.sendAttempts.size)
  }

  @Test
  fun `processed error is not terminal before the fork reaches confirmation`() = pipeline {
    val rpc = ScriptedRpc()
    var polls = 0
    rpc.status = { if (++polls == 1)
      JsonObject((failedOnChain() as JsonObject) + ("confirmationStatus" to JsonPrimitive("processed")))
      else confirmed()
    }
    assertIs<TxResult.Success>(engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, confirming))
    assertEquals(2, polls)
    assertEquals(1, rpc.blockhashRequests)
  }

  @Test
  fun `a transaction that lands in the last valid block is not reported expired`() = pipeline {
    val rpc = ScriptedRpc()
    var polls = 0
    // Unknown for the regular polls, then confirmed on the final look after expiry.
    rpc.status = { if (++polls <= 4) JsonNull else confirmed() }
    rpc.blockHeight = { ScriptedRpc.FIRST_LAST_VALID + 1 }
    val result = engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, confirming)

    assertEquals(1, assertIs<TxResult.Success>(result).attempts)
    assertEquals(1, rpc.blockhashRequests)
  }

  // ── Durable nonce ───────────────────────────────────────────────────────

  @Test
  fun `durable nonce advance is the first instruction ahead of the compute budget`() = pipeline {
    val rpc = ScriptedRpc()
    val nonceAccount = key(0x33)
    val nonceValue = ByteArray(32) { 0x44 }
    rpc.nonceAccountData = ByteArray(80).also { nonceValue.copyInto(it, 40) }

    val config = TxConfig(
      version = TxVersion.V0,
      durableNonce = nonceAccount,
      nonceAuthority = payer.publicKey,
      computeUnitLimit = 50_000,
      computeUnitPrice = 3
    )
    assertIs<TxResult.Success>(engine(rpc).execute(listOf(transfer(payer.publicKey, key(9), 5)), payer, config))

    val sent = rpc.sent.single()
    assertEquals(Base58.encode(nonceValue), sent.recentBlockhash)
    assertEquals(4, sent.instructions.size)
    val first = sent.instructions.first()
    assertEquals(SYSTEM_PROGRAM, sent.staticAccountKeys[first.programIdIndex])
    assertContentEquals(byteArrayOf(4, 0, 0, 0), first.data)
    assertEquals(nonceAccount, sent.staticAccountKeys[first.accountIndexes[0].toInt()])
    assertEquals(COMPUTE_BUDGET, sent.staticAccountKeys[sent.instructions[1].programIdIndex])
    assertEquals(0, rpc.blockhashRequests, "the nonce stands in for the blockhash")
  }

  // ── Fee estimate and unsigned builds ────────────────────────────────────

  @Test
  fun `estimateFee asks about the message not the transaction`() = pipeline {
    val rpc = ScriptedRpc()
    val fee = engine(rpc).estimateFee(listOf(transfer(payer.publicKey, key(9), 5)), payer.publicKey,
      config = TxConfig(version = TxVersion.V0))

    assertEquals(5000L, fee)
    val message = rpc.feeMessages.single()
    assertEquals(0x80, message[0].toInt() and 0xFF)
    assertEquals(TransactionVersion.V0, WireTransaction.fromMessage(message).version)
  }

  @Test
  fun `prepare returns the sized v1 transaction unsigned and sends nothing`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.unitsConsumed = 450
    rpc.loadedAccountsDataSize = 4096
    val prepared = engine(rpc).prepare(
      listOf(transfer(payer.publicKey, key(9), 5)), payer.publicKey, TxConfig(version = TxVersion.V1)
    )

    val ready = assertIs<TxPrepareResult.Ready>(prepared)
    val tx = assertIs<WireTransaction.V1>(ready.transaction)
    assertEquals(495L, tx.config.computeUnitLimit)
    assertEquals(listOf(payer.publicKey), tx.missingSigners())
    assertEquals(450L, ready.simulation?.unitsConsumed)
    assertEquals(ScriptedRpc.FIRST_LAST_VALID, ready.lastValidBlockHeight)
    assertTrue(rpc.sendAttempts.isEmpty())
  }

  @Test
  fun `prepare preserves the slot of the blockhash it used`() = pipeline {
    val rpc = ScriptedRpc()
    val engine = engine(rpc)
    val first = assertIs<TxPrepareResult.Ready>(engine.prepare(listOf(transfer(payer.publicKey, key(9), 5)), payer.publicKey))
    val second = assertIs<TxPrepareResult.Ready>(engine.prepare(listOf(transfer(payer.publicKey, key(9), 5)), payer.publicKey))
    assertEquals(701L, first.minContextSlot)
    assertEquals(702L, second.minContextSlot)
  }

  @Test
  fun `prepare reports a failed simulation`() = pipeline {
    val rpc = ScriptedRpc()
    rpc.simulationError = JsonPrimitive("AccountNotFound")
    val prepared = engine(rpc).prepare(listOf(transfer(payer.publicKey, key(9), 5)), payer.publicKey)
    assertIs<TxPrepareResult.SimulationFailed>(prepared)
  }

  @Test
  fun `buildUnsigned returns the transaction the pipeline would sign`() = pipeline {
    val rpc = ScriptedRpc()
    val unsigned = engine(rpc).builder()
      .add(transfer(payer.publicKey, key(9), 5))
      .feePayer(payer.publicKey)
      .version(TxVersion.V1)
      .buildUnsigned()

    assertEquals(TransactionVersion.V1, unsigned.version)
    assertEquals(listOf(payer.publicKey), unsigned.missingSigners())
    assertTrue(rpc.sent.isEmpty())
    assertTrue(rpc.simulated.isEmpty())
  }

  // ── Fixtures ────────────────────────────────────────────────────────────

  /** JUnit needs test methods to return Unit, whatever the last assertion returns. */
  private fun pipeline(block: suspend () -> Unit): Unit = runBlocking { block() }

  private val payer = Keypair.fromSeed(ByteArray(32) { 1 })

  private val confirming = TxConfig(awaitConfirmation = true, confirmMaxAttempts = 9, confirmSleepMs = 1, retries = 1)

  private fun engine(rpc: ScriptedRpc): TxEngine = TxEngine(RpcApi(rpc))

  private fun key(fill: Int): Pubkey = Pubkey(ByteArray(32) { fill.toByte() })

  private fun transfer(from: Pubkey, to: Pubkey, lamports: Long): Instruction {
    val data = ByteArray(12)
    data[0] = 2
    for (i in 0 until 8) data[4 + i] = ((lamports shr (8 * i)) and 0xFF).toByte()
    return Instruction(
      SYSTEM_PROGRAM,
      listOf(AccountMeta.signerAndWritable(from), AccountMeta.writable(to)),
      data
    )
  }

  /** One transfer per distinct recipient; 30 of them do not fit in 1232 bytes. */
  private fun manyTransfers(count: Int): List<Instruction> =
    (0 until count).map { transfer(payer.publicKey, key(100 + it), 1) }

  private fun computeUnitLimit(units: Int): Instruction {
    val data = ByteArray(5)
    data[0] = 2
    for (i in 0 until 4) data[1 + i] = ((units shr (8 * i)) and 0xFF).toByte()
    return Instruction(COMPUTE_BUDGET, emptyList(), data)
  }

  private fun confirmed(): JsonElement = buildJsonObject {
    put("slot", 777)
    put("confirmations", JsonNull)
    put("err", JsonNull)
    put("confirmationStatus", "finalized")
  }

  private fun failedOnChain(): JsonElement = buildJsonObject {
    put("slot", 777)
    put("confirmations", JsonNull)
    put("err", buildJsonObject { put("InstructionError", buildJsonArray { add(JsonPrimitive(0)); add(JsonPrimitive("Custom")) }) })
    put("confirmationStatus", "finalized")
  }

  private companion object {
    val SYSTEM_PROGRAM = Pubkey.fromBase58("11111111111111111111111111111111")
    val COMPUTE_BUDGET = Pubkey.fromBase58("ComputeBudget111111111111111111111111111111")
  }
}

/**
 * An RPC endpoint that answers from a script and records what it was asked.
 */
internal class ScriptedRpc : RpcClient {
  /** Every transaction handed to simulateTransaction, decoded. */
  val simulated = ArrayList<WireTransaction>()

  /** Every sendTransaction call, including the ones scripted to fail. */
  val sendAttempts = ArrayList<WireTransaction>()
  val sendContextSlots = ArrayList<Long?>()

  /** Transactions the endpoint accepted, without repeats of the same signature. */
  val sent = ArrayList<WireTransaction>()

  val feeMessages = ArrayList<ByteArray>()
  val sendFailures = ArrayDeque<Throwable>()
  var blockhashRequests = 0
  var unitsConsumed: Long = 150
  var loadedAccountsDataSize: Long? = null
  var simulationError: JsonElement = JsonNull
  var status: (String) -> JsonElement = { JsonNull }
  var blockHeight: () -> Long = { 0 }
  var nonceAccountData: ByteArray? = null
  /** Called for every send before the scripted failures; may throw. */
  var onSend: (WireTransaction) -> Unit = {}
  var statusRequests = 0
  var acknowledgement: String? = null

  override suspend fun call(method: String, params: JsonElement?): JsonObject = when (method) {
    "getLatestBlockhash" -> {
      blockhashRequests++
      val n = blockhashRequests
      result(buildJsonObject {
        put("context", buildJsonObject { put("slot", 700L + n) })
        put("value", buildJsonObject {
          put("blockhash", Base58.encode(ByteArray(32) { n.toByte() }))
          put("lastValidBlockHeight", FIRST_LAST_VALID + 150L * (n - 1))
        })
      })
    }
    "simulateTransaction" -> {
      simulated.add(decodeFirstParam(params))
      result(buildJsonObject {
        put("value", buildJsonObject {
          put("err", simulationError)
          put("logs", buildJsonArray { add(JsonPrimitive("Program log: ok")) })
          put("unitsConsumed", unitsConsumed)
          loadedAccountsDataSize?.let { put("loadedAccountsDataSize", it) }
        })
      })
    }
    "sendTransaction" -> {
      val tx = decodeFirstParam(params)
      sendAttempts.add(tx)
      sendContextSlots.add(params!!.jsonArray[1].jsonObject["minContextSlot"]?.jsonPrimitive?.longOrNull)
      onSend(tx)
      sendFailures.removeFirstOrNull()?.let { throw it }
      if (sent.none { it.signature == tx.signature }) sent.add(tx)
      buildJsonObject { put("result", acknowledgement ?: tx.signature) }
    }
    "getSignatureStatuses" -> {
      statusRequests++
      val signature = params!!.jsonArray[0].jsonArray[0].jsonPrimitive.content
      result(buildJsonObject { put("value", JsonArray(listOf(status(signature)))) })
    }
    "getBlockHeight" -> buildJsonObject { put("result", blockHeight()) }
    "getFeeForMessage" -> {
      feeMessages.add(PlatformBase64.decode(params!!.jsonArray[0].jsonPrimitive.content))
      result(buildJsonObject { put("value", 5000) })
    }
    "getAccountInfo" -> result(buildJsonObject {
      val data = nonceAccountData
      if (data == null) {
        put("value", JsonNull)
      } else {
        put("value", buildJsonObject {
          put("data", buildJsonArray { add(JsonPrimitive(PlatformBase64.encode(data))); add(JsonPrimitive("base64")) })
        })
      }
    })
    else -> throw RpcException("Unscripted method $method")
  }

  override suspend fun callBatch(requests: List<Pair<String, JsonElement?>>): List<JsonObject> =
    requests.map { (method, params) -> call(method, params) }

  private fun decodeFirstParam(params: JsonElement?): WireTransaction =
    WireTransaction.decodeBase64(params!!.jsonArray[0].jsonPrimitive.content)

  private fun result(value: JsonObject): JsonObject = buildJsonObject { put("result", value) }

  companion object {
    const val FIRST_LAST_VALID = 1_000L
  }
}

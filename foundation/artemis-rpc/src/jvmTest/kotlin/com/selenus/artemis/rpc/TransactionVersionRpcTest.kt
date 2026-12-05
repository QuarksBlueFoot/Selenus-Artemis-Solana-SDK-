package com.selenus.artemis.rpc

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Request and response handling that changed with v1 transactions.
 *
 * A node answers getTransaction and getBlock with error -32015 when the
 * result contains a transaction newer than `maxSupportedTransactionVersion`,
 * so the default has to cover the newest format this client reads.
 */
class TransactionVersionRpcTest {

  private class Recorder(private val reply: JsonObject) : RpcClient {
    var params: JsonElement? = null
    override suspend fun call(method: String, params: JsonElement?): JsonObject {
      this.params = params
      return reply
    }
    override suspend fun callBatch(requests: List<Pair<String, JsonElement?>>): List<JsonObject> =
      requests.map { call(it.first, it.second) }
  }

  private fun resultOf(value: JsonObject): JsonObject = buildJsonObject { put("result", value) }

  @Test
  fun `getTransaction asks for v1 by default`() = runBlocking {
    val client = Recorder(resultOf(buildJsonObject { put("slot", 1) }))
    RpcApi(client).getTransaction("sig")
    val config = client.params!!.jsonArray[1].jsonObject
    assertEquals(1, config["maxSupportedTransactionVersion"]!!.jsonPrimitive.int)
    assertEquals(RpcApi.MAX_TRANSACTION_VERSION, 1)
  }

  @Test
  fun `getBlock asks for v1 by default`() = runBlocking {
    val client = Recorder(resultOf(buildJsonObject { put("blockHeight", 1) }))
    RpcApi(client).getBlock(5)
    val config = client.params!!.jsonArray[1].jsonObject
    assertEquals(1, config["maxSupportedTransactionVersion"]!!.jsonPrimitive.int)
  }

  @Test
  fun `a caller can still pin an older version`() = runBlocking {
    val client = Recorder(resultOf(buildJsonObject { put("slot", 1) }))
    RpcApi(client).getTransaction("sig", maxSupportedTransactionVersion = 0)
    val config = client.params!!.jsonArray[1].jsonObject
    assertEquals(0, config["maxSupportedTransactionVersion"]!!.jsonPrimitive.int)
  }

  @Test
  fun `simulation result reads loaded accounts data size and treats null err as success`() = runBlocking {
    val client = Recorder(resultOf(buildJsonObject {
      put("value", buildJsonObject {
        put("err", JsonNull)
        put("logs", buildJsonArray { add(JsonPrimitive("Program log: hi")) })
        put("accounts", JsonNull)
        put("unitsConsumed", 450)
        put("returnData", JsonNull)
        put("loadedAccountsDataSize", 977)
      })
    }))
    val result = RpcApi(client).simulateTransactionTyped("AA==")

    assertTrue(result.isSuccess)
    assertFalse(result.isError)
    assertNull(result.err)
    assertNull(result.returnData)
    assertEquals(450L, result.unitsConsumed)
    assertEquals(977L, result.loadedAccountsDataSize)
    assertEquals(listOf("Program log: hi"), result.logs)
  }

  @Test
  fun `simulation result keeps the error and tolerates nodes without the size field`() {
    val result = TransactionSimulationResult.fromJson(buildJsonObject {
      put("err", buildJsonObject { put("InstructionError", buildJsonArray { add(JsonPrimitive(0)) }) })
      put("logs", JsonNull)
      put("unitsConsumed", 12)
    })

    assertTrue(result.isError)
    assertFalse(result.isSuccess)
    assertNull(result.logs)
    assertNull(result.loadedAccountsDataSize)
    assertEquals(12L, result.unitsConsumed)
  }
}

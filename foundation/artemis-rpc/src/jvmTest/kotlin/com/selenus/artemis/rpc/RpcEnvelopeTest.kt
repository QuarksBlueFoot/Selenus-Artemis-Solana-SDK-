package com.selenus.artemis.rpc

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs

class RpcEnvelopeTest {
    private class Transport(val reply: (JsonElement) -> String) : HttpTransport {
        var calls = 0
        override fun postJson(url: String, body: String, headers: Map<String, String>): HttpTransport.Response {
            calls++
            return HttpTransport.Response(200, reply(Json.parseToJsonElement(body)))
        }
    }

    private fun result(request: JsonObject, value: JsonElement): JsonObject = buildJsonObject {
        put("jsonrpc", "2.0")
        put("id", requireNotNull(request["id"]))
        put("result", value)
    }

    @Test
    fun malformedSingleResponsesAreNeverReplayed(): Unit = runBlocking {
        val invalid = listOf(
            """{"jsonrpc":"2.0","id":2,"result":7}""",
            """{"jsonrpc":"2.0","id":"1","result":7}""",
            """{"jsonrpc":"1.0","id":1,"result":7}""",
            """{"jsonrpc":"2.0","id":1}""",
            """{"jsonrpc":"2.0","id":1,"error":null}""",
            """{"jsonrpc":"2.0","id":1,"result":null,"error":{"code":-32602,"message":"bad"}}""",
            """{"jsonrpc":"2.0","id":1,"error":{"code":"-32602","message":"bad"}}""",
            """{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":7}}""",
            """{"jsonrpc":"2.0","id":1,"error":"timeout"}""",
            """["not an envelope"]""",
            """{"jsonrpc":"""
        )
        for (body in invalid) {
            val transport = Transport { body }
            val rpc = JsonRpcClient("https://rpc.example", transport = transport)
            assertFailsWith<RpcProtocolException> { rpc.call("getHealth") }
            assertEquals(1, transport.calls)
        }
    }

    @Test
    fun validNullResultsAndNumericIdsRemainValid(): Unit = runBlocking {
        val transport = Transport { request -> result(request.jsonObject, JsonNull).toString() }
        val rpc = JsonRpcClient("https://rpc.example", transport = transport)
        repeat(2) { assertEquals(JsonNull, rpc.call("getTransaction")["result"]) }
        assertEquals(2, transport.calls)
    }

    @Test
    fun batchResponsesReturnInRequestOrderWithPerItemErrors(): Unit = runBlocking {
        val transport = Transport { request ->
            val items = request.jsonArray
            JsonArray(listOf(
                result(items[2].jsonObject, JsonPrimitive(3)),
                buildJsonObject {
                    put("jsonrpc", "2.0"); put("id", items[1].jsonObject["id"]!!)
                    put("error", buildJsonObject { put("code", -32602); put("message", "invalid params") })
                },
                result(items[0].jsonObject, JsonPrimitive(1))
            )).toString()
        }
        val rpc = JsonRpcClient("https://rpc.example", transport = transport)
        val replies = rpc.callBatchTyped(List(3) { "getSlot" to null })
        assertEquals(JsonPrimitive(1), assertIs<BatchItemResult.Ok>(replies[0]).envelope["result"])
        assertEquals(-32602, assertIs<BatchItemResult.Err>(replies[1]).code)
        assertEquals(JsonPrimitive(3), assertIs<BatchItemResult.Ok>(replies[2]).envelope["result"])
        assertEquals(1, transport.calls)
    }

    @Test
    fun malformedBatchesNeverReplayOrOverwriteAnItem(): Unit = runBlocking {
        val invalid = listOf(
            """[{"jsonrpc":"2.0","id":1,"result":1},{"jsonrpc":"2.0","id":1,"result":2}]""",
            """[{"jsonrpc":"2.0","id":1,"result":1},{"jsonrpc":"2.0","id":9,"result":2}]""",
            """[{"jsonrpc":"2.0","id":1,"result":1}]""",
            """[{"jsonrpc":"2.0","id":1,"result":1},{"jsonrpc":"2.0","id":2,"result":2},{"jsonrpc":"2.0","id":3,"result":3}]"""
        )
        for (body in invalid) {
            val transport = Transport { body }
            val rpc = JsonRpcClient("https://rpc.example", transport = transport)
            assertFailsWith<RpcProtocolException> { rpc.callBatch(List(2) { "getSlot" to null }) }
            assertEquals(1, transport.calls)
        }
    }

    @Test
    fun applicationErrorsDoNotTripHealthyEndpoints(): Unit = runBlocking {
        val endpoint = "https://rpc.example"
        val pool = RpcEndpointPool(listOf(endpoint), RpcEndpointPool.PoolConfig(failureThreshold = 1))
        val transport = Transport { request ->
            buildJsonObject {
                put("jsonrpc", "2.0"); put("id", request.jsonObject["id"]!!)
                put("error", buildJsonObject { put("code", -32602); put("message", "invalid params") })
            }.toString()
        }
        val rpc = JsonRpcClient(pool, transport = transport)
        repeat(3) { assertFailsWith<RpcResponseException> { rpc.call("getBalance") } }
        assertEquals(1, pool.healthyCount())
        assertEquals(3, transport.calls)
    }
}

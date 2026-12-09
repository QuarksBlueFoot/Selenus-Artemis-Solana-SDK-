package com.selenus.artemis.rpc

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.random.Random

class Rpc2RoutingTest {
    private val account = "https://accounts.example"
    private val history = "https://history.example"
    private val live = "https://live.example"

    private class Transport(val reply: (String, JsonElement) -> String) : HttpTransport {
        val calls = ArrayList<String>()
        override fun postJson(url: String, body: String, headers: Map<String, String>): HttpTransport.Response {
            calls.add(url)
            return HttpTransport.Response(200, reply(url, Json.parseToJsonElement(body)))
        }
    }

    private fun response(request: JsonObject, code: Int? = null) = buildJsonObject {
        put("jsonrpc", "2.0")
        put("id", requireNotNull(request["id"]))
        if (code == null) put("result", requireNotNull(request["method"]))
        else put("error", buildJsonObject { put("code", code); put("message", "scripted error") })
    }

    @Test
    fun partitionCoversThe31MovedMethodsWithoutTreatingWritesAsReads() {
        assertEquals(14, Rpc2Methods.accountState.size)
        assertEquals(17, Rpc2Methods.history.size)
        assertTrue((Rpc2Methods.accountState intersect Rpc2Methods.history).isEmpty())
        assertFalse(Rpc2Methods.isReadOnly("sendTransaction"))
        assertFalse(Rpc2Methods.isReadOnly("requestAirdrop"))
        assertFalse(Rpc2Methods.isReadOnly("getUnrecognizedExtension"))
    }

    @Test
    fun proposedServiceExtensionsRouteWithoutChangingStandardMethodCount(): Unit = runBlocking {
        val router = RpcRouter.rpc2(listOf(account), listOf(history), listOf(live))
        assertEquals(setOf("getTokenAccountsByMint"), Rpc2Methods.accountExtensions)
        assertEquals(setOf("getTransactionsForAddress"), Rpc2Methods.historyExtensions)
        val transport = Transport { target, request ->
            val method = request.jsonObject["method"]!!.jsonPrimitive.content
            assertEquals(if (method == "getTokenAccountsByMint") account else history, target)
            response(request.jsonObject).toString()
        }
        val client = JsonRpcClient(router, transport = transport)
        assertEquals("getTokenAccountsByMint", client.call("getTokenAccountsByMint")["result"]!!.jsonPrimitive.content)
        assertEquals("getTransactionsForAddress", client.call("getTransactionsForAddress")["result"]!!.jsonPrimitive.content)
        assertEquals(listOf(account, history), transport.calls)
        assertEquals(RpcMethodCapability.SUPPORTED, router.observedCapability(account, "getTokenAccountsByMint"))
        assertEquals(RpcMethodCapability.UNKNOWN, router.observedCapability(history, "getTokenAccountsByMint"))
        assertTrue(Rpc2Methods.isReadOnly("getTransactionsForAddress"))
        assertEquals(31, (Rpc2Methods.accountState + Rpc2Methods.history).size)
    }

    @Test
    fun cacheObservationsAreBoundedAndExpireIndependently() {
        var time = 0L
        val cache = RpcMethodCache(2, 10) { time }
        cache.observe(account, "getBalance", -32601)
        assertEquals(RpcMethodCapability.UNSUPPORTED, cache.get(account, "getBalance"))
        assertEquals(RpcMethodCapability.UNKNOWN, cache.get(account, "getAccountInfo"))
        assertEquals(RpcMethodCapability.UNKNOWN, cache.get(history, "getBalance"))
        cache.observe(account, "getBalance", -32602)
        assertEquals(RpcMethodCapability.UNSUPPORTED, cache.get(account, "getBalance"))
        cache.observe(account, "getBalance", null)
        assertEquals(RpcMethodCapability.SUPPORTED, cache.get(account, "getBalance"))
        cache.observe(account, "getHealth", -32601)
        cache.get(account, "getBalance")
        cache.observe(history, "getBalance", -32601)
        assertEquals(RpcMethodCapability.UNKNOWN, cache.get(account, "getHealth"))
        time = 10_000_000
        assertEquals(RpcMethodCapability.UNKNOWN, cache.get(account, "getBalance"))
        assertEquals(RpcMethodCapability.UNKNOWN, cache.get(history, "getBalance"))
    }

    @Test
    fun batchPartitionPreservesAllOriginalPositions() {
        val random = Random(924)
        repeat(10_000) {
            val size = random.nextInt(0, 128)
            val routes = List(size) { "endpoint-" + random.nextInt(1, 8) }
            val groups = partitionRpcBatch(List(size) { "getBalance" }, routes)
            assertEquals((0 until size).toList(), groups.flatMap { it.indexes }.sorted())
            groups.forEach { g -> assertEquals(routes.indices.filter { routes[it] == g.endpoint }, g.indexes) }
        }
    }

    @Test
    fun splitReadsRetainOrderAndUseCorrectEndpoints(): Unit = runBlocking {
        val router = RpcRouter.rpc2(listOf(account), listOf(history), listOf(live))
        val transport = Transport { target, request ->
            val items = request.jsonArray.map { it.jsonObject }
            assertTrue(items.all {
                val method = it["method"]!!.jsonPrimitive.content
                target == if (method in Rpc2Methods.accountState) account else history
            })
            JsonArray(items.reversed().map { response(it) }).toString()
        }
        val methods = listOf("getBalance", "getTransaction", "getAccountInfo", "getSignatureStatuses")
        val client = JsonRpcClient(router, transport = transport)
        val answers = client.callBatch(methods.map { it to null })
        assertEquals(methods, answers.map { it["result"]!!.jsonPrimitive.content })
        assertEquals(listOf(account, history), transport.calls)
        assertEquals(RpcMethodCapability.SUPPORTED, router.observedCapability(account, "getBalance"))
    }

    @Test
    fun correlatedMissingReadDiscoversAnAlternateButNotAnotherService(): Unit = runBlocking {
        val alternate = "https://accounts-backup.example"
        val router = RpcRouter.rpc2(listOf(account, alternate), listOf(history), listOf(live)) {
            poolConfig(RpcEndpointPool.PoolConfig(latencyWeightFactor = 0.0))
        }
        val transport = Transport { target, request ->
            response(request.jsonObject, if (target == account) -32601 else null).toString()
        }
        val client = JsonRpcClient(router, transport = transport)
        assertEquals("getBalance", client.call("getBalance")["result"]!!.jsonPrimitive.content)
        assertEquals(listOf(account, alternate), transport.calls)
        assertEquals(RpcMethodCapability.UNSUPPORTED, router.observedCapability(account, "getBalance"))
        client.call("getBalance")
        assertEquals(listOf(account, alternate, alternate), transport.calls)
        assertEquals(RpcMethodCapability.UNKNOWN, router.observedCapability(account, "getAccountInfo"))
    }

    @Test
    fun crossEndpointWritesAreRejectedBeforeAnyPost(): Unit = runBlocking {
        val router = RpcRouter.rpc2(listOf(account), listOf(history), listOf(live))
        val transport = Transport { _, _ -> error("unexpected post") }
        val client = JsonRpcClient(router, transport = transport)
        assertFailsWith<IllegalArgumentException> {
            client.callBatch(listOf("getBalance" to null, "sendTransaction" to null))
        }
        assertFailsWith<IllegalArgumentException> {
            client.callBatch(listOf("getBalance" to null, "requestAirdrop" to null))
        }
        assertTrue(transport.calls.isEmpty())
    }

    @Test
    fun methodMissingForWriteIsNotDiscoveredOrReplayed(): Unit = runBlocking {
        val router = RpcRouter.rpc2(listOf(account), listOf(history), listOf(live, "https://backup.example"))
        val transport = Transport { _, request -> response(request.jsonObject, -32601).toString() }
        val client = JsonRpcClient(router, transport = transport)
        assertEquals(-32601, assertFailsWith<RpcResponseException> { client.call("sendTransaction") }.code)
        assertEquals(1, transport.calls.size)
        assertEquals(RpcMethodCapability.UNKNOWN, router.observedCapability(live, "sendTransaction"))
    }

    @Test
    fun unknownOrUnavailableMethodsNeverBecomeEmptyResults(): Unit = runBlocking {
        val router = RpcRouter.rpc2(listOf(account), listOf(history), listOf(live))
        val transport = Transport { _, request -> response(request.jsonObject, -32601).toString() }
        val client = JsonRpcClient(router, transport = transport)
        assertEquals(-32601, assertFailsWith<RpcResponseException> { client.call("getBalance") }.code)
        assertFailsWith<RpcMethodUnavailableException> { client.call("getBalance") }
        assertEquals(listOf(account), transport.calls)
    }

    @Test
    fun invalidBatchRateReservationFailsBeforeAnyGroupIsPosted(): Unit = runBlocking {
        assertFailsWith<IllegalArgumentException> { RateLimiter.Config(maxRequestsPerSecond = 0) }
        assertFailsWith<IllegalArgumentException> { RateLimiter.Config(methodLimits = mapOf("getBalance" to -1)) }
        val router = RpcRouter.rpc2(listOf(account), listOf(history), listOf(live)) {
            rateLimit(RateLimiter.Config(maxRequestsPerSecond = 4, methodLimits = mapOf("getBalance" to 1)))
        }
        val transport = Transport { _, _ -> error("unexpected post") }
        val client = JsonRpcClient(router, transport = transport)
        assertFailsWith<IllegalArgumentException> {
            client.callBatch(listOf("getBlock" to null, "getBalance" to null, "getBalance" to null))
        }
        assertTrue(transport.calls.isEmpty())
    }

    @Test
    fun aBatchDoesNotReplayWriteOnTransportFailure(): Unit = runBlocking {
        var count = 0
        val transport = object : HttpTransport {
            override fun postJson(url: String, body: String, headers: Map<String, String>): HttpTransport.Response {
                count++
                return HttpTransport.Response(503, "")
            }
        }
        val client = JsonRpcClient(live, transport = transport)
        assertFailsWith<RpcHttpException> {
            client.callBatch(listOf("sendTransaction" to null, "getBalance" to null))
        }
        assertEquals(1, count)
    }
}

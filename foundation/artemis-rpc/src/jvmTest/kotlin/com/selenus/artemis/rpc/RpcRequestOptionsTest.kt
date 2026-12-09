package com.selenus.artemis.rpc

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.*
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.OkHttpClient
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class RpcRequestOptionsTest {
    @Test
    fun attemptLimitsCanOnlyReduceTheConfiguredBudget(): Unit = runBlocking {
        for (configured in 1..128) for (requested in 1..128) {
            assertEquals(minOf(configured, requested),
                executeRpcRequest(RpcRequestOptions(maxAttempts = requested), configured) { it })
        }
        assertEquals(3, executeRpcRequest(RpcRequestOptions(), 3) { it })
        assertFailsWith<IllegalArgumentException> { RpcRequestOptions(timeoutMs = 0) }
        assertFailsWith<IllegalArgumentException> { RpcRequestOptions(maxAttempts = -1) }
    }

    @Test
    fun deadlineIncludesSuspensionAndStructuredCleanup(): Unit = runBlocking {
        var cleaned = false
        assertFailsWith<TimeoutCancellationException> {
            executeRpcRequest(RpcRequestOptions(timeoutMs = 50), 3) {
                try { awaitCancellation() } finally { cleaned = true }
            }
        }
        assertTrue(cleaned)
    }

    @Test
    fun scopedOptionsShareIdsButDoNotChangeTheParentRetryBudget(): Unit = runBlocking {
        val ids = ArrayList<Long>()
        val transport = object : HttpTransport {
            override fun postJson(url: String, body: String, headers: Map<String, String>): HttpTransport.Response {
                val request = Json.parseToJsonElement(body).jsonObject
                ids.add(request["id"]!!.jsonPrimitive.long)
                return HttpTransport.Response(503, "")
            }
        }
        val client = JsonRpcClient("https://rpc.example", transport = transport,
            config = RpcClientConfig(maxAttempts = 3, baseBackoffMs = 0))
        val scoped = client.withRequestOptions(RpcRequestOptions(maxAttempts = 1))
        assertFailsWith<RpcHttpException> { scoped.call("getBalance") }
        assertFailsWith<RpcHttpException> { client.call("getBalance") }
        assertEquals(listOf(1L, 2L, 2L, 2L), ids)
    }

    @Test
    fun cancellationInterruptsCooperativeBlockingTransport(): Unit = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val interrupted = CompletableDeferred<Unit>()
        val transport = object : HttpTransport {
            override fun postJson(url: String, body: String, headers: Map<String, String>): HttpTransport.Response {
                entered.complete(Unit)
                try {
                    Thread.sleep(10_000)
                    error("Transport did not stop")
                } catch (e: InterruptedException) {
                    interrupted.complete(Unit)
                    throw e
                }
            }
        }
        val client = JsonRpcClient("https://rpc.example", transport = transport)
        val job = async { client.call("getHealth") }
        withTimeout(2000) { entered.await() }
        withTimeout(2000) { job.cancelAndJoin(); interrupted.await() }
    }

    @Test
    fun nativeHttpCallIsCancelledWhenTheCallerCancels(): Unit = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val cancelled = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val executor = Executors.newSingleThreadExecutor()
        server.executor = executor
        server.createContext("/rpc") { exchange ->
            try {
                exchange.requestBody.use { it.readBytes() }
                entered.complete(Unit)
                release.await(5, TimeUnit.SECONDS)
            } finally { exchange.close() }
        }
        server.start()
        val http = OkHttpClient.Builder().eventListener(object : EventListener() {
            override fun canceled(call: Call) { cancelled.complete(Unit) }
        }).build()
        try {
            val client = JsonRpcClient("http://127.0.0.1:${server.address.port}/rpc", http = http)
            val job = async { client.call("getHealth") }
            withTimeout(3000) { entered.await() }
            withTimeout(3000) { job.cancelAndJoin(); cancelled.await() }
        } finally {
            release.countDown()
            server.stop(0)
            executor.shutdownNow()
            http.dispatcher.executorService.shutdownNow()
            http.connectionPool.evictAll()
        }
    }

    @Test
    fun nativeWritesDoNotFollowRedirectsOrRetry503(): Unit = runBlocking {
        val count = AtomicInteger()
        val redirected = AtomicInteger()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val executor = Executors.newSingleThreadExecutor()
        server.executor = executor
        server.createContext("/rpc") { exchange ->
            try {
                exchange.requestBody.use { it.readBytes() }
                if (count.incrementAndGet() == 1) {
                    exchange.responseHeaders.add("Location", "/target")
                    exchange.sendResponseHeaders(307, -1)
                } else {
                    exchange.responseHeaders.add("Retry-After", "0")
                    exchange.sendResponseHeaders(503, -1)
                }
            } finally { exchange.close() }
        }
        server.createContext("/target") { exchange ->
            redirected.incrementAndGet()
            exchange.close()
        }
        server.start()
        val http = OkHttpClient()
        try {
            val client = JsonRpcClient("http://127.0.0.1:${server.address.port}/rpc", http = http,
                config = RpcClientConfig(maxAttempts = 3, baseBackoffMs = 0))
            assertEquals(307, assertFailsWith<RpcHttpException> { client.call("requestAirdrop") }.code)
            assertEquals(503, assertFailsWith<RpcHttpException> { client.call("sendTransaction") }.code)
            assertEquals(2, count.get())
            assertEquals(0, redirected.get())
        } finally {
            server.stop(0)
            executor.shutdownNow()
            http.dispatcher.executorService.shutdownNow()
            http.connectionPool.evictAll()
        }
    }
}

package com.selenus.artemis.rpc

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.OkHttpClient
import java.io.ByteArrayInputStream
import java.net.InetSocketAddress
import java.nio.charset.CharacterCodingException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class RawRpcHttpClientTest {
    @Test
    fun strictUtf8AndByteBounds() {
        val text = "{\"id\":\"λ🛰\",\"value\":18446744073709551615}"
        val bytes = text.toByteArray(Charsets.UTF_8)
        assertTrue(RawRpcText.encode(text, bytes.size).contentEquals(bytes))
        assertEquals(text, RawRpcText.read(ByteArrayInputStream(bytes), bytes.size))
        assertFailsWith<IllegalArgumentException> { RawRpcText.encode(text, bytes.size - 1) }
        assertFailsWith<IllegalArgumentException> { RawRpcText.read(ByteArrayInputStream(bytes), bytes.size - 1) }
        assertFailsWith<CharacterCodingException> { RawRpcText.encode("\uD800", 8) }
        assertFailsWith<CharacterCodingException> { RawRpcText.read(ByteArrayInputStream(byteArrayOf(0xc3.toByte(), 0x28)), 8) }
        assertEquals("", RawRpcText.read(ByteArrayInputStream(byteArrayOf()), 1))
        val random = Random(42)
        repeat(10_000) {
            val s = buildString {
                repeat(random.nextInt(0, 100)) {
                    appendCodePoint(random.nextInt(0, 0x110000).let { if (it in 0xd800..0xdfff) 0x20 else it })
                }
            }
            val b = s.toByteArray(Charsets.UTF_8)
            val bound = maxOf(1, b.size)
            assertTrue(RawRpcText.encode(s, bound).contentEquals(b))
            assertEquals(s, RawRpcText.read(ByteArrayInputStream(b), bound))
        }
    }

    @Test
    fun exactTextNoRedirectNoRetryAndBoundedChunkedBody(): Unit = runBlocking {
        val count = AtomicInteger()
        val redirected = AtomicInteger()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/echo") { exchange ->
            try {
                count.incrementAndGet()
                val bytes = exchange.requestBody.use { it.readBytes() }
                exchange.sendResponseHeaders(200, 0)
                exchange.responseBody.use { it.write(bytes) }
            } finally { exchange.close() }
        }
        server.createContext("/redirect") { exchange ->
            count.incrementAndGet()
            exchange.requestBody.use { it.readBytes() }
            exchange.responseHeaders.add("Location", "/target")
            exchange.sendResponseHeaders(307, -1)
            exchange.close()
        }
        server.createContext("/target") { exchange ->
            redirected.incrementAndGet()
            exchange.close()
        }
        server.createContext("/unavailable") { exchange ->
            count.incrementAndGet()
            exchange.requestBody.use { it.readBytes() }
            exchange.responseHeaders.add("Retry-After", "0")
            exchange.sendResponseHeaders(503, -1)
            exchange.close()
        }
        server.createContext("/oversize") { exchange ->
            count.incrementAndGet()
            exchange.requestBody.use { it.readBytes() }
            exchange.sendResponseHeaders(200, 0)
            exchange.responseBody.use { it.write(ByteArray(257) { 65 }) }
            exchange.close()
        }
        server.start()
        val http = OkHttpClient()
        try {
            val client = RawRpcHttpClient(http, 128, 256)
            val url = "http://127.0.0.1:" + server.address.port
            val text = "{\"jsonrpc\":\"2.0\",\"id\":\"λ\",\"params\":[18446744073709551615]}"
            assertEquals(text, client.request(url + "/echo", text))
            assertEquals(307, assertFailsWith<RpcHttpException> { client.request(url + "/redirect", text) }.code)
            assertEquals(503, assertFailsWith<RpcHttpException> { client.request(url + "/unavailable", text) }.code)
            assertFailsWith<IllegalArgumentException> { client.request(url + "/oversize", "{}") }
            assertFailsWith<IllegalArgumentException> { client.request(url + "/echo", "λ".repeat(65)) }
            assertEquals(4, count.get())
            assertEquals(0, redirected.get())
        } finally {
            server.stop(0)
            http.dispatcher.executorService.shutdownNow()
            http.connectionPool.evictAll()
        }
    }

    @Test
    fun abortCancelsActualNativeCall(): Unit = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val cancelled = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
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
            val client = RawRpcHttpClient(http, 128, 256)
            val job = async { client.request("http://127.0.0.1:" + server.address.port + "/rpc", "{}") }
            withTimeout(3000) { entered.await() }
            withTimeout(3000) { job.cancelAndJoin(); cancelled.await() }
        } finally {
            release.countDown()
            server.stop(0)
            http.dispatcher.executorService.shutdownNow()
            http.connectionPool.evictAll()
        }
    }
}

package com.selenus.artemis.rpc

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlin.test.assertFailsWith

/**
 * Tests for BlockhashCache and RpcRouter.
 */
class BlockhashCacheAndRouterTest {

    // ════════════════════════════════════════════════════════════════════════
    // RpcRouter tests
    // ════════════════════════════════════════════════════════════════════════

    @Test
    fun `router requires fallback endpoint`() {
        assertFailsWith<IllegalArgumentException> {
            RpcRouter.build {
                route("sendTransaction") to "https://fast.example.com"
                // no fallback
            }
        }
    }

    @Test
    fun `router builds successfully with fallback`() {
        val router = RpcRouter.build {
            fallback("https://fallback.example.com")
        }
        assertNotNull(router)
    }

    @Test
    fun `router directs method to correct endpoint`() = kotlinx.coroutines.runBlocking {
        val router = RpcRouter.build {
            route("sendTransaction") to "https://fast.example.com"
            route("getAccountInfo", "getBalance") to "https://read.example.com"
            fallback("https://fallback.example.com")
        }

        val sendEndpoint = router.selectEndpoint("sendTransaction")
        assertEquals("https://fast.example.com", sendEndpoint)

        val readEndpoint = router.selectEndpoint("getAccountInfo")
        assertEquals("https://read.example.com", readEndpoint)

        val balanceEndpoint = router.selectEndpoint("getBalance")
        assertEquals("https://read.example.com", balanceEndpoint)
    }

    @Test
    fun `router falls back for unknown methods`() = kotlinx.coroutines.runBlocking {
        val router = RpcRouter.build {
            route("sendTransaction") to "https://fast.example.com"
            fallback("https://fallback.example.com")
        }

        val endpoint = router.selectEndpoint("getSlot")
        assertEquals("https://fallback.example.com", endpoint)
    }

    @Test
    fun `router reports success and failure correctly`() = kotlinx.coroutines.runBlocking {
        val router = RpcRouter.build {
            route("sendTransaction") to "https://fast.example.com"
            fallback("https://fallback.example.com")
        }

        // Report success
        router.reportSuccess("sendTransaction", "https://fast.example.com", 50)

        // Report failure
        router.reportFailure("sendTransaction", "https://fast.example.com")

        // Should still be usable (not circuit-broken after 1 failure)
        val endpoint = router.selectEndpoint("sendTransaction")
        assertEquals("https://fast.example.com", endpoint)
    }

    @Test
    fun `router shares pool for methods with same endpoints`() = kotlinx.coroutines.runBlocking {
        val router = RpcRouter.build {
            route("getAccountInfo", "getBalance") to "https://read.example.com"
            fallback("https://fallback.example.com")
        }

        // Both methods should resolve to the same endpoint
        assertEquals(
            router.selectEndpoint("getAccountInfo"),
            router.selectEndpoint("getBalance")
        )
    }

    @Test
    fun `router supports multiple fallback endpoints`() = kotlinx.coroutines.runBlocking {
        val router = RpcRouter.build {
            fallback("https://primary.example.com", "https://secondary.example.com")
        }

        // Should get the primary (lowest latency by default)
        val endpoint = router.selectEndpoint("anything")
        assertTrue(
            endpoint == "https://primary.example.com" || endpoint == "https://secondary.example.com"
        )
    }

    @Test
    fun `router can be used with Connection`() {
        val router = RpcRouter.build {
            route("sendTransaction") to "https://fast.example.com"
            fallback("https://fallback.example.com")
        }

        // Should not throw
        val connection = Connection(router, Commitment.CONFIRMED)
        assertNotNull(connection)
    }

    @Test
    fun `router can be used with JsonRpcClient`() {
        val router = RpcRouter.build {
            fallback("https://fallback.example.com")
        }

        val client = JsonRpcClient(router)
        assertNotNull(client)
    }

    // ════════════════════════════════════════════════════════════════════════
    // RateLimiter tests
    // ════════════════════════════════════════════════════════════════════════

    @Test
    fun `rate limiter allows requests within limit`() = kotlinx.coroutines.runBlocking {
        val limiter = RateLimiter(RateLimiter.Config(maxRequestsPerSecond = 100))

        // Should not block for a few requests
        for (i in 1..5) {
            limiter.acquire("getBalance") // Should complete quickly
        }
    }

    // ════════════════════════════════════════════════════════════════════════
    // BlockhashCache tests
    // ════════════════════════════════════════════════════════════════════════

    @Test
    fun `cached blockhash detects staleness`() {
        val fresh = BlockhashCache.CachedBlockhash(
            blockhash = "abc",
            lastValidBlockHeight = 100,
            fetchedAtMs = System.currentTimeMillis()
        )
        assertTrue(!fresh.isStale(60_000))

        val stale = BlockhashCache.CachedBlockhash(
            blockhash = "abc",
            lastValidBlockHeight = 100,
            fetchedAtMs = System.currentTimeMillis() - 120_000
        )
        assertTrue(stale.isStale(60_000))
    }

    @Test
    fun `BlockhashCache config has sensible defaults`() {
        val config = BlockhashCache.Config()
        assertEquals(5_000, config.refreshIntervalMs)
        assertEquals("finalized", config.commitment)
        assertEquals(10_000, config.maxAgeMs)
    }

    @Test
    fun `cached blockhash is handed out only in the first part of its life`() {
        // 150 blocks at roughly 200 ms each is about 30 seconds of validity.
        val lifetimeMs = 150 * 200L
        val config = BlockhashCache.Config()
        assertTrue(config.maxAgeMs * 2 < lifetimeMs, "leave time to sign and land")
        assertTrue(config.refreshIntervalMs < config.maxAgeMs)
    }

    @Test
    fun `concurrent cache misses share one request and preserve its context`(): Unit = runBlocking {
        var calls = 0
        val rpc = RpcApi(object : RpcClient {
            override suspend fun call(method: String, params: JsonElement?): JsonObject {
                assertEquals("getLatestBlockhash", method)
                calls++
                delay(20)
                return buildJsonObject {
                    put("result", buildJsonObject {
                        put("context", buildJsonObject { put("slot", 123) })
                        put("value", buildJsonObject {
                            put("blockhash", "hash")
                            put("lastValidBlockHeight", 456)
                        })
                    })
                }
            }
            override suspend fun callBatch(requests: List<Pair<String, JsonElement?>>): List<JsonObject> =
                error("not used")
        })
        val cache = BlockhashCache(rpc)
        try {
            val entries = List(32) { async { cache.get() } }.awaitAll()
            assertEquals(1, calls)
            assertTrue(entries.all { it.contextSlot == 123L && it.lastValidBlockHeight == 456L })
            assertEquals("finalized", cache.commitment)
            cache.refresh()
            assertEquals(2, calls)
        } finally {
            cache.close()
        }
    }

    @Test
    fun `cached blockhash expires by block height`() {
        val entry = BlockhashCache.CachedBlockhash("hash", lastValidBlockHeight = 500, fetchedAtMs = 0)
        assertTrue(!entry.isExpiredAt(500), "still valid at its last valid height")
        assertTrue(entry.isExpiredAt(501))
    }
}

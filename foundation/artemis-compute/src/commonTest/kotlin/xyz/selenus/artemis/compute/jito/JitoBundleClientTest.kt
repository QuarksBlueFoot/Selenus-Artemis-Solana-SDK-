package xyz.selenus.artemis.compute.jito

import com.selenus.artemis.rpc.HttpTransport
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcClient
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.Transaction
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds

class JitoBundleClientTest {

    private val payer = Keypair.fromSeed(ByteArray(32) { 3 })
    private val tipAccount = JitoTips.MAINNET_ACCOUNTS[2]
    private val fast = JitoConfig.MAINNET.copy(statusTimeout = 300.milliseconds, pollingInterval = 1.milliseconds)
    private val fastRetry = BundleRetryConfig(
        rateLimitDelay = 1.milliseconds,
        expiryTimeout = 500.milliseconds,
        expiryPollInterval = 1.milliseconds
    )

    // ── Sending ─────────────────────────────────────────────────────────────

    @Test
    fun `a bundle is sent base64 encoded to the bundles endpoint`() = runBlocking {
        val engine = BlockEngine()
        engine.on("sendBundle") { JsonPrimitive("bundle-1") }
        val jito = JitoBundleClient(engine, JitoConfig.MAINNET.copy(uuid = "key-1"))
        val txs = listOf(transfer(1, tip = 5_000), transfer(2))

        val id = jito.sendBundle(txs)

        assertEquals("bundle-1", id)
        val request = engine.requests.single()
        assertEquals("https://mainnet.block-engine.jito.wtf/api/v1/bundles", request.url)
        assertEquals("key-1", request.headers["x-jito-auth"])
        val params = request.params.jsonArray
        val sent = params[0].jsonArray.map { PlatformBase64.decode(it.jsonPrimitive.content) }
        assertEquals(2, sent.size)
        sent.zip(txs).forEach { (a, b) -> assertContentEquals(b, a) }
        assertEquals("base64", params[1].jsonObject["encoding"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a bundle without a tip is refused before anything is sent`() = runBlocking {
        val engine = BlockEngine()
        val jito = JitoBundleClient(engine)

        val error = assertFailsWith<IllegalArgumentException> { jito.sendBundle(listOf(transfer(1))) }
        assertTrue(error.message!!.contains("no tip"), error.message)
        assertTrue(engine.requests.isEmpty())

        val low = assertFailsWith<IllegalArgumentException> { jito.sendBundle(listOf(transfer(1, tip = 999))) }
        assertTrue(low.message!!.contains("999"), low.message)

        val notATipAccount = Transaction(payer.publicKey, BLOCKHASH, listOf(systemTransfer(key(9), 50_000)))
            .sign(listOf(payer)).serialize()
        assertFailsWith<IllegalArgumentException> { jito.sendBundle(listOf(notATipAccount)) }

        val result = jito.submitBundle(Bundle.of(listOf(transfer(1))))
        assertIs<BundleSubmissionResult.Rejected>(result)
        assertNull(result.code)
    }

    @Test
    fun `a tip paid through a program can be allowed`() = runBlocking {
        val engine = BlockEngine()
        engine.on("sendBundle") { JsonPrimitive("bundle-2") }
        val jito = JitoBundleClient(engine, JitoConfig.MAINNET.copy(requireTip = false))
        assertEquals("bundle-2", jito.sendBundle(listOf(transfer(1))))
    }

    @Test
    fun `tips are summed over the bundle`() {
        val bundle = Bundle.of(listOf(transfer(1, tip = 2_000), transfer(2, tip = 3_000), transfer(3)))
        assertEquals(5_000, bundle.tipLamports())
        assertEquals(0, bundle.tipLamports(listOf(key(77))))
    }

    @Test
    fun `bundles must be signed and at most five transactions`() {
        val unsigned = Transaction(payer.publicKey, BLOCKHASH, listOf(systemTransfer(key(9), 1))).serializeUnsigned()
        assertFailsWith<IllegalArgumentException> { Bundle.of(listOf(unsigned)) }
        assertFailsWith<IllegalArgumentException> { Bundle.of((1..6).map { transfer(it, tip = 1_000) }) }
        assertFailsWith<IllegalArgumentException> { Bundle.of(emptyList()) }
        assertFailsWith<IllegalArgumentException> { Bundle.of(listOf(byteArrayOf(1, 2, 3))) }
    }

    @Test
    fun `block engine errors are reported with their code`() = runBlocking {
        val engine = BlockEngine()
        engine.onError("sendBundle", -32602, "bundle contains an expired blockhash")
        val jito = JitoBundleClient(engine)

        val error = assertFailsWith<JitoException> { jito.sendBundle(listOf(transfer(1, tip = 1_000))) }
        assertEquals(-32602, error.code)
        assertTrue(error.message!!.contains("expired blockhash"))

        val result = jito.submitBundle(Bundle.of(listOf(transfer(1, tip = 1_000))))
        assertIs<BundleSubmissionResult.Rejected>(result)
        assertEquals(-32602, result.code)
    }

    @Test
    fun `rate limiting is recognised`() = runBlocking {
        val engine = BlockEngine()
        engine.httpStatus = 429
        val jito = JitoBundleClient(engine)

        val error = assertFailsWith<JitoException> { jito.sendBundle(listOf(transfer(1, tip = 1_000))) }
        assertTrue(error.isRateLimited)

        val result = jito.submitBundle(Bundle.of(listOf(transfer(1, tip = 1_000))))
        assertIs<BundleSubmissionResult.Failed>(result)
        assertEquals(429, result.httpStatus)
    }

    @Test
    fun `a bundle-only transaction returns the bundle id from the response header`() = runBlocking {
        val engine = BlockEngine()
        engine.on("sendTransaction") { JsonPrimitive("sig-1") }
        engine.responseHeaders = mapOf("x-bundle-id" to "bundle-9")
        val jito = JitoBundleClient(engine)

        val result = jito.sendTransaction(transfer(1, tip = 1_000), bundleOnly = true)

        assertEquals(JitoSendResult("sig-1", "bundle-9"), result)
        assertEquals("https://mainnet.block-engine.jito.wtf/api/v1/transactions?bundleOnly=true", engine.requests.single().url)
    }

    // ── Tip accounts ────────────────────────────────────────────────────────

    @Test
    fun `tip accounts are fetched once when the config does not list them`() = runBlocking {
        val engine = BlockEngine()
        val testnetTip = key(44)
        engine.on("getTipAccounts") { JsonArray(listOf(JsonPrimitive(testnetTip.toBase58()))) }
        engine.on("sendBundle") { JsonPrimitive("bundle-t") }
        val jito = JitoBundleClient(engine, JitoConfig.TESTNET)

        val tx = Transaction(payer.publicKey, BLOCKHASH, listOf(systemTransfer(testnetTip, 1_000)))
            .sign(listOf(payer)).serialize()
        assertEquals("bundle-t", jito.sendBundle(listOf(tx)))
        assertEquals(listOf(testnetTip), jito.getTipAccounts())
        assertEquals(1, engine.requests.count { it.method == "getTipAccounts" })
        assertTrue(engine.requests.first().url.startsWith("https://testnet.block-engine.jito.wtf/"))
    }

    // ── Status ──────────────────────────────────────────────────────────────

    @Test
    fun `statuses are read from both status calls`(): Unit = runBlocking {
        val engine = BlockEngine()
        engine.on("getInflightBundleStatuses") {
            value(
                inflight("a", "Landed", 120),
                inflight("b", "Pending", null),
                inflight("c", "Failed", null),
                inflight("d", "Invalid", null)
            )
        }
        engine.on("getBundleStatuses") {
            value(buildJsonObject {
                put("bundle_id", "a")
                put("transactions", JsonArray(listOf(JsonPrimitive("s1"), JsonPrimitive("s2"))))
                put("slot", 120)
                put("confirmation_status", "confirmed")
                put("err", buildJsonObject { put("Ok", JsonNull) })
            })
        }
        val jito = JitoBundleClient(engine)

        val inflight = jito.getInflightBundleStatuses(listOf("a", "b", "c", "d"))
        assertEquals(
            listOf(BundleStatus.LANDED, BundleStatus.PENDING, BundleStatus.FAILED, BundleStatus.INVALID),
            inflight.map { it.status }
        )
        assertEquals(120L, inflight[0].landedSlot)

        val landed = jito.getBundleStatuses(listOf("x", "a"))
        assertNull(landed[0])
        assertEquals(LandedBundle("a", listOf("s1", "s2"), 120, "confirmed", null), landed[1])

        assertFailsWith<IllegalArgumentException> { jito.getBundleStatuses((1..6).map { "id$it" }) }
    }

    @Test
    fun `tracking follows a bundle until it lands`() = runBlocking {
        val engine = BlockEngine()
        val replies = ArrayDeque(listOf("Invalid", "Pending", "Pending", "Landed"))
        engine.on("getInflightBundleStatuses") {
            val status = replies.removeFirstOrNull() ?: "Landed"
            value(inflight("a", status, if (status == "Landed") 77 else null))
        }
        val updates = JitoBundleClient(engine, fast).trackBundle("a").toList()

        assertEquals(listOf(BundleStatus.INVALID, BundleStatus.PENDING, BundleStatus.LANDED), updates.map { it.status })
        assertEquals(77L, updates.last().landedSlot)
    }

    @Test
    fun `waiting gives up after the status timeout`() = runBlocking {
        val engine = BlockEngine()
        engine.on("getInflightBundleStatuses") { value(inflight("a", "Pending", null)) }
        val final = JitoBundleClient(engine, fast).awaitBundle("a")
        assertEquals(BundleStatus.PENDING, final.status)
    }

    // ── Landing ─────────────────────────────────────────────────────────────

    @Test
    fun `a failed bundle is rebuilt with a higher tip`() = runBlocking {
        val engine = BlockEngine()
        var sends = 0
        engine.on("sendBundle") { JsonPrimitive("bundle-${++sends}") }
        engine.on("getInflightBundleStatuses") {
            value(if (sends == 1) inflight("bundle-1", "Failed", null) else inflight("bundle-2", "Landed", 500))
        }
        val rpc = ChainRpc()
        val tips = ArrayList<Long>()

        val result = JitoBundleClient(engine, fast).landBundle(rpc.api, 1_000, fastRetry) { tip ->
            tips.add(tip)
            listOf(transfer(1, tip = tip))
        }

        assertIs<BundleLandingResult.Landed>(result)
        assertEquals("bundle-2", result.bundleId)
        assertEquals(500L, result.slot)
        assertEquals(listOf(1_000L, 1_500L), tips)
        assertEquals(0, rpc.calls.size, "a failed bundle needs no expiry check")
    }

    @Test
    fun `an attempt that times out is rebuilt only after its blockhash expires`() = runBlocking {
        val engine = BlockEngine()
        var sends = 0
        engine.on("sendBundle") { JsonPrimitive("bundle-${++sends}") }
        engine.on("getInflightBundleStatuses") {
            value(if (sends == 1) inflight("bundle-1", "Pending", null) else inflight("bundle-2", "Landed", 9))
        }
        val rpc = ChainRpc(validChecks = 3)

        val result = JitoBundleClient(engine, fast).landBundle(rpc.api, 1_000, fastRetry) { tip ->
            listOf(transfer(1, tip = tip))
        }

        assertIs<BundleLandingResult.Landed>(result)
        assertEquals(2, sends)
        assertEquals(4, rpc.calls.count { it == "isBlockhashValid" })
        assertEquals(1, rpc.calls.count { it == "getSignatureStatuses" })
        assertTrue(rpc.calls.indexOf("getSignatureStatuses") > rpc.calls.lastIndexOf("isBlockhashValid"))
    }

    @Test
    fun `an attempt that landed late is not sent again`() = runBlocking {
        val engine = BlockEngine()
        var sends = 0
        engine.on("sendBundle") { JsonPrimitive("bundle-${++sends}") }
        engine.on("getInflightBundleStatuses") { value(inflight("bundle-1", "Pending", null)) }
        val rpc = ChainRpc(landed = true)

        val result = JitoBundleClient(engine, fast).landBundle(rpc.api, 1_000, fastRetry) { tip ->
            listOf(transfer(1, tip = tip), transfer(2))
        }

        assertIs<BundleLandingResult.Landed>(result)
        assertEquals(1, sends)
        assertEquals(42L, result.slot)
    }

    @Test
    fun `a durable nonce bundle that times out is left unresolved`() = runBlocking {
        val engine = BlockEngine()
        var sends = 0
        engine.on("sendBundle") { JsonPrimitive("bundle-${++sends}") }
        engine.on("getInflightBundleStatuses") { value(inflight("bundle-1", "Pending", null)) }
        val rpc = ChainRpc()

        val result = JitoBundleClient(engine, fast).landBundle(rpc.api, 1_000, fastRetry) { tip ->
            val advance = Instruction(
                JitoTips.SYSTEM_PROGRAM,
                listOf(AccountMeta.writable(key(60)), AccountMeta.readOnly(key(61)), AccountMeta.signer(payer.publicKey)),
                byteArrayOf(4, 0, 0, 0)
            )
            listOf(
                Transaction(payer.publicKey, BLOCKHASH, listOf(advance, JitoTips.instruction(payer.publicKey, tip, tipAccount)))
                    .sign(listOf(payer)).serialize()
            )
        }

        assertIs<BundleLandingResult.Unresolved>(result)
        assertEquals(1, sends)
        assertTrue(rpc.calls.isEmpty())
    }

    @Test
    fun `a refused bundle stops the retries`() = runBlocking {
        val engine = BlockEngine()
        engine.onError("sendBundle", -32602, "invalid bundle")
        val result = JitoBundleClient(engine, fast).landBundle(ChainRpc().api, 1_000, fastRetry) { tip ->
            listOf(transfer(1, tip = tip))
        }
        assertIs<BundleLandingResult.NotLanded>(result)
        assertEquals(1, result.attempts.size)
    }

    // ── Fixtures ────────────────────────────────────────────────────────────

    private fun key(fill: Int) = Pubkey(ByteArray(32) { fill.toByte() })

    private fun systemTransfer(to: Pubkey, lamports: Long): Instruction {
        val data = ByteArray(12)
        data[0] = 2
        for (i in 0 until 8) data[4 + i] = ((lamports ushr (8 * i)) and 0xFF).toByte()
        return Instruction(JitoTips.SYSTEM_PROGRAM, listOf(AccountMeta.signerAndWritable(payer.publicKey), AccountMeta.writable(to)), data)
    }

    /** A signed transfer to recipient [n], plus a tip when [tip] is set. */
    private fun transfer(n: Int, tip: Long? = null): ByteArray {
        val instructions = listOf(systemTransfer(key(100 + n), 10_000L + n)) +
            listOfNotNull(tip?.let { JitoTips.instruction(payer.publicKey, it, tipAccount) })
        return Transaction(payer.publicKey, BLOCKHASH, instructions).sign(listOf(payer)).serialize()
    }

    private fun Transaction.serializeUnsigned(): ByteArray {
        val message = compileMessage().serialize()
        return byteArrayOf(1) + ByteArray(64) + message
    }

    private fun inflight(id: String, status: String, slot: Long?) = buildJsonObject {
        put("bundle_id", id)
        put("status", status)
        put("landed_slot", slot?.let(::JsonPrimitive) ?: JsonNull)
    }

    private fun value(vararg entries: JsonElement) = buildJsonObject {
        put("context", buildJsonObject { put("slot", 1) })
        put("value", JsonArray(entries.toList()))
    }

    private class Request(val url: String, val headers: Map<String, String>, val method: String, val params: JsonElement)

    /** Answers block engine calls from per-method handlers and records each request. */
    private class BlockEngine : HttpTransport {
        val requests = ArrayList<Request>()
        var httpStatus = 200
        var responseHeaders: Map<String, String> = emptyMap()
        private val handlers = HashMap<String, () -> JsonElement>()
        private val errors = HashMap<String, Pair<Int, String>>()

        fun on(method: String, reply: () -> JsonElement) { handlers[method] = reply }
        fun onError(method: String, code: Int, message: String) { errors[method] = code to message }

        override fun postJson(url: String, body: String, headers: Map<String, String>): HttpTransport.Response {
            val json = Json.parseToJsonElement(body).jsonObject
            val method = json["method"]!!.jsonPrimitive.content
            requests.add(Request(url, headers, method, json["params"]!!))
            if (httpStatus != 200) return HttpTransport.Response(httpStatus, "Too Many Requests")
            val reply = buildJsonObject {
                put("jsonrpc", "2.0")
                put("id", 1)
                val error = errors[method]
                if (error != null) {
                    put("error", buildJsonObject { put("code", error.first); put("message", error.second) })
                } else {
                    put("result", handlers[method]?.invoke() ?: error("No reply for $method"))
                }
            }
            return HttpTransport.Response(200, reply.toString(), responseHeaders)
        }
    }

    /**
     * A cluster RPC whose blockhash stays valid for [validChecks] checks and
     * whose signature statuses are all landed or all absent.
     */
    private class ChainRpc(private val validChecks: Int = 0, private val landed: Boolean = false) : RpcClient {
        val calls = ArrayList<String>()
        val api = RpcApi(this)
        private var checks = 0

        override suspend fun call(method: String, params: JsonElement?): JsonObject {
            calls.add(method)
            val result: JsonElement = when (method) {
                "isBlockhashValid" -> buildJsonObject {
                    put("context", buildJsonObject { put("slot", 1) })
                    put("value", checks++ < validChecks)
                }
                "getSignatureStatuses" -> {
                    val count = params!!.jsonArray[0].jsonArray.size
                    buildJsonObject {
                        put("context", buildJsonObject { put("slot", 1) })
                        put("value", buildJsonArray {
                            repeat(count) {
                                if (landed) add(buildJsonObject {
                                    put("slot", 42)
                                    put("confirmations", JsonNull)
                                    put("err", JsonNull)
                                    put("confirmationStatus", "confirmed")
                                }) else add(JsonNull)
                            }
                        })
                    }
                }
                else -> error("Unexpected $method")
            }
            return buildJsonObject { put("jsonrpc", "2.0"); put("id", 1); put("result", result) }
        }

        override suspend fun callBatch(requests: List<Pair<String, JsonElement?>>): List<JsonObject> =
            requests.map { call(it.first, it.second) }
    }

    private companion object {
        val BLOCKHASH: String = Pubkey(ByteArray(32) { 7 }).toBase58()
    }
}

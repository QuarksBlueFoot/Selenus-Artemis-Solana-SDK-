package com.selenus.artemis.rpc

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import kotlin.test.*
import java.math.BigInteger
import kotlin.random.Random

class RpcReadContextTest {
    private val address = "11111111111111111111111111111111"

    private class Source(var result: JsonElement) : RpcClient {
        val methods = ArrayList<String>()
        val requests = ArrayList<JsonArray>()
        override suspend fun call(method: String, params: JsonElement?): JsonObject {
            methods.add(method)
            requests.add(params!!.jsonArray)
            return buildJsonObject { put("result", result) }
        }
        override suspend fun callBatch(requests: List<Pair<String, JsonElement?>>): List<JsonObject> = error("unexpected batch")
    }

    private fun response(slot: String, value: JsonElement): JsonObject = buildJsonObject {
        put("context", buildJsonObject { put("slot", Json.parseToJsonElement(slot)); put("apiVersion", "4.4.2") })
        put("value", value)
    }

    private fun account() = Json.parseToJsonElement(
        """{"owner":"$address","lamports":42,"executable":false,"rentEpoch":18446744073709551615,"data":["AQI=","base64"],"space":2}"""
    )

    @Test
    fun unsignedSlotAndLamportsRemainExact(): Unit = runBlocking {
        val maximum = ULong.MAX_VALUE.toString()
        val source = Source(response(maximum, Json.parseToJsonElement(maximum)))
        val rpc = RpcApi(source)
        val result = rpc.getBalanceUnsignedWithContext(address,
            RpcReadOptions("finalized", ULong.MAX_VALUE))
        assertEquals(ULong.MAX_VALUE, result.context.slot)
        assertEquals(ULong.MAX_VALUE, result.value)
        assertEquals("finalized", result.context.requestedCommitment)
        assertEquals("4.4.2", result.context.apiVersion)
        val token = source.requests.single()[1].jsonObject["minContextSlot"]!!.jsonPrimitive
        assertFalse(token.isString)
        assertEquals(maximum, token.content)
    }

    @Test
    fun staleContextIsRejectedBeforeAccountDecode(): Unit = runBlocking {
        val source = Source(response("50", JsonPrimitive("malformed payload")))
        val rpc = RpcApi(source)
        val error = assertFailsWith<RpcStaleContextException> {
            rpc.getAccountInfoUnsignedWithContext(address, RpcReadOptions(minContextSlot = 51uL))
        }
        assertEquals(51uL, error.minimumSlot)
        assertEquals(50uL, error.reportedSlot)
        source.result = response("51", JsonNull)
        val missing = rpc.getAccountInfoUnsignedWithContext(address, RpcReadOptions(minContextSlot = 51uL))
        assertNull(missing.value)
        assertEquals(51uL, missing.context.slot)
    }

    @Test
    fun accountBatchPreservesNullPositionsAndRequiresOneContext(): Unit = runBlocking {
        val source = Source(response("90", JsonArray(listOf(JsonNull, account(), JsonNull))))
        val rpc = RpcApi(source)
        val result = rpc.getMultipleAccountsUnsignedWithContext(List(3) { address }, RpcReadOptions(minContextSlot = 80uL))
        assertEquals(90uL, result.context.slot)
        assertEquals(3, result.value.size)
        assertNull(result.value.first())
        assertEquals(42uL, result.value[1]?.lamports)
        assertNull(result.value.last())
        assertEquals(listOf("getMultipleAccounts"), source.methods)
        assertEquals("base64", source.requests.single()[1].jsonObject["encoding"]!!.jsonPrimitive.content)
        assertFailsWith<RpcProtocolException> { rpc.getMultipleAccountsUnsignedWithContext(listOf(address)) }
        val count = source.methods.size
        assertFailsWith<IllegalArgumentException> { rpc.getMultipleAccountsUnsignedWithContext(emptyList()) }
        assertFailsWith<IllegalArgumentException> { rpc.getMultipleAccountsUnsignedWithContext(List(101) { address }) }
        assertEquals(count, source.methods.size)
    }

    @Test
    fun missingAndMalformedContextAreNeverFabricated(): Unit = runBlocking {
        val source = Source(buildJsonObject { put("value", JsonNull) })
        val rpc = RpcApi(source)
        assertFailsWith<RpcProtocolException> { rpc.getAccountInfoUnsignedWithContext(address) }
        for (slot in listOf("-1", "1.5", "null", "\"1\"", "18446744073709551616")) {
            source.result = response(slot, JsonNull)
            assertFailsWith<RpcProtocolException> { rpc.getAccountInfoUnsignedWithContext(address) }
        }
    }

    @Test
    fun randomizedFloorComparisonsUseFullUnsignedRange() {
        val random = Random(20261209)
        repeat(10_000) {
            val minimum = random.nextLong().toULong()
            val reported = random.nextLong().toULong()
            val expected = BigInteger(reported.toString()) >= BigInteger(minimum.toString())
            assertEquals(expected, runCatching { RpcReadOptions(minContextSlot = minimum).checkSlot(reported) }.isSuccess)
        }
        for (slot in listOf(0uL, Long.MAX_VALUE.toULong(), Long.MAX_VALUE.toULong() + 1uL, ULong.MAX_VALUE)) {
            RpcReadOptions(minContextSlot = slot).checkSlot(slot)
            RpcReadOptions().checkSlot(slot)
        }
        assertFailsWith<IllegalArgumentException> { RpcReadOptions("unknown") }
    }
}

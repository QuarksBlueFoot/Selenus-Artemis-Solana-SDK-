package com.selenus.artemis.rpc

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class UnsignedAccountModelsTest {
    private val key = "11111111111111111111111111111111"
    private fun json(text: String) = Json.parseToJsonElement(text).jsonObject
    private fun account(balance: String = "42", data: String = """["AQI=","base64"]""") =
        json("""{"value":{"owner":"$key","lamports":$balance,"executable":false,"rentEpoch":18446744073709551615,"space":2,"data":$data}}""")

    @Test
    fun rentExemptSentinelAndExactBalance() {
        val exact = requireNotNull(UnsignedAccountInfo.fromJson(account("18446744073709551615")))
        assertEquals(ULong.MAX_VALUE, exact.lamports)
        assertEquals(ULong.MAX_VALUE, exact.rentEpoch)
        assertEquals(2uL, exact.space)
        assertEquals(1, exact.dataView().u8(0))
        assertFailsWith<RpcUnsignedRangeException> { exact.toLegacy() }
        val legacy = requireNotNull(AccountInfo.fromJson(account()))
        assertEquals(42L, legacy.lamports)
        assertEquals(-1L, legacy.rentEpoch)
        assertEquals(ULong.MAX_VALUE, legacy.rentEpochUnsigned)
        assertNotEquals(legacy, legacy.copy(data = byteArrayOf(1, 3)))
        assertEquals(legacy, legacy.copy(data = legacy.data.copyOf()))
    }

    @Test
    fun unsignedValuesRejectInvalidOrLossyRepresentations() {
        for (invalid in listOf("-1", "18446744073709551616", "1.5", "1e3", "null", "\"1\"")) {
            assertFailsWith<RpcProtocolException> { UnsignedAccountInfo.fromJson(account(invalid)) }
        }
        assertEquals(ULong.MAX_VALUE, readRpcU64(JsonPrimitive("18446744073709551615"), "amount", true))
        assertNull(UnsignedAccountInfo.fromJson(json("""{"value":null}""")))
        assertFailsWith<RpcProtocolException> { UnsignedAccountInfo.fromJson(json("{}")) }
    }

    @Test
    fun binaryEncodingTagsAreHonored() {
        val base58 = requireNotNull(UnsignedAccountInfo.fromJson(account(data = """["5T","base58"]""")))
        assertTrue(base58.data.contentEquals(byteArrayOf(1, 2)))
        assertFailsWith<RpcProtocolException> {
            UnsignedAccountInfo.fromJson(account(data = """["AQI=","base64+zstd"]"""))
        }
        assertFailsWith<RpcProtocolException> { UnsignedAccountInfo.fromJson(account(data = "null")) }
    }

    @Test
    fun parsedTokenAmountsAndSupplyNeverTurnIntoZero() {
        val token = json("""{"value":{"data":{"parsed":{"type":"account","info":{"mint":"$key","owner":"$key","tokenAmount":{"amount":"18446744073709551615","decimals":9},"state":"initialized","isNative":false}}}}}""")
        assertEquals(ULong.MAX_VALUE, UnsignedTokenAccountInfo.fromParsedJson(token)?.amount)
        assertFailsWith<RpcUnsignedRangeException> { TokenAccountInfo.fromParsedJson(token) }
        val mint = json("""{"value":{"data":{"parsed":{"type":"mint","info":{"supply":"9223372036854775808","decimals":6,"isInitialized":true,"mintAuthority":null,"freezeAuthority":null}}}}}""")
        assertEquals(9223372036854775808uL, UnsignedMintInfo.fromParsedJson(mint)?.supply)
        assertFailsWith<RpcUnsignedRangeException> { MintInfo.fromParsedJson(mint) }
        val invalid = json(mint.toString().replace("9223372036854775808", "not-an-amount"))
        assertFailsWith<RpcProtocolException> { UnsignedMintInfo.fromParsedJson(invalid) }
    }

    @Test
    fun unsignedRpcPreservesMissingAccountsAndRejectsCountMismatch(): Unit = runBlocking {
        val client = object : RpcClient {
            var response = json("""{"result":{"value":18446744073709551615}}""")
            override suspend fun call(method: String, params: JsonElement?) = response
            override suspend fun callBatch(requests: List<Pair<String, JsonElement?>>): List<JsonObject> = error("unused")
        }
        val rpc = RpcApi(client)
        assertEquals(ULong.MAX_VALUE, rpc.getBalanceUnsigned(key))
        assertFailsWith<RpcUnsignedRangeException> { rpc.getBalance(key) }
        client.response = buildJsonObject {
            put("result", buildJsonObject {
                put("value", JsonArray(listOf(account()["value"]!!, JsonNull)))
            })
        }
        val accounts = rpc.getMultipleAccountsUnsigned(listOf(key, key))
        assertEquals(42uL, accounts[0]?.lamports)
        assertNull(accounts[1])
        assertFailsWith<RpcProtocolException> { rpc.getMultipleAccountsUnsigned(listOf(key)) }
    }
}

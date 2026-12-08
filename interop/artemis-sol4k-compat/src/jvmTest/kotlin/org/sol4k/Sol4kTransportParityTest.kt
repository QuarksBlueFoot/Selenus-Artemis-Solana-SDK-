package org.sol4k

import java.math.BigInteger
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.sol4k.api.AccountInfo
import org.sol4k.api.TransactionSimulationError
import org.sol4k.exception.RpcException
import org.sol4k.transport.RpcTransport
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class Sol4kTransportParityTest {
    private val key = PublicKey("11111111111111111111111111111111")

    private class Transport(private val answer: (JsonObject) -> JsonElement) : RpcTransport {
        var calls = 0
        var lastUrl = ""
        var lastHeaders: Map<String, String> = emptyMap()
        var lastRequest = JsonObject(emptyMap())
        override fun post(url: String, body: String, headers: Map<String, String>): String {
            calls++
            lastUrl = url
            lastHeaders = headers
            lastRequest = Json.parseToJsonElement(body).jsonObject
            return buildJsonObject {
                put("jsonrpc", "2.0")
                put("id", requireNotNull(lastRequest["id"]))
                put("result", answer(lastRequest))
            }.toString()
        }
    }

    @Test
    fun customTransportReceivesHeadersAndSupportsNativeRpc() {
        val transport = Transport { request ->
            when (request["method"]?.jsonPrimitive?.content) {
                "getBalance" -> Json.parseToJsonElement("""{"value":42}""")
                "getHealth" -> JsonPrimitive("ok")
                else -> error("unexpected method")
            }
        }
        val headers = mutableMapOf("Authorization" to "test-token", "X-Client" to "example")
        val connection = Connection(RpcUrl.MAINNET, transport = transport, headers = headers)
        headers.clear()
        assertEquals(BigInteger.valueOf(42), connection.getBalance(key))
        assertEquals(RpcUrl.MAINNET.value, transport.lastUrl)
        assertEquals(mapOf("Authorization" to "test-token", "X-Client" to "example"), transport.lastHeaders)
        assertEquals("ok", kotlinx.coroutines.runBlocking { connection.asArtemis().getHealth() })
        assertEquals(2, transport.calls)
    }

    @Test
    fun mainnetIsAnEnumConstantAndOldSpellingIsAnAlias() {
        assertEquals(RpcUrl.MAINNET, RpcUrl.valueOf("MAINNET"))
        @Suppress("DEPRECATION")
        assertEquals(RpcUrl.MAINNET, RpcUrl.MAINNNET)
    }

    @Test
    fun preservesRpcErrorsWithoutReplayingTheRequest() {
        var calls = 0
        val response = """{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"invalid params","data":{"reason":"test"}}}"""
        val transport = object : RpcTransport {
            override fun post(url: String, body: String, headers: Map<String, String>): String {
                calls++
                return response
            }
        }
        val connection = Connection("https://rpc.example", transport = transport)
        val failure = assertFailsWith<RpcException> { connection.getHealth() }
        assertEquals(-32602, failure.code)
        assertEquals("invalid params", failure.message)
        assertEquals(response, failure.rawResponse)
        assertEquals(1, calls)
    }

    @Test
    fun simulationPreservesErrorLogsAndOriginalBlockhash() {
        val transport = Transport {
            Json.parseToJsonElement("""{"value":{"err":"BlockhashNotFound","logs":["program log: detail"]}}""")
        }
        val result = assertIs<TransactionSimulationError>(
            Connection("https://rpc.example", transport = transport).simulateTransaction(byteArrayOf(1))
        )
        assertEquals("BlockhashNotFound", result.error)
        assertEquals(listOf("program log: detail"), result.logs)
        val options = transport.lastRequest["params"]!!.jsonArray[1].jsonObject
        assertEquals("false", options["replaceRecentBlockhash"]!!.jsonPrimitive.content)
    }

    @Test
    fun preservesBlockhashSlotAndZeroFee() {
        val transport = Transport { request ->
            when (request["method"]?.jsonPrimitive?.content) {
                "getLatestBlockhash" -> Json.parseToJsonElement("""{"context":{"slot":77},"value":{"blockhash":"hash","lastValidBlockHeight":99}}""")
                else -> Json.parseToJsonElement("""{"value":0}""")
            }
        }
        val connection = Connection("https://rpc.example", transport = transport)
        assertEquals(Blockhash("hash", 77, 99), connection.getLatestBlockhashExtended())
        assertEquals(0L, connection.getFeeForMessage(byteArrayOf(1)))
        val expired = Connection("https://rpc.example", transport = Transport { buildJsonObject { put("value", JsonNull) } })
        assertNull(expired.getFeeForMessage(byteArrayOf(1)))
    }

    @Test
    fun accountValuesDoNotOverflowSignedLong() {
        val account = Json.parseToJsonElement("""{"lamports":18446744073709551615,"owner":"11111111111111111111111111111111","executable":false,"rentEpoch":18446744073709551615,"data":["AQI=","base64"],"space":2}""")
        val transport = Transport { request ->
            if (request["method"]?.jsonPrimitive?.content == "getMultipleAccounts") {
                buildJsonObject { put("value", kotlinx.serialization.json.JsonArray(listOf(account, JsonNull))) }
            } else {
                buildJsonObject { put("value", account) }
            }
        }
        val connection = Connection("https://rpc.example", transport = transport)
        val info: AccountInfo = requireNotNull(connection.getAccountInfo(key))
        val max = BigInteger("18446744073709551615")
        assertEquals(max, info.lamports)
        assertEquals(max, info.rentEpoch)
        assertEquals(2, info.space)
        assertTrue(info.data.contentEquals(byteArrayOf(1, 2)))
        assertEquals(listOf(info, null), connection.getMultipleAccounts(listOf(key, key)))
        assertEquals(max, kotlinx.coroutines.runBlocking { connection.asArtemis().getAccountInfoUnsigned(key.toBase58()) }?.lamports?.toString()?.let(::BigInteger))
        val before = transport.calls
        assertTrue(connection.getMultipleAccounts(emptyList()).isEmpty())
        assertEquals(before, transport.calls)
    }
}

package com.selenus.artemis.rpc

import com.selenus.artemis.runtime.PlatformBase64
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class RentScheduleTest {

    /** The mainnet Rent sysvar as of December 2026: 5080 lamports per byte, threshold 1.0, 50% burn. */
    private val mainnetSysvar = "2BMAAAAAAAAAAAAAAADwPzI="

    @Test
    fun decodesTheSysvar() {
        val schedule = RentSchedule.decode(PlatformBase64.decode(mainnetSysvar))
        assertEquals(RentSchedule.MAINNET_DECEMBER_2026, schedule)
    }

    @Test
    fun minimumBalanceMatchesTheCluster() {
        val mainnet = RentSchedule.MAINNET_DECEMBER_2026
        // getMinimumBalanceForRentExemption on mainnet, December 2026
        assertEquals(650_240L, mainnet.minimumBalance(0))
        assertEquals(1_066_800L, mainnet.minimumBalance(82))
        assertEquals(1_488_440L, mainnet.minimumBalance(165))

        // Devnet charges 2575 per byte
        assertEquals(540_750L, RentSchedule(2_575, 1.0, 50).minimumBalance(82))
        // The schedule before the rent cut: 3480 per byte-year, two years
        assertEquals(1_461_600L, RentSchedule(3_480, 2.0, 50).minimumBalance(82))
    }

    @Test
    fun rejectsShortData() {
        assertFailsWith<IllegalArgumentException> { RentSchedule.decode(ByteArray(16)) }
        assertFailsWith<IllegalArgumentException> { RentSchedule.MAINNET_DECEMBER_2026.minimumBalance(-1) }
    }

    @Test
    fun readsTheScheduleFromTheRentSysvar() = runTest {
        var asked: String? = null
        val client = object : RpcClient {
            override suspend fun call(method: String, params: JsonElement?): JsonObject {
                assertEquals("getAccountInfo", method)
                asked = params!!.jsonArray[0].jsonPrimitive.content
                return buildJsonObject {
                    put("jsonrpc", "2.0")
                    put("id", 1)
                    put("result", buildJsonObject {
                        put("context", buildJsonObject { put("slot", 1) })
                        put("value", buildJsonObject {
                            put("data", JsonArray(listOf(JsonPrimitive(mainnetSysvar), JsonPrimitive("base64"))))
                            put("owner", "Sysvar1111111111111111111111111111111111111")
                            put("lamports", 1_009_200)
                            put("executable", false)
                        })
                    })
                }
            }

            override suspend fun callBatch(requests: List<Pair<String, JsonElement?>>): List<JsonObject> =
                requests.map { call(it.first, it.second) }
        }

        val schedule = RpcApi(client).getRentSchedule()

        assertEquals(RentSchedule.SYSVAR_ADDRESS, asked)
        assertEquals(1_066_800L, schedule.minimumBalance(82))
    }
}

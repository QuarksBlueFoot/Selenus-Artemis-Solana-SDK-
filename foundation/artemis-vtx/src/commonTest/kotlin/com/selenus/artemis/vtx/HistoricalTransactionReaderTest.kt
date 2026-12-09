package com.selenus.artemis.vtx

import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcClient
import com.selenus.artemis.rpc.RpcProtocolException
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.CompiledInstruction
import com.selenus.artemis.tx.MessageHeader
import com.selenus.artemis.tx.TransactionVersion
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import kotlin.test.*

class HistoricalTransactionReaderTest {
    private fun key(n: Int) = Pubkey(ByteArray(32) { n.toByte() })
    private val payer = Keypair.fromSeed(ByteArray(32) { (it + 1).toByte() })
    private val program = key(2)
    private val writable = listOf(key(21), key(22))
    private val readonly = listOf(key(31), key(32))

    private val transaction = WireTransaction.unsigned(MessageV0(
        MessageHeader(1, 0, 1), listOf(payer.publicKey, program), key(3).toBase58(),
        listOf(CompiledInstruction(1, byteArrayOf(0, 2, 3, 4, 5, 2), byteArrayOf(7, -1))),
        listOf(AddressTableLookup(key(10), byteArrayOf(2), byteArrayOf(7)),
            AddressTableLookup(key(11), byteArrayOf(9), byteArrayOf(12)))
    )).signedBy(listOf(payer))

    private fun addresses() = buildJsonObject {
        put("writable", JsonArray(writable.map { JsonPrimitive(it.toBase58()) }))
        put("readonly", JsonArray(readonly.map { JsonPrimitive(it.toBase58()) }))
    }

    private fun metadata(error: JsonElement = JsonNull, includeAddresses: Boolean = true) = buildJsonObject {
        put("err", error)
        put("fee", Json.parseToJsonElement("18446744073709551615"))
        put("computeUnitsConsumed", 345)
        if (includeAddresses) put("loadedAddresses", addresses())
    }

    private fun receipt(tx: WireTransaction = transaction, meta: JsonElement = metadata()) = buildJsonObject {
        put("slot", 777)
        put("version", if (tx.version == TransactionVersion.LEGACY) JsonPrimitive("legacy") else JsonPrimitive(tx.version.rpcValue.toInt()))
        put("transaction", JsonArray(listOf(JsonPrimitive(tx.toBase64()), JsonPrimitive("base64"))))
        put("meta", meta)
    }

    private class Source(var response: JsonElement) : RpcClient {
        val calls = ArrayList<String>()
        override suspend fun call(method: String, params: JsonElement?): JsonObject {
            calls.add(method)
            assertEquals("getTransaction", method)
            val config = params!!.jsonArray[1].jsonObject
            assertEquals("base64", config["encoding"]!!.jsonPrimitive.content)
            assertEquals(1, config["maxSupportedTransactionVersion"]!!.jsonPrimitive.int)
            return buildJsonObject { put("result", response) }
        }
        override suspend fun callBatch(requests: List<Pair<String, JsonElement?>>): List<JsonObject> = error("unexpected batch")
    }

    @Test
    fun singleReceiptFetchPreservesWireAndHistoricalLookupOrder(): Unit = runBlocking {
        val source = Source(receipt())
        val result = assertIs<HistoricalTransactionResult.Found>(
            HistoricalTransactionReader(RpcApi(source)).fetch(transaction.signature!!)
        ).receipt
        assertEquals(listOf("getTransaction"), source.calls)
        assertContentEquals(transaction.serialize(), result.transaction.serialize())
        assertTrue(result.matchesMessage(transaction.messageBytes))
        assertEquals(HistoricalExecutionOutcome.SUCCEEDED, result.executionOutcome)
        assertEquals(777uL, result.slot)
        assertEquals(ULong.MAX_VALUE, result.feeLamports)
        assertEquals(345uL, result.computeUnitsConsumed)
        val accounts = requireNotNull(result.accounts)
        assertEquals(listOf(payer.publicKey, program) + writable + readonly, accounts.map { it.address })
        assertEquals(listOf(2, 9, 7, 12), accounts.drop(2).map { it.lookup!!.tableIndex })
        assertEquals(listOf(key(10), key(11), key(10), key(11)), accounts.drop(2).map { it.lookup!!.table })
        assertEquals(listOf(true, false, true, true, false, false), accounts.map { it.declaredWritable })
        assertEquals(listOf(true, false, false, false, false, false), accounts.map { it.isSigner })
        val ix = requireNotNull(result.inspectInstructions()).single()
        assertEquals(program, ix.program.address)
        assertEquals(listOf(payer.publicKey) + writable + readonly + writable[0], ix.accounts.map { it.address })
        assertContentEquals(byteArrayOf(7, -1), ix.data)
    }

    @Test
    fun absentReceiptAndAbsentMetadataAreDifferent(): Unit = runBlocking {
        val source = Source(JsonNull)
        val reader = HistoricalTransactionReader(RpcApi(source))
        assertIs<HistoricalTransactionResult.NotFound>(reader.fetch(transaction.signature!!))
        source.response = receipt(meta = JsonNull)
        val partial = assertIs<HistoricalTransactionResult.Found>(reader.fetch(transaction.signature!!)).receipt
        assertEquals(HistoricalExecutionOutcome.METADATA_UNAVAILABLE, partial.executionOutcome)
        assertNull(partial.accounts)
        assertNull(partial.inspectInstructions())
        source.response = receipt(meta = metadata(JsonPrimitive("AccountNotFound"), includeAddresses = false))
        val failed = assertIs<HistoricalTransactionResult.Found>(reader.fetch(transaction.signature!!)).receipt
        assertEquals(HistoricalExecutionOutcome.FAILED, failed.executionOutcome)
        assertEquals(JsonPrimitive("AccountNotFound"), failed.executionError)
        assertNull(failed.accounts)
    }

    @Test
    fun malformedReceiptAndWrongSignatureFailClosed() {
        val reader = HistoricalTransactionReader(RpcApi(Source(JsonNull)))
        val valid = receipt()
        for (invalid in listOf(
            JsonObject(valid + ("version" to JsonPrimitive(1))),
            JsonObject(valid + ("slot" to JsonPrimitive(-1))),
            JsonObject(valid + ("meta" to JsonObject(emptyMap()))),
            JsonObject(valid + ("meta" to buildJsonObject {
                put("err", JsonNull)
                put("loadedAddresses", buildJsonObject {
                    put("writable", JsonArray(emptyList()))
                    put("readonly", JsonArray(emptyList()))
                })
            })),
            JsonObject(valid + ("transaction" to JsonArray(listOf(JsonPrimitive(transaction.toBase64()), JsonPrimitive("base58")))))
        )) assertFailsWith<RpcProtocolException> { reader.decode(transaction.signature!!, invalid) }

        val bad = transaction.serialize().also { it[1] = (it[1].toInt() xor 1).toByte() }
        val decodedBad = WireTransaction.decode(bad)
        assertFailsWith<RpcProtocolException> { reader.decode(decodedBad.signature!!, receipt(decodedBad)) }
        assertFailsWith<RpcProtocolException> { reader.decode("wrong-signature", valid) }
        assertFailsWith<RpcProtocolException> {
            HistoricalTransactionReader(RpcApi(Source(JsonNull)), 100).decode(transaction.signature!!, valid)
        }
    }

    @Test
    fun inlineFormatsDoNotNeedLoadedAddresses() {
        val instructions = listOf(com.selenus.artemis.tx.Instruction(program, emptyList(), byteArrayOf(9)))
        val reader = HistoricalTransactionReader(RpcApi(Source(JsonNull)))
        val legacy = WireTransaction.unsigned(com.selenus.artemis.tx.Transaction(
            payer.publicKey, key(3).toBase58(), instructions).compileMessage()).signedBy(listOf(payer))
        val v1 = WireTransaction.unsigned(V1MessageCompiler.compile(
            payer.publicKey, key(3).toBase58(), instructions)).signedBy(listOf(payer))
        for (tx in listOf(legacy, v1)) {
            val result = reader.decode(tx.signature!!, receipt(tx, metadata(includeAddresses = false)))
            assertEquals(tx.version, result.transaction.version)
            assertEquals(program, result.inspectInstructions()!!.single().program.address)
            assertContentEquals(tx.serialize(), result.transaction.serialize())
        }
    }
}

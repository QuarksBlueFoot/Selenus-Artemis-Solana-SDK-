package com.selenus.artemis.wallet

import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcClient
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.TransactionVersion
import com.selenus.artemis.vtx.TransactionExecutionException
import com.selenus.artemis.vtx.TxVersion
import com.selenus.artemis.vtx.UnsupportedTransactionVersionException
import com.selenus.artemis.vtx.TxConfig
import com.selenus.artemis.vtx.TxEngine
import com.selenus.artemis.vtx.TxResult
import com.selenus.artemis.vtx.WireTransaction
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

/**
 * A wallet that supports sign_and_send_transactions submits the
 * transaction itself; the engine prepares it and reads back the outcome.
 */
class WalletSessionSignAndSendTest {

    private val key = Keypair.fromSeed(ByteArray(32) { 4 })
    private val recipient = Pubkey(ByteArray(32) { 9 })
    private val config = TxConfig(awaitConfirmation = true, confirmSleepMs = 1)

    private class Wallet(
        private val key: Keypair,
        private val capabilities: WalletCapabilities = WalletCapabilities.defaultMobile()
    ) : WalletAdapter, WalletAdapterSignAndSend {
        val sent = ArrayList<Pair<WireTransaction, SendTransactionOptions>>()
        var signed = 0
        override val publicKey: Pubkey = key.publicKey
        override suspend fun getCapabilities() = capabilities

        override suspend fun signMessage(message: ByteArray, request: WalletRequest): ByteArray {
            signed++
            val tx = WireTransaction.decode(message)
            return tx.signedBy(listOf(key)).serialize()
        }

        override suspend fun signAndSendTransaction(transaction: ByteArray, options: SendTransactionOptions): SendTransactionResult {
            val tx = WireTransaction.decode(transaction)
            sent.add(tx to options)
            return SendTransactionResult(signature = requireNotNull(tx.signedBy(listOf(key)).signature), confirmed = false)
        }

        override suspend fun signAndSendTransactions(transactions: List<ByteArray>, options: SendTransactionOptions): BatchSendResult =
            error("not used")
    }

    @Test
    fun `the wallet submits a prepared transaction and the result is confirmed by signature`(): Unit = runBlocking {
        val rpc = Chain()
        val wallet = Wallet(key)
        val session = WalletSession.fromAdapter(wallet, TxEngine(RpcApi(rpc)))

        val result = session.sendSol(recipient, 1_000, config)

        assertIs<TxResult.Success>(result)
        val (tx, options) = wallet.sent.single()
        assertEquals(key.publicKey, tx.feePayer)
        assertTrue(tx.missingSigners().contains(key.publicKey), "the wallet signs it")
        assertEquals(1L, options.minContextSlot)
        assertTrue("getSlot" !in rpc.calls, "use the blockhash context without another RPC request")
        assertEquals(0, rpc.calls.count { it == "sendTransaction" }, "the engine did not send it as well")
        assertEquals(result.signature, rpc.statusFor.single())
        assertEquals(0, wallet.signed)
    }

    @Test
    fun `a failing simulation never reaches the wallet`(): Unit = runBlocking {
        val rpc = Chain(simulationError = true)
        val wallet = Wallet(key)
        val result = WalletSession.fromAdapter(wallet, TxEngine(RpcApi(rpc))).sendSol(recipient, 1_000, config)

        assertIs<TxResult.SimulationFailed>(result)
        assertTrue(wallet.sent.isEmpty())
    }

    @Test
    fun `a transaction that fails on chain is reported as such`(): Unit = runBlocking {
        val rpc = Chain(failsOnChain = true)
        val result = WalletSession.fromAdapter(Wallet(key), TxEngine(RpcApi(rpc))).sendSol(recipient, 1_000, config)

        assertIs<TxResult.SendFailed>(result)
        assertIs<TransactionExecutionException>(result.error)
    }

    @Test
    fun `the wallet can be limited to signing`(): Unit = runBlocking {
        val rpc = Chain()
        val wallet = Wallet(key)
        val session = WalletSession.fromAdapter(wallet, TxEngine(RpcApi(rpc)), sendThroughWallet = false)

        val result = session.sendSol(recipient, 1_000, config)

        assertIs<TxResult.Success>(result)
        assertTrue(wallet.sent.isEmpty())
        assertEquals(1, wallet.signed)
        assertEquals(1, rpc.calls.count { it == "sendTransaction" })
    }

    @Test
    fun `auto uses legacy for a legacy only wallet`(): Unit = runBlocking {
        val rpc = Chain()
        val wallet = Wallet(key, WalletCapabilities())
        val session = WalletSession.fromAdapter(wallet, TxEngine(RpcApi(rpc)))
        assertIs<TxResult.Success>(session.sendSol(recipient, 1_000, config.copy(version = TxVersion.AUTO)))
        assertEquals(TransactionVersion.LEGACY, wallet.sent.single().first.version)
    }

    @Test
    fun `default session prefers v1 when both versions are advertised`(): Unit = runBlocking {
        val rpc = Chain()
        val wallet = Wallet(key, WalletCapabilities(supportsVersionedTransactions = true, supportsV1Transactions = true))
        val session = WalletSession.fromAdapter(wallet, TxEngine(RpcApi(rpc)))
        assertIs<TxResult.Success>(session.sendSol(recipient, 1_000))
        assertEquals(TransactionVersion.V1, wallet.sent.single().first.version)
    }

    @Test
    fun `a v1 only wallet receives v1 in auto mode`(): Unit = runBlocking {
        val rpc = Chain()
        val wallet = Wallet(key, WalletCapabilities(supportsLegacyTransactions = false, supportsV1Transactions = true))
        val session = WalletSession.fromAdapter(wallet, TxEngine(RpcApi(rpc)))
        assertIs<TxResult.Success>(session.sendSol(recipient, 1_000, config.copy(version = TxVersion.AUTO)))
        assertEquals(TransactionVersion.V1, wallet.sent.single().first.version)
    }

    @Test
    fun `unsupported explicit versions stop before rpc and wallet approval`(): Unit = runBlocking {
        val rpc = Chain()
        val wallet = Wallet(key)
        val session = WalletSession.fromAdapter(wallet, TxEngine(RpcApi(rpc)))
        val result = assertIs<TxResult.SendFailed>(session.sendSol(recipient, 1_000, config.copy(version = TxVersion.V1)))
        assertIs<UnsupportedTransactionVersionException>(result.error)
        assertEquals(0, result.attempts)
        assertTrue(rpc.calls.isEmpty())
        assertTrue(wallet.sent.isEmpty())
        assertEquals(0, wallet.signed)
    }

    @Test
    fun `wallet with neither signing method fails before approval`(): Unit = runBlocking {
        val rpc = Chain()
        val wallet = Wallet(key, WalletCapabilities.defaultMobile().copy(supportsSignAndSend = false, supportsSignTransactions = false))
        val session = WalletSession.fromAdapter(wallet, TxEngine(RpcApi(rpc)))
        assertIs<TxResult.SendFailed>(session.sendSol(recipient, 1_000, config))
        assertTrue(rpc.calls.isEmpty())
        assertTrue(wallet.sent.isEmpty())
    }

    @Test
    fun `an absent blockhash context is not replaced with an unrelated slot`(): Unit = runBlocking {
        val rpc = Chain(includeContext = false)
        val wallet = Wallet(key)
        val session = WalletSession.fromAdapter(wallet, TxEngine(RpcApi(rpc)))
        assertIs<TxResult.Success>(session.sendSol(recipient, 1_000, config))
        assertEquals(null, wallet.sent.single().second.minContextSlot)
        assertTrue("getSlot" !in rpc.calls)
    }

    /** Just enough of a cluster for prepare, send and status checks. */
    private class Chain(
        private val simulationError: Boolean = false,
        private val failsOnChain: Boolean = false,
        private val includeContext: Boolean = true
    ) : RpcClient {
        val calls = ArrayList<String>()
        val statusFor = ArrayList<String>()

        override suspend fun call(method: String, params: JsonElement?): JsonObject {
            calls.add(method)
            val result: JsonElement = when (method) {
                "getLatestBlockhash" -> context(buildJsonObject {
                    put("blockhash", Pubkey(ByteArray(32) { 7 }).toBase58())
                    put("lastValidBlockHeight", 1_000)
                })
                "simulateTransaction" -> context(buildJsonObject {
                    put("err", if (simulationError) buildJsonObject { put("InstructionError", JsonArray(listOf(JsonPrimitive(0), JsonPrimitive("Custom")))) } else JsonNull)
                    put("logs", JsonArray(listOf(JsonPrimitive("Program 11111111111111111111111111111111 success"))))
                    put("unitsConsumed", 150)
                })
                "getSlot" -> JsonPrimitive(777)
                "getBlockHeight" -> JsonPrimitive(10)
                "sendTransaction" -> JsonPrimitive("engine-sent")
                "getSignatureStatuses" -> {
                    val signature = (params as JsonArray)[0].let { (it as JsonArray)[0] as JsonPrimitive }.content
                    statusFor.add(signature)
                    context(JsonArray(listOf(buildJsonObject {
                        put("slot", 5)
                        put("confirmations", JsonNull)
                        put("err", if (failsOnChain) buildJsonObject { put("InstructionError", JsonArray(listOf(JsonPrimitive(0), JsonPrimitive("Custom")))) } else JsonNull)
                        put("confirmationStatus", "confirmed")
                    })))
                }
                else -> error("Unexpected $method")
            }
            return buildJsonObject { put("jsonrpc", "2.0"); put("id", 1); put("result", result) }
        }

        override suspend fun callBatch(requests: List<Pair<String, JsonElement?>>): List<JsonObject> =
            requests.map { call(it.first, it.second) }

        private fun context(value: JsonElement) = buildJsonObject {
            if (includeContext) put("context", buildJsonObject { put("slot", 1) })
            put("value", value)
        }
    }
}

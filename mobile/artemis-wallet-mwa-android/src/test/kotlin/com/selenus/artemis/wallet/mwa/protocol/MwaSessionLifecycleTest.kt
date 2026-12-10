package com.selenus.artemis.wallet.mwa.protocol

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.int
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MwaSessionLifecycleTest {
    private val key = ByteArray(16) { it.toByte() }

    private class Transport : MwaTransport {
        override val incoming = Channel<ByteArray>(64)
        val outgoing = Channel<ByteArray>(64)
        @Volatile var closed = false
        override fun send(data: ByteArray) {
            check(outgoing.trySend(data).isSuccess)
        }
        override fun close(code: Int, reason: String) {
            closed = true
            incoming.close()
            outgoing.close()
        }
    }

    @Test(timeout = 10_000)
    fun concurrentRequestsUseActualWireSequenceOrder() = runBlocking<Unit> {
        val transport = Transport()
        val session = MwaSession(transport, Aes128Gcm(key))
        val peer = Aes128Gcm(key)
        try {
            val requests = (1..32).map { async(Dispatchers.Default) { session.sendJsonRpc("get_capabilities").await() } }
            for (seq in 1..32) {
                val frame = withTimeout(2000) { transport.outgoing.receive() }
                val request = Json.parseToJsonElement(peer.decrypt(seq, frame).decodeToString()).jsonObject
                val id = request["id"]!!.jsonPrimitive.int
                session.handleIncoming(peer.encrypt(seq, """{"jsonrpc":"2.0","id":$id,"result":{}}""".toByteArray()))
            }
            for (response in requests) assertTrue(response.await().containsKey("result"))
        } finally {
            session.close()
        }
    }

    @Test(timeout = 10_000)
    fun timedOutApprovalClosesTheTransportAndFailsOtherRequests() = runBlocking<Unit> {
        val transport = Transport()
        val session = MwaSession(transport, Aes128Gcm(key))
        try {
            val pending = session.sendJsonRpc("get_capabilities")
            val result = runCatching { session.request("sign_transactions", timeoutMs = 50) }
            assertTrue(result.exceptionOrNull() is TimeoutCancellationException)
            assertTrue(transport.closed)
            assertTrue(pending.isCompleted)
            assertTrue(runCatching { pending.await() }.isFailure)
        } finally {
            session.close()
        }
    }

    @Test(timeout = 10_000)
    fun malformedEncryptedFrameFailsAllPendingRequests() = runBlocking<Unit> {
        val transport = Transport()
        val session = MwaSession(transport, Aes128Gcm(key))
        try {
            val pending = session.sendJsonRpc("get_capabilities")
            assertTrue(runCatching { session.handleIncoming(byteArrayOf(1, 2)) }.isFailure)
            assertTrue(transport.closed)
            assertTrue(runCatching { pending.await() }.isFailure)
        } finally {
            session.close()
        }
    }

    @Test(timeout = 10_000)
    fun transactionSignaturesCrossTheRpcBoundaryAsBase58() = runBlocking<Unit> {
        val transport = Transport()
        val session = MwaSession(transport, Aes128Gcm(key))
        val peer = Aes128Gcm(key)
        val expected = ByteArray(64) { (it + 1).toByte() }
        try {
            val pending = async { MwaClient().signAndSend(session, listOf(byteArrayOf(1))) }
            val frame = withTimeout(2000) { transport.outgoing.receive() }
            val id = Json.parseToJsonElement(peer.decrypt(1, frame).decodeToString()).jsonObject["id"]!!.jsonPrimitive.int
            val encoded = java.util.Base64.getEncoder().encodeToString(expected)
            session.handleIncoming(peer.encrypt(1, """{"jsonrpc":"2.0","id":$id,"result":{"signatures":["$encoded"]}}""".toByteArray()))
            assertEquals(com.selenus.artemis.runtime.Base58.encode(expected), pending.await().single())
        } finally {
            session.close()
        }
    }

    @Test(timeout = 10_000)
    fun typedProtocolErrorsReachTheClient() = runBlocking<Unit> {
        val transport = Transport()
        val session = MwaSession(transport, Aes128Gcm(key))
        val peer = Aes128Gcm(key)
        try {
            val pending = async { runCatching { MwaClient().getCapabilities(session) } }
            val frame = withTimeout(2000) { transport.outgoing.receive() }
            val id = Json.parseToJsonElement(peer.decrypt(1, frame).decodeToString()).jsonObject["id"]!!.jsonPrimitive.int
            session.handleIncoming(peer.encrypt(1, """{"jsonrpc":"2.0","id":$id,"error":{"code":-32601,"message":"method not found"}}""".toByteArray()))
            val error = pending.await().exceptionOrNull() as MwaProtocolException
            assertEquals(-32601, error.code)
            assertEquals("method not found", error.message)
        } finally {
            session.close()
        }
    }
}

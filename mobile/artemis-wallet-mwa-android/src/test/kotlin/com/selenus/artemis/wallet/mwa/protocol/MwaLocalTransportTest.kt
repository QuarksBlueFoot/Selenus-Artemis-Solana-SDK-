package com.selenus.artemis.wallet.mwa.protocol

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket

class MwaLocalTransportTest {
    private val binary = "com.solana.mobilewalletadapter.v1"
    private val text = "$binary.base64"

    private fun Socket.readHeaders(): String {
        val output = ByteArrayOutputStream()
        val marker = byteArrayOf(13, 10, 13, 10)
        var state = 0
        while (state < marker.size) {
            val byte = getInputStream().read()
            check(byte >= 0 && output.size() < 16384)
            output.write(byte)
            state = if (byte == marker[state].toInt()) state + 1 else if (byte == 13) 1 else 0
        }
        return output.toString("US-ASCII")
    }

    private fun Socket.writeBytes(bytes: ByteArray) {
        getOutputStream().write(bytes)
        getOutputStream().flush()
    }

    private fun upgrade(port: Int, protocol: String = binary): ByteArray =
        ("GET /solana-wallet HTTP/1.1\r\nHost: localhost:$port\r\nUpgrade: websocket\r\n" +
            "Connection: keep-alive, Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
            "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: $protocol\r\n\r\n").toByteArray()

    private fun masked(payload: ByteArray, opcode: Int = 2, fin: Boolean = true): ByteArray {
        require(payload.size <= 125)
        val mask = byteArrayOf(9, 8, 7, 6)
        return byteArrayOf(((if (fin) 128 else 0) or opcode).toByte(), (128 or payload.size).toByte()) +
            mask + ByteArray(payload.size) { (payload[it].toInt() xor mask[it and 3].toInt()).toByte() }
    }

    @Test(timeout = 20_000)
    fun bothRolesExchangeBinaryMessagesAcrossLengthBoundaries() = runBlocking<Unit> {
        repeat(3) {
            val server = MwaWebSocketServer()
            val port = server.bind()
            val accepted = async(Dispatchers.IO) { server.accept(2000) }
            val client = MwaLocalWebSocketClient.connect(port, 2000)
            val wallet = accepted.await()
            try {
                for (size in listOf(0, 1, 125, 126, 4096, 65535, 65536, 1 shl 20)) {
                    val bytes = ByteArray(size) { it.toByte() }
                    client.send(bytes)
                    assertArrayEquals(bytes, withTimeout(2000) { wallet.incoming.receive() })
                    wallet.send(bytes)
                    assertArrayEquals(bytes, withTimeout(2000) { client.incoming.receive() })
                }
            } finally {
                client.close(1000, "done")
                wallet.close(1000, "done")
                server.close()
            }
        }
    }

    @Test(timeout = 10_000)
    fun independentBase64PeerCanPipelineFramesAndFragmentMessages() = runBlocking<Unit> {
        val server = MwaWebSocketServer()
        val port = server.bind()
        val accepted = async(Dispatchers.IO) { server.accept(2000) }
        try {
            Socket("127.0.0.1", port).use { raw ->
                raw.soTimeout = 2000
                raw.writeBytes(upgrade(port, text) + masked("AQID".toByteArray(), 1))
                val reply = raw.readHeaders()
                assertTrue("Sec-WebSocket-Protocol: $text\r\n" in reply)
                assertTrue("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" in reply)
                val transport = accepted.await()
                try {
                    assertArrayEquals(byteArrayOf(1, 2, 3), withTimeout(2000) { transport.incoming.receive() })
                    transport.send(byteArrayOf(4, 5, 6))
                    val stream = DataInputStream(raw.getInputStream())
                    assertEquals(129, stream.readUnsignedByte())
                    val size = stream.readUnsignedByte()
                    assertEquals("BAUG", ByteArray(size).also(stream::readFully).decodeToString())
                    raw.writeBytes(masked("AQ".toByteArray(), 1, false) + masked("ID".toByteArray(), 0, true))
                    assertArrayEquals(byteArrayOf(1, 2, 3), withTimeout(2000) { transport.incoming.receive() })
                    raw.writeBytes(byteArrayOf(129.toByte(), 0))
                    assertTrue(withTimeout(2000) { transport.incoming.receiveCatching() }.isClosed)
                } finally {
                    transport.close(1000, "done")
                }
            }
        } finally {
            server.close()
        }
    }

    @Test(timeout = 10_000)
    fun clientWaitsForDelayedWalletListener() = runBlocking<Unit> {
        val port = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }
        val connecting = async(Dispatchers.IO) { MwaLocalWebSocketClient.connect(port, 3000) }
        delay(200)
        val server = MwaWebSocketServer()
        server.bind(port)
        val accepted = async(Dispatchers.IO) { server.accept(2000) }
        val client = connecting.await()
        val wallet = accepted.await()
        client.close(1000, "done")
        wallet.close(1000, "done")
        server.close()
    }

    @Test(timeout = 10_000)
    fun malformedFramesCloseInsteadOfDeliveringData() = runBlocking<Unit> {
        val frames = listOf(
            byteArrayOf(0xc2.toByte(), 0x80.toByte(), 1, 2, 3, 4),
            masked(byteArrayOf(1), 2, false) + masked(byteArrayOf(2)),
            byteArrayOf(0x89.toByte(), 0xfe.toByte(), 0, 126)
        )
        for (frame in frames) {
            val server = MwaWebSocketServer()
            val port = server.bind()
            val accepted = async(Dispatchers.IO) { server.accept(2000) }
            try {
                Socket("127.0.0.1", port).use { raw ->
                    raw.soTimeout = 2000
                    raw.writeBytes(upgrade(port))
                    assertTrue("101" in raw.readHeaders())
                    val transport = accepted.await()
                    try {
                        raw.writeBytes(frame)
                        val result = withTimeout(2000) { transport.incoming.receiveCatching() }
                        assertTrue(result.isClosed)
                        assertNotNull(result.exceptionOrNull())
                    } finally {
                        transport.close(1000, "done")
                    }
                }
            } finally {
                server.close()
            }
        }
    }

    @Test(timeout = 10_000)
    fun unsupportedProtocolReleasesAcceptedSocket() = runBlocking<Unit> {
        val server = MwaWebSocketServer()
        val port = server.bind()
        val accepted = async(Dispatchers.IO) { runCatching { server.accept(1000) } }
        try {
            Socket("127.0.0.1", port).use { raw ->
                raw.soTimeout = 2000
                raw.writeBytes(upgrade(port, "unsupported"))
                assertTrue(accepted.await().isFailure)
                assertEquals(-1, raw.getInputStream().read())
            }
        } finally {
            server.close()
        }
    }

    @Test(timeout = 10_000)
    fun fullQueueIsAnExplicitFailureNotSilentFrameLoss() = runBlocking<Unit> {
        val server = MwaWebSocketServer()
        val port = server.bind()
        val accepted = async(Dispatchers.IO) { server.accept(2000) }
        try {
            Socket("127.0.0.1", port).use { raw ->
                raw.soTimeout = 2000
                raw.writeBytes(upgrade(port))
                raw.readHeaders()
                val transport = accepted.await()
                try {
                    raw.writeBytes((1..17).fold(byteArrayOf()) { bytes, _ -> bytes + masked(byteArrayOf(1)) })
                    // Wait for the reader to close the socket before draining
                    // the queue; no consumer can race the overflow condition.
                    assertEquals(-1, raw.getInputStream().read())
                    var delivered = 0
                    while (true) {
                        val result = withTimeout(2000) { transport.incoming.receiveCatching() }
                        if (result.isClosed) {
                            assertNotNull(result.exceptionOrNull())
                            break
                        }
                        delivered++
                    }
                    assertEquals(16, delivered)
                } finally {
                    transport.close(1000, "done")
                }
            }
        } finally {
            server.close()
        }
    }
}

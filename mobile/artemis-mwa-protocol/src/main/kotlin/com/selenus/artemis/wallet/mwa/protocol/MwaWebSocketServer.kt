package com.selenus.artemis.wallet.mwa.protocol

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataInputStream
import java.io.EOFException
import java.io.IOException
import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

interface MwaTransport {
    fun send(data: ByteArray)
    fun close(code: Int, reason: String)
    val incoming: Channel<ByteArray>
}

private const val BINARY = "com.solana.mobilewalletadapter.v1"
private const val TEXT = "com.solana.mobilewalletadapter.v1.base64"
private const val PATH = "/solana-wallet"
private const val HEADER_LIMIT = 16 * 1024
private val LOOPBACK = InetAddress.getByName("127.0.0.1")
private val random = SecureRandom()

private fun deadline(timeoutMs: Long): Long {
    require(timeoutMs in 1..300_000) { "Invalid association timeout" }
    return System.nanoTime() + timeoutMs * 1_000_000L
}

private fun remainingMs(end: Long): Int {
    val remaining = end - System.nanoTime()
    if (remaining <= 0) throw SocketTimeoutException("MWA association timed out")
    return ((remaining + 999_999) / 1_000_000).toInt().coerceAtLeast(1)
}

private data class Upgrade(val line: String, val headers: Map<String, String>) {
    fun tokens(name: String): List<String> = headers[name].orEmpty().split(',').map { it.trim() }
}

/** Consume exactly the HTTP header. The same buffered stream reads subsequent frames. */
private fun readUpgrade(socket: Socket, input: DataInputStream, end: Long): Upgrade {
    val bytes = ByteArray(HEADER_LIMIT)
    var size = 0
    var timeout = -1
    while (size < bytes.size) {
        val left = remainingMs(end)
        if (left != timeout) { socket.soTimeout = left; timeout = left }
        val b = input.read()
        if (b == -1) throw EOFException("Connection closed during WebSocket upgrade")
        require(b == 13 || b == 10 || b == 9 || b in 32..126) { "Invalid HTTP upgrade bytes" }
        bytes[size++] = b.toByte()
        if (size >= 4 && bytes[size - 4] == 13.toByte() && bytes[size - 3] == 10.toByte() &&
            bytes[size - 2] == 13.toByte() && bytes[size - 1] == 10.toByte()) {
            val lines = String(bytes, 0, size - 4, Charsets.US_ASCII).split("\r\n")
            val headers = LinkedHashMap<String, String>()
            for (line in lines.drop(1)) {
                val colon = line.indexOf(':')
                require(colon > 0 && !line.first().isWhitespace()) { "Malformed HTTP upgrade header" }
                val name = line.substring(0, colon).lowercase(Locale.ROOT)
                require(name.all { it in 'a'..'z' || it in '0'..'9' || it == '-' }) { "Invalid HTTP header name" }
                val value = line.substring(colon + 1).trim()
                val old = headers.put(name, value)
                if (old != null) {
                    require(name == "connection" || name == "sec-websocket-protocol") { "Duplicate HTTP header" }
                    headers[name] = "$old, $value"
                }
            }
            return Upgrade(lines.first(), headers)
        }
    }
    throw IOException("WebSocket upgrade exceeds 16 KiB")
}

private fun acceptKey(key: String): String = Base64.getEncoder().encodeToString(
    MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.US_ASCII))
)

private fun Socket.writeUpgrade(value: String) {
    getOutputStream().write(value.toByteArray(Charsets.US_ASCII))
    getOutputStream().flush()
}

/** Wallet-side listener. A local association accepts one connection only. */
class MwaWebSocketServer {
    @Volatile private var serverSocket: ServerSocket? = null
    private var upgrading: Socket? = null

    @Synchronized
    fun bind(port: Int = 0): Int {
        check(serverSocket == null && upgrading == null) { "Already bound" }
        require(port in 0..65535) { "Invalid association port" }
        return ServerSocket(port, 1, LOOPBACK).also { serverSocket = it }.localPort
    }

    suspend fun accept(timeoutMs: Long): MwaTransport {
        val end = deadline(timeoutMs)
        val listener = checkNotNull(serverSocket) { "Not bound" }
        var accepted: Socket? = null
        try {
            return withContext(Dispatchers.IO) {
                listener.soTimeout = remainingMs(end)
                val socket = listener.accept().also { accepted = it }
                synchronized(this@MwaWebSocketServer) {
                    check(serverSocket === listener) { "Listener closed" }
                    upgrading = socket
                    serverSocket = null
                    listener.close()
                }
                val input = DataInputStream(BufferedInputStream(socket.getInputStream()))
                val request = readUpgrade(socket, input, end)
                require(request.line == "GET $PATH HTTP/1.1") { "Invalid MWA upgrade path" }
                require(request.tokens("connection").any { it.equals("upgrade", true) } &&
                    request.headers["upgrade"].equals("websocket", true) &&
                    request.headers["sec-websocket-version"] == "13") { "Invalid WebSocket upgrade" }
                val host = request.headers["host"]?.lowercase(Locale.ROOT)
                require(host in setOf("localhost", "127.0.0.1", "localhost:${socket.localPort}", "127.0.0.1:${socket.localPort}")) {
                    "Invalid loopback Host header"
                }
                val origin = request.headers["origin"]
                // Native clients omit Origin. Web clients need an origin to use MWA;
                // association authentication remains the signed HELLO, not Origin.
                require(origin == null || origin.length <= 2048) { "Invalid Origin header" }
                val key = requireNotNull(request.headers["sec-websocket-key"]) { "Missing WebSocket key" }
                require(key.length == 24 && Base64.getDecoder().decode(key).size == 16) { "Invalid WebSocket key" }
                val offered = request.tokens("sec-websocket-protocol")
                val selected = when {
                    BINARY in offered -> BINARY
                    TEXT in offered -> TEXT
                    else -> throw IOException("No supported MWA WebSocket subprotocol")
                }
                socket.writeUpgrade("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
                    "Sec-WebSocket-Accept: ${acceptKey(key)}\r\nSec-WebSocket-Protocol: $selected\r\n\r\n")
                socket.soTimeout = 60_000
                socket.tcpNoDelay = true
                synchronized(this@MwaWebSocketServer) {
                    check(upgrading === socket) { "Upgrade cancelled" }
                    upgrading = null
                }
                SocketTransport(socket, input, client = false, text = selected == TEXT).also { it.start() }
            }
        } catch (e: Throwable) {
            runCatching { accepted?.close() }
            throw e
        } finally {
            synchronized(this) {
                if (serverSocket === listener) close()
                if (upgrading === accepted) upgrading = null
            }
        }
    }

    @Synchronized
    fun close() {
        val pending = upgrading
        upgrading = null
        runCatching { pending?.close() }
        val listener = serverSocket
        serverSocket = null
        runCatching { listener?.close() }
    }

    companion object {
        const val MAX_FRAME_SIZE_BYTES: Int = 1 shl 20
    }
}

/** Dapp-side local association client, with bounded connection startup retry. */
object MwaLocalWebSocketClient {
    /** Probe the advertised port, then release it for the wallet's listener. */
    fun randomPort(): Int = availablePort { 49152 + random.nextInt(16384) }

    internal fun availablePort(candidate: () -> Int): Int {
        repeat(16) {
            val port = candidate()
            try {
                ServerSocket(port, 1, LOOPBACK).use { return port }
            } catch (_: java.net.BindException) {
                // Another app owns this port.
            }
        }
        throw java.net.BindException("No local association port available")
    }

    suspend fun connect(port: Int, timeoutMs: Long = 30_000): MwaTransport {
        require(port in 1..65535) { "Invalid association port" }
        val end = deadline(timeoutMs)
        while (true) {
            var opened: Socket? = null
            var connected = false
            try {
                return withContext(Dispatchers.IO) {
                    val socket = Socket().also { opened = it }
                    socket.connect(InetSocketAddress(LOOPBACK, port), minOf(remainingMs(end), 1000))
                    connected = true
                    val key = Base64.getEncoder().encodeToString(ByteArray(16).also(random::nextBytes))
                    socket.writeUpgrade("GET $PATH HTTP/1.1\r\nHost: localhost:$port\r\nUpgrade: websocket\r\n" +
                        "Connection: Upgrade\r\nSec-WebSocket-Key: $key\r\nSec-WebSocket-Version: 13\r\n" +
                        "Sec-WebSocket-Protocol: $BINARY, $TEXT\r\n\r\n")
                    val input = DataInputStream(BufferedInputStream(socket.getInputStream()))
                    val response = readUpgrade(socket, input, end)
                    require(response.line.split(' ', limit = 3).take(2) == listOf("HTTP/1.1", "101") &&
                        response.headers["upgrade"].equals("websocket", true) &&
                        response.tokens("connection").any { it.equals("upgrade", true) } &&
                        response.headers["sec-websocket-accept"] == acceptKey(key) &&
                        !response.headers.containsKey("sec-websocket-extensions")) { "Invalid WebSocket upgrade response" }
                    val selected = response.headers["sec-websocket-protocol"]
                    require(selected == BINARY || selected == TEXT) { "Invalid MWA WebSocket subprotocol" }
                    socket.soTimeout = 60_000
                    socket.tcpNoDelay = true
                    SocketTransport(socket, input, client = true, text = selected == TEXT).also { it.start() }
                }
            } catch (e: Throwable) {
                runCatching { opened?.close() }
                // Retry only when the wallet is not listening yet. Never retry
                // a rejected upgrade or a connection that has carried MWA data.
                if (connected || e !is ConnectException && e !is SocketTimeoutException) throw e
                delay(minOf(remainingMs(end).toLong(), 100L))
            }
        }
    }
}

/** Shared RFC 6455 frame engine. The role controls masking, not MWA encryption. */
private class SocketTransport(
    private val socket: Socket,
    private val input: DataInputStream,
    private val client: Boolean,
    private val text: Boolean
) : MwaTransport {
    override val incoming = Channel<ByteArray>(16)
    private val out = BufferedOutputStream(socket.getOutputStream(), 8192)
    private val running = AtomicBoolean(true)
    private val mask = ByteArray(4)
    private val scratch = ByteArray(4096)
    private val header = ByteArray(14)
    private val fragments = java.io.ByteArrayOutputStream()
    private var fragmented = false
    @Volatile private var lastPong = System.nanoTime()
    private var keepalive: Thread? = null
    private val maxSize = MwaWebSocketServer.MAX_FRAME_SIZE_BYTES
    private val dataOpcode = if (text) 1 else 2

    fun start() {
        if (!client) {
            keepalive = Thread {
                try {
                    while (running.get()) {
                        Thread.sleep(15_000)
                        if (!running.get()) break
                        if (System.nanoTime() - lastPong > 45_000_000_000L) throw IOException("MWA pong timeout")
                        writeFrame(9, byteArrayOf())
                    }
                } catch (e: Exception) { terminate(e) }
            }.apply { isDaemon = true; start() }
        }
        Thread {
            try {
                while (running.get()) readFrame()
            } catch (e: Exception) { terminate(e) }
        }.apply { isDaemon = true; start() }
    }

    override fun send(data: ByteArray) {
        require(data.size <= if (text) maxSize / 4 * 3 else maxSize) { "MWA payload too large" }
        writeFrame(dataOpcode, if (text) Base64.getEncoder().encode(data) else data)
    }

    override fun close(code: Int, reason: String) = terminate(null)

    private fun terminate(cause: Throwable?) {
        if (!running.compareAndSet(true, false)) return
        runCatching { socket.close() }
        keepalive?.interrupt()
        incoming.close(cause)
    }

    private fun deliver(payload: ByteArray) {
        val decoded = if (text) Base64.getDecoder().decode(payload) else payload
        require(decoded.size <= maxSize) { "MWA message too large" }
        // A full queue is a session failure, not permission to drop a frame.
        if (!incoming.trySend(decoded).isSuccess) throw IOException("MWA receive queue exhausted")
    }

    private fun readFrame() {
        val b0 = input.read()
        if (b0 == -1) {
            // Local clients can end the association by closing TCP between messages.
            if (fragmented) throw EOFException("Truncated WebSocket message")
            terminate(null)
            return
        }
        val b1 = input.readUnsignedByte()
        val fin = b0 and 128 != 0
        val opcode = b0 and 15
        val masked = b1 and 128 != 0
        require(b0 and 112 == 0 && masked == !client) { "Invalid WebSocket frame flags" }
        var size = (b1 and 127).toLong()
        if (opcode >= 8) require(fin && size <= 125 && opcode in 8..10) { "Invalid WebSocket control frame" }
        if (opcode < 8) require(opcode == 0 || opcode == dataOpcode) { "Unexpected WebSocket opcode" }
        if (size == 126L) {
            size = input.readUnsignedShort().toLong()
            require(size >= 126) { "Noncanonical WebSocket length" }
        } else if (size == 127L) {
            size = input.readLong()
            require(size >= 65536) { "Noncanonical WebSocket length" }
        }
        require(size in 0..maxSize.toLong()) { "WebSocket frame too large" }
        if (opcode < 8) {
            require((opcode == 0) == fragmented) { "Invalid fragmented WebSocket message" }
            require(size <= maxSize - fragments.size()) { "WebSocket message too large" }
        }
        val inboundMask = if (masked) ByteArray(4).also(input::readFully) else null
        val payload = ByteArray(size.toInt()).also(input::readFully)
        if (inboundMask != null) for (i in payload.indices) payload[i] = (payload[i].toInt() xor inboundMask[i and 3].toInt()).toByte()
        when (opcode) {
            8 -> { require(size != 1L) { "Invalid close frame" }; terminate(null) }
            9 -> writeFrame(10, payload)
            10 -> lastPong = System.nanoTime()
            else -> {
                if (!fragmented && fin) deliver(payload)
                else {
                    fragments.write(payload)
                    fragmented = !fin
                    if (fin) { val message = fragments.toByteArray(); fragments.reset(); deliver(message) }
                }
            }
        }
    }

    /** Write header and payload separately; clients mask through a reusable bounded scratch buffer. */
    private fun writeFrame(opcode: Int, data: ByteArray) = synchronized(out) {
        check(running.get()) { "MWA transport is closed" }
        require(data.size <= maxSize) { "WebSocket frame too large" }
        try {
            header[0] = (128 or opcode).toByte()
            val flag = if (client) 128 else 0
            var offset = 2
            when {
                data.size <= 125 -> header[1] = (flag or data.size).toByte()
                data.size <= 65535 -> {
                    header[1] = (flag or 126).toByte()
                    header[2] = (data.size ushr 8).toByte(); header[3] = data.size.toByte(); offset = 4
                }
                else -> {
                    header[1] = (flag or 127).toByte()
                    for (i in 0..7) header[2 + i] = (data.size.toLong() ushr (56 - i * 8)).toByte()
                    offset = 10
                }
            }
            if (client) { random.nextBytes(mask); mask.copyInto(header, offset); offset += 4 }
            out.write(header, 0, offset)
            if (!client) out.write(data)
            else {
                var sent = 0
                while (sent < data.size) {
                    val n = minOf(scratch.size, data.size - sent)
                    for (i in 0 until n) scratch[i] = (data[sent + i].toInt() xor mask[(sent + i) and 3].toInt()).toByte()
                    out.write(scratch, 0, n)
                    sent += n
                }
            }
            out.flush()
        } catch (e: Exception) {
            terminate(e)
            throw e
        }
    }
}

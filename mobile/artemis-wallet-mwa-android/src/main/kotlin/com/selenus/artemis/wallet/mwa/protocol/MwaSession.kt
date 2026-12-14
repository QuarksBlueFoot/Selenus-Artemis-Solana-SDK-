package com.selenus.artemis.wallet.mwa.protocol

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import java.io.Closeable
import java.io.IOException
import java.security.KeyPair

/** Owns an authenticated session, its ordered writer, and outstanding requests. */
class MwaSession internal constructor(
  private val transport: MwaTransport,
  private val cipher: Aes128Gcm,
  private val json: Json = Json { ignoreUnknownKeys = true }
) : Closeable {
  private val scope = CoroutineScope(Dispatchers.IO + Job())
  private val stateLock = Any()
  private val receiveLock = Any()
  private var closed = false
  private var nextId = 1
  private var sendSeq = 1
  private var recvSeq = 1
  private val pending = LinkedHashMap<Int, CompletableDeferred<JsonObject>>()
  private data class Outbound(val id: Int, val bytes: ByteArray, val response: CompletableDeferred<JsonObject>)
  private val outbound = Channel<Outbound>(MAX_PENDING)

  @Volatile
  var sessionProperties: MwaSessionProperties? = null
    private set

  init {
    scope.launch {
      try {
        for (request in outbound) {
          val active = synchronized(stateLock) { !closed && pending[request.id] === request.response }
          if (!active) continue
          // Assign sequence numbers on the only writer, in actual wire order.
          check(sendSeq < Int.MAX_VALUE) { "MWA send sequence exhausted" }
          transport.send(cipher.encrypt(sendSeq++, request.bytes))
        }
      } catch (e: Exception) {
        terminate(e)
      }
    }
  }

  fun sendJsonRpc(method: String, params: JsonElement? = null): CompletableDeferred<JsonObject> {
    val response = CompletableDeferred<JsonObject>()
    synchronized(stateLock) {
      if (closed || pending.size >= MAX_PENDING || nextId == Int.MAX_VALUE) {
        response.completeExceptionally(IllegalStateException("MWA session closed or request capacity exhausted"))
        return response
      }
      val id = nextId++
      val fields = linkedMapOf<String, JsonElement>(
        "jsonrpc" to JsonPrimitive("2.0"), "id" to JsonPrimitive(id), "method" to JsonPrimitive(method)
      )
      if (params != null) fields["params"] = params
      val bytes = json.encodeToString(JsonObject.serializer(), JsonObject(fields)).encodeToByteArray()
      pending[id] = response
      response.invokeOnCompletion {
        synchronized(stateLock) {
          if (pending[id] === response) pending.remove(id)
        }
      }
      if (!outbound.trySend(Outbound(id, bytes, response)).isSuccess) {
        response.completeExceptionally(IllegalStateException("MWA outbound queue exhausted"))
      }
    }
    return response
  }

  /**
   * A deadline covers queueing, transport write and wallet approval. A timed
   * out or cancelled request closes the session, not the wallet's transaction.
   * The caller must reconcile any potentially broadcast transaction.
   */
  suspend fun request(method: String, params: JsonElement? = null, timeoutMs: Long): JsonObject {
    require(timeoutMs > 0) { "Invalid MWA request timeout" }
    currentCoroutineContext().ensureActive()
    try {
      return withTimeout(timeoutMs) { sendJsonRpc(method, params).await() }
    } catch (e: CancellationException) {
      terminate(e)
      throw e
    }
  }

  fun handleIncoming(packet: ByteArray) {
    synchronized(receiveLock) {
      if (synchronized(stateLock) { closed }) return
      try {
        check(recvSeq < Int.MAX_VALUE) { "MWA receive sequence exhausted" }
        val plain = cipher.decrypt(recvSeq++, packet)
        val obj = json.parseToJsonElement(plain.decodeToString(throwOnInvalidSequence = true)) as? JsonObject
          ?: throw IOException("Expected MWA JSON-RPC response object")
        val version = obj["jsonrpc"] as? JsonPrimitive
        val idField = obj["id"] as? JsonPrimitive
        val id = idField?.takeUnless { it.isString }?.intOrNull
        require(version?.isString == true && version.content == "2.0" && id != null) {
          "Malformed MWA JSON-RPC response"
        }
        val error = obj["error"]?.takeUnless { it is JsonNull }
        require(obj.containsKey("result") != (error != null)) { "Invalid MWA result/error shape" }
        if (error != null) {
          val details = error as? JsonObject ?: throw IOException("Malformed MWA RPC error")
          val code = details["code"] as? JsonPrimitive
          val message = details["message"] as? JsonPrimitive
          require(code != null && !code.isString && code.intOrNull != null && message?.isString == true) {
            "Malformed MWA RPC error fields"
          }
        }
        // Late or duplicate replies must not satisfy another request.
        val response = synchronized(stateLock) { pending.remove(id) }
        response?.complete(obj)
      } catch (e: Exception) {
        terminate(e)
        throw e
      }
    }
  }

  private fun startReceiver() {
    scope.launch {
      try {
        for (packet in transport.incoming) handleIncoming(packet)
        terminate(IOException("MWA peer closed the connection"))
      } catch (e: Exception) {
        terminate(e)
      }
    }
  }

  override fun close() = terminate(CancellationException("MWA session closed"))

  /** Wait for both transport loops to finish without taking ownership of the session. */
  suspend fun awaitClosed() = scope.coroutineContext[Job]!!.join()

  private fun terminate(cause: Throwable) {
    val responses = synchronized(stateLock) {
      if (closed) return
      closed = true
      pending.values.toList().also { pending.clear() }
    }
    outbound.cancel()
    runCatching { transport.close(1000, "session closed") }
    for (response in responses) response.completeExceptionally(cause)
    scope.cancel(CancellationException("MWA session closed"))
  }

  companion object {
    private const val MAX_PENDING = 64

    internal fun testSession(): MwaSession {
      val transport = object : MwaTransport {
        override fun send(data: ByteArray) = error("test session: send not supported")
        override fun close(code: Int, reason: String) = Unit
        override val incoming: Channel<ByteArray> = Channel()
      }
      return MwaSession(transport, Aes128Gcm(ByteArray(16)))
    }

    /** Production dapp endpoint connects to the wallet's listener. */
    suspend fun connectLocal(
      port: Int,
      associationKeypair: KeyPair,
      protocolVersionMajor: Int = 2,
      timeoutMs: Long = 30_000
    ): MwaSession {
      require(protocolVersionMajor in 0..2) { "Unsupported MWA protocol version" }
      val transport = MwaLocalWebSocketClient.connect(port, timeoutMs)
      return establish(transport, associationKeypair, protocolVersionMajor, timeoutMs)
    }

    /** Retained for callers that supply their own already-bound transport listener. */
    suspend fun connectLocal(
      server: MwaWebSocketServer,
      associationKeypair: KeyPair,
      protocolVersionMajor: Int = 2,
      timeoutMs: Long = 10_000
    ): MwaSession {
      require(protocolVersionMajor in 0..2) { "Unsupported MWA protocol version" }
      return establish(server.accept(timeoutMs), associationKeypair, protocolVersionMajor, timeoutMs)
    }

    private suspend fun establish(
      transport: MwaTransport,
      associationKeypair: KeyPair,
      protocolVersionMajor: Int,
      timeoutMs: Long
    ): MwaSession {
      var created: MwaSession? = null
      try {
        val ephemeral = EcP256.generateKeypair()
        val qd = EcP256.x962Uncompressed(ephemeral.public)
        val sa = EcP256.signP1363(associationKeypair.private, qd)
        transport.send(qd + sa)
        val hello = withTimeout(timeoutMs) { transport.incoming.receive() }
        require(hello.size >= 65) { "HELLO_RSP too short" }
        val publicKey = EcP256.publicKeyFromX962(hello.copyOfRange(0, 65))
        val ikm = EcP256.ecdhSecret(ephemeral.private, publicKey)
        val salt = EcP256.x962Uncompressed(associationKeypair.public)
        val key = try { HkdfSha256.derive(ikm, salt, 16) } finally { ikm.fill(0) }
        val cipher = Aes128Gcm(key)
        val session = MwaSession(transport, cipher).also { created = it }
        if (hello.size == 65) {
          // Legacy wallets do not append properties, even when a modern dapp
          // advertises support. No malformed encrypted properties are ignored.
          session.sessionProperties = MwaSessionProperties(MwaSessionProperties.ProtocolVersion.LEGACY)
        } else {
          require(protocolVersionMajor != 0) { "Unexpected legacy session properties" }
          val plain = cipher.decrypt(1, hello.copyOfRange(65, hello.size))
          val props = session.json.parseToJsonElement(plain.decodeToString(throwOnInvalidSequence = true)) as? JsonObject
            ?: throw IOException("Invalid MWA session properties")
          val version = props["v"] as? JsonPrimitive ?: throw IOException("Missing MWA session version")
          require(version.isString) { "Invalid MWA session version" }
          session.sessionProperties = MwaSessionProperties(MwaSessionProperties.ProtocolVersion.fromWireValue(version.content))
          session.recvSeq = 2
        }
        session.startReceiver()
        return session
      } catch (e: Throwable) {
        if (created != null) created.close() else runCatching { transport.close(1002, "handshake failed") }
        throw e
      }
    }
  }
}

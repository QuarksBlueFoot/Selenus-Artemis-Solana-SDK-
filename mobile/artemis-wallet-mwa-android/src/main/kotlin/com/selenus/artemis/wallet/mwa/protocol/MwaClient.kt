package com.selenus.artemis.wallet.mwa.protocol

import android.app.Activity
import android.net.Uri
import com.selenus.artemis.runtime.Base58
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonPrimitive
import java.security.KeyPair

/**
 * Transport-level MWA 2.0 RPC client.
 *
 * The class is `open` and every suspend verb is `open` so behavior tests can
 * substitute a fake that returns canned responses without standing up a real
 * WebSocket server or driving an Activity. Production code keeps using the
 * default implementation. The openness is purely a testability affordance
 * and does not change any existing call-site semantics.
 */
open class MwaClient(
  private val json: Json = Json { ignoreUnknownKeys = true }
) {

  open suspend fun openSession(
    activity: Activity,
    walletUriPrefix: Uri? = null,
    protocolVersionMajor: Int = 2,
    timeoutMs: Long = 30_000
  ): Pair<MwaSession, KeyPair> {
    require(protocolVersionMajor in 0..2) { "Unsupported MWA protocol version" }
    val associationKeypair = MwaAndroid.generateAssociationKeypair()
    val port = MwaLocalWebSocketClient.randomPort()
    val uri = if (walletUriPrefix == null) {
      MwaAndroid.buildLocalUri(port, associationKeypair, protocolVersionMajor)
    } else {
      MwaAndroid.buildEndpointSpecificUri(walletUriPrefix.toString(), port, associationKeypair, protocolVersionMajor)
    }
    MwaAndroid.launchWallet(activity, uri)
    val session = MwaSession.connectLocal(port, associationKeypair, protocolVersionMajor, timeoutMs)
    return session to associationKeypair
  }

  open suspend fun getCapabilities(session: MwaSession, timeoutMs: Long = 10_000): MwaCapabilities {
    val rsp = session.request("get_capabilities", timeoutMs = timeoutMs)
    val capabilities: MwaCapabilities = parseResult(rsp)
    // Mandatory MWA 2.0 features need not be in the optional feature list.
    @Suppress("DEPRECATION")
    return if (session.sessionProperties?.protocolVersion == MwaSessionProperties.ProtocolVersion.V1 &&
        capabilities.supportsSignAndSendTransactions == null) {
        capabilities.copy(supportsSignAndSendTransactions = true)
    } else capabilities
  }

  open suspend fun authorize(
    session: MwaSession,
    identity: MwaIdentity,
    chain: String? = null,
    authToken: String? = null,
    features: List<String>? = null,
    addresses: List<String>? = null,
    signInPayload: MwaSignInPayload? = null,
    timeoutMs: Long = 30_000
  ): MwaAuthorizeResult {
    val params = json.encodeToJsonElement(
      MwaAuthorizeRequest.serializer(),
      MwaAuthorizeRequest(
        identity = identity,
        chain = chain,
        authToken = authToken,
        features = features,
        addresses = addresses,
        signInPayload = signInPayload
      )
    )
    val rsp = session.request("authorize", params, timeoutMs = timeoutMs)
    return parseResult(rsp)
  }

  open suspend fun signTransactions(
    session: MwaSession,
    payloads: List<ByteArray>,
    timeoutMs: Long = 60_000
  ): List<ByteArray> {
    val b64 = payloads.map { java.util.Base64.getEncoder().encodeToString(it) }
    val params = json.encodeToJsonElement(MwaSignTransactionsRequest.serializer(), MwaSignTransactionsRequest(b64))

    val rsp = session.request("sign_transactions", params, timeoutMs = timeoutMs)
    val result: MwaSignTransactionsResult = parseResult(rsp)
    check(result.signedPayloads.size == payloads.size) { "Wallet returned an unexpected signed payload count" }
    return result.signedPayloads.map { java.util.Base64.getDecoder().decode(it) }
  }

  open suspend fun signAndSend(
    session: MwaSession,
    payloads: List<ByteArray>,
    options: MwaSendOptions? = null,
    timeoutMs: Long = 90_000
  ): List<String> {
    val b64 = payloads.map { java.util.Base64.getEncoder().encodeToString(it) }
    val params = json.encodeToJsonElement(MwaSignAndSendRequest.serializer(), MwaSignAndSendRequest(b64, options))
    val rsp = session.request("sign_and_send_transactions", params, timeoutMs = timeoutMs)
    val result: MwaSignAndSendResult = parseResult(rsp)
    // MWA returns Base64; Solana RPC and WalletSession use Base58 IDs.
    return MwaSignatureCodec.decodeBatch(result.signatures, payloads.size).map(Base58::encode)
  }

  /**
   * Reauthorize an existing session.
   *
   * The public MWA 2.0 spec unifies authorize and reauthorize under a single
   * `authorize` RPC with the `auth_token` parameter populated. Explicit
   * `reauthorize` is retained only as a fallback for wallets still on the
   * MWA 1.0 draft. This implementation therefore tries
   * `authorize(auth_token=...)` first and falls back to the legacy method
   * if the wallet returns `method not found`.
   */
  open suspend fun reauthorize(
    session: MwaSession,
    identity: MwaIdentity,
    authToken: String,
    timeoutMs: Long = 10_000
  ): MwaAuthorizeResult {
    val authorizeParams = json.encodeToJsonElement(
      MwaAuthorizeRequest.serializer(),
      MwaAuthorizeRequest(identity = identity, authToken = authToken)
    )
    try {
      val rsp = session.request("authorize", authorizeParams, timeoutMs = timeoutMs)
      return parseResult(rsp)
    } catch (e: MwaProtocolException) {
      // Retry via legacy method only for "method not found" style rejections.
      if (e.code != -32601) throw e
    }
    val legacyParams = json.encodeToJsonElement(
      MwaReauthorizeRequest.serializer(),
      MwaReauthorizeRequest(identity = identity, authToken = authToken)
    )
    val rsp = session.request("reauthorize", legacyParams, timeoutMs = timeoutMs)
    return parseResult(rsp)
  }

  open suspend fun deauthorize(
    session: MwaSession,
    authToken: String,
    timeoutMs: Long = 10_000
  ) {
    val params = json.encodeToJsonElement(
      MwaDeauthorizeRequest.serializer(),
      MwaDeauthorizeRequest(authToken = authToken)
    )
    parseResult<JsonElement>(session.request("deauthorize", params, timeoutMs = timeoutMs))
  }

  open suspend fun signMessages(
    session: MwaSession,
    payloads: List<ByteArray>,
    addresses: List<ByteArray>,
    timeoutMs: Long = 60_000
  ): List<ByteArray> {
    val b64Payloads = payloads.map { java.util.Base64.getEncoder().encodeToString(it) }
    val b64Addresses = addresses.map { java.util.Base64.getEncoder().encodeToString(it) }
    val params = json.encodeToJsonElement(
      MwaSignMessagesRequest.serializer(),
      MwaSignMessagesRequest(b64Payloads, b64Addresses)
    )

    val rsp = session.request("sign_messages", params, timeoutMs = timeoutMs)
    val result: MwaSignMessagesResult = parseResult(rsp)
    return result.signedPayloads.map { java.util.Base64.getDecoder().decode(it) }
  }

  /**
   * Clone an existing authorization token.
   * 
   * MWA 2.0 Optional Feature: Allows apps to duplicate an authorization
   * without requiring user interaction. Useful for background operations
   * or multi-window scenarios.
   * 
   * @param session The active MWA session
   * @param authToken The auth token to clone
   * @return A new auth token with the same permissions
   * @throws IllegalStateException if wallet doesn't support clone_authorization
   */
  open suspend fun cloneAuthorization(
    session: MwaSession,
    @Suppress("UNUSED_PARAMETER") authToken: String,
    timeoutMs: Long = 10_000
  ): String {
    // Public MWA 2.0 spec: `clone_authorization` is invoked on an already
    // authorized session and takes NO parameters. The wallet clones the
    // currently-bound authorization state and returns a new token. Prior
    // code sent an `auth_token` field which some wallets reject as an
    // unknown param. The [authToken] argument is retained for source
    // compatibility with older callers but intentionally not forwarded.
    val rsp = session.request("clone_authorization", null, timeoutMs = timeoutMs)
    val result: MwaCloneAuthorizationResult = parseResult(rsp)
    return result.authToken
  }

  /** One list per message, with signatures in the requested address order. */
  open suspend fun signMessageGroups(
    session: MwaSession,
    messages: List<ByteArray>,
    addresses: List<ByteArray>,
    timeoutMs: Long = 60_000
  ): List<List<ByteArray>> {
    require(messages.isNotEmpty() && addresses.isNotEmpty() && addresses.all { it.size == 32 })
    val encoder = java.util.Base64.getEncoder()
    val request = MwaSignMessagesRequest(messages.map(encoder::encodeToString), addresses.map(encoder::encodeToString))
    val response = session.request("sign_messages", json.encodeToJsonElement(request), timeoutMs = timeoutMs)
    val result = parseResult<JsonObject>(response)
    val decoder = java.util.Base64.getDecoder()
    val groups = result["signatures"] as? kotlinx.serialization.json.JsonArray
    if (groups != null) {
      check(groups.size == messages.size && result["signed_payloads"] == null)
      return groups.map { group ->
        check(group is kotlinx.serialization.json.JsonArray && group.size == addresses.size)
        group.map { decoder.decode(it.jsonPrimitive.content).also { signature -> check(signature.size == 64) } }
      }
    }
    val packed = json.decodeFromJsonElement<MwaSignMessagesResult>(result).signedPayloads
    check(packed.size == messages.size) { "Unexpected number of signed messages" }
    return packed.mapIndexed { i, encoded ->
      splitMessageSignatures(messages[i], decoder.decode(encoded), addresses.size)
    }
  }

  /** Signatures are flattened in message order, then address order. */
  open suspend fun signMessagesDetached(
    session: MwaSession,
    messages: List<ByteArray>,
    addresses: List<ByteArray>,
    timeoutMs: Long = 60_000
  ): Pair<List<ByteArray>, List<ByteArray>> =
    messages to signMessageGroups(session, messages, addresses, timeoutMs).flatten()

  private inline fun <reified T> parseResult(rsp: JsonObject): T {
    val err = rsp["error"]?.takeUnless { it is JsonNull }
    if (err != null) {
      val details = err as? JsonObject ?: throw IllegalStateException("Malformed MWA error")
      val code = (details["code"] as? JsonPrimitive)?.intOrNull ?: throw IllegalStateException("Missing MWA error code")
      val message = (details["message"] as? JsonPrimitive)?.content ?: "MWA request failed"
      throw MwaProtocolException(code, message, details["data"]?.toString())
    }
    val result = rsp["result"] ?: throw IllegalStateException("Missing result")
    return json.decodeFromJsonElement(result)
  }
}

internal fun splitMessageSignatures(message: ByteArray, wire: ByteArray, count: Int): List<ByteArray> {
  check(count > 0 && wire.size.toLong() == message.size + 64L * count &&
    message.indices.all { wire[it] == message[it] }) { "Invalid signed message framing" }
  return List(count) { index ->
    val offset = message.size + 64 * index
    wire.copyOfRange(offset, offset + 64)
  }
}

package com.selenus.artemis.rpc

import kotlinx.serialization.json.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Response
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.atomic.AtomicLong

/**
 * JsonRpcClient
 *
 * - OkHttp by default
 * - optional HttpTransport override for Ktor or custom networking
 * - retry/backoff for mobile reliability
 * - JSON-RPC batch requests (multiple calls in one HTTP round-trip)
 * - optional endpoint pool for multi-endpoint failover
 */
class JsonRpcClient(
  private val endpoint: String,
  private val http: OkHttpClient = OkHttpClient(),
  private val transport: HttpTransport? = null,
  private val config: RpcClientConfig = RpcClientConfig(),
  private val backoff: BackoffStrategy = ExponentialJitterBackoff,
  private val endpointPool: RpcEndpointPool? = null,
  private val router: RpcRouter? = null
) : RpcClient {
  private val id = AtomicLong(1)
  private val mediaType = "application/json".toMediaType()

  init {
    require(config.maxAttempts > 0) { "RPC client attempt limit must be positive" }
  }

  // Share the connection pool, but suppress transport-level follow-ups for
  // calls whose application semantics are not replay-safe.
  private val singleDispatchHttp by lazy {
    http.newBuilder()
      .retryOnConnectionFailure(false)
      .followRedirects(false)
      .followSslRedirects(false)
      .authenticator(Authenticator.NONE)
      .proxyAuthenticator(Authenticator.NONE)
      .build()
  }

  /**
   * Create a client backed by an endpoint pool for automatic failover.
   */
  constructor(
    pool: RpcEndpointPool,
    http: OkHttpClient = OkHttpClient(),
    transport: HttpTransport? = null,
    config: RpcClientConfig = RpcClientConfig(),
    backoff: BackoffStrategy = ExponentialJitterBackoff
  ) : this(
    endpoint = pool.endpoints().first(),
    http = http,
    transport = transport,
    config = config,
    backoff = backoff,
    endpointPool = pool
  )

  /**
   * Create a client backed by a smart router for method-based routing.
   */
  constructor(
    router: RpcRouter,
    http: OkHttpClient = OkHttpClient(),
    transport: HttpTransport? = null,
    config: RpcClientConfig = RpcClientConfig(),
    backoff: BackoffStrategy = ExponentialJitterBackoff
  ) : this(
    endpoint = router.fallbackPool().endpoints().first(),
    http = http,
    transport = transport,
    config = config,
    backoff = backoff,
    endpointPool = router.fallbackPool(),
    router = router
  )

  override suspend fun call(method: String, params: JsonElement?): JsonObject =
    call(method, params, DEFAULT_REQUEST_OPTIONS)

  /** Apply a deadline and a reduced retry budget to this logical request only. */
  suspend fun call(
    method: String,
    params: JsonElement? = null,
    options: RpcRequestOptions
  ): JsonObject = executeRpcRequest(options, config.maxAttempts) { attempts ->
    callInternal(method, params, attempts)
  }

  /**
   * Share transport, routing, request IDs and connection pools with this client.
   * The options apply to each logical call made through the returned client,
   * not to an entire multi-call transaction workflow.
   */
  fun withRequestOptions(options: RpcRequestOptions): RpcClient = object : RpcClient {
    override suspend fun call(method: String, params: JsonElement?): JsonObject =
      this@JsonRpcClient.call(method, params, options)

    override suspend fun callBatch(requests: List<Pair<String, JsonElement?>>): List<JsonObject> =
      this@JsonRpcClient.callBatch(requests, options)
  }

  private suspend fun callInternal(method: String, params: JsonElement?, attemptLimit: Int): JsonObject {
    val requestId = id.getAndIncrement()
    val retrySafe = Rpc2Methods.isReadOnly(method) || method == "simulateTransaction"
    val payload = buildJsonObject {
      put("jsonrpc", "2.0")
      put("id", requestId)
      put("method", method)
      if (params != null) put("params", params)
    }.toString()

    var attempt = 1
    var lastErr: Throwable? = null
    var missingEndpoints: Set<String> = emptySet()

    while (attempt <= attemptLimit) {
      val target = router?.selectEndpoint(method, missingEndpoints) ?: endpointPool?.selectEndpoint() ?: endpoint
      val start = System.currentTimeMillis()
      try {
        val bodyText = doPost(payload, target, retrySafe)
        val json = RpcEnvelope.single(bodyText, requestId)
        val error = json["error"] as? JsonObject
        val latency = System.currentTimeMillis() - start
        // Application errors demonstrate a working endpoint. Node-unhealthy
        // is the exception: keep it visible to the endpoint pool.
        if (error?.get("code")?.jsonPrimitive?.intOrNull == -32005) {
          if (router != null) router.reportFailure(method, target)
          else endpointPool?.reportFailure(target)
        } else {
          if (router != null) router.reportSuccess(method, target, latency)
          else endpointPool?.reportSuccess(target, latency)
        }
        val errorCode = error?.get("code")?.jsonPrimitive?.intOrNull
        // A null-ID error is an HTTP-exchange failure, not method evidence.
        if (json["id"] !is JsonNull) router?.observe(method, target, errorCode)
        if (error != null) {
          val failure = RpcResponseException(error, bodyText, requestCorrelated = json["id"] !is JsonNull)
          // Only explicitly known reads may discover another configured route.
          // Never convert method-not-found into an empty account or balance.
          if (router != null && json["id"] !is JsonNull && errorCode == -32601 &&
              Rpc2Methods.isReadOnly(method) && attempt < attemptLimit) {
            missingEndpoints = missingEndpoints + target
            if (router.hasEligibleEndpoint(method, missingEndpoints)) {
              attempt++
              continue
            }
          }
          throw failure
        }
        return json
      } catch (e: CancellationException) {
        throw e
      } catch (e: RpcResponseException) {
        throw e
      } catch (t: Throwable) {
        lastErr = t
        if (router != null) router.reportFailure(method, target)
        else endpointPool?.reportFailure(target)
        // Submission retries belong to the transaction engine, which knows
        // the signature and whether any earlier delivery was uncertain.
        if (!retrySafe || !shouldRetry(t, attempt, attemptLimit)) break
        val sleep = backoff.backoffMs(attempt, config)
        delay(sleep)
        attempt += 1
      }
    }

    throw (lastErr ?: RpcException("unknown_rpc_error"))
  }

  /**
   * Send multiple JSON-RPC calls in a single HTTP request (JSON-RPC batch).
   *
   * Each call is specified as a (method, params) pair. Returns a list of responses
   * in the same order as the requests, regardless of server response ordering.
   *
   * This is significantly more efficient than individual calls when you need
   * multiple pieces of data - saves HTTP round-trips and reduces latency on mobile.
   *
   * ```kotlin
   * val responses = client.callBatch(listOf(
   *     "getBalance" to buildJsonArray { add(JsonPrimitive(pubkey)) },
   *     "getSlot"    to null,
   *     "getHealth"  to null
   * ))
   * ```
   */
  override suspend fun callBatch(requests: List<Pair<String, JsonElement?>>): List<JsonObject> =
    callBatch(requests, DEFAULT_REQUEST_OPTIONS)

  /** The deadline covers every group; the attempt limit applies per group. */
  suspend fun callBatch(
    requests: List<Pair<String, JsonElement?>>,
    options: RpcRequestOptions
  ): List<JsonObject> = executeRpcRequest(options, config.maxAttempts) { attempts ->
    callBatchInternal(requests, attempts)
  }

  private suspend fun callBatchInternal(
    requests: List<Pair<String, JsonElement?>>,
    attemptLimit: Int
  ): List<JsonObject> {
    if (requests.isEmpty()) return emptyList()
    val routed = router ?: return callBatchGroup(requests, null, attemptLimit)
    val groups = routed.planBatch(requests.map { it.first })
    val ordered = arrayOfNulls<JsonObject>(requests.size)
    for (group in groups) {
      val part = group.indexes.map { requests[it] }
      val responses = callBatchGroup(part, group.endpoint, attemptLimit)
      group.indexes.forEachIndexed { local, original -> ordered[original] = responses[local] }
    }
    return ordered.map { checkNotNull(it) }
  }

  private suspend fun callBatchGroup(
    requests: List<Pair<String, JsonElement?>>,
    fixedEndpoint: String?,
    attemptLimit: Int
  ): List<JsonObject> {
    val methods = requests.map { it.first }
    val retrySafe = methods.all(Rpc2Methods::isReadOnly)

    // Build batch array, tracking id → index mapping
    val startId = id.getAndAdd(requests.size.toLong())
    val idToIndex = mutableMapOf<Long, Int>()

    val batchPayload = buildJsonArray {
      requests.forEachIndexed { index, (method, params) ->
        val reqId = startId + index
        idToIndex[reqId] = index
        add(buildJsonObject {
          put("jsonrpc", "2.0")
          put("id", reqId)
          put("method", method)
          if (params != null) put("params", params)
        })
      }
    }.toString()

    var attempt = 1
    var lastErr: Throwable? = null

    while (attempt <= attemptLimit) {
      val target = fixedEndpoint ?: endpointPool?.selectEndpoint() ?: endpoint
      router?.acquireBatch(methods)
      val start = System.currentTimeMillis()
      try {
        val bodyText = doPost(batchPayload, target, retrySafe)
        val mapped = RpcEnvelope.batch(bodyText, idToIndex)
        val latency = System.currentTimeMillis() - start
        if (router != null) {
          var unhealthy = false
          mapped.forEachIndexed { index, response ->
            val code = (response["error"] as? JsonObject)?.get("code")?.jsonPrimitive?.intOrNull
            router.observe(methods[index], target, code)
            if (code == -32005) unhealthy = true
          }
          router.reportBatch(methods, target, if (unhealthy) null else latency)
        } else {
          if (mapped.any { (it["error"] as? JsonObject)?.get("code")?.jsonPrimitive?.intOrNull == -32005 })
            endpointPool?.reportFailure(target)
          else endpointPool?.reportSuccess(target, latency)
        }
        return mapped
      } catch (e: CancellationException) {
        throw e
      } catch (t: Throwable) {
        lastErr = t
        if (router != null) router.reportBatch(methods, target, null)
        else endpointPool?.reportFailure(target)
        // Whole-batch replay is unsafe when even one method may mutate state.
        if (!retrySafe || !shouldRetry(t, attempt, attemptLimit)) break
        val sleep = backoff.backoffMs(attempt, config)
        delay(sleep)
        attempt += 1
      }
    }

    throw (lastErr ?: RpcException("unknown_rpc_error"))
  }

  private suspend fun doPost(body: String, targetUrl: String, retrySafe: Boolean): String {
    currentCoroutineContext().ensureActive()
    if (transport != null) {
      return runInterruptible(Dispatchers.IO) {
        val resp = transport.postJson(
          url = targetUrl,
          body = body,
          headers = mapOf("Content-Type" to "application/json")
        )
        if (resp.code < 200 || resp.code >= 300) throw RpcHttpException(resp.code)
        resp.body
      }
    }

    val payload = body.toRequestBody(mediaType)
    // A one-shot request body prevents OkHttp's own follow-up interceptor
    // from replaying a POST after its body has been transmitted.
    val requestBody = if (retrySafe) payload else object : RequestBody() {
      override fun contentType() = payload.contentType()
      override fun contentLength() = payload.contentLength()
      override fun writeTo(sink: BufferedSink) = payload.writeTo(sink)
      override fun isOneShot() = true
    }
    val req = Request.Builder()
      .url(targetUrl)
      .post(requestBody)
      .build()

    val client = if (retrySafe) http else singleDispatchHttp
    val call = client.newCall(req)
    return suspendCancellableCoroutine { continuation ->
      continuation.invokeOnCancellation { call.cancel() }
      call.enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) {
          continuation.resumeWith(Result.failure(e))
        }

        override fun onResponse(call: Call, response: Response) {
          // Consume and close the response on OkHttp's dispatcher even if
          // cancellation wins the race with successful completion.
          val outcome = runCatching {
            response.use { resp ->
              if (!resp.isSuccessful) throw RpcHttpException(resp.code)
              resp.body?.string() ?: throw RpcException("Empty response body")
            }
          }
          continuation.resumeWith(outcome)
        }
      })
    }
  }

  private fun shouldRetry(t: Throwable, attempt: Int, attemptLimit: Int): Boolean {
    if (attempt >= attemptLimit) return false
    if (t is RpcResponseException || t is RpcProtocolException) return false
    if (t is RpcHttpException) {
      if (t.code == 429) return config.retryOnHttp429
      if (t.code >= 500) return config.retryOnHttp5xx
      return false
    }
    // Classify by exception type first. The previous implementation
    // matched only on "timeout" substring, so a mobile app on flaky 4G
    // hitting SocketException("Software caused connection abort") would
    // never retry despite being the textbook retry case.
    when (t) {
      is java.net.SocketTimeoutException,
      is java.net.ConnectException,
      is java.net.UnknownHostException -> return config.retryOnTimeout
      is java.net.SocketException -> return config.retryOnTimeout
      is javax.net.ssl.SSLHandshakeException -> return false // hard TLS fail
      is javax.net.ssl.SSLException -> return config.retryOnTimeout
      is java.io.EOFException,
      is java.io.InterruptedIOException -> return config.retryOnTimeout
    }
    val msg = (t.message ?: "").lowercase()
    // Fall through to message-based heuristics for transport wrappers
    // that re-wrap the underlying cause without preserving the class.
    if (msg.contains("timeout") ||
        msg.contains("connection reset") ||
        msg.contains("connection abort") ||
        msg.contains("broken pipe") ||
        msg.contains("unexpected end of stream")
    ) {
      return config.retryOnTimeout
    }
    return false
  }

  private companion object {
    val DEFAULT_REQUEST_OPTIONS = RpcRequestOptions()
  }
}

package com.selenus.artemis.rpc

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.Callback
import okhttp3.CookieJar
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * Raw UTF-8 JSON-RPC exchange for callers that own request IDs and decoding.
 * No JSON parsing, method routing, application replay or implicit failover.
 * Keep a client per host to reuse the connection pool.
 */
class RawRpcHttpClient internal constructor(
    http: OkHttpClient,
    private val maxRequestBytes: Int,
    private val maxResponseBytes: Int
) {
    constructor(
        maxRequestBytes: Int = 1_048_576,
        maxResponseBytes: Int = 16_777_216
    ) : this(OkHttpClient(), maxRequestBytes, maxResponseBytes)

    init {
        require(maxRequestBytes in 1..67_108_864 && maxResponseBytes in 1..67_108_864) {
            "Invalid RPC byte bound"
        }
    }

    private val client = http.newBuilder()
        .retryOnConnectionFailure(false)
        .followRedirects(false)
        .followSslRedirects(false)
        .authenticator(Authenticator.NONE)
        .proxyAuthenticator(Authenticator.NONE)
        .cookieJar(CookieJar.NO_COOKIES)
        .callTimeout(30, TimeUnit.SECONDS)
        .build()

    suspend fun request(endpoint: String, body: String): String {
        currentCoroutineContext().ensureActive()
        val url = requireNotNull(endpoint.toHttpUrlOrNull()) { "Expected an HTTP(S) RPC endpoint" }
        require(url.username.isEmpty() && url.password.isEmpty() && url.fragment == null) {
            "RPC endpoint must not include user info or fragment"
        }
        val bytes = RawRpcText.encode(body, maxRequestBytes)
        val payload = object : RequestBody() {
            override fun contentType() = "application/json".toMediaType()
            override fun contentLength() = bytes.size.toLong()
            override fun isOneShot() = true
            override fun writeTo(sink: BufferedSink) { sink.write(bytes) }
        }
        val request = Request.Builder().url(url).header("Accept", "application/json").post(payload).build()
        currentCoroutineContext().ensureActive()
        val call = client.newCall(request)
        return suspendCancellableCoroutine { continuation ->
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    continuation.resumeWith(Result.failure(e))
                }

                override fun onResponse(call: Call, response: Response) {
                    val outcome = runCatching {
                        response.use { resp ->
                            if (!resp.isSuccessful) throw RpcHttpException(resp.code)
                            val body = resp.body ?: throw IOException("Empty RPC response body")
                            val length = body.contentLength()
                            require(length < 0 || length <= maxResponseBytes.toLong()) {
                                "RPC response exceeds byte bound"
                            }
                            RawRpcText.read(body.byteStream(), maxResponseBytes)
                        }
                    }
                    continuation.resumeWith(outcome)
                }
            })
        }
    }
}

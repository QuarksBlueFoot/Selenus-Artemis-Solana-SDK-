package com.selenus.artemis.rpc

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * [HttpTransport] backed by OkHttp, for services other than the cluster's
 * own RPC endpoint, such as a block engine. Non-2xx responses are returned,
 * not thrown, so the caller can read the status code and body. Response
 * header names are lowercase.
 */
class OkHttpTransport(private val client: OkHttpClient = OkHttpClient()) : HttpTransport {

  override fun postJson(url: String, body: String, headers: Map<String, String>): HttpTransport.Response {
    val request = Request.Builder().url(url).post(body.toRequestBody(JSON))
    for ((name, value) in headers) {
      if (!name.equals("Content-Type", ignoreCase = true)) request.header(name, value)
    }
    client.newCall(request.build()).execute().use { response ->
      val responseHeaders = response.headers.names().associate { it.lowercase() to (response.header(it) ?: "") }
      return HttpTransport.Response(response.code, response.body?.string() ?: "", responseHeaders)
    }
  }

  private companion object {
    val JSON = "application/json".toMediaType()
  }
}

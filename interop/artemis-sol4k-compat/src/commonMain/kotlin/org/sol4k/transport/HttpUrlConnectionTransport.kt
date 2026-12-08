package org.sol4k.transport

import com.selenus.artemis.rpc.RpcHttpException
import java.net.HttpURLConnection
import java.net.URI

/** Platform HTTP transport with bounded timeouts and no credential-bearing redirects. */
class HttpUrlConnectionTransport : RpcTransport {
    override fun post(url: String, body: String, headers: Map<String, String>): String {
        val endpoint = URI(url).toURL()
        require(endpoint.protocol == "https" || endpoint.protocol == "http") { "Expected an HTTP(S) RPC endpoint" }
        val connection = endpoint.openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            for ((name, value) in headers) connection.setRequestProperty(name, value)
            val bytes = body.toByteArray(Charsets.UTF_8)
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { it.write(bytes) }
            val status = connection.responseCode
            if (status !in 200..299) throw RpcHttpException(status)
            return connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            connection.disconnect()
        }
    }
}

package com.selenus.artemis.rpc

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull

/** Strict response correlation; never attribute an unrecognized ID to a request. */
internal object RpcEnvelope {
    fun single(body: String, expectedId: Long): JsonObject {
        val response = parse(body) as? JsonObject
            ?: throw RpcProtocolException("Expected a JSON-RPC response object")
        if (response["id"] is JsonNull) return unidentifiedError(response)
        if (responseId(response) != expectedId) throw RpcProtocolException("Response ID mismatch")
        validate(response)
        return response
    }

    /**
     * A server that cannot read a request's ID answers with a null ID and an
     * error (JSON-RPC 2.0, section 5). One request per HTTP exchange makes
     * that error this request's, so the server's code and message are kept.
     * A null ID never carries a result, and is never accepted inside a batch.
     */
    private fun unidentifiedError(response: JsonObject): JsonObject {
        requireVersion(response)
        validate(response)
        if (response["error"] !is JsonObject) throw RpcProtocolException("Invalid JSON-RPC response ID")
        return response
    }

    fun batch(body: String, idToIndex: Map<Long, Int>): List<JsonObject> {
        val responses = parse(body) as? JsonArray
            ?: throw RpcProtocolException("Expected a JSON-RPC response array")
        if (responses.size != idToIndex.size) throw RpcProtocolException("Batch response count mismatch")
        val ordered = arrayOfNulls<JsonObject>(idToIndex.size)
        for (element in responses) {
            val response = element as? JsonObject
                ?: throw RpcProtocolException("Expected a JSON-RPC batch item object")
            val index = idToIndex[responseId(response)]
                ?: throw RpcProtocolException("Unexpected batch response ID")
            if (ordered[index] != null) throw RpcProtocolException("Duplicate batch response ID")
            validate(response)
            ordered[index] = response
        }
        return ordered.map { it ?: throw RpcProtocolException("Missing batch response") }
    }

    private fun parse(body: String): JsonElement =
        try {
            Json.parseToJsonElement(body)
        } catch (_: IllegalArgumentException) {
            // Avoid echoing a potentially large or sensitive response body.
            throw RpcProtocolException("Invalid JSON-RPC response JSON")
        }

    private fun requireVersion(response: JsonObject) {
        val version = response["jsonrpc"] as? JsonPrimitive
        if (version == null || !version.isString || version.content != "2.0") {
            throw RpcProtocolException("Invalid JSON-RPC response version")
        }
    }

    private fun responseId(response: JsonObject): Long {
        requireVersion(response)
        val id = response["id"] as? JsonPrimitive
        if (id == null || id.isString) throw RpcProtocolException("Invalid JSON-RPC response ID")
        return id.longOrNull ?: throw RpcProtocolException("Invalid JSON-RPC response ID")
    }

    private fun validate(response: JsonObject) {
        val hasResult = response.containsKey("result")
        // Some nodes include an explicit null error next to a result.
        // Treat it as absent; result:null is a real success value.
        val error = response["error"]?.takeUnless { it is JsonNull }
        if (hasResult == (error != null)) {
            throw RpcProtocolException("Response must contain a result or an error, not both")
        }
        if (error != null) {
            val obj = error as? JsonObject ?: throw RpcProtocolException("Malformed JSON-RPC error")
            val code = obj["code"] as? JsonPrimitive
            val message = obj["message"] as? JsonPrimitive
            if (code == null || code.isString || code.intOrNull == null || message == null || !message.isString) {
                throw RpcProtocolException("Malformed JSON-RPC error fields")
            }
        }
    }
}

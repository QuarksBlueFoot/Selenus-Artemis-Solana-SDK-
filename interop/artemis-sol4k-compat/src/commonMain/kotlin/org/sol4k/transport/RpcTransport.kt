package org.sol4k.transport

/** Synchronous transport contract used by the sol4k migration surface. */
interface RpcTransport {
    fun post(url: String, body: String, headers: Map<String, String> = emptyMap()): String
}

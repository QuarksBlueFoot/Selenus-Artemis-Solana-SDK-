package com.selenus.artemis.rpc

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeout

/** Optional limits for one logical RPC call or one routed batch. */
data class RpcRequestOptions(
    /** Overall deadline, including route selection, rate limiting and retry delays. */
    val timeoutMs: Long? = null,
    /** Reduce the client's configured attempt limit. Applied per batch group. */
    val maxAttempts: Int? = null
) {
    init {
        require(timeoutMs == null || timeoutMs > 0) { "RPC deadline must be positive" }
        require(maxAttempts == null || maxAttempts > 0) { "RPC attempt limit must be positive" }
    }
}

internal suspend fun <T> executeRpcRequest(
    options: RpcRequestOptions,
    configuredAttempts: Int,
    operation: suspend (Int) -> T
): T {
    require(configuredAttempts > 0) { "RPC client attempt limit must be positive" }
    currentCoroutineContext().ensureActive()
    val attempts = minOf(configuredAttempts, options.maxAttempts ?: configuredAttempts)
    return if (options.timeoutMs == null) operation(attempts)
    else withTimeout(options.timeoutMs) { operation(attempts) }
}

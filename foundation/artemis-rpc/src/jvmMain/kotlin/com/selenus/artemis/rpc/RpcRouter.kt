package com.selenus.artemis.rpc

/**
 * Method-based RPC routing - directs specific RPC methods to designated endpoints.
 *
 * This is the "smart routing" layer that lets apps use optimal endpoints per method:
 * - Archive nodes for historical queries
 * - Low-latency endpoints for sendTransaction
 * - High-rate-limit endpoints for getAccountInfo
 *
 * ```kotlin
 * val router = RpcRouter.build {
 *     route("sendTransaction") to "https://quicknode-endpoint.com"
 *     route("getAccountInfo", "getBalance") to "https://helius-rpc.com"
 *     fallback("https://api.mainnet-beta.solana.com")
 * }
 *
 * val connection = Connection(router)
 * ```
 */
class RpcRouter private constructor(
    private val methodRoutes: Map<String, RpcEndpointPool>,
    private val fallbackPool: RpcEndpointPool,
    private val rateLimiter: RateLimiter?,
    private val methodCache: RpcMethodCache
) {
    /**
     * Select the best endpoint for a given RPC method.
     */
    suspend fun selectEndpoint(method: String): String = selectEndpoint(method, emptySet())

    internal suspend fun selectEndpoint(method: String, excluded: Set<String>): String {
        val endpoint = chooseEndpoint(method, excluded)
            ?: throw RpcMethodUnavailableException(method)
        rateLimiter?.acquire(method)
        return endpoint
    }

    private fun pool(method: String): RpcEndpointPool = methodRoutes[method] ?: fallbackPool

    private fun excludedEndpoints(method: String, excluded: Set<String>): Set<String> =
        pool(method).endpoints().filterTo(HashSet()) { endpoint ->
            endpoint in excluded || methodCache.get(endpoint, method) == RpcMethodCapability.UNSUPPORTED
        }

    private suspend fun chooseEndpoint(method: String, excluded: Set<String> = emptySet()): String? =
        pool(method).selectEndpointExcluding(excludedEndpoints(method, excluded))

    internal fun hasEligibleEndpoint(method: String, excluded: Set<String>): Boolean =
        pool(method).endpoints().any {
            it !in excluded && methodCache.get(it, method) != RpcMethodCapability.UNSUPPORTED
        }

    /** Recent observations describe method availability, not data freshness or index coverage. */
    fun observedCapability(endpoint: String, method: String): RpcMethodCapability =
        methodCache.get(endpoint, method)

    internal fun observe(method: String, endpoint: String, errorCode: Int?) =
        methodCache.observe(endpoint, method, errorCode)

    /** Resolve every route before any batch request is sent. */
    internal suspend fun planBatch(methods: List<String>): List<RpcRoutedBatch> {
        val selected = HashMap<String, String>()
        val endpoints = methods.map { method ->
            selected[method] ?: (chooseEndpoint(method) ?: throw RpcMethodUnavailableException(method))
                .also { selected[method] = it }
        }
        val groups = partitionRpcBatch(methods, endpoints)
        // Validate every group's cost before issuing the first HTTP request.
        rateLimiter?.let { limiter ->
            for (group in groups) limiter.validateBatch(group.indexes.map { methods[it] })
        }
        return groups
    }

    internal suspend fun acquireBatch(methods: List<String>) {
        rateLimiter?.acquireBatch(methods)
    }

    internal fun reportBatch(methods: List<String>, endpoint: String, latencyMs: Long?) {
        // Shared pools receive one health sample, not one per batch item.
        for (pool in methods.map(::pool).distinct()) {
            if (latencyMs == null) pool.reportFailure(endpoint)
            else pool.reportSuccess(endpoint, latencyMs)
        }
    }

    /**
     * Report success for an endpoint (delegates to correct pool).
     */
    fun reportSuccess(method: String, endpoint: String, latencyMs: Long) {
        val pool = methodRoutes[method] ?: fallbackPool
        pool.reportSuccess(endpoint, latencyMs)
    }

    /**
     * Report failure for an endpoint.
     */
    fun reportFailure(method: String, endpoint: String) {
        val pool = methodRoutes[method] ?: fallbackPool
        pool.reportFailure(endpoint)
    }

    /**
     * Get the fallback pool (used for Connection construction).
     */
    fun fallbackPool(): RpcEndpointPool = fallbackPool

    companion object {
        /**
         * Explicit RPC 2.0 deployment layout. All supplied endpoints must
         * serve the same cluster; a route never spills into another service.
         */
        fun rpc2(
            accountEndpoints: List<String>,
            historyEndpoints: List<String>,
            liveEndpoints: List<String>,
            configure: Builder.() -> Unit = {}
        ): RpcRouter = build {
            require(accountEndpoints.isNotEmpty() && historyEndpoints.isNotEmpty() && liveEndpoints.isNotEmpty()) {
                "RPC 2.0 requires account, history and live-node endpoints"
            }
            route(*Rpc2Methods.accountState.toTypedArray()) to accountEndpoints
            route(*Rpc2Methods.history.toTypedArray()) to historyEndpoints
            route(*Rpc2Methods.accountExtensions.toTypedArray()) to accountEndpoints
            route(*Rpc2Methods.historyExtensions.toTypedArray()) to historyEndpoints
            fallback(*liveEndpoints.toTypedArray())
            configure()
        }

        fun build(block: Builder.() -> Unit): RpcRouter {
            val builder = Builder()
            builder.block()
            return builder.build()
        }
    }

    class Builder {
        private val routes = mutableMapOf<String, MutableList<String>>()
        private var fallbackEndpoints = mutableListOf<String>()
        private var poolConfig = RpcEndpointPool.PoolConfig()
        private var rateLimitConfig: RateLimiter.Config? = null
        private var methodCacheCapacity = 1024
        private var methodCacheTtlMs = 60_000L

        fun methodCapabilityCache(capacity: Int = 1024, ttlMs: Long = 60_000) {
            require(capacity in 1..65536 && ttlMs in 1..3_600_000) { "Invalid capability cache limits" }
            methodCacheCapacity = capacity
            methodCacheTtlMs = ttlMs
        }

        /**
         * Start a route declaration for specific methods.
         */
        fun route(vararg methods: String): RouteTarget {
            return RouteTarget(methods.toList(), this)
        }

        /**
         * Set fallback endpoint(s) for methods without explicit routes.
         */
        fun fallback(vararg endpoints: String) {
            fallbackEndpoints.addAll(endpoints)
        }

        /**
         * Configure pool behavior for all endpoint groups.
         */
        fun poolConfig(config: RpcEndpointPool.PoolConfig) {
            this.poolConfig = config
        }

        /**
         * Enable per-method rate limiting.
         */
        fun rateLimit(config: RateLimiter.Config) {
            this.rateLimitConfig = config
        }

        internal fun addRoute(methods: List<String>, endpoints: List<String>) {
            for (method in methods) {
                routes.getOrPut(method) { mutableListOf() }.addAll(endpoints)
            }
        }

        internal fun build(): RpcRouter {
            require(fallbackEndpoints.isNotEmpty()) { "At least one fallback endpoint is required" }

            val fallbackPool = RpcEndpointPool(fallbackEndpoints, poolConfig)

            // Group methods by identical endpoint sets to share pools
            val endpointSetToPool = mutableMapOf<Set<String>, RpcEndpointPool>()
            val methodPools = mutableMapOf<String, RpcEndpointPool>()

            for ((method, endpoints) in routes) {
                val key = endpoints.toSet()
                val pool = endpointSetToPool.getOrPut(key) {
                    RpcEndpointPool(endpoints, poolConfig)
                }
                methodPools[method] = pool
            }

            val limiter = rateLimitConfig?.let { RateLimiter(it) }

            return RpcRouter(methodPools, fallbackPool, limiter,
                RpcMethodCache(methodCacheCapacity, methodCacheTtlMs))
        }
    }

    class RouteTarget(private val methods: List<String>, private val builder: Builder) {
        infix fun to(endpoint: String) {
            builder.addRoute(methods, listOf(endpoint))
        }

        infix fun to(endpoints: List<String>) {
            builder.addRoute(methods, endpoints)
        }
    }
}

/** No configured endpoint is currently eligible for the requested method. */
class RpcMethodUnavailableException(val method: String) :
    RpcException("No configured endpoint currently supports RPC method $method")

/**
 * Fixed-window limiter counting logical RPC calls, including batch items.
 * Reserve global and method budgets together; never suspend while holding
 * the lock. A batch must fit one window rather than accumulate tokens over
 * multiple windows and emit an unbounded burst.
 */
class RateLimiter(private val config: Config) {

    data class Config(
        /** Max logical RPC calls per second across all methods. */
        val maxRequestsPerSecond: Int = 40,
        /** Per-method overrides. */
        val methodLimits: Map<String, Int> = emptyMap()
    ) {
        init {
            require(maxRequestsPerSecond > 0 && methodLimits.values.all { it > 0 }) {
                "RPC rate limits must be positive"
            }
        }
    }

    private val lock = Any()
    private val limits = config.methodLimits.toMap()
    private var available = config.maxRequestsPerSecond
    private val used = HashMap<String, Int>()
    private var windowStart = System.nanoTime()

    suspend fun acquire(method: String) =
        reserve(1, if (method in limits) mapOf(method to 1) else emptyMap())

    private fun costs(methods: List<String>): Map<String, Int> {
        require(methods.size <= config.maxRequestsPerSecond) {
            "RPC batch exceeds the global per-window limit; split the batch"
        }
        val counts = HashMap<String, Int>()
        for (method in methods) {
            val limit = limits[method] ?: continue
            val count = (counts[method] ?: 0) + 1
            require(count <= limit) { "RPC batch exceeds the per-method limit for $method; split the batch" }
            counts[method] = count
        }
        return counts
    }

    internal fun validateBatch(methods: List<String>) {
        costs(methods)
    }

    internal suspend fun acquireBatch(methods: List<String>) =
        reserve(methods.size, costs(methods))

    private suspend fun reserve(total: Int, counts: Map<String, Int>) {
        if (total == 0) return
        while (true) {
            val remaining = synchronized(lock) {
                val now = System.nanoTime()
                if (now - windowStart >= WINDOW_NANOS) {
                    windowStart = now
                    available = config.maxRequestsPerSecond
                    used.clear()
                }
                if (available >= total && counts.all { (method, count) ->
                        (used[method] ?: 0) <= limits.getValue(method) - count
                    }) {
                    available -= total
                    for ((method, count) in counts) used[method] = (used[method] ?: 0) + count
                    0L
                } else {
                    WINDOW_NANOS - (now - windowStart)
                }
            }
            if (remaining == 0L) return
            kotlinx.coroutines.delay(maxOf(1L, (remaining + 999_999L) / 1_000_000L))
        }
    }

    companion object {
        private const val WINDOW_NANOS = 1_000_000_000L
    }
}

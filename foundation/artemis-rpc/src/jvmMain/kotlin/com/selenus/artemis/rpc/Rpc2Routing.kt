package com.selenus.artemis.rpc

/** December 2026 RPC 2.0 service partition. Activation is not assumed. */
object Rpc2Methods {
    val accountState: Set<String> = setOf(
        "getAccountInfo", "getMultipleAccounts", "getBalance", "getProgramAccounts",
        "getTokenAccountsByOwner", "getTokenAccountsByDelegate", "getTokenAccountBalance",
        "getTokenSupply", "getGenesisHash", "getVersion", "getSupply", "getLargestAccounts",
        "getTokenLargestAccounts", "getVoteAccounts"
    )
    // getSlot and getHealth can be served by both read services; prefer history
    // for the default partition. Neither method proves that an index is complete.
    val history: Set<String> = setOf(
        "getTransaction", "getSignaturesForAddress", "getSignatureStatuses", "getBlock",
        "getBlocks", "getBlocksWithLimit", "getBlockHeight", "getBlockTime", "getTransactionCount",
        "getLatestBlockhash", "isBlockhashValid", "getFirstAvailableBlock", "minimumLedgerSlot",
        "getInflationReward", "getEpochSchedule", "getSlot", "getHealth"
    )
    // Service extensions proposed for standardization, not moved Agave methods.
    val accountExtensions: Set<String> = setOf("getTokenAccountsByMint")
    val historyExtensions: Set<String> = setOf("getTransactionsForAddress")

    private val liveReads = setOf(
        "getFeeForMessage", "getRecentPrioritizationFees", "getClusterNodes", "getLeaderSchedule",
        "getSlotLeader", "getSlotLeaders", "getIdentity", "getEpochInfo", "getInflationGovernor",
        "getInflationRate", "getBlockCommitment", "getBlockProduction", "getRecentPerformanceSamples",
        "getHighestSnapshotSlot", "getMaxRetransmitSlot", "getMaxShredInsertSlot",
        "getMinimumBalanceForRentExemption", "getStakeMinimumDelegation", "getAgGenesisCert",
        "getVatActiveSetRankMap"
    )
    private val reads = accountState + history + accountExtensions + historyExtensions + liveReads

    /** An explicit allowlist, not a method-name prefix heuristic. */
    fun isReadOnly(method: String): Boolean = method in reads
}

enum class RpcMethodCapability { UNKNOWN, SUPPORTED, UNSUPPORTED }

/** Bounded, expiring observations. Only correlated success and -32601 are evidence. */
internal class RpcMethodCache(
    private val capacity: Int = 1024,
    ttlMs: Long = 60_000,
    private val clock: () -> Long = System::nanoTime
) {
    init {
        require(capacity in 1..65536) { "Invalid method cache capacity" }
        require(ttlMs in 1..3_600_000) { "Invalid method cache lifetime" }
    }
    private val ttlNanos = ttlMs * 1_000_000L
    private data class Key(val endpoint: String, val method: String)
    private data class Entry(val capability: RpcMethodCapability, val observedAt: Long)
    private val entries = LinkedHashMap<Key, Entry>(16, 0.75f, true)

    @Synchronized
    fun get(endpoint: String, method: String): RpcMethodCapability {
        val key = Key(endpoint, method)
        val entry = entries[key] ?: return RpcMethodCapability.UNKNOWN
        if (clock() - entry.observedAt >= ttlNanos) {
            entries.remove(key)
            return RpcMethodCapability.UNKNOWN
        }
        return entry.capability
    }

    @Synchronized
    fun observe(endpoint: String, method: String, errorCode: Int?) {
        if (!Rpc2Methods.isReadOnly(method)) return
        val capability = when (errorCode) {
            null -> RpcMethodCapability.SUPPORTED
            -32601 -> RpcMethodCapability.UNSUPPORTED
            else -> return
        }
        entries[Key(endpoint, method)] = Entry(capability, clock())
        if (entries.size > capacity) {
            val iterator = entries.entries.iterator()
            iterator.next()
            iterator.remove()
        }
    }
}

/** A routed batch group refers to original request positions, not response order. */
internal data class RpcRoutedBatch(val endpoint: String, val indexes: List<Int>)

/** Group already selected routes without changing the order inside each group. */
internal fun partitionRpcBatch(methods: List<String>, endpoints: List<String>): List<RpcRoutedBatch> {
    require(methods.size == endpoints.size) { "Batch route count mismatch" }
    val groups = LinkedHashMap<String, MutableList<Int>>()
    endpoints.forEachIndexed { index, endpoint -> groups.getOrPut(endpoint) { ArrayList() }.add(index) }
    require(groups.size <= 1 || methods.all(Rpc2Methods::isReadOnly)) {
        "A cross-endpoint batch must contain only known read methods; submit writes separately"
    }
    return groups.map { (endpoint, indexes) -> RpcRoutedBatch(endpoint, indexes.toList()) }
}

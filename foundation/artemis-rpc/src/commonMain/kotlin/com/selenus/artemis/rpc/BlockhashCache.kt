package com.selenus.artemis.rpc

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import com.selenus.artemis.runtime.currentTimeMillis

/**
 * Auto-refreshing blockhash cache.
 *
 * Maintains a fresh blockhash in the background, eliminating the need for
 * callers to manually fetch and refresh blockhashes. Automatically detects
 * expiry and refreshes ahead of time.
 *
 * ```kotlin
 * val cache = BlockhashCache(connection)
 * cache.start()
 *
 * // Always returns a valid, recent blockhash
 * val bh = cache.get()
 *
 * // When done
 * cache.close()
 * ```
 */
class BlockhashCache(
    private val rpc: RpcApi,
    private val config: Config = Config(),
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob())
) {

    /**
     * A blockhash is valid for 150 blocks. At the current slot time of about
     * 200 ms that is roughly 30 seconds, not the 60 to 90 seconds it used to
     * be, and the user still needs time to approve and the transaction time
     * to land. The defaults keep a cached blockhash in the first third of
     * its life.
     */
    data class Config(
        /** Background refresh interval in ms. */
        val refreshIntervalMs: Long = 5_000,
        /** Commitment level for blockhash queries. */
        val commitment: String = "finalized",
        /** Max age in ms before a cached blockhash is refetched instead of reused. */
        val maxAgeMs: Long = 10_000
    )

    data class CachedBlockhash(
        val blockhash: String,
        val lastValidBlockHeight: Long,
        val fetchedAtMs: Long,
        val contextSlot: Long? = null
    ) {
        fun isStale(maxAgeMs: Long): Boolean =
            currentTimeMillis() - fetchedAtMs > maxAgeMs

        /**
         * True once the chain has passed the last block this blockhash is
         * valid for. Unlike [isStale] this does not depend on slot timing.
         */
        fun isExpiredAt(blockHeight: Long): Boolean = blockHeight > lastValidBlockHeight
    }

    /** Commitment of entries in this cache; do not mix blockhashes across commitments. */
    val commitment: String get() = config.commitment

    private val mutex = Mutex()
    private var cached: CachedBlockhash? = null
    private var refreshJob: Job? = null

    private val _current = MutableStateFlow<CachedBlockhash?>(null)
    /** Observable blockhash state. Emits null until the first fetch completes. */
    val current: StateFlow<CachedBlockhash?> = _current

    /**
     * Start the background refresh loop. Safe to call multiple times.
     */
    fun start() {
        if (refreshJob?.isActive == true) return
        refreshJob = scope.launch {
            while (isActive) {
                try {
                    refresh()
                } catch (_: Throwable) {
                    // Retry on next cycle
                }
                delay(config.refreshIntervalMs)
            }
        }
    }

    /**
     * Get a fresh blockhash. If the cache is stale or empty, fetches synchronously.
     */
    suspend fun get(): CachedBlockhash = mutex.withLock {
        cached?.takeUnless { it.isStale(config.maxAgeMs) } ?: fetchLocked()
    }

    /**
     * Get just the blockhash string.
     */
    suspend fun getBlockhash(): String = get().blockhash

    /**
     * Force a refresh of the cached blockhash.
     */
    suspend fun refresh(): CachedBlockhash = mutex.withLock { fetchLocked() }

    private suspend fun fetchLocked(): CachedBlockhash {
        val result = rpc.getLatestBlockhash(config.commitment)
        val entry = CachedBlockhash(
            blockhash = result.blockhash,
            lastValidBlockHeight = result.lastValidBlockHeight,
            fetchedAtMs = currentTimeMillis(),
            contextSlot = result.contextSlot
        )
        cached = entry
        _current.value = entry
        return entry
    }

    fun close() {
        refreshJob?.cancel()
        scope.cancel()
    }
}

package com.selenus.artemis.rpc

/** Explicit request commitment and minimum evaluation slot; no global mutable floor. */
data class RpcReadOptions(
    val commitment: String = "confirmed",
    val minContextSlot: ULong? = null
) {
    init {
        require(commitment == "processed" || commitment == "confirmed" || commitment == "finalized") {
            "Invalid RPC read commitment"
        }
    }

    internal fun checkSlot(slot: ULong) {
        val minimum = minContextSlot ?: return
        if (slot < minimum) throw RpcStaleContextException(minimum, slot)
    }
}

class RpcStaleContextException(val minimumSlot: ULong, val reportedSlot: ULong) :
    RpcException("RPC reported slot $reportedSlot below required slot $minimumSlot")

/** Provider-reported evaluation context; not proof of cluster freshness or index coverage. */
data class RpcReadContext(
    val slot: ULong,
    val apiVersion: String?,
    val requestedCommitment: String
)

data class RpcContextValue<out T>(val context: RpcReadContext, val value: T)

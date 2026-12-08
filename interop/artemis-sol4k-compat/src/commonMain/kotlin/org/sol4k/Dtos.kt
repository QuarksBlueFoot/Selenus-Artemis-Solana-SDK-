/*
 * Drop-in source compatibility DTOs for the sol4k RPC layer.
 *
 * Each type mirrors the sol4k 0.7.0 shape. The field names and Kotlin nullability
 * are chosen to match what sol4k returns so existing code destructures without
 * change. Conversions from Artemis types happen in `Connection.kt`.
 */
package org.sol4k

/** Source-compatible top-level name for the canonical sol4k API account type. */
typealias AccountInfo = org.sol4k.api.AccountInfo

/**
 * Solana cluster epoch info as returned by `getEpochInfo`.
 */
data class EpochInfo(
    val absoluteSlot: Long,
    val blockHeight: Long,
    val epoch: Long,
    val slotIndex: Long,
    val slotsInEpoch: Long,
    val transactionCount: Long?
)

/**
 * Latest blockhash response as returned by `getLatestBlockhashExtended`.
 */
data class Blockhash(
    val blockhash: String,
    val slot: Long,
    val lastValidBlockHeight: Long
) {
    /** Older callers did not supply a context slot. */
    constructor(blockhash: String, lastValidBlockHeight: Long) : this(blockhash, 0L, lastValidBlockHeight)
}

/**
 * `getHealth` response. Matches upstream sol4k's enum shape so `when(health)`
 * and direct equality against [Health.OK] / [Health.ERROR] both work.
 */
enum class Health { OK, ERROR }

/** `getVersion` response. */
data class Version(val solanaCore: String, val featureSet: Long?)

/** SPL token amount as returned by `getTokenSupply` and `getTokenAccountBalance`. */
data class TokenAmount(
    val amount: String,
    val decimals: Int,
    val uiAmount: Double?,
    val uiAmountString: String
)

/** `getTokenAccountBalance` response body. */
data class TokenAccountBalance(
    val context: Context,
    val value: TokenAmount
) {
    data class Context(val slot: Long)

    val amount: java.math.BigInteger get() = java.math.BigInteger(value.amount)
    val decimals: Int get() = value.decimals
    val uiAmount: String get() = value.uiAmountString
}

/** A single prioritization fee record from `getRecentPrioritizationFees`. */
data class PrioritizationFee(
    val slot: Long,
    val prioritizationFee: Long
)

/**
 * Simulation result returned by `Connection.simulateTransaction`.
 *
 * Upstream sol4k models this as a sealed hierarchy so callers can write
 * `when (sim) { is Success -> .., is Error -> ... }` and have the compiler
 * enforce exhaustiveness. Matching that shape here.
 */
sealed class TransactionSimulation {
    data class ReturnData(val programId: String, val data: String)
}

data class TransactionSimulationError @JvmOverloads constructor(
    val error: String,
    val logs: List<String>? = null
) : TransactionSimulation()

data class TransactionSimulationSuccess(
    val logs: List<String>,
    val unitsConsumed: Long? = null,
    val returnData: TransactionSimulation.ReturnData? = null
) : TransactionSimulation()

/**
 * Signature info returned by `getSignaturesForAddress`.
 */
data class TransactionSignature(
    val signature: String,
    val slot: Long,
    val err: String?,
    val memo: String?,
    val blockTime: Long?,
    val confirmationStatus: String?
) {
    val isError: Boolean get() = err != null
}

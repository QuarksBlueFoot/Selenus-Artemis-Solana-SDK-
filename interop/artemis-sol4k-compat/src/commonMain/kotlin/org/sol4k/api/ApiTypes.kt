/*
 * Drop-in source compatibility with org.sol4k.api.
 *
 * sol4k keeps its RPC response DTOs in the `org.sol4k.api` sub-package so
 * users can import types without pulling the top-level `Connection` class.
 * This file re-publishes each type at the same fully qualified name.
 *
 * Where a type already exists at the top-level `org.sol4k` package (for
 * example `TokenAmount`), the `api` alias points at it instead of forking
 * the data class, so equality and pattern matching behave identically.
 */
package org.sol4k.api

import java.math.BigInteger
import org.sol4k.Blockhash as TopBlockhash
import org.sol4k.EpochInfo as TopEpochInfo
import org.sol4k.Health as TopHealth
import org.sol4k.PrioritizationFee as TopPrioritizationFee
import org.sol4k.TokenAccountBalance as TopTokenAccountBalance
import org.sol4k.TokenAmount as TopTokenAmount
import org.sol4k.TransactionSignature as TopTransactionSignature
import org.sol4k.TransactionSimulation as TopTransactionSimulation
import org.sol4k.Version as TopVersion

/** sol4k-compatible commitment level. Forwards to the top-level enum. */
typealias Commitment = org.sol4k.Commitment

/** Account values retain the full unsigned 64-bit range returned by Solana. */
data class AccountInfo(
    val data: ByteArray,
    val executable: Boolean,
    val lamports: BigInteger,
    val owner: org.sol4k.PublicKey,
    val rentEpoch: BigInteger,
    val space: Int
) {
    constructor(
        lamports: Long,
        owner: org.sol4k.PublicKey,
        data: ByteArray,
        executable: Boolean,
        rentEpoch: Long
    ) : this(data, executable, BigInteger.valueOf(lamports), owner, BigInteger(rentEpoch.toULong().toString()), data.size)

    override fun equals(other: Any?): Boolean =
        this === other || (other is AccountInfo &&
            data.contentEquals(other.data) && executable == other.executable &&
            lamports == other.lamports && owner == other.owner &&
            rentEpoch == other.rentEpoch && space == other.space)

    override fun hashCode(): Int {
        var result = data.contentHashCode()
        result = 31 * result + executable.hashCode()
        result = 31 * result + lamports.hashCode()
        result = 31 * result + owner.hashCode()
        result = 31 * result + rentEpoch.hashCode()
        return 31 * result + space
    }
}

/** Matches upstream `api.IsBlockhashValidResult`. */
data class IsBlockhashValidResult(val valid: Boolean, val slot: Long)

typealias Blockhash = TopBlockhash
typealias EpochInfo = TopEpochInfo
typealias Health = TopHealth
typealias PrioritizationFee = TopPrioritizationFee
typealias TokenAmount = TopTokenAmount
typealias TokenAccountBalance = TopTokenAccountBalance
typealias TransactionSignature = TopTransactionSignature
typealias TransactionSimulation = TopTransactionSimulation
typealias TransactionSimulationError = org.sol4k.TransactionSimulationError
typealias TransactionSimulationSuccess = org.sol4k.TransactionSimulationSuccess
typealias Version = TopVersion

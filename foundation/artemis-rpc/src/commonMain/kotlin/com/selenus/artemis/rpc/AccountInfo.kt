package com.selenus.artemis.rpc

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.WireView
import com.selenus.artemis.tx.SolanaPrograms
import kotlinx.serialization.json.*

/**
 * AccountInfo - Typed wrapper for Solana account information.
 * 
 * Provides easy access to account properties returned by getAccountInfo RPC.
 * 
 * Usage:
 * ```kotlin
 * val rpc = RpcApi(client)
 * val accountInfo = rpc.getAccountInfoParsed(pubkey)
 * 
 * println("Owner: ${accountInfo.owner}")
 * println("Lamports: ${accountInfo.lamports}")
 * println("Data size: ${accountInfo.data.size}")
 * ```
 */
data class AccountInfo(
    /** The program that owns this account */
    val owner: Pubkey,
    /** Account balance in lamports */
    val lamports: Long,
    /** Raw account data as bytes */
    val data: ByteArray,
    /** Whether this account is executable (program) */
    val executable: Boolean,
    /** Legacy signed bit representation. Read rentEpochUnsigned for the exact u64. */
    val rentEpoch: Long
) {
    val rentEpochUnsigned: ULong get() = rentEpoch.toULong()

    /** Borrow raw account bytes without copying. Keep the backing data stable. */
    fun dataView(): WireView = WireView.borrow(data)

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is AccountInfo) return false
        return owner == other.owner && lamports == other.lamports &&
            executable == other.executable && rentEpoch == other.rentEpoch &&
            data.contentEquals(other.data)
    }

    override fun hashCode(): Int {
        var hash = owner.hashCode()
        hash = 31 * hash + lamports.hashCode()
        hash = 31 * hash + executable.hashCode()
        hash = 31 * hash + rentEpoch.hashCode()
        return 31 * hash + data.contentHashCode()
    }
    
    /**
     * Check if account is owned by the System Program.
     */
    fun isSystemOwned(): Boolean = owner == SolanaPrograms.SYSTEM_PROGRAM
    
    /**
     * Check if account is owned by the Token Program.
     */
    fun isTokenOwned(): Boolean = owner == SolanaPrograms.TOKEN_PROGRAM
    
    /**
     * Check if account is owned by the Token-2022 Program.
     */
    fun isToken2022Owned(): Boolean = owner == SolanaPrograms.TOKEN_2022_PROGRAM
    
    companion object {
        fun fromJson(json: JsonObject): AccountInfo? =
            UnsignedAccountInfo.fromJson(json)?.toLegacy()
    }
}

/**
 * TokenAccountInfo - Typed wrapper for SPL Token account information.
 */
data class TokenAccountInfo(
    val mint: Pubkey,
    val owner: Pubkey,
    val amount: Long,
    val decimals: Int,
    val delegate: Pubkey?,
    val delegatedAmount: Long,
    val state: String,
    val isNative: Boolean,
    val closeAuthority: Pubkey?
) {
    companion object {
        fun fromParsedJson(json: JsonObject): TokenAccountInfo? =
            UnsignedTokenAccountInfo.fromParsedJson(json)?.toLegacy()
    }
}

/**
 * MintInfo - Typed wrapper for SPL Token mint information.
 */
data class MintInfo(
    val mintAuthority: Pubkey?,
    val supply: Long,
    val decimals: Int,
    val isInitialized: Boolean,
    val freezeAuthority: Pubkey?
) {
    companion object {
        fun fromParsedJson(json: JsonObject): MintInfo? =
            UnsignedMintInfo.fromParsedJson(json)?.toLegacy()
    }
}

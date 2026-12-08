package com.selenus.artemis.token2022

import com.selenus.artemis.runtime.WireView

/** Layout selector. The caller must separately verify the RPC program owner. */
enum class TokenStateFormat { SPL_TOKEN, TOKEN_2022 }

enum class TokenHoldingState { UNINITIALIZED, INITIALIZED, FROZEN }

/** Borrowed mint state. Address fields are views, not allocated public keys. */
class TokenMintView private constructor(val base: WireView, val extensions: WireView?) {
    val mintAuthority: WireView? get() = optionalAddress(base, 0)
    val supply: ULong get() = base.u64(36)
    val decimals: Int get() = base.u8(44)
    val isInitialized: Boolean get() = base.bool(45)
    val freezeAuthority: WireView? get() = optionalAddress(base, 46)

    companion object {
        fun open(data: ByteArray, format: TokenStateFormat = TokenStateFormat.TOKEN_2022): TokenMintView {
            val (base, extensions) = splitState(data, 82, 1, format)
            return TokenMintView(base, extensions).also {
                validateOption(base, 0)
                validateOption(base, 46)
                base.bool(45)
            }
        }
    }
}

/** Borrowed holding account state, including the full unsigned token amount. */
class TokenHoldingView private constructor(val base: WireView, val extensions: WireView?) {
    val mint: WireView get() = base.slice(0, 32)
    val owner: WireView get() = base.slice(32, 32)
    val amount: ULong get() = base.u64(64)
    val delegate: WireView? get() = optionalAddress(base, 72)
    val state: TokenHoldingState get() = TokenHoldingState.entries.getOrNull(base.u8(108))
        ?: throw IllegalArgumentException("Invalid token account state")
    val nativeReserve: ULong? get() = if (validateOption(base, 109)) base.u64(113) else null
    val delegatedAmount: ULong get() = base.u64(121)
    val closeAuthority: WireView? get() = optionalAddress(base, 129)

    companion object {
        fun open(data: ByteArray, format: TokenStateFormat = TokenStateFormat.TOKEN_2022): TokenHoldingView {
            val (base, extensions) = splitState(data, 165, 2, format)
            return TokenHoldingView(base, extensions).also {
                validateOption(base, 72)
                validateOption(base, 109)
                validateOption(base, 129)
                require(base.u8(108) in 0..2) { "Invalid token account state" }
            }
        }
    }
}

private fun validateOption(base: WireView, offset: Int): Boolean = when (base.u32(offset)) {
    0u -> false
    1u -> true
    else -> throw IllegalArgumentException("Invalid token COption tag at $offset")
}

private fun optionalAddress(base: WireView, offset: Int): WireView? =
    if (validateOption(base, offset)) base.slice(offset + 4, 32) else null

/** Validate the base layout and extension region boundary, not extension payload semantics. */
private fun splitState(data: ByteArray, baseSize: Int, accountType: Int, format: TokenStateFormat): Pair<WireView, WireView?> {
    val view = WireView.borrow(data)
    require(view.size >= baseSize) { "Truncated token state" }
    val base = view.slice(0, baseSize)
    if (format == TokenStateFormat.SPL_TOKEN) {
        require(view.size == baseSize) { "Invalid SPL Token state length" }
        return base to null
    }
    if (view.size == baseSize) return base to null
    require(view.size >= 166 && view.size != 355) { "Invalid extended token state length" }
    require(view.slice(baseSize, 165 - baseSize).isZero()) { "Nonzero token mint padding" }
    require(view.u8(165) == accountType) { "Token account type does not match base state" }
    return base to view.slice(166, view.size - 166)
}

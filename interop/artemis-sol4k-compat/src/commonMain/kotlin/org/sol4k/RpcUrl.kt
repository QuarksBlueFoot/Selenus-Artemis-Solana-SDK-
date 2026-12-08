package org.sol4k

/** Cluster presets use the current upstream enum names. */
enum class RpcUrl(val value: String) {
    DEVNET("https://api.devnet.solana.com"),
    MAINNET("https://api.mainnet-beta.solana.com"),
    TESTNET("https://api.testnet.solana.com");

    companion object {
        /** Source alias for the spelling used before sol4k 0.9.0. */
        @Deprecated("Use MAINNET")
        @JvmField val MAINNNET: RpcUrl = MAINNET
    }
}

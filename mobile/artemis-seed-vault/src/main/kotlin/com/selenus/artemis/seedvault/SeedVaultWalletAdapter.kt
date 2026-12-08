package com.selenus.artemis.seedvault

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.wallet.WalletAdapter
import com.selenus.artemis.wallet.WalletCapabilities
import com.selenus.artemis.wallet.WalletRequest

/**
 * SeedVaultWalletAdapter
 *
 * Adapts the Seed Vault to the standard WalletAdapter interface.
 * Allows Seed Vault to be used interchangeably with MWA or other signers.
 *
 * Seed Vault signs exactly the bytes it is given. When [signMessage] is
 * handed a serialized transaction (legacy, v0 or v1), the adapter has
 * Seed Vault sign that transaction's message and returns the transaction
 * with the signature in place, the same shape an MWA wallet returns. Any
 * other payload is signed as is and a bare signature comes back.
 */
class SeedVaultWalletAdapter(
    private val manager: SeedVaultManager,
    private val authToken: String,
    private val account: SeedVaultAccount
) : WalletAdapter {

    override val publicKey: Pubkey = account.publicKey

    override suspend fun getCapabilities(): WalletCapabilities {
        return WalletCapabilities(
            supportsReSign = true,
            supportsPartialSign = false,
            supportsFeePayerSwap = false,
            supportsMultipleMessages = true,
            supportsPreAuthorize = true,
            supportsVersionedTransactions = true,
            supportsSignAndSend = false
        )
    }

    override suspend fun signMessage(message: ByteArray, request: WalletRequest): ByteArray =
        signMessages(listOf(message), request).first()

    override suspend fun signMessages(messages: List<ByteArray>, request: WalletRequest): List<ByteArray> =
        SeedVaultPayloads.sign(messages, publicKey) { payloads -> manager.signTransactions(authToken, payloads) }

    override suspend fun signArbitraryMessage(message: ByteArray, request: WalletRequest): ByteArray {
        val signatures = manager.signMessages(authToken, listOf(message))
        return signatures.firstOrNull()
            ?: throw IllegalStateException("Seed Vault returned no signatures for signArbitraryMessage")
    }
}

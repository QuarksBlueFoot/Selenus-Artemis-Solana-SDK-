package com.selenus.artemis.seedvault

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.vtx.WalletSigning

/**
 * Turns what a caller hands a Seed Vault adapter into what Seed Vault signs.
 *
 * Seed Vault signs raw bytes. A Solana signature has to cover a
 * transaction's message, not the serialized transaction around it, so a
 * transaction payload is reduced to its message before signing and the
 * signature is then placed back into the transaction. Other payloads pass
 * through unchanged.
 */
internal object SeedVaultPayloads {

    suspend fun sign(
        payloads: List<ByteArray>,
        signer: Pubkey,
        signRaw: suspend (List<ByteArray>) -> List<ByteArray>
    ): List<ByteArray> {
        require(payloads.isNotEmpty()) { "Nothing to sign" }
        val transactions = payloads.map { WalletSigning.transactionOrNull(it) }
        for (tx in transactions) {
            if (tx != null && signer !in tx.signerKeys) {
                throw SeedVaultException.InvalidRequest(
                    "${signer.toBase58()} is not a required signer of the transaction it was asked to sign"
                )
            }
        }

        val toSign = payloads.mapIndexed { i, payload -> transactions[i]?.messageBytes ?: payload }
        val signatures = signRaw(toSign)
        if (signatures.size != payloads.size) {
            throw SeedVaultException.Unknown(
                "Seed Vault returned ${signatures.size} signatures for ${payloads.size} payloads"
            )
        }

        return payloads.indices.map { i ->
            val tx = transactions[i] ?: return@map signatures[i]
            val signed = tx.withSignature(signer, signatures[i])
            if (!signer.verify(signatures[i], tx.messageBytes)) {
                throw SeedVaultException.Unknown("Seed Vault returned a signature that does not verify for ${signer.toBase58()}")
            }
            signed.serialize()
        }
    }
}

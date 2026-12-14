package com.selenus.artemis.wallet.mwa.walletlib

import android.net.Uri

/** Each payload carries one Ed25519 signature per requested address, in address order. */
open class SignMessagesRequest internal constructor(
    val payloads: List<ByteArray>,
    val addresses: List<ByteArray>,
    val authorizedAccounts: List<AuthorizedAccount>,
    val identityName: String?,
    val identityUri: Uri?,
    val iconRelativeUri: Uri?
) : MwaRequest() {

    init {
        require(payloads.isNotEmpty() && addresses.isNotEmpty())
    }

    fun completeWithSignedPayloads(signedPayloads: List<ByteArray>) {
        require(signedPayloads.size == payloads.size) {
            "signedPayloads.size (${signedPayloads.size}) must match payloads.size (${payloads.size})"
        }
        signedPayloads.forEachIndexed { idx, signed ->
            val message = payloads[idx]
            require(signed.size.toLong() == message.size + addresses.size * 64L &&
                message.indices.all { signed[it] == message[it] }) {
                "Expected original message and one signature per address"
            }
        }
        completeInternal(MwaCompletion.Result(SignedMessagesResult(signedPayloads)))
    }

    /** User declined. Surfaced as `NOT_SIGNED`. */
    fun completeWithDecline() {
        completeInternal(
            MwaCompletion.Error(
                code = MwaErrorCodes.NOT_SIGNED,
                message = "user declined to sign messages"
            )
        )
    }

    /**
     * One or more `(payload, address)` pairs were rejected: the
     * payload bytes failed an internal sanity check, the address was
     * not part of [authorizedAccounts], etc. [valid] must be the same
     * length as [payloads]; `false` entries identify the rejected
     * indices.
     */
    fun completeWithInvalidPayloads(valid: List<Boolean>) {
        require(valid.size == payloads.size) {
            "valid.size (${valid.size}) must match payloads.size (${payloads.size})"
        }
        require(valid.any { !it }) {
            "completeWithInvalidPayloads requires at least one false entry"
        }
        completeInternal(
            MwaCompletion.Error(
                code = MwaErrorCodes.INVALID_PAYLOADS,
                message = "wallet rejected one or more payloads as invalid",
                data = InvalidPayloadsErrorData(valid)
            )
        )
    }

    /**
     * Request exceeded
     * [MobileWalletAdapterConfig.maxMessagesPerSigningRequest].
     */
    fun completeWithTooManyPayloads() {
        completeInternal(
            MwaCompletion.Error(
                code = MwaErrorCodes.TOO_MANY_PAYLOADS,
                message = "request exceeded the wallet's per-call payload cap"
            )
        )
    }

    /**
     * The auth token referenced by this session is no longer valid.
     * Surfaced as `AUTHORIZATION_FAILED`.
     */
    fun completeWithAuthorizationNotValid() {
        completeInternal(
            MwaCompletion.Error(
                code = MwaErrorCodes.AUTHORIZATION_FAILED,
                message = "authorization no longer valid; reauthorize"
            )
        )
    }

    internal data class SignedMessagesResult(val signedPayloads: List<ByteArray>) {
        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is SignedMessagesResult) return false
            if (signedPayloads.size != other.signedPayloads.size) return false
            return signedPayloads.zip(other.signedPayloads).all { (a, b) -> a.contentEquals(b) }
        }
        override fun hashCode(): Int =
            signedPayloads.fold(0) { acc, bytes -> 31 * acc + bytes.contentHashCode() }
    }

    internal data class InvalidPayloadsErrorData(val valid: List<Boolean>)
}

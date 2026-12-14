package com.selenus.artemis.wallet.mwa.protocol

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
data class MwaSignInPayload(
    val domain: String,
    val uri: String? = null,
    val statement: String? = null,
    val resources: List<String>? = null,
    val version: String? = null,
    val chainId: String? = null,
    val nonce: String? = null,
    val issuedAt: String? = null,
    val expirationTime: String? = null,
    val notBefore: String? = null,
    val requestId: String? = null,
    val address: String? = null
)

@Serializable
data class MwaSignInResult(
    val address: String,
    @SerialName("signed_message") val signedMessage: String,
    val signature: String,
    @SerialName("signature_type") val signatureType: String? = null
)

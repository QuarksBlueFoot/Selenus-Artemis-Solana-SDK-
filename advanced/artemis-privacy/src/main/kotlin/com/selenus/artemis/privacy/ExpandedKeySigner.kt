package com.selenus.artemis.privacy

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Signer
import java.math.BigInteger

/**
 * An Ed25519 signer that holds an expanded secret key, the pair (scalar, prefix), instead of a seed.
 *
 * RFC 8032 normally derives the scalar and the prefix from a 32-byte seed by hashing it. Keys made
 * by adding a tweak to a scalar, as stealth addresses are, exist only as a scalar: no seed hashes
 * to it, so [com.selenus.artemis.runtime.Keypair] cannot hold them. This class signs exactly as
 * RFC 8032 section 5.1.6 does from that point on:
 *
 * ```
 * r = SHA-512(prefix || M) mod L
 * R = r * B
 * k = SHA-512(R || A || M) mod L
 * S = (r + k * s) mod L
 * signature = R || S
 * ```
 *
 * so its signatures verify with any standard Ed25519 verifier against [publicKey] = s * B, and a
 * signer built with [fromSeed] produces byte-for-byte the same signatures as a seed-based Keypair.
 *
 * The prefix must be secret and must not be reused with a different scalar: anyone who knows it
 * can recompute r and solve S for the scalar.
 *
 * The arithmetic runs on BigInteger and is not constant time; see [Edwards25519].
 *
 * @param scalar 32-byte little-endian secret scalar. It may be clamped or reduced; it is used mod L.
 * @param prefix 32 secret bytes hashed into each signature's nonce.
 */
class ExpandedKeySigner(scalar: ByteArray, prefix: ByteArray) : Signer {

    private val secretScalar: BigInteger
    private val noncePrefix: ByteArray
    private val publicKeyBytes: ByteArray

    init {
        require(scalar.size == 32) { "Scalar must be 32 bytes" }
        require(prefix.size == 32) { "Prefix must be 32 bytes" }
        secretScalar = Edwards25519.fromLittleEndian(scalar).mod(Edwards25519.L)
        require(secretScalar.signum() != 0) { "Scalar must be non-zero mod L" }
        noncePrefix = prefix.copyOf()
        publicKeyBytes = (Edwards25519.BASE * secretScalar).encode()
    }

    override val publicKey: Pubkey = Pubkey(publicKeyBytes)

    override fun sign(message: ByteArray): ByteArray {
        val r = Edwards25519.hashToScalar(noncePrefix, message)
        val rEncoded = (Edwards25519.BASE * r).encode()
        val k = Edwards25519.hashToScalar(rEncoded, publicKeyBytes, message)
        val s = r.add(k.multiply(secretScalar)).mod(Edwards25519.L)
        return rEncoded + Edwards25519.toLittleEndian(s)
    }

    /**
     * The 64-byte expanded secret key: the scalar reduced mod L (32 bytes little-endian)
     * followed by the prefix. Returned as a copy; wipe it after use.
     */
    fun expandedSecretKey(): ByteArray = Edwards25519.toLittleEndian(secretScalar) + noncePrefix.copyOf()

    companion object {
        /** Builds the signer RFC 8032 derives from a 32-byte Ed25519 seed. */
        @JvmStatic
        fun fromSeed(seed: ByteArray): ExpandedKeySigner {
            val expanded = Edwards25519.expandSeed(seed)
            val scalarBytes = Edwards25519.toLittleEndian(expanded.scalar)
            return try {
                ExpandedKeySigner(scalarBytes, expanded.prefix)
            } finally {
                scalarBytes.fill(0)
                expanded.prefix.fill(0)
            }
        }
    }
}

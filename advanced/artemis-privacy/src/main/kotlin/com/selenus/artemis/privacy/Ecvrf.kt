package com.selenus.artemis.privacy

import java.math.BigInteger

/**
 * ECVRF-EDWARDS25519-SHA512-TAI, the verifiable random function of RFC 9381 (suite 0x03).
 *
 * A VRF maps an input alpha to a 64-byte output beta that only the secret key holder can compute,
 * together with an 80-byte proof pi that lets anyone holding the public key check that beta is the
 * one correct output for alpha. Unlike a signature, the output is unique: a key holder cannot pick
 * among several valid outputs for the same input.
 *
 * Keys are ordinary RFC 8032 Ed25519 keys, so the 32-byte seed of a Solana keypair works directly
 * as the VRF secret key and its Solana address is the VRF public key.
 *
 * Choices this implementation makes where RFC 9381 leaves one:
 * - [verify] runs ECVRF_validate_key (validate_key = TRUE) and rejects public keys of small order.
 * - encode_to_curve_salt is the public key string, as the suite requires; there is no other salt.
 *
 * Checked against the RFC 9381 Appendix B.3 test vectors. The arithmetic runs on BigInteger and is
 * not constant time (see [Edwards25519]); [prove] handles the secret key that way. Encoding the
 * input to the curve takes a number of attempts that depends on alpha, so alpha should be public.
 */
object Ecvrf {

    /** suite_string for ECVRF-EDWARDS25519-SHA512-TAI. */
    const val SUITE: Byte = 0x03

    /** Length of a secret key (an RFC 8032 seed) and of a public key. */
    const val KEY_SIZE = 32

    /** Length of a proof: Gamma (32) || c (16) || s (32). */
    const val PROOF_SIZE = 80

    /** Length of the VRF output beta (one SHA-512 digest). */
    const val OUTPUT_SIZE = 64

    private const val CHALLENGE_SIZE = 16

    private val ENCODE_TO_CURVE_PREFIX = byteArrayOf(SUITE, 0x01)
    private val CHALLENGE_FRONT = byteArrayOf(SUITE, 0x02)
    private val PROOF_TO_HASH_FRONT = byteArrayOf(SUITE, 0x03)
    private val BACK = byteArrayOf(0x00)

    /** The public key (Ed25519 public key) for a 32-byte secret key seed. */
    fun publicKey(secretKey: ByteArray): ByteArray {
        require(secretKey.size == KEY_SIZE) { "VRF secret key must be 32 bytes" }
        val expanded = Edwards25519.expandSeed(secretKey)
        expanded.prefix.fill(0)
        return (Edwards25519.BASE * expanded.scalar).encode()
    }

    /**
     * ECVRF_prove (RFC 9381 section 5.1). Deterministic: the same key and alpha always give the
     * same 80-byte proof.
     */
    fun prove(secretKey: ByteArray, alpha: ByteArray): ByteArray {
        require(secretKey.size == KEY_SIZE) { "VRF secret key must be 32 bytes" }
        val expanded = Edwards25519.expandSeed(secretKey)
        try {
            val x = expanded.scalar
            val y = Edwards25519.BASE * x
            val pk = y.encode()
            val h = hashToCurve(pk, alpha)
            val gamma = h * x
            val k = Edwards25519.hashToScalar(expanded.prefix, h.encode())
            val c = challenge(y, h, gamma, Edwards25519.BASE * k, h * k)
            val s = k.add(c.multiply(x)).mod(Edwards25519.L)
            return gamma.encode() +
                Edwards25519.toLittleEndian(c, CHALLENGE_SIZE) +
                Edwards25519.toLittleEndian(s)
        } finally {
            expanded.prefix.fill(0)
        }
    }

    /**
     * ECVRF_verify (RFC 9381 section 5.3) with validate_key = TRUE.
     *
     * @return the 64-byte output beta when [proof] is a valid proof for [alpha] under [publicKey],
     *   or null when the key or proof does not decode or the proof does not check.
     */
    fun verify(publicKey: ByteArray, proof: ByteArray, alpha: ByteArray): ByteArray? {
        if (publicKey.size != KEY_SIZE) return null
        val y = Edwards25519.decode(publicKey) ?: return null
        if (y.hasSmallOrder()) return null
        val decoded = decodeProof(proof) ?: return null
        val h = hashToCurve(publicKey, alpha)
        val u = Edwards25519.BASE * decoded.s - y * decoded.c
        val v = h * decoded.s - decoded.gamma * decoded.c
        val expected = challenge(y, h, decoded.gamma, u, v)
        if (expected != decoded.c) return null
        return outputFor(decoded.gamma)
    }

    /**
     * ECVRF_proof_to_hash (RFC 9381 section 5.2): the output beta a proof commits to, or null if the
     * proof does not decode.
     *
     * This does not check the proof. Only call it on a proof you produced or one [verify] accepted;
     * [verify] already returns the same value.
     */
    fun proofToHash(proof: ByteArray): ByteArray? {
        val decoded = decodeProof(proof) ?: return null
        return outputFor(decoded.gamma)
    }

    /** ECVRF_encode_to_curve_try_and_increment with encode_to_curve_salt = PK_string. */
    internal fun hashToCurve(publicKey: ByteArray, alpha: ByteArray): EdPoint =
        Edwards25519.encodeToCurve(ENCODE_TO_CURVE_PREFIX, publicKey + alpha)

    private fun outputFor(gamma: EdPoint): ByteArray =
        Edwards25519.sha512(PROOF_TO_HASH_FRONT, gamma.mulByCofactor().encode(), BACK)

    private fun challenge(vararg points: EdPoint): BigInteger {
        val parts = ArrayList<ByteArray>(points.size + 2)
        parts.add(CHALLENGE_FRONT)
        for (point in points) parts.add(point.encode())
        parts.add(BACK)
        val digest = Edwards25519.sha512(*parts.toTypedArray())
        return Edwards25519.fromLittleEndian(digest.copyOf(CHALLENGE_SIZE))
    }

    private class DecodedProof(val gamma: EdPoint, val c: BigInteger, val s: BigInteger)

    /** ECVRF_decode_proof (RFC 9381 section 5.4.4). */
    private fun decodeProof(proof: ByteArray): DecodedProof? {
        if (proof.size != PROOF_SIZE) return null
        val gamma = Edwards25519.decode(proof.copyOfRange(0, 32)) ?: return null
        val c = Edwards25519.fromLittleEndian(proof.copyOfRange(32, 32 + CHALLENGE_SIZE))
        val s = Edwards25519.canonicalScalar(proof.copyOfRange(32 + CHALLENGE_SIZE, PROOF_SIZE))
            ?: return null
        return DecodedProof(gamma, c, s)
    }
}

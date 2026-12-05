package com.selenus.artemis.privacy

import java.math.BigInteger
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * The edwards25519 group that Ed25519 is built on (RFC 8032 section 5.1), on `java.math.BigInteger`.
 *
 * Points use extended homogeneous coordinates (X : Y : Z : T), with x = X/Z, y = Y/Z and
 * x*y = T/Z, and are combined with the complete formulas of RFC 8032 section 5.1.4. Complete
 * means the same addition formula is correct for doubling, for the identity and for the
 * points of small order, so no input needs a special case.
 *
 * Group order: the curve has 8 * [L] points. [BASE] generates the subgroup of prime order [L];
 * the other cosets carry a torsion component of order dividing 8. Callers that need a point in
 * the prime-order subgroup must either clear the cofactor ([EdPoint.mulByCofactor]) or check
 * [EdPoint.isTorsionFree].
 *
 * Limits: this is reference arithmetic. It is correct for every input but it is not constant
 * time, because BigInteger multiplication, reduction and inversion take time that depends on the
 * values involved. Code that runs it on secret scalars is exposed to timing side channels from
 * anything that can measure it on the same machine. Ordinary Solana signing in this SDK goes
 * through BouncyCastle, which is constant time, and does not use this class.
 */
internal object Edwards25519 {

    /** Field prime p = 2^255 - 19. */
    val P: BigInteger = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19))

    /** Order of the prime subgroup, L = 2^252 + 27742317777372353535851937790883648493. */
    val L: BigInteger = BigInteger.ONE.shiftLeft(252)
        .add(BigInteger("27742317777372353535851937790883648493"))

    /** Curve constant d = -121665 / 121666 mod p. */
    val D: BigInteger = BigInteger.valueOf(-121665)
        .multiply(BigInteger.valueOf(121666).modInverse(P))
        .mod(P)

    /** 2 * d, used by the addition formula. */
    val D2: BigInteger = D.shiftLeft(1).mod(P)

    /** A square root of -1 mod p, 2^((p-1)/4). */
    private val SQRT_M1: BigInteger = BigInteger.valueOf(2)
        .modPow(P.subtract(BigInteger.ONE).shiftRight(2), P)

    /** (p - 5) / 8, the exponent of the combined square root and inversion in RFC 8032 5.1.3. */
    private val SQRT_EXPONENT: BigInteger = P.subtract(BigInteger.valueOf(5)).shiftRight(3)

    /** The curve's cofactor. */
    const val COFACTOR = 8

    /** Size in bytes of an encoded point and of an encoded scalar. */
    const val ENCODED_SIZE = 32

    val IDENTITY = EdPoint(BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO)

    /** The RFC 8032 base point B, y = 4/5 with x even. Its encoding is 0x58 followed by 31 bytes of 0x66. */
    val BASE: EdPoint = requireNotNull(
        decode(ByteArray(ENCODED_SIZE) { if (it == 0) 0x58 else 0x66 })
    ) { "base point encoding does not decode" }

    // ========================================================================
    // Point encoding (RFC 8032 5.1.2 and 5.1.3)
    // ========================================================================

    /**
     * Decodes a 32-byte point encoding as RFC 8032 section 5.1.3 specifies.
     *
     * Returns null when the encoding is invalid: wrong length, a y coordinate that is not
     * reduced (y >= p), a y for which no x exists on the curve, or the sign bit set on x = 0.
     * Every point this accepts re-encodes to exactly the same bytes.
     */
    fun decode(encoded: ByteArray): EdPoint? {
        if (encoded.size != ENCODED_SIZE) return null
        val yBytes = encoded.copyOf()
        val sign = (yBytes[31].toInt() shr 7) and 1
        yBytes[31] = (yBytes[31].toInt() and 0x7F).toByte()
        val y = fromLittleEndian(yBytes)
        if (y >= P) return null

        // x^2 = (y^2 - 1) / (d y^2 + 1)
        val y2 = y.multiply(y).mod(P)
        val u = y2.subtract(BigInteger.ONE).mod(P)
        val v = D.multiply(y2).add(BigInteger.ONE).mod(P)
        val v3 = v.multiply(v).multiply(v).mod(P)
        val v7 = v3.multiply(v3).multiply(v).mod(P)
        var x = u.multiply(v3).multiply(u.multiply(v7).mod(P).modPow(SQRT_EXPONENT, P)).mod(P)

        val vx2 = v.multiply(x).multiply(x).mod(P)
        if (vx2 != u) {
            if (vx2 != P.subtract(u).mod(P)) return null
            x = x.multiply(SQRT_M1).mod(P)
        }
        if (x.signum() == 0 && sign == 1) return null
        if ((if (x.testBit(0)) 1 else 0) != sign) x = P.subtract(x)
        return EdPoint(x, y, BigInteger.ONE, x.multiply(y).mod(P))
    }

    // ========================================================================
    // Scalars
    // ========================================================================

    /** Reads bytes as an unsigned little-endian integer. */
    fun fromLittleEndian(bytes: ByteArray): BigInteger = BigInteger(1, bytes.reversedArray())

    /** Writes a non-negative integer as [length] little-endian bytes. */
    fun toLittleEndian(value: BigInteger, length: Int = ENCODED_SIZE): ByteArray {
        require(value.signum() >= 0) { "value must be non-negative" }
        require(value.bitLength() <= length * 8) { "value does not fit in $length bytes" }
        val bigEndian = value.toByteArray()
        val out = ByteArray(length)
        for (i in 0 until minOf(bigEndian.size, length)) {
            out[i] = bigEndian[bigEndian.size - 1 - i]
        }
        return out
    }

    /** Reduces a little-endian integer of any length modulo [L]. */
    fun reduce(bytes: ByteArray): BigInteger = fromLittleEndian(bytes).mod(L)

    /** Parses a 32-byte little-endian scalar, returning null unless it is canonical (less than [L]). */
    fun canonicalScalar(bytes: ByteArray): BigInteger? {
        if (bytes.size != ENCODED_SIZE) return null
        val value = fromLittleEndian(bytes)
        return if (value < L) value else null
    }

    /** A uniformly random non-zero scalar mod [L], from 64 random bytes reduced mod L. */
    fun randomScalar(random: SecureRandom): BigInteger {
        val buffer = ByteArray(64)
        while (true) {
            random.nextBytes(buffer)
            val scalar = reduce(buffer)
            if (scalar.signum() != 0) {
                buffer.fill(0)
                return scalar
            }
        }
    }

    /** SHA-512 of the concatenated parts, reduced mod [L] as a little-endian integer. */
    fun hashToScalar(vararg parts: ByteArray): BigInteger = reduce(sha512(*parts))

    /**
     * Expands a 32-byte Ed25519 seed the way RFC 8032 section 5.1.5 does.
     *
     * Returns the clamped secret scalar s (the first half of SHA-512(seed), with the low three
     * bits and the top bit cleared and bit 254 set) and the 32-byte prefix (the second half),
     * which RFC 8032 signing hashes into its nonce. s * B is the seed's Ed25519 public key.
     */
    fun expandSeed(seed: ByteArray): ExpandedSecret {
        require(seed.size == ENCODED_SIZE) { "Ed25519 seed must be 32 bytes" }
        val digest = sha512(seed)
        val scalarBytes = digest.copyOfRange(0, 32)
        scalarBytes[0] = (scalarBytes[0].toInt() and 0xF8).toByte()
        scalarBytes[31] = (scalarBytes[31].toInt() and 0x7F).toByte()
        scalarBytes[31] = (scalarBytes[31].toInt() or 0x40).toByte()
        val expanded = ExpandedSecret(fromLittleEndian(scalarBytes), digest.copyOfRange(32, 64))
        scalarBytes.fill(0)
        digest.fill(0)
        return expanded
    }

    /** An RFC 8032 expanded secret: the clamped scalar and the nonce prefix. */
    class ExpandedSecret(val scalar: BigInteger, val prefix: ByteArray)

    // ========================================================================
    // Hashing to the curve
    // ========================================================================

    /**
     * Try-and-increment hashing to the prime-order subgroup, as RFC 9381 section 5.4.1.1 does it
     * for edwards25519.
     *
     * For ctr = 0, 1, 2, ... it computes SHA-512(prefix || data || ctr || 0x00), decodes the first
     * 32 bytes as a point, multiplies a valid point by the cofactor 8 and returns it if it is not
     * the identity. With prefix = suite_string || 0x01 (0x03 0x01) and data = salt || alpha this is
     * exactly ECVRF_encode_to_curve_try_and_increment for ECVRF-EDWARDS25519-SHA512-TAI.
     *
     * Running time depends on the input, so it must not be used on inputs that have to stay secret.
     */
    fun encodeToCurve(prefix: ByteArray, data: ByteArray): EdPoint {
        for (ctr in 0..255) {
            val digest = sha512(prefix, data, byteArrayOf(ctr.toByte(), 0x00))
            val candidate = decode(digest.copyOf(ENCODED_SIZE)) ?: continue
            val point = candidate.mulByCofactor()
            if (!point.isIdentity()) return point
        }
        // Each attempt succeeds with probability about 1/2, so reaching here has probability 2^-256.
        throw IllegalStateException("hash to curve found no point in 256 attempts")
    }

    /**
     * Hashes [data] to a point of the prime-order subgroup under an ASCII domain tag.
     *
     * The tag is used as the [encodeToCurve] prefix. Tags in this module start with "artemis:",
     * whose first byte 0x61 differs from the ECVRF suite byte 0x03, so these points are never
     * the same hash inputs as the VRF's.
     */
    fun hashToPoint(domain: String, data: ByteArray): EdPoint =
        encodeToCurve(domain.toByteArray(Charsets.US_ASCII), data)

    fun sha512(vararg parts: ByteArray): ByteArray {
        val digest = MessageDigest.getInstance("SHA-512")
        for (part in parts) digest.update(part)
        return digest.digest()
    }
}

/**
 * A point of edwards25519 in extended coordinates. Immutable; every coordinate is kept reduced mod p.
 */
internal class EdPoint(
    private val x: BigInteger,
    private val y: BigInteger,
    private val z: BigInteger,
    private val t: BigInteger
) {

    /** Point addition, RFC 8032 section 5.1.4. Complete for all inputs. */
    operator fun plus(other: EdPoint): EdPoint {
        val p = Edwards25519.P
        val a = y.subtract(x).multiply(other.y.subtract(other.x)).mod(p)
        val b = y.add(x).multiply(other.y.add(other.x)).mod(p)
        val c = t.multiply(Edwards25519.D2).mod(p).multiply(other.t).mod(p)
        val d = z.shiftLeft(1).multiply(other.z).mod(p)
        val e = b.subtract(a)
        val f = d.subtract(c)
        val g = d.add(c)
        val h = b.add(a)
        return EdPoint(
            e.multiply(f).mod(p),
            g.multiply(h).mod(p),
            f.multiply(g).mod(p),
            e.multiply(h).mod(p)
        )
    }

    /** Point doubling, RFC 8032 section 5.1.4. */
    fun double(): EdPoint {
        val p = Edwards25519.P
        val a = x.multiply(x).mod(p)
        val b = y.multiply(y).mod(p)
        val c = z.multiply(z).shiftLeft(1).mod(p)
        val h = a.add(b)
        val sum = x.add(y)
        val e = h.subtract(sum.multiply(sum)).mod(p)
        val g = a.subtract(b)
        val f = c.add(g)
        return EdPoint(
            e.multiply(f).mod(p),
            g.multiply(h).mod(p),
            f.multiply(g).mod(p),
            e.multiply(h).mod(p)
        )
    }

    operator fun unaryMinus(): EdPoint {
        val p = Edwards25519.P
        return EdPoint(x.negate().mod(p), y, z, t.negate().mod(p))
    }

    operator fun minus(other: EdPoint): EdPoint = this + (-other)

    /**
     * Scalar multiplication k * this by double-and-add over the bits of k.
     *
     * k is used as given, not reduced mod L, so multiplying a point with a torsion component
     * gives the mathematically exact result. k must be non-negative.
     */
    operator fun times(k: BigInteger): EdPoint {
        require(k.signum() >= 0) { "scalar must be non-negative" }
        var acc = Edwards25519.IDENTITY
        for (i in k.bitLength() - 1 downTo 0) {
            acc = acc.double()
            if (k.testBit(i)) acc += this
        }
        return acc
    }

    /** 8 * this. The result always lies in the prime-order subgroup. */
    fun mulByCofactor(): EdPoint = double().double().double()

    fun isIdentity(): Boolean = x.signum() == 0 && y == z

    /** True when this point has order 1, 2, 4 or 8. */
    fun hasSmallOrder(): Boolean = mulByCofactor().isIdentity()

    /** True when this point lies in the subgroup of order L generated by the base point. */
    fun isTorsionFree(): Boolean = times(Edwards25519.L).isIdentity()

    /** The 32-byte encoding of RFC 8032 section 5.1.2: y little-endian, sign of x in the top bit. */
    fun encode(): ByteArray {
        val p = Edwards25519.P
        val zInv = z.modInverse(p)
        val affineX = x.multiply(zInv).mod(p)
        val affineY = y.multiply(zInv).mod(p)
        val out = Edwards25519.toLittleEndian(affineY)
        if (affineX.testBit(0)) out[31] = (out[31].toInt() or 0x80).toByte()
        return out
    }

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is EdPoint) return false
        val p = Edwards25519.P
        return x.multiply(other.z).subtract(other.x.multiply(z)).mod(p).signum() == 0 &&
            y.multiply(other.z).subtract(other.y.multiply(z)).mod(p).signum() == 0
    }

    override fun hashCode(): Int = encode().contentHashCode()
}

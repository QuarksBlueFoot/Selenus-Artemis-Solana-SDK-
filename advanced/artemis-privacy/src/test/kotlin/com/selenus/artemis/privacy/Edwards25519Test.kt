package com.selenus.artemis.privacy

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.math.BigInteger

class Edwards25519Test {

    private val base = Edwards25519.BASE
    private val l = Edwards25519.L
    private val p = Edwards25519.P

    @Test
    fun `RFC 8032 test 1 public key is the base point times the clamped scalar`() {
        // RFC 8032 section 7.1, TEST 1 (also RFC 9381 Example 16).
        val seed = hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
        val publicKey = hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
        val scalar = Edwards25519.expandSeed(seed).scalar
        assertArrayEquals(publicKey, (base * scalar).encode())
        assertArrayEquals(publicKey, (base * scalar.mod(l)).encode())
    }

    @Test
    fun `public keys match BouncyCastle Ed25519 for fixed seeds`() {
        for (n in 0 until 8) {
            val seed = testSeed(n)
            val expected = Ed25519PrivateKeyParameters(seed, 0).generatePublicKey().encoded
            val actual = (base * Edwards25519.expandSeed(seed).scalar).encode()
            assertArrayEquals(expected, actual, "seed $n")
        }
    }

    @Test
    fun `base point has prime order L`() {
        assertFalse(base.isIdentity())
        assertTrue((base * l).isIdentity())
        assertEquals(base, base * l.add(BigInteger.ONE))
        assertTrue(base.isTorsionFree())
        assertFalse(base.hasSmallOrder())
    }

    @Test
    fun `group law holds`() {
        val a = BigInteger("123456789012345678901234567890")
        val b = BigInteger("987654321098765432109876543210")
        val pa = base * a
        val pb = base * b
        assertEquals(base * a.add(b), pa + pb)
        assertEquals(pa + pb, pb + pa)
        assertEquals(pa.double(), pa + pa)
        assertEquals(base * a.shiftLeft(1), pa.double())
        assertTrue((pa - pa).isIdentity())
        assertEquals(pa, pa + Edwards25519.IDENTITY)
        assertEquals(pa, -(-pa))
        assertEquals(base * a.subtract(b).mod(l), pa - pb)
        assertTrue((base * BigInteger.ZERO).isIdentity())
    }

    @Test
    fun `encode and decode round trip`() {
        var point = base
        for (i in 1..20) {
            val encoded = point.encode()
            val decoded = requireNotNull(Edwards25519.decode(encoded)) { "multiple $i does not decode" }
            assertEquals(point, decoded)
            assertArrayEquals(encoded, decoded.encode())
            point = point.double() + base
        }
        val identity = Edwards25519.decode(Edwards25519.IDENTITY.encode())
        assertTrue(identity!!.isIdentity())
    }

    @Test
    fun `decode rejects y that is not reduced`() {
        assertNull(Edwards25519.decode(Edwards25519.toLittleEndian(p)))
        assertNull(Edwards25519.decode(Edwards25519.toLittleEndian(p.add(BigInteger.ONE))))
        assertNull(Edwards25519.decode(ByteArray(32) { if (it == 31) 0x7F else 0xFF.toByte() }))
    }

    @Test
    fun `decode rejects sign bit on x equal to zero`() {
        // y = 1 is the identity, whose x is 0, so the encoding with the sign bit set is invalid.
        val identityWithSign = ByteArray(32)
        identityWithSign[0] = 1
        identityWithSign[31] = 0x80.toByte()
        assertNull(Edwards25519.decode(identityWithSign))
    }

    @Test
    fun `decode rejects y values with no point on the curve`() {
        var rejected = 0
        for (y in 2..60) {
            val encoded = Edwards25519.toLittleEndian(BigInteger.valueOf(y.toLong()))
            val decoded = Edwards25519.decode(encoded)
            val yy = BigInteger.valueOf(y.toLong()).pow(2)
            val x2 = yy.subtract(BigInteger.ONE)
                .multiply(Edwards25519.D.multiply(yy).add(BigInteger.ONE).modInverse(p))
                .mod(p)
            val isSquare = x2.signum() == 0 ||
                x2.modPow(p.subtract(BigInteger.ONE).shiftRight(1), p) == BigInteger.ONE
            assertEquals(isSquare, decoded != null, "y = $y")
            if (decoded == null) rejected++
        }
        assertTrue(rejected > 0)
    }

    @Test
    fun `decode rejects wrong lengths`() {
        assertNull(Edwards25519.decode(ByteArray(31)))
        assertNull(Edwards25519.decode(ByteArray(33)))
    }

    @Test
    fun `cofactor clearing removes small order components`() {
        // y = 0 gives the two points (+-sqrt(-1), 0) of order 4.
        val torsion = requireNotNull(Edwards25519.decode(ByteArray(32)))
        assertFalse(torsion.isIdentity())
        assertTrue(torsion.hasSmallOrder())
        assertFalse(torsion.isTorsionFree())
        assertTrue((torsion * BigInteger.valueOf(4)).isIdentity())

        val mixed = base + torsion
        assertFalse(mixed.isTorsionFree())
        assertFalse(mixed.hasSmallOrder())
        assertEquals(base * BigInteger.valueOf(8), mixed.mulByCofactor())
        assertTrue(mixed.mulByCofactor().isTorsionFree())
    }

    @Test
    fun `hash to point lands in the prime order subgroup`() {
        for (i in 0 until 4) {
            val point = Edwards25519.hashToPoint("artemis:test", byteArrayOf(i.toByte()))
            assertFalse(point.isIdentity())
            assertTrue(point.isTorsionFree())
        }
        assertNotEquals(
            Edwards25519.hashToPoint("artemis:test", byteArrayOf(1)),
            Edwards25519.hashToPoint("artemis:other", byteArrayOf(1))
        )
    }

    @Test
    fun `canonical scalars are below L`() {
        assertNull(Edwards25519.canonicalScalar(Edwards25519.toLittleEndian(l)))
        assertEquals(l.subtract(BigInteger.ONE), Edwards25519.canonicalScalar(Edwards25519.toLittleEndian(l.subtract(BigInteger.ONE))))
        assertNull(Edwards25519.canonicalScalar(ByteArray(31)))
        assertEquals(BigInteger.ZERO, Edwards25519.reduce(Edwards25519.toLittleEndian(l)))
    }

    @Test
    fun `expanded seed is clamped`() {
        val scalar = Edwards25519.expandSeed(testSeed(3)).scalar
        assertEquals(254, scalar.bitLength() - 1)
        assertFalse(scalar.testBit(0) || scalar.testBit(1) || scalar.testBit(2))
    }
}

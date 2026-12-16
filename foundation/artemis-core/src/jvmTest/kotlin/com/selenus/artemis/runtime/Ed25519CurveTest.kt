package com.selenus.artemis.runtime

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.math.BigInteger
import java.security.MessageDigest
import java.util.Random

/**
 * The curve test and the addresses derived with it, against big-integer
 * arithmetic that the code under test does not use.
 */
class Ed25519CurveTest {
    private val p = BigInteger.TWO.pow(255) - BigInteger.valueOf(19)
    private val d = (BigInteger.valueOf(-121665) * BigInteger.valueOf(121666).modInverse(p)).mod(p)
    private val half = (p - BigInteger.ONE).shiftRight(1)

    /** (y^2 - 1)(d y^2 + 1) modulo p, with y read as the validator reads it: the top bit dropped, then modulo p. */
    private fun valueOf(encoded: ByteArray): BigInteger {
        val bytes = encoded.reversedArray()
        bytes[0] = (bytes[0].toInt() and 0x7f).toByte()
        val y2 = BigInteger(1, bytes).mod(p).pow(2).mod(p)
        return ((y2 - BigInteger.ONE) * (d * y2 + BigInteger.ONE)).mod(p)
    }

    private fun referenceOnCurve(encoded: ByteArray): Boolean {
        val value = valueOf(encoded)
        return value.signum() == 0 || value.modPow(half, p) == BigInteger.ONE
    }

    private fun encode(y: BigInteger, sign: Int = 0): ByteArray {
        val out = ByteArray(32)
        val big = y.toByteArray()
        for (i in big.indices) {
            val at = big.size - 1 - i
            if (i < 32) out[i] = big[at]
        }
        out[31] = (out[31].toInt() or sign).toByte()
        return out
    }

    private fun limbs(value: BigInteger): LongArray {
        val mask = BigInteger.valueOf((1L shl 26) - 1)
        return LongArray(10) { value.shiftRight(26 * it).and(mask).toLong() }
    }

    @Test
    fun `random encodings are on the curve exactly when the reference says so`() {
        val random = Random(20261216)
        var on = 0
        repeat(20000) {
            val bytes = ByteArray(32).also(random::nextBytes)
            val expected = referenceOnCurve(bytes)
            if (expected) on++
            assertEquals(expected, Ed25519Curve.isOnCurve(bytes))
        }
        assertTrue(on in 9500..10500, "about half of all encodings are points, got $on")
    }

    @Test
    fun `coordinates near zero, near the prime, above it and at single bits follow the validator's rule`() {
        val values = mutableListOf<BigInteger>()
        for (k in 0L until 300L) {
            values += BigInteger.valueOf(k)
            values += p - BigInteger.valueOf(k)
            values += half + BigInteger.valueOf(k - 150)
            if (k < 19) values += p + BigInteger.valueOf(k)
            if (k < 255) {
                values += BigInteger.TWO.pow(k.toInt())
                values += BigInteger.TWO.pow(k.toInt()) - BigInteger.ONE
            }
        }
        // The y coordinates of the points of order four and eight.
        values += BigInteger("2707385501144840649318225287225658788936804267575313519463743609750303402022")
        values += BigInteger("55188659117513257062467267217118295137698188065244968500265048394206261417927")
        for (y in values) {
            for (sign in intArrayOf(0, 0x80)) {
                val bytes = encode(y, sign)
                assertEquals(referenceOnCurve(bytes), Ed25519Curve.isOnCurve(bytes), "y = $y, sign = $sign")
            }
        }
        // y is taken modulo the prime, and a set sign bit on x = 0 is still a point.
        assertTrue(Ed25519Curve.isOnCurve(encode(BigInteger.ONE, 0x80)))
        assertTrue(Ed25519Curve.isOnCurve(encode(p + BigInteger.ONE)))
        assertTrue(Ed25519Curve.isOnCurve(ByteArray(32)))
        assertFalse(Ed25519Curve.isOnCurve(ByteArray(31)))
        assertFalse(Ed25519Curve.isOnCurve(ByteArray(33)))
    }

    @Test
    fun `the answers on structured encodings are the ones the JavaScript core gives on every engine`() {
        // The encodings keys-engine.contract.cjs digests in the Kit adapter, in the same order.
        val answers = ByteArray(768)
        for (k in 0 until 256) {
            val small = ByteArray(32)
            small[0] = k.toByte()
            small[1] = (k shr 3).toByte()
            val high = ByteArray(32) { 0xff.toByte() }
            high[0] = (255 - k).toByte()
            high[31] = 127
            val bit = ByteArray(32)
            bit[k shr 3] = (1 shl (k and 7)).toByte()
            for ((index, bytes) in listOf(small, high, bit).withIndex()) {
                assertEquals(referenceOnCurve(bytes), Ed25519Curve.isOnCurve(bytes))
                answers[3 * k + index] = if (Ed25519Curve.isOnCurve(bytes)) 1 else 0
            }
        }
        val digest = MessageDigest.getInstance("SHA-256").digest(answers).joinToString("") { "%02x".format(it) }
        assertEquals("9b80214b0fb369f9078a730656ae47011eaf38ecb61c6778b71c6700458566a3", digest)
    }

    @Test
    fun `the symbol of every kind of value is the one a modular power gives`() {
        val random = Random(77)
        val values = mutableListOf<BigInteger>()
        for (k in 1L until 400L) {
            values += BigInteger.valueOf(k)
            values += p - BigInteger.valueOf(k)
            values += half + BigInteger.valueOf(k - 200)
            values += p.divide(BigInteger.valueOf(2 * k + 1))
        }
        for (e in 1 until 255) {
            values += BigInteger.TWO.pow(e) + BigInteger.ONE
            values += BigInteger.TWO.pow(e) - BigInteger.ONE
            values += p - BigInteger.TWO.pow(e)
        }
        repeat(5000) { values += BigInteger(255, random).mod(p) }
        var squares = 0
        for (value in values) {
            if (value.signum() == 0) continue
            val expected = if (value.modPow(half, p) == BigInteger.ONE) 1 else -1
            if (expected == 1) squares++
            assertEquals(expected, Ed25519Curve.jacobi(limbs(value)), "value = $value")
            assertEquals(expected == 1, Ed25519Curve.isSquareByPower(limbs(value)), "value = $value")
        }
        assertTrue(squares > values.size * 2 / 5 && squares < values.size * 3 / 5)
    }

    @Test
    fun `a walk that is cut short says so, and the power decides the same`() {
        val random = Random(78)
        var unfinished = 0
        repeat(400) {
            val bytes = ByteArray(32).also(random::nextBytes)
            val value = Ed25519Curve.valueOf(bytes)
            assertEquals(valueOf(bytes), value.foldIndexed(BigInteger.ZERO) { i, sum, limb -> sum + BigInteger.valueOf(limb).shiftLeft(26 * i) })
            if (Ed25519Curve.jacobi(value, turns = 3) == 0) unfinished++
            assertEquals(referenceOnCurve(bytes), Ed25519Curve.isSquareByPower(value))
        }
        assertEquals(400, unfinished)
        // Sixteen is settled within the first turn; two is not a square, so eight is not either.
        assertEquals(1, Ed25519Curve.jacobi(limbs(BigInteger.valueOf(16)), turns = 1))
        assertEquals(-1, Ed25519Curve.jacobi(limbs(BigInteger.valueOf(8)), turns = 1))
    }

    private val marker = "ProgramDerivedAddress".toByteArray()

    private fun referenceCreate(seeds: List<ByteArray>, program: Pubkey): ByteArray? {
        val sha = MessageDigest.getInstance("SHA-256")
        for (seed in seeds) sha.update(seed)
        sha.update(program.bytes)
        val hash = sha.digest(marker)
        return if (referenceOnCurve(hash)) null else hash
    }

    @Test
    fun `derived addresses and bumps equal an independent derivation`() {
        val random = Random(79)
        val bumps = HashSet<Int>()
        repeat(600) { round ->
            val program = Pubkey(ByteArray(32).also(random::nextBytes))
            val seeds = List(random.nextInt(if (round % 40 == 0) 16 else 5)) { ByteArray(random.nextInt(33)).also(random::nextBytes) }
            var expected: Pda.Result? = null
            for (bump in 255 downTo 1) {
                val hash = referenceCreate(seeds + byteArrayOf(bump.toByte()), program) ?: continue
                expected = Pda.Result(Pubkey(hash), bump)
                break
            }
            val found = Pda.findProgramAddress(seeds, program)
            assertEquals(expected, found)
            bumps += found.bump
            assertEquals(found.address, Pda.createProgramAddress(seeds + byteArrayOf(found.bump.toByte()), program))
            assertFalse(Ed25519Curve.isOnCurve(found.address.bytes))
            // The bump above the one found, when there is one, lands on the curve.
            if (found.bump < 255) {
                assertEquals(null, Pda.createProgramAddress(seeds + byteArrayOf((found.bump + 1).toByte()), program))
            }
            // The buffer is the caller's seeds in order: a changed seed changes the address.
            if (seeds.isNotEmpty() && seeds[0].isNotEmpty()) {
                val changed = seeds.toMutableList()
                changed[0] = seeds[0].copyOf().also { it[0] = (it[0] + 1).toByte() }
                assertFalse(Pda.findProgramAddress(changed, program) == found)
            }
        }
        assertTrue(bumps.size > 3, "several bumps were exercised: $bumps")
    }

    @Test
    fun `seed limits are those of the runtime`() {
        val program = Pubkey(ByteArray(32) { 7 })
        val fifteen = List(15) { byteArrayOf(it.toByte()) }
        assertEquals(Pda.findProgramAddress(fifteen, program).address,
            Pda.createProgramAddress(fifteen + byteArrayOf(Pda.findProgramAddress(fifteen, program).bump.toByte()), program))
        val sixteen = fifteen + byteArrayOf(1)
        assertEquals("Too many seeds: 17 > 16", assertThrows(IllegalArgumentException::class.java) { Pda.findProgramAddress(sixteen, program) }.message)
        assertEquals("Too many seeds: 17 > 16", assertThrows(IllegalArgumentException::class.java) { Pda.findProgramAddress(sixteen + byteArrayOf(2), program) }.message)
        assertThrows(IllegalArgumentException::class.java) { Pda.createProgramAddress(sixteen + byteArrayOf(2), program) }
        assertThrows(IllegalArgumentException::class.java) { Pda.findProgramAddress(listOf(ByteArray(33)), program) }
        assertThrows(IllegalArgumentException::class.java) { Pda.createProgramAddress(listOf(ByteArray(33)), program) }
        Pda.findProgramAddress(listOf(ByteArray(32)), program)
        Pda.findProgramAddress(emptyList(), program)
    }
}

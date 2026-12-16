package com.selenus.artemis.runtime

/**
 * The curve test behind program-derived addresses, in plain Kotlin.
 *
 * Thirty-two bytes are a point's encoding when x^2 = (y^2 - 1) / (d y^2 + 1)
 * has a root, which is exactly when the numerator times the denominator is a
 * square modulo p = 2^255 - 19. That is read from the Jacobi symbol instead of
 * a 255-bit modular power: the pair (p, value) is walked down by halving and
 * adding, the way a binary greatest-common-divisor runs, while the symbol's
 * sign is carried along. Twenty-six steps at a time are worked out on the low
 * bits alone and then applied to the whole numbers as one 2 by 2 matrix of
 * non-negative entries. These are the division steps of Bernstein and Yang in
 * the non-negative form libsecp256k1 uses for the same symbol.
 *
 * The rule is the validator's: y is taken modulo p, and the sign bit is not
 * checked against x = 0. The time taken depends on the bytes, which are
 * public: a hash, or an address.
 */
internal object Ed25519Curve {
    private const val BITS = 26
    private const val MASK = (1L shl BITS) - 1
    private const val TOP_MASK = (1L shl 21) - 1
    private const val TURNS = 96

    /** d = -121665 / 121666, little-endian. */
    private val D: LongArray = load(
        byteArrayOf(
            0xa3.toByte(), 0x78, 0x59, 0x13, 0xca.toByte(), 0x4d, 0xeb.toByte(), 0x75,
            0xab.toByte(), 0xd8.toByte(), 0x41, 0x41, 0x4d, 0x0a, 0x70, 0x00,
            0x98.toByte(), 0xe8.toByte(), 0x79, 0x77, 0x79, 0x40, 0xc7.toByte(), 0x8c.toByte(),
            0x73, 0xfe.toByte(), 0x6f, 0x2b, 0xee.toByte(), 0x6c, 0x03, 0x52
        )
    )

    /** For odd f, the w with f * w = -1 modulo 256, indexed by f / 2. */
    private val NEGATED_INVERSE = IntArray(128) { index ->
        val f = 2 * index + 1
        var x = f
        x = (x * (2 - f * x)) and 255
        x = (x * (2 - f * x)) and 255
        (-x) and 255
    }

    /** Whether the 32 bytes encode a point of the curve. Any other length is not a point. */
    fun isOnCurve(encoded: ByteArray): Boolean {
        if (encoded.size != 32) return false
        val value = valueOf(encoded)
        if (isZero(value)) return true
        return when (jacobi(value)) {
            1 -> true
            -1 -> false
            else -> isSquareByPower(value)
        }
    }

    /** Ten limbs of 26 bits from 32 little-endian bytes; the top bit of the last byte is left out. */
    private fun load(bytes: ByteArray): LongArray {
        val out = LongArray(10)
        for (i in 0 until 10) {
            val bit = BITS * i
            val from = bit ushr 3
            var word = 0L
            for (k in 0 until 4) {
                if (from + k < 32) word = word or ((bytes[from + k].toLong() and 0xff) shl (8 * k))
            }
            out[i] = (word ushr (bit and 7)) and MASK
        }
        out[9] = out[9] and TOP_MASK
        return out
    }

    private fun square(a: LongArray): LongArray = multiply(a, a)

    /**
     * The product modulo p, below 2^256: nine limbs under 2^26 and a last one
     * under 2^22. The inputs are below 2^258, in limbs of up to 27 bits.
     */
    private fun multiply(a: LongArray, b: LongArray): LongArray {
        val wide = LongArray(20)
        for (i in 0 until 10) {
            val ai = a[i]
            for (j in 0 until 10) wide[i + j] += ai * b[j]
        }
        var carry = 0L
        for (i in 0 until 20) {
            val x = wide[i] + carry
            wide[i] = x and MASK
            carry = x ushr BITS
        }
        // 2^260 is 608 modulo p: the upper ten limbs come down onto the lower ten.
        val out = LongArray(10)
        carry = 0L
        for (i in 0 until 10) {
            val x = wide[i] + 608 * wide[i + 10] + carry
            out[i] = x and MASK
            carry = x ushr BITS
        }
        // What is left at 2^260 and above is 608 each; bits 255 to 259 are 19 each.
        var extra = 608 * carry + 19 * (out[9] ushr 21)
        out[9] = out[9] and TOP_MASK
        var i = 0
        while (extra != 0L && i < 9) {
            val x = out[i] + extra
            out[i] = x and MASK
            extra = x ushr BITS
            i++
        }
        out[9] += extra
        return out
    }

    /** The one representative below p of a value below 2^256. */
    private fun canonical(a: LongArray): LongArray {
        val out = a.copyOf()
        repeat(2) {
            var extra = 19 * (out[9] ushr 21)
            out[9] = out[9] and TOP_MASK
            for (i in 0 until 9) {
                val x = out[i] + extra
                out[i] = x and MASK
                extra = x ushr BITS
            }
            out[9] += extra
        }
        // Adding 19 reaches 2^255 exactly when the value is at least p.
        var carry = 19L
        for (i in 0 until 9) carry = (out[i] + carry) ushr BITS
        if ((out[9] + carry) ushr 21 != 0L) {
            var extra = 19L
            for (i in 0 until 9) {
                val x = out[i] + extra
                out[i] = x and MASK
                extra = x ushr BITS
            }
            out[9] = (out[9] + extra) and TOP_MASK
        }
        return out
    }

    private fun isZero(a: LongArray): Boolean {
        var any = 0L
        for (limb in a) any = any or limb
        return any == 0L
    }

    /**
     * The Jacobi symbol of a non-zero value below p over p: 1 for a square,
     * -1 for a non-square, and 0 if the walk did not finish in the turns
     * allowed, which no value has been found to need.
     */
    internal fun jacobi(value: LongArray, turns: Int = TURNS): Int {
        val f = LongArray(10)
        val g = LongArray(10)
        for (i in 0 until 10) {
            f[i] = MASK
            g[i] = value[i]
        }
        f[0] = MASK - 18
        f[9] = TOP_MASK
        var eta = -1
        var sign = 0
        var length = 10
        for (turn in 0 until turns) {
            var fLow = (f[0] or (f[1] shl BITS)).toInt()
            var gLow = (g[0] or (g[1] shl BITS)).toInt()
            var u = 1
            var v = 0
            var q = 0
            var r = 1
            var left = BITS
            while (true) {
                // Halve the value while it is even: each halving doubles the other row.
                val zeros = (gLow or (-1 shl left)).countTrailingZeroBits()
                gLow = gLow ushr zeros
                u = u shl zeros
                v = v shl zeros
                eta -= zeros
                left -= zeros
                sign = sign xor (zeros and ((fLow ushr 1) xor (fLow ushr 2)))
                if (left == 0) break
                if (eta < 0) {
                    eta = -eta
                    sign = sign xor ((fLow and gLow) ushr 1)
                    var t = fLow; fLow = gLow; gLow = t
                    t = u; u = q; q = t
                    t = v; v = r; r = t
                }
                // Add the multiple of f that clears as many low bits of g as the steps left allow.
                val limit = if (eta + 1 > left) left else eta + 1
                val w = (gLow * NEGATED_INVERSE[(fLow ushr 1) and 127]) and (-1 ushr (32 - limit)) and 255
                gLow += fLow * w
                q += u * w
                r += v * w
            }
            val ul = u.toLong()
            val vl = v.toLong()
            val ql = q.toLong()
            val rl = r.toLong()
            var carryF = (ul * f[0] + vl * g[0]) ushr BITS
            var carryG = (ql * f[0] + rl * g[0]) ushr BITS
            for (i in 1 until length) {
                val x = ul * f[i] + vl * g[i] + carryF
                val y = ql * f[i] + rl * g[i] + carryG
                f[i - 1] = x and MASK
                g[i - 1] = y and MASK
                carryF = x ushr BITS
                carryG = y ushr BITS
            }
            f[length - 1] = carryF
            g[length - 1] = carryG
            if (carryF == 0L && carryG == 0L && length > 1) length--
            if (f[0] == 1L) {
                var rest = 0L
                for (i in 1 until length) rest = rest or f[i]
                if (rest == 0L) return 1 - 2 * (sign and 1)
            }
        }
        return 0
    }

    /** Euler's criterion, value^((p - 1) / 2) = 1, for a walk that did not finish. */
    internal fun isSquareByPower(value: LongArray): Boolean {
        // (p - 1) / 2 = 2^254 - 10: every bit from 253 down is set except bits 3 and 0.
        var result = LongArray(10)
        result[0] = 1
        for (bit in 253 downTo 0) {
            result = square(result)
            if (bit != 3 && bit != 0) result = multiply(result, value)
        }
        val reduced = canonical(result)
        if (reduced[0] != 1L) return false
        for (i in 1 until 10) if (reduced[i] != 0L) return false
        return true
    }

    /** The value (y^2 - 1)(d y^2 + 1) below p for these bytes: what the curve test asks about. */
    internal fun valueOf(encoded: ByteArray): LongArray {
        val y2 = square(load(encoded))
        // y^2 - 1, kept non-negative by adding p first, and d y^2 + 1.
        val u = LongArray(10) { y2[it] + MASK }
        u[0] -= 19
        u[9] = y2[9] + TOP_MASK
        val v = multiply(D, y2)
        v[0] += 1
        return canonical(multiply(u, v))
    }
}

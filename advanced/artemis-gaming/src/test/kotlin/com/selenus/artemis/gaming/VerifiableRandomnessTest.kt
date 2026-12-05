package com.selenus.artemis.gaming

import com.selenus.artemis.runtime.Keypair
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

class VerifiableRandomnessTest {

    private fun hex(value: String): ByteArray =
        ByteArray(value.length / 2) { value.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

    private fun seed(n: Int): ByteArray = ByteArray(32) { n.toByte() }

    private fun ByteArray.flipped(index: Int): ByteArray =
        copyOf().also { it[index] = (it[index].toInt() xor 0x01).toByte() }

    @Test
    fun `vrfGenerate reproduces RFC 9381 example 16`() {
        // RFC 9381 Appendix B.3, Example 16 (ECVRF-EDWARDS25519-SHA512-TAI, empty alpha).
        val output = VerifiableRandomness.vrfGenerate(
            hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"),
            ByteArray(0)
        )
        assertEquals("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", output.publicKey.bytes.toHex())
        assertEquals(
            "8657106690b5526245a92b003bb079ccd1a92130477671f6fc01ad16f26f723f" +
                "26f8a57ccaed74ee1b190bed1f479d9727d2d0f9b005a6e456a35d4fb0daab12" +
                "68a1b0db10836d9826a528ca76567805",
            output.proof.toHex()
        )
        assertEquals(
            "90cf1df3b703cce59e2a35b925d411164068269d7b2d29f3301c03dd757876ff" +
                "66b71dda49d2de59d03450451af026798e8f81cd2e333de5cdf4f3e140fdd8ae",
            output.output.toHex()
        )
        assertTrue(VerifiableRandomness.vrfVerify(output))
    }

    @Test
    fun `vrfVerify accepts a genuine output for the expected key and input`() {
        val key = Keypair.fromSeed(seed(5))
        val input = "round-1".toByteArray()
        val output = VerifiableRandomness.vrfGenerate(seed(5), input)
        assertEquals(key.publicKey, output.publicKey)
        assertTrue(VerifiableRandomness.vrfVerify(output))
        assertTrue(VerifiableRandomness.vrfVerify(key.publicKey.bytes, input, output))
    }

    @Test
    fun `vrfVerify rejects tampered output, proof, input and key`() {
        val input = "round-1".toByteArray()
        val output = VerifiableRandomness.vrfGenerate(seed(5), input)
        val other = Keypair.fromSeed(seed(6)).publicKey

        assertFalse(VerifiableRandomness.vrfVerify(output.copy(output = output.output.flipped(10))))
        for (i in listOf(0, 31, 32, 47, 48, 79)) {
            assertFalse(VerifiableRandomness.vrfVerify(output.copy(proof = output.proof.flipped(i))), "proof byte $i")
        }
        assertFalse(VerifiableRandomness.vrfVerify(output.copy(input = "round-2".toByteArray())))
        assertFalse(VerifiableRandomness.vrfVerify(output.copy(publicKey = other)))
        assertFalse(VerifiableRandomness.vrfVerify(other.bytes, input, output))
        assertFalse(VerifiableRandomness.vrfVerify(output.publicKey.bytes, "round-2".toByteArray(), output))
        assertFalse(VerifiableRandomness.vrfVerify(output.copy(proof = ByteArray(64))))
    }

    @Test
    fun `vrf output is deterministic per key and input`() {
        val a = VerifiableRandomness.vrfGenerate(seed(5), "round-1".toByteArray())
        val b = VerifiableRandomness.vrfGenerate(seed(5), "round-1".toByteArray())
        val c = VerifiableRandomness.vrfGenerate(seed(6), "round-1".toByteArray())
        val d = VerifiableRandomness.vrfGenerate(seed(5), "round-2".toByteArray())
        assertEquals(a, b)
        assertNotEquals(a.output.toHex(), c.output.toHex())
        assertNotEquals(a.output.toHex(), d.output.toHex())
    }

    @Test
    fun `vrfGenerate refuses a public key that does not belong to the private key`() {
        val wrong = Keypair.fromSeed(seed(6)).publicKey
        assertFailsWith<IllegalArgumentException> {
            VerifiableRandomness.vrfGenerate(seed(5), wrong, "x".toByteArray())
        }
        val right = Keypair.fromSeed(seed(5)).publicKey
        val session = VerifiableRandomness.generateForSession("session-9", seed(5), right)
        assertTrue(VerifiableRandomness.vrfVerify(right.bytes, "session-9".toByteArray(), session))
    }

    @Test
    fun `serialized output has the documented layout`() {
        val input = "abc".toByteArray()
        val output = VerifiableRandomness.vrfGenerate(seed(5), input)
        val bytes = output.serialize()
        assertEquals(64 + 80 + 32 + 4 + input.size, bytes.size)
        assertEquals(output.output.toHex(), bytes.copyOfRange(0, 64).toHex())
        assertEquals(output.proof.toHex(), bytes.copyOfRange(64, 144).toHex())
    }

    @Test
    fun `random beacon draws from the whole range`() {
        val reveals = (0 until 3).map {
            val (commitment, secret) = VerifiableRandomness.commit()
            VerifiableRandomness.reveal(commitment, secret)
        }
        val beacon = VerifiableRandomness.createBeacon(reveals)
        val draws = beacon.nextInts(300, 6)
        assertTrue(draws.all { it in 0 until 6 })
        assertTrue(draws.toSet().size > 2, "draws only hit ${draws.toSet()}")
        assertTrue(beacon.nextInt(6) in 0 until 6)
    }
}

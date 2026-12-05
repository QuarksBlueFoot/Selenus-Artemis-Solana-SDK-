package com.selenus.artemis.privacy

import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.math.BigInteger

class RingSignatureTest {

    private val message = "vote: yes".toByteArray()
    private val tag = "poll-17".toByteArray()

    private fun pubkey(n: Int): Pubkey = Keypair.fromSeed(testSeed(n)).publicKey

    private fun ringOf(vararg seeds: Int): RingSignature.Ring =
        RingSignature.Ring(seeds.map { pubkey(it) }, tag)

    @Test
    fun `sign and verify for rings of size 1, 2 and 5`() {
        val cases = listOf(
            intArrayOf(1) to 0,
            intArrayOf(1, 2) to 1,
            intArrayOf(1, 2, 3, 4, 5) to 3
        )
        for ((seeds, signerIndex) in cases) {
            val ring = ringOf(*seeds)
            val signature = RingSignature.sign(message, ring, testSeed(seeds[signerIndex]), signerIndex)
            assertTrue(RingSignature.verify(signature), "ring size ${seeds.size}")
            assertEquals(seeds.size, signature.responses.size)
        }
    }

    @Test
    fun `every ring position can sign`() {
        val ring = ringOf(1, 2, 3, 4, 5)
        for (index in 0 until 5) {
            val signature = RingSignature.sign(message, ring, testSeed(index + 1), index)
            assertTrue(RingSignature.verify(signature), "index $index")
        }
    }

    @Test
    fun `signer index is found from the key`() {
        val ring = ringOf(1, 2, 3)
        val signature = RingSignature.sign(message, ring, testSeed(3))
        assertTrue(RingSignature.verify(signature))
    }

    @Test
    fun `non member is refused`() {
        val ring = ringOf(1, 2, 3)
        assertThrows(IllegalArgumentException::class.java) {
            RingSignature.sign(message, ring, testSeed(9), 0)
        }
        assertThrows(IllegalArgumentException::class.java) {
            RingSignature.sign(message, ring, testSeed(9))
        }
    }

    @Test
    fun `member at the wrong index is refused`() {
        val ring = ringOf(1, 2, 3)
        assertThrows(IllegalArgumentException::class.java) {
            RingSignature.sign(message, ring, testSeed(1), 2)
        }
    }

    @Test
    fun `tampered message is rejected`() {
        val signature = RingSignature.sign(message, ringOf(1, 2, 3), testSeed(2), 1)
        assertFalse(RingSignature.verify(signature.copy(message = "vote: no".toByteArray())))
    }

    @Test
    fun `tampered ring is rejected`() {
        val ring = ringOf(1, 2, 3)
        val signature = RingSignature.sign(message, ring, testSeed(2), 1)
        val swappedMember = RingSignature.Ring(listOf(pubkey(1), pubkey(2), pubkey(7)), tag)
        val reordered = RingSignature.Ring(listOf(pubkey(2), pubkey(1), pubkey(3)), tag)
        val otherTag = RingSignature.Ring(ring.members, "poll-18".toByteArray())
        assertFalse(RingSignature.verify(signature.copy(ring = swappedMember)))
        assertFalse(RingSignature.verify(signature.copy(ring = reordered)))
        assertFalse(RingSignature.verify(signature.copy(ring = otherTag)))
    }

    @Test
    fun `tampered signature is rejected`() {
        val ring = ringOf(1, 2, 3)
        val signature = RingSignature.sign(message, ring, testSeed(2), 1)

        val bumpedChallenge = Edwards25519.toLittleEndian(
            Edwards25519.fromLittleEndian(signature.challenge).add(BigInteger.ONE).mod(Edwards25519.L)
        )
        assertFalse(RingSignature.verify(signature.copy(challenge = bumpedChallenge)))

        for (i in signature.responses.indices) {
            val responses = signature.responses.toMutableList()
            responses[i] = Edwards25519.toLittleEndian(
                Edwards25519.fromLittleEndian(responses[i]).add(BigInteger.ONE).mod(Edwards25519.L)
            )
            assertFalse(RingSignature.verify(signature.copy(responses = responses)), "response $i")
        }

        val swapped = listOf(signature.responses[1], signature.responses[0], signature.responses[2])
        assertFalse(RingSignature.verify(signature.copy(responses = swapped)))

        val otherImage = RingSignature.keyImage(testSeed(1))
        assertFalse(RingSignature.verify(signature.copy(keyImage = otherImage)))

        val nonCanonical = Edwards25519.toLittleEndian(
            Edwards25519.fromLittleEndian(signature.responses[0]).add(Edwards25519.L)
        )
        val responses = signature.responses.toMutableList().also { it[0] = nonCanonical }
        assertFalse(RingSignature.verify(signature.copy(responses = responses)))
    }

    @Test
    fun `key image with a small order component is rejected`() {
        val signature = RingSignature.sign(message, ringOf(1, 2), testSeed(1), 0)
        val image = Edwards25519.decode(signature.keyImage)!!
        val torsion = Edwards25519.decode(ByteArray(32))!!
        val malleated = (image + torsion).encode()
        assertFalse(RingSignature.verify(signature.copy(keyImage = malleated)))
    }

    @Test
    fun `same signer produces the same key image across messages and rings`() {
        val first = RingSignature.signLinkable(message, ringOf(1, 2, 3), testSeed(2), 1, tag)
        val second = RingSignature.signLinkable(
            "another message".toByteArray(),
            RingSignature.Ring(listOf(pubkey(5), pubkey(2)), "other ring".toByteArray()),
            testSeed(2),
            1,
            tag
        )
        assertTrue(RingSignature.verify(first.signature))
        assertTrue(RingSignature.verify(second.signature))
        assertArrayEquals(first.linkTag, second.linkTag)
        assertTrue(RingSignature.areLinked(first, second))
        assertArrayEquals(RingSignature.keyImage(testSeed(2), tag), first.linkTag)
    }

    @Test
    fun `different signers produce different key images`() {
        val ring = ringOf(1, 2, 3)
        val a = RingSignature.signLinkable(message, ring, testSeed(1), 0, tag)
        val b = RingSignature.signLinkable(message, ring, testSeed(3), 2, tag)
        assertTrue(RingSignature.verify(a.signature))
        assertTrue(RingSignature.verify(b.signature))
        assertFalse(a.linkTag.contentEquals(b.linkTag))
        assertFalse(RingSignature.areLinked(a, b))
    }

    @Test
    fun `key images are scoped to the link domain`() {
        val ring = ringOf(1, 2, 3)
        val a = RingSignature.signLinkable(message, ring, testSeed(1), 0, "epoch-1".toByteArray())
        val b = RingSignature.signLinkable(message, ring, testSeed(1), 0, "epoch-2".toByteArray())
        val plain = RingSignature.sign(message, ring, testSeed(1), 0)
        assertTrue(RingSignature.verify(a.signature))
        assertTrue(RingSignature.verify(b.signature))
        assertFalse(a.linkTag.contentEquals(b.linkTag))
        assertFalse(RingSignature.areLinked(a, b))
        assertArrayEquals(RingSignature.keyImage(testSeed(1)), plain.keyImage)
        assertFalse(RingSignature.verify(a.signature.copy(linkScope = "epoch-2".toByteArray())))
    }

    @Test
    fun `spent key images are detected`() {
        val ring = ringOf(1, 2, 3)
        val spent = setOf(RingSignature.sign(message, ring, testSeed(1), 0).keyImage)
        val again = RingSignature.sign("second".toByteArray(), ring, testSeed(1), 0)
        val other = RingSignature.sign(message, ring, testSeed(2), 1)
        assertFalse(RingSignature.checkKeyImage(again.keyImage, spent))
        assertTrue(RingSignature.checkKeyImage(other.keyImage, spent))
    }

    @Test
    fun `ring rules`() {
        assertThrows(IllegalArgumentException::class.java) { RingSignature.Ring(emptyList(), tag) }
        assertThrows(IllegalArgumentException::class.java) {
            RingSignature.Ring(listOf(pubkey(1), pubkey(1)), tag)
        }
        val built = listOf(pubkey(1)).toRing("t".toByteArray())
        assertEquals(1, built.members.size)
        assertTrue(RingSignature.verify(RingSignature.sign(message, built, testSeed(1), 0)))
    }

    @Test
    fun `serialized size matches the layout`() {
        val ring = ringOf(1, 2, 3)
        val signature = RingSignature.sign(message, ring, testSeed(1), 0)
        val expected = 4 + ring.serialize().size + 32 + 32 + 4 + 3 * 32 + 4 + 0 + 4 + message.size
        assertEquals(expected, signature.serialize().size)
    }
}

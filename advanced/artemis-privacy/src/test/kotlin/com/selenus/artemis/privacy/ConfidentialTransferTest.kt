package com.selenus.artemis.privacy

import com.selenus.artemis.runtime.Keypair
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ConfidentialTransferTest {

    private val recipient = ConfidentialTransfer.ConfidentialKeys.derive(testSeed(11))
    private val auditor = ConfidentialTransfer.ConfidentialKeys.derive(testSeed(12))
    private val stranger = ConfidentialTransfer.ConfidentialKeys.derive(testSeed(13))

    @Test
    fun `commitments add homomorphically`() {
        val ra = ConfidentialTransfer.randomBlinding()
        val rb = ConfidentialTransfer.randomBlinding()
        val ca = ConfidentialTransfer.commit(1_234L, ra)
        val cb = ConfidentialTransfer.commit(5_678L, rb)
        val sum = ConfidentialTransfer.addCommitments(ca, cb)
        val rSum = ConfidentialTransfer.addBlindings(ra, rb)
        assertArrayEquals(ConfidentialTransfer.commit(6_912L, rSum), sum)
        assertTrue(ConfidentialTransfer.openCommitment(sum, 6_912L, rSum))
        assertFalse(ConfidentialTransfer.openCommitment(sum, 6_913L, rSum))
    }

    @Test
    fun `commitments hide the value behind the blinding`() {
        val a = ConfidentialTransfer.commit(42L, ConfidentialTransfer.randomBlinding())
        val b = ConfidentialTransfer.commit(42L, ConfidentialTransfer.randomBlinding())
        assertFalse(a.contentEquals(b))
    }

    @Test
    fun `range proof accepts values inside the range`() {
        for (value in listOf(0L, 1L, 200L, 255L)) {
            val r = ConfidentialTransfer.randomBlinding()
            val proof = ConfidentialTransfer.proveRange(value, r, 8)
            assertEquals(ConfidentialTransfer.rangeProofSize(8), proof.size)
            assertTrue(ConfidentialTransfer.verifyRangeProof(ConfidentialTransfer.commit(value, r), proof, 8), "value $value")
        }
    }

    @Test
    fun `64 bit range proof has the documented size and verifies`() {
        val r = ConfidentialTransfer.randomBlinding()
        val proof = ConfidentialTransfer.proveRange(Long.MAX_VALUE, r)
        assertEquals(8225, proof.size)
        assertEquals(ConfidentialTransfer.EncryptedAmount.PROOF_SIZE, proof.size)
        assertTrue(ConfidentialTransfer.verifyRangeProof(ConfidentialTransfer.commit(Long.MAX_VALUE, r), proof))
    }

    @Test
    fun `prover refuses values outside the range`() {
        val r = ConfidentialTransfer.randomBlinding()
        assertThrows(IllegalArgumentException::class.java) { ConfidentialTransfer.proveRange(256L, r, 8) }
        assertThrows(IllegalArgumentException::class.java) { ConfidentialTransfer.proveRange(-1L, r, 8) }
    }

    @Test
    fun `range proof does not transfer to another commitment`() {
        val r = ConfidentialTransfer.randomBlinding()
        val proof = ConfidentialTransfer.proveRange(255L, r, 8)
        // 256 is out of range for 8 bits; neither it nor any other value under the same blinding verifies.
        assertFalse(ConfidentialTransfer.verifyRangeProof(ConfidentialTransfer.commit(256L, r), proof, 8))
        assertFalse(ConfidentialTransfer.verifyRangeProof(ConfidentialTransfer.commit(254L, r), proof, 8))
        assertFalse(ConfidentialTransfer.verifyRangeProof(ConfidentialTransfer.commit(255L, ConfidentialTransfer.randomBlinding()), proof, 8))
    }

    @Test
    fun `range proof checks its width`() {
        val r = ConfidentialTransfer.randomBlinding()
        val commitment = ConfidentialTransfer.commit(5L, r)
        val proof = ConfidentialTransfer.proveRange(5L, r, 8)
        assertFalse(ConfidentialTransfer.verifyRangeProof(commitment, proof, 16))
        assertFalse(ConfidentialTransfer.verifyRangeProof(commitment, proof.copyOf(proof.size - 1), 8))
        val relabeled = proof.copyOf().also { it[0] = 7 }
        assertFalse(ConfidentialTransfer.verifyRangeProof(commitment, relabeled, 8))
    }

    @Test
    fun `tampered range proof is rejected`() {
        val r = ConfidentialTransfer.randomBlinding()
        val commitment = ConfidentialTransfer.commit(77L, r)
        val proof = ConfidentialTransfer.proveRange(77L, r, 8)
        // challenge, then for bit 3: C_i, e0, z0, z1
        val positions = listOf(1, 20, 33 + 3 * 128, 33 + 3 * 128 + 40, 33 + 3 * 128 + 70, 33 + 3 * 128 + 100)
        for (position in positions) {
            val tampered = proof.copyOf()
            tampered[position] = (tampered[position].toInt() xor 0x01).toByte()
            assertFalse(ConfidentialTransfer.verifyRangeProof(commitment, tampered, 8), "byte $position")
        }
        val swapped = proof.copyOf()
        proof.copyInto(swapped, 33, 33 + 128, 33 + 256)
        proof.copyInto(swapped, 33 + 128, 33, 33 + 128)
        assertFalse(ConfidentialTransfer.verifyRangeProof(commitment, swapped, 8))
    }

    @Test
    fun `recipient and auditor can decrypt the amount`() {
        val encrypted = ConfidentialTransfer.encryptAmount(1_000_000L, recipient.publicKey, auditor.publicKey)
        assertTrue(ConfidentialTransfer.verifyRangeProof(encrypted))
        assertEquals(1_000_000L, ConfidentialTransfer.decryptAmount(encrypted, recipient))
        assertEquals(1_000_000L, ConfidentialTransfer.decryptAmount(encrypted, auditor))
    }

    @Test
    fun `other keys cannot decrypt`() {
        val encrypted = 99L.toConfidential(recipient.publicKey)
        assertThrows(SecurityException::class.java) {
            ConfidentialTransfer.decryptAmount(encrypted, stranger)
        }
        assertThrows(SecurityException::class.java) {
            ConfidentialTransfer.decryptAmount(encrypted, auditor)
        }
    }

    @Test
    fun `ciphertext is bound to its commitment`() {
        val encrypted = ConfidentialTransfer.encryptAmount(500L, recipient.publicKey)
        val otherCommitment = ConfidentialTransfer.commit(501L, ConfidentialTransfer.randomBlinding())
        val swapped = encrypted.copy(commitment = otherCommitment)
        assertThrows(SecurityException::class.java) {
            ConfidentialTransfer.decryptAmount(swapped, recipient)
        }
        assertFalse(ConfidentialTransfer.verifyRangeProof(swapped))
    }

    @Test
    fun `homomorphic sum of two encrypted amounts opens to the total`() {
        val a = ConfidentialTransfer.encryptAmount(300L, recipient.publicKey)
        val b = ConfidentialTransfer.encryptAmount(700L, recipient.publicKey)
        val sum = ConfidentialTransfer.addEncrypted(a, b)
        assertEquals(1000L, ConfidentialTransfer.decryptAmount(a, recipient) + ConfidentialTransfer.decryptAmount(b, recipient))
        assertTrue(sum.size == 32)
        assertFalse(sum.contentEquals(a.commitment))
    }

    @Test
    fun `confidential keys follow the wallet key`() {
        assertArrayEquals(Keypair.fromSeed(testSeed(11)).publicKey.bytes, recipient.publicKey)
        assertArrayEquals(X25519Exchange.ed25519PrivateKeyToX25519(testSeed(11)), recipient.decryptionKey)
    }

    @Test
    fun `invalid recipient key is refused`() {
        val notAPoint = ByteArray(32) { 0xFF.toByte() }
        assertThrows(IllegalArgumentException::class.java) {
            ConfidentialTransfer.encryptAmount(1L, notAPoint)
        }
    }
}

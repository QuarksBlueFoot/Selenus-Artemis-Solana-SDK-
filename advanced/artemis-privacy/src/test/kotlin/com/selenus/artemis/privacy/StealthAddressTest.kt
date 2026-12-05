package com.selenus.artemis.privacy

import com.selenus.artemis.runtime.Keypair
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class StealthAddressTest {

    private fun keysFor(scan: Int, spend: Int): StealthAddress.StealthKeys {
        val scanPriv = testSeed(scan)
        val scanPub = X25519PrivateKeyParameters(scanPriv, 0).generatePublicKey().encoded
        val spendPriv = testSeed(spend)
        val spendPub = Keypair.fromSeed(spendPriv).publicKey.bytes
        return StealthAddress.StealthKeys(scanPriv, scanPub, spendPriv, spendPub)
    }

    /** Standard RFC 8032 verification through BouncyCastle, independent of this module's arithmetic. */
    private fun ed25519Verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
        val verifier = Ed25519Signer()
        verifier.init(false, Ed25519PublicKeyParameters(publicKey, 0))
        verifier.update(message, 0, message.size)
        return verifier.verifySignature(signature)
    }

    @Test
    fun `payment to a derived address is spendable by the receiver`() {
        val receiver = keysFor(21, 22)
        val payment = StealthAddress.deriveStealthAddress(receiver.metaAddress)

        assertTrue(StealthAddress.checkStealthAddress(receiver, payment.ephemeralPubkey, payment.address))
        val signer = StealthAddress.deriveStealthPrivateKey(receiver, payment.ephemeralPubkey)
        assertEquals(payment.address, signer.publicKey)

        val message = "transfer 1 SOL from the stealth address".toByteArray()
        val signature = signer.sign(message)
        assertEquals(64, signature.size)
        assertTrue(ed25519Verify(payment.address.bytes, message, signature))
        assertTrue(payment.address.verify(signature, message))
        assertFalse(ed25519Verify(payment.address.bytes, "other".toByteArray(), signature))
    }

    @Test
    fun `stealth address is not the spend key and changes per payment`() {
        val receiver = keysFor(21, 22)
        val first = StealthAddress.deriveStealthAddress(receiver.metaAddress)
        val second = StealthAddress.deriveStealthAddress(receiver.metaAddress)
        assertFalse(first.address.bytes.contentEquals(receiver.spendPubkey))
        assertNotEquals(first.address, second.address)
        assertEquals(
            StealthAddress.computeViewTag(receiver, first.ephemeralPubkey),
            first.viewTag
        )
    }

    @Test
    fun `another receiver can neither detect nor spend the payment`() {
        val receiver = keysFor(21, 22)
        val other = keysFor(23, 24)
        val payment = StealthAddress.deriveStealthAddress(receiver.metaAddress)
        assertFalse(StealthAddress.checkStealthAddress(other, payment.ephemeralPubkey, payment.address))
        val wrongSigner = StealthAddress.deriveStealthPrivateKey(other, payment.ephemeralPubkey)
        assertNotEquals(payment.address, wrongSigner.publicKey)
    }

    @Test
    fun `scan key alone does not give the spend key`() {
        val receiver = keysFor(21, 22)
        val sameScanOtherSpend = keysFor(21, 25)
        val payment = StealthAddress.deriveStealthAddress(receiver.metaAddress)
        val signer = StealthAddress.deriveStealthPrivateKey(sameScanOtherSpend, payment.ephemeralPubkey)
        assertNotEquals(payment.address, signer.publicKey)
    }

    @Test
    fun `invalid spend key is refused`() {
        val receiver = keysFor(21, 22)
        val bad = StealthAddress.StealthMetaAddress(receiver.scanPubkey, ByteArray(32) { 0xFF.toByte() })
        assertThrows(IllegalArgumentException::class.java) { StealthAddress.deriveStealthAddress(bad) }
    }

    @Test
    fun `expanded key signer from a seed signs exactly like Ed25519`() {
        val messages = listOf(ByteArray(0), "abc".toByteArray(), ByteArray(1000) { it.toByte() })
        for (n in 0 until 4) {
            val seed = testSeed(n)
            val keypair = Keypair.fromSeed(seed)
            val signer = ExpandedKeySigner.fromSeed(seed)
            assertEquals(keypair.publicKey, signer.publicKey)
            for (message in messages) {
                assertArrayEquals(keypair.sign(message), signer.sign(message), "seed $n")
            }
        }
    }

    @Test
    fun `RFC 8032 test 1 signature from the expanded key`() {
        // RFC 8032 section 7.1, TEST 1 key. The expected signature comes from BouncyCastle's Ed25519.
        val seed = hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
        val signer = ExpandedKeySigner.fromSeed(seed)
        assertEquals("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", signer.publicKey.bytes.toHex())
        assertArrayEquals(Keypair.fromSeed(seed).sign(ByteArray(0)), signer.sign(ByteArray(0)))
    }

    @Test
    fun `expanded key signer rejects a zero scalar`() {
        assertThrows(IllegalArgumentException::class.java) { ExpandedKeySigner(ByteArray(32), ByteArray(32)) }
        assertThrows(IllegalArgumentException::class.java) {
            ExpandedKeySigner(Edwards25519.toLittleEndian(Edwards25519.L), ByteArray(32))
        }
    }
}

package com.selenus.artemis.privacy

import com.selenus.artemis.runtime.Keypair
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

/**
 * ECVRF-EDWARDS25519-SHA512-TAI against RFC 9381 Appendix B.3 (Examples 16, 17 and 18).
 */
class EcvrfTest {

    private class Vector(
        val name: String,
        val sk: String,
        val pk: String,
        val alpha: String,
        val h: String,
        val pi: String,
        val beta: String
    )

    private val vectors = listOf(
        Vector(
            name = "Example 16",
            sk = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
            pk = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
            alpha = "",
            h = "91bbed02a99461df1ad4c6564a5f5d829d0b90cfc7903e7a5797bd658abf3318",
            pi = "8657106690b5526245a92b003bb079ccd1a92130477671f6fc01ad16f26f723f" +
                "26f8a57ccaed74ee1b190bed1f479d9727d2d0f9b005a6e456a35d4fb0daab12" +
                "68a1b0db10836d9826a528ca76567805",
            beta = "90cf1df3b703cce59e2a35b925d411164068269d7b2d29f3301c03dd757876ff" +
                "66b71dda49d2de59d03450451af026798e8f81cd2e333de5cdf4f3e140fdd8ae"
        ),
        Vector(
            name = "Example 17",
            sk = "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
            pk = "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
            alpha = "72",
            h = "5b659fc3d4e9263fd9a4ed1d022d75eaacc20df5e09f9ea937502396598dc551",
            pi = "f3141cd382dc42909d19ec5110469e4feae18300e94f304590abdced48aed593" +
                "3bf0864a62558b3ed7f2fea45c92a465301b3bbf5e3e54ddf2d935be3b67926d" +
                "a3ef39226bbc355bdc9850112c8f4b02",
            beta = "eb4440665d3891d668e7e0fcaf587f1b4bd7fbfe99d0eb2211ccec90496310eb" +
                "5e33821bc613efb94db5e5b54c70a848a0bef4553a41befc57663b56373a5031"
        ),
        Vector(
            name = "Example 18",
            sk = "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
            pk = "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
            alpha = "af82",
            h = "bf4339376f5542811de615e3313d2b36f6f53c0acfebb482159711201192576a",
            pi = "9bc0f79119cc5604bf02d23b4caede71393cedfbb191434dd016d30177ccbf80" +
                "96bb474e53895c362d8628ee9f9ea3c0e52c7a5c691b6c18c9979866568add7a" +
                "2d41b00b05081ed0f58ee5e31b3a970e",
            beta = "645427e5d00c62a23fb703732fa5d892940935942101e456ecca7bb217c61c45" +
                "2118fec1219202a0edcf038bb6373241578be7217ba85a2687f7a0310b2df19f"
        )
    )

    @Test
    fun `public keys match RFC 9381 B3`() {
        for (v in vectors) {
            assertArrayEquals(hex(v.pk), Ecvrf.publicKey(hex(v.sk)), v.name)
        }
    }

    @Test
    fun `encode to curve matches RFC 9381 B3`() {
        for (v in vectors) {
            assertArrayEquals(hex(v.h), Ecvrf.hashToCurve(hex(v.pk), hex(v.alpha)).encode(), v.name)
        }
    }

    @Test
    fun `prove matches RFC 9381 B3 proofs`() {
        for (v in vectors) {
            assertEquals(v.pi, Ecvrf.prove(hex(v.sk), hex(v.alpha)).toHex(), v.name)
        }
    }

    @Test
    fun `proof to hash matches RFC 9381 B3 outputs`() {
        for (v in vectors) {
            assertEquals(v.beta, requireNotNull(Ecvrf.proofToHash(hex(v.pi))).toHex(), v.name)
        }
    }

    @Test
    fun `verify accepts RFC 9381 B3 proofs and returns beta`() {
        for (v in vectors) {
            val beta = Ecvrf.verify(hex(v.pk), hex(v.pi), hex(v.alpha))
            assertNotNull(beta, v.name)
            assertEquals(v.beta, beta!!.toHex(), v.name)
        }
    }

    @Test
    fun `verify rejects every single byte change to the proof`() {
        val v = vectors[0]
        val pi = hex(v.pi)
        for (i in pi.indices) {
            val tampered = pi.copyOf()
            tampered[i] = (tampered[i].toInt() xor 0x01).toByte()
            assertNull(Ecvrf.verify(hex(v.pk), tampered, hex(v.alpha)), "byte $i")
        }
    }

    @Test
    fun `verify rejects a different alpha`() {
        val v = vectors[1]
        assertNull(Ecvrf.verify(hex(v.pk), hex(v.pi), hex("73")))
        assertNull(Ecvrf.verify(hex(v.pk), hex(v.pi), ByteArray(0)))
    }

    @Test
    fun `verify rejects a different public key`() {
        assertNull(Ecvrf.verify(hex(vectors[1].pk), hex(vectors[0].pi), hex(vectors[0].alpha)))
        assertNull(Ecvrf.verify(hex(vectors[0].pk), hex(vectors[2].pi), hex(vectors[2].alpha)))
    }

    @Test
    fun `verify rejects a non canonical s`() {
        val v = vectors[0]
        val pi = hex(v.pi)
        val s = Edwards25519.fromLittleEndian(pi.copyOfRange(48, 80))
        val shifted = Edwards25519.toLittleEndian(s.add(Edwards25519.L))
        assertNull(Ecvrf.verify(hex(v.pk), pi.copyOfRange(0, 48) + shifted, hex(v.alpha)))
    }

    @Test
    fun `verify rejects small order public keys`() {
        val identity = ByteArray(32).also { it[0] = 1 }
        val orderFour = ByteArray(32)
        val v = vectors[0]
        assertNull(Ecvrf.verify(identity, hex(v.pi), hex(v.alpha)))
        assertNull(Ecvrf.verify(orderFour, hex(v.pi), hex(v.alpha)))
    }

    @Test
    fun `verify rejects wrong sizes`() {
        val v = vectors[0]
        assertNull(Ecvrf.verify(hex(v.pk), hex(v.pi).copyOf(79), hex(v.alpha)))
        assertNull(Ecvrf.verify(hex(v.pk).copyOf(31), hex(v.pi), hex(v.alpha)))
        assertNull(Ecvrf.proofToHash(ByteArray(81)))
    }

    @Test
    fun `Solana keypair seeds work as VRF keys`() {
        val seed = testSeed(42)
        val keypair = Keypair.fromSeed(seed)
        assertArrayEquals(keypair.publicKey.bytes, Ecvrf.publicKey(seed))
        val alpha = "round-7".toByteArray()
        val proof = Ecvrf.prove(seed, alpha)
        assertArrayEquals(proof, Ecvrf.prove(seed, alpha))
        assertArrayEquals(Ecvrf.proofToHash(proof), Ecvrf.verify(keypair.publicKey.bytes, proof, alpha))
    }
}

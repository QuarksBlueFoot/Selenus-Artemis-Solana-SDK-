package com.selenus.artemis.privacy

import com.selenus.artemis.runtime.Pubkey
import java.math.BigInteger
import java.security.SecureRandom

/**
 * Linkable ring signatures over edwards25519 with Solana Ed25519 keys.
 *
 * A ring signature proves that one member of a set of public keys (the ring) signed a message
 * without revealing which one. This is bLSAG, Back's linkable spontaneous anonymous group signature
 * as used by Monero: any keys can form a ring without the other members taking part, and
 * every signature carries a key image that is the same each time the same key signs in the same
 * link scope, which is how a verifier detects a second vote or a double spend.
 *
 * Keys: the secret is a 32-byte Ed25519 seed. It is expanded as RFC 8032 does, x = the clamped first
 * half of SHA-512(seed), so x * B is the key's Solana address and existing wallets can sign.
 *
 * For a ring P_0..P_{n-1}, signer index j, link scope S and message m:
 * ```
 * Hp(P)   = hash to the prime-order subgroup of ("artemis:ring:v2:hp", len(S) || S || P)
 * I       = x * Hp(P_j)                                         key image
 * c_{i+1} = Hs(context || s_i*B + c_i*P_i || s_i*Hp(P_i) + c_i*I)
 * ```
 * where context binds the domain, the scope, every ring member, the ring tag, I and m. The signer
 * opens the ring at j with a random nonce and closes it with s_j = alpha - c_j * x mod L. A signature
 * is (I, c_0, s_0..s_{n-1}): 32 * (n + 2) bytes plus the ring and message it covers. [verify] walks
 * the ring from c_0 and accepts only if it returns to c_0.
 *
 * Guarantees and limits:
 * - Anonymity holds within the ring only, and only while the ring's other keys are plausible
 *   signers. A ring of one key is an ordinary (linkable) signature by that key.
 * - Key images are compared exactly. [verify] rejects a key image outside the prime-order
 *   subgroup, so adding a small-order point cannot make one key produce a second image.
 * - Linkability is per scope: the same key gets the same image in every signature with the same
 *   scope, whatever the ring or message, and unrelated images under different scopes.
 * - The arithmetic runs on BigInteger and is not constant time (see [Edwards25519]); signing handles
 *   the secret key that way.
 * - This is not a Solana signature: the runtime cannot check it, so it is verified off chain or by a
 *   program that implements the same equations.
 */
object RingSignature {

    private val random = SecureRandom()
    private const val CHALLENGE_DOMAIN = "artemis:ring:v2:challenge"
    private const val HASH_TO_POINT_DOMAIN = "artemis:ring:v2:hp"

    /** Largest ring [Ring] accepts. Signing and verifying cost grows linearly with the ring. */
    const val MAX_RING_SIZE = 128

    /**
     * A ring of public keys used for anonymous signing.
     *
     * @property members distinct Ed25519 public keys; the signer's key must be one of them
     * @property tag context bound into every signature over this ring (for example a poll id)
     */
    data class Ring(
        val members: List<Pubkey>,
        val tag: ByteArray
    ) {
        init {
            require(members.isNotEmpty()) { "Ring must have at least 1 member" }
            require(members.size <= MAX_RING_SIZE) { "Ring too large (max $MAX_RING_SIZE members)" }
            require(members.toSet().size == members.size) { "Ring members must be distinct" }
        }

        /**
         * Serialize the ring: u32 LE member count, the 32-byte members, u32 LE tag length, the tag.
         */
        fun serialize(): ByteArray {
            val buffer = ByteArray(4 + members.size * 32 + 4 + tag.size)
            writeU32LE(buffer, 0, members.size)
            var offset = 4
            for (member in members) {
                System.arraycopy(member.bytes, 0, buffer, offset, 32)
                offset += 32
            }
            writeU32LE(buffer, offset, tag.size)
            offset += 4
            System.arraycopy(tag, 0, buffer, offset, tag.size)
            return buffer
        }

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is Ring) return false
            return members == other.members && tag.contentEquals(other.tag)
        }

        override fun hashCode(): Int = members.hashCode() * 31 + tag.contentHashCode()
    }

    /**
     * A bLSAG ring signature.
     *
     * @property keyImage 32-byte key image I; equal images mean the same key signed (within one scope)
     * @property challenge c_0, 32-byte little-endian scalar
     * @property responses s_0..s_{n-1}, one 32-byte little-endian scalar per ring member
     * @property message the signed message
     * @property linkScope scope the key image was computed under; empty for [sign]
     */
    data class Signature(
        val ring: Ring,
        val keyImage: ByteArray,
        val challenge: ByteArray,
        val responses: List<ByteArray>,
        val message: ByteArray,
        val linkScope: ByteArray = ByteArray(0)
    ) {
        init {
            require(responses.size == ring.members.size) { "Response count must match ring size" }
        }

        /**
         * Serialize for transport: u32 LE ring length, ring ([Ring.serialize]), key image (32),
         * c_0 (32), u32 LE response count, responses (32 each), u32 LE scope length, scope,
         * u32 LE message length, message.
         */
        fun serialize(): ByteArray {
            val ringBytes = ring.serialize()
            val size = 4 + ringBytes.size + 32 + 32 + 4 + responses.size * 32 +
                4 + linkScope.size + 4 + message.size
            val buffer = ByteArray(size)
            var offset = 0
            writeU32LE(buffer, offset, ringBytes.size)
            offset += 4
            System.arraycopy(ringBytes, 0, buffer, offset, ringBytes.size)
            offset += ringBytes.size
            System.arraycopy(keyImage, 0, buffer, offset, 32)
            offset += 32
            System.arraycopy(challenge, 0, buffer, offset, 32)
            offset += 32
            writeU32LE(buffer, offset, responses.size)
            offset += 4
            for (response in responses) {
                System.arraycopy(response, 0, buffer, offset, 32)
                offset += 32
            }
            writeU32LE(buffer, offset, linkScope.size)
            offset += 4
            System.arraycopy(linkScope, 0, buffer, offset, linkScope.size)
            offset += linkScope.size
            writeU32LE(buffer, offset, message.size)
            offset += 4
            System.arraycopy(message, 0, buffer, offset, message.size)
            return buffer
        }

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is Signature) return false
            return ring == other.ring &&
                keyImage.contentEquals(other.keyImage) &&
                challenge.contentEquals(other.challenge) &&
                responses.size == other.responses.size &&
                responses.indices.all { responses[it].contentEquals(other.responses[it]) } &&
                message.contentEquals(other.message) &&
                linkScope.contentEquals(other.linkScope)
        }

        override fun hashCode(): Int = ring.hashCode() * 31 + keyImage.contentHashCode()
    }

    /**
     * A ring signature made under an explicit link scope.
     *
     * Two linkable signatures are linked when they share a scope and a key image, which happens
     * exactly when the same key made both.
     */
    data class LinkableSignature(val signature: Signature) {
        /** The key image, which is what links signatures. */
        val linkTag: ByteArray get() = signature.keyImage

        /** The scope the key image belongs to. */
        val linkDomain: ByteArray get() = signature.linkScope

        /** True when both signatures were made by the same (unknown) key in the same scope. */
        fun isLinkedTo(other: LinkableSignature): Boolean =
            linkDomain.contentEquals(other.linkDomain) && linkTag.contentEquals(other.linkTag)
    }

    // ========================================================================
    // Signing Operations
    // ========================================================================

    /**
     * Creates a ring signature with the default (empty) link scope.
     *
     * @param message The message to sign
     * @param ring The ring of public keys; must contain the signer's public key at [signerIndex]
     * @param signerPrivateKey The signer's 32-byte Ed25519 seed
     * @param signerIndex The signer's position in the ring
     * @throws IllegalArgumentException if the key at [signerIndex] is not the signer's public key
     */
    fun sign(
        message: ByteArray,
        ring: Ring,
        signerPrivateKey: ByteArray,
        signerIndex: Int
    ): Signature = signInScope(message, ring, signerPrivateKey, signerIndex, ByteArray(0))

    /**
     * Creates a ring signature, finding the signer's position in the ring from its public key.
     *
     * @throws IllegalArgumentException if the signer's public key is not a ring member
     */
    fun sign(message: ByteArray, ring: Ring, signerPrivateKey: ByteArray): Signature {
        val index = ring.members.indexOf(publicKeyOf(signerPrivateKey))
        require(index >= 0) { "Signer is not a member of the ring" }
        return sign(message, ring, signerPrivateKey, index)
    }

    /**
     * Creates a ring signature whose key image is scoped to [linkDomain].
     *
     * Every signature by the same key under the same [linkDomain] carries the same key image, so a
     * verifier that records images per domain (one per poll, airdrop or epoch) detects a second use.
     */
    fun signLinkable(
        message: ByteArray,
        ring: Ring,
        signerPrivateKey: ByteArray,
        signerIndex: Int,
        linkDomain: ByteArray
    ): LinkableSignature =
        LinkableSignature(signInScope(message, ring, signerPrivateKey, signerIndex, linkDomain.copyOf()))

    private fun signInScope(
        message: ByteArray,
        ring: Ring,
        signerPrivateKey: ByteArray,
        signerIndex: Int,
        scope: ByteArray
    ): Signature {
        require(signerIndex in ring.members.indices) { "Invalid signer index" }
        require(signerPrivateKey.size == 32) { "Private key must be a 32-byte Ed25519 seed" }

        val expanded = Edwards25519.expandSeed(signerPrivateKey)
        expanded.prefix.fill(0)
        val x = expanded.scalar.mod(Edwards25519.L)
        val signerPoint = Edwards25519.BASE * x
        require(signerPoint.encode().contentEquals(ring.members[signerIndex].bytes)) {
            "Signer's public key is not the ring member at index $signerIndex"
        }

        val n = ring.members.size
        val points = ring.members.map {
            requireNotNull(Edwards25519.decode(it.bytes)) { "Ring member $it is not a valid Ed25519 point" }
        }
        val hashPoints = ring.members.map { hashToPoint(scope, it) }
        val keyImage = hashPoints[signerIndex] * x
        val context = challengeContext(ring, scope, keyImage.encode(), message)

        val c = arrayOfNulls<BigInteger>(n)
        val s = arrayOfNulls<BigInteger>(n)
        val alpha = Edwards25519.randomScalar(random)
        var next = (signerIndex + 1) % n
        c[next] = challenge(context, Edwards25519.BASE * alpha, hashPoints[signerIndex] * alpha)

        var i = next
        while (i != signerIndex) {
            val si = Edwards25519.randomScalar(random)
            val ci = c[i]!!
            s[i] = si
            next = (i + 1) % n
            c[next] = challenge(
                context,
                Edwards25519.BASE * si + points[i] * ci,
                hashPoints[i] * si + keyImage * ci
            )
            i = next
        }
        s[signerIndex] = alpha.subtract(c[signerIndex]!!.multiply(x)).mod(Edwards25519.L)

        return Signature(
            ring = ring,
            keyImage = keyImage.encode(),
            challenge = Edwards25519.toLittleEndian(c[0]!!),
            responses = s.map { Edwards25519.toLittleEndian(it!!) },
            message = message.copyOf(),
            linkScope = scope
        )
    }

    // ========================================================================
    // Verification
    // ========================================================================

    /**
     * Verifies a ring signature by recomputing every link of the ring.
     *
     * @return true only if the ring closes, every ring member and the key image decode as points,
     *   the key image lies in the prime-order subgroup and every scalar is canonical
     */
    fun verify(signature: Signature): Boolean {
        val ring = signature.ring
        val n = ring.members.size
        if (signature.keyImage.size != 32 || signature.challenge.size != 32) return false

        val keyImage = Edwards25519.decode(signature.keyImage) ?: return false
        if (keyImage.isIdentity() || !keyImage.isTorsionFree()) return false
        val c0 = Edwards25519.canonicalScalar(signature.challenge) ?: return false
        val responses = signature.responses.map { Edwards25519.canonicalScalar(it) ?: return false }
        val points = ring.members.map { Edwards25519.decode(it.bytes) ?: return false }

        val context = challengeContext(ring, signature.linkScope, signature.keyImage, signature.message)
        var c = c0
        for (i in 0 until n) {
            val hashPoint = hashToPoint(signature.linkScope, ring.members[i])
            val l = Edwards25519.BASE * responses[i] + points[i] * c
            val r = hashPoint * responses[i] + keyImage * c
            c = challenge(context, l, r)
        }
        return c == c0
    }

    /**
     * Checks if two linkable signatures were made by the same signer in the same scope.
     */
    fun areLinked(sig1: LinkableSignature, sig2: LinkableSignature): Boolean {
        return sig1.isLinkedTo(sig2)
    }

    // ========================================================================
    // Key Image (Anti Double-Spend)
    // ========================================================================

    /**
     * The key image a seed produces under [linkScope]. Lets a signer check a spent-image list
     * before signing; it equals [Signature.keyImage] of any signature it makes in that scope.
     */
    fun keyImage(signerPrivateKey: ByteArray, linkScope: ByteArray = ByteArray(0)): ByteArray {
        val expanded = Edwards25519.expandSeed(signerPrivateKey)
        expanded.prefix.fill(0)
        val x = expanded.scalar.mod(Edwards25519.L)
        val publicKey = Pubkey((Edwards25519.BASE * x).encode())
        return (hashToPoint(linkScope, publicKey) * x).encode()
    }

    /**
     * Returns true if [keyImage] is not in [spentImages].
     *
     * The caller owns the spent-image set; this SDK keeps no registry. Only compare images from
     * signatures that [verify] accepted and that share a link scope.
     */
    fun checkKeyImage(keyImage: ByteArray, spentImages: Set<ByteArray>): Boolean {
        return spentImages.none { it.contentEquals(keyImage) }
    }

    // ========================================================================
    // Internal Helpers
    // ========================================================================

    private fun publicKeyOf(seed: ByteArray): Pubkey {
        require(seed.size == 32) { "Private key must be a 32-byte Ed25519 seed" }
        val expanded = Edwards25519.expandSeed(seed)
        expanded.prefix.fill(0)
        return Pubkey((Edwards25519.BASE * expanded.scalar).encode())
    }

    private fun hashToPoint(scope: ByteArray, member: Pubkey): EdPoint =
        Edwards25519.hashToPoint(HASH_TO_POINT_DOMAIN, u32LE(scope.size) + scope + member.bytes)

    private fun challengeContext(
        ring: Ring,
        scope: ByteArray,
        keyImage: ByteArray,
        message: ByteArray
    ): ByteArray {
        return CHALLENGE_DOMAIN.toByteArray(Charsets.US_ASCII) +
            u32LE(scope.size) + scope +
            ring.serialize() +
            keyImage +
            u32LE(message.size) + message
    }

    private fun challenge(context: ByteArray, l: EdPoint, r: EdPoint): BigInteger =
        Edwards25519.hashToScalar(context, l.encode(), r.encode())

    private fun u32LE(value: Int): ByteArray = ByteArray(4).also { writeU32LE(it, 0, value) }

    private fun writeU32LE(buffer: ByteArray, offset: Int, value: Int) {
        buffer[offset] = (value and 0xFF).toByte()
        buffer[offset + 1] = ((value shr 8) and 0xFF).toByte()
        buffer[offset + 2] = ((value shr 16) and 0xFF).toByte()
        buffer[offset + 3] = ((value shr 24) and 0xFF).toByte()
    }
}

/**
 * Builder for creating rings from a list of potential signers.
 */
class RingBuilder {
    private val members = mutableListOf<Pubkey>()
    private var tag: ByteArray = ByteArray(0)

    fun addMember(pubkey: Pubkey): RingBuilder {
        members.add(pubkey)
        return this
    }

    fun addMembers(pubkeys: List<Pubkey>): RingBuilder {
        members.addAll(pubkeys)
        return this
    }

    fun withTag(tag: ByteArray): RingBuilder {
        this.tag = tag
        return this
    }

    fun withTag(tag: String): RingBuilder {
        this.tag = tag.toByteArray()
        return this
    }

    /**
     * Builds the ring. An empty tag is replaced with 32 random bytes, so each built ring gets a
     * distinct context unless a tag is set.
     */
    fun build(): RingSignature.Ring {
        require(members.isNotEmpty()) { "Ring must have at least 1 member" }

        if (tag.isEmpty()) {
            val random = SecureRandom()
            tag = ByteArray(32)
            random.nextBytes(tag)
        }

        return RingSignature.Ring(members.toList(), tag)
    }
}

/**
 * Extension to create a ring from a list of pubkeys.
 */
fun List<Pubkey>.toRing(tag: ByteArray = ByteArray(0)): RingSignature.Ring {
    val builder = RingBuilder().addMembers(this)
    if (tag.isNotEmpty()) {
        builder.withTag(tag)
    }
    return builder.build()
}

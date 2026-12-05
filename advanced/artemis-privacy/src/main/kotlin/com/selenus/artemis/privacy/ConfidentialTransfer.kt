package com.selenus.artemis.privacy

import com.selenus.artemis.runtime.Pubkey
import java.math.BigInteger
import java.security.SecureRandom

/**
 * Artemis confidential amounts: Pedersen commitments with range proofs, plus an encrypted opening
 * for the recipient.
 *
 * An [EncryptedAmount] carries:
 * - a Pedersen commitment C = v*G + r*H over edwards25519, where G is the Ed25519 base point and H
 *   is a nothing-up-my-sleeve point obtained by hashing G to the curve, so nobody knows log_G(H).
 *   C hides v (r is uniformly random) and binds it (opening C to two values would reveal log_G(H)).
 *   Commitments add: C(a, r_a) + C(b, r_b) = C(a + b, r_a + r_b).
 * - a range proof that the committed value is in [0, 2^n) (see [proveRange]).
 * - the opening (v, r) encrypted with AES-256-GCM under a key from X25519 ECDH with the recipient's
 *   Ed25519 key (converted to X25519) and HKDF-SHA256, with the commitment as associated data; and
 *   optionally a second copy for an auditor.
 *
 * This is NOT the SPL Token-2022 confidential transfer format. Token-2022 encrypts balances with
 * twisted ElGamal over ristretto255 and checks proofs with the ZK ElGamal Proof program. Nothing
 * produced here is accepted by Token-2022 or by that program, and no on-chain program in this SDK
 * verifies these proofs. Use it for amounts that are checked off chain or by a program that
 * implements the same verification.
 *
 * The group arithmetic runs on BigInteger and is not constant time (see [Edwards25519]).
 */
object ConfidentialTransfer {

    private val random = SecureRandom()

    private const val DOMAIN_SEPARATOR = "artemis:confidential:v2"
    private const val GENERATOR_DOMAIN = "artemis:pedersen:v1:H"
    private const val RANGE_PROOF_DOMAIN = "artemis:confidential:v2:range"

    /** Default number of bits a range proof covers: every non-negative Long. */
    const val RANGE_BITS = 64

    /** Size in bytes of one bit's part of a range proof: C_i, e0_i, z0_i, z1_i. */
    private const val BIT_PROOF_SIZE = 128

    /** Pedersen value generator G, the Ed25519 base point. */
    private val G: EdPoint = Edwards25519.BASE

    /** Pedersen blinding generator H = hash_to_curve("artemis:pedersen:v1:H", encode(G)). */
    private val H: EdPoint = Edwards25519.hashToPoint(GENERATOR_DOMAIN, Edwards25519.BASE.encode())

    /**
     * A committed, range-proven and encrypted amount.
     *
     * @property commitment 32-byte Pedersen commitment
     * @property rangeProof proof that the committed value fits in [RANGE_BITS] bits
     * @property ephemeralPubkey 32-byte X25519 public key the sender used for ECDH
     * @property recipientCiphertext nonce (12) || AES-256-GCM(amount u64 LE || blinding) || tag (16)
     * @property auditorCiphertext the same opening encrypted for an auditor, if one was given
     */
    data class EncryptedAmount(
        val commitment: ByteArray,
        val rangeProof: ByteArray,
        val ephemeralPubkey: ByteArray,
        val recipientCiphertext: ByteArray,
        val auditorCiphertext: ByteArray? = null
    ) {
        companion object {
            const val COMMITMENT_SIZE = 32

            /** Range proof size for [RANGE_BITS] bits: 1 + 32 + 128 * 64 = 8225 bytes. */
            val PROOF_SIZE: Int = rangeProofSize(RANGE_BITS)
        }

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is EncryptedAmount) return false
            val otherAuditor = other.auditorCiphertext
            val auditorEqual = if (auditorCiphertext == null) {
                otherAuditor == null
            } else {
                otherAuditor != null && auditorCiphertext.contentEquals(otherAuditor)
            }
            return commitment.contentEquals(other.commitment) &&
                rangeProof.contentEquals(other.rangeProof) &&
                ephemeralPubkey.contentEquals(other.ephemeralPubkey) &&
                recipientCiphertext.contentEquals(other.recipientCiphertext) &&
                auditorEqual
        }

        override fun hashCode(): Int = commitment.contentHashCode()

        /**
         * Serialize: each field as u32 LE length followed by its bytes, in declaration order;
         * a missing auditor ciphertext is written as length 0.
         */
        fun serialize(): ByteArray {
            val fields = listOf(
                commitment,
                rangeProof,
                ephemeralPubkey,
                recipientCiphertext,
                auditorCiphertext ?: ByteArray(0)
            )
            val buffer = ByteArray(fields.sumOf { 4 + it.size })
            var offset = 0
            for (field in fields) {
                writeU32LE(buffer, offset, field.size)
                offset += 4
                System.arraycopy(field, 0, buffer, offset, field.size)
                offset += field.size
            }
            return buffer
        }

        private fun writeU32LE(buffer: ByteArray, offset: Int, value: Int) {
            buffer[offset] = (value and 0xFF).toByte()
            buffer[offset + 1] = ((value shr 8) and 0xFF).toByte()
            buffer[offset + 2] = ((value shr 16) and 0xFF).toByte()
            buffer[offset + 3] = ((value shr 24) and 0xFF).toByte()
        }
    }

    /**
     * Keys for receiving confidential amounts.
     *
     * @property publicKey the Ed25519 public key senders encrypt to (the wallet address)
     * @property decryptionKey the X25519 private key matching [publicKey], derived from the seed
     */
    data class ConfidentialKeys(
        val publicKey: ByteArray,
        val decryptionKey: ByteArray
    ) {
        companion object {
            /**
             * Derive receiving keys from a wallet's 32-byte Ed25519 seed. The X25519 key is the
             * RFC 8032 clamped scalar of the seed, so it matches the converted wallet address.
             */
            fun derive(walletSeed: ByteArray): ConfidentialKeys {
                require(walletSeed.size == 32) { "Wallet seed must be 32 bytes" }
                val expanded = Edwards25519.expandSeed(walletSeed)
                expanded.prefix.fill(0)
                return ConfidentialKeys(
                    publicKey = (Edwards25519.BASE * expanded.scalar).encode(),
                    decryptionKey = X25519Exchange.ed25519PrivateKeyToX25519(walletSeed)
                )
            }
        }

        /** Overwrite the private key bytes. */
        fun wipe() = SecureCrypto.wipe(decryptionKey)

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is ConfidentialKeys) return false
            return publicKey.contentEquals(other.publicKey)
        }

        override fun hashCode(): Int = publicKey.contentHashCode()
    }

    /**
     * A confidential transfer between two accounts.
     */
    data class ConfidentialTransferData(
        val sender: Pubkey,
        val recipient: Pubkey,
        val amount: EncryptedAmount
    )

    // ========================================================================
    // Pedersen Commitments
    // ========================================================================

    /** A fresh random blinding factor: a 32-byte little-endian scalar below L. */
    fun randomBlinding(): ByteArray = Edwards25519.toLittleEndian(Edwards25519.randomScalar(random))

    /**
     * Pedersen commitment C = value*G + blinding*H.
     *
     * @param value non-negative amount
     * @param blinding 32-byte little-endian scalar, canonical (below L)
     */
    fun commit(value: Long, blinding: ByteArray): ByteArray {
        require(value >= 0) { "Amount must be non-negative" }
        return commitPoint(BigInteger.valueOf(value), blindingScalar(blinding)).encode()
    }

    /** True when [commitment] opens to ([value], [blinding]). */
    fun openCommitment(commitment: ByteArray, value: Long, blinding: ByteArray): Boolean {
        if (value < 0) return false
        val r = Edwards25519.canonicalScalar(blinding) ?: return false
        val expected = commitPoint(BigInteger.valueOf(value), r).encode()
        return SecureCrypto.constantTimeEquals(expected, commitment)
    }

    /**
     * Homomorphic addition: the commitment to the sum of the two values under the sum of the two
     * blindings (see [addBlindings]).
     *
     * @throws IllegalArgumentException if either input is not a valid point encoding
     */
    fun addCommitments(a: ByteArray, b: ByteArray): ByteArray {
        val pa = requireNotNull(Edwards25519.decode(a)) { "First commitment is not a valid point" }
        val pb = requireNotNull(Edwards25519.decode(b)) { "Second commitment is not a valid point" }
        return (pa + pb).encode()
    }

    /** (a + b) mod L for two blinding factors, the blinding of [addCommitments]' result. */
    fun addBlindings(a: ByteArray, b: ByteArray): ByteArray =
        Edwards25519.toLittleEndian(blindingScalar(a).add(blindingScalar(b)).mod(Edwards25519.L))

    /**
     * Adds the commitments of two encrypted amounts (point addition). The result commits to the
     * sum of the amounts under the sum of their blindings.
     */
    fun addEncrypted(a: EncryptedAmount, b: EncryptedAmount): ByteArray =
        addCommitments(a.commitment, b.commitment)

    // ========================================================================
    // Range Proofs
    // ========================================================================

    /** Size in bytes of a range proof over [bits] bits: 1 + 32 + 128 * bits. */
    fun rangeProofSize(bits: Int): Int = 1 + 32 + BIT_PROOF_SIZE * bits

    /**
     * Proves that the commitment to ([value], [blinding]) holds a value in [0, 2^bits).
     *
     * Construction: the value is split into bits b_i with commitments C_i = b_i*G + r_i*H, where the
     * r_i are random except the last, chosen so that sum(2^i * r_i) = blinding; the verifier checks
     * sum(2^i * C_i) = C. For each bit, a Cramer-Damgard-Schoenmakers OR proof shows knowledge of the
     * discrete log to base H of either C_i or C_i - G, so each C_i commits to 0 or 1. All bit proofs
     * share one Fiat-Shamir challenge, a SHA-512 hash reduced mod L of the domain, the bit count, C,
     * every C_i and every first-round commitment, so no part of the proof can be swapped or replayed
     * into another proof.
     *
     * Layout: bits (1 byte) || c (32) || for each bit: C_i (32) || e0_i (32) || z0_i (32) || z1_i (32).
     * Size is 1 + 32 + 128 * bits bytes: 8225 bytes for 64 bits. This is a linear-size proof, much
     * larger than a Bulletproof (about 700 bytes for 64 bits) and correspondingly simple to check.
     *
     * @param bits proof width, 1..64
     */
    fun proveRange(value: Long, blinding: ByteArray, bits: Int = RANGE_BITS): ByteArray {
        require(bits in 1..64) { "Range must be 1..64 bits" }
        require(value >= 0) { "Amount must be non-negative" }
        require(bits >= 63 || value < (1L shl bits)) { "Amount does not fit in $bits bits" }
        val l = Edwards25519.L
        val r = blindingScalar(blinding)
        val commitment = commitPoint(BigInteger.valueOf(value), r)

        val bitBlindings = arrayOfNulls<BigInteger>(bits)
        var weighted = BigInteger.ZERO
        for (i in 0 until bits - 1) {
            val ri = Edwards25519.randomScalar(random)
            bitBlindings[i] = ri
            weighted = weighted.add(ri.shiftLeft(i))
        }
        val topWeightInverse = BigInteger.ONE.shiftLeft(bits - 1).modInverse(l)
        bitBlindings[bits - 1] = r.subtract(weighted).multiply(topWeightInverse).mod(l)

        val bitValues = BooleanArray(bits) { (value ushr it) and 1L == 1L }
        val bitCommitments = Array(bits) { i ->
            val blinded = H * bitBlindings[i]!!
            if (bitValues[i]) blinded + G else blinded
        }

        val nonces = arrayOfNulls<BigInteger>(bits)
        val simulatedChallenges = arrayOfNulls<BigInteger>(bits)
        val simulatedResponses = arrayOfNulls<BigInteger>(bits)
        val firstRound = ArrayList<EdPoint>(2 * bits)
        for (i in 0 until bits) {
            val k = Edwards25519.randomScalar(random)
            val eSim = Edwards25519.randomScalar(random)
            val zSim = Edwards25519.randomScalar(random)
            nonces[i] = k
            simulatedChallenges[i] = eSim
            simulatedResponses[i] = zSim
            val real = H * k
            if (bitValues[i]) {
                // Statement 0 (C_i = r_i*H) is false: simulate it, prove statement 1 for real.
                firstRound.add(H * zSim - bitCommitments[i] * eSim)
                firstRound.add(real)
            } else {
                // Statement 1 (C_i - G = r_i*H) is false: simulate it, prove statement 0 for real.
                firstRound.add(real)
                firstRound.add(H * zSim - (bitCommitments[i] - G) * eSim)
            }
        }

        val c = rangeChallenge(bits, commitment, bitCommitments.toList(), firstRound)

        val proof = ByteArray(rangeProofSize(bits))
        proof[0] = bits.toByte()
        Edwards25519.toLittleEndian(c).copyInto(proof, 1)
        for (i in 0 until bits) {
            val ri = bitBlindings[i]!!
            val k = nonces[i]!!
            val e0: BigInteger
            val z0: BigInteger
            val z1: BigInteger
            if (bitValues[i]) {
                e0 = simulatedChallenges[i]!!
                z0 = simulatedResponses[i]!!
                val e1 = c.subtract(e0).mod(l)
                z1 = k.add(e1.multiply(ri)).mod(l)
            } else {
                e0 = c.subtract(simulatedChallenges[i]!!).mod(l)
                z0 = k.add(e0.multiply(ri)).mod(l)
                z1 = simulatedResponses[i]!!
            }
            val offset = 33 + i * BIT_PROOF_SIZE
            bitCommitments[i].encode().copyInto(proof, offset)
            Edwards25519.toLittleEndian(e0).copyInto(proof, offset + 32)
            Edwards25519.toLittleEndian(z0).copyInto(proof, offset + 64)
            Edwards25519.toLittleEndian(z1).copyInto(proof, offset + 96)
        }
        return proof
    }

    /**
     * Verifies a [proveRange] proof against [commitment].
     *
     * Rejects proofs of the wrong size or width, points that do not decode or lie outside the
     * prime-order subgroup, non-canonical scalars, bit commitments that do not sum to [commitment],
     * and any bit proof whose recomputed transcript does not hash to the proof's challenge.
     */
    fun verifyRangeProof(commitment: ByteArray, proof: ByteArray, bits: Int = RANGE_BITS): Boolean {
        if (bits !in 1..64) return false
        if (proof.size != rangeProofSize(bits) || (proof[0].toInt() and 0xFF) != bits) return false
        val l = Edwards25519.L
        val c = subgroupPoint(commitment) ?: return false
        val challenge = Edwards25519.canonicalScalar(proof.copyOfRange(1, 33)) ?: return false

        val bitCommitments = ArrayList<EdPoint>(bits)
        val firstRound = ArrayList<EdPoint>(2 * bits)
        for (i in 0 until bits) {
            val offset = 33 + i * BIT_PROOF_SIZE
            val ci = subgroupPoint(proof.copyOfRange(offset, offset + 32)) ?: return false
            val e0 = Edwards25519.canonicalScalar(proof.copyOfRange(offset + 32, offset + 64)) ?: return false
            val z0 = Edwards25519.canonicalScalar(proof.copyOfRange(offset + 64, offset + 96)) ?: return false
            val z1 = Edwards25519.canonicalScalar(proof.copyOfRange(offset + 96, offset + 128)) ?: return false
            val e1 = challenge.subtract(e0).mod(l)
            bitCommitments.add(ci)
            firstRound.add(H * z0 - ci * e0)
            firstRound.add(H * z1 - (ci - G) * e1)
        }

        var sum = Edwards25519.IDENTITY
        for (i in bits - 1 downTo 0) {
            sum = sum.double() + bitCommitments[i]
        }
        if (sum != c) return false

        return rangeChallenge(bits, c, bitCommitments, firstRound) == challenge
    }

    /** Verifies the range proof carried by an [EncryptedAmount] over [RANGE_BITS] bits. */
    fun verifyRangeProof(encrypted: EncryptedAmount): Boolean =
        verifyRangeProof(encrypted.commitment, encrypted.rangeProof, RANGE_BITS)

    // ========================================================================
    // Encryption to the recipient
    // ========================================================================

    /**
     * Commits to [amount], proves its range and encrypts the opening to the recipient.
     *
     * @param amount non-negative amount (lamports or token base units)
     * @param recipientPubkey the recipient's 32-byte Ed25519 public key
     * @param auditorPubkey optional auditor Ed25519 public key that also receives the opening
     */
    fun encryptAmount(
        amount: Long,
        recipientPubkey: ByteArray,
        auditorPubkey: ByteArray? = null
    ): EncryptedAmount {
        require(amount >= 0) { "Amount must be non-negative" }
        val recipientX25519 = x25519PublicKey(recipientPubkey)
        val auditorX25519 = auditorPubkey?.let { x25519PublicKey(it) }

        val blinding = randomBlinding()
        val commitment = commit(amount, blinding)
        val rangeProof = proveRange(amount, blinding, RANGE_BITS)

        val ephemeral = X25519Exchange.generateKeypair()
        val opening = ByteArray(8 + 32)
        for (i in 0 until 8) opening[i] = ((amount shr (i * 8)) and 0xFF).toByte()
        blinding.copyInto(opening, 8)
        try {
            val recipientCiphertext =
                sealOpening(opening, ephemeral, recipientX25519, ROLE_RECIPIENT, commitment)
            val auditorCiphertext =
                auditorX25519?.let { sealOpening(opening, ephemeral, it, ROLE_AUDITOR, commitment) }
            return EncryptedAmount(
                commitment = commitment,
                rangeProof = rangeProof,
                ephemeralPubkey = ephemeral.publicKey.copyOf(),
                recipientCiphertext = recipientCiphertext,
                auditorCiphertext = auditorCiphertext
            )
        } finally {
            SecureCrypto.wipe(opening)
            SecureCrypto.wipe(blinding)
            SecureCrypto.wipe(ephemeral.privateKey)
        }
    }

    /**
     * Decrypts an amount with the recipient's or the auditor's keys, whichever the ciphertext was
     * addressed to, and checks that the decrypted opening matches the commitment.
     *
     * @throws SecurityException if neither ciphertext opens with [keys] or the opening does not
     *   match the commitment
     */
    fun decryptAmount(encrypted: EncryptedAmount, keys: ConfidentialKeys): Long {
        val opening = openWith(encrypted, keys, ROLE_RECIPIENT, encrypted.recipientCiphertext)
            ?: encrypted.auditorCiphertext?.let { openWith(encrypted, keys, ROLE_AUDITOR, it) }
            ?: throw SecurityException("Amount is not encrypted to these keys")
        try {
            if (opening.size != 40) throw SecurityException("Malformed amount opening")
            var amount = 0L
            for (i in 0 until 8) {
                amount = amount or ((opening[i].toLong() and 0xFF) shl (i * 8))
            }
            val blinding = opening.copyOfRange(8, 40)
            val matches = openCommitment(encrypted.commitment, amount, blinding)
            SecureCrypto.wipe(blinding)
            if (!matches) throw SecurityException("Decrypted amount does not match the commitment")
            return amount
        } finally {
            SecureCrypto.wipe(opening)
        }
    }

    // ========================================================================
    // Batch Operations
    // ========================================================================

    /**
     * Encrypts one amount per recipient.
     */
    fun batchEncrypt(
        amounts: List<Long>,
        recipientPubkeys: List<ByteArray>,
        auditorPubkey: ByteArray? = null
    ): List<EncryptedAmount> {
        require(amounts.size == recipientPubkeys.size) {
            "Amounts and recipients must match"
        }
        return amounts.zip(recipientPubkeys).map { (amount, recipient) ->
            encryptAmount(amount, recipient, auditorPubkey)
        }
    }

    // ========================================================================
    // Internal Helpers
    // ========================================================================

    private const val ROLE_RECIPIENT = "recipient"
    private const val ROLE_AUDITOR = "auditor"

    private fun commitPoint(value: BigInteger, blinding: BigInteger): EdPoint = G * value + H * blinding

    private fun blindingScalar(blinding: ByteArray): BigInteger =
        requireNotNull(Edwards25519.canonicalScalar(blinding)) {
            "Blinding must be a 32-byte little-endian scalar below the group order"
        }

    private fun subgroupPoint(encoded: ByteArray): EdPoint? {
        val point = Edwards25519.decode(encoded) ?: return null
        return if (point.isTorsionFree()) point else null
    }

    private fun rangeChallenge(
        bits: Int,
        commitment: EdPoint,
        bitCommitments: List<EdPoint>,
        firstRound: List<EdPoint>
    ): BigInteger {
        val parts = ArrayList<ByteArray>(3 + bitCommitments.size + firstRound.size)
        parts.add(RANGE_PROOF_DOMAIN.toByteArray(Charsets.US_ASCII))
        parts.add(byteArrayOf(bits.toByte()))
        parts.add(commitment.encode())
        for (point in bitCommitments) parts.add(point.encode())
        for (point in firstRound) parts.add(point.encode())
        return Edwards25519.hashToScalar(*parts.toTypedArray())
    }

    private fun x25519PublicKey(ed25519PublicKey: ByteArray): ByteArray {
        require(ed25519PublicKey.size == 32) { "Public key must be 32 bytes" }
        requireNotNull(Edwards25519.decode(ed25519PublicKey)) { "Public key is not a valid Ed25519 point" }
        return X25519Exchange.ed25519PublicKeyToX25519(ed25519PublicKey)
    }

    private fun associatedData(commitment: ByteArray, ephemeralPubkey: ByteArray): ByteArray =
        DOMAIN_SEPARATOR.toByteArray(Charsets.US_ASCII) + commitment + ephemeralPubkey

    private fun sealOpening(
        opening: ByteArray,
        ephemeral: X25519Exchange.X25519Keypair,
        receiverX25519: ByteArray,
        role: String,
        commitment: ByteArray
    ): ByteArray {
        val shared = X25519Exchange.computeSharedSecret(ephemeral.privateKey, receiverX25519)
        val key = X25519Exchange.deriveKey(shared, ephemeral.publicKey, "$DOMAIN_SEPARATOR:$role".toByteArray())
        try {
            return SecureCrypto.encrypt(opening, key, associatedData(commitment, ephemeral.publicKey))
        } finally {
            SecureCrypto.wipe(shared)
            SecureCrypto.wipe(key)
        }
    }

    private fun openWith(
        encrypted: EncryptedAmount,
        keys: ConfidentialKeys,
        role: String,
        ciphertext: ByteArray
    ): ByteArray? {
        val shared = try {
            X25519Exchange.computeSharedSecret(keys.decryptionKey, encrypted.ephemeralPubkey)
        } catch (e: IllegalArgumentException) {
            return null
        } catch (e: IllegalStateException) {
            return null
        }
        val key = X25519Exchange.deriveKey(shared, encrypted.ephemeralPubkey, "$DOMAIN_SEPARATOR:$role".toByteArray())
        return try {
            SecureCrypto.decrypt(
                ciphertext,
                key,
                associatedData(encrypted.commitment, encrypted.ephemeralPubkey)
            )
        } catch (e: SecurityException) {
            null
        } catch (e: IllegalArgumentException) {
            null
        } finally {
            SecureCrypto.wipe(shared)
            SecureCrypto.wipe(key)
        }
    }
}

/**
 * Commits to this amount and encrypts it to [recipientPubkey] (an Ed25519 public key).
 */
fun Long.toConfidential(
    recipientPubkey: ByteArray,
    auditorPubkey: ByteArray? = null
): ConfidentialTransfer.EncryptedAmount {
    return ConfidentialTransfer.encryptAmount(this, recipientPubkey, auditorPubkey)
}

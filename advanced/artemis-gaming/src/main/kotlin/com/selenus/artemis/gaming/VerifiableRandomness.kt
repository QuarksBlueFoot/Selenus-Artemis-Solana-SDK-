package com.selenus.artemis.gaming

import com.selenus.artemis.privacy.Ecvrf
import com.selenus.artemis.runtime.Pubkey
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Artemis verifiable randomness for games.
 *
 * Two independent tools:
 * - Commit-reveal and a multi-party random beacon. Each party commits to SHA-256 of a random value
 *   and later reveals it; the beacon mixes all reveals. The outcome is unpredictable as long as one
 *   party's value is random and secret, but the last party to reveal can still refuse to reveal after
 *   seeing the others, so a game must treat a missing reveal as a loss for that party.
 * - A verifiable random function, ECVRF-EDWARDS25519-SHA512-TAI (RFC 9381), via
 *   [com.selenus.artemis.privacy.Ecvrf]. A server holding an Ed25519 key derives a 64-byte output
 *   from a public input (a round id, a slot hash) and an 80-byte proof. Anyone with the server's
 *   public key can check the proof; the output is unique for the key and input, so the server cannot
 *   choose among outcomes, and nobody without the key can predict it. The server does learn the
 *   output before anyone else, so the input must be fixed (committed or taken from the chain) before
 *   the outcome matters.
 *
 * The VRF uses the same Ed25519 keys as Solana: the 32-byte seed of a Keypair is the VRF secret key
 * and its address is the VRF public key.
 *
 * Use Cases:
 * - Card games (shuffling, dealing)
 * - Loot boxes / gacha
 * - Battle outcomes
 * - Random NFT trait assignment
 * - Tournament matchmaking
 */
object VerifiableRandomness {

    private val random = SecureRandom()
    private const val DOMAIN_SEPARATOR = "artemis:vrf:v1"

    // ========================================================================
    // Commit-Reveal Scheme
    // ========================================================================

    /**
     * A commitment to a random value.
     */
    data class Commitment(
        val hash: ByteArray,         // H(value || salt)
        val timestamp: Long,
        val source: CommitSource
    ) {
        enum class CommitSource {
            PLAYER,      // Player-contributed entropy
            SERVER,      // Server-contributed entropy
            ORACLE,      // External randomness oracle
            BLOCKHASH    // Derived from recent blockhash
        }

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is Commitment) return false
            return hash.contentEquals(other.hash)
        }

        override fun hashCode(): Int = hash.contentHashCode()
    }

    /**
     * A revealed random value.
     */
    data class Reveal(
        val value: ByteArray,
        val salt: ByteArray,
        val commitment: Commitment
    ) {
        /**
         * Verify this reveal matches the commitment.
         */
        fun verify(): Boolean {
            val expectedHash = sha256(
                DOMAIN_SEPARATOR.toByteArray() +
                "commit".toByteArray() +
                value +
                salt
            )
            return expectedHash.contentEquals(commitment.hash)
        }

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is Reveal) return false
            return value.contentEquals(other.value)
        }

        override fun hashCode(): Int = value.contentHashCode()
    }

    /**
     * Create a commitment to a random value.
     */
    fun commit(): Pair<Commitment, ByteArray> {
        val value = ByteArray(32)
        val salt = ByteArray(16)
        random.nextBytes(value)
        random.nextBytes(salt)

        val hash = sha256(
            DOMAIN_SEPARATOR.toByteArray() +
            "commit".toByteArray() +
            value +
            salt
        )

        val commitment = Commitment(
            hash = hash,
            timestamp = System.currentTimeMillis(),
            source = Commitment.CommitSource.PLAYER
        )

        // Return secret data for later reveal
        val secret = value + salt
        return Pair(commitment, secret)
    }

    /**
     * Reveal a previously committed value.
     */
    fun reveal(commitment: Commitment, secret: ByteArray): Reveal {
        require(secret.size == 48) { "Secret must be 48 bytes (32 value + 16 salt)" }

        val value = secret.copyOfRange(0, 32)
        val salt = secret.copyOfRange(32, 48)

        return Reveal(value, salt, commitment)
    }

    // ========================================================================
    // Multi-Party Random Beacon
    // ========================================================================

    /**
     * Combines multiple commitments into a final random value.
     *
     * All participants must reveal for the final value to be computed.
     * This prevents any single party from manipulating the outcome.
     */
    data class RandomBeacon(
        val reveals: List<Reveal>,
        val finalSeed: ByteArray
    ) {
        /**
         * Generates a random number in range [0, max).
         *
         * Reduces 63 bits of the seed mod [max], so the bias is at most max / 2^63.
         */
        fun nextInt(max: Int): Int {
            require(max > 0) { "Max must be positive" }
            return ((bytesToLong(finalSeed.copyOfRange(0, 8)) and Long.MAX_VALUE) % max).toInt()
        }

        /**
         * Generates a sequence of random numbers in range [0, max).
         */
        fun nextInts(count: Int, max: Int): List<Int> {
            require(max > 0) { "Max must be positive" }
            val results = mutableListOf<Int>()
            var currentSeed = finalSeed

            for (i in 0 until count) {
                val value = ((bytesToLong(currentSeed.copyOfRange(0, 8)) and Long.MAX_VALUE) % max).toInt()
                results.add(value)
                currentSeed = sha256(currentSeed + i.toByteArray())
            }

            return results
        }

        /**
         * Shuffle a list using the beacon's randomness.
         */
        fun <T> shuffle(list: List<T>): List<T> {
            val result = list.toMutableList()
            if (result.isEmpty()) return result
            val indices = nextInts(list.size, list.size)

            for (i in result.indices) {
                val j = indices[i] % (i + 1)
                val temp = result[i]
                result[i] = result[j]
                result[j] = temp
            }

            return result
        }

        private fun bytesToLong(bytes: ByteArray): Long {
            var result = 0L
            for (i in 0 until minOf(8, bytes.size)) {
                result = result or ((bytes[i].toLong() and 0xFF) shl (i * 8))
            }
            return result
        }

        private fun Int.toByteArray(): ByteArray {
            return byteArrayOf(
                (this and 0xFF).toByte(),
                ((this shr 8) and 0xFF).toByte(),
                ((this shr 16) and 0xFF).toByte(),
                ((this shr 24) and 0xFF).toByte()
            )
        }
    }

    /**
     * Combines multiple reveals into a random beacon.
     */
    fun createBeacon(reveals: List<Reveal>): RandomBeacon {
        require(reveals.isNotEmpty()) { "Need at least one reveal" }
        require(reveals.all { it.verify() }) { "All reveals must be valid" }

        // XOR all values together then hash
        var combined = reveals[0].value.copyOf()
        for (i in 1 until reveals.size) {
            for (j in combined.indices) {
                combined[j] = (combined[j].toInt() xor reveals[i].value[j].toInt()).toByte()
            }
        }

        // Final hash with domain separation
        val finalSeed = sha256(
            DOMAIN_SEPARATOR.toByteArray() +
            "beacon".toByteArray() +
            combined +
            reveals.size.toByte()
        )

        return RandomBeacon(reveals, finalSeed)
    }

    // ========================================================================
    // Verifiable Random Function (RFC 9381 ECVRF)
    // ========================================================================

    /**
     * VRF output with its proof.
     *
     * @property output beta, the 64-byte VRF output (use it, or a hash of it, as the random seed)
     * @property proof pi, the 80-byte ECVRF proof
     * @property publicKey the Ed25519 public key that produced it
     * @property input alpha, the VRF input
     */
    data class VrfOutput(
        val output: ByteArray,
        val proof: ByteArray,
        val publicKey: Pubkey,
        val input: ByteArray
    ) {
        /**
         * Serialize: output (64) || proof (80) || public key (32) || u32 LE input length || input.
         */
        fun serialize(): ByteArray {
            require(output.size == Ecvrf.OUTPUT_SIZE) { "Output must be ${Ecvrf.OUTPUT_SIZE} bytes" }
            require(proof.size == Ecvrf.PROOF_SIZE) { "Proof must be ${Ecvrf.PROOF_SIZE} bytes" }
            val size = Ecvrf.OUTPUT_SIZE + Ecvrf.PROOF_SIZE + 32 + 4 + input.size
            val buffer = ByteArray(size)
            var offset = 0

            System.arraycopy(output, 0, buffer, offset, Ecvrf.OUTPUT_SIZE)
            offset += Ecvrf.OUTPUT_SIZE

            System.arraycopy(proof, 0, buffer, offset, Ecvrf.PROOF_SIZE)
            offset += Ecvrf.PROOF_SIZE

            System.arraycopy(publicKey.bytes, 0, buffer, offset, 32)
            offset += 32

            writeU32LE(buffer, offset, input.size)
            offset += 4

            System.arraycopy(input, 0, buffer, offset, input.size)

            return buffer
        }

        private fun writeU32LE(buffer: ByteArray, offset: Int, value: Int) {
            buffer[offset] = (value and 0xFF).toByte()
            buffer[offset + 1] = ((value shr 8) and 0xFF).toByte()
            buffer[offset + 2] = ((value shr 16) and 0xFF).toByte()
            buffer[offset + 3] = ((value shr 24) and 0xFF).toByte()
        }

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is VrfOutput) return false
            return output.contentEquals(other.output) &&
                proof.contentEquals(other.proof) &&
                publicKey == other.publicKey &&
                input.contentEquals(other.input)
        }

        override fun hashCode(): Int = output.contentHashCode()
    }

    /**
     * Generate the VRF output and proof for [input] (ECVRF_prove).
     *
     * Deterministic: the same key and input always give the same output and proof.
     *
     * @param secretKey 32-byte Ed25519 seed (for example `Keypair.secretKeyBytes()`)
     * @param input the VRF input, e.g. a game round id; it should be public and fixed in advance
     */
    fun vrfGenerate(secretKey: ByteArray, input: ByteArray): VrfOutput {
        require(secretKey.size == 32) { "Secret key must be a 32-byte Ed25519 seed" }
        val proof = Ecvrf.prove(secretKey, input)
        val output = checkNotNull(Ecvrf.proofToHash(proof)) { "Freshly generated VRF proof does not decode" }
        return VrfOutput(
            output = output,
            proof = proof,
            publicKey = Pubkey(Ecvrf.publicKey(secretKey)),
            input = input.copyOf()
        )
    }

    /**
     * Generate a VRF output, checking that [publicKey] belongs to [privateKey].
     *
     * @throws IllegalArgumentException if [publicKey] is not the public key of [privateKey]
     */
    fun vrfGenerate(
        privateKey: ByteArray,
        publicKey: Pubkey,
        input: ByteArray
    ): VrfOutput {
        val output = vrfGenerate(privateKey, input)
        require(output.publicKey == publicKey) { "Public key does not belong to the private key" }
        return output
    }

    /**
     * Verify a VRF output against the key and input it carries (ECVRF_verify).
     *
     * True only if the proof is valid for [VrfOutput.input] under [VrfOutput.publicKey] and
     * [VrfOutput.output] is the output that proof determines. This trusts the key and input stored in
     * the output; to check them against the expected server key and round, use the overload that
     * takes them.
     */
    fun vrfVerify(output: VrfOutput): Boolean {
        val beta = Ecvrf.verify(output.publicKey.bytes, output.proof, output.input) ?: return false
        return beta.contentEquals(output.output)
    }

    /**
     * Verify a VRF output for an expected key and input.
     *
     * @param publicKey the Ed25519 public key the output must come from
     * @param input the input the output must be for
     */
    fun vrfVerify(publicKey: ByteArray, input: ByteArray, output: VrfOutput): Boolean {
        if (!publicKey.contentEquals(output.publicKey.bytes)) return false
        if (!input.contentEquals(output.input)) return false
        return vrfVerify(output)
    }

    // ========================================================================
    // Convenience Functions
    // ========================================================================

    /**
     * Generate a random seed from a blockhash.
     */
    fun seedFromBlockhash(blockhash: ByteArray, slot: Long): ByteArray {
        return sha256(
            DOMAIN_SEPARATOR.toByteArray() +
            "blockhash".toByteArray() +
            blockhash +
            slot.toByteArray()
        )
    }

    /**
     * Generate a game-specific random seed.
     */
    fun gameSeed(
        gameId: ByteArray,
        roundId: Long,
        playerPubkeys: List<Pubkey>
    ): ByteArray {
        val data = DOMAIN_SEPARATOR.toByteArray() +
                   "game".toByteArray() +
                   gameId +
                   roundId.toByteArray() +
                   playerPubkeys.flatMap { it.bytes.toList() }.toByteArray()

        return sha256(data)
    }

    // ========================================================================
    // Internal Helpers
    // ========================================================================

    private fun sha256(data: ByteArray): ByteArray {
        val digest = MessageDigest.getInstance("SHA-256")
        return digest.digest(data)
    }

    private fun Long.toByteArray(): ByteArray {
        return ByteArray(8) { i -> ((this shr (i * 8)) and 0xFF).toByte() }
    }

    private fun List<Byte>.toByteArray(): ByteArray {
        return ByteArray(this.size) { this[it] }
    }
}

/**
 * Creates a VRF output for a session ID.
 */
fun VerifiableRandomness.generateForSession(
    sessionId: String,
    privateKey: ByteArray,
    publicKey: Pubkey
): VerifiableRandomness.VrfOutput {
    return vrfGenerate(
        privateKey = privateKey,
        publicKey = publicKey,
        input = sessionId.toByteArray()
    )
}

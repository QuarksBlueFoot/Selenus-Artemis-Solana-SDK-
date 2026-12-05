package com.selenus.artemis.privacy

import com.selenus.artemis.runtime.Pubkey
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap

/**
 * Artemis Transaction Mixing Pool
 *
 * Round bookkeeping for a CoinJoin-style mix: equal-amount inputs, outputs registered behind
 * hash commitments, and one transaction that pays the outputs in shuffled order.
 *
 * What it provides:
 * - Commitment-based registration: each output is committed as SHA-256(domain || output ||
 *   blinding) before any output is revealed, so participants cannot pick outputs after seeing
 *   the others.
 * - Threshold-based rounds (minimum participants, fixed amount, timeout).
 * - A shuffled output order in [MixInstruction], so an on-chain observer cannot read the
 *   input-to-output mapping from positions.
 *
 * Trust model: the [Coordinator] is a trusted party. It runs in one process, keeps rounds in
 * memory, and sees every participant's input key, commitment and revealed output together, so it
 * learns the full input-to-output mapping. The privacy this gives is only against observers who
 * do not collude with the coordinator. There is no blind-signature or shuffle-proof protocol here.
 *
 * Limits: this class does not build, sign, verify or submit Solana transactions. [MixInstruction]
 * is a description of the payments, not an instruction for any deployed program, and
 * [Participant.signature] is stored as given without being verified. [RoundStatus.EXECUTED] means
 * every participant has a signature recorded, not that anything reached the chain.
 */
object MixingPool {
    
    private val random = SecureRandom()
    private const val DOMAIN_SEPARATOR = "artemis:mixer:v1"
    
    /**
     * Status of a mixing round.
     */
    enum class RoundStatus {
        COLLECTING,      // Accepting new participants
        COMMITTED,       // Participants committed, no new entries
        REVEALING,       // Participants revealing outputs
        SIGNING,         // Collecting signatures
        EXECUTED,        // Every participant has a signature recorded
        FAILED,          // Round failed (timeout, insufficient participants)
        CANCELLED        // Cancelled by coordinator
    }
    
    /**
     * A participant in the mixing round.
     */
    data class Participant(
        val commitment: ByteArray, // H(output || blinding)
        val inputAmount: Long,
        val inputPubkey: Pubkey,
        val signature: ByteArray? = null, // Recorded as given; not verified by this class
        val revealedOutput: Pubkey? = null,
        val revealedBlinding: ByteArray? = null
    ) {
        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is Participant) return false
            return commitment.contentEquals(other.commitment)
        }
        
        override fun hashCode(): Int = commitment.contentHashCode()
    }
    
    /**
     * A mixing round configuration.
     */
    data class RoundConfig(
        val minParticipants: Int = 3,      // Minimum for anonymity
        val maxParticipants: Int = 50,     // Maximum for efficiency
        val fixedAmount: Long,             // All participants must send this amount
        val timeoutSeconds: Long = 300,    // 5 minute timeout
        val feePerParticipant: Long = 5000 // Fee in lamports per participant
    ) {
        init {
            require(minParticipants >= 2) { "Need at least 2 participants for mixing" }
            require(maxParticipants >= minParticipants) { "Max must be >= min participants" }
            require(fixedAmount > 0) { "Fixed amount must be positive" }
        }
    }
    
    /**
     * A mixing round.
     */
    data class MixingRound(
        val id: ByteArray,
        val config: RoundConfig,
        val tokenMint: Pubkey?,          // null for SOL, otherwise SPL token
        val startTime: Long,
        var status: RoundStatus = RoundStatus.COLLECTING,
        val participants: MutableList<Participant> = mutableListOf()
    ) {
        /**
         * Current number of participants.
         */
        val participantCount: Int get() = participants.size
        
        /**
         * Whether the round has enough participants.
         */
        val hasQuorum: Boolean get() = participants.size >= config.minParticipants
        
        /**
         * Whether the round can accept more participants.
         */
        val canJoin: Boolean get() = 
            status == RoundStatus.COLLECTING && 
            participants.size < config.maxParticipants
        
        /**
         * Check if the round has timed out.
         */
        fun isTimedOut(): Boolean {
            val elapsed = (System.currentTimeMillis() - startTime) / 1000
            return elapsed > config.timeoutSeconds
        }
        
        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is MixingRound) return false
            return id.contentEquals(other.id)
        }
        
        override fun hashCode(): Int = id.contentHashCode()
    }
    
    /**
     * Coordinator for managing mixing rounds.
     *
     * A trusted, in-memory, single-process coordinator. It sees which input registered which
     * commitment and which output each commitment reveals, so it knows the complete mixing
     * mapping; participants must trust it not to disclose that mapping. Rounds are lost when the
     * process exits.
     */
    class Coordinator {
        private val activeRounds = ConcurrentHashMap<String, MixingRound>()
        
        /**
         * Creates a new mixing round.
         */
        fun createRound(
            config: RoundConfig,
            tokenMint: Pubkey? = null
        ): MixingRound {
            val id = ByteArray(32)
            random.nextBytes(id)
            
            val round = MixingRound(
                id = id,
                config = config,
                tokenMint = tokenMint,
                startTime = System.currentTimeMillis()
            )
            
            activeRounds[id.toHexString()] = round
            return round
        }
        
        /**
         * Gets an active round by ID.
         */
        fun getRound(id: ByteArray): MixingRound? {
            return activeRounds[id.toHexString()]
        }
        
        /**
         * Lists active rounds that can be joined.
         */
        fun listJoinableRounds(
            tokenMint: Pubkey? = null,
            amount: Long? = null
        ): List<MixingRound> {
            return activeRounds.values.filter { round ->
                round.canJoin &&
                (tokenMint == null || round.tokenMint == tokenMint) &&
                (amount == null || round.config.fixedAmount == amount)
            }
        }
        
        /**
         * Advances a round to the next status.
         */
        fun advanceRound(roundId: ByteArray): RoundStatus {
            val round = getRound(roundId) ?: return RoundStatus.FAILED
            
            round.status = when (round.status) {
                RoundStatus.COLLECTING -> {
                    if (round.hasQuorum) RoundStatus.COMMITTED
                    else if (round.isTimedOut()) RoundStatus.FAILED
                    else RoundStatus.COLLECTING
                }
                RoundStatus.COMMITTED -> RoundStatus.REVEALING
                RoundStatus.REVEALING -> {
                    val allRevealed = round.participants.all { it.revealedOutput != null }
                    if (allRevealed) RoundStatus.SIGNING
                    else if (round.isTimedOut()) RoundStatus.FAILED
                    else RoundStatus.REVEALING
                }
                RoundStatus.SIGNING -> {
                    val allSigned = round.participants.all { it.signature != null }
                    if (allSigned) RoundStatus.EXECUTED
                    else if (round.isTimedOut()) RoundStatus.FAILED
                    else RoundStatus.SIGNING
                }
                else -> round.status
            }
            
            return round.status
        }
    }
    
    // ========================================================================
    // Participant Operations
    // ========================================================================
    
    /**
     * Data for joining a mixing round.
     */
    data class JoinData(
        val commitment: ByteArray,
        val blinding: ByteArray,
        val outputPubkey: Pubkey
    )
    
    /**
     * Creates commitment for joining a mixing round.
     * 
     * @param outputPubkey The destination pubkey for mixed funds
     * @return JoinData containing commitment and blinding factor
     */
    fun createCommitment(outputPubkey: Pubkey): JoinData {
        val blinding = ByteArray(32)
        random.nextBytes(blinding)
        
        val commitment = computeCommitment(outputPubkey, blinding)
        
        return JoinData(
            commitment = commitment,
            blinding = blinding,
            outputPubkey = outputPubkey
        )
    }
    
    /**
     * Joins a mixing round with commitment.
     */
    fun joinRound(
        round: MixingRound,
        inputPubkey: Pubkey,
        commitment: ByteArray
    ): Boolean {
        if (!round.canJoin) return false
        
        // Check for duplicate commitment
        if (round.participants.any { it.commitment.contentEquals(commitment) }) {
            return false
        }
        
        round.participants.add(
            Participant(
                commitment = commitment,
                inputAmount = round.config.fixedAmount,
                inputPubkey = inputPubkey
            )
        )
        
        return true
    }
    
    /**
     * Reveals the output for a committed participant.
     */
    fun revealOutput(
        round: MixingRound,
        commitment: ByteArray,
        outputPubkey: Pubkey,
        blinding: ByteArray
    ): Boolean {
        if (round.status != RoundStatus.REVEALING) return false
        
        // Verify commitment matches
        val expectedCommitment = computeCommitment(outputPubkey, blinding)
        if (!expectedCommitment.contentEquals(commitment)) {
            return false
        }
        
        val participant = round.participants.find { 
            it.commitment.contentEquals(commitment) 
        } ?: return false
        
        // Update participant with revealed data
        val index = round.participants.indexOf(participant)
        round.participants[index] = participant.copy(
            revealedOutput = outputPubkey,
            revealedBlinding = blinding
        )
        
        return true
    }
    
    /**
     * Return the shuffled outputs used when the coordinator builds the
     * mixing transaction.
     *
     * The shuffle MUST use a cryptographically secure PRNG: any deterministic
     * shuffle keyed on a public value (like the round id) lets observers
     * re-derive the input-to-output mapping and defeats the mixing. This
     * implementation reads from `SecureRandom`, which on the JVM pulls from the
     * OS entropy pool, so the permutation cannot be reproduced by anyone outside
     * the coordinator. The coordinator itself already knows the mapping (see
     * [Coordinator]). Each call draws a new permutation.
     */
    fun getShuffledOutputs(round: MixingRound): List<Pubkey>? {
        if (round.status != RoundStatus.SIGNING) return null

        val outputs = round.participants.mapNotNull { it.revealedOutput }
        if (outputs.size != round.participants.size) return null

        return outputs.shuffled(java.security.SecureRandom())
    }
    
    // ========================================================================
    // Transaction Building
    // ========================================================================
    
    /**
     * Description of a mix: the inputs, the shuffled outputs, the total fee and the mint.
     *
     * [serialize] gives a compact byte layout of these fields for signing or transport. It is not
     * the instruction format of any deployed Solana program; turning a mix into a transaction
     * (every input as a signer, one transfer per output) is left to the caller.
     */
    data class MixInstruction(
        val inputs: List<Pair<Pubkey, Long>>,  // (pubkey, amount)
        val outputs: List<Pair<Pubkey, Long>>, // (pubkey, amount) - shuffled
        val fee: Long,
        val tokenMint: Pubkey?
    ) {
        /**
         * Serialize for transaction.
         */
        fun serialize(): ByteArray {
            val size = 4 + inputs.size * 40 + 4 + outputs.size * 40 + 8 + 33
            val buffer = ByteArray(size)
            var offset = 0
            
            // Inputs
            writeU32LE(buffer, offset, inputs.size)
            offset += 4
            for ((pubkey, amount) in inputs) {
                System.arraycopy(pubkey.bytes, 0, buffer, offset, 32)
                offset += 32
                writeU64LE(buffer, offset, amount)
                offset += 8
            }
            
            // Outputs (shuffled)
            writeU32LE(buffer, offset, outputs.size)
            offset += 4
            for ((pubkey, amount) in outputs) {
                System.arraycopy(pubkey.bytes, 0, buffer, offset, 32)
                offset += 32
                writeU64LE(buffer, offset, amount)
                offset += 8
            }
            
            // Fee
            writeU64LE(buffer, offset, fee)
            offset += 8
            
            // Token mint
            if (tokenMint != null) {
                buffer[offset++] = 1
                System.arraycopy(tokenMint.bytes, 0, buffer, offset, 32)
            } else {
                buffer[offset] = 0
            }
            
            return buffer
        }
        
        private fun writeU32LE(buffer: ByteArray, offset: Int, value: Int) {
            buffer[offset] = (value and 0xFF).toByte()
            buffer[offset + 1] = ((value shr 8) and 0xFF).toByte()
            buffer[offset + 2] = ((value shr 16) and 0xFF).toByte()
            buffer[offset + 3] = ((value shr 24) and 0xFF).toByte()
        }
        
        private fun writeU64LE(buffer: ByteArray, offset: Int, value: Long) {
            for (i in 0 until 8) {
                buffer[offset + i] = ((value shr (i * 8)) and 0xFF).toByte()
            }
        }
    }
    
    /**
     * Builds the mixing transaction.
     */
    fun buildMixTransaction(round: MixingRound): MixInstruction? {
        if (round.status != RoundStatus.SIGNING) return null
        
        val shuffledOutputs = getShuffledOutputs(round) ?: return null
        
        val outputAmount = round.config.fixedAmount - round.config.feePerParticipant
        
        return MixInstruction(
            inputs = round.participants.map { it.inputPubkey to it.inputAmount },
            outputs = shuffledOutputs.map { it to outputAmount },
            fee = round.config.feePerParticipant * round.participants.size,
            tokenMint = round.tokenMint
        )
    }
    
    // ========================================================================
    // Internal Helpers
    // ========================================================================
    
    private fun computeCommitment(output: Pubkey, blinding: ByteArray): ByteArray {
        val data = DOMAIN_SEPARATOR.toByteArray() + "commit".toByteArray() + output.bytes + blinding
        return sha256(data)
    }
    
    private fun sha256(data: ByteArray): ByteArray {
        val digest = MessageDigest.getInstance("SHA-256")
        return digest.digest(data)
    }
    
    private fun ByteArray.toHexString(): String {
        return joinToString("") { "%02x".format(it) }
    }
}

/**
 * Extension function to create a mixing round easily.
 */
fun Long.createMixingRound(
    minParticipants: Int = 3,
    tokenMint: Pubkey? = null
): MixingPool.MixingRound {
    val coordinator = MixingPool.Coordinator()
    return coordinator.createRound(
        MixingPool.RoundConfig(
            minParticipants = minParticipants,
            fixedAmount = this
        ),
        tokenMint
    )
}

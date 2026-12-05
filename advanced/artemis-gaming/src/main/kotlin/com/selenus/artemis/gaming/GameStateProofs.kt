package com.selenus.artemis.gaming

import com.selenus.artemis.runtime.Pubkey
import java.security.MessageDigest

/**
 * Artemis Game State Proofs
 *
 * Commitments to game state, signed state transitions and Merkle proofs of state entries, for
 * games that run off chain and settle or resolve disputes with evidence.
 *
 * What is checked cryptographically:
 * - [ProofType.SIGNATURE][TransitionProof.ProofType.SIGNATURE]: Ed25519 signatures over
 *   [transitionMessage] from every required signer.
 * - [ProofType.ORACLE][TransitionProof.ProofType.ORACLE]: an Ed25519 signature over
 *   [transitionMessage] from an oracle key the verifier supplies.
 * - [ProofType.MERKLE][TransitionProof.ProofType.MERKLE]: inclusion of the action's entry in the
 *   post-transition state tree ([buildStateTree]).
 * - Re-execution: [verifyByReplay] recomputes a transition with the deterministic [nextState].
 *
 * What is not: game rules beyond [nextState], timeouts (they need an agreed deadline and a trusted
 * clock) and anything an on-chain program would have to enforce. Those checks return false rather
 * than accept unverified data. Nothing here is submitted to or verified by a Solana program.
 *
 * Use Cases:
 * - Turn-based strategy games
 * - Card games
 * - Competitive gaming with dispute resolution
 */
object GameStateProofs {

    private const val DOMAIN_SEPARATOR = "artemis:state:v1"

    /** Size of one SIGNATURE proof entry: signer public key (32) || Ed25519 signature (64). */
    const val SIGNATURE_ENTRY_SIZE = 96

    private const val LEAF_PREFIX: Byte = 0x00
    private const val NODE_PREFIX: Byte = 0x01

    // ========================================================================
    // Game State Representation
    // ========================================================================

    /**
     * A game state with cryptographic commitment.
     */
    data class GameState(
        val stateHash: ByteArray,     // computeHash() of this state
        val nonce: Long,              // Monotonically increasing
        val timestamp: Long,
        val players: List<Pubkey>,
        val data: Map<String, ByteArray> // Key-value state
    ) {
        /**
         * Compute the commitment hash for this state: SHA-256 over the domain, nonce, timestamp,
         * players and the entries sorted by key, every variable-length field length-prefixed.
         */
        fun computeHash(): ByteArray {
            val digest = MessageDigest.getInstance("SHA-256")
            digest.update(DOMAIN_SEPARATOR.toByteArray())
            digest.update("state".toByteArray())
            digest.update(nonce.toByteArray())
            digest.update(timestamp.toByteArray())
            digest.update(players.size.toU32())
            for (player in players) digest.update(player.bytes)
            digest.update(data.size.toU32())
            for ((key, value) in data.entries.sortedBy { it.key }) {
                val keyBytes = key.toByteArray()
                digest.update(keyBytes.size.toU32())
                digest.update(keyBytes)
                digest.update(value.size.toU32())
                digest.update(value)
            }
            return digest.digest()
        }

        /**
         * Update a state value and return new state, stamped with the current time.
         */
        fun update(key: String, value: ByteArray): GameState =
            update(key, value, System.currentTimeMillis())

        /**
         * Update a state value and return new state with the given timestamp.
         */
        fun update(key: String, value: ByteArray, timestamp: Long): GameState {
            val newData = data.toMutableMap()
            newData[key] = value

            val newState = copy(
                data = newData,
                nonce = nonce + 1,
                timestamp = timestamp
            )

            return newState.copy(stateHash = newState.computeHash())
        }

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is GameState) return false
            return stateHash.contentEquals(other.stateHash) && nonce == other.nonce
        }

        override fun hashCode(): Int = stateHash.contentHashCode() + nonce.hashCode()
    }

    /**
     * A state transition with proof.
     */
    data class StateTransition(
        val fromState: ByteArray,     // Hash of previous state
        val toState: ByteArray,       // Hash of new state
        val action: GameAction,
        val signatures: List<ByteArray>, // Signatures carried in the proof, for reference
        val proof: TransitionProof
    ) {
        /**
         * Verify the transition with the acting player as the only required signer.
         */
        fun isValid(): Boolean {
            return proof.verify(fromState, toState, action)
        }

        /**
         * Verify the transition requiring a signature from each of [requiredSigners].
         */
        fun isValid(requiredSigners: Collection<Pubkey>): Boolean {
            return proof.verify(fromState, toState, action, requiredSigners)
        }
    }

    /**
     * An action that causes a state transition.
     */
    data class GameAction(
        val actionType: ActionType,
        val player: Pubkey,
        val data: ByteArray,
        val timestamp: Long,
        val nonce: Long
    ) {
        enum class ActionType {
            MOVE,           // Player move
            ATTACK,         // Combat action
            TRADE,          // Asset exchange
            FOLD,           // Forfeit/pass
            REVEAL,         // Reveal hidden info
            CHECKPOINT,     // State checkpoint
            DISPUTE,        // Dispute resolution
            FINALIZE        // End game
        }

        fun hash(): ByteArray {
            return sha256(
                DOMAIN_SEPARATOR.toByteArray() +
                "action".toByteArray() +
                actionType.ordinal.toByte() +
                player.bytes +
                data +
                timestamp.toByteArray() +
                nonce.toByteArray()
            )
        }
    }

    /**
     * Proof of valid state transition.
     *
     * Encodings of [data] by [proofType]:
     * - SIGNATURE: one or more entries of signer public key (32 bytes) || Ed25519 signature
     *   (64 bytes) over [transitionMessage]; see [signatureProof].
     * - ORACLE: one 64-byte Ed25519 signature over [transitionMessage] by the oracle key passed to
     *   [verify].
     * - MERKLE: u16 LE key length || key (UTF-8) || u8 sibling count || 32-byte siblings, leaf to
     *   root; see [merkleProof]. The leaf is the entry (key, action.data) and the root is toState.
     * - COMPUTATION and TIMEOUT: not checked by [verify]; see there.
     */
    data class TransitionProof(
        val proofType: ProofType,
        val data: ByteArray
    ) {
        enum class ProofType {
            SIGNATURE,      // Signed by the required parties
            MERKLE,         // Merkle proof of inclusion
            COMPUTATION,    // Proven by re-execution (verifyByReplay)
            TIMEOUT,        // Timeout-based (player didn't respond)
            ORACLE          // Oracle-verified
        }

        /**
         * Verify the proof for the transition fromState -> toState caused by [action].
         *
         * - SIGNATURE: true when every entry's signature is valid, no signer appears twice and every
         *   key in [requiredSigners] has signed.
         * - ORACLE: true when [data] is a valid signature by [oracle]; false if [oracle] is null.
         * - MERKLE: true when the entry (key, action.data) is in the state tree whose root is toState.
         *   Says nothing about fromState.
         * - COMPUTATION: always false. Re-executing a transition needs the full previous state,
         *   which the two hashes do not contain; use [verifyByReplay].
         * - TIMEOUT: always false. Whether a player timed out depends on the agreed deadline and a
         *   trusted clock (for example a slot checked by a program), not on bytes the claimant
         *   supplies.
         */
        fun verify(
            fromState: ByteArray,
            toState: ByteArray,
            action: GameAction,
            requiredSigners: Collection<Pubkey> = listOf(action.player),
            oracle: Pubkey? = null
        ): Boolean {
            return when (proofType) {
                ProofType.SIGNATURE -> verifySignatureProof(fromState, toState, action, data, requiredSigners)
                ProofType.MERKLE -> verifyMerkleProof(toState, action, data)
                ProofType.COMPUTATION -> false
                ProofType.TIMEOUT -> false
                ProofType.ORACLE -> verifyOracleProof(fromState, toState, action, data, oracle)
            }
        }

        private fun verifySignatureProof(
            fromState: ByteArray,
            toState: ByteArray,
            action: GameAction,
            proofData: ByteArray,
            requiredSigners: Collection<Pubkey>
        ): Boolean {
            if (requiredSigners.isEmpty()) return false
            if (proofData.isEmpty() || proofData.size % SIGNATURE_ENTRY_SIZE != 0) return false
            val message = transitionMessage(fromState, toState, action)
            val signers = HashSet<Pubkey>()
            for (offset in proofData.indices step SIGNATURE_ENTRY_SIZE) {
                val signer = Pubkey(proofData.copyOfRange(offset, offset + 32))
                val signature = proofData.copyOfRange(offset + 32, offset + SIGNATURE_ENTRY_SIZE)
                if (!signers.add(signer)) return false
                if (!signer.verify(signature, message)) return false
            }
            return requiredSigners.all { it in signers }
        }

        private fun verifyMerkleProof(
            toState: ByteArray,
            action: GameAction,
            proofData: ByteArray
        ): Boolean {
            val parsed = parseMerkleProof(proofData) ?: return false
            return verifyStateEntry(toState, parsed.first, action.data, parsed.second)
        }

        private fun verifyOracleProof(
            fromState: ByteArray,
            toState: ByteArray,
            action: GameAction,
            proofData: ByteArray,
            oracle: Pubkey?
        ): Boolean {
            if (oracle == null || proofData.size != 64) return false
            return oracle.verify(proofData, transitionMessage(fromState, toState, action))
        }
    }

    /**
     * The 32-byte message signers sign for a transition: SHA-256 of the domain, the length-prefixed
     * from and to state hashes, and [GameAction.hash].
     */
    fun transitionMessage(fromState: ByteArray, toState: ByteArray, action: GameAction): ByteArray {
        val digest = MessageDigest.getInstance("SHA-256")
        digest.update(DOMAIN_SEPARATOR.toByteArray())
        digest.update("transition".toByteArray())
        digest.update(fromState.size.toU32())
        digest.update(fromState)
        digest.update(toState.size.toU32())
        digest.update(toState)
        digest.update(action.hash())
        return digest.digest()
    }

    /**
     * Builds a SIGNATURE proof from (signer, signature) pairs.
     */
    fun signatureProof(signatures: List<Pair<Pubkey, ByteArray>>): TransitionProof {
        require(signatures.isNotEmpty()) { "At least one signature is required" }
        val data = ByteArray(signatures.size * SIGNATURE_ENTRY_SIZE)
        signatures.forEachIndexed { i, (signer, signature) ->
            require(signature.size == 64) { "Ed25519 signatures are 64 bytes" }
            System.arraycopy(signer.bytes, 0, data, i * SIGNATURE_ENTRY_SIZE, 32)
            System.arraycopy(signature, 0, data, i * SIGNATURE_ENTRY_SIZE + 32, 64)
        }
        return TransitionProof(TransitionProof.ProofType.SIGNATURE, data)
    }

    // ========================================================================
    // Deterministic Transitions
    // ========================================================================

    /**
     * The state that [action] produces from [state]. Deterministic: the new state's timestamp is
     * the action's timestamp, so every party computes the same hash and can sign it.
     *
     * MOVE, ATTACK and TRADE write the action data under "lastMove", "combat" and "trade"; other
     * actions only advance the nonce and timestamp.
     */
    fun nextState(state: GameState, action: GameAction): GameState {
        return when (action.actionType) {
            GameAction.ActionType.MOVE -> state.update("lastMove", action.data, action.timestamp)
            GameAction.ActionType.ATTACK -> state.update("combat", action.data, action.timestamp)
            GameAction.ActionType.TRADE -> state.update("trade", action.data, action.timestamp)
            else -> state.copy(
                nonce = state.nonce + 1,
                timestamp = action.timestamp
            ).let { it.copy(stateHash = it.computeHash()) }
        }
    }

    /**
     * Verifies a transition by re-executing it: [previousState] must hash to the transition's
     * fromState, and [nextState] of it under the transition's action must hash to its toState.
     */
    fun verifyByReplay(previousState: GameState, transition: StateTransition): Boolean {
        if (!previousState.computeHash().contentEquals(transition.fromState)) return false
        return nextState(previousState, transition.action).stateHash.contentEquals(transition.toState)
    }

    // ========================================================================
    // State Channel Operations
    // ========================================================================

    /**
     * An off-chain state channel in which every player signs every transition.
     *
     * The channel keeps state in memory; it does not open, settle or dispute anything on chain.
     */
    class StateChannel(
        val channelId: ByteArray,
        val players: List<Pubkey>,
        val timeoutBlocks: Long = 100
    ) {
        private var currentState: GameState
        private val transitions = mutableListOf<StateTransition>()
        private val checkpoints = mutableListOf<Checkpoint>()
        private var transitionsAtLastCheckpoint = 0

        init {
            require(players.isNotEmpty()) { "A channel needs at least one player" }
            // Initialize with empty state
            currentState = GameState(
                stateHash = ByteArray(32),
                nonce = 0,
                timestamp = System.currentTimeMillis(),
                players = players,
                data = emptyMap()
            )
            currentState = currentState.copy(stateHash = currentState.computeHash())
        }

        /**
         * The message every player must sign for [action] to be applied next: the
         * [transitionMessage] from the current state to [nextState] of it.
         */
        fun signingMessage(action: GameAction): ByteArray =
            transitionMessage(currentState.stateHash, nextState(currentState, action).stateHash, action)

        /**
         * Apply an action and record the transition.
         *
         * @param signatures one Ed25519 signature over [signingMessage] per player, in [players] order
         * @throws IllegalArgumentException if any player's signature is missing or invalid
         */
        fun applyAction(
            action: GameAction,
            signatures: List<ByteArray>
        ): StateTransition {
            require(signatures.size == players.size) { "Expected one signature per player" }
            val fromHash = currentState.stateHash
            val newState = nextState(currentState, action)
            val proof = signatureProof(players.zip(signatures))
            require(proof.verify(fromHash, newState.stateHash, action, players)) {
                "Every channel player must sign the transition"
            }

            val transition = StateTransition(
                fromState = fromHash,
                toState = newState.stateHash,
                action = action,
                signatures = signatures.map { it.copyOf() },
                proof = proof
            )

            currentState = newState
            transitions.add(transition)

            return transition
        }

        /**
         * Create an unsigned checkpoint of the current state. To submit it, collect each player's
         * signature over the serialized checkpoint and return a copy with [Checkpoint.signatures]
         * filled in.
         */
        fun checkpoint(): Checkpoint {
            val cp = Checkpoint(
                channelId = channelId,
                stateHash = currentState.stateHash,
                nonce = currentState.nonce,
                timestamp = System.currentTimeMillis(),
                signatures = emptyList()
            )
            checkpoints.add(cp)
            transitionsAtLastCheckpoint = transitions.size
            return cp
        }

        /**
         * Get the latest state.
         */
        fun getCurrentState(): GameState = currentState

        /**
         * Get all transitions applied since the last checkpoint.
         */
        fun getTransitionsSinceCheckpoint(): List<StateTransition> {
            return transitions.drop(transitionsAtLastCheckpoint)
        }
    }

    /**
     * A checkpoint for on-chain finalization.
     */
    data class Checkpoint(
        val channelId: ByteArray,
        val stateHash: ByteArray,
        val nonce: Long,
        val timestamp: Long,
        val signatures: List<ByteArray>
    ) {
        /**
         * Serialize for on-chain submission.
         */
        fun serialize(): ByteArray {
            val sigSize = signatures.sumOf { it.size }
            val size = 32 + 32 + 8 + 8 + 4 + sigSize
            val buffer = ByteArray(size)
            var offset = 0

            System.arraycopy(channelId, 0, buffer, offset, 32)
            offset += 32

            System.arraycopy(stateHash, 0, buffer, offset, 32)
            offset += 32

            writeLongLE(buffer, offset, nonce)
            offset += 8

            writeLongLE(buffer, offset, timestamp)
            offset += 8

            writeIntLE(buffer, offset, signatures.size)
            offset += 4

            for (sig in signatures) {
                System.arraycopy(sig, 0, buffer, offset, sig.size)
                offset += sig.size
            }

            return buffer
        }

        private fun writeLongLE(buffer: ByteArray, offset: Int, value: Long) {
            for (i in 0 until 8) {
                buffer[offset + i] = ((value shr (i * 8)) and 0xFF).toByte()
            }
        }

        private fun writeIntLE(buffer: ByteArray, offset: Int, value: Int) {
            buffer[offset] = (value and 0xFF).toByte()
            buffer[offset + 1] = ((value shr 8) and 0xFF).toByte()
            buffer[offset + 2] = ((value shr 16) and 0xFF).toByte()
            buffer[offset + 3] = ((value shr 24) and 0xFF).toByte()
        }

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is Checkpoint) return false
            return channelId.contentEquals(other.channelId) && nonce == other.nonce
        }

        override fun hashCode(): Int = channelId.contentHashCode() + nonce.hashCode()
    }

    // ========================================================================
    // Fraud Proofs
    // ========================================================================

    /**
     * A fraud proof for disputing a state transition.
     *
     * [correctFromState] must be the full state the disputed transition starts from (its hash must
     * equal the transition's fromState); [verify] returns false otherwise, because the accuser could
     * otherwise pick any state. [evidence] is free-form context and is never trusted by [verify].
     *
     * @property conflictingTransition a second transition by the same player, for DOUBLE_SPEND
     */
    data class FraudProof(
        val invalidTransition: StateTransition,
        val correctFromState: GameState,
        val evidence: ByteArray,
        val disputeType: DisputeType,
        val conflictingTransition: StateTransition? = null
    ) {
        enum class DisputeType {
            INVALID_SIGNATURE,   // Signature doesn't match
            INVALID_MOVE,        // Move violates game rules
            INVALID_STATE,       // State hash mismatch
            DOUBLE_SPEND,        // Two signed successors of the same state
            TIMEOUT_VIOLATION    // Action after timeout
        }

        /**
         * Verify the fraud proof.
         *
         * - INVALID_SIGNATURE: the transition carries a SIGNATURE proof that does not verify with
         *   every player of [correctFromState] as a required signer.
         * - INVALID_STATE: re-executing the action on [correctFromState] does not give the
         *   transition's toState.
         * - DOUBLE_SPEND: [conflictingTransition] starts from the same state, leads to a different
         *   state, and both carry valid signatures by the acting player.
         * - INVALID_MOVE: always false; game rules beyond [nextState] are not known here.
         * - TIMEOUT_VIOLATION: always false; deadlines need an agreed clock, not accuser evidence.
         */
        fun verify(): Boolean {
            if (!correctFromState.computeHash().contentEquals(invalidTransition.fromState)) return false
            return when (disputeType) {
                DisputeType.INVALID_SIGNATURE -> verifyInvalidSignature()
                DisputeType.INVALID_MOVE -> false
                DisputeType.INVALID_STATE -> verifyInvalidState()
                DisputeType.DOUBLE_SPEND -> verifyDoubleSpend()
                DisputeType.TIMEOUT_VIOLATION -> false
            }
        }

        private fun verifyInvalidSignature(): Boolean {
            if (invalidTransition.proof.proofType != TransitionProof.ProofType.SIGNATURE) return false
            return !invalidTransition.isValid(correctFromState.players)
        }

        private fun verifyInvalidState(): Boolean {
            return !verifyByReplay(correctFromState, invalidTransition)
        }

        private fun verifyDoubleSpend(): Boolean {
            val other = conflictingTransition ?: return false
            val player = invalidTransition.action.player
            if (other.action.player != player) return false
            if (!other.fromState.contentEquals(invalidTransition.fromState)) return false
            if (other.toState.contentEquals(invalidTransition.toState)) return false
            if (invalidTransition.proof.proofType != TransitionProof.ProofType.SIGNATURE) return false
            if (other.proof.proofType != TransitionProof.ProofType.SIGNATURE) return false
            return invalidTransition.isValid(listOf(player)) && other.isValid(listOf(player))
        }
    }

    /**
     * Create a fraud proof for an invalid transition.
     */
    fun createFraudProof(
        invalidTransition: StateTransition,
        correctState: GameState,
        disputeType: FraudProof.DisputeType,
        conflictingTransition: StateTransition? = null
    ): FraudProof {
        val evidence = when (disputeType) {
            FraudProof.DisputeType.INVALID_STATE -> {
                correctState.stateHash + invalidTransition.fromState
            }
            else -> correctState.stateHash
        }

        return FraudProof(
            invalidTransition = invalidTransition,
            correctFromState = correctState,
            evidence = evidence,
            disputeType = disputeType,
            conflictingTransition = conflictingTransition
        )
    }

    // ========================================================================
    // Merkle State Tree
    // ========================================================================

    /**
     * Build a Merkle tree from game state entries and return its 32-byte root.
     *
     * Leaves are SHA-256(0x00 || u32 LE key length || key UTF-8 || value), one per entry, in key
     * order. A parent is SHA-256(0x01 || min(a, b) || max(a, b)) with the children ordered
     * bytewise, so proofs need no left/right flags. A node without a sibling moves up a level
     * unchanged. The 0x00 / 0x01 prefixes keep leaves and inner nodes apart. An empty map has
     * the all-zero root.
     */
    fun buildStateTree(entries: Map<String, ByteArray>): ByteArray {
        if (entries.isEmpty()) return ByteArray(32)
        var level = entries.entries
            .sortedBy { it.key }
            .map { (k, v) -> leafHash(k, v) }
        while (level.size > 1) level = nextLevel(level)
        return level[0]
    }

    /**
     * Generate a Merkle proof for a state entry: the sibling hashes from the leaf to the root.
     * Empty if [key] is absent (and for a one-entry tree, whose root is the leaf).
     */
    fun generateStateProof(
        entries: Map<String, ByteArray>,
        key: String
    ): List<ByteArray> {
        val sortedEntries = entries.entries.sortedBy { it.key }
        var index = sortedEntries.indexOfFirst { it.key == key }
        if (index == -1) return emptyList()

        var level = sortedEntries.map { (k, v) -> leafHash(k, v) }
        val proof = mutableListOf<ByteArray>()
        while (level.size > 1) {
            val sibling = if (index % 2 == 0) index + 1 else index - 1
            if (sibling < level.size) proof.add(level[sibling])
            level = nextLevel(level)
            index /= 2
        }
        return proof
    }

    /**
     * Verify a state entry against the Merkle root of [buildStateTree].
     */
    fun verifyStateEntry(
        root: ByteArray,
        key: String,
        value: ByteArray,
        proof: List<ByteArray>
    ): Boolean {
        if (root.size != 32 || proof.any { it.size != 32 }) return false
        var computed = leafHash(key, value)
        for (sibling in proof) computed = nodeHash(computed, sibling)
        return MessageDigest.isEqual(computed, root)
    }

    /**
     * Encodes a MERKLE [TransitionProof] for the entry under [key]: u16 LE key length, key UTF-8,
     * u8 sibling count, then the siblings from [generateStateProof].
     */
    fun merkleProof(key: String, siblings: List<ByteArray>): TransitionProof {
        val keyBytes = key.toByteArray()
        require(keyBytes.size <= 0xFFFF) { "Key too long" }
        require(siblings.size <= 0xFF) { "Too many siblings" }
        require(siblings.all { it.size == 32 }) { "Siblings are 32-byte hashes" }
        val data = ByteArray(2 + keyBytes.size + 1 + siblings.size * 32)
        data[0] = (keyBytes.size and 0xFF).toByte()
        data[1] = ((keyBytes.size shr 8) and 0xFF).toByte()
        System.arraycopy(keyBytes, 0, data, 2, keyBytes.size)
        data[2 + keyBytes.size] = siblings.size.toByte()
        siblings.forEachIndexed { i, sibling ->
            System.arraycopy(sibling, 0, data, 3 + keyBytes.size + i * 32, 32)
        }
        return TransitionProof(TransitionProof.ProofType.MERKLE, data)
    }

    // ========================================================================
    // Internal Helpers
    // ========================================================================

    private fun parseMerkleProof(data: ByteArray): Pair<String, List<ByteArray>>? {
        if (data.size < 3) return null
        val keyLength = (data[0].toInt() and 0xFF) or ((data[1].toInt() and 0xFF) shl 8)
        if (data.size < 2 + keyLength + 1) return null
        val key = String(data, 2, keyLength, Charsets.UTF_8)
        val count = data[2 + keyLength].toInt() and 0xFF
        val start = 3 + keyLength
        if (data.size != start + count * 32) return null
        val siblings = (0 until count).map { data.copyOfRange(start + it * 32, start + (it + 1) * 32) }
        return key to siblings
    }

    private fun leafHash(key: String, value: ByteArray): ByteArray {
        val keyBytes = key.toByteArray()
        val digest = MessageDigest.getInstance("SHA-256")
        digest.update(LEAF_PREFIX)
        digest.update(keyBytes.size.toU32())
        digest.update(keyBytes)
        digest.update(value)
        return digest.digest()
    }

    private fun nodeHash(a: ByteArray, b: ByteArray): ByteArray {
        val digest = MessageDigest.getInstance("SHA-256")
        digest.update(NODE_PREFIX)
        if (compare(a, b) <= 0) {
            digest.update(a)
            digest.update(b)
        } else {
            digest.update(b)
            digest.update(a)
        }
        return digest.digest()
    }

    private fun nextLevel(level: List<ByteArray>): List<ByteArray> {
        val next = ArrayList<ByteArray>((level.size + 1) / 2)
        for (i in level.indices step 2) {
            next.add(if (i + 1 < level.size) nodeHash(level[i], level[i + 1]) else level[i])
        }
        return next
    }

    private fun compare(a: ByteArray, b: ByteArray): Int {
        for (i in a.indices) {
            val av = a[i].toInt() and 0xFF
            val bv = b[i].toInt() and 0xFF
            if (av != bv) return av - bv
        }
        return 0
    }

    private fun sha256(data: ByteArray): ByteArray {
        val digest = MessageDigest.getInstance("SHA-256")
        return digest.digest(data)
    }

    private fun Long.toByteArray(): ByteArray {
        return ByteArray(8) { i -> ((this shr (i * 8)) and 0xFF).toByte() }
    }

    private fun Int.toU32(): ByteArray = byteArrayOf(
        (this and 0xFF).toByte(),
        ((this shr 8) and 0xFF).toByte(),
        ((this shr 16) and 0xFF).toByte(),
        ((this shr 24) and 0xFF).toByte()
    )

    /**
     * Create a state channel for a session.
     */
    fun createChannelForSession(
        sessionId: String,
        players: List<Pubkey>,
        timeoutBlocks: Long = 100
    ): StateChannel {
        val channelId = sha256(sessionId.toByteArray())
        return StateChannel(
            channelId = channelId,
            players = players,
            timeoutBlocks = timeoutBlocks
        )
    }

    private fun String.toByteArray(): ByteArray = this.encodeToByteArray()
}

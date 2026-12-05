package com.selenus.artemis.gaming

import com.selenus.artemis.gaming.GameStateProofs.FraudProof
import com.selenus.artemis.gaming.GameStateProofs.GameAction
import com.selenus.artemis.gaming.GameStateProofs.TransitionProof
import com.selenus.artemis.runtime.Keypair
import org.junit.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class GameStateProofsTest {

    private fun seed(n: Int): ByteArray = ByteArray(32) { n.toByte() }

    private val alice = Keypair.fromSeed(seed(1))
    private val bob = Keypair.fromSeed(seed(2))
    private val mallory = Keypair.fromSeed(seed(3))

    private val fromState = ByteArray(32) { 7 }
    private val toState = ByteArray(32) { 8 }
    private val action = GameAction(GameAction.ActionType.MOVE, alice.publicKey, byteArrayOf(1, 2, 3), 1_000L, 1L)

    private fun signedBy(vararg signers: Keypair, to: ByteArray = toState): TransitionProof {
        val message = GameStateProofs.transitionMessage(fromState, to, action)
        return GameStateProofs.signatureProof(signers.map { it.publicKey to it.sign(message) })
    }

    // ==================== Signature proofs ====================

    @Test
    fun `signature proof accepts a real signature`() {
        assertTrue(signedBy(alice).verify(fromState, toState, action))
    }

    @Test
    fun `signature proof rejects a 64 byte garbage proof`() {
        val garbage = TransitionProof(TransitionProof.ProofType.SIGNATURE, ByteArray(64) { 0x5A })
        assertFalse(garbage.verify(fromState, toState, action))
        assertFalse(TransitionProof(TransitionProof.ProofType.SIGNATURE, ByteArray(64)).verify(fromState, toState, action))
    }

    @Test
    fun `signature proof rejects a garbage signature in a well formed entry`() {
        val proof = GameStateProofs.signatureProof(listOf(alice.publicKey to ByteArray(64) { 0x5A }))
        assertFalse(proof.verify(fromState, toState, action))
    }

    @Test
    fun `signature proof rejects a signature over another transition`() {
        val otherTo = ByteArray(32) { 9 }
        assertFalse(signedBy(alice, to = otherTo).verify(fromState, toState, action))
        assertFalse(signedBy(alice).verify(fromState, otherTo, action))
        assertFalse(signedBy(alice).verify(fromState, toState, action.copy(data = byteArrayOf(4))))
    }

    @Test
    fun `signature proof requires every required signer`() {
        assertFalse(signedBy(mallory).verify(fromState, toState, action))
        val both = listOf(alice.publicKey, bob.publicKey)
        assertFalse(signedBy(alice).verify(fromState, toState, action, both))
        assertTrue(signedBy(alice, bob).verify(fromState, toState, action, both))
        assertFalse(signedBy(alice, alice).verify(fromState, toState, action))
        assertFalse(signedBy(alice).verify(fromState, toState, action, emptyList()))
    }

    @Test
    fun `oracle proof needs the trusted oracle key`() {
        val message = GameStateProofs.transitionMessage(fromState, toState, action)
        val proof = TransitionProof(TransitionProof.ProofType.ORACLE, bob.sign(message))
        assertTrue(proof.verify(fromState, toState, action, oracle = bob.publicKey))
        assertFalse(proof.verify(fromState, toState, action, oracle = mallory.publicKey))
        assertFalse(proof.verify(fromState, toState, action))
    }

    @Test
    fun `computation and timeout proofs are not accepted on hashes alone`() {
        val bytes = ByteArray(64) { 1 }
        assertFalse(TransitionProof(TransitionProof.ProofType.COMPUTATION, bytes).verify(fromState, toState, action))
        assertFalse(TransitionProof(TransitionProof.ProofType.TIMEOUT, ByteArray(8)).verify(fromState, toState, action))
    }

    // ==================== Merkle proofs ====================

    private val entries = mapOf(
        "hp" to byteArrayOf(100),
        "mp" to byteArrayOf(50),
        "xp" to byteArrayOf(7),
        "gold" to byteArrayOf(1, 2),
        "lastMove" to byteArrayOf(1, 2, 3)
    )

    @Test
    fun `merkle proof accepts every entry`() {
        val root = GameStateProofs.buildStateTree(entries)
        for ((key, value) in entries) {
            val proof = GameStateProofs.generateStateProof(entries, key)
            assertTrue(GameStateProofs.verifyStateEntry(root, key, value, proof), key)
        }
        for (size in 1..4) {
            val subset = entries.entries.take(size).associate { it.key to it.value }
            val subsetRoot = GameStateProofs.buildStateTree(subset)
            for ((key, value) in subset) {
                val proof = GameStateProofs.generateStateProof(subset, key)
                assertTrue(GameStateProofs.verifyStateEntry(subsetRoot, key, value, proof), "$size entries, $key")
            }
        }
    }

    @Test
    fun `merkle proof rejects a wrong leaf`() {
        val root = GameStateProofs.buildStateTree(entries)
        val proof = GameStateProofs.generateStateProof(entries, "hp")
        assertFalse(GameStateProofs.verifyStateEntry(root, "hp", byteArrayOf(99), proof))
        assertFalse(GameStateProofs.verifyStateEntry(root, "mp", byteArrayOf(100), proof))
        val tampered = proof.map { it.copyOf() }.also { it[0][0] = (it[0][0].toInt() xor 1).toByte() }
        assertFalse(GameStateProofs.verifyStateEntry(root, "hp", byteArrayOf(100), tampered))
        assertFalse(GameStateProofs.verifyStateEntry(root, "hp", byteArrayOf(100), proof.drop(1)))
        // Key and value boundaries are length-prefixed: ("h", "p" + value) is a different leaf.
        assertFalse(GameStateProofs.verifyStateEntry(root, "h", byteArrayOf('p'.code.toByte(), 100), proof))
    }

    @Test
    fun `merkle transition proof binds the action data to the post state root`() {
        val root = GameStateProofs.buildStateTree(entries)
        val proof = GameStateProofs.merkleProof("lastMove", GameStateProofs.generateStateProof(entries, "lastMove"))
        assertTrue(proof.verify(fromState, root, action))
        assertFalse(proof.verify(fromState, root, action.copy(data = byteArrayOf(9))))
        assertFalse(proof.verify(fromState, toState, action))
        val truncated = TransitionProof(TransitionProof.ProofType.MERKLE, proof.data.copyOf(proof.data.size - 1))
        assertFalse(truncated.verify(fromState, root, action))
        assertFalse(TransitionProof(TransitionProof.ProofType.MERKLE, ByteArray(1)).verify(fromState, root, action))
    }

    // ==================== State channel, replay and fraud proofs ====================

    private fun channelWithMove(): Triple<GameStateProofs.StateChannel, GameStateProofs.GameState, GameStateProofs.StateTransition> {
        val channel = GameStateProofs.StateChannel(ByteArray(32) { 1 }, listOf(alice.publicKey, bob.publicKey))
        val before = channel.getCurrentState()
        val message = channel.signingMessage(action)
        val transition = channel.applyAction(action, listOf(alice.sign(message), bob.sign(message)))
        return Triple(channel, before, transition)
    }

    @Test
    fun `state channel applies fully signed transitions`() {
        val (channel, before, transition) = channelWithMove()
        assertTrue(transition.isValid())
        assertTrue(transition.isValid(listOf(alice.publicKey, bob.publicKey)))
        assertTrue(GameStateProofs.verifyByReplay(before, transition))
        assertContentEquals(transition.toState, channel.getCurrentState().stateHash)
        assertEquals(1, channel.getTransitionsSinceCheckpoint().size)
        channel.checkpoint()
        assertEquals(0, channel.getTransitionsSinceCheckpoint().size)
    }

    @Test
    fun `state channel refuses a garbage or missing signature`() {
        val channel = GameStateProofs.StateChannel(ByteArray(32) { 1 }, listOf(alice.publicKey, bob.publicKey))
        val before = channel.getCurrentState().stateHash
        val message = channel.signingMessage(action)
        assertFailsWith<IllegalArgumentException> {
            channel.applyAction(action, listOf(alice.sign(message), ByteArray(64) { 0x5A }))
        }
        assertFailsWith<IllegalArgumentException> {
            channel.applyAction(action, listOf(alice.sign(message)))
        }
        assertFailsWith<IllegalArgumentException> {
            channel.applyAction(action, listOf(alice.sign(message), mallory.sign(message)))
        }
        assertContentEquals(before, channel.getCurrentState().stateHash)
    }

    @Test
    fun `replay rejects a transition to the wrong state`() {
        val (_, before, transition) = channelWithMove()
        val forged = transition.copy(toState = ByteArray(32) { 3 })
        assertFalse(GameStateProofs.verifyByReplay(before, forged))
        assertFalse(GameStateProofs.verifyByReplay(before.update("hp", byteArrayOf(1), 5L), transition))
    }

    @Test
    fun `fraud proof for an invalid state needs a real mismatch`() {
        val (_, before, honest) = channelWithMove()
        val forged = honest.copy(toState = ByteArray(32) { 3 })
        assertTrue(GameStateProofs.createFraudProof(forged, before, FraudProof.DisputeType.INVALID_STATE).verify())
        assertFalse(GameStateProofs.createFraudProof(honest, before, FraudProof.DisputeType.INVALID_STATE).verify())
        val unrelatedState = before.update("x", byteArrayOf(1), 9L)
        assertFalse(GameStateProofs.createFraudProof(forged, unrelatedState, FraudProof.DisputeType.INVALID_STATE).verify())
    }

    @Test
    fun `fraud proof for an invalid signature`() {
        val (_, before, honest) = channelWithMove()
        val unsigned = honest.copy(
            proof = GameStateProofs.signatureProof(listOf(alice.publicKey to ByteArray(64) { 0x5A }))
        )
        assertTrue(GameStateProofs.createFraudProof(unsigned, before, FraudProof.DisputeType.INVALID_SIGNATURE).verify())
        assertFalse(GameStateProofs.createFraudProof(honest, before, FraudProof.DisputeType.INVALID_SIGNATURE).verify())
    }

    @Test
    fun `fraud proof for double spending needs two signed successors`() {
        val (_, before, first) = channelWithMove()
        val otherAction = action.copy(data = byteArrayOf(9, 9))
        val otherTo = GameStateProofs.nextState(before, otherAction).stateHash
        val otherMessage = GameStateProofs.transitionMessage(first.fromState, otherTo, otherAction)
        val second = GameStateProofs.StateTransition(
            fromState = first.fromState,
            toState = otherTo,
            action = otherAction,
            signatures = listOf(alice.sign(otherMessage)),
            proof = GameStateProofs.signatureProof(listOf(alice.publicKey to alice.sign(otherMessage)))
        )
        assertTrue(GameStateProofs.createFraudProof(first, before, FraudProof.DisputeType.DOUBLE_SPEND, second).verify())
        assertFalse(GameStateProofs.createFraudProof(first, before, FraudProof.DisputeType.DOUBLE_SPEND, first).verify())
        assertFalse(GameStateProofs.createFraudProof(first, before, FraudProof.DisputeType.DOUBLE_SPEND).verify())
        val unsignedSecond = second.copy(
            proof = GameStateProofs.signatureProof(listOf(alice.publicKey to ByteArray(64)))
        )
        assertFalse(GameStateProofs.createFraudProof(first, before, FraudProof.DisputeType.DOUBLE_SPEND, unsignedSecond).verify())
    }

    @Test
    fun `unverifiable disputes are never accepted`() {
        val (_, before, honest) = channelWithMove()
        assertFalse(GameStateProofs.createFraudProof(honest, before, FraudProof.DisputeType.INVALID_MOVE).verify())
        assertFalse(GameStateProofs.createFraudProof(honest, before, FraudProof.DisputeType.TIMEOUT_VIOLATION).verify())
    }
}

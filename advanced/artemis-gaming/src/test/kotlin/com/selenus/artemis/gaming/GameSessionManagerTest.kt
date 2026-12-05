package com.selenus.artemis.gaming

import com.selenus.artemis.runtime.Keypair
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class GameSessionManagerTest {

    private fun seed(n: Int): ByteArray = ByteArray(32) { n.toByte() }

    private val host = Keypair.fromSeed(seed(41))
    private val guest = Keypair.fromSeed(seed(42))
    private val outsider = Keypair.fromSeed(seed(43))
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private suspend fun activeSession(manager: GameSessionManager): String {
        val session = manager.createSession("chess", host.publicKey)
        manager.joinSession(session.sessionId, guest.publicKey, "guest").getOrThrow()
        manager.startGame(session.sessionId).getOrThrow()
        return session.sessionId
    }

    private fun move(sessionId: String, payload: ByteArray = byteArrayOf(1, 2)) =
        GameSessionManager.PlayerAction(
            sessionId = sessionId,
            player = guest.publicKey,
            actionType = "move",
            payload = payload,
            sequenceNumber = 1L
        )

    private fun assertCheat(result: Result<Long>) {
        assertTrue(result.isFailure)
        assertTrue(result.exceptionOrNull() is GameSessionManager.SessionError.CheatDetected)
    }

    @Test
    fun `signed action is accepted`() = runBlocking {
        val manager = GameSessionManager(scope)
        val sessionId = activeSession(manager)
        val result = manager.submitAction(move(sessionId).signedBy(guest))
        assertTrue(result.isSuccess, "rejected: ${result.exceptionOrNull()}")
        assertEquals(1, manager.getPendingActions(sessionId).size)
    }

    @Test
    fun `unsigned action is rejected`() = runBlocking {
        val manager = GameSessionManager(scope)
        val sessionId = activeSession(manager)
        assertCheat(manager.submitAction(move(sessionId)))
        assertCheat(manager.submitAction(move(sessionId).copy(signature = ByteArray(64) { 0x5A })))
    }

    @Test
    fun `action signed by another key is rejected`() = runBlocking {
        val manager = GameSessionManager(scope)
        val sessionId = activeSession(manager)
        assertCheat(manager.submitAction(move(sessionId).signedBy(host)))
        assertCheat(manager.submitAction(move(sessionId).signedBy(outsider)))
    }

    @Test
    fun `action altered after signing is rejected`() = runBlocking {
        val manager = GameSessionManager(scope)
        val sessionId = activeSession(manager)
        val signed = move(sessionId).signedBy(guest)
        assertCheat(manager.submitAction(signed.copy(payload = byteArrayOf(9, 9))))
        assertCheat(manager.submitAction(signed.copy(actionType = "attack")))
        assertCheat(manager.submitAction(signed.copy(sequenceNumber = 2L)))
    }

    @Test
    fun `replayed action is rejected`() = runBlocking {
        val manager = GameSessionManager(scope)
        val sessionId = activeSession(manager)
        val signed = move(sessionId).signedBy(guest)
        assertTrue(manager.submitAction(signed).isSuccess)
        assertCheat(manager.submitAction(signed))
    }

    @Test
    fun `players becoming ready starts the game`() = runBlocking {
        val manager = GameSessionManager(scope)
        val session = manager.createSession("chess", host.publicKey)
        manager.joinSession(session.sessionId, guest.publicKey, "guest").getOrThrow()
        withTimeout(10_000) {
            manager.setReady(session.sessionId, host.publicKey, true).getOrThrow()
            manager.setReady(session.sessionId, guest.publicKey, true).getOrThrow()
        }
        assertEquals(GameSessionManager.SessionStatus.ACTIVE, manager.getSession(session.sessionId)?.status)
    }

    @Test
    fun `host leaving a waiting session closes it`() = runBlocking {
        val manager = GameSessionManager(scope)
        val session = manager.createSession("chess", host.publicKey)
        withTimeout(10_000) {
            manager.leaveSession(session.sessionId, host.publicKey).getOrThrow()
        }
        assertEquals(null, manager.getSession(session.sessionId))
    }
}

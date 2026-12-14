package com.solana.mobilewalletadapter.clientlib.scenario

import com.selenus.artemis.wallet.mwa.walletlib.*
import com.selenus.artemis.wallet.mwa.walletlib.Scenario as WalletScenario
import com.solana.mobilewalletadapter.clientlib.protocol.MobileWalletAdapterClient
import com.solana.mobilewalletadapter.common.protocol.JsonRpc20Client
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class LocalSessionTest {
    private val grants = InMemoryAuthRepository(AuthIssuerConfig("Loopback"))
    private val keys = Array(2) { n -> ByteArray(32) { (it + n).toByte() } }
    private val messages = arrayOf(byteArrayOf(1), byteArrayOf(2, 3), byteArrayOf(4, 5, 6))

    private inner class Approvals : WalletScenario.Callbacks {
        val closed = CountDownLatch(1)
        val teardowns = AtomicInteger()
        val errors = mutableListOf<Throwable>()
        var sign: (SignMessagesRequest) -> Unit = { request ->
            request.completeWithSignedPayloads(request.payloads.map { it + ByteArray(128) { i -> (i / 64).toByte() } })
        }

        override fun onScenarioTeardownComplete() {
            teardowns.incrementAndGet()
            closed.countDown()
        }

        override fun onScenarioError(t: Throwable) { errors.add(t) }

        override suspend fun onAuthorizeRequest(request: AuthorizeRequest) {
            assertEquals("Terminal", request.identityName)
            assertEquals("solana:devnet", request.chain)
            request.completeWithAuthorize(keys.map { AuthorizedAccount(it) })
        }

        override suspend fun onReauthorizeRequest(request: ReauthorizeRequest) {
            assertEquals("solana:devnet", request.chain)
            request.completeWithReauthorize()
        }

        override suspend fun onSignMessagesRequest(request: SignMessagesRequest) {
            assertEquals("Terminal", request.identityName)
            sign(request)
        }

        override suspend fun onSignTransactionsRequest(request: SignTransactionsRequest) {
            request.completeWithInternalError(IllegalStateException("private detail"))
        }

        override suspend fun onSignAndSendTransactionsRequest(request: SignAndSendTransactionsRequest) {
            request.completeWithDecline()
        }

        override fun onDeauthorizedEvent(event: DeauthorizedEvent) = event.complete()
    }

    private fun <T> Future<T>.result(): T = get(8, TimeUnit.SECONDS)

    private fun refusal(code: Int, future: Future<*>) {
        val error = assertThrows(ExecutionException::class.java) { future.result() }
        val cause = error.cause as JsonRpc20Client.JsonRpc20RemoteException
        assertEquals(code, cause.code)
        assertFalse(cause.message.orEmpty().contains("private detail"))
    }

    private suspend fun <T> session(block: suspend (MobileWalletAdapterClient, Approvals) -> T): T = coroutineScope {
        val link = LocalAssociationScenario(8000)
        link.start()
        val uri = AssociationUri.Local(link.associationPublicKey, link.getPort(), listOf(AssociationUri.ProtocolVersion.V1))
        val config = MobileWalletAdapterConfig(optionalFeatures = setOf(MobileWalletAdapterConfig.FEATURE_SIGN_TRANSACTIONS))
        val wallet = LocalScenario(uri, config, grants)
        val approvals = Approvals()
        try {
            val listening = async(Dispatchers.IO) { wallet.start(approvals) }
            val first = link.startAsync()
            val client = link.startAsync().result()
            assertSame(client, first.result())
            listening.await()
            val value = block(client, approvals)
            link.close()
            assertTrue("Missing teardown", approvals.closed.await(5, TimeUnit.SECONDS))
            assertTrue(approvals.errors.toString(), approvals.errors.isEmpty())
            assertThrows(MobileWalletAdapterClient.SessionNotReadyException::class.java) { client.getCapabilities() }
            value
        } finally {
            link.close()
            wallet.close()
            assertEquals(1, approvals.teardowns.get())
        }
    }

    @Test fun walletHangupReleasesIdleClient() = runBlocking<Unit> {
        val link = LocalAssociationScenario(8000)
        link.start()
        val uri = AssociationUri.Local(link.associationPublicKey, link.getPort(), listOf(AssociationUri.ProtocolVersion.V1))
        val wallet = LocalScenario(uri, MobileWalletAdapterConfig(), grants)
        try {
            val listening = async(Dispatchers.IO) { wallet.start(Approvals()) }
            val client = link.startAsync().result()
            listening.await()
            client.getCapabilities().result()
            wallet.close()
            withTimeout(5000) {
                while (link.getPort() != 0) delay(10)
            }
            assertThrows(MobileWalletAdapterClient.SessionNotReadyException::class.java) { client.getCapabilities() }
        } finally {
            link.close()
            wallet.close()
        }
    }

    @Test fun repeatedDisconnectsBetweenMessagesAreClean() = runBlocking<Unit> {
        repeat(24) {
            session { client, _ -> client.getCapabilities().result() }
        }
    }

    @Test fun reconnectAndRevoke() = runBlocking<Unit> {
        val token = session { client, _ ->
            val grant = client.authorize(null, null, "Terminal", "solana:devnet", null).result()
            assertArrayEquals(keys[1], grant.accounts[1].publicKey)
            val result = client.signMessagesDetached(messages, keys).result()
            assertEquals(3, result.messages.size)
            result.messages.forEachIndexed { i, signed ->
                assertArrayEquals(messages[i], signed.message)
                assertArrayEquals(ByteArray(64), signed.signatures[0])
                assertArrayEquals(ByteArray(64) { 1 }, signed.signatures[1])
            }
            refusal(-32603, client.signTransactions(messages))
            refusal(-3, client.signAndSendTransactions(messages))
            grant.authToken
        }
        session { client, _ ->
            refusal(-1, client.authorize(null, null, "Other", "solana:devnet", token))
            refusal(-1, client.authorize(null, null, "Terminal", "solana:mainnet", token))
            val refreshed = client.reauthorize(null, null, "Terminal", token).result()
            client.deauthorize(refreshed.authToken).result()
            refusal(-1, client.signMessagesDetached(messages, keys))
            refusal(-1, client.reauthorize(null, null, "Terminal", refreshed.authToken))
        }
    }

    @Test fun revokeDuringApprovalWithholdsSignatures() = runBlocking<Unit> {
        session { client, callbacks ->
            val token = client.authorize(null, null, "Terminal", "solana:devnet", null).result().authToken
            val pending = CompletableDeferred<SignMessagesRequest>()
            callbacks.sign = { pending.complete(it) }
            val response = client.signMessagesDetached(messages, keys)
            val request = withTimeout(5000) { pending.await() }
            assertTrue(grants.revoke(token))
            assertThrows(IllegalArgumentException::class.java) {
                request.completeWithSignedPayloads(messages.map { it + ByteArray(64) })
            }
            request.completeWithSignedPayloads(messages.map { it + ByteArray(128) })
            refusal(-1, response)
        }
    }

    @Test fun disconnectCancelsPendingApproval() = runBlocking<Unit> {
        val pending = CompletableDeferred<SignMessagesRequest>()
        val response = session { client, callbacks ->
            client.authorize(null, null, "Terminal", "solana:devnet", null).result()
            callbacks.sign = { pending.complete(it) }
            val response = client.signMessagesDetached(messages, keys)
            withTimeout(5000) { pending.await() }
            response
        }
        val request = pending.await()
        assertThrows(IllegalStateException::class.java) { request.completeWithDecline() }
        assertTrue(response.isDone)
    }
}

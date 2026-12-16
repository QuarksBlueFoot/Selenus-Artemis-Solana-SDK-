@file:Suppress("unused")
package com.solana.mobilewalletadapter.clientlib.scenario

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import com.solana.mobilewalletadapter.clientlib.protocol.MobileWalletAdapterClient
import com.solana.mobilewalletadapter.common.AssociationContract
import com.solana.mobilewalletadapter.common.util.NotifyOnCompleteFuture
import com.solana.mobilewalletadapter.common.util.OnCompleteCallback
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Future
import com.selenus.artemis.wallet.mwa.protocol.MwaSession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Internal adapter wrapping a `CompletableFuture` into an `NotifyOnCompleteFuture`.
 */
internal class ArtemisNotifyingFuture<T>(
    private val backing: CompletableFuture<T>
) : NotifyOnCompleteFuture<T>, Future<T> by backing {

    override fun notifyOnComplete(cb: OnCompleteCallback<in NotifyOnCompleteFuture<T>>) {
        backing.whenComplete { _, _ ->
            @Suppress("UNCHECKED_CAST")
            (cb as OnCompleteCallback<NotifyOnCompleteFuture<T>>).onComplete(this)
        }
    }
}

/**
 * Abstract `Scenario` base. Matches upstream shape:
 *
 * - public final `byte[] associationPublicKey`
 * - protected final [MobileWalletAdapterClient] `mMobileWalletAdapterClient`
 * - optional nullable `Callbacks mCallbacks`
 * - abstract `void start()` / `void close()`
 * - nested `Callbacks` interface
 *
 * Internal ownership inversion: Scenario no longer generates its own
 * keypair, nor does it instantiate the protocol client inline. Both
 * arrive through [SessionEngine] and an injected [MobileWalletAdapterClient],
 * with sensible defaults so existing Java subclasses that do
 * `super(clientTimeoutMs)` keep working. The public field shape
 * (`associationKeyPair`, `associationPublicKey`, `mMobileWalletAdapterClient`)
 * is preserved exactly so drop-in dapps do not see an API change.
 */
abstract class Scenario
@JvmOverloads
protected constructor(
    clientTimeoutMs: Int,
    @JvmField protected val mCallbacks: Callbacks? = null,
    sessionEngine: SessionEngine = DefaultSessionEngine(),
    mobileWalletAdapterClient: MobileWalletAdapterClient = MobileWalletAdapterClient(clientTimeoutMs)
) {

    /**
     * Owner of the association identity. Scenario reads identity from
     * this engine but never mutates or generates it. Subclasses that
     * want to share an identity across a reconnect cycle keep the same
     * engine alive; callers who want a fresh identity create a new
     * Scenario with a new engine.
     */
    protected val sessionEngine: SessionEngine = sessionEngine

    /**
     * Ephemeral P-256 keypair used for the association handshake. The
     * public portion (SEC1 uncompressed, 65 bytes) is what the dapp
     * puts in the association URI parameter; the wallet uses it to
     * derive the shared AES-128-GCM session key per the MWA spec.
     *
     * Owned by [sessionEngine]; Scenario exposes the upstream field
     * shape (`Scenario.associationKeyPair`) for dapps migrating from the
     * official clientlib.
     */
    val associationKeyPair: java.security.KeyPair
        get() = sessionEngine.currentAssociation().keyPair

    /**
     * SEC1 uncompressed encoding of the P-256 public point (65 bytes).
     * `@JvmField` so Java source callers see a public final byte[]
     * field exactly like upstream. The value is captured once at
     * construction from the engine; reconnects that reuse the same
     * engine see the same bytes.
     */
    @JvmField
    val associationPublicKey: ByteArray = sessionEngine.currentAssociation().publicKey.copyOf()

    /**
     * Low-level MWA protocol client used during this scenario's
     * lifetime. Injectable so tests can swap in a recording client and
     * so a caller that wants a shared client across multiple scenarios
     * can pass one in. The default keeps upstream behavior: one
     * scenario, one client.
     */
    @JvmField
    protected val mMobileWalletAdapterClient: MobileWalletAdapterClient = mobileWalletAdapterClient

    /**
     * Public accessor for the underlying [MobileWalletAdapterClient]. Needed
     * by higher layers (the Artemis ktx bridge, fakewallet-style tests) that
     * want to install a real `SessionBridge` without subclassing the scenario.
     */
    fun getMobileWalletAdapterClient(): MobileWalletAdapterClient = mMobileWalletAdapterClient

    /**
     * Emit the `solana-wallet://.../associate/local?port=...&association=...`
     * URI used to launch the wallet. Every scenario subclass produces the
     * same spec-conformant shape through this single seam. Subclasses that
     * select a port (see [LocalAssociationScenario]) provide a no-port
     * convenience overload that delegates here.
     */
    open fun createAssociationUri(endpointPrefix: Uri?, port: Int): Uri {
        if (endpointPrefix != null) {
            require(endpointPrefix.scheme.equals("https", true) && !endpointPrefix.host.isNullOrEmpty() &&
                endpointPrefix.userInfo == null && endpointPrefix.query == null && endpointPrefix.fragment == null)
        }
        val base = endpointPrefix ?: Uri.parse("solana-wallet:/")
        val associationToken = android.util.Base64.encodeToString(
            sessionEngine.currentAssociation().publicKey,
            android.util.Base64.URL_SAFE or android.util.Base64.NO_PADDING or android.util.Base64.NO_WRAP
        )
        return base.buildUpon()
            .appendEncodedPath(AssociationContract.LOCAL_PATH_SUFFIX)
            .appendQueryParameter(AssociationContract.LOCAL_PARAMETER_PORT, port.toString())
            .appendQueryParameter(AssociationContract.PARAMETER_ASSOCIATION_TOKEN, associationToken)
            .appendQueryParameter("v", "1")
            .appendQueryParameter("v", "legacy")
            .build()
    }

    abstract fun start()
    abstract fun close()

    /**
     * Lifecycle callbacks a scenario emits during its lifetime. Upstream
     * dapps implement this to drive their UI state machine (loading spinner,
     * error toast, teardown cleanup).
     */
    interface Callbacks {
        fun onScenarioReady()
        fun onScenarioServingClients()
        fun onScenarioServingComplete()
        fun onScenarioComplete()
        fun onScenarioError()
        fun onScenarioTeardownComplete()
    }

    companion object {
        /** Default per-JSON-RPC-request timeout in milliseconds. */
        const val DEFAULT_CLIENT_TIMEOUT_MS: Int = 90_000
    }
}

/** Dapp-side local association. Call startAsync after dispatching the intent. */
open class LocalAssociationScenario
@JvmOverloads constructor(
    private val clientTimeoutMs: Int = Scenario.DEFAULT_CLIENT_TIMEOUT_MS,
    sessionEngine: SessionEngine = DefaultSessionEngine(),
    private val transport: SecureTransport = LocalSocketTransport(),
    mobileWalletAdapterClient: MobileWalletAdapterClient = MobileWalletAdapterClient(clientTimeoutMs)
) : Scenario(
    clientTimeoutMs = clientTimeoutMs,
    mCallbacks = null,
    sessionEngine = sessionEngine,
    mobileWalletAdapterClient = mobileWalletAdapterClient
) {

    private var connection: Connection? = null

    private class Connection {
        val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        val ready = CompletableFuture<MobileWalletAdapterClient>()
        var session: MwaSession? = null
    }

    fun getPort(): Int = transport.port

    /** Select the port that the wallet will listen on before launching its activity. */
    @Synchronized
    override fun start() {
        if (transport.port == 0) {
            transport.reservePort()
            mCallbacks?.onScenarioReady()
        }
    }

    override fun close() {
        val pending = synchronized(this) {
            val current = connection
            if (current == null && transport.port == 0) return
            connection = null
            mMobileWalletAdapterClient.installBridge(null)
            transport.close()
            sessionEngine.close()
            current
        }
        pending?.scope?.cancel()
        pending?.session?.close()
        pending?.ready?.cancel(false)
        mCallbacks?.onScenarioTeardownComplete()
    }

    /** Concurrent callers share the same handshake. A closed attempt cannot install a stale session. */
    @Synchronized
    fun startAsync(): NotifyOnCompleteFuture<MobileWalletAdapterClient> {
        connection?.let { return ArtemisNotifyingFuture(it.ready) }
        start()
        val port = transport.port
        val attempt = Connection()
        connection = attempt
        attempt.ready.whenComplete { _, _ ->
            if (attempt.ready.isCancelled) synchronized(this) {
                if (connection === attempt) close()
            }
        }
        attempt.scope.launch {
            try {
                val session = MwaSession.connectLocal(port, associationKeyPair, timeoutMs = clientTimeoutMs.toLong())
                synchronized(this@LocalAssociationScenario) {
                    if (connection !== attempt) {
                        session.close()
                        return@launch
                    }
                    attempt.session = session
                    mMobileWalletAdapterClient.installBridge(
                        LocalSessionCalls(session, attempt.scope, clientTimeoutMs.toLong())
                    )
                }
                attempt.ready.complete(mMobileWalletAdapterClient)
                session.awaitClosed()
                synchronized(this@LocalAssociationScenario) {
                    if (connection === attempt) close()
                }
            } catch (failure: Throwable) {
                synchronized(this@LocalAssociationScenario) {
                    if (connection === attempt) {
                        connection = null
                        transport.close()
                    }
                }
                attempt.ready.completeExceptionally(ConnectionFailedException("Wallet association failed", failure))
                attempt.scope.cancel()
            }
        }
        return ArtemisNotifyingFuture(attempt.ready)
    }

    fun closeAsync(): NotifyOnCompleteFuture<Void?> =
        ArtemisNotifyingFuture(CompletableFuture.supplyAsync<Void?> { close(); null })

    fun createAssociationUri(endpointPrefix: Uri?): Uri {
        start()
        return createAssociationUri(endpointPrefix, transport.port)
    }

    /** Raised by `start()` when the wallet cannot be reached. */
    class ConnectionFailedException : Exception {
        constructor(message: String) : super(message)
        constructor(message: String, cause: Throwable) : super(message, cause)
    }

    companion object {
        /** Maximum retry attempts during connection. */
        const val CONNECT_MAX_ATTEMPTS: Int = 34

        /**
         * Exponential back-off schedule in milliseconds. Matches the verified
         * upstream value byte-for-byte (8 entries; the remaining attempts
         * reuse the last entry).
         */
        @JvmField
        val CONNECT_BACKOFF_SCHEDULE_MS: IntArray = intArrayOf(
            150, 150, 200, 500, 500, 750, 750, 1_000
        )

        /** Per-attempt connection timeout. */
        const val CONNECT_TIMEOUT_MS: Int = 200
    }
}

/**
 * Helpers for building the `solana-wallet://v1/associate/local?...` intent
 * that dapps fire to launch a wallet.
 *
 * The third parameter to [createAssociationIntent] is a [Scenario] (NOT a
 * session object), matching the upstream Java signature.
 */
object LocalAssociationIntentCreator {

    @JvmStatic
    fun createAssociationIntent(
        endpointPrefix: Uri?,
        port: Int,
        scenario: Scenario
    ): Intent {
        // Single seam, no branching. `Scenario.createAssociationUri` is the
        // only place the association URI shape is produced; every subclass
        // goes through it, so primary and fallback paths cannot diverge on
        // encoding (Base58 fallback is unreachable by construction now).
        return Intent(Intent.ACTION_VIEW, scenario.createAssociationUri(endpointPrefix, port))
    }

    /** Return true when the device has at least one activity that can handle `solana-wallet://` intents. */
    @JvmStatic
    fun isWalletEndpointAvailable(pm: PackageManager): Boolean {
        val probe = Intent(
            Intent.ACTION_VIEW,
            Uri.parse("${AssociationContract.SCHEME_MOBILE_WALLET_ADAPTER}://${AssociationContract.LOCAL_PATH_SUFFIX}")
        )
        return probe.resolveActivity(pm) != null
    }
}

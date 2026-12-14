package com.selenus.artemis.wallet.mwa.walletlib

import com.selenus.artemis.wallet.mwa.protocol.MwaWebSocketServer
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Local-association [Scenario] implementation.
 *
 * Lifecycle:
 *  1. `start(callbacks)` listens on the association loopback port.
 *  2. The wallet runs the HELLO handshake; on success the cipher and
 *     negotiated protocol version are wired into the [WalletMwaServer]
 *     dispatcher.
 *  3. The dispatcher delivers typed requests to [callbacks] until
 *     either side closes the transport.
 *
 * The constructor takes a parsed [AssociationUri.Local] and a
 * [MobileWalletAdapterConfig] / [AuthRepository] pair. Wallets that
 * want to share the auth repo across multiple scenarios pass the same
 * instance; the in-memory default scopes per scenario.
 *
 * Tests can replace the transport via [transportFactory] to drive the
 * scenario over an in-process pipe instead of a real loopback socket.
 */
class LocalScenario internal constructor(
    private val associationUri: AssociationUri.Local,
    private val config: MobileWalletAdapterConfig,
    private val authRepository: AuthRepository,
    private val transportFactory: (suspend (Int) -> WalletTransport)?,
    private val supportedVersions: List<AssociationUri.ProtocolVersion> = listOf(
        AssociationUri.ProtocolVersion.V1,
        AssociationUri.ProtocolVersion.LEGACY
    ),
    /**
     * Provider for the runtime "are we in low-power mode" check used
     * to gate the `noConnectionWarningTimeoutMs` warning.
     *
     * Upstream walletlib only fires `onLowPowerAndNoConnection` when
     * `PowerManager.isPowerSaveMode()` is true; firing it on a charged
     * device confuses users into thinking the wallet is buggy. We
     * default to a no-power-info-available stub (returns `false` so we
     * skip the warning) and let production wallets pass a real
     * provider that reads the system service.
     */
    private val powerConfigProvider: PowerConfigProvider = PowerConfigProvider.AlwaysHighPower
) : Scenario {

    /**
     * Public constructor that wires the production local wallet listener
     * implementation. Most callers go through this; tests use the
     * internal one above to swap in a paired in-memory transport.
     */
    constructor(
        associationUri: AssociationUri.Local,
        config: MobileWalletAdapterConfig = MobileWalletAdapterConfig(),
        authRepository: AuthRepository = InMemoryAuthRepository(
            AuthIssuerConfig(name = "Artemis Wallet")
        ),
        powerConfigProvider: PowerConfigProvider = PowerConfigProvider.AlwaysHighPower
    ) : this(
        associationUri = associationUri,
        config = config,
        authRepository = authRepository,
        transportFactory = null,
        powerConfigProvider = powerConfigProvider
    )

    private val _state = MutableStateFlow<ScenarioState>(ScenarioState.NotStarted)
    override val state: StateFlow<ScenarioState> = _state.asStateFlow()

    @Volatile
    private var _sessionId: String? = null
    override val sessionId: String? get() = _sessionId

    override val associationPublicKey: ByteArray
        get() = associationUri.associationPublicKey

    private val closed = AtomicBoolean(false)
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    private val lifecycle = Any()
    private val listener = MwaWebSocketServer()
    private var server: WalletMwaServer? = null
    private var transport: WalletTransport? = null
    private var owner: Scenario.Callbacks? = null
    private var repositoryOpen = false

    override suspend fun start(callbacks: Scenario.Callbacks): String {
        synchronized(lifecycle) {
            check(!closed.get() && owner == null) { "Scenario is not available" }
            owner = callbacks
            _state.value = ScenarioState.Starting
        }
        try {
            authRepository.start()
            val stopped = synchronized(lifecycle) {
                repositoryOpen = !closed.get()
                !repositoryOpen
            }
            if (stopped) {
                authRepository.stop()
                error("Scenario closed during repository startup")
            }
            val warning = scope.launch {
                delay(config.noConnectionWarningTimeoutMs)
                if (_state.value is ScenarioState.Starting && powerConfigProvider.isLowPowerMode()) {
                    callbacks.onLowPowerAndNoConnection()
                }
            }
            val socket = try {
                if (transportFactory != null) transportFactory(associationUri.port)
                else {
                    synchronized(lifecycle) {
                        check(!closed.get()) { "Scenario closed before bind" }
                        listener.bind(associationUri.port)
                    }
                    acceptLocalWalletTransport(listener)
                }
            } finally {
                warning.cancel()
            }
            synchronized(lifecycle) {
                if (closed.get()) {
                    socket.close(1000, "closed before handshake")
                    error("Scenario closed before handshake")
                }
                transport = socket
                _state.value = ScenarioState.Ready
            }
            callbacks.onScenarioReady()
            val handshake = WalletSideHandshake.perform(
                transport = socket,
                associationPublicKey = associationUri.associationPublicKey,
                supportedVersions = supportedVersions,
                dappAdvertisedVersions = associationUri.protocolVersions
            )
            val id = newSessionId()
            val dispatcher = synchronized(lifecycle) {
                check(!closed.get()) { "Scenario closed during handshake" }
                _sessionId = id
                WalletMwaServer(
                    transport = socket,
                    cipher = handshake.cipher,
                    callbacks = callbacks,
                    config = config,
                    authRepository = authRepository,
                    identityResolver = DefaultIdentityResolver(authRepository),
                    initialRecvSeq = handshake.initialRecvSeq,
                    initialSendSeq = handshake.initialSendSeq,
                    parentJob = scope.coroutineContext[Job]
                ).also {
                    server = it
                    _state.value = ScenarioState.ServingClients
                }
            }
            callbacks.onScenarioServingClients()
            dispatcher.start { close() }
            return id
        } catch (failure: Throwable) {
            finish(failure)
            throw failure
        }
    }

    override suspend fun close() = finish(null)

    private suspend fun finish(failure: Throwable?) {
        val callbacks: Scenario.Callbacks?
        val serving: Boolean
        val stopRepository: Boolean
        synchronized(lifecycle) {
            if (!closed.compareAndSet(false, true)) return
            callbacks = owner
            owner = null
            serving = server != null
            stopRepository = repositoryOpen
            if (failure != null) _state.value = ScenarioState.Failed(failure)
            else if (serving) _state.value = ScenarioState.ServingComplete
        }
        withContext(NonCancellable) {
            listener.close()
            if (serving) server?.close("scenario close")
            else runCatching { transport?.close(1000, "scenario close") }
            scope.cancel()
            if (stopRepository) runCatching { authRepository.stop() }
            if (serving) runCatching { callbacks?.onScenarioServingComplete() }
            if (failure == null) {
                _state.value = ScenarioState.Closed("scenario close")
                runCatching { callbacks?.onScenarioComplete() }
            } else runCatching { callbacks?.onScenarioError(failure) }
            callbacks?.onScenarioTeardownComplete()
        }
    }

    private fun newSessionId(): String = UUID.randomUUID().toString()

    companion object {
        /**
         * Test-only factory that lets a unit test inject both ends of
         * an in-process transport pair. The provided [transport] is
         * the wallet end; the dApp end is supplied by the test via the
         * matching peer transport.
         */
        @JvmStatic
        internal fun forTransport(
            associationUri: AssociationUri.Local,
            config: MobileWalletAdapterConfig,
            authRepository: AuthRepository,
            transport: WalletTransport,
            supportedVersions: List<AssociationUri.ProtocolVersion> = listOf(
                AssociationUri.ProtocolVersion.V1,
                AssociationUri.ProtocolVersion.LEGACY
            )
        ): LocalScenario = LocalScenario(
            associationUri = associationUri,
            config = config,
            authRepository = authRepository,
            transportFactory = { transport },
            supportedVersions = supportedVersions
        )
    }
}

package com.selenus.artemis.wallet.mwa

import android.app.Activity
import android.net.Uri
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.wallet.BatchSendResult
import com.selenus.artemis.wallet.SendTransactionOptions
import com.selenus.artemis.wallet.SendTransactionResult
import com.selenus.artemis.wallet.WalletAdapter
import com.selenus.artemis.wallet.WalletAdapterSignAndSend
import com.selenus.artemis.wallet.WalletCapabilities
import com.selenus.artemis.wallet.WalletRequest
import com.selenus.artemis.wallet.mwa.protocol.MwaClient
import com.selenus.artemis.wallet.mwa.protocol.MwaCapabilities
import com.selenus.artemis.wallet.mwa.protocol.MwaIdentity
import com.selenus.artemis.wallet.mwa.protocol.MwaSendOptions
import com.selenus.artemis.wallet.mwa.protocol.MwaSession
import com.selenus.artemis.wallet.mwa.protocol.MwaSignInPayload
import com.selenus.artemis.wallet.mwa.protocol.MwaSignInResult
import com.selenus.artemis.wallet.mwa.protocol.MwaAccount
import com.selenus.artemis.wallet.mwa.protocol.MwaAuthorizeResult
import com.selenus.artemis.wallet.mwa.protocol.MwaProtocolException
import com.selenus.artemis.wallet.mwa.protocol.MwaErrorCodes
import com.selenus.artemis.wallet.mwa.protocol.MwaSignatureCodec
import com.selenus.artemis.runtime.Base58
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive


/**
 * MwaWalletAdapter
 *
 * Native Mobile Wallet Adapter (MWA 2.x) client implementation with:
 * - Full MWA 2.0 client API coverage (authorize, reauthorize, deauthorize, cloneAuthorization)
 * - Feature detection via get_capabilities
 * - Fallback routing between sign-only and sign-and-send
 * - Support for transaction versions (legacy, v0 and v1 when advertised)
 * - Sequential transaction support via waitForCommitmentToSendNextTransaction
 * 
 * Source-compatible with Solana Mobile clientlib-ktx flows through the compat shims.
 */
class MwaWalletAdapter(
  private val activity: Activity,
  private val identityUri: Uri,
  private val iconPath: String,
  private val identityName: String,
  private val chain: String = "solana:mainnet",
  private val authStore: AuthTokenStore = InMemoryAuthTokenStore(),
  private val client: MwaClient = MwaClient(),
  /**
   * Optional broadcaster invoked when the connected wallet does NOT
   * implement `sign_and_send_transactions`. When supplied, the adapter
   * signs via the wallet then submits through [broadcaster] and returns a
   * real signature. When null, the adapter instead returns the signed raw
   * bytes in [SendTransactionResult.signedRaw] so the caller can route
   * through its own RPC path. Either way the signed artifact is never
   * silently discarded.
   */
  private val broadcaster: com.selenus.artemis.wallet.RpcBroadcaster? = null
) : WalletAdapter, WalletAdapterSignAndSend {

  init {
    require(iconPath.startsWith("https://") && iconPath.length > "https://".length) {
      "MWA identity iconPath must be an absolute HTTPS URI, e.g. https://myapp.example.com/favicon.ico"
    }
  }

  @Volatile private var pk: Pubkey? = null
  @Volatile private var session: MwaSession? = null
  @Volatile private var caps: MwaCapabilities? = null
  @Volatile private var connectedAccounts: List<MwaAccount> = emptyList()
  @Volatile private var walletUriBase: String? = null
  @Volatile private var walletIconRef: String? = null
  @Volatile private var lastAuthorizeResult: MwaAuthorizeResult? = null

  override val publicKey: Pubkey
    get() = pk ?: throw IllegalStateException("Wallet not connected. Call connect() first.")

  /** Get all connected accounts (for multi-account support) */
  val accounts: List<MwaAccount>
    get() = connectedAccounts

  /** Get the wallet's base URI (for deeplinks) */
  val walletUri: String?
    get() = walletUriBase

  /** Wallet-provided icon from the last authorize response. */
  val walletIcon: String?
    get() = walletIconRef

  /**
   * The raw [MwaAuthorizeResult] returned by the last authorize call.
   * Exposed so the compat layer and UI code can read spec-visible fields
   * (walletUriBase, walletIcon, per-account chains/features, SIWS result)
   * without re-invoking the wallet.
   */
  val lastAuthorization: MwaAuthorizeResult?
    get() = lastAuthorizeResult

  override suspend fun getCapabilities(): WalletCapabilities {
    val c = ensureMwaCapabilities()
    return WalletCapabilities.defaultMobile().copy(
      supportsPreAuthorize = true,
      supportsMultipleMessages = true,
      supportsSignAndSend = c.supportsSignAndSend(),
      supportsCloneAuthorization = c.supportsCloneAuth(),
      supportsSignTransactions = c.supportsSignTransactions(),
      supportsSignIn = c.supportsSignIn(),
      supportsLegacyTransactions = c.supportsLegacyTransactions(),
      supportsVersionedTransactions = c.supportsVersionedTransactions(),
      supportsV1Transactions = c.supportsV1Transactions(),
      maxTransactionsPerRequest = c.maxTransactionsPerRequest,
      maxMessagesPerRequest = c.maxMessagesPerRequest,
      supportedFeatures = c.allFeatures()
    )
  }

  /** Get the raw MWA capabilities from the wallet */
  suspend fun getMwaCapabilities(): MwaCapabilities = ensureMwaCapabilities()

  suspend fun connect(): Pubkey {
    val (s, _) = client.openSession(activity)
    session = s

    // First handshake method apps call. Load wallet caps early.
    caps = client.getCapabilities(s)

    val identity = MwaIdentity(
      uri = identityUri.toString(),
      icon = iconPath,
      name = identityName
    )

    val res = client.authorize(
      session = s,
      identity = identity,
      chain = chain,
      authToken = authStore.get()
    )
    authStore.set(res.authToken)

    // Store all accounts + wallet metadata for multi-account + deeplink support.
    connectedAccounts = res.accounts
    walletUriBase = res.walletUriBase
    walletIconRef = res.walletIcon
    lastAuthorizeResult = res

    val first = res.accounts.firstOrNull() ?: throw IllegalStateException("No accounts returned by wallet")
    val addr = java.util.Base64.getDecoder().decode(first.address)
    val out = Pubkey(addr)
    pk = out
    return out
  }

  /**
   * Connect with specific features requested.
   * 
   * MWA 2.0 allows apps to request specific features during authorization.
   * If the wallet doesn't support a requested feature, authorization may fail.
   * 
   * @param requestedFeatures List of feature identifiers to request
   * @param addresses Optional list of specific addresses to authorize
   */
  suspend fun connectWithFeatures(
    requestedFeatures: List<String>? = null,
    addresses: List<ByteArray>? = null
  ): Pubkey {
    val (s, _) = client.openSession(activity)
    session = s

    caps = client.getCapabilities(s)

    val identity = MwaIdentity(
      uri = identityUri.toString(),
      icon = iconPath,
      name = identityName
    )

    val b64Addresses = addresses?.map { java.util.Base64.getEncoder().encodeToString(it) }

    val res = client.authorize(
      session = s,
      identity = identity,
      chain = chain,
      authToken = authStore.get(),
      features = requestedFeatures,
      addresses = b64Addresses
    )
    authStore.set(res.authToken)
    connectedAccounts = res.accounts
    walletUriBase = res.walletUriBase
    walletIconRef = res.walletIcon
    lastAuthorizeResult = res

    val first = res.accounts.firstOrNull() ?: throw IllegalStateException("No accounts returned by wallet")
    val addr = java.util.Base64.getDecoder().decode(first.address)
    val out = Pubkey(addr)
    pk = out
    return out
  }

  suspend fun connectWithSignIn(payload: MwaSignInPayload): MwaSignInResult {
    val (s, _) = client.openSession(activity)
    session = s

    caps = client.getCapabilities(s)

    val identity = MwaIdentity(
      uri = identityUri.toString(),
      icon = iconPath,
      name = identityName
    )

    val res = client.authorize(
      session = s,
      identity = identity,
      chain = chain,
      authToken = authStore.get(),
      signInPayload = payload
    )
    authStore.set(res.authToken)
    connectedAccounts = res.accounts
    walletUriBase = res.walletUriBase
    walletIconRef = res.walletIcon
    lastAuthorizeResult = res

    val first = res.accounts.firstOrNull() ?: throw IllegalStateException("No accounts returned by wallet")
    val addr = java.util.Base64.getDecoder().decode(first.address)
    pk = Pubkey(addr)

    return res.signInResult ?: throw IllegalStateException("Wallet connected but returned no Sign In result")
  }

  @Deprecated(
    "MWA 2.0 makes sign_transactions optional. Use signAndSendTransaction() or check " +
    "capabilities.supportsSignTransactions() before calling.",
    replaceWith = ReplaceWith("signAndSendTransaction(message, SendTransactionOptions())")
  )
  override suspend fun signMessage(message: ByteArray, request: WalletRequest): ByteArray {
    // For MWA, WalletAdapter.signMessage is treated as "sign tx bytes".
    if (pk == null || session == null) connect()
    val s = session ?: throw IllegalStateException("MWA session not ready")
    val c = ensureMwaCapabilities()

    // If wallet cannot sign transactions, fail loudly.
    if (!c.supportsSignTransactions()) {
      throw IllegalStateException("Wallet does not support sign_transactions. " +
        "MWA 2.0 makes this feature optional. Use signAndSendTransaction() instead.")
    }
    return client.signTransactions(s, listOf(message)).firstOrNull()
      ?: throw IllegalStateException("Wallet returned no signed payloads for signMessage")
  }

  @Deprecated(
    "MWA 2.0 makes sign_transactions optional. Use signAndSendTransactions() or check " +
    "capabilities.supportsSignTransactions() before calling.",
    replaceWith = ReplaceWith("signAndSendTransactions(messages, SendTransactionOptions())")
  )
  override suspend fun signMessages(messages: List<ByteArray>, request: WalletRequest): List<ByteArray> {
  if (pk == null || session == null) connect()
  val s = session ?: throw IllegalStateException("MWA session not ready")
  val c = ensureMwaCapabilities()
  if (!c.supportsSignTransactions()) {
    throw IllegalStateException("Wallet does not support sign_transactions. " +
      "MWA 2.0 makes this feature optional. Use signAndSendTransactions() instead.")
  }

  val max = c.maxTransactionsPerRequest ?: messages.size
  val chunks = chunk(messages, max)
  val out = ArrayList<ByteArray>(messages.size)
  for (part in chunks) {
    val signed = client.signTransactions(s, part)
    check(signed.size == part.size) { "Wallet returned an unexpected signed transaction count" }
    out.addAll(signed)
  }
  return out
}

  override suspend fun signArbitraryMessage(message: ByteArray, request: WalletRequest): ByteArray {
    if (pk == null || session == null) connect()
    val s = session ?: throw IllegalStateException("MWA session not ready")
    
    // MWA 2.0 spec: sign_messages
    val address = pk?.bytes ?: throw IllegalStateException("Wallet not connected")
    
    // MWA sign_messages takes a list of payloads and a list of addresses.
    // Signs one message with one address.
    val signatures = client.signMessages(s, listOf(message), listOf(address))
    return signatures.first()
  }

  /**
   * signAndSendTransaction (Single Transaction)
   *
   * Signs and sends a single transaction via MWA, returning a structured result.
   * This is the primary method for the new WalletAdapterSignAndSend interface.
   */
  override suspend fun signAndSendTransaction(
    transaction: ByteArray,
    options: SendTransactionOptions
  ): SendTransactionResult {
    if (pk == null || session == null) connect()
    val s = session ?: throw IllegalStateException("MWA session not ready")
    val c = ensureMwaCapabilities()

    return try {
      if (c.supportsSignAndSend()) {
        // Use MWA sign-and-send with options mapped to MwaSendOptions
        val mwaOptions = mapToMwaOptions(options)
        val sigs = client.signAndSend(s, listOf(transaction), options = mwaOptions)
        check(sigs.size == 1 && sigs.single().isNotEmpty()) { "Wallet returned an invalid signature count" }
        val signature = sigs.single()
        SendTransactionResult(
          signature = signature,
          confirmed = options.waitForConfirmation,
          slot = null,
          error = null
        )
      } else {
        // Wallet only supports `sign_transactions`. Two supported fallbacks,
        // in priority order:
        //   1. If the caller injected an [RpcBroadcaster], sign via wallet
        //      then broadcast through that path and return a real signature.
        //   2. Otherwise return the signed raw bytes in `signedRaw` so the
        //      caller can broadcast from their own RPC. Never discard the
        //      signed artifact.
        check(c.supportsSignTransactions()) { "Wallet does not support transaction signing" }
        val signedPayloads = client.signTransactions(s, listOf(transaction))
        check(signedPayloads.size == 1) { "Wallet returned an unexpected signed payload count" }
        val signed = signedPayloads.single()
        val localBroadcaster = broadcaster
        if (localBroadcaster != null) {
          try {
            val signature = localBroadcaster.broadcast(signed, options)
            check(signature.isNotEmpty()) { "RPC broadcaster returned no signature" }
            SendTransactionResult(signature, confirmed = false)
          } catch (e: CancellationException) {
            throw e
          } catch (_: Exception) {
            SendTransactionResult("", confirmed = false,
              error = "Broadcast outcome uncertain; reconcile before retrying", signedRaw = signed)
          }
        } else {
          SendTransactionResult(
            signature = "",
            confirmed = false,
            slot = null,
            error = null,
            signedRaw = signed
          )
        }
      }
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      failedWalletBatch(e, 1).single()
    }
  }

  /**
   * signAndSendTransactions (Batch with Options)
   *
   * Signs and sends multiple transactions via MWA, returning structured batch results.
   * Supports ordered/dependent transactions via waitForCommitmentToSendNextTransaction.
   */
  override suspend fun signAndSendTransactions(
    transactions: List<ByteArray>,
    options: SendTransactionOptions
  ): BatchSendResult {
    if (transactions.isEmpty()) {
      return BatchSendResult(results = emptyList())
    }

    if (pk == null || session == null) connect()
    val s = session ?: throw IllegalStateException("MWA session not ready")
    val c = ensureMwaCapabilities()

    val max = c.maxTransactionsPerRequest ?: transactions.size
    val parts = chunk(transactions, max)
    val results = ArrayList<SendTransactionResult>(transactions.size)

    // Do not advance into another wallet approval after a failed or
    // uncertain chunk. Preserve earlier IDs and any signed artifacts.
    var stopped = false
    val walletSends = c.supportsSignAndSend()
    val mwaOptions = mapToMwaOptions(options)
    for (part in parts) {
      if (stopped) {
        repeat(part.size) { results.add(notAttempted()) }
        continue
      }
      try {
        if (walletSends) {
          val signatures = client.signAndSend(s, part, options = mwaOptions)
          check(signatures.size == part.size && signatures.all { it.isNotEmpty() }) {
            "Wallet returned an unexpected signature count"
          }
          for (signature in signatures) {
            results.add(SendTransactionResult(signature, confirmed = options.waitForConfirmation))
          }
        } else {
          check(c.supportsSignTransactions()) { "Wallet does not support transaction signing" }
          val signedBatch = client.signTransactions(s, part)
          check(signedBatch.size == part.size) { "Wallet returned an unexpected signed payload count" }
          for (signed in signedBatch) {
            if (stopped) {
              results.add(notAttempted(signed))
            } else if (broadcaster == null) {
              results.add(SendTransactionResult("", confirmed = false, signedRaw = signed))
            } else {
              try {
                val signature = broadcaster.broadcast(signed, options)
                check(signature.isNotEmpty()) { "RPC broadcaster returned no signature" }
                // A signature alone is not evidence of confirmation.
                results.add(SendTransactionResult(signature, confirmed = false))
              } catch (e: CancellationException) {
                throw e
              } catch (_: Exception) {
                results.add(SendTransactionResult("", confirmed = false,
                  error = "Broadcast outcome uncertain; reconcile before retrying", signedRaw = signed))
                stopped = true
              }
            }
          }
        }
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        results.addAll(failedWalletBatch(e, part.size))
        stopped = true
      }
    }

    return BatchSendResult(results = results)
  }

  /**
   * Maps Artemis SendTransactionOptions to MWA-specific options.
   */
  private fun notAttempted(signed: ByteArray? = null) =
    SendTransactionResult("", confirmed = false, error = "Not attempted after an earlier batch failure", signedRaw = signed)

  /** Keep reported IDs without treating a partial response as success. */
  private fun failedWalletBatch(error: Exception, size: Int): List<SendTransactionResult> {
    val known = if (error is MwaProtocolException && error.code == MwaErrorCodes.NOT_SUBMITTED) {
      runCatching {
        val data = Json.parseToJsonElement(requireNotNull(error.data)) as JsonObject
        val signatures = data["signatures"] as JsonArray
        require(signatures.size == size)
        signatures.map { entry ->
          if (entry is JsonNull) "" else {
            require(entry is JsonPrimitive && entry.isString)
            Base58.encode(MwaSignatureCodec.decode(entry.content))
          }
        }
      }.getOrNull()
    } else null
    val message = if (error is MwaProtocolException)
      "MWA ${error.code}: ${error.message}; reconcile before retrying"
    else "MWA submission or signing outcome unavailable; reconcile before retrying"
    return List(size) { i ->
      SendTransactionResult(known?.get(i).orEmpty(), confirmed = false, error = message)
    }
  }

  private fun mapToMwaOptions(options: SendTransactionOptions): MwaSendOptions? {
    // Create MWA options from Artemis options
    return MwaSendOptions(
      minContextSlot = options.minContextSlot,
      commitment = when {
        options.waitForConfirmation -> options.commitment.name.lowercase()
        options.waitForCommitmentToSendNextTransaction -> options.batchCommitment.name.lowercase()
        else -> null
      },
      skipPreflight = options.skipPreflight,
      maxRetries = options.maxRetries,
      preflightCommitment = options.preflightCommitment.name.lowercase(),
      waitForCommitmentToSendNextTransaction = options.waitForCommitmentToSendNextTransaction
    )
  }

  /**
   * signAndSendTransactions (Legacy)
   *
   * If the wallet supports sign-and-send, use it and return signatures.
   * Otherwise fall back to sign-only and return an empty signature list.
   *
   * For the fallback path, use MwaFallbackRouter.sendViaRpc(rpc, signedTxBytes) to broadcast with Artemis RPC.
   */
  @Deprecated("Use signAndSendTransactions with SendTransactionOptions instead")
  suspend fun signAndSendTransactionsLegacy(
  transactions: List<ByteArray>,
  request: WalletRequest
): List<String> {
  if (pk == null || session == null) connect()
  val s = session ?: throw IllegalStateException("MWA session not ready")
  val c = ensureMwaCapabilities()

  val max = c.maxTransactionsPerRequest ?: transactions.size
  val parts = chunk(transactions, max)

  if (c.supportsSignAndSend()) {
    val sigs = ArrayList<String>(transactions.size)
    for (part in parts) {
      sigs.addAll(client.signAndSend(s, part, options = null))
    }
    return sigs
  }

  // Sign-only fallback (caller can broadcast). Signing still runs in batches here.
  for (part in parts) {
    client.signTransactions(s, part)
  }
  return emptyList()
}


  suspend fun signThenSendViaRpc(
  rpcSend: suspend (ByteArray) -> String,
  transactions: List<ByteArray>,
  options: MwaSendOptions? = null
): List<String> {
  if (pk == null || session == null) connect()
  val s = session ?: throw IllegalStateException("MWA session not ready")
  val c = ensureMwaCapabilities()

  val max = c.maxTransactionsPerRequest ?: transactions.size
  val parts = chunk(transactions, max)

  // Prefer wallet broadcast when it is supported.
  if (c.supportsSignAndSend()) {
    val sigs = ArrayList<String>(transactions.size)
    for (part in parts) {
      sigs.addAll(client.signAndSend(s, part, options = options))
    }
    return sigs
  }

  // Otherwise: sign-only and broadcast through provided RPC callback.
  val sigs = ArrayList<String>(transactions.size)
  for (part in parts) {
    val signed = client.signTransactions(s, part)
    for (tx in signed) {
      sigs.add(rpcSend(tx))
    }
  }
  return sigs
}


private fun <T> chunk(list: List<T>, maxSize: Int): List<List<T>> {
  if (maxSize <= 0) return listOf(list)
  if (list.isEmpty()) return emptyList()
  if (list.size <= maxSize) return listOf(list)
  val out = ArrayList<List<T>>()
  var i = 0
  while (i < list.size) {
    val end = minOf(i + maxSize, list.size)
    out.add(list.subList(i, end))
    i = end
  }
  return out
}

  private suspend fun ensureMwaCapabilities(): MwaCapabilities {
    val s = session ?: run {
      connect()
      return caps ?: throw IllegalStateException("MWA capabilities not available")
    }
    val current = caps
    if (current != null) return current
    val loaded = client.getCapabilities(s)
    caps = loaded
    return loaded
  }

  suspend fun reauthorize() {
    val s = session ?: throw IllegalStateException("MWA session not ready")
    val token = authStore.get() ?: throw IllegalStateException("No auth token to reauthorize")

    val identity = MwaIdentity(
      uri = identityUri.toString(),
      icon = iconPath,
      name = identityName
    )

    val res = client.reauthorize(s, identity, token)
    authStore.set(res.authToken)
    connectedAccounts = res.accounts
    walletUriBase = res.walletUriBase
    walletIconRef = res.walletIcon
    lastAuthorizeResult = res
  }

  /**
   * Clone the current authorization token.
   * 
   * MWA 2.0 Optional Feature: Creates a new auth token with the same permissions
   * without requiring user interaction. Useful for:
   * - Background operations that need their own token
   * - Multi-window scenarios
   * - Preventing token reuse across different operations
   * 
   * @return A new auth token with the same permissions
   * @throws IllegalStateException if wallet doesn't support clone_authorization
   */
  suspend fun cloneAuthorization(): String {
    val s = session ?: throw IllegalStateException("MWA session not ready")
    val token = authStore.get() ?: throw IllegalStateException("No auth token to clone")
    val c = ensureMwaCapabilities()
    
    if (!c.supportsCloneAuth()) {
      throw UnsupportedOperationException("Wallet does not support clone_authorization")
    }
    
    return client.cloneAuthorization(s, token)
  }

  suspend fun deauthorize() {
    val s = session
    val token = authStore.get()
    if (s != null && token != null) {
      try {
        client.deauthorize(s, token)
      } catch (_: Exception) {
        // Best effort
      }
    }
    disconnect()
  }

  /** Close the MWA session and release all resources. */
  fun disconnect() {
    try { session?.close() } catch (_: Exception) {}
    session = null
    authStore.set(null)
    pk = null
    caps = null
    connectedAccounts = emptyList()
    walletUriBase = null
    walletIconRef = null
    lastAuthorizeResult = null
  }

  /**
   * Sign off-chain messages (e.g. authentication challenges).
   * This maps to MWA `sign_messages`.
   */
  suspend fun signOffChainMessages(messages: List<ByteArray>): List<ByteArray> {
    if (pk == null || session == null) connect()
    val s = session ?: throw IllegalStateException("MWA session not ready")
    val currentPk = pk ?: throw IllegalStateException("Wallet not connected")

    // MWA expects a list of addresses corresponding to each message.
    // Assumes all messages are signed by the connected wallet.
    val addresses = List(messages.size) { currentPk.bytes }

    return client.signMessages(s, messages, addresses)
  }

  /**
   * Sign off-chain messages with detached signature result.
   * 
   * Improved API that returns signatures separately from messages.
   * This is cleaner for verification workflows.
   * 
   * @param messages List of messages to sign
   * @return Pair of (original messages, signatures)
   */
  suspend fun signOffChainMessagesDetached(messages: List<ByteArray>): Pair<List<ByteArray>, List<ByteArray>> {
    if (pk == null || session == null) connect()
    val s = session ?: throw IllegalStateException("MWA session not ready")
    val currentPk = pk ?: throw IllegalStateException("Wallet not connected")

    val addresses = List(messages.size) { currentPk.bytes }
    return client.signMessagesDetached(s, messages, addresses)
  }

  /**
   * Sign a message with a specific account (multi-account support).
   * 
   * @param message The message to sign
   * @param account The account to sign with
   * @return The signed message
   */
  suspend fun signWithAccount(message: ByteArray, account: MwaAccount): ByteArray {
    if (session == null) connect()
    val s = session ?: throw IllegalStateException("MWA session not ready")
    
    val address = java.util.Base64.getDecoder().decode(account.address)
    val results = client.signMessages(s, listOf(message), listOf(address))
    return results.first()
  }

  /**
   * Get a specific account by index (multi-account support).
   */
  fun getAccount(index: Int): MwaAccount? = connectedAccounts.getOrNull(index)

  /**
   * Get a specific account by label (multi-account support).
   */
  fun getAccountByLabel(label: String): MwaAccount? = 
    connectedAccounts.find { it.label == label }
}

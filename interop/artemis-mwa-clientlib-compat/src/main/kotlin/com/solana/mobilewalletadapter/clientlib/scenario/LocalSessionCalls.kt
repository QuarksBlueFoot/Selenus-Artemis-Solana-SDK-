package com.solana.mobilewalletadapter.clientlib.scenario

import android.net.Uri
import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.wallet.mwa.protocol.*
import com.solana.mobilewalletadapter.clientlib.protocol.InsecureWalletEndpointUriException
import com.solana.mobilewalletadapter.clientlib.protocol.MobileWalletAdapterClient as Client
import com.solana.mobilewalletadapter.common.protocol.JsonRpc20Client
import com.solana.mobilewalletadapter.common.protocol.SignInWithSolana
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.future.future

/** One association owns the pending calls and the encrypted connection they use. */
internal class LocalSessionCalls(
    private val session: MwaSession,
    private val scope: CoroutineScope,
    private val timeout: Long
) : Client.SessionBridge {
    private val rpc = MwaClient()
    private val decoder = Base64.getDecoder()

    private fun <T> call(count: Int = 0, block: suspend () -> T) = scope.future {
        try {
            block()
        } catch (e: MwaProtocolException) {
            throw when (e.code) {
                MwaErrorCodes.INVALID_PAYLOADS -> Client.InvalidPayloadsException(e.message, e.data, count)
                MwaErrorCodes.NOT_SUBMITTED -> Client.NotSubmittedException(e.message, e.data, count)
                else -> JsonRpc20Client.JsonRpc20RemoteException(e.code, e.message, e.data)
            }
        }
    }

    override fun authorize(
        identityUri: Uri?, iconUri: Uri?, identityName: String?, chain: String?,
        authToken: String?, features: Array<String>?, addresses: Array<ByteArray>?,
        signInPayload: SignInWithSolana.Payload?
    ) = call {
        val signIn = signInPayload?.let {
            MwaSignInPayload(
                domain = requireNotNull(it.domain), uri = it.uri, statement = it.statement, address = it.address,
                resources = it.resources?.toList(), version = it.version, chainId = it.chainId,
                nonce = it.nonce, issuedAt = it.issuedAt, expirationTime = it.expirationTime,
                notBefore = it.notBefore, requestId = it.requestId
            )
        }
        val grant = rpc.authorize(
            session, MwaIdentity(identityUri?.toString(), iconUri?.toString(), identityName),
            chain, authToken, features?.toList(), addresses?.map(Base64.getEncoder()::encodeToString),
            signIn, timeout
        )
        val endpoint = grant.walletUriBase?.let {
            val uri = Uri.parse(it)
            if (!uri.scheme.equals("https", true) || uri.host.isNullOrEmpty() || uri.userInfo != null) {
                throw InsecureWalletEndpointUriException("Expected an HTTPS wallet endpoint")
            }
            uri
        }
        check(grant.authToken.isNotBlank() && grant.accounts.isNotEmpty()) { "Incomplete wallet authorization" }
        val accounts = grant.accounts.map {
            val key = decoder.decode(it.address)
            check(key.size == 32) { "Invalid Solana account" }
            Client.AuthorizationResult.AuthorizedAccount(
                key, it.label, it.chains?.toTypedArray(), it.features?.toTypedArray(),
                it.displayAddress, it.displayAddressFormat, it.icon?.let(Uri::parse)
            )
        }.toTypedArray()
        val signed = grant.signInResult?.let {
            val key = decoder.decode(it.address)
            check(accounts.any { account -> account.publicKey.contentEquals(key) })
            Client.AuthorizationResult.SignInResult(
                key, decoder.decode(it.signedMessage), MwaSignatureCodec.decode(it.signature), it.signatureType
            )
        }
        Client.AuthorizationResult(grant.authToken, accounts, endpoint, grant.walletIcon?.let(Uri::parse), signed)
    }

    override fun deauthorize(authToken: String) = call<Void?> {
        rpc.deauthorize(session, authToken, timeout)
        null
    }

    @Suppress("DEPRECATION")
    override fun getCapabilities() = call {
        val c = rpc.getCapabilities(session, timeout)
        Client.GetCapabilitiesResult(
            c.supportsCloneAuthorization == true, c.supportsSignAndSend(),
            c.maxTransactionsPerRequest ?: 0, c.maxMessagesPerRequest ?: 0,
            c.supportedTransactionVersions.orEmpty().toTypedArray(), c.features.orEmpty().toTypedArray()
        )
    }

    override fun signTransactions(transactions: Array<ByteArray>) = call(transactions.size) {
        Client.SignPayloadsResult(rpc.signTransactions(session, transactions.asList(), timeout).toTypedArray())
    }

    override fun signMessagesDetached(messages: Array<ByteArray>, addresses: Array<ByteArray>) = call(messages.size) {
        val originals = Array(messages.size) { messages[it].copyOf() }
        val keys = Array(addresses.size) { addresses[it].copyOf() }
        val groups = rpc.signMessageGroups(session, originals.asList(), keys.asList(), timeout)
        Client.SignMessagesResult(Array(originals.size) { i ->
            Client.SignMessagesResult.SignedMessage(originals[i], groups[i].toTypedArray(), keys)
        })
    }

    override fun signAndSendTransactions(
        transactions: Array<ByteArray>, minContextSlot: Int?, commitment: String?,
        skipPreflight: Boolean?, maxRetries: Int?, waitForCommitmentToSendNextTransaction: Boolean?
    ) = call(transactions.size) {
        val options = MwaSendOptions(
            minContextSlot = minContextSlot?.toLong(), commitment = commitment, skipPreflight = skipPreflight,
            maxRetries = maxRetries, waitForCommitmentToSendNextTransaction = waitForCommitmentToSendNextTransaction
        )
        val signatures = rpc.signAndSend(session, transactions.asList(), options, timeout)
        Client.SignAndSendTransactionsResult(signatures.map(Base58::decode).toTypedArray())
    }
}

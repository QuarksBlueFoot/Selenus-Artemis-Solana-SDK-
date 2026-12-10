package com.selenus.artemis.wallet.mwa.walletlib

import com.selenus.artemis.wallet.mwa.protocol.MwaWebSocketServer
import kotlinx.coroutines.channels.Channel

/** Wallet role over the shared local WebSocket engine. */
internal interface WalletTransport {
    fun send(data: ByteArray)
    fun close(code: Int, reason: String)
    val incoming: Channel<ByteArray>
}

/** Bind the URI's port before waiting for the dapp to connect. */
internal suspend fun acceptLocalWalletTransport(port: Int): WalletTransport {
    val server = MwaWebSocketServer()
    val transport = try {
        server.bind(port)
        server.accept(30_000)
    } finally {
        server.close()
    }
    return object : WalletTransport {
        override fun send(data: ByteArray) = transport.send(data)
        override fun close(code: Int, reason: String) = transport.close(code, reason)
        override val incoming: Channel<ByteArray> get() = transport.incoming
    }
}

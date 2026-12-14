package com.selenus.artemis.wallet.mwa.walletlib

import com.selenus.artemis.wallet.mwa.protocol.MwaWebSocketServer
import kotlinx.coroutines.channels.Channel

/** Wallet role over the shared local WebSocket engine. */
internal interface WalletTransport {
    fun send(data: ByteArray)
    fun close(code: Int, reason: String)
    val incoming: Channel<ByteArray>
}

internal suspend fun acceptLocalWalletTransport(server: MwaWebSocketServer): WalletTransport {
    val transport = server.accept(30_000)
    return object : WalletTransport {
        override fun send(data: ByteArray) = transport.send(data)
        override fun close(code: Int, reason: String) = transport.close(code, reason)
        override val incoming: Channel<ByteArray> get() = transport.incoming
    }
}

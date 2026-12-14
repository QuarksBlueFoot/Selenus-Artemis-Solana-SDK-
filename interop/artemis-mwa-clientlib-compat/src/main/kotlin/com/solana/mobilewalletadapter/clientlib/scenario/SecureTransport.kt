package com.solana.mobilewalletadapter.clientlib.scenario

import com.selenus.artemis.wallet.mwa.protocol.MwaLocalWebSocketClient

/** The wallet binds the listener. The dapp only advertises a port and connects. */
interface SecureTransport {
    fun reservePort(): Int
    val port: Int
    fun close()
}

class LocalSocketTransport : SecureTransport {
    @Volatile private var selected = 0
    override val port: Int get() = selected

    @Synchronized
    override fun reservePort(): Int {
        if (selected == 0) selected = MwaLocalWebSocketClient.randomPort()
        return selected
    }

    @Synchronized
    override fun close() { selected = 0 }
}

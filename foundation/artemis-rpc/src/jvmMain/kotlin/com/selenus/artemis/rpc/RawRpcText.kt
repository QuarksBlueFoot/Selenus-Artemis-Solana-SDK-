package com.selenus.artemis.rpc

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction

/** Byte limits apply to UTF-8, including decompressed response bytes. */
internal object RawRpcText {
    fun encode(text: String, limit: Int): ByteArray {
        require(text.length <= limit) { "RPC request exceeds byte bound" }
        val encoded = Charsets.UTF_8.newEncoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .encode(CharBuffer.wrap(text))
        require(encoded.remaining() <= limit) { "RPC request exceeds byte bound" }
        return ByteArray(encoded.remaining()).also { encoded.get(it) }
    }

    fun read(input: InputStream, limit: Int): String {
        val bytes = ByteArrayOutputStream(minOf(limit, 8192))
        val scratch = ByteArray(minOf(limit, 8192))
        var total = 0
        while (true) {
            val count = input.read(scratch, 0, minOf(scratch.size, limit - total + 1))
            if (count == -1) break
            require(count <= limit - total) { "RPC response exceeds byte bound" }
            bytes.write(scratch, 0, count)
            total += count
        }
        return Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(bytes.toByteArray())).toString()
    }
}

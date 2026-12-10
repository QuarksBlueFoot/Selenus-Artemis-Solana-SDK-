package com.selenus.artemis.wallet.mwa.protocol

import java.util.Base64
import kotlin.random.Random
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MwaWireValuesTest {
    @Test
    fun exactTransactionVersionTokens() {
        assertEquals(MwaTransactionFormat.LEGACY, MwaTransactionFormat.fromWireValue("legacy"))
        for (value in listOf<Any>(0, 0L, "0")) assertEquals(MwaTransactionFormat.V0, MwaTransactionFormat.fromWireValue(value))
        for (value in listOf<Any>(1, 1L, "1")) assertEquals(MwaTransactionFormat.V1, MwaTransactionFormat.fromWireValue(value))
        for (value in listOf<Any?>(null, 2, -1, 0.0, 1.0, true, "LEGACY", "2", "01", "1.0")) {
            assertNull(MwaTransactionFormat.fromWireValue(value))
        }
    }

    @Test
    fun signatureEncodingsRoundTripWithoutChangingBytes() {
        val random = Random(9271)
        val encoder = Base64.getEncoder()
        repeat(100_000) {
            val bytes = random.nextBytes(64)
            assertArrayEquals(bytes, MwaSignatureCodec.decode(encoder.encodeToString(bytes)))
            assertArrayEquals(bytes, MwaSignatureCodec.decode(encoder.withoutPadding().encodeToString(bytes)))
        }
    }

    @Test
    fun malformedSignaturesAndWrongResponseCountsFailClosed() {
        val encoder = Base64.getEncoder()
        val signature = encoder.encodeToString(ByteArray(64) { 7 })
        val invalid = listOf("", signature.dropLast(1), signature + "=",
            encoder.encodeToString(ByteArray(63)), encoder.encodeToString(ByteArray(65)),
            encoder.encodeToString(ByteArray(64)), signature.replaceRange(85, 86, "x"), "!" + signature.drop(1))
        for (value in invalid) assertTrue(runCatching { MwaSignatureCodec.decode(value) }.isFailure)
        assertTrue(runCatching { MwaSignatureCodec.decodeBatch(listOf(signature), 2) }.isFailure)
        assertTrue(runCatching { MwaSignatureCodec.decodeBatch(listOf(signature, signature), 1) }.isFailure)
    }
}

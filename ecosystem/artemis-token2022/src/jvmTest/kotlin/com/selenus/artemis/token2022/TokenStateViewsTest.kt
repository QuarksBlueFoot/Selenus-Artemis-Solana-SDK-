package com.selenus.artemis.token2022

import com.selenus.artemis.runtime.WireView
import com.selenus.artemis.runtime.WireCursor
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue
import java.nio.ByteBuffer
import java.nio.ByteOrder

class TokenStateViewsTest {
    @Test
    fun randomizedReadsMatchJvmReference() {
        val source = ByteArray(96)
        val view = WireView.borrow(source, 7, 82)
        val buffer = ByteBuffer.wrap(source).order(ByteOrder.LITTLE_ENDIAN)
        val random = Random(731)
        repeat(100_000) {
            val offset = random.nextInt(75)
            val number = random.nextLong()
            buffer.putLong(7 + offset, number)
            assertEquals(number.toULong(), view.u64(offset))
            assertEquals(number, view.i64(offset))
            assertEquals(buffer.getInt(7 + offset).toUInt(), view.u32(offset))
            assertEquals(buffer.getShort(7 + offset).toInt() and 65535, view.u16(offset))
        }
    }

    @Test
    fun boundsAndCursorFailureAreAtomic() {
        val view = WireView.borrow(ByteArray(8))
        assertFailsWith<IllegalArgumentException> { view.slice(Int.MAX_VALUE, 1) }
        assertFailsWith<IllegalArgumentException> { view.slice(1, Int.MAX_VALUE) }
        assertFailsWith<IllegalArgumentException> { view.copyInto(ByteArray(8), Int.MAX_VALUE) }
        assertFailsWith<IllegalArgumentException> { WireView.borrow(ByteArray(8), Int.MAX_VALUE, Int.MAX_VALUE) }
        val cursor = WireCursor(WireView.borrow(byteArrayOf(2, 1)))
        assertFailsWith<IllegalArgumentException> { cursor.readBool() }
        assertEquals(0, cursor.position)
        assertFailsWith<IllegalArgumentException> { cursor.readU64() }
        assertEquals(0, cursor.position)
        cursor.skip(1)
        assertTrue(cursor.readBool())
        cursor.requireExhausted()
    }

    @Test
    fun fullUnsignedDomainAndBorrowedOwnership() {
        val mint = ByteArray(82)
        mint[45] = 1
        for (i in 36..43) mint[i] = -1
        val view = TokenMintView.open(mint, TokenStateFormat.SPL_TOKEN)
        assertEquals(ULong.MAX_VALUE, view.supply)
        val snapshot = view.base.snapshot()
        mint[36] = 0
        assertEquals(ULong.MAX_VALUE, snapshot.u64(36))
        assertNotEquals(ULong.MAX_VALUE, view.supply)
        val account = ByteArray(165)
        account[108] = 2
        account[109] = 1
        for (i in 64..71) account[i] = -1
        for (i in 113..120) account[i] = -1
        val holding = TokenHoldingView.open(account)
        assertEquals(ULong.MAX_VALUE, holding.amount)
        assertEquals(ULong.MAX_VALUE, holding.nativeReserve)
        assertEquals(TokenHoldingState.FROZEN, holding.state)
    }

    @Test
    fun truncatedAndWrongTypeLayoutsAreRejected() {
        for (size in 0..81) assertFailsWith<IllegalArgumentException> { TokenMintView.open(ByteArray(size)) }
        for (size in 0..164) assertFailsWith<IllegalArgumentException> { TokenHoldingView.open(ByteArray(size)) }
        val extended = ByteArray(170)
        extended[165] = 1
        extended[45] = 1
        assertEquals(4, TokenMintView.open(extended).extensions?.size)
        extended[165] = 2
        assertFailsWith<IllegalArgumentException> { TokenMintView.open(extended) }
        extended[165] = 1
        extended[100] = 1
        assertFailsWith<IllegalArgumentException> { TokenMintView.open(extended) }
        assertFailsWith<IllegalArgumentException> { TokenHoldingView.open(ByteArray(355)) }
        val account = ByteArray(165)
        account[72] = 2
        assertFailsWith<IllegalArgumentException> { TokenHoldingView.open(account) }
    }
}

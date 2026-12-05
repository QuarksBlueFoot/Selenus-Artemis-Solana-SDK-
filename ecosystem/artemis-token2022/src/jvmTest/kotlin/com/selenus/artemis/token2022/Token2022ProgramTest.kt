package com.selenus.artemis.token2022

import com.selenus.artemis.runtime.Pubkey
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class Token2022ProgramTest {

    private val mint = Pubkey.fromBase58("So11111111111111111111111111111111111111112")
    private val source = Pubkey.fromBase58("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
    private val dest = Pubkey.fromBase58("11111111111111111111111111111111")
    private val owner = Pubkey.fromBase58("7nYpDiwWkSM1bAbJhk2mXPUH1KU1U6rZxkrGi3YD2J1S")
    private val authority = owner

    @Test
    fun `transferChecked encodes discriminator 12 with amount and decimals`() {
        val ix = Token2022Program.transferChecked(
            source = source,
            mint = mint,
            destination = dest,
            owner = owner,
            amount = 1_000_000L,
            decimals = 6
        )
        assertEquals(Token2022Program.PROGRAM_ID, ix.programId)
        assertEquals(4, ix.accounts.size)
        // discriminator 12
        assertEquals(12, ix.data[0].toInt())
        // amount as u64 LE
        val amount = ix.data.sliceArray(1..8).foldIndexed(0L) { i, acc, b ->
            acc or ((b.toLong() and 0xFF) shl (i * 8))
        }
        assertEquals(1_000_000L, amount)
        // decimals
        assertEquals(6, ix.data[9].toInt())
    }

    @Test
    fun `burn encodes discriminator 8`() {
        val ix = Token2022Program.burn(
            account = source,
            mint = mint,
            owner = owner,
            amount = 500L
        )
        assertEquals(8, ix.data[0].toInt())
        assertEquals(3, ix.accounts.size)
        assertTrue(ix.accounts[2].isSigner) // owner must be signer
    }

    @Test
    fun `closeAccount encodes discriminator 9 with no data payload`() {
        val ix = Token2022Program.closeAccount(
            account = source,
            destination = dest,
            owner = owner
        )
        assertEquals(9, ix.data[0].toInt())
        assertEquals(1, ix.data.size) // no extra data
        assertEquals(3, ix.accounts.size)
    }

    @Test
    fun `Token-2022 ATA create supports legacy empty and idempotent discriminator`() {
        val create = Token2022Program.createAssociatedTokenAccount(
            payer = owner,
            owner = owner,
            mint = mint,
            ata = dest
        )
        val idempotent = Token2022Program.createAssociatedTokenAccountIdempotent(
            payer = owner,
            owner = owner,
            mint = mint,
            ata = dest
        )

        assertEquals(Token2022Program.ASSOCIATED_TOKEN_PROGRAM_ID, create.programId)
        assertContentEquals(byteArrayOf(), create.data)
        assertContentEquals(byteArrayOf(1), idempotent.data)
        assertEquals(Token2022Program.PROGRAM_ID, create.accounts[5].pubkey)
        assertEquals(Token2022Program.PROGRAM_ID, idempotent.accounts[5].pubkey)
    }

    @Test
    fun `withdrawWithheldTokensFromMint encodes TransferFeeExtension sub-instruction 2`() {
        val ix = Token2022Program.withdrawWithheldTokensFromMint(
            mint = mint,
            destination = dest,
            withdrawWithheldAuthority = authority
        )
        assertContentEquals(hex("1a02"), ix.data)
        assertEquals(listOf(mint, dest, authority), ix.accounts.map { it.pubkey })
        assertEquals(listOf(true, true, false), ix.accounts.map { it.isWritable })
        assertEquals(listOf(false, false, true), ix.accounts.map { it.isSigner })
    }

    @Test
    fun `withdrawWithheldTokensFromAccounts encodes sub-instruction 3 with the source count`() {
        val second = Pubkey(ByteArray(32) { 0x33 })
        val ix = Token2022Program.withdrawWithheldTokensFromAccounts(
            mint = mint,
            destination = dest,
            withdrawWithheldAuthority = authority,
            sourceAccounts = listOf(source, second)
        )
        assertContentEquals(hex("1a0302"), ix.data)
        // 3 base accounts + 2 source accounts; the mint is only read
        assertEquals(listOf(mint, dest, authority, source, second), ix.accounts.map { it.pubkey })
        assertEquals(listOf(false, true, false, true, true), ix.accounts.map { it.isWritable })
        assertEquals(listOf(false, false, true, false, false), ix.accounts.map { it.isSigner })
    }

    @Test
    fun `initializeMint2 encodes decimals, mint authority and optional freeze authority`() {
        val mintAuthority = Pubkey(ByteArray(32) { 0x11 })
        val freezeAuthority = Pubkey(ByteArray(32) { 0x22 })

        val withoutFreeze = Token2022Program.initializeMint2(mint, 6, mintAuthority, null)
        assertContentEquals(hex("1406" + "11".repeat(32) + "00"), withoutFreeze.data)
        assertEquals(listOf(mint), withoutFreeze.accounts.map { it.pubkey })
        assertTrue(withoutFreeze.accounts.single().isWritable)

        val withFreeze = Token2022Program.initializeMint2(mint, 9, mintAuthority, freezeAuthority)
        assertContentEquals(hex("1409" + "11".repeat(32) + "01" + "22".repeat(32)), withFreeze.data)
    }

    @Test
    fun `setTransferFee encodes TransferFeeExtension sub-instruction 5 with bps and maximum fee`() {
        val ix = Token2022Extensions.setTransferFee(
            mint = mint,
            transferFeeConfigAuthority = authority,
            basisPoints = 250,
            maximumFee = 1_000_000L
        )
        assertEquals(Token2022Program.PROGRAM_ID, ix.programId)
        assertContentEquals(hex("1a05" + "fa00" + "40420f0000000000"), ix.data)
        assertEquals(listOf(mint, authority), ix.accounts.map { it.pubkey })
        assertTrue(ix.accounts[0].isWritable)
        assertTrue(ix.accounts[1].isSigner)
    }

    @Test
    fun `setMemoTransferRequired encodes MemoTransferExtension enable 0 and disable 1`() {
        val enable = Token2022Extensions.setMemoTransferRequired(source, owner, enabled = true)
        val disable = Token2022Extensions.setMemoTransferRequired(source, owner, enabled = false)
        assertContentEquals(hex("1e00"), enable.data)
        assertContentEquals(hex("1e01"), disable.data)
        assertEquals(listOf(source, owner), enable.accounts.map { it.pubkey })
        assertTrue(enable.accounts[0].isWritable)
        assertTrue(enable.accounts[1].isSigner)
    }

    private fun hex(value: String): ByteArray =
        ByteArray(value.length / 2) { value.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    @Test
    fun `extensions decode method works with StateWithExtensions`() {
        val baseLen = Token2022StateLayout.MINT_BASE_LENGTH
        val paddingLen = Token2022StateLayout.BASE_ACCOUNT_LENGTH - baseLen
        // Build account data: base + padding + accountType(1=Mint) + TLV(type=1, len=0)
        val tlv = byteArrayOf(0x01, 0x00, 0x00, 0x00)
        val data = ByteArray(baseLen + paddingLen + 1 + tlv.size)
        data[Token2022StateLayout.BASE_ACCOUNT_LENGTH] = 0x01
        tlv.copyInto(data, Token2022StateLayout.BASE_ACCOUNT_LENGTH + 1)

        val decoded = Token2022Extensions.decode(data, baseLen)
        assertTrue(decoded != null)
        assertEquals(Token2022StateLayout.AccountType.Mint, decoded.accountType)
        assertEquals(1, decoded.entries.size)
    }
}

/*
 * Copyright (c) 2024-2026 Bluefoot Labs. All rights reserved.
 * Licensed under the Apache License, Version 2.0.
 */
package com.selenus.artemis.seedvault

import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.TransactionVersion
import com.selenus.artemis.vtx.V0MessageCompiler
import com.selenus.artemis.vtx.V1MessageCompiler
import com.selenus.artemis.vtx.V1TransactionConfig
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * The validator has to read each message format by its own layout. Reading
 * a v1 message as v0 would describe programs and accounts that are not the
 * ones being signed.
 */
class TransactionValidatorFormatTest {

    private val validator = TransactionValidator()
    private val SYSTEM_PROGRAM = "11111111111111111111111111111111"

    private val payer = Keypair.fromSeed(ByteArray(32) { 1 })
    private val recipient = Pubkey(ByteArray(32) { 9 })
    private val blockhash = Pubkey(ByteArray(32) { 7 }).toBase58()

    private fun transfer(lamports: Long): Instruction {
        val data = ByteArray(12)
        data[0] = 2
        for (i in 0 until 8) data[4 + i] = ((lamports shr (8 * i)) and 0xFF).toByte()
        return Instruction(
            Pubkey.fromBase58(SYSTEM_PROGRAM),
            listOf(AccountMeta.signerAndWritable(payer.publicKey), AccountMeta.writable(recipient)),
            data
        )
    }

    @Test
    fun `v1 message is read as v1 with its programs and fee`() {
        val message = V1MessageCompiler.compile(
            feePayer = payer.publicKey,
            recentBlockhash = blockhash,
            instructions = listOf(transfer(5)),
            config = V1TransactionConfig(
                priorityFeeLamports = 1_000,
                computeUnitLimit = 450,
                loadedAccountsDataSizeLimit = 4096,
                heapSize = null
            )
        )

        val parsed = validator.parseMessage(message.serialize())
        assertEquals(TransactionVersion.V1, parsed.version)
        assertEquals(1, parsed.numRequiredSignatures)
        assertEquals(listOf(payer.publicKey, recipient, Pubkey.fromBase58(SYSTEM_PROGRAM)), parsed.accounts)
        assertEquals(SYSTEM_PROGRAM, parsed.instructions.single().programId.toBase58())
        assertEquals(listOf(0, 1), parsed.instructions.single().accountIndexes)
        assertFalse(parsed.hasLookupTables)

        val result = validator.validate(message.serialize())
        val summary = (result as ValidationResult.Safe).summary
        // One signature at the base fee plus the priority fee from the header.
        assertEquals(6_000L, summary.estimatedFee)
        assertEquals(1, summary.requiresSigners)
        assertTrue(summary.programs.single().isKnown)
    }

    @Test
    fun `v1 message with no execution limits is flagged before signing`() {
        val message = V1MessageCompiler.compile(
            feePayer = payer.publicKey,
            recentBlockhash = blockhash,
            instructions = listOf(transfer(5)),
            fillDefaultLimits = false,
            limits = null
        )

        val result = validator.validate(message.serialize())
        val warnings = (result as ValidationResult.Warning).warnings
        assertTrue(warnings.any { it.message.contains("expected to fail") })
    }

    @Test
    fun `v0 message still reads as v0`() {
        val compiled = V0MessageCompiler.compile(
            feePayer = payer,
            recentBlockhash = blockhash,
            instructions = listOf(transfer(5)),
            addressLookupTables = emptyList()
        )

        val parsed = validator.parseMessage(compiled.message.serialize())
        assertEquals(TransactionVersion.V0, parsed.version)
        assertEquals(SYSTEM_PROGRAM, parsed.instructions.single().programId.toBase58())
        assertNull(parsed.priorityFeeLamports)
        assertTrue(validator.validate(compiled.message.serialize()) is ValidationResult.Safe)
    }

    @Test
    fun `unknown message version is a parse error not a guess`() {
        val message = V1MessageCompiler.compile(
            feePayer = payer.publicKey,
            recentBlockhash = blockhash,
            instructions = listOf(transfer(5))
        ).serialize()
        message[0] = 0x82.toByte()

        val result = validator.validate(message)
        assertTrue(result is ValidationResult.ParseError)
        assertTrue((result as ValidationResult.ParseError).message.contains("version 2"))
    }

    @Test
    fun `truncated v1 message is a parse error`() {
        val message = V1MessageCompiler.compile(
            feePayer = payer.publicKey,
            recentBlockhash = blockhash,
            instructions = listOf(transfer(5))
        ).serialize()

        assertTrue(validator.validate(message.copyOf(message.size - 3)) is ValidationResult.ParseError)
        assertTrue(validator.validate(ByteArray(0)) is ValidationResult.ParseError)
    }
}

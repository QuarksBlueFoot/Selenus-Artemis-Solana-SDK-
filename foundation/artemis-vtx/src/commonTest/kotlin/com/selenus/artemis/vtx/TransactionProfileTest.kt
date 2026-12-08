package com.selenus.artemis.vtx

import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.TransactionVersion
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.random.Random
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class TransactionProfileTest {
    private val payer = Keypair.fromSeed(ByteArray(32) { 1 })
    private fun key(value: Int) = Pubkey(ByteArray(32) { value.toByte() })
    private val program = key(2)

    @Test
    fun footprintsMatchEncodedBytesForEachFormat(): Unit = runBlocking {
        val rpc = ScriptedRpc()
        val engine = TxEngine(RpcApi(rpc))
        val instructions = listOf(Instruction(program, listOf(AccountMeta.writable(key(3))), ByteArray(130)))
        for (version in listOf(TxVersion.LEGACY, TxVersion.V0, TxVersion.V1)) {
            val config = TxConfig(version = version, simulate = false)
            val footprint = assertNotNull(engine.planner(payer.publicKey, config).footprint(instructions))
            val wire = engine.buildUnsigned(instructions, payer.publicKey, config)
            assertEquals(wire.version, footprint.version)
            assertEquals(wire.serialize().size, footprint.serializedBytes)
            assertEquals(3, footprint.accounts)
            assertEquals(1, footprint.signatures)
            assertEquals(wire.instructions.size, footprint.instructions)
        }
    }

    @Test
    fun randomizedStructuralMeasurementsMatchCompiledWire() {
        val random = Random(1843)
        val blockhash = key(99).toBase58()
        val keys = (10..45).map(::key)
        repeat(1000) {
            val instructions = List(random.nextInt(1, 16)) {
                Instruction(program, List(random.nextInt(0, 12)) {
                    AccountMeta(keys[random.nextInt(keys.size)], false, random.nextBoolean())
                }, ByteArray(random.nextInt(0, 40)))
            }
            val config = V1TransactionConfig(computeUnitLimit = 200_000, loadedAccountsDataSizeLimit = 900_000)
            val footprint = V1MessageCompiler.measure(payer.publicKey, instructions, config)
            val message = V1MessageCompiler.compile(payer.publicKey, blockhash, instructions, config)
            assertEquals(message.transactionSize, footprint.serializedBytes)
            assertEquals(message.serialize().size + 64 * message.header.numRequiredSignatures, footprint.serializedBytes)
            assertEquals(message.accountKeys.size, footprint.accounts)
            assertEquals(message.header.numRequiredSignatures, footprint.signatures)
            assertEquals(instructions.size, footprint.instructions)
            assertTrue(message.problems().isEmpty())
            instructions.zip(message.instructions).forEach { (original, compiled) ->
                assertEquals(original.programId, message.accountKeys[compiled.programIdIndex])
                assertEquals(original.accounts.map { it.pubkey },
                    compiled.accountIndexes.map { message.accountKeys[it.toInt() and 255] })
                assertContentEquals(original.data, compiled.data)
            }
        }
    }

    @Test
    fun bothPathsRejectUnencodableInstructionBeforeMaterialization() {
        val oversized = listOf(
            Instruction(program, List(256) { AccountMeta.readOnly(key(3)) }, byteArrayOf()),
            Instruction(program, emptyList(), ByteArray(65536))
        )
        for (instruction in oversized) {
            assertFailsWith<IllegalArgumentException> {
                V1MessageCompiler.measure(payer.publicKey, listOf(instruction), limits = V1Limits.FORMAT)
            }
            assertFailsWith<IllegalArgumentException> {
                V1MessageCompiler.compile(payer.publicKey, key(99).toBase58(), listOf(instruction), limits = V1Limits.FORMAT)
            }
        }
    }

    @Test
    fun futureLimitsAreExplicitAndSharedWithThePlanner(): Unit = runBlocking {
        val rpc = ScriptedRpc()
        val engine = TxEngine(RpcApi(rpc))
        val accounts = (10 until 80).map { AccountMeta.readOnly(key(it)) }
        val instructions = listOf(Instruction(program, accounts, ByteArray(4500)))
        val current = TxConfig(version = TxVersion.V1, simulate = false)
        assertNull(engine.planner(payer.publicKey, current).footprint(instructions))
        val future = current.copy(v1Limits = V1Limits.CURRENT.copy(maxAccounts = 96, maxTransactionSize = 8192))
        val footprint = assertNotNull(engine.planner(payer.publicKey, future).footprint(instructions))
        assertEquals(72, footprint.accounts)
        assertTrue(footprint.serializedBytes > 4096)
        val wire = engine.buildUnsigned(instructions, payer.publicKey, future)
        assertEquals(wire.serialize().size, footprint.serializedBytes)
        assertEquals(1, rpc.blockhashRequests)
    }

    @Test
    fun v1PreferenceDoesNotOverrideWalletPolicy() {
        val engine = TxEngine(RpcApi(ScriptedRpc()))
        val instructions = listOf(Instruction(program, emptyList(), byteArrayOf(1)))
        val preferred = TxConfig(version = TxVersion.AUTO, preferV1 = true)
        assertEquals(TransactionVersion.V1, engine.planner(payer.publicKey, preferred).footprint(instructions)?.version)
        val restricted = preferred.copy(allowedTransactionVersions = setOf(TransactionVersion.V0))
        assertEquals(TransactionVersion.V0, engine.planner(payer.publicKey, restricted).footprint(instructions)?.version)
    }
}

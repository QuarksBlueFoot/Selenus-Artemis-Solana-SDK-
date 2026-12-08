package com.selenus.artemis.vtx

import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.TransactionVersion
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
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

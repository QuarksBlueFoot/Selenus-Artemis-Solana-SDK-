package com.selenus.artemis.vtx

import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcHttpException
import com.selenus.artemis.rpc.RpcProtocolException
import com.selenus.artemis.rpc.RpcResponseException
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.Transaction
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs

class CompiledTransactionSubmissionTest {
    private val payer = Keypair.fromSeed(ByteArray(32) { 1 })
    private val cosigner = Keypair.fromSeed(ByteArray(32) { 2 })
    private val program = Pubkey(ByteArray(32) { 3 })
    private val blockhash = Pubkey(ByteArray(32) { 4 }).toBase58()
    private fun inputs(): List<WireTransaction> {
        val instructions = listOf(Instruction(program, listOf(AccountMeta.signer(cosigner.publicKey)), byteArrayOf(1)))
        return listOf(
            WireTransaction.unsigned(Transaction(payer.publicKey, blockhash, instructions).compileMessage()),
            WireTransaction.unsigned(V0MessageCompiler.compile(payer, blockhash, instructions).message),
            WireTransaction.unsigned(V1MessageCompiler.compile(payer.publicKey, blockhash, instructions))
        ).map { it.signedBy(listOf(payer, cosigner)) }
    }

    private fun input(tx: WireTransaction) =
        CompiledSigningInput(tx.messageBytes, tx.signerKeys.zip(tx.signatures).toMap())

    @Test
    fun exactBytesAndContextReachRpcForAllFormats(): Unit = runBlocking {
        val rpc = ScriptedRpc()
        val txs = inputs()
        val result = CompiledTransactionSubmission(RpcApi(rpc)).submit(txs.map(::input), cosigner.publicKey, 777)
        assertEquals(txs.map { it.signature }, result.map { it.signature })
        assertEquals(List(3) { CompiledSubmissionState.ACKNOWLEDGED }, result.map { it.state })
        assertEquals(List<Long?>(3) { 777L }, rpc.sendContextSlots)
        assertEquals(0, rpc.blockhashRequests)
        txs.zip(rpc.sendAttempts).forEach { (original, sent) -> assertContentEquals(original.serialize(), sent.serialize()) }
    }

    @Test
    fun invalidLastInputStopsWholeBatchBeforeRpc(): Unit = runBlocking {
        val rpc = ScriptedRpc()
        val txs = inputs().map(::input)
        val incomplete = txs.last().copy(signatures = txs.last().signatures + (payer.publicKey to null))
        assertFailsWith<IllegalArgumentException> {
            CompiledTransactionSubmission(RpcApi(rpc)).submit(txs.dropLast(1) + incomplete, cosigner.publicKey)
        }
        assertEquals(0, rpc.sendAttempts.size)
    }

    @Test
    fun rpcMismatchStopsRemainingBatchAndPreservesIds(): Unit = runBlocking {
        val rpc = ScriptedRpc()
        rpc.acknowledgement = "wrong"
        val txs = inputs()
        val result = CompiledTransactionSubmission(RpcApi(rpc)).submit(txs.map(::input), payer.publicKey)
        assertEquals(listOf(CompiledSubmissionState.UNCERTAIN, CompiledSubmissionState.NOT_ATTEMPTED,
            CompiledSubmissionState.NOT_ATTEMPTED), result.map { it.state })
        assertEquals(txs.map { it.signature }, result.map { it.signature })
        assertEquals(1, rpc.sendAttempts.size)
        assertIs<RpcProtocolException>(result.first().error)
        assertEquals(CompiledSubmissionErrorKind.PROTOCOL, result.first().errorInfo?.kind)
        assertEquals(listOf(null, null), result.drop(1).map { it.errorInfo })
        assertEquals(listOf(null, null), result.drop(1).map { it.error })
    }

    @Test
    fun errorInfoKeepsANodesAnswerAndNeverATransportMessage() {
        fun info(error: Throwable) = CompiledSubmissionOutcome("sig", CompiledSubmissionState.UNCERTAIN, error).errorInfo
        val refusal = RpcResponseException(
            buildJsonObject { put("code", -32002); put("message", "Blockhash not found") }, "{}"
        )
        assertEquals(
            CompiledSubmissionErrorInfo(CompiledSubmissionErrorKind.RPC, -32002, "Blockhash not found"), info(refusal)
        )
        val transport = info(IllegalStateException("failed to connect to https://rpc.example/?api-key=secret"))
        assertEquals(CompiledSubmissionErrorInfo(CompiledSubmissionErrorKind.TRANSPORT, null, "IllegalStateException"), transport)
    }

    @Test
    fun transportFailureNeverRebuildsOrReplays(): Unit = runBlocking {
        val rpc = ScriptedRpc()
        rpc.sendFailures.add(RpcHttpException(503))
        val result = CompiledTransactionSubmission(RpcApi(rpc)).submit(inputs().map(::input), payer.publicKey)
        assertEquals(CompiledSubmissionState.UNCERTAIN, result.first().state)
        assertEquals(503, assertIs<RpcHttpException>(result.first().error).code)
        assertEquals(CompiledSubmissionErrorInfo(CompiledSubmissionErrorKind.HTTP, 503, "HTTP 503"), result.first().errorInfo)
        assertEquals(1, rpc.sendAttempts.size)
        assertEquals(0, rpc.blockhashRequests)
    }
}

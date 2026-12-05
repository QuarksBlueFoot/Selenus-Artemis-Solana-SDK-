package com.selenus.artemis.vtx

import com.selenus.artemis.rpc.JsonRpcClient
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcException
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.TransactionVersion
import kotlinx.coroutines.runBlocking
import org.junit.Assume
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * Checks v1 transactions built here against a real node. Nothing is sent:
 * the node only simulates, so no funds or secrets are needed.
 *
 * Skipped unless `ARTEMIS_LIVE_RPC_URL` is set to a cluster that has v1
 * enabled, for example `https://api.mainnet-beta.solana.com`.
 * `ARTEMIS_LIVE_FEE_PAYER` may name any funded system account; it is used
 * as the fee payer of a simulation that runs without signature checks.
 */
class V1LiveClusterTest {

  private val url: String? = System.getenv("ARTEMIS_LIVE_RPC_URL")

  private fun rpc(): RpcApi {
    Assume.assumeTrue("ARTEMIS_LIVE_RPC_URL not set", !url.isNullOrBlank())
    return RpcApi(JsonRpcClient(url!!))
  }

  @Test
  fun `node accepts the encoding and the signature of a v1 transaction`(): Unit = runBlocking {
    val rpc = rpc()
    // RFC 8032 test vector 1: a published key, not a wallet.
    val payer = Keypair.fromSeed(hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"))
    val blockhash = rpc.getLatestBlockhash().blockhash
    val tx = V1MessageCompiler.compileAndSign(
      feePayer = payer,
      recentBlockhash = blockhash,
      instructions = listOf(transfer(payer.publicKey, Pubkey(ByteArray(32) { 9 }), 1))
    )
    assertTrue(tx.verifySignatures())

    // With sigVerify on, a node that could not parse the bytes or did not
    // agree on what was signed answers with an RPC error. Reaching a
    // simulation verdict, whatever it is, means both were accepted.
    val result = try {
      rpc.simulateTransactionTyped(tx.toBase64(), sigVerify = true)
    } catch (e: RpcException) {
      throw AssertionError("node rejected the v1 transaction: ${e.message}", e)
    }
    println("v1 sigVerify simulation: err=${result.err} units=${result.unitsConsumed}")
    val err = result.err?.toString().orEmpty()
    assertFalse(err.contains("SignatureFailure"), err)
    assertFalse(err.contains("SanitizeFailure"), err)
    assertFalse(err.contains("UnsupportedVersion"), err)
  }

  @Test
  fun `engine built v1 transfer simulates cleanly and reports what it used`(): Unit = runBlocking {
    val rpc = rpc()
    val payerAddress = System.getenv("ARTEMIS_LIVE_FEE_PAYER")
    Assume.assumeTrue("ARTEMIS_LIVE_FEE_PAYER not set", !payerAddress.isNullOrBlank())
    val payer = Pubkey.fromBase58(payerAddress!!)

    val unsigned = TxEngine(rpc).buildUnsigned(
      instructions = listOf(transfer(payer, Pubkey(ByteArray(32) { 9 }), 1_000_000)),
      feePayer = payer,
      config = TxConfig(version = TxVersion.V1, simulate = false, computeUnitPrice = 1_000)
    )
    assertEquals(TransactionVersion.V1, unsigned.version)

    val result = rpc.simulateTransactionTyped(unsigned.toBase64(), replaceRecentBlockhash = true)
    println(
      "v1 transfer simulation: err=${result.err} units=${result.unitsConsumed} " +
        "loaded=${result.loadedAccountsDataSize} size=${unsigned.serializedSize}"
    )
    assertTrue(result.isSuccess, "simulation failed: ${result.err} ${result.logs}")
    assertEquals(150L, result.unitsConsumed)
    assertNotNull(result.loadedAccountsDataSize, "node reports loaded accounts data size")
  }

  private fun transfer(from: Pubkey, to: Pubkey, lamports: Long): Instruction {
    val data = ByteArray(12)
    data[0] = 2
    for (i in 0 until 8) data[4 + i] = ((lamports shr (8 * i)) and 0xFF).toByte()
    return Instruction(
      Pubkey.fromBase58("11111111111111111111111111111111"),
      listOf(AccountMeta.signerAndWritable(from), AccountMeta.writable(to)),
      data
    )
  }

  private fun hex(value: String): ByteArray =
    ByteArray(value.length / 2) { i -> value.substring(2 * i, 2 * i + 2).toInt(16).toByte() }
}

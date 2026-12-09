package com.selenus.artemis.rpc

import kotlin.test.Test
import kotlin.test.assertTrue
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlinx.serialization.json.*

class RpcConfirmTest {

  @Test
  fun confirmTransactionReturnsTrueWhenFinalized() = kotlinx.coroutines.runBlocking {
    var calls = 0
    val client = JsonRpcClient("http://localhost:8899", transport = object : HttpTransport {
      override fun postJson(url: String, body: String, headers: Map<String, String>): HttpTransport.Response {
        calls += 1
        val requestId = kotlinx.serialization.json.Json.parseToJsonElement(body)
            .let { it as kotlinx.serialization.json.JsonObject }["id"]
        return if (calls < 2) {
          HttpTransport.Response(
            200,
            "{\"jsonrpc\":\"2.0\",\"result\":{\"value\":[{\"confirmationStatus\":\"processed\",\"err\":null}]},\"id\":$requestId}"
          )
        } else {
          HttpTransport.Response(
            200,
            "{\"jsonrpc\":\"2.0\",\"result\":{\"value\":[{\"confirmationStatus\":\"finalized\",\"err\":null}]},\"id\":$requestId}"
          )
        }
      }
    })
    val api = RpcApi(client)
    val ok = api.confirmTransaction("sig", maxAttempts = 3, sleepMs = 1)
    assertTrue(ok)
  }

  @Test
  fun statusCardinalityAndMissingExecutionOutcomeAreRejected(): Unit = kotlinx.coroutines.runBlocking {
    for (items in listOf("[]", "[null,null]", """[{"confirmationStatus":"confirmed"}]""",
        """[{"confirmationStatus":1,"err":null}]""")) {
      val client = JsonRpcClient("https://rpc.example", transport = object : HttpTransport {
        override fun postJson(url: String, body: String, headers: Map<String, String>): HttpTransport.Response {
          val id = Json.parseToJsonElement(body).jsonObject["id"]
          return HttpTransport.Response(200, """{"jsonrpc":"2.0","id":$id,"result":{"value":$items}}""")
        }
      })
      val rpc = RpcApi(client)
      assertFailsWith<RpcProtocolException> { rpc.getSignatureStatusesTyped(listOf("sig")) }
      assertFailsWith<RpcProtocolException> { rpc.confirmTransaction("sig", sleepMs = 0) }
    }
  }

  @Test
  fun processedFailureCanDisappearBeforeConfirmation(): Unit = kotlinx.coroutines.runBlocking {
    var calls = 0
    val client = JsonRpcClient("https://rpc.example", transport = object : HttpTransport {
      override fun postJson(url: String, body: String, headers: Map<String, String>): HttpTransport.Response {
        val id = Json.parseToJsonElement(body).jsonObject["id"]
        val item = if (++calls == 1) """{"confirmationStatus":"processed","err":"AccountNotFound"}"""
          else """{"confirmationStatus":"confirmed","err":null}"""
        return HttpTransport.Response(200, """{"jsonrpc":"2.0","id":$id,"result":{"value":[$item]}}""")
      }
    })
    assertTrue(RpcApi(client).confirmTransaction("sig", sleepMs = 0))
    assertEquals(2, calls)
  }

}

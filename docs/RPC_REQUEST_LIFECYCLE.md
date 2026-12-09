# RPC request lifetime and submission recovery

This development contract applies to the native JVM JsonRpcClient and the common TxEngine pipeline. Other senders, compatibility layers, external wallet-controlled submissions, Jito paths and custom networking require their own qualification.

## Request options

```kotlin
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcRequestOptions

val options = RpcRequestOptions(timeoutMs = 2_000, maxAttempts = 1)
val envelope = client.call("getHealth", options = options)
val account = RpcApi(client.withRequestOptions(options)).getAccountInfoUnsigned(address)
val results = client.callBatch(requests, options)
```

JsonRpcClient.withRequestOptions returns a RpcClient view sharing the parent's HTTP client, routes, rate limits, request IDs and connection pools. Options apply separately to each call through the view. The timeout covers route selection, rate limiting, transport, backoff and all routed batch groups. It is a coroutine deadline, not a hard real-time bound on non-cooperative CPU work or custom blocking code. The attempt limit can only reduce the configured client maximum; for a batch, it applies per group. Positive values are required.

The native OkHttp path uses asynchronous callbacks and cancels the underlying Call when the caller is cancelled. Response bodies are consumed and closed even when cancellation races completion. Custom HttpTransport implementations use interruptible IO and must honor thread interruption or provide bounded network timeouts. A custom transport or application interceptor must not replay writes internally.

## Single-dispatch submission boundary

The SDK retries allowlisted reads and single simulateTransaction calls for transient transport failures within configured limits. Unknown methods and writes do not receive automatic HTTP retries. Native OkHttp uses one-shot bodies and disables automatic connection retry, redirects and authentication follow-ups for those calls. This is not a guarantee that an upstream proxy, custom interceptor or remote provider processes a request exactly once.

A null-ID JSON-RPC error still preserves the server's structured code and message; requestCorrelated is false. It cannot prove a preflight rejection of the particular signed message.

The transaction engine knows its original signed bytes and signature. It may rebroadcast those exact bytes within its existing bounded retry policy. An RPC result that does not match the expected ID, a malformed or unidentified response, or an unclassified exception during submission retains the expected ID as uncertain. A correlated structured preflight error (-32002 with execution error data) can establish rejection before any possible delivery; only BlockhashNotFound in that structured field permits an automatic replacement. A subsequent rejection after an uncertain delivery is not permission to re-sign.

## Confirmation and expiration

The confirmation pipeline distinguishes processed observations from confirmed or finalized execution. A processed failure might disappear with a fork; it is not a confirmed failure. Signature-status response cardinality must match the request and each non-null status must include its execution error field. Invalid response shapes are not successful confirmation.

When finalized block height passes the transaction's last valid height, the engine makes another status lookup and stops rebroadcasting if the outcome is still unknown. BlockhashExpiredException contains the original signature; its meaning is that the observed validity window ended without a known outcome. It does not prove the transaction never executed. This differs deliberately from the prior automatic replacement behavior. An incomplete history index can return null for an already executed transaction. Reconcile trusted history and application state before deciding whether to issue a new transaction.

A coroutine cancellation or request deadline is not proof of non-delivery. Callers using raw submission must retain the known signature before broadcasting. Cancellation continues to propagate rather than being converted into an ordinary transaction failure. Cancellation cannot undo on-chain execution.

## Qualification

The isolated Kotlin/JVM recovery decision test enumerated all 64 three-attempt evidence histories. The request-option helper passed 16,384 combinations of configured and requested attempt limits, invalid-option checks, coroutine deadline and external cancellation cleanup. The exact tested helper source blobs match the committed sources.

The full integration suite includes SubmissionRecoveryTest, TxEnginePipelineTest, RpcEnvelopeTest, RpcConfirmTest and RpcRequestOptionsTest. The latter includes real loopback HTTP tests for cancellation, redirects and 503 replay protection, and custom transport interruption. Those integrated tests have not run successfully on the current development branch. No comparative speed, end-to-end exactly-once or provider certification claim is made.

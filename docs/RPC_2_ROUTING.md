# RPC 2.0 split-service routing

Solana's [December 2026 migration guidance](https://solana.com/upgrades/rpc-v2-0-and-agave-rpc-removal) plans to move 31 standard read methods from Agave to Cloudbreak (account state) and Superbank (history). Agave continues to handle submission, simulation, live-node methods and WebSockets. This is a proposed deployment transition, not an assumption that any current endpoint has upgraded.

## Configure

Use a normal hosted RPC endpoint when a provider already handles routing. For separate, same-cluster services, the JVM client can route explicitly:

```kotlin
import com.selenus.artemis.rpc.JsonRpcClient
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcRouter

val router = RpcRouter.rpc2(
    accountEndpoints = listOf(accountRpc, accountBackup),
    historyEndpoints = listOf(historyRpc),
    liveEndpoints = listOf(validatorRpc)
)
val rpc = RpcApi(JsonRpcClient(router))
```

Every endpoint within and across the configured pools must target the same cluster and appropriate commitment. Configure trusted, sufficiently complete indexes. The router does not infer cluster identity, account-index coverage, current slot, or archival completeness. The preset places the 14 exclusive account-state methods in the account pool, and 17 history methods, including the shared health and slot methods, in the history pool. The preset also routes the proposed service extensions getTokenAccountsByMint to Cloudbreak and getTransactionsForAddress to Superbank. These are separate from the 31 migrated standard methods. Use the raw RPC call interface with the parameters documented by the deployed service; typed wrappers are not provided and service support is not guaranteed. Other methods use the live pool. For a custom route partition use the existing RpcRouter.build DSL. Adding explicit routes through the preset's configure block augments the matching route, so use only endpoints known to serve that method.

Use confirmed or finalized commitment for moved reads. The router does not silently change a request's commitment or remove its context constraints. A service that returns zero or null for an account outside a partial index can still look healthy; a successful getHealth or getSlot is not proof of freshness. Verify index coverage and compare slots against a trusted reference.

## Capability observations

The client learns endpoint/method availability only from a correlated success or a correlated JSON-RPC -32601 response for a known read. Other errors, invalid parameters, transport failures and unidentified responses are not evidence that a method is unavailable. Observations are bounded (1,024 entries by default) and expire (60 seconds by default). Tune with methodCapabilityCache in the router builder.

```kotlin
val status = router.observedCapability(accountRpc, "getBalance")
```

An explicitly allowlisted single read can retry another configured endpoint for that method within the normal maxAttempts budget after -32601. If every route endpoint is known unavailable, RpcMethodUnavailableException is raised until an observation expires. There is no spillover into another pool and no manufactured empty result. A write or unrecognized method never uses this method-discovery retry.

## Batches

For routed batches, each request is assigned to an eligible endpoint before the first post. Requests sharing an endpoint are grouped, and correlated responses are restored to the original input order. Different groups are sent sequentially. A cross-endpoint batch must contain only known read methods; send writes separately. Raw per-item errors remain intact. A -32601 item updates method availability for later requests but is not replayed automatically. Read-group transport retries stay on the chosen endpoint; batches containing writes or unrecognized methods do not automatically retry after transport errors.

Optional rate limiting counts logical calls, not HTTP requests. Global and per-method costs are reserved together for each group in one fixed window. A group that cannot fit the configured rate budget is rejected before any batch group is dispatched; split it explicitly. The limiter is not a distributed quota shared across SDK instances.

## Contextual account reads

Use the opt-in getBalanceUnsignedWithContext, getAccountInfoUnsignedWithContext and getMultipleAccountsUnsignedWithContext methods to preserve the provider-reported evaluation slot. RpcReadOptions forwards minContextSlot and rejects a response below the requested floor before decoding account data. A valid null account retains its context. The caller establishes the floor from an appropriate trusted source on the same cluster and commitment; the SDK does not infer global freshness or verify the provider's index coverage. See [history and contextual reads](HISTORY_AND_CONTEXT.md).

## Request lifetime and confirmation

Use RpcRequestOptions on the JVM client to reduce the attempt limit or bound a logical request or routed batch. Scoped options share the existing router and HTTP transport. Keep deadlines large enough for the configured rate limiter and expected service latency. The SDK does not replay unknown methods or writes through the native HTTP retry loop.

In particular, a missing status on a Superbank deployment without a complete head cache is not proof that a transaction failed. The native TxEngine does not automatically re-sign an acknowledged or uncertain submission after its validity window expires. Reconcile the original signature against trusted, sufficiently indexed history and application state. See [request lifetime and submission recovery](RPC_REQUEST_LIFECYCLE.md).

## Qualification

The routing-policy source passed isolated JVM tests for the 31-method partition, bounded expiring observations, exact method isolation, unsafe split rejection and 10,000 randomized batch layouts. The HTTP integration tests exercise routing, correlation, missing-method discovery, rate validation and write replay protection. Full native SDK and deployed Cloudbreak/Superbank compatibility remain release gates. No automatic discovery of index completeness or provider activation is claimed.

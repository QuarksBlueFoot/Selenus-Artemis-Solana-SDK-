# Historical transactions and contextual account reads

## Inspect a historical transaction

```kotlin
import com.selenus.artemis.vtx.HistoricalTransactionReader
import com.selenus.artemis.vtx.HistoricalTransactionResult

val result = HistoricalTransactionReader(rpc).fetch(signature, "confirmed")
if (result is HistoricalTransactionResult.Found) {
    val receipt = result.receipt
    val transaction = receipt.transaction
    val instructions = receipt.inspectInstructions()
    val outcome = receipt.executionOutcome
}
```

HistoricalTransactionReader requests base64 and maxSupportedTransactionVersion 1 using the native RPC client. It checks the requested fee-payer signature, verifies all required signatures, preserves the exact message and signature slots, and checks the RPC version token when supplied. The optional maxWireBytes constructor argument bounds binary receipt decoding. Its default is 4096 bytes. Increasing this local read bound is not activation of a larger network packet limit.

RpcApi.getTransactionOrNull returns null only for an explicit result:null. The historical reader exposes this as NotFound; that means this RPC cannot return a receipt at the requested commitment, not proof that the transaction never landed. A malformed result remains an error. A returned transaction with meta:null is Found with METADATA_UNAVAILABLE. With metadata, err:null is a provider-reported successful execution; a non-null error is a provider-reported failure. Missing or malformed execution fields are rejected. Slots, fee lamports and optional compute units are read as exact unsigned values. Historical blockhash expiration height is not reconstructed.

For V0, recorded meta.loadedAddresses supplies all writable lookup addresses followed by all readonly addresses, retaining lookup table and original byte index provenance. Count mismatches and invalid compiled indexes are rejected. No present-day lookup table reads are used. If a receipt does not supply required loaded addresses, accounts and inspectInstructions are null; the signed message remains available. Legacy and V1 have no lookup-loaded accounts. Instruction inspection preserves order and repeated account positions. Declared writable privileges are message privileges, not necessarily effective runtime locks. Keep exposed backing buffers stable. Do not rebuild instructions and expect the resulting message to retain its historical signatures.

The reader verifies signatures and message identity, not inclusion or metadata authenticity. In particular, loaded addresses and execution status are not independently authenticated by checking Ed25519 signatures. Use trusted, sufficiently indexed RPC providers and reconcile application state before issuing replacement actions.

## Preserve a minimum evaluation slot

```kotlin
import com.selenus.artemis.rpc.RpcReadOptions

val before = rpc.getBalanceUnsignedWithContext(address)
val current = rpc.getAccountInfoUnsignedWithContext(
    address,
    RpcReadOptions("confirmed", before.context.slot)
)
val batch = rpc.getMultipleAccountsUnsignedWithContext(
    addresses,
    RpcReadOptions("confirmed", current.context.slot)
)
```

These methods are opt-in; previous value-only methods are unchanged. Each returns RpcContextValue with an exact unsigned evaluation slot, optional reported API version, requested commitment, and decoded value. Missing accounts retain their context. minContextSlot is serialized as an integer, including beyond the signed Long range. If a provider reports a slot below the caller's floor, RpcStaleContextException exposes both values. Missing and invalid context is a protocol error. The floor is checked before decoding account payloads.

The contextual multi-account method accepts 1 to 100 addresses, sends one getMultipleAccounts request and preserves response cardinality and null positions. It does not synthesize a snapshot from separate requests. This bounds the standard request contract, not provider-specific response size limits. Use appropriate trusted same-cluster and commitment references. The returned slot is not a proof of global freshness, finality, index coverage, or atomicity between separate calls. An application must choose its own floor and independently validate provider identity and health.

Official contracts: [transaction JSON structures](https://solana.com/developers/docs/rpc/json-structures), [getAccountInfo](https://solana.com/developers/docs/rpc/http/getaccountinfo), [getMultipleAccounts](https://solana.com/developers/docs/rpc/http/getmultipleaccounts), [RPC 2.0 migration](https://solana.com/upgrades/rpc-v2-0-and-agave-rpc-removal).

## Validation

The isolated JVM historical-account-layout harness passed 20,000 randomized cases of account ordering, declared privileges, lookup provenance, missing addresses and malformed indexes. The isolated slot-floor helper passed 100,000 full unsigned range comparisons against BigInteger, plus exact boundaries and invalid commitment checks. Both helper sources match their committed blobs. These harnesses use test dependency types. HistoricalTransactionReaderTest and RpcReadContextTest cover native receipt and RPC integration; full module builds and live provider qualification remain required. No whole-SDK or competitor benchmark is claimed.

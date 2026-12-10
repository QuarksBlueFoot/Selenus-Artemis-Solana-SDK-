# Artemis Kit adapter

An unpublished standalone package for Kit 8.6+ applications that already provide an Artemis compiled-message bridge. It has no production JavaScript dependencies and does not import React Native, Web3.js, Wallet Adapter, Buffer, or Kit at runtime. Kit is an optional type-level peer, not an embedded implementation. The bridge is required; this package does not implement a browser wallet, native signing backend or RPC service by itself.

From the repository root, stage the private package with `node tools/artemis-kit-adapter/stage.cjs`, then use `npm pack --dry-run ./build/artemis-kit-adapter` to inspect its contents. The generated CJS and ESM exports use the same source as the existing React Native Kit entry point. Install a local package only for testing. This staging path does not publish or remove the private flag.

```typescript
import { address, type TransactionPartialSigner } from '@solana/kit';
import { createArtemisKitPartialSigner, createArtemisKitSendingSigner } from '@selenus/artemis-kit-adapter';

const signer: TransactionPartialSigner = createArtemisKitPartialSigner(address(connectedAddress), bridge);
const sendingSigner = createArtemisKitSendingSigner(address(connectedAddress), bridge);
```

For React Native, inject the initialized and authorized Artemis native module. A different host may implement the explicit compiled-message bridge contract. It must validate the account, exact compiled message, signature slots, wallet capabilities, and returned signatures; the JS adapter does not independently verify Ed25519 signatures or attest that a submission landed. The sending signer requests sign-only approval, then delegates exact signed-byte submission. Other signers must already have signed. The bridge receives the minimum context slot as a nonnegative signed-64-bit decimal string. Cancellation before broadcast prevents submission; after broadcast begins the adapter retains the outcome. A lost response is uncertain, not permission to resubmit. An injected bridge must preserve these contracts. Modifying signers, wallet-controlled sends, subscriptions and standalone browser signing are outside this package.

Run the React Native `test:kit` contract tests from the source checkout. The staging tests verify that no runtime host imports or legacy peers are required, compare byte conversion to Node's Base64 reference, and exercise both module formats. Real Kit type checking, native device interoperability and resolved dependency-size comparisons are still release gates.

## Independent RPC transport

The separate /rpc export implements Kit's RpcTransport contract over a caller-provided raw JSON text host. It accepts an explicit lossless codec, checks response IDs and result/error structure, bounds text size, forwards cancellation and never retries or replays a request by itself. For Solana RPC use the existing Kit-compatible bigint codec; plain JSON.parse loses u64 precision. The host must implement exactly one dispatch and honor the signal to stop actual I/O. A cancelled write may still have reached the cluster. Null-ID errors are rejected as unidentified, not correlated to the request. This adapter supports single JSON-RPC requests, not batches or subscriptions. It is not an Android raw RPC bridge implementation.

```typescript
import { createSolanaRpcFromTransport } from '@solana/kit';
import { createArtemisKitRpcTransport } from '@selenus/artemis-kit-adapter/rpc';

const rpc = createSolanaRpcFromTransport(createArtemisKitRpcTransport(host, losslessCodec));
```

Four isolated Node RPC transport tests passed: raw u64 text preservation at the codec boundary, strict correlation, cancellation and no replay on an ambiguous write. The pinned upstream type fixture and resolved Android integration remain release gates.

## Lossless RPC JSON codec

The independent /json export supplies artemisRpcJsonCodec, parseArtemisRpcJson and stringifyArtemisRpcJson. Integral tokens (including nonnegative exponents) decode directly to bigint. Decimal or negative-exponent tokens decode to finite numbers. The writer accepts plain JSON data and bigint, never invokes toJSON, rejects unsafe integer numbers, and does not use special marker objects. Duplicate keys, malformed tokens, excessive depth, excessive integer width, non-plain objects, accessors and cycles fail explicitly. This is a strict RPC data codec rather than a drop-in replacement for every JSON.stringify behavior. Limits are 16,777,216 text characters, 128 nested levels and 1,000 integer digits. Method-specific u64/i64 range validation remains with the API or node. Kit transformers retain responsibility for method-specific response types.

```typescript
import { createArtemisKitRpcTransport } from '@selenus/artemis-kit-adapter/rpc';
import { artemisRpcJsonCodec } from '@selenus/artemis-kit-adapter/json';
const transport = createArtemisKitRpcTransport(host, artemisRpcJsonCodec);
```

Nine local Node transport and codec tests passed, including 50,000 deterministic 64-bit round trips, application bigint toJSON hooks, marker collisions, duplicate keys, bounds and structured RPC error data. The real Kit type fixture and pinned local-validator integration remain qualification gates. No comparative throughput claim is made.

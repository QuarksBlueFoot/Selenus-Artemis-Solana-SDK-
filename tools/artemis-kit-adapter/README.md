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

The separate /rpc export implements Kit's RpcTransport contract over a caller-provided raw JSON text host. It accepts an explicit lossless codec, checks response IDs and result/error structure, bounds text size, forwards cancellation and never retries or replays a request by itself. For Solana RPC use an appropriate lossless bigint codec, including the independent /json export; plain JSON.parse loses u64 precision. The host must implement exactly one dispatch and honor the signal to stop actual I/O. A cancelled write may still have reached the cluster. Null-ID errors are rejected as unidentified, not correlated to the request. This adapter supports single JSON-RPC requests, not batches or subscriptions. The adapter itself is platform-independent. The matching development React Native package now supplies an optional Android raw RPC host; see its native raw RPC guide.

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

## Optional streaming HTTP host

The /rpc export also provides createArtemisFetchRpcHost for Node or browsers with standard streaming Fetch APIs. It is opt-in and can be used with the independent codec without importing Kit at runtime. Keep platform hosts injectable. Android can instead inject the separate raw-rpc host from the matching React Native development package.

```typescript
import { createArtemisFetchRpcHost, createArtemisKitRpcTransport } from '@selenus/artemis-kit-adapter/rpc';
import { artemisRpcJsonCodec } from '@selenus/artemis-kit-adapter/json';
const host = createArtemisFetchRpcHost('https://your-rpc.example', { maxResponseBytes: 16_777_216 });
const transport = createArtemisKitRpcTransport(host, artemisRpcJsonCodec);
```

The host posts exact UTF-8 bytes, forwards cancellation, rejects redirects, omits ambient credentials and reads response chunks within an explicit byte budget. It never initiates an application retry. Fetch implementations, proxies and endpoints are still external trust boundaries; an HTTP error, cancelled write or lost response is not proof that a transaction was rejected. HTTP failures expose a numeric status, not response bodies or endpoint credentials. Use HTTPS for remote endpoints. Browser CORS and platform support remain deployment requirements. Four isolated Node host tests and an actual loopback HTTP exchange passed, including rejection of a 307 redirect without contacting the destination; real Kit type checks, local validator interoperability and platform performance remain release gates.

The pinned Kit 8.6.0 qualification script also runs actual upstream request/response transformers against the default Kit HTTP transport and the Artemis Fetch transport on a common local fixture, including an exact bigint context slot and u64 balance. It separately exercises the injected native host contract through Kit, structured RPC errors and mismatched response IDs. This fixture is not a validator or Android device test, and its execution remains pending where package installation or CI is blocked.

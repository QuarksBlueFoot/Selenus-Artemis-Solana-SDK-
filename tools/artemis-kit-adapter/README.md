# Artemis Kit adapter

An unpublished standalone package for Kit 8.6+ applications that already provide an Artemis compiled-message bridge. It has no production JavaScript dependencies and does not import React Native, Web3.js, Wallet Adapter, Buffer, or Kit at runtime. Kit is an optional type-level peer, not an embedded implementation. The bridge is required; this package does not implement a browser wallet, native signing backend or RPC service by itself.

From the repository root, stage the private package with `node tools/artemis-kit-adapter/stage.cjs`, then use `npm pack --dry-run ./build/artemis-kit-adapter` to inspect its contents. The generated CJS and ESM exports use the same source as the existing React Native Kit entry point. Install a local package only for testing. This staging path does not publish or remove the private flag.

```typescript
import { address, type TransactionPartialSigner } from '@solana/kit';
import { createArtemisKitPartialSigner, createArtemisKitSendingSigner } from '@selenus/artemis-kit-adapter';

const signer: TransactionPartialSigner = createArtemisKitPartialSigner(address(connectedAddress), bridge);
const sendingSigner = createArtemisKitSendingSigner(address(connectedAddress), bridge);
```

For React Native, inject the initialized and authorized Artemis native module. A different host may implement the explicit compiled-message bridge contract. It must validate the account, exact compiled message, signature slots, wallet capabilities, and returned signatures; the JS adapter does not independently verify Ed25519 signatures or attest that a submission landed. The sending signer requests sign-only approval, then delegates exact signed-byte submission. Other signers must already have signed. The bridge receives the minimum context slot as a nonnegative signed-64-bit decimal string. Cancellation before broadcast prevents submission; after broadcast begins the adapter retains the outcome. A lost response is uncertain, not permission to resubmit. An injected bridge must preserve these contracts. Modifying signers, wallet-controlled sends and standalone browser signing are outside this package. The /realtime export handles subscriptions.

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

### Fetch without response streams: React Native

React Native's `fetch` is the `whatwg-fetch` package over its own `XMLHttpRequest`. A response there has no `body` stream, `redirect: "error"` is ignored, and the response has been downloaded in full before `fetch` resolves. The host used to refuse every such response, so `createArtemisFetchRpcHost` and `createArtemisRpc(endpoint)` did not work in a React Native application without a native host. They do now, and the host says what it cannot do there:

- The response is read with `text()`, so the platform decodes it. React Native's decoder replaces malformed bytes instead of refusing them; the streaming path stays strict.
- `maxResponseBytes` is checked against the declared `content-length` before the text is asked for, and against the UTF-8 size of the text afterwards. It refuses an oversized response but cannot stop its download.
- A redirect has already been followed by the time the host sees the response, and for a 307 or 308 the request body went with it. The response reports the address it came from, and one from another origin (scheme, host or port) is refused unread. A redirect within the same origin is not detected.

The endpoint is no longer checked through the platform's `URL` class. React Native's keeps whatever text it is given, and finds a user name and password with expressions that also match an `@` in a path or query, so it both accepted addresses a browser rejects and rejected valid ones such as `https://host/?key=a:b@c`. The host now reads the address itself: `http` or `https`, a host, no user name or password, no fragment, and no space, control character or backslash. That last rule is stricter than a browser's parser, which silently rewrites them.

Evidence: local contracts cover the text path, the byte budget at two, three and four byte characters, bodies that are not streams or cannot be cancelled, origins in different spellings, and the endpoint rules under three platforms (the standard `URL`, a textual one like React Native's, and none). Of 54 single-token faults seeded into the new code, 52 fail a test; the other two are shortcuts that skip counting and change no result. The pinned script runs the host and `createArtemisRpc` over the real `whatwg-fetch` 3.6.20 and `abort-controller` 3.0.0 packages with a scripted `XMLHttpRequest`: request bytes and headers, a `u64` result, a followed redirect, a status failure, the byte budget, and cancellation with a signal that has no reason. No request was made from a React Native application; the native layer under `XMLHttpRequest` is not exercised.

The pinned Kit 8.6.0 qualification script also runs actual upstream request/response transformers against the default Kit HTTP transport and the Artemis Fetch transport on a common local fixture, including an exact bigint context slot and u64 balance. It separately exercises the injected native host contract through Kit, structured RPC errors and mismatched response IDs. This fixture is not a validator or Android device test, and its execution remains pending where package installation or CI is blocked.

Kit refuses to send a request integer above `Number.MAX_SAFE_INTEGER`, so the fixture keeps request values at that bound and returns the larger slot and balance only in responses; the refusal is asserted as its own case, before either transport is reached.

Set `ARTEMIS_DEVNET_LIVE=1` (or `ARTEMIS_DEVNET_RPC` to an endpoint) to add one networked case to the same script. It asks a live validator the same questions through Kit's default transport and the Artemis transport, compares answers that cannot change between the two requests (genesis hash, epoch schedule, rent minimum, the finalized Rent sysvar account), and checks that a node's structured error reaches Kit unchanged. It is skipped by default and is not a device, wallet or submission test.

```sh
ARTEMIS_DEVNET_LIVE=1 bash tools/artemis-kit-adapter/verify.sh
```

The script runs test files in parallel. On a machine short of memory, set `ARTEMIS_TEST_CONCURRENCY` to a small number to limit how many run at once; the tests themselves do not change.

```sh
ARTEMIS_TEST_CONCURRENCY=2 bash tools/artemis-kit-adapter/verify.sh
```

## Codec performance and reproduction

The parser now slices ordinary validated strings directly, invokes the native string decoder only for escaped strings, and avoids splitting and exponentiation for ordinary integer tokens. Normal object keys use direct writes; inherited keys are defined as own data properties so inherited setters and prototype mutation are not invoked. Duplicate keys, UTF-16 escape grammar, integer bounds and nonfinite-number rejection remain enforced.

Two local Node 22.16.0 / V8 12.4 runs on an AMD EPYC 9V74 measured the median of seven warmed, alternating-order samples per operation. Compared to the preceding Artemis codec at commit e565543ef071ab76e73d5a0dd6d21aee67549c18 (blob ed709d66681c672f15723082157ebcd49ea16a4f):

| Synthetic response | UTF-8 bytes | Previous parse (µs) | Revised parse (µs) | Observed speedup range |
| --- | ---: | ---: | ---: | ---: |
| Balance | 124 | 5.411 | 1.902 | 2.81–2.85x |
| 32 accounts | 11,305 | 216.218 | 81.068 | 2.58–2.67x |
| 128 token balances | 26,747 | 862.605 | 321.290 | 2.67–2.68x |

The timing columns are the first run; the range includes both runs. Encoding remained within roughly two percent. All compared implementations must return equivalent decoded fixtures before timing. Three local regression tests passed, including 50,000 deterministic round trips, inherited setters and grammar boundaries. A separate local differential run compared 100,000 grammar samples against the previous parser. These are codec-only timings, not device, network, memory, bundle-size or Kit performance results.

```sh
git show e565543ef071ab76e73d5a0dd6d21aee67549c18:tools/artemis-kit-adapter/rpc-json.js > /tmp/artemis-codec-baseline.cjs
node tools/artemis-kit-adapter/bench-rpc-json.cjs --baseline /tmp/artemis-codec-baseline.cjs
ARTEMIS_BENCHMARK=1 bash tools/artemis-kit-adapter/verify.sh
```

The last command installs the pinned upstream Kit/RPC-spec-types 8.6.0 fixture and benchmarks the actual exported upstream codec (`parseJsonWithBigInts` and `stringifyJsonWithBigInts`), not a reimplementation. The harness reports raw samples, runtime, CPU and fixture sizes; no fixed performance threshold is used in CI.

The encoder keeps a cache of quoted object keys and short repeated strings, such as owner and mint addresses, for the length of one call. A row-shaped response therefore quotes each field name once. The cache is discarded when the call returns and stops probing when values do not repeat. Escaped output is checked against the size limit across chunks.

One run on an Intel Core i9-13900K (Windows 11, median of seven samples, microseconds per operation, Artemis / Kit 8.6.0):

| Synthetic response | UTF-8 bytes | Parse, Node 22.16.0 | Encode, Node 22.16.0 | Parse, Node 26.15.0 | Encode, Node 26.15.0 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Balance | 124 | 1.90 / 11.17 | 1.25 / 2.80 | 1.33 / 4.63 | 1.06 / 1.33 |
| 32 accounts | 11,305 | 85.3 / 557.4 | 36.8 / 59.5 | 68.9 / 324.8 | 24.6 / 34.3 |
| 128 token balances | 26,747 | 329.2 / 1782.3 | 130.0 / 188.2 | 231.5 / 870.1 | 89.1 / 94.3 |
| 128 distinct accounts | 46,415 | 359.4 / 2692.8 | 180.6 / 245.3 | 274.6 / 1459.5 | 143.0 / 160.7 |

Parsing was 3.5 to 7.5 times faster than Kit's codec in this run and encoding 1.06 to 2.2 times faster. The two narrowest encode margins, 6% and 12% on Node 26, are inside run-to-run variation and should be read as a tie. One machine and one run per Node version; not a device, network or memory result.

## Independent V1 wire compiler

The unpublished /v1 export compiles normalized instructions from 32-byte public keys and lifetime bytes into the native V1 wire format. It is independent of Kit, React Native and native networking. No runtime imports or dependencies. Its account privilege union and ordering follow the native Kotlin V1LayoutAnalysis contract: payer first, writable signers, readonly signers, writable unsigned, readonly unsigned; first-seen explicit metas precede program-only keys within a group.

```ts
import { compileArtemisV1, measureArtemisV1 } from '@selenus/artemis-kit-adapter/v1';
const input = {
    feePayer, recentBlockhash, instructions, // raw Uint8Array keys / data
    config: { computeUnitLimit: 200_000, loadedAccountsDataSizeLimit: 64 * 1024 * 1024, priorityFeeLamports: 1000n },
};
const footprint = measureArtemisV1(input);
const compiled = compileArtemisV1(input);
// Sign compiled.messageBytes. Fill the signature slots in compiled.signerKeys order.
```

The measurement does not order accounts or allocate the wire buffer. Compilation allocates one exact-length wire array, with disjoint message and zeroed signature views; signer keys are copied. The output is mutable: retain exact approved message bytes and verify signatures before submission. This is not a signing or verification function. The caller owns instruction semantics, lifetime validity and cluster feature selection. Default policy: 4,096 total signed bytes, 64 accounts, 12 signatures and 64 instructions, matching the existing Kotlin development policy. Custom limits are explicit and do not activate features. The standalone compiler requires explicit nonzero execution limits for nonempty instructions and rejects inline ComputeBudget instructions rather than silently ignoring them. The Kotlin compiler additionally lifts ComputeBudget instructions and fills missing limits; those features, legacy/V0 compilation, base58 input conveniences, ALT planning and Kit transaction-object mapping are outside this initial surface.

The byte vector comes from the repository's pinned TransactionV1Test.kt: exact 172-byte transfer message and 236-byte transaction when the known fixture signature is copied into the slot. The implementation and its contract ran successfully in an isolated JavaScript runtime against that vector, boundary checks and 10,000 deterministic structural oracle comparisons. The checked-in Node test and dual-module/type fixtures are wired into verify.sh; full Node package, Kotlin differential, validator and performance qualification remain gates. No comparative performance result is claimed.

### Prepared V1 compilation

For repeated construction from the same stable intent, use prepareArtemisV1. Preparation resolves privileges and first-seen ordering once, emits the account and instruction segments into a private owned byte array, then releases the intermediate account and instruction graph. The prepared object retains scalar counts and the selected policy, not the caller's mutable arrays. Resource fields can change presence and width, and every new lifetime is supplied explicitly.

```ts
import { prepareArtemisV1 } from '@selenus/artemis-kit-adapter/v1';

const prepared = prepareArtemisV1({ feePayer, instructions });
const footprint = prepared.measure(config);
const next = prepared.materialize(freshBlockhash, config);
// This is a new unsigned transaction. Obtain new approval and signatures.
```

A prepared measurement validates the resource config and adds the exact config width to the known static footprint. Materialization writes the dynamic header and config and copies the private account and instruction segments into a fresh exact-size wire array. It never rehashes public keys, reorders accounts, builds index lists, retains signed bytes, patches an already approved transaction or performs a network retry. The minimum possible valid footprint is checked at preparation and actual config width is checked on every measurement and materialization. The one-shot measurement path also skips instruction-index lists.

The original pinned native byte vector and 10,000 structural oracle cases passed again in an isolated JavaScript runtime. An additional 5,000 generated topologies, each materialized with two different resource configs and lifetimes, matched both the preceding compiler and the revised direct compiler (10,000 materializations). All 16 empty-message config combinations, exact packet boundaries, caller/input mutation isolation, independent output allocations and fresh zeroed signature slots passed. The checked-in contract repeats these comparisons against the current direct compiler; the earlier commit remains the independent regression baseline. No live-node, native-device or competitor performance claim is made.

Reproduce the warm-path and preparation-cost measurements on your target runtime:

```sh
node tools/artemis-kit-adapter/bench-v1-prepared.cjs
```

The benchmark checks byte and footprint parity before timing; it reports preparation separately from steady-state work. Full Node package, upstream Kit, Kotlin differential and validator qualification remain release gates. Rebinding a lifetime or fee always produces a new unsigned message; never use this API to automatically rebuild after an uncertain submission.

#### Recorded local Node measurement

Two separate runs of the checked-in harness on Node 22.16.0 (V8 12.4.254.21-node.26, AMD EPYC 9V74, Linux x64) verified both wire and footprint equality before timing. Each operation was warmed and measured in seven alternating-order rounds of 5,000 operations. The source and benchmark Git blob hashes matched commit d8aa8d7540b77ee342e6feec210d8c54374dcdda. First-run medians:

| Stable fixture | Signed bytes | Prepare once (µs) | Direct compile (µs) | Prepared materialization (µs) | Direct measurement (µs) | Prepared measurement (µs) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Transfer | 236 | 3.624 | 4.519 | 0.902 | 2.773 | 0.063 |
| 24 instructions / 19 accounts | 1,498 | 92.417 | 90.335 | 1.543 | 83.574 | 0.057 |

Across the two runs the direct-to-prepared materialization ratio was approximately 4.9–5.0x for the transfer and 57.3–58.6x for the shared 24-instruction fixture. Preparation is not free: when included, the median-based crossover on these fixtures is two materializations, not a guarantee for other workloads. Prepared measurement timings are particularly short and should not be extrapolated beyond this harness. The [recorded samples](bench-v1-prepared-results.json) include both runs and the tested source hashes. These are within-Artemis, stable-topology, unsigned wire operations only; changing instructions requires new preparation. They exclude signing, signature verification, simulation, networking and memory measurement. They do not establish comparative Kit or end-to-end SDK leadership.

### Prepared ComputeBudget migration

The explicit prepareArtemisV1WithBudget API accepts legacy-style ComputeBudget instructions and normalizes them into V1 config once. The existing prepareArtemisV1 and compileArtemisV1 APIs still require normalized input. The migration boundary recognizes the four current instruction kinds, validates lengths, empty account lists, source ranges and duplicate kinds, and rejects unknown or deprecated variants and budget-only transactions. It retains application instruction order, scalar source settings and the private prepared wire segments, not mutable source arrays.

```ts
import { prepareArtemisV1WithBudget } from '@selenus/artemis-kit-adapter/v1';
const prepared = prepareArtemisV1WithBudget({ feePayer, instructions });
const config = prepared.resolveConfig({ computeUnitLimit: measuredUnits, loadedAccountsDataSizeLimit: measuredBytes });
const tx = prepared.materialize(freshBlockhash, config);
```

Explicit resource overrides win. If an inline micro-lamport price is present, the total priority fee is recalculated from the final CU limit on each materialization, using exact bigint ceiling arithmetic and a u64 result check. Explicit total fees override inherited prices; explicit total fee and explicit unit price together are rejected. An explicit zero is distinct from an absent field. If required limits are not supplied by the instructions or overrides, fail closed unless the caller explicitly opts into fillDefaultLimits, which uses the SDK's heuristic of 200k CU per remaining instruction capped at 1.4M and 64 MiB loaded accounts. These are not simulation results or exact legacy runtime defaults. No signature, durable nonce validity, instruction semantics or on-chain delivery is verified here.

The Kotlin compiler has its own legacy extraction behavior (including leaving malformed and duplicate instructions in place); the JS migration surface is intentionally stricter rather than claiming exact behavior for invalid source transactions. In this change, the native-style 300k CU / 5000 micro-lamport example, 10,000 randomized normalized-vs-direct byte and footprint comparisons, u64 rounding and overflow checks, strict rejection cases and snapshot isolation passed in an isolated JavaScript runtime. The original 10,000 structural comparisons and 10,000 prepared-materialization comparisons also passed against the preceding implementation. The Node test and dual-module/type gates are checked in. Full package, actual Kotlin/Kit differential and validator qualification remain pending. No performance or industry-first claim is made for this migration API.

## Fixed-width Solana address codec

The standalone /address export converts canonical Base58 strings to exactly 32 owned bytes and back, for Solana public keys, program IDs and lifetime specifiers. Text is read five Base58 digits at a time and each chunk is multiplied once by a power of 58^5 held as 16-bit limbs; the other direction multiplies each 16-bit limb by a power of 2^16 held as Base58 chunks. A 32-byte value is at most nine chunks or sixteen limbs, so each direction is one fixed sum of products, and the sums are written out in the source with their constants: 16 lines to decode and 9 to encode, with no table, no loop over one and no `BigInt` anywhere, at load or in a call. Every sum stays below 2^50, which a double represents exactly. There is no runtime dependency. It rejects invalid alphabet characters, incorrect decoded widths, overflow and noncanonical leading zero digits; it neither checks whether a public key lies on the Ed25519 curve nor proves account or blockhash validity.

```ts
import { decodeArtemisAddress, encodeArtemisAddress } from '@selenus/artemis-kit-adapter/address';
const feePayer = decodeArtemisAddress(walletAddress);
const recentBlockhash = decodeArtemisAddress(latestBlockhash);
const printable = encodeArtemisAddress(feePayer);
```

`tryDecodeArtemisAddress` is the same conversion for a value that may not be an address. It answers the 32 bytes, or `null` for anything else, and throws for nothing:

```ts
import { tryDecodeArtemisAddress } from '@selenus/artemis-kit-adapter/address';
const key = tryDecodeArtemisAddress(pasted);
if (key === null) showNotAnAddress();
```

It exists because of what a thrown error costs on Hermes. The general Base58 codec tries the 32-byte conversion first for text of 32 to 44 digits, and instruction data is often that long without being 32 bytes. With the refusal thrown and caught, reading a landed swap with twelve instructions from a node's JSON took 322 µs on a Seeker, and with it answered as `null`, 300 µs. The codec also counts the digits first, since after its leading `1` digits a 32-byte value has at most two possible lengths, and with that the same read takes 278 µs. The decoder that throws is the one that answers `null` with an error made from the reason, so the two cannot disagree, and the tests ask every text of both.

The isolated JavaScript contract passes 20,000 deterministic round trips against a separate bigint reference, 128 leading-zero cases, known System and ComputeBudget program vectors, overflow/noncanonical rejection and independent output storage. The Node and module/type gates are checked in, but actual package qualification and matched upstream benchmarks remain pending. This is a 32-byte codec, not a generic arbitrary-length Base58 replacement or a PDA derivation API.

The table-driven codec was compared with the chunked implementation it replaced on 800,000 generated inputs, 411,380 accepted and 388,620 rejected. It returned the same bytes or the same error message for every one. On an Intel Core i9-13900K (Windows 11, one run, median of 15 samples over 4,096 random keys, microseconds per call):

| Operation | Node 22.16.0: new | previous | Node 26.15.0: new | previous |
| --- | ---: | ---: | ---: | ---: |
| Text to 32 bytes | 0.29 | 5.57 | 0.27 | 4.92 |
| 32 bytes to text | 0.42 | 3.89 | 0.47 | 3.95 |

This compares two Artemis versions, not Artemis with Kit. Every address a transaction compiler touches goes through this codec, so it sets the floor for the /transaction figures below.

### The sums written out, for Hermes

The table-driven codec above looped over two tables of constants. On Node that costs little, because the compiler turns the loops into the arithmetic they describe. Hermes has no compiler, and on a Solana Seeker the same code took 13.4 µs to decode an address and 13.5 µs to encode one, which was most of the time of compiling a transfer or decoding a token account there. Timing variants on the phone showed three costs: reading a typed-array element inside the inner loop (about 29 ns for a multiply and add, against about 9 ns between local variables), one `charCodeAt` call for each character (about 65 ns each), and `Math.floor` or `%` to split each sum. The codec now holds the chunks and limbs in local variables and writes every product out with its constant, reads the text with one `TextEncoder.encodeInto` call where the engine has one that writes what it should (it is tried once at load, and the characters are read one by one otherwise), and splits each decoding sum at 2^32 with integer operations.

| 32-byte address | Seeker, Hermes: now | before | Node 22.16.0: now | before | Node 26.15.0: now | before |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Text to 32 bytes (µs) | 4.19 | 13.4 | 0.34 | 0.30 | 0.34 | 0.28 |
| 32 bytes to text (µs) | 4.36 | 13.5 | 0.55 | 0.60 | 0.44 | 0.59 |

On Node, decoding is 40 to 60 nanoseconds slower than the table-driven loops and encoding 50 to 150 faster; one implementation serves both engines, and the phone is where the time was. The Node columns are a separate, shorter measurement than the table above (nine samples of 400,000 calls over 64 keys, both versions in one process), so compare them with each other and not with that table. The Seeker column is one run of 20,000 calls a sample. What the change did to the work built on addresses is under [Measured on a phone](#measured-on-a-phone-hermes-on-a-solana-seeker).

The new code was compared with the table-driven code on 1,200,000 generated inputs: keys of every shape, their text, and text that is no address (a digit changed, a digit added or dropped, characters outside the alphabet and outside ASCII, values past 32 bytes). 938,075 were accepted and 261,925 refused, with the same bytes, the same text or the same error message from both for every one. The tests check the written-out constants against `BigInt` on 20,000 random keys and 4,000 random strings of digits, at every position around the largest value, and on one address chosen for each sum so that the sum lands just above a multiple of 2^32, where a wrong split gives a wrong answer and where a random address lands about once in 100,000. They run the codec with `TextEncoder` present, absent and broken in four ways, and ask every text of both the decoder that throws and the one that answers `null`. Seeding 1,245 single faults into the source left 84 that the tests pass: 14 in the check that chooses how text is read, where either choice gives the same answers, and the rest in places where the change cannot alter a result, such as the starting value of a variable that is assigned before it is read, a multiple of 2^32 added instead of subtracted just before the value is reduced modulo 2^32, a signed shift of a value that the next step reads as unsigned, or a loop bound that only reads past the end of an array.

## Independent legacy and V0 wire preparation

The unpublished /legacy entry point compiles raw, normalized legacy/V0 instructions, with private prepared message bytes and fresh lifetime binding. It accepts resolved lookup-table snapshots supplied by the caller, never resolves or validates them against a live cluster. Signers and invoked programs stay static. Static roles are merged and ordered with the fee payer first; bytewise or first-seen ordering is explicit, not a claim of Kit's address collation. Every materialization creates independent unsigned signature slots.

The lookup planner optimizes signed wire bytes rather than coverage alone: under the current 64-account policy, each table descriptor costs 34 bytes plus one byte per loaded key, replacing 32-byte static keys. A one-key table is never profitable. Candidate tables are first split into groups that share no account, because the choice inside one group cannot change the best choice in another. A group of up to 12 tables is solved exactly: bounded two-word bitset search maximizes 31 * distinct loaded addresses - 34 * selected tables. A larger group uses deterministic marginal-savings greedy selection and then drops every table left with fewer than two accounts that no other selected table loads; global optimality is not claimed for that fallback. Duplicate table identifiers are rejected, overlapping addresses are loaded only once, and all writable loaded keys precede all readonly loaded keys across tables. Table order follows the selected strategy and input order; semantically equivalent messages can differ in wire bytes from another compiler. Current 1232-byte, 64-account, 12-signature and 64-instruction policy is enforced.

```ts
import { prepareArtemisLegacy } from '@selenus/artemis-kit-adapter/legacy';
const plan = prepareArtemisLegacy({ version: 0, feePayer, instructions, lookupTables });
const footprint = plan.measure();
const fresh = plan.materialize(recentBlockhash);
```

The isolated JavaScript contract matched the existing native Web3JsTransactionParityTest's pinned 1.98.4 legacy message and signed wire (using its known fixture signature), hand-built V0 lookup layouts, and 2,000 randomized exhaustive subset cost comparisons with independent wire decoding. It includes an overlapping-table case in which exact selection saves 28 more bytes than greedy, a 1232-byte packet boundary, the upper 32-bit mask, snapshot isolation and fresh signatures. This is a wire compiler, not signature verification, a live lookup resolver or an actual upstream Kit API replacement. Full Node package, native differential, current Kit and validator qualification remain required.

An earlier greedy fallback could keep a table that its later picks covered completely. With accounts assigned in input order that table loaded nothing, and preparation stopped with a byte accounting error on a valid message. A seeded search found this in 11 of 300,000 selections with 13 or more overlapping tables. The pruning pass removes the case; the same 300,000 selections now pass, and the contract pins a 21-table reproducer plus a 400-round sweep through preparation and inspection.

### Lookup selection on its own

selectArtemisLookupCoverage exposes the selector without a message. Each candidate carries two 32-bit masks marking which of up to 64 account ordinals it can load. The result holds the chosen candidates (the same objects that were passed in), the mode that ran and the signed wire bytes saved.

```ts
import { selectArtemisLookupCoverage } from '@selenus/artemis-core/legacy';
const { tables, mode, saved } = selectArtemisLookupCoverage([
    { lo: 0b00111111, hi: 0, table: tableA },
    { lo: 0b01000111, hi: 0, table: tableB },
    { lo: 0b10111000, hi: 0, table: tableC }
]);
```

Up to 256 candidates are accepted. The strategy argument takes 'auto' (the default), 'greedy' or 'none'. The /transaction compressor uses this function, so both surfaces choose tables the same way.

### Legacy and V0 packet inspection

inspectArtemisLegacyTransaction indexes a legacy or version 0 packet once from a private copy and answers questions without building objects for the whole message: header counts, the lifetime token, a static account by index, signer and writable flags, an instruction's program index, account indexes and data, each lookup entry, and each signature slot. resolveAccounts takes caller-supplied table snapshots and returns static, then writable loaded, then readonly loaded keys, the order the runtime uses. Byte accessors return copies.

```ts
import { inspectArtemisLegacyTransaction } from '@selenus/artemis-core/legacy';
const packet = inspectArtemisLegacyTransaction(wireBytes);
const payer = packet.getAccount(0);
const accounts = packet.resolveAccounts(tableSnapshots);
```

Framing is strict: truncated or trailing bytes, noncanonical compact lengths, out-of-range indexes and counts above the current policy are rejected. hasSignature reports a nonzero slot; no signature is verified and no table is fetched. The pinned Kit 8.6.0 script compares exact signed bytes, roles and lookup order with Kit for generated packets.

## Kit transaction objects

The /transaction entry point takes the transaction message objects a Kit application already builds and returns the objects Kit's own functions return, without importing Kit. It covers the steps between a message and a packet:

| Function | Kit 8.6.0 counterpart | Result |
| --- | --- | --- |
| compileArtemisKitTransaction | compileTransaction | Frozen transaction with the same message bytes, signer order and lifetime constraint |
| measureArtemisKitTransaction | getTransactionMessageSize | Exact message and packet sizes with signer, account and table counts, without compiling |
| encodeArtemisKitTransaction | getTransactionEncoder().encode | Wire bytes; a missing signature is written as 64 zero bytes |
| decodeArtemisKitTransaction | getTransactionDecoder().decode | Transaction object; an all-zero signature reads as null |
| decompileArtemisKitTransactionMessage | getCompiledTransactionMessageDecoder().decode, then decompileTransactionMessage | The message object Kit rebuilds from message bytes |
| compressArtemisKitTransactionMessage | compressTransactionMessageUsingAddressLookupTables | A version 0 message that references the tables which make it smallest |
| createArtemisKitTransactionMeter | getTransactionMessageSize after each appended instruction | The running size of a message as it grows, with an instruction that would pass a limit left out |

```ts
import { type Transaction } from '@solana/kit';
import {
    compileArtemisKitTransaction, compressArtemisKitTransactionMessage, encodeArtemisKitTransaction,
    measureArtemisKitTransaction
} from '@selenus/artemis-kit-adapter/transaction';

const packed = compressArtemisKitTransactionMessage(message, addressesByLookupTableAddress);
if (measureArtemisKitTransaction(packed).transactionBytes > 1232) throw new Error('Split this message');
const transaction = compileArtemisKitTransaction<Transaction>(packed);
// Sign with Kit as usual, then serialize.
const wire = encodeArtemisKitTransaction(signedTransaction);
```

Legacy, version 0 and version 1 messages are supported. The compiler reads the message once and keys accounts by their address text, so a repeated account costs one map probe. It applies Kit's role-merging rules, sorts each role group with Kit's address collation implemented directly on the Base58 alphabet (no Intl.Collator), and decodes each distinct address once. The type parameter names the transaction type the caller wants back. The default is a structural type, which keeps the core package free of Kit's declarations.

measureArtemisKitTransaction answers how large a message is and how many signatures it needs without sorting, decoding Base58 or allocating the message, so a packer can try many candidates cheaply. It does not validate address text; the compiler does.

createArtemisKitTransactionMeter keeps that answer current while a message grows. `append(instruction, byteLimit, instructionLimit)` adds an instruction and returns true, or leaves the meter exactly as it was and returns false with `refusal` set to `bytes`, `instructions`, `accounts`, `signers` or `instruction-accounts`. `appendAll` records a group whole or not at all, and `sizeWith` returns the size a group would lead to without recording it. Each call costs the accounts of the instructions it is given, not the message so far, and the sizes are those of measureArtemisKitTransaction for the same instructions. An instruction no message could hold with what is already there is a RangeError, as it is for the compiler. The [transaction planner](#transaction-plans) is built on it.

```ts
import { createArtemisKitTransactionMeter } from '@selenus/artemis-core/transaction';

const meter = createArtemisKitTransactionMeter({ version: 0, feePayer: payer, instructions: [] });
const batch = [];
for (const instruction of transfers) {
    if (!meter.append(instruction, 1232)) break;      // meter.refusal says which limit
    batch.push(instruction);
}
// 21 System transfers to distinct recipients: meter.transactionBytes === 1197
```

compressArtemisKitTransactionMessage differs from Kit on purpose. Kit moves every eligible account into the first table that contains it. Artemis counts wire bytes: a table costs 34 bytes and each account it loads saves 31, so a table that would load a single account is left out, and overlapping tables are chosen by the selector described under /legacy. Tables the message already references are reused at no extra cost. The fee payer, signers, invoked programs and accounts already loaded from a table are never moved. When nothing gets smaller the same message object is returned. The result compiles with either compiler.

The account, signer and instruction limits are Kit's. Artemis is stricter in four places where Kit compiles bytes no validator accepts: a lookup-table account in a legacy or version 1 message, a lookup-table account marked as a signer, a lifetime token that is not 32 bytes, and an account entry whose lookupTableAddress is present but undefined. Each throws a RangeError. decodeArtemisKitTransaction is as permissive as Kit's decoder past the signer keys and does not validate the rest of the message. decompileArtemisKitTransactionMessage parses strictly and rejects truncated, trailing or out-of-range bytes; a version 0 message with lookups needs the same addressesByLookupTableAddress map Kit needs. No signature is verified and nothing is fetched.

The local contract pins Kit 8.6.0's message bytes for a legacy, a version 0 and a version 1 fixture, compares the collation with Intl.Collator, and takes generated messages through measure, encode, decode and decompile, cross-checking packets with the /legacy and /v1 inspectors. The pinned Kit script builds 4,500 generated messages per run and requires the same accept-or-reject decision as Kit and, for accepted messages, identical compiled bytes, lifetime constraints, signer maps, wire bytes, decoded transactions and decompiled messages. On 3,000 more it requires that Artemis compression is never larger than Kit's and keeps every account. In a separate run over 2,878 generated messages the compressed total was 1,922,456 bytes for Artemis and 1,956,560 for Kit, from 2,055,757 uncompressed. Generated messages are not mainnet traffic, and no device run is included.

### Transaction benchmark against Kit

bench-transaction.cjs loads the installed Kit 8.6.0 and asserts that both sides return identical results before any timing. It uses three fixtures: a legacy transfer (215 wire bytes), a version 0 routed swap with six instructions over 26 accounts and three lookup tables, and a version 1 batch with twelve instructions over 40 accounts and a resource configuration. Each figure is the median of 15 samples of about 25 ms, with a collection between samples.

One run per Node version on an Intel Core i9-13900K (Windows 11), microseconds per call, Artemis / Kit 8.6.0:

| Operation | Legacy transfer | V0 swap | V1 batch |
| --- | ---: | ---: | ---: |
| Compile, Node 26.15.0 | 1.85 / 157.9 | 9.15 / 490.2 | 23.2 / 1178.8 |
| Measure | 0.20 / 127.7 | 1.71 / 548.9 | 3.70 / 1193.2 |
| Encode | 1.99 / 2.64 | 0.43 / 2.14 | 0.80 / 3.04 |
| Decode | 2.07 / 23.5 | 7.02 / 102.2 | 3.67 / 36.2 |
| Decompile | 4.83 / 54.1 | 13.0 / 189.8 | 37.4 / 557.4 |
| Compile, Node 22.16.0 | 2.27 / 643.3 | 11.0 / 1008.4 | 23.6 / 1636.6 |
| Measure | 0.23 / 338.0 | 2.17 / 713.3 | 3.73 / 1567.6 |
| Encode | 0.49 / 1.84 | 0.52 / 1.87 | 0.68 / 3.14 |
| Decode | 1.65 / 40.9 | 1.67 / 125.8 | 3.58 / 48.2 |
| Decompile | 3.35 / 106.9 | 29.8 / 262.8 | 36.0 / 842.0 |

Kit's getTransactionMessageSize compiles the message and measures the result, so its Measure row costs about what its Compile row does. Compressing the swap took 5.97 µs against 14.65 µs on Node 26 and 8.01 µs against 25.15 µs on Node 22; the message shrank from 1,068 static bytes to 640 with Artemis and 643 with Kit.

Node 26 reports V8's total allocated heap bytes, which gives an allocation figure per call (Artemis / Kit 8.6.0, bytes):

| Operation | Legacy transfer | V0 swap | V1 batch |
| --- | ---: | ---: | ---: |
| Compile | 2,820 / 184,654 | 16,475 / 536,666 | 22,951 / 1,424,988 |
| Measure | 1,276 / 166,905 | 5,284 / 529,556 | 8,530 / 1,430,806 |
| Encode | 262 / 1,922 | 284 / 2,038 | 287 / 3,947 |
| Decode | 1,220 / 25,520 | 1,236 / 93,349 | 4,054 / 40,269 |
| Decompile | 4,172 / 54,032 | 16,459 / 171,000 | 37,324 / 510,084 |

Read these with their limits. It is one machine and one run per Node version, taken while the machine was short of memory. Kit's times moved a great deal between runs (its legacy compile ranged from 112 to 349 µs in earlier Node 26 runs), so the ratios are indicative, not constants. Encode is dominated by one buffer allocation and is the noisiest row. The allocation counter excludes array-buffer backing stores above 64 bytes and does not exist on Node 22. Hermes, browsers and devices are not measured. The [raw samples and source hashes](bench-kit-results.json) for this run and for the JSON, Base58 and subscription tables in this guide are retained. Reproduce with:

```sh
ARTEMIS_BENCHMARK=1 bash tools/artemis-kit-adapter/verify.sh
```

## Keys, signatures and derived addresses

The /keys entry point holds what Kit takes from `@solana/keys` and the derivation half of `@solana/addresses`: SHA-256, SHA-512, Ed25519 key pairs, signing and verification, program-derived addresses and Base58 signature text. Kit reaches all of these through `crypto.subtle`, so every one of its calls is asynchronous and needs a runtime with WebCrypto Ed25519 and SHA-256, or a polyfill. This code calls no host cryptography. Every function returns at once, and the same source runs on Node, in a browser and on Hermes.

| Kit 8.6.0 | Artemis | Result |
| --- | --- | --- |
| `createKeyPairFromPrivateKeyBytes`, `createKeyPairFromBytes` | `createArtemisKeyPair(bytes)` | Same public key and address. The 64-byte form is refused unless its public half is the one the seed produces |
| `generateKeyPair` | `generateArtemisKeyPair()` | Seed from `crypto.getRandomValues`, or from a function you pass; no weaker fallback |
| `grindKeyPair`, `grindKeyPairs` | `grindArtemisKeyPair`, `grindArtemisKeyPairs` | Search by RegExp or synchronous address predicate. The plural form accepts `amount` and returns distinct keys. |
| `grindKeyPairSigner`, `grindKeyPairSigners` | `grindArtemisKeyPairSigner`, `grindArtemisKeyPairSigners` | Same search under `/signers`. Call `signer.keyPair.destroy()` when finished. |
| `signBytes` | `keyPair.sign(message)` | Byte-identical signatures (Ed25519 is deterministic) |
| `verifySignature` | `verifyArtemisSignature(key, signature, message)` | The validator's strict rule, described below |
| `verifySignature` with a `CryptoKey` imported once | `createArtemisVerifier(key).verify(signature, message)` | The same answers from a key prepared for many checks, described below |
| `getProgramDerivedAddress` | `findArtemisProgramAddress({ programAddress, seeds })` | Same address and bump |
| `createProgramDerivedAddress`, `createAddressWithSeed` | `createArtemisProgramAddress`, `createArtemisAddressWithSeed` | Same address |
| `isOffCurveAddress` | `isArtemisOnCurve` (negated) | Same on every address a hash can produce; see below |
| `getBase58Decoder().decode(signatureBytes)` | `encodeArtemisSignature`, `decodeArtemisSignature` | Same text; decoding accepts only the canonical form |

```ts
import { createArtemisKeyPair, createArtemisVerifier, findArtemisProgramAddress, verifyArtemisSignature } from '@selenus/artemis-core/keys';
import { decodeArtemisAddress } from '@selenus/artemis-core/address';

const keyPair = createArtemisKeyPair(seed);                 // 32-byte seed or 64-byte secret key
const signature = keyPair.sign(messageBytes);               // Uint8Array(64), no await
verifyArtemisSignature(keyPair.address, signature, messageBytes);   // true

const oracle = createArtemisVerifier(oracleAddress);        // a key that will check many signatures
for (const update of updates) if (!oracle.verify(update.signature, update.bytes)) reject(update);

const [associated, bump] = findArtemisProgramAddress({
    programAddress: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
    seeds: [owner, 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', mint].map(decodeArtemisAddress)
});
```

A key pair keeps its secret inside a closure. `publicKey` returns a copy, `secretKey()` works only when the pair was created with `{ extractable: true }`, and `destroy()` zeroes what the pair holds. Signing clears the shared scratch it used.

Verification follows the rule validators apply to transaction signatures (strict verification in the curve25519-dalek family): S must be below the group order, neither the public key nor R may be a small-order point, and R must equal, byte for byte, the encoding of S·B − k·A. WebCrypto implementations differ on these edge cases; Kit adds its own small-order check in front of the platform. The test suite runs the twelve published edge cases of ed25519-speccheck and expects the strict row exactly: only case 3 is accepted.

#### A single check with scalars of half the length

A check asks whether S·B − k·A − R is the neutral point, and nearly all of its cost used to be the 253 doublings that carry the challenge k. `verifyArtemisSignature` now puts two numbers of about 128 bits in its place. Euclid's algorithm on eight times the group order and k passes through pairs (u, v) in which v is u·k modulo eight times the group order, and the first v below 2^128 comes with a u of at most 2^127. For such a pair, u·(S·B − k·A − R) is (u·S)·B − v·A − u·R. With u·S reduced and cut in two at bit 128, that is four scalars of half the length sharing 128 doublings: two for the base point, read from a table of its odd multiples and of the odd multiples of 2^128·B, one for the key and one for R.

Dividing the challenge this way is the method of Antipa, Brown, Gallant, Lambert, Struik and Vanstone (2005), which Pornin applied to EdDSA in 2020. Three details here keep the strict rule exact, bit for bit, with nothing accepted or refused that was not before:

- **The modulus is eight times the group order.** A key may have a part of small order; only a key that is nothing else is refused. For such a key v·A equals u·k·A only when v and u·k agree modulo the order of every point on the curve, which is a divisor of eight times the group order.
- **u is odd.** u times a point is neutral exactly when the point is, provided u is prime to the point's order. Of two neighbouring pairs from Euclid's algorithm at least one has an odd u, and when the first pair below 2^128 has an even one, the pair before it is used.
- **R's bytes are required to be below the prime before R is decompressed.** The old check compared R's bytes with an encoding; this one compares points, and the two are the same statement once R has only the one encoding.

The sum needs no inversion at the end: it is neutral when its X is zero and its Y equals its Z. On Node 22.16.0 a check of 200 bytes went from 182 µs to 114 µs, of which the shorter scalars are about 45 µs and the [field](#thirteen-limbs) the rest. The tests sign with the scalar itself for 768 combinations of a key and a nonce that each carry a multiple of the point of order eight, and expect acceptance exactly where the arithmetic says S·B − k·A is R; fourteen of those signatures are fixed vectors in the file that runs on Hermes. The pairs themselves are compared with Euclid's algorithm in bigint for 4,000 generated challenges and 2,400 chosen to give long quotients, the most steps, and remainders at each power of two.

`createArtemisVerifier(key)` is for a key that checks many signatures, as an imported `CryptoKey` is in Kit. A plain check, with its scalars halved, still spends most of its time on 128 doublings and the square roots that decompress the key and R. A verifier puts the key's multiples in a table instead, and a check becomes a sum of table entries for the key and for the base point. The table starts with four rows, built at the first check, and with them a check needs 60 doublings. The chain those rows were read from is kept, so after five checks the other twelve rows are added without walking it again; a check then needs 12 doublings, and the table is 20 KB. The answers are those of `verifyArtemisSignature` for every signature, and a key that is not a point or is of small order gives a verifier that answers false. A first check costs about 1.6 times a plain one, so for a single signature call `verifyArtemisSignature`.

The curve test behind derived addresses is also the validator's. A compressed point is on the curve when its y coordinate, taken modulo the prime, has a matching x; the sign bit is not checked against x = 0. Kit instead reports the two encodings with x = 0 and the sign bit set as off the curve. No SHA-256 output will ever be one of them in practice, so derived addresses agree, and the pinned script asserts both the agreement on generated addresses and the difference on that encoding.

That test takes no square root. An encoding is a point when (y² − 1)(d·y² + 1) is a square modulo the prime, and whether it is can be read from the Jacobi symbol, which needs no modular power: the prime and the value are walked down by halving and adding, the way a binary greatest-common-divisor runs, while the symbol's sign is carried along. Twenty-six steps at a time are worked out on the low 32 bits and applied to the whole numbers as one 2 by 2 matrix of non-negative entries, so that every product stays below 2^53 and doubles carry it exactly. These are Bernstein and Yang's division steps in the non-negative form libsecp256k1 uses for the same symbol, arranged here for 26-bit limbs in doubles. The walk replaces a chain of 252 squarings, and it is why deriving an address takes about a third of the time it did. The same walk, applied to a second pair of numbers, inverts a field element in under half the time of the chain of squarings; the prepared verifier uses it to encode its result, and the tables are built with it. A walk that has not finished in 96 turns hands over to the squarings. No value has been found that needs more than 72.

The time a walk takes depends on the value, so no secret goes through one as it is. A signature's R and a new key's public key are encoded from a point whose z says something about the secret scalar that produced it, and until now that z was inverted by the chain of 254 squarings, whose steps are the same for every value. Now z is multiplied by a mask first: 255 secret bits that are as good as random and independent of the scalar. For a signature they are the low half of the 64-byte hash the nonce is reduced from, whose high half alone already spreads the nonce evenly over the group order; for a key they are the nonce prefix, the half of the seed's hash the scalar does not come from. Whatever z is, the product is spread evenly over the field, so the time of its walk says nothing about z, and the inverse of the product times the mask is the inverse of z. A product of zero, or a walk that does not finish, takes the chain. The walk's scratch is cleared afterwards. This takes 4 to 5 µs off every signature and every key on Node 22.16.0. A search for an address keeps the chain: it inverts once for a whole window.

A string seed is UTF-8, as in Kit, with one difference: a lone surrogate is refused, where `TextEncoder` would substitute U+FFFD and derive an address for different text. An address is a seed only as its 32 bytes; as text it is longer than a seed may be and is refused.

<a id="thirteen-limbs"></a>Field arithmetic uses thirteen limbs held in doubles, 20 and 19 bits wide: limb i starts at bit ⌈255·i/13⌉, so 255 bits fill them exactly and the wrap constant is 19. Two limbs whose starting bits add up to one more than the start of the limb their product lands in give a product that counts twice, so each term is taken with 1, 2, 19 or 38. That makes 169 terms a multiplication where the fifteen limbs of 17 bits used before made 225, and a column of thirteen stays below 2^53 while each limb of both factors is within eight times half its width, which is room for sums of four products to be multiplied without a carry in between. On Node 22.16.0 a multiplication went from 63 ns to 51 ns and a squaring from 43 ns to 34 ns, and a run of squarings, as in a square root or the chain, keeps its limbs in local variables from one squaring to the next (30 ns each). The carries described [below](#written-for-an-interpreter) took the first two to 35 and 25 ns. Scalar arithmetic uses thirteen 21-bit limbs, so signing and derivation involve no bigint. The fixed-base multiplication reads its table through masks, never by a secret index, and takes the same steps for every scalar. That is care, not a guarantee: JavaScript engines make no constant-time promise, and this code has had no independent audit. Keep user funds behind a wallet, Seed Vault or a hardware signer; use these keys for servers, tests, session keys and verification.

Kit's own functions take `CryptoKey` objects; the /webcrypto entry point, below, makes them from this code. Key files are the next section but one, and Kit's error codes are the /errors entry point.

Evidence: `keys.contract.cjs` compares hashes with Node's at every length across the block boundaries, runs the RFC 8032 vectors, compares 1,200 generated keys and signatures with Node's Ed25519, checks the curve test against a bigint reference on generated and special encodings, compares 1,500 derivations with an independent one, compares a prepared verifier with the plain check and with signatures made by Node at both sizes of its table, on the twelve published edge cases, on S + L, on small-order keys and on a key that is not a point, and loads the source with its internals visible to test field products at their stated bound (every limb at eight times half its width, in each pattern of signs), repeated squaring against separate squarings, the masked encoding against the plain one for masks of every kind including zero and the prime, the number of walks a signature and a check take, and scalar reduction at every boundary of the group order against bigint, and to compare the walk's squares and inverses with bigint powers on values near zero, near the prime, around every power of two and with limbs at their bound, then again with the walk cut to three turns so that the squarings answer. The pinned script compares keys, signatures, derived addresses and signature text with Kit 8.6.0. A seeded-fault check outside the repository changed the source in 60 places; the tests failed for 59 of them. The one that passed compares 31 of the 32 bytes of R; it changes no reachable outcome, because R is hashed into the challenge and a changed R gives a different point. For the curve test, the open inverse, the tables and the prepared verifier, changing one operator or constant at a time made 923 faulty copies of the source, and the tests fail on 808. The 115 that pass were read: buffers one element longer than needed and loops that run over an element that is always zero, signed and unsigned shifts of values that are never negative, other valid choices of the walk's step rule and its limit, values the squarings answer identically when the walk hands over, work that is done and not needed (a coordinate computed and unused, a chain one step longer, an inverse nobody reads), and the comparison of R again.

For the changes of December 17, 2026 (the thirteen-limb field, the check with short scalars and the masked encoding), the code before and the code after were run side by side for 120,000 rounds: every key pair and signature was the same, and 2,340,000 verifications of signatures, of signatures and keys and messages with one bit changed, of generated bytes, of encodings at the edges of the field and of keys and nonces with a part of small order had the same answer, 240,211 of them accepted. Changing one operator or constant at a time in the new code made 2,174 faulty copies; the tests fail or do not finish on 1,992. The 182 that pass were read. They are the kinds listed above, and four more: a carry taken differently in a pass whose result the next step carries again, which leaves the same limbs; a quotient guessed lower in Euclid's algorithm, which takes more steps to the same pair; a table or a mask that is built and not needed for the answer, for which tests now count the walks and the tables; and the requirement that R's bytes be below the prime, which no test can tell from its absence, because a signature that verifies under the other encoding of a point would need that point's discrete logarithm.

#### Written for an interpreter

In a release build, Hermes compiles JavaScript to bytecode before the application ships and interprets that bytecode. Nothing compiles while the code runs, so a call is made as a call, an array is read wherever the source reads it, and every named value takes a register. The key code was reworked with that engine in view on December 17, 2026, and timed on it, on the Seeker:

- **Carries in one chain.** The thirteen columns of a product used to be carried all at once and then again. Each carry now hands on to the next limb in a single chain that runs from limb 0 round the top limb and back to limb 0, half the operations. A square runs two chains, from limb 0 and from limb 7, so that each is half as long. Afterwards every limb is within half its width except those that took a last carry, which stay within 0.8 of it, inside the bound the products allow. On the Seeker a multiplication went from 1.22 to 1.14 µs, a squaring from 0.92 to 0.80 µs and a run of 100 squarings from 62.7 to 51.9 µs. On Node 22.16.0 a multiplication went from 50 to 35 ns and a squaring from 34 to 25 ns.
- **Point steps written out.** A doubling or an addition calls about fourteen field functions, and each reads its operands from arrays and writes its result into one. The same two steps also exist with every field step written into them and the limbs kept in local variables from the first read to the last write. They use fewer than 256 registers, the point past which Hermes falls back to longer forms of its instructions; the first version used 367 and was slower than the steps it replaced. On the Seeker a doubling went from 10.57 to 6.33 µs and an addition from 10.82 to 7.17 µs. An engine that compiles while it runs does better with the small functions, about twice as fast on Node, so the choice is made once, when the module loads: the written-out steps where `HermesInternal` exists, the small functions everywhere else.
- **A table read by multiplying.** A base multiplication reads one of eight table entries for each of 64 secret digits without indexing by the digit. It used to mask 39 integer limbs per entry. Now every candidate is multiplied by one or by zero and the eight are added, two limbs to a double, which makes 21 sums; a negative digit swaps and negates by multiplying as well. On the Seeker a read went from 6.10 to 2.76 µs, and a base multiplication, with the steps above, from 1,124 to 663 µs; on Node a read went from 139 to 107 ns.
- **Hashes with their state in variables.** SHA-256 and SHA-512 keep the sixteen words of the message window and the eight working words in local variables. Sixteen rounds are written out, and the words change roles from one round to the next instead of moving. A 64-bit word of SHA-512 is a high half held as a signed 32-bit value and a low half held as an unsigned one; low halves are summed as doubles, and the carry is the sum divided by 2^32. On the Seeker SHA-512 of 232 bytes, the first of the two hashes a signature of 200 bytes takes, went from 89.4 to 71.4 µs, and of 264 bytes, the second, from 128.3 to 101.5 µs. On Node SHA-256 is 21% faster on both versions, and SHA-512 is 6% faster on Node 26.15.0 and 7% slower on Node 22.16.0.
- **No call inside the walk.** The walk behind the curve test and the open inverse multiplied with `Math.imul`, which an interpreter makes as a call. Its multiplier is below 256, so the product is now taken as two products that each stay inside 32 bits. The open inverse went from 116.5 to 106.1 µs on the Seeker; Node did not change.

Together, on the same phone on the same day, the code before and after: a key pair from a seed went from 1.34 to 0.85 ms, a signature of 200 bytes from 1.57 to 1.04 ms, a verification from 3.24 to 2.28 ms and a check by a prepared verifier from 1.79 to 1.28 ms. The search for an address below took 7.58 ms for 256 candidates, where it took 13.09 ms the day before. On Node 22.16.0 the same four rows went from 42.9 to 33.6 µs, 45.7 to 36.7 µs, 116 to 86.8 µs and 59.9 to 44.3 µs, most of it from the carries; the benchmark against Kit below has both Node versions.

The cost is size. keys-core.js is 185 KB of source where it was 94 KB (43 KB gzipped where it was 26 KB), and 129 KB of Hermes bytecode where it was 77 KB. Most of the growth is the two written-out point steps, which only Hermes runs, and the written-out hash rounds.

Evidence: the code before and the code after were run side by side for 40,000 rounds, once with the small functions and once with the steps written out. In each pass every key pair and signature was the same, and 780,000 verifications of signatures, of signatures and keys and messages with one bit changed, of generated bytes, of encodings at the edges of the field and of keys and nonces with a part of small order had the same answer, 80,327 of them accepted. Both hashes were compared with `node:crypto` on 30,000 messages of every length across the block boundaries, whole and split into three ranges, of zero bytes, 0xFF bytes and random bytes. `keys.contract.cjs` compares each written-out step with the called one for 160 rounds on points with limbs at their bound, with and without a z and subtracting as well as adding; checks that keys, signatures and checks are the same with the written-out steps forced on Node, on the RFC 8032 vectors and 60 generated keys; and reads every entry of the table, all 32 rows and every digit from −8 to 8, against the entry the table holds, then compares 24 base multiplications with bigint. It also hashes messages built so that every sum of 32-bit halves of one kind in the first block of SHA-512 lands exactly on a multiple of 2^32, where the carry taken by division is decided; a random message does that about once in 2^30 sums. Of 2,509 single faults seeded into the changed lines, the tests failed or did not finish on 2,483; of the 26 left, 16 change nothing that can be observed, such as a shift whose differing bits a mask drops or a loop bound one past the end of an array, one takes the walk down another valid path to the same answers, five were those carries, which the hash test now catches, and four are in the additions that end a block, where a sum lands on 2^32 only after about 2^32 tries. On the Seeker all 32 engine-neutral test files pass with this code.

### Searching for an address

Pass `{ matches: /^Ab/, maxAttempts: 5000, abortSignal }` to `grindArtemisKeyPair` from `/keys`.
The default budget is one million candidates across all requested keys. Exhaustion rejects the search and destroys partial results.
Keys default to non-extractable. Use the platform random source or supply a cryptographically secure 32-byte filler on hosts without one.

A key that is not extractable is found by stepping along the curve. Such a key needs no seed, only a secret scalar and a nonce prefix, so the search hashes one seed into a starting scalar `a` and point `P` and then visits `P + 8jB` and `P - 8jB` for `j` from 1 to 256, whose scalars are `a + 8j` and `a - 8j`. In affine coordinates the two sums share their products and swap their denominators, and the negative of each point has the same `y` and the other sign of `x`, so one step yields four candidates for fifteen field multiplications and a share of one inversion. Kit generates a key pair for every candidate. A match is rebuilt from its scalar by a full base multiplication and compared with the candidate before it is returned, and it ends its walk: every key returned starts from a seed of its own, so no two results are a known distance apart and no two share a nonce prefix. The random source is asked for one seed per 1,024 candidates and one per key found.

The cost is that such a key has no seed. It signs like any other, and it can never be exported, written to a key file or imported into a wallet; `secretKey()` refuses, as it does for every key that is not extractable. Pass `extractable: true` for a key that must leave the process. Every candidate is then an ordinary seed, at a hash and a base multiplication each, with one field inversion shared across a window, and the search is slower than Kit's.

`concurrency` caps the candidates computed between two looks at the clock (1 to 256; the default is 256, or 16 for an extractable key).
The first window tries at most two points. Each window measures generation, normalization and matching together. The next window can double in size if it fits the estimated six-millisecond budget. The search yields between windows when the next one would reach the budget, or after 32 windows. Startup, a single window or a slow callback can take longer.

Run `hermes/device.sh bench grind-latency` to time a queued timer and a 256-candidate search with deterministic seeds. The recorded Seeker figures predate the walk: with a key pair generated for every candidate, as a search for an extractable key still does, the median first timer at a cap of 16 fell from 23.34 to 3.22 ms while total time rose from 373.52 to 395.07 ms, and at a cap of 256 the timer fell from 369.17 to 3.82 ms and total time rose from 369.16 to 395.92 ms. These are five warm runs in the Android shell. They exclude app rendering and secure randomness. With the walk, on the same phone and harness on December 16, 2026, the same 256-candidate search took a median 13.09 ms at the default cap of 256 with the first timer at 2.12 ms, and 16.89 ms at a cap of 16 with the timer at 2.16 ms: about a thirtieth of the 395 ms above. On December 17, with the key code [written for an interpreter](#written-for-an-interpreter), it took 7.58 ms at a cap of 256 and 9.71 ms at a cap of 16. The first timer now fires at 4.16 and 5.88 ms where it fired at about 2.1 ms: windows are cheaper, so more of them fit in the six-millisecond budget before the search yields. Samples of all four are in `hermes/results/seeker-bench-grind-latency.json`.
Run `node bench-grind.cjs <directory-with-kit-installed> [candidates]` to compare searches that stop at the same candidate index, 4,096 unless a count is given. On one Windows desktop (Intel Core i9-13900K), medians of nine rotating rounds on one thread:

| 4,096 candidates | Artemis | Kit 8.6.0 | Kit / Artemis |
| --- | ---: | ---: | ---: |
| Key that is not extractable, Node 22.16.0 | 3.32 ms | 81.3 ms | 24.5 |
| The same, Node 26.15.0 | 3.86 ms | 42.5 ms | 11.0 |
| First search in the process, Node 22.16.0 | 33.6 ms | 102 ms | 3.0 |
| The same, Node 26.15.0 | 18.7 ms | 50.6 ms | 2.7 |
| Extractable key, Node 22.16.0 | 121 ms | 83.5 ms | 0.69 |
| The same, Node 26.15.0 | 113 ms | 42.9 ms | 0.38 |

Kit is faster for an extractable key, by 1.4 times on Node 22 and 2.6 times on Node 26: there each candidate is a key pair from the platform's native Ed25519 against one from JavaScript. A single run on one machine, taken again on December 17, 2026 after the changes for an interpreter; earlier that day the extractable rows were 162 and 154 ms. Samples are in `bench-grind-results.json`.
Use trusted patterns. Only simple literal patterns are checked for invalid Base58 characters. Regex state stays local to the search.

### Key files

A key file is the JSON array of 64 numbers that `solana-keygen` writes: the 32-byte seed, then the public key. Kit writes one with `writeKeyPair` and has no function that reads one. The text form here belongs to /keys and runs on any engine. The file itself is `./key-files`, which is exported for Node only.

```js
import { writeArtemisKeyFile, readArtemisKeyFile } from "@selenus/artemis-kit-adapter/key-files";

const written = await writeArtemisKeyFile("keys/payer.json", signer);   // { path, address, ownerOnly }
const { keyPair, address } = await readArtemisKeyFile("keys/payer.json", { requireOwnerOnly: true });
```

| Export | What it gives |
| --- | --- |
| `encodeArtemisKeyFile(secret)` in /keys | The file's bytes for 64 secret key bytes or an extractable key pair. Bytes and never a string, so that they can be cleared once written |
| `decodeArtemisKeyFile(file)` in /keys | The 64 bytes from a file's bytes or text: one JSON array of exactly 64 whole numbers from 0 to 255, with the white space JSON allows. An error gives the position where the file went wrong and never what it held |
| `writeArtemisKeyFile(path, key, options?)` | Writes 64 bytes, an extractable Artemis key pair, a `CryptoKey` pair or a Kit signer holding one. Returns `{ path, address, ownerOnly }` |
| `readArtemisKeyFile(path, options?)` | Returns `{ path, address, keyPair, ownerOnly }`. `requireOwnerOnly` refuses, with code `EACCES`, a file that others than its owner can read; `extractable` lets the pair give its bytes back |

The same key written by Kit and written here is the same file, byte for byte, and each side loads the other's. Where they part:

- A file is whole or absent. The bytes go to a temporary file beside the destination, are flushed to disk, and only then take the destination's name: by a hard link when the name has to be new, by a rename when `replaceExisting` is set. Kit writes into the destination itself, so a write that stops halfway leaves part of a key under the name, and with `unsafelyOverwriteExistingKeyPair` the old file is emptied before the new bytes go out, so a failure there leaves neither key.
- The two halves are checked. The public key written is derived from the seed, and 64 bytes whose halves do not belong together are refused. Kit writes whatever public key the pair holds.
- A directory that had to be made is made for its owner alone (mode 0700). Kit makes it with the process's default, which lets others list it. Both create the file with mode 0600.
- The secret is not put in a string. Kit builds the text with `JSON.stringify`, and a string cannot be cleared. Here the text is written into a byte array, and that array and every copy of the secret made on the way are zeroed after the write.
- There is a reader. It takes an ordinary file of at most 4,096 bytes and reports whether the file is closed to everyone but its owner.

On Windows a file's mode says nothing about who may read it: `ownerOnly` is false from a write and null from a read, and `requireOwnerOnly` refuses every file. On a file system with no hard links the name is claimed by creating the destination exclusively, which is Kit's method, and a write that fails there removes what it started. Zeroing a byte array is care and not a guarantee, as under Keys: the engine may have copied it.

Evidence: `keys-engine.contract.cjs` writes and reads the text on any engine, including a key found by search whose file has the greatest length a key file can have, a file of exactly 4,096 characters and one of 4,097, and malformed files of every kind, each refused at the position where it went wrong. `key-files.contract.cjs` runs on a real file system in a directory made for the test: modes of the file and of made directories, a name taken by another writer, four writers racing for one name, every kind of key, a disk that fills while writing, while replacing and on a file system without links, and writes that take several calls. It passes on Windows and, with the mode checks, on Linux under Node 22.24.0 and 26.15.0. The pinned script compares the file with the one Kit 8.6.0's `writeKeyPair` writes, loads each side's file with the other, and asserts the directory modes. A seeded-fault check outside the repository changed the text code in 143 places, one at a time, and the tests failed for 126; it changed the file code in 150 places on Linux and the tests failed for 107. The 16 and 40 that passed were read. They are the zeroing of buffers, which no caller can observe; the wording of errors; a buffer longer than it needs to be; a limit or refusal that a second check behind it makes again (the 4,096 bytes, a name that is taken, a key that is not extractable); and the name of the temporary file. The first pass of that check found two things untested, a failed write on a file system without links and a name taken between the look and the claim; both now have tests.

## Signers and transaction signing

The /signers entry point produces and consumes Kit's signer shapes without Kit.

| Kit 8.6.0 | Artemis |
| --- | --- |
| `createKeyPairSignerFromBytes`, `createKeyPairSignerFromPrivateKeyBytes`, `createSignerFromKeyPair` | `createArtemisKeyPairSigner(bytesOrKeyPair)` |
| `generateKeyPairSigner`, `createNoopSigner` | `generateArtemisKeyPairSigner`, `createArtemisNoopSigner` |
| `signTransaction`, `partiallySignTransaction` | `signArtemisKitTransaction`, `partiallySignArtemisKitTransaction` (synchronous) |
| `signTransactionMessageWithSigners`, `partiallySignTransactionMessageWithSigners` | `signArtemisKitTransactionMessage`, `partiallySignArtemisKitTransactionMessage` |
| `signAndSendTransactionMessageWithSigners` | `signAndSendArtemisKitTransactionMessage` |
| `getSignatureFromTransaction`, `isFullySignedTransaction` | `getArtemisKitTransactionSignature`, `isArtemisKitTransactionFullySigned` |
| none | `verifyArtemisKitTransaction` |

```ts
import { createArtemisKeyPairSigner, signArtemisKitTransactionMessage, verifyArtemisKitTransaction } from '@selenus/artemis-core/signers';
import { encodeArtemisKitTransaction } from '@selenus/artemis-core/transaction';

const payer = createArtemisKeyPairSigner(seed);
const transaction = await signArtemisKitTransactionMessage({
    version: 0,
    feePayer: payer,
    lifetimeConstraint: { blockhash, lastValidBlockHeight },
    instructions: [{ programAddress, accounts: [{ address: payer.address, role: 3, signer: payer }], data }]
});
verifyArtemisKitTransaction(transaction).valid;             // every signature checked against the message
const wire = encodeArtemisKitTransaction(transaction);      // ready for sendTransaction
```

Signers are found where Kit finds them: the fee payer when it is a signer, and the `signer` of each account. A signer that can only modify runs first, one at a time; partial signers then sign in parallel; a sending signer receives the result. Two different signer objects for one address are a conflict unless they are interchangeable by Kit's own test. The pinned script runs the same messages, including modifying and sending signers and the refusals, through Kit and through these functions and compares the outcomes.

The shapes are structural, so they cross over in both directions. An Artemis signer satisfies Kit's `MessagePartialSigner` and `TransactionPartialSigner` once Kit's brands are named (`createArtemisKeyPairSigner<Address, SignatureBytes>(seed)`), and Kit's `signTransactionMessageWithSigners` produces the same bytes with it. A Kit `KeyPairSigner`, or a wallet signer, inside a message works with the functions here. A key held elsewhere only needs `{ address, sign(bytes) }`.

`verifyArtemisKitTransaction` reads the signer addresses from the message bytes, in order, and checks each signature against the address in its slot. The labels of the signature map are not trusted: a valid signature by another key, under its own name or a signer's, is reported as invalid.

With `ARTEMIS_DEVNET_LIVE=1` the pinned script signs a transfer with a key generated for that run and asks a devnet node to simulate it with signature verification on. On December 13, 2026 the node (4.5.0) answered `InvalidAccountForFee` for the signed transaction, which is the answer for a good signature from an unfunded payer, and `SignatureFailure` for the same bytes with one bit of the signature changed. The faucet RPC was closed on devnet that day, so no funded transaction was landed.

### Key benchmark against Kit

bench-keys.cjs asserts that both sides produce the same keys, signatures, addresses and signed transaction bytes, then times them. Kit's calls are awaited one at a time. One run per Node version on an Intel Core i9-13900K (Windows 11), microseconds per call, medians of 15 samples, Artemis / Kit 8.6.0:

| Operation | Node 26.15.0 | Node 22.16.0 |
| --- | ---: | ---: |
| Key pair from a 32-byte seed | 32.1 / 65.4 | 33.6 / 608 |
| Signer from a 64-byte secret key | 32.3 / 186 | 32.7 / 541 |
| Sign 200 bytes | 36.0 / 35.2 | 36.7 / 41.6 |
| Sign 1,200 bytes | 50.4 / 37.1 | 52.0 / 44.2 |
| Verify 200 bytes, Kit holding an imported key | 84.8 / 86.3 | 86.8 / 103 |
| Verify 200 bytes with a prepared verifier, Kit holding an imported key | 43.9 / 88.4 | 44.3 / 99.9 |
| Verify 200 bytes once, both starting from the address | 85.8 / 112 | 86.0 / 146 |
| Verify 20 signatures of one key, both starting from the address | 1,119 / 1,784 | 1,114 / 2,093 |
| Find an associated token address | 8.3 / 213 | 8.1 / 392 |
| Compile and sign a transfer message | 36.6 / 133 | 38.3 / 195 |

Kit signs and verifies through the platform's native Ed25519. A signature of 200 bytes now takes this JavaScript about the time it takes the native call: 2% longer on Node 26 (36.0 µs against 35.2 µs) and 12% less on Node 22. At 1,200 bytes the native call is still ahead, by 1.2 to 1.4 times, and two passes of SHA-512 in JavaScript are most of the difference. A single verification here takes less time than Kit's even when Kit already holds an imported key: 84.8 µs against 86.3 µs on Node 26 and 86.8 µs against 103 µs on Node 22, and from the address 77% and 59% of Kit's time. A verifier from `createArtemisVerifier`, once its table is complete, takes 44 µs, half of Kit's call with its key imported, and twenty signatures of one key take Kit 1.6 to 1.9 times as long, counting the building of the table here. A verifier used for a single check costs more than the plain call (143 µs on both versions), which is why the plain call does not build one. Artemis is also ahead where Kit's cost is the route to the primitive instead of the primitive: importing a key (several WebCrypto calls per key in Kit), deriving an address (one awaited digest and a bigint curve test per bump in Kit; one digest and a square-root-free curve test here, which took 30.6 µs before that test replaced a square root) and signing a transaction message (Kit compiles the message first, and compiling dominates). Key import shows how much this depends on the runtime: Kit's took 608 µs on Node 22 and 65.4 µs on Node 26. Where WebCrypto Ed25519 is missing, as on Hermes, Kit needs a polyfill and none of Kit's figures apply; Kit over its polyfill and over Artemis is measured, on Node, under the next heading. One machine, one run per Node version, taken on December 17, 2026 after the changes [for an interpreter](#written-for-an-interpreter); [raw samples](bench-kit-results.json). Earlier that day, before those changes, the same rows were 42 to 43 µs for a key pair, 46 µs for a signature of 200 bytes, 114 to 115 µs for one verification from an address and 59 to 60 µs for a prepared verifier. The day before, with fifteen limbs, a full-length challenge and the chain of squarings in every signature, they were 56 to 59, 61 to 62, 178 to 182 and 70 to 72 µs.

## Ed25519 in SubtleCrypto without a polyfill package

Kit reaches Ed25519 and SHA-256 through `crypto.subtle`. Where a runtime's SubtleCrypto has no Ed25519, a Kit application installs `@solana/webcrypto-ed25519-polyfill`, which brings `@noble/ed25519` with it. The /webcrypto entry point does that job with the Ed25519 and the hashes of /keys and no dependency. Kit is neither changed nor wrapped: its own functions run as they are, over a `crypto.subtle` that answers.

```js
import { installArtemisWebCrypto } from "@selenus/artemis-kit-adapter/webcrypto";
import { generateKeyPairSigner, getProgramDerivedAddress, signBytes } from "@solana/kit";

const installed = installArtemisWebCrypto();    // once, before the first Kit call
const signer = await generateKeyPairSigner();   // Kit's own function
await installed.ready();                        // { ed25519: "host" or "artemis", digest: "host" or "artemis" }
```

| Export | What it gives |
| --- | --- |
| `installArtemisWebCrypto(options?)` | Makes `crypto.subtle` answer for Ed25519, SHA-256 and SHA-512 on `globalThis`, or on `options.target`. Returns `{ ed25519, digest, ready(), uninstall() }` |
| `createArtemisSubtleCrypto(options?)` | The same six methods as an object, with nothing global changed. `options.fallback` is a SubtleCrypto that receives every call for another algorithm or with a key made elsewhere |
| `isArtemisCryptoKey(value)` | Whether a key object was made here |

The six methods are the ones Kit calls: `generateKey`, `importKey`, `exportKey`, `sign` and `verify` for Ed25519, and `digest` for SHA-256 and SHA-512. Keys are read and written as `raw` and `spki` (public), `pkcs8` (private) and `jwk` (either), in the bytes RFC 8410 and RFC 8037 give them. The work is done on the calling thread, not handed to another.

What installing changes depends on what is there:

- No `crypto` at all: `crypto`, `crypto.subtle` and `crypto.getRandomValues` are defined, the last drawing from `options.random`. A generated key needs random bytes and there is no weaker fallback: without a source, `generateKey` rejects.
- `crypto` with `getRandomValues` and no `subtle`, which is Hermes once a random-values package is installed: `crypto.subtle` is added and the host's `getRandomValues` is left alone.
- `crypto.subtle` present: the six methods are covered by properties of that object and each call is routed. A call for another algorithm, or with a key the host made, reaches the host with its arguments as given. With `ed25519: "auto"`, the default, the host is asked once whether it has Ed25519, by generating a key that cannot be extracted; if it has, it goes on serving Ed25519 and no key is ever made here. `ed25519: "artemis"` serves Ed25519 here without asking. `digest` works the same way: `"auto"` leaves the two hashes to a host that has `digest`, and `"artemis"` serves them here.

`uninstall()` puts back every property as it was found, descriptor for descriptor. A SubtleCrypto that is frozen is refused with a `TypeError` and left as it was.

A key object has `type`, `extractable`, `algorithm` and `usages`, the `CryptoKey` tag and nothing else, and TypeScript accepts it where Kit asks for a `CryptoKey`. Its material is in a map inside the module, keyed weakly by the object: nothing on the object leads to it, and it goes when the object does. Import copies the bytes it is given and export returns a new copy, so nothing a caller does to an array afterwards changes a key. A key that is not extractable refuses export in every format. That is a rule this code keeps and not a property of the memory. As with Kit's polyfill, code running in the same JavaScript context is inside the boundary; the cautions under Keys apply here unchanged, and a key that guards funds belongs in a wallet, Seed Vault or a hardware signer.

Verification is the validator's strict rule, as in /keys. A public key's first check is done plainly; from its second, the key has a table of its multiples and a check is a sum of table entries. The count belongs to the public key and not to the key object, because code that starts from an address, as Kit's `getPublicKeyFromAddress` followed by `verifySignature` does, makes a new key object for every check. The sixteen public keys used last are remembered by their bytes, which are public; a table is 20 KB.

### Differences from the host's SubtleCrypto

`webcrypto-host.contract.cjs` puts 738 calls, valid and invalid, to Node's SubtleCrypto and to this one, and compares what each resolves with, or the name of what it rejects with. On Node 26.15.0, 710 are answered alike. The other 28:

- 16 encodings that Node reads and this code refuses with `DataError`: a JSON Web Key whose `x` is padded, uses the `+/` alphabet or has stray bits in its last character; a public key whose bit string claims unused bits; a key followed by another byte; a private key marked as the version that may carry a public key.
- 12 calls that sign or verify under `ECDSA` with an Ed25519 key. Node rejects with `TypeError` for want of a hash before it looks at the key. Here the key is looked at first and the answer is `InvalidAccessError`.

Node 22 answers more of them differently from Node 26 and from the Web Cryptography specification, 43 on 22.16.0 and 48 on 22.24.0: it judges the fields of a JSON Web Key before the usages asked for, names one refusal `InvalidAccessException`, and from 22.22 refuses to export a key in a format that does not fit its kind as `NotSupportedError`, where the specification says `InvalidAccessError`. This code follows the specification.

Hosts are not of one mind about which signatures verify. On the twelve published edge cases of ed25519-speccheck, Node 26.15.0 gives the validator's row, which is the row this code gives: only case 3 is accepted. Node 22.16.0 also accepts cases 0, 1, 2 and 11.

### Differences from Kit's polyfill

`upstream.contract.mjs` installs `@solana/webcrypto-ed25519-polyfill` 8.6.0 over a host made to refuse Ed25519, which is the only state in which that package serves it, and puts the same questions to the host, to the polyfill and to this code. All three agree on honest keys, messages and signatures. On the rest:

| Case | Host and Artemis | Polyfill 8.6.0 |
| --- | --- | --- |
| Data given as a view that is not a `Uint8Array` and starts inside its buffer | Sign the bytes the view covers | Signs the whole buffer behind the view |
| Data that is not bytes at all, such as a string | `TypeError` | Signs something |
| The caller clears the array a key was imported from | The key is unchanged | The key changes with the array |
| The caller clears the bytes an export returned | The key is unchanged | The key changes with them |
| A private key imported with no usages | `SyntaxError` | A key that can do nothing |
| `exportKey("spki", ...)` | The SubjectPublicKeyInfo | Throws |
| Cases 4 and 5 of ed25519-speccheck, which satisfy only the equation multiplied by the cofactor | Refused by Artemis, as by a validator | Accepted |

Kit's own functions always hand SubtleCrypto a `Uint8Array` or an `ArrayBuffer`, so the first row concerns code that calls `crypto.subtle` itself. The last row does not include the host, because hosts differ on it (above); the polyfill's source notes that `@noble/ed25519` evaluates the cofactored equation where the Solana runtime uses the cofactorless one.

The polyfill supplies five methods and no `digest`, and its Ed25519 hashes through `crypto.subtle.digest`. On a runtime with random bytes and no SubtleCrypto, which is what Hermes offers, a key can be imported under the polyfill and nothing can be done with it: the pinned script shows Kit's `signBytes`, `getPublicKeyFromPrivateKey`, `createKeyPairFromPrivateKeyBytes`, `generateKeyPairSigner` and `getProgramDerivedAddress` all rejecting there for want of a digest. Under /webcrypto the same runtime gives the results the host's own SubtleCrypto gives, in the same script.

### Evidence

`webcrypto.contract.cjs` needs nothing from Node and runs on Hermes as it is. It takes the RFC 8032 keys through every format and expects the RFC's signatures; checks that a key object shows what a `CryptoKey` shows, has no property of its own, serialises to `{}` and is not imitated by an object with the same properties; clears and overwrites every array given to an import or returned by an export and checks the key again; expects 101 refusals by the name the specification gives each; passes data through every kind of view at an offset; refuses shared memory; compares verification with `verifyArtemisSignature` over a key held and over a key made again for every check, across more keys than are remembered at once, with changed signatures, S + L, a stranger's key, an encoding that is no point and a key of small order; and installs over bare targets and over recording hosts with and without Ed25519, with and without `digest`, frozen, and with methods of their own, checking what reaches the host and that `uninstall()` leaves each as it was found. `webcrypto-host.contract.cjs` passes keys between Node's SubtleCrypto and this one in every format over 40 seeds, compares both digests with `node:crypto` at every length up to 300, and makes the 738 comparisons above; it passes on Node 22.16.0, 22.24.0 and 26.15.0. The pinned script runs Kit 8.6.0's own key, address, signer and transaction-signing functions over the host and then over this code in four states (wrapped over the host, a runtime with random bytes only, a runtime with no `crypto`, and left to choose) and expects identical results, down to the signed transaction's bytes. `consumer.ts` passes a key from here to Kit's `signBytes`, `verifySignature` and `getAddressFromPublicKey` without a cast. `browser-check.cjs` passes keys and signatures between this code and the browser's own Ed25519; headless Chrome 159 and Edge 159 passed on December 16, 2026.

A seeded-fault check outside the repository changed one operator, constant or statement of the source at a time, 515 times, on Node 26. The tests failed for 434 and did not finish for 4. Of the 77 that passed, 19 change the wording of an error message; 20 are in the Base64url code and cannot matter for a key of exactly 32 bytes, the only length it is given; 12 change or remove the clearing of a temporary copy of key bytes, which no caller can observe; 10 change when a remembered key gets its table, which changes time and no answer; and 16 leave every outcome as it was: a check whose failure the next statement reports with the same error, a comparison that runs past the last byte, a letter no algorithm name contains. All 77 were read. The first pass of the same check is why shared memory is refused: the tests did not notice that it was accepted, and the host refuses it. That pass also found a dozen places the tests did not reach, among them a JSON Web Key whose public half is wrong in its first byte, the first Ed25519 call to a host that has not yet been asked, and a second `uninstall()` after another install; each now has a test.

On Hermes on the Seeker its 15 tests pass (December 16, 2026, and again on December 17 with the key code [written for an interpreter](#written-for-an-interpreter)). Its benchmark has not been run there.

### SubtleCrypto benchmark against Kit's polyfill

bench-webcrypto.cjs times functions of Kit 8.6.0 and nothing else. The columns differ only in what answers `crypto.subtle`: the host's own SubtleCrypto, Kit's polyfill 8.6.0 (with `@noble/ed25519` 3.3.0) installed over a host made to refuse Ed25519, and Artemis installed with `ed25519: "artemis"` and `digest: "artemis"`. All three give the same address, signature, answers and signed transaction before anything is timed. One run per Node version on an Intel Core i9-13900K (Windows 11), microseconds per call, medians of 11 samples, host / Kit's polyfill / Artemis:

| Kit function | Node 26.15.0 | Node 22.16.0 |
| --- | ---: | ---: |
| Key pair from 32 private key bytes (`createKeyPairFromPrivateKeyBytes`) | 65.8 / 144 / 69.1 | 648 / 236 / 75.5 |
| Key pair from a 64-byte secret key, a different key each time (`createKeyPairFromBytes`) | 173 / 1,088 / 161 | 494 / 2,135 / 171 |
| Generate a key pair (`generateKeyPair`) | 40.1 / 4.94 / 33.7 | 55.3 / 8.61 / 36.5 |
| Generate a signer, which needs its address (`generateKeyPairSigner`) | 49.2 / 131 / 40.1 | 76.6 / 223 / 45.8 |
| Sign 200 bytes (`signBytes`) | 36.5 / 225 / 35.9 | 42.0 / 393 / 37.4 |
| Verify 200 bytes with a key in hand (`verifySignature`) | 87.9 / 799 / 46.8 | 102 / 1,638 / 48.7 |
| Verify 200 bytes from an address, a different one each time | 113 / 831 / 106 | 148 / 1,699 / 114 |
| Verify 200 bytes from one address, again and again | 110 / 837 / 62.1 | 141 / 1,691 / 70.1 |
| Address of a public key (`getAddressFromPublicKey`) | 6.34 / 5.07 / 5.05 | 22.3 / 7.61 / 7.70 |
| Find an associated token address (`getProgramDerivedAddress`) | 198 / 199 / 161 | 375 / 370 / 322 |
| Sign a transfer message with its signers (`signTransactionMessageWithSigners`) | 123 / 324 / 103 | 204 / 555 / 144 |

Against the package it replaces, Artemis is faster in every row but two. Loading a key from 32 bytes takes 2.1 to 3.1 times as long under the polyfill, signing 6.3 to 10 times, verifying with a key in hand 17 to 34 times, verifying from an address 7.8 to 15 times for an address not seen before and 13 to 24 times for one that is, loading a 64-byte secret key (which Kit checks by signing and verifying) 6.8 to 13 times, and signing a transfer with its signers 3.2 to 3.9 times. The address of a public key costs the same. The row the polyfill wins is `generateKeyPair`, by 4.2 to 6.8 times: it draws 32 random bytes and puts off deriving the public key, where this code derives it at once. The next row is the same call followed by the first use of the key, Kit's `generateKeyPairSigner`, and there the polyfill takes 3.3 to 4.9 times as long.

Finding an associated token address improves only by the digest, because the rest of that time is Kit's own derivation, which this entry point does not replace; `findArtemisProgramAddress` in /keys does it in 8.1 to 8.3 µs.

Against a host that has Ed25519, this is JavaScript beside native code, and it is no longer the slower of the two. Since the changes [for an interpreter](#written-for-an-interpreter) Artemis is ahead of the host in every row but one, loading 32 private key bytes on Node 26, where the host takes 95% of the time. It signs in 98% of the host's time on Node 26 and 89% on Node 22, generates a key in 84% and 66%, and verifies under an address it has not seen in 94% and 77%; where the key is used again it takes about half. "auto" still leaves Ed25519 with a host that has it: the host keeps its keys out of reach of JavaScript and its arithmetic in native code, which is worth more than these microseconds. One machine, one run a version, taken again on December 17, 2026; not a device or a browser.

## Off-chain messages

An off-chain message is text a key signs that can never be taken for a transaction: it begins with a byte no transaction begins with. Wallets sign one for sign-in and for consent. The `/offchain` entry point writes and reads the same bytes as Kit 8.6.0 for version 0 and version 1 messages and their envelopes, and signs and verifies them with the keys in `/keys`, so it runs where there is no WebCrypto. It is also available from `@selenus/artemis-kit-adapter/offchain`.

```ts
import { artemisOffchainMessage, signArtemisOffchainMessage, encodeArtemisOffchainEnvelope,
    decodeArtemisOffchainEnvelope, verifyArtemisOffchainEnvelope } from '@selenus/artemis-core/offchain';

// A wallet is a message signer; a key pair from /keys signs as well.
const message = artemisOffchainMessage('Sign in to example.org\nNonce: 8f3a', { signatories: [wallet] });
const envelope = await signArtemisOffchainMessage(message);
const wire = encodeArtemisOffchainEnvelope(envelope);

// On the server, or anywhere else: no await, no WebCrypto.
const report = verifyArtemisOffchainEnvelope(decodeArtemisOffchainEnvelope(wire));
if (!report.valid) throw new Error('missing ' + report.missing + ', wrong ' + report.invalid);
const text = report.message.version === 1 ? report.message.content : report.message.content.text;
```

`artemisOffchainMessage` makes a version 1 message, or a version 0 message when given an `applicationDomain`. For version 0 it picks the format: restricted ASCII when every character is between space and tilde, UTF-8 otherwise, and long UTF-8 once the whole message passes the 1,232 bytes a hardware wallet signs in one piece. Messages and envelopes have Kit's shapes, so either library's objects can be handed to the other.

- `partiallySignArtemisOffchainEnvelope` and `signArtemisOffchainEnvelope` take key pairs and message signers together. A signer that is not a signatory is refused before anyone is asked to sign. A signature a message signer returns is verified against the message, and one for an address that is not a signatory is refused, so a wallet that signed something else cannot produce an envelope that looks signed.
- `verifyArtemisOffchainEnvelope` returns `{ valid, message, missing, invalid, unexpected }`. The message in the report is decoded from the bytes the signatures cover, so the text shown to a user is the text that was signed.
- Decoding reads the whole input: the domain, the version, each signatory, the stated length and strict UTF-8, with nothing left over. An envelope's message is checked the same way.
- Refusals are `ArtemisOffchainError` with a `reason`: `invalid-message`, `invalid-content`, `invalid-signatories`, `invalid-signature`, `unsupported-version`, `too-long`, `malformed`, `signers-mismatch` or `not-signed`, and the addresses concerned in `missing`, `unexpected` or `address`.

### Differences from Kit

The bytes are Kit's wherever both accept the input. These are the inputs where they part, each asserted in the [upstream comparison](upstream.contract.mjs):

- Kit writes a NUL or a leading byte order mark and drops it when reading, so the text it returns is not the text that was signed, and it refuses its own version 0 message that contains either because the stated length no longer matches. Artemis returns the text as signed.
- Kit reads ill-formed UTF-8 as U+FFFD and writes a lone surrogate as U+FFFD. Artemis refuses both.
- Kit accepts a version 0 message that names a signatory twice. Artemis refuses it when writing and when reading.
- Kit's envelope reader looks only at the signatories of the message it carries. Artemis reads the message whole.
- Kit puts no limit on version 1 text. Artemis stops at 65,535 bytes, the limit of the longest version 0 format.
- Kit's verification throws on the first failure and needs WebCrypto. Artemis reports every signatory in one pass and needs neither a promise nor WebCrypto.

### Evidence

The [off-chain message tests](offchain.contract.cjs) write both layouts out by hand and compare, cut and change the bytes at every position of the preamble, and check the size limits at their boundaries. Seeding 72 single faults into the source made the tests fail 72 times. The upstream comparison encodes 3,000 generated messages with both libraries, damages each once and requires that whatever Artemis reads, Kit reads the same, apart from a NUL or byte order mark that the damage made and Kit drops; it signs and verifies envelopes in both directions, with Kit's signers inside Artemis and Artemis's signers inside Kit. The tests pass on Node 22 and 26, with `TextDecoder` and `crypto` removed, and on Hermes on a Seeker. No wallet has signed one of these messages in these tests: the message signers are in-process.

## Typed signers and ML-DSA-44 (proposed)

The `/typed-signers` entry point implements [SIMD-0759, Typed Transaction Signers](https://github.com/solana-foundation/solana-improvement-documents/pull/759), the proposal of December 8, 2026 for transactions that a post-quantum key can sign. **The proposal's status is Idea.** No cluster accepts these transactions, the layout may change or be withdrawn, and the proposal does not yet define the ID of a V2 transaction, so nothing here returns one. The code follows the proposal's text at revision `7058bab1f6cdce3dd1e33a7f7b1e9e3175daa7d5` and says so in `ARTEMIS_TYPED_SIGNER_PROPOSAL`. It is for building and testing wallets, signers and tools before the network changes, not for holding funds. It has not been audited, and a JavaScript engine makes no promise about timing.

What the proposal defines:

- A V2 transaction is a V1 message under version byte 130, then one entry for each signer. An entry starts with its scheme. An Ed25519 entry is the 64-byte signature, 65 bytes in all. An ML-DSA-44 entry is a bump, the 1,312-byte public key and the 2,420-byte signature, 3,734 bytes in all.
- The address of a typed signer is the program address of `"typed-signer"`, the scheme, the SHA-256 of the public key and the bump under the System Program. It is never an Ed25519 key. The proposal adds new addresses; it does not move existing accounts.
- A wallet takes its ML-DSA-44 key from a 32-byte seed as `ML-DSA.KeyGen_internal(sha256("solana-ml-dsa-44-key-derive-v1" || seed))`.
- A V2 transaction may be 8,192 bytes. One ML-DSA-44 fee payer leaves 4,458 of them for the message, and two typed signers leave 724.

```ts
import { createArtemisMlDsaKeyPair, compileArtemisV2, signArtemisV2Transaction, verifyArtemisV2Transaction } from '@selenus/artemis-core/typed-signers';

const wallet = createArtemisMlDsaKeyPair(seed);     // 32 bytes, derived the way the proposal derives a key
wallet.address;                                     // the typed signer address; wallet.bump is its bump

const compiled = compileArtemisV2({
    feePayer, recentBlockhash, instructions,        // the input compileArtemisV1 takes
    config: { computeUnitLimit: 450, loadedAccountsDataSizeLimit: 4096 },
    typedSigners: [wallet]                          // every signer not listed signs with Ed25519
});
compiled.footprint.transactionBytes;                // the exact size, entries included

const signed = signArtemisV2Transaction(compiled.transactionBytes, [wallet, cosigner]);
verifyArtemisV2Transaction(signed);                 // { valid, signers: [{ address, scheme, status }] }
```

| Function | What it does |
| --- | --- |
| `createArtemisMlDsaKeyPair`, `generateArtemisMlDsaKeyPair` | A key pair from a seed, by the proposal's derivation or by FIPS 204's own (`derivation: "fips-204"`), or from a 2,560-byte private key, which is refused unless its parts agree with each other. It signs hedged with 32 random bytes by default and deterministically on request, with an optional context. The secret stays inside unless the pair was made extractable |
| `createArtemisMlDsaVerifier`, `verifyArtemisMlDsaSignature` | Verification as FIPS 204 specifies. A verifier keeps the expanded key, which is about three quarters of the work of one verification |
| `findArtemisTypedSignerAddress`, `createArtemisTypedSignerAddress` | The address for a scheme and key at the highest bump that is off the curve, or at a given bump |
| `measureArtemisV2`, `compileArtemisV2` | The exact size of a V2 transaction, and its bytes with each typed signer's bump and key in place and the signatures zeroed |
| `inspectArtemisV2Transaction` | Reads a V2 transaction forward, holds its message to every rule a V1 message is held to, and requires the entries to end exactly where the transaction does |
| `signArtemisV2Transaction` | Writes signatures into a copy. A key pair is refused when it is not a signer, when its entry names another scheme, or when its entry carries another key or bump |
| `createArtemisV2Verifier`, `verifyArtemisV2Transaction` | Verifies every signature from the bytes alone and reports each signer as `valid`, `invalid`, `missing` or `wrong-address`. A verifier keeps the prepared keys of the typed signers it has seen |
| `artemisShake128`, `artemisShake256` | The hash functions underneath |

How it is built. There is no `BigInt`, no WebCrypto and no dependency, so it runs on Hermes as it is. Coefficients are doubles: a product is reduced modulo 8,380,417 with one multiplication by the reciprocal and a rounding done by adding and subtracting 1.5 × 2^52, with no division and no branch, sums are not reduced between transform layers, and the layers are taken two at a time. Keccak keeps each 64-bit lane as two words holding its even and odd bits, so a rotation by any amount is two 32-bit rotations; six lanes are held inverted, and each turn of the loop does two rounds. A key pair keeps its matrix and its transformed secret, and transforms the two parts only signing needs when it first signs.

Kit 8.6.0 has no post-quantum signatures and no V2 transaction, so the comparison is with [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) 0.8.0, the library a Kit application would install for ML-DSA today, and with the ML-DSA that Node 26 has from OpenSSL.

Evidence: `typed-signers.contract.cjs` has 20 tests and runs on Hermes as it is. It checks NIST's ACVP vectors for ML-DSA-44 (25 key generations, 6 signatures deterministic and hedged, and 6 verifications that accept or refuse a changed message, coefficient, hint or commitment), the SHAKE answers at every block boundary, the address against `createArtemisProgramAddress` with the proposal's seeds, and the V2 layout, limits, refusals and per-signer statuses. `typed-signers-host.contract.cjs` compares SHAKE with Node's at every input length up to two blocks, and on Node 26 exchanges keys and signatures with the platform in both directions over 48 rounds. The pinned script requires the same public key, private key and signature bytes as `@noble/post-quantum` over 16 rounds, deterministic and hedged with a context; requires Kit's `getProgramDerivedAddress` to give the same address and bump; and requires the V2 message to be the bytes Kit compiles for version 1 after the version byte.

Seven messages were found by search whose signing meets a rule of the loop at its edge: a coefficient of `z` at its bound and one short of it, the low part of `w - c*s2` at its bound and one short of it, 81 hints and 80, and an attempt refused because `c*t0` is too large, met once in 70,000,000 signatures made to find it. For each, the signature is the one `@noble/post-quantum` gives and Node 26 accepts it. The vectors also hold the signature a signer without the `z` bound would give for the first of them, whose challenge and hints are right and which must be refused for one coefficient, and two private keys whose parts agree with each other but hold a coefficient outside its range. Changing one operator or constant at a time made 3,498 faulty copies of the source and the tests fail on 3,149. The 349 that pass were read: they are the clearing of scratch memory and destroyed keys, buffer sizes one larger than needed, guards that repeat an earlier check, the bookkeeping of the verifier's kept keys, the wording of errors, limits that are never reached (every bump landing on the curve, 16,384 attempts without a signature), and comparisons that differ only for inputs a later check refuses.

### ML-DSA-44 benchmark

`bench-typed-signers.cjs` requires the same key and signature bytes from every side before timing nine alternating rounds. Every side signs the same 64 messages on each pass, since the time a signature takes depends on the message. Microseconds per operation on an Intel Core i9-13900K:

| Work | Node 22.16.0: Artemis / noble | Node 26.15.0: Artemis / noble / OpenSSL |
| --- | ---: | ---: |
| Key pair from a 32-byte seed | 99.0 / 107 | 96.2 / 110 / 60.5 |
| Sign 256 bytes | 191 / 340 | 194 / 339 / 265 |
| Verify from the public key's bytes | 91.1 / 110 | 94.0 / 108 / 67.1 |
| Verify with the key prepared once | 22.3 / none | 22.5 / none / 60.7 |
| SHAKE256 of 1,312 bytes | 5.78 / 6.01 | 5.63 / 6.50 / 2.50 |

| V2 transactions, Artemis | Node 22.16.0 | Node 26.15.0 |
| --- | ---: | ---: |
| Typed signer address from a public key, Artemis / Kit 8.6.0 | 24.5 / 987 | 23.9 / 514 |
| Compile a V2 transfer | 4.66 | 3.42 |
| Sign it, one ML-DSA-44 and one Ed25519 signature | 270 | 263 |
| Verify it from its bytes | 316 | 291 |
| Verify it with a verifier that has seen both keys | 102 | 98.2 |

A single run of each. `@noble/post-quantum` signs from the private key's bytes and expands the matrix on every call, where a key pair here expands it once; that is part of the difference in the signing row. OpenSSL's signer is hedged and cannot be made deterministic, so its retries differ from pass to pass, and its key generation starts from its own seed. Its SHAKE, its key generation and its verification from a key's bytes are faster than this code; its signing, and its verification with a key object already made, are slower. Verifying the transfer from its bytes alone is mostly its Ed25519 signature. A verifier that has seen the transaction's keys holds a prepared key for each scheme, an Ed25519 one from the second signature it sees by an address, and then the Ed25519 signature is still the larger part: an ML-DSA-44 signature under a prepared key verifies in less time than an Ed25519 one does here. The address row fell from 84 µs when the curve test stopped taking a square root. Kit derives the address with one WebCrypto digest and one awaited curve check for each bump it tries. [Raw samples](bench-kit-results.json).

## Reading landed transactions

The `/introspection` entry point turns what `getTransaction` returns into the instructions the transaction ran: the ones in its message and the ones programs invoked along the way. It reads the `base64`, `base58` and `json` encodings and plain wire bytes, for legacy, version 0 and version 1 transactions, and gives Kit's instruction and trace shapes in Kit's order. It is also available from `@selenus/artemis-kit-adapter/introspection`.

```ts
import { readArtemisTransaction, nestArtemisInstructions, parseArtemisInstructions } from '@selenus/artemis-core/introspection';
import { artemisSystemProgram, artemisTokenProgram } from '@selenus/artemis-core/solana-programs';

const response = await rpc.getTransaction(signature, { encoding: 'base64', maxSupportedTransactionVersion: 1 }).send();
const reading = readArtemisTransaction(response);

reading.accounts;       // every account by index, with its role: static, then loaded writable, then loaded readonly
reading.instructions;   // outer instructions in order, each followed by the instructions it invoked

// Who called whom, from the stack heights the node recorded.
for (const call of nestArtemisInstructions(reading.instructions)) show(call.instruction, call.calls);

// What each instruction was, invoked ones included.
for (const { instruction, program, parsed } of parseArtemisInstructions(reading.instructions, [artemisSystemProgram(), artemisTokenProgram()])) {
    if (parsed?.name === 'transferSol') credit(parsed.accounts.destination.address, parsed.data.amount, instruction.trace);
}
```

- `readArtemisTransaction(source, options?)` takes the response, or a `Uint8Array` of wire bytes with `meta`, `loadedAddresses` or `addressesByLookupTableAddress` beside it. The reading holds `version`, `feePayer`, `lifetimeToken`, `accounts`, `staticAccounts`, `addressTableLookups`, `instructions`, `signatures` when the source carries them and, for version 1, `config`. Everything returned is frozen and holds copies of the bytes.
- Each instruction is Kit's `TracedInstruction`: `programAddress`, `accounts` and `data` when not empty, and a `trace` that is `{ kind: 'outer', index }` or `{ kind: 'inner', outerIndex, innerIndex, stackHeight? }`. `walkArtemisInstructions` takes the arguments of Kit's `walkInstructions`, Kit's compiled message included.
- A version 0 message's loaded accounts must be exactly the ones its lookups ask for. They come from the response's `meta.loadedAddresses`, or from the contents of the tables when a node's answer is not at hand, such as for a transaction that has not been sent; [`fetchArtemisLookupTables`](#lookup-tables) fetches them for the transaction.
- `nestArtemisInstructions` returns `{ instruction, depth, calls }` for each outer instruction. A node that recorded no stack heights gives a tree one level deep. Heights that cannot form a tree are refused.
- `parseArtemisInstructions` takes any clients from [`/programs`, `/codama` or `/solana-programs`](#program-clients-without-generated-code). An instruction a client cannot read carries the `problem` and the rest are still named; one for a program without a client carries only the instruction.
- Refusals are `ArtemisIntrospectionError` with a `reason`: `json-parsed`, `unrecognized`, `malformed`, `unsupported-version`, `lookups-unresolved` or `index-out-of-range`. The `jsonParsed` encoding is refused, as in Kit: its instructions are already interpreted by the node and carry no indexes.

### Differences from Kit

Instructions, traces, accounts and roles equal Kit's for every transaction both read. These are the cases where they part, each asserted in the [upstream comparison](upstream.contract.mjs):

- Kit splits the work into decoding a response, building account metas and walking, with a compiled message object between them. Artemis reads the transaction once and returns no compiled message object; `walkArtemisInstructions` takes Kit's when an application already holds one.
- Kit accepts a version 0 message without the accounts it loads, or with a different number of them, and gives later accounts the wrong index. Artemis refuses with `lookups-unresolved` and says how many the message asks for.
- Kit appends inner instructions recorded for an instruction the message does not have. Artemis refuses them.
- Kit computes roles from a header that cannot describe the accounts. Artemis refuses the header.
- Wire bytes are checked as [the packet inspectors](#legacy-and-v0-packet-inspection) check them: every length, index and count, with nothing left over.

### Evidence

The [introspection tests](introspection.contract.cjs) write legacy and version 0 transactions out by hand, read each through every encoding, cut the bytes at every position, and compile 400 generated messages and read them back. Seeding 93 single faults into the source made the tests fail 93 times. The upstream comparison builds 600 transactions with Kit, legacy, version 0 with lookup tables and version 1, gives each generated inner instructions, and requires the same walked instructions and account metas from every encoding. In the nightly run it also reads recent devnet transactions through both libraries; on December 15, 2026 those were legacy and version 0 transactions with invoked instructions, and separate reads that day covered version 1 transactions and call trees four levels deep. The tests pass on Node 22 and 26 and on Hermes on a Seeker.

### Introspection benchmark against Kit

Each cell gives Artemis / Kit 8.6.0 in microseconds, from a response object to walked instructions. `bench-introspection.cjs` requires equal instructions from both sides before timing nine alternating rounds. The swap is six instructions over twenty-two accounts, three of them invoking four more each.

| Work | Node 22.16.0 | Node 26.15.0 |
| --- | ---: | ---: |
| Legacy transfer from base64, 215 bytes | 6.03 / 78.3 | 4.11 / 47.9 |
| Legacy transfer from json | 2.02 / 3.83 | 1.47 / 3.13 |
| V0 swap with 12 invoked instructions from base64, 1,018 bytes | 23.4 / 424 | 21.8 / 280 |
| The same swap from json | 12.3 / 76.1 | 12.9 / 56.0 |
| V1 swap with 12 invoked instructions from base64, 1,026 bytes | 32.3 / 281 | 28.2 / 195 |
| Call tree of the V0 swap, Artemis only | 1.72 | 1.15 |

Medians of nine samples on one Intel Core i9-13900K, a single run on each Node version. Kit decodes the transaction, then the compiled message, then builds metas and walks; most of its time from base64 is in those decoders. From json neither side decodes a transaction, and the difference is smaller. [Raw samples](bench-kit-results.json).

## Lookup tables

The `/lookup-tables` entry point fetches address lookup tables, by address or for whatever references them: compiled message bytes, a transaction, or a compiled message object. It returns Kit's map of each table's contents and, beside it, the addresses a transaction sent now can load. It works with the RPC object from `createArtemisRpc` or Kit's `createSolanaRpc`, and is also available from `@selenus/artemis-kit-adapter/lookup-tables`.

```ts
import { fetchArtemisLookupTables, decompileArtemisKitTransactionMessageFetchingLookupTables } from '@selenus/artemis-core/lookup-tables';
import { compressArtemisKitTransactionMessage, decodeArtemisKitTransaction } from '@selenus/artemis-core/transaction';
import { readArtemisTransaction } from '@selenus/artemis-core/introspection';

// Building: index only what a transaction sent now can load.
const { usableAddressesByLookupTableAddress } = await fetchArtemisLookupTables(rpc, [tableAddress], { commitment: 'confirmed' });
const compressed = compressArtemisKitTransactionMessage(message, usableAddressesByLookupTableAddress);

// Reading: a transaction a wallet was asked to sign, before any node has run it.
const transaction = decodeArtemisKitTransaction(wireBytes);
const { addressesByLookupTableAddress } = await fetchArtemisLookupTables(rpc, transaction);
const reading = readArtemisTransaction(wireBytes, { addressesByLookupTableAddress });
const decompiled = await decompileArtemisKitTransactionMessageFetchingLookupTables(transaction.messageBytes, rpc);
```

- `fetchArtemisLookupTables(rpc, source, config?)` takes a list of table addresses, compiled message bytes, a transaction with `messageBytes`, or a compiled message object such as Kit's. `config` is `commitment`, `minContextSlot` and `abortSignal`. The result holds `slot`, `tables`, `addressesByLookupTableAddress` and `usableAddressesByLookupTableAddress`.
- `addressesByLookupTableAddress` is what Kit's `fetchAddressesForLookupTables` returns: everything each table holds. It is the map for reading and decompiling, where every index a landed message uses must resolve.
- `usableAddressesByLookupTableAddress` is the map for building. The runtime loads an address only in a slot after the one that appended it, so the addresses appended in the slot of the answer are left out; a table whose deactivation has begun is left out whole, since it stops resolving once its cooldown ends. Compressing against the whole map right after extending a table gives a transaction the node refuses for an invalid lookup index.
- Each entry of `tables` is `{ address, slot, active, deactivationSlot, lastExtendedSlot, lastExtendedSlotStartIndex, authority?, addresses, usableAddresses }`. `artemisLookupTableAddressesAt(table, slot)` answers the same question for another slot. The entries are made when `tables` is first read and are the same list after that. `tables` is read through the result's prototype, so it is not among the result's own keys and a spread leaves it behind.
- When the source references the tables, every index it asks for must be in its table. A message that references none is answered without a request.
- More than 100 tables are asked for in parts. The first answer fixes a slot that the others must have reached, so no table is older than it, and each table is judged at the slot of its own answer.
- `decodeArtemisLookupTable(bytes)` reads a table account's bytes, for an account that came from a subscription or a `base64` read. `decompileArtemisKitTransactionMessageFetchingLookupTables(messageBytes, rpc, config?)` is Kit's function of that name from message bytes; `config` also takes `lastValidBlockHeight`.
- Refusals are `ArtemisLookupTableError` with a `reason`: `not-found`, `not-a-lookup-table`, `malformed` or `index-out-of-range`, and the `address` of the table. `not-found` and `index-out-of-range` carry the `slot` of the answer.

### Differences from Kit

The request and the map equal Kit's for tables both fetch. These are the cases where they part, each asserted in the [upstream comparison](upstream.contract.mjs):

- The RPC object is the first argument, as in the rest of Artemis Core. Kit takes the addresses first.
- Kit returns only the contents. Artemis also returns each table's state and the addresses loadable now.
- Kit returns an account of another program that the node parsed as a table without addresses. Artemis refuses it with `not-a-lookup-table`.
- Kit refuses a table the node answered as bytes instead of parsing it. Artemis decodes the bytes.
- Both ask for a table named twice as it was named. Artemis keeps it once in `tables`.
- Kit asks for more than 100 tables in one request, which a node refuses. Artemis asks in parts of 100.
- Kit's decompile fails on an index its table does not hold while decompiling. Artemis refuses it before, with the table and its length.
- The lists of addresses are the node's own text in both: neither library decodes them when fetching, and compiling with them does.

### Evidence

The [lookup table tests](lookup-tables.contract.cjs) write table accounts out byte by byte, read 300 generated tables from bytes and from a parsed answer and require the same table from both, compare the decoder with the lookup table program client, cut a message's bytes at every position, and check cancellation against a host that ignores its signal. Seeding 152 single faults into the source made the tests fail 152 times. The upstream comparison fetches 40 generated tables through both libraries and requires the same request and the same map, gives Kit's compressor both maps for a table extended in the slot of the answer, and decompiles messages Kit compressed. In the nightly run it also fetches recent devnet tables through both libraries: on December 15, 2026 four tables holding 161 addresses were equal to Kit's and to a local decode of their bytes. Separate reads that day resolved three version 0 devnet transactions from a fetched table of 256 addresses to the accounts the node had recorded. The tests pass on Node 22 and 26 and on Hermes on a Seeker. No table was created, extended or deactivated on a cluster for these tests, so the rule for addresses appended in the current slot is taken from the runtime's source and checked only against generated tables.

### Lookup table benchmark against Kit

Each cell gives Artemis / Kit 8.6.0 in microseconds. `bench-lookup-tables.cjs` requires equal results from both sides before timing nine alternating rounds. Decoding is compared with the decoder Kit's generated lookup table client composes from Kit's codecs. Reading is from a fixed parsed answer, so no network or node time is included.

| Work | Node 22.16.0 | Node 26.15.0 |
| --- | ---: | ---: |
| Decode a table of 30 addresses from its bytes, 1,016 bytes | 8.37 / 216 | 11.1 / 145 |
| Decode a table of 256 addresses from its bytes, 8,248 bytes | 68.8 / 1,800 | 86.6 / 1,190 |
| Read 3 fetched tables of 256 addresses from a parsed answer | 0.33 / 0.91 | 0.27 / 0.58 |
| The same, reading every table's state | 0.44 / 0.91 | 0.36 / 0.58 |
| Read 30 fetched tables of 256 addresses from a parsed answer | 1.45 / 11.0 | 1.40 / 7.90 |
| The same, reading every table's state | 2.52 / 11.0 | 2.18 / 7.90 |

Medians of nine samples on one Intel Core i9-13900K, a single run on each Node version, taken again on December 16, 2026 after the [address conversion was written out](#the-sums-written-out-for-hermes) and the fetch became a plain function that answers a promise; the earlier run gave 88.4 and 93.6 µs for the table of 256 and 0.38 and 0.35 µs for three fetched tables. Decoding is faster because addresses are written as Base58 without a big integer. Reading a parsed answer is faster for three reasons. A slot the node states is kept as a number when a number holds it exactly, checked by reading it back as text, and becomes a bigint only where it is handed out. The map for building is the same object as Kit's map until a table is found that is not wholly loadable. Each table's state is made when `tables` is first read, which the rows marked so do on every call; Kit returns no state, and copies its result once per table. An earlier version read thirty tables in 4.39 µs and three in 1.08 µs on Node 26, slower than Kit for three. Either way the read is small beside the request itself. [Raw samples](bench-kit-results.json).

## Reactive stores

The `/reactive` entry point holds the stores a user interface subscribes to and the publishers and iterables that feed them. It covers Kit's `@solana/subscribable` package and `createReactiveStoreWithInitialValueAndSlotTracking`. A store is `{ getState, subscribe }`, the contract React's `useSyncExternalStore` reads, and a store or publisher made by either library works with the other's helpers.

```ts
import { createArtemisActionStore, createArtemisStreamStore, createArtemisSlotTrackedStore, selectArtemisStore } from '@selenus/artemis-core/reactive';

// One read and one subscription for the same account, kept in order by slot.
const account = createArtemisSlotTrackedStore({
    initialValueSource: () => createArtemisActionStore(signal => fetchAccount(address, signal)),   // { context: { slot }, value }
    initialValueMapper: account => account.lamports,
    streamSource: () => createArtemisStreamStore({ iterate: signal => accountNotifications(address, signal) }),
    streamValueMapper: notification => notification.lamports
});
account.connect();

// A component that shows the balance renders when the balance changes, not on every notification.
const lamports = selectArtemisStore(account, state => state.data?.value);
const unsubscribe = lamports.subscribe(() => render(lamports.getState()));
```

| Kit 8.6.0 | Artemis | Result |
| --- | --- | --- |
| `createReactiveActionStore` | `createArtemisActionStore` | The same states in the same order: idle, running, success, error, with the last result kept while a newer call runs and after it fails. A newer call or `reset` aborts the signal of the call before it |
| `createReactiveStoreFromDataPublisherFactory` | `createArtemisStreamStore` | The same states: idle, loading, loaded, error. Also takes `{ iterate }`, a function from a signal to an async iterable, and a factory that returns its publisher without a promise |
| `createReactiveStoreWithInitialValueAndSlotTracking` | `createArtemisSlotTrackedStore` | The same states and the same rule: an answer from an older slot than the one held is dropped. Slots may be bigints or numbers. A source is an object with `reactiveStore()`, as Kit's pending requests are, or a function returning a store |
| `getDataPublisherFromEventEmitter` | `artemisDataPublisherFromEventTarget`, `createArtemisDataPublisher` | The first reads an event's `detail` without needing `CustomEvent`. The second is a publisher to publish into, with no `EventTarget` behind it |
| `demultiplexDataPublisher` | `demultiplexArtemisDataPublisher` | The same routing, subscribed to its source only while it has subscribers |
| `createAsyncIterableFromDataPublisher` | `iterateArtemisDataPublisher` | The same values, errors and endings for every reader. `maxBacklog` fails a reader that falls further behind than that, where Kit's queue grows without limit |
| `bridgeStoreToAsyncIterable` | `iterateArtemisStore` | The same values: a slow reader gets the latest, not each one in between |
| `createAsyncGeneratorWithInitialValueAndSlotTracking` | `iterateArtemisSlotTracked` | The same arguments and the same order of values: one request and one subscription read as a single async iterable, with an answer from an older slot dropped. Nothing is sent before the first read. `maxBacklog` bounds a reader that falls behind |
| none | `selectArtemisStore` | Artemis only: one thing chosen from a store's state, as a store that notifies only when the chosen value changes |

Where the two part:

- A listener that throws. Kit calls listeners in a loop inside the code that sets the state, so the first one that throws keeps the rest from hearing the change, and in an action store the error is caught as if the action had failed: the action returned its value, the store says `error`, and `dispatchAsync` rejects with the listener's error. In Artemis every listener hears every change and the state is what the action or stream made it. What the listener threw goes to `onListenerError` when the store was given one, and is otherwise thrown from a timer, as a platform reports a listener that threw.
- What the platform has to provide. Kit's helpers use `EventTarget`, `CustomEvent`, `AbortSignal.any` and `Promise.withResolvers`. Hermes as React Native 0.86.3 ships it has no `EventTarget`, and Kit's side of the benchmark did not start there. Artemis uses none of the four. The signal an action receives is the platform's own where there is an `AbortController`, so it can be passed to `fetch`, and an object with `aborted`, `reason`, `addEventListener`, `removeEventListener` and `throwIfAborted` where there is none. A caller's signal needs only `aborted`, `addEventListener` and `removeEventListener`; one that keeps no `reason`, as React Native's does not, gives an `AbortError`.
- Subscriptions. The same function subscribed twice is two subscriptions here, each ended by its own function. Kit keeps listeners in a set, so the second subscription is the first, and ending either ends both.
- An iterable that ends. A stream store reading `{ iterate }` goes to `error` with reason `closed-without-error` when its iterable finishes, since the value on screen is no longer being kept current.
- A source that fails while values wait to be read. Kit's slot-tracked generator throws the failure at the reader's next step, and the values that arrived before it are never read. `iterateArtemisSlotTracked` gives those values first and the failure after them. The pinned script asserts both: two values lost on Kit's side, both read here.

Not covered: the `reactiveStore()` methods Kit puts on its pending requests and subscriptions; a store is made here by passing a function.

Evidence: `reactive.contract.cjs` has 18 tests of every state sequence, cancellation by a newer call, by reset and by a signal, listeners that throw or subscribe and unsubscribe during a notification, backlogs, a host with no `AbortController`, and the slot-tracked iterable through answers that come early and late, a subscription that ends before the request answers, aborts, a reader that leaves, a subscription that opens after the reader has left, and a failure of either source. The pinned script drives both libraries through the same scripted sequences and requires the same states in the same order from each: an action store, a stream store, a publisher read by two readers through an error and through an abort, a demultiplexed publisher, and a slot-tracked store read as an async iterable, and Kit's slot-tracked generator beside `iterateArtemisSlotTracked` over the same scripted request and subscription. It then runs each library's helpers over the other's stores and publishers and requires the same again. A seeded-fault check outside the repository changed the source in 533 places, one at a time, and the tests failed for 422. The other 111 are of four kinds, and a sample of each was read: a guard repeated by the code it protects, the order of a list of cleanup functions that is always run in full, `null` in place of `undefined` where only one of them is ever assigned, and an argument check whose changed form still throws a `TypeError`. The slot-tracked iterable was checked the same way on its own: 80 changes, and the tests failed for 62. The 18 that passed are argument checks whose changed form still throws a `TypeError`, starting values that are overwritten before they are read, and guards that the queue behind them makes again.

### Reactive stores benchmark against Kit

`bench-reactive.cjs` pushes 1,000 values through each helper on both sides and requires the same result from both before timing nine alternating rounds. Kit's publisher is the one its helpers build, over an `EventTarget`. Microseconds per 1,000 values, Artemis / Kit 8.6.0, on an Intel Core i9-13900K:

| Work | Node 22.16.0 | Node 26.15.0 |
| --- | ---: | ---: |
| Publish to one subscriber | 14.0 / 93.6 | 8.8 / 54.5 |
| Publish to eight subscribers | 47.8 / 146 | 48.6 / 142 |
| Route among ten subscriptions | 153 / 370 | 149 / 289 |
| A stream store with one listener | 37.5 / 92.5 | 63.5 / 88.3 |
| An account read once and watched, by slot | 81.2 / 125 | 83.0 / 113 |
| Read a publisher with `for await` | 143 / 240 | 96.8 / 177 |
| A hundred actions, one after another | 640 / 940 | 127 / 263 |

A single run of each. An earlier version froze every state object and was slower than Kit in the slot-tracked row, 201 against 141 µs on Node 26; states are now plain objects whose types are read-only, as Kit's are. [Raw samples](bench-kit-results.json).

## Amounts

The `/amounts` entry point holds amounts of SOL and of tokens as whole numbers of their smallest unit and does exact arithmetic on them. It covers Kit's `@solana/fixed-points` package and its `sol` helpers. The values have Kit's shape, so an amount made by either library is an amount in the other. It uses no RPC and no other entry point, and is also available from `@selenus/artemis-kit-adapter/amounts`.

```ts
import { artemisSol, artemisTokenAmounts, shareOfArtemisAmount, splitArtemisAmount, artemisAmountToString } from '@selenus/artemis-core/amounts';

const fee = artemisSol('0.000005');                                              // raw: 5000n lamports
const usdc = artemisTokenAmounts(6);                                             // unsigned, 64 bits, six decimals
const quoted = usdc.parse('1250.75');                                            // raw: 1250750000n
const minimumOut = shareOfArtemisAmount(quoted, 9950n, 10000n, 'floor');         // half a percent of slippage
const [treasury, team, stakers] = splitArtemisAmount(quoted, [50n, 30n, 20n]);   // three amounts that add up to quoted
artemisAmountToString(minimumOut);                                               // '1244.49625'
const data = usdc.encode(minimumOut);                                            // eight little-endian bytes for an instruction
```

- A kind of amount is described once. `artemisDecimalAmounts(signedness, totalBits, decimals, config?)` counts in decimal fractions, `artemisBinaryAmounts(signedness, totalBits, fractionalBits, config?)` in binary ones such as a Q32.32 price, `artemisTokenAmounts(decimals)` is a token's unsigned 64-bit amount, and `artemisSolAmounts` is SOL. Its range is worked out then, not on every operation.
- The description makes values with `parse(text, rounding?)`, `of(raw)` and `ratio(numerator, denominator, rounding?)`, checks them with `is(value)` and `assert(value)`, and moves them to and from bytes with `encode(value)`, `write(value, bytes, offset?)` and `decode(bytes, offset?)`, little-endian unless `config.endian` is `'be'`. It also holds `min`, `max`, `size` and `zero`.
- `artemisSol(text, rounding?)`, `artemisLamportsToSol(lamports)` and `artemisSolToLamports(sol)` are Kit's `sol`, `lamportsToSol` and `solToLamports`.
- The operations take either kind: `addArtemisAmounts`, `subtractArtemisAmounts`, `multiplyArtemisAmount` and `divideArtemisAmount` by a whole number or by an amount, `negateArtemisAmount`, `absoluteArtemisAmount`, `compareArtemisAmounts`, `rescaleArtemisAmount`, `toSignedArtemisAmount` and `toUnsignedArtemisAmount`. A result outside the amount's range is refused. Nothing wraps and nothing passes through a double.
- Where a result may not be exact, a rounding is asked for by name: `strict`, the default, refuses it; `trunc`, `floor`, `ceil`, and `round`, which takes a half away from zero.
- `shareOfArtemisAmount(amount, numerator, denominator, rounding?)` is a fraction of an amount, rounded once and checked against the range once. Multiplying and then dividing checks the product too, which for an amount in the top of its range does not fit.
- `splitArtemisAmount(amount, parts)` divides an amount among a count of equal parts or a list of weights. The parts add up to the amount exactly: what does not divide evenly goes one raw unit at a time to the parts that were cut the most, the earlier first.
- `sumArtemisAmounts(list)` adds a list and checks the range once, at the end.
- `artemisAmountToString(amount, { decimals?, rounding?, padTrailingZeros? })` is the exact decimal text, for binary fractions too. `formatArtemisAmount(formatter, amount)` gives an `Intl.NumberFormat` every digit as text. `artemisAmountToNumber(amount)` is the nearest double, for a chart.
- Refusals are `ArtemisAmountError` with a `reason`: `invalid-text`, `out-of-range`, `overflow`, `precision-loss`, `division-by-zero`, `mismatch`, `not-an-amount` or `truncated`. An overflow carries the `result` and the `min` and `max` it had to fit. An argument of the wrong type is a `TypeError`.

### Differences from Kit

Text, values, refusals and bytes equal Kit's for everything both accept. These are the cases where they part, each asserted in the [upstream comparison](upstream.contract.mjs) or the [amounts tests](amounts.contract.cjs):

- Artemis has 24 names where Kit's fixed points and SOL helpers have 56. One description of a kind stands for Kit's three factories, three codec functions and two guards, and one set of operations serves decimal and binary amounts. `compareArtemisAmounts(a, b)` against zero stands for Kit's `eq`, `lt`, `lte`, `gt` and `gte`.
- The description is not a Kit codec object. `encode`, `write` and `decode` are its own methods.
- Kit takes a rounding name it does not know as `round`. Artemis refuses the name.
- Kit's encoder writes raw units that are outside the range as their low bytes. Artemis refuses them.
- Kit sets no limit on width or scale. Artemis takes up to 1,024 bits and 1,024 decimals or fractional bits, which every engine's bigint holds: Hermes stops at 65,536 bits, and a wider amount fails there with a `RangeError`.
- `shareOfArtemisAmount`, `splitArtemisAmount` and `sumArtemisAmounts` have no counterpart in Kit. A sum whose running total leaves the range and comes back is accepted, where adding in order with Kit is refused.

### Evidence

The [amounts tests](amounts.contract.cjs) read text against a table of exact cases at each boundary: 2^53, the ends of every range, each rounding on both sides of zero. They read 5,500 generated texts against one big division written from the definitions, write 2,000 generated amounts as text and read them back, check 3,000 generated values against bytes worked out one at a time, and check that 600 generated splits add up and favour the parts cut the most. Changing one operator or constant at a time made 523 faulty copies of the source: the tests fail on 476, and the other 47 give the same results by another route, such as text that takes the long way where it took the short one. The upstream comparison puts 12,000 generated amounts per run through both libraries: reading, fifteen operations, text, a formatter and bytes in both byte orders, requiring the same value or the same refusal from each, and each library reads the text the other writes. The tests pass on Node 22 and 26 and on Hermes on a Seeker, where the first run found the bigint limit above.

### Amounts benchmark against Kit

Each cell gives Artemis / Kit 8.6.0 in microseconds for 200 values. `bench-amounts.cjs` requires equal results from both sides before timing nine alternating rounds.

| Work, 200 values | Node 22.16.0 | Node 26.15.0 |
| --- | ---: | ---: |
| SOL from text | 21.7 / 50.5 | 17.5 / 40.9 |
| A six-decimal token amount from text | 22.8 / 37.9 | 18.9 / 32.9 |
| A binary fixed point from text, 32 fractional bits | 24.5 / 41.9 | 23.1 / 34.9 |
| SOL to text | 9.86 / 17.7 | 7.74 / 15.6 |
| Add two amounts | 7.64 / 28.4 | 5.96 / 9.25 |
| Compare two amounts | 2.30 / 8.70 | 2.33 / 2.28 |
| 99.5% of an amount, rounded down: one `shareOfArtemisAmount` against Kit's multiply then divide | 9.34 / 60.0 | 7.31 / 20.8 |
| The same in two steps on both sides | 17.6 / 56.2 | 12.8 / 18.7 |
| An amount in SOL multiplied by a price in SOL, rounded | 34.0 / 82.4 | 19.8 / 40.6 |
| The total of the 200: `sumArtemisAmounts` against a fold of Kit's add | 1.28 / 29.8 | 1.28 / 9.89 |
| A u64 amount to bytes | 8.59 / 53.1 | 7.25 / 43.9 |
| A u64 amount from bytes | 9.38 / 95.7 | 8.15 / 67.4 |

Medians of nine samples on one Intel Core i9-13900K, a single run on each Node version. Comparing two amounts is level with Kit on Node 26. Text is read without a regular expression where it is short: each side of the point is read as a number and accepted only if it reads back as the text it came from, and the raw units are worked out in a double while they stay below 2^53, with one bigint made at the end. Kit matches a regular expression, raises ten to a power as a bigint and multiplies. A range is two stored bigints where Kit shifts to make it on every operation, and a result is written out field by field where Kit spreads the first operand. Eight bytes holding less than 2^53 are read and written as two halves of a double, with no view over the bytes. [Raw samples](bench-kit-results.json).

## Solana RPC API without Kit

The /rpc-api entry point is the Solana JSON-RPC API with Kit's calling shape and Kit's result values, without Kit: `rpc.getBalance(address).send()`. It carries the 54 methods Kit declares and a `request()` for any other. Every integer in a result is a bigint except at the members Kit keeps as numbers, such as `decimals`, `uiAmount` and instruction indexes.

Kit reaches those values in three passes. Its parser rewrites the response text so that each integer becomes a small marker object, parses that, and unwraps the markers. Its response transformer then copies the whole tree, building a key path for every node and scanning the method's list of numeric paths at every leaf. Artemis compiles each method's paths into a tree once. A response is then read a single time, straight from its text into the final values, with one lookup per container.

| Kit 8.6.0 | Artemis | Result |
| --- | --- | --- |
| `createSolanaRpc(url)` | `createArtemisRpc(url)` | Same requests and results over a streaming Fetch host |
| `createSolanaRpcFromTransport(transport)` | `createArtemisRpc(transport)` | Accepts Kit's transport or the one from /rpc; a parsed response is rewritten to the same values |
| none | `createArtemisRpc(host)` | A raw-text host, such as the React Native bridge, read directly from text |
| Default commitment and the integer overflow check | The same rules | Identical request text for every method |
| Request coalescing inside the default HTTP transport | `coalesce`, on by default, in the API layer | Applies to every source, not only to HTTP |
| `createJsonRpcApi` for other methods | `rpc.request(method, params)` | A list, or named values as indexer methods take them |
| `SolanaError` and its code table | `ArtemisRpcError` with `code`, `method` and `data` | Kit's error codes are not mapped |

```ts
import { createArtemisRpc, ArtemisRpcError } from '@selenus/artemis-core/rpc-api';

const rpc = createArtemisRpc('https://your-trusted-rpc.example');
const { value: lamports } = await rpc.getBalance(owner).send();              // bigint
const { value: supply } = await rpc.getTokenSupply(mint).send();             // supply.decimals is a number
const assets = await rpc.request<{ total: bigint }>('getAssetsByOwner', { ownerAddress: owner }).send();
try {
    await rpc.sendTransaction(wire, { encoding: 'base64' }).send();
} catch (error) {
    if (error instanceof ArtemisRpcError && error.code === -32002) console.log(error.data);   // the simulation result
}
```

Differences from Kit, all deliberate:

- Addresses, signatures and encoded data are plain strings. The declarations carry no brands, so nothing needs a cast, and nothing stops a signature being passed where an address belongs.
- A response member named `__proto__` stays an ordinary member. Kit's tree copy assigns it, which replaces the prototype of that object in the result.
- A number that overflows a double, such as `1e999`, is refused. Kit yields `Infinity`.
- `reactiveStore()` is not provided, and subscriptions are the /realtime entry point.
- `ARTEMIS_RPC_NUMBER_PATHS` publishes the numeric members per method as data.

Evidence: the pinned script reads Kit's private table of numeric paths out of the installed source and requires the two tables to be equal, method by method. It sends 1,080 requests (54 methods, 20 parameter shapes) through both and compares the request text. It generates 3,000 responses across 25 methods, biased to follow each method's numeric paths, and requires deep equality with Kit's result three ways: read from text, rewritten from Kit's parsed tree, and rewritten from the lossless parser's tree. The type fixture assigns what Kit declares for 35 method results to what Artemis declares for the same calls, in ESM and CommonJS. A seeded-fault check changed the two sources in 71 places and the tests failed for all of them, 68 in the repository's own tests and 3 only against installed Kit. With `ARTEMIS_DEVNET_LIVE=1`, nine questions put to a devnet node (4.5.0, December 13, 2026) were answered identically through Kit and through this API.

## Account reads from a layout

The /accounts entry point reads accounts through a compiled layout, over any RPC object with Kit's calling shape: the one above, or Kit's own. Kit's account functions fetch bytes and leave the rest to the caller. Here the layout supplies the rest: the decoding, the byte range a field lives in, and the filters that select its accounts on the node.

| Kit 8.6.0 | Artemis | Difference |
| --- | --- | --- |
| `fetchEncodedAccount` | `fetchArtemisAccount(rpc, address)` | Same record |
| `fetchEncodedAccount` + `decodeAccount` | `fetchArtemisAccount(rpc, address, layout)` | Same record; a decoding failure names the account |
| `fetchEncodedAccounts` | `fetchArtemisAccounts(rpc, addresses, layout)` | Any number of addresses. Kit sends one request, and a node refuses more than 100 |
| `fetchJsonParsedAccount`, `fetchJsonParsedAccounts` | `fetchArtemisParsedAccount(rpc, address)`, `fetchArtemisParsedAccounts(rpc, addresses)` | The node's parsed records, or the bytes of an account it has no parser for; any number of addresses, in requests of 100 |
| `parseBase64RpcAccount`, `parseBase58RpcAccount`, `parseJsonRpcAccount` | `parseArtemisAccount`, `parseArtemisBase58Account`, `parseArtemisParsedAccount` | The same records from a node's answer. Kit's parsed reader adds `parsedAccountMeta` to the node's own `info`; this one copies it, an array as an array, and leaves the answer as it was. Base58 data is read up to 4,096 bytes, the bound of the core's Base58 codec, where Kit reads any length; a node sends at most 128 bytes as base58 |
| `decodeAccount` | `decodeArtemisAccount(account, decoder)` | The same record through any object with Kit's `decode`: a Kit decoder, a layout, a sysvar codec. It takes Kit's `Account` and `EncodedAccount` as Kit's does. A failure has Kit's code and context, and the decoder's error as its cause, which Kit drops |
| `assertAccountExists`, `assertAccountsExist`, `assertAccountDecoded`, `assertAccountsDecoded`, `BASE_ACCOUNT_SIZE` | `assertArtemisAccountExists`, `assertArtemisAccountsExist`, `assertArtemisAccountDecoded`, `assertArtemisAccountsDecoded`, `ARTEMIS_BASE_ACCOUNT_SIZE` | The same checks, with Kit's codes and the addresses Kit names |
| none | `fetchArtemisAccountFields(rpc, addresses, layout, fields)` | Fetches only the byte range holding the named fields |
| Filters written by hand from offsets | `findArtemisProgramAccounts`, `artemisAccountFilters` | Size, discriminator and field comparisons come from the layout |

```ts
import { fetchArtemisAccountFields, findArtemisProgramAccounts } from '@selenus/artemis-core/accounts';

// Eight bytes per account on the wire instead of 165.
const balances = await fetchArtemisAccountFields(rpc, tokenAccountAddresses, tokenAccount, ['amount']);

// Selected on the node by size, mint and state; only the owner field comes back.
const frozen = await findArtemisProgramAccounts(rpc, TOKEN_PROGRAM, tokenAccount, {
    where: { mint, state: 'frozen' },
    fields: ['owner']
});
```

Reading more than 100 accounts takes several requests, which cannot share one slot. The first answer fixes a slot, and every later request carries it as `minContextSlot`, so no part of the result is older than the first. Parts may be newer. `maxConcurrentRequests` (default 4) bounds how many run at once, and a request that fails ends the call: no request is sent after it, so a node that refuses one part, for its rate limit or a bad address, is not asked for the rest. The list is an ordinary array, as Kit's is, and each record in it is frozen. The records' lamports and owner carry Kit's brands, so a record or a list goes where Kit's `Account` and `MaybeAccount` go.

The filters are the layout's exact size when it has one, each constant such as a discriminator, and each field of `where` encoded as the layout would write it. Adjacent comparisons are joined into one of up to 128 bytes, because nodes cap the number of filters (public devnet refused a fifth). Two layout methods carry this and are usable on their own: `encodeField(name, value)` and `getConstants()`. One caution: an option kept in a fixed slot encodes absence as a zero tag over a zeroed slot, and the token program clears only the tag. `where: { delegate: null }` therefore misses accounts whose slot still holds an old key. To select on absence, pass a `filters` entry that compares the tag alone.

Evidence: against installed Kit, records equal `fetchEncodedAccount`, `fetchEncodedAccounts` and `decodeAccount` with the equivalent Kit codec, on both RPC objects; 230 accounts are read in parts and compared; filters are accepted by Kit's `getProgramAccounts` without a cast. On devnet the same day, the layout's filters selected the two frozen accounts of a stable mint on the node, two fields were fetched as one range, and the whole accounts agreed with the node's own parsed view. The rest of Kit's account package is put to both libraries in one case: parsed answers with and without their meta, Base58 records and the text Kit refuses, decoding through Kit's clock decoder and through Artemis's, with both libraries' decode functions, the four checks with present, missing and undecoded accounts, and parsed reads of 250 accounts, which Kit asks for in one request and this package in requests of 100, 100 and 50.

### RPC API benchmark against Kit

bench-rpc-api.cjs times a call from the method to the values the caller receives. A host answers prepared text, so no socket is involved; both sides write the request and read the response as they would around one. Kit's side is `createSolanaRpcFromTransport` over a transport that uses Kit's own bigint writer and parser, as its HTTP transport does. Results are asserted equal first. One run per Node version on an Intel Core i9-13900K (Windows 11), microseconds per call, medians of 15 samples. The first five rows are Artemis / Kit / Kit's API on the Artemis transport and lossless parser:

| Workload | Node 26.15.0 | Node 22.16.0 |
| --- | ---: | ---: |
| `getBalance`, 103 characters | 2.32 / 5.29 / 3.58 | 2.97 / 9.35 / 4.36 |
| `getMultipleAccounts`, 100 token accounts in base64, 36 KB | 167 / 718 / 231 | 220 / 1,309 / 283 |
| `getTransaction`, a V0 swap with inner instructions, 9.7 KB | 65.9 / 289 / 110 | 86.8 / 526 / 138 |
| `getSignaturesForAddress`, 1,000 entries, 224 KB | 1,309 / 5,345 / 1,780 | 1,871 / 10,937 / 2,292 |
| `getProgramAccounts`, 1,000 parsed token accounts, 504 KB | 3,428 / 14,525 / 5,083 | 4,984 / 29,158 / 6,777 |
| 100 token accounts fetched and decoded into records | 373 / 2,178 | 435 / 3,571 |
| 100 token balances: projected read / Kit reading whole accounts | 198 / 845 | 239 / 1,503 |

Kit took 4.1 to 6.1 times as long on the four larger responses and 2.3 to 3.2 times on the small one; fetching and decoding 100 accounts took Kit 5.8 to 8.2 times as long. The third figure shows where Kit's time goes: keeping Kit's API and replacing only its transport and parser recovers most of the difference, and the rest is its tree rewrite. The Artemis figures are with `coalesce` off, because Kit's coalescing lives in its default HTTP transport and is absent from this comparison too. With it on, the default, a call took 11 to 12 percent longer for `getBalance` (about 0.3 µs) and 0.5 to 4.0 percent longer for the others. On a real request the network usually costs more than any of these figures; the difference matters for large responses, many requests and slow devices. One machine, one run per Node version, no Hermes or device measurement; [raw samples](bench-kit-results.json).

## Program clients without generated code

Kit's program clients are generated source. A Codama IDL is rendered into a package per program, such as `@solana-program/token`, and each package carries a builder, a parser and a set of codecs for every instruction. The /programs entry point takes the same description as data and compiles a client from it when the program is first used: instruction builders, instruction identification and parsing, account types with reads and node-side selection, derived addresses, and the program's errors. Nothing is generated and there is no build step. /codama reads a Codama IDL into that data, and /solana-programs bundles System, Token, Token-2022, Associated Token, Compute Budget, Memo, Address Lookup Table and Stake. The eight programs cover 173 instructions, 9 account types, 2 derived addresses and 67 errors.

| Generated client for Kit 8.6.0 | Artemis | Result |
| --- | --- | --- |
| `getTransferCheckedInstruction(input)` | `token.instructions.transferChecked(input)` | The same instruction: program address, accounts with roles and signers, data and `byteDelta` |
| `getCreateAssociatedTokenIdempotentInstructionAsync(input)` | `associated.instructions.createAssociatedTokenIdempotent(input)` | The same derived account, without a promise |
| `parseTransferCheckedInstruction(instruction)` | `token.instructions.transferChecked.parse(instruction)` | The same accounts and arguments; data of another instruction is refused |
| `identifyTokenInstruction`, then a switch over the parse functions | `token.identifyInstruction`, `token.parseInstruction` | The same answer, from a lookup on the discriminator |
| `getTokenCodec`, `decodeToken`, `fetchToken`, `fetchAllMaybeToken` | `token.accounts.token.encode`, `decode`, `fetch`, `fetchMaybe`, `fetchAll`, `fetchAllMaybe` | The same bytes and records |
| none | `token.accounts.token.find(rpc, { where, fields })` | The program's accounts of that type, selected on the node |
| `findAssociatedTokenPda(seeds)` | `associated.pdas.associatedToken(seeds)` | The same address and bump, without a promise |
| `getTokenErrorMessage`, `isTokenError` | `token.getError(code)`, `token.findError(source, message)` | The same messages; a failed transaction resolves to the error's name |
| A Codama renderer run at build time | `artemisProgramFromCodama(idl)`, `defineArtemisProgram(definition)` | A client at run time, from an IDL or from a definition written by hand |

```ts
import { artemisSystemProgram, artemisTokenProgram, artemisAssociatedTokenProgram } from '@selenus/artemis-core/solana-programs';

const token = artemisTokenProgram(), associated = artemisAssociatedTokenProgram(), system = artemisSystemProgram();

const [destination] = associated.pdas.associatedToken({ owner: recipient, tokenProgram: token.address, mint });
const instructions = [
    associated.instructions.createAssociatedTokenIdempotent({ payer, owner: recipient, mint }),   // derives the same address
    token.instructions.transferChecked({ source, mint, destination, authority: owner, amount: 250n, decimals: 6 })
];

token.identifyInstruction(instructions[1]);                        // 'transferChecked'
const parsed = token.parseInstruction(instructions[1]);            // parsed.accounts.destination, parsed.data.amount
const account = await token.accounts.token.fetch(rpc, destination);          // account.data.amount is a bigint
const frozen = await token.accounts.token.find(rpc, { where: { mint, state: 'frozen' }, fields: ['owner'] });

// After a failed simulation or send: which error, and of which program.
const failure = system.findError(simulation.value.err, message);
// { name: 'resultWithNegativeLamports', code: 1, message: 'account does not have enough SOL to perform the operation', instructionIndex: 0 }
```

An instruction is a plain object in Kit's shape, so it goes into a Kit transaction message or an Artemis one unchanged. `payer` and `owner` above are signers, from /signers or from Kit; each stays attached to its account, so the message is signed by the signers it carries. `findError` takes the `err` a node reports, a simulation result or signature status holding one, or the error thrown by the Artemis RPC or by Kit. Given the transaction message as well, it answers only when the failed instruction belongs to this program, which matters because every program numbers its errors from zero.

A program of your own is a definition, written by hand or read from its IDL:

```ts
import { defineArtemisProgram } from '@selenus/artemis-core/programs';
import { artemisProgramFromCodama } from '@selenus/artemis-core/codama';

const vault = defineArtemisProgram({
    name: 'vault',
    address: VAULT_PROGRAM,
    instructions: {
        deposit: {
            accounts: [
                { name: 'owner', signer: true, writable: true },
                { name: 'vault', writable: true, default: { pda: 'vault', seeds: { owner: { account: 'owner' } } } },
                { name: 'systemProgram', default: { address: '11111111111111111111111111111111' } }
            ],
            args: [
                { name: 'discriminator', type: 'u8', value: 1 },
                { name: 'lamports', type: 'u64' },
                { name: 'bump', type: 'u8', default: { bump: 'vault' } }
            ]
        }
    },
    accounts: { vault: { type: { kind: 'struct', fields: [['owner', 'address'], ['lamports', 'u64'], ['bump', 'u8']] }, size: 41 } },
    pdas: { vault: { seeds: [{ bytes: [118, 97, 117, 108, 116] }, { name: 'owner', type: 'address' }] } },
    errors: { vaultFrozen: { code: 6000, message: 'The vault is frozen' } }
});
vault.instructions.deposit({ owner, lamports: 5n });      // the vault address and its bump are derived

const record = artemisProgramFromCodama(idl);             // the JSON a Codama build wrote
record.instructions.write({ recordAccount, authority, offset: 0n, data });
```

A definition is typed where it is written. The bundled programs, and a definition passed inline or declared `as const`, give instruction inputs, parsed results, account records and error names their types by name, with no generated declarations. A client made from an IDL that is loaded at run time is typed loosely, and a wrong name is found when the call runs. `artemisProgramDefinitionFromCodama` returns the definition as plain data, which can be stored, inspected or pasted into source to get the types.

A default says where a missing account or argument comes from: a fixed value or address, the program itself, the payer or identity given once to the client, another account or argument, a derived address or its bump, a condition on any of these, or a function passed under `resolvers`. The reader maps Codama's instruction account and argument defaults, discriminators, byte deltas, remaining accounts, account types, derived addresses and errors onto these. It refuses a node it cannot express with an `ArtemisCodamaError` that names the node and its path. With `skipUnsupported`, the instruction or account type is left out and listed under `unsupported`, and the rest of the program is still usable.

The bundled definitions are not written by hand. build-solana-programs.cjs fetches each program's IDL from its repository at a fixed commit, checks it against a recorded SHA-256, and writes the data; the commits are the ones the compared client packages were released from. The IDLs are not kept in this repository. verify.sh fetches them again and fails if the bundled file is not what they produce. The Memo client targets `Memo4c2pN8afCj432Lb7RMVKi9PbQnnW7ewFFaV3oAH`, as the published IDL and generated client do; for the earlier program pass `{ programAddress: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr' }` as the second argument.

### Token-2022 accounts

```ts
import { artemisToken2022Program } from '@selenus/artemis-core/solana-programs';

const { mint, token } = artemisToken2022Program().accounts;
const space = mint.sizeForExtensions([{ __kind: 'NonTransferable' }]); // 170 bytes
const rent = await rpc.getMinimumBalanceForRentExemption(BigInt(space)).send();
const fee = token.readExtension(accountBytes, 'TransferFeeAmount');
const withheld = fee?.withheldAmount ?? 0n;
```

The Kit adapter exposes the same client at `@selenus/artemis-kit-adapter/solana-programs`. The pinned IDL also loads through `artemisProgramFromCodama` without `skipUnsupported`.

- `sizeForExtensions()` gives the base size of 82 bytes for a mint or 165 for a token account. An empty list includes the account type marker and takes 166 bytes. Both sizing and encoding add two bytes if the result would occupy the 355 bytes reserved for multisig.
- `decode` checks the account marker and each declared payload length. It returns `extensions: null` for the base form and an array for the extended form. A zero tag ends the list. Encoding does not preserve unused space after that point.
- `readExtension` returns the first matching payload or `undefined`. It checks the marker and the lengths it passes, skips unknown types, and stops at the requested entry. For validation of the full record, use `decode`, which rejects unknown types.
- `find` issues one query for the base size and another for the extension marker. It merges by address and excludes multisigs. With `fields`, the extended query needs the RPC response's `space` to exclude multisigs. The two queries can observe different slots.

### Differences from the generated clients

- The generated Token-2022 client identifies accounts by base size. Artemis also identifies extended mints and token accounts by marker.

- A required account that is not given is an error with the reason `missing-account`. The generated Token client puts the Token program's address in its place, and the generated System client leaves a hole in the account list.
- An argument that has a default and is given as zero keeps the caller's value. The generated `createLookupTable` tests `if (!args.bump)`, so a bump of 0 is replaced by the derived one.
- `instructions.transfer.parse` refuses data that is not a transfer. The generated `parseTransferInstruction` decodes a `mintTo` as a transfer.
- An option reads as the value or `null`, and an enum as its name. Kit's `{ __option }` objects and an enum's position are accepted as input. Tagged unions use Kit's `{ __kind }` form in both directions.
- Deriving an address does not return a promise, because /keys hashes synchronously.
- Failures are `ArtemisProgramError` with a `reason`. Kit's error codes are not mapped.
- The plugin clients that the generated packages also export, which attach plan and send functions to each instruction, have no counterpart here. An instruction built here goes into a message or an [instruction plan](#transaction-plans), and the message is signed and sent as any other.

The contract tests build, parse and identify each of the 173 bundled instructions on 60 inputs against the installed generated clients. They compare 10,380 instructions, 1,800 account records, 100 derived addresses and 67 error messages. The pinned IDLs must reproduce the bundled definitions. Clients loaded from the Record and Token-2022 IDLs repeat the comparison for another 6,300 instructions and 800 accounts. Both Token-2022 paths check all 28 extension payloads, including individual reads and allocation sizes.

With `ARTEMIS_DEVNET_LIVE=1`, a separate unsigned simulation creates a non-transferable mint and its associated token account. The client reads the extensions and reproduces the 170-byte mint and 174-byte token account byte for byte.

Kit compiles and signs a transaction of five bundled-client instructions to the same bytes as from generated ones, whether signed by Kit's signer, by an Artemis signer through Kit, or by Artemis alone. `findError` agrees with `isTokenError` and `isSystemError` on 400 generated failures for each program, in the five forms a failure arrives in. Before Token-2022 was bundled, a seeded-fault check changed the engine and the reader in 169 places and the tests failed for all of them, 167 in the repository's own tests and 2 only against the generated clients. With `ARTEMIS_DEVNET_LIVE=1`, a devnet node (December 13, 2026) simulated five instructions from five bundled clients: a compute limit, a memo, an associated token account for wrapped SOL, a transfer into it and `syncNative`. The token account in the simulation result was read back through the Token client with the amount that was sent, and a sixth instruction that overdrew the payer was reported by name as `resultWithNegativeLamports` at index 5. Signature checking was off for that simulation; nothing was signed or sent.

### Program client benchmark against generated clients

bench-programs.cjs compares the bundled clients with `@solana-program/system` 0.16.0, `@solana-program/token` 0.18.0 and `@solana-program/token-2022` 0.20.2 on Kit 8.6.0, and asserts equal results before any timing. The table records the earlier seven-program build on an Intel Core i9-13900K (Windows 11). Each cell gives the median of 15 samples in microseconds per call for Artemis / generated.

| Workload | Node 26.15.0 | Node 22.16.0 |
| --- | ---: | ---: |
| Build System `transferSol` | 1.51 / 2.67 | 0.69 / 2.08 |
| Build Token `transferChecked` with two multisignature signers | 0.95 / 3.58 | 1.57 / 4.54 |
| Build `createAssociatedTokenIdempotent`, deriving the token account | 69.0 / 519 | 88.3 / 1,048 |
| Read a `transferChecked` back into accounts and arguments | 0.55 / 1.80 | 1.44 / 4.88 |
| Identify 27 Token instructions, one of each kind | 1.35 / 223 | 0.75 / 310 |
| Identify and read the same 27 | 14.0 / 268 | 17.2 / 451 |
| Decode a token account, 165 bytes | 1.10 / 14.1 | 1.07 / 21.8 |
| Identify 99 Token-2022 instructions, client read from the IDL at run time | 9.31 / 3,118 | 6.48 / 4,115 |
| Compile the Token client from its definition, once per program | 147 | 190 |

Building one of the two instructions without a derived address took the generated client 1.8 to 3.8 times as long in these runs, and reading one back 3.3 to 3.4 times. The samples for those sub-microsecond rows sit at two levels about a factor of two apart, on both sides, and a repeat of the Node 26 run pinned to one core gave 1.6 and 1.8 for the two build rows, so read the build difference as about two. Deriving the associated token account dominates the third row, 7.5 to 11.9 times, and is the difference between hashing in JavaScript and awaiting WebCrypto that the key benchmark shows. Decoding a token account, 12.8 to 20 times, is mostly Base58, as in the layout benchmark. Identification differs most, 165 to 415 times for Token and 335 to 635 times for Token-2022: the generated function compares the data with each discriminator in turn and builds an encoder for each comparison, and the table here does one lookup. A row of 27 or 99 is one pass over all of them, so divide by that for one instruction. The compile row is paid once, the first time a program is asked for.

With Token-2022 included, the eight definitions take 99,748 source characters. The engine takes 48,274 and the optional IDL reader takes 27,772. The seven generated packages covering these programs total 431,389 characters. These are characters of unminified source, not bundle sizes, and they count only the program layer: both sides also need what they build on, the layout, key and account modules here and Kit there. A bundler can drop generated functions an application never calls, and cannot drop parts of a definition, so an application that uses two functions of one program may ship less with the generated client. One machine, one run per Node version, no Hermes or device measurement; [raw samples](bench-kit-results.json).

## Transaction plans

The /plans entry point turns a set of instructions into the transactions that carry them, and runs those transactions. It covers the planner and executor of Kit's `@solana/instruction-plans` without Kit. Instruction plans, transaction plans and plan results are Kit's plain objects, so a tree built by either side is read by both: Kit's planner takes a plan built here, this planner takes Kit's plans and message packers, and each executor runs the other's transaction plans.

| Kit 8.6.0 | Artemis |
| --- | --- |
| `sequentialInstructionPlan`, `parallelInstructionPlan` | `artemisSequentialPlan`, `artemisParallelPlan` |
| `nonDivisibleSequentialInstructionPlan` | `artemisAtomicPlan` |
| `parseInstructionPlanInput` | `artemisInstructionPlan` |
| `getMessagePackerInstructionPlanFromInstructions`, `getLinearMessagePackerInstructionPlan`, `getReallocMessagePackerInstructionPlan` | `artemisInstructionsPackerPlan`, `artemisLinearPackerPlan`, `artemisReallocPackerPlan` |
| `createTransactionPlanner` | `createArtemisTransactionPlanner`, and `planArtemisTransactions` without a promise |
| `createTransactionPlanExecutor` | `createArtemisTransactionPlanExecutor` |
| `flattenInstructionPlan`, `flattenTransactionPlan`, `flattenTransactionPlanResult` | `flattenArtemisPlan` |
| `summarizeTransactionPlanResult` | `summarizeArtemisPlanResult` |
| none | `remainingArtemisTransactionPlan` |
| `getTransactionMessageSize` after each change | `createArtemisKitTransactionMeter` in /transaction |

```ts
import { artemisSystemProgram } from '@selenus/artemis-core/solana-programs';
import { artemisParallelPlan, planArtemisTransactions, createArtemisTransactionPlanExecutor,
    remainingArtemisTransactionPlan, ArtemisPlanError } from '@selenus/artemis-core/plans';
import { createArtemisTransactionMessageSender } from '@selenus/artemis-core/confirmation';
import { signArtemisKitTransactionMessage } from '@selenus/artemis-core/signers';

const system = artemisSystemProgram();
const transfers = recipients.map(destination => system.instructions.transferSol({ source: payer, destination, amount: 1_000_000 }));

// Fifty transfers in no particular order: four messages, 16 instructions at most in each.
const plan = planArtemisTransactions(artemisParallelPlan(transfers), {
    createTransactionMessage: () => ({ version: 0, feePayer: payer, instructions: [] })
});

// Each message is given a blockhash, signed, sent and followed to confirmation.
const execute = createArtemisTransactionPlanExecutor({
    maxConcurrency: 4,
    executeTransactionMessage: createArtemisTransactionMessageSender({ rpc, signTransactionMessage: signArtemisKitTransactionMessage })
});

try {
    await execute(plan);
} catch (error) {
    if (!(error instanceof ArtemisPlanError) || error.reason !== 'failed') throw error;
    const rest = remainingArtemisTransactionPlan(error.result);   // what failed or never started, grouped as planned
    if (rest) await execute(rest);
}
```

Plans nest, and the planner takes options Kit's does not:

```ts
// In order, in any order, and all or nothing.
const work = artemisSequentialPlan([createMint, artemisParallelPlan(mintToEach), artemisAtomicPlan([revoke, close])]);

planArtemisTransactions(work, {
    createTransactionMessage: () => ({ version: 0, feePayer: payer, instructions: [computeUnitLimit] }),
    maxInstructionsPerTransaction: 64,                              // 16 unless set, as in Kit
    addressesByLookupTableAddress,                                  // the map Kit's compressor takes
    computeUnits: { estimate: instruction => 3_000, limit: 200_000 }
});

// A long write, each transaction filled to the byte.
artemisLinearPackerPlan({ totalLength: bytes.length, getInstruction: (offset, length) => write(offset, bytes.subarray(offset, offset + length)) });
```

`payer` is a signer, as in the program client examples, and `rpc` is the object `createArtemisRpc` or Kit's `createSolanaRpc` returns. The sender is described under [Sending and confirming](#sending-and-confirming); any function with its shape can take its place. The planner starts every transaction from the message `createTransactionMessage` returns, so anything each transaction needs, such as a compute unit limit, goes there. The lifetime is set when a message is executed, not when it is planned.

A sequence keeps its order and fills each transaction until the next instruction does not fit. Unordered instructions go to the first open transaction with room. A group made with `artemisAtomicPlan`, and any sequence inside an unordered plan, goes into one transaction whole when one has room for all of it. A group that no single transaction can hold spans several, and for an atomic group those are marked as having to land together. A packer plan fills whatever room is left, a call at a time: `artemisLinearPackerPlan` writes a long payload to the last byte of each transaction, and `artemisInstructionsPackerPlan` places a list.

### What the planner does that Kit's does not

- **It measures what it adds.** Kit's planner compiles the whole message every time it asks whether an instruction fits: it sorts the accounts, decodes every address from Base58 and encodes the result, for each open transaction an unordered instruction is offered to. This planner keeps a running size for each open transaction, so the question costs the accounts of the one instruction. The transactions that come out are the same; the [benchmark](#plan-benchmark-against-kit) shows what the difference is worth. The running size is available by itself as `createArtemisKitTransactionMeter`.
- **It plans without a promise.** `planArtemisTransactions` returns the plan directly when the configuration's functions return directly. `createArtemisTransactionPlanner` has Kit's calling shape and waits only for a value that is a promise.
- **Lookup tables.** With `addressesByLookupTableAddress`, a version 0 transaction that is full as written is refilled with its accounts moved into the tables, chosen by wire cost as `compressArtemisKitTransactionMessage` chooses them, and every planned message comes back compressed. With up to 64 instructions allowed, the fifty transfers of the first example and a compute unit limit fit one 1,142-byte transaction when the recipients are in a table, and take three transactions without one.
- **Compute units.** With `computeUnits: { estimate, limit }` each transaction's estimated total stays within the limit, 1,400,000 unless set. Kit's planner counts bytes and instructions only.
- **The account limit in version 1 messages.** A 4,096-byte message reaches 64 accounts before it reaches its byte limit. Kit's instruction-list packer stops for the byte limit and throws for the account limit, so a plan that uses it fails with `TOO_MANY_ACCOUNT_ADDRESSES`. `artemisInstructionsPackerPlan` stops for both.

`onTransactionMessageUpdated` is honored as Kit honors it. A hook can return any message, so with one set the planner measures the whole message after each change instead of only what was added.

### What the executor does that Kit's does not

- `maxConcurrency` bounds how many transactions are in flight. Kit's executor starts every transaction of an unordered plan at once.
- `executeTransactionMessagesAtomically(contexts, messages, config)` receives a group that must land together, for a bundle sender. Kit's executor refuses any plan that holds such a group. Without the function this one refuses it too, before anything runs.
- `remainingArtemisTransactionPlan(result)` is the plan of what failed or never started, in its original order and grouping, so a second call finishes the work without repeating what landed. It reads Kit's results as well.

### Differences from Kit

- Failures are `ArtemisPlanError` with a `reason`: `empty`, `does-not-fit` (with the limit, and the bytes required and free), `max-instructions`, `invalid-max-instructions`, `invalid-plan`, `packer-complete`, `asynchronous`, `atomic-unsupported`, and `failed` for an execution, which carries `result`, `cause` and `abortReason`. Kit's error codes are not thrown. The seven Kit codes that mean "start the next transaction" are understood when a Kit packer or hook throws them, and a packer or hook written for this planner throws an `ArtemisPlanError` with the reason `rejected`.
- An instruction that cannot share a message with what a transaction already holds, such as one that invokes an account an earlier instruction writes to, makes Kit's planner fail. Here it is a `RangeError` with the same meaning, except when that transaction has no room for the instruction's bytes either: then it is refused for size first and starts the next transaction.
- A plan Kit refuses for size is refused here for the instruction count when both are exceeded.
- The helpers that test, find and transform plan trees (`isSingleTransactionPlan`, `findInstructionPlan`, `transformTransactionPlanResult` and the rest), `appendTransactionMessageInstructionPlan`, `createTransactionPlanExecutorWithConcurrentLeaves`, `passthroughFailedTransactionPlanExecution` and the error builders have no counterpart. Kit's own work on the objects this entry point returns.
- Nothing in /plans signs, sends or confirms: the executor is given the function that does. `createArtemisTransactionMessageSender` in [/confirmation](#sending-and-confirming) is one.

### Evidence

plans.contract.cjs runs without Kit. It holds the running size to a measure of the whole message as instructions are added, refused and rejected, and checks the shape of every plan, how a sequence, an unordered set, an atomic group and each packer fill transactions, the lookup-table and compute-unit options, the update hook, each refusal, and the executor's order, concurrency bound, failure, cancellation and atomic groups.

Against the installed Kit 8.6.0 the contract script requires:

- **The same sizes.** Over 150 messages grown an instruction at a time (legacy, version 0 with accounts loaded from tables, and version 1), the running size after each accepted instruction is the size `getTransactionMessageSize` returns, the decision at the size limit is the same, and an instruction Kit cannot compile is refused or rejected.
- **The same plans.** For 450 seeded plan trees of nested sequences, unordered sets, atomic groups and packers, with and without an update hook, with message creation that does and does not return a promise, and with instruction limits from 1 to 64, the transaction plan is deeply equal to the one Kit's planner returns, and equal again when planned without a promise. A tree refused here must be refused by Kit. In the recorded run 417 trees gave identical plans holding 613 transactions, 312 of them planned without a promise as well, both sides refused 32, and one met the account limit described above.
- **The account limit.** Thirty instructions of five accounts each in a version 1 message: Kit's planner rejects the packer plan, this one returns transactions of 12, 12 and 6 instructions, and they are the transactions Kit plans when it is given the same instructions one at a time.
- **Each side reads the other.** The plan objects are deeply equal whichever side builds them. Each planner takes the other's plan. The two executors start and finish the transactions of a plan in the same order and return equal results, for a run that succeeds and for a failure at the first, a middle and the last transaction, and Kit's executor runs to the end the plan `remainingArtemisTransactionPlan` makes from Kit's own failure.
- **The error codes.** Of ten Kit codes a packer might throw, the seven that open the next transaction here are the seven `isMessagePackerErrorThatRequiresNewCandidate` accepts, and the other three are rethrown.

Two longer comparisons were run outside the gate. In 2,000 trees from another seed, 1,714 plans holding 9,837 transactions were identical, both sides refused 274, and the remaining 12 were the account limit in version 1 messages. In 6,000 rounds of growing messages, 128,568 accepted instructions gave the size a measure of the whole message gives, 275,929 were refused for the same limit, and 15,503 were rejected with the same message. In 4,756 further cases the running size refused an instruction for its bytes where measuring the whole message would have rejected it as invalid, which is the second difference listed above.

A seeded-fault check changed the planner, the executor and the running size in 156 places. The tests failed for 155 of them, 125 in the repository's own tests and 30 only against Kit. The one left cannot change a result: it tries to place a top-level group in the transactions already open, and at the top level none are. A first run missed 13 of 157. Assertions were added for eleven, and the code around one of the two that could not change a result was simplified away.

With `ARTEMIS_DEVNET_LIVE=1`, a devnet node (December 13, 2026) simulated every transaction of a plan: a memo and then 70 transfers in any order, each transaction starting from a compute unit limit, planned at up to 64 instructions into four version 0 transactions of 1,188, 1,188, 1,188 and 747 bytes and run two at a time by the executor. Signature checking was off for the simulations; nothing was signed or sent.

The lookup-table and compute-unit options have no counterpart in Kit's planner, so they are held to their own rules and not to a second implementation: every planned message is within the limits, compiles, and reads back to the instructions and accounts it was given. Generated trees are not application traffic.

### Plan benchmark against Kit

bench-plans.cjs gives both planners the same instruction plan and the same message factory, and asserts that the two transaction plans are deeply equal before any timing. Each figure is the median of nine samples in milliseconds per plan, Artemis / Kit 8.6.0, on an Intel Core i9-13900K (Windows 11), one run per Node version.

| Workload | Transactions | Node 26.15.0 | Node 22.16.0 |
| --- | ---: | ---: | ---: |
| 200 token transfers in order | 13 | 0.086 / 53.1 | 0.125 / 110 |
| 1,000 token transfers in any order | 63 | 1.12 / 15,858 | 1.17 / 22,063 |
| 1,000 token transfers in any order, version 1 messages | 17 | 2.14 / 1,346 | 2.90 / 1,748 |
| 200 accounts created and initialized, each pair in one transaction | 40 | 0.31 / 1,939 | 0.31 / 2,594 |
| 100,000 bytes written through a packer | 99 | 0.168 / 14.0 | 0.190 / 21.4 |
| 200 token transfers in order, with an update hook | 13 | 0.38 / 67.9 | 0.55 / 91.0 |

Every transfer goes to its own destination, as in an airdrop. Kit's planner took 84 to 179 times as long on the packer and hook rows, 600 to 880 times on the ordered and version 1 rows, and 6,200 to 18,800 times on the two unordered legacy and version 0 rows. The last group is where the designs differ most. An unordered instruction is offered to every transaction opened so far until one takes it, and Kit compiles a message for every offer: about 32,000 compiles for the 1,000 transfers, 16 to 22 seconds in which nothing else runs. Here a transaction that already holds its 16 instructions answers from a counter, and one with room answers from the accounts of the instruction offered. With an update hook this planner measures whole messages too, and the remaining difference on that row is the cost of one measurement, as in the transaction benchmark above.

`planArtemisTransactions` and the planner that returns a promise took the same time within the spread of the samples, so the table gives the promise-returning one. Kit's slowest rows are one plan per sample. Other programs were running on the machine. An earlier run was faster on both sides, 0.81 ms against 12.2 s for the unordered transfers on Node 26, with ratios in similar ranges. One machine, no Hermes, browser or device measurement; [raw samples](bench-kit-results.json).

## Estimating resource limits

The `/resources` entry point works with the RPC object returned by `createArtemisRpc` or Kit's `createSolanaRpc`. It is also available from `@selenus/artemis-kit-adapter/resources`.

```ts
import { createArtemisResourceEstimator, reserveArtemisResourceLimits } from '@selenus/artemis-core/resources';
import { createArtemisTransactionMessageSender } from '@selenus/artemis-core/confirmation';

const estimate = createArtemisResourceEstimator({ rpc, computeMarginBps: 1000 });
const createTransactionMessage = () =>
    reserveArtemisResourceLimits({ version: 0 as const, feePayer: payer, instructions: [] });

const sender = createArtemisTransactionMessageSender({
    rpc, tracker, signTransactionMessage: signArtemisKitTransactionMessage,
    prepareTransactionMessage: estimate.prepare
});
```

Pass `createTransactionMessage` to the [planner](#transaction-plans) and `sender` to the executor as `executeTransactionMessage`. Reserving zero limits before packing leaves exactly enough space to fill them before signing. Never sign the placeholders. The sender calls `estimate.prepare` after setting the lifetime. It skips the RPC when all required limits are already set.

For a measurement alone, use `await estimate(message, { commitment: 'confirmed', minContextSlot, abortSignal })`. This always simulates and returns `computeUnitLimit` and, when reported, `loadedAccountsDataSizeLimit`. Calling both functions on the same unbudgeted message costs two simulations.

- The probe is unsigned with signature verification disabled. The node replaces the recent blockhash unless the transaction uses a durable nonce. Neither function signs or submits the transaction.
- On legacy and V0 messages, preparation fills the compute limit. V1 also needs a loaded account size. Missing limits and zeroes are placeholders. As in Kit 8.6.0, 1,400,000 compute units also counts as provisional, while an explicit 64 MiB loaded size stays in place. Priority fees and other explicit limits are preserved.
- Both margins default to zero and apply only to limits filled by `prepare`. The example adds 10% to measured compute, rounded up. `loadedAccountsMarginBytes` adds a fixed number of bytes on V1. The result is capped at 1,400,000 units and 64 MiB. State and execution costs can change between simulation and landing.
- A failed simulation throws `ArtemisResourceError` with `reason` set to `simulation`. Inspect `slot`, `cause` and `simulation?.logs` even when the node omits the counters. Missing compute usage or a missing V1 loaded size also fails. The estimator rejects duplicate or malformed compute limit instructions and oversized probes before calling the node.

With the default Artemis RPC, identical probes started in the same tick share an exchange. In the [resource tests](resources.contract.cjs), 256 callers receive their own results from one request, even when another caller cancels. A later call, a different message or a different minimum slot starts a new exchange.

The [upstream comparison](upstream.contract.mjs) checks 432 messages against Kit 8.6.0, including the exact simulation bytes and options, reservations and prepared messages. An unsigned V0 transfer on devnet measured 300 compute units and 228 loaded bytes. A second simulation accepted the filled limit. The V1 comparison uses scripted responses.

### Estimation time on Node

Each cell gives Artemis / Kit 8.6.0 in microseconds per call. `bench-resources.cjs` checks the request and the result before timing nine alternating rounds. Both sides receive an immediate fixed response. The measurements cover local work around the simulation and exclude network and validator time.

| Work | Node 22.16.0 | Node 26.15.0 |
| --- | ---: | ---: |
| Estimate a legacy transfer | 7.40 / 120.96 | 2.46 / 65.55 |
| Estimate and fill a legacy transfer | 3.79 / 96.98 | 2.39 / 65.44 |
| Estimate 12 transfers, V0 | 11.23 / 340.08 | 5.95 / 232.82 |
| Estimate and fill 12 transfers, V0 | 11.03 / 337.83 | 5.98 / 231.75 |
| Estimate 12 transfers, V1 | 10.65 / 321.76 | 5.51 / 213.57 |
| Estimate and fill 12 transfers, V1 | 10.99 / 316.34 | 5.66 / 207.30 |

One desktop run per Node version. The first Node 22 row varied enough that the estimate alone took longer than estimating and filling. See the [raw samples](bench-kit-results.json) and [the separate Seeker run](#resource-estimates-on-hermes).

## Sending and confirming

The /confirmation entry point sends a signed transaction and follows it to a verdict. It covers Kit's `sendAndConfirmTransactionFactory`, its durable nonce twin, `sendTransactionWithoutConfirmingFactory`, `airdropFactory` and the waits of `@solana/transaction-confirmation`, without Kit and over HTTP alone. A WebSocket is optional. It also supplies the function a [plan executor](#transaction-plans) runs for each transaction.

| Kit 8.6.0 | Artemis |
| --- | --- |
| `sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions })` | `createArtemisConfirmationTracker(rpc).sendAndConfirm` |
| `sendAndConfirmDurableNonceTransactionFactory` | the same call: the transaction's lifetime decides |
| `sendTransactionWithoutConfirmingFactory` | `tracker.send` |
| `waitForRecentTransactionConfirmation`, `waitForDurableNonceTransactionConfirmation`, `waitForRecentTransactionConfirmationUntilTimeout` | `tracker.confirm`, and `tracker.watch` for the ending as a value |
| `airdropFactory` | `tracker.airdrop` |
| none | `tracker.sendAndWatch`, `tracker.stats` |
| none | `createArtemisTransactionMessageSender` |

```ts
import { createArtemisRpc } from '@selenus/artemis-core/rpc-api';
import { createArtemisConfirmationTracker, ArtemisConfirmationError } from '@selenus/artemis-core/confirmation';
import { signArtemisKitTransactionMessage } from '@selenus/artemis-core/signers';

const rpc = createArtemisRpc('https://api.devnet.solana.com');
const tracker = createArtemisConfirmationTracker(rpc);                  // one for the application

const { value: lifetimeConstraint } = await rpc.getLatestBlockhash().send();
const transaction = await signArtemisKitTransactionMessage({ version: 0, feePayer: payer, lifetimeConstraint, instructions });

try {
    const { signature, slot } = await tracker.sendAndConfirm(transaction);   // `confirmed` unless another commitment is named
} catch (error) {
    if (!(error instanceof ArtemisConfirmationError)) throw error;      // the node refused the transaction, or the call was aborted
    if (error.reason === 'failed') console.log(token.findError(error)); // landed with an error: error.err is the node's
    if (error.reason === 'expired') { /* it cannot land: sign it again on a new blockhash */ }
}

// The ending as a value, for a transaction or a signature sent by anything.
const outcome = await tracker.watch(signature, { lastValidBlockHeight });
// 'confirmed' | 'failed' | 'expired' | 'nonce-invalid' | 'timeout' | 'unreachable'
```

The tracker takes the RPC object `createArtemisRpc` returns, or Kit's `createSolanaRpc`, and a transaction signed by either side.

`createArtemisTransactionMessageSender` returns the function a plan executor runs for each transaction, as in the [plan example](#transaction-plans) above. Given the application's tracker, every transaction of every plan shares its requests:

```ts
import { createArtemisTransactionMessageSender } from '@selenus/artemis-core/confirmation';

const execute = createArtemisTransactionPlanExecutor({
    maxConcurrency: 8,
    executeTransactionMessage: createArtemisTransactionMessageSender({ rpc, tracker, signTransactionMessage: signArtemisKitTransactionMessage })
});
const result = await execute(plan);   // the context of each transaction carries signature, slot and confirmationStatus
```

The sender gives a planned message a lifetime when it has none, from one `getLatestBlockhash` shared by every message that asks within `blockhashMaxAgeMs` (five seconds unless set), runs `prepareTransactionMessage` if one is given, signs, writes the signature to the plan context before anything is sent, and follows the transaction through the tracker. For a wallet that sends what it signs, give `signAndSendTransactionMessage` in place of `signTransactionMessage` and return the signature as Base58 text or as its 64 bytes.

### What the tracker does that Kit's does not

- **It needs no WebSocket.** Kit's factories require `rpcSubscriptions` and open a signature subscription and a slot subscription for each transaction. The tracker asks over HTTP. Given `subscriptions` (an Artemis session or pool from /realtime, or Kit's `rpcSubscriptions`) it also listens, and a notification ends the wait early. A subscription that cannot be opened, or that stays silent, costs nothing but the time saved.
- **One request for everything pending.** All transactions being followed share one `getSignatureStatuses` request, up to 256 signatures in each, and one reading of the block height. A hundred transactions landing together cost Kit 200 HTTP requests and 200 subscriptions after the sends, and cost the tracker two HTTP requests.
- **It sends again.** Leaders drop transactions, and a node forwards one for a limited time. While the node does not know the signature and the lifetime is open, the same bytes go out every `resendIntervalMs` (two seconds unless set) with `maxRetries: 0` and no preflight. Kit sends once.
- **`expired` means it cannot land.** The tracker reports it only when the block height read at `confirmed` is past the last valid height, and a status reply from a slot at or after that reading does not know the signature. Kit rejects with `BLOCK_HEIGHT_EXCEEDED` as soon as the height passes, without a last look, so a transaction that landed while its notification was lost is reported as expired.
- **A connection error is not a verdict.** A failed status or height request is retried with a growing pause. Kit rejects the confirmation with the error of any request or subscription, while the transaction is still in flight. Here a wait ends as `unreachable` only after the node has given no answer for `unreachableAfterMs` (a minute unless set).
- **A send without an answer is followed.** When the first send gets no reply (a timeout, a dropped connection, a 5xx, 408 or 429), the node may hold the transaction all the same. `sendAndConfirm` goes on to resend and ask. A refusal from the node, such as a failed preflight, is thrown as it is and nothing is followed.
- **A failure is reported at the commitment asked for.** Kit rejects on an error seen at `processed` whatever commitment it was asked to wait for. A block at `processed` can be dropped, and the transaction can succeed in the block that replaces it.
- **The block height is read when it can matter.** The first reading is made two seconds after a transaction is added, and the next no sooner than the blocks left would take at 320 ms each, thirty seconds at most. Kit holds a slot subscription open for every transaction.

### Differences from Kit

- Endings other than success are `ArtemisConfirmationError` with a `reason`: `failed`, `expired`, `nonce-invalid`, `timeout`, `unreachable`, `closed` and `invalid`, and the fields of the matching outcome. Kit's error codes are not thrown. `err` is the node's error as it was read, so a program client's `findError` and Kit's `getSolanaErrorFromTransactionError` both read it.
- A missing nonce account and a nonce that changed are both `nonce-invalid`, with `actualNonce` null for the first. Kit has a code for each.
- `slot` is the slot the transaction was processed in when a status request ended the wait, and the slot the notification was issued for when a subscription did. The second is later.
- The lifetime is read at `confirmed` whatever commitment is waited for. Kit reads it at the commitment asked for, so its expiry for a `finalized` wait comes about 32 slots later.
- A wait for a signature with no lifetime given ends as `timeout` after Kit's limits, 30 seconds for `processed` and 60 otherwise, unless `timeoutMs` is set. With a lifetime there is no time limit unless one is set.
- Without a subscription a confirmation is seen at the next status request, so it is reported later than a WebSocket reports it: 400 ms between requests for the first four seconds, 800 ms to twelve, then two seconds. The [timings](#confirmation-timings) below show the difference. With a subscription the requests are two seconds apart and act as the fallback.
- The wallet path trusts the lifetime of the message it was given. A wallet that replaces the blockhash makes that wrong, so set `timeoutMs` for one.
- Use [the resource estimator](#estimating-resource-limits) as `prepareTransactionMessage` to fill limits. Your application chooses the priority fee.

### Evidence

confirmation.contract.cjs runs without Kit, on a clock the tests move and a scripted cluster with a 400 ms slot. It checks the request counts and times of a confirmation, the batches, the pace of status requests, a failure at each commitment, expiry and the height readings that lead to it, a status node that lags the height node, a transaction seen and then dropped, resending, sends that get no answer and sends that are refused, a node that stops answering, time limits, durable nonces, both subscription shapes, cancellation and closing, each refused input, the faucet, a 40-transfer plan through the sender on one blockhash and two status requests, and the wallet path.

Against the installed Kit 8.6.0 the contract script requires:

- **The same verdicts.** Each of six scripted cases runs three times: through Kit's factory, through the tracker over HTTP, and through the tracker with Kit's subscriptions. A transaction that lands is confirmed by all three, and each sends the bytes Kit encodes with the options Kit sends. One that lands with an error gives the error Kit reads, by `getSolanaErrorFromTransactionError`. One that never lands is reported past the same last valid height. A durable nonce transaction lands without its own advance being taken for an invalidation, a nonce spent by another transaction gives the expected and actual nonce Kit reports, and a missing nonce account is reported by both.
- **Where they differ.** Five scripted faults: the first copy of a transaction is dropped; the signature notification never comes though the transaction lands; a subscription cannot be opened; one status request fails; a transaction fails in a block that is dropped and succeeds in its replacement. Kit reports expiry for the first two, rejects with the connection error for the next two, and reports the failure from the dropped block. The tracker confirms all five, with and without subscriptions.
- **The requests.** For 1, 25 and 100 transactions sent together and landing at once, Kit makes one status request, one height request and two subscriptions for each. The tracker makes two status requests in all and no other request.

A seeded-fault check changed the tracker and the sender in 182 places. The tests failed for 181 of them, all in the repository's own tests. The one left cannot change a result: it removes the guard against ending a wait twice, and settling a promise a second time does nothing. A first run of 185 missed 18. Assertions were added for thirteen, and the code around four that could not change a result was simplified away.

With `ARTEMIS_DEVNET_LIVE=1`, a devnet node (December 13, 2026) was asked about signatures it already held. The tracker confirmed a recent transaction at the slot `getSignaturesForAddress` gave for it, read a failed one's error, and reported a transaction signed with a key made for the test and never sent, whose last valid height had just passed, as expired with one status request and one height request, in 75 to 245 ms over the runs made that day and the next. A second one with its lifetime ahead was still being waited for three seconds later. Nothing was sent.

With `ARTEMIS_LOCAL_VALIDATOR` set to the HTTP address of a `solana-test-validator` (Agave 4.4.2 here), the last case sends real transactions with keys made in the test: an airdrop; 240 transfers planned into 15 transactions and run through the sender, confirmed in 423 to 855 ms over four runs with one or two status requests and one blockhash request; an overdraft that fails on chain and is read as `resultWithNegativeLamports`, and the same transfer refused by preflight with nothing followed; a transfer confirmed by Kit's factory and one by the tracker on the same node; a nonce account created and spent, with a second transaction signed on the spent nonce reported `nonce-invalid`; and a transaction never sent, reported expired after 61 or 62 seconds, one block past its last valid height each time, with 46 status requests and 7 height requests. The gate does not start a validator, so this case is skipped there.

### Confirmation timings

Thirty transfers were sent one at a time to the local validator through each of three paths, in rotating order and after a random pause of up to 400 ms so that no path kept the same place in a slot. Milliseconds from the send to the confirmation, at `confirmed`:

| Path | Median | Range | Requests after the send |
| --- | ---: | ---: | --- |
| Kit 8.6.0, WebSocket | 247 | 51 to 451 | one status, one height, two subscriptions |
| Tracker, HTTP only | 407 | 402 to 809 | one or two status |
| Tracker with a subscription | 226 | 50 to 441 | one subscription |

Over HTTP alone the tracker reports a confirmation at its next status request, a median 160 ms after Kit's WebSocket did here. With a subscription it reported as soon as Kit. A validator on the same machine has no network delay and no load, so on a cluster every figure is larger, and the difference between polling and listening stays within one polling interval. One machine, one run, a local validator; not a measurement of any cluster.

## Kit's error codes without the errors package

Kit reports a failure as a `SolanaError`: a number, and a context that goes with the number. They come from `@solana/errors`, which holds 340 codes and a message for each, and depends on `chalk` and `commander` for the command that decodes a production build's message. The /errors entry point has the same 340 codes under the same numbers, turns what a node reports into the same code and context, and makes errors that Kit's `isSolanaError` reads. It has no dependency and no table of messages: a message is made from the code's name and the context.

```js
import { ARTEMIS_SOLANA_ERROR_CODES as CODES, isArtemisSolanaError, toArtemisSolanaError } from "@selenus/artemis-core/errors";

try {
    await rpc.sendTransaction(wire, { encoding: "base64" }).send();
} catch (thrown) {
    const error = toArtemisSolanaError(thrown);   // an ArtemisRpcError as the coded error
    if (isArtemisSolanaError(error, CODES.JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE)) {
        console.log(error.context.logs);          // the simulation's logs
        console.log(error.cause.message);         // Instruction error: custom (code: 6001 (0x1771), index: 1) [#4615026]
    }
}
```

| Kit 8.6.0 | Artemis | Result |
| --- | --- | --- |
| The `SOLANA_ERROR__*` constants | `ARTEMIS_SOLANA_ERROR_CODES` | One frozen object of the 340 names without the prefix, each typed as its number. `artemisSolanaErrorName(code)` goes the other way |
| `SolanaError` | `ArtemisSolanaError` | `name` is "SolanaError" and `context.__code` is the code, so each library's check reads the other's errors. The context is frozen and a `cause` is kept apart from it. It is not an instance of Kit's class |
| `isSolanaError` | `isArtemisSolanaError` | Decides by shape, so it also reads an error from another realm, and it never throws |
| `getSolanaErrorFromTransactionError` | `artemisErrorFromTransactionError` | The same code and context for every name the node has, and `TRANSACTION_ERROR__UNKNOWN` with the name for one it has not |
| `getSolanaErrorFromInstructionError` | `artemisErrorFromInstructionError` | The same code and context, with the instruction's index and a custom program error's number |
| `getSolanaErrorFromJsonRpcError` | `artemisErrorFromJsonRpcError` | The same code and context for every code Kit lists, the transaction's failure as the cause of a failed preflight, and an answer for every input: it never throws |
| `unwrapSimulationError` | `unwrapArtemisSimulationError` | The transaction's failure inside a failed preflight; anything else as it was |
| none | `toArtemisSolanaError` | The coded error for an `ArtemisRpcError` from /rpc-api, and for an `ArtemisConfirmationError` from /confirmation whose transaction failed, expired or found its nonce changed |
| `npx @solana/errors decode` | `decodeArtemisSolanaErrorMessage`, `decodeArtemisSolanaErrorContext`, `encodeArtemisSolanaErrorContext` | A production build of Kit writes `Solana error #7050008; Decode this error by running ...`. The first reads that text wherever it appears, in a log line or a crash report, into the code, its name and its context; the other two read and write the context alone, in Kit's bytes |

The table of codes is 29 rows in the source, one for each run of consecutive numbers, and the node's names for instruction and transaction failures are derived from the code names, so there is no second list to keep in step. A test holds a digest of all 340 names and numbers, and the pinned script compares the table with Kit's exports in both directions, so a code Kit adds fails a test here until it is added.

Messages are one line and the same in every build:

```text
Transaction error: blockhash not found [#7050008]
Transaction error: insufficient funds for rent (accountIndex: 2) [#7050031]
Instruction error: custom (code: 6001 (0x1771), index: 1) [#4615026]
JSON RPC: server error block not available: Block not available for slot 5 [#-32004]
Solana error: rate limited [#-32429]
```

A context value is clipped at 96 characters and the detail at 480, a list at eight items, and a getter in a context is not called to write a message.

### Differences from Kit's errors

The pinned script puts 3,438 transaction and instruction failures and 410 JSON-RPC errors to both libraries. They agree on the code and the context of all but the cases below, each of which the script asserts.

| Case | Kit 8.6.0 | Artemis |
| --- | --- | --- |
| A JSON-RPC code Kit has no entry for, as a provider's rate limit (-32429, -32099, 429) | In a development build, `TypeError: Cannot read properties of undefined (reading 'length')`, thrown while the message is written; a caller of `rpc.getSlot().send()` gets that in place of the node's answer. In a production build the error is made and the node's words are dropped | An error whose code is the node's number, with its words as `__serverMessage` |
| A failed preflight that arrives with no `data` | `TypeError` from inside the conversion | The preflight code with an empty context and no cause |
| `InsufficientFundsForRent` or `ProgramExecutionTemporarilyRestricted` with no detail, as a bare name or with `null` | `TypeError` reading `account_index` (4 of the 360 transaction cases) | The code, without `accountIndex` |
| `isSolanaError(value, code)` for an error named SolanaError that has no context | `TypeError` | `false` |
| A context holding half of a surrogate pair, in a production build | `URIError` from the constructor, in place of the error | The half is written as U+FFFD |
| The message | A sentence from a table in a development build; a number and a command in a production build | One line from the code's name and the context, in every build |

Over HTTP against a local server, with each library's own transport, the errors are the same down to which numbers in the data are bigints: `numSlotsBehind: 42n`, `unitsConsumed: 5000n`, `loadedAccountsDataSize: 99`.

What this does not do: the messages are not Kit's sentences, so code that matches on message text has to match on the code instead. `instanceof SolanaError` is false for an error made here, which is why both checks go by shape. The context is typed for the codes this package makes itself (the node's failures, the preflight, expiry and nonce errors); for the rest it is an open record. And the other entry points of this package still throw their own error classes, which `toArtemisSolanaError` converts for RPC and confirmation only.

### Evidence

`errors.contract.cjs` needs nothing from Node and runs on any engine: the table and its digest, the error's shape, recognition across realms and of Kit-shaped objects, messages with long, nested and hostile values, every instruction and transaction name, JSON-RPC errors with and without data, malformed input of every type, conversion of real `ArtemisRpcError` and `ArtemisConfirmationError` objects, and the production encoding and its reading. The pinned script makes the comparisons above against Kit 8.6.0, passes errors between the two libraries' checks, including Kit's `isProgramError`, and runs Kit's own command-line decoder on a context written here. `consumer.ts` requires the 340 codes to be the numbers Kit's constants have, as types. A seeded-fault check outside the repository changed the source in 432 places, one operator, constant or statement at a time, and the tests failed for all of them.

On Hermes on the Seeker its 11 tests pass (December 16, 2026), and the benchmark below was run there against both builds of Kit: [Errors and clients on Hermes](#errors-and-clients-on-hermes).

### Errors benchmark against Kit

`bench-errors.cjs` requires the same code, context keys and cause from both libraries before timing nine alternating rounds. Microseconds per call, Artemis / Kit 8.6.0, on an Intel Core i9-13900K. The development columns are Kit as Node runs it unless `NODE_ENV` is `production`, with a sentence written for each error; the production columns are Kit with its sentences left out. Artemis is the same code in both:

| Work | Node 26.15.0, development | Node 26.15.0, production | Node 22.16.0, development | Node 22.16.0, production |
| --- | ---: | ---: | ---: | ---: |
| A failed transaction: an instruction's custom error | 2.73 / 3.88 | 2.66 / 4.92 | 14.4 / 16.0 | 13.8 / 19.6 |
| A failed transaction: insufficient funds for rent | 2.93 / 4.47 | 2.44 / 4.33 | 18.7 / 17.0 | 14.2 / 17.4 |
| A JSON-RPC error: the node is behind | 2.55 / 3.89 | 2.51 / 3.36 | 15.3 / 14.7 | 12.5 / 12.5 |
| A JSON-RPC error: a failed preflight with 20 log lines | 6.26 / 9.75 | 7.04 / 14.8 | 35.2 / 39.8 | 27.0 / 36.3 |
| Recognise an error among eight codes | 0.147 / 0.118 | 0.204 / 0.187 | 0.098 / 0.118 | 0.148 / 0.134 |

On Node most of the cost of making an error, on either side, is the engine: making the `Error`, and capturing its stack trace a second time to leave the library's own frames out. The samples of one row spread by a third or more around these medians. On Node 26.15.0 Artemis is ahead in every conversion against both builds of Kit. On Node 22.16.0 the conversions are not told apart by this run: Kit's median is the lower in two cells and equal in one. Recognising an error by its code is level, with Kit's median the lower in three cells of four. An error is not a hot path, and none of these is a reason to choose a library. The difference that matters on a desktop is in size and in what is installed: the source of /errors is 34 KB (10 KB gzipped) against 133 KB (25 KB gzipped) for the Node build of `@solana/errors` 8.6.0, neither minified, and it brings no `chalk` and no `commander`. One run per Node version. These figures are from after the messages were rewritten for Hermes, where the difference is larger: [Errors and clients on Hermes](#errors-and-clients-on-hermes). [Raw samples](bench-kit-results.json).

## Clients grown from plugins

Kit's `@solana/plugin-core` makes a client by `createClient().use(plugin)`, and `@solana/plugin-interfaces` names what a generated program client may ask of one: `getMinimumBalance` and `fetchAccounts` among them. The /client entry point has both. A plugin is a function from one client's value to the next, which is Kit's plugin exactly, so Kit's plugins run in this client and these in Kit's.

```ts
import { createArtemisClient, createArtemisRpcInterfaces, extendArtemisClient, withArtemisCleanup } from '@selenus/artemis-core/client';

const client = createArtemisClient({ rpc })
    .use(value => extendArtemisClient(value, createArtemisRpcInterfaces(value.rpc)))
    .use(value => {
        const socket = openSocket();
        return withArtemisCleanup(extendArtemisClient(value, { socket }), () => socket.close());
    });

const rent = await client.getMinimumBalance(165);      // asks the node
const more = await client.getMinimumBalance(82);       // asks the node, and now knows the price of a byte
const rest = await client.getMinimumBalance(3762);     // worked out, no request
client[Symbol.dispose]();
```

| Kit 8.6.0 | Artemis | Result |
| --- | --- | --- |
| `createClient` | `createArtemisClient` | A frozen object with `use`. After a plugin that returns a promise, `use` goes on taking plugins and the result is awaited for the client |
| `extendClient` | `extendArtemisClient` | A frozen object with the client's properties and the additions over them. Getters stay getters and symbol keys are kept |
| `withCleanup` | `withArtemisCleanup`, `disposeArtemisClient` | Cleanups run newest first and each runs once, through `using`, `Symbol.dispose` or the function. Every one runs even when one throws |
| none | `buildArtemisClient(plugins, value?)` | A list of plugins applied in order. When one fails, what the earlier ones opened is closed before the failure is passed on |
| `createClientWithGetMinimumBalanceFromRpc` | `createArtemisMinimumBalance` | The same answers from far fewer requests, below |
| `createClientWithFetchAccountsFromRpc` | `createArtemisAccountFetching` | The same accounts in the order asked, and more than 100 addresses in several requests |
| `createClientWithInterfacesFromRpc` | `createArtemisRpcInterfaces` | Both, to spread into a client. The result is assignable to Kit's `ClientWithGetMinimumBalance & ClientWithFetchAccounts` without a cast |

### The price of an account, learned

A node prices an account at the price of one byte times its bytes and 128 more. Two answers for different sizes therefore fix the price, and when they agree with that rule every later size is worked out without a request. Kit asks the node every time. For twelve sizes the pinned script counts 12 requests from Kit's client and 2 from this one, and for four prices of bytes alone, without the header, 4 and 0.

The rule is tested against each answer and not assumed. Two answers that do not fit it, from a node with a different header or a price that is not a line, mean every size is asked for, as with Kit. A learned price is asked for again after `maxAgeMs`, five minutes unless given, and an answer that was in flight across that moment is given to its caller and not learned from. `maxAgeMs: 0` makes every call a request, one for one with Kit. With `ARTEMIS_DEVNET_LIVE=1`, a devnet node (December 16, 2026) priced eight sizes from two requests, the largest 10 MB, and then each size was asked of the node itself: all eight agreed.

### Differences from Kit's client

| Case | Kit 8.6.0 | Artemis |
| --- | --- | --- |
| Two clients grown from one base, each with a cleanup, and one of them disposed | Kit keeps one list for all three, so the other client's cleanup runs too | Cleanups are a chain from each client back to its base: its own run, the base's run, the sibling's is left alone |
| A plugin fails after two others opened something | No client is returned, so nothing can be disposed and both stay open | The same with a chain of `use`. With `buildArtemisClient` both are closed, newest first, for plugins of either library |
| `fetchAccounts` with 250 addresses | One `getMultipleAccounts` request, which the node refuses | Three requests, read at one slot or later, one list back |
| `getMinimumBalance` for twelve sizes | 12 requests | 2 |
| A cleanup on an engine with no `Symbol.dispose`, as Hermes 250829098.0.17 | The method is filed under the text key `undefined` and listed among the client's keys, until the application installs the symbol | Filed under `Symbol.for('Symbol.dispose')`; `disposeArtemisClient` runs it with or without the symbol |

A client that mixes cleanups registered through both libraries disposes them newest first and each once, whichever library's client holds them.

### Evidence

`client.contract.cjs` needs nothing from Node: growth by plugins, what extending keeps and replaces, clients that are awaited, the order of cleanups for chains, siblings and copies, cleanups that throw, disposal written by someone else, the list form with plugins that fail, at once and after a wait, and the pricing with counted requests through odd answers, expiry to the millisecond and requests in flight across it. The pinned script runs the same three plugins through all four pairings of client and helper, asserts each difference in the table, and compares `fetchAccounts` field for field. `consumer.ts` assigns the interfaces to Kit's types. A seeded-fault check outside the repository changed the source in 261 places; the tests failed for 213 and did not finish for one. The 47 that passed were read: the wording of errors; argument checks whose changed form still throws a `TypeError`; the fallback for a host with no `SuppressedError`, which gives the same error either way; starting values that are overwritten before they are read; fast paths whose slow path gives the same object, among them the record of which clients can be copied by a spread, where each change that passed made a copy slower and none made one differ; and guards the code behind them makes again. The first pass of that check is why a node whose first two answers disagree is now distrusted for five minutes and not for as long as the client lives.

Making a client from five plugins, each with a cleanup, and disposing it took 6.67 µs against 15.6 µs for Kit on Node 26.15.0 and 11.5 µs against 33.8 µs on Node 22.16.0 in the same benchmark, and pricing twelve sizes from a new client, with a node that answers on the next turn of the event loop, 3.41 µs against 9.13 µs and 4.60 µs against 14.1 µs. A client is made once, so the first is not a figure to choose a library by. On Hermes on the Seeker its 11 tests pass (December 16, 2026); the figures there are under [Errors and clients on Hermes](#errors-and-clients-on-hermes).

## Sysvars

The runtime keeps its state in sysvar accounts: the clock, the rent, the epoch schedule, stake history and the rest. Kit's `@solana/sysvars` reads them into records. It has an address for each of the ten sysvars, an encoder, a decoder and a codec for nine of them, a fetcher for each of those nine, and `fetchEncodedSysvarAccount` and `fetchJsonParsedSysvarAccount`. `@solana/kit` depends on the package and does not re-export it. The /sysvars entry point gives the same records from the same bytes, and the same codes and contexts when the bytes are wrong. Then it goes further: it answers what an application asks of these accounts without decoding them, works out on the device what a node used to be asked, and fetches several sysvars at one slot.

```ts
import { artemisEpochSchedule, artemisRentExemptMinimum, fetchArtemisStakeActivations, fetchArtemisSysvars } from '@selenus/artemis-core/sysvars';

// The clock, the rent and stake history of one slot, from one request; stake history is read where it lies.
const { slot, clock, rent, stakeHistory } = await fetchArtemisSysvars(rpc, ['clock', 'rent', 'stakeHistory'], { inPlace: true });
const reserve = artemisRentExemptMinimum(rent, 165);      // what getMinimumBalanceForRentExemption answers, without asking
const lastEpoch = stakeHistory.find(clock.epoch - 1n);     // the cluster's stake in that epoch, from a few reads of the bytes

// Epoch arithmetic from the node's schedule.
const schedule = artemisEpochSchedule(await rpc.getEpochSchedule().send());
const [epoch, slotIndex] = schedule.getEpochAndSlotIndex(slot);

// What getStakeActivation answered before Agave 2.0 removed it, for any number of stake accounts, all from one slot.
const { activations } = await fetchArtemisStakeActivations(rpc, stakeAccounts);
```

| Kit 8.6.0 | Artemis | Result |
| --- | --- | --- |
| `SYSVAR_CLOCK_ADDRESS` and the nine other addresses | `ARTEMIS_SYSVAR_ADDRESSES` | The same ten in one frozen object, each typed as Kit's `Address` of its text |
| `getSysvarClockCodec`, `getSysvarClockDecoder`, `getSysvarClockEncoder` and the 24 others | `artemisSysvarCodec(name)` | Kit's `encode`, `decode`, `read`, `write` and size in one object for each sysvar: Kit's records, field for field and key for key, and Kit's bytes |
| `fetchSysvarClock` and the eight other fetchers | `fetchArtemisSysvar(rpc, name, config)` | The same request and record. A missing account is Kit's `ACCOUNT_NOT_FOUND` and one that does not decode Kit's `FAILED_TO_DECODE_ACCOUNT`, with the decoder's error kept as its cause |
| `fetchEncodedSysvarAccount`, `fetchJsonParsedSysvarAccount` | `fetchArtemisAccount` and `fetchArtemisParsedAccount` from /accounts, with an address from `ARTEMIS_SYSVAR_ADDRESSES` | The same records |
| A fetch for each sysvar, each answered at its own slot | `fetchArtemisSysvars(rpc, names, config)` | Any of the nine from one `getMultipleAccounts` request, with the slot they all describe. A list written out is typed as those records; a list known only when the code runs, as records that may be absent |
| Decode the account, then search the records | `readArtemisSlotHistory`, `readArtemisSlotHashes`, `readArtemisStakeHistory`, or `inPlace: true` when fetching | Readers over the account's bytes: whether a slot had a block, a slot's hash, an epoch's stake, with the runtime's answers for the lists a cluster keeps, nothing decoded and nothing copied |
| None; a node's `getEpochInfo` | `artemisEpochSchedule(schedule)` | A slot's epoch and its index in the epoch, an epoch's first slot, last slot and length, and the epoch whose leader schedule a slot fixes, as solana-epoch-schedule 3.4.0 works them out, warmup included |
| None; a node's `getMinimumBalanceForRentExemption` | `artemisRentExemptMinimum(rent, space)` | The node's answer, from the rent sysvar, without a request |
| None; a node's `getStakeActivation`, removed in Agave 2.0 | `artemisStakeActivation(stake, options)`, `fetchArtemisStakeActivations(rpc, addresses, config)` | A stake's effective, activating and deactivating lamports, and the method's `state`, `active` and `inactive`, by the runtime's own rule |

### Read in place

Decoded, slot history is 16,384 bigints, slot hashes are 512 hashes written as text and stake history is 512 records of four bigints. An application usually asks one thing of them: whether a slot had a block, what a slot's hash was, how much stake was active in an epoch. With Kit the answer is to decode the account and search the records. The readers answer from the account's bytes. Slot history gives the four answers of the runtime's `SlotHistory::check` (`future`, `tooOld`, `found`, `notFound`); slot hashes are found by halving the list, which the runtime keeps newest first; and an epoch of stake history is looked for first at its distance from the newest epoch, which is where the runtime keeps it, and the list is halved only when the entry there is for another epoch. A running cluster leaves no gap in stake history. On a history with one, the runtime's `StakeHistory::get` answers from the distance alone, so it can give another epoch's entry, or none, where the reader gives the epoch asked for; `artemisStakeActivation` reads it as the runtime does. Slots and epochs are compared as numbers while they fit in 53 bits and as bigints past that. A reader copies nothing: it reads the given bytes when it is asked, so they must stay as they are while it is in use.

### Epochs, rent and stake without a request

`artemisEpochSchedule` takes the node's `getEpochSchedule` answer, Kit's record of the sysvar or plain numbers, and works in u64 arithmetic that stops at 2^64 - 1 as the crate's does. Give it the node's answer: devnet's schedule sysvar still holds the 8,192-slot epochs of its genesis, while the cluster runs epochs of 432,000 slots. With the node's schedule, the clock's slot gave the clock's epoch, and `getEpochInfo` agreed (devnet, December 18, 2026).

`artemisRentExemptMinimum(rent, space)` is what the bank works out from the rent sysvar. Since SIMD-0194 the sysvar holds a price per byte with a threshold of 1, and since Agave 4.1 the node's parsed form names only `lamportsPerByte`; it reads that form, Kit's record and the account's bytes. On devnet it gave the node's own answer for every size asked, from 0 to 10,485,760 bytes: 754,475 lamports for 165 bytes and 27,001,161,600 for the largest.

`artemisStakeActivation` is `stake_activating_and_deactivating_v2` from solana-stake-interface 5.1.1, the rule the public clusters run since SIMD-0391. It is integer arithmetic: each epoch the cluster may move as much stake as 25% of its effective stake in the epoch before, or 9% once the reduce_stake_warmup_cooldown feature is active. A stake moves its share of that, in proportion to its part of the cluster's activating or deactivating stake and never more than all of it, with the crate's saturation, truncation and minimum of one lamport. It takes a stake account's bytes or a decoded delegation, and stake history as bytes, as Kit's record or as a reader. `fetchArtemisStakeActivations` reads what the runtime reads (the stake accounts, stake history, the clock, the rent and the feature account) in one request, so all of it is of one slot. Past 96 accounts the later requests carry the clock and are pinned to the first one's slot or later; if an epoch begins between them, everything is read again, and a request that fails ends the read with no request sent after it. Without a schedule in its configuration it asks `getEpochSchedule` once for each RPC object. Reads that begin together share that request, which carries no caller's signal: an abort ends only that caller's wait, and an answer that fails is asked for again by the next read. It answers what `getStakeActivation` answered, `state`, `active` and `inactive`, with the three figures behind them. The reserve it holds back from `inactive` is the rent-exempt minimum the stake program now uses, not the fixed figure an account's `Meta` still records.

Kit 8.6.0 and `@solana-program/stake` have nothing for this. Anza's replacement for web3.js 1.x, `@anza-xyz/solana-rpc-get-stake-activation` 1.0.1, works in floating point and rounds where the runtime truncates, with a fixed 9% rate; its 2.0.0 build targets `@solana/*` 2.0.0-rc.0. On devnet on December 18, 2026, the stake accounts delegated to four validators, 21 in all, were found with `getProgramAccounts`, and for each validator their effective stake from `fetchArtemisStakeActivations` added up to the `activatedStake` that `getVoteAccounts` reported, to the lamport. Earlier that day a validator with 17 accounts, 12 active and 5 inactive, and another with 8, one of them activating, agreed in the same way.

### Differences from Kit's sysvars

| Case | Kit 8.6.0 | Artemis |
| --- | --- | --- |
| A blockhash of the wrong length given to an encoder, as text or once read as bytes | The address codes, 2800001 and 2800000, with `actualLength` | Kit's blockhash codes, 4 and 5, with the same `actualLength` |
| A sysvar account that does not decode | `FAILED_TO_DECODE_ACCOUNT` without a cause | The same code and context, with the decoder's error as the cause |
| `write` given a value it refuses | The fields before that value are already in the buffer | The buffer as it was: every field is checked before any is written |
| `write` into a buffer too short for the record, with a value refused further on | `RangeError` "offset is out of bounds" at the first field that does not fit | That value's refusal, as a buffer of the right size gets it: its code, or an error such as a `TypeError` for an entry that is not a record or a `RangeError` for a slot or an epoch that is not whole; the shortage is reported once every value has passed |
| A blockhash given to an encoder that is not text | Its `length` is read, and outside 32 to 44 it is the length code | A `TypeError`, whatever its length |
| A list given to an encoder or `getSizeFromValue` that is not an array, or a sparse array | `getSizeFromValue` sizes any iterable. `encode` and `write` write `length` as the count, then the entries `forEach` gives: a set or a generator is a `TypeError` with nothing written, and text or an array-like is a `TypeError` once `write` has put the count in the buffer. A sparse array keeps its count, and the entries after a hole move into it: `encode` ends with zeros, and `write` returns an offset short of the size | A `TypeError`, with nothing written. A sparse array is sized as Kit sizes it, and `encode` and `write` refuse it |
| Fetched data that is not canonical base64 under the `base64` label: unpadded text, other tail bits, another label | Kit's Node build decodes `data[0]` with `Buffer` whatever the label says | `FAILED_TO_DECODE_ACCOUNT`; nodes send canonical base64 |
| Fetched data with a character outside the alphabet, or that is not a pair of text and label | `INVALID_STRING_FOR_BASE` for a character outside the alphabet. Otherwise Kit decodes `data[0]` and ignores the rest: a list of one text decodes; in Kit's Node build a bare string is read from its first character, as no bytes, so a record is `FAILED_TO_DECODE_ACCOUNT` without a cause and a list is empty; data whose first element is not text is a `TypeError` | `FAILED_TO_DECODE_ACCOUNT`, with the codec's error, or a `TypeError` for data that is not a pair, as the cause. A longer array with `base64` second is read as a pair |

Everything else the pinned script puts to both libraries gives the same value, or the same code and context. Of the 24 blockhashes its refusal test gives the encoders, eight texts in each of the three places a hash is written, it counts 18 that take the first row's path. The other six get the same answer from both: a text of a hash's length with a character outside the alphabet is a Base58 refusal on both sides, and a text one digit short that still holds 32 bytes is taken by both.

### Evidence

`sysvars.contract.cjs` needs nothing from Node and runs on Hermes as it is: the records against fixed bytes from live clusters, Kit's refusals for records and lists cut short and for fields out of range, the readers against a model of the runtime's slot history and against lists with gaps, lists out of order and values past 2^53, rent and stake answers against fixed cases computed by the crates' own code compiled from source (solana-rent 4.5.0, solana-stake-interface 5.1.1), epoch answers against fixed cases from a port of solana-epoch-schedule 3.4.0 that passed the crate's own test loop and the clusters' answers, the epoch arithmetic near 2^53 against a bigint model of the crate's u64 arithmetic over seven schedules, and the fetchers over a stand-in RPC with missing and foreign accounts, an epoch that begins between requests, more than 96 stake accounts, a request refused partway through, reads that share one schedule request, an abort while it is pending and a schedule that fails. The pinned script decodes generated bytes with both libraries, cuts every record but slot history at every length and slot history at 11 lengths, changes the slot history frame in eight ways, puts more than 40 inputs to the encoders and eight blockhash texts to each of the three that write a hash, runs both libraries' fetchers on one host, checks the readers against Kit's decoded lists, and reads delegations where `@solana-program/stake`'s client reads them. With `ARTEMIS_DEVNET_LIVE=1` it reads seven sysvars from devnet at one slot, compares the rent, the epoch schedule and the last restart slot, which do not change from slot to slot, with Kit's own reads of them, compares the rent minimum and the epoch arithmetic with the node's own answers, and adds up the stake as above. `consumer.ts` makes Kit's records and these assignable both ways, and `core-consumer.ts` checks the core's declarations without Kit. A seeded-fault check outside the repository changed the readers, and the byte order, signedness and offsets of the codecs, in 47 places, and the tests failed for 45. The other two cannot change a result: a comparison between a number and a bigint written another way, and a signed write of a value whose bytes are the same either way.

A review against Kit 8.6.0 and the crates then found faults in /sysvars, /accounts, /promises and /reactive. Most were in the new code, before it was committed. Four were in code already committed: in /accounts the frozen list, the refused answer without a `context` and the layout reads that went on after a failure, and in /reactive the declaration that refused Kit's stores:

- a node's list of slot hashes or stake history copied as an object; a list of fetched accounts frozen, where Kit's is not; an answer without a `context` refused;
- reads of many accounts, by layout, parsed or for their stake, that went on sending requests after one had failed;
- a schedule request shared only once it had answered, sent with one caller's signal, or kept after it failed, and a read of several sysvars that dropped the caller's signal;
- an abortable promise whose rejection, dropped by the caller, was no longer reported, and one whose outcome was replaced by the error of a signal that refused to take its listener off;
- a race kept by a contender that never settles;
- list encoders that sized and wrote what was not an array, and two steps of the epoch arithmetic near 2^53;
- declarations that refused Kit's stores under `--exactOptionalPropertyTypes`, typed a list of names by its union, had no overload for an `inPlace` known only as a boolean, and declared the list codec's `maxSize` as always `undefined`, where Kit's is an optional number.

Each fix was undone in turn, 16 changes to the code and 4 to the declarations, and each failed a test or the type check. Two of the declaration faults show only under `--exactOptionalPropertyTypes`, which `verify.sh` now adds to both type checks.

### Sysvars benchmark against Kit

Each cell gives Artemis / Kit 8.6.0 in microseconds per row. The last three rows give Artemis alone: Kit has nothing for them. A node answers the rent-exempt minimum, one size to a request, and the epoch of its own current slot; since Agave 2.0 no node answers a stake's activation. `bench-sysvars.cjs` requires both sides to answer every probe the same way before it times nine alternating rounds. Kit has no reader, so its rows for one question decode the account and search the record, as an application using Kit does.

| Work | Node 22.16.0 | Node 26.15.0 |
| --- | ---: | ---: |
| 64 clocks from their accounts | 6.35 / 159 | 3.30 / 116 |
| 64 rent records from their accounts | 4.71 / 92.3 | 2.90 / 59.7 |
| 64 epoch rewards records from their accounts | 29.4 / 689 | 29.8 / 439 |
| Recent blockhashes: the 150 entries | 44.5 / 1,204 | 53.2 / 790 |
| Slot hashes: the 512 entries | 147 / 4,168 | 187 / 2,664 |
| Stake history: the 512 entries | 16.9 / 1,156 | 11.3 / 687 |
| Slot history: the whole record | 148 / 7,581 | 85.5 / 4,829 |
| Slot history: whether one slot had a block | 0.126 / 7,729 | 0.101 / 4,797 |
| Slot history: whether each of 64 slots had a block | 1.27 / 7,575 | 1.09 / 4,703 |
| Slot hashes: one slot's hash | 0.417 / 4,050 | 0.495 / 2,691 |
| Slot hashes: the hashes of 64 slots | 17.0 / 4,133 | 22.4 / 2,802 |
| Stake history: one epoch's stake | 0.232 / 1,006 | 0.138 / 681 |
| 64 clocks to bytes | 20.9 / 92.4 | 16.1 / 75.2 |
| Stake history: the 512 entries to bytes | 41.7 / 710 | 29.4 / 485 |
| The rent-exempt minimum of 64 sizes | 1.40 | 1.48 |
| The epoch and slot index of 64 slots | 1.22 | 1.24 |
| The activation of 64 delegations against 512 epochs of history | 21.7 | 13.6 |

Medians of nine samples on one Intel Core i9-13900K, a single run on each Node version, December 18, 2026. A record is read through one `DataView`, with `getBigUint64` for each field, where Kit composes a decoder for each field and each list entry. A hash is written as Base58 through the fixed 32-byte conversion. A question to a reader is a few reads of the account's bytes: one bit of slot history, a halving search through 512 slots, or an epoch at its distance from the newest. [Raw samples](bench-kit-results.json).

## Promises and pipe

Kit's `@solana/promises` has `safeRace`, `getAbortablePromise` and `isAbortError`, and `@solana/functional` has `pipe`; `@solana/kit` re-exports both packages. /promises and /functional have the same four functions. Where they differ from Kit's is listed below the table.

| Kit 8.6.0 | Artemis | Result |
| --- | --- | --- |
| `safeRace` | `artemisSafeRace` | `Promise.race` without its leak: a promise that never settles, raced many times, keeps no reference to the races that are over. The same answers for the same contenders; what cannot be iterated is a rejection, as from Kit's `async` function |
| `getAbortablePromise` | `getArtemisAbortablePromise` | The same promise, rejected with the signal's reason when it aborts. The listener leaves the signal as soon as either settles: a thousand calls with one signal leave no listener on it, where Kit's leave a thousand. A signal without `reason`, as React Native's, rejects with an `AbortError` |
| `isAbortError` | `isArtemisAbortError` | The same answer |
| `pipe` | `artemisPipe` | The same values in the same order, each step called on its own as Kit calls it, and typed for up to ten steps as Kit types it |

### Differences from Kit's promises

| Case | Kit 8.6.0 | Artemis |
| --- | --- | --- |
| An abortable promise that settles before its signal aborts | The listener stays on the signal, after an abort as well: one for every call that used it, for as long as the signal is kept | The listener leaves the signal when the promise settles |
| A signal without `reason`, as React Native's `AbortController` makes | The promise rejects with `undefined` | It rejects with an `AbortError` |
| Turns of the microtask queue from the call until a race or an abortable promise with a signal settles | Six | Three, and four for an abortable promise whose signal has not aborted: the same winner and value, sooner. A correct program cannot tell the two apart |

As with Kit's, a promise the caller drops reports its rejection as unhandled, whether from a failure or an abort: taking the listener off is a step after the race, not a handler on the promise the caller gets. A signal that cannot take a listener off keeps it, as Kit's keeps every listener, and the caller gets the race's outcome. That covers a small stand-in with only `addEventListener`, and a signal whose `removeEventListener` throws.

### Evidence

`promises.contract.cjs` needs nothing from Node except the unhandled-rejection events that one test listens for, and that test is skipped on Hermes. Given a collector to call, as `verify.sh` gives Node and as the Hermes runner has, it also reads the heap after 20,000 races against a promise that never settles. It measures `Promise.race` the same way, so a heap that cannot show a leak fails the test. The figures are recorded by `bench-promises.cjs`, [on the desk](#promises-benchmark-against-kit) and [on the Seeker](#promises-on-hermes).

The pinned script runs both libraries' functions on the same inputs:

- 16 kinds of contenders for a race, among them a generator, values that are not promises and input that cannot be iterated;
- nine abortable cases, and the count of listeners on a signal after a thousand calls;
- six cases of a promise dropped or handled, with the rejections each leaves unhandled;
- the heap check, for Kit's race beside Artemis's;
- ten values for `isAbortError`, among them a signal's own reason, an error whose message is `AbortError`, a plain object named `AbortError` and a `DOMException` named `TimeoutError`;
- `pipe` with zero to twelve steps, with the receiver of each step and a step that throws.

`consumer.ts` assigns each function to Kit's type and Kit's to each.

### Promises benchmark against Kit

`bench-promises.cjs` reads the heap after a collection before and after each round of calls and times the calls between: nine rounds a row, with the order of the libraries alternating, each round on a contender or signal of its own, and every call answering its own value. A kept signal is one `AbortController` given to every call of the round, as an application keeps one for a screen or a session. Each cell gives Artemis / Kit 8.6.0, medians on one Intel Core i9-13900K, December 18, 2026, with Node's `AbortController`. [Raw samples](bench-kit-results.json).

| Each call | Node 22.16.0, µs | Bytes kept | Node 26.15.0, µs | Bytes kept |
| --- | ---: | ---: | ---: | ---: |
| A race against a promise that never settles | 1.03 / 1.18 | 0.7 / 0.7 | 0.347 / 0.615 | 0.9 / 1.0 |
| An abortable promise, a signal of its own for each call | 2.41 / 2.40 | 2.9 / 2.9 | 1.40 / 1.35 | 0.8 / 0.7 |
| An abortable promise, one signal kept for 2,000 calls | 2.61 / 9.52 | 4.7 / 823 | 1.27 / 4.84 | 8.6 / 829 |
| An abortable promise, one signal kept for 20,000 calls | 2.96 / 77.9 | 1.8 / 817 | 0.964 / 55.3 | 1.8 / 811 |

`Promise.race` took 0.495 µs a race on Node 22 and 0.144 µs on Node 26, and kept 312.7 and 256.8 bytes of each. Kit's abortable promise leaves on the signal its listener and the promise that listener can reject, about 0.8 KB a call. Node's `addEventListener` walks the listeners already on a signal before it adds one, so each of Kit's calls on a kept signal costs more than the one before: 9.52 µs a call over 2,000 calls and 77.9 µs over 20,000 on Node 22. Artemis's listener leaves when its promise settles, so with each call awaited before the next, as here, the signal holds one at most, and the cost stays where it was. With a signal of its own for each call the two are close on Node: 2.41 and 2.40 µs a call on Node 22, 1.40 and 1.35 µs on Node 26. Taking the listener off is not free there: it costs about what Artemis's faster race saves, and a little more on Node 26. On Node, a side that keeps nothing moved by up to 15 bytes a call from round to round, so a figure that small is not a difference. Kit's figures over 20,000 calls on a kept signal moved further: from 749 to 857 bytes a call on Node 22 and from 809 to 837 on Node 26.

## Measured on a phone: Hermes on a Solana Seeker

Everything above this section was measured on desktop Node. This section is the same test files and benchmarks on the engine a React Native application runs: Hermes, on a Solana Mobile Seeker (MediaTek MT6878, Android 16), first on December 14, 2026. The transaction, Base58, layout, RPC, landed-transaction, lookup table and program tables below are from December 16 and 17, 2026, after the [32-byte address conversion was written out for this engine](#the-sums-written-out-for-hermes). The key table and the address search are from the evening of December 17, after the key code was [written for an interpreter](#written-for-an-interpreter). The sysvars and promises tables are from December 18. Each says what it measured before. The harness is in [hermes/](hermes/README.md); `bash hermes/device.sh prepare`, `test` and `bench <name> --kit` reproduce it on any arm64 Android device.

Each file is prepared the way a React Native release build prepares it: one bundle resolved with the `react-native` condition, React Native 0.86.3's Babel preset with its Hermes profile, then `hermesc -O` to bytecode, run on the Hermes library that React Native 0.86.3 ships (250829098.0.17, bytecode version 98). Kit is its own React Native build, 8.6.0, with the `TextDecoder` polyfill a Kit application has to install there.

### Tests

34 test files run on the phone, 317 tests: 315 pass and two are skipped (December 18, 2026, in strict mode, with the sysvars, promises and accounts code described above). One loads a module a second time through Node's module cache; the other listens for the rejections Node reports as unhandled, which Hermes leaves to React Native's tracker. They include the Kit transaction fixtures, the planner, the confirmation tracker, the subscription session, the program clients and `keys-engine`, whose digest over keys, signatures, curve answers, derived addresses and signed transfers equals the one computed on Node. Four tests that cancel with a signal that has no reason, as React Native's has none, run there against the real `abort-controller` package, which is React Native's `AbortController`; the other cancellation tests use the harness's standard signal or a signal written for the test. Test files that need Node itself (its crypto as the reference, its `vm`, the packaging checks) stay on the desk.

The phone found three faults that no desktop run had, all fixed before these numbers were taken: `utf8` layout fields threw because Hermes has no `TextDecoder`; cancellation relied on `signal.reason` and `throwIfAborted`, which React Native's signal does not have; and the Fetch RPC host refused every response because React Native's `fetch` has no response stream. They are described under [strict UTF-8](#strict-utf-8) and [Fetch without response streams](#fetch-without-response-streams-react-native).

### Transactions

Kit transaction objects, both sides asserted to return the same result before timing. Median of 15 samples per side, garbage collected between samples.

| Message | Operation | Artemis | Kit 8.6.0 | Kit / Artemis |
| --- | --- | ---: | ---: | ---: |
| Legacy transfer, 215 bytes | compile | 22.1 µs | 1.93 ms | 87.2 |
| | measure | 3.33 µs | 1.94 ms | 584 |
| | encode | 1.34 µs | 7.03 µs | 5.2 |
| | decode | 5.99 µs | 631 µs | 105 |
| | decompile | 21.5 µs | 973 µs | 45.3 |
| V0 swap, three lookup tables, 640 bytes | compile | 112 µs | 9.18 ms | 81.8 |
| | measure | 23.2 µs | 9.17 ms | 395 |
| | encode | 1.44 µs | 6.99 µs | 4.8 |
| | decode | 6.56 µs | 3.03 ms | 462 |
| | decompile | 76.2 µs | 4.10 ms | 53.9 |
| | compress with lookup tables | 55.0 µs | 166 µs | 3.0 |
| V1 batch, twelve instructions, 2,854 bytes | compile | 303 µs | 24.8 ms | 82.1 |
| | measure | 48.2 µs | 24.9 ms | 517 |
| | encode | 2.66 µs | 9.35 µs | 3.5 |
| | decode | 22.1 µs | 1.22 ms | 55.3 |
| | decompile | 214 µs | 12.8 ms | 60.0 |

Before the address conversion was written out, compiling took 52.0 µs, 236 µs and 694 µs for the three messages on this phone, decoding 15.8, 16.0 and 59.8 µs, and decompiling 51.6, 202 and 605 µs. A compile decodes every address once and a decompile writes each one as text, and on this engine those conversions were most of the work. Kit's medians moved by less than two percent between the two runs. Kit compiles a message to learn its size, which is why its measure equals its compile; 25 ms for one twelve-instruction message is one and a half frames at 60 Hz.

### Base58

| Value | Direction | Artemis | Kit 8.6.0 | Kit / Artemis |
| --- | --- | ---: | ---: | ---: |
| Key, 32 bytes | bytes to text | 4.54 µs | 302 µs | 66.5 |
| | text to bytes | 4.39 µs | 292 µs | 66.5 |
| Signature, 64 bytes | bytes to text | 60.7 µs | 1.24 ms | 20.4 |
| | text to bytes | 26.9 µs | 1.01 ms | 37.6 |
| Legacy transaction, 1,232 bytes | bytes to text | 12.0 ms | 3.53 s | 295 |
| | text to bytes | 5.43 ms | 2.69 s | 495 |
| V1 transaction, 4,096 bytes | bytes to text | 127 ms | 124 s | 981 |
| | text to bytes | 58.0 ms | 95.2 s | 1,640 |

Kit's Base58 codec converts through one `BigInt`, and `BigInt` arithmetic on Hermes is slow enough that its cost grows much faster than the value: three and a half seconds to write a 1,232-byte transaction as Base58 text, and two minutes for a 4,096-byte one. Artemis converts through 16-bit limbs, and a value of exactly 32 bytes through the [address conversion](#the-sums-written-out-for-hermes), which is why a key takes a thirteenth of a signature's time in one direction and a sixth in the other; before that a key took 23.3 µs to write and 10.5 µs to read here. The two transaction rows are three samples per side, of one conversion each for Kit; the smaller rows are seven samples. The rows other than the key's are within one percent of the run of December 14.

### Account layouts

| Record | Operation | Artemis | Kit 8.6.0 | Kit / Artemis |
| --- | --- | ---: | ---: | ---: |
| Token account, 165 bytes | decode | 17.8 µs | 925 µs | 52.1 |
| | encode | 19.6 µs | 1.69 ms | 86.3 |
| | write into a caller's buffer | 19.2 µs | 1.69 ms | 88.0 |
| | read the amount only | 1.08 µs | 925 µs | 855 |
| Token account, raw 32-byte keys | decode | 7.88 µs | 27.9 µs | 3.5 |
| | encode | 7.75 µs | 11.8 µs | 1.52 |
| | write into a caller's buffer | 7.61 µs | 10.6 µs | 1.40 |
| Metadata, 271 bytes | decode | 42.8 µs | 1.26 ms | 29.4 |
| | encode | 64.2 µs | 2.27 ms | 35.4 |
| | write into a caller's buffer | 64.5 µs | 2.26 ms | 35.1 |

This table is a third run, taken on December 17, 2026. In the second, before the address conversion was written out, the token account with addresses took 46.7 µs to decode and 48.1 µs to encode, and the metadata record 81.4 µs and 102 µs; the rows with raw keys hold no Base58 and did not move. In the first, Kit was faster on two rows: encoding the record with raw keys took 13.6 µs against Kit's 11.9 µs, and writing it into a caller's buffer 13.9 µs against 10.7 µs. That record has no Base58 in it, so it is the layout engine alone, and the engine checked a value in one walk and wrote it in a second. Timing the pieces on the phone showed where the time went: reading eight property descriptors cost 2.05 µs, a quarter of a microsecond each, and the engine read every field's descriptor in both walks. A layout of one width is now [checked and written in a single walk](#one-walk-for-a-layout-of-one-width), which gave the second run's 7.95 µs and 7.74 µs for those two rows. Desktop Node never showed the loss; with its optimizing compiler, and with it switched off, the same rows favoured Artemis. Reading the amount with a hand-written offset through Kit's `getU64Decoder` took 0.89 µs, against 1.08 µs for `readField`, which also checks the window it reads from.

### Solana RPC API

A host answers prepared response text, so no network time is included.

| Call | Artemis | Kit 8.6.0 | Kit / Artemis | Kit's API on the Artemis transport |
| --- | ---: | ---: | ---: | ---: |
| `getBalance` | 38.7 µs | 76.1 µs | 1.97 | 64.7 µs |
| `getMultipleAccounts`, 100 token accounts in Base64 | 4.46 ms | 11.8 ms | 2.6 | 5.91 ms |
| `getTransaction`, a V0 swap with inner instructions | 1.50 ms | 4.83 ms | 3.2 | 2.40 ms |
| `getSignaturesForAddress`, 1,000 signatures | 28.8 ms | 605 ms | 21.0 | 36.7 ms |
| `getProgramAccounts`, 1,000 parsed token accounts | 73.7 ms | 2.51 s | 34.1 | 110 ms |
| 100 token accounts fetched and decoded into records | 9.98 ms | 77.8 ms | 7.8 | |
| 100 token balances, one `u64` each | 3.24 ms | 14.9 ms | 4.6 | |

The last column is Kit's own RPC object with only its transport replaced by the Artemis one: 2.51 s becomes 110 ms without changing an application's calls. The table is from December 17, 2026; reading a response does not convert an address, so the one row that changed by more than four percent is the one that decodes token accounts into records, from 12.0 ms. In the last row Artemis asks the node for the eight bytes of each amount, where Kit fetches whole accounts.

### Transaction plans

| Workload | Transactions | Artemis | Kit 8.6.0 | Kit / Artemis |
| --- | ---: | ---: | ---: | ---: |
| 200 token transfers in order | 13 | 0.93 ms | 1.80 s | 1,941 |
| 100,000 bytes written through a packer | 99 | 1.19 ms | 368 ms | 310 |
| 200 token transfers in order, with an update hook | 13 | 4.24 ms | 1.79 s | 422 |

Five samples per side, one plan per sample for Kit; the two plans were asserted equal first. The other three workloads of `bench-plans.cjs` were not measured: with all six, Kit's side did not finish within the 40 minutes allowed. Its planner takes about 16 seconds on the desktop for 1,000 unordered transfers.

### Keys and signatures, Artemis only

| Operation | December 14 | December 17, before | December 17, after |
| --- | ---: | ---: | ---: |
| Key pair from a 32-byte seed | 1.73 ms | 1.34 ms | 0.85 ms |
| Sign 200 bytes | 1.95 ms | 1.57 ms | 1.04 ms |
| Sign 1,200 bytes | 2.64 ms | 2.25 ms | 1.58 ms |
| Verify 200 bytes | 5.98 ms | 3.24 ms | 2.28 ms |
| Verify 200 bytes with a prepared verifier | | 1.79 ms | 1.28 ms |
| Verify 20 signatures of one key, from its address | | 43.7 ms | 31.1 ms |
| Find an associated token address | 0.82 ms | 0.27 ms | 0.23 ms |
| Compile and sign a transfer message | 1.99 ms | 1.56 ms | 1.04 ms |

There is no Kit column. Kit signs through WebCrypto, Hermes has none, and which polyfill an application installs (a native module or a JavaScript one) decides Kit's figure. These are pure JavaScript Ed25519 on an interpreter: usable for a wallet action, and slower than a native signer would be. The first column is the code of December 14. The second is the code of the morning of December 17, measured that evening: verification with tables and scalars of half the length, a curve test without a square root, thirteen limbs, and no chain of squarings in a signature, all of it made for Node. The third is the same day's code [written for an interpreter](#written-for-an-interpreter): a signature and a key pair take two thirds of the time they took that morning, and a verification seven tenths. The second and third columns are one phone, one evening, the battery at 26 to 27 °C, medians of 15 samples. [Raw samples](hermes/results/seeker-bench-keys.json), with the earlier runs in the same file. /webcrypto adds a key object and a promise to each of these calls and no arithmetic; its benchmark has not been run on the device.

### Resource estimates on Hermes

Both libraries received the same fixed response from an in-memory RPC. These medians measure local preparation, serialization and handling of the response. They exclude network and validator time. Each row has nine warmed samples with the order of the libraries alternating. [Raw samples](hermes/results/seeker-bench-resources.json)

| Work on the Seeker | Artemis (µs) | Kit 8.6.0 (µs) | Kit / Artemis |
| --- | ---: | ---: | ---: |
| Estimate a legacy transfer | 100.4 | 2,734.9 | 27.2 |
| Estimate and fill a legacy transfer | 102.3 | 2,711.7 | 26.5 |
| Estimate 12 transfers, V0 | 353.8 | 9,996.7 | 28.3 |
| Estimate and fill 12 transfers, V0 | 358.6 | 10,061.0 | 28.1 |
| Estimate 12 transfers, V1 | 336.3 | 8,843.1 | 26.3 |
| Estimate and fill 12 transfers, V1 | 340.7 | 8,855.0 | 26.0 |

### Reading landed transactions on Hermes

From a response object to walked instructions, both libraries producing the same instructions first. Nine warmed samples a row with the order of the libraries alternating, on December 16, 2026. [Raw samples](hermes/results/seeker-bench-introspection.json)

| Work on the Seeker | Artemis (µs) | Kit 8.6.0 (µs) | Kit / Artemis |
| --- | ---: | ---: | ---: |
| Legacy transfer from base64 | 82.0 | 2,219.7 | 27.1 |
| Legacy transfer from json | 28.9 | 85.3 | 2.9 |
| V0 swap with 12 invoked instructions from base64 | 496.3 | 14,627.4 | 29.5 |
| The same swap from json | 278.1 | 1,875.7 | 6.7 |
| V1 swap with 12 invoked instructions from base64 | 569.4 | 8,399.3 | 14.8 |
| Call tree of the V0 swap, Artemis only | 11.7 | | |

The rows on December 15, before the address conversion was written out, were 119.2, 65.9, 719.8, 487.3 and 788.4 µs. Reading from json converts nothing, but it checks every address the node names, and a check is a conversion: the legacy transfer from json is now 2.9 times faster than Kit where it was 1.3. Instruction data in a json answer is Base58 text of any length, and the general codec asks the address conversion only about text whose count of digits 32 bytes can have, and gets `null` and not a thrown error when it is something else; with a thrown refusal the swap from json took 322 µs.

### Lookup tables on Hermes

Nine warmed samples a row with the order of the libraries alternating, both producing the same result first, on December 16, 2026. [Raw samples](hermes/results/seeker-bench-lookup-tables.json)

| Work on the Seeker | Artemis (µs) | Kit 8.6.0 (µs) | Kit / Artemis |
| --- | ---: | ---: | ---: |
| Decode a table of 30 addresses from its bytes | 147.5 | 9,148.9 | 62.0 |
| Decode a table of 256 addresses from its bytes | 1,236.8 | 77,264.3 | 62.5 |
| Read 3 fetched tables of 256 addresses from a parsed answer | 12.0 | 17.0 | 1.42 |
| The same, reading every table's state | 13.3 | 17.0 | 1.28 |
| Read 30 fetched tables of 256 addresses from a parsed answer | 51.4 | 76.9 | 1.50 |
| The same, reading every table's state | 62.0 | 76.9 | 1.24 |

An earlier version took 28.8 and 114.8 microseconds for three and thirty tables and was slower than Kit, which returns the node's lists and reads nothing else. Timing single operations on this phone showed where the time went: testing a slot's text with a regular expression took about 0.8 µs and making a bigint from it 0.4 µs, against 0.2 µs to read it as a number, and a set of thirty addresses took 8.7 µs. A slot is now read as a number and checked by reading it back, no set is made, and a table's state is made when it is asked for. Reading three tables with every table's state was then level with Kit, which returns no state: 15.8 µs for three tables and 57.5 µs for thirty, against Kit's 17.1 and 77.0.

The fetch was an `async` function that took its configuration apart with a rest pattern. On this engine an awaited `async` function costs about 2.5 µs, more than the one step that follows the request, so the fetch is now a plain function that answers a promise: one request and one `then` for up to 100 tables, the same frozen request options whenever the caller gave none, and anything it refuses comes back through that promise. More than 100 tables still go through an `async` function. That is the table above: 12.0 µs for three tables and 51.4 µs for thirty. Decoding a table from its bytes writes every address as text, and took 439.6 µs and 3,610.7 µs before the address conversion was written out. These are differences of microseconds in a call that waits on a network request.

### Program clients on Hermes

`bench-programs.cjs` on the Seeker on December 17, 2026, fifteen samples a row. There is no Kit column: the harness does not bundle the generated `@solana-program` packages, so nothing here says how Kit's clients do on this engine. [Raw samples](hermes/results/seeker-bench-programs.json)

| Work on the Seeker | Artemis |
| --- | ---: |
| Build System `transferSol` | 5.57 µs |
| Build Token `transferChecked`, four accounts and two multisig signers | 8.79 µs |
| Build `createAssociatedTokenIdempotent`, deriving the token account address | 516 µs |
| Read a Token `transferChecked` back | 3.96 µs |
| Identify 27 Token instructions | 28.4 µs |
| Identify and read the same 27 | 162 µs |
| Decode a token account, 165 bytes | 13.3 µs |
| Compile the Token client from its definition, paid once per program | 1.10 ms |
| Decode a Token-2022 mint, 396 bytes with a metadata pointer and two metadata entries | 62.0 µs |
| Read that mint's metadata pointer alone | 20.7 µs |
| Size that mint for rent | 39.0 µs |
| Encode that mint | 82.1 µs |

Building the associated token instruction is nearly all the search for the address: SHA-256 and a check that the result is off the curve, for each bump tried, in JavaScript. A run of the same benchmark before the address conversion was written out gave 32.3 µs for the token account, 109 µs to decode the Token-2022 mint and 128 µs to encode it.

### Reactive stores on Hermes

The same benchmark on the Seeker on December 16, 2026, nine warmed samples a row. There is no Kit column: its side stopped at `Property 'EventTarget' doesn't exist`. [Raw samples](hermes/results/seeker-bench-reactive.json)

| Work on the Seeker, 1,000 values | Artemis (µs) |
| --- | ---: |
| Publish to one subscriber | 151 |
| Publish to eight subscribers | 502 |
| Route among ten subscriptions | 487 |
| A stream store with one listener | 485 |
| An account read once and watched, by slot | 1,218 |
| Read a publisher with `for await` | 17,389 |
| A hundred actions, one after another | 877 |

Reading with `for await` costs a promise per value, about 17 µs each on this engine; a store's listener is called directly.

### Amounts on Hermes

Nine warmed samples a row with the order of the libraries alternating, both producing the same result first, on December 15, 2026. Each row is 200 values. [Raw samples](hermes/results/seeker-bench-amounts.json)

| Work on the Seeker, 200 values | Artemis (µs) | Kit 8.6.0 (µs) | Kit / Artemis |
| --- | ---: | ---: | ---: |
| SOL from text | 298 | 3,129 | 10.5 |
| A six-decimal token amount from text | 298 | 672 | 2.26 |
| A binary fixed point from text, 32 fractional bits | 649 | 3,606 | 5.55 |
| SOL to text | 277 | 458 | 1.65 |
| Add two amounts | 172 | 300 | 1.74 |
| Compare two amounts | 98.0 | 153 | 1.56 |
| 99.5% of an amount, rounded down | 448 | 708 | 1.58 |
| The same in two steps on both sides | 593 | 707 | 1.19 |
| An amount in SOL multiplied by a price in SOL, rounded | 602 | 3,988 | 6.63 |
| The total of the 200 | 74.7 | 289 | 3.86 |
| A u64 amount to bytes | 174 | 333 | 1.91 |
| A u64 amount from bytes | 149 | 278 | 1.86 |

Reading SOL from text is where the engine matters most: Kit raises ten to a bigint power for every value, which Hermes does slowly, and Artemis makes one bigint from a double.

### ML-DSA-44 on Hermes

The same benchmark on the Seeker on December 16, 2026, nine warmed samples a row. The library beside Artemis is `@noble/post-quantum` 0.8.0 in the same bundle. Kit's row for the address did not run: it needs a WebCrypto digest, which Hermes does not have. [Raw samples](hermes/results/seeker-bench-typed-signers.json)

| Work on the Seeker | Artemis (ms) | noble (ms) | noble / Artemis |
| --- | ---: | ---: | ---: |
| Key pair from a 32-byte seed | 6.90 | 8.91 | 1.29 |
| Sign 256 bytes | 13.0 | 29.6 | 2.27 |
| Verify from the public key's bytes | 6.92 | 9.44 | 1.36 |
| Verify with the key prepared once | 1.32 | | |
| SHAKE256 of 1,312 bytes | 0.58 | 0.61 | 1.05 |
| Typed signer address from a public key | 2.37 | | |
| Sign a V2 transfer, ML-DSA-44 and Ed25519 | 15.6 | | |
| Verify it from its bytes | 13.5 | | |
| Verify it with a verifier that has seen the key | 7.24 | | |

On this engine most of the time is Keccak, where the two libraries are within a few percent of each other; a key pair and a first verification each expand the matrix through about eighty permutations. A key pair here keeps its matrix, so its signatures do not pay for it again, where the other library signs from the private key's bytes and expands the matrix for every signature; the rest of the difference is the work that is not Keccak. A prepared key removes the matrix from every verification after the first.

### Errors and clients on Hermes

`bench-errors.cjs` on the Seeker on December 16, 2026: nine warmed samples a row with the order of the libraries alternating, both giving the same code, context, client or prices first. Microseconds per call. Kit was run as both of its builds: the development build writes a sentence for each error, and the production build, which a release application runs, writes a number and the context encoded. Artemis is the same code beside both. Raw samples: [development](hermes/results/seeker-bench-errors.json), [production](hermes/results/seeker-bench-errors-production.json)

| Work on the Seeker | Artemis (µs) | Kit 8.6.0, development (µs) | Kit / Artemis | Artemis (µs) | Kit 8.6.0, production (µs) | Kit / Artemis |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A failed transaction: an instruction's custom error | 8.08 | 21.5 | 2.66 | 7.80 | 12.6 | 1.62 |
| A failed transaction: insufficient funds for rent | 6.68 | 38.4 | 5.74 | 6.49 | 10.6 | 1.64 |
| A JSON-RPC error: the node is behind | 6.99 | 34.0 | 4.86 | 6.94 | 11.1 | 1.60 |
| A JSON-RPC error: a failed preflight with 20 log lines | 21.7 | 45.2 | 2.09 | 21.6 | 57.7 | 2.67 |
| Recognise an error among eight codes | 2.01 | 2.39 | 1.19 | 2.02 | 2.40 | 1.19 |
| A client from five plugins, each with a cleanup, then disposed | 23.0 | 57.7 | 2.51 | 23.5 | 57.2 | 2.43 |
| Twelve account sizes priced from a new client | 44.3 | 87.8 | 1.98 | 43.5 | 89.2 | 2.05 |

The twelve sizes are 12 requests from Kit's client and 2 from this one. The node in the benchmark answers on the next turn of the loop, so the row measures the client and no network.

These rows are from a second version of the code. The first, measured the same day against Kit's development build, was ahead by less (16.1 µs against 21.3 µs for the custom error, 49.3 µs against 56.3 µs for the client, 75.8 µs against 84.0 µs for the prices) and behind on the failed preflight, 46.2 µs against 44.5 µs. Timing the pieces on the phone, with a script that was not kept, showed where the time went. A bare subclass of `Error` cost 0.8 µs and a coded error with no context 6.5 µs, and the difference was the message: Hermes runs an iterator for each `for...of` loop and each destructured array, reading one property's descriptor cost 0.3 µs, and working a code's sentence out of its name cost 2.5 µs for every error. Awaiting an async function that returned another's promise cost 3.9 µs, against 1.5 µs for a promise already resolved. Now a code's sentence is worked out once; a context the module built itself is used as it is and read by index; a client that holds ordinary values is copied by a spread, 0.3 µs for five keys against 2.8 µs property by property; and a price that is known comes back as one resolved promise. No answer changed, and the desktop figures above moved with these.

Hermes 250829098.0.17 has no `Symbol.dispose`. Kit's `withCleanup` takes its method's key from that symbol, so on this engine the method is filed under the text key `undefined`. The benchmark records that, as `kitCleanupKeysWithoutIt` in the raw samples, and then installs the symbol for both libraries, as an application that uses Kit's cleanups has to. Artemis files its method under `Symbol.for('Symbol.dispose')` where the engine has no symbol of its own.

The first attempt at this benchmark stopped at that missing symbol, and the device script reported a success: the harness's `process.exit` threw inside a promise and the status was lost. The harness now keeps it.

### Sysvars on Hermes

`bench-sysvars.cjs` on the Seeker on December 18, 2026, at 22 °C: nine warmed samples a row with the order of the libraries alternating, both giving the same answers first. Microseconds per row. [Raw samples](hermes/results/seeker-bench-sysvars.json)

| Work on the Seeker | Artemis (µs) | Kit 8.6.0 (µs) | Kit / Artemis |
| --- | ---: | ---: | ---: |
| 64 clocks from their accounts | 80.7 | 487 | 6.04 |
| 64 rent records from their accounts | 65.1 | 340 | 5.22 |
| 64 epoch rewards records from their accounts | 415 | 19,954 | 48.1 |
| Recent blockhashes: the 150 entries | 783 | 45,615 | 58.3 |
| Slot hashes: the 512 entries | 2,618 | 155,787 | 59.5 |
| Stake history: the 512 entries | 231 | 4,548 | 19.7 |
| Slot history: the whole record | 2,314 | 21,193 | 9.16 |
| Slot history: whether one slot had a block | 1.73 | 20,554 | 11,911 |
| Slot history: whether each of 64 slots had a block | 30.5 | 20,204 | 663 |
| Slot hashes: one slot's hash | 6.97 | 155,178 | 22,262 |
| Slot hashes: the hashes of 64 slots | 337 | 156,537 | 464 |
| Stake history: one epoch's stake | 2.18 | 4,600 | 2,108 |
| 64 clocks to bytes | 120 | 322 | 2.69 |
| Stake history: the 512 entries to bytes | 495 | 2,308 | 4.66 |
| The rent-exempt minimum of 64 sizes | 52.5 | | |
| The epoch and slot index of 64 slots | 37.9 | | |
| The activation of 64 delegations against 512 epochs of history | 412 | | |

The lists of hashes are where the engine matters most. Kit writes each hash as Base58 through bigint arithmetic, which Hermes runs slowly, about 0.3 ms a hash; Artemis uses the [32-byte conversion written out for this engine](#the-sums-written-out-for-hermes). An application that asks one thing of a large sysvar waits for Kit to decode the whole account: 21 ms for slot history and 155 ms for slot hashes. The readers answer in 1.7 µs and 7.0 µs.

### Promises on Hermes

`bench-promises.cjs` on the Seeker on December 18, 2026, at 22 °C, the same rounds as on the desk. The signal is the `abort-controller` package that React Native installs as `AbortController`, whose `addEventListener` also walks the listeners already on the signal. Microseconds and bytes kept per call. [Raw samples](hermes/results/seeker-bench-promises.json)

| Each call on the Seeker | Artemis (µs) | Kit 8.6.0 (µs) | Kit / Artemis | Bytes kept: Artemis / Kit |
| --- | ---: | ---: | ---: | ---: |
| A race against a promise that never settles | 6.25 | 10.1 | 1.62 | 0 / 0 |
| An abortable promise, a signal of its own for each call | 11.8 | 15.4 | 1.30 | 0 / 0 |
| An abortable promise, one signal kept for 2,000 calls | 10.0 | 34.7 | 3.47 | 0 / 584 |
| An abortable promise, one signal kept for 20,000 calls | 10.7 | 226 | 21.1 | 0 / 584 |

`Promise.race` took 5.24 µs a race there and kept 238.6 bytes of each. On a signal an application keeps, each of Kit's calls costs more than the one before: over 20,000 calls, 226 µs a call and 11.7 MB held for as long as the signal is kept. Artemis's calls stay near 10 µs and hold nothing.

### Limits of these numbers

One device, and one run behind each figure. The transaction, Base58 and layout benchmarks also ran on December 14, with the code before the changes described above. The battery reported 21 to 34 °C across the runs, on USB power. The process is a shell process running the Hermes library, not an application: no React Native bridge, no UI thread, and possibly different cores than a foreground app gets. The figures compare two libraries on the same engine, device and process. They do not predict an application's frame times, and they say nothing about signing through a wallet, the network, or iOS. The raw samples are in [hermes/results/](hermes/results/).

The runs before December 18, 2026 ran the benchmark file itself and Kit's modules in sloppy mode, where Node runs that file strict and Metro compiles Kit strict: the bundler wrote the file's `"use strict"` after the harness's first lines, where it is not a directive. Artemis's modules kept their own. The sysvars and promises benchmarks and the test count given under Tests ran with the directive first.

## Upstream-neutral Artemis Core package

Stage a separate private @selenus/artemis-core package with no runtime, optional or peer dependencies and no upstream SDK imports in its declarations:

```sh
node tools/artemis-kit-adapter/stage.cjs --core
npm pack --dry-run ./build/artemis-core
```

Both packages use identical implementations for the address, keys, legacy, transaction, signers, typed signers, V1, RPC, RPC API, accounts, programs, Codama, Solana programs, plans, confirmation, errors, client, JSON and realtime subpaths. The standalone RPC transport exposes a neutral createArtemisRpcTransport spelling and returns a structural generic interface matching the Kit transport shape, without importing its types. The existing adapter retains its optional Kit peer for signer types and backward-compatible RPC spelling. The core omits the Kit signer adapter for the native bridge. Its own keys and signers are the /keys and /signers entry points described above.

The verification script stages both packages, checks their source equality, CJS/ESM exports and declaration boundaries, installs core into an empty offline consumer and type-checks it separately. The upstream type fixture remains isolated from this consumer. No publication or reduction to Kit's installed graph is implied: replacing Kit's implementation and requalifying its public exports is a separate step.

### Declared dependency graph and adoption boundary

Kit 8.6.0 source commit [37301ae](https://github.com/anza-xyz/kit/tree/37301ae0f2e8073039f2ecda1dc5f4d5e87145ac) declares 27 direct dependencies in the umbrella package. The pinned manifest graph reaches 43 distinct @solana package names including Kit itself, four named external dependency boundaries (chalk, commander, undici-types, ws), and 229 declared dependency edges. This includes type-only dependencies declared in package.json; it is not a lockfile, installed tree, bundle or runtime import measurement. Optional and peer dependencies and recursive external packages are excluded.

| Upstream entry point | Direct declarations | Reachable @solana names, including entry point |
| --- | ---: | ---: |
| addresses | 5 | 7 |
| codecs | 6 | 8 |
| transaction-messages | 9 | 13 |
| transactions | 12 | 16 |
| rpc-spec-types | 1 | 2 |
| rpc-transport-http | 4 | 6 |
| rpc | 9 | 25 |
| rpc-subscriptions | 11 | 24 |
| signers | 10 | 19 |

A hypothetical root-only redirect of six direct entries (addresses, codecs, transactions, transaction-messages, rpc-spec-types, rpc) to one peer-free package would still leave 41 @solana names reachable. Five targeted packages survive via other consumers; only the codecs umbrella and options drop out. This is graph math, not an implemented or API-compatible Kit rewrite. The useful unit of upstream work is shared implementation and API mapping across the graph, not just replacing the umbrella import.

```sh
node tools/artemis-kit-adapter/dependency-audit.cjs
node tools/artemis-kit-adapter/dependency-audit.cjs --kit-root /path/to/kit-v8.6.0
```

The second command checks the snapshot against every reachable local source manifest. A future upstream branch must pass that graph audit, public API/behavior conformance and actual lockfile, tree-shaken bundle and workload comparisons before claiming eliminated installed dependencies. Artemis Core has no dependency or peer declarations, but it does not yet implement the full generic codec, crypto, realtime, RPC API, program and plugin surfaces covered by the upstream graph.

## Compiled binary layouts

The new /binary surface compiles a trusted ordered schema once into bounded readers and writers. It supports little-endian signed/unsigned 8–256-bit integers, f32 and f64, canonical compact-u16, strict bool/option tags, fixed and u32-prefixed bytes, UTF-8, fixed and count-prefixed arrays, and structs. 64-, 128- and 256-bit values use bigint. Floats are plain numbers and cannot be map or set keys. It exposes fixed widths where known, exact size measurement, caller-owned offset writes, cursor reads and exact-consumption decode. A single cursor enforces the selected read/write window, and one aggregate budget charges both array elements and struct fields before nested work. Schema depth/node limits and a 16 MiB hard byte cap bound malformed inputs even for zero-width children.

```ts
import { compileArtemisLayout } from '@selenus/artemis-core/binary';
const record = compileArtemisLayout({
    kind: 'struct',
    fields: [['owner', { kind: 'bytes', length: 32 }], ['amount', 'u64']]
});
const amount = record.readField(accountData, 'amount');
```

Projected reads visit only the selected statically positioned fixed-width field. They do not validate unrelated fields or account owner/discriminator; validate the full account when those invariants matter. Bytes are copied by default; explicit borrowBytes returns views into caller storage. Write inputs must remain stable and must not share the destination backing store. UTF-8 requires standard TextEncoder.encodeInto and fatal TextDecoder. No runtime imports, generated code, or external codec callbacks.

The first subset uses Borsh-shaped count and byte prefixes but does not claim complete Borsh or Kit API/error compatibility. Later sections cover unions, map/set ordering, sentinel arrays, dependent lengths, and the [program account and instruction forms](#program-account-and-instruction-forms): addresses, selectable length prefixes, remainder fields, fixed option slots, enums, tuples, constants and padding. Offset transforms and generic composition remain open. The pinned Kit 8.6.0 script compares u256, i256, f32 and f64 with Kit's codecs at every offset of a mixed record. Kit already has composable codecs and dependent decoding; Artemis's distinct design is a compiled bounded schema with direct field projection, not a claim of industry-first binary serialization.

Node 22.16.0 passed four local contract groups, including all 65,536 compact-u16 values, 20,000 independent DataView byte comparisons, integer boundaries, UTF-8, bounded nested structures, prototype names and ownership. The isolated TypeScript 5.8.3 fixture passed. Run node tools/artemis-kit-adapter/bench-binary.cjs for the warmed projected-read comparison. The broader Kit differential, full package installation and Codama generator integration remain gates.

### One walk for a layout of one width

A layout whose encoded width is the same for every value (a token account, a mint, most instruction data) is checked and written in a single walk. Each field is read once, checked, and written into zeroed bytes that nobody else holds. `encode` returns those bytes. `write`, for a layout up to 4,096 bytes wide, composes the record in a region the layout keeps, copies the finished record into the caller's buffer and clears the region. Either way a refused value leaves the caller's buffer as it was, and a destination that is too small is reported after the value has been checked. A write that begins while another is running on the same layout, which only a `Proxy` record can cause, is composed apart from it.

A layout whose width varies is sized in one walk and written in a second, and so is a wider fixed layout written into a caller's buffer, so that no large region is retained. In the second walk each field is read plainly: the first walk has already found it to be an own data property.

The two ways give the same bytes and refuse the same values with the same messages. binary-forms.contract.cjs generates 2,500 fixed-width layouts from scalars, addresses, fixed bytes and strings, enums, tuples, option slots, fixed arrays, unions, prefixes, constants and padding, and for each compares three valid values and three damaged ones with the same forms placed inside a layout whose width varies. That covers 16 kinds of refusal, and the item budget, which both ways spend alike. One thing can differ: which of two faults in the same value is reported, when one of them is found only by writing (a `tag: 'none'` option whose value encodes as zeros). The single walk reports whichever comes first in the record.

The change came from [the phone](#account-layouts). Seeding 91 faults into the changed lines left ten that no test notices, each of which changes only the speed, removes a guard that cannot be reached, or keeps a reference for longer.

### Structural codec adoption seam

The asArtemisCodec facade adapts a trusted compiled layout to the offset-based shape used by Kit codecs: encode, write, read, decode, and either fixedSize or getSizeFromValue/maxSize. Variable codecs omit fixedSize entirely, including when a schema has a fixed prefix. The facade decodes one value at an offset and allows following bytes, while the original layout.decode continues to require exact consumption. It intentionally retains Artemis's strict scalar, size, and tag validation and does not emulate Kit error codes or all permissive numeric/collection semantics.

Five local Node contract groups and the isolated TypeScript structural consumer passed. The upstream type fixture composes Artemis u64, UTF-8, enum, address and token Mint codecs with Kit's getStructCodec and getU8Codec, and the pinned runtime contract places generated layouts inside Kit struct codecs through the facade and compares the bytes with Kit's own. This is a consumer-facing structural seam, not a replacement of every Kit codec export.

### Recorded projected-read benchmark

The pinned binary implementation at commit edd0e52cd4f745f989f4897045c82f77f034147d was tested on Node 22.16.0 / AMD EPYC 9V74 (Linux x64). Two warmed runs used seven alternating-order rounds of 50,000 operations per case, checking equal selected u64 values before timing. First-run median:

| Operation on a synthetic 1,032-byte layout | µs |
| --- | ---: |
| Full decode and select field | 5.589 |
| Projected field read | 0.089 |
| Preconstructed DataView direct read | 0.016 |

Across both runs projected access was 62.6–67.5x faster than fully decoding this specific record to select one field. The full path copies 32 byte-array fields and validates all fields; projection intentionally skips unrelated fields, and is not an equivalent validation workload. Direct DataView is faster still. No Kit comparison, account-owner validation, live workload or general codec speedup is claimed. The [raw rounded samples and source hashes](bench-binary-results.json) are retained. Reproduce with node tools/artemis-kit-adapter/bench-binary.cjs.

For qualification without registry access, bash tools/artemis-kit-adapter/verify.sh --offline runs the local contracts, stages and installs both local tarballs offline, checks CJS/ESM imports and uses an existing local TypeScript compiler for the independent core declaration fixture. It fails if that compiler is unavailable. The full verify.sh remains the upstream package/type/runtime gate. The new offline entry point is checked in but the complete repository run is pending; the isolated binary tests and type fixture passed separately.

## Portable and native text codecs

The /text entry point provides bounded Base64, Base64url and hex conversions, with [Base58](#base58-of-any-bounded-length) and [strict UTF-8](#strict-utf-8) described below. It supports the structural offset codec interface and a bounded readRange operation. Input is validated before allocating or modifying destination bytes; the direct write path fills a caller-owned range without an intermediate decoded array. The auto backend uses standard typed-array methods when each operation exists; otherwise it uses the same host-independent arithmetic implementation. The portable backend always uses the fallback. No Node-specific runtime imports, external type declarations or dependency additions.

```ts
import { createArtemisTextCodec } from '@selenus/artemis-core/text';
const codec = createArtemisTextCodec('base64url', { maxBytes: 32 });
const raw = codec.encode(encoded);
const end = codec.write(encoded, destination, offset);
const printable = codec.readRange(destination, offset, end);
```

Base64 requires padding by default; Base64url omits it by default. Both reject invalid alphabet, whitespace, internal padding, nonzero unused tail bits and over-limit values. Padding policy is explicit. Hex accepts mixed case and emits lowercase; incomplete pairs are rejected unless oddHex is explicitly set to 'low-nibble', matching Kit 8.6.0's final odd-digit behavior. These strict defaults are intentionally not advertised as identical to Kit's permissive legacy or platform-specific invalid-input handling. The structural read consumes the remaining byte array; use readRange for a bounded window.

This targets [Kit issue #1150](https://github.com/anza-xyz/kit/issues/1150) without requiring a new JavaScript runtime. The [TC39 typed-array API](https://tc39.es/proposal-arraybuffer-base64/) is optional, and native decode is selected only after canonical input validation. In isolated JavaScript, 65,536 byte-pair comparisons and 10,000 deterministic randomized cases passed against independent bitstream/hex references; RFC 4648 vectors, padding/tail rejection, exact offset writes, no destination mutation on invalid inputs, chunk boundaries and output limits also passed. Real native typed-array method and upstream Kit conformance require supported-runtime tests; no competing-codec speedup claim is made.

A second Node 22.16.0 check used the exact committed text implementation blob bab392ba98d428740e55bd7248b1699beb7127a9 and compared 10,000 deterministic nonzero-offset byte views across all three formats against Node's byte conversion reference, including caller-owned destination writes. A simulated capability dispatch check verified validation precedes native delegation, that the native option fields are correct, and that portable/direct writes do not call the native allocation method. Both passed locally; actual native methods were absent on the local runtime and that test was skipped. The checked-in runtime fixture adds the explicit required-native gate; CI runs Node 22 and 26, with native methods mandatory in the latter job. The pinned Kit consumer and runtime fixture also exercise canonical hex/Base64 vectors and actual size-prefix composition, not equivalence on invalid inputs. Current CI qualification remains pending.

### Base58 of any bounded length

The same /text entry point accepts 'base58' for values the fixed 32-byte /address codec does not cover: 64-byte signatures and whole Base58 transactions.

```ts
const base58 = createArtemisTextCodec('base58', { maxBytes: 64 });
const signature = base58.decode(compiled.signatureBytes.subarray(0, 64));
const bytes = base58.encode(signature);
```

Conversion uses no bigint. Text to bytes folds six digits at a time into 16-bit limbs, and bytes to text divides the limbs by 58^6, so every intermediate stays an exact double. Radix conversion is quadratic, so the byte limit defaults to and cannot exceed 4096, one maximum V1 transaction. Every string over the alphabet is accepted and maps to exactly one byte array; anything else, including whitespace, is rejected before a caller's destination is touched. Unlike the other formats, a write converts into private storage first because the decoded size is only known after conversion.

The local contract compares 20,000 deterministic values, every length through 300 bytes and full 4096-byte extremes against a separate bigint reference. The pinned Kit 8.6.0 script compares both directions with Kit's getBase58Codec for every length through 96 bytes and at 128, 255, 256, 1232 and 4096 bytes, and composes the codec under Kit's size prefix. The earlier pinned-blob and native-method notes above predate this format and do not cover it.

One run of `ARTEMIS_BENCHMARK=1 bash tools/artemis-kit-adapter/verify.sh` per Node version (Intel Core i9-13900K, Windows 11, median of seven samples, microseconds per operation, Artemis / Kit 8.6.0):

| Value | Bytes to text, Node 22.16.0 | Text to bytes, Node 22.16.0 | Bytes to text, Node 26.15.0 | Text to bytes, Node 26.15.0 |
| --- | ---: | ---: | ---: | ---: |
| Key, 32 bytes | 0.27 / 6.94 | 0.21 / 8.55 | 0.33 / 4.51 | 0.21 / 5.59 |
| Signature, 64 bytes | 2.12 / 17.02 | 0.98 / 20.41 | 2.69 / 10.16 | 1.08 / 11.58 |
| Legacy transaction, 1232 bytes | 432 / 2784 | 249 / 2535 | 652 / 1255 | 253 / 1255 |
| V1 transaction, 4096 bytes | 4713 / 29479 | 2715 / 25436 | 6903 / 12285 | 2715 / 11540 |

A value of exactly 32 bytes, and text of a length 32 bytes can have, goes through the [address conversion](#fixed-width-solana-address-codec), which is why the key row is several times faster than a signature's in both directions: writing a key as text took 1.49 µs on Node 22 and 1.65 µs on Node 26 before that. Text the address conversion refuses is read by the general conversion, so the answers are the same either way.

The [raw samples](bench-kit-results.json) are retained. This run was taken on December 16, 2026 while a phone was running its own benchmarks over USB, and Kit's Node 26 times came out near half of an earlier run's, so compare the libraries within the run. This is a single machine and a single run per Node version, not a release claim. Kit's error codes for invalid input are not qualified here; the same benchmark on a phone is under [Base58](#base58).

### Strict UTF-8

`'utf8'` is the fourth format, and the one binary layouts use for every `utf8` field.

```ts
const utf8 = createArtemisTextCodec('utf8', { maxBytes: 200 });
const bytes = utf8.encode(memo);
const end = utf8.write(memo, destination, offset);
const text = utf8.readRange(destination, offset, end);
```

It is strict in both directions. A string with a lone surrogate is refused with a `RangeError` before any byte is written. Bytes that are not well-formed UTF-8 (a stray continuation byte, an overlong form, an encoded surrogate, a value above U+10FFFF, a cut-off sequence) are refused with a `TypeError`. A byte order mark and a NUL character are characters like any other. So `decode(encode(text))` is `text` or an error, and `encode(decode(bytes))` is `bytes` or an error.

Kit 8.6.0's `getUtf8Codec` is lenient, and this is a deliberate difference. Measured against the installed package: it encodes a lone surrogate as the three bytes of U+FFFD, decodes malformed bytes to U+FFFD, removes NUL characters when decoding (`"a\0b"` comes back as `"ab"`), and drops a leading byte order mark. Each of these returns text or bytes that differ from what was stored or signed, without an error. For well-formed text without NUL the two codecs agree byte for byte, and the pinned Kit script checks that along with each difference.

The result does not depend on the engine. The platform's `TextEncoder` and `TextDecoder` are used when they are present and behave: the decoder is asked once to keep a byte order mark and to refuse an encoded surrogate, and one that does neither is not used. Text of up to 64 bytes is written in place, which measured faster than a call into the platform on Node 22. Three engine facts made this necessary:

- Hermes has `TextEncoder` and no `TextDecoder`. Layouts with a `utf8` field threw there before this change.
- `fastestsmallesttextencoderdecoder`, the polyfill `@solana/codecs-strings` names as its peer for engines without a decoder, ignores `fatal`: malformed bytes become U+FFFD, and an encoded surrogate becomes a lone surrogate in the string.
- Node 26.15.0's `TextEncoder.encodeInto`, given a destination of exactly the encoded size, stops one character short when the last character is between U+0400 and U+07FF and the text is long enough (52 ASCII characters before it are enough). The previous layout writer treated that as an error and refused 26 of 70 valid sample strings on that version. The count the platform reports is now checked, and a short write is completed in place.

The local contract compares the codec with `encodeURIComponent` and `decodeURIComponent`, a second strict UTF-8 implementation present on every engine, over generated text of one to four byte characters, every malformed class above, chunk boundaries of the decoder's scratch space and both backends. A second contract loads the codec against platforms that lie: encoders that return the wrong length, a plain array, or stop short, and decoders that repair, strip or refuse everything. Of 112 single-token faults seeded into the codec, 101 fail a test and the other eleven change no result (a scratch buffer of half the size, for example).

## Dependent lengths and discriminated wire layouts

Compile a dependent array or byte field by adding countFrom to its bounded maxLength schema. The count must be a preceding direct unsigned scalar (u8, u16, u32 or shortU16) in the same struct. No duplicate prefix is emitted and no user resolver callback or per-record dependency context is needed. Forward, missing, signed, nested-scope and conflicting fixed-count references fail at compilation. Counts are validated against the field cap, actual value length, read window and aggregate item budget.

```ts
const packet = compileArtemisLayout({ kind: 'struct', fields: [
    ['count', 'shortU16'],
    ['values', { kind: 'array', item: 'u64', countFrom: 'count', maxLength: 256 }],
    ['length', 'u16'],
    ['data', { kind: 'bytes', countFrom: 'length', maxLength: 1024 }]
] });
```

The union schema uses explicit unique tags, one byte wide unless tag selects u16 or u32, and a discriminated {tag, value} record, with unknown tags rejected. Equal fixed-width payloads retain a static encoded width, so a subsequent field remains directly projectable. This supports Borsh-shaped enum payloads and dependent wire layouts without code generation or callbacks.

Isolated JavaScript qualification compared 10,000 dependent records and 10,000 tagged variants against independent DataView byte references; 10,000 existing fixed records matched the preceding implementation. Negative tests cover malformed counts, strict tags, truncated windows, explicit borrowing, inherited field names, exact offsets, zero-width item budget enforcement and invalid-write preflight. The checked-in regression suite and strict TypeScript consumer are part of offline qualification. The baseline comparison was against the previous source in the development run; the persisted fixture uses the current fixed-layout API. Full Codama v2 and Kit dependent-codec compatibility, native runtime and performance comparisons remain separate gates.

Ordinary structs select a separate dependency-free traversal at schema compilation. The count-linked path is used only where a dependent field is present. The dependent, tagged and baseline vectors passed again after this specialization. No new latency claim is made.

## Canonical collections and required sentinel arrays

Map and set layouts use a u32 element count unless prefix selects another width, bounded cardinality and a compiled semantic comparator for a restricted key subset: integer/boolean scalars, addresses, fixed or prefixed byte arrays and bounded UTF-8 strings. Numeric values sort numerically; byte keys sort lexicographically, addresses sort by their 32 bytes and not by their text, and valid strings compare Unicode scalar order (equivalent to UTF-8 byte order). This avoids treating little-endian integer encodings as a sortable key. Encode rejects duplicate content keys, decode rejects duplicates and nonascending keys; decoded byte keys remain owned even in borrowing mode. Compound keys, float ordering, insertion-order Kit maps and broader Borsh/Codama collection parity are not claimed.

The encoder prepares a sorted entry schedule once per value before writing. Nested map values consume their schedules in canonical traversal order, with no duplicate sorting during materialization. The shared aggregate item and byte budgets bound the work. As with other layouts, inputs must be ordinary stable values, not concurrently mutated storage or hostile getters/proxies.

The sentinelArray form uses an owned required marker, bounded item count and an item minimum encoded width at least as large as the marker. This avoids cross-item marker ambiguity and zero-width decode loops. A marker inside an item is allowed; an item starting with the marker is rejected. Decode checks only item boundaries and requires a full marker. The actual encoder checks collisions after writing each item into owned output; a caller-owned write uses one exact-size private staging region for the whole layout so a nested collision cannot partially modify the destination. Structural getSizeFromValue does not inspect encoded prefixes; encode/write are the semantic collision gates. Optional and omitted sentinel strategies, sentinel map/set forms and the full Kit invalid-input contract remain separate targets.

```ts
const amounts = compileArtemisLayout({kind:'map', key:'u16', value:'u64', maxLength:128});
const stops = compileArtemisLayout({kind:'sentinelArray', item:'u16', sentinel:Uint8Array.of(255,255), maxLength:128});
```

Isolated JavaScript qualification passed 10,000 independent numeric map vectors, 10,000 set vectors and 10,000 sentinel vectors, including nested sorting schedules, duplicate/order rejection, explicit key ownership, marker ownership, packet truncation, malformed prefixes, exact offsets and atomic collision failures. The checked-in Node contract also includes a UTF-8 string-key reference using Node's byte ordering. Full native, upstream and installed-package gates remain pending; no performance superiority claim is made.

Collection schedules and sentinel staging are activated by the visited value during preflight, rather than by all possible schema branches. An absent option or an unselected sentinel variant does not allocate a staging region. The instrumented constructor contract observed no staging allocation for a scalar or map variant, one exact-size staging allocation for a selected sentinel write, and one output allocation for owned sentinel encoding. This is allocation-event coverage, not heap or latency measurement.

The existing integer, compact-u16, fixed-layout, dependent and collection contracts passed again against the revised implementation in the isolated JavaScript runtime. Unicode reference checks in that environment used a test-only UTF-8 adapter, not the platform TextEncoder/TextDecoder. The expanded declaration fixture (hash 48eaa27b4e7a3e086ece1e64673b0ca8d6196e3f) passed strict local TypeScript 5.8.3 checking, including nested map/set/union types and expected negative cases. GitHub Actions is not required for this local evidence; full offline package and pinned upstream qualification remain outstanding.

## Program account and instruction forms

Account data and instruction data use shapes that count-prefixed records cannot describe: authorities kept in fixed slots, discriminators, reserved bytes, lengths written in something other than four bytes, and a last field that runs to the end of the data. The layout compiler describes these directly. Each form below is compared with the Kit 8.6.0 composition next to it in the pinned upstream contract.

| Form | Schema | On the wire | Kit 8.6.0 composition |
| --- | --- | --- | --- |
| Address | `'address'` | 32 bytes. The record holds canonical Base58 text | `getAddressCodec()` |
| Length prefix | `prefix` on bytes, utf8, array, map or set | u8, u16, u32 (default), u64 or shortU16 count | `addCodecSizePrefix(codec, prefix)`, `getArrayCodec(item, { size: prefix })` |
| Remainder | `remainder: true` on bytes, utf8 or array | No length. The field runs to the end of the window | `getBytesCodec()`, `getUtf8Codec()`, `getArrayCodec(item, { size: 'remainder' })` |
| Fixed text | `{ kind: 'utf8', length }` | Padded with NUL bytes to the length | `fixCodecSize(getUtf8Codec(), length)` |
| Option, tagged | `{ kind: 'option', item, tag }` | u8 (default), u16 or u32 tag, then the item when present | `getNullableCodec(item, { prefix })` |
| Option, fixed slot | `tag` and `fixed: true` | Tag, then a slot of the item's width, zero-filled when absent | `getNullableCodec(item, { prefix, noneValue: 'zeroes' })` |
| Option, zero means absent | `tag: 'none'` | A slot of the item's width. All zero bytes mean absent | `getNullableCodec(item, { prefix: null, noneValue: 'zeroes' })` |
| Option, trailing | `remainder: true` | The item when present, nothing otherwise | `getNullableCodec(item, { prefix: null })` |
| Union tag width | `tag` on a union | u8 (default), u16 or u32 tag | `getDiscriminatedUnionCodec(variants, { size })` |
| Enum | `{ kind: 'enum', variants: [names], tag }` | The position of the name | `getLiteralUnionCodec(names, { size })` |
| Tuple | `{ kind: 'tuple', items }` | The items in order | `getTupleCodec(items)` |
| Constant | `{ kind: 'constant', bytes }` | Those bytes. No entry in the record | `getConstantCodec(bytes)` |
| Padding | `{ kind: 'padding', length }` | Zero bytes. No entry in the record | `padRightCodec(getUnitCodec(), length)` |

The token program's 165-byte account is one schema. Every field has a static offset because an absent authority still occupies its slot:

```ts
import { compileArtemisLayout } from '@selenus/artemis-core/binary';

const authority = { kind: 'option', item: 'address', tag: 'u32', fixed: true } as const;
const tokenAccount = compileArtemisLayout({ kind: 'struct', fields: [
    ['mint', 'address'], ['owner', 'address'], ['amount', 'u64'],
    ['delegate', authority],
    ['state', { kind: 'enum', variants: ['uninitialized', 'initialized', 'frozen'] }],
    ['isNative', { kind: 'option', item: 'u64', tag: 'u32', fixed: true }],
    ['delegatedAmount', 'u64'], ['closeAuthority', authority]
] });

tokenAccount.fixedSize;                   // 165
tokenAccount.fieldOffsets.owner;          // { offset: 32, size: 32 }, the offset a memcmp filter needs
tokenAccount.readField(data, 'amount');   // the u64 at byte 64, without decoding anything else
tokenAccount.decode(data).delegate;       // Base58 text, or null
```

An account that starts with a discriminator can be recognized before anything is decoded. matchesConstants compares the constant fields of the root struct that have a static position and returns a boolean. It does not throw on a mismatch:

```ts
const vault = compileArtemisLayout({ kind: 'struct', fields: [
    ['discriminator', { kind: 'constant', bytes: VAULT_DISCRIMINATOR }],
    ['authority', 'address'], ['bump', 'u8'],
    ['reserved', { kind: 'padding', length: 7 }], ['total', 'u64']
] });
if (vault.matchesConstants(data)) total = vault.readField(data, 'total');
```

Where the behavior differs from Kit, it is stricter on purpose:

- An absent fixed slot is skipped without inspection, in both libraries. The token program clears the tag and leaves the previous key in place, so a reader that validated the slot would reject live accounts.
- With `tag: 'none'`, a value that encodes as all zero bytes would read back as absent. Artemis refuses to write it; Kit writes it. The check runs on a private copy, so a refused write leaves the caller's buffer untouched. The all-zero address (32 `1` digits) is such a value.
- Fixed text refuses a string that contains NUL, a string longer than the field, and bytes after the terminator. Kit truncates a long string on write and removes every NUL on read.
- A remainder field is accepted only where nothing can follow it: the root, the last field of a struct, the last item of a tuple, a union variant, or the item of a tagged or trailing option, in last position all the way up. Anywhere else the schema fails to compile. A remainder array needs items at least one byte wide, and a trailing option needs the same of its item, so an empty value cannot be mistaken for an absent one.
- Every variable-length field still declares maxLength, and a bound its prefix cannot express fails when the schema is compiled. A u64 count above the safe integer range is refused on read.
- An address is checked while the value is sized, before any byte is written: wrong length, a character outside the alphabet, a value above 32 bytes and non-canonical leading `1` digits are all refused.
- Union tags are the numbers the schema gives. Kit's discriminated union writes the position of the variant, so the two agree when variants are numbered from zero in order, which is what the comparison uses.

The comparison also found two places where Kit was more precise, and Artemis now matches it: a fixed array of length zero is zero bytes wide whatever its item, and a tagged option around a zero-width item is exactly its tag. Both keep static offsets for the fields that follow.

### Packed flags, option markers and offsets

```ts
import { compileArtemisLayout, asArtemisCodec, offsetArtemisCodec } from "@selenus/artemis-core/binary";

const record = compileArtemisLayout({ kind: "struct", fields: [
    ["flags", { kind: "bitArray", size: 2, backward: true }],
    ["code", { kind: "option", tag: "none", noneValue: Uint8Array.of(255, 255),
        item: { kind: "bigEndian", item: "u16" } }]
] } as const);
const tail = offsetArtemisCodec(asArtemisCodec(record), {
    preOffset: ({ wrapBytes }) => wrapBytes(-4),
    postOffset: ({ preOffset }) => preOffset
});
const buffer = new Uint8Array(12);
tail.write({ flags: [true, false, true], code: null }, buffer, 3);
const [value, next] = tail.read(buffer, 3); // 00 05 ff ff at the tail, next === 3
```

`size` counts bytes. The first flag occupies the high bit of byte zero by default, or the low bit of the last byte with `backward`. Short inputs fill with false. A read always yields eight booleans per byte and charges each against the item budget.

A custom `noneValue` is copied when the schema compiles. With a tag it follows the absent tag and may differ in width from a present value. Without a tag the prefix is reserved. The example refuses 65535 because it would decode as null. A non-final untagged field must always occupy at least the marker width to keep the following field out of the comparison.

Offset callbacks are pure and work within the supplied byte view. `preOffset` moves the operation and `postOffset` decides where the next field starts. A post-offset write stages that view so a rejected cursor leaves the destination unchanged. The codec's encoded size stays the same. Use `write` with an existing buffer when a rule needs extra space.

Use `tsEnum` for a TypeScript enum object. Numeric reverse properties do not count as variants. By default the wire stores declaration positions, including for sparse values. Set `useValuesAsDiscriminators: true` for numeric wire values. The tag can be `u8`, `u16` or `u32`. Decoding returns the enum value. The encoder also accepts names at runtime and resolves a name that is itself a value as the value.

```ts
enum State { Queued = 5, Final = 12 }
const status = compileArtemisLayout({
    kind: "option", representation: "kit",
    item: { kind: "tsEnum", members: State, useValuesAsDiscriminators: true }
});
status.encode({ __option: "Some", value: State.Final }); // 01 0c
status.decode(Uint8Array.of(0)); // { __option: "None" }
```

Plain options still use null. Choose `representation: "kit"` per field to keep the tagged objects, including a present value containing an absent inner option. Malformed tags and collisions with a reserved marker are refused.

The pinned tests check Kit's error guard and context for unknown enum values and tags, lexical discriminators, integer overflow and truncated integer input. These errors are RangeErrors with a SolanaError name and context. They do not require Kit. Other failures retain the layout's own errors.

Evidence. The local contract binary-forms.contract.cjs compiles 4,500 generated schemas over three seeds and checks 13,500 values against an encoder written in the test from plain arrays and BigInt arithmetic, with Base58 by long division: encoded bytes, measured size, decode, a write at an offset that must leave neighboring bytes alone, and rejection of truncated and over-long input. It also holds hand-built Mint (82 bytes) and token account (165 bytes) fixtures with stale bytes in absent slots, every prefix at its boundary lengths, and address keys ordered against a byte sort. The upstream contract builds 1,200 schema pairs and compares 3,600 values with Kit 8.6.0 for encoded bytes, size, decode, read at an offset and fixed size, then places each self-delimiting layout inside a Kit struct through asArtemisCodec and compares again. Both passed on Node 22.16.0 and Node 26.15.0; the type fixtures passed TypeScript 5.9.3 with their expected rejections.

With ARTEMIS_DEVNET_LIVE=1 the upstream contract also reads real accounts. It asks devnet for token accounts through getProgramAccounts filters whose offsets come from the layout's own fieldOffsets: wrapped SOL accounts that have both a delegate and a close authority, and frozen accounts of a second mint. It then decodes each account and both mints three ways and requires the layout, Kit's codec and the node's jsonParsed view to agree, with every projected field equal to the full decode. A wrong offset would return the wrong accounts, and the test checks that each one matches the filter that found it. This passed against the public devnet endpoint on December 13, 2026 on both Node versions; it depends on those accounts existing and on that endpoint answering getProgramAccounts.

### Layout benchmark against Kit

bench-layout.cjs compares compiled layouts with the equivalent Kit 8.6.0 codec compositions and asserts equal bytes and equal decoded values before any timing. Three fixtures: the token account above (165 bytes, three addresses present), the same record with raw 32-byte keys so that no Base58 runs on either side, and a 271-byte metadata record with a discriminator, two addresses, three length-prefixed strings and a list of two creators. Each cell is the median of 15 samples in µs per call, Artemis / Kit.

| Fixture | Operation | Node 26.15.0 | Node 22.16.0 |
| --- | --- | ---: | ---: |
| Token account | decode | 1.41 / 18.6 | 1.38 / 27.2 |
| Token account | encode | 0.993 / 37.6 | 1.13 / 56.5 |
| Token account | write into a caller's buffer | 0.780 / 37.4 | 0.845 / 57.1 |
| Token account, raw keys | decode | 0.510 / 3.56 | 0.549 / 4.87 |
| Token account, raw keys | encode | 0.512 / 1.82 | 0.567 / 2.35 |
| Token account, raw keys | write into a caller's buffer | 0.312 / 1.64 | 0.318 / 2.11 |
| Metadata | decode | 2.40 / 26.2 | 2.35 / 37.5 |
| Metadata | encode | 2.74 / 53.8 | 2.92 / 82.5 |
| Metadata | write into a caller's buffer | 2.39 / 52.3 | 2.59 / 78.8 |

Reading one field out of the token account:

| Read `amount` | Node 26.15.0 | Node 22.16.0 |
| --- | ---: | ---: |
| Artemis readField | 0.041 | 0.062 |
| Kit u64 decoder positioned by hand at byte 64 | 0.257 | 0.426 |
| Kit full decode, then select | 18.1 | 27.2 |

V8 heap bytes allocated per call on Node 26.15.0, Artemis / Kit: token account decode 2,341 / 31,416 and encode 1,943 / 95,298; raw keys decode 1,425 / 7,579 and encode 1,181 / 3,717; metadata decode 3,600 / 44,034 and encode 3,220 / 129,523. Decoding the raw-key record with borrowBytes took 0.294 µs and 686 bytes.

Read these with their limits. Most of the gap on the two fixtures with addresses is Base58: Kit converts through BigInt and Artemis through the [address codec](#fixed-width-solana-address-codec). The raw-key rows are the layout engine on its own, 3.6–7.0x on Node 26 and 4.1–8.9x on Node 22. Kit's rows are the compositions written in the benchmark, not a generated program client, and a client that uses `getOptionCodec` or `getEnumCodec` may time differently. This is one machine and one run per Node version, taken on December 14, 2026 with nothing else running, after layouts of one width gained a [single-walk encode](#one-walk-for-a-layout-of-one-width); before it the raw-key encode and write rows were 1.02 and 0.902 µs on Node 26. In an earlier run under load Kit's Base58 samples spread widely (its token account encode ranged from 35 to 68 µs, which also reversed the order of its encode and write rows), so treat the ratios as ranges and not as constants. The same benchmark on Hermes on a phone is under [Measured on a phone](#measured-on-a-phone-hermes-on-a-solana-seeker); no browser was measured. The [raw samples](bench-kit-results.json) are retained with source hashes.

```sh
node --expose-gc tools/artemis-kit-adapter/bench-layout.cjs --kit /path/to/installed/kit/fixture
```

## Indexed V1 transaction inspection

The independent /v1 export inspectArtemisV1Transaction accepts a complete V1 transaction, including its trailing signature slots. It bounds the input before copying, retains one private wire snapshot and indexes the split instruction headers/payloads with a compact offset array. It checks exact framing, header counts, unique static addresses, known config mask, program and account indexes, and the selected size/count policy. It preserves the exact signed message bytes, never recompiles them. Account, instruction, lifetime and signature accessors return owned copies only when requested. Nonzero signature slots are presence indicators, not verification. Resource fields preserve the full u64 fee and absent-versus-zero distinction; structurally readable failed transactions can be inspected, with validateResourceConfig explicitly checking compiler resource rules. No account state, signature validity, lifetime, runtime sanitization or delivery is attested.

```ts
import { inspectArtemisV1Transaction, CURRENT_V1_LIMITS } from '@selenus/artemis-core/v1';
const inspected = inspectArtemisV1Transaction(rawTransaction);
const fee = inspected.config.priorityFeeLamports;
const first = inspected.getInstruction(0);
inspected.validateResourceConfig();
```

The [December 2026 account-limit tracker](https://solana.com/upgrades/v1-account-limit) identifies SIMD-0596 (96 accounts) as not activated on any cluster as of the December 11 review, with mainnet activation not before December 14. The [8192-byte proposal](https://solana.com/upgrades/doubling-transaction-sizes) is separate from account-limit increases. Default policy remains 4096 bytes / 64 accounts. Tests exercise explicit 96-account and 128-account / 8192-byte policies, independently reject either exceeded limit, and check an exact 8192-byte packet. Custom limits are test or caller-selected policy, not feature activation or wallet capability negotiation.

Isolated JavaScript tests passed 5,000 deterministic prepared-compiler/inspector comparisons, all 16 resource mask combinations, exact original byte preservation, malformed headers, truncation, duplicate addresses, out-of-range indexes, signature slot boundaries and snapshot mutation isolation. This is not a measured performance claim, full Kit transaction-object compatibility, native wallet integration or live validator qualification. The checked-in Node contract is included in the offline gate.

## Route-bound V1 capability evidence

Use createArtemisV1CapabilityReader with an existing structural Artemis RPC transport, the bounded Base64 encoder from /text, and an independently configured genesis hash and stable trusted route identity. Each refresh checks getGenesisHash and reads the three recognized feature accounts in one finalized getMultipleAccounts call with a nine-byte data slice. Exact slot values are retained as bigint. The caller supplies the current target-bank slot from that same trusted route; an older target, stale or superseded snapshot, mismatched identity, regressing context, malformed feature data or contradictory activation sequence fails closed. The default freshness window is 512 slots and configurable up to 100,000; this is an application evidence-age bound, not an estimate of finality or a guarantee of provider honesty.

```ts
const reader = createArtemisV1CapabilityReader(
    transport, createArtemisTextCodec('base64', {maxBytes:9}).encode,
    {genesisHash, sourceId: 'primary-rpc'}
);
const evidence = await reader.refresh({minContextSlot});
const decision = evidence.policyAt({genesisHash, sourceId:'primary-rpc', slot:targetSlot});
if (!decision.supported) throw new Error('V1 not observed active');
const prepared = prepareArtemisV1({feePayer, instructions, limits:decision.limits});
```

The final [Agave v4.5.0 feature-set source](https://github.com/anza-xyz/agave/blob/889c59a6add6f8f9ee10aa604d8efd93cd788353/feature-set/src/lib.rs) uses 28mfE1G1NQXsPZCEFSUe2YdX35v3ZVSKvqZBKQfq7HFp for SIMD-0596, replacing the 8ZVMrzG6pPBREHMbHNyrErKJsXA7b1vg9e1iycSooCeY ID in [4.5.0-rc.1](https://github.com/anza-xyz/agave/blob/a114a93bab6db80ac7964ee8c73af5859f0d26aa/feature-set/src/lib.rs). The reader intentionally does not recognize the superseded RC address. The [December 11 Agave source](https://github.com/anza-xyz/agave/blob/d28a8926051df8c764724a2455ec4feb97c678e2/feature-set/src/lib.rs) also identifies the 128-account gate. The [feature state interface](https://github.com/anza-xyz/solana-sdk/blob/8f35636d7459dc5f221a03963c21fdbe33138c4e/feature-gate-interface/src/state.rs) specifies the owner check and nine-byte allocation. The resolver never assumes a scheduled date activates a feature, never uses a validator version as an active-feature bitmap, and leaves the unsigned transaction byte cap at 4096 even when both account gates are observed. SIMD-0742 has no assigned gate yet. Explicit offline compiler/inspector policies are unchanged.

The isolated contract exercised actual Artemis text, lossless JSON and RPC transport code with a fixture host, including 2,000 randomized activation combinations, exact u64 context, stale and cross-route rejection, malformed owner/data/tag, context-floor and regression rejection, contradictory gates, pending/future activations, and a resolved 96-account compile/inspect round trip. It does not prove live bank state, RPC honesty, wallet or relay capacity, signature validity, or full native/upstream compatibility. A caller must re-resolve evidence before use and separately check its signing and delivery path; prepared wire objects do not automatically expire.

Refresh revisions revoke prior snapshots at the start of a valid refresh, even if the next observation is at the same bank slot or fails. Overlapping refreshes cannot publish out of order: a superseded response fails, and only the newest refresh can resolve policy. The fixture exercises equal-slot replacement, failed-refresh revocation and a deliberately delayed response. A previously copied limits object or already prepared transaction cannot be revoked by the reader; resolve policy again at each use.

An account at a gate address that the Feature program does not own is an inactive gate, not a malformed response. Gate addresses are commonly funded before activation is requested: on December 11, 2026 the 96-account address was an empty System account on devnet, testnet and mainnet. Accounts the Feature program does own are still validated strictly. `ARTEMIS_DEVNET_LIVE=1 bash tools/artemis-kit-adapter/verify.sh` also resolves limits from a live endpoint and runs the realtime session over a real WebSocket (`ARTEMIS_DEVNET_RPC` and `ARTEMIS_DEVNET_WS` select the endpoints); both are skipped by default.

## Independent realtime subscription sessions

A single session from the staged /realtime export owns one already-connected text transport. It composes the existing lossless JSON codec without importing Kit, React Native or a WebSocket library. The optional createArtemisWebSocketHost adapter takes an already-open standard WebSocket; other platforms may implement the small text host interface. The connection must be dedicated to the session and preserve frame order; do not share it with unrelated RPC requests. For connections opened on demand, see the pool example below.

Canonical parameter snapshots coalesce equivalent object-key orders into one remote subscription. Each local lease has an independent cursor, a bounded backlog and at most one outstanding read. Queued readers share one chain of frames. Joining starts at the next frame. A frame leaves the backlog when its last reader advances or closes. A notification is decoded once and deeply frozen, then shared across leases. Exact integer values are preserved by the injected Artemis JSON codec. Last-lease cancellation retires the upstream subscription, including acknowledgement-after-cancellation; a pending empty group can be rejoined. A retiring key cannot be reopened until its unsubscribe acknowledgement arrives. Signature subscriptions drain their terminal status and do not issue an unnecessary unsubscribe after the server's terminal notification.

```ts
import { createArtemisSubscriptionSession, createArtemisWebSocketHost } from '@selenus/artemis-core/realtime';
import { artemisRpcJsonCodec } from '@selenus/artemis-core/json';
const session = createArtemisSubscriptionSession(createArtemisWebSocketHost(openSocket), artemisRpcJsonCodec);
const lease = session.subscribe('blockSubscribe', ['all', {maxSupportedTransactionVersion:1}]);
try { for await (const block of lease) { consume(block); } }
finally { lease.close(); session.close(); }
```

The bounded session rejects unknown subscription IDs, response correlation failures, reused remote IDs and invalid frames. Previously retired IDs may receive late notifications; they are not reused within a session. The default 4096 distinct-ID ceiling requires deliberate session rotation rather than an unbounded retired-ID map. A request acknowledgement timeout or uncertain unsubscribe terminates the session. Limits cover frame characters, request characters, groups, leases, per-lease queue counts and total buffered character charges; the latter charges source characters once per retained shared frame, not actual heap bytes. Each reader holds only the endpoints and length of its own backlog. A slow consumer fails explicitly without discarding notifications for healthy peers. A socket loss terminates active leases. A signature lease with its terminal notification already captured may drain its completed queue without depending on the lost socket; explicit session close discards that queue. This detects local loss and explicit errors, not undetectable provider omissions. It does not promise contiguous slots, replay, exactly-once delivery or automatic recovery. Reconcile with authoritative state before creating a new session.

Modern block subscriptions require explicit version 1 support. A null block or non-null error is a terminal block-gap for that group, never an empty successful block. See the [Solana blockSubscribe contract](https://solana.com/developers/docs/rpc/websocket/blocksubscribe) and [signatureSubscribe contract](https://solana.com/developers/docs/rpc/websocket/signaturesubscribe). The new isolated JavaScript tests use the actual Artemis lossless JSON codec and deterministic text hosts: 500 complete coalesced-subscription lifecycle models, cancellation before acknowledgement, exact u64 IDs and values, bounded queues, block failure, signature completion, malformed response/notification, unknown/reused IDs and transport cleanup. The Node contract also includes an acknowledgement timeout fixture. Standard socket adapter tests use a simulated socket, not a real validator or mobile device. No matched throughput, heap or upstream replacement claim is made; full package and actual Kit subscription transport conformance remain gates.

Shared-frame retention now charges the source text length once, regardless of fanout. An isolated 128-consumer fixture retains exactly one frame charge, releases it on the final queued reference, and checks bounded overflow isolation, explicit failed-lease closure and completed signature drain after disconnect. This is an accounting invariant, not a measured 128x heap reduction. The existing 500 lifecycle models and eleven edge cases passed again. Context-independent JSON parsing supplies an undefined request context to the injected lossless codec. No additional runtime dependencies are declared.

### Pooling WebSocket connections

Use `createArtemisSubscriptionPool` when a provider limits registrations per connection. The pool implements the session interface, so direct consumers and Kit plans can share registrations. Supply a fresh, dedicated host for the same cluster on every call. A custom factory should honor the abort signal while it connects. The standard WebSocket helper closes a pending socket on cancellation.

```ts
import { createSolanaRpcSubscriptionsFromTransport } from '@solana/kit';
import {
    createArtemisSubscriptionPool, createArtemisKitSubscriptionsTransport, openArtemisWebSocketHost
} from '@selenus/artemis-kit-adapter/realtime';
import { artemisRpcJsonCodec } from '@selenus/artemis-kit-adapter/json';

const pool = createArtemisSubscriptionPool(
    signal => openArtemisWebSocketHost(new WebSocket(endpoint), signal),
    artemisRpcJsonCodec, { maxConnections: 4, maxGroups: 64, idleTimeoutMs: 30_000 }
);
const subscriptions = createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(pool));
try {
    const stream = await subscriptions.slotNotifications().subscribe({ abortSignal });
    for await (const event of stream) consume(event.slot);
} finally {
    pool.close();
}
```

The first distinct request opens a connection. New groups fill existing sessions first. Equivalent requests share one registration even during connection setup. The original session owns the key through the unsubscribe acknowledgement. A full pool, a retiring key or an exhausted per-session lease limit rejects admission with a `RangeError`. A fresh request can use a free slot after retirement.

The example shows the defaults. `maxConnections` accepts 1 to 32 sessions. Queue, group, lease, ID and character budgets apply per session. `requestTimeoutMs` bounds connection setup and each acknowledgement separately. Empty connections close after `idleTimeoutMs` (0 to 3,600,000 ms). Set it to zero for immediate release. Cancelling the last lease during setup aborts the connection immediately.

`pool.stats()` aggregates active counts and lifetime request and notification totals. `connections` includes opening sessions and sessions retaining completed signatures for draining. `connecting` counts only pending opens. A disconnect fails affected streams with a gap and leaves other sockets active. Reconcile affected state before explicitly subscribing again. Call `pool.close()` to discard queued results and release all hosts.

### Heartbeat on a quiet socket

Set `heartbeatIntervalMs` on a session or pool to probe a connection that has carried nothing for that long. The probe is an ordinary JSON-RPC request, so it needs no WebSocket ping support from the host, which browsers and React Native do not expose. Any correlated reply proves the path is alive, including a method error from a node that does not implement the probe. A reply that does not arrive within `requestTimeoutMs` ends the session with a timeout gap, exactly as a lost acknowledgement does. Zero, the default, disables probes. The opt-in devnet check holds an idle account subscription open and waits for one correlated reply.

### Finalized account watch with resynchronization

watchArtemisFinalizedAccount combines a pooled account subscription with an HTTP snapshot so a consumer always holds a finalized state it can trust after a gap.

```ts
import { watchArtemisFinalizedAccount } from '@selenus/artemis-core/realtime';
for await (const event of watchArtemisFinalizedAccount(pool, transport, address, { signal })) {
    if (event.kind === 'gap') markStale(event.reason);
    else apply(event.slot, event.value);
}
```

It subscribes first, waits for the node's acknowledgement, then reads the account with getAccountInfo at finalized commitment and yields it as a snapshot. Notifications at or below the snapshot's slot are dropped, and later ones are yielded as updates. When the connection is lost the iterator yields a gap event naming the reason, waits (250 ms by default, doubling to at most 30 seconds), subscribes again and reads a new snapshot no older than the last slot it reported. A snapshot older than that slot is refused. It stops after `maxReconnects` attempts (3 by default, at most 20) by throwing the last gap. Use the same cluster and the lossless codec for both transports. Account data arrives as Base64 text and lamports as bigint. This reconciles one account at finalized commitment; it is not a general replay mechanism and does not recover notifications that were never sent.

### Kit subscriptions on an Artemis session

createArtemisKitSubscriptionsTransport turns a session into the transport Kit's createSolanaRpcSubscriptionsFromTransport expects. It replaces Kit's WebSocket channel, JSON handling and subscription coalescing for that client; Kit's typed API, its request and notification transformers and its async iterator stay in use, so values have Kit's types.

```ts
import { createSolanaRpcSubscriptionsFromTransport } from '@solana/kit';
import { createArtemisSubscriptionSession, createArtemisWebSocketHost, createArtemisKitSubscriptionsTransport } from '@selenus/artemis-kit-adapter/realtime';
import { artemisRpcJsonCodec } from '@selenus/artemis-kit-adapter/json';

const session = createArtemisSubscriptionSession(createArtemisWebSocketHost(openSocket), artemisRpcJsonCodec);
const subscriptions = createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(session));
for await (const event of await subscriptions.slotNotifications().subscribe({ abortSignal })) consume(event.slot);
```

Each Kit plan gets a private channel that speaks Kit's subscribe, acknowledge, notify and unsubscribe exchange and maps it onto one lease. Plans with equivalent parameters share one registration on the node whatever their key order. The node's subscription identifier never leaves the session, so an identifier above 2^53 cannot be rounded on the way through. A refused subscription rejects subscribe() with Kit's own SolanaError. A dropped connection, a queue overflow or a protocol fault is thrown from the iterator as ArtemisSubscriptionGapError; iteration never ends silently. Aborting before the node acknowledges releases the lease, and the registration is retired once the acknowledgement arrives.

Until a consumer starts iterating, notifications wait in the lease's bounded queue and overflow is reported as a gap. Once a consumer iterates, Kit's iterator does its own queueing, and Kit drops notifications that arrive when no iterator is attached; neither is changed here. The lease also exposes ready(), which resolves when the node acknowledges the registration.

Equivalent Kit requests made through one transport share one publisher: the plan runs once, each notification passes through Kit's transformers once, and every reader receives the same value. Each reader still counts against the session's lease limit, and aborting one reader does not disturb the others. Signature subscriptions are never shared, because the terminal notification belongs to the readers already waiting for it. A failed registration leaves the transport usable for a retry. Pass `sharePublisher: false` when a custom plan executor needs a private channel per plan.

A Kit stream does not resubscribe by itself after a gap; watchArtemisFinalizedAccount is the one consumer here that does. On React Native a WebSocket can omit `bufferedAmount`. In that case the host charges each outbound write against `maxBufferedBytes` until the platform reports a backlog or the socket is closed. Use a new connection after the budget is exhausted. The pinned Kit tests exercise signature confirmation, reactive stores, one publisher serving 64 leases and pooled connection loss with scripted hosts. The opt-in devnet tests compare slot streams with Kit's default client, check shared slot delivery and retirement across two real WebSockets, wait for a heartbeat reply on an idle subscription, and close a live socket under a finalized clock watch to confirm a fresh snapshot follows.

The [React Native Android check](react-native/) also opens the runtime's own WebSocket on Seeker. Sixteen readers received the same first devnet slot through one registration. The separate local replay checks 262,144 ordered deliveries to 256 readers.

### Subscription benchmark against Kit

Pool and session leases share one immutable iterator result per notification. Each reader keeps its own position and can call `await lease.readMany(limit)` to drain up to its queue capacity. With an empty queue this waits for the next value and returns immediately on arrival. A normal close returns an empty array. A gap rejects the read. Use either `next()` or `readMany()` for a pending read on a lease.

`bench-realtime.cjs --kit <fixture-directory>` sends 1,024 notifications over a local WebSocket in bursts of 32 and checks every delivery. One subscription serves 1, 16, 64 or 256 readers. The table shows milliseconds for all frames, median of nine measured rounds after three warmups. [Raw samples](bench-realtime-results.json) include the smaller cases.

| Node | Payload | Readers | Kit 8.6.0 | Kit on Artemis | Core next | Core readMany |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 22.16.0 | slot | 64 | 36.62 | 21.05 | 13.50 | 11.03 |
| 22.16.0 | slot | 256 | 69.72 | 53.53 | 26.66 | 18.00 |
| 22.16.0 | account | 64 | 66.38 | 26.64 | 17.95 | 15.18 |
| 22.16.0 | account | 256 | 101.33 | 60.36 | 32.63 | 23.59 |
| 26.15.0 | slot | 64 | 28.23 | 21.00 | 11.73 | 9.72 |
| 26.15.0 | slot | 256 | 63.32 | 55.18 | 24.21 | 17.28 |
| 26.15.0 | account | 64 | 48.97 | 24.24 | 15.03 | 12.72 |
| 26.15.0 | account | 256 | 87.69 | 61.93 | 29.27 | 21.77 |

At 256 readers each run validates 262,144 deliveries. Batched reads took 26-32% less time than individual Core reads at this fan-out. These are single Windows x64 runs with visible timing variation. Kit uses `ws` and Artemis uses the runtime WebSocket, so the totals include different socket implementations. The measurements exclude provider latency and phone performance.

Run `node --expose-gc tools/artemis-kit-adapter/bench-backlog.cjs` to measure the additional heap used by a full backlog. The benchmark creates 4,096 idle readers on one registration, collects garbage, queues 256 root notifications, collects again and takes the difference. On Node 26.15.0 the median of seven samples after a warmup fell from 8,613,856 bytes at `046b10c` to 42,312 bytes with shared cursors. Run the same script against the earlier module to reproduce the baseline. The samples vary with V8 garbage collection and exclude reader creation and socket buffers.

### Repeated key searches in Node

Import `createArtemisKeySearchPool` from the Node-only `/key-pool` subpath. Reuse the pool across searches and close it in a finally block. For a single short search, `grindArtemisKeyPair` avoids worker startup.

```js
const pool = createArtemisKeySearchPool({ workers: 4 });
try {
    const key = await pool.search({ matches: /^Ab/, maxAttempts: 20000 });
    try {
        console.log(key.address);
    } finally {
        key.destroy();
    }
} finally {
    await pool.close();
}
```

Each worker draws seeds with Node's system randomness and computes addresses with the portable Artemis engine. The caller sees addresses in batch completion order. For a key that is not extractable a worker walks 1,024 candidates from each seed, and when the caller accepts an address the worker hands over the seed that walk began from; the caller's thread walks it again to the same address and builds the key there. For an extractable key only the matching seed crosses the worker boundary, and the caller derives the address again before returning the key. Other workers may finish an outstanding batch before dropping its seeds.

The pool accepts one search at a time. Pass a synchronous boolean predicate or trusted RegExp, optional `abortSignal`, `extractable` (default false) and `maxAttempts` (default one million across all workers). The worker count defaults to available parallelism capped at eight. A batch is 1,024 candidates, or 128 for an extractable key, unless `batchSize` (1 to 1,024) is given. Higher counts use more memory and CPU. The portable root import never starts workers.

The pool is for long searches. On the same desktop with eight warm workers, a search of one million candidates for a key that is not extractable took about 0.19 s against about 1.1 s on one thread, on Node 22 and Node 26 alike, in three runs of each. At 4,096 candidates the pool's median was 3.72 ms against 4.85 ms on one thread on Node 22, and 3.75 against 5.05 ms on Node 26; the first search including pool creation took 62.8 and 34.7 ms. See `bench-grind-results.json` for the samples.

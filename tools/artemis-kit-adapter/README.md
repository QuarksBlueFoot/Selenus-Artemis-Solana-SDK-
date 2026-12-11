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

Kit refuses to send a request integer above `Number.MAX_SAFE_INTEGER`, so the fixture keeps request values at that bound and returns the larger slot and balance only in responses; the refusal is asserted as its own case, before either transport is reached.

Set `ARTEMIS_DEVNET_LIVE=1` (or `ARTEMIS_DEVNET_RPC` to an endpoint) to add one networked case to the same script. It asks a live validator the same questions through Kit's default transport and the Artemis transport, compares answers that cannot change between the two requests (genesis hash, epoch schedule, rent minimum, the finalized Rent sysvar account), and checks that a node's structured error reaches Kit unchanged. It is skipped by default and is not a device, wallet or submission test.

```sh
ARTEMIS_DEVNET_LIVE=1 bash tools/artemis-kit-adapter/verify.sh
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

The last command installs the pinned upstream Kit/RPC-spec-types 8.6.0 fixture and benchmarks the actual exported upstream codec, not a reimplementation. Installation was unavailable in the local environment, so the upstream comparison remains pending. The harness reports raw samples, runtime, CPU and fixture sizes; no fixed performance threshold is used in CI.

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

The standalone /address export converts canonical Base58 strings to exactly 32 owned bytes and back, for Solana public keys, program IDs and lifetime specifiers. The implementation works in five-digit Base58 chunks with bounded safe-integer arithmetic (less than 256 × 58^5 per intermediate), no bigint conversion and no runtime dependency. It rejects invalid alphabet characters, incorrect decoded widths, overflow and noncanonical leading zero digits; it neither checks whether a public key lies on the Ed25519 curve nor proves account or blockhash validity.

```ts
import { decodeArtemisAddress, encodeArtemisAddress } from '@selenus/artemis-kit-adapter/address';
const feePayer = decodeArtemisAddress(walletAddress);
const recentBlockhash = decodeArtemisAddress(latestBlockhash);
const printable = encodeArtemisAddress(feePayer);
```

The isolated JavaScript contract passed 20,000 deterministic round trips against a separate bigint reference, 128 leading-zero cases, known System and ComputeBudget program vectors, overflow/noncanonical rejection and independent output storage. The Node and module/type gates are checked in, but actual package qualification and matched upstream benchmarks remain pending. This is a 32-byte codec, not a generic arbitrary-length Base58 replacement or a PDA derivation API.

## Independent legacy and V0 wire preparation

The unpublished /legacy entry point compiles raw, normalized legacy/V0 instructions, with private prepared message bytes and fresh lifetime binding. It accepts resolved lookup-table snapshots supplied by the caller, never resolves or validates them against a live cluster. Signers and invoked programs stay static. Static roles are merged and ordered with the fee payer first; bytewise or first-seen ordering is explicit, not a claim of Kit's address collation. Every materialization creates independent unsigned signature slots.

The lookup planner optimizes signed wire bytes rather than coverage alone: under the current 64-account policy, each table descriptor costs 34 bytes plus one byte per loaded key, replacing 32-byte static keys. A one-key table is never profitable. For up to 12 useful candidate tables, bounded exhaustive two-word bitset selection maximizes 31 * distinct loaded addresses - 34 * selected tables. Larger candidate sets use deterministic marginal-savings greedy selection; global optimality is not claimed for that fallback. Duplicate table identifiers are rejected, overlapping addresses are loaded only once, and all writable loaded keys precede all readonly loaded keys across tables. Table order follows the selected strategy and input order; semantically equivalent messages can differ in wire bytes from another compiler. Current 1232-byte, 64-account, 12-signature and 64-instruction policy is enforced.

```ts
import { prepareArtemisLegacy } from '@selenus/artemis-kit-adapter/legacy';
const plan = prepareArtemisLegacy({ version: 0, feePayer, instructions, lookupTables });
const footprint = plan.measure();
const fresh = plan.materialize(recentBlockhash);
```

The isolated JavaScript contract matched the existing native Web3JsTransactionParityTest's pinned 1.98.4 legacy message and signed wire (using its known fixture signature), hand-built V0 lookup layouts, and 2,000 randomized exhaustive subset cost comparisons with independent wire decoding. It includes an overlapping-table case in which exact selection saves 34 more bytes than greedy, a 1232-byte packet boundary, the upper 32-bit mask, snapshot isolation and fresh signatures. This is a wire compiler, not signature verification, a live lookup resolver or an actual upstream Kit API replacement. Full Node package, native differential, current Kit and validator qualification remain required.

## Upstream-neutral Artemis Core package

Stage a separate private @selenus/artemis-core package with no runtime, optional or peer dependencies and no upstream SDK imports in its declarations:

```sh
node tools/artemis-kit-adapter/stage.cjs --core
npm pack --dry-run ./build/artemis-core
```

Both packages use identical implementations for the address, legacy, V1, RPC and JSON subpaths. The standalone RPC transport exposes a neutral createArtemisRpcTransport spelling and returns a structural generic interface matching the Kit transport shape, without importing its types. The existing adapter retains its optional Kit peer for signer types and backward-compatible RPC spelling. The core omits the Kit signer adapter; cryptographic signing, subscriptions and upstream API mapping are separate capabilities, not implied by the package name.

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

The new /binary surface compiles a trusted ordered schema once into bounded readers and writers. It supports little-endian signed/unsigned 8–128-bit integers, canonical compact-u16, strict bool/option tags, fixed and u32-prefixed bytes, UTF-8, fixed and count-prefixed arrays, and structs. 64- and 128-bit values use bigint. It exposes fixed widths where known, exact size measurement, caller-owned offset writes, cursor reads and exact-consumption decode. A single cursor enforces the selected read/write window, and one aggregate budget charges both array elements and struct fields before nested work. Schema depth/node limits and a 16 MiB hard byte cap bound malformed inputs even for zero-width children.

```ts
import { compileArtemisLayout } from '@selenus/artemis-core/binary';
const record = compileArtemisLayout({
    kind: 'struct',
    fields: [['owner', { kind: 'bytes', length: 32 }], ['amount', 'u64']]
});
const amount = record.readField(accountData, 'amount');
```

Projected reads visit only the selected statically positioned fixed-width field. They do not validate unrelated fields or account owner/discriminator; validate the full account when those invariants matter. Bytes are copied by default; explicit borrowBytes returns views into caller storage. Write inputs must remain stable and must not share the destination backing store. UTF-8 requires standard TextEncoder.encodeInto and fatal TextDecoder. No runtime imports, generated code, or external codec callbacks.

The first subset uses Borsh-shaped count and byte prefixes but does not claim complete Borsh or Kit API/error compatibility. Remaining contracts include floats, unions/enums, map/set ordering, sentinel strategies, offset transforms, dependent layouts and generic composition. Kit already has composable codecs and dependent decoding; Artemis's distinct design is a compiled bounded schema with direct field projection, not a claim of industry-first binary serialization.

Node 22.16.0 passed four local contract groups, including all 65,536 compact-u16 values, 20,000 independent DataView byte comparisons, integer boundaries, UTF-8, bounded nested structures, prototype names and ownership. The isolated TypeScript 5.8.3 fixture passed. Run node tools/artemis-kit-adapter/bench-binary.cjs for the warmed projected-read comparison. The broader Kit differential, full package installation and Codama generator integration remain gates.

### Structural codec adoption seam

The asArtemisCodec facade adapts a trusted compiled layout to the offset-based shape used by Kit codecs: encode, write, read, decode, and either fixedSize or getSizeFromValue/maxSize. Variable codecs omit fixedSize entirely, including when a schema has a fixed prefix. The facade decodes one value at an offset and allows following bytes, while the original layout.decode continues to require exact consumption. It intentionally retains Artemis's strict scalar, size, and tag validation and does not emulate Kit error codes or all permissive numeric/collection semantics.

Five local Node contract groups and the isolated TypeScript structural consumer passed. The upstream type fixture composes Artemis u64 and UTF-8 codecs with Kit's getStructCodec and getU8Codec. Actual pinned Kit type and runtime integration are still pending. This is a consumer-facing structural seam, not a replacement of every Kit codec export.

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

The /text entry point provides bounded Base64, Base64url and hex conversions. It supports the structural offset codec interface and a bounded readRange operation. Input is validated before allocating or modifying destination bytes; the direct write path fills a caller-owned range without an intermediate decoded array. The auto backend uses standard typed-array methods when each operation exists; otherwise it uses the same host-independent arithmetic implementation. The portable backend always uses the fallback. No Node-specific runtime imports, external type declarations or dependency additions.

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

One run of `ARTEMIS_BENCHMARK=1 bash tools/artemis-kit-adapter/verify.sh` on Node 22.16.0 (Intel Core i9-13900K, Windows, median of seven samples, microseconds per operation):

| Value | Bytes to text: Artemis | Kit 8.6.0 | Text to bytes: Artemis | Kit 8.6.0 |
| --- | ---: | ---: | ---: | ---: |
| Key, 32 bytes | 0.90 | 7.06 | 0.24 | 8.91 |
| Signature, 64 bytes | 2.73 | 23.87 | 1.40 | 28.48 |
| Legacy transaction, 1232 bytes | 545 | 4252 | 282 | 4011 |
| V1 transaction, 4096 bytes | 4706 | 42245 | 2546 | 36493 |

This is a single machine and a single run, not a release claim. Other engines, mobile runtimes and Kit's error codes for invalid input are not qualified.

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

The union schema uses explicit unique u8 tags and a discriminated {tag, value} record, with unknown tags rejected. Equal fixed-width payloads retain a static encoded width, so a subsequent field remains directly projectable. This supports Borsh-shaped enum payloads and dependent wire layouts without code generation or callbacks.

Isolated JavaScript qualification compared 10,000 dependent records and 10,000 tagged variants against independent DataView byte references; 10,000 existing fixed records matched the preceding implementation. Negative tests cover malformed counts, strict tags, truncated windows, explicit borrowing, inherited field names, exact offsets, zero-width item budget enforcement and invalid-write preflight. The checked-in regression suite and strict TypeScript consumer are part of offline qualification. The baseline comparison was against the previous source in the development run; the persisted fixture uses the current fixed-layout API. Full Codama v2 and Kit dependent-codec compatibility, native runtime and performance comparisons remain separate gates.

Ordinary structs select a separate dependency-free traversal at schema compilation. The count-linked path is used only where a dependent field is present. The dependent, tagged and baseline vectors passed again after this specialization. No new latency claim is made.

## Canonical collections and required sentinel arrays

Map and set layouts use a u32 element count, bounded cardinality and a compiled semantic comparator for a restricted key subset: integer/boolean scalars, fixed or prefixed byte arrays and bounded UTF-8 strings. Numeric values sort numerically; byte keys sort lexicographically and valid strings compare Unicode scalar order (equivalent to UTF-8 byte order). This avoids treating little-endian integer encodings as a sortable key. Encode rejects duplicate content keys, decode rejects duplicates and nonascending keys; decoded byte keys remain owned even in borrowing mode. Compound keys, float ordering, insertion-order Kit maps and broader Borsh/Codama collection parity are not claimed.

The encoder prepares a sorted entry schedule once per value before writing. Nested map values consume their schedules in canonical traversal order, with no duplicate sorting during materialization. The shared aggregate item and byte budgets bound the work. As with other layouts, inputs must be ordinary stable values, not concurrently mutated storage or hostile getters/proxies.

The sentinelArray form uses an owned required marker, bounded item count and an item minimum encoded width at least as large as the marker. This avoids cross-item marker ambiguity and zero-width decode loops. A marker inside an item is allowed; an item starting with the marker is rejected. Decode checks only item boundaries and requires a full marker. The actual encoder checks collisions after writing each item into owned output; a caller-owned write uses one exact-size private staging region for the whole layout so a nested collision cannot partially modify the destination. Structural getSizeFromValue does not inspect encoded prefixes; encode/write are the semantic collision gates. Optional and omitted sentinel strategies, sentinel map/set forms and the full Kit invalid-input contract remain separate targets.

```ts
const amounts = compileArtemisLayout({kind:'map', key:'u16', value:'u64', maxLength:128});
const stops = compileArtemisLayout({kind:'sentinelArray', item:'u16', sentinel:Uint8Array.of(255,255), maxLength:128});
```

Isolated JavaScript qualification passed 10,000 independent numeric map vectors, 10,000 set vectors and 10,000 sentinel vectors, including nested sorting schedules, duplicate/order rejection, explicit key ownership, marker ownership, packet truncation, malformed prefixes, exact offsets and atomic collision failures. The checked-in Node contract also includes a UTF-8 string-key reference using Node's byte ordering. Full native, upstream and installed-package gates remain pending; no performance superiority claim is made.

Collection schedules and sentinel staging are activated by the visited value during preflight, rather than by all possible schema branches. An absent option or an unselected sentinel variant does not allocate a staging region. The instrumented constructor contract observed no staging allocation for a scalar or map variant, one exact-size staging allocation for a selected sentinel write, and one output allocation for owned sentinel encoding. This is allocation-event coverage, not heap or latency measurement.

The existing integer, compact-u16, fixed-layout, dependent and collection contracts passed again against the revised implementation in the isolated JavaScript runtime. Unicode reference checks in that environment used a test-only UTF-8 adapter, not the platform TextEncoder/TextDecoder. The expanded declaration fixture (hash 48eaa27b4e7a3e086ece1e64673b0ca8d6196e3f) passed strict local TypeScript 5.8.3 checking, including nested map/set/union types and expected negative cases. GitHub Actions is not required for this local evidence; full offline package and pinned upstream qualification remain outstanding.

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

The staged /realtime export owns one already-connected text transport. It composes the existing lossless JSON codec without importing Kit, React Native or a WebSocket library. The optional createArtemisWebSocketHost adapter takes an already-open standard WebSocket; other platforms may implement the small text host interface. The connection must be dedicated to the session and preserve frame order; do not share it with unrelated RPC requests. Establishing or reconnecting a socket is a caller responsibility.

Canonical parameter snapshots coalesce equivalent object-key orders into one remote subscription. Each local lease owns a bounded ring queue and at most one outstanding read. A notification is decoded once and deeply frozen, then shared across leases. Exact integer values are preserved by the injected Artemis JSON codec. Last-lease cancellation retires the upstream subscription, including acknowledgement-after-cancellation; a pending empty group can be rejoined. A retiring key cannot be reopened until its unsubscribe acknowledgement arrives. Signature subscriptions drain their terminal status and do not issue an unnecessary unsubscribe after the server's terminal notification.

```ts
import { createArtemisSubscriptionSession, createArtemisWebSocketHost } from '@selenus/artemis-core/realtime';
import { artemisRpcJsonCodec } from '@selenus/artemis-core/json';
const session = createArtemisSubscriptionSession(createArtemisWebSocketHost(openSocket), artemisRpcJsonCodec);
const lease = session.subscribe('blockSubscribe', ['all', {maxSupportedTransactionVersion:1}]);
try { for await (const block of lease) { consume(block); } }
finally { lease.close(); session.close(); }
```

The bounded session rejects unknown subscription IDs, response correlation failures, reused remote IDs and invalid frames. Previously retired IDs may receive late notifications; they are not reused within a session. The default 4096 distinct-ID ceiling requires deliberate session rotation rather than an unbounded retired-ID map. A request acknowledgement timeout or uncertain unsubscribe terminates the session. Limits cover frame characters, request characters, groups, leases, per-lease queue counts and total buffered character charges; the latter charges source characters once per retained shared frame, not actual heap bytes. Per-lease queue counts separately bound reference storage. A slow consumer fails explicitly without discarding notifications for healthy peers. A socket loss terminates active leases. A signature lease with its terminal notification already captured may drain its completed queue without depending on the lost socket; explicit session close discards that queue. This detects local loss and explicit errors, not undetectable provider omissions. It does not promise contiguous slots, replay, exactly-once delivery or automatic recovery. Reconcile with authoritative state before creating a new session.

Modern block subscriptions require explicit version 1 support. A null block or non-null error is a terminal block-gap for that group, never an empty successful block. See the [Solana blockSubscribe contract](https://solana.com/developers/docs/rpc/websocket/blocksubscribe) and [signatureSubscribe contract](https://solana.com/developers/docs/rpc/websocket/signaturesubscribe). The new isolated JavaScript tests use the actual Artemis lossless JSON codec and deterministic text hosts: 500 complete coalesced-subscription lifecycle models, cancellation before acknowledgement, exact u64 IDs and values, bounded queues, block failure, signature completion, malformed response/notification, unknown/reused IDs and transport cleanup. The Node contract also includes an acknowledgement timeout fixture. Standard socket adapter tests use a simulated socket, not a real validator or mobile device. No matched throughput, heap or upstream replacement claim is made; full package and actual Kit subscription transport conformance remain gates.

Shared-frame retention now charges the source text length once, regardless of fanout. An isolated 128-consumer fixture retains exactly one frame charge, releases it on the final queued reference, and checks bounded overflow isolation, explicit failed-lease closure and completed signature drain after disconnect. This is an accounting invariant, not a measured 128x heap reduction. The existing 500 lifecycle models and eleven edge cases passed again. Context-independent JSON parsing supplies an undefined request context to the injected lossless codec. No additional runtime dependencies are declared.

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

Open: the session does not reconnect, ping or pool connections, so this is not a replacement for Kit's default subscriptions client on a long-lived connection. Kit's signature confirmation flow and reactive store are exercised against a scripted host only; browsers and React Native are not qualified. The opt-in live check compared eight slot notifications per connection against Kit's default client on public devnet once.


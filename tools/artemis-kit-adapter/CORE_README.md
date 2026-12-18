# Artemis Core

Artemis by [Bluefoot Labs](https://www.bluefootlabs.xyz/), built by MoonManQuark as part of the Selenus stack.

This private development package is the upstream-neutral boundary. It has no declared npm dependencies or peers, and its TypeScript declarations do not import Solana Kit. It stages the same source implementations as the optional Kit compatibility package. No package is published by staging.

| Export | Responsibility |
| --- | --- |
| /text | Bounded canonical Base58, Base64, Base64url and hex with optional native acceleration for supported formats, and strict UTF-8 that gives the same result on every engine |
| /binary | Compiled bounded binary layouts: integers through 256 bits and floats in either byte order, packed flags and addresses; selectable length prefixes, dependent lengths and remainder fields; custom absence markers and the fixed slots token accounts keep authorities in; tagged unions, TypeScript enums, tagged or nullable options, tuples, constants and padding; canonical collections, required sentinels, projected fields, one field encoded to the bytes it occupies, constants listed with their offsets, and a discriminator check that does not decode |
| /address | Canonical 32-byte Base58 address/lifetime codec |
| /keys | SHA-256, SHA-512, Ed25519 key pairs, signing and the validator's strict verification, keys prepared for repeated verification, program-derived addresses, Base58 signature text and key files as text, plus cooperative address searches without WebCrypto or bigint arithmetic |
| /webcrypto | The six SubtleCrypto methods Solana code calls, served from /keys: Ed25519 keys as `CryptoKey`-shaped objects in raw, spki, pkcs8 and JWK form, signing, the validator's strict verification, SHA-256 and SHA-512. Installed on a runtime whose `crypto.subtle` is missing or has no Ed25519, it stands where `@solana/webcrypto-ed25519-polyfill` and `@noble/ed25519` would, and can be removed again |
| /legacy | Prepared legacy/V0 wire compiler, lookup-table selection by wire cost and indexed packet inspection |
| /transaction | Kit-shaped transaction objects: compile, measure, encode, decode, decompile and compress by wire cost, with results identical to Kit 8.6.0 and no Kit import, and a running size for a message that grows an instruction at a time |
| /signers | Kit-shaped key pair and no-op signers, synchronous signing of compiled transactions, signing of a transaction message by the signers it carries, and verification of every signature against the message bytes |
| /v1 | Prepared V1 wire compiler, strict resource migration, indexed inspection and feature-evidence policy |
| /json | Lossless, bounded JSON codec |
| /rpc | Structural single-request RPC transport and optional streaming Fetch host |
| /rpc-api | The Solana RPC API in Kit's calling shape with Kit's result values: 54 typed methods and a generic request, default commitment, request coalescing, and responses read once from text into bigints and numbers |
| /accounts | Account reads through a compiled layout over any RPC object of that shape: decoded records, any number of addresses, single fields fetched as a byte range, and node-side filters written from the layout; and the rest of Kit's account package, parsed and Base58 answers, decoding through any decoder with the cause kept, and Kit's four checks |
| /sysvars | Kit's sysvar records, codecs and fetchers, with Kit's codes and contexts apart from a few refusals the adapter guide lists, and beyond them: slot history, slot hashes and stake history read in place without decoding or copying, several sysvars from one slot, epoch arithmetic, the rent-exempt minimum without a request, and what the removed `getStakeActivation` answered, worked out by the runtime's integer rule |
| /promises | Kit's `safeRace`, `getAbortablePromise` and `isAbortError`, with an abortable promise that leaves its signal when it settles, where Kit's keeps one listener for every call, and that rejects with an `AbortError` on a signal without `reason`, as React Native's, where Kit's rejects with `undefined` |
| /functional | Kit's `pipe`, typed as Kit types it |
| /programs | Program clients compiled from a definition held as data: instruction builders with account and argument defaults, identification and parsing by discriminator table, account types with reads and node-side selection, synchronous derived addresses, and program errors found in a failed transaction |
| /codama | Reads a Codama IDL into a program definition at run time, refusing by path what it cannot express |
| /solana-programs | System, Token, Token-2022, Associated Token, Compute Budget, Memo, Address Lookup Table and Stake as definitions written from their published IDLs at pinned commits, each compiled on first use |
| /plans | Instruction plans turned into transactions and run: Kit's plan and result objects, the same transactions as Kit's planner from a running size instead of a compile per question, planning without a promise, lookup tables and a compute unit budget while planning, and an executor with a concurrency bound, atomic groups and a plan for what is left after a failure |
| /resources | Estimate compute units and loaded account bytes by unsigned simulation, reserve space while packing and fill limits before signing |
| /offchain | Off-chain messages in Kit's version 0 and version 1 bytes and envelopes: built from text, signed by key pairs or message signers, verified in one call without WebCrypto, read whole and strictly |
| /introspection | Read a landed transaction in one pass from the base64, base58 or json encoding or from wire bytes: accounts with roles, Kit's walked instructions with their traces, the call tree from stack heights, and instructions named by program clients |
| /lookup-tables | Fetch address lookup tables by address or for a message, a transaction or a compiled message that references them, in parts of 100 held to one slot; the contents Kit returns and the addresses loadable now; decode a table account's bytes; decompile with tables fetched |
| /typed-signers | A proposal, not the network: SIMD-0759 typed signers at status Idea. ML-DSA-44 keys, signatures and verification as FIPS 204 specifies them, SHAKE, typed signer addresses, and V2 transactions measured, compiled, inspected, signed and verified. No `BigInt`, no WebCrypto, no dependency |
| /reactive | Stores for a user interface and what feeds them: a store around an action, around a stream, and around one read and one subscription kept in order by slot; a view that notifies only when its part changes; publishers, a demultiplexer and async iterables, one of them a request and a subscription read together in slot order. No `EventTarget`, `CustomEvent`, `AbortSignal.any` or `Promise.withResolvers` |
| /amounts | Amounts of SOL and tokens as whole numbers of their smallest unit, in Kit's fixed-point shape: exact text in and out, checked arithmetic for decimal and binary fractions, a share rounded once, a split that adds up, and bytes at any width |
| /confirmation | Send a signed transaction and follow it to a verdict over HTTP alone: one status request for everything pending, resending while the transaction can land, expiry reported only once it cannot, durable nonces, optional subscriptions from /realtime or Kit, and the function a plan executor runs to sign, send and confirm each transaction |
| /errors | Kit's 340 error codes under Kit's numbers, with no table of messages and no dependency: what a node reports for a transaction, an instruction or a JSON-RPC request as the code and context Kit gives it, errors that Kit's `isSolanaError` reads, an answer for a provider's own code, and a production build's message read back into a code and a context |
| /client | Clients grown from plugins in the shape of Kit's, taking Kit's plugins: extension that keeps getters, cleanups kept for each client so that disposing one leaves its sibling's alone, a list form that closes what was opened when a plugin fails, `getMinimumBalance` that learns the price of a byte from two answers, and `fetchAccounts` past 100 addresses |
| /realtime | Lossless subscription sessions, on-demand WebSocket pooling, heartbeat probes, a finalized account watch that resynchronizes after a gap, bounded consumer leases with individual and batched reads, explicit gap errors and a structural Kit subscriptions transport |

Use individual subpaths to avoid loading unrelated components. Both CommonJS and ESM have matching declarations. The root exports the same primitives. The optional Kit adapter retains its own signer type peer; this core never imports it.

```typescript
import { decodeArtemisAddress } from '@selenus/artemis-core/address';
import { prepareArtemisV1WithBudget } from '@selenus/artemis-core/v1';
import { artemisRpcJsonCodec } from '@selenus/artemis-core/json';
import { createArtemisRpcTransport, createArtemisFetchRpcHost } from '@selenus/artemis-core/rpc';

const host = createArtemisFetchRpcHost('https://your-trusted-rpc.example');
const transport = createArtemisRpcTransport(host, artemisRpcJsonCodec);
const plan = prepareArtemisV1WithBudget({ feePayer: decodeArtemisAddress(walletAddress), instructions });
const unsigned = plan.materialize(decodeArtemisAddress(blockhash), measuredConfig);
```

The example expects raw normalized instruction account/program keys and appropriate measured resource limits. Wire preparation produces fresh unsigned bytes; it does not verify signatures, account state, table/lifetime validity or on-chain delivery. Use a trusted host and re-sign after changing a message. The key and signing code is JavaScript: it takes care over secret-dependent memory access but cannot promise constant time, and it has had no independent audit. The Fetch host requires TextEncoder. It checks streamed responses within the byte budget and requires TextDecoder for those. Without a stream it checks the response after the platform has buffered and decoded it. The standalone runtime does not automatically replay requests.

This is an unpublished component set, not a drop-in replacement for all Kit exports, the complete generic codec API, wallet APIs or the complete upstream subscription API. Pinned fixture, isolated oracle, and package-isolation evidence does not substitute for upstream API, validator and device qualification. See the repository's adapter guide and parity matrix.

Use `asArtemisCodec` for fixed or variable composition and `offsetArtemisCodec` to customize the start and return positions within a byte view. The facade decodes a value at an offset; use the original compiled layout for exact-consumption validation and projected fields. The pinned Kit 8.6.0 contract places generated layouts inside Kit struct codecs through this facade and compares the bytes; a layout that ends in a remainder field needs the end of the input and is not composed that way.

For a local repository checkout with Node, npm and TypeScript installed, run bash tools/artemis-kit-adapter/verify.sh --offline for the offline package and core declaration gate. Upstream Kit qualification remains a separate full gate.

Run `node tools/artemis-kit-adapter/browser-check.cjs <absolute-browser-path>` with Chrome or Edge. This loads the staged ESM entry point from loopback, round-trips a binary record and verifies a signature with a disposable key. It uses a temporary browser profile.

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

Each worker draws seeds with Node's system randomness and computes addresses with the portable Artemis engine. The caller sees addresses in batch completion order. A key that is not extractable is found by stepping along the curve from one seed per 1,024 candidates: when the caller accepts an address the worker hands over the seed that walk began from, and the caller's thread walks it again to the same address and builds the key there. Such a key signs and can never be exported. For an extractable key only the matching seed crosses the worker boundary, and the caller derives the address again before returning the key. Other workers may finish an outstanding batch before dropping its seeds.

The pool accepts one search at a time. Pass a synchronous boolean predicate or trusted RegExp, optional `abortSignal`, `extractable` (default false) and `maxAttempts` (default one million across all workers). The worker count defaults to available parallelism capped at eight. A batch is 1,024 candidates, or 128 for an extractable key, unless `batchSize` (1 to 1,024) is given. Higher counts use more memory and CPU. The portable root import never starts workers.

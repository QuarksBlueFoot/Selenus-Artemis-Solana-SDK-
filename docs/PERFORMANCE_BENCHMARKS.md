# Performance benchmarks

Do not claim Artemis is faster, lighter, or more mobile-native than a named SDK without reproducible measurements. This document defines the benchmark evidence required for public performance claims.

## Required baselines

| Baseline | Use for |
| --- | --- |
| `@solana/web3.js` in React Native or Expo | JavaScript mobile client baseline |
| Solana Kit in React Native or Expo | Modern JavaScript client baseline |
| solana-kmp or Sol4k | Kotlin client baseline |
| Raw MWA clientlib flow | Wallet roundtrip baseline |
| Artemis native path | Target implementation |

Record exact package versions, device model, Android version, build type, network, RPC endpoint, and thermal state for every run.

## Metrics

| Metric | Measurement |
| --- | --- |
| Startup cost | Time from app launch to SDK initialized and ready for first RPC call |
| Transaction build time | Time to construct a common transfer, token transfer, and v0 ALT transaction |
| Serialization time | Time to serialize legacy and v0 transactions |
| Memory use | Peak Java/Kotlin heap and native heap after common wallet + tx flows |
| RPC latency overhead | Client overhead around a fixed RPC endpoint, excluding server latency where possible |
| WebSocket recovery | Time from network loss to resubscribed account/signature stream |
| Wallet roundtrip | Time from app request to wallet result for authorize, sign message, sign tx, and sign-and-send |
| Battery-sensitive loops | Allocations per repeated tx build and websocket event handling |

## Minimum benchmark table

| Operation | Baseline | Artemis | Device | Network | Runs | Result file |
| --- | --- | --- | --- | --- | --- | --- |
| SDK startup | TBD | TBD | TBD | N/A | TBD | TBD |
| Build SOL transfer | TBD | TBD | TBD | N/A | TBD | TBD |
| Build SPL transfer | TBD | TBD | TBD | N/A | TBD | TBD |
| Build v0 ALT tx | TBD | TBD | TBD | N/A | TBD | TBD |
| Serialize legacy tx | TBD | TBD | TBD | N/A | TBD | TBD |
| Serialize v0 tx | TBD | TBD | TBD | N/A | TBD | TBD |
| MWA authorize roundtrip | TBD | TBD | TBD | devnet | TBD | TBD |
| MWA sign tx roundtrip | TBD | TBD | TBD | devnet | TBD | TBD |
| WebSocket reconnect | TBD | TBD | TBD | devnet | TBD | TBD |

`TBD` means no public performance claim should be made for that row.

## Recorded JavaScript results against Solana Kit 8.6.0

These are desktop Node results for the staged JavaScript packages. They do not fill any row of the table above: no device, browser, release app build or Kotlin baseline is involved, and the mobile rows stay `TBD`. The same benchmarks on Hermes on a phone are [recorded below](#recorded-results-on-a-device-hermes-on-a-solana-seeker).

| Area | Workload | Result (Artemis against Kit 8.6.0) | Runtime |
| --- | --- | --- | --- |
| Transaction compile | Legacy transfer; V0 swap, 26 accounts, 3 tables; V1 batch, 40 accounts | 1.85 / 157.9 µs; 9.15 / 490.2 µs; 23.2 / 1178.8 µs | Node 26.15.0 |
| Transaction compile, heap per call | Same three messages | 2.8 KB / 185 KB; 16 KB / 537 KB; 23 KB / 1.4 MB | Node 26.15.0 |
| Transaction decode | Same three messages | 2.07 / 23.5 µs; 7.02 / 102.2 µs; 3.67 / 36.2 µs | Node 26.15.0 |
| Message decompile | Same three messages | 4.83 / 54.1 µs; 13.0 / 189.8 µs; 37.4 / 557.4 µs | Node 26.15.0 |
| Lookup compression | V0 swap | 5.97 / 14.65 µs; 640 / 643 bytes from 1,068 | Node 26.15.0 |
| Account layout decode | Token account with addresses, 165 bytes; same with raw keys; metadata record, 271 bytes | 1.41 / 18.6 µs; 0.510 / 3.56 µs; 2.40 / 26.2 µs | Node 26.15.0 |
| Account layout encode | Same three records | 0.993 / 37.6 µs; 0.512 / 1.82 µs; 2.74 / 53.8 µs | Node 26.15.0 |
| Account layout decode, heap per call | Same three records | 2.3 KB / 31 KB; 1.4 KB / 7.6 KB; 3.6 KB / 44 KB | Node 26.15.0 |
| One field from a token account | Artemis projected read; Kit u64 decoder positioned by hand; Kit full decode | 0.041 µs; 0.257 µs; 18.1 µs | Node 26.15.0 |
| Keys and addresses | Key pair from a seed; signer from a 64-byte secret key; associated token address | 32.1 / 65.4 µs; 32.3 / 186 µs; 8.3 / 213 µs | Node 26.15.0 |
| Signing | 200-byte message; 1,200-byte message; compile and sign a transfer message | 36.0 / 35.2 µs; 50.4 / 37.1 µs; 36.6 / 133 µs | Node 26.15.0 |
| Signature verification, 200-byte message | Once, from an address; Kit holding an imported key; a prepared verifier against Kit holding an imported key; 20 signatures of one key from its address | 85.8 / 112 µs; 84.8 / 86.3 µs; 43.9 / 88.4 µs; 1,119 / 1,784 µs | Node 26.15.0 |
| Kit's key functions over a replaced SubtleCrypto: Artemis / Kit's Ed25519 polyfill | `signBytes`, 200 bytes; `verifySignature` with a key in hand; from one address repeatedly; `generateKeyPairSigner`; sign a transfer message with its signers | 35.9 / 225 µs; 46.8 / 799 µs; 62.1 / 837 µs; 40.1 / 131 µs; 103 / 324 µs | Node 26.15.0 |
| RPC API call, no socket | `getBalance`; `getMultipleAccounts`, 100 accounts; `getTransaction`; `getProgramAccounts`, 1,000 parsed accounts | 2.32 / 5.29 µs; 167 / 718 µs; 65.9 / 289 µs; 3,428 / 14,525 µs | Node 26.15.0 |
| Account read, no socket | 100 token accounts fetched and decoded; 100 balances, projected against whole accounts | 373 / 2,178 µs; 198 / 845 µs | Node 26.15.0 |
| Program client | Build System `transferSol`; read a Token `transferChecked` back; identify and read 27 Token instructions; decode a token account | 1.51 / 2.67 µs; 0.55 / 1.80 µs; 14.0 / 268 µs; 1.10 / 14.1 µs | Node 26.15.0 |
| Transaction planning | 200 token transfers in order; 1,000 in any order; 1,000 in any order in V1 messages; 100,000 bytes through a packer | 0.086 / 53.1 ms; 1.12 / 15,858 ms; 2.14 / 1,346 ms; 0.168 / 14.0 ms | Node 26.15.0 |
| Reading a landed transaction | `getTransaction` response to walked instructions: legacy transfer from base64; V0 swap with 12 invoked instructions from base64; the same from json; V1 swap from base64 | 4.11 / 47.9 µs; 21.8 / 280 µs; 12.9 / 56.0 µs; 28.2 / 195 µs | Node 26.15.0 |
| Lookup tables | Decode a table of 256 addresses from its 8,248 bytes, against Kit's codecs; read 30 fetched tables from a parsed answer; read 3 | 86.6 / 1,190 µs; 1.40 / 7.90 µs; 0.27 / 0.58 µs | Node 26.15.0 |
| ML-DSA-44 for the proposed typed signers, against `@noble/post-quantum` 0.8.0 and Node's OpenSSL, not Kit, which has none | Key pair from a seed; sign 256 bytes; verify from the public key; verify with a prepared key | 96.2 / 110 / 60.5 µs; 194 / 339 / 265 µs; 94.0 / 108 / 67.1 µs; 22.5 / none / 60.7 µs | Node 26.15.0 |
| Reactive stores | 1,000 values: publish to one subscriber; a stream store; an account tracked by slot; read with `for await` | 8.8 / 54.5 µs; 63.5 / 88.3 µs; 83.0 / 113 µs; 96.8 / 177 µs | Node 26.15.0 |
| Amounts | 200 values: SOL from text; 99.5% of an amount; the total; a u64 amount from bytes | 17.5 / 40.9 µs; 7.31 / 20.8 µs; 1.28 / 9.89 µs; 8.15 / 67.4 µs | Node 26.15.0 |
| Errors and clients | A failed preflight with 20 log lines read into a coded error; a client from five plugins with cleanups, made and disposed; twelve account sizes priced, in requests to the node | 6.26 / 9.75 µs; 6.67 / 15.6 µs; 2 / 12 requests | Node 26.15.0 |
| Sysvars | Decode 64 clocks; slot history; the 512 slot hashes; whether one slot had a block, where Kit decodes the account to answer; encode the 512 entries of stake history | 3.30 / 116 µs; 85.5 / 4,829 µs; 187 / 2,664 µs; 0.101 / 4,797 µs; 29.4 / 485 µs | Node 26.15.0 |
| Promises | A race against a promise that never settles; an abortable promise on one signal kept for 20,000 calls, its time and the bytes it leaves per call | 0.347 / 0.615 µs; 0.964 / 55.3 µs; 1.8 / 811 bytes | Node 26.15.0 |
| JSON parse | Four RPC responses, 124 to 46,415 bytes | 3.5 to 7.5 times faster | Node 22.16.0 and 26.15.0 |
| JSON encode | Same responses | 1.06 to 2.2 times faster; the two narrowest margins are a tie | Node 22.16.0 and 26.15.0 |
| Base58 | 32, 64, 1232 and 4096 bytes, both directions | 1.8 to 41 times faster | Node 22.16.0 and 26.15.0 |
| Subscriptions | 1,024 loopback notifications to 1, 16 and 64 consumers | 1.9 to 4.2 times faster; 1.25 to 5.0 times with Kit's API on top | Node 22.16.0 and 26.15.0 |

Conditions and limits:

- One Intel Core i9-13900K desktop on Windows 11, one run per Node version, taken while the machine was short of memory.
- Every benchmark checks that both sides return equal results before timing.
- Kit's transaction times varied widely between runs, so ratios are indicative. Transaction encode is dominated by one buffer allocation and is the noisiest figure; it is left out of the table.
- Heap per call is V8's allocated-bytes counter. It excludes array-buffer backing stores above 64 bytes and is not available on Node 22.
- Kit's default subscriptions client uses the `ws` package on Node; Artemis uses the runtime's built-in WebSocket. The socket implementation is part of that difference.
- The account layout rows were taken again on December 14, 2026 on the same machine with nothing else running, after layouts of one width gained a single-walk encode. Kit's side is the codec composition written in `bench-layout.cjs`, not a generated program client. Most of the gap on records with addresses is Base58; the raw-key record is the layout engine alone. In an earlier run under load Kit's Base58 samples spread widely (35 to 68 µs for one operation), so these ratios are ranges too. Node 22.16.0 figures are in the [adapter guide](../tools/artemis-kit-adapter/README.md#layout-benchmark-against-kit).
- The key rows compare pure JavaScript with Kit's calls into the platform's native Ed25519, awaited one at a time, and were taken again on December 17, 2026, after the key code was reworked for an engine that interprets bytecode (field carries in one chain, a table read by multiplying, hashes with their state in variables; the written-out point steps are chosen only on Hermes). Before that, the same day, the field had gone from fifteen limbs to thirteen, a plain check had replaced the challenge with two scalars of half the length, and signatures had stopped taking a chain of squarings. One signature of 200 bytes now takes about Kit's time (2% more on Node 26.15.0, 12% less on Node 22.16.0); at 1,200 bytes Kit is 1.2 to 1.4 times faster. One verification is faster than Kit's even when Kit holds an imported key (84.8 µs against 86.3 µs on Node 26.15.0), and Artemis is well ahead where Kit's cost is reaching the primitive: key import, address derivation, and signing a message that must first be compiled. `createArtemisVerifier` checks in 43.9 µs against 88.4 µs once the verifier's table is complete, which takes six checks. Kit's key import took 608 µs on Node 22.16.0 and 65.4 µs on Node 26.15.0, so that row depends on the runtime. Node 22.16.0 figures are in the [adapter guide](../tools/artemis-kit-adapter/README.md#key-benchmark-against-kit).
- The SubtleCrypto row times Kit's own functions and changes only what answers `crypto.subtle`: Artemis's /webcrypto, or `@solana/webcrypto-ed25519-polyfill` 8.6.0 with `@noble/ed25519` 3.3.0 installed over a host made to refuse Ed25519. It is the comparison for a runtime with no Ed25519 of its own, taken on Node on December 17, 2026, not on such a runtime. The host's native path is a third column in the adapter README: it signs in 36.5 µs against 35.9 µs here and verifies an address it has not seen in 113 µs against 106 µs, so this JavaScript is now level with it or ahead in every row but loading 32 private key bytes on Node 26.15.0; it is still left in place where it exists, because it keeps keys out of reach of JavaScript. The polyfill is faster in one row, `generateKeyPair` alone (4.94 µs against 33.7 µs), because it derives the public key later. Node 22.16.0 figures are in the same table.
- The RPC API rows time a call from the method to the caller's values over a host that answers prepared text. Kit's side is `createSolanaRpcFromTransport` over a transport using Kit's own bigint writer and parser. Request coalescing is off on the Artemis side, as it is absent on Kit's here. No network time is included, and on a real request it usually exceeds these figures. Node 22.16.0 figures and Kit's API on the Artemis transport are in the [adapter guide](../tools/artemis-kit-adapter/README.md#rpc-api-benchmark-against-kit).
- The program client row compares clients compiled from data with the generated `@solana-program/token` 0.18.0 package on Kit 8.6.0, results asserted equal first. The identification figure is one pass over 27 instructions; the generated function compares the data with each discriminator in turn. Compiling the Token client from its definition, paid once, took 147 µs. Node 22.16.0 figures, Token-2022 and source sizes are in the [adapter guide](../tools/artemis-kit-adapter/README.md#program-client-benchmark-against-generated-clients).
- The transaction planning row gives both planners the same instruction plan and message factory, and the two transaction plans are asserted deeply equal before timing. Kit compiles a message each time it asks whether an instruction fits, and offers an unordered instruction to every open transaction; Artemis keeps a running size. Medians of nine samples, with one plan per sample on Kit's slowest rows and other programs running on the machine. Node 22.16.0 figures are in the [adapter guide](../tools/artemis-kit-adapter/README.md#plan-benchmark-against-kit).
- The errors and clients row is `bench-errors.cjs`, with Kit in a development build; against a production build of Kit, which writes no sentence, the preflight figure is 7.04 / 14.8 µs. On Node most of an error's cost on either side is the engine making the `Error` and capturing its stack a second time, and one row's samples spread by a third or more: Artemis is ahead in every conversion on Node 26.15.0, the conversions on Node 22.16.0 are not told apart by the run, and recognising an error by its code is level. The request count is the figure that matters in that row: a node prices an account by a rule, the client learns the rule from two answers, and tests each answer against it.
- The sysvars row is `bench-sysvars.cjs`, taken on December 18, 2026. Kit has no reader, so its side of a question decodes the account and searches the record, as an application using Kit does; Artemis reads the answer from the account's bytes. Decoding a record is 14 to 61 times faster on Node 26.15.0 and 20 to 68 times on Node 22.16.0, encoding 4.7 to 17 times on Node 26.15.0 and 4.4 to 17 times on Node 22.16.0. Every row and the Node 22.16.0 figures are in the [adapter guide](../tools/artemis-kit-adapter/README.md#sysvars-benchmark-against-kit).
- The promises row is `bench-promises.cjs`, taken on December 18, 2026 under `--expose-gc`. On a signal kept for every call, Kit's abortable promise leaves its listener and the promise behind it, about 0.8 KB a call, and Node's `addEventListener` walks the listeners already on the signal before adding one, so each call costs more than the one before: 4.84 µs a call over 2,000 calls and 55.3 µs over 20,000 on Node 26.15.0, 9.52 and 77.9 µs on Node 22.16.0. Artemis's listener leaves when its promise settles, and its calls cost 1.27 µs over 2,000 calls and 0.964 µs over 20,000 on Node 26.15.0, 2.61 and 2.96 µs on Node 22.16.0. With a signal of its own for each call the two are close, 1.40 against 1.35 µs on Node 26.15.0: taking the listener off costs about what Artemis's faster race saves. `Promise.race` keeps 257 bytes of every race on Node 26.15.0 and 313 on Node 22.16.0; neither library's race keeps any. Every row is in the [adapter guide](../tools/artemis-kit-adapter/README.md#promises-benchmark-against-kit).
- Raw samples and source hashes: [bench-kit-results.json](../tools/artemis-kit-adapter/bench-kit-results.json). Harnesses: `bench-transaction.cjs`, `bench-layout.cjs`, `bench-keys.cjs`, `bench-webcrypto.cjs`, `bench-errors.cjs`, `bench-rpc-api.cjs`, `bench-programs.cjs`, `bench-plans.cjs`, `bench-introspection.cjs`, `bench-lookup-tables.cjs`, `bench-rpc-json.cjs`, `bench-text.cjs`, `bench-realtime.cjs`, `bench-sysvars.cjs` and `bench-promises.cjs` under [tools/artemis-kit-adapter](../tools/artemis-kit-adapter/). Reproduce with `ARTEMIS_BENCHMARK=1 bash tools/artemis-kit-adapter/verify.sh`.
- The address search row is `bench-grind.cjs`: both libraries search until the same candidate index, 4,096, for a key that is not extractable. Artemis steps along the curve from one seed; Kit generates a key pair per candidate. On Node 22.16.0 the medians of nine rounds were 3.32 ms and 81.3 ms, on Node 26.15.0 3.86 ms and 42.5 ms (December 17, 2026, after the key code was reworked). For an extractable key, where Artemis generates a key pair per candidate too, Kit is faster: 83.5 ms against 121 ms on Node 22.16.0 and 42.9 ms against 113 ms on Node 26.15.0. Samples: [bench-grind-results.json](../tools/artemis-kit-adapter/bench-grind-results.json).

Acceptable wording from these results: "faster than Kit 8.6.0 in these desktop Node benchmarks". Not acceptable: any statement from these rows about phones, React Native, battery, or Kit in general.

## Recorded results on a device: Hermes on a Solana Seeker

The same JavaScript benchmarks ran on a Solana Mobile Seeker (MediaTek MT6878, Android 16), first on December 14, 2026, on the Hermes library React Native 0.86.3 ships (250829098.0.17), from bytecode built the way a React Native release build builds it. The transaction, Base58, layout, RPC, landed-transaction and lookup table rows were taken again on December 16 and 17, after the 32-byte address conversion was rewritten for this engine, and the key rows on the evening of December 17, after the key code was reworked for it. The sysvars and promises benchmarks were added on December 18 and ran that day. Kit is 8.6.0's React Native build with the `TextDecoder` polyfill it needs there. Both sides returned equal results before timing.

| Area | Workload | Artemis | Kit 8.6.0 | Kit / Artemis |
| --- | --- | ---: | ---: | ---: |
| Transactions | Compile a legacy transfer | 22.1 µs | 1.93 ms | 87.2 |
| | Compile a V0 swap with three lookup tables | 112 µs | 9.18 ms | 81.8 |
| | Compile a twelve-instruction V1 batch | 303 µs | 24.8 ms | 82.1 |
| | Measure the same V1 batch | 48.2 µs | 24.9 ms | 517 |
| | Decode a V0 swap | 6.56 µs | 3.03 ms | 462 |
| Base58 | 32-byte key to text | 4.54 µs | 302 µs | 66.5 |
| | 64-byte signature to text | 60.7 µs | 1.24 ms | 20.4 |
| | 1,232-byte transaction to text | 12.0 ms | 3.53 s | 295 |
| | 4,096-byte transaction to text | 127 ms | 124 s | 981 |
| Account layouts | Decode a 165-byte token account | 17.8 µs | 925 µs | 52.1 |
| | Encode the same account with raw keys | 7.75 µs | 11.8 µs | 1.52 |
| RPC API | `getBalance` | 38.7 µs | 76.1 µs | 1.97 |
| | `getProgramAccounts`, 1,000 parsed token accounts | 73.7 ms | 2.51 s | 34.1 |
| | `getSignaturesForAddress`, 1,000 signatures | 28.8 ms | 605 ms | 21.0 |
| Transaction plans | 200 token transfers in order | 0.93 ms | 1.80 s | 1,941 |
| Reading a landed transaction | V0 swap with 12 invoked instructions, from base64 | 496 µs | 14.6 ms | 29.5 |
| | The same swap from json | 278 µs | 1.88 ms | 6.7 |
| Lookup tables | Decode a table of 256 addresses from its bytes | 1.24 ms | 77.3 ms | 62.5 |
| | Read 30 fetched tables from a parsed answer | 51.4 µs | 76.9 µs | 1.50 |
| | Read 3 fetched tables from a parsed answer | 12.0 µs | 17.0 µs | 1.42 |
| ML-DSA-44, against `@noble/post-quantum` 0.8.0 (December 16, 2026) | Key pair from a 32-byte seed | 6.90 ms | 8.91 ms | 1.29 |
| | Sign 256 bytes | 13.0 ms | 29.6 ms | 2.27 |
| | Verify from the public key's bytes | 6.92 ms | 9.44 ms | 1.36 |
| | Verify with the key prepared once | 1.32 ms | | |
| Reactive stores, 1,000 values (December 16, 2026) | A stream store with one listener | 485 µs | did not start | |
| | An account read once and watched, by slot | 1.22 ms | did not start | |
| Amounts, 200 values | SOL from text | 298 µs | 3,129 µs | 10.5 |
| | An amount in SOL at a price in SOL | 602 µs | 3,988 µs | 6.63 |
| | A u64 amount from bytes | 149 µs | 278 µs | 1.86 |
| Errors and clients, Kit as its production build (December 16, 2026) | An instruction's custom error read from a node's answer | 7.80 µs | 12.6 µs | 1.62 |
| | A failed preflight with 20 log lines read into an error | 21.6 µs | 57.7 µs | 2.67 |
| | A client from five plugins with cleanups, made and disposed | 23.5 µs | 57.2 µs | 2.43 |
| | Twelve account sizes priced from a new client, 2 requests against 12 | 43.5 µs | 89.2 µs | 2.05 |
| Keys (no Kit column), evening of December 17, 2026 | Key pair from a 32-byte seed | 0.85 ms | | |
| | Sign 200 bytes | 1.04 ms | | |
| | Verify 200 bytes | 2.28 ms | | |
| | Verify 200 bytes with a prepared verifier | 1.28 ms | | |
| | Search 256 candidate addresses for a key that is not extractable | 7.58 ms | | |
| Sysvars (December 18, 2026) | Decode 64 clocks | 80.7 µs | 487 µs | 6.04 |
| | Decode slot history | 2.31 ms | 21.2 ms | 9.16 |
| | Decode the 512 slot hashes | 2.62 ms | 156 ms | 59.5 |
| | Whether one slot had a block, where Kit decodes the account to answer | 1.73 µs | 20.6 ms | 11,911 |
| | One slot's hash, the same way | 6.97 µs | 155 ms | 22,262 |
| | Encode the 512 entries of stake history | 495 µs | 2.31 ms | 4.66 |
| Promises (December 18, 2026) | A race against a promise that never settles | 6.25 µs | 10.1 µs | 1.62 |
| | An abortable promise with a signal of its own | 11.8 µs | 15.4 µs | 1.30 |
| | An abortable promise on one signal kept for 2,000 calls | 10.0 µs | 34.7 µs | 3.47 |
| | The same signal kept for 20,000 calls; Kit leaves 584 bytes a call on it, Artemis none | 10.7 µs | 226 µs | 21.1 |

What these rows do and do not show:

- They do not fill the table of required baselines above. The process is a shell process running the Hermes library, not a release application: no startup, no React Native bridge, no UI thread, no wallet, no network. Those rows stay `TBD`.
- The transaction, Base58, layout, landed-transaction and lookup table rows were taken again after the 32-byte address conversion was written out as fixed sums for this engine, where it had looped over tables of constants: 13.4 µs became 4.2 µs to decode an address and 13.5 µs became 4.4 µs to encode one. Before that the same rows read 52.0 µs, 236 µs and 694 µs for the three compiles, 16.0 µs to decode the V0 swap, 46.7 µs to decode the token account, 720 µs and 487 µs for the landed swap, and 3.61 ms and 57.5 µs for the lookup tables, which also gained a fetch that is one request and one step. Kit's medians moved by less than three percent in the transaction, Base58, layout, landed-transaction and lookup table runs.
- One device, and one run behind each figure. The transaction, Base58 and layout benchmarks also ran on December 14, with the code before the changes described here; that day the transaction and Base58 benchmarks ran twice, with figures within one percent of each other. The battery reported 21 to 34 °C across the runs, on USB power. Medians of 15 samples, except Base58 (seven, and three for the two transaction sizes, where one Kit conversion is one sample), plans (five, one Kit plan per sample), and the landed-transaction, lookup table, ML-DSA-44, reactive, amounts, errors, sysvars and promises rows (nine).
- The layout rows with raw keys were first taken twice. In the first run, Kit was faster on one kind of row: encoding a record that holds raw keys, 11.9 µs against 13.6 µs, and 10.7 µs against 13.9 µs into a caller's buffer. The layout engine checked a value in one walk and wrote it in a second, and read each field's property descriptor in both. A layout of one width is now checked and written in a single walk, and the same rows measured 7.95 µs against 11.9 µs and 7.74 µs against 10.6 µs in the second.
- The errors and clients rows are from a second version of the code. In the first, measured the same day against Kit's development build, Kit was faster on the failed preflight, 44.5 µs against 46.2 µs, and Artemis was ahead on the other rows by less than it is now. Most of an error's time on Hermes was its message: the iterators behind `for...of` and destructuring, property descriptors, and a sentence worked out of the code's name for every error. Against Kit's development build the four rows now measure 8.08 / 21.5, 21.7 / 45.2, 23.0 / 57.7 and 44.3 / 87.8 µs. Hermes has no `Symbol.dispose`; the benchmark installs it for both libraries, because without it Kit files a client's cleanup under the text key `undefined`. The battery reported 23 to 26 °C during these runs.
- Kit's Base58 codec goes through `BigInt`, which is slow on Hermes; that is most of its cost in the Base58, token account and RPC rows with many addresses, and in the slot hashes, about 0.3 ms for each of 512 hashes.
- The sysvars and promises rows are medians of nine samples, taken at 22 °C, from bundles whose benchmark file and Kit's modules run strict, as Node and Metro run them. The bundles of the earlier rows ran those two in sloppy mode, because the bundler wrote the file's directive where it is not one; Artemis's modules kept their own. All 17 sysvars rows are in the [adapter guide](../tools/artemis-kit-adapter/README.md#sysvars-on-hermes). The promises rows use as the signal the `abort-controller` package React Native installs, which also walks its listeners on every add: on a signal kept for 20,000 calls Kit's calls held 11.7 MB and Artemis's nothing, and `Promise.race` kept 238.6 bytes of each race. They are in the [adapter guide](../tools/artemis-kit-adapter/README.md#promises-on-hermes).
- Three of the six plan workloads were not measured, because Kit's side did not finish within 40 minutes with all six.
- Kit's reactive stores did not start on this engine, which has no `EventTarget`; an application that installs polyfills for it, `CustomEvent`, `AbortSignal.any` and `Promise.withResolvers` would get a figure that depends on them.
- The ML-DSA-44 rows compare with `@noble/post-quantum`, not Kit: Kit has no post-quantum signatures. They measure a proposal, SIMD-0759 at status Idea, that no cluster accepts.
- There is no Kit column for keys: Kit signs through WebCrypto, which Hermes does not have, and its figure would be that of whichever polyfill an application installs. The key rows are from the evening of December 17, 2026, after the key code was reworked for an engine that interprets bytecode: field carries in one chain, point steps with every field step written into them (chosen only where Hermes runs), a table read by multiplying, and hashes that keep their state in variables. Measured the same evening, the code of that morning took 1.34 ms for a key pair, 1.57 ms to sign, 3.24 ms to verify and 1.79 ms with a prepared verifier; on December 14 signing took 1.95 ms and verifying 5.98 ms. The address search took 13.1 ms on December 16. The written-out code makes the key module larger: 129 KB of Hermes bytecode where it was 77 KB.
- All rows, the test results on the device and the method are in the [adapter guide](../tools/artemis-kit-adapter/README.md#measured-on-a-phone-hermes-on-a-solana-seeker). Raw samples: [hermes/results](../tools/artemis-kit-adapter/hermes/results/). Harness: [hermes](../tools/artemis-kit-adapter/hermes/README.md); reproduce with `bash tools/artemis-kit-adapter/hermes/device.sh bench <name> --kit`.

Acceptable wording from these results: "faster than Kit 8.6.0 on Hermes on one Seeker, outside an application, in these benchmarks", with the losing row named when layouts are mentioned. Not acceptable: any statement about application startup, frame times, battery, iOS, or Kit in general.

## Methodology rules

1. Run release builds for app-level benchmarks.
2. Warm up each operation before measuring.
3. Use at least 30 measured iterations for CPU-only microbenchmarks.
4. Use at least 10 measured iterations for wallet flows because they include human or wallet UI delays.
5. Separate client overhead from RPC/network latency when possible by measuring with a fixed local or controlled endpoint.
6. Publish raw result files and benchmark harness code with the claim.
7. Do not compare debug JavaScript bundles against release Kotlin binaries.
8. Do not mix emulator and physical-device results in the same table.

## Claim policy

- "Mobile-first" is acceptable as architecture language when it refers to Kotlin, coroutines, lifecycle-aware sessions, and low-dependency module design.
- "Faster than web3.js", "lower memory", or similar comparative claims require the table above to be filled for the exact baseline version.
- If only one device was tested, say so.
- If a result depends on wallet behavior, name the wallet and version.

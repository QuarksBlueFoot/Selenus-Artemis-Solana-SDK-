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

These are desktop Node results for the staged JavaScript packages. They do not fill any row of the table above: no device, Hermes, browser, release app build or Kotlin baseline is involved, and the mobile rows stay `TBD`.

| Area | Workload | Result (Artemis against Kit 8.6.0) | Runtime |
| --- | --- | --- | --- |
| Transaction compile | Legacy transfer; V0 swap, 26 accounts, 3 tables; V1 batch, 40 accounts | 1.85 / 157.9 µs; 9.15 / 490.2 µs; 23.2 / 1178.8 µs | Node 26.15.0 |
| Transaction compile, heap per call | Same three messages | 2.8 KB / 185 KB; 16 KB / 537 KB; 23 KB / 1.4 MB | Node 26.15.0 |
| Transaction decode | Same three messages | 2.07 / 23.5 µs; 7.02 / 102.2 µs; 3.67 / 36.2 µs | Node 26.15.0 |
| Message decompile | Same three messages | 4.83 / 54.1 µs; 13.0 / 189.8 µs; 37.4 / 557.4 µs | Node 26.15.0 |
| Lookup compression | V0 swap | 5.97 / 14.65 µs; 640 / 643 bytes from 1,068 | Node 26.15.0 |
| JSON parse | Four RPC responses, 124 to 46,415 bytes | 3.5 to 7.5 times faster | Node 22.16.0 and 26.15.0 |
| JSON encode | Same responses | 1.06 to 2.2 times faster; the two narrowest margins are a tie | Node 22.16.0 and 26.15.0 |
| Base58 | 32, 64, 1232 and 4096 bytes, both directions | 3.9 to 38 times faster | Node 22.16.0 and 26.15.0 |
| Subscriptions | 1,024 loopback notifications to 1, 16 and 64 consumers | 1.9 to 4.2 times faster; 1.25 to 5.0 times with Kit's API on top | Node 22.16.0 and 26.15.0 |

Conditions and limits:

- One Intel Core i9-13900K desktop on Windows 11, one run per Node version, taken while the machine was short of memory.
- Every benchmark checks that both sides return equal results before timing.
- Kit's transaction times varied widely between runs, so ratios are indicative. Transaction encode is dominated by one buffer allocation and is the noisiest figure; it is left out of the table.
- Heap per call is V8's allocated-bytes counter. It excludes array-buffer backing stores above 64 bytes and is not available on Node 22.
- Kit's default subscriptions client uses the `ws` package on Node; Artemis uses the runtime's built-in WebSocket. The socket implementation is part of that difference.
- Raw samples and source hashes: [bench-kit-results.json](../tools/artemis-kit-adapter/bench-kit-results.json). Harnesses: `bench-transaction.cjs`, `bench-rpc-json.cjs`, `bench-text.cjs` and `bench-realtime.cjs` under [tools/artemis-kit-adapter](../tools/artemis-kit-adapter/). Reproduce with `ARTEMIS_BENCHMARK=1 bash tools/artemis-kit-adapter/verify.sh`.

Acceptable wording from these results: "faster than Kit 8.6.0 in these desktop Node benchmarks". Not acceptable: any statement about phones, React Native, battery, or Kit in general.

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

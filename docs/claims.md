# Claim audit

Use this table when writing README copy, release notes, marketing copy, or Maven descriptions. Claims must stay tied to evidence.

| Claim | Status | Evidence | Allowed wording | Avoid |
|---|---|---|---|---|
| Artemis offers Sol4k migration | Partial for 0.9.0 | `Sol4kTransportParityTest`, earlier compat tests and API snapshot | "migration surface for supported Sol4k APIs" | "complete Sol4k 0.9.0 parity" |
| Native V1 and adaptive planning | Implemented in development source | `TransactionProfileTest`, `TransactionPlannerTest` | "development source includes V1 and structural planning" | "published V1 support in earlier releases" |
| V1 measurement efficiency | Isolated JVM algorithm results only | Randomized layout and cached-union checks; scoped allocation/time harnesses | "structural measurement avoids compiled indexes and cached unions avoid accepted-prefix rescans" | "less memory across the SDK" or "proven faster than Kit or sol4k" |
| RPC 2.0 readiness | Split-service routing implemented in development source; integration pending | `Rpc2RoutingTest`, official December 2026 service partition | "configurable account, history and live routes with observed method support" | "certified RPC 2.0 compatibility" or "guaranteed full index coverage" |
| Resource-aware planning | Implemented; isolated arithmetic and lookup checks passed | `PlanResourcesTest`, `InstructionResourceProfilesTest`, planner and generated-client fixtures | "explicit estimated compute and loaded-account packing constraints" | "automatically knows program execution cost" or "eliminates simulation" |
| Bounded account-aware execution | Implemented; isolated JVM checks passed | `PlanSchedulingTest` | "configurable client-side admission and dependency-aware execution" | "guarantees conflict-free validator execution" or "proven faster on mainnet" |
| RPC envelope integrity | Implemented; integration tests pending | `RpcEnvelopeTest`, `RpcConfirmTest`, `TxEnginePipelineTest` | "strict native response correlation and uncertain-send recovery" | "every RPC provider certified" |
| Submission recovery and RPC deadlines | Implemented; isolated state and deadline tests passed | `SubmissionRecoveryTest`, `RpcRequestOptionsTest`, pipeline and HTTP integration tests | "native transaction engine preserves uncertain IDs; JVM request options scope deadlines and retry budgets" | "guaranteed exactly-once execution" or "all senders are replay-safe" |
| Historical inspection | Implemented; isolated account-layout checks passed | `HistoricalTransactionReaderTest` | "native signed-message verification and receipt-based historical account resolution" | "cryptographic proof of on-chain inclusion or RPC metadata authenticity" |
| Contextual reads | Implemented; isolated floor checks passed | `RpcReadContextTest` | "preserves provider-reported slots and checks minimum context locally" | "guaranteed globally fresh or complete account state" |
| Artemis outperforms other SDKs | Not established | Requires matched, reproducible benchmark results | "designed to reduce serialization and RPC work" | "fastest SDK" |
| Kit integration | Partial | Native compiled-message signers, 15 Node contracts, standalone staging and offline installation; Android and upstream type qualification pending | "standalone Kit signer adapter has no runtime npm dependencies and requires a trusted bridge" | "official Kit integration" or "complete Kit replacement" |
| Shared MWA dependency boundary | Implemented; declared project graph checked | Source closure 14 to 1 for native walletlib; resolved guard in CI | "wallet-role runtime no longer depends on the dapp client or RPC/NFT modules" | "92.9% smaller APK" or "all external dependencies removed" |
| Artemis replaces SolanaKT / solana-kmp app-side primitives | Mostly yes | `artemis-solana-kmp-compat` API snapshot and tests | "solana-kmp-style migration path" | "full upstream fork replacement" |
| Artemis replaces Solana Mobile Stack | No | SMS includes platform protocols, wallet approval UX, and Seed Vault custody | "complements Solana Mobile Stack" | "replaces SMS" |
| Artemis supports Mobile Wallet Adapter | Native protocol implementation and scoped compatibility; external-wallet qualification pending | native MWA modules, compatibility tests, API snapshots, isolated local transport checks | "native MWA integration with standard local association roles and bounded transport" | "complete MWA parity" or "fixes every wallet bug" |
| Artemis replaces Seed Vault | No | Seed Vault is a platform custody service | "uses Seed Vault through native and compat APIs" | "bypasses Seed Vault" |
| Artemis supports Token-2022 | Yes for shipped extensions | Token-2022 tests and TLV/zero-copy views | "supports Token-2022 flows including transfer hooks and TLV extension views" | "complete confidential transfer replacement" |
| Codama/Hopper client generation | Implemented fixed-width Codama 1.x subset; seven generator tests passed | `tools/artemis-codegen/tests/test_codegen.py`, `GeneratedClientTest` | "native Kotlin generation for supported fixed layouts" | "complete Codama or Hopper manifest parity" |
| Borrowed account state | Implemented; isolated wire and base-token checks passed | `TokenStateViewsTest`, `Token2022TlvTest` | "bounded borrowed reads with explicit ownership and exact unsigned amounts" | "zero allocations across all RPC decoding" |
| Unsigned account values | Implemented; full qualification pending | `UnsignedAccountModelsTest`, `Sol4kTransportParityTest` | "lossless u64 account and token numeric APIs" | "complete unsigned coverage across every RPC method" |
| Artemis supports Metaplex | Selected flows | NFT/DAS/Candy Machine bridge tests | "selected Metaplex, DAS, cNFT, and Candy Machine flows" | "full Metaplex replacement" |
| Artemis replaces `multimult` Base58 imports | Yes for Base58 | `artemis-multimult-compat` tests and API snapshot | "source-compatible Base58 shim for multimult" | "complete multimult multibase implementation" |
| Artemis is Maven-ready | Local staging configured; current build unqualified | root publish config, `artemis-bom`, local staging script | "development artifacts prepared for local staging" | "new version published" |

## Required wording

Lead with: "Artemis is a mobile-first Kotlin Solana SDK that consolidates app-side Solana client dependencies."

Always include: "Artemis uses Mobile Wallet Adapter and Seed Vault; it does not replace Solana Mobile platform primitives."
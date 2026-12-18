# Parity matrix

Feature-by-feature source and evidence matrix for the Kotlin/Android and standalone JavaScript Solana SDK adoption surfaces.

**Development status (2.4.0-dev.0):** this is an unpublished source build. Existing evidence refers to the listed fixtures and earlier test runs, not a green CI result for the current branch. Current full-build and device qualification remain pending. A new row marked `Implemented` has source and regression coverage but is not yet release-qualified.

## Legend

- **Verified**: existing fixture, API snapshot, or prior focused build evidence; not a fresh full-branch certification.
- **Implemented**: source and regression tests present; current execution or release qualification pending.
- **Partial**: implementation exists, but at least one upstream edge case or device-backed flow still needs coverage.
- **Experimental**: public surface exists, but behavior may still change.
- **Planned**: documented roadmap, no shipping code yet.
- **N/A**: not applicable to that upstream project.

## Release labels

- `Artemis-native ready`: safe to adopt through Artemis APIs directly.
- `SMS-client-compat ready`: safe to adopt through source-compatible interop modules for app-side Solana Mobile dependencies. This does not mean Artemis replaces Mobile Wallet Adapter, Seed Vault, wallet approval UX, or Solana Mobile platform services.

## Dependency replacement matrix

| Upstream dependency | Artemis path | Replacement type | Status | Evidence |
|---|---|---|---|---|
| Sol4k 0.7.0 baseline; 0.9.0 target | `artemis-sol4k-compat` plus native Foundation modules | Source/API migration plus native replacement | Partial for 0.9.0 | `Sol4kTransportParityTest`, `TransactionVersionGuardTest`, earlier compat tests and API snapshot; retained legacy/V0/V1 layouts and signer slots implemented, full suite pending |
| Solana Kit 8.6.0 | Native `artemis-tx`, `artemis-vtx`, `artemis-rpc`; React Native `/kit`; staged standalone adapter | Compiled-message signers, independent RPC/JSON and V1 wire preparation; zero declared runtime npm dependencies; separate peer-free Artemis Core staging | Partial | Pinned Kit 8.6.0 script: 80 runtime cases (one of them only with a local validator) plus ESM/CJS type checks, covering RPC transport, the RPC API and account reads, text and binary codecs including generated account layouts against Kit codec compositions, subscriptions, transaction object compile/encode/decode/decompile, keys, signatures, derived addresses and signers, Kit's own key functions over the Artemis SubtleCrypto and over Kit's Ed25519 polyfill, off-chain messages and their envelopes, reading landed transactions into walked instructions, fetching lookup tables, fixed-point amounts, coded errors, clients grown from plugins, key files, program clients for eight core programs against the generated `@solana-program/*` packages, transaction planning and execution against Kit's planner and executor, unsigned resource estimation, and sending and confirming against Kit's send-and-confirm on a scripted cluster, all with identical results apart from the listed differences; desktop Node and Seeker Hermes benchmarks recorded. A [React Native Android app](../tools/artemis-kit-adapter/react-native/) exercises codecs, subscription replay, cancellation and a devnet simulation on Seeker. Browser and iOS conformance pending |
| `@solana/webcrypto-ed25519-polyfill` 8.6.0 with `@noble/ed25519` | Staged `/webcrypto` | Replaces the package's role: the six SubtleCrypto methods Kit calls, served from Artemis keys with no dependency, installed and removed at run time | Implemented; run on Node 22 and 26 and in Chrome and Edge, not yet on Hermes on a device | `webcrypto.contract.cjs`, `webcrypto-host.contract.cjs` (738 calls compared with Node's SubtleCrypto), three cases in the pinned script, `browser-check.cjs` |
| `@solana/errors` 8.6.0 with `chalk` and `commander` | Staged `/errors` | Replaces the package's role for code that reads errors: the same 340 codes and numbers, a node's failures read into the same code and context, and errors each library's check accepts. Messages are generated from the code's name, not Kit's sentences, and the errors are not instances of Kit's class | Implemented; run on Node 22 and 26 on Windows and Linux, and on Hermes on a Seeker | `errors.contract.cjs`, one case in the pinned script (3,438 failures and 410 JSON-RPC errors compared), the whole table equal to Kit's constants as types in `consumer.ts` |
| `@solana/plugin-core` 8.6.0 and Kit's `createClientWith...FromRpc` helpers | Staged `/client` | Clients, extension and cleanups that take Kit's plugins and serve as plugins of Kit's client, with `getMinimumBalance` and `fetchAccounts` assignable to the `@solana/plugin-interfaces` types | Implemented; same platforms, and devnet for the pricing rule | `client.contract.cjs`, two cases in the pinned script |
| SolanaKT / solana-kmp | `artemis-solana-kmp-compat` plus native Foundation modules | Source/API compat plus native replacement | Verified | `artemis-solana-kmp-compat.api`, compat tests |
| Solana Mobile MWA clientlib / clientlib-ktx 2.1.0 | `artemis-mwa-compat`, `artemis-mwa-clientlib-compat`, `artemis-mwa-common-compat` | Source compat backed by Artemis MWA | Previous API/fixture evidence; corrected local association path requires full Android and external-wallet qualification | MWA tests, API snapshots, `:artemis-mwa-compat:testDebugUnitTest` |
| Solana Mobile MWA walletlib 2.1.0 | `artemis-mwa-walletlib-compat` plus walletlib Android module | Source compat backed by Artemis wallet-side MWA | Previous API/fixture evidence; corrected local listener requires full Android and external-dapp qualification | `MwaWalletlibCompatParityTest`, API snapshot |
| Seed Vault SDK | `artemis-seed-vault`, `artemis-seedvault-compat` | Compat wrapper over platform service | Partial | static/API surface verified; full behavior requires Saga/Seeker or simulator |
| `rpc-core` | `artemis-rpc-core-compat`, `artemis-rpc` | Source compat plus native transport | Verified | `RpcCoreCompatTest`, API snapshot |
| `web3-solana` | `artemis-web3-solana-compat`, `artemis-tx`, `artemis-vtx`, `artemis-programs` | Source compat plus native transaction/program builders | Verified for pinned snapshot | `Web3SolanaCompatProgramTest`, transaction byte fixtures, API snapshot |
| `io.github.funkatronics:multimult` 0.2.6 | `artemis-multimult-compat` | Source compat for Base58 APIs | Verified | `MultimultCompatTest`, `artemis-multimult-compat.api` |
| SPL Token | `artemis-programs` | Native replacement | Verified | program builder tests |
| Token-2022 | `artemis-token2022` | Native replacement | Verified except confidential transfer remains experimental | Token-2022 tests, TLV/zero-copy tests |
| Metaplex Android | `artemis-metaplex-android-compat`, `artemis-metaplex`, `artemis-candy-machine` | Selected source compat and native coverage | Partial | NFT/DAS/Candy Machine bridge tests plus typed unsupported query sentinel tests |
| Jupiter | `artemis-jupiter` | Native integration | Partial | module tests and API surface, broader route conformance pending |
| DAS / cNFT | `artemis-cnft` | Native integration | Verified for shipped flows | DAS fallback and cNFT tests |

## Upstream target drift (2026-12-10 review)

The public target release and the Artemis-pinned compatibility surface are separate. On December 13, 2026 the three most recent CI runs on main passed. No percentage of full API parity is claimed without an enumerated and executed upstream contract inventory.

| Upstream review target | Current Artemis boundary | Remaining evidence or work |
|---|---|---|
| [Kit 8.6.0](https://github.com/anza-xyz/kit/releases/tag/v8.6.0) | Native Kotlin implementation and staged independent JS components | Done against pinned 8.6.0: runtime and type fixtures, legacy/V0/V1 compiler differential, transaction-object mapping, account and instruction layouts against Kit codec compositions, keys, signatures, derived addresses and signers, Kit's own key functions over the Artemis SubtleCrypto and over Kit's Ed25519 polyfill, off-chain messages, transaction introspection, lookup table fetching, fixed-point amounts, the RPC API and account reads, program clients for eight core programs and from Codama IDLs, transaction planning and execution, sending and confirming, resource estimation, subscription transport, desktop Node and Seeker Hermes benchmarks. Offset rules, bit arrays, custom absence markers and big-endian fields now have differential tests. Browser qualification and publication remain open |
| [web3.js 1.x and 3.x](https://github.com/solana-foundation/solana-web3.js/releases) | Kotlin web3-compatible surface and historical 1.98.4 wire fixtures | Review 1.99.0 read changes and 3.2.1 Kit-backed class contract; no complete JS drop-in claim |
| [MWA 2.2.1](https://github.com/solana-mobile/mobile-wallet-adapter/releases) | 2.1.0 client/common/walletlib shims; extracted protocol and V1 negotiation in source | Diff current 2.2.1 upstream APIs and behavior, protocol/JS integration, external Android wallet/dapp tests and resolved dependency graph |
| [Seed Vault 0.4.0](https://github.com/solana-mobile/seed-vault-sdk) | Platform IPC/provider and signing adapter | Pin and compare public surfaces, simulator/device conformance; custody remains a platform boundary |
| [Sol4k 0.9.0](https://github.com/sol4k/sol4k/releases) | Partial 0.9.0 Kotlin compatibility and native alternatives | Complete API and behavior fixtures |
| [Solana Kotlin Multiplatform / web3-core](https://github.com/solana-mobile/web3-core) | Existing solana-kmp pinned compatibility | Modern web3-core beta is a separate upstream target, not automatically covered by the old shim |
| [Codama JS renderer 2.7.0](https://github.com/codama-idl/renderers-js/releases/tag/v2.7.0) | Fixed-layout Kotlin Codama 1.x subset | Broader schema support, current v2 IDL/client generation, explicit upstream golden tests |

Solana's [upgrade tracker](https://solana.com/upgrades) distinguishes active 4096-byte / 64-account V1 limits from future 96/128 accounts, draft 8192-byte packets, V0 retirement and RPC 2.0 migration. Retain explicit policies and legacy/V0 handling until activation is established for the selected cluster.

## Core primitives

| Capability | solana-kmp | Sol4k | Solana Mobile app deps | Artemis | Status |
|---|---|---|---|---|---|
| Public key type | Yes | Yes | via app-side SDK | `Pubkey` and compat aliases | Verified |
| Keypair generation | Yes | Yes | N/A | `Keypair` | Verified |
| Ed25519 signing | Yes | Yes | N/A | `Crypto` | Verified |
| Base58 encode/decode | Yes | Yes | via `multimult` in some examples | `Base58`, `artemis-multimult-compat`; staged JS `/address` fixed 32-byte codec | Native prior fixture evidence; JS isolated 20,000 bigint-reference comparisons passed; the JS codec with its sums written out matched the table-driven one before it on 1,200,000 inputs, bytes and error messages alike |
| PDA derivation | Yes | Partial | via app-side SDK | `Pda.find()` | Verified |
| Base64 URL/session helpers | Partial | Partial | MWA protocol requirement | `PlatformBase64`, MWA protocol helpers | Verified |

## Transactions and programs

| Capability | Artemis module | Status | Evidence |
|---|---|---|---|
| Legacy transaction serialization | `artemis-tx` | Verified | internal round-trip plus web3.js byte fixtures |
| Versioned transaction v0 | `artemis-vtx` | Verified | v0 parser/serializer fixtures, ALT coverage |
| Transaction v1 (SIMD-0385) | `artemis-vtx` | Verified | `TransactionV1Test`: a transaction confirmed on mainnet is decoded, its signature verified and its bytes reproduced; a reference transfer is compiled and signed to identical bytes |
| Format detection and decoding across legacy, v0 and v1 | `artemis-tx`, `artemis-vtx` | Verified | `WireTransactionTest` and `TransactionV1Test`, including rejection of unknown versions, v1 inside a signatures-first envelope, unknown config bits and trailing bytes |
| v1 through the send pipeline | `artemis-vtx` | Verified against a scripted RPC and devnet | `TxEnginePipelineTest`; `DevnetClusterTests` simulates v1 transfers, SPL Token and Token-2022 flows and AUTO on devnet with no funds; `DevnetTransactionTests` sends them from a funded key |
| Standalone JS legacy/V0 compiler and resolved ALT planning | `tools/artemis-kit-adapter/legacy` | Implemented; isolated wire and lookup cost fixtures passed | Pinned legacy 1.98.4 message, manual V0 layouts, 2,000 exhaustive cost and decoder comparisons; full package, current Kit object/order parity and live table resolution pending |
| Standalone JS V1 measure / compile / prepared materialization | `tools/artemis-kit-adapter/v1` | Implemented; isolated byte/oracle and prepared tests passed | Native transfer vector, 10,000 structural and 10,000 materialization comparisons; package, Kit/Kotlin and live validator gates pending |
| Standalone JS ComputeBudget migration | `tools/artemis-kit-adapter/v1` | Implemented; isolated 10,000 migration comparisons passed | Strict normalized source validation, exact u64 fee rebinding, explicit defaults, fresh unsigned outputs; full cross-runtime and validator qualification pending |
| Compiled V0 to V1 migration | `artemis-vtx` | Implemented; current CI qualification pending | `V0MigrationTest`: resolved account ordering, signer retention, explicit resource budget, fresh unsigned message |
| Instruction plans | `artemis-vtx` | Implemented; prior scripted RPC/devnet fixtures | `TransactionPlannerTest`, `TransactionProfileTest`; Kit API parity not claimed |
| Structural footprints and marginal-cost packing | `artemis-vtx` | Implemented; isolated V1 layout and topology checks passed | Shared footprint validation, incremental per-bin account unions, exact marginal sizing, bounded packed probes; `V1PlanningTopologyTest`, `TransactionPlannerTest`; full integration pending |
| V1-first native execution | `artemis-vtx`, `artemis-wallet` | Implemented; full CI pending | AUTO defaults prefer V1, explicit legacy/V0 preserved, wallet/cluster policy restrictions and final fee-width reservation |
| Resource-aware packing and instruction profiles | `artemis-vtx` | Implemented; isolated arithmetic and lookup checks passed | `PlanResourcesTest`, `InstructionResourceProfilesTest`, `TransactionPlannerTest`, `GeneratedClientTest`; estimates and reserves, strict unknown handling, no header modification; full integration pending |
| Bounded dependency-aware execution | `artemis-vtx` | Implemented; isolated JVM dispatcher checks passed | `PlanSchedulingTest`, bounded live operations, fork/join dependencies, declared account conflicts, nonce safety, stable results and independent child cancellation; full integration pending |
| Submission integrity | `artemis-vtx`, `artemis-wallet` | Implemented; regression tests added, CI qualification pending | RPC acknowledgement matching and opt-in confirmed wallet message/signature verification; no automatic replacement on integrity failure |
| Canonical short-vec and retained signed legacy layouts | `artemis-tx`, `artemis-vtx` | Implemented | `CanonicalShortVecTest`, `LegacyWirePreservationTest`, `CanonicalMessageTest` |
| Configurable V1 limits and wallet version negotiation | `artemis-vtx`, `artemis-wallet` | Implemented | `TransactionProfileTest`, `WalletSessionSignAndSendTest`; default 4096 bytes / 64 accounts |
| Prepare for a wallet that sends (`TxEngine.prepare`) | `artemis-vtx` | Verified | `TxEnginePipelineTest`, devnet dry runs |
| Jito bundles and block engine sends | `artemis-compute` | Verified against a scripted block engine; read-only live calls | `JitoBundleClientTest`; `JitoBlockEngineTests` (`ARTEMIS_JITO_LIVE=1`) |
| Send pipeline retry safety | `artemis-vtx` | Implemented; isolated decision-state checks passed | `SubmissionRecoveryTest`, `TxEnginePipelineTest`: same-byte resend, correlated preflight rejection, uncertain delivery, expired validity window without proof of non-execution, confirmation-level errors; full integration pending |
| Address lookup tables | `artemis-vtx`, `artemis-programs` | Verified | create/extend/freeze/deactivate/close builders and v0 tests |
| Account ordering parity | `artemis-tx`, `artemis-vtx` | Verified for committed fixtures | transaction parity notes and fixtures |
| Compute budget | `artemis-compute`, `artemis-programs` | Verified | instruction builder tests |
| SPL Token | `artemis-programs` | Verified | native builders and compat tests |
| Token-2022 transfer hook and TLV views | `artemis-token2022` | Verified | transfer hook builders, zero-copy TLV/account extension views |
| Typed Codama fixed-layout client generation | `tools/artemis-codegen`, `artemis-core`, `artemis-tx` | Implemented for fixed-width Codama 1.x subset; 7 generator tests passed | Deterministic native Kotlin fixture, owner/size/discriminator checks, exact instruction bytes; full Kotlin CI and broader Codama/Hopper conformance pending |
| Bounded borrowed mint/holding state | `artemis-core`, `artemis-token2022` | Implemented; isolated JVM reference checks passed | `WireView`, `WireCursor`, `TokenStateViewsTest`; direct extension lookup and complete suite qualification pending |
| Token-2022 extension instructions and mint sizing | `artemis-token2022` | Verified against devnet | `Token2022ProgramTest`, `Token2022ExtensionValidationTest`; `DevnetToken2022Tests` creates mints with up to nine extensions, runs the account and authority instructions, and decodes the resulting accounts |
| Anchor enum args | `artemis-anchor` | Verified | enum IDL parse/serialize/deserialize tests |

## RPC and realtime

| Capability | Artemis module | Status | Evidence |
|---|---|---|---|
| Standalone JS RPC transport / lossless codec / optional Fetch host | `tools/artemis-kit-adapter/rpc`, `/json` | Implemented; prior local isolated and loopback evidence | Exact integer tokens, correlation, no application replay, bounded body and cancellation; actual Kit runtime/live-node gates pending. The Fetch host also runs where a response has no stream, as under React Native: checked over the real `whatwg-fetch` and `abort-controller` packages with a scripted `XMLHttpRequest`, not from a React Native application |
| Native Android raw RPC host | `advanced/artemis-react-native/raw-rpc`, `RawRpcHttpClient` | Implemented; prior isolated JS and UTF-8 evidence | Native compilation, OkHttp loopback and device qualification pending |
| Typed JSON-RPC methods | `artemis-rpc` | Verified | typed method tests and compat shims |
| Full-width unsigned RPC account values | `artemis-rpc`, `artemis-sol4k-compat` | Implemented; full CI pending | `UnsignedAccountModelsTest`, `Sol4kTransportParityTest`; exact balance, rent epoch, supply, token amounts, account-data tags and missing-account cardinality |
| RPC envelope correlation | `artemis-rpc` | Implemented; full CI pending | `RpcEnvelopeTest`, `RpcConfirmTest`: strict IDs, versions, batch/status cardinality, error shape and confirmation commitment; unidentified errors are not definite preflight evidence |
| Scoped request options and cancellation | `artemis-rpc` JVM | Implemented; isolated option/deadline checks passed | `RpcRequestOptionsTest`: reduced attempt budgets, per-call deadline, cancellation, shared IDs, one-shot HTTP writes; full HTTP integration pending |
| RPC 2.0 split-service routing | `artemis-rpc` JVM | Implemented configuration and observed method availability; isolated policy checks passed | `Rpc2RoutingTest`: 31-method partition plus two proposed query extensions, bounded TTL observations, endpoint-aware ordered batches, no unsafe replay; integration and provider qualification pending |
| Historical transaction inspection | `artemis-rpc`, `artemis-vtx` | Implemented; isolated layout checks passed | `HistoricalTransactionReaderTest`: verified signed bytes, recorded lookup addresses, missing metadata and explicit receipt absence; full integration pending |
| Contextual unsigned account reads | `artemis-rpc` | Implemented; isolated slot-floor checks passed | `RpcReadContextTest`: numeric u64 context floor, stale response rejection, ordered single-response account snapshots; full integration pending |
| Native send context and uncertain acknowledgement | `artemis-rpc`, `artemis-vtx` | Implemented; full CI pending | `TxEnginePipelineTest`: context slot forwarding and expected signature retained on invalid acknowledgements |
| Batch requests with per-item errors | `artemis-rpc` | Verified | batch result tests |
| Rent schedule from the Rent sysvar | `artemis-rpc` | Verified against devnet | `RentScheduleTest`; `DevnetClusterTests` matches the node's prices for five sizes |
| Endpoint pool and circuit breaker | `artemis-rpc` | Verified | `CircuitBreakerTest`, endpoint tests |
| WebSocket account/signature/program/slot subscriptions | `artemis-ws` | Verified | realtime tests |
| Deterministic reconnect/resubscribe | `artemis-ws` | Verified | reconnect tests |
| HTTP polling fallback | `artemis-ws` | Partial | account/signature/program covered; logs have no HTTP equivalent |

## Wallet and Solana Mobile

| Capability | Artemis module | Status | Evidence |
|---|---|---|---|
| MWA 2.1.0 client API shape | `artemis-mwa-compat`, `artemis-mwa-clientlib-compat`, `artemis-mwa-common-compat` | Verified | 2.1.0 metadata, tests, API snapshots |
| `transact(sender, signInPayload, block)` high-level flow | `artemis-mwa-compat` | Verified | source surface and behavior tests |
| Wallet V1 capability and submission wire values | `artemis-wallet-mwa-android`, `artemis-wallet-mwa-walletlib-android`, `artemis-mwa-walletlib-compat` | Implemented; isolated wire-value checks passed | `MwaWireValuesTest`, `MwaSessionLifecycleTest`, walletlib capability fixtures and batch outcome tests; full Android qualification pending |
| Shared MWA protocol artifact | `artemis-mwa-protocol` | Implemented; source closure checked | Six unchanged shared implementation and six test files; 14 to 1 walletlib production Artemis dependency closure; resolved Gradle boundary and Android conformance pending |
| Native MWA local transport | `artemis-mwa-protocol`, `artemis-wallet-mwa-android`, `artemis-wallet-mwa-walletlib-android` | Implemented; isolated TCP transport checks passed | `MwaLocalTransportTest`, `MwaSessionLifecycleTest`, `RoundTripWithClientTest`; full Android and real-wallet qualification pending |
| MWA sign messages / sign transactions / sign and send | `artemis-wallet-mwa-android`, compat modules | Verified | MWA tests and batch result tests |
| Wallet responses checked before use (signed transaction or bare signature) | `artemis-vtx` `WalletSigning`, `artemis-wallet`, `artemis-seed-vault` | Verified | `WalletSigningTest`, `SeedVaultPayloadsTest`, `SendPipelineSigningTest` |
| `WalletSession` sends through MWA 2 sign_and_send_transactions | `artemis-wallet` | Verified against a scripted RPC | `WalletSessionSignAndSendTest` |
| Sign-In With Solana payload/result | `artemis-wallet-mwa-android`, compat modules | Verified | SIWS tests, result byte-preservation tests |
| Persisted session secret for process death reauthorize | `artemis-wallet-mwa-android` | Verified | session secret store tests and `ArtemisMobile.create` install path |
| MWA migration sample build | `samples/mwa-compat-migration` | Verified | opt-in Android sample builds with upstream-import compat, native Artemis, and mixed transaction-building flows |
| Phantom/Solflare/Backpack/reference-wallet live device matrix | docs and planned instrumentation | Partial | device/app lab required |
| Seed Vault contract wrapper | `artemis-seed-vault`, `artemis-seedvault-compat` | Partial | API and provider checks verified; platform signing requires device/service |

## Drop-in compat shims

| Compat surface | Module | Status |
|---|---|---|
| `com.solana.mobilewalletadapter.clientlib.*` | `artemis-mwa-compat`, `artemis-mwa-clientlib-compat` | Verified |
| `com.solana.mobilewalletadapter.common.*` | `artemis-mwa-common-compat` | Verified |
| `com.solana.mobilewalletadapter.walletlib.*` | `artemis-mwa-walletlib-compat` | Verified |
| `com.solanamobile.seedvault.*` | `artemis-seedvault-compat` | Partial, device-gated |
| `org.sol4k.*` | `artemis-sol4k-compat` | Partial for 0.9.0 |
| `foundation.metaplex.*` / solana-kmp shapes | `artemis-solana-kmp-compat` | Verified |
| `com.solana.rpccore.*` and networking shims | `artemis-rpc-core-compat` | Verified |
| web3-solana public key, transaction, and program helpers | `artemis-web3-solana-compat` | Verified for pinned snapshot |
| `com.funkatronics.encoders.Base58` | `artemis-multimult-compat` | Verified |
| `io.github.funkatronics.multimult.Base58` group-style alias | `artemis-multimult-compat` | Verified |

## Ecosystem coverage

| Area | Artemis module | Status |
|---|---|---|
| Token Metadata read/write selected flows | `artemis-metaplex`, `artemis-nft-compat` | Partial |
| NFT batch mint into a sized or unsized collection, planned into v1 | `artemis-metaplex` | Verified by devnet simulation (`DevnetNftTests`) |
| DAS asset lookup and fallback | `artemis-cnft` | Verified |
| Compressed NFT transfers with proof resolution | `artemis-cnft` | Verified |
| Candy Machine v3 mint_v2 builder and Metaplex compat bridge | `artemis-candy-machine`, `artemis-metaplex-android-compat` | Verified for mint_v2 path; broader lifecycle partial; unsupported query helpers return typed sentinels |
| MPL Core selected asset flows | `artemis-mplcore` | Partial |
| Jupiter quote/swap | `artemis-jupiter` | Partial |
| Solana Pay transfer/transaction URLs | `artemis-solana-pay` | Verified for shipped parser/builder flows |
| Solana Actions / Blinks | `artemis-actions` | In Progress |

## Packaging

| Capability | Module | Status | Evidence |
|---|---|---|---|
| Maven Central POM descriptions | root publishing config | Verified | per-module description map |
| Local staging publish | all publishable modules | Verified | `publish...ToLocalStagingRepository` gates |
| BOM | `artemis-bom` | Verified | Java Platform module published to local staging |
| Compat API snapshots | root `dumpApi` / `verifyApiSnapshots` | Verified | 11 compat snapshots including multimult |
| Source-import conformance suite | `artemis-conformance-suite` | Verified | `:artemis-conformance-suite:testDebugUnitTest` |

## Known hard limits

- Artemis complements Solana Mobile Stack. It does not replace MWA, Seed Vault, Android wallet approval UX, device hardware custody, or platform services.
- Seed Vault signing and real-wallet MWA behavior require Android devices or wallet apps. Local JVM/Android unit tests cover API shape, protocol serialization, and shim behavior, not every wallet vendor path.
- Metaplex support is selected-flow support, not a full replacement for every Metaplex SDK surface.
- v1 transactions are available through the native Artemis API. The `sol4k`, `web3-solana` and `solana-kmp` compat shims read and write legacy and v0 only, matching the upstream versions they mirror; they reject v1 input with a clear error.
- A wallet has to support v1 to sign a v1 transaction. Artemis hands the wallet correctly laid out bytes; it cannot make a wallet that only knows legacy and v0 accept them. Wallet sessions prefer V1 only when advertised; direct `TxConfig()` prefers V1 in AUTO. Explicit V0 and legacy remain available; restrict raw external signers and target clusters explicitly. Use native `WireTransaction` for historical decoding.
## Dependent binary layout coverage

The peer-free /binary engine now compiles scoped preceding-count links and explicit u8 discriminated unions, including fixed-width union projection. Isolated 10,000 dependent and 10,000 variant reference vectors passed alongside 10,000 preceding-implementation fixed-layout comparisons. This is a narrow wire-layout contract, not full Kit dependent struct, generic union or Codama v2 parity.

## Canonical collection and sentinel coverage

The peer-free binary engine includes u32-count map/set layouts with semantic numeric, byte and UTF-8 key order, strict duplicate/order checks and one sorted schedule per encode. Required sentinel arrays enforce positive minimum item width, bounded counts and atomic staged writes on collision. Isolated 30,000 independent map/set/sentinel wire vectors passed. Compound keys, optional/omitted sentinel strategies, arbitrary generic codec composition, Codama and full upstream qualification remain open.

## Standalone text codec coverage

The peer-free /text surface implements bounded Base64, Base64url and hex with a portable path and optional native typed-array methods, structural offset composition and explicit strict input policy. Isolated exhaustive 65,536 byte-pair and 10,000 randomized comparisons passed. It targets Kit issue #1150; permissive upstream input/error parity, supported native runtime tests and equivalent-workload benchmarks remain qualification gates. No complete codecs-strings replacement claim is made.

The same surface adds bounded Base58 for signatures and whole transactions (at most 4096 bytes) without bigint. A 20,000-value bigint reference comparison passed locally, and both directions matched Kit 8.6.0's getBase58Codec for every length through 96 bytes and at transaction sizes. Base10 and arbitrary-alphabet string codecs and upstream error parity remain open.

The same surface adds strict UTF-8, used by every `utf8` layout field. It maps to Kit's `getUtf8Codec` for well-formed text without NUL, where the two agree byte for byte, and differs by design elsewhere: a lone surrogate and malformed bytes are refused where Kit writes or returns U+FFFD, and a NUL character and a leading byte order mark are kept where Kit drops them. The platform's encoder and decoder are used only when present and strict, so Hermes (no `TextDecoder`), React Native's lenient decoder polyfill and Node 26.15.0 (an `encodeInto` that stops short) give the same results as Node 22. The pinned Kit script checks the agreement and each difference.

On December 17, 2026 the JavaScript test files that do not need Node itself, 32 files and 270 tests of which one is skipped there, passed on Hermes 250829098.0.17 on a Solana Mobile Seeker, using the React Native 0.86.3 release bytecode settings, with the cancellation tests run against the `abort-controller` package React Native installs. That is one device, outside an application; signing through a wallet, the React Native bridge, a browser and iOS remain unqualified. Benchmarks from the same run are in [the benchmark record](PERFORMANCE_BENCHMARKS.md#recorded-results-on-a-device-hermes-on-a-solana-seeker).

## V1 wire inspection and future policy

The standalone /v1 inspector retains exact message/signature framing and exposes owned account, instruction, resource and signature-slot accessors without reconstructing a message. Isolated 5,000 prepared-wire comparisons and malformed framing tests passed. Explicit 96-account and 128-account/8192-byte policies are tested independently; the active default remains 64/4096. As of December 11, 2026, [SIMD-0596](https://solana.com/upgrades/v1-account-limit) is not activated and [SIMD-0742](https://solana.com/upgrades/doubling-transaction-sizes) is unscheduled. Signature verification, live capability-reader qualification, native and upstream transaction-object parity remain separate gates.

## Route-bound V1 policy resolution

The standalone V1 capability reader composes the existing independent RPC, lossless JSON and Base64 surfaces, checks expected genesis hash and reads a single finalized feature-account batch. The final Agave 4.5.0 gate ID for SIMD-0596 differs from its RC; the released source is pinned in the adapter guide. Policy resolution requires fresh matching-route evidence, rejects conflicting activation order and retains the 4096-byte limit independent of 96/128 account activation. The isolated fixture and 2,000 randomized gate combinations passed. Wallet/relay capability intersection, native and upstream integration remain qualification gates.

A December 11, 2026 live read found the 96-account gate address on devnet, testnet and mainnet funded but still an empty System account. The reader treated that as malformed and could not resolve limits on any of them; it now reads any account the Feature program does not own as an inactive gate, as the runtime does. The opt-in live check resolved 4096 bytes / 64 accounts on devnet. One endpoint and one run; not a release qualification.

## Independent realtime subscriptions

The staged /realtime entry point implements a dedicated, host-injected JSON-RPC subscription session, canonical coalescing, immutable lossless notification fanout, bounded per-consumer queues, acknowledgement/retirement tracking, signature terminal handling and explicit block errors with V1 opt-in. Isolated 500 complete lifecycle models and edge fixtures passed. Full Kit async-iterator contract parity and device tests remain open. An opt-in live check ran slot and account subscriptions over Node 22's WebSocket against public devnet: two leases shared one remote subscription and one decoded value, u64 fields arrived as bigint, and retirement was acknowledged. One endpoint and one run only.

createArtemisKitSubscriptionsTransport now serves Kit 8.6.0's createSolanaRpcSubscriptionsFromTransport from one session. The pinned script runs actual Kit plans against a scripted host (coalescing across key order, exact u64 values, a refused subscription as a SolanaError, a dropped connection as a thrown gap, release on early abort, signature confirmation and a reactive store) and, opt-in, compares slot notifications with Kit's default subscriptions on public devnet. Applications using Kit's typed API still install Kit.

The staged `/realtime` exports now include `createArtemisSubscriptionPool` and `openArtemisWebSocketHost`. The pool opens hosts on demand, coalesces equivalent requests across sessions, reserves pending registration capacity and closes idle hosts. Scripted Kit 8.6.0 tests cover capacity refusal, shared subscriptions and a disconnect isolated to one host. The opt-in public devnet check on Node 22 and 26 used two WebSockets for three consumers, shared one decoded slot across two leases and retired both registrations.

Sessions and pools accept `heartbeatIntervalMs`: a quiet socket is probed with an ordinary JSON-RPC request, any correlated reply counts as liveness, and a missing reply ends the session as a timeout gap. `watchArtemisFinalizedAccount` pairs a pooled account subscription with a finalized HTTP snapshot, reports each gap, resubscribes with backoff and refuses a snapshot older than the last slot it reported. Equivalent Kit requests through one transport share one publisher, so each notification is transformed once; signature subscriptions stay private. Scripted Kit 8.6.0 tests cover one publisher serving 64 leases and retry after a failed registration. Opt-in devnet checks wait for a heartbeat reply on an idle subscription and close a live socket under a finalized clock watch. A Kit stream does not resubscribe by itself. Browser and React Native qualification remain open.

A loopback benchmark delivered 1,024 notifications to 1, 16 and 64 consumers. Both Artemis paths finished ahead of Kit 8.6.0's default subscriptions client in all twelve comparisons on Node 22.16.0 and 26.15.0: 1.25 to 5.0 times with Kit's API on the Artemis pool and 1.9 to 4.2 times for the pool alone. Kit's Node client uses the `ws` package and Artemis the built-in WebSocket, so the socket implementation is part of the difference. One desktop machine, one run per Node version; [raw samples](../tools/artemis-kit-adapter/bench-kit-results.json).

## Kit transaction object mapping

The staged /transaction entry point compiles, measures, encodes, decodes, decompiles and compresses Kit transaction message objects without importing Kit.

| Kit 8.6.0 function | Artemis function | Status | Evidence |
|---|---|---|---|
| `compileTransaction` | `compileArtemisKitTransaction` | Identical output for legacy, V0 and V1 | Pinned golden bytes; 4,500 generated messages per run against installed Kit, including every message Kit rejects |
| `getTransactionMessageSize` | `measureArtemisKitTransaction` | Same size, plus signer, account and table counts, without compiling | Same generated messages |
| `getTransactionEncoder` / `getTransactionDecoder` | `encodeArtemisKitTransaction` / `decodeArtemisKitTransaction` | Identical bytes and signature maps | Same generated messages; framing rejection fixtures |
| `getCompiledTransactionMessageDecoder` + `decompileTransactionMessage` | `decompileArtemisKitTransactionMessage` | Deep-equal message objects | Same generated messages |
| `compressTransactionMessageUsingAddressLookupTables` | `compressArtemisKitTransactionMessage` | Different by design: chosen by wire bytes | 3,000 generated messages per run: never larger than Kit's result, every account kept |

Address ordering reproduces Kit's `Intl.Collator` comparison directly on the Base58 alphabet and is checked against `Intl.Collator`. Artemis rejects four inputs that Kit compiles into bytes no validator accepts (a lookup account in a legacy or V1 message, a signer lookup account, a lifetime token that is not 32 bytes, an undefined `lookupTableAddress`). Transaction message builder functions, lifetime and nonce helpers, and Kit's error codes are not mapped. Signing and signature verification are the separate entry points described under [Kit keys and signers mapping](#kit-keys-and-signers-mapping).

On an Intel Core i9-13900K with Node 26.15.0, compiling took 1.85 µs against 157.9 µs for a legacy transfer, 9.15 µs against 490.2 µs for a V0 swap with three tables and 23.2 µs against 1178.8 µs for a twelve-instruction V1 batch, and allocated 2.8 KB, 16 KB and 23 KB of V8 heap per call against 185 KB, 537 KB and 1.4 MB. Decode and decompile were 9.9 to 14.9 times faster in that run. Kit's times varied widely between runs, encode is noisy, and the machine was short of memory; treat ratios as indicative. No Hermes, browser or device measurement exists. [Raw samples](../tools/artemis-kit-adapter/bench-kit-results.json) and the [method](../tools/artemis-kit-adapter/README.md#transaction-benchmark-against-kit) are checked in.

Lookup selection for legacy/V0 preparation now solves groups of tables that share no account independently, exactly for up to 12 tables per group. The greedy fallback for larger groups previously could keep a table its later picks covered completely, which made preparation fail on a valid message (11 of 300,000 seeded selections with 13 or more overlapping tables). It now drops such tables, and the same selections pass. `selectArtemisLookupCoverage` exposes the selector, and `inspectArtemisLegacyTransaction` indexes legacy and V0 packets with strict framing; inspection agrees with Kit on signed bytes, roles and lookup order in the pinned script. The Kotlin `AltOptimizer` scores table subsets from the compiled layout instead of recompiling each subset.

## Kit keys and signers mapping

The staged /keys and /signers entry points hold Kit's key handling, derived addresses and signer logic in synchronous JavaScript. Kit reaches the same primitives through WebCrypto.

| Kit 8.6.0 function | Artemis function | Status | Evidence |
|---|---|---|---|
| `createKeyPairFromPrivateKeyBytes`, `createKeyPairFromBytes`, `getAddressFromPublicKey` | `createArtemisKeyPair` | Identical public keys and addresses; a mismatched public half is refused | 120 generated keys per run against installed Kit; 1,200 against Node's Ed25519; RFC 8032 vectors |
| `signBytes` | `keyPair.sign` | Identical signatures | Same generated keys and messages |
| `verifySignature` | `verifyArtemisSignature` | The validator's strict rule, fixed in code instead of inherited from the platform | The twelve ed25519-speccheck cases with the strict result on each; malleated S; small-order keys |
| `verifySignature` with a `CryptoKey` imported once | `createArtemisVerifier` | A key prepared for many checks, from an address or 32 bytes; the answers of `verifyArtemisSignature`, signature for signature | The same cases through a verifier at each size of its table; Node's signatures for 40 generated keys; Kit's `verifySignature` on valid and changed signatures in the pinned script |
| `getProgramDerivedAddress`, `createProgramDerivedAddress`, `createAddressWithSeed` | `findArtemisProgramAddress`, `createArtemisProgramAddress`, `createArtemisAddressWithSeed` | Identical addresses and bumps | 400 generated derivations per run against installed Kit; 1,500 against an independent derivation |
| `isOffCurveAddress` | `isArtemisOnCurve` | Different on two encodings no hash produces: Artemis follows the validator and accepts x = 0 with the sign bit set | Asserted in both directions in the pinned script |
| `createKeyPairSignerFromBytes`, `createSignerFromKeyPair`, `createNoopSigner` | `createArtemisKeyPairSigner`, `createArtemisNoopSigner` | Structurally Kit's partial signers; usable in both directions | Type fixtures; Kit signing with Artemis signers and the reverse |
| `signTransaction`, `partiallySignTransaction` | `signArtemisKitTransaction`, `partiallySignArtemisKitTransaction` | Identical signed bytes for legacy, V0 and V1, without awaiting | 40 generated rounds per run |
| `signTransactionMessageWithSigners`, `partiallySignTransactionMessageWithSigners`, `signAndSendTransactionMessageWithSigners` | `signArtemisKitTransactionMessage`, `partiallySignArtemisKitTransactionMessage`, `signAndSendArtemisKitTransactionMessage` | Same signer order, conflicts and refusals | Modifying, sending and conflicting signers run through both |
| none | `verifyArtemisKitTransaction` | Artemis only: signers read from the message bytes | Swapped, forged, relabeled and missing signatures |
| `getOffchainMessageCodec` and its version 0 and version 1 codecs | `encodeArtemisOffchainMessage`, `decodeArtemisOffchainMessage` | Identical bytes for both versions and the three version 0 formats. The text is read back as it was signed, where Kit drops a NUL and a leading byte order mark and then refuses its own version 0 message. Ill-formed UTF-8, a version 0 signatory named twice and version 1 text over 65,535 bytes are refused | 3,000 generated messages per run and each of them damaged once: what Artemis reads, Kit reads the same |
| `compileOffchainMessageEnvelope`, `getOffchainMessageEnvelopeCodec` | `compileArtemisOffchainMessage`, `encodeArtemisOffchainEnvelope`, `decodeArtemisOffchainEnvelope` | Identical bytes. The message inside an envelope is checked whole, where Kit reads only its signatories | Unsigned, half-signed and signed envelopes of both versions |
| `signOffchainMessageEnvelope`, `partiallySignOffchainMessageEnvelope`, `signOffchainMessageWithSigners`, `partiallySignOffchainMessageWithSigners` | `signArtemisOffchainEnvelope`, `partiallySignArtemisOffchainEnvelope`, `signArtemisOffchainMessage` | Identical signatures from key pairs or Kit's message signers. What a message signer returns is verified before it is kept | Kit's key pair signers sign through Artemis, and Artemis's through Kit |
| `verifyOffchainMessageEnvelope` | `verifyArtemisOffchainEnvelope` | A report of missing, wrong and unexpected signatures instead of a throw, without awaiting and without WebCrypto | Each side verifies the other's envelopes and refuses a changed signature |
| none | `artemisOffchainMessage` | Artemis only: a message from its text, in the smallest version 0 format that holds it | Format boundaries at 1,232 bytes for one, two and five signatories |
| `decodeTransactionFromRpcResponse`, `getAccountMetasFromCompiledTransactionMessage` | [`readArtemisTransaction`](../tools/artemis-kit-adapter/README.md#reading-landed-transactions) | The same accounts and roles from the base64, base58 and json encodings, in one call that also walks the instructions. It returns a reading, not Kit's compiled message object. A version 0 message's loaded accounts must be exactly the ones it asks for, and may come from lookup table contents | 600 generated legacy, V0 and V1 transactions per run in every encoding; three devnet transactions in the nightly run |
| `walkInstructions`, `getInstructionsFromCompiledTransactionMessage`, `getInnerInstructionsFromMeta` | `readArtemisTransaction(...).instructions`, `walkArtemisInstructions` | Identical instructions, traces and order. Inner instructions recorded for an instruction the message does not have are refused, where Kit appends them, and so is a header that cannot describe the accounts | Same 600 transactions with generated inner instructions, with and without stack heights |
| none | `nestArtemisInstructions` | Artemis only: the call tree from the stack heights a node records. Takes Kit's walked instructions as well | Kit's own walked output nested and flattened back to itself |
| `fetchAddressesForLookupTables` | [`fetchArtemisLookupTables(...).addressesByLookupTableAddress`](../tools/artemis-kit-adapter/README.md#lookup-tables) | The same request and the same map. The RPC object is the first argument. A table named twice is kept once, more than 100 are asked for in parts held to one slot, an account that is not a lookup table is refused where Kit returns it without addresses, and a table the node answers as bytes is decoded where Kit refuses it | 40 generated tables per run, 150 tables in two requests, each difference asserted; devnet tables in the nightly run |
| `decimalFixedPoint`, `rawDecimalFixedPoint`, `ratioDecimalFixedPoint`, `getDecimalFixedPointCodec`, `isDecimalFixedPoint`, `assertIsDecimalFixedPoint` and the binary six | [`artemisDecimalAmounts`, `artemisBinaryAmounts`](../tools/artemis-kit-adapter/README.md#amounts) | One description of a kind makes, checks, encodes and decodes its values, which have Kit's shape. Raw units outside the range are refused when encoding, where Kit writes their low bytes. Width and scale stop at 1,024 bits | 12,000 generated amounts per run: the same value or the same refusal, and the same bytes in both byte orders |
| `add`, `subtract`, `multiply`, `divide`, `negate`, `absolute`, `cmp`, `eq`, `lt`, `lte`, `gt`, `gte`, `rescale`, `toSigned`, `toUnsigned` for each kind | `addArtemisAmounts`, `subtractArtemisAmounts`, `multiplyArtemisAmount`, `divideArtemisAmount`, `negateArtemisAmount`, `absoluteArtemisAmount`, `compareArtemisAmounts`, `rescaleArtemisAmount`, `toSignedArtemisAmount`, `toUnsignedArtemisAmount` | Identical results and refusals, from one set of functions for both kinds. A rounding name Kit does not know is refused, where Kit takes it as `round` | Fifteen operations on each generated amount |
| `decimalFixedPointToString`, `formatDecimalFixedPoint`, `decimalFixedPointToNumber` and the binary three | `artemisAmountToString`, `formatArtemisAmount`, `artemisAmountToNumber` | Identical text and numbers. Each library reads what the other writes | Every generated amount, with and without options |
| `createReactiveActionStore`, `createReactiveStoreFromDataPublisherFactory`, `createReactiveStoreWithInitialValueAndSlotTracking` | `createArtemisActionStore`, `createArtemisStreamStore`, `createArtemisSlotTrackedStore` | The same states in the same order. Each library's stores serve the other's helpers. A listener that throws does not stop the others or turn a success into an error, as it does in Kit | Scripted sequences run through both, and through each library's helpers over the other's stores |
| `getDataPublisherFromEventEmitter`, `demultiplexDataPublisher`, `createAsyncIterableFromDataPublisher`, `bridgeStoreToAsyncIterable` | `artemisDataPublisherFromEventTarget`, `createArtemisDataPublisher`, `demultiplexArtemisDataPublisher`, `iterateArtemisDataPublisher`, `iterateArtemisStore` | The same values, errors and endings, without `EventTarget`, `CustomEvent`, `AbortSignal.any` or `Promise.withResolvers`. An optional limit on a reader's backlog | Two readers through an error and through an abort; routing with subscribers coming and going |
| none | `selectArtemisStore` | Artemis only: a view of part of a store that notifies only when that part changes | A balance chosen from an account store |
| none: Kit 8.6.0 has no post-quantum signatures and no V2 transaction | `createArtemisMlDsaKeyPair`, `createArtemisMlDsaVerifier`, `findArtemisTypedSignerAddress`, `compileArtemisV2`, `signArtemisV2Transaction`, `verifyArtemisV2Transaction` | Artemis only, and a proposal: SIMD-0759 at status Idea, accepted by no cluster. ML-DSA-44 as FIPS 204 specifies it, the proposal's address and key derivation, and its V2 layout | NIST's ACVP vectors; the same key and signature bytes as `@noble/post-quantum` 0.8.0; Node 26's ML-DSA in both directions; Kit derives the same address and compiles the same message after the version byte |
| `sol`, `lamportsToSol`, `solToLamports` | `artemisSol`, `artemisLamportsToSol`, `artemisSolToLamports` | Identical | Values at both ends of the range |
| none | `shareOfArtemisAmount`, `splitArtemisAmount`, `sumArtemisAmounts` | Artemis only: a fraction rounded once, a division among weights that adds up exactly, and a total checked once | A share near the top of a u64 that Kit's two steps refuse; 600 generated splits |
| `decompileTransactionMessageFetchingLookupTables` | `decompileArtemisKitTransactionMessageFetchingLookupTables` | The same message from compiled message bytes instead of Kit's compiled message object. No request for a message without lookups. An index its table does not hold is refused before decompiling, with the table's length | Messages compressed by Kit against generated tables, decompiled by both |
| none | `fetchArtemisLookupTables(...).usableAddressesByLookupTableAddress`, `artemisLookupTableAddressesAt` | Artemis only: the addresses a transaction sent now can load. Addresses appended in the slot of the answer and tables being deactivated are left out | Kit's compressor given both maps for a table extended in the slot of the answer |
| `getAddressLookupTableDecoder` (`@solana-program/address-lookup-table`) | `decodeArtemisLookupTable` | The same fields from the account's bytes, with the authority absent instead of an option | The 40 generated tables, with and without an authority |
| none | `parseArtemisInstructions` | Artemis only: each walked instruction named by the program client it was sent to, invoked ones included | A transfer built by the generated System client, read back as an outer and as an invoked instruction |

`grindKeyPair`, `grindKeyPairs`, `grindKeyPairSigner` and `grindKeyPairSigners` map to `grindArtemisKeyPair`, `grindArtemisKeyPairs`, `grindArtemisKeyPairSigner` and `grindArtemisKeyPairSigners`, with a budget of attempts Kit does not have. A key that is not extractable, the default in both libraries, is found by stepping along the curve from one seed per 1,024 candidates and holds a secret scalar no seed hashes to; it signs and can never be exported. 4,096 candidates took 3.32 ms against 81.3 ms for Kit on Node 22.16.0 and 3.86 ms against 42.5 ms on Node 26.15.0, on one thread. For an extractable key Kit is faster, 83.5 ms against 121 ms and 42.9 ms against 113 ms. The tests compare every candidate of a walk with a bigint implementation of the curve and verify signatures of walked keys with Node's Ed25519. Key files, `CryptoKey` interop, Kit's error codes and its branded content and application-domain helpers for off-chain messages are not mapped. A seeded-fault check changed the off-chain message source in 72 places and the tests failed for all 72; those tests have run on Node 22 and 26, with and without `TextDecoder` and `crypto`, and on Hermes on a Seeker. The code takes care over secret-dependent memory access, but JavaScript gives no constant-time guarantee and there has been no independent audit. A seeded-fault check changed the two sources in 60 places and the tests failed for 59; the other change cannot affect an outcome. On December 13, 2026 a devnet node (4.5.0) accepted a signature made here in a simulation with signature verification on and answered `SignatureFailure` after one bit of it was changed; the faucet RPC was closed, so no funded transaction was landed.

On an Intel Core i9-13900K with Node 26.15.0, finding an associated token address took 8.3 µs against 213 µs for Kit and compiling and signing a transfer message 36.6 µs against 133 µs. One signature of 200 bytes took 36.0 µs against 35.2 µs for Kit's native path (36.7 µs against 41.6 µs on Node 22.16.0), and one verification from an address 85.8 µs against 112 µs (86.0 µs against 146 µs on Node 22.16.0), since a plain check carries two scalars of half the length in place of the challenge. A key prepared for repeated checks verified in 43.9 µs against 88.4 µs for Kit with its key imported. On Hermes on a Solana Seeker, with no Kit column because Kit needs WebCrypto there, a signature of 200 bytes takes 1.04 ms and a verification 2.28 ms, after the key code was written for an interpreter on December 17, 2026. [Raw samples](../tools/artemis-kit-adapter/bench-kit-results.json) and [both Node versions](../tools/artemis-kit-adapter/README.md#key-benchmark-against-kit).

## Kit WebCrypto polyfill mapping

Kit calls six methods of `crypto.subtle`. Where the platform has no Ed25519 there, Kit's answer is `@solana/webcrypto-ed25519-polyfill`, which depends on `@noble/ed25519`. The staged /webcrypto entry point serves the same calls from /keys, so Kit's own functions run unchanged with neither package installed.

| Kit 8.6.0 or its polyfill | Artemis | Status | Evidence |
|---|---|---|---|
| `install()` of `@solana/webcrypto-ed25519-polyfill` | `installArtemisWebCrypto` | Serves Ed25519 where the host lacks it and leaves a host that has it alone, deciding from the host's own answer; also supplies `digest` and, given a source, `crypto.getRandomValues`, which the polyfill does not; `uninstall()` restores what was there | Bare targets and recording hosts with and without Ed25519, `digest` and own methods; Kit's functions over four runtime states in the pinned script |
| none | `createArtemisSubtleCrypto` | The six methods as an object, with nothing global changed and an optional fallback for other algorithms | RFC 8032 keys through `raw`, `spki`, `pkcs8` and `jwk`; keys exchanged with Node's SubtleCrypto in every format over 40 seeds, and with Chrome's and Edge's |
| `generateKeyPair`, `createKeyPairFromBytes`, `createKeyPairFromPrivateKeyBytes`, `createPrivateKeyFromBytes`, `getPublicKeyFromPrivateKey`, `signBytes`, `verifySignature`, `getAddressFromPublicKey`, `getPublicKeyFromAddress`, `getProgramDerivedAddress`, `generateKeyPairSigner`, `createKeyPairSignerFromPrivateKeyBytes`, `signTransactionMessageWithSigners` | Kit's own functions, over the installed SubtleCrypto | Identical results to the same functions over the host's SubtleCrypto, to the bytes of the signed transaction | The pinned script, on Node 22 and 26; a key from here is accepted where Kit's types ask for a `CryptoKey` |

Against Node's SubtleCrypto the answers differ on 28 of 738 calls on Node 26.15.0: 16 lenient encodings Node reads and this refuses, and 12 calls under `ECDSA` that are refused under a different name. Against the polyfill at 8.6.0 they differ where the host sides with Artemis: a view that is not a `Uint8Array` (the polyfill signs the whole buffer behind it), data that is not bytes, arrays cleared after import or export (the polyfill's key changes with them), a private key with no usages, and `spki`. The polyfill also accepts cases 4 and 5 of ed25519-speccheck, which a validator refuses. On a runtime with random bytes and no SubtleCrypto the polyfill cannot sign or derive an address through Kit, for want of a `digest`; /webcrypto can. Each of these is asserted in the pinned script.

On an Intel Core i9-13900K with Node 26.15.0, Kit's `signBytes` took 47.8 µs over Artemis against 223 µs over the polyfill, `verifySignature` with a key in hand 64.1 µs against 798 µs, and signing a transfer message with its signers 115 µs against 315 µs. `generateKeyPair` alone is faster over the polyfill (5.26 µs against 44.0 µs) because it puts off deriving the public key; `generateKeyPairSigner`, which needs it, took 50.4 µs against 122 µs. The host's native Ed25519 signs in 35.0 µs and stays the default where it exists. [Both Node versions and the host's column](../tools/artemis-kit-adapter/README.md#subtlecrypto-benchmark-against-kits-polyfill).

## Kit RPC API and account reads mapping

The staged /rpc-api entry point is the Solana RPC API in Kit's calling shape with Kit's result values, and /accounts reads accounts through compiled layouts over either RPC object.

| Kit 8.6.0 function | Artemis function | Status | Evidence |
|---|---|---|---|
| `createSolanaRpc`, `createSolanaRpcFromTransport` | `createArtemisRpc` | Same request text and deep-equal results for the 54 methods Kit declares | 1,080 requests and 3,000 generated responses per run against installed Kit; Kit's private numeric path table read from its source and compared |
| Response transformers (bigint upcast, numeric paths, preflight failure data) | Compiled per method; a response is read once from text | Same values | Same generated responses, read from text and rewritten from parsed trees |
| Request coalescing in the default transport | `coalesce` option | Same sharing and abort rule, for any source | Local contract |
| `createJsonRpcApi` | `rpc.request` | List or named parameters | Compared with Kit on an unlisted method |
| `SolanaError` codes | `ArtemisRpcError` | Not mapped: `code`, `method`, `data` | Preflight failure data compared with Kit's error context |
| `fetchEncodedAccount`, `fetchEncodedAccounts`, `decodeAccount` | `fetchArtemisAccount`, `fetchArtemisAccounts` | Same records; more than 100 addresses read in parts behind one slot floor | Against installed Kit on both RPC objects |
| none | `fetchArtemisAccountFields`, `findArtemisProgramAccounts`, `artemisAccountFilters` | Artemis only: projection and filters from the layout | Local contract; devnet |

Result declarations are unbranded strings and bigints; the type fixture assigns Kit's declared results for 35 methods to them. `getBlock`, `getVoteAccounts` and eight other large or node-specific results are typed loosely. `reactiveStore`, Kit's error codes, and the `fetchJsonParsedAccount` family are not mapped. A seeded-fault check changed the two sources in 71 places and the tests failed for all of them. On December 13, 2026 a devnet node (4.5.0) answered nine questions identically through Kit and through this API, and a layout's filters selected two frozen token accounts on the node that then agreed with the node's parsed view.

On an Intel Core i9-13900K with Node 26.15.0 and no socket on either side, a `getMultipleAccounts` call for 100 accounts took 167 µs against 718 µs for Kit, a parsed `getProgramAccounts` of 1,000 accounts 3.4 ms against 14.5 ms, and a `getTransaction` 65.9 µs against 289 µs. Network time is not in these figures and usually exceeds them. [Raw samples](../tools/artemis-kit-adapter/bench-kit-results.json) and [both Node versions](../tools/artemis-kit-adapter/README.md#rpc-api-benchmark-against-kit).

## Kit program client mapping

The staged /programs entry point compiles a program client from a definition held as data, /codama reads a Codama IDL into such a definition, and /solana-programs carries System, Token, Token-2022, Associated Token, Compute Budget, Memo, Address Lookup Table and Stake. The counterpart is the generated `@solana-program/*` packages for Kit 8.6.0.

| Generated client function | Artemis function | Status | Evidence |
|---|---|---|---|
| `get<Name>Instruction`, `get<Name>InstructionAsync` | `program.instructions.<name>(input)` | Deep-equal instructions for all 173 instructions of the eight programs | 10,380 generated inputs per run against the installed packages and local wire fixtures |
| `parse<Name>Instruction` | `instructions.<name>.parse` | Same accounts and arguments; another instruction's data refused | Same inputs, parsed on both sides |
| `identify<Program>Instruction`, `identify<Program>Account` | `identifyInstruction`, `parseInstruction`, `identifyAccount` | Also recognizes extended Token-2022 accounts by marker | Generated inputs and 20,000 random byte strings against an in-order walk |
| `get<Account>Codec`, `decode<Account>`, `fetch<Account>` and its variants | `accounts.<name>.encode`, `decode`, `fetch`, `fetchMaybe`, `fetchAll`, `fetchAllMaybe` | Matching decoded records, with multisig padding on Token-2022 writes | 1,800 records through both |
| `getMintSize`, `getTokenSize` | `accounts.<name>.sizeForExtensions` | Account size including the marker and multisig padding | Compared against both size helpers |
| none | `accounts.<name>.find` | Artemis only: selection and projection on the node from the layout | Local contract |
| `find<Name>Pda` | `pdas.<name>(seeds)` | Same address and bump, synchronous | 100 derivations |
| `get<Program>ErrorMessage`, `is<Program>Error` | `getError`, `findError` | Same messages; same verdict on failures | 67 messages and 400 failures each for System and Token in five forms |
| Codama renderer at build time | `artemisProgramFromCodama`, `artemisProgramDefinitionFromCodama` | Client at run time; unsupported nodes refused by path | Pinned IDLs must reproduce the bundled data; Record and Token-2022 read from IDLs and compared, 6,300 instructions |

Token-2022 covers all 100 instructions, three account types and 28 extension payloads. `readExtension` skips unrelated payloads by length. In an unsigned devnet simulation, Artemis read and reproduced a 170-byte non-transferable mint and its 174-byte associated token account. A missing required account is an error here, where the generated Token client substitutes the program address. An argument with a default keeps a caller's zero, where the generated `createLookupTable` replaces a bump of 0. The plugin clients and Kit's error codes are not mapped; instruction plans are mapped in the next section. Before Token-2022 was bundled, a seeded-fault check changed the two sources in 169 places and the tests failed for all of them. On December 13, 2026 a devnet node simulated five instructions from five bundled clients, the token account in the result was read back through the Token client, and an overdraw was reported by name.

On an Intel Core i9-13900K with Node 26.15.0, building a System `transferSol` took 1.51 µs against 2.67 µs for the generated client, reading a Token `transferChecked` back 0.55 µs against 1.80 µs, and identifying and reading 27 Token instructions 14.0 µs against 268 µs. [Raw samples](../tools/artemis-kit-adapter/bench-kit-results.json) and [both Node versions](../tools/artemis-kit-adapter/README.md#program-client-benchmark-against-generated-clients).

## Kit instruction plan mapping

The staged /plans entry point turns instruction plans into transactions and runs them, on Kit's plan and result objects. The counterpart is `@solana/instruction-plans` in Kit 8.6.0.

| Kit function | Artemis function | Status | Evidence |
|---|---|---|---|
| `sequentialInstructionPlan`, `parallelInstructionPlan`, `nonDivisibleSequentialInstructionPlan`, `parseInstructionPlanInput` | `artemisSequentialPlan`, `artemisParallelPlan`, `artemisAtomicPlan`, `artemisInstructionPlan` | Deep-equal plan objects | Built on both sides and compared |
| `createTransactionPlanner` | `createArtemisTransactionPlanner`; `planArtemisTransactions` without a promise | Deep-equal transaction plans | 450 seeded plan trees per run: 417 identical plans holding 613 transactions and 32 refused by both in the recorded run |
| `getMessagePackerInstructionPlanFromInstructions`, `getLinearMessagePackerInstructionPlan`, `getReallocMessagePackerInstructionPlan` | `artemisInstructionsPackerPlan`, `artemisLinearPackerPlan`, `artemisReallocPackerPlan` | Same transactions; packers of either side run in either planner | Seeded trees with packers from both sides |
| The list packer in a version 1 message | `artemisInstructionsPackerPlan` | Stops at 64 accounts and 12 signers, where Kit's throws and the plan fails | Thirty instructions of five accounts: rejected by Kit, planned here as 12, 12 and 6 |
| `createTransactionPlanExecutor` | `createArtemisTransactionPlanExecutor` | Same order of execution and deep-equal results, for a success and for a failure in three positions | Both executors on one plan with a recording function |
| none | `maxConcurrency`, `executeTransactionMessagesAtomically`, `remainingArtemisTransactionPlan` | Artemis only | Local contract; Kit's executor runs the remaining plan to the end |
| none | `addressesByLookupTableAddress` and `computeUnits` on the planner | Artemis only | Local contract: every message within its limits, compiled and read back |
| `flattenInstructionPlan`, `flattenTransactionPlan`, `flattenTransactionPlanResult`, `summarizeTransactionPlanResult` | `flattenArtemisPlan`, `summarizeArtemisPlanResult` | Same values | Compared on plans and on failed results |
| `getTransactionMessageSize` after each appended instruction | `createArtemisKitTransactionMeter` in /transaction | Same size after every accepted instruction and the same decision at the limit | 150 growing messages per run |
| `isMessagePackerErrorThatRequiresNewCandidate` | Kit's seven codes are understood from a Kit packer or hook | Same seven of ten codes tried | Each code thrown by a packer |
| The is, assert, find, every and transform helpers, `appendTransactionMessageInstructionPlan`, `createTransactionPlanExecutorWithConcurrentLeaves`, `passthroughFailedTransactionPlanExecution`, Kit's error codes | none | Not mapped; Kit's helpers work on the objects returned here | Kit's predicates applied to Artemis plans and results |

Failures are `ArtemisPlanError` with a reason. Nothing in /plans signs, sends or confirms: the executor is given the function that does, and `createArtemisTransactionMessageSender` in /confirmation is one. A seeded-fault check changed the planner, the executor and the running size in 156 places, and the tests failed for all but one, which cannot change a result. On December 13, 2026 a devnet node simulated the four transactions planned from a memo and 70 unordered transfers; nothing was signed or sent.

On an Intel Core i9-13900K with Node 26.15.0, planning 1,000 unordered token transfers into 63 transactions took 1.12 ms against 15.9 s for Kit's planner, 200 ordered transfers 0.086 ms against 53.1 ms, and 100,000 bytes through a packer 0.168 ms against 14.0 ms, with deep-equal plans. [Raw samples](../tools/artemis-kit-adapter/bench-kit-results.json) and [both Node versions](../tools/artemis-kit-adapter/README.md#plan-benchmark-against-kit).

## Kit send-and-confirm mapping

The staged /confirmation entry point sends a signed transaction and follows it to a verdict over HTTP, with subscriptions optional. The counterparts are the factories of `@solana/kit` 8.6.0 and the waits of `@solana/transaction-confirmation`.

| Kit function | Artemis function | Status | Evidence |
|---|---|---|---|
| `sendAndConfirmTransactionFactory` | `createArtemisConfirmationTracker(rpc).sendAndConfirm` | Same verdict for a transaction that lands, one that lands with an error and one that never lands; the same wire bytes and send options | Each case run through Kit's factory, the tracker over HTTP and the tracker with Kit's subscriptions on one scripted cluster |
| `sendAndConfirmDurableNonceTransactionFactory` | The same call; the transaction's lifetime decides | Same verdict when the transaction lands, when another transaction spends the nonce and when the nonce account is missing | Same three runs per case; the expected and actual nonce are the ones Kit reports |
| `sendTransactionWithoutConfirmingFactory` | `tracker.send` | Covered | Local contract |
| `waitForRecentTransactionConfirmation`, `waitForDurableNonceTransactionConfirmation`, `waitForRecentTransactionConfirmationUntilTimeout` | `tracker.confirm`; `tracker.watch` returns the ending as a value | Covered, with Kit's time limits where no lifetime is given | Local contract |
| `airdropFactory` | `tracker.airdrop` | Covered, with Kit's time limit | Local contract; a local validator's faucet |
| A signature subscription and a slot subscription per transaction | One `getSignatureStatuses` request for everything pending; subscriptions optional | 100 transactions landing together: 200 HTTP requests and 200 subscriptions for Kit, two HTTP requests for the tracker | Requests counted for 1, 25 and 100 transactions on both sides |
| One send | The same bytes sent again while unknown and within the lifetime | Artemis only | A dropped first copy: Kit reports expiry, the tracker confirms |
| `BLOCK_HEIGHT_EXCEEDED` when the height passes | `expired` only when a node past the lifetime does not know the signature | Differs: Kit reports a transaction that landed without a notification as expired | A silent subscription, scripted on both sides |
| Rejects with the error of any request or subscription | Retries; `unreachable` after a minute without an answer | Differs | A refused subscription and a failed status request, scripted on both sides |
| Rejects on an error seen at `processed` | A failure is reported at the commitment asked for | Differs | A transaction that fails in a dropped block and succeeds in its replacement |
| none | `createArtemisTransactionMessageSender` for a plan executor | Artemis only | 240 transfers in 15 transactions on a local validator: 423 to 855 ms over four runs, one or two status requests, one blockhash request |
| Kit's error codes | `ArtemisConfirmationError` with a reason | Not mapped; `err` is read by Kit's `getSolanaErrorFromTransactionError` | The custom error context is deeply equal on both sides |
| `estimateResourceLimitsFactory`, `estimateAndSetResourceLimitsFactory` | [`createArtemisResourceEstimator` and its `prepare` method](../tools/artemis-kit-adapter/README.md#estimating-resource-limits) | Covered with optional compute and loaded size margins. Simulation errors retain logs even when counters are missing | 432 legacy, V0 and V1 messages with identical probes and prepared results at default margins. Unsigned V0 devnet simulation |
| `fillTransactionMessageProvisoryResourceLimits` | `reserveArtemisResourceLimits` | Covered | Same 432 reservations and a planner packet boundary test |

A seeded-fault check changed the tracker and the sender in 182 places, and the tests failed for all but one, which cannot change a result. On December 13, 2026 a devnet node was asked about a landed, a failed and an unsent transaction, and the unsent one was reported expired with one status and one height request, in 75 to 245 ms; nothing was sent. A local `solana-test-validator` (Agave 4.4.2) ran the sender, a failure, a spent nonce and an expiry reported one block past the last valid height.

Without a subscription the tracker reports a confirmation at its next status request. Over thirty transfers on the local validator that was a median 407 ms after the send, against 247 ms for Kit over a WebSocket and 226 ms for the tracker with a subscription. One machine and a validator on it, so these are not cluster figures: [method and limits](../tools/artemis-kit-adapter/README.md#confirmation-timings).

## Kit errors, clients and key files mapping

Four pieces of Kit that the staged packages did not have: its error codes, its plugin clients, `writeKeyPair`, and the generator that reads a request and a subscription together.

| Kit 8.6.0 | Artemis | Status | Evidence |
|---|---|---|---|
| The `SOLANA_ERROR__*` constants, `SolanaError`, `isSolanaError` | `ARTEMIS_SOLANA_ERROR_CODES`, `ArtemisSolanaError`, `isArtemisSolanaError` | The same 340 numbers; each library's check reads the other's errors, by shape; not an instance of Kit's class, and the message is generated from the code's name | The table compared with Kit's exports both ways, a digest of it held in a test, and equality of every code as a type |
| `getSolanaErrorFromTransactionError`, `getSolanaErrorFromInstructionError`, `getSolanaErrorFromJsonRpcError`, `unwrapSimulationError` | `artemisErrorFromTransactionError`, `artemisErrorFromInstructionError`, `artemisErrorFromJsonRpcError`, `unwrapArtemisSimulationError` | The same code and context, and over HTTP the same down to which numbers are bigints. An answer where Kit throws a `TypeError`: a provider's own JSON-RPC code, a preflight failure with no data, and two transaction errors with no detail | 3,438 failures and 410 JSON-RPC errors put to both; seven answers from a local server through each library's transport |
| `npx @solana/errors decode` | `decodeArtemisSolanaErrorMessage`, `decodeArtemisSolanaErrorContext`, `encodeArtemisSolanaErrorContext` | A production build's message read into its code, name and context without `chalk` or `commander`; the context written in Kit's bytes | Kit's own command reads a context written here |
| none | `toArtemisSolanaError` | The coded error for what /rpc-api and /confirmation throw | Real `ArtemisRpcError` and `ArtemisConfirmationError` objects converted |
| `createClient`, `extendClient`, `withCleanup` | `createArtemisClient`, `extendArtemisClient`, `withArtemisCleanup`, `disposeArtemisClient`, `buildArtemisClient` | The same clients from the same plugins. Cleanups are kept for each client, so disposing one of two siblings leaves the other's alone, where Kit's one list runs both; a list of plugins that fails closes what it opened | The same three plugins through all four pairings of client and helper; both differences asserted |
| `createClientWithGetMinimumBalanceFromRpc` | `createArtemisMinimumBalance` | The same balances; the price of a byte is learned from two answers that fit the node's rule, so twelve sizes take 2 requests where Kit makes 12 | Request counts in the pinned script; eight sizes priced from two requests and then checked against a devnet node one by one |
| `createClientWithFetchAccountsFromRpc`, `createClientWithInterfacesFromRpc` | `createArtemisAccountFetching`, `createArtemisRpcInterfaces` | The same accounts; 250 addresses in three requests where Kit sends one and is refused | `fetchAccounts` compared field for field; assignable to Kit's interface types without a cast |
| `writeKeyPair` | `writeArtemisKeyFile`, `readArtemisKeyFile` (Node), `encodeArtemisKeyFile`, `decodeArtemisKeyFile` | The same file, byte for byte. Written to a temporary file and renamed or linked into place, so the name holds a whole key or nothing; made directories are for the owner alone; the halves are checked; there is a reader | Each side's file loaded by the other; modes asserted on Linux; writes failed on purpose at each step |
| `createAsyncGeneratorWithInitialValueAndSlotTracking` | `iterateArtemisSlotTracked` | The same arguments and values. A failure is delivered after the values that arrived before it, where Kit's generator drops them | Both driven by one scripted request and subscription |

A seeded-fault check changed the error code in 432 places, and the tests failed for every one. For the client it was 213 of 261, for the key file text 126 of 143, for the file code on Linux 107 of 150 and for the slot-tracked iterable 62 of 80; those that passed were read and are listed by kind in the [adapter README](../tools/artemis-kit-adapter/README.md).

On Hermes on a Seeker (December 16, 2026) the tests for the errors, the clients, the slot-tracked iterable and the key file text pass. Against Kit's production build there, a node's failure is read into an error in 6.5 to 7.8 µs against 10.6 to 12.6 µs, a failed preflight with 20 log lines in 21.6 µs against 57.7 µs, and a client from five plugins with cleanups is made and disposed in 23.5 µs against 57.2 µs. That engine has no `Symbol.dispose`, and Kit's cleanup is then filed under the text key `undefined` until an application installs the symbol. On Node 26.15.0 the same conversions took 2.4 to 2.7 µs against 3.4 to 4.9 µs and the client 6.44 µs against 19.3 µs; on Node 22.16.0 the conversions are within the spread of the samples, and recognising an error by its code is level everywhere. Still open: the messages are not Kit's sentences; `pipe`, `getAbortablePromise` and `@solana/sysvars` have no counterpart here; and the other entry points throw their own error classes.

## Declared upstream dependency reachability

The [pinned graph audit](../tools/artemis-kit-adapter/dependency-audit.cjs) records the 43 reachable Solana source manifests at Kit 8.6.0 (including the umbrella package). It distinguishes declared source edges from installed and bundled dependencies. The peer-free staged Artemis Core currently covers address, text and binary codecs, legacy/V0 and V1 wire preparation and inspection, Kit transaction object mapping, lossless JSON, a structural HTTP transport and realtime subscriptions. Actual upstream graph reductions are not claimed; public compatibility and resolved graph measurements are still required.

### Standalone binary codec family (development)

The peer-free core /binary entry point implements a bounded schema compiler for integer (through 256 bits), f32/f64, byte/string, array, option and struct layouts, including static field projection. The pinned script compares u256, i256, f32 and f64 with Kit 8.6.0's codecs at every offset of a mixed record. Node local tests cover all compact-u16 values and 20,000 DataView reference layouts. This is a partial replacement surface for Kit's codecs-core, codecs-numbers and codecs-data-structures families; it is not a complete API-compatible substitute. Full generic composition, optional/omitted sentinel strategies, broader enum/union and collection semantics, float/fixed-point, offset/resize and actual Codama output qualification remain pending. Scoped dependent lengths, tagged unions, canonical map/set, required sentinel arrays and text codecs are implemented above. Review Kit 8.6.0 public semantics and [sentinel strategy PR](https://github.com/anza-xyz/kit/pull/2061) before adapting public contracts; preserve strict Artemis defaults separately from compatibility behavior. No new runtime or peer dependency is declared.

The engine also compiles the forms program accounts and instruction data use: an address scalar, length prefixes of u8, u16, u32, u64 or shortU16, remainder bytes, text and arrays, NUL-padded fixed text, options in a fixed slot, with zero meaning absent, or trailing, u16 and u32 union tags, named enums, tuples, constants and padding. The pinned script generates 1,200 schema pairs and compares 3,600 values with the equivalent Kit 8.6.0 codec compositions for encoded bytes, size, decode, read at an offset and fixed size, and again as members of a Kit struct. A local contract checks 13,500 generated values against an independent encoder, with hand-built Mint and token account fixtures. With the opt-in live flag the script finds devnet token accounts through filters positioned by the layout, and compares the layout, Kit's codec and the node's parsed view of each. Known differences from Kit are deliberate and listed in the [adapter guide](../tools/artemis-kit-adapter/README.md#program-account-and-instruction-forms): Artemis refuses a zero value in an untagged slot, NUL inside fixed text and a remainder field that is not last. Additional comparisons cover bit arrays in both directions, custom option markers, offset callbacks and big-endian fields. Artemis uses null for absence. Kit's `Option<T>` object, TypeScript enum reflection and error codes are outside this interface. Malformed inputs have local tests without a differential guarantee.

The binary facade now exposes a structural fixed/variable offset codec interface with a separate permissive-consumption decode entry point. Five local Node contract groups and an isolated structural type check passed; upstream Kit composition is type-checked in the pinned consumer fixture, and the pinned script places generated layouts inside Kit struct codecs at runtime and compares the bytes. It does not reproduce every upstream error or collection behavior.

A [layout benchmark against Kit](PERFORMANCE_BENCHMARKS.md#recorded-javascript-results-against-solana-kit-860) is recorded for three records on desktop Node. Recorded internal projected-read evidence is scoped to one synthetic fixed layout and pinned source; the [sample file](../tools/artemis-kit-adapter/bench-binary-results.json) includes a direct DataView baseline and explicit validation differences. No upstream dependency graph reduction is counted from this new partial codec family. The offline verification command is separate from the full upstream gate.

# Artemis Solana SDK

Artemis by [Bluefoot Labs](https://www.bluefootlabs.xyz/). Built by [MoonManQuark](https://x.com/moonmanquark), part of the Selenus stack by Bluefoot Labs.

Artemis is an independent, mobile-first Kotlin Solana SDK. It owns its application-side transaction compiler, wire codecs, RPC, realtime and execution pipeline, with migration adapters for existing Solana client libraries.

[Website](https://www.selenus.xyz/) · [Solana Mobile adoption](docs/ADOPTING_ARTEMIS_WITH_SOLANA_MOBILE.md) · [Compatibility and evidence](docs/PARITY_MATRIX.md)

**Release status:** this checkout is the unpublished `2.4.0-dev.0` development line. The latest tagged stable release is [v2.3.0](https://github.com/QuarksBlueFoot/Selenus-Artemis-Solana-SDK-/releases/tag/v2.3.0). Check Maven Central for availability of individual artifacts; the source version is not a publication guarantee. Full branch CI and mobile-device conformance remain release gates.

Native legacy, v0 and v1 transactions, JSON-RPC, WebSocket subscriptions, MWA, Seed Vault, Token-2022, selected NFT/DAS, Solana Pay, Jupiter, Anchor and Actions integrations live in one modular Kotlin dependency graph. MWA and Seed Vault remain platform protocol and custody boundaries.

[![Maven Central](https://img.shields.io/maven-central/v/xyz.selenus/artemis-core?style=flat-square)](https://central.sonatype.com/search?q=xyz.selenus)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg?style=flat-square)](LICENSE)

## Why Artemis

the kotlin/android solana story is fragmented. you ship `mobile-wallet-adapter-clientlib-ktx` for MWA, `seedvault-wallet-sdk` for Seed Vault access on Saga and Seeker, `solana-kmp` or Sol4k for RPC and transactions, Metaplex KMM for NFT metadata, and you still hand-roll a websocket layer, a retry pipeline, and a DAS client.

five dependencies. five opinions about coroutines. five version matrices. zero shared reliability story.

Artemis is one dependency graph, one coroutine-first surface, one `ArtemisMobile.create()` call for the full stack. every module pulls weight. `artemis-rpc` ships 92 typed JSON-RPC methods with a batch DSL and a real circuit breaker. `artemis-ws` runs a real websocket with deterministic resubscribe on reconnect. `artemis-vtx` drives a simulate + retry + priority-fee transaction pipeline. `artemis-wallet-mwa-android` speaks MWA 2.x end to end with P-256 association, AES-128-GCM session crypto, HKDF-SHA256 key derivation, and Sign-In With Solana.

Artemis is the client SDK layer above Solana Mobile Stack primitives. It does not replace MWA, Seed Vault, wallet approval UX, or the Solana Mobile platform. If you can't rewrite call sites, the source-compatible `interop/artemis-*-compat` shims let you swap Maven coordinates and keep your imports. one dep, not five.

## What you get

* JSON-RPC client. 92 typed Solana methods, batch DSL, blockhash cache, endpoint pool, three-state circuit breaker (`Closed`/`Open`/`HalfOpen`) at [foundation/artemis-rpc/src/jvmMain/kotlin/com/selenus/artemis/rpc/CircuitBreaker.kt](foundation/artemis-rpc/src/jvmMain/kotlin/com/selenus/artemis/rpc/CircuitBreaker.kt). method surface at [foundation/artemis-rpc/src/commonMain/kotlin/com/selenus/artemis/rpc/RpcApi.kt](foundation/artemis-rpc/src/commonMain/kotlin/com/selenus/artemis/rpc/RpcApi.kt).
* WebSocket realtime. auto-reconnect, deterministic resubscribe, heartbeat, polling fallback, typed `ConnectionState` StateFlow at [foundation/artemis-ws/src/commonMain/kotlin/com/selenus/artemis/ws/ConnectionState.kt](foundation/artemis-ws/src/commonMain/kotlin/com/selenus/artemis/ws/ConnectionState.kt).
* Transaction engine. blockhash management, simulation, retry pipeline, durable nonce, priority fees, address lookup tables, v0 and v1 transactions. one entry point at [foundation/artemis-vtx/src/commonMain/kotlin/com/selenus/artemis/vtx/TxEngine.kt](foundation/artemis-vtx/src/commonMain/kotlin/com/selenus/artemis/vtx/TxEngine.kt).
* Wallet abstraction. local keypair, raw signer, and adapter signing all collapse into one `WalletSession`. lifecycle handled by `WalletSessionManager` at [mobile/artemis-wallet/src/commonMain/kotlin/com/selenus/artemis/wallet/WalletSessionManager.kt](mobile/artemis-wallet/src/commonMain/kotlin/com/selenus/artemis/wallet/WalletSessionManager.kt).
* Mobile Wallet Adapter 2.0 for Android. protocol implementation at [mobile/artemis-wallet-mwa-android/src/main/kotlin/com/selenus/artemis/wallet/mwa/protocol/](mobile/artemis-wallet-mwa-android/src/main/kotlin/com/selenus/artemis/wallet/mwa/protocol/) (P-256, AES-128-GCM, HKDF-SHA256, Base64Url, MWA RPC, MWA WebSocket server, Sign-In With Solana).
* Saga Seed Vault for hardware-backed key custody at [mobile/artemis-seed-vault/](mobile/artemis-seed-vault/).
* DAS query layer. Helius primary, RPC fallback, composite router that does failover with cooldown. files: [HeliusDas.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/das/HeliusDas.kt), [RpcFallbackDas.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/das/RpcFallbackDas.kt), [CompositeDas.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/das/CompositeDas.kt).
* Compressed NFT (Bubblegum) transfers, marketplace preflight, standalone ATA ensurer at [ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/).
* Framework event bus. wallet, transaction, realtime, and DAS lifecycle all flow through one `Flow<ArtemisEvent>`. impl at [foundation/artemis-core/src/commonMain/kotlin/com/selenus/artemis/core/ArtemisEvent.kt](foundation/artemis-core/src/commonMain/kotlin/com/selenus/artemis/core/ArtemisEvent.kt).
* Token-2022, Metaplex Token Metadata, MPL Core, Candy Machine v3, Solana Pay, Anchor IDL, Jupiter, and Solana Actions integrations under [ecosystem/](ecosystem/).
* `ArtemisMobile.create()` wires every layer above into one object. drops your app from "import five SDKs" to a single call. source at [ArtemisMobile.kt](mobile/artemis-wallet-mwa-android/src/main/kotlin/com/selenus/artemis/wallet/mwa/ArtemisMobile.kt).

## Install

For released modules, use the versions listed in [Maven Central](https://central.sonatype.com/search?q=xyz.selenus). For example, the stable tagged core coordinate is `xyz.selenus:artemis-core:2.3.0`. The following setup targets the unpublished development source.

Clone this repository, run `./publish.sh` to build a local staging repository, then point your application at that directory. No upload occurs.

```kotlin
repositories {
    maven { url = uri("/path/to/artemis/build/staging-deploy") }
    mavenCentral()
    google()
}

dependencies {
    // Align all Artemis modules on one version.
    implementation(platform("xyz.selenus:artemis-bom:2.4.0-dev.0"))

    // Foundation (KMP)
    implementation("xyz.selenus:artemis-core")
    implementation("xyz.selenus:artemis-rpc")
    implementation("xyz.selenus:artemis-ws")
    implementation("xyz.selenus:artemis-tx")
    implementation("xyz.selenus:artemis-vtx")
    implementation("xyz.selenus:artemis-programs")

    // Mobile
    implementation("xyz.selenus:artemis-wallet")
    implementation("xyz.selenus:artemis-wallet-mwa-android")
    implementation("xyz.selenus:artemis-seed-vault")

    // NFT, DAS, marketplace
    implementation("xyz.selenus:artemis-cnft")

    // Optional ecosystem modules
    implementation("xyz.selenus:artemis-token2022")
    implementation("xyz.selenus:artemis-jupiter")

    // Optional source-compatible migration shims
    implementation("xyz.selenus:artemis-mwa-compat")
    implementation("xyz.selenus:artemis-sol4k-compat")
    implementation("xyz.selenus:artemis-multimult-compat")
}
```

The `version` field in [gradle.properties](gradle.properties) is the local build version. The React Native package and its native bindings use the matching development version; external registry publishing is explicitly gated.

compatibility and claim boundaries live in [docs/PARITY_MATRIX.md](docs/PARITY_MATRIX.md), [docs/compatibility/replacement-matrix.md](docs/compatibility/replacement-matrix.md), [docs/drop-in-compatibility.md](docs/drop-in-compatibility.md), and [docs/claims.md](docs/claims.md). Solana Mobile-specific guidance is in [docs/solana-mobile.md](docs/solana-mobile.md). A compile-checked Android migration sample lives at [samples/mwa-compat-migration/README.md](samples/mwa-compat-migration/README.md).

## Quick start

### One call, full stack

`ArtemisMobile.create()` builds RPC + MWA wallet + TxEngine + session manager + realtime + DAS + marketplace from a single Activity. that's it.

```kotlin
val artemis = ArtemisMobile.create(
    activity     = this,
    identityUri  = Uri.parse("https://myapp.example.com"),
    iconPath     = "https://myapp.example.com/favicon.ico", // absolute HTTPS
    identityName = "My App",
    rpcUrl       = "https://mainnet.helius-rpc.com/?api-key=YOUR_KEY",
    wsUrl        = "wss://atlas-mainnet.helius-rpc.com/?api-key=YOUR_KEY",
    dasUrl       = "https://mainnet.helius-rpc.com/?api-key=YOUR_KEY"
)

// Every wallet op goes through the session manager. It connects lazily,
// caches the auth token, retries on session expiration, and fires lifecycle events.
val sig = artemis.sessionManager.withWallet { session ->
    session.sendSol(recipient, 1_000_000_000L)
}
```

constructor lives at [ArtemisMobile.kt:85](mobile/artemis-wallet-mwa-android/src/main/kotlin/com/selenus/artemis/wallet/mwa/ArtemisMobile.kt#L85).

### Realtime account and signature subscriptions

```kotlin
artemis.realtime.connect()

val handle = artemis.realtime.subscribeAccount(
    pubkey = artemis.session.publicKey.toBase58(),
    commitment = "confirmed"
) { info ->
    println("lamports: ${info.lamports}, slot: ${info.slot}")
}

artemis.realtime.subscribeSignature(txSignature) { confirmed ->
    println("confirmed: $confirmed")
}

handle.close()
```

watch the transport directly:

```kotlin
artemis.realtime.state
    .onEach { state ->
        when (state) {
            is ConnectionState.Connected     -> hideOfflineBanner()
            is ConnectionState.Reconnecting  -> showBanner("reconnecting...")
            is ConnectionState.Closed        -> showBanner("offline")
            else -> Unit
        }
    }
    .launchIn(scope)
```

`ConnectionState` is at [ConnectionState.kt](foundation/artemis-ws/src/commonMain/kotlin/com/selenus/artemis/ws/ConnectionState.kt). every transition carries a monotonic `epoch`, so a fresh connect and a reconnect that lands back on `Connected` are not the same event. yes we built that because we got tired of pretending RPC failures don't happen.

### Framework event bus

every subsystem publishes through one `Flow<ArtemisEvent>`. no per-module listener wiring.

```kotlin
ArtemisEventBus.events
    .onEach { event ->
        when (event) {
            is ArtemisEvent.Wallet.Connected      -> analytics.track("wallet_connected", event.publicKey)
            is ArtemisEvent.Tx.Confirmed          -> refreshBalances()
            is ArtemisEvent.Realtime.StateChanged -> banner.update(event.stateName)
            is ArtemisEvent.Das.ProviderFailover  -> log.warn("DAS failover: ${event.reason}")
            else -> Unit
        }
    }
    .launchIn(scope)
```

want one slice:

```kotlin
ArtemisEventBus.wallet().onEach { ... }.launchIn(scope)
ArtemisEventBus.tx().onEach { ... }.launchIn(scope)
ArtemisEventBus.realtime().onEach { ... }.launchIn(scope)
```

bus is wired into `WalletSessionManager`, `RealtimeEngine`, `TxEngine`, and `CompositeDas` automatically. source at [ArtemisEvent.kt](foundation/artemis-core/src/commonMain/kotlin/com/selenus/artemis/core/ArtemisEvent.kt).

### NFT queries with automatic fallback

```kotlin
val das: ArtemisDas = CompositeDas(
    primary  = HeliusDas(rpcUrl = "https://mainnet.helius-rpc.com/?api-key=$KEY"),
    fallback = RpcFallbackDas(rpc)
)

val nfts: List<DigitalAsset> = das.assetsByOwner(walletPubkey)
val asset: DigitalAsset?     = das.asset("GdR7...")
val collection               = das.assetsByCollection("CollMint...")
```

when Helius times out, gets rate-limited, or errors, `CompositeDas` re-issues against `RpcFallbackDas`. fallback synthesizes the same `DigitalAsset` view from `getTokenAccountsByOwner` plus the Metaplex metadata PDA. after a failure the primary stays cooled off for 30 seconds, so a burst of calls does not pay the timeout repeatedly. source at [CompositeDas.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/das/CompositeDas.kt).

### ATA ensurer for token transfers

```kotlin
val ensurer = AtaEnsurer(rpc)

val resolution = ensurer.resolve(
    payer = wallet.publicKey,
    owner = recipient,
    mint  = usdcMint
)

val instructions = buildList {
    resolution.createIx?.let(::add)         // only added when the ATA does not exist
    add(tokenTransfer(source, resolution.ata, amount))
}
```

batched variant for airdrops uses a single `getMultipleAccounts` call for N destinations. cache invalidates on a 10 second TTL. source at [AtaEnsurer.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/AtaEnsurer.kt).

### Compressed NFT transfer

```kotlin
val result = artemis.marketplace.transferCnft(
    wallet     = artemis.wallet,
    dasClient  = myDasClient,
    assetId    = "GdR7...",
    merkleTree = Pubkey.fromBase58("tree..."),
    newOwner   = recipientPubkey
)
```

preflight runs by default. validates ownership, frozen state, and (for standard NFTs) destination ATA presence. source at [MarketplaceEngine.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/MarketplaceEngine.kt) and [MarketplacePreflight.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/MarketplacePreflight.kt).

### Plain transactions

```kotlin
val ix = SystemProgram.transfer(
    from     = wallet.publicKey,
    to       = recipient,
    lamports = 500_000_000L
)

val engine = TxEngine(rpc)
val result = engine.execute(
    instructions = listOf(ix),
    signer       = keypair,
    config       = TxConfig(retries = 3, simulate = true, computeUnitPrice = 1000L)
)
```

pipeline runs `prepare → simulate → sign → send → confirm` and emits `ArtemisEvent.Tx.Sent / Confirmed / Failed / Retrying` to the event bus on the way through. source at [TxEngine.kt](foundation/artemis-vtx/src/commonMain/kotlin/com/selenus/artemis/vtx/TxEngine.kt).

the pipeline will not sign the same action twice by accident. a dropped connection resends the same signed bytes. a confirmation timeout comes back as `TxResult.ConfirmationFailed` with the signature to check. a replacement with a new blockhash is only built once the first transaction can no longer land.

### v1 transactions

v1 (SIMD-0385) raises the size limit from 1232 to 4096 bytes and lists up to 64 accounts directly, so most transactions that needed an address lookup table no longer do. same instructions, one config field:

```kotlin
val result = engine.execute(
    instructions = instructions,
    signer       = keypair,
    config       = TxConfig(version = TxVersion.V1, computeUnitPrice = 1000L)
)
```

v1 has two sharp edges and the engine handles both. the compute unit limit and the loaded-accounts limit default to zero, which fails any transaction that runs a program, so the engine sizes them from the simulation. and ComputeBudget instructions are ignored for configuration but still charged, so they get moved into the header.

`TxConfig()` now defaults to `TxVersion.AUTO` with V1 preferred. Wallet sessions intersect that choice with advertised transaction capabilities. Raw external signing callbacks do not advertise capabilities, so explicitly restrict `allowedTransactionVersions` or select `TxVersion.V0` / `TxVersion.LEGACY` for older signers and clusters. `TxConfig(version = TxVersion.AUTO, preferV1 = false)` retains V0-first adaptive selection. This is a change in the unpublished 2.4 development behavior, not a removal of earlier wire formats. V1 is live on mainnet; the active defaults are 4096 bytes and 64 accounts. Larger proposed limits are explicit configuration only.

```kotlin
val planner = engine.planner(
    feePayer = keypair.publicKey,
    config = TxConfig(version = TxVersion.AUTO, preferV1 = true)
)
val footprint = planner.footprint(instructions)
val plan = planner.plan(InstructionPlan.sequence(instructions))
val outcome = engine.execute(plan, listOf(keypair),
    config = TxConfig(version = TxVersion.AUTO, preferV1 = true))
```

`TransactionFootprint` reports bytes, accounts, signatures and instructions without serializing intermediate candidates. For V1, the planner calls `V1MessageCompiler.measure`, which shares configuration resolution and structural validation with the compiler without constructing ordered account lists, compiled instruction objects or account-index buffers. Parallel packing favors shared account layouts through marginal wire-cost scoring. Packed writes use bounded exponential probes and binary refinement. Packing is heuristic; it does not guarantee globally minimal transaction count.

### Measurement qualification

The V1 structural scan passed 10,000 randomized isolated JVM comparisons against the previous layout and index construction algorithm. In a 24-instruction shared-account workload, five alternating 100,000-operation rounds on Kotlin/JVM 1.9 and Java 21 reported median 6.68 µs / 5,712 allocated bytes for the earlier algorithm and 4.23 µs / 2,848 bytes for the structural scan. The isolated harness used test dependencies: these are not full-SDK or competitor benchmarks. The new compiler and planner integration has its own regression tests and remains subject to full build qualification.

Ordinary V1-first planning now retains a per-bin account topology during sequential packing, packed-write probing and parallel bin scoring. Candidate probes compute the union's marginal wire footprint without rescanning the accepted prefix or copying its account map; only the winning candidate is appended. The compiler and planner share footprint validation and V1 budget resolution. Inline ComputeBudget instructions, durable nonces and AUTO candidates requiring another format use the full measurement path. Keep input instructions and their backing buffers stable while planning. The engine reserves the final fee-field width before choosing a provisional simulation format.

Run the opt-in full native JVM workloads described in [V1 measurement benchmark](docs/V1_MEASUREMENT_BENCHMARK.md) to compare measurement with compiled-message construction and cached topology unions with fresh scans. The isolated repeated-probe results are not end-to-end or competitor measurements.

### Resource-aware packing

An optional `PlanResourcePolicy` adds caller-supplied compute and loaded-account estimates to the exact structural constraints. Resource totals are accumulated once per accepted bin, and marginal probes reuse those totals alongside the incremental account topology. The policy also applies to the legacy/V0 measurement fallback and packed writes.

```kotlin
val profiles = InstructionResourceProfiles(listOf(
    InstructionResourceProfile(programId, discriminator,
        InstructionResourceEstimate(measuredComputeUnits, measuredLoadedBytes))
))
val planner = engine.planner(payer.publicKey)
    .withResourcePolicy(PlanResourcePolicy(
        maxComputeUnits = 1_000_000,
        maxLoadedAccountBytes = 16L * 1024 * 1024,
        estimate = profiles::estimate
    ))
val plan = planner.plan(instructions)
```

Profiles match program address and a nonempty instruction discriminator prefix; ambiguous prefixes are rejected. Generated Kotlin builders emit the same native instructions and can use these profiles without runtime schema parsing. Estimates come from application measurements, not automatically from the schema. Missing required estimates fail unless explicitly reserved using a fallback. Loaded bytes are summed even for shared accounts. The ceilings are planning constraints only: the engine still applies its own configured budget, inline instructions and simulation policy. Supply reserves for synthesized instructions and use the same transaction configuration for planning and execution. See [resource-aware planning](docs/RESOURCE_PLANNING.md) for the precise contract and qualification.

### Bounded, dependency-aware plan execution

```kotlin
import com.selenus.artemis.vtx.PlanExecutionPolicy
import com.selenus.artemis.vtx.PlanAccountPolicy
import com.selenus.artemis.vtx.execute

val outcome = engine.execute(
    plan = plan,
    signers = listOf(keypair),
    config = TxConfig(version = TxVersion.AUTO, preferV1 = true),
    policy = PlanExecutionPolicy(
        maxInFlight = 8,
        accountPolicy = PlanAccountPolicy.STATE_AWARE
    )
)
```

The dispatcher compiles nested plans into a linear-size fork/join graph. A sequence's next stage waits for all required predecessors to succeed; independent branches continue when a sibling fails. Outcomes remain in original plan order. The default `BOUNDED` policy admits at most eight transaction pipelines at once; configure 1–256. `STATE_AWARE` additionally gates declared account read/write conflicts and permits overlapping fee-only uses of the common payer. Explicit uses of the payer conflict with other payer uses. `ALL_ACCOUNTS` includes every fee write and serializes execution with a common payer.

A configured durable nonce forces serial execution in every policy; a non-success stops subsequent work in that plan to avoid racing an unresolved nonce. External signer approvals are serialized by default. These are per-plan client-side controls, not global account locks or a guarantee of validator admission. Account contention policy does not create semantic dependencies between independent branches: express those as sequences. Keep input instructions and configuration stable during execution. Bounded ready-queue lookahead can defer an otherwise independent task.

The dispatcher passed isolated JVM checks with a 1,000-task plan capped at five live operations, nested dependencies, account admission, nonce failure, empty barriers and cancellation. A cancelled child now cancels the entire plan, including in-flight siblings, instead of leaving the dispatcher waiting for a missing completion. Cancellation is not proof that a submitted transaction failed. Another 100 isolated cancellation cases passed; full module CI and live-network performance qualification remain outstanding.

### Generate typed program clients (Codama 1.x fixed-layout subset)

Artemis includes a dependency-free Python build-time renderer that emits Kotlin clients using the native transaction and wire-view APIs. It accepts a primary program's fixed-width Codama 1.x account and instruction descriptions, including compatible Hopper exports.

```sh
python3 tools/artemis-codegen/generate.py program.codama.json ProgramClient.kt \
    --package com.example.program
```

Use repeatable `--account` or `--instruction` selectors to choose supported nodes. If omitted, all nodes in that category are rendered. The generated account readers check owner, exact byte size and all declared constant field discriminators before borrowing the payload. Instruction builders preserve account order and signer/writable flags, encode fixed-width constants and scalar arguments into one exact-size payload, and emit native Artemis `Instruction` values. Fixed public-key and program-ID account defaults are bound by the generated builder rather than exposed as overridable inputs.

Supported types include little-endian signed and unsigned integers up to 64 bits, one-byte booleans, public keys and fixed byte fields. Dynamic layouts, variable-sized arguments, optional account slots, PDA/resolver defaults, remaining accounts, defined-type links and unsupported discriminator forms fail explicitly. Codama 2.x is not supported. The generated schema digest identifies the input document, not an on-chain deployment or audited program. Borrowed buffers must remain stable; the account owner, size and discriminator checks do not establish every program-specific invariant.

See [generator usage and scope](tools/artemis-codegen/README.md). The generator's seven standalone tests passed, including an exact Kotlin fixture regeneration check. The native Kotlin fixture tests are included in the SDK's JVM gate, which remains unqualified on the current branch.

### Borrowed account state and exact unsigned amounts

```kotlin
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.SolanaPrograms
import com.selenus.artemis.token2022.TokenMintView
import com.selenus.artemis.token2022.TokenStateFormat
import com.selenus.artemis.token2022.Token2022Tlv

val account = requireNotNull(rpc.getAccountInfoUnsigned(mintAddress))
val format = when (account.owner) {
    SolanaPrograms.TOKEN_PROGRAM -> TokenStateFormat.SPL_TOKEN
    SolanaPrograms.TOKEN_2022_PROGRAM -> TokenStateFormat.TOKEN_2022
    else -> error("Unexpected mint program")
}
val mint = TokenMintView.open(account.data, format)
val supply: ULong = mint.supply
val authority = mint.mintAuthority?.let { Pubkey(it.copyBytes()) }
val fee = mint.extensions?.let {
    Token2022Tlv.findValue(it, Token2022Tlv.ExtensionType.TRANSFER_FEE_CONFIG)
}
```

`WireView` and `WireCursor` are bounded little-endian readers over a caller-owned buffer. Slices and token address fields borrow the existing bytes; use `copyBytes()` for an owned array or `snapshot()` to isolate a view. Keep borrowed backing bytes stable during use. Opening a mint or holding view checks the base layout, option tags, account type and padding; it does not validate extension-specific semantics or verify the RPC program owner. The caller must check the owner. `findValue` validates only the scanned prefix through the selected extension; use `decodeViews` to scan the complete initialized TLV sequence. Unknown extension values can still be inspected.

Native RPC exposes `getBalanceUnsigned`, `getAccountInfoUnsigned`, `getMultipleAccountsUnsigned`, `getTokenAccountInfoUnsigned` and `getMintInfoUnsigned`. Monetary values are read as `ULong` without floating-point conversion. Missing accounts remain null; malformed values raise `RpcProtocolException`. Legacy monetary `Long` methods throw `RpcUnsignedRangeException` when the amount cannot fit. Legacy `AccountInfo.rentEpoch` retains the raw unsigned bits for source compatibility; use `rentEpochUnsigned` (the rent-exempt sentinel is `ULong.MAX_VALUE`, or -1 as a signed Long). Account equality now includes data, executable state and rent epoch. Encoded data honors its base58/base64 tag, and a bare string follows the RPC binary/base58 convention; unsupported compressed data is rejected. The sol4k shim delegates these account reads to the same native parser and adapts to its BigInteger result shape.

The isolated JVM wire/token-state harness passed 100,000 randomized comparisons against little-endian ByteBuffer reads, all 247 truncated mint/holding base sizes, invalid ranges, token tags and borrowed/snapshot checks. Full TLV, RPC and compatibility regression execution remains a release gate.

### Split-service RPC routing (RPC 2.0)

Solana's December 2026 [RPC 2.0 migration guidance](https://solana.com/upgrades/rpc-v2-0-and-agave-rpc-removal) describes the planned Agave v5.0 split between account state, ledger history and live-node RPC. For self-hosted or explicitly configured separate endpoints on the same cluster:

```kotlin
val router = RpcRouter.rpc2(
    accountEndpoints = listOf(accountRpc),
    historyEndpoints = listOf(historyRpc),
    liveEndpoints = listOf(validatorRpc)
)
val rpc = RpcApi(JsonRpcClient(router))
```

The native JVM router assigns all 31 planned moved methods to the two read services, plus the proposed getTokenAccountsByMint and getTransactionsForAddress extensions to their respective services. Other methods use the configured live-node pool. The extensions require raw RPC calls with service-appropriate parameters; typed wrappers and deployed provider conformance remain pending. The endpoint/method observation cache learns from correlated successful responses and method-not-found errors, with bounded capacity and expiry. Only allowlisted single reads may discover another configured endpoint after method-not-found. Routed read batches are partitioned by endpoint and restored to the original request order; per-item failures remain visible. Cross-service batches containing writes or unknown methods fail before dispatch. Batches containing writes or unknown methods are not automatically replayed after a transport failure.

Optional rate limits count logical calls, including every batch item, and reserve the group budget atomically. Oversized groups are rejected before any HTTP dispatch. Routed read-group transport retries remain on their selected endpoint; a missing method in a batch is observed for later requests, not replayed. No endpoint is assumed to be current or fully indexed merely because a method responds. See [RPC 2.0 routing](docs/RPC_2_ROUTING.md) for configuration, commitment and index-coverage boundaries.

### Context-aware account reads

The native unsigned account API has opt-in contextual variants that retain the provider-reported slot and API version. Set a minimum evaluation slot explicitly, including when carrying a freshness floor between separately routed account and history operations:

```kotlin
val before = rpc.getBalanceUnsignedWithContext(address)
val snapshot = rpc.getAccountInfoUnsignedWithContext(
    address,
    RpcReadOptions(
        commitment = "confirmed",
        minContextSlot = before.context.slot
    )
)
val account = snapshot.value
```

The slot is an exact unsigned 64-bit integer. A response below the requested floor raises RpcStaleContextException before account bytes are decoded. Missing or malformed context raises RpcProtocolException; a missing account retains its valid context. getMultipleAccountsUnsignedWithContext requires 1 to 100 addresses and preserves their positions in a single response instead of silently creating several snapshots. Existing value-only methods retain their signatures and behavior. The context is provider-reported, not independent proof of freshness, commitment, cluster identity or index completeness.

### Historical transaction inspection

```kotlin
val result = HistoricalTransactionReader(rpc).fetch(signature)
if (result is HistoricalTransactionResult.Found) {
    val receipt = result.receipt
    val instructions = receipt.inspectInstructions()
    val original = receipt.transaction
    val execution = receipt.executionOutcome
}
```

A single base64 getTransaction request supports legacy, V0 and V1 history. The reader verifies all required signatures and the requested transaction ID, checks the reported version when present, and preserves the original message bytes. V0 loaded accounts come from historical receipt metadata rather than present-day ALT reads. The account layout retains signer roles, declared writable privileges and table/index provenance. Missing historical resolution yields null from inspectInstructions rather than guessing. NotFound is an unavailable receipt, not proof of non-execution; null metadata is distinct from a successful or failed execution outcome. A receipt's metadata and lookup addresses are RPC assertions, not cryptographically authenticated by the signed message. See [history and contextual reads](docs/HISTORY_AND_CONTEXT.md).

### Scoped RPC request options

Use an optional deadline and reduced attempt budget for one logical request, or scope them across typed RPC calls without duplicating the transport, router, request ID sequence or connection pool:

```kotlin
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcRequestOptions

val scoped = client.withRequestOptions(
    RpcRequestOptions(timeoutMs = 2_000, maxAttempts = 1)
)
val account = RpcApi(scoped).getAccountInfoUnsigned(address)
```

The JVM client's deadline covers route selection, rate limiting, transport and retry delays. For a routed batch the deadline covers every group, while the attempt limit applies per group. It cannot increase the client's configured retry limit. Native OkHttp calls are cancelled when the calling coroutine is cancelled. Blocking custom transports run on interruptible IO but must cooperate with interruption or supply their own timeouts. These are per-call deadlines, not a deadline for an entire multi-call transaction workflow. A deadline after submission is not proof that the transaction was rejected.

### RPC response integrity

The native HTTP client correlates response IDs to requests, verifies the JSON-RPC version and result/error shape, and checks batch cardinality and duplicate/unknown IDs before returning any batch result. A valid null result stays null. An explicit null error alongside a result is tolerated for provider compatibility. Valid application errors preserve their structured fields and do not penalize a healthy endpoint; the node-unhealthy error is tracked separately.

Malformed responses raise `RpcProtocolException` and are not retried by the transport. Known reads and simulation retain bounded retries. The native HTTP client does not automatically replay submissions or unknown methods; built-in OkHttp follow-ups are suppressed for those requests. Custom transports and interceptors must also avoid hidden write replay.

TxEngine owns exact-byte rebroadcast and preserves the original blockhash context and signature once delivery becomes uncertain. A later rejection cannot clear that uncertainty. Only a correlated, structured preflight blockhash rejection before possible delivery permits automatic rebuilding. A finalized height past the validity window stops rebroadcast; missing history does not prove non-execution, so `BlockhashExpiredException` retains the signature for reconciliation rather than causing a replacement. Processed errors are not treated as confirmed failures, and malformed signature-status cardinality or missing execution outcome fields are rejected. See [submission recovery and request deadlines](docs/RPC_REQUEST_LIFECYCLE.md) for the exact contract. These safeguards describe the native JsonRpcClient and TxEngine path, not a guarantee for every lower-level sender or provider.

Native signing rejects unauthorized message changes. Wallet-controlled sign-and-send normally returns a submission signature, not proof of the exact landed message. Set `TxConfig(verifyWalletSubmission = true)` to require a confirmed receipt, verify its signatures and compare its message bytes against the prepared message. This option waits for confirmation even when `awaitConfirmation` is false. A successful checked receipt sets `walletMessageVerified`; an integrity failure retains the known signature through `signatureOrNull` and does not automatically resubmit. This is post-broadcast detection, not prevention; use sign-only execution when pre-broadcast intent verification is required.

See the [Solana Foundation v0 migration notice](https://solana.com/upgrades/transaction-v0-removal) for the proposed retirement of live v0 submissions. Historical v0 decoding remains supported. To migrate a compiled V0 message, resolve its lookup tables for the intended slot and choose a valid lifetime explicitly:

```kotlin
val old = WireTransaction.decodeBase64(encodedV0) as WireTransaction.V0
val migrated = V0Migration.toV1(
    source = old.message,
    lookupTables = resolvedTables,
    lifetime = freshBlockhash,
    config = V1TransactionConfig(computeUnitLimit = measuredLimit)
)
val unsigned = WireTransaction.unsigned(migrated)
```

The migration directly remaps account indexes and preserves original static and loaded account privileges, including unused signers. Well-formed compute-budget settings become V1 header fields; duplicate or unsupported budget instructions are refused. Supply an explicit compute-unit limit when V0 used an implicit one. The resulting transaction is unsigned; simulate it and collect fresh signatures before submission. Durable-nonce lifetimes must be selected for the nonce account rather than replaced indiscriminately.

building or reading transactions without the engine:

```kotlin
// build and sign
val tx = V1MessageCompiler.compileAndSign(
    feePayer        = keypair,
    recentBlockhash = blockhash,
    instructions    = instructions
)
rpc.sendTransaction(tx.serialize())

// read any format without knowing which one it is
val wire = WireTransaction.decodeBase64(base64FromAnApi)
wire.version          // LEGACY, V0 or V1
wire.feePayer
wire.missingSigners()
val signed = wire.signedBy(listOf(keypair))   // message bytes are kept as they were
```

sources: [MessageV1.kt](foundation/artemis-vtx/src/commonMain/kotlin/com/selenus/artemis/vtx/MessageV1.kt), [V1MessageCompiler.kt](foundation/artemis-vtx/src/commonMain/kotlin/com/selenus/artemis/vtx/V1MessageCompiler.kt), [WireTransaction.kt](foundation/artemis-vtx/src/commonMain/kotlin/com/selenus/artemis/vtx/WireTransaction.kt). the codec is checked against a transaction confirmed on mainnet in [TransactionV1Test.kt](foundation/artemis-vtx/src/commonTest/kotlin/com/selenus/artemis/vtx/TransactionV1Test.kt).

## Module rings

strict downward-only deps. Foundation never depends on anything above it. Mobile depends only on Foundation. Ecosystem depends on Foundation. Advanced never leaks into the core path.

```text
Ring 1  Foundation   core, rpc, ws, tx, vtx, programs, errors, logging, compute       [KMP]
Ring 2  Mobile       wallet [KMP], wallet-mwa-android [Android], wallet-mwa-walletlib-android,
                     seed-vault [Android]
Ring 3  Ecosystem    token2022, metaplex, mplcore, cnft, candy-machine,
                     solana-pay, anchor, jupiter, actions                              [KMP]
Ring 4  Advanced     privacy, streaming, simulation, batch, scheduler, offline,
                     portfolio, replay, gaming, depin, nlp, intent, universal, preview
Ring 5  Presets      discriminators, nft-compat, tx-presets,
                     candy-machine-presets, presets
Ring 6  Interop      mwa-compat, mwa-clientlib-compat, mwa-walletlib-compat,
                     mwa-common-compat, seedvault-compat, sol4k-compat,
                     solana-kmp-compat, metaplex-android-compat,
                     rpc-core-compat, web3-solana-compat
```

full ring map and dep rules are in [docs/ARCHITECTURE_OVERVIEW.md](docs/ARCHITECTURE_OVERVIEW.md) and [docs/DEPENDENCY_RULES.md](docs/DEPENDENCY_RULES.md).

### Foundation

| Module | What it does |
|--------|--------------|
| `artemis-core` | Pubkey, Keypair, Base58, PDA derivation, Ed25519, SHA-256, Base64. `EventBus`, `ArtemisEvent`, `StateManager`. |
| `artemis-rpc` | 92 Solana JSON-RPC methods, typed result wrappers, batch DSL via `BatchRequestBuilder`, `BlockhashCache`, endpoint pool, three-state `CircuitBreaker`. |
| `artemis-ws` | `SolanaWsClient` (auto-reconnect, deterministic resubscribe, heartbeat, polling fallback), `RealtimeEngine` (typed account/signature/program subscriptions), `ConnectionState` StateFlow. |
| `artemis-tx` | Legacy transaction construction, serialization, signing, durable nonce. |
| `artemis-vtx` | v0 and v1 transactions, `WireTransaction` decoder for every format, address lookup tables, `TxEngine` pipeline, retry policy, dynamic priority fee, ALT planner. |
| `artemis-programs` | System (12 instruction builders), Token (10 builders), Associated Token, Compute Budget, Stake (5 builders). |
| `artemis-errors` | Structured Solana error types, on-chain error decoding. |
| `artemis-logging` | Lightweight structured logging. |
| `artemis-compute` | Compute unit estimation, priority fee helpers. |

### Mobile

| Module | What it does |
|--------|--------------|
| `artemis-wallet` | `WalletAdapter` interface, `WalletSession` (Local / Adapter / Raw signing), `WalletSessionManager` with lazy connect, retry, and lifecycle callbacks. |
| `artemis-wallet-mwa-android` | Mobile Wallet Adapter 2.0 **client**. P-256 association, AES-128-GCM session cipher, HKDF-SHA256 key derivation, MWA RPC, websocket transport, Sign-In With Solana. `ArtemisMobile.create()` for one-call setup. |
| `artemis-wallet-mwa-walletlib-android` | Mobile Wallet Adapter 2.0 **wallet-side** runtime (the inverse direction). Drives the wallet's `Scenario`, dispatches inbound JSON-RPC, gates reauthorize by chain, awaits wallet-driven `DeauthorizedEvent.complete()`, enforces sign-messages address-set check. For wallet authors building MWA support; dApps use `artemis-wallet-mwa-android`. |
| `artemis-seed-vault` | Saga Seed Vault integration for hardware-backed key custody. |

### Ecosystem

| Module | What it does |
|--------|--------------|
| `artemis-token2022` | Token-2022 mint and account extensions: transfer fees, interest bearing, non-transferable, permanent delegate, default account state, transfer hook, metadata pointer, group/member pointers, confidential transfers, CPI guard, immutable owner, mint close authority. |
| `artemis-metaplex` | Token Metadata: metadata account, master edition, collection. |
| `artemis-mplcore` | MPL Core (Asset) program. |
| `artemis-cnft` | Bubblegum (compressed NFTs) instructions and transfers, `ArtemisDas` interface, `HeliusDas`, `RpcFallbackDas`, `CompositeDas`, `MarketplaceEngine`, `MarketplacePreflight`, `AtaEnsurer`. |
| `artemis-candy-machine` | Candy Machine v3 mintV2 builder, guard accounts planner, manifest parser. |
| `artemis-solana-pay` | Solana Pay URL parsing, `SolanaPayManager`. |
| `artemis-anchor` | Anchor IDL parsing, Borsh serializer, type-safe `AnchorProgram` client. |
| `artemis-jupiter` | `JupiterClient` quote / swap, route building. |
| `artemis-actions` | Solana Actions and Blinks fetch / execute. |

### Advanced (status varies)

these ship in the repo but maturity varies. `gaming`, `intent`, `privacy`, `portfolio`, and `offline` have substantial implementations. the rest define interfaces and primitive helpers, intended as opt-in starting points, not drop-in production layers. none of these are required for the core mobile path.

| Module | Status | Source |
|--------|--------|--------|
| `artemis-privacy` | Working primitives | StealthAddress, EncryptedMemo, ConfidentialTransfer, LightProtocolClient, RingSignature, ShamirSecretSharing |
| `artemis-portfolio` | Working primitives | Portfolio fetcher, snapshot, balance providers |
| `artemis-offline` | Working primitives | Offline queue, persistent store, retry |
| `artemis-gaming` | Working primitives | Session keys, VRF wrappers, state proof helpers (18 files) |
| `artemis-intent` | Working primitives | Per-program intent decoders (11 files) |
| `artemis-streaming` | Interface + reference impl + service | `ZeroCopyAccountStream` exposes a `WebSocketClient` interface; `MwaReflectorServer` provides a runnable MWA remote-association reflector |
| `artemis-simulation` | Interface + reference impl | `PredictiveSimulator` expects a caller-provided `RpcAdapter` |
| `artemis-batch` | Helpers | `TransactionBatchEngine` |
| `artemis-scheduler` | Helpers | `NetworkState`, `TransactionScheduler` |
| `artemis-replay` | Helpers | Transaction replay primitives |
| `artemis-depin` | Helpers | Device attestation primitives |
| `artemis-nlp` | Helpers | Token / instruction entity resolver |
| `artemis-universal` | Helpers | IDL-less program discovery |
| `artemis-preview` | Helpers | Tx preview rendering |

if a module says "Helpers", it exists for app teams that want a starting point and intend to extend it. Foundation, Mobile, and Ecosystem are the production surface.

### Interop (source-compatible shims)

source-compatible shims that publish the upstream package + class FQNs. swap your Maven coordinates and existing import lines keep compiling. each module pins the upstream version it targets (see `extra["upstream.version"]` in the module's `build.gradle.kts`). CI's `verifyApiSnapshots` task fails the build when the public surface drifts from the committed snapshot.

| Module | Compat target (artifact) | Upstream pin |
|--------|---------------------|--------------|
| `artemis-mwa-compat` | `com.solana.mobilewalletadapter:clientlib-ktx` | 1.4.3 |
| `artemis-mwa-clientlib-compat` | `com.solana.mobilewalletadapter:clientlib` | 1.4.3 |
| `artemis-mwa-walletlib-compat` | `com.solana.mobilewalletadapter:walletlib` | 1.4.3 |
| `artemis-mwa-common-compat` | `com.solana.mobilewalletadapter:common` | 1.4.3 |
| `artemis-seedvault-compat` | `com.solanamobile:seedvault-wallet-sdk` | 0.4.0 |
| `artemis-sol4k-compat` | `org.sol4k:sol4k` | 0.7.0 baseline; 0.9.0 target (partial) |
| `artemis-solana-kmp-compat` | `foundation.metaplex:solana-kmp` | main@2024-06-05 (upstream dormant) |
| `artemis-metaplex-android-compat` | `com.metaplex.lib:lib` | main@2024-04-06 (upstream dormant) |
| `artemis-rpc-core-compat` | `com.solana:rpc-core` | main@2026-01-09 |
| `artemis-web3-solana-compat` | `com.solana:web3-solana` (Funkatronics) | main@2025-08 |

## Client SDK layers Artemis consolidates

two adoption modes. pick one up front.

### Artemis-native ready

the native surface (`ArtemisMobile.create`, `WalletSession`, `TxEngine`, `RpcApi`, `RealtimeEngine`, `ArtemisDas`, `MarketplaceEngine`) is ready to use today. every capability marked **Verified** in [docs/PARITY_MATRIX.md](docs/PARITY_MATRIX.md) is backed by a test that fails if the feature regresses.

### SMS-client-compat ready

Use the matching compatibility artifact to preserve supported upstream imports. Source and runtime conformance vary by upstream version. The sol4k 0.9.0 target includes transport, headers, response types, unsigned account values and a native compiled-message adapter, but complete upstream parity is not yet qualified. The compatibility `TransactionMessage.newMessage` now constructs V0 even without lookup tables, matching upstream. Use `Transaction` for legacy and `VersionedTransaction` for V0 or V1. Decoded layouts preserve the exact original message and signature slots; editing uses an explicit rebuild. V0 inspection of loaded accounts requires supplying the lookup table contents with `withResolvedLookupTables`. V1 construction uses `newV1Message` with an explicit configuration; V1 edits require that native construction path. Signature lists contain one slot per required signer, including empty slots. These are deliberate changes from the previous shim, not a claim of binary compatibility. MWA client and walletlib shims still target 2.1.0; modern upstream 2.2.1 behavior is not certified. See [PARITY_MATRIX.md](docs/PARITY_MATRIX.md) for evidence and limitations. The optional React Native `/kit` entry point provides Kit 8 partial and sending signers backed by native compiled-message signing and RPC submission. It is a development integration, not a claim of full JavaScript SDK parity or official adoption.

### Local wallet association

The native local MWA path follows the wallet-listener/dapp-client roles, negotiates binary or Base64 WebSocket transport and uses ordered, bounded request processing. Timeouts close the session; potentially submitted transactions still require reconciliation. See [local transport behavior and qualification](docs/MWA_LOCAL_TRANSPORT.md). Full Android and real external-wallet validation remain pending.

### Independent protocol and Kit adapter (development)

Adopt the smallest surface needed. The JVM `artemis-mwa-protocol` JAR provides shared local WebSocket framing, association P-256 helpers, HKDF, AES-GCM and wire-value codecs without Android framework, RPC, wallet session, NFT or another Artemis module. The native Android dapp client and wallet-role library share these primitives under their existing Kotlin package names. Walletlib's production Artemis project closure shrank from 14 modules to one; the full client is used only by walletlib's integration tests. This is a source dependency-graph result, not a resolved external dependency or APK-size measurement.

The standalone `@selenus/artemis-kit-adapter` staging package exposes the same compiled-message partial and sending signers as the React Native entry point, without importing React Native, Buffer, Web3.js, Wallet Adapter or Kit at runtime. It requires an explicitly supplied, trusted native compiled-message bridge. Stage locally:

```sh
node tools/artemis-kit-adapter/stage.cjs
npm pack --dry-run ./build/artemis-kit-adapter
```

The package remains private and unpublished. CommonJS and ESM entry points are generated from one implementation. The Kit 8.6 declarations are an optional peer; no legacy SDK is installed by this package. This does not remove the host application's native runtime requirements. See [adoption boundaries](docs/ADOPTION_BOUNDARIES.md) and [standalone adapter usage](tools/artemis-kit-adapter/README.md).

### Artemis Core for Solana Kit (development)

`@selenus/artemis-core` is a second staged package with no dependencies, no peers and no Kit imports in its declarations. It implements pieces a Kit application otherwise pulls from several `@solana/*` packages. The verification script runs them against the installed Kit 8.6.0 wherever Kit has a counterpart:

| Entry point | What it does |
| --- | --- |
| `/transaction` | Compile, measure, encode, decode, decompile and compress Kit transaction message objects; same results as Kit for legacy, V0 and V1 |
| `/keys` | Ed25519 key pairs, signing, the validator's strict verification, SHA-256/512 and program-derived addresses, synchronous and without WebCrypto; key files as `solana-keygen` writes them, and from Node written whole or not at all |
| `/webcrypto` | The SubtleCrypto methods Kit calls, served from `/keys`: installed where `crypto.subtle` is missing or has no Ed25519, in place of `@solana/webcrypto-ed25519-polyfill` and `@noble/ed25519` |
| `/signers` | Kit-shaped signers, synchronous transaction signing, and verification of every signature against the message |
| `/legacy`, `/v1` | Prepared wire compilers, packet inspection and lookup-table selection by wire cost |
| `/address`, `/text` | 32-byte Base58 and bounded Base58/Base64/hex |
| `/binary` | Account and instruction layouts compiled from one schema: addresses, the fixed authority slots of token accounts, discriminators, enums, remainder fields, and reading one field at its offset without decoding the rest |
| `/json`, `/rpc` | Lossless JSON and a structural RPC transport |
| `/rpc-api` | The Solana RPC API in Kit's calling shape with Kit's result values, read once from the response text |
| `/accounts` | Account reads through a layout: decoded records, single fields fetched as a byte range, and filters written from the layout; and the rest of Kit's `@solana/accounts`, parsed and Base58 answers, decoding and its four checks |
| `/sysvars` | Kit's `@solana/sysvars` records, codecs and fetchers, and what it does not have: slot history, slot hashes and stake history read from the account's bytes without decoding them, several sysvars from one slot, epoch arithmetic, the rent-exempt minimum without a request, and stake activation by the runtime's rule in place of the removed `getStakeActivation` |
| `/promises`, `/functional` | Kit's `safeRace`, `getAbortablePromise`, `isAbortError` and `pipe`; the abortable promise leaves its signal when it settles, and rejects with an `AbortError` on a signal without `reason`, as React Native's, where Kit's rejects with `undefined` |
| `/programs`, `/codama` | Program clients compiled from a definition or a Codama IDL at run time, with no generated code: instructions, parsing, accounts, derived addresses and errors |
| `/solana-programs` | System, Token, Token-2022, Associated Token, Compute Budget, Memo, Address Lookup Table and Stake, building the same instructions as the generated `@solana-program/*` clients |
| `/plans` | Instruction plans turned into transactions and run: the same transactions as Kit's planner from a running size instead of a compile per question, with lookup tables, a compute unit budget, bounded concurrency and a plan for what is left after a failure |
| `/resources` | Estimate compute units and loaded account bytes by unsigned simulation, reserve space while packing and fill limits before signing |
| `/offchain` | Off-chain messages for sign-in and consent: Kit's version 0 and version 1 bytes and envelopes, signed and verified without WebCrypto, with the text read back exactly as it was signed |
| `/introspection` | Read a landed transaction from a `getTransaction` response or its bytes: every account with its role, outer and invoked instructions in Kit's order, the call tree, and each instruction named by a program client |
| `/lookup-tables` | Fetch address lookup tables by address or for the message that references them: Kit's map of their contents, and beside it only the addresses a transaction sent now can load; decompile a message with its tables fetched |
| `/typed-signers` | Proposed, not live: SIMD-0759 typed signers (status Idea). ML-DSA-44 key pairs, signatures and verification in plain JavaScript, typed signer addresses, and V2 transactions built, signed and verified, so a wallet can be tested before the network changes |
| `/reactive` | Stores a user interface subscribes to, in the shape of Kit's: around an action, a stream, or one read and one subscription kept in order by slot, with a view that notifies only when its part changes. Runs on Hermes, where Kit's needs `EventTarget` |
| `/amounts` | Amounts of SOL and tokens in Kit's fixed-point shape: exact text in and out, checked arithmetic, a share rounded once, a split that adds up exactly, and bytes at any width |
| `/errors` | Kit's 340 error codes under the same numbers, in place of `@solana/errors` with its `chalk` and `commander`: a node's failures read into the same code and context, errors Kit's `isSolanaError` accepts, and an answer where Kit throws a `TypeError` for a provider's own code |
| `/client` | Clients grown from plugins as Kit's are, and taking Kit's plugins: cleanups that leave a sibling client's alone, `getMinimumBalance` from 2 requests where Kit makes 12, and `fetchAccounts` past 100 addresses |
| `/confirmation` | Send and confirm over HTTP alone: one status request for every pending transaction, resending while a transaction can land, expiry reported only once it cannot, and the function a plan executor runs for each transaction |
| `/realtime` | Pooled WebSocket subscriptions with heartbeat, explicit gaps and a transport for Kit's subscriptions API |

```ts
import { compileArtemisKitTransaction, measureArtemisKitTransaction } from '@selenus/artemis-core/transaction';

const { transactionBytes } = measureArtemisKitTransaction(message); // no sorting, no Base58
const transaction = compileArtemisKitTransaction(message);          // the bytes Kit's compileTransaction returns
```

```ts
import { findArtemisProgramAddress } from '@selenus/artemis-core/keys';
import { createArtemisKeyPairSigner, signArtemisKitTransaction, verifyArtemisKitTransaction } from '@selenus/artemis-core/signers';

const signer = createArtemisKeyPairSigner(seed);                     // also a Kit TransactionPartialSigner
const signed = signArtemisKitTransaction([signer.keyPair], transaction);   // no await, no WebCrypto
verifyArtemisKitTransaction(signed).valid;                           // signers read from the message bytes
const [vault, bump] = findArtemisProgramAddress({ programAddress, seeds: ['vault', ownerBytes] });
```

```ts
import { compileArtemisLayout } from '@selenus/artemis-core/binary';

const authority = { kind: 'option', item: 'address', tag: 'u32', fixed: true } as const;
const tokenAccount = compileArtemisLayout({ kind: 'struct', fields: [
    ['mint', 'address'], ['owner', 'address'], ['amount', 'u64'], ['delegate', authority],
    ['state', { kind: 'enum', variants: ['uninitialized', 'initialized', 'frozen'] }],
    ['isNative', { kind: 'option', item: 'u64', tag: 'u32', fixed: true }],
    ['delegatedAmount', 'u64'], ['closeAuthority', authority]
] });
const amount = tokenAccount.readField(accountData, 'amount');   // one u64 at byte 64
const account = tokenAccount.decode(accountData);               // the record Kit's codecs produce for the same bytes
```

```ts
import { createArtemisRpc } from '@selenus/artemis-core/rpc-api';
import { fetchArtemisAccountFields, findArtemisProgramAccounts } from '@selenus/artemis-core/accounts';

const rpc = createArtemisRpc('https://your-trusted-rpc.example');
const { value: lamports } = await rpc.getBalance(owner).send();      // Kit's call shape, Kit's values
const balances = await fetchArtemisAccountFields(rpc, addresses, tokenAccount, ['amount']);   // 8 bytes per account
const frozen = await findArtemisProgramAccounts(rpc, TOKEN_PROGRAM, tokenAccount, { where: { mint, state: 'frozen' } });
```

```ts
import { artemisTokenProgram, artemisAssociatedTokenProgram } from '@selenus/artemis-core/solana-programs';

const token = artemisTokenProgram(), associated = artemisAssociatedTokenProgram();
const [destination] = associated.pdas.associatedToken({ owner: recipient, tokenProgram: token.address, mint });
const transfer = token.instructions.transferChecked({ source, mint, destination, authority: owner, amount: 250n, decimals: 6 });
const parsed = token.parseInstruction(transfer);                    // name, accounts by name, decoded arguments
const account = await token.accounts.token.fetch(rpc, destination);
```

```ts
import { artemisParallelPlan, planArtemisTransactions, createArtemisTransactionPlanExecutor,
    remainingArtemisTransactionPlan, ArtemisPlanError } from '@selenus/artemis-core/plans';
import { createArtemisTransactionMessageSender } from '@selenus/artemis-core/confirmation';
import { signArtemisKitTransactionMessage } from '@selenus/artemis-core/signers';

// A thousand transfers in any order: the transactions Kit's planner returns, without a promise.
const plan = planArtemisTransactions(artemisParallelPlan(transfers), {
    createTransactionMessage: () => ({ version: 0, feePayer: payer, instructions: [] })
});
// Each transaction is given a blockhash, signed, sent and followed to confirmation, over HTTP alone.
const execute = createArtemisTransactionPlanExecutor({
    maxConcurrency: 4,
    executeTransactionMessage: createArtemisTransactionMessageSender({ rpc, signTransactionMessage: signArtemisKitTransactionMessage })
});
try {
    await execute(plan);
} catch (error) {
    if (!(error instanceof ArtemisPlanError) || error.reason !== 'failed') throw error;
    const rest = remainingArtemisTransactionPlan(error.result);     // what failed or never started
    if (rest) await execute(rest);
}
```

Measured on one desktop (Intel Core i9-13900K, Node 26.15.0, one run), compiling a legacy transfer took 1.85 µs against 157.9 µs for Kit 8.6.0, a V0 swap with three lookup tables 9.15 µs against 490.2 µs, and a twelve-instruction V1 batch 23.2 µs against 1178.8 µs, with 2.8 KB, 16 KB and 23 KB of heap allocated per call against 185 KB, 537 KB and 1.4 MB. Decoding a 165-byte token account took 1.41 µs against 18.6 µs for the equivalent Kit codec composition, or 0.51 µs against 3.56 µs with raw keys and no Base58 on either side. Finding an associated token address took 8.3 µs against 213 µs, and compiling and signing a transfer message 36.6 µs against 133 µs. One signature of 200 bytes takes about the time of Kit's native WebCrypto path (36.0 µs against 35.2 µs, and 36.7 µs against 41.6 µs on Node 22.16.0); one verification from an address takes 85.8 µs against 112 µs (86.0 µs against 146 µs on Node 22.16.0), because a check carries two scalars of half the length in place of the challenge; and a key prepared for repeated checks verifies in 43.9 µs against 88.4 µs for Kit with its key imported. On a runtime that needs an Ed25519 polyfill, Kit's own `signBytes` took 35.9 µs over Artemis's `/webcrypto` against 225 µs over Kit's polyfill and `verifySignature` 46.8 µs against 799 µs, measured on Node with the host's Ed25519 withheld from the polyfill; generating a key pair alone is faster over the polyfill (4.94 µs against 33.7 µs), which derives the public key later. Searching 4,096 candidate addresses for a key that is not extractable took 3.86 ms against 42.5 ms on one thread, because the search steps along the curve from one seed where Kit generates a key pair per candidate; such a key signs and can never be exported, and for an extractable key Kit is faster (42.9 ms against 113 ms). With no socket on either side, a `getMultipleAccounts` call for 100 accounts took 167 µs against 718 µs through Kit's RPC API and a parsed `getProgramAccounts` of 1,000 accounts 3.4 ms against 14.5 ms. Reading a Token `transferChecked` instruction back took 0.55 µs against 1.80 µs for the generated client, and identifying and reading 27 Token instructions 14.0 µs against 268 µs. Planning 1,000 unordered token transfers into 63 transactions took 1.12 ms against 15.9 s for Kit's planner, with the same plan from both. A hundred transactions landing together took the confirmation tracker two HTTP requests after the sends, against 200 requests and 200 subscriptions for Kit's send-and-confirm on a scripted cluster. JSON parsing was 3.5 to 7.5 times faster, Base58 1.8 to 41 times, and subscription delivery 1.9 to 4.2 times in the same environment. These are desktop Node figures with wide run-to-run variation on Kit's side, not phone or React Native results. Scope, method and raw samples are in [the benchmark notes](docs/PERFORMANCE_BENCHMARKS.md#recorded-javascript-results-against-solana-kit-860).

The same tests and benchmarks were run on Hermes on a Solana Seeker, outside an application: 315 tests passed, compiling the legacy transfer took 22.1 µs against 1.93 ms for Kit and the V1 batch 303 µs against 24.8 ms, and writing a 1,232-byte transaction as Base58 took 12.0 ms against 3.53 s. Asked whether one slot had a block, the slot history reader answers there in 1.73 µs, where Kit first decodes the account, in 20.6 ms. On one signal kept for 20,000 calls, as an application keeps one, Kit's abortable promise took 226 µs a call there and held 11.7 MB, where Artemis's took 10.7 µs and held nothing. The phone is where the 32-byte address conversion was found to be slow: written as loops over tables it took 13.4 µs to decode an address there, and with every sum written out it takes 4.2 µs, which more than halved those two compiles. In the first run Kit was faster there on one kind of row, encoding a record of raw keys (11.9 µs against 13.6 µs); a layout of one width is now checked and written in a single walk, and the same row measures 7.75 µs against 11.8 µs. The key code was then reworked for an engine that interprets bytecode: field carries in one chain, point steps with every field step written into them where Hermes runs them, a table read by multiplying, and hashes that keep their state in variables. On the phone a signature of 200 bytes went from 1.57 to 1.04 ms, a verification from 3.24 to 2.28 ms and a 256-candidate address search from 13.1 to 7.6 ms. On Node, which keeps the small field functions, a signature went from 46 to 36 µs. One device, one run; [the record](docs/PERFORMANCE_BENCHMARKS.md#recorded-results-on-a-device-hermes-on-a-solana-seeker) lists what that does not show.

Its keys are JavaScript without a constant-time guarantee or an independent audit, so user funds belong behind a wallet or Seed Vault. Without a WebSocket the confirmation tracker reports a transaction at its next status request, a median 160 ms after Kit's subscription did on a local validator. The [resource estimator](tools/artemis-kit-adapter/README.md#estimating-resource-limits) fills transaction limits and leaves priority fees to the caller. It is not published. The full list of what is and is not covered is in [the adapter guide](tools/artemis-kit-adapter/README.md) and [the parity matrix](docs/PARITY_MATRIX.md#kit-transaction-object-mapping).

### Solana Kit on React Native (development)

```typescript
import { address } from '@solana/kit';
import {
    createArtemisKitPartialSigner,
    createArtemisKitSendingSigner
} from '@selenus/artemis-solana-sdk/kit';

// After native MWA authorization, use the authorized account address.
const signer = createArtemisKitPartialSigner(address(connectedWalletAddress));
const sendingSigner = createArtemisKitSendingSigner(address(connectedWalletAddress));
```

The native engine assembles legacy, V0 or V1 envelopes directly from Kit's compiled message and signature map. It verifies existing signatures, checks the wallet's version and signing capabilities, and returns only the requested account's signature. Wallet responses that modify the message are rejected. The sending signer uses sign-only approval followed by exact native RPC submission, forwards the minimum context slot, and retains known transaction IDs and signed inputs on uncertain outcomes. It requires every other signature before approval. An RPC acknowledgement is not confirmation. See the [React Native integration guide](advanced/artemis-react-native/README.md#solana-kit-signing-and-submission-development). The Android device and full Kit conformance suites remain required before release.

Client packages covered by compat shims:

* `org.sol4k:sol4k` (0.7.0): JVM Solana primitives, Connection, transactions, instruction builders incl. Token-2022 → `artemis-sol4k-compat`
* `foundation.metaplex:solana-kmp` (dormant 2024-06): RPC, public keys, transactions, ReadApi → `artemis-solana-kmp-compat`
* `com.solana.mobilewalletadapter:clientlib-ktx` (1.4.3): MWA 2.0 dApp surface → `artemis-mwa-compat`
* `com.solana.mobilewalletadapter:clientlib` (1.4.3): low-level MWA client → `artemis-mwa-clientlib-compat`
* `com.solana.mobilewalletadapter:walletlib` (1.4.3): wallet-side MWA scenario, authorization, protocol → `artemis-mwa-walletlib-compat`
* `com.solana.mobilewalletadapter:common` (1.4.3): protocol contract, SIWS, NotifyOnComplete → `artemis-mwa-common-compat`
* `com.solanamobile:seedvault-wallet-sdk` (0.4.0): Seed Vault static surface → `artemis-seedvault-compat`
* `com.metaplex.lib:lib` (Metaplex Android, dormant 2024-04): partial parity for the most-used read surfaces (NFT read, DAS-backed creator / update-authority queries, identity drivers; auctions and full mutation surface still pending) → `artemis-metaplex-android-compat`
* `com.solana:rpc-core` (2026-01-09): JSON-RPC envelope types, SolanaRpcClient → `artemis-rpc-core-compat`
* `com.solana:web3-solana` (Funkatronics): SolanaPublicKey, Transaction, Builder, instruction primitives → `artemis-web3-solana-compat`

each compat module pins the exact upstream version it targets in its `build.gradle.kts` (`extra["upstream.version"]`). CI's `verifyApiSnapshots` job runs `./gradlew dumpApi` and fails when the public surface drifts. intentional changes update both the snapshot under `interop/<module>/api/<module>.api` and the upstream pin together.

status vocabulary (`Verified` / `In Progress` / `Partial` / `Experimental` / `Planned`) is defined at the top of [docs/PARITY_MATRIX.md](docs/PARITY_MATRIX.md). migration walkthrough with both tracks: [docs/ADOPTING_ARTEMIS_WITH_SOLANA_MOBILE.md](docs/ADOPTING_ARTEMIS_WITH_SOLANA_MOBILE.md).

## Reliability features

these are why this SDK is meant for production mobile work, not just a wrapper around RPC. yeah we built a circuit breaker because we got tired of pretending RPC failures don't happen.

| Feature | Where | What it does |
|---------|-------|--------------|
| Blockhash cache | [BlockhashCache.kt](foundation/artemis-rpc/src/commonMain/kotlin/com/selenus/artemis/rpc/BlockhashCache.kt) | TTL-based blockhash cache tuned for a ~30 second blockhash lifetime, refresh on retry, expiration check by block height |
| Submission recovery | [TxEngine.kt](foundation/artemis-vtx/src/commonMain/kotlin/com/selenus/artemis/vtx/TxEngine.kt) | Exact-byte rebroadcast; automatic rebuild only before possible delivery; uncertain and expired outcomes retain the signature for reconciliation |
| Retry pipeline | [RetryPipeline.kt](foundation/artemis-tx/src/commonMain/kotlin/com/selenus/artemis/tx/RetryPipeline.kt) | Exponential backoff with jitter, retry on RPC failure, retry on blockhash expired, classified errors |
| WS reconnect + replay | [SolanaWsClient.kt](foundation/artemis-ws/src/jvmMain/kotlin/com/selenus/artemis/ws/SolanaWsClient.kt), [RealtimeEngine.kt](foundation/artemis-ws/src/jvmMain/kotlin/com/selenus/artemis/ws/RealtimeEngine.kt) | Auto-reconnect, deterministic resubscribe order, heartbeat, polling fallback, endpoint rotation |
| Connection state machine | [ConnectionState.kt](foundation/artemis-ws/src/commonMain/kotlin/com/selenus/artemis/ws/ConnectionState.kt) | Typed `Idle / Connecting / Connected / Reconnecting / Closed` with monotonic epoch counter, surfaced as `StateFlow` |
| Wallet session lifecycle | [WalletSessionManager.kt](mobile/artemis-wallet/src/commonMain/kotlin/com/selenus/artemis/wallet/WalletSessionManager.kt) | Lazy connect, auth token caching, `withWallet { }` retry on session expiration, `onDisconnect / onAccountChanged / onSessionExpired` callbacks |
| DAS failover | [CompositeDas.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/das/CompositeDas.kt) | Primary + fallback DAS routing with cooldown memo so callers do not pay primary timeouts in a burst |
| Marketplace preflight | [MarketplacePreflight.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/MarketplacePreflight.kt) | Validates ownership, frozen state, DAS record, destination ATA, and returns prepend instructions for missing ATAs |
| ATA ensurer | [AtaEnsurer.kt](ecosystem/artemis-cnft/src/commonMain/kotlin/com/selenus/artemis/cnft/AtaEnsurer.kt) | Single + batched ATA resolution with positive / negative cache and Token-2022 support |
| Framework event bus | [ArtemisEvent.kt](foundation/artemis-core/src/commonMain/kotlin/com/selenus/artemis/core/ArtemisEvent.kt) | Unified `ArtemisEvent` stream from wallet, tx, realtime, and DAS |
| Endpoint pool + circuit breaker | [RpcEndpointPool.kt](foundation/artemis-rpc/src/jvmMain/kotlin/com/selenus/artemis/rpc/RpcEndpointPool.kt), [CircuitBreaker.kt](foundation/artemis-rpc/src/jvmMain/kotlin/com/selenus/artemis/rpc/CircuitBreaker.kt) | RPC endpoint rotation with health tracking; standalone three-state `CircuitBreaker` (`Closed`/`Open`/`HalfOpen`) wrappable around any call |

## Build and test

```bash
./gradlew build
./gradlew test
```

run a single module:

```bash
./gradlew :artemis-vtx:jvmTest
./gradlew :artemis-ws:jvmTest
./gradlew :artemis-cnft:jvmTest
```

Android library modules need the Android SDK on the build machine (set `ANDROID_HOME` or `sdk.dir` in `local.properties`). pure JVM modules build without it.

the optional Android sample is excluded from the default build:

```bash
./gradlew -PenableAndroidSamples=true :samples:solana-mobile-compose-mint-app:assembleDebug
```

devnet test runner is at [run-devnet-tests.sh](run-devnet-tests.sh). it exercises the JVM test path against a real devnet keypair via the integration test module at [testing/artemis-devnet-tests/](testing/artemis-devnet-tests/).

## Documentation

| Document | Covers |
|----------|--------|
| [docs/ARCHITECTURE_OVERVIEW.md](docs/ARCHITECTURE_OVERVIEW.md) | Ring structure, dependency rules, module hierarchy |
| [docs/MODULE_MAP.md](docs/MODULE_MAP.md) | Every module with purpose and adoption context |
| [docs/PARITY_MATRIX.md](docs/PARITY_MATRIX.md) | Side-by-side feature comparison vs solana-kmp, sol4k, Solana Mobile SDK, Metaplex KMM |
| [docs/SOLANA_MOBILE_CLIENT_COMPATIBILITY_AUDIT.md](docs/SOLANA_MOBILE_CLIENT_COMPATIBILITY_AUDIT.md) | Final Solana Mobile client-library compatibility audit and claim boundary |
| [docs/ADOPTING_ARTEMIS_WITH_SOLANA_MOBILE.md](docs/ADOPTING_ARTEMIS_WITH_SOLANA_MOBILE.md) | Client SDK migration and Solana Mobile compatibility boundaries |
| [docs/WALLET_COMPATIBILITY_TESTING.md](docs/WALLET_COMPATIBILITY_TESTING.md) | Real-wallet test matrix and MWA edge-case checklist |
| [docs/TRANSACTION_CORRECTNESS.md](docs/TRANSACTION_CORRECTNESS.md) | Transaction serialization evidence requirements |
| [docs/PERFORMANCE_BENCHMARKS.md](docs/PERFORMANCE_BENCHMARKS.md) | Reproducible benchmark methodology for performance claims |
| [docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md) | Release-label checklist and the CI gates that back each claim |
| [docs/adr/0001-engine-architecture.md](docs/adr/0001-engine-architecture.md) | Engine / Provider / Adapter / Compat layering rules |
| [docs/MOBILE_APP_GUIDE.md](docs/MOBILE_APP_GUIDE.md) | Android mobile app integration walkthrough |
| [docs/DEPENDENCY_RULES.md](docs/DEPENDENCY_RULES.md) | What can depend on what, and why |
| [docs/ADOPTION_BUNDLES.md](docs/ADOPTION_BUNDLES.md) | Recommended dependency sets per use case |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to contribute |
| [CHANGELOG.md](CHANGELOG.md) | Release history |

## License

Apache License 2.0. see [LICENSE](LICENSE).

Maintained by [Bluefoot Labs](https://bluefootlabs.com).

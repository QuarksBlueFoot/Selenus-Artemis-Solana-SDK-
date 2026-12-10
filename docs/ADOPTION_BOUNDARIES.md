# Independent adoption boundaries

Artemis is an independent client SDK. Upstream adoption is best achieved through small compatible components, not by making the whole SDK a dependency of another project. Solana Kit is a TypeScript SDK with [signer interfaces](https://github.com/anza-xyz/kit/tree/v8.6.0/packages/signers), [RPC transport interfaces](https://github.com/anza-xyz/kit/blob/v8.6.0/packages/rpc-spec/src/rpc-transport.ts), and a [custom transport constructor](https://github.com/anza-xyz/kit/blob/v8.6.0/packages/rpc/src/rpc.ts). Its browser and Node runtimes cannot directly use a Kotlin/Android implementation. Solana Mobile's MWA protocol and Seed Vault remain protocol and custody boundaries.

## Shared JVM MWA protocol

The unpublished artemis-mwa-protocol artifact is a Java 17/Kotlin JVM library using the platform JCA provider, java.net and Kotlin coroutines. It contains the existing P-256, HKDF, AES-GCM, Base64Url, transaction capability/signature wire helpers and local WebSocket implementation. Six implementation and six test files were moved with identical Git blob hashes and unchanged Kotlin package names. It does not include Android framework, RPC, a managed wallet, transaction planning, NFT modules, or an external Solana SDK. The dapp client re-exports the protocol dependency for its existing public imports. Android consumers retain the API 26 minimum because the shared code uses java.util.Base64.

Native walletlib uses the protocol module in production and the dapp client only for the cross-role round-trip test. Its prior declared production project closure included 14 other Artemis projects: core, compute, errors, logging, programs, tx, vtx, rpc, ws, wallet, dapp MWA, cnft, discriminators and nft-compat. It now includes one: artemis-mwa-protocol. That is a net reduction of 13 project dependencies (92.9%). The walletlib compatibility shim also drops its direct dapp and wallet edges; it retains the common compatibility types and core. Counts are based on recursively following checked-in api/implementation project declarations at the preceding merged main and development extraction commits. They are not a measurement of external dependencies, APK size, heap use or speed.

```sh
./gradlew :artemis-mwa-protocol:test checkMwaDependencyBoundary
./gradlew :artemis-wallet-mwa-walletlib-android:dependencies --configuration releaseRuntimeClasspath
./gradlew :artemis-mwa-walletlib-compat:dependencies --configuration releaseRuntimeClasspath
```

The resolved boundary check requires the expected local project closures and permits only Kotlin runtime, coroutines and their metadata/annotation dependencies in the shared protocol. It rejects unrelated Solana client SDKs. Android walletlib still uses AndroidX, coroutines, JSON serialization and OkHttp for the separate reflector path. The dapp client still has its broader feature dependencies; this extraction does not remove them for dapp consumers.

## Standalone Kit signer adapter

```sh
node tools/artemis-kit-adapter/stage.cjs
npm pack --dry-run ./build/artemis-kit-adapter
```

The private staging package @selenus/artemis-kit-adapter generates CJS and ESM entry points from the same source as the existing RN /kit entry point. It has no production npm dependencies, no Buffer polyfill, React Native, legacy web3.js or Wallet Adapter imports, and only an optional Kit 8.6 type peer. The host must provide the trusted compiled-message bridge. It does not supply a native host on its own; the full RN package still has legacy peers for other features. See [usage](../tools/artemis-kit-adapter/README.md).

The runtime accepts compiled bytes and signature slots rather than reconstructing transactions. The native bridge must enforce signer identity, message immutability, capability negotiation, cryptographic signature verification and exact submission. The adapter preserves uncertain outcomes and the signed inputs needed for reconciliation. RPC transport, subscriptions and modifying-signing integration are distinct surfaces and are not provided by this package.

Fifteen Node contract tests passed locally, including the existing signing and submission tests, an import-free VM check, all message widths from 1 to 8,192 bytes against Node's Base64 reference, canonical signature rejection and dual module loading. The exact tested source and test blobs match the committed files. Local staging, packing and offline installation into an empty npm project succeeded; only the adapter was installed. This is a package-isolation result, not browser, Android or end-to-end performance qualification.

The separate CI job runs `bash tools/artemis-kit-adapter/verify.sh`, which also installs the pinned Kit 8.6.0 and TypeScript dependencies in a disposable fixture and checks both ESM and CommonJS consumer types. No production dependency is added for that test. Full resolved Gradle graphs, native Android tests, actual upstream typechecking, external wallets and release artifact size comparisons remain required before claiming broader adoption readiness. Nothing is published by these commands. No official upstream adoption is implied.

The independent Kit adapter also stages a separate /rpc export using an explicit raw-text host and lossless codec. It provides a strict single-request transport contract with cancellation and no automatic replay. An Android native raw-text host is available in development source, while device and upstream type qualification and subscription integration are still required; no removal of Kit's own internal modules is claimed.

The /json export supplies an independent strict lossless RPC codec, preserving integer tokens without marker objects or toJSON hooks. The codec and transport work together with zero additional runtime dependencies; 50,000 deterministic 64-bit round trips passed locally. Real Kit transformer and validator conformance remain pending.

## Native Android raw RPC boundary

The optional raw-rpc React Native entry point is structurally compatible with the standalone adapter's raw host. The typed RPC path is unchanged. The native RawRpcHttpClient preserves request text and response text, with strict UTF-8 and byte limits, a one-shot body, disabled redirects and retries, and coroutine cancellation wired to the existing OkHttp dependency. No new runtime dependency is declared. The native module captures the endpoint per request and bounds pending work; cancellation handles are independent of JSON-RPC IDs. See the [React Native guide](../advanced/artemis-react-native/README.md#native-raw-rpc-for-kit-android-development). Native compilation, real-device tests, actual Kit types and validator conformance are still qualification gates. The bridge never claims that cancellation proves non-delivery.

## Independent V1 wire and prepared structure

The staged /v1 component accepts raw keys and normalized instructions without importing Kit or a native host. It supports exact signed-footprint measurement and direct compilation. The prepared API separates account and instruction segments from lifetime and resource fields, owns the static bytes and creates independent unsigned results. The original pinned native fixture plus 10,000 structural comparisons and 10,000 prepared materializations matched in an isolated JavaScript runtime. The measured Node warm-path results are in the [adapter guide](../tools/artemis-kit-adapter/README.md#recorded-local-node-measurement) with preparation costs and raw samples. These are internal comparisons, not proof of full Kit or Kotlin conformance. Automatic budget migration, legacy/V0 support and upstream transaction-object interoperability remain separate gates.

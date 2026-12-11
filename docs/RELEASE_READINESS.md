# Release readiness

Artemis ships against two targets. Being ready for one does not mean ready for
the other, and each target carries its own checklist. Every box below is
enforced by CI. The `release-gate` job in [.github/workflows/publish.yml](../.github/workflows/publish.yml)
blocks the Maven and NPM publish until the suite goes green.

## Development artifacts

The source line is `2.4.0-dev.0`, not a published release. Historical checklist marks below describe existing gates and prior evidence; they do not certify this checkout. Current CI must be green before release.

```sh
./publish.sh
cd advanced/artemis-react-native
npm ci
npm test
npm pack --dry-run
```

The staging script creates `build/staging-deploy` and a local Maven bundle only. The development npm manifest is private. Remote Maven repository registration requires `-PallowCentralUpload=true` and a stable numeric release version. The publication workflow is manual, accepts only main, requires explicit approval, matching Maven/npm manifests and a non-private npm package, and runs the release gates before upload. Do not create a release tag or dispatch the publication workflow to prepare a development build.

## Release labels

| Label | Meaning | Gate |
| --- | --- | --- |
| **Preview** | Works for early adopters, primitive crypto tests pass, CI coverage incomplete | build + primitive unit tests |
| **Beta / RC** | Artemis-native is publishable end to end; compat surface is partial but honest | P0 items below |
| **GA / Client-compat-ready** | Artemis-native and source-compatible client-library surfaces both proven by CI | P0 + P1 + P2 items below |

Every public claim (README, PARITY_MATRIX, release notes) maps to one of those
labels. "Drop-in client-SDK compatibility for Solana Mobile client libraries" is a GA claim and requires every box below to be ticked. Do not claim Artemis replaces the Solana Mobile Stack platform, MWA protocol, or Seed Vault custody boundary.

---

## Artemis-native ready (Beta / RC)

- [ ] **Standalone binary family.** Run the peer-free core offline tarball/type gate (`tools/artemis-kit-adapter/verify.sh --offline`), full upstream composition fixture and cross-language byte corpus. Local Node binary contracts and the isolated declaration fixture passed; do not treat projected reads as complete account validation or claim replacement of the full generic Kit codec family. The scoped benchmark is pinned to its tested source.

- [ ] **Independent V1 compiler and migration.** Run the standalone adapter package and type gates plus the V1 structural, prepared and budget contracts; compare actual Kotlin and Kit wire semantics (including intentional rejection-policy differences) and simulate supported configurations on a target validator. Reproduce stable-topology benchmarks including preparation costs, and measure resolved dependency and bundle footprints. Isolated JavaScript tests are not release qualification.
- [ ] **Review upstream version drift.** MWA 2.2.1, web3.js 3.x and Codama v2 are separate adoption targets beyond existing pinned shim/schema evidence; compare explicit upstream surfaces before broader parity claims.

P0 items. Must be green in CI before tagging any serious release.

- [ ] **Portable/native text and composition qualification.** Run the adapter gate on Node 22 and 26, requiring real typed-array text methods on 26; exercise the pinned Kit size-prefix composition fixture and native/browser/mobile compatibility. Local Node 22 reference and simulated capability tests passed, but real native and full upstream tests remain outstanding.

- [ ] **Independent adoption boundary.** Run `checkMwaDependencyBoundary` against the resolved production JVM and Android runtime graphs, `:artemis-mwa-protocol:test` for the extracted primitives, and `tools/artemis-kit-adapter/verify.sh` for package isolation and the exact Kit 8.6.0 TypeScript consumer contract. Isolated Node tests and local packaging passed; resolved native runtime and upstream types remain unqualified.

- [x] **Publish workflow path.** `advanced/artemis-react-native` resolves in
  the NPM publish job. A dry run of the workflow finds `package.json`.
- [x] **Nightly fails loudly.** `|| true` is gone from the devnet step. A
  failing integration run turns the nightly red; reports still upload for
  diagnosis.
- [x] **Compat API-surface gate.** `release-gate` runs `./gradlew dumpApi`
  and `git diff --exit-code -- 'interop/*/api/*.api'`. Accidental surface
  drift fails the job. Intentional changes have to land the updated `.api`
  snapshots in the same PR.
- [x] **Seed Vault conformance.** CI runs
  `:artemis-seed-vault:testDebugUnitTest` on every relevant PR and on the
  release gate. Failures block merge and publish.
- [x] **MWA walletlib-2.0 behavior gate.** CI runs
  `:artemis-wallet-mwa-android:testDebugUnitTest --tests '*BehaviorTest*'`.
  The suite covers authorize with auth_token / addresses / features / SIWS,
  clone_authorization, getCapabilities, signAndSendTransactions, sign-only
  fallback with and without an injected broadcaster, reauthorize, session
  teardown, expiry, and invalid-payload error propagation.

---

## SMS client-library compatibility ready (GA / Client-compat-ready)

P1 items. Required before claiming source-compatible migration support for the listed Solana Mobile client libraries.

- [x] **No Base58 association-token fallback.**
  `LocalAssociationIntentCreator` and `LocalAssociationScenario` both use
  base64url-no-padding, matching the MWA spec. Enforced by
  `MwaCompatParityTest.createAssociationUri uses base64url encoding` and
  `.fallback path encodes association key as base64url`.
- [x] **No bridge-dependent unsupported paths.**
  `MobileWalletAdapterClient` core methods throw a typed
  `SessionNotReadyException` with remediation text rather than an opaque
  `UnsupportedOperationException`. `MobileWalletAdapterSession` generates
  a real P-256 keypair on construction and exposes the uncompressed
  public key instead of an empty placeholder. Enforced by
  `MwaCompatParityTest.core methods throw SessionNotReadyException when no bridge`
  and `.MobileWalletAdapterSession exposes real association public key`.
- [x] **Scenario owns nothing.** The `Scenario` base class no longer
  generates its own keypair, owns a `ServerSocket`, or instantiates the
  protocol client inline. Identity routes through a `SessionEngine`,
  networking through a `SecureTransport`, and the protocol client
  arrives via constructor injection. Defaults preserve upstream
  behavior so dapps that just do `LocalAssociationScenario()` see zero
  surface change. Enforced by `MwaCompatParityTest.SessionEngine drives
  identity across scenarios`, `.Scenario reserves port via injected
  transport`, `.Scenario uses injected MobileWalletAdapterClient`, and
  `.reconnect keeps association identity stable`.
- [x] **AuthorizationResult lossless + equality across every MWA 2.0 field.**
  Flat ktx `AuthorizationResult` and nested non-ktx
  `MobileWalletAdapterClient.AuthorizationResult` both include
  `accounts`, `walletUriBase`, `walletIcon`, and `signInResult` in
  structural equality and hashing. Account equality includes
  `displayAddressFormat`, `label`, `chains`, and `features`. Legacy flat
  fields (`publicKey`, `accountLabel`) carry `@Deprecated` with
  migration text. Null-vs-empty distinction on `chains`/`features` is
  preserved, not normalized. Enforced by
  `MwaCompatResultsTest.authorization equality covers every field`,
  `.account equality covers displayAddressFormat label chains features`,
  `.accounts preserve native order in compat`,
  `.null chains and empty chains stay distinguishable`.
- [x] **TransactionResult batch structure with hard invariants.**
  `TransactionItemResult(index, signature, error, success)` enforces
  `success XOR error` and `success ⇒ signature != null` at
  construction. `TransactionBatchResult` enforces
  `results.size == input.size` and `results[i].index == i`. Partial
  failures survive: one failed slot does not collapse the batch.
  Enforced by three `MwaCompatResultsTest` cases: the size/index/XOR
  invariant test, the partial-failure ordering test, and the
  `signatures()` helper test.
- [x] **Seed Vault contract split finished.**
  `SeedVaultManager` is a facade. Every RPC verb routes through
  `SeedVaultContractClient` and then through
  `SeedVaultAccountProvider` / `SeedVaultSigningProvider`. Raw IPC, typed
  lookup, and signing each live in their own testable seam. See
  [ADR 0001](adr/0001-engine-architecture.md) for the full layering.
- [x] **Pending Seed Vault requests fail on disconnect.**
  `SeedVaultManager` tracks in-flight continuations in a
  `ConcurrentHashMap`. `onServiceDisconnected` and the binder
  `DeathRecipient` both call `failAllPending`, which raises a typed
  `SeedVaultException.ServiceUnavailable` on every pending call. No
  in-flight request hangs past binder death. Covered by
  `SeedVaultProviderDisconnectTest`.
- [x] **Session-style crypto moved out of Seed Vault.** X25519 ECDH plus
  HKDF-SHA256 now live in
  `com.selenus.artemis.wallet.mwa.protocol.MwaSessionCrypto`. The Seed
  Vault module carries only custody-relevant crypto (signature-derived
  keys, AES-256-GCM envelope, HMAC). Enforced by `MwaSessionCryptoTest`.
- [x] **Initial transaction byte-parity fixtures.** CI runs
  `:artemis-tx:jvmTest` and `:artemis-vtx:jvmTest`. The fixture tests compare
  legacy and v0 wire bytes against `@solana/web3.js` 1.98.4 for account-ordering
  cases that previously produced valid but byte-different messages. Broader
  SDK equivalence remains scoped to the fixture matrix in
  [TRANSACTION_CORRECTNESS.md](TRANSACTION_CORRECTNESS.md).
- [x] **Client SDK compat surface tests.** The compat parity gate now runs the
  MWA common / clientlib / walletlib shims, Seed Vault compat, plus
  `:artemis-web3-solana-compat:jvmTest`, `:artemis-rpc-core-compat:jvmTest`,
  `:artemis-sol4k-compat:jvmTest`, `:artemis-solana-kmp-compat:jvmTest`, and
  `:artemis-metaplex-android-compat:jvmTest`. This backs source-compatible
  migration claims for those exact pinned surfaces, not for MWA protocol,
  Seed Vault custody, or unsupported Metaplex mutation modules.

P2 items. Required for GA.

- [x] **Native MWA E2E behavior suite passes.** Covered by the behavior
  gate above. Prior behavior-suite evidence; rerun on the current release candidate.
- [x] **Compat runtime behavior suite passes.** `MwaCompatParityTest`,
  `MwaCommonCompatTest`, `MwaWalletlibCompatParityTest`,
  `SeedVaultCompatTest`, `Web3SolanaCompatProgramTest`, `RpcCoreCompatTest`,
  `Sol4kCompatTest`, `Sol4kCompatExtraTest`, `SolanaKmpCompatTest`, and
  `MetaplexAndroidCompatTest` exercise the client
  SDK migration surfaces that are marked `Verified` in
  [PARITY_MATRIX.md](PARITY_MATRIX.md).
- [x] **Release-readiness gate enforced.** This document plus the
  `release-gate` job in the publish workflow.

---

## What "publishable" means for a given release

The release manager answers in order:

1. Is every P0 item checked? If not, the only label the release may use is
   **Preview**.
2. Is every P1 item checked? If not, the release is **Beta / RC**. Publish
   the Artemis-native surface, mark compat modules as partial in the
   changelog.
3. Is every P2 item checked? If not, do not claim source-compatible release readiness. The release is
   still publishable as **Beta / RC**.
4. All boxes ticked? **GA / Client-compat-ready**. The changelog may claim
  source-compatible migration support for the scope listed in
   [PARITY_MATRIX.md](PARITY_MATRIX.md).

Every claim in the release notes has to point at an evidence source: a test
name, an ADR, a parity-matrix row, or a reference to the release-gate run
that backed the claim.

---

## Running the gate locally

The same suite CI runs is callable from a workstation:

```bash
./scripts/verify.sh
```

The script mirrors the `release-gate` job line for line. A clean local run
is the prerequisite for tagging a release candidate.

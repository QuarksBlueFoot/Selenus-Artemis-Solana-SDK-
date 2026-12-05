# artemis-gaming

Solana utilities for Kotlin and Android games: fair randomness, verifiable
state transitions, reward payouts, and low-latency transaction batching.

- **Verifiable randomness**: an RFC 9381 VRF and commit-reveal beacons
- **Game state proofs**: signed transitions, replay checks and Merkle proofs of state
- **Reward distribution**: payout strategies and Merkle claim trees
- **ArcanaFlow**: frame batching for real-time games
- **Priority fee oracle** and **session keys**

Full ArcanaFlow guide: see `docs/arcanaflow.md`

## Verifiable randomness

`vrfGenerate` produces ECVRF-EDWARDS25519-SHA512-TAI output (RFC 9381) from a
32-byte Ed25519 seed, so a game server can use its existing Solana key. The
output is fixed by the key and the input: the server cannot pick a better
roll, and anyone with the public key can check it.

```kotlin
val roll = VerifiableRandomness.vrfGenerate(serverSeed, "round-42".encodeToByteArray())
VerifiableRandomness.vrfVerify(roll)                       // checks the 80-byte proof against roll.publicKey
VerifiableRandomness.vrfVerify(serverPubkey.bytes, "round-42".encodeToByteArray(), roll)
```

For entropy from several parties, each one commits with `commit()`, reveals
with `reveal(...)`, and `createBeacon(reveals)` combines the verified reveals
into a `RandomBeacon` with `nextInt`, `nextInts` and `shuffle`.

## Game state proofs

`GameStateProofs` checks off-chain transitions instead of trusting them:

- `signatureProof(...)` carries Ed25519 signatures over
  `transitionMessage(from, to, action)`; `TransitionProof.verify` checks each
  required signer's signature.
- `nextState` and `verifyByReplay` recompute a deterministic transition.
- `buildStateTree`, `generateStateProof` and `verifyStateEntry` prove one
  entry of a state against its Merkle root.
- `StateChannel` applies signed `PlayerAction`s and records transitions.

Proof types that cannot be checked from the data given (timeouts, arbitrary
computation) verify as false rather than true.

## Reward distribution

`RewardDistribution` splits a pool with strategies such as `LinearDecay` and
`ExponentialPayout`, and `buildRewardTree(claims)` returns a Merkle tree whose
`verifyClaim(claim, proof)` checks a single payout.

## Original Features

### Compute presets

```kotlin
val ixs = ComputeBudgetPresets.preset(ComputeBudgetPresets.Tier.COMPETITIVE)
```

### Session keys

```kotlin
val session = SessionKeys.new()
val sessionPubkey = session.pubkey
```

### ArcanaFlow

A batching and frame emission helper. You can sign and send each frame as a v0 tx.

```kotlin
val lane = ArcanaFlow(scope)
lane.start()

lane.enqueue(gameActionIx)

scope.launch {
  lane.frames.collect { frame ->
    // build v0 tx with ALT and send
  }
}
```


### ALT session builder

Build stable ALT proposals from ArcanaFlow frames.

```kotlin
val cache = AltSessionCache()
val builder = AltSessionBuilder(maxAddresses = 256)

scope.launch {
  lane.frames.collect { frame ->
    val proposal = ArcanaFlowTxHelper.collectForAltPlanning(frame, cache, builder)
    // proposal.addresses is a deterministic list you can feed into your ALT creation flow
  }
}
```


### ALT execution bundles

Build create and extend instruction bundles for lookup tables.

```kotlin
val proposal = builder.propose()
val plan = AltSessionExecutor.createAndExtend(
  authority = authorityPubkey,
  payer = payerPubkey,
  recentSlot = recentSlot,
  addresses = proposal.addresses,
  extendChunk = 20
)
// plan.instructions can be sent as one or more transactions
```


### Frame transaction planning

Compose compute budget, priority fees, and lookup table hints for each ArcanaFlow frame.

```kotlin
val composer = ArcanaFlowFrameComposer(
  programId = gameProgramId,
  tier = ComputeBudgetPresets.Tier.COMPETITIVE,
  oracle = oracle
)

val txPlan = composer.compose(
  frame = frame,
  knownLookupTables = listOf(gameLutAddress)
)

// Use AltToolkit (or your pipeline) to compile and sign v0 with txPlan.lookupTableAddresses
```

## Architecture

All gaming features follow modern 2026 Android patterns:
- Kotlin Coroutines for async operations
- Flow for reactive streams
- Mobile-optimized (no heavy cryptographic operations)
- Production-tested for real-time games
- Compatible with Jetpack Compose

## License

Apache-2.0 - See root LICENSE file
## Lookup table tx scheduling

Split create and extend plans into multiple transactions.

```kotlin
val plan = AltSessionExecutor.createAndExtend(
  authority = authorityPubkey,
  payer = payerPubkey,
  recentSlot = recentSlot,
  addresses = proposal.addresses
)

val batches = AltTxScheduler.scheduleCreatePlan(plan, maxExtendIxsPerTx = 2)

for (b in batches) {
  // sign + send tx using b.instructions
}
```


## Compile v0 transactions for frames

Turn a FrameTxPlan into a signed v0 VersionedTransaction using auto fetched lookup tables.

```kotlin
val tx = ArcanaFlowV0Compiler.compileFrame(
  rpc = rpc,
  feePayer = feePayer,
  additionalSigners = listOf(sessionSigner),
  recentBlockhash = blockhash,
  plan = txPlan
)
```

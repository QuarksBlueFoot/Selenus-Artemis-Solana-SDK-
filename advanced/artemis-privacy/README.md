# artemis-privacy

Privacy primitives for Solana apps, built on edwards25519, the curve behind
Solana's own Ed25519 keys. A wallet's existing keypair works with every
scheme here; nothing needs a second key type.

| Primitive | What it is | Standard |
|---|---|---|
| `Ecvrf` | Verifiable random function | RFC 9381, ECVRF-EDWARDS25519-SHA512-TAI; passes the RFC's test vectors |
| `RingSignature` | Linkable ring signature (bLSAG) | Key image `I = x·Hp(P)`, one per key and scope |
| `ConfidentialTransfer` | Pedersen commitments, range proofs, amount encryption | Commitments `v·G + r·H`; per-bit OR-proof range proof |
| `StealthAddress` | One-time receive addresses | `P = S + h·G`, spendable with `ExpandedKeySigner` |
| `EncryptedMemo` | Memos only the recipient can read | Ed25519 → X25519, HKDF, AES-GCM |
| `ShamirSecretSharing` | Split a secret into k-of-n shares | GF(256) Shamir |
| `X25519Exchange`, `SecureCrypto` | Key agreement, AEAD, scrypt | RFC 7748, AES-GCM |

Everything runs off chain. Ring signatures and range proofs are verified by
other clients, not by a Solana program.

## Verifiable randomness

```kotlin
val proof = Ecvrf.prove(secretSeed, alpha = seedBytes)        // 80 bytes
val beta = Ecvrf.verify(publicKey, proof, seedBytes)           // 64-byte output, or null if invalid
```

The output is fixed by the key and the input: a prover cannot pick among
outcomes, and anyone holding the public key can check the result.

## Ring signatures

```kotlin
val ring = listOf(myKey.publicKey, decoyA, decoyB).toRing()
val signature = RingSignature.sign(message, ring, mySeed)      // refuses a key outside the ring
RingSignature.verify(signature)                                // true; the signer is not revealed

// Linkable: two signatures by the same key in the same scope share a key image.
val vote = RingSignature.signLinkable(message, ring, mySeed, signerIndex = 0, linkDomain = "poll-7".encodeToByteArray())
RingSignature.checkKeyImage(vote.signature.keyImage, spentImages)
```

## Confidential amounts

```kotlin
val keys = ConfidentialTransfer.ConfidentialKeys.derive(walletSeed)
val encrypted = ConfidentialTransfer.encryptAmount(1_000_000, recipientPubkey = keys.publicKey)

ConfidentialTransfer.verifyRangeProof(encrypted)               // 0 <= amount < 2^64, amount hidden
ConfidentialTransfer.decryptAmount(encrypted, keys)            // 1_000_000

// Commitments add: C(a) + C(b) opens to a + b with r_a + r_b.
ConfidentialTransfer.addCommitments(c1, c2)
```

The range proof has one OR-proof per bit, so it grows linearly:
`rangeProofSize(64)` is 8225 bytes. An optional auditor key can also decrypt
the amount.

This is **not** the Token-2022 confidential transfer format. Token-2022 uses
twisted ElGamal over ristretto255 and proofs checked by the ZK ElGamal Proof
program, and does not accept these commitments or proofs.

## Stealth addresses

```kotlin
val keys = StealthAddress.generateKeys()                       // publish keys.metaAddress
val payment = StealthAddress.deriveStealthAddress(keys.metaAddress)
// Sender pays payment.address and publishes payment.ephemeralPubkey.

StealthAddress.checkStealthAddress(keys, payment.ephemeralPubkey, payment.address)    // true for the recipient
val signer = StealthAddress.deriveStealthPrivateKey(keys, payment.ephemeralPubkey)   // signs for payment.address
```

The spending key of a stealth address is a scalar, not an Ed25519 seed, so it
signs through `ExpandedKeySigner`. Its signatures are ordinary Ed25519
signatures that any verifier and the Solana runtime accept.

## Encrypted memos

```kotlin
val memo = EncryptedMemo.encrypt("invoice 42", recipientPubkey = recipient.bytes)
EncryptedMemo.decrypt(memo, recipientSeed)?.plaintext
```

## Mixing pools

`MixingPool` coordinates commit/reveal rounds in memory. The coordinator sees
which input maps to which output, and it does not check the signatures it
stores, so it gives privacy only from outside observers and only when the
coordinator is trusted.

## Limits

- The curve arithmetic uses `BigInteger` and is not constant time. Do not run
  it where an attacker can time signing or decryption with secret keys.
- Hash-to-curve uses try-and-increment, whose running time depends on its input.
- Range proofs are linear in the bit length; they are not Bulletproofs.

## License

Apache License 2.0

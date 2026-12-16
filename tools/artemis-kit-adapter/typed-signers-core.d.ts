import type { ArtemisKeyPair } from "./keys.cjs";
import type { ArtemisV1Config, ArtemisV1Input, ArtemisV1Limits } from "./v1.cjs";

/**
 * The proposal this module follows. SIMD-0759 is not active on any cluster and
 * may change; `revision` is the commit of the proposal's text that was read.
 */
export const ARTEMIS_TYPED_SIGNER_PROPOSAL: {
    readonly simd: "0759";
    readonly status: "Idea";
    readonly revision: string;
    /** The first byte of a V2 transaction. */
    readonly versionByte: 130;
};

/** A signature scheme of a V2 transaction, with the lengths its entry carries inline. */
export interface ArtemisSignatureScheme {
    readonly id: number;
    readonly name: string;
    readonly bumpBytes: number;
    readonly publicKeyBytes: number;
    readonly signatureBytes: number;
    /** The scheme byte, the bump, the public key and the signature together. */
    readonly entryBytes: number;
}
export const ARTEMIS_SIGNATURE_SCHEMES: {
    readonly ed25519: ArtemisSignatureScheme & { readonly id: 0 };
    readonly mlDsa44: ArtemisSignatureScheme & { readonly id: 1 };
};

/** SHAKE128 of one byte array, as `length` new bytes. */
export function artemisShake128(bytes: Uint8Array, length: number): Uint8Array;
/** SHAKE256 of one byte array, as `length` new bytes. */
export function artemisShake256(bytes: Uint8Array, length: number): Uint8Array;

export interface ArtemisMlDsaKeyPairOptions {
    /** Allow seed() and secretKey(). Off unless true. */
    readonly extractable?: boolean;
    /**
     * How a 32-byte seed becomes a key. "simd-0759" (the default) hashes it
     * under the proposal's label first; "fips-204" uses it as the standard's
     * own key generation input.
     */
    readonly derivation?: "simd-0759" | "fips-204";
}
export interface ArtemisMlDsaKeyGenerationOptions extends ArtemisMlDsaKeyPairOptions {
    /** Fills the given array with random bytes. The host's crypto.getRandomValues unless given. */
    readonly random?: (out: Uint8Array) => void;
}
export interface ArtemisMlDsaSignOptions {
    /** Sign with no fresh randomness, FIPS 204's deterministic variant. Hedged unless true. */
    readonly deterministic?: boolean;
    /** Fills the given array with random bytes for a hedged signature. The host's crypto.getRandomValues unless given. */
    readonly random?: (out: Uint8Array) => void;
    /** The FIPS 204 context string, at most 255 bytes. Empty unless given, as a transaction requires. */
    readonly context?: Uint8Array;
}
export interface ArtemisMlDsaVerifyOptions {
    readonly context?: Uint8Array;
}

/** What identifies a typed signer: its scheme, its public key and the address they derive. */
export interface ArtemisTypedSigner {
    readonly scheme: 1;
    readonly algorithm: "ML-DSA-44";
    /** The typed signer address, derived when first read. */
    readonly address: string;
    /** The bump of that address: the highest whose derivation is off the curve. */
    readonly bump: number;
    /** A fresh copy of the 1,312 public key bytes. */
    readonly publicKey: Uint8Array;
}
/** An ML-DSA-44 signing key. The secret never leaves the pair unless it was created extractable. */
export interface ArtemisMlDsaKeyPair extends ArtemisTypedSigner {
    readonly extractable: boolean;
    /** A 2,420-byte signature: hedged with 32 random bytes unless options.deterministic is true. */
    sign(message: Uint8Array, options?: ArtemisMlDsaSignOptions): Uint8Array;
    /** The 32-byte seed the pair was created from. Throws unless extractable and created from a seed. */
    seed(): Uint8Array;
    /** The 2,560-byte private key of FIPS 204. Throws unless the pair is extractable. */
    secretKey(): Uint8Array;
    /** Zero the key material held here. Signing afterwards throws. */
    destroy(): void;
}
/** A public key with the work it costs already done. */
export interface ArtemisMlDsaVerifier extends ArtemisTypedSigner {
    /** False when the signature does not verify; throws only for a wrong type or length. */
    verify(signature: Uint8Array, message: Uint8Array, options?: ArtemisMlDsaVerifyOptions): boolean;
}

/**
 * A signing key from a 32-byte seed, or from a 2,560-byte private key in the
 * FIPS 204 encoding, which is refused unless its parts belong together.
 */
export function createArtemisMlDsaKeyPair(secret: Uint8Array, options?: ArtemisMlDsaKeyPairOptions): ArtemisMlDsaKeyPair;
/** A new key pair from 32 random bytes. There is no fallback to a weak random source. */
export function generateArtemisMlDsaKeyPair(options?: ArtemisMlDsaKeyGenerationOptions): ArtemisMlDsaKeyPair;
/** Expand a public key once, to verify many signatures against it. */
export function createArtemisMlDsaVerifier(publicKey: Uint8Array): ArtemisMlDsaVerifier;
/**
 * Verify an ML-DSA-44 signature as FIPS 204 specifies. False when the
 * signature does not verify; throws only for a wrong type or length.
 */
export function verifyArtemisMlDsaSignature(publicKey: Uint8Array, signature: Uint8Array, message: Uint8Array, options?: ArtemisMlDsaVerifyOptions): boolean;

/** A typed signer address and its bump. */
export type ArtemisTypedSignerAddress = readonly [address: string, bump: number];
/** The address a key signs for under a scheme, with the highest bump whose derivation is off the curve. */
export function findArtemisTypedSignerAddress(input: { readonly scheme: number; readonly publicKey: Uint8Array }): ArtemisTypedSignerAddress;
/** The address for a given bump; throws when that derivation lands on the curve. */
export function createArtemisTypedSignerAddress(input: { readonly scheme: number; readonly publicKey: Uint8Array; readonly bump: number }): string;

/** A typed signer of a transaction being compiled: a key pair, a verifier, or these fields alone. */
export interface ArtemisTypedSignerEntry {
    readonly scheme: number;
    readonly publicKey: Uint8Array;
    readonly bump: number;
    /** Checked against the address the key and bump derive when given. */
    readonly address?: string | Uint8Array;
}
export interface ArtemisV2Input extends ArtemisV1Input {
    /** The signers that sign with a scheme other than Ed25519. Every one must be a signer of the transaction. */
    readonly typedSigners?: readonly ArtemisTypedSignerEntry[];
}
export interface ArtemisV2Footprint {
    readonly version: 2;
    readonly messageBytes: number;
    readonly transactionBytes: number;
    readonly accounts: number;
    readonly signatures: number;
    /** How many of the signatures are of a scheme other than Ed25519. */
    readonly typedSignatures: number;
    readonly instructions: number;
}
export interface ArtemisV2SignerSlot {
    readonly address: string;
    readonly scheme: number;
    /** Where this signer's signature starts in the transaction bytes. */
    readonly signatureOffset: number;
    readonly signatureBytes: number;
}
export interface ArtemisV2Compiled {
    readonly footprint: ArtemisV2Footprint;
    /** Mutable wire bytes: the message, then one typed entry for each signer with its signature zeroed. */
    readonly transactionBytes: Uint8Array;
    /** Mutable view of the same allocation: what every signer signs. */
    readonly messageBytes: Uint8Array;
    /** Owned copies in required signature order. */
    readonly signerKeys: readonly Uint8Array[];
    readonly signers: readonly ArtemisV2SignerSlot[];
}
/** The limits SIMD-0759 proposes: 8,192 bytes, and a V1 message's limits otherwise. */
export const PROPOSED_V2_LIMITS: Readonly<ArtemisV1Limits>;
/** Exact signed size; every typed signer listed is counted as a signer. */
export function measureArtemisV2(input: ArtemisV2Input): ArtemisV2Footprint;
/** Compile instructions into an unsigned V2 transaction. No signing, verification, or network access. */
export function compileArtemisV2(input: ArtemisV2Input): ArtemisV2Compiled;

/** A sanitized view of a V2 transaction. Byte accessors return owned copies. */
export interface ArtemisV2Inspection {
    readonly footprint: ArtemisV2Footprint;
    readonly header: {
        readonly numRequiredSignatures: number;
        readonly numReadonlySigned: number;
        readonly numReadonlyUnsigned: number;
    };
    readonly config: Readonly<ArtemisV1Config>;
    getLifetime(): Uint8Array;
    getAccount(index: number): Uint8Array;
    isSigner(index: number): boolean;
    isWritable(index: number): boolean;
    getInstruction(index: number): { programIdIndex: number; accountIndexes: Uint8Array; data: Uint8Array };
    /** Throws when the resource config could not be submitted as it stands. */
    validateResourceConfig(): void;
    getSignerScheme(index: number): number;
    /** Undefined for an Ed25519 signer, whose entry carries no bump. */
    getSignerBump(index: number): number | undefined;
    /** Undefined for an Ed25519 signer, whose address is its public key. */
    getSignerPublicKey(index: number): Uint8Array | undefined;
    getSignature(index: number): Uint8Array;
    hasSignature(index: number): boolean;
    getMessageBytes(): Uint8Array;
    getTransactionBytes(): Uint8Array;
}
/** Parse and sanitize a complete V2 transaction; throws on a malformed one. */
export function inspectArtemisV2Transaction(transactionBytes: Uint8Array, limits?: ArtemisV1Limits): ArtemisV2Inspection;

export interface ArtemisV2SignOptions {
    readonly deterministic?: boolean;
    readonly random?: (out: Uint8Array) => void;
    /** A size policy to hold the transaction to. None unless given: signing is not where one is applied. */
    readonly limits?: ArtemisV1Limits;
}
/**
 * A copy of the transaction with the signatures of the given key pairs written
 * in. Throws when a key pair is not a signer of it, or is not the scheme, bump
 * and public key its entry carries.
 */
export function signArtemisV2Transaction(
    transactionBytes: Uint8Array,
    keyPairs: readonly (ArtemisKeyPair | ArtemisMlDsaKeyPair)[],
    options?: ArtemisV2SignOptions
): Uint8Array;

export type ArtemisV2SignerStatus = "valid" | "invalid" | "missing" | "wrong-address";
export interface ArtemisV2Verification {
    /** True when every signer's signature verifies. */
    readonly valid: boolean;
    readonly signers: readonly { readonly address: string; readonly scheme: number; readonly status: ArtemisV2SignerStatus }[];
}
/**
 * A verifier that keeps the prepared keys of the signers it has seen, up to
 * `keys` of each scheme (16 unless given): a typed signer's from its first
 * transaction, an Ed25519 key from its second. Throws on a malformed
 * transaction.
 */
export function createArtemisV2Verifier(options?: { readonly limits?: ArtemisV1Limits; readonly keys?: number }): (transactionBytes: Uint8Array) => ArtemisV2Verification;
/** Verify every signature of a V2 transaction from its bytes alone. Throws on a malformed transaction. */
export function verifyArtemisV2Transaction(transactionBytes: Uint8Array, options?: { readonly limits?: ArtemisV1Limits }): ArtemisV2Verification;

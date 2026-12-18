/** A derivation seed: bytes as given, or a string taken as strict UTF-8. At most 32 bytes. */
export type ArtemisSeed = string | Uint8Array;
/** An address and the bump that puts it off the curve. */
export type ArtemisProgramAddress = readonly [address: string, bump: number];

export interface ArtemisKeyPairOptions {
    /** When true, secretKey() returns the 64-byte secret key. Defaults to false. */
    readonly extractable?: boolean;
}
export interface ArtemisKeyGenerationOptions extends ArtemisKeyPairOptions {
    /** Fills the array with 32 unpredictable bytes. Defaults to the host's crypto.getRandomValues. */
    readonly random?: (bytes: Uint8Array) => void;
}
/** An Ed25519 signing key. The secret never leaves the pair unless it was created extractable. */
export interface ArtemisKeyPair {
    /** The public key as a Base58 address. */
    readonly address: string;
    readonly extractable: boolean;
    /** A fresh copy of the 32 public key bytes. */
    readonly publicKey: Uint8Array;
    /** The deterministic RFC 8032 signature of the message, as 64 new bytes. */
    sign(message: Uint8Array): Uint8Array;
    /** Seed then public key, 64 bytes. Throws unless the pair is extractable. */
    secretKey(): Uint8Array;
    /** Zero the key material held here. Signing afterwards throws. */
    destroy(): void;
}

/** SHA-256 of one byte array, as 32 new bytes. */
export function artemisSha256(bytes: Uint8Array): Uint8Array;
/** SHA-512 of one byte array, as 64 new bytes. */
export function artemisSha512(bytes: Uint8Array): Uint8Array;
/** A signing key from a 32-byte seed or a 64-byte secret key whose public half matches. */
export function createArtemisKeyPair(secret: Uint8Array, options?: ArtemisKeyPairOptions): ArtemisKeyPair;
/** A new key pair from 32 random bytes. There is no fallback to a weak random source. */
export function generateArtemisKeyPair(options?: ArtemisKeyGenerationOptions): ArtemisKeyPair;
/**
 * Verify by the validator's rule: S below the group order, neither the key nor
 * R of small order, R equal to the recomputed encoding. False when the
 * signature does not verify; throws only for a wrong type or length.
 */
export function verifyArtemisSignature(publicKey: string | Uint8Array, signature: Uint8Array, message: Uint8Array): boolean;
/** A public key made ready to check many signatures. */
export interface ArtemisVerifier {
    /** The public key as a Base58 address. */
    readonly address: string;
    /** A fresh copy of the 32 public key bytes. */
    readonly publicKey: Uint8Array;
    /** The answer verifyArtemisSignature gives for this key; throws only for a wrong type or length. */
    verify(signature: Uint8Array, message: Uint8Array): boolean;
}
/**
 * Prepare a public key for repeated checks. The first check builds a table of
 * the key's multiples, at about a third more than one plain check; each one
 * after it is a sum of table entries, at roughly half the cost of a plain
 * check, and the table is completed after five checks, to 20 KB. A key that
 * is not a point, or is of small order, makes a verifier that answers false.
 */
export function createArtemisVerifier(publicKey: string | Uint8Array): ArtemisVerifier;
/** True when the 32 bytes, or the address, encode a curve point by the validator's rule. */
export function isArtemisOnCurve(value: string | Uint8Array): boolean;
/** The address for these seeds; throws when it lands on the curve. Up to 16 seeds. */
export function createArtemisProgramAddress(input: { readonly programAddress: string; readonly seeds: readonly ArtemisSeed[] }): string;
/** The canonical program-derived address and bump, searched from 255 down to 1. Up to 15 seeds. */
export function findArtemisProgramAddress(input: { readonly programAddress: string; readonly seeds: readonly ArtemisSeed[] }): ArtemisProgramAddress;
/** The address derived from a base address, a seed and an owning program. */
export function createArtemisAddressWithSeed(input: { readonly baseAddress: string; readonly programAddress: string; readonly seed: ArtemisSeed }): string;
/** A 64-byte signature as canonical Base58 text. */
export function encodeArtemisSignature(signature: Uint8Array): string;
/** Canonical Base58 text as the 64 signature bytes it stands for. */
export function decodeArtemisSignature(signature: string): Uint8Array;
/**
 * A secret key as the file `solana-keygen` writes and reads: its 64 bytes as a JSON array of numbers. The file
 * is returned as bytes and never passes through a string, which could not be cleared; fill the result with
 * zeros once it is written. Takes the 64 bytes, or a key pair made extractable.
 */
export function encodeArtemisKeyFile(secret: Uint8Array | Pick<ArtemisKeyPair, "secretKey">): Uint8Array;
/**
 * The 64 secret key bytes in a key file, given as the file's bytes or as text. Exactly 64 whole numbers from 0
 * to 255 in one JSON array are accepted, and the public half has to belong to the secret half. A `SyntaxError`
 * says where the file went wrong and never what it held.
 */
export function decodeArtemisKeyFile(file: Uint8Array | string): Uint8Array;

export interface ArtemisGrindOptions extends ArtemisKeyGenerationOptions {
    readonly matches: RegExp | ((address: string) => boolean);
    readonly abortSignal?: AbortSignal;
    /**
     * Most candidates computed between two looks at the clock, 1 to 256.
     * Defaults to 256, or to 16 for an extractable key.
     */
    readonly concurrency?: number;
    /** Total candidate budget across all results. Defaults to 1,000,000. */
    readonly maxAttempts?: number;
}
export type ArtemisGrindManyOptions = ArtemisGrindOptions & { readonly amount?: number };
/**
 * Search for a key pair whose address matches.
 *
 * A key that is not extractable is found by stepping along the curve: one
 * seed from the random source starts a walk of 1,024 candidates, and the key
 * returned holds a secret scalar no seed hashes to, so it can sign and can
 * never be written out. Each key returned comes from a seed of its own. With
 * `extractable: true` every candidate is an ordinary seed, at a hash and a
 * base multiplication each, and the key exports as any other does.
 */
export function grindArtemisKeyPair(options: ArtemisGrindOptions): Promise<ArtemisKeyPair>;
export function grindArtemisKeyPairs(options: ArtemisGrindManyOptions): Promise<ArtemisKeyPair[]>;

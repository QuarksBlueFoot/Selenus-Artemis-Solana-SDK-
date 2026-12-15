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

export interface ArtemisGrindOptions extends ArtemisKeyGenerationOptions {
    readonly matches: RegExp | ((address: string) => boolean);
    readonly abortSignal?: AbortSignal;
    /** Number of points normalized together, 1 to 256. Defaults to 16. */
    readonly concurrency?: number;
    /** Total candidate budget across all results. Defaults to 1,000,000. */
    readonly maxAttempts?: number;
}
export type ArtemisGrindManyOptions = ArtemisGrindOptions & { readonly amount?: number };
export function grindArtemisKeyPair(options: ArtemisGrindOptions): Promise<ArtemisKeyPair>;
export function grindArtemisKeyPairs(options: ArtemisGrindManyOptions): Promise<ArtemisKeyPair[]>;

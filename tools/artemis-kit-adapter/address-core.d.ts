/** Decode a canonical Solana Base58 public key or lifetime into an owned 32-byte array. */
export function decodeArtemisAddress(address: string): Uint8Array;
/**
 * The same conversion for a value that may not be an address: an owned 32-byte array, or null for
 * anything that is not the canonical Base58 text of exactly 32 bytes. It never throws.
 */
export function tryDecodeArtemisAddress(address: unknown): Uint8Array | null;
/** Encode exactly 32 bytes without mutating the caller's array. */
export function encodeArtemisAddress(address: Uint8Array): string;

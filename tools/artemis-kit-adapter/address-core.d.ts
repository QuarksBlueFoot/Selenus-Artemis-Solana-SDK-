/** Decode a canonical Solana Base58 public key or lifetime into an owned 32-byte array. */
export function decodeArtemisAddress(address: string): Uint8Array;
/** Encode exactly 32 bytes without mutating the caller's array. */
export function encodeArtemisAddress(address: Uint8Array): string;

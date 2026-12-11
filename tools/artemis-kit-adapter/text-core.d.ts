import type { ArtemisReadonlyBytes } from "./binary.cjs";

export type ArtemisTextFormat = "hex" | "base64" | "base64url" | "base58";
export interface ArtemisTextOptions {
    /** Maximum decoded bytes, default and upper bound 16 MiB; 4096 for base58. */
    readonly maxBytes?: number;
    /** Native operations where available, or an entirely portable path. */
    readonly backend?: "auto" | "portable";
    /** Base64 and Base64url only; defaults to required for base64 and omitted for base64url. */
    readonly padding?: "required" | "omitted";
    /** Hex only; opt in to Kit's final single-digit low nibble convention. */
    readonly oddHex?: "reject" | "low-nibble";
}
export interface ArtemisTextCodec {
    readonly maxSize: number;
    readonly getSizeFromValue: (value: string) => number;
    readonly encode: (value: string) => Uint8Array<ArrayBuffer>;
    /** Validate the complete input before writing directly into a caller's byte array. */
    readonly write: (value: string, bytes: Uint8Array, offset?: number) => number;
    /** Consume remaining bytes at offset. */
    readonly read: (bytes: ArtemisReadonlyBytes | Uint8Array, offset?: number) => [string, number];
    readonly decode: (bytes: ArtemisReadonlyBytes | Uint8Array, offset?: number) => string;
    /** Convert only the selected byte window; end is exclusive. */
    readonly readRange: (bytes: ArtemisReadonlyBytes | Uint8Array, offset?: number, end?: number) => string;
}
export function createArtemisTextCodec(format: ArtemisTextFormat, options?: ArtemisTextOptions): ArtemisTextCodec;

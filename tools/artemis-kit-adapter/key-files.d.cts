import type { ArtemisKeyPair } from "./keys.cjs";

/** A CryptoKey pair as SubtleCrypto makes them, from the host, from Kit's polyfill or from /webcrypto. */
export interface ArtemisKeyFileCryptoKeyPair {
    readonly privateKey: { readonly extractable: boolean; readonly type: string };
    readonly publicKey: { readonly extractable: boolean; readonly type: string };
}
/** What can be written: the 64 secret key bytes, an extractable Artemis key pair, a CryptoKey pair, or a signer of Kit's holding one. */
export type ArtemisKeyFileSource = Uint8Array | Pick<ArtemisKeyPair, "secretKey"> | ArtemisKeyFileCryptoKeyPair | { readonly keyPair: ArtemisKeyFileCryptoKeyPair };

export interface ArtemisWriteKeyFileOptions {
    /** Replace a file that is already there, in one step. Without it an existing file is refused with code `EEXIST`. */
    readonly replaceExisting?: boolean;
    /** The SubtleCrypto that made a CryptoKey pair, where that is not `crypto.subtle`. */
    readonly subtle?: { exportKey(format: "pkcs8", key: any): Promise<ArrayBuffer> };
}
export interface ArtemisKeyFileWritten {
    /** The absolute path written. */
    readonly path: string;
    /** The address of the key in the file. */
    readonly address: string;
    /** True where the file was created readable and writable by its owner alone; false on Windows, where it inherits its folder's permissions. */
    readonly ownerOnly: boolean;
}
/**
 * Write a secret key as the JSON array `solana-keygen` writes. The bytes go to a temporary file beside the
 * destination, are flushed, and only then take the destination's name, so the file is whole or absent. The
 * file is created with mode 0600, and directories that had to be made with mode 0700. The secret is written
 * from a byte array that is cleared afterwards.
 */
export function writeArtemisKeyFile(path: string, key: ArtemisKeyFileSource, options?: ArtemisWriteKeyFileOptions): Promise<ArtemisKeyFileWritten>;

export interface ArtemisReadKeyFileOptions {
    /** Make the key pair extractable, so `keyPair.secretKey()` returns the 64 bytes. Default false. */
    readonly extractable?: boolean;
    /** Refuse, with code `EACCES`, a file that others than its owner can read, and any file on Windows, where that cannot be told. */
    readonly requireOwnerOnly?: boolean;
}
export interface ArtemisKeyFileRead {
    readonly path: string;
    readonly address: string;
    readonly keyPair: ArtemisKeyPair;
    /** Whether the file is closed to everyone but its owner; null on Windows, where this does not read the access list. */
    readonly ownerOnly: boolean | null;
}
/**
 * Read a key file into a key pair. The file has to be an ordinary file of at most 4096 bytes holding one JSON
 * array of 64 numbers whose public half belongs to its secret half.
 */
export function readArtemisKeyFile(path: string, options?: ArtemisReadKeyFileOptions): Promise<ArtemisKeyFileRead>;

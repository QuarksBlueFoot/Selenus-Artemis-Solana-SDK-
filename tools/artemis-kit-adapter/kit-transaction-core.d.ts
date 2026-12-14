/** Bytes that are read and never written. Accepts a Uint8Array and Kit's read-only byte types. */
export interface ArtemisKitBytes {
    readonly length: number;
    readonly [index: number]: number;
}
/** Kit's account roles: 0 readonly, 1 writable, 2 readonly signer, 3 writable signer. */
export interface ArtemisKitAccountMeta {
    readonly address: string;
    readonly role: number;
    /** Present only on an account loaded from an address lookup table. */
    readonly lookupTableAddress?: string;
    readonly addressIndex?: number;
}
export interface ArtemisKitInstruction {
    readonly programAddress: string;
    readonly accounts?: readonly ArtemisKitAccountMeta[];
    readonly data?: ArtemisKitBytes;
}
export interface ArtemisKitBlockhashLifetime {
    readonly blockhash: string;
    readonly lastValidBlockHeight: bigint;
}
export interface ArtemisKitNonceLifetime {
    readonly nonce: string;
}
export interface ArtemisKitResourceConfig {
    readonly priorityFeeLamports?: bigint | number;
    readonly computeUnitLimit?: bigint | number;
    readonly loadedAccountsDataSizeLimit?: bigint | number;
    readonly heapSize?: bigint | number;
}
/** The fields of a Kit transaction message that reach the wire. */
export interface ArtemisKitTransactionMessage {
    readonly version: "legacy" | 0 | 1;
    readonly feePayer: { readonly address: string };
    readonly instructions: readonly ArtemisKitInstruction[];
    readonly lifetimeConstraint?: ArtemisKitBlockhashLifetime | ArtemisKitNonceLifetime;
    /** Version 1 only. */
    readonly config?: ArtemisKitResourceConfig;
}
export interface ArtemisKitTransaction {
    readonly messageBytes: Uint8Array;
    /** Signer addresses in message order. Null marks a signature that is still missing. */
    readonly signatures: Readonly<Record<string, Uint8Array | null>>;
    readonly lifetimeConstraint?: ArtemisKitBlockhashLifetime |
        { readonly nonce: string; readonly nonceAccountAddress: string };
}
export interface ArtemisKitTransactionFootprint {
    readonly version: "legacy" | 0 | 1;
    readonly messageBytes: number;
    /** Size on the wire with every signature slot. */
    readonly transactionBytes: number;
    readonly signatures: number;
    readonly accounts: number;
    readonly staticAccounts: number;
    readonly instructions: number;
    readonly lookupTables: number;
}
export interface ArtemisKitDecompileConfig {
    /** Contents of every lookup table a version 0 message references. */
    readonly addressesByLookupTableAddress?: Readonly<Record<string, readonly string[]>>;
    /** Attached to a blockhash lifetime. Defaults to the largest u64. */
    readonly lastValidBlockHeight?: bigint;
}
export interface ArtemisKitDecompiledMessage {
    readonly version: "legacy" | 0 | 1;
    readonly feePayer: { readonly address: string };
    readonly instructions: readonly {
        readonly programAddress: string;
        readonly accounts?: readonly ArtemisKitAccountMeta[];
        readonly data?: Uint8Array;
    }[];
    readonly lifetimeConstraint: ArtemisKitBlockhashLifetime | ArtemisKitNonceLifetime;
    readonly config?: {
        readonly priorityFeeLamports?: bigint;
        readonly computeUnitLimit?: number;
        readonly loadedAccountsDataSizeLimit?: number;
        readonly heapSize?: number;
    };
}

/**
 * Compile a Kit transaction message. The message bytes, signer order and
 * lifetime constraint equal those of Kit's `compileTransaction`. The result's
 * runtime shape is Kit's: name Kit's transaction type as `T` to carry its
 * nominal brands. Input Kit would turn into an unusable message, such as a
 * lookup account on a legacy message or a lifetime that is not 32 bytes, is
 * rejected with a RangeError.
 */
export function compileArtemisKitTransaction<T = ArtemisKitTransaction>(message: ArtemisKitTransactionMessage): T;
/**
 * Exact wire sizes without sorting accounts, decoding an address or
 * allocating the message. Address text is not validated.
 */
export function measureArtemisKitTransaction(message: ArtemisKitTransactionMessage): ArtemisKitTransactionFootprint;
/** Serialize a Kit transaction. The signature count must match the message. */
export function encodeArtemisKitTransaction(transaction: {
    readonly messageBytes: ArtemisKitBytes;
    readonly signatures: Readonly<Record<string, ArtemisKitBytes | null>>;
}): Uint8Array;
/** Parse a wire transaction. The result owns its bytes and never aliases the input. */
export function decodeArtemisKitTransaction<T = ArtemisKitTransaction>(bytes: ArtemisKitBytes): T;
/**
 * Rebuild a Kit transaction message from compiled message bytes. Truncated,
 * trailing or out-of-range content is rejected with a RangeError.
 */
export function decompileArtemisKitTransactionMessage<T = ArtemisKitDecompiledMessage>(
    messageBytes: ArtemisKitBytes,
    config?: ArtemisKitDecompileConfig
): T;
/**
 * Move accounts of a version 0 message into lookup tables chosen by wire
 * cost. Returns the input when nothing would shrink it. The result compiles
 * with this package or with Kit.
 */
export function compressArtemisKitTransactionMessage<T extends {
    readonly version: "legacy" | 0 | 1;
    readonly instructions: readonly ArtemisKitInstruction[];
}>(message: T, addressesByLookupTableAddress: Readonly<Record<string, readonly string[]>>): T;
/** Why the last append was left out, or null when it was recorded. */
export type ArtemisKitMeterRefusal = "bytes" | "instructions" | "accounts" | "signers" | "instruction-accounts";
/** The running footprint of a message that grows one instruction at a time. */
export interface ArtemisKitTransactionMeter extends ArtemisKitTransactionFootprint {
    readonly refusal: ArtemisKitMeterRefusal | null;
    /**
     * Record an instruction if the transaction stays within `byteLimit` bytes,
     * `instructionLimit` instructions (64 at most), 64 accounts and 12
     * signers. Returns false and leaves the meter unchanged otherwise, with
     * `refusal` naming the limit. An instruction no message could hold, such
     * as one that makes an invoked program writable, is a RangeError.
     */
    append(instruction: ArtemisKitInstruction, byteLimit?: number, instructionLimit?: number): boolean;
    /** Record every instruction or none of them, under the same limits. */
    appendAll(instructions: readonly ArtemisKitInstruction[], byteLimit?: number, instructionLimit?: number): boolean;
    /**
     * The transaction size these instructions would lead to, or -1 when a
     * limit refuses them. Nothing is recorded.
     */
    sizeWith(instructions: readonly ArtemisKitInstruction[], byteLimit?: number, instructionLimit?: number): number;
}
/**
 * Measure a message as it is built. Appending costs the accounts of the new
 * instruction and never rereads the message, and every size equals what
 * `measureArtemisKitTransaction` reports for the same instructions.
 */
export function createArtemisKitTransactionMeter(message: ArtemisKitTransactionMessage): ArtemisKitTransactionMeter;

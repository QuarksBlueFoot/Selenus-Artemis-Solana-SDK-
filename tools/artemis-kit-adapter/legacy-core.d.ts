export interface ArtemisLegacyLimits {
    readonly maxTransactionSize: number;
    readonly maxAccounts: number;
    readonly maxSignatures: number;
    readonly maxInstructions: number;
}
export interface ArtemisLegacyAccountMeta {
    readonly publicKey: Uint8Array;
    readonly isSigner: boolean;
    readonly isWritable: boolean;
}
export interface ArtemisLegacyInstruction {
    readonly programId: Uint8Array;
    readonly accounts: readonly ArtemisLegacyAccountMeta[];
    readonly data: Uint8Array;
}
export interface ArtemisResolvedLookupTable {
    readonly accountKey: Uint8Array;
    /** Caller-supplied resolved addresses valid for the intended cluster slot. */
    readonly addresses: readonly Uint8Array[];
}
export interface ArtemisLegacyTopology {
    readonly version: "legacy" | 0;
    readonly feePayer: Uint8Array;
    readonly instructions: readonly ArtemisLegacyInstruction[];
    readonly lookupTables?: readonly ArtemisResolvedLookupTable[];
    /** Default is bytewise within each privilege group; not Kit collation parity. */
    readonly accountOrder?: "bytewise" | "first-seen";
    /** Auto solves up to 12 overlapping tables per component exactly after pruning subsets. */
    readonly lookupStrategy?: "auto" | "greedy" | "none";
    /** May reduce the current legacy/V0 policy, never activate future limits. */
    readonly limits?: ArtemisLegacyLimits;
}
export interface ArtemisLegacyInput extends ArtemisLegacyTopology {
    readonly recentBlockhash: Uint8Array;
}
export interface ArtemisLegacyFootprint {
    readonly version: "legacy" | 0;
    readonly messageBytes: number;
    readonly transactionBytes: number;
    readonly accounts: number;
    readonly staticAccounts: number;
    readonly signatures: number;
    readonly instructions: number;
    readonly lookupTables: number;
    readonly loadedWritable: number;
    readonly loadedReadonly: number;
    readonly lookupBytesSaved: number;
    readonly lookupSelection: "none" | "exact" | "greedy";
}
export interface ArtemisLegacyCompiled {
    readonly footprint: ArtemisLegacyFootprint;
    readonly transactionBytes: Uint8Array;
    readonly messageBytes: Uint8Array;
    readonly signatureBytes: Uint8Array;
    readonly signerKeys: readonly Uint8Array[];
}
export interface ArtemisLegacyPrepared {
    measure(): ArtemisLegacyFootprint;
    /** Fresh unsigned bytes; never reuses signatures. */
    materialize(recentBlockhash: Uint8Array): ArtemisLegacyCompiled;
}
export interface ArtemisLookupCoverage {
    /** Bit n set: the table can load the account with ordinal n (0 to 31). */
    readonly lo: number;
    /** Bit n set: the table can load the account with ordinal 32 + n. */
    readonly hi: number;
}
export interface ArtemisLookupSelection<T> {
    /** Members of the input array, each loading at least two accounts no other selected table loads. */
    readonly tables: readonly T[];
    readonly mode: "none" | "exact" | "greedy";
    /** Signed wire bytes saved: 31 per loaded account less 34 per table. */
    readonly saved: number;
}
export const LEGACY_WIRE_LIMITS: Readonly<ArtemisLegacyLimits>;
/**
 * Choose which candidate tables a V0 message should reference by wire cost.
 * Auto is exact for up to 12 overlapping tables per component, greedy beyond.
 */
export function selectArtemisLookupCoverage<T extends ArtemisLookupCoverage>(
    candidates: readonly T[],
    strategy?: "auto" | "greedy" | "none"
): ArtemisLookupSelection<T>;
export function prepareArtemisLegacy(input: ArtemisLegacyTopology): ArtemisLegacyPrepared;
export function compileArtemisLegacy(input: ArtemisLegacyInput): ArtemisLegacyCompiled;

export interface ArtemisLegacyInspection {
    readonly footprint: Omit<ArtemisLegacyFootprint, "lookupBytesSaved" | "lookupSelection">;
    readonly header: Readonly<{numRequiredSignatures:number;numReadonlySigned:number;numReadonlyUnsigned:number}>;
    getLifetime(): Uint8Array;
    /** Static account only. Use resolveAccounts for indexes loaded by a V0 lookup. */
    getAccount(index: number): Uint8Array;
    isSigner(index: number): boolean;
    isWritable(index: number): boolean;
    getInstruction(index: number): {programIdIndex:number;accountIndexes:Uint8Array;data:Uint8Array};
    getLookup(index: number): {accountKey:Uint8Array;writableIndexes:Uint8Array;readonlyIndexes:Uint8Array};
    /** Use table snapshots valid for the transaction slot. Returns static, writable, then readonly keys. */
    resolveAccounts(tables?: readonly ArtemisResolvedLookupTable[]): readonly Uint8Array[];
    getSignature(index: number): Uint8Array;
    /** Reports a nonzero slot without verifying the signature. */
    hasSignature(index: number): boolean;
    getMessageBytes(): Uint8Array;
    getTransactionBytes(): Uint8Array;
}
/** Index a legacy or V0 packet once. Byte accessors return copies from a private snapshot. */
export function inspectArtemisLegacyTransaction(input: Uint8Array, limits?: ArtemisLegacyLimits): ArtemisLegacyInspection;

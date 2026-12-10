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
    /** Exact for <=12 useful tables, otherwise bounded greedy. */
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
export const LEGACY_WIRE_LIMITS: Readonly<ArtemisLegacyLimits>;
export function prepareArtemisLegacy(input: ArtemisLegacyTopology): ArtemisLegacyPrepared;
export function compileArtemisLegacy(input: ArtemisLegacyInput): ArtemisLegacyCompiled;

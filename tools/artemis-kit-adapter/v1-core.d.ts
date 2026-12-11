export interface ArtemisV1Limits {
    readonly maxTransactionSize: number;
    readonly maxSignatures: number;
    readonly maxAccounts: number;
    readonly maxInstructions: number;
}
export interface ArtemisV1AccountMeta {
    /** Exactly 32 raw public-key bytes. */
    readonly publicKey: Uint8Array;
    readonly isSigner: boolean;
    readonly isWritable: boolean;
}
export interface ArtemisV1Instruction {
    readonly programId: Uint8Array;
    readonly accounts: readonly ArtemisV1AccountMeta[];
    readonly data: Uint8Array;
}
export interface ArtemisV1Config {
    readonly priorityFeeLamports?: bigint;
    readonly computeUnitLimit?: number;
    readonly loadedAccountsDataSizeLimit?: number;
    readonly heapSize?: number;
}
export interface ArtemisV1Topology {
    readonly feePayer: Uint8Array;
    readonly instructions: readonly ArtemisV1Instruction[];
    /** Explicit alternative policy; does not activate network features. */
    readonly limits?: ArtemisV1Limits;
}
export interface ArtemisV1Input extends ArtemisV1Topology {
    /** Exactly 32 raw lifetime bytes; recent blockhash or nonce. */
    readonly recentBlockhash: Uint8Array;
    readonly config?: ArtemisV1Config;
}
export interface ArtemisV1Footprint {
    readonly version: 1;
    readonly messageBytes: number;
    readonly transactionBytes: number;
    readonly accounts: number;
    readonly signatures: number;
    readonly instructions: number;
}
export interface ArtemisV1Compiled {
    readonly footprint: ArtemisV1Footprint;
    /** Mutable wire bytes containing a message followed by unsigned slots. */
    readonly transactionBytes: Uint8Array;
    /** Mutable view of the same allocation. Do not alter approved message bytes. */
    readonly messageBytes: Uint8Array;
    /** Mutable, initially zeroed, disjoint view of the signature slots. */
    readonly signatureBytes: Uint8Array;
    /** Owned copies in required signature order. */
    readonly signerKeys: readonly Uint8Array[];
}
export const CURRENT_V1_LIMITS: Readonly<ArtemisV1Limits>;
/** Exact signed footprint; no wire buffer allocation or account ordering. */
export function measureArtemisV1(input: ArtemisV1Input): ArtemisV1Footprint;
/** Compile normalized V1 instructions; no signing, verification, or network access. */
export function compileArtemisV1(input: ArtemisV1Input): ArtemisV1Compiled;

/** Stable, owned account and instruction layout; no caller input arrays are retained. */
export interface ArtemisV1Prepared {
    /** Exact signed size for this resource config; no account scan or wire allocation. */
    measure(config?: ArtemisV1Config): ArtemisV1Footprint;
    /** Fresh unsigned bytes for a lifetime and resource config. Never retains prior signatures. */
    materialize(recentBlockhash: Uint8Array, config?: ArtemisV1Config): ArtemisV1Compiled;
}
/** Snapshot the stable transaction structure once, with the selected limits. */
export function prepareArtemisV1(input: ArtemisV1Topology): ArtemisV1Prepared;

/** Opt in to the SDK's heuristic default limits, not a simulation result. */
export interface ArtemisV1BudgetTopology extends ArtemisV1Topology {
    readonly fillDefaultLimits?: boolean;
}
export interface ArtemisV1BudgetOverrides extends ArtemisV1Config {
    /** Exact legacy price; mutually exclusive with an explicitly supplied total fee. */
    readonly computeUnitPriceMicroLamports?: bigint;
}
export interface ArtemisV1BudgetSource {
    readonly removedInstructions: number;
    readonly computeUnitLimit?: number;
    readonly computeUnitPriceMicroLamports?: bigint;
    readonly loadedAccountsDataSizeLimit?: number;
    readonly heapSize?: number;
}
export interface ArtemisV1BudgetPrepared {
    readonly source: ArtemisV1BudgetSource;
    resolveConfig(overrides?: ArtemisV1BudgetOverrides): Readonly<ArtemisV1Config>;
    measure(overrides?: ArtemisV1BudgetOverrides): ArtemisV1Footprint;
    materialize(recentBlockhash: Uint8Array, overrides?: ArtemisV1BudgetOverrides): ArtemisV1Compiled;
}
/** Strict legacy ComputeBudget migration into prepared V1 resource config. */
export function prepareArtemisV1WithBudget(input: ArtemisV1BudgetTopology): ArtemisV1BudgetPrepared;

export interface ArtemisV1Inspection {
    readonly footprint: ArtemisV1Footprint;
    readonly header: Readonly<{numRequiredSignatures:number;numReadonlySigned:number;numReadonlyUnsigned:number}>;
    /** Exact encoded resource fields, including absent versus zero. */
    readonly config: Readonly<ArtemisV1Config>;
    getLifetime(): Uint8Array;
    getAccount(index: number): Uint8Array;
    isSigner(index: number): boolean;
    isWritable(index: number): boolean;
    getInstruction(index: number): {programIdIndex:number;accountIndexes:Uint8Array;data:Uint8Array};
    getSignature(index: number): Uint8Array;
    /** Nonzero slot only; does not verify a signature. */
    hasSignature(index: number): boolean;
    getMessageBytes(): Uint8Array;
    getTransactionBytes(): Uint8Array;
    /** Validate encoded resource values under the compiler policy, not on-chain execution. */
    validateResourceConfig(): void;
}
/** Inspect exact V1 wire framing under an explicit policy, retaining one private snapshot.
 * Accessors return owned byte copies. This is not signature verification or full runtime sanitization.
 */
export function inspectArtemisV1Transaction(input: Uint8Array, limits?: ArtemisV1Limits): ArtemisV1Inspection;

/** Known feature account IDs, not a claim of cluster activation. */
export const ARTEMIS_V1_FEATURES: Readonly<{v1:string;accounts96:string;accounts128:string}>;
export interface ArtemisV1CapabilityScope {
    /** Expected cluster genesis hash, independently configured by the caller. */
    readonly genesisHash: string;
    /** Stable identity of one trusted RPC route. */
    readonly sourceId: string;
    /** Maximum age in slots at policy resolution; default 512. */
    readonly maxSlotAge?: bigint | number;
}
export interface ArtemisV1CapabilityTarget {
    readonly genesisHash: string;
    readonly sourceId: string;
    /** Current target-bank slot observed through the same trusted route. */
    readonly slot: bigint | number;
}
export type ArtemisV1PolicyDecision =
    | Readonly<{supported:true;limits:Readonly<ArtemisV1Limits>;observedSlot:bigint;targetSlot:bigint}>
    | Readonly<{supported:false;limits:null;observedSlot:bigint;targetSlot:bigint}>;
export interface ArtemisV1CapabilitySnapshot {
    readonly genesisHash: string;
    readonly sourceId: string;
    readonly observedSlot: bigint;
    readonly activatedAt: Readonly<{v1:bigint|null;accounts96:bigint|null;accounts128:bigint|null}>;
    /** Reject stale, superseded, earlier-bank or cross-route evidence; a new refresh revokes this snapshot. */
    policyAt(target: ArtemisV1CapabilityTarget): ArtemisV1PolicyDecision;
}
export interface ArtemisV1CapabilityReader {
    refresh(options?: {minContextSlot?: bigint | number; signal?: AbortSignal}): Promise<ArtemisV1CapabilitySnapshot>;
}
/** Read recognized feature accounts from one finalized RPC bank; check the
 * expected genesis hash. The supplied host and target slot must be trusted.
 * Does not attest bank state or negotiate wallet/relay limits.
 */
export function createArtemisV1CapabilityReader(
    transport: (config: Readonly<{payload:unknown;signal?:AbortSignal}>) => Promise<unknown>,
    decodeBase64: (value:string) => Uint8Array,
    options: ArtemisV1CapabilityScope
): ArtemisV1CapabilityReader;

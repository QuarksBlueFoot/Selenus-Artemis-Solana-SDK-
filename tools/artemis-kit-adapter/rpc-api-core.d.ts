import type { ArtemisRawRpcHost, ArtemisRpcTransport, ArtemisFetchRpcHostOptions } from "./rpc.cjs";

export type ArtemisCommitment = "processed" | "confirmed" | "finalized";
export interface ArtemisRpcOptions extends ArtemisFetchRpcHostOptions {
    /** Sent when a call names no commitment. "confirmed" unless set, as in Kit; "finalized" is never sent because it is the node's default. */
    readonly defaultCommitment?: ArtemisCommitment;
    /** Share one exchange among identical requests made in the same tick. On unless false. */
    readonly coalesce?: boolean;
    readonly maxRequestChars?: number;
    readonly maxResponseChars?: number;
}
export interface ArtemisPendingRpcRequest<T> {
    send(options?: { readonly abortSignal?: AbortSignal }): Promise<T>;
}
/** A JSON-RPC error answered by the node. A failed preflight (-32002) carries the simulation result in `data`. */
export class ArtemisRpcError extends Error {
    readonly method: string;
    readonly code: number;
    readonly data?: unknown;
}

export type ArtemisRpcContext<T> = { readonly context: { readonly slot: bigint; readonly apiVersion?: string }; readonly value: T };
export type ArtemisAccountEncoding = "base58" | "base64" | "base64+zstd" | "jsonParsed";
export type ArtemisParsedAccountData = { readonly program: string; readonly space: bigint; readonly parsed: { readonly type: string; readonly info?: unknown } };
/** The form account data takes for a request's `encoding`; with none, the node answers Base58 text. */
export type ArtemisAccountData<C> =
    C extends { readonly encoding: "base64" } ? readonly [string, "base64"] :
    C extends { readonly encoding: "base64+zstd" } ? readonly [string, "base64+zstd"] :
    C extends { readonly encoding: "base58" } ? readonly [string, "base58"] :
    C extends { readonly encoding: "jsonParsed" } ? ArtemisParsedAccountData | readonly [string, "base64"] : string;
export interface ArtemisRpcAccount<TData> {
    readonly data: TData;
    readonly executable: boolean;
    readonly lamports: bigint;
    readonly owner: string;
    /** Deprecated on the network; nodes still send it and Kit's types leave it out. */
    readonly rentEpoch?: bigint;
    readonly space: bigint;
}
export interface ArtemisDataSlice { readonly offset: number; readonly length: number }
export interface ArtemisAccountConfig {
    readonly commitment?: ArtemisCommitment;
    readonly encoding?: ArtemisAccountEncoding;
    readonly dataSlice?: ArtemisDataSlice;
    readonly minContextSlot?: bigint;
}
export type ArtemisAccountFilter =
    | { readonly dataSize: bigint }
    | { readonly memcmp: { readonly offset: bigint; readonly bytes: string; readonly encoding: "base58" | "base64" } };
export interface ArtemisProgramAccountsConfig extends ArtemisAccountConfig {
    readonly filters?: readonly ArtemisAccountFilter[];
    readonly withContext?: boolean;
}
export interface ArtemisTokenAmount {
    readonly amount: string;
    readonly decimals: number;
    readonly uiAmount: number | null;
    readonly uiAmountString: string;
}
export type ArtemisTransactionError = string | { readonly [name: string]: unknown };
export interface ArtemisSignatureStatus {
    readonly slot: bigint;
    readonly confirmations: bigint | null;
    readonly err: ArtemisTransactionError | null;
    readonly confirmationStatus: ArtemisCommitment | null;
}
export interface ArtemisSignatureInfo {
    readonly signature: string;
    readonly slot: bigint;
    readonly err: ArtemisTransactionError | null;
    readonly memo: string | null;
    readonly blockTime: bigint | null;
    readonly confirmationStatus: ArtemisCommitment | null;
}
export interface ArtemisTokenBalance {
    readonly accountIndex: number;
    readonly mint: string;
    readonly owner?: string;
    readonly programId?: string;
    readonly uiTokenAmount: ArtemisTokenAmount;
}
export interface ArtemisCompiledInstruction {
    readonly programIdIndex: number;
    readonly accounts: readonly number[];
    readonly data: string;
    readonly stackHeight?: number | null;
}
export interface ArtemisTransactionMeta {
    readonly err: ArtemisTransactionError | null;
    readonly fee: bigint;
    readonly preBalances: readonly bigint[];
    readonly postBalances: readonly bigint[];
    readonly logMessages: readonly string[] | null;
    readonly preTokenBalances?: readonly ArtemisTokenBalance[];
    readonly postTokenBalances?: readonly ArtemisTokenBalance[];
    readonly innerInstructions?: readonly { readonly index: number; readonly instructions: readonly unknown[] }[] | null;
    readonly loadedAddresses?: { readonly writable: readonly string[]; readonly readonly: readonly string[] };
    readonly computeUnitsConsumed?: bigint;
    readonly returnData?: { readonly programId: string; readonly data: readonly [string, "base64"] } | null;
    readonly rewards: readonly unknown[] | null;
}
export interface ArtemisTransactionJson {
    readonly signatures: readonly string[];
    readonly message: {
        readonly accountKeys: readonly unknown[];
        readonly header?: { readonly numRequiredSignatures: number; readonly numReadonlySignedAccounts: number; readonly numReadonlyUnsignedAccounts: number };
        readonly instructions: readonly unknown[];
        readonly recentBlockhash: string;
        readonly addressTableLookups?: readonly { readonly accountKey: string; readonly writableIndexes: readonly number[]; readonly readonlyIndexes: readonly number[] }[] | null;
    };
}
export type ArtemisTransactionForm<C> =
    C extends { readonly encoding: "base64" } ? readonly [string, "base64"] :
    C extends { readonly encoding: "base58" } ? readonly [string, "base58"] : ArtemisTransactionJson;
export interface ArtemisTransactionConfig {
    readonly commitment?: "confirmed" | "finalized";
    readonly encoding?: "json" | "jsonParsed" | "base58" | "base64";
    readonly maxSupportedTransactionVersion?: 0 | 1;
}
export interface ArtemisRpcTransaction<C> {
    readonly slot: bigint;
    readonly blockTime: bigint | null;
    readonly meta: ArtemisTransactionMeta | null;
    readonly transaction: ArtemisTransactionForm<C>;
    readonly version?: "legacy" | number;
}
export interface ArtemisSendTransactionConfig {
    readonly encoding?: "base58" | "base64";
    readonly maxRetries?: bigint;
    readonly minContextSlot?: bigint;
    readonly preflightCommitment?: ArtemisCommitment;
    readonly skipPreflight?: boolean;
}
export interface ArtemisSimulateTransactionConfig {
    readonly commitment?: ArtemisCommitment;
    readonly encoding?: "base58" | "base64";
    readonly sigVerify?: boolean;
    readonly replaceRecentBlockhash?: boolean;
    readonly innerInstructions?: boolean;
    readonly minContextSlot?: bigint;
    readonly accounts?: { readonly addresses: readonly string[]; readonly encoding?: "base64" | "base64+zstd" | "jsonParsed" };
}
export interface ArtemisSimulationResult {
    readonly err: ArtemisTransactionError | null;
    readonly logs: readonly string[] | null;
    readonly accounts?: readonly (ArtemisRpcAccount<unknown> | null)[] | null;
    readonly unitsConsumed?: bigint;
    readonly loadedAccountsDataSize?: number;
    readonly returnData?: { readonly programId: string; readonly data: readonly [string, "base64"] } | null;
    readonly innerInstructions?: readonly unknown[] | null;
    readonly replacementBlockhash?: { readonly blockhash: string; readonly lastValidBlockHeight: bigint } | null;
}
type Config<T = {}> = T & { readonly commitment?: ArtemisCommitment; readonly minContextSlot?: bigint };
type Pending<T> = ArtemisPendingRpcRequest<T>;
type Loose = Pending<any>;

/**
 * Kit's calling shape and Kit's result values: integers are bigint, apart from
 * the members Kit keeps as numbers. Addresses, signatures and encoded data are
 * plain strings here, with no brand.
 */
export interface ArtemisRpc {
    getAccountInfo<const C extends ArtemisAccountConfig = {}>(address: string, config?: C): Pending<ArtemisRpcContext<ArtemisRpcAccount<ArtemisAccountData<C>> | null>>;
    getMultipleAccounts<const C extends ArtemisAccountConfig = {}>(addresses: readonly string[], config?: C): Pending<ArtemisRpcContext<readonly (ArtemisRpcAccount<ArtemisAccountData<C>> | null)[]>>;
    getProgramAccounts<const C extends ArtemisProgramAccountsConfig = {}>(programAddress: string, config?: C): Pending<
        C extends { readonly withContext: true }
            ? ArtemisRpcContext<readonly { readonly pubkey: string; readonly account: ArtemisRpcAccount<ArtemisAccountData<C>> }[]>
            : readonly { readonly pubkey: string; readonly account: ArtemisRpcAccount<ArtemisAccountData<C>> }[]>;
    getBalance(address: string, config?: Config): Pending<ArtemisRpcContext<bigint>>;
    getLatestBlockhash(config?: Config): Pending<ArtemisRpcContext<{ readonly blockhash: string; readonly lastValidBlockHeight: bigint }>>;
    getSlot(config?: Config): Pending<bigint>;
    getBlockHeight(config?: Config): Pending<bigint>;
    getBlockTime(slot: bigint): Pending<bigint>;
    getTransactionCount(config?: Config): Pending<bigint>;
    getMinimumBalanceForRentExemption(size: bigint, config?: { readonly commitment?: ArtemisCommitment }): Pending<bigint>;
    getEpochInfo(config?: Config): Pending<{
        readonly absoluteSlot: bigint; readonly blockHeight: bigint; readonly epoch: bigint;
        readonly slotIndex: bigint; readonly slotsInEpoch: bigint; readonly transactionCount: bigint | null;
    }>;
    getEpochSchedule(): Pending<{
        readonly firstNormalEpoch: bigint; readonly firstNormalSlot: bigint; readonly leaderScheduleSlotOffset: bigint;
        readonly slotsPerEpoch: bigint; readonly warmup: boolean;
    }>;
    getGenesisHash(): Pending<string>;
    getHealth(): Pending<"ok">;
    getIdentity(): Pending<{ readonly identity: string }>;
    getVersion(): Pending<{ readonly "feature-set": number; readonly "solana-core": string }>;
    getFirstAvailableBlock(): Pending<bigint>;
    minimumLedgerSlot(): Pending<bigint>;
    getMaxRetransmitSlot(): Pending<bigint>;
    getMaxShredInsertSlot(): Pending<bigint>;
    getSlotLeader(config?: Config): Pending<string>;
    getSlotLeaders(startSlot: bigint, limit: number): Pending<readonly string[]>;
    getBlocks(startSlot: bigint, endSlot?: bigint, config?: { readonly commitment?: "confirmed" | "finalized" }): Pending<readonly bigint[]>;
    getBlocksWithLimit(startSlot: bigint, limit: number, config?: { readonly commitment?: "confirmed" | "finalized" }): Pending<readonly bigint[]>;
    getFeeForMessage(message: string, config?: Config): Pending<ArtemisRpcContext<bigint | null>>;
    isBlockhashValid(blockhash: string, config?: Config): Pending<ArtemisRpcContext<boolean>>;
    getRecentPrioritizationFees(addresses?: readonly string[]): Pending<readonly { readonly slot: bigint; readonly prioritizationFee: bigint }[]>;
    getRecentPerformanceSamples(limit?: number): Pending<readonly {
        readonly slot: bigint; readonly numSlots: bigint; readonly numTransactions: bigint;
        readonly numNonVoteTransactions?: bigint; readonly samplePeriodSecs: number;
    }[]>;
    getSignatureStatuses(signatures: readonly string[], config?: { readonly searchTransactionHistory?: boolean }): Pending<ArtemisRpcContext<readonly (ArtemisSignatureStatus | null)[]>>;
    getSignaturesForAddress(address: string, config?: Config<{ readonly before?: string; readonly until?: string; readonly limit?: number }>): Pending<readonly ArtemisSignatureInfo[]>;
    getTransaction<const C extends ArtemisTransactionConfig = {}>(signature: string, config?: C): Pending<ArtemisRpcTransaction<C> | null>;
    sendTransaction(transaction: string, config?: ArtemisSendTransactionConfig): Pending<string>;
    simulateTransaction(transaction: string, config?: ArtemisSimulateTransactionConfig): Pending<ArtemisRpcContext<ArtemisSimulationResult>>;
    requestAirdrop(address: string, lamports: bigint, config?: { readonly commitment?: ArtemisCommitment }): Pending<string>;
    getTokenAccountBalance(address: string, config?: { readonly commitment?: ArtemisCommitment }): Pending<ArtemisRpcContext<ArtemisTokenAmount>>;
    getTokenSupply(mint: string, config?: { readonly commitment?: ArtemisCommitment }): Pending<ArtemisRpcContext<ArtemisTokenAmount>>;
    getTokenLargestAccounts(mint: string, config?: { readonly commitment?: ArtemisCommitment }): Pending<ArtemisRpcContext<readonly (ArtemisTokenAmount & { readonly address: string })[]>>;
    getTokenAccountsByOwner<const C extends ArtemisAccountConfig = {}>(
        owner: string, filter: { readonly mint: string } | { readonly programId: string }, config?: C
    ): Pending<ArtemisRpcContext<readonly { readonly pubkey: string; readonly account: ArtemisRpcAccount<ArtemisAccountData<C>> }[]>>;
    getTokenAccountsByDelegate<const C extends ArtemisAccountConfig = {}>(
        delegate: string, filter: { readonly mint: string } | { readonly programId: string }, config?: C
    ): Pending<ArtemisRpcContext<readonly { readonly pubkey: string; readonly account: ArtemisRpcAccount<ArtemisAccountData<C>> }[]>>;
    getStakeMinimumDelegation(config?: { readonly commitment?: ArtemisCommitment }): Pending<ArtemisRpcContext<bigint>>;
    getSupply(config?: { readonly commitment?: ArtemisCommitment; readonly excludeNonCirculatingAccountsList?: boolean }): Pending<ArtemisRpcContext<{
        readonly total: bigint; readonly circulating: bigint; readonly nonCirculating: bigint; readonly nonCirculatingAccounts: readonly string[];
    }>>;
    getLargestAccounts(config?: { readonly commitment?: ArtemisCommitment; readonly filter?: "circulating" | "nonCirculating" }): Pending<ArtemisRpcContext<readonly { readonly address: string; readonly lamports: bigint }[]>>;
    getInflationRate(): Pending<{ readonly epoch: bigint; readonly foundation: number; readonly total: number; readonly validator: number }>;
    getInflationGovernor(config?: { readonly commitment?: ArtemisCommitment }): Pending<{
        readonly initial: number; readonly foundation: number; readonly foundationTerm: number; readonly taper: number; readonly terminal: number;
    }>;
    // The remaining methods answer large or node-specific structures; their results follow the same number rule and are typed loosely.
    getAgGenesisCert(...params: readonly unknown[]): Loose;
    getBlock(slot: bigint, config?: Readonly<Record<string, unknown>>): Loose;
    getBlockCommitment(slot: bigint): Loose;
    getBlockProduction(config?: Readonly<Record<string, unknown>>): Loose;
    getClusterNodes(): Loose;
    getHighestSnapshotSlot(): Loose;
    getInflationReward(addresses: readonly string[], config?: Readonly<Record<string, unknown>>): Loose;
    getLeaderSchedule(slot?: bigint | null, config?: Readonly<Record<string, unknown>>): Loose;
    getTransactionsForAddress(address: string, config?: Readonly<Record<string, unknown>>): Loose;
    getVoteAccounts(config?: Readonly<Record<string, unknown>>): Loose;
    /**
     * Any other method. Parameters are a list, or an object of named values as
     * indexer extensions take them. Integers in the result are bigint.
     */
    request<T = unknown>(method: string, params?: readonly unknown[] | Readonly<Record<string, unknown>>): Pending<T>;
}

/** The method names the object carries. */
export const ARTEMIS_RPC_METHODS: readonly string[];
/**
 * For each method, the result members that are JavaScript numbers; every other
 * integer is a bigint. A path is member names joined by dots, with "*" for any array index.
 */
export const ARTEMIS_RPC_NUMBER_PATHS: Readonly<Record<string, readonly string[]>>;
/**
 * The Solana RPC API over an endpoint, a raw-text host or a parsed transport.
 * With an endpoint or host, a response is read once from its text. With a
 * transport, including Kit's, the parsed response is rewritten to the same values.
 */
export function createArtemisRpc(source: string | URL | ArtemisRawRpcHost | ArtemisRpcTransport, options?: ArtemisRpcOptions): ArtemisRpc;

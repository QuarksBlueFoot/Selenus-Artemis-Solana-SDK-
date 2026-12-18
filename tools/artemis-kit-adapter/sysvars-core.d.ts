import type { ArtemisAccountInfoSource, ArtemisMultipleAccountsSource } from "./accounts.cjs";
import type { ArtemisReadonlyBytes } from "./binary.cjs";

/** An account's bytes: a Uint8Array, or Kit's ReadonlyUint8Array. */
type Bytes = ArtemisReadonlyBytes | Uint8Array;

// Only what is exported below is exported: the helper types stay in this file.
export {};

// Kit's brands, written out, so that these records are Kit's records without Kit installed.
type KitBrand<TName extends string> = { readonly "__brand:@solana/kit": TName };
type Base58<T extends string> = T & { readonly "__stringEncoding:@solana/kit": "base58" };
/** A sysvar's address. Assignable to Kit's `Address` of the same text. */
export type ArtemisSysvarAddress<T extends string = string> = Base58<T> & KitBrand<"Address">;
/** A hash as base58 text. Assignable to Kit's `Blockhash`. */
export type ArtemisSysvarHash = Base58<string> & KitBrand<"Blockhash">;
/** A number of lamports. Assignable to `bigint`, and to Kit's `Lamports`. */
export type ArtemisSysvarLamports = bigint & KitBrand<"Lamports">;
/** Seconds since 1970. Assignable to `bigint`, and to Kit's `UnixTimestamp`. */
export type ArtemisSysvarTimestamp = bigint & KitBrand<"UnixTimestamp">;

export const ARTEMIS_SYSVAR_ADDRESSES: Readonly<{
    clock: ArtemisSysvarAddress<"SysvarC1ock11111111111111111111111111111111">;
    epochRewards: ArtemisSysvarAddress<"SysvarEpochRewards1111111111111111111111111">;
    epochSchedule: ArtemisSysvarAddress<"SysvarEpochSchedu1e111111111111111111111111">;
    instructions: ArtemisSysvarAddress<"Sysvar1nstructions1111111111111111111111111">;
    lastRestartSlot: ArtemisSysvarAddress<"SysvarLastRestartS1ot1111111111111111111111">;
    recentBlockhashes: ArtemisSysvarAddress<"SysvarRecentB1ockHashes11111111111111111111">;
    rent: ArtemisSysvarAddress<"SysvarRent111111111111111111111111111111111">;
    slotHashes: ArtemisSysvarAddress<"SysvarS1otHashes111111111111111111111111111">;
    slotHistory: ArtemisSysvarAddress<"SysvarS1otHistory11111111111111111111111111">;
    stakeHistory: ArtemisSysvarAddress<"SysvarStakeHistory1111111111111111111111111">;
}>;

// ---- Kit's records, field for field: Kit's SysvarClock, SysvarRent and the rest.

export type ArtemisSysvarClock = Readonly<{
    epoch: bigint;
    epochStartTimestamp: ArtemisSysvarTimestamp;
    leaderScheduleEpoch: bigint;
    slot: bigint;
    unixTimestamp: ArtemisSysvarTimestamp;
}>;
export type ArtemisSysvarEpochRewards = Readonly<{
    active: boolean;
    distributedRewards: ArtemisSysvarLamports;
    distributionStartingBlockHeight: bigint;
    numPartitions: bigint;
    parentBlockhash: ArtemisSysvarHash;
    totalPoints: bigint;
    totalRewards: ArtemisSysvarLamports;
}>;
export type ArtemisSysvarEpochSchedule = Readonly<{
    firstNormalEpoch: bigint;
    firstNormalSlot: bigint;
    leaderScheduleSlotOffset: bigint;
    slotsPerEpoch: bigint;
    warmup: boolean;
}>;
export type ArtemisSysvarLastRestartSlot = Readonly<{ lastRestartSlot: bigint }>;
export type ArtemisSysvarRecentBlockhashes = Readonly<{
    blockhash: ArtemisSysvarHash;
    feeCalculator: Readonly<{ lamportsPerSignature: ArtemisSysvarLamports }>;
}>[];
/** `lamportsPerByteYear` keeps Kit's name; since SIMD-0194 it is the price of a byte, with a threshold of 1. */
export type ArtemisSysvarRent = Readonly<{
    burnPercent: number;
    exemptionThreshold: number;
    lamportsPerByteYear: ArtemisSysvarLamports;
}>;
export type ArtemisSysvarSlotHashes = Readonly<{ hash: ArtemisSysvarHash; slot: bigint }>[];
export type ArtemisSysvarSlotHistory = { bits: bigint[]; nextSlot: bigint };
export type ArtemisSysvarStakeHistory = Readonly<{
    epoch: bigint;
    stakeHistory: Readonly<{ activating: ArtemisSysvarLamports; deactivating: ArtemisSysvarLamports; effective: ArtemisSysvarLamports }>;
}>[];

export interface ArtemisSysvarRecords {
    clock: ArtemisSysvarClock;
    epochRewards: ArtemisSysvarEpochRewards;
    epochSchedule: ArtemisSysvarEpochSchedule;
    lastRestartSlot: ArtemisSysvarLastRestartSlot;
    recentBlockhashes: ArtemisSysvarRecentBlockhashes;
    rent: ArtemisSysvarRent;
    slotHashes: ArtemisSysvarSlotHashes;
    slotHistory: ArtemisSysvarSlotHistory;
    stakeHistory: ArtemisSysvarStakeHistory;
}
/** The sysvars with a record. The instructions sysvar has none: it exists only inside a transaction. */
export type ArtemisSysvarName = keyof ArtemisSysvarRecords;

/** What an encoder takes: the record, with plain bigints and text where the record's carry Kit's brands. */
export type ArtemisSysvarInput<T> =
    T extends bigint ? bigint :
    T extends string ? string :
    T extends readonly (infer E)[] ? readonly ArtemisSysvarInput<E>[] :
    T extends object ? { readonly [K in keyof T]: ArtemisSysvarInput<T[K]> } :
    T;

/** Kit's fixed-size codec: its encoder and decoder in one object. */
export interface ArtemisSysvarFixedCodec<T, TSize extends number> {
    readonly fixedSize: TSize;
    readonly read: (bytes: Bytes, offset?: number) => [T, number];
    readonly write: (value: ArtemisSysvarInput<T>, bytes: Uint8Array, offset: number) => number;
    readonly decode: (bytes: Bytes, offset?: number) => T;
    readonly encode: (value: ArtemisSysvarInput<T>) => Uint8Array<ArrayBuffer>;
}
/** Kit's variable-size codec for a list behind a u64 count. It has no largest size, as Kit's has none. */
export interface ArtemisSysvarListCodec<T> {
    readonly maxSize?: number;
    readonly getSizeFromValue: (value: ArtemisSysvarInput<T>) => number;
    readonly read: (bytes: Bytes, offset?: number) => [T, number];
    readonly write: (value: ArtemisSysvarInput<T>, bytes: Uint8Array, offset: number) => number;
    readonly decode: (bytes: Bytes, offset?: number) => T;
    readonly encode: (value: ArtemisSysvarInput<T>) => Uint8Array<ArrayBuffer>;
}
export interface ArtemisSysvarCodecs {
    clock: ArtemisSysvarFixedCodec<ArtemisSysvarClock, 40>;
    epochRewards: ArtemisSysvarFixedCodec<ArtemisSysvarEpochRewards, 81>;
    epochSchedule: ArtemisSysvarFixedCodec<ArtemisSysvarEpochSchedule, 33>;
    lastRestartSlot: ArtemisSysvarFixedCodec<ArtemisSysvarLastRestartSlot, 8>;
    recentBlockhashes: ArtemisSysvarListCodec<ArtemisSysvarRecentBlockhashes>;
    rent: ArtemisSysvarFixedCodec<ArtemisSysvarRent, 17>;
    slotHashes: ArtemisSysvarListCodec<ArtemisSysvarSlotHashes>;
    slotHistory: ArtemisSysvarFixedCodec<ArtemisSysvarSlotHistory, 131097>;
    stakeHistory: ArtemisSysvarListCodec<ArtemisSysvarStakeHistory>;
}
/**
 * One sysvar's codec: Kit's getSysvarXEncoder, getSysvarXDecoder and
 * getSysvarXCodec in one object, with Kit's records, codes and contexts.
 */
export function artemisSysvarCodec<TName extends ArtemisSysvarName>(name: TName): ArtemisSysvarCodecs[TName];

// ---- Read in place
// A reader copies nothing: it reads the bytes it was given when it is asked,
// so they are to stay as they are while it is in use. Give it a copy of bytes
// that will change.

/** Where a slot stands in slot history. The runtime's SlotHistoryCheck. */
export type ArtemisSlotHistoryCheck = "future" | "tooOld" | "found" | "notFound";
export interface ArtemisSlotHistoryReader {
    /** The slot after the newest the history covers. */
    readonly nextSlot: bigint;
    readonly newest: bigint;
    /** The oldest slot the history still covers: 2^20 slots back, or slot 0. */
    readonly oldest: bigint;
    check(slot: bigint | number): ArtemisSlotHistoryCheck;
    /** Whether the slot has a block. */
    has(slot: bigint | number): boolean;
}
/** Slot history read in place: one slot checked against the last 2^20 without the 16,384 bigints of the record. */
export function readArtemisSlotHistory(bytes: Bytes): ArtemisSlotHistoryReader;

export interface ArtemisSlotHashesReader {
    readonly length: number;
    /** Entries are newest first. */
    slotAt(index: number): bigint;
    hashAt(index: number): ArtemisSysvarHash;
    /** The slot's bank hash, or null when the list does not hold the slot. */
    find(slot: bigint | number): ArtemisSysvarHash | null;
    indexOf(slot: bigint | number): number;
}
/** Slot hashes read in place: a slot found by halving the list, and no hash turned into text until it is asked for. */
export function readArtemisSlotHashes(bytes: Bytes): ArtemisSlotHashesReader;

export type ArtemisStakeHistoryEntry = Readonly<{
    epoch: bigint;
    effective: ArtemisSysvarLamports;
    activating: ArtemisSysvarLamports;
    deactivating: ArtemisSysvarLamports;
}>;
export interface ArtemisStakeHistoryReader {
    readonly length: number;
    /** Entries are newest first. */
    epochAt(index: number): bigint;
    entryAt(index: number): ArtemisStakeHistoryEntry;
    /** The cluster's stake in that epoch, or null when the history does not hold the epoch. */
    find(epoch: bigint | number): ArtemisStakeHistoryEntry | null;
    indexOf(epoch: bigint | number): number;
}
/**
 * Stake history read in place: an epoch looked for first at its distance from
 * the newest, where the runtime looks, then by halving the list. On a history
 * with a gap, which a running cluster does not leave, the runtime's
 * StakeHistory::get answers from the distance alone, so the two can differ;
 * artemisStakeActivation follows the runtime.
 */
export function readArtemisStakeHistory(bytes: Bytes): ArtemisStakeHistoryReader;

// ---- Epochs

/** A schedule from the node's getEpochSchedule answer, Kit's record of the sysvar, or plain numbers. */
export type ArtemisEpochScheduleInput = {
    readonly slotsPerEpoch: bigint | number;
    readonly leaderScheduleSlotOffset: bigint | number;
    readonly warmup: boolean;
    readonly firstNormalEpoch: bigint | number;
    readonly firstNormalSlot: bigint | number;
};
/** Epoch arithmetic as solana-epoch-schedule works it out: u64 values that stop at 2^64 - 1 instead of wrapping. */
export interface ArtemisEpochSchedule {
    readonly slotsPerEpoch: bigint;
    readonly leaderScheduleSlotOffset: bigint;
    readonly warmup: boolean;
    readonly firstNormalEpoch: bigint;
    readonly firstNormalSlot: bigint;
    getEpochAndSlotIndex(slot: bigint | number): [epoch: bigint, slotIndex: bigint];
    getEpoch(slot: bigint | number): bigint;
    getSlotsInEpoch(epoch: bigint | number): bigint;
    getFirstSlotInEpoch(epoch: bigint | number): bigint;
    getLastSlotInEpoch(epoch: bigint | number): bigint;
    /** The epoch whose leader schedule the slot fixes. */
    getLeaderScheduleEpoch(slot: bigint | number): bigint;
}
/**
 * Epoch arithmetic over a cluster's schedule. Give it the node's
 * getEpochSchedule answer: devnet's schedule sysvar still holds the 8,192-slot
 * epochs of its genesis while the cluster runs 432,000-slot epochs.
 */
export function artemisEpochSchedule(schedule: ArtemisEpochScheduleInput): ArtemisEpochSchedule;

// ---- Rent

/**
 * The rent sysvar as its bytes, Kit's record of it, or the node's parsed form,
 * which since Agave 4.1 is `lamportsPerByte` alone and stands for a threshold of 1.
 */
export type ArtemisRentInput =
    | Bytes
    | { readonly lamportsPerByteYear: bigint | number | string; readonly exemptionThreshold: number }
    | { readonly lamportsPerByte: bigint | number | string; readonly exemptionThreshold?: number };
/**
 * The lamports an account of `space` bytes must hold to be exempt from rent,
 * from the rent sysvar, as the bank works it out: what getMinimumBalanceForRentExemption
 * answers, without a request. `space` runs from 0 to 10,485,760 bytes.
 */
export function artemisRentExemptMinimum(rent: ArtemisRentInput, space: bigint | number): ArtemisSysvarLamports;

// ---- Stake activation

type Whole = bigint | number | string;
/** A delegation: from a decoded stake account, such as Kit's stake client gives, or written out. */
export type ArtemisStakeDelegationInput = {
    readonly stake: Whole;
    readonly activationEpoch: Whole;
    readonly deactivationEpoch: Whole;
};
/** Stake history as the sysvar's bytes, Kit's record of it, or readArtemisStakeHistory's reader. */
export type ArtemisStakeHistoryInput =
    | Bytes
    | readonly { readonly epoch: Whole; readonly stakeHistory: { readonly effective: Whole; readonly activating: Whole; readonly deactivating: Whole } }[]
    | ArtemisStakeHistoryReader;
export interface ArtemisStakeActivationOptions {
    /** The epoch to work out, usually the clock's. */
    readonly epoch: Whole;
    readonly history: ArtemisStakeHistoryInput;
    /**
     * The epoch the 9% rate began, from the reduce_stake_warmup_cooldown
     * feature. Default 0, as the stake program has it; null for a cluster
     * without the feature, where the rate is 25% throughout.
     */
    readonly newRateEpoch?: Whole | null;
}
export type ArtemisStakeStatus = Readonly<{
    effective: ArtemisSysvarLamports;
    activating: ArtemisSysvarLamports;
    deactivating: ArtemisSysvarLamports;
}>;
/**
 * A stake's effective, activating and deactivating lamports at an epoch, as
 * the runtime works them out (solana-stake-interface 5.1.1, SIMD-0391). An
 * initialized account without a delegation has none of each. For an epoch
 * before SIMD-0391 reached the cluster (1026 on mainnet-beta), the runtime of
 * that day rounded floats, which can differ where the cluster's limit applied.
 */
export function artemisStakeActivation(stake: Bytes | ArtemisStakeDelegationInput, options: ArtemisStakeActivationOptions): ArtemisStakeStatus;

// ---- Fetching

type Sendable = { send(options?: { readonly abortSignal?: AbortSignal }): Promise<any> };
export interface ArtemisEpochScheduleSource { getEpochSchedule(): Sendable }
export interface ArtemisFetchSysvarConfig {
    readonly abortSignal?: AbortSignal;
    readonly commitment?: "processed" | "confirmed" | "finalized";
    readonly minContextSlot?: bigint;
}
/**
 * One sysvar as Kit's fetchSysvarX answers it: Kit's record, Kit's
 * ACCOUNT_NOT_FOUND when it is missing, and Kit's FAILED_TO_DECODE_ACCOUNT,
 * with the decoder's error kept as its cause, when it does not decode.
 */
export function fetchArtemisSysvar<TName extends ArtemisSysvarName>(
    rpc: ArtemisAccountInfoSource, name: TName, config?: ArtemisFetchSysvarConfig
): Promise<ArtemisSysvarRecords[TName]>;

/** Records, with slot hashes, slot history and stake history as their readers. */
export interface ArtemisSysvarReaders extends Omit<ArtemisSysvarRecords, "slotHashes" | "slotHistory" | "stakeHistory"> {
    slotHashes: ArtemisSlotHashesReader;
    slotHistory: ArtemisSlotHistoryReader;
    stakeHistory: ArtemisStakeHistoryReader;
}
/** The sysvars asked for and the slot they all describe. */
export type ArtemisFetchedSysvars<TName extends ArtemisSysvarName, TValues extends { [K in ArtemisSysvarName]: unknown } = ArtemisSysvarRecords> =
    Readonly<{ slot: bigint } & { [K in TName]: TValues[K] }>;
/**
 * What fetchArtemisSysvars gives for a list of names. A list written out, such
 * as `["clock", "rent"]`, gives those records. A list whose names are known
 * only when it runs, such as an `ArtemisSysvarName[]`, gives each of them as
 * one that may be absent. An empty list is refused, so there is nothing to use.
 */
export type ArtemisFetchedSysvarsFor<TNames extends readonly ArtemisSysvarName[], TValues extends { [K in ArtemisSysvarName]: unknown } = ArtemisSysvarRecords> =
    TNames extends readonly [] ? never :
    number extends TNames["length"] ? Readonly<{ slot: bigint } & { [K in TNames[number]]?: TValues[K] }> :
    ArtemisFetchedSysvars<TNames[number], TValues>;
/**
 * Several sysvars from one request, so that all of them describe one slot: a
 * clock, rent and stake history of the same moment, where a fetch for each
 * can straddle slots and even an epoch.
 */
export function fetchArtemisSysvars<const TNames extends readonly ArtemisSysvarName[]>(
    rpc: ArtemisMultipleAccountsSource, names: TNames, config: ArtemisFetchSysvarConfig & { readonly inPlace: true }
): Promise<ArtemisFetchedSysvarsFor<TNames, ArtemisSysvarReaders>>;
export function fetchArtemisSysvars<const TNames extends readonly ArtemisSysvarName[]>(
    rpc: ArtemisMultipleAccountsSource, names: TNames, config?: ArtemisFetchSysvarConfig & { readonly inPlace?: false }
): Promise<ArtemisFetchedSysvarsFor<TNames>>;
/** With `inPlace` known only when it runs: records or readers, for the caller to tell apart. */
export function fetchArtemisSysvars<const TNames extends readonly ArtemisSysvarName[]>(
    rpc: ArtemisMultipleAccountsSource, names: TNames, config?: ArtemisFetchSysvarConfig & { readonly inPlace?: boolean }
): Promise<ArtemisFetchedSysvarsFor<TNames> | ArtemisFetchedSysvarsFor<TNames, ArtemisSysvarReaders>>;

/** What getStakeActivation answered: the four states, from the runtime's figures. */
export type ArtemisStakeActivationState = "activating" | "active" | "deactivating" | "inactive";
export type ArtemisStakeAccountActivation<TAddress extends string = string> = Readonly<{
    address: TAddress;
    state: ArtemisStakeActivationState;
    /** getStakeActivation's `active`: the effective stake. */
    active: ArtemisSysvarLamports;
    /** getStakeActivation's `inactive`: the balance past the effective stake and the rent-exempt reserve. */
    inactive: ArtemisSysvarLamports;
    effective: ArtemisSysvarLamports;
    activating: ArtemisSysvarLamports;
    deactivating: ArtemisSysvarLamports;
}>;
export type ArtemisStakeActivations<TAddress extends string = string> = Readonly<{
    /** The slot of the first request; later ones answered at it or after it, within the same epoch. */
    slot: bigint;
    epoch: bigint;
    activations: readonly ArtemisStakeAccountActivation<TAddress>[];
}>;
export interface ArtemisFetchStakeActivationsConfig extends ArtemisFetchSysvarConfig {
    /**
     * The cluster's schedule, which dates the 9% rate. Without it,
     * getEpochSchedule is asked once for each RPC object, and reads that begin
     * together share that request; one that fails is asked again by the next.
     */
    readonly epochSchedule?: ArtemisEpochScheduleInput;
    /** Requests in flight at once past the first 96 accounts. Default 4, at most 64. */
    readonly maxConcurrentRequests?: number;
}
/**
 * What the getStakeActivation method answered, which Agave 2.0 removed, for
 * any number of stake accounts: worked out from the accounts and the sysvars
 * the runtime reads, all from one slot.
 */
export function fetchArtemisStakeActivations<TAddress extends string>(
    rpc: ArtemisMultipleAccountsSource, addresses: readonly TAddress[],
    config: ArtemisFetchStakeActivationsConfig & { readonly epochSchedule: ArtemisEpochScheduleInput }
): Promise<ArtemisStakeActivations<TAddress>>;
export function fetchArtemisStakeActivations<TAddress extends string>(
    rpc: ArtemisMultipleAccountsSource & ArtemisEpochScheduleSource, addresses: readonly TAddress[], config?: ArtemisFetchStakeActivationsConfig
): Promise<ArtemisStakeActivations<TAddress>>;

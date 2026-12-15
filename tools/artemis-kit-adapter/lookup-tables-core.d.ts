import type { ArtemisKitBytes, ArtemisKitDecompiledMessage } from "./transaction.cjs";

type LookupTableSendable = { send(options?: { abortSignal?: AbortSignal }): Promise<any> };
/** An address as text. The markers are the ones Kit's Address carries, so the result is accepted where Kit expects addresses. */
type LookupTableAddressText = string & { readonly "__brand:@solana/kit": "Address"; readonly "__stringEncoding:@solana/kit": "base58" };

export type ArtemisLookupTableErrorReason = "not-found" | "not-a-lookup-table" | "malformed" | "index-out-of-range";
export class ArtemisLookupTableError extends Error {
    readonly reason: ArtemisLookupTableErrorReason;
    /** The table the refusal is about, when there is one. */
    readonly address?: string;
    /** The slot the node answered at, for a table that does not exist or an index that is not in it. */
    readonly slot?: bigint;
    /** The index a message asked for and the number of addresses its table holds. */
    readonly index?: number;
    readonly length?: number;
}

/** The state of a lookup table account. */
export interface ArtemisLookupTableState<TAddress extends string = string> {
    /** The largest u64 while the table is active. */
    readonly deactivationSlot: bigint;
    readonly lastExtendedSlot: bigint;
    /** Where the addresses appended in `lastExtendedSlot` begin. */
    readonly lastExtendedSlotStartIndex: number;
    /** Absent when the table is frozen. */
    readonly authority?: TAddress;
    readonly addresses: readonly TAddress[];
}
/** A lookup table as a node answered it. */
export interface ArtemisLookupTable<TAddress extends string = string> extends ArtemisLookupTableState<TAddress> {
    readonly address: TAddress;
    /** The slot of the answer that carried this table. */
    readonly slot: bigint;
    /** False once deactivation has begun. */
    readonly active: boolean;
    /**
     * The addresses a transaction built now can load: none of a table being
     * deactivated, and not the ones appended in the slot of the answer.
     */
    readonly usableAddresses: readonly TAddress[];
}
export interface ArtemisLookupTables<TAddress extends string = string> {
    /** The lowest slot any table was answered at. Undefined when no table was asked for. */
    readonly slot: bigint | undefined;
    /**
     * Each table once, in the order first asked for. The states are made when this is
     * first read and are the same list after that. It is read through the result's
     * prototype, so it is not among the result's own keys and a spread leaves it behind.
     */
    readonly tables: readonly ArtemisLookupTable<TAddress>[];
    /** Kit's fetchAddressesForLookupTables result: everything each table holds. For reading and decompiling. */
    readonly addressesByLookupTableAddress: Readonly<Record<string, TAddress[]>>;
    /**
     * Active tables and the addresses loadable now. For compressing a message that will be sent.
     * The same object as `addressesByLookupTableAddress` when every table is wholly loadable.
     */
    readonly usableAddressesByLookupTableAddress: Readonly<Record<string, TAddress[]>>;
}

export interface ArtemisLookupTableSource { getMultipleAccounts(addresses: any, config: any): LookupTableSendable }
export interface ArtemisFetchLookupTablesConfig {
    readonly abortSignal?: AbortSignal;
    readonly commitment?: "processed" | "confirmed" | "finalized";
    readonly minContextSlot?: bigint;
}
/** Something that references lookup tables: compiled message bytes, a transaction holding them, or a compiled message object. */
export type ArtemisLookupTableReferences =
    | ArtemisKitBytes
    | { readonly messageBytes: ArtemisKitBytes }
    | {
        readonly addressTableLookups?: readonly { readonly lookupTableAddress: string; readonly writableIndexes?: ArrayLike<number>; readonly readonlyIndexes?: ArrayLike<number> }[] | null;
        readonly staticAccounts?: unknown;
        readonly version?: unknown;
    };

/**
 * Fetch lookup tables by address, or the ones a message references. The node
 * is asked for the addresses as they were named, and a table named twice is
 * kept once. More than 100 are asked for in several requests, none answered at
 * an older slot than the first. A table that does not exist, an account that is not a lookup
 * table and an index the table does not hold are refused by name.
 */
export function fetchArtemisLookupTables<TAddress extends string = LookupTableAddressText>(
    rpc: ArtemisLookupTableSource,
    source: readonly string[] | ArtemisLookupTableReferences,
    config?: ArtemisFetchLookupTablesConfig
): Promise<ArtemisLookupTables<TAddress>>;

/** The bytes of a lookup table account. Every length and tag is checked. */
export function decodeArtemisLookupTable<TAddress extends string = LookupTableAddressText>(bytes: Uint8Array): ArtemisLookupTableState<TAddress>;

/** The addresses of a table that a transaction executing in `slot` can load. */
export function artemisLookupTableAddressesAt<TAddress extends string>(table: ArtemisLookupTableState<TAddress>, slot: bigint): readonly TAddress[];

/**
 * Kit's decompileTransactionMessageFetchingLookupTables, from compiled message
 * bytes. A message without lookups is decompiled without a request.
 */
export function decompileArtemisKitTransactionMessageFetchingLookupTables<T = ArtemisKitDecompiledMessage>(
    messageBytes: ArtemisKitBytes,
    rpc: ArtemisLookupTableSource,
    config?: ArtemisFetchLookupTablesConfig & { readonly lastValidBlockHeight?: bigint }
): Promise<T>;

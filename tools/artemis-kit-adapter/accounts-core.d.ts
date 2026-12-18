import type { ArtemisBinaryLayout, ArtemisReadonlyBytes } from "./binary.cjs";

// Only what is marked `export` leaves this file; the helper types below stay in it.
export {};

type KitBrand<TName extends string> = { readonly "__brand:@solana/kit": TName };
/** A number of lamports. Assignable to `bigint`, and to Kit's `Lamports`. */
export type ArtemisAccountLamports = bigint & KitBrand<"Lamports">;
/** An address as text. Assignable to `string`, and to Kit's `Address`. */
export type ArtemisAccountAddressText = string & KitBrand<"Address"> & { readonly "__stringEncoding:@solana/kit": "base58" };
/**
 * Kit's account record. `data` is bytes, or the decoded record when a layout
 * was given. The lamports and the owner carry Kit's brands, so a record goes
 * where Kit's Account goes.
 */
export type ArtemisAccount<TData, TAddress extends string = string> = {
    readonly address: TAddress;
    readonly exists: true;
    readonly data: TData;
    readonly executable: boolean;
    readonly lamports: ArtemisAccountLamports;
    readonly programAddress: ArtemisAccountAddressText;
    readonly space: bigint;
};
export type ArtemisMaybeAccount<TData, TAddress extends string = string> =
    | ArtemisAccount<TData, TAddress>
    | { readonly address: TAddress; readonly exists: false };
/**
 * An account whose type does not say `exists`, as Kit's Account and
 * EncodedAccount do not: one that is there.
 */
export type ArtemisAccountRecord<TData, TAddress extends string = string> = Omit<ArtemisAccount<TData, TAddress>, "exists"> & { readonly exists?: true };
/** An account's bytes: a Uint8Array, or Kit's ReadonlyUint8Array. */
type Bytes = ArtemisReadonlyBytes | Uint8Array;

type Sendable = { send(options?: { readonly abortSignal?: AbortSignal }): Promise<any> };
/** Any RPC object with Kit's calling shape: the one from /rpc-api, or Kit's own. */
export interface ArtemisAccountInfoSource { getAccountInfo(address: any, config: any): Sendable }
export interface ArtemisMultipleAccountsSource { getMultipleAccounts(addresses: any, config: any): Sendable }
export interface ArtemisProgramAccountsSource { getProgramAccounts(programAddress: any, config: any): Sendable }

export interface ArtemisFetchAccountConfig {
    readonly abortSignal?: AbortSignal;
    readonly commitment?: "processed" | "confirmed" | "finalized";
    readonly minContextSlot?: bigint;
}
export interface ArtemisFetchAccountsConfig extends ArtemisFetchAccountConfig {
    /** Requests in flight at once when more than 100 accounts are asked for. Default 4. */
    readonly maxConcurrentRequests?: number;
}
/** Base64 text. The marker is the one Kit's base64 text type carries, so a filter is accepted by Kit's getProgramAccounts as it is. */
export type ArtemisBase64Text = string & { readonly "__stringEncoding:@solana/kit": "base64" };
export type ArtemisAccountFilterValue =
    | { readonly dataSize: bigint }
    | { readonly memcmp: { readonly offset: bigint; readonly bytes: ArtemisBase64Text; readonly encoding: "base64" } };
export interface ArtemisFindAccountsOptions<T, K extends keyof T & string = never> extends ArtemisFetchAccountConfig {
    /** Fields that must equal these values. Each must have a fixed position in the layout. */
    readonly where?: { readonly [P in keyof T & string]?: T[P] };
    /** Fetch and decode only these fields. */
    readonly fields?: readonly K[];
    /** Further filters, sent after the layout's own. */
    readonly filters?: readonly unknown[];
}

/** An account as a node answers it in base64, as Kit's account record. */
export function parseArtemisAccount<TAddress extends string, T>(address: TAddress, account: unknown, layout: ArtemisBinaryLayout<T>): ArtemisMaybeAccount<T, TAddress>;
export function parseArtemisAccount<TAddress extends string>(address: TAddress, account: unknown, layout?: null): ArtemisMaybeAccount<Uint8Array<ArrayBuffer>, TAddress>;

/** One account, decoded by the layout. Pass no layout for its bytes, as Kit's fetchEncodedAccount answers. */
export function fetchArtemisAccount<TAddress extends string, T>(rpc: ArtemisAccountInfoSource, address: TAddress, layout: ArtemisBinaryLayout<T>, config?: ArtemisFetchAccountConfig): Promise<ArtemisMaybeAccount<T, TAddress>>;
export function fetchArtemisAccount<TAddress extends string>(rpc: ArtemisAccountInfoSource, address: TAddress, layout?: null, config?: ArtemisFetchAccountConfig): Promise<ArtemisMaybeAccount<Uint8Array<ArrayBuffer>, TAddress>>;

/**
 * Any number of accounts in the order asked, in requests of 100. Every request
 * after the first must have reached the first answer's slot, and a failed
 * request ends the call without another being sent. The list is an ordinary
 * array, as Kit's is; each record in it is frozen.
 */
export function fetchArtemisAccounts<TAddress extends string, T>(rpc: ArtemisMultipleAccountsSource, addresses: readonly TAddress[], layout: ArtemisBinaryLayout<T>, config?: ArtemisFetchAccountsConfig): Promise<ArtemisMaybeAccount<T, TAddress>[]>;
export function fetchArtemisAccounts<TAddress extends string>(rpc: ArtemisMultipleAccountsSource, addresses: readonly TAddress[], layout?: null, config?: ArtemisFetchAccountsConfig): Promise<ArtemisMaybeAccount<Uint8Array<ArrayBuffer>, TAddress>[]>;

/** Only the named fields of each account, fetched as the one byte range that holds them. */
export function fetchArtemisAccountFields<TAddress extends string, T, const K extends keyof T & string>(
    rpc: ArtemisMultipleAccountsSource, addresses: readonly TAddress[], layout: ArtemisBinaryLayout<T>, fields: readonly K[], config?: ArtemisFetchAccountsConfig
): Promise<ArtemisMaybeAccount<{ readonly [P in K]: T[P] }, TAddress>[]>;

/** The accounts of a program that hold this layout, selected on the node. */
export function findArtemisProgramAccounts<T>(rpc: ArtemisProgramAccountsSource, programAddress: string, layout: ArtemisBinaryLayout<T>, options?: ArtemisFindAccountsOptions<T> & { readonly fields?: undefined }): Promise<readonly ArtemisAccount<T>[]>;
export function findArtemisProgramAccounts<T, const K extends keyof T & string>(rpc: ArtemisProgramAccountsSource, programAddress: string, layout: ArtemisBinaryLayout<T>, options: ArtemisFindAccountsOptions<T, K> & { readonly fields: readonly K[] }): Promise<readonly ArtemisAccount<{ readonly [P in K]: T[P] }>[]>;

/**
 * The filters that select a layout's accounts: its exact size when it has one,
 * its constants, and each field of `where`. Usable with any getProgramAccounts.
 */
export function artemisAccountFilters<T>(layout: ArtemisBinaryLayout<T>, where?: { readonly [P in keyof T & string]?: T[P] }): readonly ArtemisAccountFilterValue[];

/** The bytes an account costs before its data. Kit's BASE_ACCOUNT_SIZE. */
export const ARTEMIS_BASE_ACCOUNT_SIZE: 128;

/** A parsed record: the node's `info` and the program and type it was parsed as. Kit's JSON-parsed account data. */
export type ArtemisJsonParsedData<TInfo extends object = { readonly [key: string]: unknown }> = TInfo & {
    readonly parsedAccountMeta?: { readonly program: string; readonly type?: string };
};
/**
 * An account a node answered with `jsonParsed`. `data` is a copy of the
 * node's `info` with `parsedAccountMeta`, an array where the node sent one
 * (slot hashes, stake history, recent blockhashes); the answer itself is not
 * changed. Kit's parseJsonRpcAccount.
 */
export function parseArtemisParsedAccount<TAddress extends string, TInfo extends object = { readonly [key: string]: unknown }>(
    address: TAddress, account: unknown
): ArtemisMaybeAccount<ArtemisJsonParsedData<TInfo>, TAddress>;
/** An account a node answered in base58. Kit's parseBase58RpcAccount. */
export function parseArtemisBase58Account<TAddress extends string>(address: TAddress, account: unknown): ArtemisMaybeAccount<Uint8Array<ArrayBuffer>, TAddress>;
/** One account read with `jsonParsed`: parsed, or as bytes when the node has no parser for it. Kit's fetchJsonParsedAccount. */
export function fetchArtemisParsedAccount<TInfo extends object = { readonly [key: string]: unknown }, TAddress extends string = string>(
    rpc: ArtemisAccountInfoSource, address: TAddress, config?: ArtemisFetchAccountConfig
): Promise<ArtemisMaybeAccount<ArtemisJsonParsedData<TInfo> | Uint8Array<ArrayBuffer>, TAddress>>;
/** Any number of accounts read with `jsonParsed`, in requests of 100. Kit's fetchJsonParsedAccounts. */
export function fetchArtemisParsedAccounts<TInfo extends object = { readonly [key: string]: unknown }, TAddress extends string = string>(
    rpc: ArtemisMultipleAccountsSource, addresses: readonly TAddress[], config?: ArtemisFetchAccountsConfig
): Promise<ArtemisMaybeAccount<ArtemisJsonParsedData<TInfo> | Uint8Array<ArrayBuffer>, TAddress>[]>;

/** Anything with Kit's `decode`: a Kit decoder, a compiled layout, a sysvar codec. */
export interface ArtemisDecoderLike<T> { decode(bytes: Bytes): T }
/**
 * An account's bytes through a decoder; a missing account comes back as it
 * is. A failure is Kit's FAILED_TO_DECODE_ACCOUNT, with the decoder's error as
 * its cause. Kit's decodeAccount, which takes Kit's EncodedAccount as well.
 */
export function decodeArtemisAccount<T, TAddress extends string = string>(account: ArtemisAccount<Bytes, TAddress>, decoder: ArtemisDecoderLike<T>): ArtemisAccount<T, TAddress>;
export function decodeArtemisAccount<T, TAddress extends string = string>(account: ArtemisMaybeAccount<Bytes, TAddress>, decoder: ArtemisDecoderLike<T>): ArtemisMaybeAccount<T, TAddress>;
export function decodeArtemisAccount<T, TAddress extends string = string>(account: ArtemisAccountRecord<Bytes, TAddress>, decoder: ArtemisDecoderLike<T>): ArtemisAccountRecord<T, TAddress>;
/** Throws Kit's ACCOUNT_NOT_FOUND for a missing account. Kit's assertAccountExists. */
export function assertArtemisAccountExists<TData, TAddress extends string = string>(account: ArtemisMaybeAccount<TData, TAddress>): asserts account is ArtemisAccount<TData, TAddress>;
/** Throws Kit's ONE_OR_MORE_ACCOUNTS_NOT_FOUND naming each missing account. Kit's assertAccountsExist. */
export function assertArtemisAccountsExist<TData, TAddress extends string = string>(accounts: readonly ArtemisMaybeAccount<TData, TAddress>[]): asserts accounts is ArtemisAccount<TData, TAddress>[];
/** Throws Kit's EXPECTED_DECODED_ACCOUNT for an account whose data is still bytes. Kit's assertAccountDecoded. */
export function assertArtemisAccountDecoded<TData extends object, TAddress extends string = string>(
    account: ArtemisMaybeAccount<TData | Bytes, TAddress>
): asserts account is ArtemisMaybeAccount<Exclude<TData, Bytes>, TAddress>;
export function assertArtemisAccountDecoded<TData extends object, TAddress extends string = string>(
    account: ArtemisAccountRecord<TData | Bytes, TAddress>
): asserts account is ArtemisAccountRecord<Exclude<TData, Bytes>, TAddress>;
/** Throws Kit's EXPECTED_ALL_ACCOUNTS_TO_BE_DECODED naming each account still in bytes. Kit's assertAccountsDecoded. */
export function assertArtemisAccountsDecoded<TData extends object, TAddress extends string = string>(
    accounts: readonly ArtemisMaybeAccount<TData | Bytes, TAddress>[]
): asserts accounts is ArtemisMaybeAccount<Exclude<TData, Bytes>, TAddress>[];
export function assertArtemisAccountsDecoded<TData extends object, TAddress extends string = string>(
    accounts: readonly ArtemisAccountRecord<TData | Bytes, TAddress>[]
): asserts accounts is ArtemisAccountRecord<Exclude<TData, Bytes>, TAddress>[];

import type { ArtemisBinaryLayout } from "./binary.cjs";

/** Kit's account record. `data` is bytes, or the decoded record when a layout was given. */
export type ArtemisAccount<TData, TAddress extends string = string> = {
    readonly address: TAddress;
    readonly exists: true;
    readonly data: TData;
    readonly executable: boolean;
    readonly lamports: bigint;
    readonly programAddress: string;
    readonly space: bigint;
};
export type ArtemisMaybeAccount<TData, TAddress extends string = string> =
    | ArtemisAccount<TData, TAddress>
    | { readonly address: TAddress; readonly exists: false };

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
 * after the first must have reached the first answer's slot.
 */
export function fetchArtemisAccounts<TAddress extends string, T>(rpc: ArtemisMultipleAccountsSource, addresses: readonly TAddress[], layout: ArtemisBinaryLayout<T>, config?: ArtemisFetchAccountsConfig): Promise<readonly ArtemisMaybeAccount<T, TAddress>[]>;
export function fetchArtemisAccounts<TAddress extends string>(rpc: ArtemisMultipleAccountsSource, addresses: readonly TAddress[], layout?: null, config?: ArtemisFetchAccountsConfig): Promise<readonly ArtemisMaybeAccount<Uint8Array<ArrayBuffer>, TAddress>[]>;

/** Only the named fields of each account, fetched as the one byte range that holds them. */
export function fetchArtemisAccountFields<TAddress extends string, T, const K extends keyof T & string>(
    rpc: ArtemisMultipleAccountsSource, addresses: readonly TAddress[], layout: ArtemisBinaryLayout<T>, fields: readonly K[], config?: ArtemisFetchAccountsConfig
): Promise<readonly ArtemisMaybeAccount<{ readonly [P in K]: T[P] }, TAddress>[]>;

/** The accounts of a program that hold this layout, selected on the node. */
export function findArtemisProgramAccounts<T>(rpc: ArtemisProgramAccountsSource, programAddress: string, layout: ArtemisBinaryLayout<T>, options?: ArtemisFindAccountsOptions<T> & { readonly fields?: undefined }): Promise<readonly ArtemisAccount<T>[]>;
export function findArtemisProgramAccounts<T, const K extends keyof T & string>(rpc: ArtemisProgramAccountsSource, programAddress: string, layout: ArtemisBinaryLayout<T>, options: ArtemisFindAccountsOptions<T, K> & { readonly fields: readonly K[] }): Promise<readonly ArtemisAccount<{ readonly [P in K]: T[P] }>[]>;

/**
 * The filters that select a layout's accounts: its exact size when it has one,
 * its constants, and each field of `where`. Usable with any getProgramAccounts.
 */
export function artemisAccountFilters<T>(layout: ArtemisBinaryLayout<T>, where?: { readonly [P in keyof T & string]?: T[P] }): readonly ArtemisAccountFilterValue[];

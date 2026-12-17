import type { ArtemisAccountInfoSource, ArtemisFetchAccountsConfig, ArtemisMultipleAccountsSource } from "./accounts.cjs";

/** A plugin: from one client's value to the next, or to a promise of it. Kit's plugins have this shape. */
export type ArtemisClientPlugin<TInput extends object, TOutput extends object | PromiseLike<object>> = (input: TInput) => TOutput;
/** A client: its value, frozen, and `use` to add a plugin. */
export type ArtemisClient<TSelf extends object> = TSelf & {
    /** A new client holding what the plugin returns. This one is left as it was. */
    readonly use: <TOutput extends object | PromiseLike<object>>(plugin: ArtemisClientPlugin<TSelf, TOutput>) =>
        TOutput extends PromiseLike<infer U extends object> ? ArtemisPendingClient<U> : TOutput extends object ? ArtemisClient<TOutput> : never;
};
/** A client still being made, after a plugin that returned a promise. Awaiting it gives the client. */
export type ArtemisPendingClient<TSelf extends object> = PromiseLike<ArtemisClient<TSelf>> & {
    readonly use: <TOutput extends object | PromiseLike<object>>(plugin: ArtemisClientPlugin<TSelf, TOutput>) =>
        ArtemisPendingClient<TOutput extends PromiseLike<infer U extends object> ? U : TOutput extends object ? TOutput : never>;
    catch<TResult = never>(onRejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null): Promise<ArtemisClient<TSelf> | TResult>;
    finally(onFinally?: (() => void) | null): Promise<ArtemisClient<TSelf>>;
};

/** A client holding `value`, or nothing. */
export function createArtemisClient<TSelf extends object = {}>(value?: TSelf | null): ArtemisClient<TSelf>;
/**
 * A frozen object with the client's properties and the additions over them. Getters stay getters and symbol
 * keys are kept. This is what a plugin returns.
 */
export function extendArtemisClient<TClient extends object, TAdditions extends object>(client: TClient, additions: TAdditions): Omit<TClient, keyof TAdditions> & TAdditions;
/** The key of a disposal method where the TypeScript library in use declares one, and no key where it does not. */
type ArtemisDisposeKey = SymbolConstructor extends { readonly dispose: infer TKey extends symbol } ? TKey : never;
/**
 * What `using` asks of a value. With the `esnext.disposable` library this is `Disposable`; without it, it is an
 * object with nothing required, so these declarations need no newer library than the rest of the package.
 */
export type ArtemisDisposable = { readonly [TKey in ArtemisDisposeKey]: () => void };
/**
 * The client with a cleanup to run when it is disposed: by `using`, by its `Symbol.dispose` method or by
 * `disposeArtemisClient`. Cleanups run newest first, each once, and all run even when one throws. Two clients
 * grown from one base each run what they registered and what the base did, and neither runs the other's. A
 * client of Kit's keeps the cleanups Kit registered; they run as one step of the chain.
 */
export function withArtemisCleanup<TClient extends object>(client: TClient, cleanup: () => void): TClient & ArtemisDisposable;
/** Run a client's cleanups, on any engine. A client with none is left alone. */
export function disposeArtemisClient(client: object): void;

type Applied<TValue extends object, TPlugins extends readonly unknown[]> =
    TPlugins extends readonly [(input: TValue) => infer TNext, ...infer TRest]
        ? Applied<Awaited<TNext> extends object ? Awaited<TNext> : never, TRest>
        : TValue;
type AnyAsync<TPlugins extends readonly unknown[]> = TPlugins extends readonly [(input: never) => infer TNext, ...infer TRest]
    ? (TNext extends PromiseLike<unknown> ? true : AnyAsync<TRest>) : false;
/**
 * A client from plugins applied in order. If one throws or rejects, the cleanups registered by those before
 * it are run and the failure is passed on; a chain of `use` leaves them unrun, since no client is returned to
 * dispose. The result is a promise when any plugin returned one.
 */
export function buildArtemisClient<const TPlugins extends readonly ((input: any) => object | PromiseLike<object>)[], TValue extends object = {}>(
    plugins: TPlugins, value?: TValue | null
): AnyAsync<TPlugins> extends true ? Promise<ArtemisClient<Applied<TValue, TPlugins>>> : ArtemisClient<Applied<TValue, TPlugins>>;

type ArtemisClientSendable<TResult> = { send(options?: { readonly abortSignal?: AbortSignal }): Promise<TResult> };
// Kit marks its address and lamports types with properties that exist only in the type. They are written out
// here, so that what these functions return is accepted where Kit asks for its own types, with no declaration
// of Kit's needed. Both are an ordinary string and an ordinary bigint to code that does not use Kit.
type KitBrand<TName extends string> = { readonly "__brand:@solana/kit": TName };
/** A Base58 address. Assignable to `string`, and to Kit's `Address`. */
export type ArtemisClientAddress = string & { readonly "__stringEncoding:@solana/kit": "base58" } & KitBrand<"Address">;
/** A number of lamports. Assignable to `bigint`, and to Kit's `Lamports`. */
export type ArtemisClientLamports = bigint & KitBrand<"Lamports">;
/** An account as its raw bytes, or the address of one that does not exist. Assignable to Kit's `MaybeEncodedAccount`. */
export type ArtemisClientAccount =
    | {
        readonly address: ArtemisClientAddress;
        readonly exists: true;
        readonly data: Uint8Array<ArrayBuffer>;
        readonly executable: boolean;
        readonly lamports: ArtemisClientLamports;
        readonly programAddress: ArtemisClientAddress;
        readonly space: bigint;
    }
    | { readonly address: ArtemisClientAddress; readonly exists: false };

export interface ArtemisMinimumBalanceSource { getMinimumBalanceForRentExemption(space: bigint, config?: any): ArtemisClientSendable<bigint> }
export interface ArtemisMinimumBalanceOptions {
    /** How long a learned price is used before it is asked for again. Default 300000; 0 makes every call a request. */
    readonly maxAgeMs?: number;
    /** The clock, in milliseconds. Default `Date.now`. */
    readonly now?: () => number;
}
/** Kit's `ClientWithGetMinimumBalance`. */
export interface ArtemisClientWithGetMinimumBalance {
    /** The lamports an account of `space` bytes must hold to be exempt from rent; with `withoutHeader`, the price of the bytes alone. */
    readonly getMinimumBalance: (space: number, config?: { readonly withoutHeader?: boolean }) => Promise<ArtemisClientLamports>;
}
/**
 * `getMinimumBalance` over an RPC. Two answers for different sizes fix the price of a byte, and once they
 * agree with the rule (the price of a byte times the bytes and 128 more) later sizes are answered without a
 * request until `maxAgeMs` has passed. Answers that do not fit the rule are never extended: every size is
 * asked for, and after `maxAgeMs` two answers are compared again.
 */
export function createArtemisMinimumBalance(rpc: ArtemisMinimumBalanceSource, options?: ArtemisMinimumBalanceOptions): ArtemisClientWithGetMinimumBalance;
/** Kit's `ClientWithFetchAccounts`. */
export interface ArtemisClientWithFetchAccounts {
    readonly fetchAccounts: (addresses: string[], config?: ArtemisFetchAccountsConfig) => Promise<ArtemisClientAccount[]>;
}
/** `fetchAccounts` over an RPC: raw accounts in the order asked. More than 100 are read in several requests. */
export function createArtemisAccountFetching(rpc: ArtemisMultipleAccountsSource & Partial<ArtemisAccountInfoSource>): ArtemisClientWithFetchAccounts;
/** Both, to spread into a client. */
export function createArtemisRpcInterfaces(
    rpc: ArtemisMultipleAccountsSource & Partial<ArtemisAccountInfoSource> & ArtemisMinimumBalanceSource, options?: ArtemisMinimumBalanceOptions
): ArtemisClientWithGetMinimumBalance & ArtemisClientWithFetchAccounts;

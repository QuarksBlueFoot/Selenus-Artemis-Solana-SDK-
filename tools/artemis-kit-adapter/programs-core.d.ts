import type { ArtemisBinaryLayout, ArtemisLayoutOptions, ArtemisWireSchema, ArtemisWireValue } from "./binary.cjs";
import type {
    ArtemisAccount, ArtemisAccountInfoSource, ArtemisFetchAccountConfig, ArtemisFetchAccountsConfig, ArtemisFindAccountsOptions,
    ArtemisMaybeAccount, ArtemisMultipleAccountsSource, ArtemisProgramAccountsSource
} from "./accounts.cjs";

/**
 * An address in a result. The markers are the ones Kit's address type carries,
 * declared here without importing Kit, so an instruction passes to Kit's
 * functions without a cast. Inputs take any string.
 */
export type ArtemisAddressText = string & { readonly "__brand:@solana/kit": "Address"; readonly "__stringEncoding:@solana/kit": "base58" };

/** Where a missing account or argument gets its value. */
export type ArtemisProgramDefault =
    | { readonly value: unknown }
    | { readonly address: string }
    /** The program the instruction is built for. */
    | { readonly programId: true }
    /** The payer or identity given to defineArtemisProgram or to the call. */
    | { readonly payer: true }
    | { readonly identity: true }
    | { readonly account: string }
    | { readonly arg: string }
    /** The bump of an account that was given or derived as a program-derived address. */
    | { readonly bump: string }
    /** A function from the `resolvers` option. */
    | { readonly resolver: string }
    | { readonly pda: string | ArtemisPdaDefinition; readonly seeds?: { readonly [seed: string]: ArtemisProgramDefault }; readonly program?: ArtemisProgramDefault }
    | {
        readonly when: { readonly account: string; readonly is?: unknown } | { readonly arg: string; readonly is?: unknown } | { readonly resolver: string; readonly is?: unknown };
        readonly then?: ArtemisProgramDefault;
        readonly else?: ArtemisProgramDefault;
    };

export interface ArtemisInstructionAccountDefinition {
    readonly name: string;
    /** "either": signs when a signer is given. Default false. */
    readonly signer?: boolean | "either";
    readonly writable?: boolean;
    readonly optional?: boolean;
    readonly default?: ArtemisProgramDefault;
}
export interface ArtemisInstructionArgumentDefinition {
    readonly name: string;
    readonly type: ArtemisWireSchema;
    /** Always written as this value and never taken from the caller, as a discriminator is. */
    readonly value?: unknown;
    readonly default?: ArtemisProgramDefault;
}
export type ArtemisDiscriminatorDefinition =
    | { readonly field: string; readonly value?: unknown }
    | { readonly bytes: Uint8Array | readonly number[]; readonly offset?: number }
    | { readonly size: number };
export interface ArtemisInstructionDefinition {
    /** What stands in for an optional account that is not given: the program address, or nothing. */
    readonly optionalAccounts?: "programId" | "omitted";
    readonly accounts?: readonly ArtemisInstructionAccountDefinition[];
    /** The instruction data, field by field. */
    readonly args?: readonly ArtemisInstructionArgumentDefinition[];
    /** Inputs that are not written to the data but feed defaults. */
    readonly extraArgs?: readonly { readonly name: string; readonly default?: ArtemisProgramDefault }[];
    /** Accounts after the named ones, taken from a list the caller passes under `arg`. */
    readonly remainingAccounts?: readonly (({ readonly arg: string } | { readonly resolver: string }) & { readonly signer?: boolean | "either"; readonly writable?: boolean })[];
    /** Default: every argument with a fixed value and a fixed position. */
    readonly discriminators?: readonly ArtemisDiscriminatorDefinition[];
    readonly byteDeltas?: readonly {
        readonly value: number | { readonly arg: string } | { readonly account: string } | { readonly resolver: string };
        /** Add the 128-byte account header. Default true, false for a resolver. */
        readonly header?: boolean;
        readonly subtract?: boolean;
    }[];
}
export interface ArtemisAccountTypeDefinition {
    /** A padded account marker before a trailing list of u16 type, u16 length and payload records. */
    readonly extension?: { readonly offset: number; readonly bytes: Uint8Array; readonly reservedSize: number };
    readonly type: ArtemisWireSchema;
    readonly size?: number;
    readonly discriminators?: readonly ArtemisDiscriminatorDefinition[];
    /** Fields always written as given here when a record is encoded. */
    readonly fixed?: { readonly [field: string]: unknown };
    /** Fields written as given here when a record leaves them out. */
    readonly defaults?: { readonly [field: string]: unknown };
    readonly pda?: string;
}
export type ArtemisPdaSeedDefinition =
    | { readonly name: string; readonly type: ArtemisWireSchema }
    | { readonly type: ArtemisWireSchema; readonly value: unknown; readonly name?: undefined }
    | { readonly bytes: Uint8Array | readonly number[] }
    | { readonly programId: true };
export interface ArtemisPdaDefinition {
    /** The deriving program, when it is not the program being called. */
    readonly program?: string;
    readonly seeds?: readonly ArtemisPdaSeedDefinition[];
}
/** A program as data. */
export interface ArtemisProgramDefinition {
    readonly name?: string;
    readonly address: string;
    readonly optionalAccounts?: "programId" | "omitted";
    readonly instructions?: { readonly [name: string]: ArtemisInstructionDefinition };
    readonly accounts?: { readonly [name: string]: ArtemisAccountTypeDefinition };
    readonly pdas?: { readonly [name: string]: ArtemisPdaDefinition };
    readonly errors?: { readonly [name: string]: { readonly code: number; readonly message?: string } } | readonly { readonly name: string; readonly code: number; readonly message?: string }[];
    readonly unsupported?: readonly unknown[];
}

type Wide = "u64" | "i64" | "u128" | "i128" | "u256" | "i256";
type Named<K extends string, T, M extends "in" | "out"> =
    T extends { kind: "sizePrefix" | "hiddenPrefix"; item: infer I } ? Named<K, I, M> :
    T extends { kind: "struct" } ? { readonly __kind: K } & Shaped<T, M> :
    T extends { kind: "tuple" } ? { readonly __kind: K; readonly fields: Shaped<T, M> } : { readonly __kind: K; readonly value: Shaped<T, M> };
type Shaped<S, M extends "in" | "out"> =
    S extends "bool" ? boolean :
    S extends "address" ? string :
    S extends Wide ? (M extends "in" ? bigint | number : bigint) :
    S extends string ? number :
    S extends { kind: "bytes" } ? Uint8Array :
    S extends { kind: "utf8" } ? string :
    S extends { kind: "sizePrefix" | "hiddenPrefix"; item: infer I } ? Shaped<I, M> :
    S extends { kind: "option"; item: infer I } ? Shaped<I, M> | null | (M extends "in" ? undefined : never) :
    S extends { kind: "array" | "sentinelArray"; item: infer I } ? readonly Shaped<I, M>[] :
    S extends { kind: "tuple"; items: infer I extends readonly unknown[] } ? { readonly [K in keyof I]: Shaped<I[K], M> } :
    S extends { kind: "enum"; variants: infer V extends readonly string[] } ? V[number] | (M extends "in" ? number : never) :
    S extends { kind: "union"; variants: infer V extends readonly (readonly [number, unknown])[]; names: infer N extends readonly string[] } ?
        { [K in keyof N & `${number}`]: K extends keyof V ? (V[K] extends readonly [number, infer T] ? Named<Capitalize<N[K] & string>, T, M> : never) : never }[keyof N & `${number}`] :
    S extends { kind: "union"; variants: infer V extends readonly (readonly [number, unknown])[] } ?
        { [P in V[number] as P[0]]: { readonly tag: P[0]; readonly value: Shaped<P[1], M> } }[V[number][0]] :
    S extends { kind: "map"; key: infer K; value: infer V } ? ReadonlyMap<Shaped<K, M>, Shaped<V, M>> :
    S extends { kind: "set"; item: infer I } ? ReadonlySet<Shaped<I, M>> :
    S extends { kind: "struct"; fields: infer F extends readonly (readonly [string, unknown])[] } ?
        { readonly [P in F[number] as P[1] extends { kind: "constant" | "padding" } ? never : P[0]]: Shaped<P[1], M> } : unknown;
/** What a client returns for a schema: a named union reads as { __kind: "Name", ... }. */
export type ArtemisProgramValue<S> = Shaped<S, "out">;
/** What a client accepts for a schema: also a safe integer for a 64-bit field, a missing option, an enum by position. */
export type ArtemisProgramInput<S> = Shaped<S, "in">;

/** An account in an instruction, with the signer that was passed for it. Roles are Kit's: 0 readonly, 1 writable, 2 and 3 the same and signing. */
export interface ArtemisProgramAccountMeta { readonly address: ArtemisAddressText; readonly role: 0 | 1 | 2 | 3; readonly signer?: unknown }
/** An instruction as Kit's generated clients build it. `accounts` is absent when the instruction names none. */
export interface ArtemisProgramInstruction {
    readonly programAddress: ArtemisAddressText;
    readonly accounts?: readonly ArtemisProgramAccountMeta[];
    readonly data: Uint8Array<ArrayBuffer>;
    /** Bytes the instruction allocates, when the definition says how many. */
    readonly byteDelta?: number;
}
/** A signer, or an account meta that carries its own role. */
export type ArtemisProgramSignerInput = { readonly address: string };
/** An address, a signer, an account meta, or a derived address with its bump. */
export type ArtemisProgramAccountInput = string | ArtemisProgramSignerInput | readonly [address: string, bump: number];
export interface ArtemisInstructionConfig {
    readonly programAddress?: string | { readonly address: string };
    readonly payer?: ArtemisProgramAccountInput;
    readonly identity?: ArtemisProgramAccountInput;
}

type Items<I, K extends string> = I extends { readonly [P in K]: infer A extends readonly unknown[] } ? A[number] : never;
type Given<A> = A extends { optional: true } | { default: object } ? true : false;
type Skippable<G> = G extends { default: object } | { type: { kind: "option" } } ? true : false;
type AccountValue<A> = A extends { signer: true } ? ArtemisProgramSignerInput : ArtemisProgramAccountInput;
type Flat<T> = { [K in keyof T]: T[K] } & {};
type Loose = { readonly [name: string]: unknown };
/** What an instruction takes: its accounts and arguments by name. Unchecked when the definition is only known at run time. */
export type ArtemisInstructionInput<I> = ArtemisInstructionDefinition extends I ? Loose : Flat<
    { readonly [A in Items<I, "accounts"> as Given<A> extends true ? never : A extends { name: infer N extends string } ? N : never]: AccountValue<A> } &
    { readonly [A in Items<I, "accounts"> as Given<A> extends true ? (A extends { name: infer N extends string } ? N : never) : never]?: AccountValue<A> | null } &
    { readonly [G in Items<I, "args"> as G extends { value: unknown } ? never : Skippable<G> extends true ? never : G extends { name: infer N extends string } ? N : never]: G extends { type: infer T } ? Shaped<T, "in"> : never } &
    { readonly [G in Items<I, "args"> as G extends { value: unknown } ? never : Skippable<G> extends true ? (G extends { name: infer N extends string } ? N : never) : never]?: G extends { type: infer T } ? Shaped<T, "in"> : never } &
    { readonly [G in Items<I, "extraArgs"> as G extends { name: infer N extends string } ? N : never]?: unknown } &
    { readonly [R in Items<I, "remainingAccounts"> as R extends { arg: infer N extends string } ? N : never]?: readonly (R extends { signer: true } ? ArtemisProgramSignerInput : ArtemisProgramAccountInput)[] }
>;
/** An instruction read back: its accounts by name and its decoded arguments. */
export interface ArtemisParsedInstruction<N extends string, I> {
    readonly name: N;
    readonly programAddress: ArtemisAddressText;
    readonly accounts: ArtemisInstructionDefinition extends I ? { readonly [name: string]: ArtemisProgramAccountMeta | undefined }
        : { readonly [A in Items<I, "accounts"> as A extends { name: infer K extends string } ? K : never]: ArtemisProgramAccountMeta | (A extends { optional: true } ? undefined : never) };
    readonly data: ArtemisInstructionDefinition extends I ? Loose
        : { readonly [G in Items<I, "args"> as G extends { name: infer K extends string } ? K : never]: G extends { type: infer T } ? Shaped<T, "out"> : never };
    /** Accounts after the named ones. */
    readonly remainingAccounts: readonly ArtemisProgramAccountMeta[];
}
type Instructionlike = { readonly programAddress?: string; readonly accounts?: readonly { readonly address: string; readonly role: number }[]; readonly data?: Uint8Array };
type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T];
export interface ArtemisInstruction<N extends string, I> {
    (...input: RequiredKeys<ArtemisInstructionInput<I>> extends never
        ? [input?: ArtemisInstructionInput<I> | null, config?: ArtemisInstructionConfig]
        : [input: ArtemisInstructionInput<I>, config?: ArtemisInstructionConfig]): ArtemisProgramInstruction;
    /** Refuses data that is not this instruction's. Bytes after the last argument are ignored. */
    parse(instruction: Instructionlike): ArtemisParsedInstruction<N, I>;
    matches(source: Uint8Array | { readonly data?: Uint8Array }): boolean;
    readonly dataLayout: ArtemisBinaryLayout<unknown>;
    readonly accountNames: readonly string[];
}

type ExtensionMethods<E extends { readonly __kind: string }, S> = {
    /** Account space for rent and allocation. Omit extensions for a base account, pass [] to include the marker. */
    sizeForExtensions(extensions?: Shaped<S, "in"> extends { extensions: infer I } ? I : never): number;
    /** Read the first matching extension. Skips other payloads by length, without validating their contents or later entries. */
    readExtension<K extends E["__kind"]>(source: Uint8Array | { readonly data: Uint8Array }, kind: K): Extract<E, { readonly __kind: K }> | undefined;
};
type ProgramAccount<N extends string, A> = A extends { type: infer S } ? ArtemisProgramAccountType<N, S> &
    (A extends { extension: unknown } ? Shaped<S, "out"> extends { extensions: readonly (infer E extends { __kind: string })[] | null }
        ? ExtensionMethods<E, S> : {} : {}) : ArtemisProgramAccountType<N, unknown>;

export interface ArtemisProgramAccountType<N extends string, S> {
    readonly name: N;
    readonly layout: ArtemisBinaryLayout<S extends ArtemisWireSchema ? ArtemisWireValue<S> : unknown>;
    readonly size: number | undefined;
    matches(source: Uint8Array | { readonly data?: Uint8Array }): boolean;
    /** The account data for a record. Fields the definition gives a value are filled in. */
    encode(value: { readonly [K in keyof Shaped<S, "in">]?: Shaped<S, "in">[K] }): Uint8Array<ArrayBuffer>;
    /** Trailing bytes are ignored unless the account has a trailing field such as an extension list. */
    decode(data: Uint8Array): Shaped<S, "out">;
    decode<TAddress extends string>(account: ArtemisMaybeAccount<Uint8Array, TAddress>): ArtemisMaybeAccount<Shaped<S, "out">, TAddress>;
    /** Fails when there is no account at the address. */
    fetch<TAddress extends string>(rpc: ArtemisAccountInfoSource, address: TAddress, config?: ArtemisFetchAccountConfig): Promise<ArtemisAccount<Shaped<S, "out">, TAddress>>;
    fetchMaybe<TAddress extends string>(rpc: ArtemisAccountInfoSource, address: TAddress, config?: ArtemisFetchAccountConfig): Promise<ArtemisMaybeAccount<Shaped<S, "out">, TAddress>>;
    fetchAll<TAddress extends string>(rpc: ArtemisMultipleAccountsSource, addresses: readonly TAddress[], config?: ArtemisFetchAccountsConfig): Promise<readonly ArtemisAccount<Shaped<S, "out">, TAddress>[]>;
    fetchAllMaybe<TAddress extends string>(rpc: ArtemisMultipleAccountsSource, addresses: readonly TAddress[], config?: ArtemisFetchAccountsConfig): Promise<readonly ArtemisMaybeAccount<Shaped<S, "out">, TAddress>[]>;
    /** This program's accounts of this type, selected on the node by size, discriminator and the fields of `where`. */
    find(rpc: ArtemisProgramAccountsSource, options?: ArtemisFindAccountsOptions<Shaped<S, "out">> & { readonly fields?: undefined; readonly programAddress?: string }): Promise<readonly ArtemisAccount<Shaped<S, "out">>[]>;
    find<const K extends keyof Shaped<S, "out"> & string>(rpc: ArtemisProgramAccountsSource, options: ArtemisFindAccountsOptions<Shaped<S, "out">, K> & { readonly fields: readonly K[]; readonly programAddress?: string }): Promise<readonly ArtemisAccount<{ readonly [P in K]: Shaped<S, "out">[P] }>[]>;
}

export interface ArtemisProgramErrorInfo<N extends string = string> { readonly code: number; readonly name: N; readonly message: string }
type Group<D, K extends string> = D extends { readonly [P in K]?: infer G } ? (NonNullable<G> extends object ? NonNullable<G> : {}) : {};
type ErrorNames<D> = D extends { errors: readonly { name: infer N extends string }[] } ? N : keyof Group<D, "errors"> & string;
type SeedInput<P> = ArtemisPdaDefinition extends P ? Loose : Flat<{ readonly [S in Items<P, "seeds"> as S extends { name: infer N extends string } ? N : never]: S extends { type: "address" } ? ArtemisProgramAccountInput : S extends { type: infer T } ? Shaped<T, "in"> : never }>;

/** A program client. Typed from the definition when it is written `as const` or passed inline; otherwise by name at run time. */
export interface ArtemisProgram<D extends ArtemisProgramDefinition = ArtemisProgramDefinition> {
    readonly name: string;
    readonly address: ArtemisAddressText;
    readonly instructions: { readonly [N in keyof Group<D, "instructions"> & string]: ArtemisInstruction<N, Group<D, "instructions">[N]> };
    readonly accounts: { readonly [N in keyof Group<D, "accounts"> & string]: ProgramAccount<N, Group<D, "accounts">[N]> };
    /** Program-derived addresses, found synchronously. */
    readonly pdas: { readonly [N in keyof Group<D, "pdas"> & string]: (seeds: SeedInput<Group<D, "pdas">[N]>, config?: { readonly programAddress?: string | { readonly address: string } }) => readonly [address: ArtemisAddressText, bump: number] };
    readonly errors: { readonly [N in ErrorNames<D>]: ArtemisProgramErrorInfo<N> };
    /** The name of the instruction this data belongs to, or undefined. One lookup on the discriminator. */
    identifyInstruction(source: Uint8Array | { readonly data?: Uint8Array }): (keyof Group<D, "instructions"> & string) | undefined;
    /** The instruction's name, accounts by name and decoded arguments. Fails when the data matches none. */
    parseInstruction(instruction: Instructionlike): { [N in keyof Group<D, "instructions"> & string]: ArtemisParsedInstruction<N, Group<D, "instructions">[N]> }[keyof Group<D, "instructions"> & string];
    identifyAccount(source: Uint8Array | { readonly data?: Uint8Array }): (keyof Group<D, "accounts"> & string) | undefined;
    getError(code: number | bigint): ArtemisProgramErrorInfo<ErrorNames<D>> | undefined;
    /**
     * The program error behind a failed transaction: the `err` a node reports,
     * a simulation result or status holding one, or an error thrown by the
     * Artemis RPC or by Kit. With the transaction message, the failed
     * instruction must be one of this program's.
     */
    findError(source: unknown, message?: { readonly instructions: readonly { readonly programAddress: string }[] } | null): (ArtemisProgramErrorInfo<ErrorNames<D>> & { readonly instructionIndex: number }) | undefined;
}

/** What a resolver is given: the program address and the other inputs, resolved on demand. */
export interface ArtemisResolverScope {
    readonly programAddress: string;
    account(name: string): unknown;
    argument(name: string): unknown;
}
export interface ArtemisProgramOptions {
    readonly payer?: ArtemisProgramAccountInput;
    readonly identity?: ArtemisProgramAccountInput;
    readonly resolvers?: { readonly [name: string]: (scope: ArtemisResolverScope) => unknown };
    readonly layoutOptions?: ArtemisLayoutOptions;
}

export class ArtemisProgramError extends Error {
    /** missing-account, missing-argument, must-sign, missing-seed, missing-resolver, not-derived, cycle, not-this-instruction, insufficient-accounts, unknown-instruction, account-not-found. */
    readonly reason: string;
}

/** A program client from a definition. Layouts are compiled here, once; nothing is generated. */
export function defineArtemisProgram<const D extends ArtemisProgramDefinition>(definition: D, options?: ArtemisProgramOptions): ArtemisProgram<D>;
// The helper types above are not part of the surface.
export {};

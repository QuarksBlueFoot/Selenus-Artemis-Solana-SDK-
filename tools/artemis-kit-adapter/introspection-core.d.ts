/** Address text carrying Kit's brand, so what is read here is usable where Kit asks for an `Address`. */
type AddressText = string & { readonly "__brand:@solana/kit": "Address"; readonly "__stringEncoding:@solana/kit": "base58" };
/** Kit's account roles: 0 readonly, 1 writable, 2 readonly signer, 3 writable signer. */
export interface ArtemisResolvedAccount { readonly address: AddressText; readonly role: 0 | 1 | 2 | 3 }
/** Kit's `InstructionTrace`: where an instruction sits among those a transaction ran. */
export type ArtemisInstructionTrace =
    | { readonly index: number; readonly kind: "outer" }
    | { readonly innerIndex: number; readonly kind: "inner"; readonly outerIndex: number; readonly stackHeight?: number };
/** Kit's `TracedInstruction`. `accounts` and `data` are absent when empty. */
export interface ArtemisTracedInstruction {
    readonly programAddress: AddressText;
    readonly accounts?: readonly ArtemisResolvedAccount[];
    readonly data?: Uint8Array;
    readonly trace: ArtemisInstructionTrace;
}
export interface ArtemisLoadedAddresses { readonly writable: readonly string[]; readonly readonly: readonly string[] }
/** The part of a transaction's meta that is read. The whole `meta` of a `getTransaction` response is one. */
export interface ArtemisIntrospectionMeta {
    readonly loadedAddresses?: ArtemisLoadedAddresses | null;
    readonly innerInstructions?: readonly {
        readonly index: number;
        readonly instructions: readonly unknown[];
    }[] | null;
}
/** Bytes that are only read, which is how Kit types its own. A `Uint8Array` is one. */
export interface ArtemisIntrospectionBytes { readonly length: number; readonly [index: number]: number }

export interface ArtemisTransactionReadOptions {
    /** Used in place of the response's own meta. */
    readonly meta?: ArtemisIntrospectionMeta | null;
    /** Used in place of the meta's loaded addresses. */
    readonly loadedAddresses?: ArtemisLoadedAddresses | null;
    /** Contents of the lookup tables a version 0 message names, used when no loaded addresses are given. */
    readonly addressesByLookupTableAddress?: Readonly<Record<string, readonly string[]>>;
    /** Size limits for the wire form, as `inspectArtemisLegacyTransaction` and `inspectArtemisV1Transaction` take them. */
    readonly limits?: { readonly maxTransactionSize: number; readonly maxAccounts: number; readonly maxSignatures: number; readonly maxInstructions: number };
}
/** A `getTransaction` response in the base64, base58 or json encoding. */
export interface ArtemisTransactionResponse {
    readonly transaction: readonly [string, string] | { readonly message: object; readonly signatures?: readonly string[] };
    readonly meta?: unknown;
    readonly version?: "legacy" | 0 | 1 | number | string;
}
export interface ArtemisTransactionReading {
    readonly version: "legacy" | 0 | 1;
    readonly feePayer: AddressText;
    /** The recent blockhash, or the nonce value of a durable nonce transaction. */
    readonly lifetimeToken: string;
    /** Every account by its index in the transaction: static accounts, then loaded writable, then loaded readonly. */
    readonly accounts: readonly ArtemisResolvedAccount[];
    /** How many of `accounts` the message carries itself. */
    readonly staticAccounts: number;
    readonly addressTableLookups: readonly { readonly lookupTableAddress: string; readonly writableIndexes: readonly number[]; readonly readonlyIndexes: readonly number[] }[];
    /** Outer instructions in order, each followed by the instructions it invoked: Kit's `walkInstructions`. */
    readonly instructions: readonly ArtemisTracedInstruction[];
    /** Base58, in signer order; null where a slot is still empty. Absent when the source carries none. */
    readonly signatures?: readonly (string | null)[];
    /** Version 1 resource fields, as the message states them. */
    readonly config?: { readonly computeUnitLimit?: number; readonly loadedAccountsDataSizeLimit?: number; readonly heapSize?: number; readonly priorityFeeLamports?: bigint };
}

export type ArtemisIntrospectionErrorReason = "json-parsed" | "unrecognized" | "malformed" | "unsupported-version" | "lookups-unresolved" | "index-out-of-range";
export class ArtemisIntrospectionError extends Error {
    readonly reason: ArtemisIntrospectionErrorReason;
    /** The account or instruction index that is out of range, or the table index that is. */
    readonly index?: number;
    readonly lookupTableAddress?: string;
    /** How many accounts the message loads through lookup tables. */
    readonly expected?: { readonly writable: number; readonly readonly: number };
    readonly version?: unknown;
    readonly stackHeight?: number;
}

/**
 * Read a transaction a node returned, or its wire bytes, in one pass: accounts with their roles and every
 * instruction it ran. A version 0 message's loaded accounts must be exactly the ones it asks for, from the
 * response's meta, from `loadedAddresses` or from the tables' contents. The jsonParsed encoding is refused.
 */
export function readArtemisTransaction(source: ArtemisIntrospectionBytes | ArtemisTransactionResponse, options?: ArtemisTransactionReadOptions): ArtemisTransactionReading;

/** Kit's `walkInstructions`, taking Kit's compiled message. Lookup table contents may stand in for loaded addresses. */
export function walkArtemisInstructions(args: {
    readonly compiledMessage: object;
    readonly loadedAddresses?: ArtemisLoadedAddresses | null;
    readonly meta?: ArtemisIntrospectionMeta | null;
    readonly addressesByLookupTableAddress?: Readonly<Record<string, readonly string[]>>;
}): readonly ArtemisTracedInstruction[];

export interface ArtemisInstructionCall<T = ArtemisTracedInstruction> {
    readonly instruction: T;
    /** 1 for an instruction of the message, 2 for one it invoked, and so on. */
    readonly depth: number;
    readonly calls: readonly ArtemisInstructionCall<T>[];
}
/**
 * The call tree of walked instructions, from the stack heights a node records. Where a node recorded none,
 * every invoked instruction is listed under its outer one. Takes Kit's `walkInstructions` output as well.
 */
export function nestArtemisInstructions<T extends { readonly trace: ArtemisInstructionTrace }>(instructions: readonly T[]): readonly ArtemisInstructionCall<T>[];

export interface ArtemisInstructionParser<P = unknown> {
    readonly name: string;
    readonly address: string;
    parseInstruction(instruction: { readonly programAddress?: string; readonly accounts?: readonly { readonly address: string; readonly role: number }[]; readonly data?: Uint8Array }): P;
}
export interface ArtemisNamedInstruction<T, P> {
    readonly instruction: T;
    /** The name of the client the instruction's program address belongs to. */
    readonly program?: string;
    /** What that client read: the instruction's name, accounts by name and decoded arguments. */
    readonly parsed?: P;
    /** Why the client could not read it. */
    readonly problem?: unknown;
}
/** Name instructions with program clients from `/programs`, `/codama` or `/solana-programs`. One unreadable instruction does not stop the rest. */
export function parseArtemisInstructions<T extends { readonly programAddress: string }, const C extends readonly ArtemisInstructionParser[]>(
    instructions: readonly T[], programs: C
): readonly ArtemisNamedInstruction<T, C[number] extends ArtemisInstructionParser<infer P> ? P : unknown>[];

import type { ArtemisGrindOptions, ArtemisGrindManyOptions, ArtemisKeyGenerationOptions, ArtemisKeyPair, ArtemisKeyPairOptions } from "./keys.cjs";
import type { ArtemisKitBytes, ArtemisKitTransaction, ArtemisKitTransactionMessage } from "./transaction.cjs";

/** A compiled transaction as these functions read it. Kit's Transaction fits without a cast. */
export interface ArtemisCompiledTransaction {
    readonly messageBytes: ArtemisKitBytes;
    readonly signatures: Readonly<Record<string, ArtemisKitBytes | null>>;
}

/** Anything that names an address and signs bytes at once: an Artemis key pair, or a holder of your own. */
export interface ArtemisSigningKey {
    readonly address: string;
    sign(message: Uint8Array): Uint8Array;
}
/** One signature per address that signed. Name Kit's SignatureBytes as TSignature to carry its brand. */
export type ArtemisSignatureMap<TSignature extends Uint8Array = Uint8Array> = Readonly<Record<string, TSignature>>;
export interface ArtemisSignerConfig {
    readonly abortSignal?: AbortSignal;
}
/** Kit's MessagePartialSigner and TransactionPartialSigner, backed by a key held in this process. */
export interface ArtemisKeyPairSigner<TAddress extends string = string, TSignature extends Uint8Array = Uint8Array> {
    readonly address: TAddress;
    readonly keyPair: ArtemisSigningKey;
    signMessages(messages: readonly { readonly content: ArtemisKitBytes }[], config?: ArtemisSignerConfig): Promise<readonly ArtemisSignatureMap<TSignature>[]>;
    signTransactions(transactions: readonly ArtemisCompiledTransaction[], config?: ArtemisSignerConfig): Promise<readonly ArtemisSignatureMap<TSignature>[]>;
}
/** Kit's transaction signer shapes, structurally. */
export type ArtemisTransactionSigner =
    | { readonly address: string; signTransactions(transactions: readonly any[], config?: any): Promise<readonly ArtemisSignatureMap[]> }
    | { readonly address: string; modifyAndSignTransactions(transactions: readonly any[], config?: any): Promise<readonly any[]> }
    | { readonly address: string; signAndSendTransactions(transactions: readonly any[], config?: any): Promise<readonly Uint8Array[]> };
/** A transaction message whose fee payer and accounts may carry signers. */
export interface ArtemisSignableTransactionMessage extends Omit<ArtemisKitTransactionMessage, "feePayer" | "instructions"> {
    readonly feePayer: { readonly address: string };
    readonly instructions: readonly {
        readonly programAddress: string;
        readonly accounts?: readonly { readonly address: string; readonly role: number; readonly signer?: ArtemisTransactionSigner }[];
        readonly data?: { readonly length: number; readonly [index: number]: number };
    }[];
}
export interface ArtemisTransactionVerification {
    /** True only when every signer slot holds a signature that verifies. */
    readonly valid: boolean;
    /** Signers in message order, read from the message bytes. */
    readonly signers: readonly { readonly address: string; readonly status: "valid" | "invalid" | "missing" }[];
}

/** A signer from a 32-byte seed, a 64-byte secret key, or an existing key pair. */
export function createArtemisKeyPairSigner<TAddress extends string = string, TSignature extends Uint8Array = Uint8Array>(
    source: Uint8Array | ArtemisKeyPair | ArtemisSigningKey,
    options?: ArtemisKeyPairOptions
): ArtemisKeyPairSigner<TAddress, TSignature>;
/** A signer over a freshly generated key. */
export function generateArtemisKeyPairSigner<TAddress extends string = string, TSignature extends Uint8Array = Uint8Array>(
    options?: ArtemisKeyGenerationOptions
): ArtemisKeyPairSigner<TAddress, TSignature>;
/** A signer that claims an address and signs nothing. */
export function createArtemisNoopSigner<TAddress extends string = string, TSignature extends Uint8Array = Uint8Array>(
    address: TAddress
): Omit<ArtemisKeyPairSigner<TAddress, TSignature>, "keyPair">;
/**
 * Sign a compiled transaction with each key, synchronously. A key that is not
 * one of the transaction's signers is refused before anything is signed.
 */
export function partiallySignArtemisKitTransaction<T extends ArtemisCompiledTransaction>(
    keyPairs: Iterable<ArtemisSigningKey | Uint8Array>,
    transaction: T
): T;
/** As partiallySignArtemisKitTransaction, and an error when a signature is still missing. */
export function signArtemisKitTransaction<T extends ArtemisCompiledTransaction>(
    keyPairs: Iterable<ArtemisSigningKey | Uint8Array>,
    transaction: T
): T;
/** True when every signer slot holds a signature. Nothing is verified. */
export function isArtemisKitTransactionFullySigned(transaction: ArtemisCompiledTransaction): boolean;
/** The transaction's identifier: its first signature as Base58 text. */
export function getArtemisKitTransactionSignature<TSignature extends string = string>(transaction: ArtemisCompiledTransaction): TSignature;
/** Check every signature against the message by the validator's rule. */
export function verifyArtemisKitTransaction(transaction: ArtemisCompiledTransaction): ArtemisTransactionVerification;
/** Compile a message and sign it with the signers it carries. Slots without a signer stay empty. */
export function partiallySignArtemisKitTransactionMessage<T = ArtemisKitTransaction>(message: ArtemisSignableTransactionMessage, config?: ArtemisSignerConfig): Promise<T>;
/** As partiallySignArtemisKitTransactionMessage, and an error when a signature is still missing. */
export function signArtemisKitTransactionMessage<T = ArtemisKitTransaction>(message: ArtemisSignableTransactionMessage, config?: ArtemisSignerConfig): Promise<T>;
/** Sign with the other signers, then hand the transaction to the message's sending signer. */
export function signAndSendArtemisKitTransactionMessage(message: ArtemisSignableTransactionMessage, config?: ArtemisSignerConfig): Promise<Uint8Array>;

export function grindArtemisKeyPairSigner(options: ArtemisGrindOptions): Promise<ArtemisKeyPairSigner & { readonly keyPair: ArtemisKeyPair }>;
export function grindArtemisKeyPairSigners(options: ArtemisGrindManyOptions): Promise<(ArtemisKeyPairSigner & { readonly keyPair: ArtemisKeyPair })[]>;

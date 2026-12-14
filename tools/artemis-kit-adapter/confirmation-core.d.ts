import type { ArtemisKitBytes, ArtemisKitTransactionMessage } from "./transaction.cjs";

export type ArtemisConfirmationCommitment = "processed" | "confirmed" | "finalized";

/** A request that is sent when asked, as the Artemis RPC and Kit's both return. */
export interface ArtemisConfirmationRequest<T> {
    send(options?: { readonly abortSignal?: AbortSignal }): Promise<T>;
}
/**
 * The part of an RPC object a tracker calls. `createArtemisRpc` returns one,
 * and so does Kit's `createSolanaRpc`: both are taken without a cast.
 */
export interface ArtemisConfirmationRpc {
    getSignatureStatuses(signatures: readonly any[], config?: any): ArtemisConfirmationRequest<{
        readonly context: { readonly slot: bigint };
        readonly value: readonly ({
            readonly slot: bigint;
            readonly confirmations: bigint | null;
            readonly err: unknown;
            readonly confirmationStatus?: ArtemisConfirmationCommitment | null;
        } | null)[];
    }>;
    getEpochInfo(config?: any): ArtemisConfirmationRequest<{ readonly absoluteSlot: bigint; readonly blockHeight: bigint }>;
    sendTransaction(transaction: any, config?: any): ArtemisConfirmationRequest<string>;
    /** Read only for a transaction with a durable nonce. */
    getMultipleAccounts(addresses: readonly any[], config?: any): ArtemisConfirmationRequest<{
        readonly context: { readonly slot: bigint };
        readonly value: readonly ({ readonly data: unknown } | null)[];
    }>;
    /** Called only by `airdrop`. A mainnet RPC has none. */
    requestAirdrop?(recipientAddress: any, lamports: any, config?: any): ArtemisConfirmationRequest<string>;
}
/** An Artemis subscription session or pool, or Kit's `rpcSubscriptions`. */
export type ArtemisConfirmationSubscriptions =
    | { subscribe(method: "signatureSubscribe", params?: readonly unknown[], options?: { readonly signal?: AbortSignal }): AsyncIterable<unknown> }
    | { signatureNotifications(signature: any, config?: any): { subscribe(options: { readonly abortSignal: AbortSignal }): Promise<AsyncIterable<unknown>> } };
/** Time as the tracker reads it. Replace it to drive a tracker in a test. */
export interface ArtemisConfirmationClock {
    now(): number;
    setTimeout(run: () => void, ms: number): unknown;
    clearTimeout(id: any): void;
}
export interface ArtemisConfirmationTrackerOptions {
    /** The commitment to wait for where a call names none. Defaults to `confirmed`. */
    readonly commitment?: ArtemisConfirmationCommitment;
    /** Shortens the wait. Without one, and when one fails, polling does all the work. */
    readonly subscriptions?: ArtemisConfirmationSubscriptions | null;
    /** Between status requests while the newest transaction is under four seconds old. Defaults to 400. */
    readonly pollIntervalMs?: number;
    /** Between status requests once every transaction is twelve seconds old, and with a subscription. Defaults to 2000. */
    readonly maxPollIntervalMs?: number;
    /** Between copies of a transaction the node does not know yet. Zero sends it once. Defaults to 2000. */
    readonly resendIntervalMs?: number;
    /** How long a transaction is given to land before its lifetime is first read. Defaults to 2000. */
    readonly lifetimeCheckDelayMs?: number;
    /**
     * How long the node may give no answer before a wait ends as `unreachable`.
     * Requests are retried with a growing pause until then. Defaults to 60000;
     * `Infinity` waits for the node however long it takes.
     */
    readonly unreachableAfterMs?: number;
    /** Ask the node to look beyond its recent status cache. For signatures that may be old. */
    readonly searchTransactionHistory?: boolean;
    readonly clock?: ArtemisConfirmationClock;
}

/** A compiled transaction that carries its fee payer's signature. Kit's Transaction fits. */
export interface ArtemisConfirmableTransaction {
    readonly messageBytes: ArtemisKitBytes;
    readonly signatures: Readonly<Record<string, ArtemisKitBytes | null>>;
    readonly lifetimeConstraint?:
        | { readonly blockhash?: string; readonly lastValidBlockHeight: bigint }
        | { readonly nonce: string; readonly nonceAccountAddress: string };
}
export interface ArtemisConfirmationConfig {
    readonly commitment?: ArtemisConfirmationCommitment;
    readonly abortSignal?: AbortSignal;
    /** The last block height the transaction can land at. Read from a transaction that carries it. */
    readonly lastValidBlockHeight?: bigint | null;
    /** The nonce the transaction consumes. Read from a transaction that carries it. */
    readonly nonce?: { readonly nonce: string; readonly nonceAccountAddress: string } | null;
    /**
     * End the wait after this long. Without a lifetime it defaults to Kit's
     * limit: 30 seconds for `processed` and 60 otherwise.
     */
    readonly timeoutMs?: number;
}
export interface ArtemisSendConfig {
    readonly commitment?: ArtemisConfirmationCommitment;
    readonly abortSignal?: AbortSignal;
    readonly skipPreflight?: boolean;
    /** Defaults to the confirmation commitment, and to the node's own default for `finalized`. */
    readonly preflightCommitment?: ArtemisConfirmationCommitment;
    readonly maxRetries?: bigint;
    readonly minContextSlot?: bigint;
}
export interface ArtemisSendAndConfirmConfig extends ArtemisSendConfig, Omit<ArtemisConfirmationConfig, "commitment" | "abortSignal"> {}

/** At the commitment asked for, without an error. */
export type ArtemisConfirmedTransaction<TSignature extends string = string> = {
    readonly signature: TSignature;
    readonly status: "confirmed";
    /**
     * A slot at which the node shows the transaction at this commitment: the
     * slot it was processed in when a status request said so, and the slot a
     * notification was issued for when a subscription did.
     */
    readonly slot: bigint;
    readonly confirmationStatus: ArtemisConfirmationCommitment;
};
export type ArtemisConfirmationOutcome<TSignature extends string = string> =
    | ArtemisConfirmedTransaction<TSignature>
    /** At the commitment asked for, with the error the node reports. */
    | { readonly signature: TSignature; readonly status: "failed"; readonly slot: bigint;
        readonly confirmationStatus: ArtemisConfirmationCommitment; readonly err: unknown }
    /** A node past the last valid block height does not know the signature: it cannot land. */
    | { readonly signature: TSignature; readonly status: "expired"; readonly lastValidBlockHeight: bigint; readonly blockHeight: bigint }
    /** The nonce account holds another nonce, or none, and the node does not know the signature. */
    | { readonly signature: TSignature; readonly status: "nonce-invalid"; readonly nonceAccountAddress: string;
        readonly expectedNonce: string; readonly actualNonce: string | null }
    /** The time limit passed. The transaction may still land. */
    | { readonly signature: TSignature; readonly status: "timeout"; readonly timeoutMs: number }
    /** The node gave no answer for `unreachableAfterMs`. The transaction may still land: ask again later. */
    | { readonly signature: TSignature; readonly status: "unreachable"; readonly cause: unknown };

export type ArtemisConfirmationFailureReason =
    "failed" | "expired" | "nonce-invalid" | "timeout" | "unreachable" | "closed" | "invalid";
/**
 * Why a transaction was not confirmed. It carries what the matching outcome
 * carries, so `err` is the node's error for the reason `failed`, and a
 * program client's `findError` reads it.
 */
export class ArtemisConfirmationError extends Error {
    readonly reason: ArtemisConfirmationFailureReason;
    readonly signature?: string;
    readonly slot?: bigint;
    readonly confirmationStatus?: ArtemisConfirmationCommitment;
    readonly err?: unknown;
    readonly lastValidBlockHeight?: bigint;
    readonly blockHeight?: bigint;
    readonly nonceAccountAddress?: string;
    readonly expectedNonce?: string;
    readonly actualNonce?: string | null;
    readonly timeoutMs?: number;
    readonly cause?: unknown;
    constructor(reason: ArtemisConfirmationFailureReason, message: string, detail?: object);
}

export interface ArtemisConfirmationStats {
    readonly pending: number;
    readonly statusRequests: number;
    readonly heightRequests: number;
    readonly accountRequests: number;
    /** First sends. Copies sent afterwards are counted as `resends`. */
    readonly sendRequests: number;
    readonly resends: number;
    /** First sends that got no answer from the node and were tracked all the same. */
    readonly unansweredSends: number;
    readonly notifications: number;
    readonly pollFailures: number;
}
export interface ArtemisConfirmationTracker {
    /** How a transaction ended, as a value. Rejects only for an abort, a closed tracker or an invalid argument. */
    watch<TSignature extends string = string>(
        target: TSignature | ArtemisConfirmableTransaction, config?: ArtemisConfirmationConfig
    ): Promise<ArtemisConfirmationOutcome<TSignature>>;
    /** Resolve once the transaction is confirmed, and throw an ArtemisConfirmationError for any other ending. */
    confirm<TSignature extends string = string>(
        target: TSignature | ArtemisConfirmableTransaction, config?: ArtemisConfirmationConfig
    ): Promise<ArtemisConfirmedTransaction<TSignature>>;
    /** Send a signed transaction and return its signature without waiting for it. */
    send<TSignature extends string = string>(transaction: ArtemisConfirmableTransaction, config?: ArtemisSendConfig): Promise<TSignature>;
    /**
     * Send a signed transaction, keep resending it while it can land, and
     * resolve once it is confirmed. Kit's `sendAndConfirmTransaction` in its
     * calling shape, and its durable nonce twin: the lifetime decides.
     */
    sendAndConfirm<TSignature extends string = string>(
        transaction: ArtemisConfirmableTransaction, config?: ArtemisSendAndConfirmConfig
    ): Promise<ArtemisConfirmedTransaction<TSignature>>;
    /** As sendAndConfirm, with the ending as a value. */
    sendAndWatch<TSignature extends string = string>(
        transaction: ArtemisConfirmableTransaction, config?: ArtemisSendAndConfirmConfig
    ): Promise<ArtemisConfirmationOutcome<TSignature>>;
    /** Ask the cluster's faucet for lamports and resolve with the signature once it is confirmed. */
    airdrop<TSignature extends string = string>(config: {
        readonly recipientAddress: string;
        readonly lamports: bigint;
        readonly commitment?: ArtemisConfirmationCommitment;
        readonly abortSignal?: AbortSignal;
        readonly timeoutMs?: number;
    }): Promise<TSignature>;
    stats(): ArtemisConfirmationStats;
    /** Stop the tracker. What is still pending is rejected with the reason `closed`. */
    close(): void;
}
/**
 * Follow transactions to a verdict over plain HTTP. Every pending
 * transaction shares one status request, the block height is read only when
 * a lifetime could have ended, and `expired` is reported only once a node
 * past the end of the lifetime does not know the signature.
 */
export function createArtemisConfirmationTracker(
    rpc: ArtemisConfirmationRpc, options?: ArtemisConfirmationTrackerOptions
): ArtemisConfirmationTracker;

/** What the sender records for a transaction that was confirmed. */
export type ArtemisSentTransactionContext = {
    signature: string;
    slot: bigint;
    confirmationStatus: ArtemisConfirmationCommitment;
};
export interface ArtemisTransactionMessageSenderConfig<M = ArtemisKitTransactionMessage> {
    readonly rpc: ArtemisConfirmationRpc & {
        getLatestBlockhash(config?: any): ArtemisConfirmationRequest<{
            readonly value: { readonly blockhash: string; readonly lastValidBlockHeight: bigint };
        }>;
    };
    /** Share one tracker between senders. Without it the sender makes its own. */
    readonly tracker?: ArtemisConfirmationTracker;
    readonly commitment?: ArtemisConfirmationCommitment;
    /** Compile and sign. `signArtemisKitTransactionMessage` is one, for messages whose accounts carry their signers. */
    readonly signTransactionMessage?: (message: M, config: { readonly abortSignal?: AbortSignal }) => Promise<ArtemisConfirmableTransaction>;
    /**
     * For a wallet that sends what it signs: return the signature, as Base58
     * text or as its 64 bytes. Give this or `signTransactionMessage`. The
     * wait trusts the message's lifetime, so set `timeoutMs` for a wallet
     * that may replace the blockhash.
     */
    readonly signAndSendTransactionMessage?: (message: M, config: { readonly abortSignal?: AbortSignal }) => Promise<string | Uint8Array>;
    /** Runs on each message once it has its lifetime and before it is signed. */
    readonly prepareTransactionMessage?: (message: M, config: { readonly abortSignal?: AbortSignal }) => M | Promise<M>;
    /** How long one blockhash is given to the messages that ask for one. Defaults to 5000. */
    readonly blockhashMaxAgeMs?: number;
    /** A time limit for each wait, beside the lifetime. */
    readonly timeoutMs?: number;
    readonly skipPreflight?: boolean;
    readonly preflightCommitment?: ArtemisConfirmationCommitment;
    readonly maxRetries?: bigint;
    readonly minContextSlot?: bigint;
    readonly clock?: ArtemisConfirmationClock;
}
/**
 * The `executeTransactionMessage` of a transaction plan executor: give a
 * planned message a lifetime if it has none, sign it, send it and follow it
 * to confirmation. The signature is written to the context before sending.
 */
export function createArtemisTransactionMessageSender<M = ArtemisKitTransactionMessage>(
    config: ArtemisTransactionMessageSenderConfig<M>
): (
    context: { signature?: unknown },
    message: M,
    config?: { readonly abortSignal?: AbortSignal }
) => Promise<ArtemisSentTransactionContext>;

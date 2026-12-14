import type { ArtemisRpcTextCodec, ArtemisRpcTransport } from "./rpc.cjs";

export type ArtemisSubscriptionMethod = "accountSubscribe" | "programSubscribe" | "logsSubscribe" |
    "signatureSubscribe" | "blockSubscribe" | "slotSubscribe" | "slotsUpdatesSubscribe" |
    "rootSubscribe" | "voteSubscribe";
export type ArtemisSubscriptionGapReason = "overflow" | "block-gap" | "disconnected" |
    "protocol" | "transport" | "timeout" | "session-limit" | "aborted" | "closed";
export class ArtemisSubscriptionGapError extends Error {
    readonly reason: ArtemisSubscriptionGapReason;
    constructor(reason: ArtemisSubscriptionGapReason, message: string);
}
export class ArtemisSubscriptionRpcError extends Error {
    readonly code: number;
    constructor(code: number, message: string);
}
export type ArtemisSubscriptionValue = null | boolean | string | number | bigint |
    readonly ArtemisSubscriptionValue[] | {readonly [key: string]: ArtemisSubscriptionValue};
export interface ArtemisSubscriptionHost {
    /** Synchronously enqueue one JSON-RPC text frame, or throw. */
    send(text: string): void;
    /** Install the sole receiver on an already-connected, exclusively owned host. */
    listen(receiver: {message(text: unknown): void;end(): void}): () => void;
    close(): void;
}
export interface ArtemisSubscriptionOptions {
    readonly maxGroups?: number;
    readonly maxLeases?: number;
    readonly queueCapacity?: number;
    readonly maxFrameChars?: number;
    readonly maxRequestChars?: number;
    readonly maxBufferedChars?: number;
    readonly maxSeenIds?: number;
    readonly requestTimeoutMs?: number;
    /** Probe a quiet subscription socket after this interval. Zero disables probes (default).
     * A matching RPC reply, including a method error, proves liveness. requestTimeoutMs bounds the reply. */
    readonly heartbeatIntervalMs?: number;
}
export interface ArtemisSubscriptionLease extends AsyncIterableIterator<ArtemisSubscriptionValue, undefined> {
    next(): Promise<IteratorResult<ArtemisSubscriptionValue, undefined>>;
    /** Take up to limit queued values, waiting only for the first. Empty on close. */
    readMany(limit?: number): Promise<ArtemisSubscriptionValue[]>;
    return(): Promise<IteratorResult<ArtemisSubscriptionValue, undefined>>;
    /** Resolves once the node acknowledges the registration; rejects if the lease fails first. */
    ready(): Promise<void>;
    /** Cancel only this local consumer. Buffered values are discarded. */
    close(): void;
}
export interface ArtemisSubscriptionStats {
    readonly closed: boolean;
    readonly groups: number;
    readonly remoteSubscriptions: number;
    readonly pendingRequests: number;
    readonly leases: number;
    /** Source frame characters retained by queues, charged once per shared frame. Not heap size. */
    readonly bufferedChars: number;
    readonly requestsSent: number;
    readonly notifications: number;
}
export interface ArtemisSubscriptionSession {
    /** Identical canonical requests share one upstream registration. Values are deeply frozen. */
    subscribe(method: ArtemisSubscriptionMethod, params?: readonly unknown[],
        options?: {readonly queueCapacity?: number;readonly signal?: AbortSignal}): ArtemisSubscriptionLease;
    stats(): ArtemisSubscriptionStats;
    /** Explicitly terminate every lease and discard queued results; no implicit reconnect or replay. */
    close(): void;
}
export function createArtemisSubscriptionSession(
    host: ArtemisSubscriptionHost, codec: ArtemisRpcTextCodec, options?: ArtemisSubscriptionOptions
): ArtemisSubscriptionSession;
export interface ArtemisSubscriptionPoolOptions extends ArtemisSubscriptionOptions {
    /** Retained sessions, including those opening or draining. Defaults to 4, maximum 32. */
    readonly maxConnections?: number;
    /** Release an empty host after this delay. Defaults to 30 seconds. Use 0 for immediate release. */
    readonly idleTimeoutMs?: number;
}
export interface ArtemisSubscriptionPool extends ArtemisSubscriptionSession {
    stats(): ArtemisSubscriptionStats & {
        /** Retained session slots, including connections opening or draining completed results. */
        readonly connections: number;
        readonly connecting: number;
    };
}
/** Supply a fresh host on the same cluster for each connection. Limits apply per session.
 * requestTimeoutMs applies separately to opening a host and to each acknowledgement. */
export function createArtemisSubscriptionPool(
    connect: (signal: AbortSignal) => Promise<ArtemisSubscriptionHost> | ArtemisSubscriptionHost,
    codec: ArtemisRpcTextCodec, options?: ArtemisSubscriptionPoolOptions
): ArtemisSubscriptionPool;
export type ArtemisFinalizedAccountEvent = {
    readonly kind: "snapshot" | "update";
    readonly slot: bigint;
    readonly value: null | {
        readonly owner: string;
        readonly executable: boolean;
        readonly lamports: bigint;
        readonly data: readonly [string, "base64"];
    };
} | {
    readonly kind: "gap";
    readonly reason: "disconnected" | "transport" | "timeout";
    readonly slot: bigint;
    readonly attempt: number;
};

export interface ArtemisAccountWatchOptions {
    readonly signal?: AbortSignal;
    readonly queueCapacity?: number;
    /** Total reconnects for this iterator. Defaults to 3, maximum 20. */
    readonly maxReconnects?: number;
    /** Initial delay in ms, doubled per attempt up to 30 seconds. Defaults to 250. */
    readonly retryDelayMs?: number;
    readonly snapshotTimeoutMs?: number;
}

/** Use the same cluster and lossless bigint codec for HTTP and WebSocket traffic.
 * A gap precedes each reconnect. A new finalized snapshot supersedes earlier state.
 * Abort or return the iterator to release the subscription. */
export function watchArtemisFinalizedAccount(
    pool: ArtemisSubscriptionPool, transport: ArtemisRpcTransport, address: string, options?: ArtemisAccountWatchOptions
): AsyncIterableIterator<ArtemisFinalizedAccountEvent, undefined>;

/** When bufferedAmount is unavailable, writes count cumulatively against the budget. */
export interface ArtemisWebSocketOptions { readonly maxBufferedBytes?: number }
/** Take ownership of a connecting or open WebSocket. Abort or opening failure closes the socket. */
export function openArtemisWebSocketHost(socket: WebSocket, signal: AbortSignal,
    options?: ArtemisWebSocketOptions): Promise<ArtemisSubscriptionHost>;
/** Takes exclusive ownership of a standard, already-open text WebSocket. */
export function createArtemisWebSocketHost(socket: WebSocket,
    options?: ArtemisWebSocketOptions): ArtemisSubscriptionHost;

/**
 * The private per-plan channel handed to Kit's plan executor. Structural; no Kit import.
 * The error channel carries ArtemisSubscriptionGapError values, not Kit's own channel errors.
 */
export interface ArtemisKitSubscriptionsChannel {
    on(type: "message" | "error", subscriber: (value: never) => void, options?: {readonly signal?: AbortSignal}): () => void;
    send(message: unknown): Promise<void>;
}
/**
 * A Kit RpcSubscriptionsTransport served by an Artemis session or pool. Pass it to
 * createSolanaRpcSubscriptionsFromTransport. Kit's own iterator queues
 * notifications once a consumer is attached.
 */
export function createArtemisKitSubscriptionsTransport(
    session: ArtemisSubscriptionSession, options?: {
        readonly queueCapacity?: number;
        /** Share equivalent Kit publishers per transport (default). Disable for custom request executors. */
        readonly sharePublisher?: boolean;
    }
): <T>(config: {
    readonly request?: {readonly methodName: string; readonly params: unknown};
    readonly execute: (config: {readonly channel: ArtemisKitSubscriptionsChannel; readonly signal: AbortSignal}) => Promise<T>;
    readonly signal: AbortSignal;
}) => Promise<T>;

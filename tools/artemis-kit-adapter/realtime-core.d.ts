import type { ArtemisRpcTextCodec } from "./rpc.cjs";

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
}
export interface ArtemisSubscriptionLease extends AsyncIterableIterator<ArtemisSubscriptionValue, undefined> {
    next(): Promise<IteratorResult<ArtemisSubscriptionValue, undefined>>;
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
/** Takes exclusive ownership of a standard, already-open text WebSocket. */
export function createArtemisWebSocketHost(socket: WebSocket,
    options?: {readonly maxBufferedBytes?: number}): ArtemisSubscriptionHost;

/**
 * The private per-plan channel handed to Kit's plan executor. Structural; no Kit import.
 * The error channel carries ArtemisSubscriptionGapError values, not Kit's own channel errors.
 */
export interface ArtemisKitSubscriptionsChannel {
    on(type: "message" | "error", subscriber: (value: never) => void, options?: {readonly signal?: AbortSignal}): () => void;
    send(message: unknown): Promise<void>;
}
/**
 * A Kit RpcSubscriptionsTransport served by one Artemis session. Pass it to
 * createSolanaRpcSubscriptionsFromTransport. Kit's own iterator queues
 * notifications once a consumer is attached.
 */
export function createArtemisKitSubscriptionsTransport(
    session: ArtemisSubscriptionSession, options?: {readonly queueCapacity?: number}
): <T>(config: {
    readonly execute: (config: {readonly channel: ArtemisKitSubscriptionsChannel; readonly signal: AbortSignal}) => Promise<T>;
    readonly signal: AbortSignal;
}) => Promise<T>;

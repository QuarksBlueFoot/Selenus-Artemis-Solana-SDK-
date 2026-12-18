/** Anything with getState and subscribe: what React's useSyncExternalStore reads. */
export interface ArtemisStore<TState> {
    /** The same object until the state changes. */
    getState(): TState;
    /** Returns the function that ends the subscription. Each call is a subscription of its own. */
    subscribe(listener: () => void): () => void;
}

/** The members of an AbortSignal this package reads; React Native's signal has them. */
export interface ArtemisAbortSignalLike {
    readonly aborted: boolean;
    readonly reason?: unknown;
    addEventListener(type: "abort", listener: () => void, options?: unknown): void;
    removeEventListener(type: "abort", listener: () => void, options?: unknown): void;
}

export interface ArtemisStoreOptions {
    /**
     * Receives what a listener threw. A listener that throws never stops the
     * others or changes the state; without this its error is thrown from a timer.
     */
    readonly onListenerError?: (error: unknown) => void;
}

export type ArtemisActionState<TResult> =
    | { readonly status: "idle"; readonly data: undefined; readonly error: undefined }
    | { readonly status: "running"; readonly data: TResult | undefined; readonly error: unknown }
    | { readonly status: "success"; readonly data: TResult; readonly error: undefined }
    | { readonly status: "error"; readonly data: TResult | undefined; readonly error: unknown };

export interface ArtemisActionStore<TArgs extends readonly unknown[], TResult> extends ArtemisStore<ArtemisActionState<TResult>> {
    /** Start the action. Never throws and never rejects; read the outcome from the state. */
    dispatch(...args: TArgs): void;
    /** Start the action. Rejects with its error, or with an AbortError when a newer call or reset replaced it. */
    dispatchAsync(...args: TArgs): Promise<TResult>;
    /** Cancel what is running and return to idle. */
    reset(): void;
    /** The same two calls, cancelled as well when the signal aborts. */
    withSignal(signal: ArtemisAbortSignalLike): {
        dispatch(...args: TArgs): void;
        dispatchAsync(...args: TArgs): Promise<TResult>;
    };
}

/**
 * A store around a function that returns a promise. The function receives a
 * signal that aborts when its call is replaced, reset or cancelled; it is the
 * platform's AbortSignal where the platform has AbortController.
 */
export function createArtemisActionStore<TArgs extends readonly unknown[], TResult>(
    run: (signal: AbortSignal, ...args: TArgs) => Promise<TResult> | TResult,
    options?: ArtemisStoreOptions
): ArtemisActionStore<TArgs, TResult>;

export type ArtemisStreamState<TData> =
    | { readonly status: "idle"; readonly data: undefined; readonly error: undefined }
    | { readonly status: "loading"; readonly data: TData | undefined; readonly error: unknown }
    | { readonly status: "loaded"; readonly data: TData; readonly error: undefined }
    | { readonly status: "error"; readonly data: TData | undefined; readonly error: unknown };

export interface ArtemisStreamStore<TData> extends ArtemisStore<ArtemisStreamState<TData>> {
    /** Open the stream, or open it again after an error. The last value stays readable meanwhile. */
    connect(): void;
    /** Close the stream and return to idle. */
    reset(): void;
    /** A connect that also ends, in an error state holding the reason, when the signal aborts. */
    withSignal(signal: ArtemisAbortSignalLike): { connect(): void };
}

/** Named channels of values. `on` returns the function that ends the subscription. */
export interface ArtemisDataPublisher {
    on(channelName: string | symbol, subscriber: (data: any) => void, options?: { readonly signal?: ArtemisAbortSignalLike }): (() => void) | void;
}
/** A publisher of this package: `on` always returns the function that ends the subscription. */
export interface ArtemisSubscribableDataPublisher {
    on(channelName: string | symbol, subscriber: (data: any) => void, options?: { readonly signal?: ArtemisAbortSignalLike }): () => void;
}
export interface ArtemisWritableDataPublisher extends ArtemisSubscribableDataPublisher {
    publish(channelName: string | symbol, data?: unknown): void;
    /** How many subscriptions a channel has now. */
    count(channelName: string | symbol): number;
}

export type ArtemisStreamSource<TData> =
    | {
        readonly createDataPublisher: (signal: AbortSignal) => Promise<ArtemisDataPublisher> | ArtemisDataPublisher;
        readonly dataChannelName: string | symbol;
        readonly errorChannelName: string | symbol;
    }
    | { readonly iterate: (signal: AbortSignal) => AsyncIterable<TData> | Promise<AsyncIterable<TData>> };

/**
 * A store holding the latest value of a stream. An async iterable that ends is
 * an error state whose error has reason "closed-without-error".
 */
export function createArtemisStreamStore<TData>(source: ArtemisStreamSource<TData>, options?: ArtemisStoreOptions): ArtemisStreamStore<TData>;

/** A value and the slot it was true at, as RPC answers and notifications carry it. */
export interface ArtemisSlotted<TValue> {
    readonly context: { readonly slot: bigint | number };
    readonly value: TValue;
}
/** A store, a function returning one, or an object with reactiveStore(), as Kit's pending requests have. */
export type ArtemisStoreSource<TStore> = (() => TStore) | { reactiveStore(): TStore };

/**
 * One request and one subscription for the same thing, as an account is read
 * once and then watched. An answer from an older slot than the one held is
 * dropped. Each connect asks both sources for a fresh store.
 */
export function createArtemisSlotTrackedStore<TInitial, TNotification, TValue>(input: {
    readonly initialValueSource: ArtemisStoreSource<{
        getState(): { readonly status: string; readonly data?: ArtemisSlotted<TInitial> | undefined; readonly error?: unknown };
        subscribe(listener: () => void): () => void;
        withSignal(signal: any): { dispatch(): void };
    }>;
    readonly initialValueMapper: (value: TInitial) => TValue;
    readonly streamSource: ArtemisStoreSource<{
        getState(): { readonly status: string; readonly data?: ArtemisSlotted<TNotification> | undefined; readonly error?: unknown };
        subscribe(listener: () => void): () => void;
        withSignal(signal: any): { connect(): void };
    }>;
    readonly streamValueMapper: (value: TNotification) => TValue;
}, options?: ArtemisStoreOptions): ArtemisStreamStore<ArtemisSlotted<TValue>>;

/**
 * One thing chosen from a store's state, as a store. Listeners hear only when
 * the chosen value changes, by Object.is or `isEqual`, and getState returns
 * the same value until then.
 */
export function selectArtemisStore<TState, TSelected>(
    store: ArtemisStore<TState>,
    select: (state: TState) => TSelected,
    isEqual?: (held: TSelected, next: TSelected) => boolean
): ArtemisStore<TSelected>;

/** A publisher to publish into. A subscriber that throws does not stop the others. */
export function createArtemisDataPublisher(options?: ArtemisStoreOptions): ArtemisWritableDataPublisher;

/** A publisher over an EventTarget. A subscriber receives an event's `detail`; no CustomEvent is needed. */
export function artemisDataPublisherFromEventTarget(target: {
    addEventListener(type: string, listener: (event: any) => void, options?: any): void;
    removeEventListener(type: string, listener: (event: any) => void, options?: any): void;
}): ArtemisDataPublisher;

/**
 * Split one channel into many. `route` returns [channel, message] to pass a
 * message on, or nothing to drop it. The source is subscribed to only while
 * the result has subscribers.
 */
export function demultiplexArtemisDataPublisher<TMessage>(
    publisher: ArtemisDataPublisher,
    sourceChannelName: string | symbol,
    route: (message: TMessage) => readonly [channelName: string | symbol, message: unknown] | null | undefined | false | void,
    options?: ArtemisStoreOptions
): ArtemisSubscribableDataPublisher;

/**
 * A publisher's data channel as an async iterable. An error on the error
 * channel ends every iteration with it, after what was published before;
 * aborting the signal ends them without one. With `maxBacklog`, an iteration
 * that falls further behind than that fails with reason "backlog".
 */
export function iterateArtemisDataPublisher<TData>(input: {
    readonly abortSignal: ArtemisAbortSignalLike;
    readonly dataChannelName: string | symbol;
    readonly dataPublisher: ArtemisDataPublisher;
    readonly errorChannelName: string | symbol;
    readonly maxBacklog?: number;
}): AsyncIterable<TData>;

/**
 * A stream store's loaded values as an async iterable. A slow consumer reads
 * the latest value, not each one in between.
 */
export function iterateArtemisStore<TState extends { readonly status: string; readonly data?: unknown; readonly error?: unknown }>(
    store: ArtemisStore<TState>,
    signal: ArtemisAbortSignalLike,
    shouldYield?: (data: Extract<TState, { readonly status: "loaded" }>["data"]) => boolean
): AsyncIterable<Extract<TState, { readonly status: "loaded" }>["data"]>;

/**
 * One request and one subscription for the same thing as one async iterable of `{ context: { slot }, value }`,
 * with Kit's argument names. An answer older than the newest already taken is dropped. Nothing is sent until
 * the first value is asked for. It ends when the request has answered and the subscription has ended, or when
 * the signal aborts; a failure of either source ends it with that error after the values that arrived before
 * it. With `maxBacklog`, falling further behind than that fails with reason "backlog". It is read once.
 */
export function iterateArtemisSlotTracked<TRpcValue, TSubscriptionValue, TItem>(input: {
    readonly abortSignal: ArtemisAbortSignalLike;
    readonly rpcRequest: { send(options?: { readonly abortSignal?: any }): Promise<ArtemisSlotted<TRpcValue>> };
    readonly rpcValueMapper: (value: TRpcValue) => TItem;
    readonly rpcSubscriptionRequest: { subscribe(options: { readonly abortSignal: any }): Promise<AsyncIterable<ArtemisSlotted<TSubscriptionValue>>> };
    readonly rpcSubscriptionValueMapper: (value: TSubscriptionValue) => TItem;
    readonly maxBacklog?: number;
}): AsyncIterableIterator<ArtemisSlotted<TItem>>;

export class ArtemisReactiveError extends Error {
    readonly name: "ArtemisReactiveError";
    /** "closed-without-error", "backlog" or "busy". */
    readonly reason: "closed-without-error" | "backlog" | "busy";
}

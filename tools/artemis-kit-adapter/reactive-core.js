"use strict";

// Stores a user interface can subscribe to, and the publishers and iterables
// that feed them. Nothing here needs EventTarget, CustomEvent,
// AbortSignal.any or Promise.withResolvers, so the same code runs on Node, in
// a browser and on Hermes, where some or all of those are missing.
//
// A store is { getState, subscribe }: getState returns the same object until
// the state changes, and subscribe returns the function that ends the
// subscription. That is the contract React's useSyncExternalStore reads.

class ArtemisReactiveError extends Error {
    constructor(reason, message) {
        super(message);
        this.name = "ArtemisReactiveError";
        this.reason = reason;
    }
}

function abortError(message) {
    return Object.assign(new Error(message), { name: "AbortError" });
}
/** The reason a signal was aborted with, or an AbortError where the platform kept none. */
function reasonOf(signal) {
    return signal.reason === undefined ? abortError("The operation was aborted") : signal.reason;
}
function requireSignal(signal) {
    if (signal === undefined) return;
    if (signal === null || typeof signal !== "object" || typeof signal.addEventListener !== "function" ||
        typeof signal.removeEventListener !== "function") throw new TypeError("Expected an AbortSignal");
}
/** Run `onAbort` once when the signal aborts. Returns the function that stops listening. */
function whenAborted(signal, onAbort) {
    let live = true;
    const listener = () => { if (live) { live = false; signal.removeEventListener("abort", listener); onAbort(); } };
    signal.addEventListener("abort", listener);
    return () => { if (live) { live = false; signal.removeEventListener("abort", listener); } };
}

/**
 * A signal to hand to caller code: the platform's own where it has an
 * AbortController, so it can be passed on to fetch, and otherwise an object
 * with the members this package and its callers read.
 */
function createAbort() {
    let aborted = false;
    if (typeof globalThis.AbortController === "function") {
        const controller = new globalThis.AbortController();
        return { signal: controller.signal, abort(reason) { if (!aborted) { aborted = true; controller.abort(reason); } } };
    }
    let listeners = [];
    const signal = {
        aborted: false,
        reason: undefined,
        addEventListener(type, listener) { if (type === "abort" && !signal.aborted && typeof listener === "function") listeners.push(listener); },
        removeEventListener(type, listener) { if (type === "abort") listeners = listeners.filter(each => each !== listener); },
        throwIfAborted() { if (signal.aborted) throw signal.reason; }
    };
    return {
        signal,
        abort(reason) {
            if (aborted) return;
            aborted = true;
            signal.aborted = true;
            signal.reason = reason === undefined ? abortError("The operation was aborted") : reason;
            const calling = listeners;
            listeners = [];
            for (const listener of calling) {
                try { listener({ type: "abort", target: signal }); } catch (error) { later(error); }
            }
        }
    };
}

/** Surface an error no caller is there to receive, the way a platform reports a listener that threw. */
function later(error) {
    setTimeout(() => { throw error; }, 0);
}

/**
 * The listeners of one store or channel. Each call to add is a subscription of
 * its own, even for a function already added. A notification reaches the
 * listeners present when it began, in the order they subscribed, and one that
 * throws does not keep it from the rest: its error goes to `report`.
 */
function createListeners(report) {
    let entries = [];
    return {
        get size() { return entries.length; },
        add(listener) {
            if (typeof listener !== "function") throw new TypeError("Expected a listener function");
            const entry = { listener, live: true };
            entries = entries.concat(entry);
            return () => {
                if (!entry.live) return;
                entry.live = false;
                entries = entries.filter(each => each !== entry);
            };
        },
        notify(value) {
            const calling = entries;
            for (let i = 0; i < calling.length; i++) {
                const entry = calling[i];
                if (!entry.live) continue;
                try { entry.listener(value); } catch (error) { report(error); }
            }
        }
    };
}
function reporterOf(options) {
    if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("Invalid store options");
    const report = options?.onListenerError;
    if (report === undefined) return later;
    if (typeof report !== "function") throw new TypeError("onListenerError must be a function");
    return error => { try { report(error); } catch (failure) { later(failure); } };
}

const IDLE = Object.freeze({ data: undefined, error: undefined, status: "idle" });

/** The state and listeners every store here is built on. */
function createCell(report) {
    const listeners = createListeners(report);
    let state = IDLE;
    return {
        get state() { return state; },
        listeners,
        set(status, data, error) {
            if (state.status === status && state.data === data && state.error === error) return;
            state = { data, error, status };
            listeners.notify();
        },
        reset() {
            if (state === IDLE) return;
            state = IDLE;
            listeners.notify();
        }
    };
}

// ---- A store around one asynchronous action -------------------------------

/**
 * A store around a function that returns a promise: idle, running, success or
 * error, with the last result kept while a newer call runs or after it fails.
 * A newer call, or reset, cancels the one before it: its signal aborts and its
 * promise rejects with an AbortError, and it never touches the state again.
 * The signal of a call that finished aborts then too, so whatever the call
 * left running under its signal ends when the next call replaces its result.
 */
function createArtemisActionStore(run, options) {
    if (typeof run !== "function") throw new TypeError("Expected a function that returns a promise");
    const cell = createCell(reporterOf(options));
    let active = null, last = null;

    function supersede(message) {
        const prior = active, reason = abortError(message);
        active = null;
        if (prior !== null) prior(reason);
        if (last !== null) last.abort(reason);
        last = null;
    }
    function begin(userSignal, args) {
        supersede("The action was superseded by a newer call");
        if (userSignal !== undefined && userSignal.aborted) {
            const reason = reasonOf(userSignal);
            cell.set("error", cell.state.data, reason);
            return Promise.reject(reason);
        }
        const abort = last = createAbort(), previous = cell.state.data;
        cell.set("running", previous, cell.state.error);
        return new Promise((resolve, reject) => {
            let settled = false, unlink = null;
            const settle = () => {
                if (settled) return false;
                settled = true;
                if (unlink !== null) unlink();
                if (active === cancel) active = null;
                return true;
            };
            const cancel = reason => { if (settle()) { abort.abort(reason); reject(reason); } };
            const fail = (error, stop) => {
                if (!settle()) return;
                if (stop) abort.abort(error);
                cell.set("error", previous, error);
                reject(error);
            };
            active = cancel;
            if (userSignal !== undefined) unlink = whenAborted(userSignal, () => fail(reasonOf(userSignal), true));
            let pending;
            try {
                pending = run(abort.signal, ...args);
            } catch (error) {
                fail(error, false);
                return;
            }
            Promise.resolve(pending).then(value => {
                if (!settle()) return;
                cell.set("success", value, undefined);
                resolve(value);
            }, error => fail(error, false));
        });
    }
    const quiet = promise => { promise.catch(() => {}); };
    return Object.freeze({
        dispatch(...args) { quiet(begin(undefined, args)); },
        dispatchAsync: (...args) => begin(undefined, args),
        getState: () => cell.state,
        reset() {
            supersede("The action store was reset");
            cell.reset();
        },
        subscribe: listener => cell.listeners.add(listener),
        withSignal(signal) {
            requireSignal(signal);
            return Object.freeze({
                dispatch(...args) { quiet(begin(signal, args)); },
                dispatchAsync: (...args) => begin(signal, args)
            });
        }
    });
}

// ---- Data publishers ------------------------------------------------------

/**
 * A publisher with named channels: `on` subscribes and returns the function
 * that ends the subscription, `publish` hands a value to a channel's
 * subscribers. A subscription given an aborted signal is never made, and one
 * given a signal ends when it aborts.
 */
function createArtemisDataPublisher(options) {
    const report = reporterOf(options), channels = new Map();
    return Object.freeze({
        on(channelName, subscriber, config) {
            if (typeof subscriber !== "function") throw new TypeError("Expected a subscriber function");
            const signal = config?.signal;
            requireSignal(signal);
            if (signal !== undefined && signal.aborted) return () => {};
            let listeners = channels.get(channelName);
            if (listeners === undefined) channels.set(channelName, listeners = createListeners(report));
            const remove = listeners.add(subscriber);
            let unlink = null;
            const unsubscribe = () => {
                remove();
                if (unlink !== null) unlink();
                if (listeners.size === 0 && channels.get(channelName) === listeners) channels.delete(channelName);
            };
            if (signal !== undefined) unlink = whenAborted(signal, unsubscribe);
            return unsubscribe;
        },
        publish(channelName, data) {
            const listeners = channels.get(channelName);
            if (listeners !== undefined) listeners.notify(data);
        },
        /** How many subscriptions a channel has now. */
        count(channelName) {
            return channels.get(channelName)?.size ?? 0;
        }
    });
}

/** A publisher over an EventTarget: a subscriber receives an event's `detail`, or nothing when it has none. */
function artemisDataPublisherFromEventTarget(target) {
    if (target === null || typeof target !== "object" || typeof target.addEventListener !== "function" ||
        typeof target.removeEventListener !== "function") throw new TypeError("Expected an EventTarget");
    return Object.freeze({
        on(channelName, subscriber, config) {
            if (typeof subscriber !== "function") throw new TypeError("Expected a subscriber function");
            const listener = event => {
                if (event !== null && typeof event === "object" && "detail" in event) subscriber(event.detail);
                else subscriber();
            };
            target.addEventListener(channelName, listener, config);
            return () => { target.removeEventListener(channelName, listener); };
        }
    });
}

/**
 * Split one channel of a publisher into many. The source is subscribed to
 * while the result has subscribers and at no other time. `route` returns
 * [channel, message] for a message to pass on and nothing for one to drop.
 */
function demultiplexArtemisDataPublisher(publisher, sourceChannelName, route, options) {
    if (publisher === null || typeof publisher !== "object" || typeof publisher.on !== "function") throw new TypeError("Expected a data publisher");
    if (typeof route !== "function") throw new TypeError("Expected a routing function");
    const inner = createArtemisDataPublisher(options);
    let subscribers = 0, dispose = null;
    return Object.freeze({
        on(channelName, subscriber, config) {
            const signal = config?.signal;
            requireSignal(signal);
            if (signal !== undefined && signal.aborted) return () => {};
            const unsubscribe = inner.on(channelName, subscriber);
            if (subscribers++ === 0) {
                try {
                    dispose = publisher.on(sourceChannelName, message => {
                        const routed = route(message);
                        if (routed) inner.publish(routed[0], routed[1]);
                    });
                } catch (error) {
                    subscribers--;
                    unsubscribe();
                    throw error;
                }
            }
            let live = true, unlink = null;
            const end = () => {
                if (!live) return;
                live = false;
                if (unlink !== null) unlink();
                unsubscribe();
                if (--subscribers === 0) {
                    const stop = dispose;
                    dispose = null;
                    if (typeof stop === "function") stop();
                }
            };
            if (signal !== undefined) unlink = whenAborted(signal, end);
            return end;
        }
    });
}

// ---- Async iterables ------------------------------------------------------

const DONE = Object.freeze({ done: true, value: undefined });

/**
 * One consumer's queue. Values wait until they are asked for, and requests
 * wait until there is a value, each in order. Ending discards nothing already
 * queued unless `drop` is set: what was published before the end is read first.
 */
function createQueue(onReturn, most) {
    const items = [], waiting = [];
    let ended = false, failure = null, finished = false;
    const close = () => { if (!finished) { finished = true; onReturn(); } };
    const queue = {
        push(value) {
            if (ended) return;
            if (waiting.length !== 0) waiting.shift().resolve({ done: false, value });
            else if (items.length >= most) {
                items.length = 0;
                queue.end({ error: new ArtemisReactiveError("backlog", "More than " + most + " values were waiting to be read") });
            } else items.push(value);
        },
        /** End after what is queued: cleanly, or with { error }. */
        end(outcome) {
            if (ended) return;
            ended = true;
            failure = outcome ?? null;
            if (waiting.length === 0) return;
            const first = waiting.shift();
            close();
            if (failure !== null) first.reject(failure.error);
            else first.resolve(DONE);
            while (waiting.length !== 0) waiting.shift().resolve(DONE);
        },
        iterator: {
            next() {
                if (items.length !== 0) return Promise.resolve({ done: false, value: items.shift() });
                if (finished) return Promise.resolve(DONE);
                if (ended) {
                    close();
                    return failure !== null ? Promise.reject(failure.error) : Promise.resolve(DONE);
                }
                return new Promise((resolve, reject) => { waiting.push({ resolve, reject }); });
            },
            return(value) {
                ended = true;
                items.length = 0;
                close();
                while (waiting.length !== 0) waiting.shift().resolve(DONE);
                return Promise.resolve({ done: true, value });
            },
            [Symbol.asyncIterator]() { return this; }
        }
    };
    return queue;
}
function backlogOf(options) {
    const most = options?.maxBacklog ?? Infinity;
    if (most !== Infinity && (!Number.isSafeInteger(most) || most < 1)) throw new RangeError("maxBacklog must be a positive integer");
    return most;
}

/**
 * Read a publisher's data channel as an async iterable. Each iteration reads
 * every message published from the moment it starts. An error on the error
 * channel ends every iteration with that error, after what was published
 * before it; aborting the signal ends them without one.
 */
function iterateArtemisDataPublisher(input) {
    const { abortSignal, dataChannelName, dataPublisher, errorChannelName } = input;
    requireSignal(abortSignal);
    if (abortSignal === undefined) throw new TypeError("Expected an AbortSignal");
    if (dataPublisher === null || typeof dataPublisher !== "object" || typeof dataPublisher.on !== "function") throw new TypeError("Expected a data publisher");
    const most = backlogOf(input);
    const queues = new Set(), abort = createAbort(), stops = [];
    let failed = false, failure;
    const stop = outcome => {
        abort.abort();
        for (const each of stops.splice(0)) if (typeof each === "function") each();
        for (const queue of Array.from(queues)) queue.end(outcome);
    };
    if (!abortSignal.aborted) {
        const unlink = whenAborted(abortSignal, () => stop());
        stops.push(unlink);
        const config = { signal: abort.signal };
        stops.push(dataPublisher.on(errorChannelName, error => {
            if (failed) return;
            failed = true;
            failure = error;
            stop({ error });
        }, config));
        stops.push(dataPublisher.on(dataChannelName, data => {
            for (const queue of Array.from(queues)) queue.push(data);
        }, config));
    }
    return {
        [Symbol.asyncIterator]() {
            let started = false, queue = null;
            // Like a generator, nothing is read until the first request.
            const start = () => {
                started = true;
                if (abortSignal.aborted) return Promise.resolve(DONE);
                if (failed) return Promise.reject(failure);
                queue = createQueue(() => queues.delete(queue), most);
                queues.add(queue);
                return null;
            };
            return {
                next() {
                    if (!started) { const early = start(); if (early !== null) return early; }
                    return queue === null ? Promise.resolve(DONE) : queue.iterator.next();
                },
                return(value) {
                    started = true;
                    return queue === null ? Promise.resolve({ done: true, value }) : queue.iterator.return(value);
                },
                [Symbol.asyncIterator]() { return this; }
            };
        }
    };
}

/**
 * Read a stream store as an async iterable of its loaded values. A consumer
 * slower than the store reads the latest value, not each one in between. An
 * error state ends the iteration with the store's error; aborting the signal
 * ends it without one.
 */
function iterateArtemisStore(store, signal, shouldYield) {
    if (store === null || typeof store !== "object" || typeof store.getState !== "function" || typeof store.subscribe !== "function") throw new TypeError("Expected a store");
    requireSignal(signal);
    if (signal === undefined) throw new TypeError("Expected an AbortSignal");
    if (shouldYield !== undefined && typeof shouldYield !== "function") throw new TypeError("shouldYield must be a function");
    return {
        [Symbol.asyncIterator]() {
            let started = false, finished = false, has = false, latest, failed = false, failure, waiting = null, cleanup = null;
            const finish = () => {
                if (finished) return;
                finished = true;
                has = false;
                latest = undefined;
                if (cleanup !== null) cleanup();
            };
            const take = () => {
                if (finished) return DONE;
                if (signal.aborted) { finish(); return DONE; }
                if (failed) { finish(); throw failure; }
                if (!has) return null;
                const value = latest;
                has = false;
                latest = undefined;
                return { done: false, value };
            };
            // A waiting read is answered in a microtask, so of several values set in one turn it takes the last.
            let scheduled = false;
            const answer = () => {
                scheduled = false;
                if (waiting === null) return;
                const { resolve, reject } = waiting;
                let result;
                try { result = take(); } catch (error) { waiting = null; reject(error); return; }
                if (result !== null) { waiting = null; resolve(result); }
            };
            const wake = () => {
                if (waiting === null || scheduled) return;
                scheduled = true;
                Promise.resolve().then(answer);
            };
            const read = () => {
                const state = store.getState();
                if (state.status === "loaded") {
                    if (shouldYield !== undefined && !shouldYield(state.data)) return;
                    has = true;
                    latest = state.data;
                } else if (state.status === "error") {
                    failed = true;
                    failure = state.error ?? new ArtemisReactiveError("closed-without-error", "The stream ended in an error state that holds no error");
                } else return;
                wake();
            };
            return {
                next() {
                    if (!started) {
                        started = true;
                        if (!signal.aborted) {
                            const unlink = whenAborted(signal, wake), unsubscribe = store.subscribe(read);
                            cleanup = () => { unlink(); unsubscribe(); };
                            try { read(); } catch (error) { finish(); return Promise.reject(error); }
                        }
                    }
                    if (waiting !== null) return Promise.reject(new ArtemisReactiveError("busy", "The previous value has not been delivered yet"));
                    try {
                        const result = take();
                        if (result !== null) return Promise.resolve(result);
                    } catch (error) {
                        return Promise.reject(error);
                    }
                    return new Promise((resolve, reject) => { waiting = { resolve, reject }; });
                },
                return(value) {
                    started = true;
                    finish();
                    if (waiting !== null) { const { resolve } = waiting; waiting = null; resolve(DONE); }
                    return Promise.resolve({ done: true, value });
                },
                [Symbol.asyncIterator]() { return this; }
            };
        }
    };
}

/**
 * One request and one subscription for the same thing, as an account is read
 * once and then watched, read as one async iterable of
 * { context: { slot }, value }. Each answer carries the slot it was true at,
 * and one older than the newest already taken is dropped, so a slow request
 * never follows a newer notification. Nothing is sent until the first value
 * is asked for. The iteration ends when the request has answered and the
 * subscription has ended, or when the signal aborts; a failure of either
 * source ends it with that error, after the values that arrived before it.
 */
function iterateArtemisSlotTracked(input) {
    if (input === null || typeof input !== "object") throw new TypeError("Expected the request, the subscription and their mappers");
    const { abortSignal, rpcRequest, rpcValueMapper, rpcSubscriptionRequest, rpcSubscriptionValueMapper } = input;
    requireSignal(abortSignal);
    if (abortSignal === undefined) throw new TypeError("Expected an AbortSignal");
    if (rpcRequest === null || typeof rpcRequest !== "object" || typeof rpcRequest.send !== "function") throw new TypeError("Expected rpcRequest with send()");
    if (rpcSubscriptionRequest === null || typeof rpcSubscriptionRequest !== "object" || typeof rpcSubscriptionRequest.subscribe !== "function") {
        throw new TypeError("Expected rpcSubscriptionRequest with subscribe()");
    }
    if (typeof rpcValueMapper !== "function" || typeof rpcSubscriptionValueMapper !== "function") throw new TypeError("Expected a mapper for each source");
    const most = backlogOf(input), abort = createAbort();
    let started = false, live = false, lastSlot = -1, requestDone = false, streamDone = false, source = null, unlink = null;
    const stop = () => {
        if (!live) return;
        live = false;
        if (unlink !== null) unlink();
        abort.abort();
        const reading = source;
        source = null;
        // The subscription is told to end by the signal; one that also has return() is released that way too.
        if (reading !== null && typeof reading.return === "function") {
            try { Promise.resolve(reading.return()).then(undefined, () => {}); } catch { /* It was ending anyway. */ }
        }
    };
    const queue = createQueue(stop, most);
    const end = outcome => { stop(); queue.end(outcome); };
    const fail = error => { if (live) end({ error }); };
    const accept = (answer, map) => {
        const slot = answer.context.slot;
        if (slot < lastSlot) return;
        const value = map(answer.value);
        lastSlot = slot;
        queue.push({ context: { slot }, value });
    };
    const settle = () => { if (live && requestDone && streamDone) end(); };
    const start = () => {
        started = true;
        if (abortSignal.aborted) { queue.end(); return; }
        live = true;
        unlink = whenAborted(abortSignal, () => end());
        const options = { abortSignal: abort.signal };
        let sending, subscribing;
        try {
            sending = rpcRequest.send(options);
            subscribing = rpcSubscriptionRequest.subscribe(options);
        } catch (error) {
            fail(error);
            return;
        }
        Promise.resolve(sending).then(answer => {
            if (!live) return;
            accept(answer, rpcValueMapper);
            requestDone = true;
            settle();
        }).then(undefined, fail);
        Promise.resolve(subscribing).then(notifications => {
            if (!live) return;
            const reading = notifications[Symbol.asyncIterator]();
            source = reading;
            // Each read is a chain of its own, so a long subscription does not grow one.
            const pump = () => {
                Promise.resolve(reading.next()).then(step => {
                    if (!live) return;
                    if (step.done) {
                        source = null;
                        streamDone = true;
                        settle();
                        return;
                    }
                    accept(step.value, rpcSubscriptionValueMapper);
                    pump();
                }).then(undefined, fail);
            };
            pump();
        }).then(undefined, fail);
    };
    return {
        next() {
            if (!started) start();
            return queue.iterator.next();
        },
        return(value) {
            started = true;
            return queue.iterator.return(value);
        },
        [Symbol.asyncIterator]() { return this; }
    };
}

// ---- A store around a stream ----------------------------------------------

/** One connection of a stream store: what to stop, and whether it still counts. */
function createSession(cell, callerSignal) {
    const abort = createAbort(), stops = [];
    const session = {
        live: true,
        signal: abort.signal,
        stops,
        end(reason) {
            if (!session.live) return;
            session.live = false;
            abort.abort(reason);
            for (const stop of stops.splice(0)) if (typeof stop === "function") stop();
        },
        fail(error) {
            if (!session.live) return;
            cell.set("error", cell.state.data, error);
            session.end(error);
        }
    };
    if (callerSignal !== undefined) stops.push(whenAborted(callerSignal, () => session.fail(reasonOf(callerSignal))));
    return session;
}
/** The connect, reset and subscribe every stream store shares. `open` wires a live session to its source. */
function streamStore(cell, open, onReset) {
    let current = null;
    function connect(callerSignal) {
        if (current !== null) current.end(abortError("The stream was reconnected"));
        current = null;
        if (callerSignal !== undefined && callerSignal.aborted) {
            cell.set("error", cell.state.data, reasonOf(callerSignal));
            return;
        }
        cell.set("loading", cell.state.data, cell.state.error);
        const session = current = createSession(cell, callerSignal);
        try {
            open(session);
        } catch (error) {
            session.fail(error);
        }
    }
    return Object.freeze({
        connect() { connect(undefined); },
        getState: () => cell.state,
        reset() {
            if (current !== null) current.end(abortError("The stream store was reset"));
            current = null;
            onReset();
            cell.reset();
        },
        subscribe: listener => cell.listeners.add(listener),
        withSignal(signal) {
            requireSignal(signal);
            return Object.freeze({ connect() { connect(signal); } });
        }
    });
}

/**
 * A store around a stream of values: idle, loading, loaded or error, holding
 * the latest value. `connect` opens the stream, and again after an error or a
 * reset; the last value stays readable while it reconnects. The source is
 * either { createDataPublisher, dataChannelName, errorChannelName } or
 * { iterate }, a function from a signal to an async iterable.
 */
function createArtemisStreamStore(source, options) {
    if (source === null || typeof source !== "object") throw new TypeError("Expected a stream source");
    const { createDataPublisher, dataChannelName, errorChannelName, iterate } = source;
    if ((typeof createDataPublisher === "function") === (typeof iterate === "function")) {
        throw new TypeError("Expected a source with createDataPublisher or with iterate");
    }
    const cell = createCell(reporterOf(options));
    const loaded = session => data => { if (session.live) cell.set("loaded", data, undefined); };
    const open = iterate === undefined ? session => {
        Promise.resolve(createDataPublisher(session.signal)).then(publisher => {
            if (!session.live) return;
            const config = { signal: session.signal };
            session.stops.push(publisher.on(dataChannelName, loaded(session), config));
            session.stops.push(publisher.on(errorChannelName, error => session.fail(error), config));
        }).catch(error => session.fail(error));
    } : session => {
        const deliver = loaded(session);
        Promise.resolve(iterate(session.signal)).then(async iterable => {
            const iterator = iterable[Symbol.asyncIterator]();
            if (typeof iterator.return === "function") session.stops.push(() => { Promise.resolve(iterator.return()).catch(() => {}); });
            for (;;) {
                const step = await iterator.next();
                if (!session.live) return;
                if (step.done) {
                    session.fail(new ArtemisReactiveError("closed-without-error", "The stream ended"));
                    return;
                }
                deliver(step.value);
            }
        }).catch(error => session.fail(error));
    };
    return streamStore(cell, open, () => {});
}

function storeOf(source, what) {
    const store = typeof source === "function" ? source() : source !== null && typeof source === "object" && typeof source.reactiveStore === "function" ? source.reactiveStore() : null;
    if (store === null || typeof store !== "object" || typeof store.getState !== "function" || typeof store.subscribe !== "function") {
        throw new TypeError("Expected " + what + " as a function returning a store or an object with reactiveStore()");
    }
    return store;
}

/**
 * A store fed by one request and one subscription for the same thing, as an
 * account is read once and then watched. Each answer carries the slot it was
 * true at, and an answer older than the one held is dropped, so a slow request
 * never replaces a newer notification. The state's data is
 * { context: { slot }, value }.
 */
function createArtemisSlotTrackedStore(input, options) {
    if (input === null || typeof input !== "object") throw new TypeError("Expected the two sources and their mappers");
    const { initialValueSource, initialValueMapper, streamSource, streamValueMapper } = input;
    if (typeof initialValueMapper !== "function" || typeof streamValueMapper !== "function") throw new TypeError("Expected a mapper for each source");
    const cell = createCell(reporterOf(options));
    let lastSlot = -1;
    return streamStore(cell, session => {
        const accept = (answer, map) => {
            if (!session.live) return;
            const slot = answer.context.slot;
            if (slot < lastSlot) {
                // Older than what is held: the value stays, and the store is loaded again if it was reconnecting.
                if (cell.state.data !== undefined) cell.set("loaded", cell.state.data, undefined);
                return;
            }
            const value = map(answer.value);
            lastSlot = slot;
            cell.set("loaded", { context: { slot }, value }, undefined);
        };
        const watch = (store, done, map) => {
            const read = () => {
                const state = store.getState();
                try {
                    if (state.status === done) accept(state.data, map);
                    else if (state.status === "error") session.fail(state.error);
                } catch (error) {
                    session.fail(error);
                }
            };
            session.stops.push(store.subscribe(read));
        };
        const request = storeOf(initialValueSource, "initialValueSource"), stream = storeOf(streamSource, "streamSource");
        watch(request, "success", initialValueMapper);
        watch(stream, "loaded", streamValueMapper);
        stream.withSignal(session.signal).connect();
        request.withSignal(session.signal).dispatch();
    }, () => { lastSlot = -1; });
}

// ---- A view of part of a store --------------------------------------------

/**
 * A store of one thing chosen from another store's state. Its listeners hear
 * only when the chosen value changes, by Object.is or the comparison given,
 * and getState returns the same value until then. The parent is subscribed to
 * while the view has listeners and at no other time.
 */
function selectArtemisStore(store, select, isEqual) {
    if (store === null || typeof store !== "object" || typeof store.getState !== "function" || typeof store.subscribe !== "function") throw new TypeError("Expected a store");
    if (typeof select !== "function") throw new TypeError("Expected a selector function");
    const same = isEqual === undefined ? Object.is : isEqual;
    if (typeof same !== "function") throw new TypeError("isEqual must be a function");
    const listeners = createListeners(later);
    let has = false, from, chosen, unsubscribe = null;
    const read = () => {
        const state = store.getState();
        if (has && state === from) return false;
        const next = select(state);
        from = state;
        if (has && same(chosen, next)) return false;
        has = true;
        chosen = next;
        return true;
    };
    return Object.freeze({
        getState() {
            read();
            return chosen;
        },
        subscribe(listener) {
            const remove = listeners.add(listener);
            if (unsubscribe === null) {
                read();
                unsubscribe = store.subscribe(() => { if (read()) listeners.notify(); });
            }
            let live = true;
            return () => {
                if (!live) return;
                live = false;
                remove();
                if (listeners.size === 0 && unsubscribe !== null) {
                    const stop = unsubscribe;
                    unsubscribe = null;
                    stop();
                }
            };
        }
    });
}

module.exports = { createArtemisActionStore, createArtemisStreamStore, createArtemisSlotTrackedStore, selectArtemisStore, createArtemisDataPublisher, artemisDataPublisherFromEventTarget, demultiplexArtemisDataPublisher, iterateArtemisDataPublisher, iterateArtemisStore, iterateArtemisSlotTracked, ArtemisReactiveError };

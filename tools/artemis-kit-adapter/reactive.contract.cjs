"use strict";
// Stores, publishers and iterables. Nothing here needs Node: the signals are
// plain objects with the members a React Native signal has, so the file runs
// on Hermes as it is.
const test = require("node:test");
const assert = require("node:assert/strict");
const reactive = require("./reactive-core.js");

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
/** A signal as React Native's is: no reason unless one is set here, no throwIfAborted. */
function controller(keepReason = true) {
    let listeners = [];
    const signal = {
        aborted: false,
        reason: undefined,
        addEventListener(type, listener) { if (type === "abort") listeners.push(listener); },
        removeEventListener(type, listener) { listeners = listeners.filter(each => each !== listener); },
        get listening() { return listeners.length; }
    };
    return { signal, abort(reason) { if (signal.aborted) return; signal.aborted = true; if (keepReason) signal.reason = reason; for (const listener of listeners.slice()) listener(); } };
}
function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}
const outcome = promise => promise.then(value => ({ value }), error => ({ error }));
/** Every state a store passes through, as text. */
function record(store) {
    const seen = [];
    store.subscribe(() => { const { status, data, error } = store.getState(); seen.push(status + ":" + String(data) + ":" + String(error?.message ?? error)); });
    return seen;
}

test("an action store holds the last result while a newer call runs and after it fails", async () => {
    const calls = [];
    const store = reactive.createArtemisActionStore((signal, ...args) => { const call = { signal, args, ...deferred() }; calls.push(call); return call.promise; });
    const seen = record(store);
    assert.deepEqual(store.getState(), { data: undefined, error: undefined, status: "idle" });
    assert.ok(Object.isFrozen(store.getState()) && Object.isFrozen(store));
    assert.throws(() => { "use strict"; store.getState().status = "running"; }, TypeError);
    const first = store.dispatchAsync("a", 1);
    assert.equal(store.getState().status, "running");
    assert.deepEqual(calls[0].args, ["a", 1]);
    assert.equal(calls[0].signal.aborted, false);
    const running = store.getState();
    assert.equal(store.getState(), running);
    calls[0].resolve("one");
    assert.equal(await first, "one");
    assert.deepEqual(store.getState(), { data: "one", error: undefined, status: "success" });
    const second = store.dispatchAsync();
    assert.deepEqual(store.getState(), { data: "one", error: undefined, status: "running" });
    const failure = new Error("no");
    calls[1].reject(failure);
    assert.deepEqual(await outcome(second), { error: failure });
    assert.deepEqual(store.getState(), { data: "one", error: failure, status: "error" });
    // The error stays visible while the retry runs, and goes when it succeeds.
    const third = store.dispatchAsync();
    assert.deepEqual(store.getState(), { data: "one", error: failure, status: "running" });
    calls[2].resolve("three");
    await third;
    assert.deepEqual(seen, ["running:undefined:undefined", "success:one:undefined", "running:one:undefined", "error:one:no", "running:one:no", "success:three:undefined"]);
    // A function that throws instead of returning a promise fails the same way.
    const thrower = reactive.createArtemisActionStore(() => { throw failure; });
    assert.deepEqual(await outcome(thrower.dispatchAsync()), { error: failure });
    assert.equal(thrower.getState().status, "error");
    // dispatch never rejects into nowhere.
    thrower.dispatch();
    await tick();
    assert.throws(() => reactive.createArtemisActionStore(null), TypeError);
    assert.throws(() => store.withSignal({}), TypeError);
});

test("a newer call, a reset and a signal each cancel the call before", async () => {
    const calls = [];
    const store = reactive.createArtemisActionStore(signal => { const call = { signal, ...deferred() }; calls.push(call); return call.promise; });
    const seen = record(store);
    const first = outcome(store.dispatchAsync()), second = store.dispatchAsync();
    assert.equal(calls[0].signal.aborted, true);
    assert.equal(calls[1].signal.aborted, false);
    assert.equal((await first).error.name, "AbortError");
    // The call that was replaced settles later and changes nothing.
    calls[0].resolve("late");
    await tick();
    assert.equal(store.getState().status, "running");
    calls[1].resolve("current");
    assert.equal(await second, "current");
    // A finished call's signal stays as it was until the next call or a reset replaces its result.
    assert.equal(calls[1].signal.aborted, false);
    assert.deepEqual(seen, ["running:undefined:undefined", "success:current:undefined"]);

    const third = outcome(store.dispatchAsync());
    assert.equal(calls[1].signal.aborted, true);
    store.reset();
    assert.deepEqual(store.getState(), { data: undefined, error: undefined, status: "idle" });
    assert.equal(calls[2].signal.aborted, true);
    assert.equal((await third).error.name, "AbortError");
    calls[2].reject(new Error("late"));
    await tick();
    assert.equal(store.getState().status, "idle");
    store.reset();
    assert.equal(seen.length, 4);

    // A caller's signal: aborted before, the function is not called; aborted during, the call fails with the reason.
    const before = controller(), reason = new Error("left the screen");
    before.abort(reason);
    assert.deepEqual(await outcome(store.withSignal(before.signal).dispatchAsync()), { error: reason });
    assert.equal(calls.length, 3);
    assert.deepEqual(store.getState(), { data: undefined, error: reason, status: "error" });
    const during = controller();
    const fourth = outcome(store.withSignal(during.signal).dispatchAsync());
    assert.equal(during.signal.listening, 1);
    during.abort(reason);
    assert.deepEqual(await fourth, { error: reason });
    assert.equal(calls[3].signal.aborted, true);
    assert.equal(during.signal.listening, 0);
    // A signal that keeps no reason, as React Native's does not, gives an AbortError.
    const bare = controller(false);
    const fifth = outcome(store.withSignal(bare.signal).dispatchAsync());
    bare.abort(reason);
    assert.equal((await fifth).error.name, "AbortError");
    // A finished call stops listening to the signal it was given.
    const kept = controller();
    const sixth = store.withSignal(kept.signal).dispatchAsync();
    calls[5].resolve("done");
    await sixth;
    assert.equal(kept.signal.listening, 0);
    kept.abort(reason);
    assert.equal(store.getState().status, "success");
    store.withSignal(kept.signal).dispatch();
    await tick();
    assert.equal(store.getState().status, "error");
});

test("a listener that throws stops nothing, and each subscription is its own", async () => {
    const reported = [];
    const store = reactive.createArtemisActionStore(async value => value, { onListenerError: error => reported.push(error.message) });
    const heard = [];
    const failing = () => { heard.push("failing"); throw new Error("listener broke"); };
    store.subscribe(failing);
    const twice = () => heard.push("twice");
    const endOne = store.subscribe(twice), endTwo = store.subscribe(twice);
    let endLate = null;
    store.subscribe(() => { heard.push("adder"); endLate ??= store.subscribe(() => heard.push("late")); });
    await store.dispatchAsync();
    // The value arrived, the state is a success, and every listener heard both changes.
    assert.equal(store.getState().status, "success");
    assert.deepEqual(heard, ["failing", "twice", "twice", "adder", "failing", "twice", "twice", "adder", "late"]);
    assert.deepEqual(reported, ["listener broke", "listener broke"]);
    endOne();
    endOne();
    heard.length = 0;
    store.reset();
    assert.deepEqual(heard, ["failing", "twice", "adder", "late"]);
    endTwo();
    endLate();
    // A listener removed during a notification is not called in it.
    let endVictim;
    store.subscribe(() => endVictim());
    endVictim = store.subscribe(() => heard.push("victim"));
    heard.length = 0;
    store.dispatch();
    assert.deepEqual(heard, ["failing", "adder"]);
    assert.throws(() => store.subscribe("no"), TypeError);
    assert.throws(() => reactive.createArtemisActionStore(async () => 1, { onListenerError: 1 }), TypeError);
    await tick();
});

test("a data publisher delivers by channel and ends a subscription with its signal", () => {
    const reported = [];
    const publisher = reactive.createArtemisDataPublisher({ onListenerError: error => reported.push(error.message) });
    const heard = [];
    const endA = publisher.on("a", value => heard.push("a1:" + value));
    publisher.on("a", () => { throw new Error("subscriber broke"); });
    publisher.on("a", value => heard.push("a2:" + value));
    publisher.on("b", value => heard.push("b:" + value));
    publisher.publish("a", 1);
    publisher.publish("b", 2);
    publisher.publish("c", 3);
    assert.deepEqual(heard, ["a1:1", "a2:1", "b:2"]);
    assert.deepEqual(reported, ["subscriber broke"]);
    assert.equal(publisher.count("a"), 3);
    endA();
    endA();
    assert.equal(publisher.count("a"), 2);
    const gone = controller(), live = controller();
    gone.abort();
    publisher.on("b", () => heard.push("never"), { signal: gone.signal });
    const endSignalled = publisher.on("b", value => heard.push("signalled:" + value), { signal: live.signal });
    assert.equal(publisher.count("b"), 2);
    heard.length = 0;
    publisher.publish("b", 4);
    live.abort();
    publisher.publish("b", 5);
    assert.deepEqual(heard, ["b:4", "signalled:4", "b:5"]);
    assert.equal(live.signal.listening, 0);
    endSignalled();
    assert.equal(publisher.count("b"), 1);
    assert.equal(publisher.count("none"), 0);
    assert.throws(() => publisher.on("a", null), TypeError);
    assert.throws(() => publisher.on("a", () => {}, { signal: 1 }), TypeError);

    // Over an event target, with no CustomEvent on the host.
    const added = [];
    const target = {
        addEventListener(type, listener, options) { added.push({ type, listener, options }); },
        removeEventListener(type, listener) { const at = added.findIndex(each => each.type === type && each.listener === listener); if (at >= 0) added.splice(at, 1); }
    };
    const wrapped = reactive.artemisDataPublisherFromEventTarget(target), got = [], options = { signal: live.signal };
    const end = wrapped.on("message", (...args) => got.push(args), options);
    assert.equal(added[0].options, options);
    added[0].listener({ type: "message", detail: { slot: 7 } });
    added[0].listener({ type: "message" });
    added[0].listener({ type: "message", detail: undefined });
    assert.deepEqual(got, [[{ slot: 7 }], [], [undefined]]);
    end();
    assert.equal(added.length, 0);
    assert.throws(() => reactive.artemisDataPublisherFromEventTarget({}), TypeError);
    assert.throws(() => wrapped.on("message", 1), TypeError);
});

test("a demultiplexed publisher subscribes to its source only while it has subscribers", () => {
    const source = reactive.createArtemisDataPublisher();
    const split = reactive.demultiplexArtemisDataPublisher(source, "message", message => message.skip ? null : ["subscription:" + message.id, message.value]);
    assert.equal(source.count("message"), 0);
    const heard = [];
    const endOne = split.on("subscription:1", value => heard.push("one:" + value));
    const signalled = controller();
    split.on("subscription:2", value => heard.push("two:" + value), { signal: signalled.signal });
    assert.equal(source.count("message"), 1);
    source.publish("message", { id: 1, value: "a" });
    source.publish("message", { id: 2, value: "b" });
    source.publish("message", { id: 3, value: "c" });
    source.publish("message", { id: 1, value: "d", skip: true });
    assert.deepEqual(heard, ["one:a", "two:b"]);
    endOne();
    endOne();
    assert.equal(source.count("message"), 1);
    signalled.abort();
    assert.equal(source.count("message"), 0);
    assert.equal(signalled.signal.listening, 0);
    source.publish("message", { id: 2, value: "e" });
    // A new subscriber subscribes to the source again.
    split.on("subscription:2", value => heard.push("again:" + value));
    source.publish("message", { id: 2, value: "f" });
    assert.deepEqual(heard, ["one:a", "two:b", "again:f"]);
    const aborted = controller();
    aborted.abort();
    const other = reactive.demultiplexArtemisDataPublisher(source, "other", message => ["x", message]);
    other.on("x", () => {}, { signal: aborted.signal })();
    assert.equal(source.count("other"), 0);
    // A source that refuses the subscription leaves nothing behind.
    const refusing = reactive.demultiplexArtemisDataPublisher({ on() { throw new Error("closed"); } }, "message", () => null);
    assert.throws(() => refusing.on("x", () => {}), /closed/);
    assert.throws(() => refusing.on("x", () => {}), /closed/);
    assert.throws(() => reactive.demultiplexArtemisDataPublisher(null, "m", () => null), TypeError);
    assert.throws(() => reactive.demultiplexArtemisDataPublisher(source, "m", null), TypeError);
});

test("a publisher read as an async iterable keeps order, and ends with the error or the signal", async () => {
    const publisher = reactive.createArtemisDataPublisher(), abort = controller();
    const iterable = reactive.iterateArtemisDataPublisher({ abortSignal: abort.signal, dataChannelName: "data", dataPublisher: publisher, errorChannelName: "error" });
    assert.equal(publisher.count("data"), 1);
    const first = iterable[Symbol.asyncIterator](), second = iterable[Symbol.asyncIterator]();
    assert.equal(first[Symbol.asyncIterator](), first);
    // Nothing is read before an iteration asks for the first time.
    publisher.publish("data", "missed");
    const waiting = [first.next(), first.next()];
    publisher.publish("data", 1);
    publisher.publish("data", 2);
    publisher.publish("data", 3);
    assert.deepEqual(await Promise.all(waiting), [{ done: false, value: 1 }, { done: false, value: 2 }]);
    assert.deepEqual(await first.next(), { done: false, value: 3 });
    // The second iteration starts now and reads from here on.
    const late = second.next();
    publisher.publish("data", 4);
    assert.deepEqual(await late, { done: false, value: 4 });
    assert.deepEqual(await first.next(), { done: false, value: 4 });
    // What was published before an error is read before it.
    const failure = new Error("socket closed");
    publisher.publish("data", 5);
    const pending = outcome(second.next().then(() => second.next()));
    publisher.publish("error", failure);
    publisher.publish("error", new Error("second error"));
    publisher.publish("data", 6);
    assert.deepEqual(await first.next(), { done: false, value: 5 });
    assert.deepEqual(await outcome(first.next()), { error: failure });
    assert.deepEqual(await first.next(), { done: true, value: undefined });
    assert.deepEqual(await pending, { error: failure });
    assert.equal(publisher.count("data"), 0);
    assert.equal(publisher.count("error"), 0);
    // An iteration begun after the error fails at once.
    assert.deepEqual(await outcome(iterable[Symbol.asyncIterator]().next()), { error: failure });

    // The signal ends iterations without an error, after what was already published.
    const stop = controller();
    const other = reactive.iterateArtemisDataPublisher({ abortSignal: stop.signal, dataChannelName: "data", dataPublisher: publisher, errorChannelName: "error" });
    const reader = other[Symbol.asyncIterator](), idle = other[Symbol.asyncIterator]();
    const primed = idle.next();
    publisher.publish("data", "a");
    await primed;
    const asked = reader.next();
    publisher.publish("data", "b");
    await asked;
    publisher.publish("data", "c");
    const open = idle.next().then(() => idle.next()).then(() => idle.next());
    stop.abort();
    assert.deepEqual(await reader.next(), { done: false, value: "c" });
    assert.deepEqual(await reader.next(), { done: true, value: undefined });
    assert.deepEqual(await open, { done: true, value: undefined });
    assert.deepEqual(await other[Symbol.asyncIterator]().next(), { done: true, value: undefined });
    assert.equal(publisher.count("data"), 0);
    assert.equal(stop.signal.listening, 0);
    // A signal aborted beforehand subscribes to nothing.
    const never = reactive.iterateArtemisDataPublisher({ abortSignal: stop.signal, dataChannelName: "data", dataPublisher: publisher, errorChannelName: "error" });
    assert.equal(publisher.count("data"), 0);
    assert.deepEqual(await never[Symbol.asyncIterator]().next(), { done: true, value: undefined });

    // for await, a break that stops reading, and a backlog limit.
    const more = controller();
    const limited = reactive.iterateArtemisDataPublisher({ abortSignal: more.signal, dataChannelName: "data", dataPublisher: publisher, errorChannelName: "error", maxBacklog: 2 });
    const read = [];
    const loop = (async () => { for await (const value of limited) { read.push(value); if (value === "y") break; } })();
    await tick();
    publisher.publish("data", "x");
    publisher.publish("data", "y");
    publisher.publish("data", "z");
    await loop;
    assert.deepEqual(read, ["x", "y"]);
    const slow = limited[Symbol.asyncIterator]();
    const begun = slow.next();
    for (const value of [1, 2, 3, 4]) publisher.publish("data", value);
    assert.deepEqual(await begun, { done: false, value: 1 });
    const overflow = await outcome(slow.next());
    assert.equal(overflow.error.reason, "backlog");
    assert.ok(overflow.error instanceof reactive.ArtemisReactiveError);
    assert.deepEqual(await slow.next(), { done: true, value: undefined });
    const finished = limited[Symbol.asyncIterator]();
    assert.deepEqual(await finished.return("bye"), { done: true, value: "bye" });
    assert.deepEqual(await finished.next(), { done: true, value: undefined });
    more.abort();
    assert.throws(() => reactive.iterateArtemisDataPublisher({ dataChannelName: "d", dataPublisher: publisher, errorChannelName: "e" }), TypeError);
    assert.throws(() => reactive.iterateArtemisDataPublisher({ abortSignal: more.signal, dataChannelName: "d", dataPublisher: {}, errorChannelName: "e" }), TypeError);
    assert.throws(() => reactive.iterateArtemisDataPublisher({ abortSignal: more.signal, dataChannelName: "d", dataPublisher: publisher, errorChannelName: "e", maxBacklog: 0 }), RangeError);
});

test("a stream store follows a publisher through loading, values, errors and reconnection", async () => {
    const opened = [];
    const store = reactive.createArtemisStreamStore({
        createDataPublisher(signal) { const made = { signal, publisher: reactive.createArtemisDataPublisher(), ...deferred() }; opened.push(made); return made.promise; },
        dataChannelName: "notification", errorChannelName: "error"
    });
    const seen = record(store);
    assert.deepEqual(store.getState(), { data: undefined, error: undefined, status: "idle" });
    store.connect();
    assert.equal(store.getState().status, "loading");
    opened[0].resolve(opened[0].publisher);
    await tick();
    assert.equal(opened[0].publisher.count("notification"), 1);
    opened[0].publisher.publish("notification", "a");
    opened[0].publisher.publish("notification", "a");
    opened[0].publisher.publish("notification", "b");
    const failure = new Error("dropped");
    opened[0].publisher.publish("error", failure);
    opened[0].publisher.publish("error", new Error("again"));
    opened[0].publisher.publish("notification", "ignored");
    assert.deepEqual(store.getState(), { data: "b", error: failure, status: "error" });
    assert.equal(opened[0].signal.aborted, true);
    assert.equal(opened[0].publisher.count("notification"), 0);
    assert.equal(opened[0].publisher.count("error"), 0);
    // Reconnecting keeps the value and the error until the stream answers.
    store.connect();
    assert.deepEqual(store.getState(), { data: "b", error: failure, status: "loading" });
    // Connecting again before the first answer abandons the connection in between.
    store.connect();
    assert.equal(opened[1].signal.aborted, true);
    opened[1].resolve(opened[1].publisher);
    opened[2].resolve(opened[2].publisher);
    await tick();
    assert.equal(opened[1].publisher.count("notification"), 0);
    opened[2].publisher.publish("notification", "c");
    assert.deepEqual(store.getState(), { data: "c", error: undefined, status: "loaded" });
    assert.deepEqual(seen, ["loading:undefined:undefined", "loaded:a:undefined", "loaded:b:undefined", "error:b:dropped", "loading:b:dropped", "loaded:c:undefined"]);
    store.reset();
    assert.deepEqual(store.getState(), { data: undefined, error: undefined, status: "idle" });
    assert.equal(opened[2].signal.aborted, true);
    assert.equal(opened[2].publisher.count("notification"), 0);
    opened[2].publisher.publish("notification", "after reset");
    assert.equal(store.getState().status, "idle");

    // A factory that rejects, one that throws, and one that returns its publisher directly.
    const rejecting = reactive.createArtemisStreamStore({ createDataPublisher: () => Promise.reject(failure), dataChannelName: "n", errorChannelName: "e" });
    rejecting.connect();
    await tick();
    assert.deepEqual(rejecting.getState(), { data: undefined, error: failure, status: "error" });
    const throwing = reactive.createArtemisStreamStore({ createDataPublisher() { throw failure; }, dataChannelName: "n", errorChannelName: "e" });
    throwing.connect();
    assert.deepEqual(throwing.getState(), { data: undefined, error: failure, status: "error" });
    const direct = reactive.createArtemisDataPublisher();
    const plain = reactive.createArtemisStreamStore({ createDataPublisher: () => direct, dataChannelName: "n", errorChannelName: "e" });
    // The caller's signal: aborted beforehand, nothing opens; aborted later, the stream ends in an error with the reason.
    const gone = controller(), reason = new Error("unmounted");
    gone.abort(reason);
    plain.withSignal(gone.signal).connect();
    assert.deepEqual(plain.getState(), { data: undefined, error: reason, status: "error" });
    assert.equal(direct.count("n"), 0);
    const live = controller();
    plain.withSignal(live.signal).connect();
    await tick();
    direct.publish("n", 1);
    assert.equal(plain.getState().status, "loaded");
    live.abort(reason);
    assert.deepEqual(plain.getState(), { data: 1, error: reason, status: "error" });
    assert.equal(direct.count("n"), 0);
    assert.equal(live.signal.listening, 0);
    // A connection that ended on its own stops listening to the caller's signal.
    const kept = controller();
    plain.withSignal(kept.signal).connect();
    await tick();
    direct.publish("e", failure);
    assert.equal(kept.signal.listening, 0);
    assert.throws(() => reactive.createArtemisStreamStore({}), TypeError);
    assert.throws(() => reactive.createArtemisStreamStore({ createDataPublisher() {}, iterate() {} }), TypeError);
    assert.throws(() => reactive.createArtemisStreamStore(null), TypeError);
});

test("a stream store reads an async iterable and returns it when the connection ends", async () => {
    const runs = [];
    const store = reactive.createArtemisStreamStore({
        iterate(signal) {
            const run = { signal, returned: 0, steps: [] };
            runs.push(run);
            return {
                [Symbol.asyncIterator]() {
                    return {
                        next() { const step = deferred(); run.steps.push(step); return step.promise; },
                        return() { run.returned++; return Promise.resolve({ done: true, value: undefined }); }
                    };
                }
            };
        }
    });
    store.connect();
    await tick();
    runs[0].steps[0].resolve({ done: false, value: "a" });
    await tick();
    assert.deepEqual(store.getState(), { data: "a", error: undefined, status: "loaded" });
    runs[0].steps[1].resolve({ done: false, value: "b" });
    await tick();
    assert.equal(store.getState().data, "b");
    // A stream that simply ends is an error: the value on screen is no longer being kept current.
    runs[0].steps[2].resolve({ done: true, value: undefined });
    await tick();
    assert.equal(store.getState().status, "error");
    assert.equal(store.getState().error.reason, "closed-without-error");
    assert.equal(store.getState().data, "b");
    store.connect();
    await tick();
    const failure = new Error("broke");
    runs[1].steps[0].reject(failure);
    await tick();
    assert.deepEqual(store.getState(), { data: "b", error: failure, status: "error" });
    store.connect();
    await tick();
    store.reset();
    assert.equal(runs[2].signal.aborted, true);
    assert.equal(runs[2].returned, 1);
    runs[2].steps[0].resolve({ done: false, value: "late" });
    await tick();
    assert.equal(store.getState().status, "idle");
    // Read through the package's own iterable.
    const publisher = reactive.createArtemisDataPublisher();
    const piped = reactive.createArtemisStreamStore({ iterate: signal => reactive.iterateArtemisDataPublisher({ abortSignal: signal, dataChannelName: "d", dataPublisher: publisher, errorChannelName: "e" }) });
    piped.connect();
    await tick();
    publisher.publish("d", 42);
    await tick();
    assert.equal(piped.getState().data, 42);
    piped.reset();
    assert.equal(publisher.count("d"), 0);
});

test("a store read as an async iterable yields the latest value and ends with the store's error", async () => {
    const publisher = reactive.createArtemisDataPublisher();
    const store = reactive.createArtemisStreamStore({ createDataPublisher: () => publisher, dataChannelName: "d", errorChannelName: "e" });
    store.connect();
    await tick();
    publisher.publish("d", 1);
    const stop = controller();
    const iterator = reactive.iterateArtemisStore(store, stop.signal)[Symbol.asyncIterator]();
    // The value already loaded is the first one read.
    assert.deepEqual(await iterator.next(), { done: false, value: 1 });
    publisher.publish("d", 2);
    publisher.publish("d", 3);
    assert.deepEqual(await iterator.next(), { done: false, value: 3 });
    const waiting = iterator.next();
    assert.equal((await outcome(iterator.next())).error.reason, "busy");
    publisher.publish("d", 4);
    assert.deepEqual(await waiting, { done: false, value: 4 });
    const failure = new Error("stream failed");
    publisher.publish("d", 5);
    publisher.publish("e", failure);
    assert.deepEqual(await outcome(iterator.next()), { error: failure });
    assert.deepEqual(await iterator.next(), { done: true, value: undefined });
    assert.equal(stop.signal.listening, 0);

    // Only values the filter passes; the signal ends a waiting read.
    store.connect();
    await tick();
    const even = reactive.iterateArtemisStore(store, stop.signal, value => value % 2 === 0)[Symbol.asyncIterator]();
    const next = even.next();
    publisher.publish("d", 7);
    publisher.publish("d", 8);
    assert.deepEqual(await next, { done: false, value: 8 });
    const last = even.next();
    stop.abort();
    assert.deepEqual(await last, { done: true, value: undefined });
    assert.deepEqual(await reactive.iterateArtemisStore(store, stop.signal)[Symbol.asyncIterator]().next(), { done: true, value: undefined });
    // An error state that holds no error still ends the iteration with one.
    let state = { status: "error", data: undefined, error: undefined };
    const empty = reactive.iterateArtemisStore({ getState: () => state, subscribe: () => () => {} }, controller().signal)[Symbol.asyncIterator]();
    assert.equal((await outcome(empty.next())).error.reason, "closed-without-error");
    // return ends a waiting read and the subscription.
    let subscribed = 0;
    state = { status: "loading" };
    const quiet = reactive.iterateArtemisStore({ getState: () => state, subscribe: () => { subscribed++; return () => { subscribed--; }; } }, controller().signal)[Symbol.asyncIterator]();
    const held = quiet.next();
    assert.equal(subscribed, 1);
    assert.deepEqual(await quiet.return("x"), { done: true, value: "x" });
    assert.deepEqual(await held, { done: true, value: undefined });
    assert.equal(subscribed, 0);
    assert.throws(() => reactive.iterateArtemisStore(store), TypeError);
    assert.throws(() => reactive.iterateArtemisStore({}, stop.signal), TypeError);
    assert.throws(() => reactive.iterateArtemisStore(store, stop.signal, 1), TypeError);
});

test("a slot-tracked store never lets an older answer replace a newer one", async () => {
    const request = [], publisher = reactive.createArtemisDataPublisher();
    let requestStores = 0;
    const make = () => reactive.createArtemisSlotTrackedStore({
        initialValueSource: { reactiveStore() { requestStores++; return reactive.createArtemisActionStore(() => { const call = deferred(); request.push(call); return call.promise; }); } },
        initialValueMapper: value => "fetched " + value,
        streamSource: () => reactive.createArtemisStreamStore({ createDataPublisher: () => publisher, dataChannelName: "n", errorChannelName: "e" }),
        streamValueMapper: value => "notified " + value
    });
    const store = make();
    const seen = [];
    store.subscribe(() => { const { status, data, error } = store.getState(); seen.push(status + ":" + (data ? data.context.slot + " " + data.value : data) + ":" + (error?.message ?? error)); });
    store.connect();
    assert.equal(store.getState().status, "loading");
    await tick();
    // The notification comes first, then the request answers from an older slot.
    publisher.publish("n", { context: { slot: 12n }, value: "B" });
    assert.deepEqual(store.getState().data, { context: { slot: 12n }, value: "notified B" });
    request[0].resolve({ context: { slot: 11n }, value: "A" });
    await tick();
    assert.equal(store.getState().data.value, "notified B");
    // The same slot is not older: the later answer of the two is kept.
    publisher.publish("n", { context: { slot: 12n }, value: "B2" });
    publisher.publish("n", { context: { slot: 13 }, value: "C" });
    publisher.publish("n", { context: { slot: 12n }, value: "stale" });
    assert.deepEqual(store.getState().data, { context: { slot: 13 }, value: "notified C" });
    const failure = new Error("subscription dropped");
    publisher.publish("e", failure);
    assert.equal(store.getState().status, "error");
    assert.equal(store.getState().error, failure);
    assert.equal(publisher.count("n"), 0);
    // Reconnecting: an older answer brings the held value back as loaded, a newer one replaces it.
    store.connect();
    await tick();
    assert.equal(store.getState().status, "loading");
    request[1].resolve({ context: { slot: 12n }, value: "old" });
    await tick();
    assert.deepEqual(store.getState(), { data: store.getState().data, error: undefined, status: "loaded" });
    assert.equal(store.getState().data.value, "notified C");
    publisher.publish("n", { context: { slot: 14n }, value: "D" });
    assert.deepEqual(seen, ["loading:undefined:undefined", "loaded:12 notified B:undefined", "loaded:12 notified B2:undefined", "loaded:13 notified C:undefined",
        "error:13 notified C:subscription dropped", "loading:13 notified C:subscription dropped", "loaded:13 notified C:undefined", "loaded:14 notified D:undefined"]);
    // Reset forgets the slot, so a lower one is accepted afterwards.
    store.reset();
    assert.equal(publisher.count("n"), 0);
    store.connect();
    await tick();
    request[2].resolve({ context: { slot: 3 }, value: "fresh" });
    await tick();
    assert.deepEqual(store.getState().data, { context: { slot: 3 }, value: "fetched fresh" });
    assert.equal(requestStores, 3);

    // The request failing fails the store and ends the subscription; so does a mapper that throws.
    const failing = make();
    failing.connect();
    await tick();
    request[3].reject(failure);
    await tick();
    assert.deepEqual(failing.getState(), { data: undefined, error: failure, status: "error" });
    assert.equal(publisher.count("n"), 1);
    const mapped = reactive.createArtemisSlotTrackedStore({
        initialValueSource: () => reactive.createArtemisActionStore(async () => ({ context: { slot: 1 }, value: 1 })),
        initialValueMapper() { throw failure; },
        streamSource: () => reactive.createArtemisStreamStore({ createDataPublisher: () => reactive.createArtemisDataPublisher(), dataChannelName: "n", errorChannelName: "e" }),
        streamValueMapper: value => value
    });
    mapped.connect();
    await tick();
    assert.equal(mapped.getState().error, failure);
    // The caller's signal reaches both sources.
    const stop = controller(), reason = new Error("gone");
    const signalled = make();
    signalled.withSignal(stop.signal).connect();
    await tick();
    stop.abort(reason);
    assert.deepEqual(signalled.getState(), { data: undefined, error: reason, status: "error" });
    assert.equal(publisher.count("n"), 1);
    const wrong = reactive.createArtemisSlotTrackedStore({ initialValueSource: 1, initialValueMapper: x => x, streamSource: 1, streamValueMapper: x => x });
    wrong.connect();
    assert.ok(wrong.getState().error instanceof TypeError);
    assert.throws(() => reactive.createArtemisSlotTrackedStore({ initialValueSource: make, streamSource: make }), TypeError);
    assert.throws(() => reactive.createArtemisSlotTrackedStore(null), TypeError);
});

test("a view of a store notifies only when what it chose changes", async () => {
    const publisher = reactive.createArtemisDataPublisher();
    let parentListeners = 0;
    const inner = reactive.createArtemisStreamStore({ createDataPublisher: () => publisher, dataChannelName: "d", errorChannelName: "e" });
    const parent = { getState: inner.getState, subscribe(listener) { parentListeners++; const end = inner.subscribe(listener); return () => { parentListeners--; end(); }; } };
    let selections = 0;
    const lamports = reactive.selectArtemisStore(parent, state => { selections++; return state.data?.lamports; });
    assert.equal(lamports.getState(), undefined);
    assert.equal(parentListeners, 0);
    const heard = [];
    const end = lamports.subscribe(() => heard.push(lamports.getState())), endOther = lamports.subscribe(() => {});
    assert.equal(parentListeners, 1);
    inner.connect();
    await tick();
    publisher.publish("d", { lamports: 5n, owner: "a" });
    publisher.publish("d", { lamports: 5n, owner: "b" });
    publisher.publish("d", { lamports: 6n, owner: "b" });
    assert.deepEqual(heard, [5n, 6n]);
    // Reading again without a change runs no selector.
    const before = selections;
    lamports.getState();
    lamports.getState();
    assert.equal(selections, before);
    end();
    end();
    assert.equal(parentListeners, 1);
    endOther();
    assert.equal(parentListeners, 0);
    // Unsubscribed, it still reads the parent on demand.
    publisher.publish("d", { lamports: 9n, owner: "b" });
    assert.equal(lamports.getState(), 9n);
    // A comparison keeps the same object while its contents are equal.
    const pair = reactive.selectArtemisStore(parent, state => ({ lamports: state.data?.lamports }), (a, b) => a.lamports === b.lamports);
    const held = pair.getState(), changes = [];
    pair.subscribe(() => changes.push(pair.getState()));
    publisher.publish("d", { lamports: 9n, owner: "c" });
    assert.equal(pair.getState(), held);
    publisher.publish("d", { lamports: 10n, owner: "c" });
    assert.notEqual(pair.getState(), held);
    assert.deepEqual(changes, [{ lamports: 10n }]);
    assert.throws(() => reactive.selectArtemisStore({}, x => x), TypeError);
    assert.throws(() => reactive.selectArtemisStore(parent, null), TypeError);
    assert.throws(() => reactive.selectArtemisStore(parent, x => x, 1), TypeError);
});

test("without an AbortController the signal handed out still aborts and tells its listeners", async () => {
    const saved = globalThis.AbortController;
    globalThis.AbortController = undefined;
    try {
        let seen;
        const store = reactive.createArtemisActionStore(signal => { seen = signal; return new Promise(() => {}); });
        const pending = outcome(store.dispatchAsync());
        let told = 0;
        const listener = () => told++, removed = () => told += 10;
        seen.addEventListener("abort", listener);
        seen.addEventListener("abort", removed);
        seen.removeEventListener("abort", removed);
        assert.equal(seen.aborted, false);
        seen.throwIfAborted();
        store.reset();
        assert.equal(seen.aborted, true);
        assert.equal(seen.reason.name, "AbortError");
        assert.throws(() => seen.throwIfAborted(), { name: "AbortError" });
        assert.equal(told, 1);
        seen.addEventListener("abort", listener);
        assert.equal((await pending).error.name, "AbortError");
        // A publisher subscription made with that signal ends with it.
        const publisher = reactive.createArtemisDataPublisher();
        const stream = reactive.createArtemisStreamStore({ createDataPublisher: () => publisher, dataChannelName: "d", errorChannelName: "e" });
        stream.connect();
        await tick();
        assert.equal(publisher.count("d"), 1);
        stream.reset();
        assert.equal(publisher.count("d"), 0);
    } finally {
        globalThis.AbortController = saved;
    }
});

test("what is handed in is checked, one member at a time", async () => {
    const signal = controller().signal, publisher = reactive.createArtemisDataPublisher();
    const store = reactive.createArtemisStreamStore({ createDataPublisher: () => publisher, dataChannelName: "d", errorChannelName: "e" });
    const noop = () => {};
    // A signal must be an object that can be listened to and stopped listening to.
    for (const bad of [null, 1, "signal", { addEventListener: noop }, { removeEventListener: noop }]) {
        assert.throws(() => store.withSignal(bad), TypeError);
        assert.throws(() => publisher.on("d", noop, { signal: bad }), TypeError);
        assert.throws(() => reactive.iterateArtemisStore(store, bad), TypeError);
        assert.throws(() => reactive.iterateArtemisDataPublisher({ abortSignal: bad, dataChannelName: "d", dataPublisher: publisher, errorChannelName: "e" }), TypeError);
        assert.throws(() => reactive.demultiplexArtemisDataPublisher(publisher, "d", noop).on("x", noop, { signal: bad }), TypeError);
        assert.throws(() => reactive.createArtemisActionStore(noop).withSignal(bad), TypeError);
    }
    // A store must have both of its functions.
    for (const bad of [null, 1, { getState: noop }, { subscribe: noop }]) {
        assert.throws(() => reactive.iterateArtemisStore(bad, signal), TypeError);
        assert.throws(() => reactive.selectArtemisStore(bad, noop), TypeError);
        for (const source of [bad, () => bad, { reactiveStore: () => bad }]) {
            const tracked = reactive.createArtemisSlotTrackedStore({ initialValueSource: source, initialValueMapper: noop, streamSource: () => store, streamValueMapper: noop });
            tracked.connect();
            assert.ok(tracked.getState().error instanceof TypeError);
        }
    }
    for (const bad of [null, 1, {}]) {
        assert.throws(() => reactive.demultiplexArtemisDataPublisher(bad, "d", noop), TypeError);
        assert.throws(() => reactive.iterateArtemisDataPublisher({ abortSignal: signal, dataChannelName: "d", dataPublisher: bad, errorChannelName: "e" }), TypeError);
    }
    for (const bad of [null, 1, { addEventListener: noop }, { removeEventListener: noop }]) assert.throws(() => reactive.artemisDataPublisherFromEventTarget(bad), TypeError);
    for (const bad of [null, 1, "options"]) {
        assert.throws(() => reactive.createArtemisActionStore(noop, bad), TypeError);
        assert.throws(() => reactive.createArtemisDataPublisher(bad), TypeError);
        assert.throws(() => reactive.createArtemisStreamStore(bad), TypeError);
        assert.throws(() => reactive.createArtemisSlotTrackedStore(bad), TypeError);
    }
    assert.throws(() => reactive.createArtemisSlotTrackedStore({ initialValueSource: noop, initialValueMapper: noop, streamSource: noop }), TypeError);
    assert.throws(() => reactive.createArtemisSlotTrackedStore({ initialValueSource: noop, streamValueMapper: noop, streamSource: noop }), TypeError);
    for (const bad of [0, -1, 1.5, "2"]) assert.throws(() => reactive.iterateArtemisDataPublisher({ abortSignal: signal, dataChannelName: "d", dataPublisher: publisher, errorChannelName: "e", maxBacklog: bad }), RangeError);
    // A backlog of one holds one value and fails on the second.
    const one = reactive.iterateArtemisDataPublisher({ abortSignal: signal, dataChannelName: "d", dataPublisher: publisher, errorChannelName: "e", maxBacklog: 1 })[Symbol.asyncIterator]();
    const first = one.next();
    publisher.publish("d", "a");
    publisher.publish("d", "b");
    assert.deepEqual(await first, { done: false, value: "a" });
    assert.deepEqual(await one.next(), { done: false, value: "b" });
    const waiting = one.next();
    publisher.publish("d", "c");
    publisher.publish("d", "d");
    publisher.publish("d", "e");
    assert.deepEqual(await waiting, { done: false, value: "c" });
    assert.equal((await outcome(one.next())).error.reason, "backlog");
    // An event that is nothing at all reaches the subscriber as no value.
    let listener;
    const got = [];
    reactive.artemisDataPublisherFromEventTarget({ addEventListener(type, each) { listener = each; }, removeEventListener: noop }).on("x", (...args) => got.push(args.length));
    listener(null);
    listener(undefined);
    listener("text");
    assert.deepEqual(got, [0, 0, 0]);
});

test("what a store keeps: its value under a refused connection, and no error once a value arrives", async () => {
    const publisher = reactive.createArtemisDataPublisher();
    const stream = reactive.createArtemisStreamStore({ createDataPublisher: () => publisher, dataChannelName: "d", errorChannelName: "e" });
    stream.connect();
    await tick();
    publisher.publish("d", "held");
    const gone = controller(), reason = new Error("gone");
    gone.abort(reason);
    stream.withSignal(gone.signal).connect();
    assert.deepEqual(stream.getState(), { data: "held", error: reason, status: "error" });
    // An action that fails by itself leaves its signal alone; a failed action's last value stays under a refused call.
    const calls = [];
    const action = reactive.createArtemisActionStore(signal => { const call = { signal, ...deferred() }; calls.push(call); return call.promise; });
    const first = action.dispatchAsync();
    calls[0].resolve("kept");
    await first;
    const second = outcome(action.dispatchAsync());
    calls[1].reject(new Error("failed"));
    await second;
    assert.equal(calls[1].signal.aborted, false);
    assert.deepEqual(await outcome(action.withSignal(gone.signal).dispatchAsync()), { error: reason });
    assert.deepEqual(action.getState(), { data: "kept", error: reason, status: "error" });
    assert.equal(calls[1].signal.aborted, true);
    const thrower = reactive.createArtemisActionStore(signal => { calls.push({ signal }); throw new Error("threw"); });
    await outcome(thrower.dispatchAsync());
    assert.equal(calls[2].signal.aborted, false);
    // A tracked store's error goes when a newer answer arrives while it reconnects.
    const request = [];
    const tracked = reactive.createArtemisSlotTrackedStore({
        initialValueSource: () => reactive.createArtemisActionStore(() => { const call = deferred(); request.push(call); return call.promise; }),
        initialValueMapper: value => value,
        streamSource: () => reactive.createArtemisStreamStore({ createDataPublisher: () => publisher, dataChannelName: "n", errorChannelName: "e" }),
        streamValueMapper: value => value
    });
    tracked.connect();
    await tick();
    publisher.publish("n", { context: { slot: 1 }, value: "a" });
    publisher.publish("e", new Error("dropped"));
    assert.equal(tracked.getState().status, "error");
    tracked.connect();
    await tick();
    assert.equal(tracked.getState().error.message, "dropped");
    publisher.publish("n", { context: { slot: 2 }, value: "b" });
    assert.deepEqual(tracked.getState(), { data: { context: { slot: 2 }, value: "b" }, error: undefined, status: "loaded" });
    // Aborting twice, and ending a subscription twice, do nothing the second time.
    const twice = controller();
    let ended = 0;
    const counted = { getState: stream.getState, subscribe(listener) { const end = stream.subscribe(listener); return () => { ended++; end(); }; } };
    const view = reactive.selectArtemisStore(counted, state => state.status);
    const end = view.subscribe(() => {});
    end();
    end();
    assert.equal(ended, 1);
    stream.connect();
    await tick();
    publisher.publish("d", "again");
    const iterator = reactive.iterateArtemisStore(counted, twice.signal)[Symbol.asyncIterator]();
    assert.deepEqual(await iterator.next(), { done: false, value: "again" });
    await iterator.return();
    await iterator.return();
    assert.equal(ended, 2);
    assert.deepEqual(await iterator.next(), { done: true, value: undefined });
});

// ---- One request and one subscription as an iterable -----------------------

/** A subscription that is fed by hand, and a request answered by hand, each remembering how it was used. */
function sources() {
    const waiting = [], items = [], answer = deferred();
    const used = { sent: 0, subscribed: 0, returned: 0, signals: [] };
    let ended = false, failure = null;
    const finish = () => { while (waiting.length !== 0) waiting.shift().resolve({ done: true, value: undefined }); };
    const iterator = {
        next() {
            if (items.length !== 0) return Promise.resolve({ done: false, value: items.shift() });
            if (failure !== null) return Promise.reject(failure.error);
            if (ended) return Promise.resolve({ done: true, value: undefined });
            return new Promise((resolve, reject) => { waiting.push({ resolve, reject }); });
        },
        return() { used.returned++; ended = true; finish(); return Promise.resolve({ done: true, value: undefined }); }
    };
    return {
        used, answer,
        notify(slot, value) {
            const item = { context: { slot }, value };
            if (waiting.length !== 0) waiting.shift().resolve({ done: false, value: item }); else items.push(item);
        },
        end() { ended = true; finish(); },
        fail(error) { failure = { error }; while (waiting.length !== 0) waiting.shift().reject(error); },
        input(signal, extra) {
            return {
                abortSignal: signal,
                rpcRequest: { send(options) { used.sent++; used.signals.push(options.abortSignal); return answer.promise; } },
                rpcValueMapper: value => "read:" + value,
                rpcSubscriptionRequest: { subscribe(options) { used.subscribed++; used.signals.push(options.abortSignal); return Promise.resolve({ [Symbol.asyncIterator]: () => iterator }); } },
                rpcSubscriptionValueMapper: value => "told:" + value,
                ...extra
            };
        }
    };
}
const slotted = (slot, value) => ({ context: { slot }, value });

test("a request and a subscription are read as one iterable that never goes back in time", async () => {
    const source = sources(), abort = controller();
    const values = reactive.iterateArtemisSlotTracked(source.input(abort.signal));
    assert.equal(values[Symbol.asyncIterator](), values);
    // Like a generator, nothing is asked of either source until a value is asked for.
    await tick();
    assert.deepEqual([source.used.sent, source.used.subscribed], [0, 0]);
    const first = values.next();
    assert.deepEqual([source.used.sent, source.used.subscribed], [1, 1]);
    assert.equal(source.used.signals[0], source.used.signals[1]);
    assert.notEqual(source.used.signals[0], abort.signal);

    source.notify(7n, "a");
    assert.deepEqual(await first, { done: false, value: slotted(7n, "told:a") });
    // The request answers late with an older slot: it is dropped, and its mapper is not run for it.
    source.answer.resolve(slotted(5n, "old"));
    source.notify(7n, "b");
    source.notify(6n, "stale");
    source.notify(9n, "c");
    assert.deepEqual(await values.next(), { done: false, value: slotted(7n, "told:b") });
    assert.deepEqual(await values.next(), { done: false, value: slotted(9n, "told:c") });
    // Both sources done is the end, and the end is final.
    const last = values.next();
    source.end();
    assert.deepEqual(await last, { done: true, value: undefined });
    assert.deepEqual(await values.next(), { done: true, value: undefined });
    assert.equal(source.used.signals[0].aborted, true);
    assert.equal(abort.signal.listening, 0);

    // The request first: its value leads, and a notification from before it is dropped.
    const again = sources();
    const more = reactive.iterateArtemisSlotTracked(again.input(controller().signal));
    const head = more.next();
    again.answer.resolve(slotted(5, "now"));
    assert.deepEqual(await head, { done: false, value: slotted(5, "read:now") });
    again.notify(4, "before");
    again.notify(5, "same");
    assert.deepEqual(await more.next(), { done: false, value: slotted(5, "told:same") });
    // The request has answered, so the subscription ending is the end.
    again.end();
    assert.deepEqual(await more.next(), { done: true, value: undefined });

    // The subscription ends before the request has answered: the answer is still waited for and read, and then it is the end.
    const early = sources();
    const tail = reactive.iterateArtemisSlotTracked(early.input(controller().signal));
    const only = tail.next();
    await tick();
    early.end();
    await tick();
    assert.equal(early.used.signals[0].aborted, false);
    early.answer.resolve(slotted(3, "late"));
    assert.deepEqual(await only, { done: false, value: slotted(3, "read:late") });
    assert.deepEqual(await tail.next(), { done: true, value: undefined });
    assert.equal(early.used.signals[0].aborted, true);
});

test("the iterable ends without an error when its signal aborts or its reader leaves", async () => {
    // Aborted before the first read: nothing is sent.
    const never = sources(), gone = controller();
    gone.abort();
    assert.deepEqual(await reactive.iterateArtemisSlotTracked(never.input(gone.signal)).next(), { done: true, value: undefined });
    assert.deepEqual([never.used.sent, never.used.subscribed], [0, 0]);

    // Aborted while waiting: the read ends, both sources are told, and the subscription is released.
    const source = sources(), abort = controller();
    const values = reactive.iterateArtemisSlotTracked(source.input(abort.signal));
    const waitingRead = values.next();
    await tick();
    abort.abort(new Error("left the screen"));
    assert.deepEqual(await waitingRead, { done: true, value: undefined });
    assert.equal(source.used.signals[0].aborted, true);
    assert.equal(source.used.returned, 1);
    assert.equal(abort.signal.listening, 0);
    // What arrives afterwards goes nowhere.
    source.notify(9, "late");
    source.answer.resolve(slotted(9, "late"));
    await tick();
    assert.deepEqual(await values.next(), { done: true, value: undefined });

    // What was already waiting to be read when the signal aborted is still read.
    const full = sources(), stop = controller();
    const held = reactive.iterateArtemisSlotTracked(full.input(stop.signal));
    const one = held.next();
    full.notify(1, "a");
    full.notify(2, "b");
    await one;
    await tick();
    stop.abort();
    assert.deepEqual(await held.next(), { done: false, value: slotted(2, "told:b") });
    assert.deepEqual(await held.next(), { done: true, value: undefined });

    // The reader leaves: return() ends it at once and drops what was waiting.
    const left = sources(), open = controller();
    const reading = reactive.iterateArtemisSlotTracked(left.input(open.signal));
    const start = reading.next();
    left.notify(1, "a");
    left.notify(2, "b");
    await start;
    await tick();
    assert.deepEqual(await reading.return("bye"), { done: true, value: "bye" });
    assert.equal(left.used.signals[0].aborted, true);
    assert.equal(left.used.returned, 1);
    assert.equal(open.signal.listening, 0);
    assert.deepEqual(await reading.next(), { done: true, value: undefined });
    // A subscription that opens only after the reader has left is not read.
    let opened = 0, openLate;
    const slowly = reactive.iterateArtemisSlotTracked(sources().input(controller().signal, {
        rpcSubscriptionRequest: { subscribe: () => new Promise(resolve => { openLate = () => resolve({ [Symbol.asyncIterator]() { opened++; return { next: () => new Promise(() => {}) }; } }); }) }
    }));
    const unanswered = slowly.next();
    await tick();
    await slowly.return();
    openLate();
    await tick();
    assert.equal(opened, 0);
    assert.deepEqual(await unanswered, { done: true, value: undefined });
    // Leaving before the first read means nothing is ever sent.
    const unused = sources();
    const quiet = reactive.iterateArtemisSlotTracked(unused.input(controller().signal));
    await quiet.return();
    assert.deepEqual(await quiet.next(), { done: true, value: undefined });
    assert.deepEqual([unused.used.sent, unused.used.subscribed], [0, 0]);
    // for await leaves the same way.
    const looped = sources(), loop = controller();
    const seen = [];
    const feeding = (async () => { await tick(); looped.notify(1, "a"); await tick(); looped.notify(2, "b"); })();
    for await (const item of reactive.iterateArtemisSlotTracked(looped.input(loop.signal))) {
        seen.push(item.value);
        if (seen.length === 2) break;
    }
    await feeding;
    assert.deepEqual(seen, ["told:a", "told:b"]);
    assert.equal(looped.used.signals[0].aborted, true);
    assert.equal(loop.signal.listening, 0);
});

test("a failure of either source ends the iterable with it, after what arrived before", async () => {
    // The subscription fails with two values unread: they are read first, then the error, then nothing.
    const source = sources(), abort = controller();
    const values = reactive.iterateArtemisSlotTracked(source.input(abort.signal));
    const first = values.next();
    source.notify(1, "a");
    await first;
    source.notify(2, "b");
    source.notify(3, "c");
    await tick();
    const dropped = new Error("socket closed");
    source.fail(dropped);
    await tick();
    assert.equal(source.used.signals[0].aborted, true);
    assert.equal(abort.signal.listening, 0);
    assert.deepEqual(await values.next(), { done: false, value: slotted(2, "told:b") });
    assert.deepEqual(await values.next(), { done: false, value: slotted(3, "told:c") });
    assert.deepEqual(await outcome(values.next()), { error: dropped });
    assert.deepEqual(await values.next(), { done: true, value: undefined });

    // The request fails while a read waits.
    const failing = sources();
    const reading = reactive.iterateArtemisSlotTracked(failing.input(controller().signal));
    const waitingRead = outcome(reading.next());
    const refused = new Error("429");
    failing.answer.reject(refused);
    assert.deepEqual(await waitingRead, { error: refused });
    assert.equal(failing.used.returned, 1);

    // A mapper that throws, a source that throws at once, and one that hands back no iterable are failures like any other.
    const thrown = new Error("cannot map");
    for (const extra of [
        { rpcSubscriptionValueMapper() { throw thrown; } },
        { rpcRequest: { send() { throw thrown; } } },
        { rpcSubscriptionRequest: { subscribe() { throw thrown; } } },
        { rpcSubscriptionRequest: { subscribe: () => Promise.reject(thrown) } }
    ]) {
        const each = sources(), signal = controller();
        const iterable = reactive.iterateArtemisSlotTracked(each.input(signal.signal, extra));
        const read = outcome(iterable.next());
        each.notify(1, "a");
        assert.deepEqual(await read, { error: thrown });
        assert.equal(signal.signal.listening, 0);
    }
    const noIterable = sources();
    const broken = reactive.iterateArtemisSlotTracked(noIterable.input(controller().signal, { rpcSubscriptionRequest: { subscribe: () => Promise.resolve({}) } }));
    assert.ok((await outcome(broken.next())).error instanceof TypeError);
    const mapped = sources();
    const requestMapper = reactive.iterateArtemisSlotTracked(mapped.input(controller().signal, { rpcValueMapper() { throw thrown; } }));
    const pendingRead = outcome(requestMapper.next());
    mapped.answer.resolve(slotted(1, "x"));
    assert.deepEqual(await pendingRead, { error: thrown });

    // A reader that falls further behind than it allowed is told so.
    const flood = sources();
    const bounded = reactive.iterateArtemisSlotTracked(flood.input(controller().signal, { maxBacklog: 2 }));
    const head = bounded.next();
    for (let slot = 1; slot <= 4; slot++) flood.notify(slot, "v" + slot);
    assert.deepEqual(await head, { done: false, value: slotted(1, "told:v1") });
    await tick();
    const behind = await outcome(bounded.next());
    assert.ok(behind.error instanceof reactive.ArtemisReactiveError);
    assert.equal(behind.error.reason, "backlog");
    assert.equal(flood.used.signals[0].aborted, true);
});

test("what the slot-tracked iterable is given is checked before anything is sent", () => {
    const good = () => sources().input(controller().signal);
    assert.throws(() => reactive.iterateArtemisSlotTracked(null), TypeError);
    assert.throws(() => reactive.iterateArtemisSlotTracked({ ...good(), abortSignal: undefined }), TypeError);
    assert.throws(() => reactive.iterateArtemisSlotTracked({ ...good(), abortSignal: {} }), TypeError);
    for (const key of ["rpcRequest", "rpcSubscriptionRequest", "rpcValueMapper", "rpcSubscriptionValueMapper"]) {
        for (const bad of [undefined, null, 5, {}]) assert.throws(() => reactive.iterateArtemisSlotTracked({ ...good(), [key]: bad }), TypeError, key);
    }
    for (const maxBacklog of [0, -1, 1.5, NaN, "2"]) assert.throws(() => reactive.iterateArtemisSlotTracked({ ...good(), maxBacklog }), RangeError);
});

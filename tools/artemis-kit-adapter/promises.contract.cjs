"use strict";
// The race, the abortable promise and pipe. Nothing here needs Node, so the
// file runs on Hermes as it is; upstream.contract.mjs runs the same cases
// against Kit's @solana/promises and @solana/functional.
const test = require("node:test");
const assert = require("node:assert/strict");
const { artemisSafeRace, getArtemisAbortablePromise, isArtemisAbortError } = require("./promises-core.js");
const { artemisPipe } = require("./functional-core.js");

const outcome = promise => Promise.resolve(promise).then(value => ({ value }), error => ({ error }));
const later = (ms, value) => new Promise(resolve => setTimeout(() => resolve(value), ms));
const never = () => new Promise(() => {});
/** A signal that counts its listeners, shaped like React Native's, which has no `reason` unless one is set. */
function countingSignal(reason) {
    const listeners = new Set();
    return {
        aborted: false, reason: undefined, added: 0, removed: 0,
        get listening() { return listeners.size; },
        addEventListener(type, listener) { assert.equal(type, "abort"); this.added++; listeners.add(listener); },
        removeEventListener(type, listener) { assert.equal(type, "abort"); if (listeners.delete(listener)) this.removed++; },
        abort() {
            this.aborted = true;
            if (reason !== undefined) this.reason = reason;
            for (const listener of [...listeners]) listener.call(this, { type: "abort" });
        }
    };
}

test("the race settles as Promise.race does", async () => {
    assert.equal(await artemisSafeRace([later(30, "slow"), later(1, "fast")]), "fast");
    assert.deepEqual(await outcome(artemisSafeRace([never(), Promise.reject(new RangeError("no"))])), { error: new RangeError("no") });
    // A value that is not an object enters as a resolved promise.
    assert.equal(await artemisSafeRace([never(), 7]), 7);
    assert.equal(await artemisSafeRace([never(), null]), null);
    // Thenables and plain objects are contenders like promises.
    assert.equal(await artemisSafeRace([{ then: resolve => resolve("thenable") }]), "thenable");
    const plain = { x: 1 };
    assert.equal(await artemisSafeRace([plain]), plain);
    // The first to settle wins among values ready at the same time, in the order given.
    assert.equal(await artemisSafeRace([Promise.resolve("first"), Promise.resolve("second")]), "first");
    // An empty race never settles, as Promise.race([]) does not.
    assert.equal(await Promise.race([artemisSafeRace([]), later(20, "still waiting")]), "still waiting");
    // Any iterable of contenders, a generator's included.
    assert.equal(await artemisSafeRace(new Set([never(), later(1, "from a set")])), "from a set");
    assert.equal(await artemisSafeRace((function* () { yield never(); yield later(1, "from a generator"); })()), "from a generator");
    // What cannot be iterated is a rejection, as Kit's async race makes it, never a throw.
    for (const entrants of [5, null, undefined, { length: 2 }]) {
        const race = artemisSafeRace(entrants);
        const { error } = await outcome(race);
        assert.ok(error instanceof TypeError, String(entrants));
    }
});

test("one contender serves many races, finished or not", async () => {
    let release;
    const shared = new Promise(resolve => { release = resolve; });
    // Ten thousand races with a partner that wins: each settles with its own partner.
    for (let i = 0; i < 10000; i++) assert.equal(await artemisSafeRace([shared, Promise.resolve(i)]), i);
    // Races still waiting on the shared contender are all settled by it.
    const waiting = Array.from({ length: 50 }, (_, i) => artemisSafeRace([shared, i % 2 ? never() : later(1000, "late")]));
    release("shared");
    assert.deepEqual(await Promise.all(waiting), Array(50).fill("shared"));
    // Once settled, it settles every new race at once.
    assert.equal(await artemisSafeRace([never(), shared]), "shared");
    // A rejection reaches every race that includes the contender.
    let fail;
    const failing = new Promise((_, reject) => { fail = reject; });
    const both = [artemisSafeRace([failing, never()]), artemisSafeRace([never(), failing])];
    fail(new TypeError("both"));
    for (const race of both) assert.deepEqual(await outcome(race), { error: new TypeError("both") });
});

// The heap after a collection shows what a race keeps: Node's with --expose-gc, as verify.sh runs this file, and
// the Hermes runner's. Promise.race is measured too, so a heap that could not show a leak fails the test.
const collect = typeof gc === "function" ? gc : undefined;
const heapBytes = typeof process === "object" && process !== null && typeof process.memoryUsage === "function" ? () => process.memoryUsage().heapUsed
    : typeof __heap === "function" ? () => __heap().hermes_allocatedBytes : undefined;
test("a promise that never settles keeps none of the races that are over, where Promise.race keeps each", { skip: !collect || !heapBytes }, async () => {
    const settle = async () => {
        for (let i = 0; i < 2; i++) {
            await later(0);
            collect();
        }
    };
    const bytesPerRace = async (race, count) => {
        const shared = never();
        for (let i = 0; i < 500; i++) await race([shared, Promise.resolve(i)]);
        await settle();
        const before = heapBytes();
        for (let i = 0; i < count; i++) assert.equal(await race([shared, Promise.resolve(i)]), i);
        await settle();
        const after = heapBytes();
        // The contender that never settles is still in use when the heap is read.
        assert.equal(typeof shared.then, "function");
        return (after - before) / count;
    };
    const leaking = await bytesPerRace(list => Promise.race(list), 20000);
    assert.ok(leaking > 100, "Promise.race keeps " + leaking.toFixed(1) + " bytes a race, too few for this heap to show a leak");
    const kept = await bytesPerRace(artemisSafeRace, 20000);
    assert.ok(kept < 50, "the race keeps " + kept.toFixed(1) + " bytes a race");
});

test("an abortable promise without a signal is the promise itself", () => {
    const promise = later(1, 1);
    assert.equal(getArtemisAbortablePromise(promise), promise);
    assert.equal(getArtemisAbortablePromise(promise, undefined), promise);
    assert.equal(getArtemisAbortablePromise(promise, null), promise);
});

test("an abort ends the promise with the signal's reason and takes the listener off", async () => {
    const reason = new Error("stopped");
    const signal = countingSignal(reason);
    const pending = getArtemisAbortablePromise(never(), signal);
    assert.equal(signal.listening, 1);
    signal.abort();
    assert.deepEqual(await outcome(pending), { error: reason });
    assert.equal(signal.listening, 0);
    // A reason that is not an error is passed on as it is.
    const text = countingSignal("just text");
    const second = getArtemisAbortablePromise(never(), text);
    text.abort();
    assert.deepEqual(await outcome(second), { error: "just text" });
});

test("a settled promise takes its listener off the signal", async () => {
    const signal = countingSignal(new Error("never used"));
    for (let i = 0; i < 1000; i++) assert.equal(await getArtemisAbortablePromise(Promise.resolve(i), signal), i);
    for (let i = 0; i < 100; i++) assert.deepEqual(await outcome(getArtemisAbortablePromise(Promise.reject(i), signal)), { error: i });
    assert.equal(signal.added, 1100);
    assert.equal(signal.removed, 1100);
    assert.equal(signal.listening, 0);
});

test("an aborted signal wins over a value that is already there", async () => {
    const reason = new Error("aborted first");
    const signal = countingSignal(reason);
    signal.abort();
    assert.deepEqual(await outcome(getArtemisAbortablePromise(Promise.resolve("ready"), signal)), { error: reason });
    // No listener is added to a signal that has already aborted.
    assert.equal(signal.added, 0);
    // The promise is still subscribed to, so its own failure is not left unhandled.
    assert.deepEqual(await outcome(getArtemisAbortablePromise(Promise.reject(new Error("own failure")), signal)), { error: reason });
});

test("a signal with no reason ends the promise with an AbortError", async () => {
    const signal = countingSignal();
    const pending = getArtemisAbortablePromise(never(), signal);
    signal.abort();
    const { error } = await outcome(pending);
    assert.equal(error.name, "AbortError");
    assert.equal(isArtemisAbortError(error), true);
    assert.equal(signal.listening, 0);
    const before = countingSignal();
    before.abort();
    assert.equal(isArtemisAbortError((await outcome(getArtemisAbortablePromise(Promise.resolve(1), before))).error), true);
});

test("a signal that can only add a listener gives the value and keeps the listener, as Kit's does", async () => {
    const listeners = [], failure = new Error("own failure");
    const minimal = { aborted: false, addEventListener(type, listener) { listeners.push(listener); } };
    assert.equal(await getArtemisAbortablePromise(Promise.resolve(42), minimal), 42);
    assert.deepEqual(await outcome(getArtemisAbortablePromise(Promise.reject(failure), minimal)), { error: failure });
    assert.equal(listeners.length, 2);
    // One that fails to take the listener off keeps it, and the caller still gets the outcome.
    const refusing = { ...minimal, removeEventListener() { throw new Error("refused"); } };
    assert.equal(await getArtemisAbortablePromise(Promise.resolve(42), refusing), 42);
    assert.deepEqual(await outcome(getArtemisAbortablePromise(Promise.reject(failure), refusing)), { error: failure });
    assert.equal(listeners.length, 4);
});

// Node says when a rejection is left unhandled; Hermes leaves that to React Native's tracker.
const canHear = typeof process === "object" && process !== null && typeof process.listeners === "function";
test("a promise the caller drops still reports its rejection, as Kit's does", { skip: !canHear }, async () => {
    const heardDuring = async run => {
        const saved = process.listeners("unhandledRejection"), heard = [], hear = reason => heard.push(reason);
        process.removeAllListeners("unhandledRejection");
        process.on("unhandledRejection", hear);
        try {
            await run();
            for (let i = 0; i < 3; i++) await later(2);
        } finally {
            process.removeListener("unhandledRejection", hear);
            for (const listener of saved) process.on("unhandledRejection", listener);
        }
        return heard;
    };
    const failure = new Error("operation failed");
    assert.deepEqual(await heardDuring(() => { getArtemisAbortablePromise(Promise.reject(failure), countingSignal()); }), [failure]);
    const reason = new Error("cancelled"), signal = countingSignal(reason);
    assert.deepEqual(await heardDuring(() => { getArtemisAbortablePromise(never(), signal); signal.abort(); }), [reason]);
    assert.equal(signal.listening, 0);
    // A caller that handles it hears it there, and nothing is left over.
    assert.deepEqual(await heardDuring(async () => { assert.deepEqual(await outcome(getArtemisAbortablePromise(Promise.reject(failure), countingSignal())), { error: failure }); }), []);
});

test("an abort error is an Error named AbortError", () => {
    const named = new Error("x");
    named.name = "AbortError";
    assert.equal(isArtemisAbortError(named), true);
    if (typeof DOMException === "function") assert.equal(isArtemisAbortError(new DOMException("x", "AbortError")), true);
    assert.equal(isArtemisAbortError({ name: "AbortError" }), false);
    assert.equal(isArtemisAbortError(new Error("AbortError")), false);
    assert.equal(isArtemisAbortError(undefined), false);
    assert.equal(isArtemisAbortError("AbortError"), false);
});

test("pipe passes the value through each step in turn", () => {
    assert.equal(artemisPipe("alone"), "alone");
    assert.equal(artemisPipe(2, x => x + 1), 3);
    assert.equal(artemisPipe(2, x => x + 1, x => x * 10), 30);
    const order = [];
    const steps = Array.from({ length: 10 }, (_, i) => x => { order.push(i); return x + String(i); });
    assert.equal(artemisPipe("", ...steps), "0123456789");
    assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // A step that throws stops the pipe there.
    assert.throws(() => artemisPipe(1, () => { throw new RangeError("stop"); }, () => assert.fail("not reached")), RangeError);
    // Objects pass by reference, as each step returns them.
    const message = { instructions: [] };
    assert.equal(artemisPipe(message, m => m, m => m), message);
    // Each step is called on its own, as Kit calls it, so `this` is undefined.
    const receivers = [];
    const record = function (x) { receivers.push(this); return x + 1; };
    assert.equal(artemisPipe(0, record, record, record), 3);
    assert.deepEqual(receivers, [undefined, undefined, undefined]);
});

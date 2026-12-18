"use strict";

// Measure what Kit's @solana/promises keeps and costs, against Artemis: a race
// against a contender that never settles, and an abortable promise on a signal
// of its own or on one signal kept for many calls, as an application keeps one
// for a screen or a session. Promise.race leaves a reaction on the contender
// for every race, and so keeps every race; Kit's safeRace and Artemis's take
// theirs off when the race is over. Kit's abortable promise leaves its listener
// on the signal for every call, and a signal walks its whole list of listeners
// on every add, so on a kept signal each call costs more than the one before;
// Artemis's takes the listener off when the promise settles. Each round reads
// the heap after a collection, before and after the calls, and times the calls
// between, on a contender or signal of the round's own. Node needs --expose-gc.
// On Hermes the runner gives the collector and the heap, and the signal is the
// abort-controller package, which React Native installs as AbortController.
const { performance } = require("node:perf_hooks");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { artemisSafeRace, getArtemisAbortablePromise } = require("./promises-core.js");

const kit = process.argv[2] === "--kit" ? createRequire(resolve(process.argv[3], "package.json"))("@solana/kit") : null;
const rounds = 9, warmup = 500;
const collect = typeof gc === "function" ? gc : null;
const heapBytes = typeof process.memoryUsage === "function" ? () => process.memoryUsage().heapUsed
    : typeof __heap === "function" ? () => __heap().hermes_allocatedBytes : null;
if (!collect || !heapBytes) throw new Error("needs a collector to call and a heap to read: node --expose-gc bench-promises.cjs");
const legacy = typeof ARTEMIS_LEGACY_ABORT === "object" && ARTEMIS_LEGACY_ABORT !== null ? ARTEMIS_LEGACY_ABORT.AbortController : null;
const Controller = legacy || AbortController;
let sink = 0;

const settle = async () => {
    for (let i = 0; i < 2; i++) {
        await new Promise(done => setTimeout(done, 0));
        collect();
    }
};

// One round: the heap left by `count` calls and their time, on a contender or signal made for the round. The
// first calls go to one of their own, so that the one measured starts with nothing on it.
async function round(side, count) {
    let spare = side.prepare();
    for (let i = 0; i < warmup; i++) if (await side.call(spare, i) !== i) throw new Error(side.name + " answered another value");
    spare = null;
    const target = side.prepare();
    await settle();
    const before = heapBytes(), start = performance.now();
    for (let i = 0; i < count; i++) {
        const value = await side.call(target, i);
        if (value !== i) throw new Error(side.name + " answered " + value + " for " + i);
        sink += value;
    }
    const elapsed = performance.now() - start;
    await settle();
    const after = heapBytes();
    // The contender or signal is still in use when the heap is read.
    sink += target === null ? 0 : 1;
    return { microseconds: elapsed * 1000 / count, bytes: (after - before) / count };
}

async function measure(name, count, sides) {
    for (const side of sides) {
        side.samples = [];
        side.bytes = [];
        await round(side, Math.min(count, 2000));
    }
    for (let i = 0; i < rounds; i++) {
        for (const side of i % 2 ? [...sides].reverse() : sides) {
            const { microseconds, bytes } = await round(side, count);
            side.samples.push(microseconds);
            side.bytes.push(bytes);
        }
    }
    const median = list => [...list].sort((a, b) => a - b)[rounds >> 1];
    return { name, measurements: sides.map(side => ({
        name: side.name, iterations: count, median: median(side.samples), samples: side.samples.map(sample => Math.round(sample * 1000) / 1000),
        bytesMedian: median(side.bytes), bytes: side.bytes.map(each => Math.round(each * 10) / 10)
    })) };
}

const racing = run => ({ prepare: () => new Promise(() => {}), call: (contender, i) => run([contender, Promise.resolve(i)]) });
const ownSignal = run => ({ prepare: () => null, call: (_, i) => run(Promise.resolve(i), new Controller().signal) });
const keptSignal = run => ({ prepare: () => new Controller(), call: (controller, i) => run(Promise.resolve(i), controller.signal) });
const sides = (make, ours, theirs, ...others) => [
    { name: "artemis", ...make(ours) }, ...(kit ? [{ name: "kit", ...make(theirs) }] : []), ...others.map(([name, run]) => ({ name, ...make(run) }))
];
const rows = [
    ["a race against a promise that never settles", 20000, sides(racing, artemisSafeRace, kit && kit.safeRace, ["Promise.race", list => Promise.race(list)])],
    ["an abortable promise, a signal of its own for each call", 20000, sides(ownSignal, getArtemisAbortablePromise, kit && kit.getAbortablePromise)],
    ["an abortable promise, one signal kept for 2,000 calls", 2000, sides(keptSignal, getArtemisAbortablePromise, kit && kit.getAbortablePromise)],
    ["an abortable promise, one signal kept for 20,000 calls", 20000, sides(keptSignal, getArtemisAbortablePromise, kit && kit.getAbortablePromise)]
];

(async () => {
    const results = [];
    for (const [name, count, list] of rows) results.push(await measure(name, count, list));
    console.log(JSON.stringify({ node: process.version, device: globalThis.__device, rounds,
        signal: legacy ? "the abort-controller package, as React Native installs it" : "the runtime's AbortController",
        unit: "microseconds per call, and bytes per call left on the heap after a collection", results, sink }, null, 2));
})().catch(error => {
    console.error(error && error.stack || error);
    process.exit(1);
});

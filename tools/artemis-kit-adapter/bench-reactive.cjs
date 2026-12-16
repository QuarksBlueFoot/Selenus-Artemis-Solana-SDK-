"use strict";

// Measure stores, publishers and iterables: 1,000 values through each, the
// same values on both sides, which must leave the same result before anything
// is timed. Kit's publisher is the one its own helpers build, over an
// EventTarget; where the host lacks what Kit needs, only Artemis is measured.
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const r = require("./reactive-core.js");

let kit = process.argv[2] === "--kit" ? createRequire(resolve(process.argv[3], "package.json"))("@solana/kit") : null;
let kitUnavailable;
if (kit) {
    try {
        const target = new EventTarget();
        kit.getDataPublisherFromEventEmitter(target).on("probe", () => {});
        target.dispatchEvent(new CustomEvent("probe", { detail: 1 }));
        AbortSignal.any([new AbortController().signal]);
        Promise.withResolvers();
    } catch (error) {
        kitUnavailable = String(error && error.message || error);
        kit = null;
    }
}
const rounds = 9, COUNT = 1000;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

const ours = {
    publisher() { const publisher = r.createArtemisDataPublisher(); return { publisher, publish: publisher.publish }; },
    split: r.demultiplexArtemisDataPublisher, stream: r.createArtemisStreamStore, action: r.createArtemisActionStore,
    iterate: r.iterateArtemisDataPublisher, tracked: r.createArtemisSlotTrackedStore, bridge: r.iterateArtemisStore
};
const theirs = kit && {
    publisher() { const target = new EventTarget(); return { publisher: kit.getDataPublisherFromEventEmitter(target), publish: (channel, detail) => target.dispatchEvent(new CustomEvent(channel, { detail })) }; },
    split: kit.demultiplexDataPublisher, stream: kit.createReactiveStoreFromDataPublisherFactory, action: kit.createReactiveActionStore,
    iterate: kit.createAsyncIterableFromDataPublisher, tracked: kit.createReactiveStoreWithInitialValueAndSlotTracking, bridge: kit.bridgeStoreToAsyncIterable
};

// Each row is a function from a library to { run }, where run pushes the 1,000 values through and returns a checksum.
const rows = [
    ["publish to one subscriber", async lib => {
        const source = lib.publisher();
        let sum = 0;
        source.publisher.on("data", value => { sum += value; });
        return () => { sum = 0; for (let i = 0; i < COUNT; i++) source.publish("data", i); return sum; };
    }],
    ["publish to eight subscribers", async lib => {
        const source = lib.publisher();
        let sum = 0;
        for (let k = 0; k < 8; k++) source.publisher.on("data", value => { sum += value; });
        return () => { sum = 0; for (let i = 0; i < COUNT; i++) source.publish("data", i); return sum; };
    }],
    ["route among ten subscriptions", async lib => {
        const source = lib.publisher();
        const split = lib.split(source.publisher, "message", message => ["subscription:" + message.id, message.value]);
        let sum = 0;
        for (let id = 0; id < 10; id++) split.on("subscription:" + id, value => { sum += value * (id + 1); });
        const messages = Array.from({ length: COUNT }, (_, i) => ({ id: i % 10, value: i }));
        return () => { sum = 0; for (let i = 0; i < COUNT; i++) source.publish("message", messages[i]); return sum; };
    }],
    ["a stream store with one listener", async lib => {
        const source = lib.publisher();
        const store = lib.stream({ createDataPublisher: async () => source.publisher, dataChannelName: "data", errorChannelName: "error" });
        let sum = 0;
        store.subscribe(() => { sum += store.getState().data ?? 0; });
        store.connect();
        await tick();
        return () => { sum = 0; source.publish("data", -1); sum = 0; for (let i = 0; i < COUNT; i++) source.publish("data", i); return sum; };
    }],
    ["an account read once and watched, by slot", async lib => {
        const source = lib.publisher();
        let slot = 0n;
        const store = lib.tracked({
            initialValueSource: { reactiveStore: () => lib.action(async () => ({ context: { slot }, value: 0 })) },
            initialValueMapper: value => value,
            streamSource: { reactiveStore: () => lib.stream({ createDataPublisher: async () => source.publisher, dataChannelName: "account", errorChannelName: "error" }) },
            streamValueMapper: account => account.lamports
        });
        let sum = 0;
        store.subscribe(() => { sum += store.getState().data?.value ?? 0; });
        store.connect();
        await tick();
        await tick();
        // Every tenth notification is older than the one before it and is dropped.
        return () => {
            sum = 0;
            for (let i = 0; i < COUNT; i++) { slot += 2n; source.publish("account", { context: { slot: i % 10 === 9 ? slot - 3n : slot }, value: { lamports: i } }); }
            return sum;
        };
    }],
    ["read a publisher with for await", async lib => {
        const source = lib.publisher();
        return async () => {
            const controller = new AbortController();
            const iterator = lib.iterate({ abortSignal: controller.signal, dataChannelName: "data", dataPublisher: source.publisher, errorChannelName: "error" })[Symbol.asyncIterator]();
            const first = iterator.next();
            for (let i = 0; i < COUNT; i++) source.publish("data", i);
            let sum = (await first).value;
            for (let i = 1; i < COUNT; i++) sum += (await iterator.next()).value;
            controller.abort();
            await iterator.next();
            return sum;
        };
    }],
    ["a hundred actions, one after another", async lib => {
        const store = lib.action(async (signal, value) => value * 2);
        let heard = 0;
        store.subscribe(() => { heard++; });
        return async () => {
            let sum = 0;
            heard = 0;
            for (let i = 0; i < 100; i++) sum += await store.dispatchAsync(i);
            return sum + heard;
        };
    }]
];

async function time(run, iterations) {
    let sink = 0;
    const start = performance.now();
    for (let i = 0; i < iterations; i++) sink += await run();
    return [(performance.now() - start) * 1000 / iterations, sink];
}
async function measure(name, sides) {
    if (sides.length > 1) assert.deepStrictEqual(await sides[0].run(), await sides[1].run(), name);
    for (const side of sides) {
        side.samples = [];
        await time(side.run, 4);
        const [probe] = await time(side.run, 8);
        side.iterations = Math.max(1, Math.min(2000, Math.round(30000 / Math.max(probe, 0.1))));
        await time(side.run, side.iterations);
    }
    for (let i = 0; i < rounds; i++) {
        for (const side of i % 2 ? [...sides].reverse() : sides) side.samples.push((await time(side.run, side.iterations))[0]);
    }
    return { name, measurements: sides.map(({ name, samples, iterations }) => ({
        name, iterations, median: [...samples].sort((a, b) => a - b)[rounds >> 1], samples
    })) };
}

(async () => {
    const results = [];
    for (const [name, make] of rows) {
        const sides = [{ name: "artemis", run: await make(ours) }];
        if (theirs) sides.push({ name: "kit", run: await make(theirs) });
        results.push(await measure(name, sides));
    }
    console.log(JSON.stringify({ node: process.version, device: globalThis.__device, rounds, unit: "microseconds per 1,000 values (100 actions in the last row)", kitUnavailable, results }, null, 2));
})().catch(error => { console.error(error); process.exit(1); });

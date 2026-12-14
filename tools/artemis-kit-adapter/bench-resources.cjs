"use strict";

// Measure the client work around a simulation. Both clients see the same
// response immediately, so network and validator time are excluded.
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { encodeArtemisAddress } = require("./address-core.js");
const { createArtemisResourceEstimator } = require("./resources-core.js");

const kit = process.argv[2] === "--kit" ? createRequire(resolve(process.argv[3], "package.json"))("@solana/kit") : null;
const key = n => encodeArtemisAddress(Uint8Array.from({ length: 32 }, (_, i) => (n * 73 + i * 119) & 255));
const feePayer = { address: key(1) };
const response = { context: { slot: 42n }, value: { err: null, logs: [], unitsConsumed: 13217n, loadedAccountsDataSize: 102400 } };
const pending = { send: async () => response };
let last, sink = 0;
const rpc = { simulateTransaction(wire, config) { last = { wire, config }; return pending; } };
const ours = createArtemisResourceEstimator({ rpc });
const theirs = kit && kit.estimateResourceLimitsFactory({ rpc });
const fill = kit && kit.estimateAndSetResourceLimitsFactory(theirs);
const rounds = 9;

async function time(run, iterations) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) {
        const result = await run();
        sink += result.computeUnitLimit ?? result.instructions.length;
    }
    return (performance.now() - start) * 1000 / iterations;
}

async function measure(name, message, prepare) {
    const sides = [{ name: "artemis", run: () => (prepare ? ours.prepare : ours)(message), samples: [] }];
    if (kit) {
        sides.push({ name: "kit", run: () => (prepare ? fill : theirs)(message), samples: [] });
        const value = await sides[0].run(), sent = last;
        assert.deepStrictEqual(await sides[1].run(), value);
        assert.deepStrictEqual(last, sent);
    }
    for (const side of sides) {
        await time(side.run, 4);
        const probe = await time(side.run, 8);
        side.iterations = Math.max(1, Math.min(10000, Math.round(30000 / Math.max(probe, 0.1))));
        await time(side.run, side.iterations);
    }
    for (let i = 0; i < rounds; i++) {
        for (const side of i % 2 ? [...sides].reverse() : sides) side.samples.push(await time(side.run, side.iterations));
    }
    return { name, measurements: sides.map(({ name, samples, iterations }) => ({
        name, iterations, median: [...samples].sort((a, b) => a - b)[rounds >> 1], samples
    })) };
}
async function main() {
    const results = [];
    for (const version of ["legacy", 0, 1]) {
        const count = version === "legacy" ? 1 : 12;
        const instructions = Array.from({ length: count }, (_, i) => ({
            programAddress: "1".repeat(32),
            accounts: [{ address: feePayer.address, role: 3 }, { address: key(2 + i), role: 1 }],
            data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0)
        }));
        const message = { version, instructions, feePayer };
        for (const prepare of [false, true]) {
            const name = version === "legacy" ? "legacy" : "V" + version;
            const workload = count === 1 ? "one transfer" : count + " transfers";
            results.push(await measure((prepare ? "prepare " : "estimate ") + name + " (" + workload + ")", message, prepare));
        }
    }
    console.log(JSON.stringify({ node: process.version, device: globalThis.__device, rounds, unit: "microseconds per call",
        rpc: "fixed response, no network", results, sink }, null, 2));
}
main().catch(error => { console.error(error); process.exit(1); });

"use strict";
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const assert = require("node:assert/strict");
const { grindArtemisKeyPair } = require("./keys-core.js");
const fixture = createRequire(resolve(process.argv[2], "package.json"));
const kit = fixture("@solana/kit");

// Stop on the same candidate index so prefix luck cannot skew the comparison.
async function measure(engine, count) {
    let visited = 0, last;
    const options = { concurrency: 32, maxAttempts: count, matches(address) {
        last = address;
        return ++visited === count;
    }};
    const start = performance.now();
    const pair = await engine(options);
    const elapsed = performance.now() - start;
    assert.equal(visited, count);
    if (pair.address) {
        assert.equal(pair.address, last);
        pair.destroy();
    } else {
        assert.equal(await kit.getAddressFromPublicKey(pair.publicKey), last);
    }
    return elapsed;
}

async function main() {
    const count = 4096;
    const workers = Math.min(8, require("node:os").availableParallelism());
    const { createArtemisKeySearchPool } = require("./key-pool.cjs");
    const firstMs = { artemis: await measure(grindArtemisKeyPair, count), kit: await measure(kit.grindKeyPair, count) };
    const start = performance.now();
    const pool = createArtemisKeySearchPool({ workers });
    try {
        await measure(pool.search, count);
        firstMs.pool = performance.now() - start;
        const engines = { artemis: grindArtemisKeyPair, pool: pool.search, kit: kit.grindKeyPair };
        const samples = { artemis: [], pool: [], kit: [] };
        const order = Object.keys(engines);
        for (let i = 0; i < 9; i++) {
            for (const name of order) samples[name].push(await measure(engines[name], count));
            order.push(order.shift());
        }
        const medianMs = Object.fromEntries(Object.entries(samples).map(([name, times]) =>
            [name, times.slice().sort((a, b) => a - b)[4]]));
        console.log(JSON.stringify({ node: process.version, count, workers, firstMs, medianMs, samples }));
    } finally {
        await pool.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

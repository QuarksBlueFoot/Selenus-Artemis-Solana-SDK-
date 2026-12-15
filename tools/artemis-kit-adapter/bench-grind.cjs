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
    const options = { concurrency: 32, matches(address) {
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
    const engines = { artemis: grindArtemisKeyPair, kit: kit.grindKeyPair };
    const samples = { artemis: [], kit: [] };
    for (const engine of Object.values(engines)) await measure(engine, 512);
    const count = 4096;
    for (let i = 0; i < 7; i++) {
        const order = Object.keys(engines);
        if (i % 2) order.reverse();
        for (const name of order) samples[name].push(await measure(engines[name], count));
    }
    const medianMs = Object.fromEntries(Object.entries(samples).map(([name, times]) =>
        [name, times.slice().sort((a, b) => a - b)[3]]));
    console.log(JSON.stringify({ node: process.version, count, medianMs, samples }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });

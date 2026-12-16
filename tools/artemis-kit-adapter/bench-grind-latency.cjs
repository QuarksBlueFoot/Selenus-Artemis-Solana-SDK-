"use strict";
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { grindArtemisKeyPair } = require("./keys-core.js");

// Repeat the same public fixtures on runtimes without a system random source.
async function sample(concurrency) {
    let generated = 0, visited = 0;
    const start = performance.now();
    let firstTimer;
    const timer = new Promise(resolve => setTimeout(() => {
        firstTimer = performance.now() - start;
        resolve();
    }, 0));
    const pair = await grindArtemisKeyPair({
        concurrency, maxAttempts: 256,
        random(bytes) { new DataView(bytes.buffer).setUint32(0, ++generated); },
        matches() { return ++visited === 256; }
    });
    const elapsed = performance.now() - start;
    const address = pair.address;
    pair.destroy();
    await timer;
    assert.equal(visited, 256);
    return { address, firstTimer, elapsed };
}

async function main() {
    const warm = await sample(16);
    const samples = [];
    for (let i = 0; i < 5; i++) {
        for (const concurrency of i % 2 ? [256, 16, 1] : [1, 16, 256]) {
            const { address, firstTimer, elapsed } = await sample(concurrency);
            assert.equal(address, warm.address);
            samples.push({ concurrency, firstTimer, elapsed });
        }
    }
    console.log(JSON.stringify({ runtime: process.version, candidates: 256, samples }));
}
main().catch(error => { console.error(error); process.exit(1); });

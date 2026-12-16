"use strict";
const { parentPort } = require("node:worker_threads");
const { randomFillSync } = require("node:crypto");
const { grindArtemisKeyPair } = require("./keys-core.js");

// Only one batch can be outstanding. A new batch retires every prior candidate.
let seeds;
const complete = Symbol("window complete");
async function handle({ count, pick, id }) {
    if (pick !== undefined) {
        const seed = seeds.slice(pick * 32, pick * 32 + 32);
        seeds.fill(0);
        parentPort.postMessage({ seed, id }, [seed.buffer]);
        return;
    }
    if (seeds) seeds.fill(0);
    if (!count) return;
    seeds = randomFillSync(new Uint8Array(count * 32));
    const addresses = [];
    let offset = 0;
    try {
        await grindArtemisKeyPair({
            concurrency: 32, maxAttempts: count,
            random(out) {
                out.set(seeds.subarray(offset, offset + 32));
                offset += 32;
            },
            matches(address) {
                addresses.push(address);
                if (addresses.length === count) throw complete;
                return false;
            }
        });
    } catch (error) {
        if (error !== complete) {
            seeds.fill(0);
            throw error;
        }
    }
    parentPort.postMessage({ addresses, id });
}

let queue = Promise.resolve();
parentPort.on("message", message => {
    queue = queue.then(() => handle(message)).catch(error => {
        if (seeds) seeds.fill(0);
        process.nextTick(() => { throw error; });
    });
});

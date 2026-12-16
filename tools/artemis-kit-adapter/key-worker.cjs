"use strict";
const { parentPort } = require("node:worker_threads");
const { randomFillSync } = require("node:crypto");
const { grindArtemisKeyPair } = require("./keys-core.js");

// Only one batch can be outstanding. A new batch retires every prior candidate.
// `starts` holds the index of the first candidate of each walk in the batch.
let seeds, starts;
const complete = Symbol("window complete");
async function handle({ count, pick, id, extractable }) {
    if (pick !== undefined) {
        let slot = pick;
        if (starts) for (slot = starts.length - 1; starts[slot] > pick; slot--);
        const seed = seeds.slice(slot * 32, slot * 32 + 32);
        seeds.fill(0);
        parentPort.postMessage({ seed, id }, [seed.buffer]);
        return;
    }
    if (seeds) seeds.fill(0);
    if (!count) return;
    // A walk covers 1,024 candidates from one seed; an exportable key needs a seed a candidate.
    starts = extractable ? undefined : [];
    seeds = randomFillSync(new Uint8Array((starts ? Math.ceil(count / 1024) : count) * 32));
    const addresses = [];
    let offset = 0;
    try {
        await grindArtemisKeyPair({
            concurrency: starts ? 256 : 32, maxAttempts: count, extractable,
            random(out) {
                starts?.push(addresses.length);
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

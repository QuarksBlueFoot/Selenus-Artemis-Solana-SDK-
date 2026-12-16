"use strict";
const { Worker } = require("node:worker_threads");
const { availableParallelism } = require("node:os");
const { createArtemisKeyPair, grindArtemisKeyPair } = require("./keys-core.js");

function createArtemisKeySearchPool({ workers = Math.min(8, availableParallelism()), batchSize } = {}) {
    if (!Number.isInteger(workers) || workers < 1 || workers > 64 ||
        (batchSize !== undefined && (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1024))) {
        throw new RangeError("Invalid worker count or batch size");
    }
    const lanes = [];
    let active, closing;

    function close(reason = new Error("Key search pool closed")) {
        if (!closing) {
            closing = Promise.all(lanes.map(lane => lane.worker.terminate())).then(() => {});
            if (active) finish(active, reason);
        }
        return closing;
    }

    function finish(job, reason, pair) {
        if (active !== job) return;
        active = undefined;
        job.signal?.removeEventListener("abort", job.abort);
        for (const lane of lanes) {
            if (!closing) {
                lane.worker.postMessage({ count: 0 });
                lane.worker.unref();
            }
        }
        if (pair) job.resolve(pair);
        else job.reject(reason);
    }

    function dispatch(job, lane) {
        // A batch of walked candidates is one walk; a batch of seeds is held until it is answered.
        const count = Math.min(job.left, batchSize ?? (job.extractable ? 128 : 1024));
        if (!count) return;
        job.left -= count;
        job.pending++;
        lane.worker.ref();
        lane.worker.postMessage({ count, id: job.id, extractable: job.extractable });
    }

    function receive(lane, { id, addresses, seed }) {
        const job = active;
        try {
            if (!job || id !== job.id) return;
            if (seed && !job.extractable) {
                // The worker names the seed its walk began from. Walking it again here
                // reaches the same address and builds the key on this thread.
                const start = seed.slice();
                let begun = false;
                grindArtemisKeyPair({
                    maxAttempts: 1024,
                    random(bytes) {
                        if (begun) throw new Error("Inconsistent worker result");
                        begun = true;
                        bytes.set(start);
                    },
                    matches: address => address === job.address
                }).then(pair => {
                    if (active === job) finish(job, null, pair);
                    else pair.destroy();
                }, () => finish(job, new Error("Inconsistent worker result"))).finally(() => start.fill(0));
            } else if (seed) {
                const pair = createArtemisKeyPair(seed, { extractable: true });
                if (pair.address !== job.address) {
                    pair.destroy();
                    throw new Error("Inconsistent worker result");
                }
                finish(job, null, pair);
            } else if (!job.address) {
                job.pending--;
                for (let pick = 0; pick < addresses.length; pick++) {
                    const address = addresses[pick];
                    const test = job.test;
                    const accept = test(address);
                    if (job !== active) return;
                    if (typeof accept !== "boolean") throw new TypeError("Expected a synchronous boolean predicate");
                    if (accept) {
                        job.address = address;
                        lane.worker.postMessage({ pick, id });
                        return;
                    }
                }
                dispatch(job, lane);
                if (!job.pending) finish(job, new RangeError("Key search exhausted its attempt limit"));
            }
        } catch (error) {
            finish(job, error);
        } finally {
            if (seed) seed.fill(0);
        }
    }

    let sequence = 0;
    async function search({ matches, maxAttempts = 1000000, extractable = false, abortSignal: signal }) {
        if (closing) throw new Error("Key search pool closed");
        if (signal && (typeof signal.addEventListener !== "function" || typeof signal.removeEventListener !== "function")) throw new TypeError("Expected an AbortSignal");
        if (active) throw new Error("Key search already in progress");
        if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new RangeError("Invalid attempt limit");
        const regex = matches instanceof RegExp ? new RegExp(matches.source, matches.flags) : null;
        if (!regex && typeof matches !== "function") throw new TypeError("Expected a RegExp or address predicate");
        if (regex && /^\^?[a-zA-Z0-9]+\$?$/.test(regex.source) &&
            (regex.ignoreCase ? /[0]/ : /[0OIl]/).test(regex.source)) throw new RangeError("Invalid Base58 pattern");
        return new Promise((resolve, reject) => {
            const job = {
                id: ++sequence, left: maxAttempts, pending: 0, extractable: extractable === true, signal, resolve, reject,
                test: regex ? address => { regex.lastIndex = 0; return regex.test(address); } : matches,
                abort: () => finish(job, signal.reason ?? Object.assign(new Error("Search aborted"), { name: "AbortError" }))
            };
            active = job;
            if (signal?.aborted) return job.abort();
            try {
                signal?.addEventListener("abort", job.abort, { once: true });
                for (const lane of lanes) dispatch(job, lane);
            } catch (error) {
                finish(job, error);
            }
        });
    }

    try {
        for (let i = 0; i < workers; i++) {
            const worker = new Worker(require.resolve("./key-worker.cjs"));
            const lane = { worker };
            lanes.push(lane);
            worker.on("message", message => receive(lane, message));
            worker.on("error", error => close(error));
            worker.on("exit", code => { if (!closing) close(new Error("Key worker exited with code " + code)); });
            worker.unref();
        }
    } catch (error) {
        close();
        throw error;
    }
    return Object.freeze({ search, close });
}

module.exports = { createArtemisKeySearchPool };

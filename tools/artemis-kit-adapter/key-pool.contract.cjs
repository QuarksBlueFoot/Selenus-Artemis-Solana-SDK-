"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const crypto = require("node:crypto");
const { createArtemisKeySearchPool } = require("./key-pool.cjs");
const { encodeArtemisAddress } = require("./address-core.js");

test("a winning address signs with its own seed across full and partial worker batches", async t => {
    const pool = createArtemisKeySearchPool({ workers: 3, batchSize: 11 });
    t.after(() => pool.close());
    for (const limit of [1, 11, 34, 97, 256]) {
        const visited = new Set();
        let winner;
        const pair = await pool.search({ extractable: true, maxAttempts: limit, matches(address) {
            visited.add(address);
            winner = address;
            return visited.size === limit;
        }});
        assert.equal(pair.address, winner);
        const key = crypto.createPrivateKey({ format: "der", type: "pkcs8", key: Buffer.concat([
            Buffer.from("302e020100300506032b657004220420", "hex"), pair.secretKey().slice(0, 32)
        ]) });
        const pub = crypto.createPublicKey(key).export({ type: "spki", format: "der" }).subarray(12);
        assert.equal(encodeArtemisAddress(pub), winner);
        const message = Uint8Array.of(1, 2, 3);
        assert.deepEqual(pair.sign(message), new Uint8Array(crypto.sign(null, message, key)));
        pair.destroy();
        assert.throws(() => pair.sign(message));
    }
});

test("aborted and failed searches cannot contribute results to a later search", async t => {
    const pool = createArtemisKeySearchPool({ workers: 2, batchSize: 16 });
    t.after(() => pool.close());
    await assert.rejects(pool.search({ matches: /^0/ }), /Base58/);
    await assert.rejects(pool.search({ matches: () => Promise.resolve(true) }), /boolean/);
    await assert.rejects(pool.search({ matches: () => { throw new Error("stop"); } }), /stop/);
    let visited = 0;
    await assert.rejects(pool.search({ matches: () => { visited++; return false; }, maxAttempts: 43 }), /limit/);
    assert.equal(visited, 43);
    const controller = new AbortController();
    const pending = pool.search({ abortSignal: controller.signal, matches() { controller.abort(); return true; } });
    await assert.rejects(pool.search({ matches: /./ }), /in progress/);
    await assert.rejects(pending, { name: "AbortError" });
    const matches = /^A/g;
    matches.lastIndex = 4;
    const next = await pool.search({ matches, maxAttempts: 4096 });
    assert.equal(matches.lastIndex, 4);
    assert.match(next.address, /^A/);
    assert.throws(() => next.secretKey());
    next.destroy();
    const closing = assert.rejects(pool.search({ matches: /./ }), /closed/);
    await Promise.all([closing, pool.close(), pool.close()]);
    await assert.rejects(pool.search({ matches: /./ }), /closed/);
});

test("packed CommonJS and ESM entry points launch their sibling worker", async t => {
    const fs = require("node:fs"), path = require("node:path");
    const { pathToFileURL } = require("node:url");
    const { stage, stageCore } = require("./stage.cjs");
    const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "artemis-pool-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const build of [stage, stageCore]) {
        const dest = path.join(dir, build.name);
        const pkg = build(dest);
        assert.ok(pkg.files.includes("key-worker.cjs"));
        for (const file of ["key-pool.cjs", "key-pool.mjs"]) {
            const api = await import(pathToFileURL(path.join(dest, file)).href);
            const pool = api.createArtemisKeySearchPool({ workers: 1 });
            try {
                const key = await pool.search({ matches: /./, maxAttempts: 1 });
                key.destroy();
            } finally {
                await pool.close();
            }
        }
    }
});

test("a key that stays inside is walked in a worker and rebuilt here from the walk's seed", async t => {
    const message = Uint8Array.of(4, 4, 4);
    for (const batchSize of [undefined, 1, 7, 1024]) {
        const pool = createArtemisKeySearchPool({ workers: 2, batchSize });
        t.after(() => pool.close());
        for (const limit of [1, 2, 3, 4, 30, 1500]) {
            const visited = new Set();
            let winner;
            const pair = await pool.search({ maxAttempts: limit, matches(address) {
                visited.add(address);
                winner = address;
                return visited.size === limit;
            }});
            assert.equal(pair.address, winner);
            assert.equal(pair.extractable, false);
            assert.throws(() => pair.secretKey(), /not extractable/);
            const key = crypto.createPublicKey({ format: "der", type: "spki", key: Buffer.concat([
                Buffer.from("302a300506032b6570032100", "hex"), pair.publicKey
            ]) });
            assert.equal(crypto.verify(null, message, key, pair.sign(message)), true);
            pair.destroy();
        }
        await pool.close();
    }
    assert.throws(() => createArtemisKeySearchPool({ batchSize: 1025 }), RangeError);
    assert.throws(() => createArtemisKeySearchPool({ batchSize: 0 }), RangeError);
});

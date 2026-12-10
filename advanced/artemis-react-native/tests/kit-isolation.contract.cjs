"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { randomBytes } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const core = require("../kit-core.js");

function tx(bytes, prior = null) {
    return { messageBytes: bytes, signatures: { payer: prior, wallet: null } };
}

const signature = Buffer.alloc(64, 7);
const signatureText = signature.toString("base64");

test("native bridge is explicit and runtime has no host imports or Buffer", async () => {
    const source = fs.readFileSync(path.join(__dirname, "../kit-core.js"), "utf8");
    const sandbox = { module: { exports: {} }, Uint8Array, Int8Array, ArrayBuffer };
    vm.runInNewContext(source, sandbox);
    const signer = sandbox.module.exports.createArtemisKitPartialSigner("wallet", {
        async signCompiledMessages(address, inputs) {
            assert.equal(address, "wallet");
            assert.equal(inputs[0].message, "gQIAAA==");
            return [signatureText];
        },
    });
    assert.deepEqual((await signer.signTransactions([tx(Uint8Array.of(129, 2, 0, 0))]))[0].wallet, Uint8Array.from(signature));
    assert.throws(() => core.createArtemisKitPartialSigner("wallet"), /unavailable/);
});

test("base64 inputs and signatures match Node's reference over packet widths", async () => {
    let expected;
    let expectedSig;
    const signer = core.createArtemisKitPartialSigner("wallet", {
        async signCompiledMessages(_, inputs) {
            assert.equal(inputs[0].message, expected.toString("base64"));
            assert.equal(inputs[0].signatures.payer, expectedSig.toString("base64"));
            return [expectedSig.toString("base64")];
        },
    });
    for (let i = 1; i <= 8192; i++) {
        expected = randomBytes(i);
        expectedSig = randomBytes(64);
        expectedSig[0] |= 1;
        const result = await signer.signTransactions([tx(expected, expectedSig)]);
        assert.deepEqual(result[0].wallet, Uint8Array.from(expectedSig));
    }
});

test("signature decoding rejects noncanonical padding, pad bits, alphabet and zero slots", async () => {
    const bad = [signatureText.slice(0, -2), signatureText + "=",
        signatureText.slice(0, 85) + "x==", "!" + signatureText.slice(1),
        "\u0100" + signatureText.slice(1), Buffer.alloc(64).toString("base64"),
        Buffer.alloc(63, 1).toString("base64"), Buffer.alloc(65, 1).toString("base64")];
    for (const value of bad) {
        const signer = core.createArtemisKitPartialSigner("wallet", { async signCompiledMessages() { return [value]; } });
        await assert.rejects(signer.signTransactions([tx(Uint8Array.of(1))]));
    }
});

test("staged ESM and CommonJS adapters expose the same dependency-free surface", async () => {
    const { stage } = require("../../../tools/artemis-kit-adapter/stage.cjs");
    const destination = mkdtempSync(path.join(tmpdir(), "artemis-kit-"));
    try {
        stage(destination);
        const pkg = JSON.parse(fs.readFileSync(path.join(destination, "package.json"), "utf8"));
        assert.equal(pkg.private, true);
        assert.deepEqual(pkg.dependencies || {}, {});
        assert.deepEqual(Object.keys(pkg.peerDependencies), ["@solana/kit"]);
        assert.equal(pkg.peerDependenciesMeta["@solana/kit"].optional, true);
        const cjs = require(path.join(destination, "index.cjs"));
        const esm = await import(pathToFileURL(path.join(destination, "index.mjs")).href);
        assert.deepEqual(Object.keys(cjs).sort(), Object.keys(esm).sort());
        for (const api of [cjs, esm]) {
            const signer = api.createArtemisKitPartialSigner("wallet", { async signCompiledMessages() { return [signatureText]; } });
            assert.deepEqual((await signer.signTransactions([tx(Uint8Array.of(1))]))[0].wallet, Uint8Array.from(signature));
        }
    } finally {
        rmSync(destination, { recursive: true, force: true });
    }
});

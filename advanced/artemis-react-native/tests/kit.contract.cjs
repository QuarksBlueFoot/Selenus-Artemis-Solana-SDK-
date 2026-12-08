"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createArtemisKitPartialSigner } = require("../kit.js");

const address = "wallet";
const prior = new Uint8Array(64).fill(9);
const signature = Buffer.alloc(64, 7).toString("base64");
const message = Uint8Array.of(0x81, 2, 0, 0);
const tx = { messageBytes: message, signatures: { cosigner: prior, wallet: null } };

test("passes compiled bytes and existing signatures to native signing without legacy SDKs", async () => {
    let calls = 0;
    const signer = createArtemisKitPartialSigner(address, {
        async signCompiledMessages(expected, inputs) {
            calls++;
            assert.equal(expected, address);
            assert.equal(inputs.length, 2);
            assert.deepEqual(Buffer.from(inputs[0].message, "base64"), Buffer.from(message));
            assert.equal(inputs[0].signatures.cosigner, Buffer.from(prior).toString("base64"));
            assert.equal(inputs[0].signatures.wallet, null);
            return [signature, signature];
        },
    });
    const results = await signer.signTransactions([tx, tx]);
    assert.equal(calls, 1);
    assert.deepEqual(Object.keys(results[0]), [address]);
    assert.deepEqual(results[0][address], new Uint8Array(64).fill(7));
    assert.equal(tx.signatures.wallet, null);
    assert.ok(Object.isFrozen(results));
});

test("validates the whole request before contacting the wallet", async () => {
    const signer = createArtemisKitPartialSigner(address, {
        async signCompiledMessages() { assert.fail("unexpected wallet call"); },
    });
    await assert.rejects(signer.signTransactions([tx, { ...tx, signatures: {} }]), /required signer/);
    await assert.rejects(signer.signTransactions([{ ...tx, signatures: { wallet: new Uint8Array(63) } }]), /64-byte/);
    assert.deepEqual(await signer.signTransactions([]), []);
});

test("rejects incomplete and malformed native replies", async () => {
    for (const reply of [[], ["wrong"], [Buffer.alloc(64).toString("base64")], [signature + "="]]) {
        const signer = createArtemisKitPartialSigner(address, { async signCompiledMessages() { return reply; } });
        await assert.rejects(signer.signTransactions([tx]));
    }
});

test("observes abort before and after approval without pretending to cancel the wallet", async () => {
    const first = new AbortController();
    first.abort(new Error("cancelled"));
    const signer = createArtemisKitPartialSigner(address, {
        async signCompiledMessages() { assert.fail("unexpected wallet call"); },
    });
    await assert.rejects(signer.signTransactions([tx], { abortSignal: first.signal }), /cancelled/);
    const second = new AbortController();
    const pending = createArtemisKitPartialSigner(address, {
        async signCompiledMessages() { second.abort(new Error("approval abandoned")); return [signature]; },
    });
    await assert.rejects(pending.signTransactions([tx], { abortSignal: second.signal }), /approval abandoned/);
});

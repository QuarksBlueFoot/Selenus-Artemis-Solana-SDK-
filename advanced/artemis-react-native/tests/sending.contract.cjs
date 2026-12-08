"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createArtemisKitSendingSigner, ArtemisKitSubmissionError } = require("../kit.js");

const address = "wallet";
const prior = new Uint8Array(64).fill(9);
const walletSignature = Buffer.alloc(64, 7).toString("base64");
const payerSignature = Buffer.from(prior).toString("base64");
const message = Uint8Array.of(0x81, 2, 0, 0);
const tx = () => ({ messageBytes: message.slice(), signatures: { payer: prior.slice(), wallet: null } });
const receipt = (state = "ACKNOWLEDGED") => ({ state, signature: payerSignature, transactionId: "payer-id" });

function bridge(overrides = {}) {
    return {
        async signCompiledMessages(_, inputs) { return inputs.map(() => walletSignature); },
        async submitCompiledMessages(_, inputs) { return inputs.map(() => receipt()); },
        ...overrides,
    };
}

test("sending signer snapshots bytes, preserves cosignatures and forwards the exact context slot", async () => {
    const original = tx();
    let approvals = 0;
    const signer = createArtemisKitSendingSigner(address, bridge({
        async signCompiledMessages(expected, inputs) {
            approvals++;
            assert.equal(expected, address);
            assert.equal(inputs[0].signatures.payer, payerSignature);
            original.messageBytes[0] = 0;
            original.signatures.payer[0] = 0;
            return [walletSignature];
        },
        async submitCompiledMessages(expected, inputs, slot) {
            assert.equal(expected, address);
            assert.equal(slot, "9007199254740993");
            assert.deepEqual(Buffer.from(inputs[0].message, "base64"), Buffer.from(message));
            assert.equal(inputs[0].signatures.payer, payerSignature);
            assert.equal(inputs[0].signatures.wallet, walletSignature);
            return [receipt()];
        },
    }));
    const result = await signer.signAndSendTransactions([original], { minContextSlot: 9007199254740993n });
    assert.deepEqual(result, [prior]);
    assert.equal(approvals, 1);
});

test("missing cosignatures and unsafe slots fail before approval", async () => {
    const signer = createArtemisKitSendingSigner(address, bridge({
        async signCompiledMessages() { assert.fail("unexpected approval"); },
    }));
    await assert.rejects(signer.signAndSendTransactions([{ ...tx(), signatures: { payer: null, wallet: null } }]), /Missing cosigner/);
    await assert.rejects(signer.signAndSendTransactions([tx()], { minContextSlot: -1n }), /context slot/);
    await assert.rejects(signer.signAndSendTransactions([tx()], { minContextSlot: Number.MAX_SAFE_INTEGER + 1 }), /context slot/);
    assert.deepEqual(await signer.signAndSendTransactions([]), []);
});

test("partial submission retains all known IDs and signed inputs", async () => {
    const signer = createArtemisKitSendingSigner(address, bridge({
        async submitCompiledMessages() { return [receipt(), receipt("UNCERTAIN"), receipt("NOT_ATTEMPTED")]; },
    }));
    await assert.rejects(signer.signAndSendTransactions([tx(), tx(), tx()]), error => {
        assert.ok(error instanceof ArtemisKitSubmissionError);
        assert.deepEqual(error.outcomes.map(item => item.state), ["ACKNOWLEDGED", "UNCERTAIN", "NOT_ATTEMPTED"]);
        assert.equal(error.signedInputs[1].signatures.wallet, walletSignature);
        assert.ok(Object.isFrozen(error.signedInputs[1].signatures));
        return true;
    });
});

test("an uncertain outcome carries the reason the native side reported", async () => {
    const reason = { kind: "RPC", code: -32002, message: "Blockhash not found", extra: "dropped" };
    const signer = createArtemisKitSendingSigner(address, bridge({
        async submitCompiledMessages() {
            return [receipt(), { ...receipt("UNCERTAIN"), error: reason }, receipt("NOT_ATTEMPTED")];
        },
    }));
    await assert.rejects(signer.signAndSendTransactions([tx(), tx(), tx()]), error => {
        assert.ok(error instanceof ArtemisKitSubmissionError);
        assert.deepEqual(error.outcomes.map(item => item.error), [
            undefined, { kind: "RPC", code: -32002, message: "Blockhash not found" }, undefined,
        ]);
        assert.ok(Object.isFrozen(error.outcomes[1].error));
        return true;
    });
});

test("a malformed or misplaced reason is treated as a lost response", async () => {
    const bad = [
        { ...receipt("UNCERTAIN"), error: { kind: "OTHER", message: "x" } },
        { ...receipt("UNCERTAIN"), error: { kind: "RPC", message: 7 } },
        { ...receipt("UNCERTAIN"), error: { kind: "RPC", code: "1", message: "x" } },
        { ...receipt("UNCERTAIN"), error: "timeout" },
        { ...receipt(), error: { kind: "RPC", message: "x" } },
    ];
    for (const outcome of bad) {
        const signer = createArtemisKitSendingSigner(address, bridge({ async submitCompiledMessages() { return [outcome]; } }));
        await assert.rejects(signer.signAndSendTransactions([tx()]), error => {
            assert.ok(error instanceof ArtemisKitSubmissionError);
            assert.equal(error.outcomes.length, 0);
            assert.equal(error.signedInputs.length, 1);
            return true;
        });
    }
});

test("lost or malformed submission responses retain signed inputs without claiming acknowledgement", async () => {
    for (const submitCompiledMessages of [async () => { throw new Error("bridge lost"); }, async () => []]) {
        const signer = createArtemisKitSendingSigner(address, bridge({ submitCompiledMessages }));
        await assert.rejects(signer.signAndSendTransactions([tx()]), error => {
            assert.ok(error instanceof ArtemisKitSubmissionError);
            assert.equal(error.outcomes.length, 0);
            assert.equal(error.signedInputs.length, 1);
            return true;
        });
    }
});

test("abort after approval prevents broadcast; abort during broadcast retains receipt", async () => {
    const before = new AbortController();
    const first = createArtemisKitSendingSigner(address, bridge({
        async signCompiledMessages() { before.abort(new Error("aborted")); return [walletSignature]; },
        async submitCompiledMessages() { assert.fail("unexpected submission"); },
    }));
    await assert.rejects(first.signAndSendTransactions([tx()], { abortSignal: before.signal }), /aborted/);
    const during = new AbortController();
    const second = createArtemisKitSendingSigner(address, bridge({
        async submitCompiledMessages() { during.abort(); return [receipt()]; },
    }));
    assert.deepEqual(await second.signAndSendTransactions([tx()], { abortSignal: during.signal }), [prior]);
});

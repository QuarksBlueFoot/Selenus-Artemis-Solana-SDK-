"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const keys = require("./keys-core.js");
const signers = require("./signers-core.js");
const wire = require("./kit-transaction-core.js");
const { withLegacyAbort, isAbortError } = require("./legacy-abort.cjs");

const SYSTEM = "11111111111111111111111111111111";
const seed = fill => new Uint8Array(32).fill(fill);
const lifetime = { blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi", lastValidBlockHeight: 100n };
function platformVerify(address, signature, message) {
    const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), require("./address-core.js").decodeArtemisAddress(address)]), format: "der", type: "spki" });
    return crypto.verify(null, message, key, signature);
}
function transfer(payer, cosigner, version = 0) {
    return { version, feePayer: payer, lifetimeConstraint: lifetime, instructions: [{
        programAddress: SYSTEM, data: Uint8Array.of(2, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0),
        accounts: [{ address: payer.address, role: 3, signer: payer }, { address: cosigner.address, role: 2, signer: cosigner }]
    }] };
}

test("a key pair signer has Kit's partial signer shape and signs what the platform verifies", async () => {
    const signer = signers.createArtemisKeyPairSigner(seed(1));
    assert.equal(Object.isFrozen(signer), true);
    assert.equal(signer.address, keys.createArtemisKeyPair(seed(1)).address);
    assert.equal(signers.createArtemisKeyPairSigner(keys.createArtemisKeyPair(seed(1))).address, signer.address);
    const content = Uint8Array.of(1, 2, 3);
    const [first, second] = await signer.signMessages([{ content, signatures: {} }, { content: new Uint8Array(0), signatures: {} }]);
    assert.deepEqual(Object.keys(first), [signer.address]);
    assert.equal(Object.isFrozen(first), true);
    assert.equal(platformVerify(signer.address, first[signer.address], content), true);
    assert.equal(platformVerify(signer.address, second[signer.address], new Uint8Array(0)), true);
    assert.deepEqual(await signer.signMessages([]), []);
    const generated = signers.generateArtemisKeyPairSigner();
    assert.notEqual(generated.address, signers.generateArtemisKeyPairSigner().address);
    const noop = signers.createArtemisNoopSigner(signer.address);
    assert.deepEqual(await noop.signTransactions([{}, {}]), [{}, {}]);
    assert.deepEqual(await noop.signMessages([{}]), [{}]);
    assert.throws(() => signers.createArtemisKeyPairSigner("seed"), TypeError);
    assert.throws(() => signers.createArtemisKeyPairSigner(new Uint8Array(31)), RangeError);
    assert.throws(() => signers.createArtemisNoopSigner(""), TypeError);
    // A key held elsewhere only has to name its address and sign.
    const held = keys.createArtemisKeyPair(seed(2));
    const external = signers.createArtemisKeyPairSigner({ address: held.address, sign: message => held.sign(message) });
    const compiled = wire.compileArtemisKitTransaction({ version: 0, feePayer: external, lifetimeConstraint: lifetime, instructions: [] });
    const [map] = await external.signTransactions([compiled]);
    assert.equal(platformVerify(held.address, map[held.address], compiled.messageBytes), true);
    // A signer asked to sign a transaction it is not part of refuses.
    await assert.rejects(signer.signTransactions([compiled]), /is not a signer of this transaction/);
    const broken = signers.createArtemisKeyPairSigner({ address: held.address, sign: () => new Uint8Array(63) });
    await assert.rejects(broken.signTransactions([compiled]), /64-byte signature/);
});

test("a compiled transaction is signed synchronously, in every version", () => {
    const payer = signers.createArtemisKeyPairSigner(seed(3)), cosigner = signers.createArtemisKeyPairSigner(seed(4));
    for (const version of ["legacy", 0, 1]) {
        const compiled = wire.compileArtemisKitTransaction(transfer(payer, cosigner, version));
        assert.equal(signers.isArtemisKitTransactionFullySigned(compiled), false);
        assert.throws(() => signers.getArtemisKitTransactionSignature(compiled), /fee payer has not signed/);
        const half = signers.partiallySignArtemisKitTransaction([cosigner.keyPair], compiled);
        assert.notEqual(half, compiled);
        assert.equal(compiled.signatures[cosigner.address], null);
        assert.deepEqual(Object.keys(half.signatures), Object.keys(compiled.signatures));
        assert.throws(() => signers.signArtemisKitTransaction([cosigner.keyPair], compiled), /missing signatures for /);
        // Raw secret key bytes are accepted where a key pair is.
        const full = signers.signArtemisKitTransaction([seed(3)], half);
        assert.equal(Object.isFrozen(full) && Object.isFrozen(full.signatures), true);
        assert.equal(signers.isArtemisKitTransactionFullySigned(full), true);
        for (const address of Object.keys(full.signatures)) assert.equal(platformVerify(address, full.signatures[address], full.messageBytes), true);
        assert.equal(signers.getArtemisKitTransactionSignature(full), keys.encodeArtemisSignature(full.signatures[payer.address]));
        assert.equal(signers.partiallySignArtemisKitTransaction([payer.keyPair, cosigner.keyPair], full), full);
        const bytes = wire.encodeArtemisKitTransaction(full);
        assert.deepEqual(wire.decodeArtemisKitTransaction(bytes).signatures, { ...full.signatures });
    }
    const compiled = wire.compileArtemisKitTransaction(transfer(payer, cosigner));
    const stranger = keys.createArtemisKeyPair(seed(5));
    let calls = 0;
    const counting = { address: payer.address, sign: message => { calls++; return payer.keyPair.sign(message); } };
    assert.throws(() => signers.partiallySignArtemisKitTransaction([counting, stranger], compiled), new RegExp(stranger.address + " cannot sign"));
    assert.equal(calls, 0);
    assert.throws(() => signers.partiallySignArtemisKitTransaction([payer.keyPair], { messageBytes: [1], signatures: {} }), TypeError);
});

test("verification reads the signers from the message, not from the map it is handed", () => {
    const payer = signers.createArtemisKeyPairSigner(seed(6)), cosigner = signers.createArtemisKeyPairSigner(seed(7));
    const full = signers.signArtemisKitTransaction([payer.keyPair, cosigner.keyPair], wire.compileArtemisKitTransaction(transfer(payer, cosigner)));
    const verdict = signers.verifyArtemisKitTransaction(full);
    assert.deepEqual(verdict, { valid: true, signers: [{ address: payer.address, status: "valid" }, { address: cosigner.address, status: "valid" }] });
    assert.equal(Object.isFrozen(verdict) && Object.isFrozen(verdict.signers), true);
    // The same two signatures under swapped labels are each checked against the address in that slot.
    const swapped = { messageBytes: full.messageBytes, signatures: { [payer.address]: full.signatures[cosigner.address], [cosigner.address]: full.signatures[payer.address] } };
    assert.deepEqual(signers.verifyArtemisKitTransaction(swapped).signers.map(s => s.status), ["invalid", "invalid"]);
    // A stranger's valid signature under a signer's name does not pass.
    const stranger = keys.createArtemisKeyPair(seed(8));
    const forged = { messageBytes: full.messageBytes, signatures: { ...full.signatures, [cosigner.address]: stranger.sign(full.messageBytes) } };
    assert.deepEqual(signers.verifyArtemisKitTransaction(forged).signers.map(s => s.status), ["valid", "invalid"]);
    // Nor does it pass under its own name: the second slot belongs to the address in the message.
    const relabeled = { messageBytes: full.messageBytes, signatures: { [payer.address]: full.signatures[payer.address], [stranger.address]: stranger.sign(full.messageBytes) } };
    assert.deepEqual(signers.verifyArtemisKitTransaction(relabeled).signers, [{ address: payer.address, status: "valid" }, { address: cosigner.address, status: "invalid" }]);
    const half = { messageBytes: full.messageBytes, signatures: { ...full.signatures, [cosigner.address]: null } };
    const partial = signers.verifyArtemisKitTransaction(half);
    assert.equal(partial.valid, false);
    assert.deepEqual(partial.signers.map(s => s.status), ["valid", "missing"]);
    const changed = { messageBytes: full.messageBytes.slice(), signatures: full.signatures };
    changed.messageBytes[changed.messageBytes.length - 1] ^= 1;
    assert.deepEqual(signers.verifyArtemisKitTransaction(changed).signers.map(s => s.status), ["invalid", "invalid"]);
    assert.throws(() => signers.verifyArtemisKitTransaction({ messageBytes: full.messageBytes, signatures: { [payer.address]: full.signatures[payer.address] } }), RangeError);
});

test("a message is signed by the signers it carries, in Kit's order", async () => {
    const payer = signers.createArtemisKeyPairSigner(seed(9)), cosigner = signers.createArtemisKeyPairSigner(seed(10));
    const message = transfer(payer, cosigner);
    const signed = await signers.signArtemisKitTransactionMessage(message);
    assert.deepEqual(signers.verifyArtemisKitTransaction(signed).signers.map(s => s.status), ["valid", "valid"]);
    assert.deepEqual(signed, signers.signArtemisKitTransaction([payer.keyPair, cosigner.keyPair], wire.compileArtemisKitTransaction(message)));
    // A fee payer given only as an address is left unsigned.
    const addressOnly = { ...message, feePayer: { address: payer.address }, instructions: [{ ...message.instructions[0],
        accounts: [{ address: payer.address, role: 3 }, message.instructions[0].accounts[1]] }] };
    const partial = await signers.partiallySignArtemisKitTransactionMessage(addressOnly);
    assert.equal(partial.signatures[payer.address], null);
    await assert.rejects(signers.signArtemisKitTransactionMessage(addressOnly), new RegExp("missing signatures for " + payer.address));

    const log = [], wallet = keys.createArtemisKeyPair(seed(11)), hardware = keys.createArtemisKeyPair(seed(12));
    const modifying = { address: hardware.address, async modifyAndSignTransactions(transactions, config) {
        log.push(["modify", Object.values(transactions[0].signatures).filter(Boolean).length, config?.tag]);
        return transactions.map(t => ({ ...t, signatures: { ...t.signatures, [hardware.address]: hardware.sign(t.messageBytes) } }));
    } };
    const sending = { address: wallet.address, async signAndSendTransactions(transactions, config) {
        log.push(["send", Object.values(transactions[0].signatures).filter(Boolean).length, config?.tag]);
        return transactions.map(t => wallet.sign(t.messageBytes));
    } };
    const withWallet = { ...message, instructions: [...message.instructions, { programAddress: SYSTEM,
        accounts: [{ address: hardware.address, role: 2, signer: modifying }, { address: wallet.address, role: 2, signer: sending }] }] };
    const signature = await signers.signAndSendArtemisKitTransactionMessage(withWallet, { tag: "t" });
    assert.equal(signature.length, 64);
    // The modifying signer ran first on an unsigned transaction; the sender received the other three signatures.
    assert.deepEqual(log, [["modify", 0, "t"], ["send", 3, "t"]]);
    await assert.rejects(signers.signAndSendArtemisKitTransactionMessage(message), /no sending signer/);
    // A fee payer that appears in no instruction still signs.
    const payerOnly = await signers.signArtemisKitTransactionMessage({ version: 0, feePayer: payer, lifetimeConstraint: lifetime, instructions: [] });
    assert.deepEqual(signers.verifyArtemisKitTransaction(payerOnly).signers, [{ address: payer.address, status: "valid" }]);
    // A signer that can both sign and send is the sender when no other can send, and then signs once, by sending.
    let signedInParallel = 0, received = -1;
    const both = { address: wallet.address,
        async signTransactions(transactions) { signedInParallel++; return transactions.map(t => ({ [wallet.address]: wallet.sign(t.messageBytes) })); },
        async signAndSendTransactions(transactions) {
            received = Object.values(transactions[0].signatures).filter(Boolean).length;
            return transactions.map(t => wallet.sign(t.messageBytes));
        } };
    const withBoth = { ...message, instructions: [...message.instructions, { programAddress: SYSTEM, accounts: [{ address: wallet.address, role: 2, signer: both }] }] };
    assert.equal((await signers.signAndSendArtemisKitTransactionMessage(withBoth)).length, 64);
    assert.deepEqual([signedInParallel, received], [0, 2]);
    // Without a send, the same signer signs in parallel with the others.
    assert.equal(signers.isArtemisKitTransactionFullySigned(await signers.signArtemisKitTransactionMessage(withBoth)), true);
    assert.equal(signedInParallel, 1);
    const twoSenders = { ...withWallet, instructions: [...withWallet.instructions, { programAddress: SYSTEM,
        accounts: [{ address: keys.createArtemisKeyPair(seed(13)).address, role: 2,
            signer: { address: keys.createArtemisKeyPair(seed(13)).address, signAndSendTransactions: async () => [] } }] }] };
    await assert.rejects(signers.signAndSendArtemisKitTransactionMessage(twoSenders), /more than one sending signer/);
    // Two different signers for one address are a conflict; the same signer twice is not.
    const conflicting = { ...message, instructions: [...message.instructions, { programAddress: SYSTEM,
        accounts: [{ address: payer.address, role: 2, signer: signers.createArtemisNoopSigner(payer.address) }] }] };
    await assert.rejects(signers.signArtemisKitTransactionMessage(conflicting), /more than one signer/);
    const repeated = { ...message, instructions: [...message.instructions, message.instructions[0]] };
    assert.equal(signers.isArtemisKitTransactionFullySigned(await signers.signArtemisKitTransactionMessage(repeated)), true);
    await assert.rejects(signers.signArtemisKitTransactionMessage(message, { abortSignal: AbortSignal.abort() }));
    await assert.rejects(signers.signArtemisKitTransactionMessage(null), TypeError);
});

test("a signal with neither throwIfAborted nor a reason, as React Native's has neither, signs until it is aborted", () => withLegacyAbort(async Controller => {
    const payer = signers.createArtemisKeyPairSigner(seed(9)), cosigner = signers.createArtemisKeyPairSigner(seed(10));
    const message = transfer(payer, cosigner);
    const live = new Controller();
    const signed = await signers.signArtemisKitTransactionMessage(message, { abortSignal: live.signal });
    assert.deepEqual(signed, await signers.signArtemisKitTransactionMessage(message));
    assert.equal(signers.isArtemisKitTransactionFullySigned(await signers.partiallySignArtemisKitTransactionMessage(message, { abortSignal: live.signal })), true);
    // A wallet that sends: the signal is checked before signing, before sending and after.
    const wallet = keys.createArtemisKeyPair(seed(11));
    let sent = 0, onSend = () => {};
    const sending = { address: wallet.address, async signAndSendTransactions(transactions) { sent++; onSend(); return transactions.map(t => wallet.sign(t.messageBytes)); } };
    const withWallet = { ...message, instructions: [...message.instructions, { programAddress: SYSTEM, accounts: [{ address: wallet.address, role: 2, signer: sending }] }] };
    assert.equal((await signers.signAndSendArtemisKitTransactionMessage(withWallet, { abortSignal: live.signal })).length, 64);
    assert.equal(sent, 1);
    const during = new Controller();
    onSend = () => during.abort();
    await assert.rejects(signers.signAndSendArtemisKitTransactionMessage(withWallet, { abortSignal: during.signal }), isAbortError);
    assert.equal(sent, 2);
    onSend = () => {};
    // Aborted while the other signers sign: the wallet is not asked to send.
    const signing = new Controller();
    const slow = { address: cosigner.address, async signTransactions(transactions) { signing.abort(); return transactions.map(t => ({ [cosigner.address]: cosigner.keyPair.sign(t.messageBytes) })); } };
    const withSlow = { ...withWallet, instructions: [{ ...message.instructions[0], accounts: [message.instructions[0].accounts[0], { address: cosigner.address, role: 2, signer: slow }] }, withWallet.instructions[1]] };
    await assert.rejects(signers.signAndSendArtemisKitTransactionMessage(withSlow, { abortSignal: signing.signal }), isAbortError);
    assert.equal(sent, 2);
    live.abort(new Error("dropped by the platform"));
    await assert.rejects(signers.signArtemisKitTransactionMessage(message, { abortSignal: live.signal }), isAbortError);
    await assert.rejects(signers.partiallySignArtemisKitTransactionMessage(message, { abortSignal: live.signal }), isAbortError);
    await assert.rejects(signers.signAndSendArtemisKitTransactionMessage(withWallet, { abortSignal: live.signal }), isAbortError);
    assert.equal(sent, 2);
    // A signer that changes the transaction is not asked once the signal is aborted.
    const hardware = keys.createArtemisKeyPair(seed(12));
    let modified = 0;
    const modifying = { address: hardware.address, async modifyAndSignTransactions(transactions) {
        modified++;
        return transactions.map(t => ({ ...t, signatures: { ...t.signatures, [hardware.address]: hardware.sign(t.messageBytes) } }));
    } };
    const withHardware = { ...message, instructions: [...message.instructions, { programAddress: SYSTEM, accounts: [{ address: hardware.address, role: 2, signer: modifying }] }] };
    await assert.rejects(signers.signArtemisKitTransactionMessage(withHardware, { abortSignal: live.signal }), isAbortError);
    assert.equal(modified, 0);
    assert.equal(signers.isArtemisKitTransactionFullySigned(await signers.signArtemisKitTransactionMessage(withHardware, { abortSignal: new Controller().signal })), true);
    assert.equal(modified, 1);
}));

test("matched signers sign with their advertised keys", async () => {
    const content = Uint8Array.of(11);
    const matched = await signers.grindArtemisKeyPairSigners({ matches: /./, amount: 2 });
    matched.push(await signers.grindArtemisKeyPairSigner({ matches: /./ }));
    assert.equal(matched.length, 3);
    for (const signer of matched) {
        const [map] = await signer.signMessages([{ content }]);
        assert.ok(keys.verifyArtemisSignature(signer.address, map[signer.address], content));
        signer.keyPair.destroy();
    }
});

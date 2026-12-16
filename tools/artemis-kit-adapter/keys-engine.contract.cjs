"use strict";
// One corpus of seeds, messages and encodings from a fixed stream, and a digest
// of everything the key and signer surfaces compute from it. The digest was
// taken on Node, where keys.contract.cjs checks results of the same kinds, from
// the same kind of stream, against the platform's own Ed25519 and hashes. An
// engine that reaches the same digest computes the same keys, signatures, curve
// answers and derived addresses. Nothing here needs Node: the file runs on
// Hermes as it is, where there is no platform cryptography to compare with.
const test = require("node:test");
const assert = require("node:assert/strict");
const keys = require("./keys-core.js");
const signers = require("./signers-core.js");
const wire = require("./kit-transaction-core.js");
const { encodeArtemisAddress } = require("./address-core.js");

// Deterministic bytes: nothing here is a key anyone holds.
function stream(seed) {
    let state = seed >>> 0;
    const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
    return { bytes: length => Uint8Array.from({ length }, next), int: below => ((next() << 8) | next()) % below };
}
const hex = bytes => Array.from(bytes, byte => (byte < 16 ? "0" : "") + byte.toString(16)).join("");

test("keys, signatures, curve answers and derived addresses are the same on every engine", () => {
    const source = stream(0x5eed2026);
    // A running hash: each result is folded in as it is produced, so the order matters too.
    let digest = new Uint8Array(32);
    function fold(...parts) {
        for (const part of parts) {
            const bytes = typeof part === "string" ? Uint8Array.from(part, character => character.charCodeAt(0)) : part;
            const joined = new Uint8Array(32 + bytes.length);
            joined.set(digest);
            joined.set(bytes, 32);
            digest = keys.artemisSha256(joined);
        }
    }
    const flag = value => Uint8Array.of(value ? 1 : 0);
    const pairs = [];
    for (let i = 0; i < 120; i++) {
        const secret = source.bytes(32);
        // Lengths cross both hash block boundaries and reach a version 1 transaction.
        const message = source.bytes(i % 7 === 0 ? source.int(4200) : source.int(280));
        const pair = keys.createArtemisKeyPair(secret);
        const signature = pair.sign(message);
        assert.equal(keys.verifyArtemisSignature(pair.address, signature, message), true);
        const text = keys.encodeArtemisSignature(signature);
        assert.deepEqual(keys.decodeArtemisSignature(text), signature);
        const at = source.int(64 * 8);
        signature[at >> 3] ^= 1 << (at & 7);
        const forged = keys.verifyArtemisSignature(pair.address, signature, message);
        assert.equal(forged, false);
        fold(pair.address, pair.publicKey, text, flag(forged), keys.artemisSha512(message));
        pairs.push(pair);
    }
    let onCurve = 0;
    for (let i = 0; i < 600; i++) {
        const answer = keys.isArtemisOnCurve(source.bytes(32));
        if (answer) onCurve++;
        fold(flag(answer));
    }
    // About half of all 32-byte strings decode to a point.
    assert.ok(onCurve > 240 && onCurve < 360, String(onCurve));
    const program = encodeArtemisAddress(source.bytes(32));
    for (let i = 0; i < 60; i++) {
        const seeds = [source.bytes(source.int(33)), "seed-" + i, source.bytes(32)];
        const [address, bump] = keys.findArtemisProgramAddress({ programAddress: program, seeds });
        assert.equal(keys.isArtemisOnCurve(address), false);
        assert.equal(keys.createArtemisProgramAddress({ programAddress: program, seeds: [...seeds, Uint8Array.of(bump)] }), address);
        fold(address, Uint8Array.of(bump), keys.createArtemisAddressWithSeed({ baseAddress: pairs[i].address, programAddress: program, seed: "stake:" + i }));
    }
    // Transfers signed through the signer surface, in each message version.
    for (const [index, version] of ["legacy", 0, 1].entries()) {
        const payer = pairs[index], cosigner = pairs[index + 3];
        const message = { version, feePayer: { address: payer.address }, lifetimeConstraint: { blockhash: encodeArtemisAddress(source.bytes(32)), lastValidBlockHeight: 1000n },
            instructions: [{ programAddress: "11111111111111111111111111111111", data: Uint8Array.of(2, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0),
                accounts: [{ address: payer.address, role: 3 }, { address: cosigner.address, role: 2 }] }] };
        const signed = signers.signArtemisKitTransaction([payer, cosigner], wire.compileArtemisKitTransaction(message));
        assert.equal(signers.isArtemisKitTransactionFullySigned(signed), true);
        assert.deepEqual(signers.verifyArtemisKitTransaction(signed).signers.map(signer => signer.status), ["valid", "valid"]);
        fold(wire.encodeArtemisKitTransaction(signed), signers.getArtemisKitTransactionSignature(signed));
    }
    assert.equal(hex(digest), "457090420d135720e560f027b1c25bed147f32a42c8d662033f834f440acea41");
});

test("a prepared verifier and the curve test at its extremes are the same on every engine", () => {
    const source = stream(0x5eed2028), answers = [];
    for (let i = 0; i < 10; i++) {
        const pair = keys.createArtemisKeyPair(source.bytes(32));
        const verifier = keys.createArtemisVerifier(i % 2 ? pair.address : pair.publicKey);
        assert.equal(verifier.address, pair.address);
        // Nine pairs of checks: the table is completed after the fifth check.
        for (let n = 0; n < 9; n++) {
            const message = source.bytes(source.int(200)), signature = pair.sign(message);
            assert.equal(verifier.verify(signature, message), true);
            const at = source.int(64 * 8);
            signature[at >> 3] ^= 1 << (at & 7);
            assert.equal(verifier.verify(signature, message), false);
            assert.equal(keys.verifyArtemisSignature(pair.address, signature, message), false);
        }
        const stranger = keys.createArtemisVerifier(encodeArtemisAddress(source.bytes(32)));
        const message = source.bytes(12), signature = pair.sign(message);
        for (let n = 0; n < 7; n++) assert.equal(stranger.verify(signature, message), false);
    }
    // Encodings where deciding a square takes its longest and its shortest walk: small values,
    // values just under 2^255 and single bits.
    for (let k = 0; k < 256; k++) {
        const small = new Uint8Array(32), high = new Uint8Array(32).fill(255), bit = new Uint8Array(32);
        small[0] = k; small[1] = k >> 3;
        high[0] = 255 - k; high[31] = 127;
        bit[k >> 3] = 1 << (k & 7);
        answers.push(keys.isArtemisOnCurve(small) ? 1 : 0, keys.isArtemisOnCurve(high) ? 1 : 0, keys.isArtemisOnCurve(bit) ? 1 : 0);
    }
    assert.equal(hex(keys.artemisSha256(Uint8Array.from(answers))), "9b80214b0fb369f9078a730656ae47011eaf38ecb61c6778b71c6700458566a3");
});

test("a timer can cancel a wide search before its first full window", async () => {
    const source = stream(91);
    const signal = { aborted: false };
    let generated = 0, visited = 0;
    setTimeout(() => { signal.aborted = true; }, 0);
    await assert.rejects(keys.grindArtemisKeyPair({
        concurrency: 256, maxAttempts: 256, abortSignal: signal,
        random(bytes) { generated++; bytes.set(source.bytes(32)); },
        matches() {
            visited++;
            const until = Date.now() + 5;
            while (Date.now() < until) { /* simulate a slow predicate */ }
            return false;
        }
    }), { name: "AbortError" });
    assert.equal(generated, 1);
    assert.ok(visited > 0 && visited < 256);
});

test("a search steps along the curve to the same keys on every engine", async () => {
    const source = stream(0x5eed2027), message = Uint8Array.of(4, 5, 6), found = [];
    for (const stop of [1, 2, 3, 4, 701, 1024, 1030]) {
        let visited = 0;
        const pair = await keys.grindArtemisKeyPair({
            maxAttempts: stop, random(bytes) { bytes.set(source.bytes(32)); }, matches: () => ++visited === stop
        });
        const signature = pair.sign(message);
        assert.equal(keys.verifyArtemisSignature(pair.address, signature, message), true);
        assert.throws(() => pair.secretKey());
        found.push(pair.address, hex(signature));
        pair.destroy();
    }
    assert.equal(hex(keys.artemisSha256(Uint8Array.from(found.join(","), character => character.charCodeAt(0)))), "33ddfb6ea818d52fc959d202d7b86b22a046c605d0c45ca639aeecfd62d99b4c");
});

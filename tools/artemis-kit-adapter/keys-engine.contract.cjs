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

test("a key file is written and read as the same text on every engine", () => {
    const source = stream(0xf11e);
    const ascii = bytes => String.fromCharCode.apply(null, bytes);
    for (let round = 0; round < 24; round++) {
        const pair = keys.createArtemisKeyPair(source.bytes(32), { extractable: true });
        const secret = pair.secretKey();
        // The file is the array as JSON writes it: no spaces, no leading zeros.
        const file = keys.encodeArtemisKeyFile(secret);
        assert.ok(file instanceof Uint8Array);
        assert.equal(ascii(file), JSON.stringify(Array.from(secret)));
        assert.deepEqual(keys.encodeArtemisKeyFile(pair), file);
        // Bytes or text, and with the white space JSON allows, it reads back to the same 64 bytes.
        assert.deepEqual(keys.decodeArtemisKeyFile(file), secret);
        assert.deepEqual(keys.decodeArtemisKeyFile(ascii(file)), secret);
        assert.deepEqual(keys.decodeArtemisKeyFile(" \t[\r\n " + Array.from(secret).join(" ,\n\t") + " ]\r\n"), secret);
        assert.deepEqual(keys.decodeArtemisKeyFile(JSON.stringify(Array.from(secret), null, 4)), secret);
        // What was given is not changed by writing it, and the copy handed back is the caller's to clear.
        assert.deepEqual(secret, pair.secretKey());
        keys.decodeArtemisKeyFile(file).fill(0);
        assert.deepEqual(keys.decodeArtemisKeyFile(file), secret);
    }
    // The longest file a key can have, every number of three digits, and a file as long as is read at all.
    const longSeed = new Uint8Array(32).fill(200);
    longSeed.set([100, 118, 198, 235]);   // found by searching: one key in about eight million has no byte under 100
    const longest = keys.createArtemisKeyPair(longSeed, { extractable: true }).secretKey();
    assert.equal(longest.every(byte => byte >= 100), true);
    assert.equal(keys.encodeArtemisKeyFile(longest).length, 257);
    assert.equal(ascii(keys.encodeArtemisKeyFile(longest)), JSON.stringify(Array.from(longest)));
    assert.deepEqual(keys.decodeArtemisKeyFile(keys.encodeArtemisKeyFile(longest)), longest);
    assert.deepEqual(keys.decodeArtemisKeyFile(" ".repeat(4096 - 257) + ascii(keys.encodeArtemisKeyFile(longest))), longest);
    assert.throws(() => keys.decodeArtemisKeyFile(" ".repeat(4097 - 257) + ascii(keys.encodeArtemisKeyFile(longest))), RangeError);
    // Every byte value is written as itself.
    for (const fill of [0, 1, 9, 10, 99, 100, 101, 199, 200, 255]) {
        const secret = keys.createArtemisKeyPair(new Uint8Array(32).fill(fill), { extractable: true }).secretKey();
        assert.equal(ascii(keys.encodeArtemisKeyFile(secret)), "[" + Array.from(secret).join(",") + "]");
    }
});

test("a key file that is not one is refused by where it went wrong, never by what it held", () => {
    const pair = keys.createArtemisKeyPair(new Uint8Array(32).fill(7), { extractable: true });
    const secret = Array.from(pair.secretKey());
    const text = JSON.stringify(secret), where = message => Number(/ at position (\d+)$/.exec(message)[1]);
    const refused = (file, kind, position) => {
        let error = null;
        try { keys.decodeArtemisKeyFile(file); } catch (thrown) { error = thrown; }
        assert.ok(error instanceof kind, String(file).slice(0, 40) + ": " + (error && error.message));
        if (position !== undefined) assert.equal(where(error.message), position, error.message);
        // No number from the file is repeated in the message, apart from the position and a count.
        assert.equal(/\b7,7\b/.test(error.message), false);
        return error;
    };
    refused("", SyntaxError, 0);
    refused("   ", SyntaxError, 3);
    refused("{" + text.slice(1), SyntaxError, 0);
    refused("\ufeff" + text, SyntaxError, 0);
    refused("[]", SyntaxError, 1);
    refused("[,", SyntaxError, 1);
    refused(text.slice(0, -1), SyntaxError, text.length - 1);
    refused(text + "]", SyntaxError, text.length);
    refused(text + "\n[1]", SyntaxError, text.length + 1);
    refused(text.replace(",", ",,"), SyntaxError, 3);
    refused(text.replace(",", ";"), SyntaxError, 2);
    refused(text.replace("[7", "[07"), SyntaxError, 1);
    refused(text.replace("[7", "[-7"), SyntaxError, 1);
    refused(text.replace("[7", "[7.0"), SyntaxError, 2);
    refused(text.replace("[7", "[7e0"), SyntaxError, 2);
    refused(text.replace("[7", "[7:"), SyntaxError, 2);
    refused(text.replace("[7", "[7/"), SyntaxError, 2);
    refused(text.replace("[7", "[\"7\""), SyntaxError, 1);
    refused(text.replace("[7", "[256"), SyntaxError, 1);
    refused(text.replace("[7", "[1000"), SyntaxError, 1);
    refused(text.replace("[7", "[null"), SyntaxError, 1);
    // One number short and one number over.
    assert.match(refused(JSON.stringify(secret.slice(0, 63)), SyntaxError).message, /expected 64 numbers and found 63/);
    assert.match(refused(JSON.stringify(secret.concat([1])), SyntaxError).message, /expected 64 numbers and found more/);
    assert.match(refused(JSON.stringify(secret.slice(0, 32)), SyntaxError).message, /found 32/);
    // 64 numbers that are not a key pair: the public half has to belong to the secret half.
    const other = Array.from(keys.createArtemisKeyPair(new Uint8Array(32).fill(8)).publicKey);
    refused(JSON.stringify(secret.slice(0, 32).concat(other)), RangeError);
    for (const index of [0, 31, 32, 63]) {
        const changed = secret.slice();
        changed[index] ^= 1;
        refused(JSON.stringify(changed), RangeError);
    }
    refused("[" + "1,".repeat(3000) + "1]", RangeError);
    refused(new Uint8Array(5000), RangeError);
    for (const bad of [undefined, null, 5, secret, {}, new Uint16Array(4)]) assert.throws(() => keys.decodeArtemisKeyFile(bad), TypeError);

    // Writing refuses what could not be read back, and a pair that does not give up its secret.
    for (const bad of [undefined, null, 5, "key", new Uint8Array(32), new Uint8Array(63), new Uint8Array(65), secret]) assert.throws(() => keys.encodeArtemisKeyFile(bad), RangeError);
    assert.throws(() => keys.encodeArtemisKeyFile(Uint8Array.from(secret.slice(0, 32).concat(other))), RangeError);
    assert.throws(() => keys.encodeArtemisKeyFile(keys.createArtemisKeyPair(new Uint8Array(32).fill(7))), /not extractable/);
});

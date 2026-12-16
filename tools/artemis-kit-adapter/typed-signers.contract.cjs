"use strict";
// ML-DSA-44 against NIST's vectors, typed signer addresses against the program
// address rule they are defined by, and V2 transactions against the layout
// SIMD-0759 gives. Nothing here needs Node: the file runs on Hermes as it is.
// typed-signers-host.contract.cjs compares the same code with the platform's
// own ML-DSA and SHAKE where a platform has them.
const test = require("node:test");
const assert = require("node:assert/strict");
const typed = require("./typed-signers-core.js");
const keys = require("./keys-core.js");
const v1 = require("./v1-core.js");
const { decodeArtemisAddress, encodeArtemisAddress } = require("./address-core.js");
const vectors = require("./typed-signers.vectors.json");

const fromHex = text => Uint8Array.from({ length: text.length / 2 }, (_, i) => parseInt(text.slice(2 * i, 2 * i + 2), 16));
const hex = bytes => Array.from(bytes, byte => (byte < 16 ? "0" : "") + byte.toString(16)).join("");
const digest = bytes => hex(keys.artemisSha256(bytes));
const ascii = text => Uint8Array.from(text, character => character.charCodeAt(0));
// Deterministic bytes: nothing here is a key anyone holds.
function stream(seed) {
    let state = seed >>> 0;
    const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
    return { bytes: length => Uint8Array.from({ length }, next), int: below => ((next() << 8) | next()) % below };
}
const SYSTEM = "11111111111111111111111111111111";
const EDGES = [
    "z at the bound, refused", "z one short of the bound, accepted", "low part at the bound, refused",
    "low part one short of the bound, accepted", "eighty-one hints, refused", "eighty hints, accepted",
    // The rarest: an attempt that passes both size checks and is refused because c * t0 is too large. This one
    // turned up after seventy million signatures.
    "c * t0 too large, refused"
];
const fixed = out => out.fill(7);

test("SHAKE128 and SHAKE256 give the standard's answers at every block boundary", () => {
    assert.equal(hex(typed.artemisShake128(new Uint8Array(0), 32)), "7f9c2ba4e88f827d616045507605853ed73b8093f6efbc88eb1a6eacfa66ef26");
    assert.equal(hex(typed.artemisShake256(new Uint8Array(0), 64)),
        "46b9dd2b0ba88d13233b3feb743eeb243fcd52ea62b81b82b50c27646ed5762fd75dc4ddd8c0f200cb05019d67b592f6fc821c49479ab48640292eacb3b7c4be");
    assert.equal(hex(typed.artemisShake256(ascii("abc"), 32)), "483366601360a8771c6863080cc4114d8db44530f8f1e1ee4f94ea37e78b5739");
    assert.equal(hex(typed.artemisShake128(ascii("abc"), 32)), "5881092dd818bf5cf8a3ddb793fbcba74097d5c526a6d35f97b83351940f2cc8");
    // A longer output starts with a shorter one, and an input one byte either side of a block is not that block's.
    const source = stream(0x5a4e);
    let folded = new Uint8Array(32);
    for (const [shake, block] of [[typed.artemisShake128, 168], [typed.artemisShake256, 136]]) {
        for (const length of [0, 1, 3, 4, 5, 7, 8, 9, block - 1, block, block + 1, 2 * block - 1, 2 * block, 2 * block + 1, 1000]) {
            const input = source.bytes(length);
            const long = shake(input, 3 * block + 5);
            for (const size of [0, 1, block - 1, block, block + 1, 2 * block]) assert.deepEqual(shake(input, size), long.subarray(0, size));
            const joined = new Uint8Array(32 + long.length);
            joined.set(folded); joined.set(long, 32);
            folded = keys.artemisSha256(joined);
        }
    }
    // Taken on Node, where the host contract compares the same calls with the platform's SHAKE.
    assert.equal(hex(folded), "56e71fdc500e3e274d7c90e7351b93afbe5e919b0435f0d8c253d418cf586011");
    assert.throws(() => typed.artemisShake256("abc", 32), RangeError);
    assert.throws(() => typed.artemisShake256(new Uint8Array(1), -1), RangeError);
    assert.throws(() => typed.artemisShake128(new Uint8Array(1), 1.5), RangeError);
});

test("key generation produces the keys of every NIST case, and reads its own private keys back", () => {
    assert.equal(vectors.keyGeneration.length, 25);
    for (const each of vectors.keyGeneration) {
        const pair = typed.createArtemisMlDsaKeyPair(fromHex(each.seed), { derivation: "fips-204", extractable: true });
        assert.equal(pair.publicKey.length, 1312);
        assert.equal(digest(pair.publicKey), each.publicKeyDigest, "public key " + each.id);
        const secret = pair.secretKey();
        assert.equal(secret.length, 2560);
        assert.equal(digest(secret), each.secretKeyDigest, "private key " + each.id);
        assert.deepEqual(pair.seed(), fromHex(each.seed));
        const again = typed.createArtemisMlDsaKeyPair(secret, { extractable: true });
        assert.deepEqual(again.publicKey, pair.publicKey);
        assert.deepEqual(again.secretKey(), secret);
        assert.throws(() => again.seed(), /not created from a seed/);
    }
});

test("signatures are NIST's byte for byte, deterministic and hedged", () => {
    assert.equal(vectors.signing.filter(each => each.deterministic).length, 3);
    assert.equal(vectors.signing.filter(each => !each.deterministic).length, 3);
    for (const each of vectors.signing) {
        const pair = typed.createArtemisMlDsaKeyPair(fromHex(each.secretKey));
        assert.equal(digest(pair.publicKey), each.publicKeyDigest);
        const message = fromHex(each.message), context = fromHex(each.context);
        const options = each.deterministic ? { deterministic: true, context } : { context, random: out => out.set(fromHex(each.random)) };
        const signature = pair.sign(message, options);
        assert.equal(signature.length, 2420);
        assert.equal(digest(signature), each.signatureDigest, "signature " + each.id);
        assert.equal(typed.verifyArtemisMlDsaSignature(pair.publicKey, signature, message, { context }), true);
        // The context is part of what is signed.
        assert.equal(typed.verifyArtemisMlDsaSignature(pair.publicKey, signature, message), false);
    }
});

test("verification accepts and refuses what NIST's cases say, with or without a prepared key", () => {
    const reasons = new Set();
    for (const each of vectors.verification) {
        const publicKey = fromHex(each.publicKey), signature = fromHex(each.signature), message = fromHex(each.message), context = fromHex(each.context);
        reasons.add(each.reason);
        assert.equal(typed.verifyArtemisMlDsaSignature(publicKey, signature, message, { context }), each.expected, each.reason + " " + each.id);
        const verifier = typed.createArtemisMlDsaVerifier(publicKey);
        assert.equal(verifier.verify(signature, message, { context }), each.expected, each.reason + " " + each.id);
        // A prepared key answers the same the second time: nothing of one call is left for the next.
        assert.equal(verifier.verify(signature, message, { context }), each.expected);
        assert.deepEqual(verifier.publicKey, publicKey);
    }
    assert.deepEqual([...reasons].sort(), ["modified message", "modified signature - commitment", "modified signature - hint", "modified signature - z", "valid"]);
});

test("a seed becomes a key the way the proposal derives one", () => {
    const seed = stream(11).bytes(32);
    const label = ascii("solana-ml-dsa-44-key-derive-v1");
    const joined = new Uint8Array(label.length + 32);
    joined.set(label); joined.set(seed, label.length);
    const direct = typed.createArtemisMlDsaKeyPair(keys.artemisSha256(joined), { derivation: "fips-204" });
    const derived = typed.createArtemisMlDsaKeyPair(seed);
    assert.deepEqual(derived.publicKey, direct.publicKey);
    assert.deepEqual(typed.createArtemisMlDsaKeyPair(seed, { derivation: "simd-0759" }).publicKey, direct.publicKey);
    assert.notDeepEqual(typed.createArtemisMlDsaKeyPair(seed, { derivation: "fips-204" }).publicKey, direct.publicKey);
    assert.equal(derived.scheme, 1);
    assert.equal(derived.algorithm, "ML-DSA-44");
    assert.equal(derived.extractable, false);
    assert.ok(Object.isFrozen(derived));
    // The same seed is also an Ed25519 key, under a different address.
    assert.notEqual(keys.createArtemisKeyPair(seed).address, derived.address);
    // A generated pair comes from the random source and nothing else.
    const generated = typed.generateArtemisMlDsaKeyPair({ random: out => out.set(seed), extractable: true });
    assert.deepEqual(generated.publicKey, derived.publicKey);
    assert.deepEqual(generated.seed(), seed);
    assert.throws(() => typed.generateArtemisMlDsaKeyPair({ random: () => {} }), /no entropy/);
    assert.throws(() => typed.generateArtemisMlDsaKeyPair({ random: 5 }), TypeError);
    assert.throws(() => typed.generateArtemisMlDsaKeyPair(null), TypeError);
});

test("a key pair keeps its secret, signs both ways and stops when destroyed", () => {
    const seed = stream(12).bytes(32), message = ascii("typed signers");
    const pair = typed.createArtemisMlDsaKeyPair(seed);
    assert.throws(() => pair.secretKey(), /not extractable/);
    assert.throws(() => pair.seed(), /not extractable/);
    const plain = pair.sign(message, { deterministic: true });
    assert.deepEqual(pair.sign(message, { deterministic: true }), plain);
    const hedged = pair.sign(message, { random: fixed });
    assert.notDeepEqual(hedged, plain);
    assert.deepEqual(pair.sign(message, { random: fixed }), hedged);
    for (const signature of [plain, hedged]) assert.equal(typed.verifyArtemisMlDsaSignature(pair.publicKey, signature, message), true);
    // An empty message and a long one.
    for (const length of [0, 1, 135, 136, 137, 5000]) {
        const body = stream(length).bytes(length), signature = pair.sign(body, { deterministic: true });
        assert.equal(typed.verifyArtemisMlDsaSignature(pair.publicKey, signature, body), true);
        if (length > 0) { body[length - 1] ^= 1; assert.equal(typed.verifyArtemisMlDsaSignature(pair.publicKey, signature, body), false); }
    }
    // A hedged signature needs entropy: a source that gives none is refused, not signed with.
    assert.throws(() => pair.sign(message, { random: () => {} }), /no entropy/);
    assert.throws(() => pair.sign(message, { random: "yes" }), /must fill a Uint8Array/);
    // Without options.random the source is the host's crypto.getRandomValues. Where there is none, that is an
    // error and not a weaker source, and deterministic signing goes on working.
    const own = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    const host = value => Object.defineProperty(globalThis, "crypto", { value, configurable: true, writable: true });
    try {
        host({ getRandomValues: fixed });
        assert.deepEqual(pair.sign(message), hedged);
        assert.equal(typed.generateArtemisMlDsaKeyPair().address, typed.createArtemisMlDsaKeyPair(new Uint8Array(32).fill(7)).address);
        host({ getRandomValues: () => {} });
        assert.throws(() => pair.sign(message), /no entropy/);
        assert.throws(() => typed.generateArtemisMlDsaKeyPair(), /no entropy/);
        for (const missing of [undefined, {}, { getRandomValues: 5 }]) {
            host(missing);
            assert.throws(() => pair.sign(message), /No secure random source/);
            assert.throws(() => typed.generateArtemisMlDsaKeyPair(), /No secure random source/);
            assert.deepEqual(pair.sign(message, { deterministic: true }), plain);
            assert.deepEqual(pair.sign(message, { random: fixed }), hedged);
        }
    } finally {
        if (own) Object.defineProperty(globalThis, "crypto", own); else delete globalThis.crypto;
    }
    assert.throws(() => pair.sign("text"), RangeError);
    assert.throws(() => pair.sign(message, null), TypeError);
    assert.throws(() => pair.sign(message, { deterministic: true, context: new Uint8Array(256) }), RangeError);
    assert.throws(() => pair.sign(message, { deterministic: true, context: "label" }), RangeError);
    assert.equal(pair.sign(message, { deterministic: true, context: new Uint8Array(255) }).length, 2420);
    // The public key handed out is a copy.
    const copy = pair.publicKey;
    copy.fill(0);
    assert.notDeepEqual(pair.publicKey, copy);
    const address = pair.address;
    pair.destroy();
    assert.throws(() => pair.sign(message, { deterministic: true }), /destroyed/);
    assert.equal(pair.address, address);
    const open = typed.createArtemisMlDsaKeyPair(seed, { extractable: true });
    open.sign(message, { deterministic: true });
    open.destroy();
    assert.throws(() => open.secretKey(), /destroyed/);
    assert.throws(() => open.seed(), /destroyed/);
    // A pair destroyed before it ever signed is destroyed all the same.
    const unused = typed.createArtemisMlDsaKeyPair(seed);
    unused.destroy();
    assert.throws(() => unused.sign(message, { deterministic: true }), /destroyed/);
});

test("arguments of the wrong kind or length are refused, and a private key whose parts disagree is too", () => {
    const pair = typed.createArtemisMlDsaKeyPair(stream(13).bytes(32), { extractable: true });
    const secret = pair.secretKey(), publicKey = pair.publicKey, message = ascii("m");
    const signature = pair.sign(message, { deterministic: true });
    for (const bad of [new Uint8Array(31), new Uint8Array(33), new Uint8Array(64), new Uint8Array(2559), [1, 2, 3], "seed", undefined]) {
        assert.throws(() => typed.createArtemisMlDsaKeyPair(bad), RangeError);
    }
    assert.throws(() => typed.createArtemisMlDsaKeyPair(new Uint8Array(32), { derivation: "bip-39" }), RangeError);
    assert.throws(() => typed.createArtemisMlDsaKeyPair(new Uint8Array(32), 7), TypeError);
    // rho (the matrix), K (not checked: it is only a signing secret), tr, s1, s2, t0.
    for (const [at, refused] of [[0, true], [40, false], [64, true], [130, true], [600, true], [900, true], [2559, true]]) {
        const changed = secret.slice();
        changed[at] ^= 1;
        if (refused) assert.throws(() => typed.createArtemisMlDsaKeyPair(changed), /do not belong together/, "byte " + at);
        else assert.deepEqual(typed.createArtemisMlDsaKeyPair(changed).publicKey, publicKey);
    }
    // A coefficient of s1 outside -2..2 is not a key at all.
    const outside = secret.slice();
    outside[128] |= 7;
    assert.throws(() => typed.createArtemisMlDsaKeyPair(outside), /do not belong together/);
    assert.throws(() => typed.verifyArtemisMlDsaSignature(publicKey.subarray(1), signature, message), RangeError);
    assert.throws(() => typed.verifyArtemisMlDsaSignature(publicKey, signature.subarray(1), message), RangeError);
    assert.throws(() => typed.verifyArtemisMlDsaSignature(publicKey, signature, "m"), RangeError);
    assert.throws(() => typed.verifyArtemisMlDsaSignature(publicKey, signature, message, { context: new Uint8Array(256) }), RangeError);
    assert.throws(() => typed.createArtemisMlDsaVerifier(new Uint8Array(1311)), RangeError);
    const verifier = typed.createArtemisMlDsaVerifier(publicKey);
    assert.throws(() => verifier.verify(new Uint8Array(64), message), RangeError);
    assert.throws(() => verifier.verify(signature, [109]), RangeError);
    assert.throws(() => verifier.verify(signature, message, 3), TypeError);
    // The verifier copied the key it was given.
    const given = publicKey.slice(), held = typed.createArtemisMlDsaVerifier(given);
    given.fill(0);
    assert.equal(held.verify(signature, message), true);
});

test("every part of a signature is checked: the challenge, each coefficient's size and each hint", () => {
    const pair = typed.createArtemisMlDsaKeyPair(stream(14).bytes(32));
    const message = ascii("checked"), signature = pair.sign(message, { deterministic: true });
    const verifier = typed.createArtemisMlDsaVerifier(pair.publicKey);
    assert.equal(verifier.verify(signature, message), true);
    // One bit anywhere: the challenge, each of the four z polynomials, the hint positions and the hint counts.
    for (const at of [0, 31, 32, 607, 608, 1183, 1184, 1759, 1760, 2335, 2336, 2416, 2417, 2418, 2419]) {
        for (const bit of [1, 128]) {
            const changed = signature.slice();
            changed[at] ^= bit;
            assert.equal(verifier.verify(changed, message), false, "byte " + at);
        }
    }
    // A z coefficient at the limit of its size: GAMMA1 - z packs as 18 bits, so 0 is z = 2^17, beyond the bound.
    const wide = signature.slice();
    wide[32] = 0; wide[33] = 0; wide[34] &= 0xfc;
    assert.equal(verifier.verify(wide, message), false);
    // Hints must rise within a polynomial, their counts must not fall, and nothing may follow the last.
    const hintAt = 2336, counts = Array.from(signature.subarray(hintAt + 80, hintAt + 84));
    assert.ok(counts[3] >= 2 && counts[3] < 80, "a usual signature carries some hints and not all eighty");
    const first = counts.findIndex((count, i) => count - (i === 0 ? 0 : counts[i - 1]) >= 2), start = first === 0 ? 0 : counts[first - 1];
    assert.ok(first >= 0, "some polynomial carries two hints");
    const swapped = signature.slice();
    swapped[hintAt + start] = signature[hintAt + start + 1]; swapped[hintAt + start + 1] = signature[hintAt + start];
    assert.equal(verifier.verify(swapped, message), false, "hints out of order");
    const repeated = signature.slice();
    repeated[hintAt + start + 1] = signature[hintAt + start];
    assert.equal(verifier.verify(repeated, message), false, "a hint twice");
    // The same hint named twice with every other hint still in place: the hints are the same set, so the
    // challenge still matches, and only the rule that positions rise refuses it.
    const twice = signature.slice();
    twice.copyWithin(hintAt + start + 1, hintAt + start, hintAt + 79);
    for (let i = first; i < 4; i++) twice[hintAt + 80 + i] = counts[i] + 1;
    assert.equal(verifier.verify(twice, message), false, "a hint named twice among the same hints");
    const falling = signature.slice();
    falling[hintAt + 80] = counts[3]; falling[hintAt + 81] = 0;
    assert.equal(verifier.verify(falling, message), false, "counts falling");
    const over = signature.slice();
    over[hintAt + 83] = 81;
    assert.equal(verifier.verify(over, message), false, "more than eighty hints");
    const trailing = signature.slice();
    trailing[hintAt + counts[3]] = 1;
    assert.equal(verifier.verify(trailing, message), false, "a position after the last hint");
    // Random bytes are never a signature, and never an error.
    const source = stream(99);
    for (let i = 0; i < 8; i++) assert.equal(verifier.verify(source.bytes(2420), message), false);
    assert.equal(verifier.verify(new Uint8Array(2420), message), false);
    // The untouched signature still verifies after all of that: no call left anything behind.
    assert.equal(verifier.verify(signature, message), true);
});

test("signatures at the edge of each bound are another implementation's, and one past the edge is refused", () => {
    const edges = vectors.edges;
    const pair = typed.createArtemisMlDsaKeyPair(fromHex(edges.seed), { derivation: "fips-204" });
    const publicKey = pair.publicKey, verifier = typed.createArtemisMlDsaVerifier(publicKey);
    // Each message meets one rule of the signing loop exactly at its limit, on the side named.
    assert.deepEqual(edges.cases.map(each => each.name), EDGES);
    const made = {};
    for (const each of edges.cases) {
        const message = ascii(each.message), signature = pair.sign(message, { deterministic: true });
        assert.equal(digest(signature), each.signatureDigest, each.name);
        assert.equal(verifier.verify(signature, message), true, each.name);
        made[each.name] = signature;
    }
    // z is packed as eighteen bits of GAMMA1 - z. Its largest coefficient must be short of GAMMA1 - BETA = 130994.
    const largest = signature => {
        let most = 0;
        for (let n = 0; n < 1024; n++) {
            const bit = 18 * (n & 255), p = 32 + 576 * (n >> 8) + (bit >> 3);
            const packed = ((signature[p] | signature[p + 1] << 8 | signature[p + 2] << 16 | signature[p + 3] << 24) >>> (bit & 7)) & 0x3ffff;
            most = Math.max(most, Math.abs(131072 - packed));
        }
        return most;
    };
    assert.equal(largest(made["z one short of the bound, accepted"]), 130993);
    assert.equal(made["eighty hints, accepted"][2336 + 83], 80);
    // What a signer without that bound gives for the message whose attempt was refused at exactly 130994:
    // the challenge and the hints are right, so only the size of z stands between it and acceptance.
    const over = fromHex(edges.overBound.signature), overMessage = ascii(edges.overBound.message);
    assert.equal(over.length, 2420);
    assert.equal(largest(over), 130994);
    assert.equal(verifier.verify(over, overMessage), false);
    assert.equal(typed.verifyArtemisMlDsaSignature(publicKey, over, overMessage), false);
    assert.notDeepEqual(made["z at the bound, refused"], over);
    assert.ok(largest(made["z at the bound, refused"]) < 130994);
    // Two private keys whose first coefficient of s1, and of s2, is -3, packed as 5, with t0, tr and the public
    // key all computed from it: the parts agree with each other, and each is refused for the coefficient.
    assert.equal(edges.outOfRangeKeys.length, 2);
    for (const [index, at, packed] of [[0, 128, 5], [1, 512, 5]]) {
        const outside = fromHex(edges.outOfRangeKeys[index]);
        assert.equal(outside.length, 2560);
        assert.equal(outside[at] & 7, packed);
        assert.throws(() => typed.createArtemisMlDsaKeyPair(outside), /do not belong together/);
    }
});

test("a typed signer address is the program address of its scheme and key under the System Program", () => {
    let zero = 0;
    for (let i = 0; i < 12; i++) {
        const pair = typed.createArtemisMlDsaKeyPair(stream(100 + i).bytes(32));
        const publicKey = pair.publicKey;
        const [address, bump] = typed.findArtemisTypedSignerAddress({ scheme: 1, publicKey });
        assert.equal(pair.address, address);
        assert.equal(pair.bump, bump);
        const seeds = at => ["typed-signer", Uint8Array.of(1), keys.artemisSha256(publicKey), Uint8Array.of(at)];
        // The derivation the proposal writes out, made by the general rule.
        assert.equal(keys.createArtemisProgramAddress({ programAddress: SYSTEM, seeds: seeds(bump) }), address);
        assert.equal(keys.isArtemisOnCurve(address), false);
        // The bump is the highest that is off the curve: every one above it lands on it.
        for (let above = bump + 1; above <= 255; above++) {
            assert.throws(() => keys.createArtemisProgramAddress({ programAddress: SYSTEM, seeds: seeds(above) }), /on the curve/);
            assert.throws(() => typed.createArtemisTypedSignerAddress({ scheme: 1, publicKey, bump: above }), /on the curve/);
        }
        assert.equal(typed.createArtemisTypedSignerAddress({ scheme: 1, publicKey, bump }), address);
        // A lower bump that is off the curve is a different address for the same key.
        for (let below = bump - 1; below >= 0; below--) {
            let other;
            try { other = typed.createArtemisTypedSignerAddress({ scheme: 1, publicKey, bump: below }); } catch { continue; }
            assert.notEqual(other, address);
            assert.equal(keys.createArtemisProgramAddress({ programAddress: SYSTEM, seeds: seeds(below) }), other);
            break;
        }
        const verifier = typed.createArtemisMlDsaVerifier(publicKey);
        assert.equal(verifier.address, address);
        assert.equal(verifier.bump, bump);
        assert.deepEqual([verifier.scheme, verifier.algorithm, pair.scheme, pair.algorithm], [1, "ML-DSA-44", 1, "ML-DSA-44"]);
        // Bump 0 is a bump like any other: an address where it is off the curve, refused where it is on it.
        let lowest;
        try { lowest = keys.createArtemisProgramAddress({ programAddress: SYSTEM, seeds: seeds(0) }); } catch { lowest = null; }
        if (lowest === null) assert.throws(() => typed.createArtemisTypedSignerAddress({ scheme: 1, publicKey, bump: 0 }), /on the curve/);
        else { assert.equal(typed.createArtemisTypedSignerAddress({ scheme: 1, publicKey, bump: 0 }), lowest); zero++; }
    }
    assert.ok(zero > 0 && zero < 12, "bump 0 was both off and on the curve among these keys");
    const publicKey = typed.createArtemisMlDsaKeyPair(new Uint8Array(32).fill(1)).publicKey;
    // Ed25519 has no derived address: its address is its key.
    assert.throws(() => typed.findArtemisTypedSignerAddress({ scheme: 0, publicKey: new Uint8Array(32) }), RangeError);
    assert.throws(() => typed.findArtemisTypedSignerAddress({ scheme: 2, publicKey }), RangeError);
    assert.throws(() => typed.findArtemisTypedSignerAddress({ scheme: 1, publicKey: publicKey.subarray(1) }), RangeError);
    assert.throws(() => typed.findArtemisTypedSignerAddress(null), TypeError);
    for (const bump of [-1, 256, 1.5, "255", undefined]) {
        assert.throws(() => typed.createArtemisTypedSignerAddress({ scheme: 1, publicKey, bump }), /integer from 0 to 255/);
    }
    assert.deepEqual(typed.ARTEMIS_SIGNATURE_SCHEMES.ed25519, { id: 0, name: "Ed25519", bumpBytes: 0, publicKeyBytes: 0, signatureBytes: 64, entryBytes: 65 });
    assert.deepEqual(typed.ARTEMIS_SIGNATURE_SCHEMES.mlDsa44, { id: 1, name: "ML-DSA-44", bumpBytes: 1, publicKeyBytes: 1312, signatureBytes: 2420, entryBytes: 3734 });
    assert.equal(typed.ARTEMIS_TYPED_SIGNER_PROPOSAL.simd, "0759");
    assert.equal(typed.ARTEMIS_TYPED_SIGNER_PROPOSAL.versionByte, 130);
    assert.match(typed.ARTEMIS_TYPED_SIGNER_PROPOSAL.revision, /^[0-9a-f]{40}$/);
});

const key = n => new Uint8Array(32).fill(n);
const meta = (publicKey, isSigner = false, isWritable = false) => ({ publicKey, isSigner, isWritable });
const config = { computeUnitLimit: 9000, loadedAccountsDataSizeLimit: 4096, priorityFeeLamports: 5n };
function transfer(payer, other, bytes = 12) {
    return { feePayer: decodeArtemisAddress(payer.address), recentBlockhash: key(7), config, instructions: [
        { programId: key(9), accounts: [meta(decodeArtemisAddress(payer.address), true, true), meta(key(4), false, true),
            ...(other ? [meta(decodeArtemisAddress(other.address), true, false)] : [])], data: new Uint8Array(bytes).fill(3) }
    ] };
}

test("a V2 transaction is the V1 message under version byte 130 and one typed entry for each signer", () => {
    const quantum = typed.createArtemisMlDsaKeyPair(key(21)), classic = keys.createArtemisKeyPair(key(22));
    const input = { ...transfer(quantum, classic), typedSigners: [quantum] };
    const compiled = typed.compileArtemisV2(input);
    const asV1 = v1.compileArtemisV1({ ...input, limits: { ...v1.CURRENT_V1_LIMITS, maxTransactionSize: 65535 } });
    const wire = compiled.transactionBytes, m = compiled.footprint.messageBytes;
    assert.equal(wire[0], 130);
    assert.equal(m, asV1.footprint.messageBytes);
    assert.deepEqual(wire.subarray(1, m), asV1.messageBytes.subarray(1));
    assert.deepEqual(compiled.messageBytes, wire.subarray(0, m));
    // The proposal's sizes: 3,734 bytes for an ML-DSA-44 entry and 65 for an Ed25519 one.
    assert.equal(wire.length, m + 3734 + 65);
    assert.deepEqual(compiled.footprint, { version: 2, messageBytes: m, transactionBytes: m + 3799, accounts: 4, signatures: 2, typedSignatures: 1, instructions: 1 });
    assert.deepEqual(typed.measureArtemisV2(input), compiled.footprint);
    assert.equal(wire[m], 1);
    assert.equal(wire[m + 1], quantum.bump);
    assert.deepEqual(wire.subarray(m + 2, m + 1314), quantum.publicKey);
    assert.ok(wire.subarray(m + 1314, m + 3734).every(byte => byte === 0));
    assert.equal(wire[m + 3734], 0);
    assert.ok(wire.subarray(m + 3735).every(byte => byte === 0));
    assert.deepEqual(compiled.signers, [
        { address: quantum.address, scheme: 1, signatureOffset: m + 1314, signatureBytes: 2420 },
        { address: classic.address, scheme: 0, signatureOffset: m + 3735, signatureBytes: 64 }
    ]);
    assert.deepEqual(compiled.signerKeys.map(encodeArtemisAddress), [quantum.address, classic.address]);

    const view = typed.inspectArtemisV2Transaction(wire);
    assert.deepEqual(view.footprint, compiled.footprint);
    assert.deepEqual(view.header, { numRequiredSignatures: 2, numReadonlySigned: 1, numReadonlyUnsigned: 1 });
    assert.deepEqual(view.config, config);
    assert.deepEqual(view.getLifetime(), key(7));
    assert.deepEqual([0, 1, 2, 3].map(i => encodeArtemisAddress(view.getAccount(i))), [quantum.address, classic.address, encodeArtemisAddress(key(4)), encodeArtemisAddress(key(9))]);
    assert.deepEqual([0, 1, 2, 3].map(i => [view.isSigner(i), view.isWritable(i)]), [[true, true], [true, false], [false, true], [false, false]]);
    assert.deepEqual(view.getInstruction(0), { programIdIndex: 3, accountIndexes: Uint8Array.of(0, 2, 1), data: new Uint8Array(12).fill(3) });
    assert.deepEqual([view.getSignerScheme(0), view.getSignerScheme(1)], [1, 0]);
    assert.deepEqual([view.getSignerBump(0), view.getSignerBump(1)], [quantum.bump, undefined]);
    assert.deepEqual(view.getSignerPublicKey(0), quantum.publicKey);
    assert.equal(view.getSignerPublicKey(1), undefined);
    assert.deepEqual([view.hasSignature(0), view.hasSignature(1)], [false, false]);
    assert.equal(view.getSignature(0).length, 2420);
    assert.equal(view.getSignature(1).length, 64);
    assert.deepEqual(view.getMessageBytes(), compiled.messageBytes);
    assert.deepEqual(view.getTransactionBytes(), wire);
    view.validateResourceConfig();
    for (const index of [-1, 2, 0.5, "0"]) assert.throws(() => view.getSignerScheme(index), RangeError);
    // The view owns its bytes: changing the input afterwards changes nothing it returns.
    const before = view.getTransactionBytes();
    wire[50] ^= 1;
    assert.deepEqual(view.getTransactionBytes(), before);
    wire[50] ^= 1;
});

test("signing fills each signer's entry and verification needs nothing but the bytes", () => {
    const quantum = typed.createArtemisMlDsaKeyPair(key(21)), classic = keys.createArtemisKeyPair(key(22));
    const compiled = typed.compileArtemisV2({ ...transfer(quantum, classic), typedSigners: [quantum] });
    const unsigned = compiled.transactionBytes, m = compiled.footprint.messageBytes;
    assert.deepEqual(typed.verifyArtemisV2Transaction(unsigned), { valid: false, signers: [
        { address: quantum.address, scheme: 1, status: "missing" }, { address: classic.address, scheme: 0, status: "missing" }] });
    const half = typed.signArtemisV2Transaction(unsigned, [quantum], { deterministic: true });
    assert.ok(unsigned.subarray(m + 1314).every(byte => byte === 0), "signing writes into a copy");
    assert.deepEqual(typed.verifyArtemisV2Transaction(half).signers.map(each => each.status), ["valid", "missing"]);
    const signed = typed.signArtemisV2Transaction(half, [classic]);
    assert.deepEqual(signed, typed.signArtemisV2Transaction(unsigned, [classic, quantum], { deterministic: true }));
    const report = typed.verifyArtemisV2Transaction(signed);
    assert.deepEqual(report, { valid: true, signers: [
        { address: quantum.address, scheme: 1, status: "valid" }, { address: classic.address, scheme: 0, status: "valid" }] });
    assert.ok(Object.isFrozen(report) && Object.isFrozen(report.signers) && Object.isFrozen(report.signers[0]));
    // Each signature is over the message, the bytes before the entries, and is the scheme's own.
    const view = typed.inspectArtemisV2Transaction(signed);
    assert.equal(typed.verifyArtemisMlDsaSignature(quantum.publicKey, view.getSignature(0), view.getMessageBytes()), true);
    assert.equal(keys.verifyArtemisSignature(classic.address, view.getSignature(1), view.getMessageBytes()), true);
    assert.deepEqual(view.getSignature(0), quantum.sign(compiled.messageBytes, { deterministic: true }));
    assert.deepEqual([view.hasSignature(0), view.hasSignature(1)], [true, true]);
    // A hedged signature differs and verifies all the same.
    const hedged = typed.signArtemisV2Transaction(unsigned, [quantum, classic], { random: fixed });
    assert.notDeepEqual(hedged, signed);
    assert.equal(typed.verifyArtemisV2Transaction(hedged).valid, true);

    // A changed message fails both signers; a changed signature fails its own.
    const changed = signed.slice();
    changed[m - 1] ^= 1;
    assert.deepEqual(typed.verifyArtemisV2Transaction(changed).signers.map(each => each.status), ["invalid", "invalid"]);
    for (const [at, expected] of [[m + 1314, ["invalid", "valid"]], [m + 3733, ["invalid", "valid"]], [m + 3735, ["valid", "invalid"]], [signed.length - 1, ["valid", "invalid"]]]) {
        const tampered = signed.slice();
        tampered[at] ^= 1;
        const result = typed.verifyArtemisV2Transaction(tampered);
        assert.equal(result.valid, false);
        assert.deepEqual(result.signers.map(each => each.status), expected, "byte " + at);
    }
    // An entry whose key or bump does not derive the address in its place is not that signer's, signed or not.
    for (const at of [m + 1, m + 2, m + 1313]) {
        const foreign = signed.slice();
        foreign[at] ^= 1;
        assert.deepEqual(typed.verifyArtemisV2Transaction(foreign).signers.map(each => each.status), ["wrong-address", "valid"], "byte " + at);
    }
    // Another key's entry, complete with its own valid signature, in the first signer's place.
    const other = typed.createArtemisMlDsaKeyPair(key(23));
    const forged = signed.slice();
    forged[m + 1] = other.bump;
    forged.set(other.publicKey, m + 2);
    forged.set(other.sign(compiled.messageBytes, { deterministic: true }), m + 1314);
    assert.deepEqual(typed.verifyArtemisV2Transaction(forged).signers.map(each => each.status), ["wrong-address", "valid"]);
    // An Ed25519 entry cannot stand in for a typed signer: its address is not a key at all.
    const downgraded = new Uint8Array(m + 65 + 65);
    downgraded.set(signed.subarray(0, m));
    downgraded.set(classic.sign(compiled.messageBytes), m + 1);
    downgraded.set(signed.subarray(m + 3734), m + 65);
    assert.deepEqual(typed.verifyArtemisV2Transaction(downgraded).signers.map(each => each.status), ["invalid", "valid"]);
});

test("a verifier that keeps prepared keys answers as one that does not", () => {
    const pairs = [31, 32, 33].map(n => typed.createArtemisMlDsaKeyPair(key(n)));
    const classic = keys.createArtemisKeyPair(key(34));
    const signedBy = (pair, bytes) => typed.signArtemisV2Transaction(
        typed.compileArtemisV2({ ...transfer(pair, classic, bytes), typedSigners: [pair] }).transactionBytes, [pair, classic], { deterministic: true });
    for (const kept of [undefined, 0, 1, 2]) {
        const verify = typed.createArtemisV2Verifier(kept === undefined ? undefined : { keys: kept });
        // Three signers in turn, twice round, so a verifier keeping one or two has to let keys go and take them back.
        for (let turn = 0; turn < 6; turn++) {
            const pair = pairs[turn % 3], signed = signedBy(pair, 10 + turn);
            assert.deepEqual(verify(signed), typed.verifyArtemisV2Transaction(signed));
            assert.equal(verify(signed).valid, true);
            const changed = signed.slice();
            changed[signed.length - 70] ^= 1;
            assert.deepEqual(verify(changed).signers.map(each => each.status), ["invalid", "valid"]);
            // The Ed25519 signer is in every transaction: its key is prepared from the second on,
            // and a changed signature of its own is refused by the prepared key as by the plain check.
            const forged = signed.slice();
            forged[signed.length - 1 - turn] ^= 1 << turn;
            assert.deepEqual(verify(forged), typed.verifyArtemisV2Transaction(forged));
            assert.deepEqual(verify(forged).signers.map(each => each.status), ["valid", "invalid"]);
            // A kept key is not a pass for an entry that carries a different key or bump under the same address.
            const m = typed.inspectArtemisV2Transaction(signed).footprint.messageBytes;
            for (const at of [m + 1, m + 900]) {
                const foreign = signed.slice();
                foreign[at] ^= 1;
                assert.deepEqual(verify(foreign).signers.map(each => each.status), ["wrong-address", "valid"]);
            }
            assert.equal(verify(signed).valid, true);
        }
    }
    for (const bad of [-1, 1.5, 4097, "8"]) assert.throws(() => typed.createArtemisV2Verifier({ keys: bad }), RangeError);
    assert.throws(() => typed.createArtemisV2Verifier(null), TypeError);
    assert.throws(() => typed.verifyArtemisV2Transaction(new Uint8Array(200), 5), TypeError);
});

test("a verifier keeps Ed25519 keys apart from typed ones and lets the oldest go", () => {
    const payers = [35, 36, 37].map(n => keys.createArtemisKeyPair(key(n))), other = keys.createArtemisKeyPair(key(38));
    const signedBy = (payer, bytes) => typed.signArtemisV2Transaction(typed.compileArtemisV2(transfer(payer, other, bytes)).transactionBytes, [payer, other]);
    for (const kept of [undefined, 0, 1, 2]) {
        const verify = typed.createArtemisV2Verifier(kept === undefined ? undefined : { keys: kept });
        // Four keys, each seen often enough to be prepared and to have its table completed where there is room.
        for (let turn = 0; turn < 24; turn++) {
            const payer = payers[turn % 3], signed = signedBy(payer, 20 + turn);
            assert.deepEqual(verify(signed), typed.verifyArtemisV2Transaction(signed));
            assert.equal(verify(signed).valid, true);
            const m = typed.inspectArtemisV2Transaction(signed).footprint.messageBytes;
            for (const [at, expected] of [[m + 1 + turn, ["invalid", "valid"]], [m + 66 + turn, ["valid", "invalid"]], [m - 1, ["invalid", "invalid"]]]) {
                const changed = signed.slice();
                changed[at] ^= 1;
                assert.deepEqual(verify(changed).signers.map(each => each.status), expected);
            }
        }
    }
});

test("a transaction of Ed25519 signers alone is a V2 transaction too, one byte longer for each", () => {
    const payer = keys.createArtemisKeyPair(key(41)), other = keys.createArtemisKeyPair(key(42));
    const input = transfer(payer, other);
    const compiled = typed.compileArtemisV2(input), asV1 = v1.compileArtemisV1(input);
    assert.equal(compiled.footprint.transactionBytes, asV1.footprint.transactionBytes + 2);
    assert.equal(compiled.footprint.typedSignatures, 0);
    assert.deepEqual(typed.measureArtemisV2(input), compiled.footprint);
    const signed = typed.signArtemisV2Transaction(compiled.transactionBytes, [payer, other]);
    assert.equal(typed.verifyArtemisV2Transaction(signed).valid, true);
    const m = compiled.footprint.messageBytes;
    assert.deepEqual(signed.subarray(m + 1, m + 65), payer.sign(compiled.messageBytes));
    assert.deepEqual(signed.subarray(m + 66), other.sign(compiled.messageBytes));
});

test("entries follow the signers' order whichever scheme comes first, across more than one instruction", () => {
    const payer = keys.createArtemisKeyPair(key(51)), quantum = typed.createArtemisMlDsaKeyPair(key(52)), third = keys.createArtemisKeyPair(key(53));
    const bytesOf = pair => decodeArtemisAddress(pair.address);
    const input = { feePayer: bytesOf(payer), recentBlockhash: key(7), config, typedSigners: [quantum], instructions: [
        { programId: key(9), accounts: [meta(bytesOf(payer), true, true), meta(bytesOf(quantum), true, false)], data: new Uint8Array(5).fill(1) },
        { programId: key(10), accounts: [meta(bytesOf(third), true, false), meta(key(4), false, true)], data: new Uint8Array(300).fill(2) }
    ] };
    const compiled = typed.compileArtemisV2(input), wire = compiled.transactionBytes, m = compiled.footprint.messageBytes;
    assert.deepEqual(compiled.signers, [
        { address: payer.address, scheme: 0, signatureOffset: m + 1, signatureBytes: 64 },
        { address: quantum.address, scheme: 1, signatureOffset: m + 65 + 1314, signatureBytes: 2420 },
        { address: third.address, scheme: 0, signatureOffset: m + 65 + 3734 + 1, signatureBytes: 64 }
    ]);
    assert.equal(wire.length, m + 65 + 3734 + 65);
    assert.deepEqual([wire[m], wire[m + 65], wire[m + 66], wire[m + 65 + 3734]], [0, 1, quantum.bump, 0]);
    assert.deepEqual(wire.subarray(m + 67, m + 67 + 1312), quantum.publicKey);
    assert.deepEqual(typed.measureArtemisV2(input), compiled.footprint);
    const view = typed.inspectArtemisV2Transaction(wire);
    assert.deepEqual(view.footprint, compiled.footprint);
    assert.deepEqual([view.footprint.signatures, view.footprint.typedSignatures, view.footprint.instructions], [3, 1, 2]);
    assert.deepEqual([0, 1, 2].map(i => view.getSignerScheme(i)), [0, 1, 0]);
    assert.deepEqual([0, 1, 2].map(i => view.getSignerBump(i)), [undefined, quantum.bump, undefined]);
    assert.deepEqual([0, 1, 2].map(i => view.getSignerPublicKey(i)), [undefined, quantum.publicKey, undefined]);
    assert.deepEqual(view.getMessageBytes(), compiled.messageBytes);
    const signed = typed.signArtemisV2Transaction(wire, [third, quantum, payer], { deterministic: true });
    const expected = [payer.sign(compiled.messageBytes), quantum.sign(compiled.messageBytes, { deterministic: true }), third.sign(compiled.messageBytes)];
    compiled.signers.forEach((slot, i) => assert.deepEqual(signed.subarray(slot.signatureOffset, slot.signatureOffset + slot.signatureBytes), expected[i]));
    assert.deepEqual(typed.verifyArtemisV2Transaction(signed).signers.map(each => each.status), ["valid", "valid", "valid"]);
    const last = signed.slice();
    last[signed.length - 1] ^= 1;
    assert.deepEqual(typed.verifyArtemisV2Transaction(last).signers.map(each => each.status), ["valid", "valid", "invalid"]);
    // A key pair does not sign under an entry that carries another key or bump: the result would not be its own.
    for (const at of [m + 66, m + 67, m + 67 + 1311]) {
        const altered = wire.slice();
        altered[at] ^= 1;
        assert.throws(() => typed.signArtemisV2Transaction(altered, [quantum], { deterministic: true }), /not the one its entry carries/, "byte " + at);
        assert.equal(typed.signArtemisV2Transaction(altered, [payer, third]).length, wire.length);
    }
    // The smallest limit that can be asked for is the smallest transaction there could be.
    const limits = size => ({ ...typed.PROPOSED_V2_LIMITS, maxTransactionSize: size });
    assert.throws(() => typed.inspectArtemisV2Transaction(signed, limits(106)), /Invalid transaction limit/);
    assert.throws(() => typed.inspectArtemisV2Transaction(signed, limits(107)), /byte limit exceeded/);
    assert.throws(() => typed.inspectArtemisV2Transaction(signed, limits(65536)), /Invalid transaction limit/);
    assert.equal(typed.inspectArtemisV2Transaction(signed, limits(signed.length)).footprint.transactionBytes, signed.length);
});

test("the size limit is the proposal's 8,192 bytes, counted with every entry", () => {
    assert.deepEqual(typed.PROPOSED_V2_LIMITS, { maxTransactionSize: 8192, maxSignatures: 12, maxAccounts: 64, maxInstructions: 64 });
    const quantum = typed.createArtemisMlDsaKeyPair(key(21)), second = typed.createArtemisMlDsaKeyPair(key(24));
    // One ML-DSA-44 fee payer leaves 4,458 bytes for the message.
    const base = typed.measureArtemisV2({ ...transfer(quantum, null, 0), typedSigners: [quantum] });
    const room = 8192 - base.transactionBytes;
    assert.equal(base.transactionBytes - base.messageBytes, 3734);
    const fits = { ...transfer(quantum, null, room), typedSigners: [quantum] };
    assert.equal(typed.measureArtemisV2(fits).transactionBytes, 8192);
    assert.equal(typed.measureArtemisV2(fits).messageBytes, 4458);
    const compiled = typed.compileArtemisV2(fits);
    assert.equal(compiled.transactionBytes.length, 8192);
    const signed = typed.signArtemisV2Transaction(compiled.transactionBytes, [quantum], { deterministic: true });
    assert.equal(typed.verifyArtemisV2Transaction(signed).valid, true);
    const over = { ...transfer(quantum, null, room + 1), typedSigners: [quantum] };
    assert.throws(() => typed.measureArtemisV2(over), /V2 transaction byte limit exceeded/);
    assert.throws(() => typed.compileArtemisV2(over), /V2 transaction byte limit exceeded/);
    // A wider policy is the caller's to state, and the inspection holds a transaction to the policy it is given.
    const wide = { maxTransactionSize: 16384, maxSignatures: 12, maxAccounts: 64, maxInstructions: 64 };
    const large = typed.compileArtemisV2({ ...over, limits: wide });
    assert.equal(large.transactionBytes.length, 8193);
    assert.throws(() => typed.inspectArtemisV2Transaction(large.transactionBytes), /byte limit exceeded/);
    assert.equal(typed.inspectArtemisV2Transaction(large.transactionBytes, wide).footprint.transactionBytes, 8193);
    assert.equal(typed.signArtemisV2Transaction(large.transactionBytes, [quantum], { deterministic: true }).length, 8193);
    assert.throws(() => typed.signArtemisV2Transaction(large.transactionBytes, [quantum], { deterministic: true, limits: typed.PROPOSED_V2_LIMITS }), /byte limit exceeded/);
    // Two ML-DSA-44 signers fit with 724 bytes for the message; three do not fit at all.
    const two = typed.measureArtemisV2({ ...transfer(quantum, second, 0), typedSigners: [quantum, second] });
    assert.equal(two.transactionBytes - two.messageBytes, 7468);
    assert.equal(two.typedSignatures, 2);
    const third = typed.createArtemisMlDsaKeyPair(key(25));
    const three = transfer(quantum, second, 0);
    three.instructions[0].accounts.push(meta(decodeArtemisAddress(third.address), true, false));
    assert.throws(() => typed.measureArtemisV2({ ...three, typedSigners: [quantum, second, third] }), /byte limit exceeded/);
    for (const limits of [{ ...wide, maxTransactionSize: 106 }, { ...wide, maxTransactionSize: 65536 }, { ...wide, maxTransactionSize: 8192.5 }]) {
        assert.throws(() => typed.measureArtemisV2({ ...fits, limits }), RangeError);
    }
    assert.throws(() => typed.measureArtemisV2({ ...fits, limits: 8192 }), TypeError);
    // The message keeps a V1 message's limits.
    assert.throws(() => typed.compileArtemisV2({ ...fits, limits: { ...wide, maxAccounts: 2 } }), /account limit/);
});

test("typed signers must be signers of the transaction, and their entries must be their own", () => {
    const quantum = typed.createArtemisMlDsaKeyPair(key(21)), stranger = typed.createArtemisMlDsaKeyPair(key(26));
    const classic = keys.createArtemisKeyPair(key(22));
    const input = transfer(quantum, classic);
    assert.throws(() => typed.compileArtemisV2({ ...input, typedSigners: [quantum, stranger] }), /not a signer of this transaction/);
    assert.throws(() => typed.measureArtemisV2({ ...input, typedSigners: [quantum, stranger, typed.createArtemisMlDsaKeyPair(key(27))] }), /not a signer of this transaction/);
    assert.throws(() => typed.compileArtemisV2({ ...input, typedSigners: [quantum, quantum] }), /Duplicate typed signer/);
    assert.throws(() => typed.compileArtemisV2({ ...input, typedSigners: quantum }), TypeError);
    assert.throws(() => typed.compileArtemisV2({ ...input, typedSigners: [null] }), TypeError);
    assert.throws(() => typed.compileArtemisV2({ ...input, typedSigners: [{ scheme: 0, publicKey: key(22), bump: 255 }] }), RangeError);
    assert.throws(() => typed.compileArtemisV2({ ...input, typedSigners: [{ scheme: 1, publicKey: quantum.publicKey, bump: quantum.bump, address: stranger.address }] }), /not the one its key and bump derive/);
    assert.throws(() => typed.compileArtemisV2(null), TypeError);
    assert.throws(() => typed.measureArtemisV2(undefined), TypeError);
    // The fields alone are enough, with the address as text or as bytes, or left out.
    const expected = typed.compileArtemisV2({ ...input, typedSigners: [quantum] }).transactionBytes;
    for (const address of [undefined, quantum.address, decodeArtemisAddress(quantum.address)]) {
        const entry = { scheme: 1, publicKey: quantum.publicKey, bump: quantum.bump, address };
        assert.deepEqual(typed.compileArtemisV2({ ...input, typedSigners: [entry] }).transactionBytes, expected);
    }
    // Without the list, the signer is taken for an Ed25519 key, and no Ed25519 key signs for its address.
    const plain = typed.compileArtemisV2(input).transactionBytes;
    assert.throws(() => typed.signArtemisV2Transaction(plain, [quantum], { deterministic: true }), /does not sign with the scheme its entry names/);
    assert.throws(() => typed.signArtemisV2Transaction(expected, [stranger], { deterministic: true }), /not a signer of this transaction/);
    assert.throws(() => typed.signArtemisV2Transaction(expected, [keys.createArtemisKeyPair(key(28))]), /not a signer of this transaction/);
    assert.throws(() => typed.signArtemisV2Transaction(expected, quantum), TypeError);
    assert.throws(() => typed.signArtemisV2Transaction(expected, [{ address: quantum.address }]), TypeError);
    assert.throws(() => typed.signArtemisV2Transaction(expected, [quantum], 1), TypeError);
    // A key pair whose entry carries another bump of the same key is not asked to sign it.
    let lower;
    for (let bump = quantum.bump - 1; lower === undefined; bump--) {
        try { lower = { scheme: 1, publicKey: quantum.publicKey, bump, address: typed.createArtemisTypedSignerAddress({ scheme: 1, publicKey: quantum.publicKey, bump }) }; } catch { /* on the curve */ }
    }
    const elsewhere = { ...transfer({ address: lower.address }, classic), typedSigners: [lower] };
    const alternate = typed.compileArtemisV2(elsewhere).transactionBytes;
    assert.throws(() => typed.signArtemisV2Transaction(alternate, [quantum], { deterministic: true }), /not a signer of this transaction/);
    // Validators accept any bump that is off the curve, so a signature over that transaction verifies under it.
    const m = typed.inspectArtemisV2Transaction(alternate).footprint.messageBytes;
    alternate.set(quantum.sign(alternate.subarray(0, m), { deterministic: true }), m + 1314);
    assert.deepEqual(typed.verifyArtemisV2Transaction(alternate).signers.map(each => each.status), ["valid", "missing"]);
});

test("a malformed V2 transaction is refused before anything is verified", () => {
    const quantum = typed.createArtemisMlDsaKeyPair(key(21)), classic = keys.createArtemisKeyPair(key(22));
    const compiled = typed.compileArtemisV2({ ...transfer(quantum, classic), typedSigners: [quantum] });
    const signed = typed.signArtemisV2Transaction(compiled.transactionBytes, [quantum, classic], { deterministic: true });
    const m = compiled.footprint.messageBytes;
    const refused = (bytes, pattern, what) => {
        for (const read of [typed.inspectArtemisV2Transaction, typed.verifyArtemisV2Transaction, typed.createArtemisV2Verifier()]) {
            assert.throws(() => read(bytes), pattern, what);
        }
        assert.throws(() => typed.signArtemisV2Transaction(bytes, []), pattern, what);
    };
    const change = (at, value) => { const copy = signed.slice(); copy[at] = value; return copy; };
    refused(change(0, 129), /Expected V2 transaction/, "a V1 version byte");
    refused(change(0, 131), /Expected V2 transaction/, "an unknown version byte");
    refused(signed.subarray(0, 41), /Truncated V2 header/, "a short header");
    refused(signed.subarray(0, m - 1), /Truncated V2 message|Truncated V2 signatures|Unexpected V2 signature length/, "a short message");
    refused(signed.subarray(0, m), /Truncated V2 signatures/, "no entries");
    refused(signed.subarray(0, signed.length - 1), /Unexpected V2 signature length/, "a short last entry");
    refused(Uint8Array.of(...signed, 0), /Unexpected V2 signature length/, "a byte after the last entry");
    refused(change(m, 2), /Unknown signature scheme/, "an unknown scheme");
    refused(change(m, 255), /Unknown signature scheme/, "an unknown scheme");
    // Naming the first signer's scheme Ed25519 moves every later entry: the lengths no longer meet the end.
    refused(change(m, 0), /Unknown signature scheme|Unexpected V2 signature length|Truncated V2 signatures/, "a scheme that changes an entry's length");
    refused(change(m + 3734, 1), /Truncated V2 signatures|Unexpected V2 signature length/, "a scheme that needs more bytes than remain");
    // The message is held to a V1 message's rules.
    refused(change(1, 0), RangeError, "no signers");
    refused(change(2, 2), RangeError, "a read-only fee payer");
    refused(change(4, 2), RangeError, "half of the priority fee bits");
    refused(change(6, 1), RangeError, "an unknown config bit");
    const duplicate = signed.slice();
    duplicate.set(duplicate.subarray(42, 74), 74);
    refused(duplicate, /Duplicate V1 account/, "an account twice");
    refused(change(41, 200), RangeError, "more accounts than the bytes hold");
    refused(change(40, 9), RangeError, "more instructions than the bytes hold");
    refused("text", RangeError, "not bytes");
    refused(new Uint8Array(0), /Truncated V2 header/, "nothing");
    const long = new Uint8Array(8193);
    long.set(signed);
    assert.throws(() => typed.inspectArtemisV2Transaction(long), /byte limit exceeded/);
    assert.throws(() => typed.inspectArtemisV2Transaction(signed, { maxTransactionSize: signed.length - 1, maxSignatures: 12, maxAccounts: 64, maxInstructions: 64 }), /byte limit exceeded/);
    assert.throws(() => typed.inspectArtemisV2Transaction(signed, { maxTransactionSize: 8192, maxSignatures: 1, maxAccounts: 64, maxInstructions: 64 }), RangeError);
});

test("keys, signatures, addresses and transactions are the same on every engine", () => {
    const source = stream(0x759);
    // A running hash: each result is folded in as it is produced, so the order matters too.
    let folded = new Uint8Array(32);
    function fold(...parts) {
        for (const part of parts) {
            const bytes = typeof part === "string" ? ascii(part) : part;
            const joined = new Uint8Array(32 + bytes.length);
            joined.set(folded); joined.set(bytes, 32);
            folded = keys.artemisSha256(joined);
        }
    }
    for (let round = 0; round < 6; round++) {
        const pair = typed.createArtemisMlDsaKeyPair(source.bytes(32), { extractable: true, derivation: round % 2 ? "fips-204" : "simd-0759" });
        const classic = keys.createArtemisKeyPair(source.bytes(32));
        const message = source.bytes(source.int(700)), entropy = source.bytes(32);
        const plain = pair.sign(message, { deterministic: true }), hedged = pair.sign(message, { random: out => out.set(entropy) });
        fold(pair.publicKey, pair.secretKey(), pair.address, Uint8Array.of(pair.bump), plain, hedged);
        const compiled = typed.compileArtemisV2({ ...transfer(pair, classic, source.int(300)), typedSigners: [pair] });
        const signed = typed.signArtemisV2Transaction(compiled.transactionBytes, [pair, classic], { deterministic: true });
        fold(signed);
        assert.equal(typed.verifyArtemisV2Transaction(signed).valid, true);
        const changed = signed.slice();
        changed[source.int(signed.length - 1400) + 1400] ^= 1 << source.int(8);
        assert.equal(typed.verifyArtemisV2Transaction(changed).valid, false);
    }
    assert.equal(hex(folded), "b485465a5fa2a3cc5a7b7fa4d7fe6f584bb34cee037b055cd9d6b34f0aa1ba7e");
});

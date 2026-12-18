"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const keys = require("./keys-core.js");
const { decodeArtemisAddress, encodeArtemisAddress } = require("./address-core.js");

// Node's own crypto and plain bigint arithmetic are the references. Neither is
// used by the implementation under test.
const P = (1n << 255n) - 19n, L = (1n << 252n) + 27742317777372353535851937790883648493n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const hex = text => new Uint8Array(Buffer.from(text, "hex"));
const toHex = bytes => Buffer.from(bytes).toString("hex");
const mod = (a, m = P) => ((a % m) + m) % m;
function power(base, exponent, m = P) {
    let result = 1n;
    for (base = mod(base, m); exponent > 0n; exponent >>= 1n, base = base * base % m) if (exponent & 1n) result = result * base % m;
    return result;
}
// The field's limbs: limb i starts at bit ceil(255 * i / 13).
const LIMB_START = Array.from({ length: 14 }, (_, i) => Math.ceil(255 * i / 13));
const LIMB_WIDTH = Array.from({ length: 13 }, (_, i) => LIMB_START[i + 1] - LIMB_START[i]);
const limbValue = limbs => { let v = 0n; for (let i = 0; i < 13; i++) v += BigInt(limbs[i]) << BigInt(LIMB_START[i]); return mod(v); };
const little = bytes => { let v = 0n; for (let i = bytes.length - 1; i >= 0; i--) v = v << 8n | BigInt(bytes[i]); return v; };
function random(seed) {
    let state = seed >>> 0;
    const next = () => { state = (state + 0x6d2b79f5) >>> 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return (t ^ t >>> 14) >>> 0; };
    return { int: n => next() % n, bytes: n => { const out = new Uint8Array(n); for (let i = 0; i < n; i++) out[i] = next(); return out; } };
}
function nodeKey(seed) {
    const priv = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
    return { priv, pub: new Uint8Array(crypto.createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(12)) };
}
/** The validator's rule in bigint: y modulo p, on the curve when (y^2 - 1) / (d y^2 + 1) is a square. */
function referenceOnCurve(bytes) {
    const y = mod(little(bytes) & ((1n << 255n) - 1n));
    const ratio = mod((y * y - 1n) * power(D * y * y + 1n, P - 2n));
    return ratio === 0n || power(ratio, (P - 1n) / 2n) === 1n;
}
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function referenceBase58(bytes) {
    let zeros = 0;
    while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
    let value = 0n, text = "";
    for (const byte of bytes) value = value << 8n | BigInt(byte);
    for (; value > 0n; value /= 58n) text = B58[Number(value % 58n)] + text;
    return "1".repeat(zeros) + text;
}

test("SHA-256 and SHA-512 match the platform at every length around a block boundary", () => {
    const source = random(1).bytes(70000);
    const lengths = [...Array(300).keys(), 511, 512, 513, 1023, 1024, 1025, 4096, 65535, 65536, 70000];
    for (const length of lengths) {
        const message = source.subarray(0, length);
        assert.equal(toHex(keys.artemisSha256(message)), crypto.createHash("sha256").update(message).digest("hex"), "sha256 " + length);
        assert.equal(toHex(keys.artemisSha512(message)), crypto.createHash("sha512").update(message).digest("hex"), "sha512 " + length);
    }
    assert.equal(toHex(keys.artemisSha256(new Uint8Array(0))), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    // A view into a larger buffer is hashed over its own range only.
    const view = new Uint8Array(source.buffer, 100, 200);
    assert.equal(toHex(keys.artemisSha256(view)), crypto.createHash("sha256").update(view).digest("hex"));
    assert.throws(() => keys.artemisSha256("abc"), RangeError);
    assert.throws(() => keys.artemisSha512([1, 2, 3]), RangeError);
});

// SHA-512 by the book in bigint, its constants taken from the cube and square roots of the first
// primes as the standard defines them. It builds messages that steer the sums the module forms.
const M64 = (1n << 64n) - 1n, M32 = (1n << 32n) - 1n;
function integerRoot(value, k) {
    const n = BigInt(k);
    let x = 1n << BigInt(Math.ceil(value.toString(2).length / k));
    for (;;) { const y = ((n - 1n) * x + value / x ** (n - 1n)) / n; if (y >= x) return x; x = y; }
}
const PRIMES = [];
for (let n = 2; PRIMES.length < 80; n++) if (PRIMES.every(p => n % p !== 0)) PRIMES.push(n);
const K64 = PRIMES.map(p => integerRoot(BigInt(p) << 192n, 3) & M64);
const IV64 = PRIMES.slice(0, 8).map(p => integerRoot(BigInt(p) << 128n, 2) & M64);
const rotr = (x, n) => ((x >> n) | (x << (64n - n))) & M64;
const bigSigma0 = x => rotr(x, 28n) ^ rotr(x, 34n) ^ rotr(x, 39n), bigSigma1 = x => rotr(x, 14n) ^ rotr(x, 18n) ^ rotr(x, 41n);
const smallSigma0 = x => rotr(x, 1n) ^ rotr(x, 8n) ^ (x >> 7n), smallSigma1 = x => rotr(x, 19n) ^ rotr(x, 61n) ^ (x >> 6n);
/** One round, with the three sums of 32-bit low halves the module adds in it: for t1, for e and for a. */
function round512([a, b, c, d, e, f, g, h], k, w) {
    const choice = (e & f) ^ (~e & M64 & g), majority = (a & b) ^ (a & c) ^ (b & c);
    const t1 = (h + bigSigma1(e) + choice + k + w) & M64;
    const sums = [(h & M32) + (bigSigma1(e) & M32) + (choice & M32) + (k & M32) + (w & M32), (d & M32) + (t1 & M32), (t1 & M32) + (bigSigma0(a) & M32) + (majority & M32)];
    return { state: [(t1 + bigSigma0(a) + majority) & M64, a, b, c, (d + t1) & M64, e, f, g], sums };
}
function referenceSha512(message) {
    const bytes = Array.from(message);
    bytes.push(0x80);
    while (bytes.length % 128 !== 112) bytes.push(0);
    for (let i = 15; i >= 0; i--) bytes.push(Number((BigInt(message.length) * 8n >> BigInt(8 * i)) & 255n));
    let state = IV64, first = null;
    for (let at = 0; at < bytes.length; at += 128) {
        const w = Array.from({ length: 16 }, (_, i) => bytes.slice(at + 8 * i, at + 8 * i + 8).reduce((x, byte) => x << 8n | BigInt(byte), 0n));
        const scheduleSums = [], roundSums = [];
        for (let j = 16; j < 80; j++) {
            scheduleSums.push((w[j - 16] & M32) + (smallSigma0(w[j - 15]) & M32) + (w[j - 7] & M32) + (smallSigma1(w[j - 2]) & M32));
            w.push((w[j - 16] + smallSigma0(w[j - 15]) + w[j - 7] + smallSigma1(w[j - 2])) & M64);
        }
        let s = state;
        for (let j = 0; j < 80; j++) { const r = round512(s, K64[j], w[j]); s = r.state; roundSums.push(r.sums); }
        if (first === null) first = { scheduleSums, roundSums };
        state = state.map((x, i) => (x + s[i]) & M64);
    }
    return { digest: state.map(x => x.toString(16).padStart(16, "0")).join(""), first };
}

test("SHA-512 matches the platform when sums of 32-bit halves land exactly on a multiple of 2^32", () => {
    // The module adds the low halves of up to five 64-bit words as doubles and divides by 2^32 for
    // the carry. A random message puts such a sum on a multiple of 2^32 about once in 2^30, so these
    // messages put every sum of one kind in the first block there. A round's word is chosen from
    // the state before it; for the schedule, the sixteen words it makes next are chosen with low
    // halves of zero and the message is worked back from them, as the expansion can be inverted.
    // The additions that end a block are left out: a sum there lands on 2^32 only by a search of
    // about 2^32 tries.
    const source = random(512), high = () => BigInt(source.int(4294967296)) << 32n;
    const toBytes = words => Uint8Array.from({ length: 128 }, (_, i) => Number((words[i >> 3] >> BigInt(56 - 8 * (i & 7))) & 255n));
    let messages = 0;
    for (let trial = 0; trial < 8; trial++) {
        for (const kind of [0, 1, 2, "schedule"]) {
            const words = [];
            if (kind === "schedule") {
                const w = [];
                for (let j = 16; j < 32; j++) w[j] = high();
                for (let j = 31; j >= 16; j--) w[j - 16] = (w[j] - smallSigma1(w[j - 2]) - w[j - 7] - smallSigma0(w[j - 15])) & M64;
                words.push(...w.slice(0, 16));
            } else {
                let s = IV64;
                for (let p = 0; p < 16; p++) {
                    const top = high(), word = top | ((-round512(s, K64[p], top).sums[kind]) & M32);
                    words.push(word);
                    s = round512(s, K64[p], word).state;
                }
            }
            const message = toBytes(words), reference = referenceSha512(message);
            assert.equal(reference.digest, crypto.createHash("sha512").update(message).digest("hex"));
            const sums = kind === "schedule" ? reference.first.scheduleSums.slice(0, 16) : reference.first.roundSums.slice(0, 16).map(three => three[kind]);
            for (const sum of sums) assert.ok(sum > 0n && (sum & M32) === 0n, kind + ": " + sum);
            assert.equal(toHex(keys.artemisSha512(message)), reference.digest, kind + " " + trial);
            messages++;
        }
    }
    assert.equal(messages, 32);
    // The roots give the published constants.
    assert.equal(K64[0], 0x428a2f98d728ae22n);
    assert.equal(K64[79], 0x6c44198c4a475817n);
    assert.equal(IV64[0], 0x6a09e667f3bcc908n);
});

test("RFC 8032 section 7.1 vectors", () => {
    const vectors = [
        ["9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "",
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"],
        ["4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb", "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c", "72",
            "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"],
        ["c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7", "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025", "af82",
            "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a"]
    ];
    for (const [seed, publicKey, message, signature] of vectors) {
        const pair = keys.createArtemisKeyPair(hex(seed));
        assert.equal(toHex(pair.publicKey), publicKey);
        assert.equal(pair.address, encodeArtemisAddress(hex(publicKey)));
        assert.equal(toHex(pair.sign(hex(message))), signature);
        assert.equal(keys.verifyArtemisSignature(hex(publicKey), hex(signature), hex(message)), true);
        assert.equal(keys.verifyArtemisSignature(pair.address, hex(signature), hex(message)), true);
    }
});

test("keys and signatures equal the platform's for generated seeds and messages", () => {
    for (const seed of [11, 12, 13]) {
        const source = random(seed);
        for (let i = 0; i < 400; i++) {
            const secret = source.bytes(32);
            // Lengths cross both hash block boundaries and reach a version 1 transaction.
            const message = source.bytes(i % 7 === 0 ? source.int(4200) : source.int(280));
            const { priv, pub } = nodeKey(secret);
            const pair = keys.createArtemisKeyPair(secret);
            assert.deepEqual(pair.publicKey, pub);
            const signature = pair.sign(message);
            assert.equal(toHex(signature), crypto.sign(null, message, priv).toString("hex"));
            assert.equal(keys.verifyArtemisSignature(pub, signature, message), true);
            const at = source.int(64 * 8);
            signature[at >> 3] ^= 1 << (at & 7);
            assert.equal(keys.verifyArtemisSignature(pub, signature, message), false);
            signature[at >> 3] ^= 1 << (at & 7);
            if (message.length > 0) {
                const changed = message.slice();
                changed[source.int(changed.length)] ^= 1 + source.int(255);
                assert.equal(keys.verifyArtemisSignature(pub, signature, changed), false);
            }
            const stranger = keys.createArtemisKeyPair(source.bytes(32));
            assert.equal(keys.verifyArtemisSignature(stranger.publicKey, signature, message), false);
        }
    }
});

// The twelve cases of "Taming the many EdDSAs" (Chalkias, Garillot, Nikolaenko;
// github.com/novifinancial/ed25519-speccheck, Apache-2.0), as message, key, signature.
// The expected column is the published row for strict verification in the
// curve library validators use: only case 3 is accepted.
const speccheck = [
    ["8c93255d71dcab10e8f379c26200f3c7bd5f09d9bc3068d3ef4edeb4853022b6", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a0000000000000000000000000000000000000000000000000000000000000000"],
    ["9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa", "f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43a5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04"],
    ["aebf3f2601a0c8c5d39cc7d8911642f740b78168218da8471772b35f9d35b9ab", "f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa8c4bd45aecaca5b24fb97bc10ac27ac8751a7dfe1baff8b953ec9f5833ca260e"],
    ["9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79", "cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d", "9046a64750444938de19f227bb80485e92b83fdb4b6506c160484c016cc1852f87909e14428a7a1d62e9f22f3d3ad7802db02eb2e688b6c52fcd6648a98bd009"],
    ["e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c", "cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d", "160a1cb0dc9c0258cd0a7d23e94d8fa878bcb1925f2c64246b2dee1796bed5125ec6bc982a269b723e0668e540911a9a6a58921d6925e434ab10aa7940551a09"],
    ["e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c", "cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d", "21122a84e0b5fca4052f5b1235c80a537878b38f3142356b2c2384ebad4668b7e40bc836dac0f71076f9abe3a53f9c03c1ceeeddb658d0030494ace586687405"],
    ["85e241a07d148b41e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec40", "442aad9f089ad9e14647b1ef9099a1ff4798d78589e66f28eca69c11f582a623", "e96f66be976d82e60150baecff9906684aebb1ef181f67a7189ac78ea23b6c0e547f7690a0e2ddcd04d87dbc3490dc19b3b3052f7ff0538cb68afb369ba3a514"],
    ["85e241a07d148b41e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec40", "442aad9f089ad9e14647b1ef9099a1ff4798d78589e66f28eca69c11f582a623", "8ce5b96c8f26d0ab6c47958c9e68b937104cd36e13c33566acd2fe8d38aa19427e71f98a473474f2f13f06f97c20d58cc3f54b8bd0d272f42b695dd7e89a8c22"],
    ["9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41", "f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43", "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff03be9678ac102edcd92b0210bb34d7428d12ffc5df5f37e359941266a4e35f0f"],
    ["9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41", "f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43", "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffca8c5b64cd208982aa38d4936621a4775aa233aa0505711d8fdcfdaa943d4908"],
    ["e96b7021eb39c1a163b6da4e3093dcd3f21387da4cc4572be588fafae23c155b", "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", "a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04"],
    ["39a591f5321bbe07fd5a23dc2f39d025d74526615746727ceefd6e82ae65c06f", "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", "a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04"]
];

test("verification follows the validator's strict rule on the published edge cases", () => {
    const outcome = speccheck.map(([message, key, signature]) => keys.verifyArtemisSignature(hex(key), hex(signature), hex(message)) ? "V" : "X");
    assert.equal(outcome.join(""), "XXXVXXXXXXXX");

    const pair = keys.createArtemisKeyPair(new Uint8Array(32).fill(5));
    const message = new Uint8Array([1, 2, 3]);
    const signature = pair.sign(message);
    // S + L names the same scalar and must be refused.
    const malleable = signature.slice();
    let s = little(signature.subarray(32)) + L;
    for (let i = 32; i < 64; i++, s >>= 8n) malleable[i] = Number(s & 255n);
    assert.equal(little(malleable.subarray(32)) < 1n << 256n, true);
    assert.equal(keys.verifyArtemisSignature(pair.publicKey, malleable, message), false);
    assert.equal(crypto.verify(null, message, nodeKey(new Uint8Array(32).fill(5)).priv, signature), true);
    // Every small-order key, in every encoding, is refused whatever the signature.
    for (const y of [0n, 1n, P - 1n, P, P + 1n,
        2707385501144840649318225287225658788936804267575313519463743609750303402022n,
        55188659117513257062467267217118295137698188065244968500265048394206261417927n]) {
        for (const sign of [0, 0x80]) {
            const key = new Uint8Array(32);
            for (let i = 0, v = y; i < 32; i++, v >>= 8n) key[i] = Number(v & 255n);
            key[31] |= sign;
            assert.equal(keys.verifyArtemisSignature(key, signature, message), false);
            const zero = new Uint8Array(64);
            zero.set(key);
            assert.equal(keys.verifyArtemisSignature(key, zero, message), false);
        }
    }
    // A key that is not a point is false, not an exception.
    let offCurve = new Uint8Array(32);
    for (let i = 2; referenceOnCurve(offCurve); i++) offCurve = Uint8Array.of(i, ...new Uint8Array(31));
    assert.equal(keys.verifyArtemisSignature(offCurve, signature, message), false);
    assert.throws(() => keys.verifyArtemisSignature(pair.publicKey, signature.subarray(0, 63), message), RangeError);
    assert.throws(() => keys.verifyArtemisSignature(pair.publicKey.subarray(1), signature, message), RangeError);
    assert.throws(() => keys.verifyArtemisSignature(pair.publicKey, signature, "message"), RangeError);
    assert.throws(() => keys.verifyArtemisSignature("not an address", signature, message), RangeError);
});

test("a key pair guards its secret and checks what it is given", () => {
    const seed = random(21).bytes(32), copy = seed.slice();
    const pair = keys.createArtemisKeyPair(seed);
    assert.deepEqual(seed, copy);
    assert.equal(Object.isFrozen(pair), true);
    assert.equal(pair.extractable, false);
    assert.throws(() => pair.secretKey(), /not extractable/);
    // Each read is a copy: changing one changes nothing the pair uses.
    const first = pair.publicKey;
    first.fill(0);
    assert.deepEqual(pair.publicKey, nodeKey(seed).pub);
    const message = Uint8Array.of(9, 8, 7), before = message.slice();
    const signature = pair.sign(message);
    assert.deepEqual(message, before);
    assert.notEqual(pair.sign(message), signature);
    assert.deepEqual(pair.sign(message), signature);
    assert.throws(() => pair.sign("text"), RangeError);

    const open = keys.createArtemisKeyPair(seed, { extractable: true });
    const secret = open.secretKey();
    assert.deepEqual(secret.subarray(0, 32), seed);
    assert.deepEqual(secret.subarray(32), pair.publicKey);
    // The 64-byte form round-trips, and a public half from another key is refused.
    assert.equal(keys.createArtemisKeyPair(secret).address, pair.address);
    const wrong = secret.slice();
    wrong[40] ^= 1;
    assert.throws(() => keys.createArtemisKeyPair(wrong), /does not belong/);
    for (const length of [0, 31, 33, 63, 65]) assert.throws(() => keys.createArtemisKeyPair(new Uint8Array(length)), RangeError);
    assert.throws(() => keys.createArtemisKeyPair(Array.from(seed)), RangeError);
    assert.throws(() => keys.createArtemisKeyPair(seed, null), TypeError);

    open.destroy();
    assert.throws(() => open.sign(message), /destroyed/);
    assert.throws(() => open.secretKey(), /destroyed/);
    assert.equal(open.address, pair.address);

    const generated = keys.generateArtemisKeyPair();
    assert.notEqual(generated.address, keys.generateArtemisKeyPair().address);
    assert.equal(keys.verifyArtemisSignature(generated.address, generated.sign(message), message), true);
    const fixed = keys.generateArtemisKeyPair({ random: bytes => bytes.set(seed), extractable: true });
    assert.equal(fixed.address, pair.address);
    assert.deepEqual(fixed.secretKey(), secret);
    assert.throws(() => keys.generateArtemisKeyPair({ random: () => {} }), /no entropy/);
    assert.throws(() => keys.generateArtemisKeyPair({ random: 7 }), TypeError);
});

test("a prepared verifier answers as the plain check does, before and after its table is completed", () => {
    // The published edge cases, through a verifier at its first check and through one used past
    // the fifth, where the rest of its table is built.
    for (const earlier of [0, 4, 5, 6, 12]) {
        const outcome = speccheck.map(([message, key, signature]) => {
            const verifier = keys.createArtemisVerifier(hex(key));
            for (let i = 0; i < earlier; i++) assert.equal(verifier.verify(new Uint8Array(64), hex(message)), false);
            return verifier.verify(hex(signature), hex(message)) ? "V" : "X";
        });
        assert.equal(outcome.join(""), "XXXVXXXXXXXX", "after " + earlier + " checks");
    }
    // Generated keys, signed by the platform: eighteen checks each, so both table sizes are used.
    const source = random(17), verifiers = [];
    for (let i = 0; i < 40; i++) {
        const { priv, pub } = nodeKey(source.bytes(32));
        const given = i % 2 ? encodeArtemisAddress(pub) : pub.slice();
        const verifier = keys.createArtemisVerifier(given);
        if (i % 2 === 0) given.fill(0);
        assert.equal(Object.isFrozen(verifier), true);
        assert.equal(verifier.address, encodeArtemisAddress(pub));
        verifier.publicKey.fill(0);
        assert.deepEqual(verifier.publicKey, pub);
        for (let n = 0; n < 9; n++) {
            const message = source.bytes(n === 0 ? 0 : source.int(300));
            const signature = new Uint8Array(crypto.sign(null, message, priv));
            assert.equal(verifier.verify(signature, message), true);
            const at = source.int(64 * 8);
            signature[at >> 3] ^= 1 << (at & 7);
            assert.equal(verifier.verify(signature, message), false);
            assert.equal(keys.verifyArtemisSignature(pub, signature, message), false);
        }
        verifiers.push({ verifier, priv, pub });
    }
    // Verifiers share scratch space and nothing else: taking turns changes no answer.
    for (let round = 0; round < 3; round++) {
        const message = source.bytes(40);
        const signatures = verifiers.map(({ priv }) => new Uint8Array(crypto.sign(null, message, priv)));
        for (const [i, { verifier }] of verifiers.entries()) {
            assert.equal(verifier.verify(signatures[i], message), true);
            assert.equal(verifier.verify(signatures[(i + 1) % verifiers.length], message), false);
        }
    }
    // Arbitrary bytes as a signature get the plain check's answer, whichever rule refuses them.
    const { verifier, pub } = verifiers[0];
    for (let i = 0; i < 300; i++) {
        const signature = source.bytes(64), message = source.bytes(8);
        if (i % 3 === 0) signature[63] &= 15;
        if (i % 5 === 0) signature.fill(i % 2 ? 0x88 : 0x77, 32, 63);
        assert.equal(verifier.verify(signature, message), keys.verifyArtemisSignature(pub, signature, message));
    }
    // S + L, small-order keys and a key that is not a point are refused here as there.
    const pair = keys.createArtemisKeyPair(new Uint8Array(32).fill(5));
    const message = new Uint8Array([1, 2, 3]), signature = pair.sign(message), malleable = signature.slice();
    let s = little(signature.subarray(32)) + L;
    for (let i = 32; i < 64; i++, s >>= 8n) malleable[i] = Number(s & 255n);
    const own = keys.createArtemisVerifier(pair.address);
    for (let i = 0; i < 8; i++) {
        assert.equal(own.verify(signature, message), true);
        assert.equal(own.verify(malleable, message), false);
    }
    let offCurve = new Uint8Array(32);
    for (let i = 2; referenceOnCurve(offCurve); i++) offCurve = Uint8Array.of(i, ...new Uint8Array(31));
    const refused = [offCurve];
    for (const y of [0n, 1n, P - 1n, P, P + 1n,
        2707385501144840649318225287225658788936804267575313519463743609750303402022n,
        55188659117513257062467267217118295137698188065244968500265048394206261417927n]) {
        for (const sign of [0, 0x80]) {
            const key = new Uint8Array(32);
            for (let i = 0, v = y; i < 32; i++, v >>= 8n) key[i] = Number(v & 255n);
            key[31] |= sign;
            refused.push(key);
        }
    }
    for (const key of refused) {
        const none = keys.createArtemisVerifier(key), zero = new Uint8Array(64);
        zero.set(key);
        for (let i = 0; i < 7; i++) {
            assert.equal(none.verify(signature, message), false);
            assert.equal(none.verify(zero, message), false);
        }
    }
    assert.throws(() => keys.createArtemisVerifier(pair.publicKey.subarray(1)), RangeError);
    assert.throws(() => keys.createArtemisVerifier("not an address"), RangeError);
    assert.throws(() => keys.createArtemisVerifier(), RangeError);
    assert.throws(() => own.verify(signature.subarray(0, 63), message), RangeError);
    assert.throws(() => own.verify(signature, "message"), RangeError);
    assert.throws(() => own.verify(Array.from(signature), message), RangeError);
});

test("a table is built once, with four rows at the first check and the other twelve after the fifth", () => {
    const core = internals(), source = random(19);
    const pair = core.createArtemisKeyPair(source.bytes(32)), message = source.bytes(50), signature = pair.sign(message);
    // Signing built the base point's table, all 32 rows at once, and never builds it again.
    assert.deepEqual(core.filled, [32]);
    assert.deepEqual(core.settled, [256]);
    // The key and the signature were each encoded through one masked walk, and a second signature takes one more.
    assert.equal(core.walks[0], 3, "one walk for the table, one for the key, one for the signature");
    pair.sign(source.bytes(10));
    assert.equal(core.walks[0], 4);
    // A plain check builds the base point's odd multiples, 128 of them, at the first check only, and inverts nothing after that.
    assert.equal(core.verifyArtemisSignature(pair.address, signature, message), true);
    assert.deepEqual(core.settled, [256, 128]);
    assert.equal(core.walks[0], 5);
    for (let again = 0; again < 3; again++) assert.equal(core.verifyArtemisSignature(pair.address, signature, message), true);
    assert.deepEqual(core.settled, [256, 128]);
    assert.equal(core.walks[0], 5);
    assert.deepEqual(core.filled, [32]);
    const verifier = core.createArtemisVerifier(pair.address);
    assert.deepEqual(core.filled, [32], "nothing is built before the first check");
    for (let check = 1; check <= 12; check++) {
        assert.equal(verifier.verify(signature, message), true);
        assert.deepEqual(core.filled, check <= 5 ? [32, 4] : [32, 4, 12], "after check " + check);
    }
    // A key no signature verifies under builds nothing, however often it is asked.
    const none = core.createArtemisVerifier(new Uint8Array(32));
    for (let check = 0; check < 8; check++) assert.equal(none.verify(signature, message), false);
    assert.deepEqual(core.filled, [32, 4, 12]);
    // Each size of table on its own: four rows, then the same table completed, which lets its chain go.
    const key = decodeArtemisAddress(pair.address);
    const prepared = core.prepareKey(key);
    assert.equal(prepared.rows, 4);
    assert.equal(prepared.chain.length, 16 * 52);
    assert.equal(prepared.table.length, 16 * 8 * 39);
    const small = prepared.table.slice();
    const changed = signature.slice();
    changed[40] ^= 1;
    assert.equal(core.verifyPrepared(prepared, key, signature, message), true);
    assert.equal(core.verifyPrepared(prepared, key, changed, message), false);
    core.widenKey(prepared);
    assert.equal(prepared.rows, 16);
    assert.equal(prepared.chain, null);
    // The first rows are where they were, and every other row is now filled.
    for (let row = 0; row < 16; row++) {
        const before = small.subarray(row * 312, row * 312 + 312), now = prepared.table.subarray(row * 312, row * 312 + 312);
        if (row % 4 === 0) assert.deepEqual(now, before, "row " + row);
        else {
            assert.ok(before.every(value => value === 0), "row " + row + " was empty");
            assert.ok(now.some(value => value !== 0), "row " + row + " is filled");
        }
    }
    assert.equal(core.verifyPrepared(prepared, key, signature, message), true);
    assert.equal(core.verifyPrepared(prepared, key, changed, message), false);
    assert.equal(core.prepareKey(new Uint8Array(32)), null);
});

test("the curve test is the validator's on generated and special encodings", () => {
    const source = random(31);
    let on = 0;
    for (let i = 0; i < 4000; i++) {
        const bytes = source.bytes(32);
        const expected = referenceOnCurve(bytes);
        on += expected;
        assert.equal(keys.isArtemisOnCurve(bytes), expected, toHex(bytes));
    }
    assert.ok(on > 1800 && on < 2200);
    // Coordinates at and above the prime, both sign bits, and the small-order points:
    // y is reduced first and a set sign bit on x = 0 is still a point.
    const special = [0n, 1n, 2n, 3n, 4n, P - 2n, P - 1n, P, P + 1n, P + 2n, P + 3n, P + 18n, (1n << 255n) - 1n,
        2707385501144840649318225287225658788936804267575313519463743609750303402022n,
        55188659117513257062467267217118295137698188065244968500265048394206261417927n];
    for (const y of special) {
        for (const sign of [0, 0x80]) {
            const bytes = new Uint8Array(32);
            for (let i = 0, v = y; i < 32; i++, v >>= 8n) bytes[i] = Number(v & 255n);
            bytes[31] |= sign;
            assert.equal(keys.isArtemisOnCurve(bytes), referenceOnCurve(bytes), y + " " + sign);
        }
    }
    // Small values, values just under the prime and powers of two: where the walk that decides
    // a square takes its longest and its shortest.
    for (let k = 0n; k < 200n; k++) {
        for (const y of [k, P - k, (1n << (k % 255n)) + k / 255n, (P - 1n) / 2n + k - 100n]) {
            const bytes = new Uint8Array(32);
            for (let i = 0, v = y; i < 32; i++, v >>= 8n) bytes[i] = Number(v & 255n);
            assert.equal(keys.isArtemisOnCurve(bytes), referenceOnCurve(bytes), String(y));
        }
    }
    // The encodings keys-engine.contract.cjs digests on every engine, decided here by the reference.
    const answers = [];
    for (let k = 0; k < 256; k++) {
        const small = new Uint8Array(32), high = new Uint8Array(32).fill(255), bit = new Uint8Array(32);
        small[0] = k; small[1] = k >> 3;
        high[0] = 255 - k; high[31] = 127;
        bit[k >> 3] = 1 << (k & 7);
        for (const bytes of [small, high, bit]) {
            assert.equal(keys.isArtemisOnCurve(bytes), referenceOnCurve(bytes));
            answers.push(referenceOnCurve(bytes) ? 1 : 0);
        }
    }
    assert.equal(crypto.createHash("sha256").update(Uint8Array.from(answers)).digest("hex"), "9b80214b0fb369f9078a730656ae47011eaf38ecb61c6778b71c6700458566a3");
    assert.equal(keys.isArtemisOnCurve(hex("0100000000000000000000000000000000000000000000000000000000000080")), true);
    assert.equal(keys.isArtemisOnCurve(hex("eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f")), true);
    assert.equal(keys.isArtemisOnCurve("11111111111111111111111111111111"), true);
    assert.equal(keys.isArtemisOnCurve(keys.createArtemisKeyPair(new Uint8Array(32)).address), true);
    assert.throws(() => keys.isArtemisOnCurve(new Uint8Array(31)), RangeError);
});

const MARKER = Buffer.from("ProgramDerivedAddress");
function referenceCreate(program, seeds) {
    const hash = crypto.createHash("sha256");
    for (const seed of seeds) hash.update(typeof seed === "string" ? Buffer.from(seed, "utf8") : seed);
    const digest = new Uint8Array(hash.update(decodeArtemisAddress(program)).update(MARKER).digest());
    return referenceOnCurve(digest) ? null : encodeArtemisAddress(digest);
}
function referenceFind(program, seeds) {
    for (let bump = 255; bump > 0; bump--) {
        const address = referenceCreate(program, [...seeds, Uint8Array.of(bump)]);
        if (address !== null) return [address, bump];
    }
    throw new Error("no bump");
}

test("derived addresses equal an independent derivation", () => {
    const source = random(41), words = ["vault", "metadata", "ü", "訂單", "😀", "", "a".repeat(32)];
    const bumps = new Set();
    for (let i = 0; i < 1500; i++) {
        const program = encodeArtemisAddress(source.bytes(32));
        const seeds = Array.from({ length: source.int(i % 50 === 0 ? 16 : 5) }, () =>
            source.int(3) === 0 ? words[source.int(words.length)] : source.bytes(source.int(33)));
        const expected = referenceFind(program, seeds);
        const actual = keys.findArtemisProgramAddress({ programAddress: program, seeds });
        assert.deepEqual([...actual], expected);
        assert.equal(Object.isFrozen(actual), true);
        bumps.add(actual[1]);
        assert.equal(keys.isArtemisOnCurve(actual[0]), false);
        // The bump found reproduces the address, and a bump whose hash is on the curve is refused.
        assert.equal(keys.createArtemisProgramAddress({ programAddress: program, seeds: [...seeds, Uint8Array.of(actual[1])] }), actual[0]);
        if (actual[1] < 255) {
            assert.throws(() => keys.createArtemisProgramAddress({ programAddress: program, seeds: [...seeds, Uint8Array.of(255)] }), /on the curve/);
        }
        const plain = referenceCreate(program, seeds);
        if (plain === null) assert.throws(() => keys.createArtemisProgramAddress({ programAddress: program, seeds }), /on the curve/);
        else assert.equal(keys.createArtemisProgramAddress({ programAddress: program, seeds }), plain);
    }
    assert.ok(bumps.has(255) && bumps.has(254) && bumps.has(253));
    // The associated token account of a published wallet and mint.
    const token = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", associated = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
    const owner = keys.createArtemisKeyPair(new Uint8Array(32).fill(7)).address, mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    assert.deepEqual([...keys.findArtemisProgramAddress({ programAddress: associated, seeds: [owner, token, mint].map(decodeArtemisAddress) })],
        ["7woc3ajaGMMXczFYjxon4aQoHH3j126fMUR9c58eHRsK", 251]);
});

test("derivation limits and seed text", () => {
    const programAddress = "11111111111111111111111111111111", seed = new Uint8Array(32);
    assert.equal(typeof keys.findArtemisProgramAddress({ programAddress, seeds: Array(15).fill(seed) })[0], "string");
    assert.throws(() => keys.findArtemisProgramAddress({ programAddress, seeds: Array(16).fill(seed) }), /At most 15 seeds/);
    assert.throws(() => keys.createArtemisProgramAddress({ programAddress, seeds: Array(17).fill(seed) }), /At most 16 seeds/);
    assert.throws(() => keys.findArtemisProgramAddress({ programAddress, seeds: [new Uint8Array(33)] }), /Seed 0 is longer than 32 bytes/);
    assert.throws(() => keys.findArtemisProgramAddress({ programAddress, seeds: [seed, "a".repeat(33)] }), /Seed 1 is longer than 32 bytes/);
    // Thirty-two bytes of text fit; one more code unit of a multi-byte character does not.
    assert.equal(typeof keys.findArtemisProgramAddress({ programAddress, seeds: ["é".repeat(16)] })[0], "string");
    assert.throws(() => keys.findArtemisProgramAddress({ programAddress, seeds: ["é".repeat(16) + "a"] }), /longer than 32/);
    assert.throws(() => keys.findArtemisProgramAddress({ programAddress, seeds: ["a".repeat(30) + "😀"] }), /longer than 32/);
    // A lone surrogate has no UTF-8 form; it is refused, not replaced.
    assert.throws(() => keys.findArtemisProgramAddress({ programAddress, seeds: ["\ud83d"] }), /not well-formed/);
    assert.throws(() => keys.findArtemisProgramAddress({ programAddress, seeds: ["\ude00x"] }), /not well-formed/);
    assert.throws(() => keys.findArtemisProgramAddress({ programAddress, seeds: [42] }), TypeError);
    assert.throws(() => keys.findArtemisProgramAddress({ programAddress, seeds: "vault" }), TypeError);
    assert.throws(() => keys.findArtemisProgramAddress({ programAddress: "short", seeds: [] }), RangeError);
    assert.throws(() => keys.findArtemisProgramAddress(null), TypeError);
    // An address is a seed only as its 32 bytes; as text it is too long.
    assert.throws(() => keys.findArtemisProgramAddress({ programAddress, seeds: ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"] }), /longer than 32/);

    const source = random(51);
    for (let i = 0; i < 300; i++) {
        const base = encodeArtemisAddress(source.bytes(32)), program = encodeArtemisAddress(source.bytes(32));
        const text = source.int(2) === 0 ? "stake:" + i : source.bytes(source.int(33));
        const expected = encodeArtemisAddress(new Uint8Array(crypto.createHash("sha256").update(decodeArtemisAddress(base))
            .update(typeof text === "string" ? Buffer.from(text) : text).update(decodeArtemisAddress(program)).digest()));
        assert.equal(keys.createArtemisAddressWithSeed({ baseAddress: base, programAddress: program, seed: text }), expected);
    }
    const marked = new Uint8Array(32);
    marked.set(MARKER, 11);
    assert.throws(() => keys.createArtemisAddressWithSeed({ baseAddress: programAddress, programAddress: encodeArtemisAddress(marked), seed: "x" }), /marker/);
    assert.throws(() => keys.createArtemisAddressWithSeed({ baseAddress: programAddress, programAddress, seed: new Uint8Array(33) }), /longer than 32/);
});

test("signature text is canonical Base58 in both directions", () => {
    const source = random(61);
    const cases = [new Uint8Array(64), new Uint8Array(64).fill(255), Uint8Array.of(...new Uint8Array(63), 1), Uint8Array.of(1, ...new Uint8Array(63))];
    for (let i = 0; i < 3000; i++) {
        const bytes = source.bytes(64);
        // Leading zero bytes and short magnitudes.
        if (i % 3 === 0) bytes.fill(0, 0, source.int(64));
        cases.push(bytes);
    }
    for (const bytes of cases) {
        const before = bytes.slice(), text = keys.encodeArtemisSignature(bytes);
        assert.equal(text, referenceBase58(bytes));
        assert.deepEqual(bytes, before);
        assert.deepEqual(keys.decodeArtemisSignature(text), bytes);
    }
    assert.equal(keys.encodeArtemisSignature(new Uint8Array(64)), "1".repeat(64));
    assert.equal(keys.encodeArtemisSignature(new Uint8Array(64).fill(255)).length, 88);
    const text = keys.encodeArtemisSignature(source.bytes(64));
    // One more leading "1" claims a zero byte the value has no room for, and a
    // short magnitude without its leading "1" digits is not the canonical text.
    assert.throws(() => keys.decodeArtemisSignature("1" + text), RangeError);
    assert.throws(() => keys.decodeArtemisSignature("2".repeat(64)), /Noncanonical/);
    assert.throws(() => keys.decodeArtemisSignature("1".repeat(10) + "2".repeat(60)), /Noncanonical/);
    assert.throws(() => keys.decodeArtemisSignature(text.slice(0, -1) + "0"), /Invalid Base58/);
    assert.throws(() => keys.decodeArtemisSignature(text.slice(0, -1) + "é"), /Invalid Base58/);
    assert.throws(() => keys.decodeArtemisSignature("z".repeat(88)), /exceeds 64 bytes/);
    assert.throws(() => keys.decodeArtemisSignature("1".repeat(63)), RangeError);
    assert.throws(() => keys.decodeArtemisSignature("1".repeat(89)), RangeError);
    assert.throws(() => keys.decodeArtemisSignature(new Uint8Array(64)), RangeError);
    assert.throws(() => keys.encodeArtemisSignature(new Uint8Array(63)), RangeError);
});

// The arithmetic is checked at the edges of its stated bounds, where generated
// keys never go, by loading the same source with its internals visible.
function internals(turns, writtenOut) {
    let source = fs.readFileSync(path.join(__dirname, "keys-core.js"), "utf8");
    if (turns !== undefined) {
        const shortened = source.replace("JTURNS = 96", "JTURNS = " + turns);
        assert.notEqual(shortened, source);
        source = shortened;
    }
    if (writtenOut) {
        // The point steps an interpreting engine is given, on this engine.
        const forced = source.replace('const WRITTEN_OUT = typeof HermesInternal === "object" && HermesInternal !== null;', "const WRITTEN_OUT = true;");
        assert.notEqual(forced, source);
        source = forced;
    }
    // Table building is counted, so a test can see when a table is built and when it is completed.
    // So are the tables that are settled with one inversion, and the inverses read from a walk.
    const counted = source.replace("function fillRows(table, chain, rows) {", "const filled = [];\nfunction fillRows(table, chain, rows) {\n    filled.push(rows.length);")
        .replace("function settle(table, xs, ys, zs, count, place) {", "const settled = [];\nfunction settle(table, xs, ys, zs, count, place) {\n    settled.push(count);")
        .replace("function walkedInverse(o) {", "const walks = [0];\nfunction walkedInverse(o) {\n    walks[0]++;");
    for (const name of ["filled", "settled", "walks"]) assert.ok(counted.includes("const " + name + " = "), name);
    const exposed = counted.replace("module.exports = {", "module.exports = { fmul, fsq, fsqn, fpack, funpack, finv, finvPublic, isSquare, fe, shorten, shortU, shortV, slide, SLID, scalarBase, point, pcompress, pcompressMasked, walked, cMask, jD, jE, jF, jG, wide, sreduce, sstore, scalarBelowOrder, hash, nonce, nonceLimbs, digits, sPlus, sMinus, sT2d, selectBase, baseBlended, baseMultiples, pdouble, padd, pdoubleCalled, paddCalled, pdoubleWritten, paddWritten, decompress, block512, state512, folded, filled, settled, walks, prepareKey, widenKey, verifyPrepared,");
    assert.notEqual(exposed, source);
    const module = { exports: {} };
    new Function("module", "require", exposed)(module, name => { assert.equal(name, "./address-core.js"); return require(name); });
    return module.exports;
}

test("field products are exact for limbs at the stated bound", () => {
    const core = internals(), source = random(71);
    const value = limbValue;
    const packedValue = limbs => { const out = new Uint8Array(32); core.fpack(out, 0, limbs); return little(out); };
    // The stated bound: every limb within eight times half its width.
    const element = kind => {
        const limbs = core.fe();
        for (let i = 0; i < 13; i++) {
            const bound = 4 * 2 ** LIMB_WIDTH[i];
            limbs[i] = kind === 0 ? bound : kind === 1 ? -bound : kind === 2 ? (i % 2 ? bound : -bound) : source.int(2 * bound + 1) - bound;
        }
        return limbs;
    };
    const carried = (limbs, what) => {
        for (let k = 0; k < 13; k++) assert.ok(Number.isInteger(limbs[k]) && Math.abs(limbs[k]) <= 0.8 * 2 ** LIMB_WIDTH[k], what + " limb " + k + ": " + limbs[k]);
    };
    assert.equal(LIMB_WIDTH.join(), "20,20,19,20,20,19,20,19,20,20,19,20,19");
    const out = core.fe();
    for (let i = 0; i < 3000; i++) {
        const a = element(i < 9 ? i % 3 : 3), b = element(i < 9 ? (i / 3 | 0) : 3);
        const va = value(a), vb = value(b);
        assert.equal(packedValue(a), va);
        core.fmul(out, a, b);
        assert.equal(packedValue(out), va * vb % P);
        carried(out, "product");
        core.fsq(out, a);
        assert.equal(packedValue(out), va * va % P);
        carried(out, "square");
        // Squaring again and again in one call gives the limbs that separate squarings give.
        const count = 1 + i % 7, again = core.fe(), apart = core.fe();
        core.fsqn(again, a, count);
        core.fsq(apart, a);
        for (let k = 1; k < count; k++) core.fsq(apart, apart);
        assert.deepEqual(again, apart);
        assert.equal(packedValue(again), power(va, 1n << BigInt(count)));
        const self = a.slice();
        core.fsqn(self, self, count);
        assert.deepEqual(self, apart);
        // Outputs may alias inputs.
        const alias = a.slice();
        core.fmul(alias, alias, b);
        assert.equal(packedValue(alias), va * vb % P);
        if (i < 200 && va !== 0n) {
            core.finv(out, a);
            assert.equal(packedValue(out) * va % P, 1n);
        }
    }
    // The canonical form of every value near zero and near the prime, from bytes and from limbs.
    for (const v of [0n, 1n, 18n, 19n, P - 20n, P - 19n, P - 1n, P, P + 1n, P + 18n, (1n << 255n) - 1n]) {
        const bytes = new Uint8Array(32), limbs = core.fe();
        for (let i = 0, rest = v; i < 32; i++, rest >>= 8n) bytes[i] = Number(rest & 255n);
        core.funpack(limbs, bytes, 0);
        assert.equal(packedValue(limbs), v % P);
        for (let k = 0; k < 13; k++) limbs[k] = -limbs[k];
        assert.equal(packedValue(limbs), mod(-v));
    }
});

test("squares and inverses from the walk equal the power forms", () => {
    const core = internals(), source = random(73);
    const value = limbValue;
    const packedValue = limbs => { const out = new Uint8Array(32); core.fpack(out, 0, limbs); return little(out); };
    const fromValue = v => {
        const bytes = new Uint8Array(32), limbs = core.fe();
        for (let i = 0, rest = v; i < 32; i++, rest >>= 8n) bytes[i] = Number(rest & 255n);
        core.funpack(limbs, bytes, 0);
        return limbs;
    };
    const elements = [];
    // Values of every size: near zero, near the prime, around each power of two, fractions of
    // the prime, and limbs at the bound a sum of products may reach.
    for (let k = 1n; k < 300n; k++) elements.push(fromValue(k), fromValue(P - k), fromValue((P - 1n) / 2n + k - 150n), fromValue(P / (2n * k + 1n)));
    for (let e = 1n; e < 255n; e++) for (const k of [-1n, 0n, 1n]) elements.push(fromValue((1n << e) + k), fromValue(P - (1n << e) + k));
    for (let i = 0; i < 2500; i++) {
        const limbs = core.fe();
        for (let k = 0; k < 13; k++) { const bound = (i % 2 ? 4 : 0.5) * 2 ** LIMB_WIDTH[k]; limbs[k] = source.int(2 * bound + 1) - bound; }
        elements.push(limbs);
    }
    const out = core.fe();
    let squares = 0;
    for (const limbs of elements) {
        const v = value(limbs);
        if (v === 0n) continue;
        const square = power(v, (P - 1n) / 2n) === 1n;
        squares += square;
        assert.equal(core.isSquare(limbs), square ? 1 : 0, String(v));
        core.finvPublic(out, limbs);
        assert.equal(packedValue(out) * v % P, 1n, String(v));
        for (let k = 0; k < 13; k++) assert.ok(Number.isInteger(out[k]) && out[k] >= 0 && out[k] < 2 ** LIMB_WIDTH[k] + 19 * 64, "inverse limb " + out[k]);
        // The output may be the input.
        const alias = limbs.slice();
        core.finvPublic(alias, alias);
        assert.equal(packedValue(alias) * v % P, 1n);
    }
    assert.ok(squares > elements.length * 0.4 && squares < elements.length * 0.6, String(squares));
    // Zero is a square, and its inverse is the zero the chain of squarings gives, in any form.
    for (const zero of [core.fe(), fromValue(P)]) {
        assert.equal(core.isSquare(zero), 1);
        core.finvPublic(out, zero);
        assert.equal(packedValue(out), 0n);
    }
    // A walk that is cut short says so, and what is built on it gives the same answers by the
    // longer road: no value has been found that needs the turns allowed, so they are taken away.
    const short = internals(3);
    let unfinished = 0;
    for (let i = 0; i < 300; i++) {
        const limbs = short.fe(), bytes = source.bytes(32);
        for (let k = 0; k < 13; k++) limbs[k] = source.int(2 ** LIMB_WIDTH[k] + 1) - 2 ** (LIMB_WIDTH[k] - 1);
        const v = value(limbs);
        if (short.isSquare(limbs) === -1) unfinished++;
        short.finvPublic(out, limbs);
        assert.equal(packedValue(out) * v % P, 1n);
        assert.equal(short.isArtemisOnCurve(bytes), referenceOnCurve(bytes));
    }
    assert.equal(unfinished, 300);
    // Sixteen and eight are settled within the first turn: two is not a square, so eight is not.
    assert.equal(short.isSquare(fromValue(16n)), 1);
    assert.equal(short.isSquare(fromValue(8n)), 0);
    const pair = short.createArtemisKeyPair(new Uint8Array(32).fill(9)), signature = pair.sign(Uint8Array.of(1));
    const verifier = short.createArtemisVerifier(pair.address);
    for (let i = 0; i < 7; i++) assert.equal(verifier.verify(signature, Uint8Array.of(1)), true);
    assert.equal(short.verifyArtemisSignature(pair.address, signature, Uint8Array.of(1)), true);
});

test("scalar reduction is canonical at every boundary of the group order", () => {
    const core = internals(), source = random(81), out = new Uint8Array(32);
    const reduce = (value, limbs) => {
        core.wide.fill(0);
        for (let i = 0, rest = value; i < limbs; i++, rest >>= 21n) core.wide[i] = Number(rest & 0x1fffffn);
        core.sreduce(limbs);
        for (let i = 0; i < 12; i++) assert.ok(core.wide[i] >= 0 && core.wide[i] < 1 << 21);
        core.sstore(out, 0, core.wide);
        return little(out);
    };
    const top = (1n << 512n) - 1n, product = (L - 1n) * (L - 1n) + (L - 1n);
    const edges = [0n, 1n, L - 1n, L, L + 1n, 2n * L - 1n, 2n * L, (1n << 252n) - 1n, 1n << 252n, (1n << 252n) + 1n,
        (1n << 253n) - 1n, (1n << 255n) - 1n, (1n << 256n) - 1n, top, top - L, product, (top / L) * L, (top / L) * L - 1n, (top / L) * L + 1n];
    for (let k = 1n; k < 40n; k++) edges.push(k * L - 1n, k * L, k * L + 1n, (k << 252n) - 1n, k << 252n);
    for (const value of edges) {
        if (value < 1n << 273n) assert.equal(reduce(value, 13), value % L, "13 limbs " + value);
        assert.equal(reduce(value, 25), value % L, "25 limbs " + value);
        assert.equal(reduce(value, 26), value % L, "26 limbs " + value);
    }
    for (let i = 0; i < 20000; i++) {
        const value = little(source.bytes(64)) >> BigInt(source.int(300));
        assert.equal(reduce(value, 25), value % L);
    }
    // S is accepted only strictly below the order.
    const scalar = value => { const bytes = new Uint8Array(40); for (let i = 0; i < 32; i++, value >>= 8n) bytes[4 + i] = Number(value & 255n); return bytes; };
    for (const [value, below] of [[0n, true], [L - 1n, true], [L, false], [L + 1n, false], [(1n << 256n) - 1n, false], [1n << 252n, true]]) {
        assert.equal(core.scalarBelowOrder(scalar(value), 4), below, String(value));
    }
    // Signed limbs, as the fold itself produces them.
    for (let i = 0; i < 5000; i++) {
        core.wide.fill(0);
        let value = 0n;
        for (let k = 0; k < 26; k++) {
            const limb = source.int(1 << 22) - (1 << 21);
            core.wide[k] = limb;
            value += BigInt(limb) << BigInt(21 * k);
        }
        core.sreduce(26);
        core.sstore(out, 0, core.wide);
        assert.equal(little(out), mod(value, L));
    }
    // A negative top limb over low limbs near 2^252 is the one input that needs L taken off at the end.
    const delta = L - (1n << 252n), full = (1n << 252n) - 1n;
    for (let top = -9; top <= 9; top++) {
        for (const low of [full, full - 1n, full - delta, full - delta + 1n, full - 2n * delta, full - 2n * delta + 1n, delta, delta - 1n, 1n, 0n]) {
            core.wide.fill(0);
            for (let i = 0, rest = low; i < 12; i++, rest >>= 21n) core.wide[i] = Number(rest & 0x1fffffn);
            core.wide[12] = top;
            core.sreduce(13);
            for (let i = 0; i < 13; i++) assert.ok(core.wide[i] >= 0 && core.wide[i] < 1 << 21);
            core.sstore(out, 0, core.wide);
            assert.equal(little(out), mod(low + (BigInt(top) << 252n), L), top + " over " + low);
        }
    }
});

test("signing leaves no secret in shared scratch", () => {
    const core = internals();
    const pair = core.createArtemisKeyPair(new Uint8Array(32).fill(3));
    const clean = () => [core.hash, core.nonce, core.nonceLimbs, core.digits, core.sPlus, core.sMinus, core.sT2d, core.block512, core.state512, core.wide, core.folded,
        core.walked, core.cMask, core.jD, core.jE, core.jF, core.jG]
        .every(buffer => buffer.every(value => value === 0));
    assert.equal(clean(), true);
    const signature = pair.sign(Uint8Array.of(1, 2, 3));
    assert.equal(clean(), true);
    assert.equal(core.verifyArtemisSignature(pair.address, signature, Uint8Array.of(1, 2, 3)), true);
    assert.deepEqual(signature, keys.createArtemisKeyPair(new Uint8Array(32).fill(3)).sign(Uint8Array.of(1, 2, 3)));
});

test("batched addresses agree with Node Ed25519 across partial and full windows", async () => {
    const stream = random(303);
    for (const concurrency of [1, 2, 7, 16, 32, 256]) {
        const count = concurrency * 2 + 1, seeds = [], held = [];
        let visited = 0;
        const pair = await keys.grindArtemisKeyPair({
            concurrency, maxAttempts: count, extractable: true,
            random(bytes) {
                bytes.set(stream.bytes(32));
                held.push(bytes);
                seeds.push(bytes.slice());
            },
            matches(address) {
                assert.equal(address, encodeArtemisAddress(nodeKey(seeds[visited++]).pub));
                return visited === count;
            }
        });
        assert.equal(visited, count);
        assert.deepEqual(pair.secretKey().slice(0, 32), seeds[count - 1]);
        assert.ok(held.every(bytes => bytes.every(x => x === 0)));
        pair.destroy();
    }
});

test("key search respects limits, duplicates, regex state and cancellation", async () => {
    let n = 0;
    const matches = /^./g;
    matches.lastIndex = 12;
    const pairs = await keys.grindArtemisKeyPairs({
        amount: 2, matches, maxAttempts: 3, random: bytes => bytes.fill(++n < 3 ? 1 : 2)
    });
    assert.equal(matches.lastIndex, 12);
    assert.equal(pairs.length, 2);
    assert.notEqual(pairs[0].address, pairs[1].address);
    for (const pair of pairs) {
        assert.throws(() => pair.secretKey());
        pair.destroy();
    }
    // No keys asked for: none searched for, whatever the source.
    assert.deepEqual(await keys.grindArtemisKeyPairs({ matches: /./, amount: 0, maxAttempts: 0, random() { throw new Error("unused"); } }), []);
    await assert.rejects(keys.grindArtemisKeyPairs({ matches: /./, amount: 2, maxAttempts: 1 }), RangeError);
    await assert.rejects(keys.grindArtemisKeyPair({ matches: /^0/ }), /Base58/);
    await assert.rejects(keys.grindArtemisKeyPair({ matches, concurrency: 0 }), RangeError);
    await assert.rejects(keys.grindArtemisKeyPair({ matches, random() {} }), /entropy/);
    await assert.rejects(keys.grindArtemisKeyPair({ matches: () => false, maxAttempts: 3 }), /limit/);
    await assert.rejects(keys.grindArtemisKeyPair({ matches: async () => false }), /boolean/);
    const signal = { aborted: false };
    await assert.rejects(keys.grindArtemisKeyPair({
        matches() { signal.aborted = true; return true; }, abortSignal: signal
    }), { name: "AbortError" });
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("cancel search")), 0);
    await assert.rejects(keys.grindArtemisKeyPair({
        matches: () => false, abortSignal: controller.signal, maxAttempts: 10000
    }), /cancel search/);
});

// The curve in bigint, for the search that steps along it.
const inverse = a => power(a, P - 2n);
const BASE = (() => {
    const y = mod(4n * inverse(5n));
    return [15112221349535400772501151409588531511454012693041857206046113283949847762202n, y];
})();
function referenceAdd([x1, y1], [x2, y2]) {
    const t = mod(D * x1 * x2 % P * y1 % P * y2);
    return [mod((x1 * y2 + x2 * y1) * inverse(1n + t)), mod((y1 * y2 + x1 * x2) * inverse(1n - t))];
}
function referencePoint(bytes) {
    const y = little(bytes) & ((1n << 255n) - 1n), sign = BigInt(bytes[31] >> 7);
    const ratio = mod((y * y - 1n) * inverse(D * y * y + 1n));
    let x = power(ratio, (P + 3n) / 8n);
    if (mod(x * x - ratio) !== 0n) x = mod(x * power(2n, (P - 1n) / 4n));
    assert.equal(mod(x * x - ratio), 0n);
    return [(x & 1n) === sign ? x : mod(-x), y];
}
function referenceBytes([x, y]) {
    const out = new Uint8Array(32);
    for (let i = 0, v = y | (x & 1n) << 255n; i < 32; i++, v >>= 8n) out[i] = Number(v & 255n);
    return out;
}
const verifies = (address, signature, message) => crypto.verify(null, message, crypto.createPublicKey({
    format: "der", type: "spki", key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), decodeArtemisAddress(address)])
}), signature);

test("a search for a key that stays inside steps from one seed along the curve", async () => {
    const stream = random(808);
    let eight = BASE;
    for (let i = 0; i < 3; i++) eight = referenceAdd(eight, eight);
    for (const concurrency of [1, 3, 16, undefined]) {
        const seeds = [], addresses = [], count = 1024 + 9;
        await assert.rejects(keys.grindArtemisKeyPair({
            concurrency, maxAttempts: count,
            random(bytes) { bytes.set(stream.bytes(32)); seeds.push(bytes.slice()); },
            matches(address) { addresses.push(address); return false; }
        }), /limit/);
        // 1,024 candidates a seed: four for each of 256 steps.
        assert.equal(seeds.length, 2);
        assert.equal(addresses.length, count);
        assert.equal(new Set(addresses).size, count);
        for (const [walk, seed] of seeds.entries()) {
            const start = referencePoint(nodeKey(seed).pub), negative = ([x, y]) => [mod(-x), y];
            for (let step = eight, j = 0; j * 4 < (walk ? 9 : 1024); j++, step = referenceAdd(step, eight)) {
                const plus = referenceAdd(start, step), minus = referenceAdd(start, negative(step));
                const expected = [plus, minus, negative(plus), negative(minus)].map(point => encodeArtemisAddress(referenceBytes(point)));
                assert.deepEqual(addresses.slice(walk * 1024 + j * 4, walk * 1024 + j * 4 + 4), expected.slice(0, count - walk * 1024 - j * 4));
            }
        }
    }
});

test("every kind of walked candidate becomes a key that signs for its address", async () => {
    const message = Uint8Array.of(9, 8, 7);
    const core = internals();
    const clean = () => [core.hash, core.nonce, core.nonceLimbs, core.digits, core.block512, core.state512, core.wide, core.folded, core.cMask]
        .every(buffer => buffer.every(value => value === 0));
    // A search that finds nothing leaves no trace either, in shared scratch or in the array the source filled.
    const held = [];
    await assert.rejects(core.grindArtemisKeyPair({
        maxAttempts: 9, matches: () => false, random(bytes) { bytes.fill(77); held.push(bytes); }
    }), /limit/);
    assert.equal(clean(), true);
    assert.equal(held.length, 1);
    assert.ok(held[0].every(byte => byte === 0));
    for (const engine of [keys, core]) {
        let filler = 0;
        for (const stop of [1, 2, 3, 4, 5, 6, 7, 8, 513, 1021, 1022, 1023, 1024, 1025, 1026, 1027, 1028, 2050]) {
            const picked = [];
            for (const concurrency of [undefined, 5]) {
                let visited = 0, drawn = 0, last;
                const pair = await engine.grindArtemisKeyPair({
                    concurrency, maxAttempts: stop,
                    random(bytes) { drawn++; bytes.fill(filler + drawn); },
                    matches(address) { last = address; return ++visited === stop; }
                });
                assert.equal(drawn, Math.ceil(stop / 1024));
                // Neither the search nor a signature leaves a secret in shared scratch.
                assert.equal(engine === keys || clean(), true);
                assert.equal(pair.address, last);
                assert.equal(pair.extractable, false);
                assert.throws(() => pair.secretKey(), /not extractable/);
                assert.deepEqual(pair.publicKey, decodeArtemisAddress(last));
                const signature = pair.sign(message);
                assert.equal(engine === keys || clean(), true);
                assert.equal(verifies(last, signature, message), true);
                assert.equal(engine.verifyArtemisSignature(last, signature, message), true);
                assert.equal(verifies(last, signature, Uint8Array.of(9, 8, 6)), false);
                picked.push(last);
                pair.destroy();
                assert.throws(() => pair.sign(message), /destroyed/);
            }
            // The width of a window changes the pace and nothing else.
            assert.equal(picked[0], picked[1]);
            filler += 2;
        }
    }
});

test("each walked key comes from a seed of its own", async () => {
    const seeds = [];
    const pairs = await keys.grindArtemisKeyPairs({
        amount: 3, matches: /./, random(bytes) { bytes.fill(seeds.length + 40); seeds.push(bytes.slice()); }
    });
    assert.equal(seeds.length, 3);
    assert.equal(new Set(pairs.map(pair => pair.address)).size, 3);
    const message = Uint8Array.of(5);
    for (const [i, pair] of pairs.entries()) {
        // The first candidate of a walk is the seed's own point plus eight times the base point.
        let eight = BASE;
        for (let k = 0; k < 3; k++) eight = referenceAdd(eight, eight);
        assert.equal(pair.address, encodeArtemisAddress(referenceBytes(referenceAdd(referencePoint(nodeKey(seeds[i]).pub), eight))));
        assert.notEqual(pair.address, encodeArtemisAddress(nodeKey(seeds[i]).pub));
        assert.equal(verifies(pair.address, pair.sign(message), message), true);
    }
    // Two keys of one search never sign with the same nonce.
    assert.notDeepEqual(pairs[0].sign(message).slice(0, 32), pairs[1].sign(message).slice(0, 32));
    for (const pair of pairs) pair.destroy();
    // A source that repeats a seed repeats the address, which is refused once.
    const repeat = await keys.grindArtemisKeyPairs({ amount: 2, matches: /./, maxAttempts: 4, random: bytes => bytes.fill(7) });
    assert.notEqual(repeat[0].address, repeat[1].address);
    for (const pair of repeat) pair.destroy();
});

// The curve again, without a division for every addition: (X, Y, Z, T) in bigint.
const EIGHT_ORDERS = 8n * L;
const lift = ([x, y]) => [x, y, 1n, mod(x * y)];
function wideAdd(p, q) {
    const a = mod((p[1] - p[0]) * (q[1] - q[0])), b = mod((p[1] + p[0]) * (q[1] + q[0]));
    const c = mod(2n * D * p[3] % P * q[3]), d = mod(2n * p[2] * q[2]);
    const e = b - a, f = d - c, g = d + c, h = b + a;
    return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)];
}
function wideMultiply(scalar, p) {
    let sum = [0n, 1n, 1n, 0n];
    for (let bit = 1n << 256n; bit > 0n; bit >>= 1n) {
        sum = wideAdd(sum, sum);
        if (scalar & bit) sum = wideAdd(sum, p);
    }
    return sum;
}
const narrow = p => { const z = inverse(p[2]); return [mod(p[0] * z), mod(p[1] * z)]; };
const scalarBytes = value => { const out = new Uint8Array(32); for (let i = 0; i < 32; i++, value >>= 8n) out[i] = Number(value & 255n); return out; };
const scalarLimbs = value => Float64Array.from({ length: 13 }, (_, i) => Number((value >> BigInt(21 * i)) & 0x1fffffn));
const limbsScalar = limbs => { let v = 0n; for (let i = 12; i >= 0; i--) v = (v << 21n) + BigInt(limbs[i]); return v; };

test("the challenge becomes an odd multiplier and a remainder of half its length", () => {
    const core = internals(), source = random(4242);
    const bits = value => value.toString(2).length;
    const challenges = [0n, 1n, 2n, 3n, 7n, 8n, L - 1n, L - 2n, L, EIGHT_ORDERS - 1n, EIGHT_ORDERS - 2n, EIGHT_ORDERS / 2n, EIGHT_ORDERS / 2n + 1n];
    // Around the powers of two, where the first remainder below 2^128 is met at once or late.
    for (let e = 100n; e < 256n; e++) for (const k of [-1n, 0n, 1n]) if ((1n << e) + k < EIGHT_ORDERS) challenges.push((1n << e) + k);
    // Fractions of eight times the order: a long quotient first, or a short one and then a long one.
    for (let q = 2n; q < 200n; q++) for (const k of [-1n, 0n, 1n]) challenges.push(EIGHT_ORDERS / q + k, EIGHT_ORDERS - EIGHT_ORDERS / q + k, L * q % EIGHT_ORDERS / 3n + k);
    for (let e = 1n; e < 250n; e += 3n) challenges.push((EIGHT_ORDERS >> e) + 1n, (EIGHT_ORDERS >> e) * 3n % EIGHT_ORDERS);
    // Two numbers whose quotients are all one, which makes the most steps.
    let previous = 1n, fibonacci = 1n;
    while (fibonacci < EIGHT_ORDERS) { [previous, fibonacci] = [fibonacci, previous + fibonacci]; }
    challenges.push(EIGHT_ORDERS * previous / fibonacci, EIGHT_ORDERS * (fibonacci - previous) / fibonacci);
    for (let i = challenges.length - 1; i >= 0; i--) if (challenges[i] < 0n || challenges[i] >= EIGHT_ORDERS) challenges.splice(i, 1);
    assert.ok(challenges.length > 1500);
    const generated = challenges.length;
    for (let i = 0; i < 4000; i++) challenges.push(little(source.bytes(32)) % (i % 4 === 0 ? EIGHT_ORDERS : L));
    let longest = 0, evens = 0;
    challenges.forEach((k, index) => {
        const negative = core.shorten(scalarLimbs(k));
        const u = limbsScalar(core.shortU), v = limbsScalar(core.shortV);
        assert.equal(typeof negative, "boolean");
        assert.equal(u & 1n, 1n, "an odd multiplier for " + k);
        // v is u * k modulo eight times the order, with u's sign.
        assert.equal(mod((negative ? -u : u) * k - v, EIGHT_ORDERS), 0n, k + " gives " + (negative ? "-" : "") + u + " and " + v);
        assert.ok(v >= 0n && v < EIGHT_ORDERS && u < EIGHT_ORDERS);
        for (const limbs of [core.shortU, core.shortV]) for (const limb of limbs) assert.ok(Number.isInteger(limb) && limb >= 0 && limb < 2097152);
        // The two together are never longer than the modulus allows.
        assert.ok(bits(u) + bits(v) <= 259, bits(u) + " and " + bits(v) + " bits for " + k);
        if (index >= generated) {
            longest = Math.max(longest, bits(u), bits(v));
            // Euclid's remainders decide which pair it is: the first below 2^128, or the one before it.
            let r0 = EIGHT_ORDERS, r1 = k, t0 = 0n, t1 = 1n;
            while (r1 >= 1n << 128n) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [t0, t1] = [t1, t0 - q * t1]; }
            if ((t1 & 1n) === 0n) { evens++; [r1, t1] = [r0, t0]; }
            assert.equal(v, r1, String(k));
            assert.equal(negative ? -u : u, t1, String(k));
        }
    });
    assert.ok(longest >= 126 && longest <= 140, "generated challenges give scalars of about 128 bits: " + longest);
    assert.ok(evens > 1000 && evens < 3000, "the pair before is taken about half the time: " + evens);
});

test("sliding digits name the scalar they were made from", () => {
    const core = internals(), source = random(515);
    const out = new Int8Array(core.SLID).fill(99);
    for (let round = 0; round < 3000; round++) {
        const length = round < 64 ? 1 + (round >> 1) : 1 + source.int(32), most = round % 2 ? 15 : 127;
        const bytes = source.bytes(40), at = source.int(8);
        if (round % 5 === 0) bytes.fill(255);
        if (round % 7 === 0) bytes.fill(0, at, at + source.int(length + 1));
        core.slide(out, bytes, at, length, most);
        let value = 0n, last = -100;
        for (let i = core.SLID - 1; i >= 0; i--) value = (value << 1n) + BigInt(out[i]);
        assert.equal(value, little(bytes.subarray(at, at + length)), "round " + round);
        for (let i = 0; i < core.SLID; i++) {
            if (out[i] === 0) continue;
            assert.ok(out[i] & 1 && Math.abs(out[i]) <= most, "digit " + out[i]);
            assert.ok(i <= 8 * length, "nothing past one bit over the scalar");
            // A digit of at most 15 is followed by four zeros, one of at most 127 by seven.
            assert.ok(i - last > (most === 15 ? 4 : 7), "digits " + last + " and " + i);
            last = i;
        }
    }
});

test("a masked encoding is the plain encoding, whatever the mask", () => {
    const source = random(9090);
    for (const core of [internals(), internals(3)]) {
        const p = core.point(), plain = new Uint8Array(32), masked = new Uint8Array(32);
        for (let round = 0; round < 60; round++) {
            const scalar = scalarBytes(little(source.bytes(32)) % L);
            core.scalarBase(p, scalar);
            core.pcompress(plain, 0, p);
            assert.deepEqual(plain, referenceBytes(narrow(wideMultiply(little(scalar), lift(BASE)))));
            // Masks of every kind: generated, zero, one, the prime (zero again), all ones, and one inside a longer buffer.
            const mask = round % 6 === 1 ? new Uint8Array(40) : round % 6 === 2 ? Uint8Array.of(1, ...new Uint8Array(39))
                : round % 6 === 3 ? Uint8Array.of(0, 0, 0, 0, ...scalarBytes(P), 0, 0, 0, 0) : round % 6 === 4 ? new Uint8Array(40).fill(255) : source.bytes(40);
            const at = round % 6 === 3 ? 4 : round % 9;
            masked.fill(7);
            core.pcompressMasked(masked, 0, p, mask, at);
            assert.deepEqual(masked, plain, "round " + round);
            for (const scratch of [core.walked, core.cMask, core.jD, core.jE, core.jF, core.jG]) assert.ok(scratch.every(value => value === 0));
        }
    }
});

test("a check with short scalars is the validator's rule when a key or a nonce has a part of small order", () => {
    const source = random(2718);
    const eighth = referencePoint(hex("26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05"));
    const small = [[0n, 1n]];
    for (let i = 1; i < 8; i++) small.push(referenceAdd(small[i - 1], eighth));
    assert.deepEqual(referenceAdd(small[7], eighth), [0n, 1n]);
    assert.notDeepEqual(small[4], [0n, 1n]);
    const base = lift(BASE);
    let accepted = 0, refused = 0, mixedAccepted = 0;
    for (let round = 0; round < 12; round++) {
        const a = little(source.bytes(32)) % L, r = little(source.bytes(32)) % L, message = source.bytes(round * 9);
        const pureKey = narrow(wideMultiply(a, base)), pureNonce = narrow(wideMultiply(r, base));
        for (let i = 0; i < 8; i++) {
            const key = referenceBytes(referenceAdd(pureKey, small[i]));
            const verifier = keys.createArtemisVerifier(key);
            for (let j = 0; j < 8; j++) {
                const nonce = referenceBytes(referenceAdd(pureNonce, small[j]));
                const k = little(crypto.createHash("sha512").update(nonce).update(key).update(message).digest()) % L;
                const signature = new Uint8Array(64);
                signature.set(nonce);
                signature.set(scalarBytes((r + k * a) % L), 32);
                // S*B - k*A is the pure nonce less k times the key's small part: it is R when j + k*i is a multiple of eight.
                const expected = (BigInt(j) + k * BigInt(i)) % 8n === 0n;
                assert.equal(keys.verifyArtemisSignature(key, signature, message), expected, `round ${round}, key part ${i}, nonce part ${j}`);
                for (let check = 0; check < 7; check += 6) assert.equal(verifier.verify(signature, message), expected, `prepared, round ${round}, ${i}, ${j}`);
                if (expected) { accepted++; if (i !== 0 || j !== 0) mixedAccepted++; } else refused++;
                if (!expected) continue;
                // An accepted signature stops verifying when any one thing in it changes.
                const changed = signature.slice();
                changed[source.int(64)] ^= 1 << source.int(8);
                assert.equal(keys.verifyArtemisSignature(key, changed, message), false);
                // R with p added to y is the same point in other bytes, and is refused whenever it can be written.
                const high = little(nonce) & ((1n << 255n) - 1n);
                if (high < 19n) assert.fail("a generated nonce has no second encoding");
            }
        }
    }
    assert.ok(accepted >= 60 && mixedAccepted > 40 && refused > 400, `${accepted} accepted, ${mixedAccepted} of them mixed, ${refused} refused`);
});

test("R is refused in every encoding but the one a point has", () => {
    const pair = keys.createArtemisKeyPair(new Uint8Array(32).fill(21)), message = Uint8Array.of(4, 5, 6);
    const signature = pair.sign(message);
    // y of p + k for the small k that are coordinates of points, both signs.
    let seen = 0;
    for (let k = 0n; k < 19n; k++) {
        for (const sign of [0, 0x80]) {
            const bytes = scalarBytes(P + k);
            bytes[31] |= sign;
            if (!referenceOnCurve(bytes)) continue;
            seen++;
            const changed = signature.slice();
            changed.set(bytes);
            assert.equal(keys.verifyArtemisSignature(pair.publicKey, changed, message), false);
            assert.equal(keys.createArtemisVerifier(pair.publicKey).verify(changed, message), false);
        }
    }
    assert.ok(seen >= 8);
    // An R that is no point at all.
    const changed = signature.slice();
    for (let i = 2; referenceOnCurve(changed.subarray(0, 32)); i++) changed.set(Uint8Array.of(i, ...new Uint8Array(31)));
    assert.equal(keys.verifyArtemisSignature(pair.publicKey, changed, message), false);
    assert.equal(keys.verifyArtemisSignature(pair.publicKey, signature, message), true);
});

test("a point step written out in full gives the point the called step gives", () => {
    const core = internals(), source = random(606);
    assert.equal(core.pdouble, core.pdoubleCalled);
    assert.equal(core.padd, core.paddCalled);
    assert.equal(internals(undefined, true).pdouble.name, "pdoubleWritten");
    assert.equal(internals(undefined, true).padd.name, "paddWritten");
    const encoded = limbs => { const out = new Uint8Array(32); core.fpack(out, 0, limbs); return toHex(out); };
    const same = (a, b, skipT, what) => {
        for (const name of skipT ? ["X", "Y", "Z"] : ["X", "Y", "Z", "T"]) {
            assert.equal(encoded(a[name]), encoded(b[name]), what + " " + name);
            for (let k = 0; k < 13; k++) assert.ok(Number.isInteger(a[name][k]) && Math.abs(a[name][k]) <= 0.82 * 2 ** LIMB_WIDTH[k], what + " " + name + " limb " + k);
        }
    };
    const copy = p => { const q = core.point(); for (const name of ["X", "Y", "Z", "T"]) q[name].set(p[name]); return q; };
    // A point with every limb moved off its carried value, so that the steps see what sums and differences leave.
    const loosen = p => { const z = core.fe(); for (let k = 0; k < 13; k++) z[k] = source.int(2 ** LIMB_WIDTH[k]) - 2 ** (LIMB_WIDTH[k] - 1); z[0] |= 1; for (const name of ["X", "Y", "Z", "T"]) core.fmul(p[name], p[name], z); };
    const scalar = new Uint8Array(32), other = core.point();
    for (let round = 0; round < 160; round++) {
        scalar.set(source.bytes(32)); scalar[31] &= 15;
        const p = core.point();
        core.scalarBase(p, scalar);
        if (round % 2) loosen(p);
        scalar.set(source.bytes(32)); scalar[31] &= 15;
        core.scalarBase(other, scalar);
        if (round % 4 > 1) loosen(other);
        const plus = core.fe(), minus = core.fe(), t2d = core.fe(), d2 = core.fe(), z = round % 3 === 0 ? undefined : other.Z;
        for (let k = 0; k < 13; k++) { plus[k] = other.Y[k] + other.X[k]; minus[k] = other.Y[k] - other.X[k]; }
        core.funpack(d2, hex("59f1b226949bd6eb56b183829a14e00030d1f3eef2808e19e7fcdf56dcd90624"), 0);
        core.fmul(t2d, other.T, d2);
        if (z === undefined) {
            // An entry over one: the affine point itself.
            const inverse = core.fe(), x = core.fe(), y = core.fe();
            core.finv(inverse, other.Z); core.fmul(x, other.X, inverse); core.fmul(y, other.Y, inverse);
            for (let k = 0; k < 13; k++) { plus[k] = y[k] + x[k]; minus[k] = y[k] - x[k]; }
            core.fmul(t2d, x, y); core.fmul(t2d, t2d, d2);
        }
        for (const skipT of [false, true]) {
            const a = copy(p), b = copy(p);
            core.pdoubleCalled(a, a, skipT); core.pdoubleWritten(b, b, skipT);
            same(b, a, skipT, "doubling in place");
            const c = core.point(), d = core.point();
            core.pdoubleCalled(c, p, skipT); core.pdoubleWritten(d, p, skipT);
            same(d, c, skipT, "doubling");
            if (skipT) assert.equal(d.T.every(value => value === 0), true);
        }
        for (const subtract of [false, true]) {
            const a = copy(p), b = copy(p);
            core.paddCalled(a, a, plus, minus, t2d, z, subtract); core.paddWritten(b, b, plus, minus, t2d, z, subtract);
            same(b, a, false, "sum in place");
            const c = core.point(), d = core.point();
            core.paddCalled(c, p, plus, minus, t2d, z, subtract); core.paddWritten(d, p, plus, minus, t2d, z, subtract);
            same(d, c, false, "sum");
        }
        // A sum and a difference are different points unless what is added has order two.
        const up = core.point(), down = core.point();
        core.paddWritten(up, p, plus, minus, t2d, z, false); core.paddWritten(down, p, plus, minus, t2d, z, true);
        const affine = q => { const out = new Uint8Array(32); core.pcompress(out, 0, q, true); return toHex(out); };
        assert.notEqual(affine(up), affine(down));
        core.paddWritten(up, up, plus, minus, t2d, z, true);
        assert.equal(affine(up), affine(p));
    }
});

test("keys, signatures and checks are the same with the point steps written out", () => {
    const written = internals(undefined, true), source = random(707);
    for (const vector of [
        ["9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "", "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"],
        ["c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7", "af82", "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a"],
    ]) {
        const pair = written.createArtemisKeyPair(hex(vector[0]));
        assert.equal(toHex(pair.sign(hex(vector[1]))), vector[2]);
        assert.equal(written.verifyArtemisSignature(pair.publicKey, hex(vector[2]), hex(vector[1])), true);
    }
    for (let round = 0; round < 60; round++) {
        const seed = source.bytes(32), message = source.bytes(source.int(300));
        const pair = written.createArtemisKeyPair(seed), reference = keys.createArtemisKeyPair(seed);
        assert.equal(pair.address, reference.address);
        const signature = pair.sign(message);
        assert.deepEqual(signature, reference.sign(message));
        assert.equal(written.verifyArtemisSignature(pair.publicKey, signature, message), true);
        const verifier = written.createArtemisVerifier(pair.publicKey);
        for (let again = 0; again < 7; again++) assert.equal(verifier.verify(signature, message), true);
        const bad = signature.slice();
        bad[source.int(64)] ^= 1 << source.int(8);
        assert.equal(written.verifyArtemisSignature(pair.publicKey, bad, message), keys.verifyArtemisSignature(pair.publicKey, bad, message));
        assert.equal(verifier.verify(bad, message), false);
    }
});

test("a table entry read by multiplying is the entry the table holds, for every row and digit", () => {
    const core = internals();
    const ints = core.baseMultiples(), blend = core.baseBlended();
    assert.equal(blend.length, 21 * 256);
    assert.equal(core.baseBlended(), blend);
    const encoded = limbs => { const out = new Uint8Array(32); core.fpack(out, 0, limbs); return toHex(out); };
    const held = core.fe(), negated = core.fe();
    const entry = (row, magnitude, field) => { for (let k = 0; k < 13; k++) held[k] = ints[(8 * row + magnitude - 1) * 39 + 13 * field + k]; return encoded(held); };
    const one = core.fe(); one[0] = 1;
    for (let row = 0; row < 32; row++) {
        for (let digit = -8; digit <= 8; digit++) {
            core.selectBase(blend, row, digit);
            for (const limbs of [core.sPlus, core.sMinus, core.sT2d])
                for (let k = 0; k < 13; k++) assert.ok(Number.isInteger(limbs[k]) && Math.abs(limbs[k]) <= 2 * 2 ** LIMB_WIDTH[k], "limb " + k);
            if (digit === 0) {
                assert.equal(encoded(core.sPlus), encoded(one));
                assert.equal(encoded(core.sMinus), encoded(one));
                assert.equal(encoded(core.sT2d), encoded(core.fe()));
                continue;
            }
            const magnitude = Math.abs(digit);
            assert.equal(encoded(core.sPlus), entry(row, magnitude, digit > 0 ? 0 : 1), "row " + row + " digit " + digit);
            assert.equal(encoded(core.sMinus), entry(row, magnitude, digit > 0 ? 1 : 0), "row " + row + " digit " + digit);
            for (let k = 0; k < 13; k++) negated[k] = (digit > 0 ? 1 : -1) * ints[(8 * row + magnitude - 1) * 39 + 26 + k];
            assert.equal(encoded(core.sT2d), encoded(negated), "row " + row + " digit " + digit);
        }
    }
    // Every row and digit in use: a scalar times the base point against plain bigint arithmetic on the curve.
    const add = (p, q) => {
        const a = mod((p[1] - p[0]) * (q[1] - q[0])), b = mod((p[1] + p[0]) * (q[1] + q[0])), c = mod(2n * D * p[3] % P * q[3]), d = mod(2n * p[2] * q[2]);
        const e = b - a, f = d - c, g = d + c, h = b + a;
        return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)];
    };
    const by = mod(4n * power(5n, P - 2n)), bx = 15112221349535400772501151409588531511454012693041857206046113283949847762202n;
    const source = random(808), out = new Uint8Array(32), p = core.point();
    for (let round = 0; round < 24; round++) {
        const scalar = round === 0 ? new Uint8Array(32) : round === 1 ? new Uint8Array(32).fill(0x88) : source.bytes(32);
        scalar[31] &= 15;
        core.scalarBase(p, scalar);
        core.pcompress(out, 0, p, true);
        let acc = [0n, 1n, 1n, 0n], base = [bx, by, 1n, mod(bx * by)];
        for (let k = little(scalar); k > 0n; k >>= 1n, base = add(base, base)) if (k & 1n) acc = add(acc, base);
        const inverse = power(acc[2], P - 2n), x = mod(acc[0] * inverse), y = mod(acc[1] * inverse);
        assert.equal(little(out), y | (x & 1n) << 255n, "scalar " + round);
    }
});


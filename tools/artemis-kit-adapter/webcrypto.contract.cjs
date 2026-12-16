"use strict";
// The SubtleCrypto calls Solana code makes, served without the host's
// cryptography. Everything here is checked against fixed answers: RFC 8032's
// keys and signatures, the encodings RFC 8410 and RFC 8037 give them, and the
// errors the Web Cryptography specification names. Nothing needs Node, so the
// file runs on Hermes as it is; webcrypto-host.contract.cjs compares the same
// calls with a host that has Ed25519 of its own.
const test = require("node:test");
const assert = require("node:assert/strict");
const keys = require("./keys-core.js");
const { createArtemisSubtleCrypto, installArtemisWebCrypto, isArtemisCryptoKey } = require("./webcrypto-core.js");

const fromHex = text => Uint8Array.from({ length: text.length / 2 }, (_, i) => parseInt(text.slice(2 * i, 2 * i + 2), 16));
const hex = bytes => Array.from(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes, byte => (byte < 16 ? "0" : "") + byte.toString(16)).join("");
// Deterministic bytes: nothing here is a key anyone holds.
function stream(seed) {
    let state = seed >>> 0;
    const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
    return { bytes: length => Uint8Array.from({ length }, next), int: below => ((next() << 8) | next()) % below };
}
const PKCS8 = "302e020100300506032b657004220420", SPKI = "302a300506032b6570032100";
const pkcs8 = seed => fromHex(PKCS8 + hex(seed));
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
// A reference encoder written the slow way: one bit at a time.
function base64Url(bytes) {
    let bits = "";
    for (const byte of bytes) bits += byte.toString(2).padStart(8, "0");
    let out = "";
    for (let i = 0; i < bits.length; i += 6) out += ALPHABET[parseInt(bits.slice(i, i + 6).padEnd(6, "0"), 2)];
    return out;
}
/** The name of the error a call is refused with, or "resolved" when it is not refused. */
async function refusal(call) {
    try { await call(); } catch (error) { return error instanceof TypeError ? "TypeError" : error.name; }
    return "resolved";
}
// Generated keys draw from a fixed stream, so the file needs no random source from the engine.
const entropy = stream(0xec0de);
const subtle = createArtemisSubtleCrypto({ random: bytes => bytes.set(entropy.bytes(bytes.length)) });

// RFC 8032 section 7.1: seed, public key, message, signature.
const RFC = [
    ["9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "",
        "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"],
    ["4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb", "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c", "72",
        "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"],
    ["c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7", "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025", "af82",
        "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a"]
];

test("RFC 8032 keys pass through every key format and give the RFC's signatures", async () => {
    for (const [seedHex, publicHex, messageHex, signatureHex] of RFC) {
        const seed = fromHex(seedHex), message = fromHex(messageHex), x = base64Url(fromHex(publicHex)), d = base64Url(seed);
        const privateKeys = [
            await subtle.importKey("pkcs8", pkcs8(seed), "Ed25519", true, ["sign"]),
            await subtle.importKey("pkcs8", pkcs8(seed).buffer, { name: "ed25519" }, true, ["sign"]),
            await subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x, d }, "ED25519", true, ["sign"]),
            await subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x, d, alg: "EdDSA", use: "sig", key_ops: ["sign", "verify"], ext: true }, "Ed25519", true, ["sign"])
        ];
        for (const key of privateKeys) {
            assert.equal(hex(await subtle.sign("Ed25519", key, message)), signatureHex);
            assert.equal(hex(await subtle.exportKey("pkcs8", key)), PKCS8 + seedHex);
            assert.deepEqual(await subtle.exportKey("jwk", key), { key_ops: ["sign"], ext: true, alg: "Ed25519", kty: "OKP", crv: "Ed25519", x, d });
        }
        const publicKeys = [
            await subtle.importKey("raw", fromHex(publicHex), "Ed25519", true, ["verify"]),
            await subtle.importKey("spki", fromHex(SPKI + publicHex), "Ed25519", true, ["verify"]),
            await subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x }, "Ed25519", true, ["verify"]),
            await subtle.importKey("jwk", await subtle.exportKey("jwk", await subtle.importKey("raw", fromHex(publicHex), "Ed25519", true, ["verify"])), "Ed25519", true, ["verify"])
        ];
        for (const key of publicKeys) {
            assert.equal(hex(await subtle.exportKey("raw", key)), publicHex);
            assert.equal(hex(await subtle.exportKey("spki", key)), SPKI + publicHex);
            assert.deepEqual(await subtle.exportKey("jwk", key), { key_ops: ["verify"], ext: true, alg: "Ed25519", kty: "OKP", crv: "Ed25519", x });
            // Several checks under one key object: the first is a plain check and the later ones use its table.
            for (let round = 0; round < 8; round++) {
                assert.equal(await subtle.verify("Ed25519", key, fromHex(signatureHex), message), true);
                assert.equal(await subtle.verify({ name: "Ed25519" }, key, fromHex(signatureHex).buffer, Uint8Array.of(...message, 1)), false);
            }
        }
    }
});

test("a key object shows what a CryptoKey shows and holds nothing a caller can reach", async () => {
    const seed = fromHex(RFC[0][0]);
    const priv = await subtle.importKey("pkcs8", pkcs8(seed), "Ed25519", false, ["sign"]);
    const pub = await subtle.importKey("raw", fromHex(RFC[0][1]), "Ed25519", true, ["verify"]);
    for (const [key, type, extractable, usages] of [[priv, "private", false, ["sign"]], [pub, "public", true, ["verify"]]]) {
        assert.equal(key.type, type);
        assert.equal(key.extractable, extractable);
        assert.deepEqual(key.usages, usages);
        assert.deepEqual(key.algorithm, { name: "Ed25519" });
        assert.equal(Object.prototype.toString.call(key), "[object CryptoKey]");
        assert.equal(isArtemisCryptoKey(key), true);
        // No own property, nothing to enumerate, nothing to add.
        assert.deepEqual(Reflect.ownKeys(key), []);
        assert.equal(JSON.stringify(key), "{}");
        assert.equal(Object.isFrozen(key), true);
        // What a caller does to the arrays it was given changes nothing.
        key.usages.push("verify", "sign");
        key.algorithm.name = "HMAC";
        assert.deepEqual(key.usages, usages);
        assert.deepEqual(key.algorithm, { name: "Ed25519" });
        assert.throws(() => new key.constructor(), TypeError);
        assert.throws(() => new key.constructor(new WeakMap()), TypeError);
    }
    // The getters do not answer for an object that is not a key.
    const lookAlike = Object.create(Object.getPrototypeOf(pub));
    for (const property of ["type", "extractable", "algorithm", "usages"]) assert.throws(() => lookAlike[property], TypeError);
    assert.equal(isArtemisCryptoKey(lookAlike), false);
    assert.equal(isArtemisCryptoKey({ type: "public", extractable: true, usages: ["verify"], algorithm: { name: "Ed25519" } }), false);
    for (const value of [null, undefined, 7, "key", {}]) assert.equal(isArtemisCryptoKey(value), false);
    // An object with a key's properties is not a key to any method.
    const forged = { type: "private", extractable: true, usages: ["sign"], algorithm: { name: "Ed25519" } };
    assert.equal(await refusal(() => subtle.sign("Ed25519", forged, new Uint8Array(1))), "TypeError");
    assert.equal(await refusal(() => subtle.verify("Ed25519", forged, new Uint8Array(64), new Uint8Array(1))), "TypeError");
    assert.equal(await refusal(() => subtle.exportKey("jwk", forged)), "TypeError");
});

test("a key is the bytes it was made from, whatever the caller does to them afterwards", async () => {
    const [seedHex, publicHex, messageHex, signatureHex] = RFC[2];
    const message = fromHex(messageHex), signature = fromHex(signatureHex);
    // The array a public key was imported from is cleared.
    const given = fromHex(publicHex);
    const pub = await subtle.importKey("raw", given, "Ed25519", true, ["verify"]);
    given.fill(0);
    assert.equal(await subtle.verify("Ed25519", pub, signature, message), true);
    // Every exported form is a copy: clearing it leaves the key as it was.
    for (const format of ["raw", "spki"]) new Uint8Array(await subtle.exportKey(format, pub)).fill(0);
    const exported = await subtle.exportKey("jwk", pub);
    exported.x = "";
    exported.key_ops.push("sign");
    assert.equal(hex(await subtle.exportKey("raw", pub)), publicHex);
    assert.deepEqual((await subtle.exportKey("jwk", pub)).key_ops, ["verify"]);
    for (let round = 0; round < 3; round++) assert.equal(await subtle.verify("Ed25519", pub, signature, message), true);
    // The same for a private key.
    const bytes = pkcs8(fromHex(seedHex));
    const priv = await subtle.importKey("pkcs8", bytes, "Ed25519", true, ["sign"]);
    bytes.fill(0);
    new Uint8Array(await subtle.exportKey("pkcs8", priv)).fill(0);
    (await subtle.exportKey("jwk", priv)).d = "";
    assert.equal(hex(await subtle.sign("Ed25519", priv, message)), signatureHex);
    assert.equal(hex(await subtle.exportKey("pkcs8", priv)), PKCS8 + seedHex);
    // A signature and a digest are new buffers of exactly their own length.
    const first = await subtle.sign("Ed25519", priv, message);
    assert.equal(first.byteLength, 64);
    new Uint8Array(first).fill(0);
    assert.equal(hex(await subtle.sign("Ed25519", priv, message)), signatureHex);
    assert.equal((await subtle.digest("SHA-256", message)).byteLength, 32);
    assert.equal((await subtle.digest("SHA-512", message)).byteLength, 64);
});

test("a key that is not extractable gives up nothing, in any format", async () => {
    const seed = fromHex(RFC[1][0]), x = base64Url(fromHex(RFC[1][1])), d = base64Url(seed);
    const locked = [
        await subtle.importKey("pkcs8", pkcs8(seed), "Ed25519", false, ["sign"]),
        await subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x, d }, "Ed25519", false, ["sign"]),
        await subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x, d, ext: true }, "Ed25519", false, ["sign"]),
        await subtle.importKey("raw", fromHex(RFC[1][1]), "Ed25519", false, ["verify"]),
        (await subtle.generateKey("Ed25519", false, ["sign", "verify"])).privateKey
    ];
    for (const key of locked) {
        assert.equal(key.extractable, false);
        for (const format of ["raw", "spki", "pkcs8", "jwk"]) assert.equal(await refusal(() => subtle.exportKey(format, key)), "InvalidAccessError", format);
    }
    // It still signs: the RFC's signature for the RFC's message.
    assert.equal(hex(await subtle.sign("Ed25519", locked[0], fromHex(RFC[1][2]))), RFC[1][3]);
    // A generated pair's public key can always be exported, as SubtleCrypto has it.
    const pair = await subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    assert.equal(pair.publicKey.extractable, true);
    assert.equal((await subtle.exportKey("raw", pair.publicKey)).byteLength, 32);
    // Each form belongs to one kind of key.
    const priv = await subtle.importKey("pkcs8", pkcs8(seed), "Ed25519", true, ["sign"]);
    const pub = await subtle.importKey("raw", fromHex(RFC[1][1]), "Ed25519", true, ["verify"]);
    assert.equal(await refusal(() => subtle.exportKey("raw", priv)), "InvalidAccessError");
    assert.equal(await refusal(() => subtle.exportKey("spki", priv)), "InvalidAccessError");
    assert.equal(await refusal(() => subtle.exportKey("pkcs8", pub)), "InvalidAccessError");
    assert.equal(await refusal(() => subtle.exportKey("hex", pub)), "TypeError");
});

test("usages, formats and key data are refused the way the specification names", async () => {
    const seed = fromHex(RFC[0][0]), publicKey = fromHex(RFC[0][1]), x = base64Url(publicKey), d = base64Url(seed);
    const spki = fromHex(SPKI + RFC[0][1]), okp = { kty: "OKP", crv: "Ed25519", x };
    const flip = (bytes, at) => { const out = bytes.slice(); out[at] ^= 1; return out; };
    const cases = [
        // generateKey: only sign and verify, and the private key must be left with something to do.
        ["resolved", () => subtle.generateKey("Ed25519", true, ["sign"])],
        ["resolved", () => subtle.generateKey("Ed25519", true, ["verify", "sign", "sign"])],
        ["SyntaxError", () => subtle.generateKey("Ed25519", true, [])],
        ["SyntaxError", () => subtle.generateKey("Ed25519", true, ["verify"])],
        ["SyntaxError", () => subtle.generateKey("Ed25519", true, ["sign", "encrypt"])],
        ["SyntaxError", () => subtle.generateKey("Ed25519", true, ["deriveBits"])],
        ["TypeError", () => subtle.generateKey("Ed25519", true, ["bogus"])],
        ["TypeError", () => subtle.generateKey("Ed25519", true, "sign")],
        ["TypeError", () => subtle.generateKey("Ed25519", true)],
        ["TypeError", () => subtle.generateKey({}, true, ["sign"])],
        ["NotSupportedError", () => subtle.generateKey("Ed448", true, ["sign"])],
        ["NotSupportedError", () => subtle.generateKey("Xd25519", true, ["sign"])],
        ["NotSupportedError", () => subtle.generateKey("Ed2551Y", true, ["sign"])],
        ["NotSupportedError", () => subtle.generateKey("Ed25519 ", true, ["sign"])],
        ["NotSupportedError", () => subtle.generateKey(undefined, true, ["sign"])],
        ["NotSupportedError", () => subtle.generateKey({ name: 7 }, true, ["sign"])],
        // Public keys verify and nothing else; one with no usage at all is allowed.
        ["resolved", () => subtle.importKey("raw", publicKey, "Ed25519", true, [])],
        ["resolved", () => subtle.importKey("raw", new Uint8Array(32).fill(2), "Ed25519", true, ["verify"])],
        ["SyntaxError", () => subtle.importKey("raw", publicKey, "Ed25519", true, ["sign"])],
        ["SyntaxError", () => subtle.importKey("spki", spki, "Ed25519", true, ["verify", "wrapKey"])],
        ["SyntaxError", () => subtle.importKey("jwk", okp, "Ed25519", true, ["sign"])],
        ["TypeError", () => subtle.importKey("raw", publicKey, "Ed25519", true, ["bogus"])],
        ["TypeError", () => subtle.importKey("raw", publicKey, "Ed25519", true, null)],
        ["TypeError", () => subtle.importKey("raw", "abc", "Ed25519", true, ["verify"])],
        ["TypeError", () => subtle.importKey("raw", okp, "Ed25519", true, ["verify"])],
        ["TypeError", () => subtle.importKey("hex", publicKey, "Ed25519", true, ["verify"])],
        ["TypeError", () => subtle.importKey("RAW", publicKey, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("raw", publicKey.subarray(1), "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("raw", new Uint8Array(33), "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("raw", new Uint8Array(0), "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("spki", spki.subarray(0, 43), "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("spki", Uint8Array.of(...spki, 0), "Ed25519", true, ["verify"])],
        ...Array.from({ length: 12 }, (_, at) => ["DataError", () => subtle.importKey("spki", flip(spki, at), "Ed25519", true, ["verify"])]),
        // Private keys sign and nothing else, and one with no usage is refused after its bytes are judged.
        ["SyntaxError", () => subtle.importKey("pkcs8", pkcs8(seed), "Ed25519", true, ["verify"])],
        ["SyntaxError", () => subtle.importKey("pkcs8", pkcs8(seed), "Ed25519", true, [])],
        ["SyntaxError", () => subtle.importKey("jwk", { ...okp, d }, "Ed25519", true, ["verify"])],
        ["SyntaxError", () => subtle.importKey("jwk", { ...okp, d }, "Ed25519", true, [])],
        ["DataError", () => subtle.importKey("pkcs8", pkcs8(seed).subarray(0, 47), "Ed25519", true, ["sign"])],
        ["DataError", () => subtle.importKey("pkcs8", Uint8Array.of(...pkcs8(seed), 0), "Ed25519", true, ["sign"])],
        ["DataError", () => subtle.importKey("pkcs8", new Uint8Array(48), "Ed25519", true, [])],
        ...Array.from({ length: 16 }, (_, at) => ["DataError", () => subtle.importKey("pkcs8", flip(pkcs8(seed), at), "Ed25519", true, ["sign"])]),
        // A JSON Web Key: usages first, then its fields, then its bytes.
        ["resolved", () => subtle.importKey("jwk", { ...okp, alg: "Ed25519", use: "sig", key_ops: ["verify"], ext: false }, "Ed25519", false, ["verify"])],
        ["resolved", () => subtle.importKey("jwk", { ...okp, ext: true }, "Ed25519", false, ["verify"])],
        ["resolved", () => subtle.importKey("jwk", { ...okp, use: "enc" }, "Ed25519", true, [])],
        ["TypeError", () => subtle.importKey("jwk", publicKey, "Ed25519", true, ["verify"])],
        ["TypeError", () => subtle.importKey("jwk", publicKey.buffer, "Ed25519", true, ["verify"])],
        ["TypeError", () => subtle.importKey("jwk", { ...okp, key_ops: "verify" }, "Ed25519", true, ["sign"])],
        ["DataError", () => subtle.importKey("jwk", null, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { crv: "Ed25519", x }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, kty: "EC" }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { kty: "OKP", x }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, crv: "X25519" }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, crv: "ed25519" }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, alg: "ES256" }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, alg: "eddsa" }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, use: "enc" }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, key_ops: [] }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, key_ops: ["sign"] }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, key_ops: ["verify", "verify"] }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, ext: false }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519" }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, x: 7 }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, x: x.slice(0, 42) }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, x: x + "A" }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, x: x + "=" }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, x: x.slice(0, 42) + "+" }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, x: x.slice(0, 42) + "\u00e9" }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, x: "\u0080" + x.slice(1) }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, x: x.slice(0, 20) + "\u0080" + x.slice(21) }, "Ed25519", true, ["verify"])],
        // The last character of 43 carries four bits; the other two must be clear.
        ["DataError", () => subtle.importKey("jwk", { ...okp, x: x.slice(0, 42) + ALPHABET[ALPHABET.indexOf(x[42]) | 1] }, "Ed25519", true, ["verify"])],
        ["DataError", () => subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", d }, "Ed25519", true, ["sign"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, d, x: base64Url(fromHex(RFC[1][1])) }, "Ed25519", true, ["sign"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, d, x: base64Url(fromHex(RFC[1][1])) }, "Ed25519", true, [])],
        // A public half that is wrong in one bit, at either end.
        ["DataError", () => subtle.importKey("jwk", { ...okp, d, x: base64Url(flip(publicKey, 0)) }, "Ed25519", true, ["sign"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, d, x: base64Url(flip(publicKey, 31)) }, "Ed25519", true, ["sign"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, d: d.slice(0, 40) }, "Ed25519", true, ["sign"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, d: "" }, "Ed25519", true, ["sign"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, d: null }, "Ed25519", true, ["sign"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, d, ext: false }, "Ed25519", true, ["sign"])],
        ["DataError", () => subtle.importKey("jwk", { ...okp, d, key_ops: ["verify"] }, "Ed25519", true, ["sign"])],
        ["NotSupportedError", () => subtle.importKey("raw", publicKey, "X25519", true, [])],
        ["NotSupportedError", () => subtle.importKey("raw", publicKey, null, true, ["verify"])]
    ];
    for (const [expected, call] of cases) assert.equal(await refusal(call), expected, call.toString());
});

test("signing and verifying need the right kind of key, the right usage and the right algorithm", async () => {
    const [seedHex, publicHex, messageHex, signatureHex] = RFC[1];
    const message = fromHex(messageHex), signature = fromHex(signatureHex);
    const priv = await subtle.importKey("pkcs8", pkcs8(fromHex(seedHex)), "Ed25519", true, ["sign"]);
    const pub = await subtle.importKey("raw", fromHex(publicHex), "Ed25519", true, ["verify"]);
    const idle = await subtle.importKey("raw", fromHex(publicHex), "Ed25519", true, []);
    const cases = [
        ["InvalidAccessError", () => subtle.sign("Ed25519", pub, message)],
        ["InvalidAccessError", () => subtle.sign("Ed25519", idle, message)],
        ["InvalidAccessError", () => subtle.verify("Ed25519", priv, signature, message)],
        ["InvalidAccessError", () => subtle.verify("Ed25519", idle, signature, message)],
        // A key of this module under another algorithm's name.
        ["InvalidAccessError", () => subtle.sign("HMAC", priv, message)],
        ["InvalidAccessError", () => subtle.verify({ name: "ecdsa", hash: "SHA-256" }, pub, signature, message)],
        ["NotSupportedError", () => subtle.sign("nothing", priv, message)],
        ["NotSupportedError", () => subtle.verify(undefined, pub, signature, message)],
        ["TypeError", () => subtle.sign({}, priv, message)],
        ["TypeError", () => subtle.sign("Ed25519", null, message)],
        ["TypeError", () => subtle.verify("Ed25519", "key", signature, message)],
        ["TypeError", () => subtle.exportKey("raw", undefined)],
        // Data that is not bytes is refused, never read as an empty message.
        ...["abc", null, undefined, 7, [1, 2], {}].flatMap(data => [
            ["TypeError", () => subtle.sign("Ed25519", priv, data)],
            ["TypeError", () => subtle.verify("Ed25519", pub, signature, data)],
            ["TypeError", () => subtle.verify("Ed25519", pub, data, message)],
            ["TypeError", () => subtle.digest("SHA-256", data)]
        ])
    ];
    for (const [expected, call] of cases) assert.equal(await refusal(call), expected, call.toString());
    // A signature of the wrong length is not an error: it does not verify.
    for (const length of [0, 63, 65, 128]) assert.equal(await subtle.verify("Ed25519", pub, new Uint8Array(length), message), false);
    // Under a key that is not a point, or is of small order, nothing verifies.
    for (const bytes of [new Uint8Array(32).fill(2), new Uint8Array(32), Uint8Array.of(1, ...new Uint8Array(31))]) {
        const key = await subtle.importKey("raw", bytes, "Ed25519", true, ["verify"]);
        for (let round = 0; round < 3; round++) assert.equal(await subtle.verify("Ed25519", key, signature, message), false);
    }
});

test("data is the bytes a buffer source covers and no others", async () => {
    const seed = fromHex(RFC[2][0]);
    const priv = await subtle.importKey("pkcs8", pkcs8(seed), "Ed25519", true, ["sign"]);
    const pub = await subtle.importKey("raw", fromHex(RFC[2][1]), "Ed25519", true, ["verify"]);
    const pair = keys.createArtemisKeyPair(seed);
    const source = stream(0xb0ffe2);
    // A window of 24 bytes inside a larger buffer, seen through every kind of view.
    const backing = source.bytes(64).buffer, window = new Uint8Array(backing, 16, 24);
    const expected = hex(pair.sign(window.slice()));
    const views = [window, new DataView(backing, 16, 24), new Uint16Array(backing, 16, 12), new Uint32Array(backing, 16, 6), new Float64Array(backing, 16, 3),
        new Int8Array(backing, 16, 24), new Uint8ClampedArray(backing, 16, 24), backing.slice(16, 40)];
    for (const view of views) {
        assert.equal(hex(await subtle.sign("Ed25519", priv, view)), expected);
        assert.equal(await subtle.verify("Ed25519", pub, fromHex(expected), view), true);
        assert.equal(hex(await subtle.digest("SHA-256", view)), hex(keys.artemisSha256(window.slice())));
        assert.equal(hex(await subtle.digest("SHA-512", view)), hex(keys.artemisSha512(window.slice())));
    }
    // The whole buffer is a different message.
    assert.notEqual(hex(await subtle.sign("Ed25519", priv, backing)), expected);
    // Keys and signatures arrive through views too.
    const wide = new Uint8Array(96);
    wide.set(fromHex(RFC[2][1]), 8);
    const fromView = await subtle.importKey("raw", new DataView(wide.buffer, 8, 32), "Ed25519", true, ["verify"]);
    assert.equal(hex(await subtle.exportKey("raw", fromView)), RFC[2][1]);
    wide.set(fromHex(expected), 32);
    assert.equal(await subtle.verify("Ed25519", fromView, new DataView(wide.buffer, 32, 64), window), true);
    // An empty message is a message.
    assert.equal(hex(await subtle.sign("Ed25519", priv, new ArrayBuffer(0))), hex(pair.sign(new Uint8Array(0))));
    // Shared memory is not data, whole or through a view: another thread could change it while it is read.
    if (typeof SharedArrayBuffer === "function") {
        const shared = new SharedArrayBuffer(32);
        for (const data of [shared, new Uint8Array(shared), new DataView(shared, 4, 8)]) {
            assert.equal(await refusal(() => subtle.digest("SHA-256", data)), "TypeError");
            assert.equal(await refusal(() => subtle.sign("Ed25519", priv, data)), "TypeError");
            assert.equal(await refusal(() => subtle.verify("Ed25519", pub, fromHex(expected), data)), "TypeError");
            assert.equal(await refusal(() => subtle.importKey("raw", data, "Ed25519", true, ["verify"])), "TypeError");
        }
    }
});

test("a refusal is a DOMException where the engine has one and a named Error where it has not", async () => {
    const attempt = () => subtle.importKey("raw", new Uint8Array(3), "Ed25519", true, ["verify"]).then(() => null, error => error);
    const error = await attempt();
    assert.equal(error.name, "DataError");
    assert.equal(error instanceof Error, true);
    assert.equal(/32 bytes/.test(error.message), true);
    if (typeof DOMException === "function") {
        assert.equal(error instanceof DOMException, true);
        // The same call on an engine without DOMException, as Hermes is.
        const had = Object.getOwnPropertyDescriptor(globalThis, "DOMException");
        delete globalThis.DOMException;
        try {
            const plain = await attempt();
            assert.deepEqual([plain.constructor, plain.name, plain.message], [Error, "DataError", error.message]);
        } finally { Object.defineProperty(globalThis, "DOMException", had); }
    } else assert.equal(error.constructor, Error);
});

test("verification is the validator's rule through a key used once and a key used many times", async () => {
    const source = stream(0x7e57);
    const L = fromHex("edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010");
    let accepted = 0, refused = 0;
    for (let round = 0; round < 12; round++) {
        const pair = keys.createArtemisKeyPair(source.bytes(32));
        const key = await subtle.importKey("raw", pair.publicKey, "Ed25519", true, ["verify"]);
        // Eight checks walk a key object from a plain check through both sizes of its table.
        for (let check = 0; check < 8; check++) {
            const message = source.bytes(source.int(200)), signature = pair.sign(message);
            const candidates = [[signature, message]];
            const changed = signature.slice();
            changed[source.int(64)] ^= 1 << source.int(8);
            candidates.push([changed, message]);
            if (message.length > 0) candidates.push([signature, message.subarray(1)]);
            // S + L is the same scalar to a lenient verifier and is refused here.
            const lifted = signature.slice();
            let carry = 0;
            for (let i = 0; i < 32; i++) { const sum = lifted[32 + i] + L[i] + carry; lifted[32 + i] = sum & 255; carry = sum >> 8; }
            if (carry === 0) candidates.push([lifted, message]);
            for (const [bytes, text] of candidates) {
                const answer = await subtle.verify("Ed25519", key, bytes, text);
                assert.equal(answer, keys.verifyArtemisSignature(pair.publicKey, bytes, text));
                if (answer) accepted++; else refused++;
            }
        }
    }
    assert.equal(accepted, 96);
    assert.ok(refused >= 192);
});

test("a key made again from its bytes for every check is the same key, however many others come between", async () => {
    const source = stream(0xadd7e55);
    // More keys than are remembered at once, two encodings that are no key at all, and one of small order.
    const signers = Array.from({ length: 40 }, () => keys.createArtemisKeyPair(source.bytes(32)));
    const others = [fromHex("0200000000000000000000000000000000000000000000000000000000000000"),
        fromHex("edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"),
        fromHex("0100000000000000000000000000000000000000000000000000000000000000")];
    const heldKey = await subtle.importKey("raw", signers[7].publicKey, "Ed25519", false, ["verify"]);
    let accepted = 0, refused = 0;
    for (let pass = 0; pass < 5; pass++) {
        // Later passes come back to the first few keys between visits to the rest, so some stay remembered and some do not.
        const order = Array.from({ length: 40 }, (_, at) => pass < 2 ? at : at % 3 === 0 ? at % 9 : at);
        for (const at of order) {
            const pair = signers[at], message = source.bytes(1 + source.int(120)), signature = pair.sign(message);
            const changed = signature.slice();
            changed[source.int(64)] ^= 1 << source.int(8);
            const stranger = signers[(at + 1) % 40].publicKey;
            for (const [publicKey, bytes, text] of [[pair.publicKey, signature, message], [pair.publicKey, changed, message], [pair.publicKey, signature, message.subarray(1)],
                [stranger, signature, message], [others[at % 3], signature, message]]) {
                // A new key object each time, as code that starts from an address makes.
                const key = await subtle.importKey("raw", publicKey, "Ed25519", true, ["verify"]);
                const answer = await subtle.verify("Ed25519", key, bytes, text);
                assert.equal(answer, keys.verifyArtemisSignature(publicKey, bytes, text));
                // The same object asked again gives the same answer.
                assert.equal(await subtle.verify("Ed25519", key, bytes, text), answer);
                if (answer) accepted++; else refused++;
            }
            const mine = signers[7].sign(message);
            assert.equal(await subtle.verify("Ed25519", heldKey, mine, message), true);
            assert.equal(await subtle.verify("Ed25519", heldKey, signature, message), at === 7);
        }
    }
    assert.equal(accepted, 200);
    assert.equal(refused, 800);
    // What is remembered is the key's bytes at the time, not the caller's array.
    const given = signers[0].publicKey.slice();
    const key = await subtle.importKey("raw", given, "Ed25519", true, ["verify"]);
    const message = Uint8Array.of(1, 2, 3), signature = signers[0].sign(message);
    assert.equal(await subtle.verify("Ed25519", key, signature, message), true);
    given.set(signers[1].publicKey);
    assert.equal(await subtle.verify("Ed25519", key, signature, message), true);
    assert.equal(await subtle.verify("Ed25519", await subtle.importKey("raw", given, "Ed25519", true, ["verify"]), signature, message), false);
});

test("digest is SHA-256 and SHA-512 under any spelling of their names", async () => {
    const abc = Uint8Array.of(0x61, 0x62, 0x63);
    const sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    const sha512 = "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f";
    for (const name of ["SHA-256", "sha-256", "Sha-256", { name: "SHA-256" }, { name: "sha-256", length: 256 }]) assert.equal(hex(await subtle.digest(name, abc)), sha256);
    for (const name of ["SHA-512", "sha-512", { name: "SHA-512" }]) assert.equal(hex(await subtle.digest(name, abc.buffer)), sha512);
    assert.equal(hex(await subtle.digest("SHA-256", new Uint8Array(0))), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    for (const name of ["SHA-1", "SHA-384", "SHA256", "SHA-256 ", "XHA-256", "tHA-512", "Ed25519", null, undefined, 7]) assert.equal(await refusal(() => subtle.digest(name, abc)), "NotSupportedError", String(name));
    assert.equal(await refusal(() => subtle.digest({}, abc)), "TypeError");
});

test("a generated key comes from the random source given, and from nowhere else", async () => {
    const seed = fromHex(RFC[0][0]);
    let asked = 0;
    const seeded = createArtemisSubtleCrypto({ random: bytes => { asked++; bytes.set(seed); } });
    const pair = await seeded.generateKey("Ed25519", true, ["sign", "verify"]);
    assert.equal(asked, 1);
    assert.equal(hex(await seeded.exportKey("raw", pair.publicKey)), RFC[0][1]);
    assert.equal(hex(await seeded.exportKey("pkcs8", pair.privateKey)), PKCS8 + RFC[0][0]);
    assert.deepEqual([pair.privateKey.type, pair.privateKey.extractable, pair.privateKey.usages, pair.publicKey.type, pair.publicKey.extractable, pair.publicKey.usages],
        ["private", true, ["sign"], "public", true, ["verify"]]);
    assert.equal(Object.isFrozen(pair), true);
    // Extractable is a boolean by conversion, and a pair made only to sign has a public key with nothing to do.
    const signing = await seeded.generateKey({ name: "ed25519" }, 0, ["sign"]);
    assert.deepEqual([signing.privateKey.extractable, signing.publicKey.extractable, signing.publicKey.usages], [false, true, []]);
    assert.equal((await seeded.generateKey("Ed25519", "yes", ["sign"])).privateKey.extractable, true);
    // A source that fills nothing is refused, not used.
    const empty = createArtemisSubtleCrypto({ random: () => {} });
    assert.equal(await refusal(() => empty.generateKey("Ed25519", true, ["sign"])), "Error");
    assert.throws(() => createArtemisSubtleCrypto({ random: 7 }), TypeError);
    assert.throws(() => createArtemisSubtleCrypto(null), TypeError);
    assert.throws(() => createArtemisSubtleCrypto({ fallback: 7 }), TypeError);
    assert.throws(() => createArtemisSubtleCrypto({ fallback: null }), TypeError);
});

test("calls for anything else go to the fallback, with their arguments, or are refused", async () => {
    const calls = [];
    const fallback = {};
    for (const method of ["generateKey", "importKey", "exportKey", "sign", "verify", "digest"]) {
        fallback[method] = function (...args) { calls.push([method, this === fallback, args]); return Promise.resolve(method + " elsewhere"); };
    }
    const routed = createArtemisSubtleCrypto({ fallback });
    const foreign = { type: "secret" }, data = new Uint8Array(3);
    assert.equal(await routed.generateKey({ name: "HMAC", hash: "SHA-256" }, true, ["sign"]), "generateKey elsewhere");
    assert.equal(await routed.importKey("raw", data, "HMAC", false, ["sign"]), "importKey elsewhere");
    assert.equal(await routed.exportKey("raw", foreign), "exportKey elsewhere");
    assert.equal(await routed.sign("HMAC", foreign, data), "sign elsewhere");
    assert.equal(await routed.verify("Ed25519", foreign, data, data), "verify elsewhere");
    assert.equal(await routed.digest("SHA-1", data), "digest elsewhere");
    assert.deepEqual(calls.map(([method, bound, args]) => [method, bound, args.length]), [["generateKey", true, 3], ["importKey", true, 5], ["exportKey", true, 2], ["sign", true, 3], ["verify", true, 4], ["digest", true, 2]]);
    assert.equal(calls[3][2][1], foreign);
    // Ed25519 and the two digests stay here.
    calls.length = 0;
    const key = await routed.importKey("raw", fromHex(RFC[0][1]), "Ed25519", true, ["verify"]);
    assert.equal(await routed.verify("Ed25519", key, fromHex(RFC[0][3]), new Uint8Array(0)), true);
    assert.equal((await routed.digest("SHA-512", data)).byteLength, 64);
    assert.equal(calls.length, 0);
    // With no fallback the same calls are refused.
    assert.equal(await refusal(() => subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, true, ["sign"])), "NotSupportedError");
    assert.equal(await refusal(() => subtle.sign("HMAC", foreign, data)), "TypeError");
});

/** A host SubtleCrypto that records what reaches it. Ed25519 is served by marker objects when it has it. */
function fakeHost(hasEd25519, methods = ["generateKey", "importKey", "exportKey", "sign", "verify", "digest", "encrypt"]) {
    const calls = [];
    const isEd = algorithm => String(typeof algorithm === "string" ? algorithm : algorithm?.name).toLowerCase() === "ed25519";
    const prototype = {};
    for (const method of methods) {
        prototype[method] = function (...args) {
            calls.push([method, this === host, args]);
            const algorithm = method === "importKey" ? args[2] : args[0];
            if ((method === "generateKey" || method === "importKey") && isEd(algorithm) && !hasEd25519) return Promise.reject(Object.assign(new Error("Unrecognized algorithm name"), { name: "NotSupportedError" }));
            return Promise.resolve("host " + method);
        };
    }
    const host = Object.create(prototype);
    return { host, calls, prototype };
}

test("installing puts a SubtleCrypto where there is none and takes it away again", async () => {
    // A runtime with no crypto object at all.
    const bare = {};
    const first = installArtemisWebCrypto({ target: bare, random: bytes => bytes.fill(9) });
    assert.deepEqual([first.ed25519, first.digest], ["artemis", "artemis"]);
    assert.deepEqual(await first.ready(), { ed25519: "artemis", digest: "artemis" });
    const pair = await bare.crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const signature = await bare.crypto.subtle.sign("Ed25519", pair.privateKey, new Uint8Array(5));
    assert.equal(await bare.crypto.subtle.verify("Ed25519", pair.publicKey, signature, new Uint8Array(5)), true);
    assert.equal((await bare.crypto.subtle.digest("SHA-256", new Uint8Array(5))).byteLength, 32);
    assert.equal(await refusal(() => bare.crypto.subtle.digest("SHA-1", new Uint8Array(5))), "NotSupportedError");
    // The source given also serves crypto.getRandomValues there, with its limits.
    const filled = bare.crypto.getRandomValues(new Uint32Array(3));
    assert.deepEqual(Array.from(filled), [0x09090909, 0x09090909, 0x09090909]);
    const wide = new Uint8Array(8);
    assert.equal(bare.crypto.getRandomValues(wide.subarray(2, 5)).length, 3);
    assert.deepEqual(Array.from(wide), [0, 0, 9, 9, 9, 0, 0, 0]);
    assert.deepEqual(Array.from(bare.crypto.getRandomValues(new Uint8Array(1))), [9]);
    assert.equal(bare.crypto.getRandomValues(new Uint8Array(0)).length, 0);
    // What is put on the target is an ordinary property an application could replace or remove.
    for (const [object, name] of [[bare, "crypto"], [bare.crypto, "subtle"], [bare.crypto, "getRandomValues"]]) {
        const { value, ...flags } = Object.getOwnPropertyDescriptor(object, name);
        assert.deepEqual(flags, { writable: true, enumerable: true, configurable: true });
    }
    assert.equal(bare.crypto.getRandomValues(new Uint8Array(65536)).length, 65536);
    for (const [expected, value] of [["QuotaExceededError", new Uint8Array(65537)], ["TypeMismatchError", new Float64Array(2)], ["TypeMismatchError", new Float32Array(2)],
        ["TypeMismatchError", new DataView(new ArrayBuffer(4))], ["TypeMismatchError", [1, 2]], ["TypeMismatchError", new ArrayBuffer(4)]]) {
        assert.throws(() => bare.crypto.getRandomValues(value), error => error.name === expected);
    }
    first.uninstall();
    assert.equal("crypto" in bare, false);
    // Taking it away twice takes away nothing a later call put there.
    const later = installArtemisWebCrypto({ target: bare, random: bytes => bytes.fill(4) });
    const laterCrypto = bare.crypto;
    first.uninstall();
    assert.equal(bare.crypto, laterCrypto);
    assert.equal(typeof bare.crypto.subtle.sign, "function");
    later.uninstall();
    assert.equal("crypto" in bare, false);
    // A crypto or a subtle that is null counts as missing, and comes back as it was.
    for (const target of [{ crypto: null }, { crypto: { subtle: null } }]) {
        const before = JSON.stringify(target);
        const installed = installArtemisWebCrypto({ target, random: bytes => bytes.fill(2) });
        assert.equal((await target.crypto.subtle.digest("SHA-256", new Uint8Array(1))).byteLength, 32);
        installed.uninstall();
        assert.equal(JSON.stringify(target), before);
    }
    // A random source that is not a function is refused before anything is touched.
    const untouched = {};
    assert.throws(() => installArtemisWebCrypto({ target: untouched, random: 7 }), TypeError);
    assert.deepEqual(Reflect.ownKeys(untouched), []);
    // A runtime with random bytes and no SubtleCrypto: the crypto object stays, with what it had.
    const random = bytes => bytes.fill(3);
    const some = { crypto: { getRandomValues: random } };
    const second = installArtemisWebCrypto({ target: some, random: bytes => bytes.fill(1) });
    assert.equal(typeof some.crypto.subtle.importKey, "function");
    // A host's own random source is never replaced.
    assert.equal(some.crypto.getRandomValues, random);
    second.uninstall();
    assert.deepEqual(Reflect.ownKeys(some.crypto), ["getRandomValues"]);
    assert.equal(some.crypto.getRandomValues, random);
    for (const options of [null, 7, { target: null }, { target: 7 }, { ed25519: "host" }, { digest: true }, { ed25519: "Artemis" }]) assert.throws(() => installArtemisWebCrypto(options), TypeError);
});

test("installing over a host keeps what the host has and adds what it lacks", async () => {
    const publicKey = fromHex(RFC[0][1]), signature = fromHex(RFC[0][3]), nothing = new Uint8Array(0);
    // A host with SubtleCrypto but no Ed25519: asked once, then served here; everything else still reaches it.
    {
        const { host, calls, prototype } = fakeHost(false);
        const target = { crypto: { subtle: host } };
        const installed = installArtemisWebCrypto({ target, random: bytes => bytes.fill(5) });
        assert.deepEqual([installed.ed25519, installed.digest], ["undecided", "host"]);
        assert.equal(target.crypto.subtle, host);
        const key = await host.importKey("raw", publicKey, "Ed25519", true, ["verify"]);
        assert.equal(isArtemisCryptoKey(key), true);
        assert.equal(installed.ed25519, "artemis");
        assert.equal(await host.verify("Ed25519", key, signature, nothing), true);
        assert.equal(hex(await host.exportKey("raw", key)), RFC[0][1]);
        await host.importKey("raw", publicKey, "Ed25519", true, ["verify"]);
        await host.generateKey("Ed25519", false, ["sign"]);
        // The host was asked about Ed25519 exactly once, with a key that cannot be extracted.
        assert.deepEqual(calls.map(([method, bound, args]) => [method, bound, args[0], args[1]]), [["generateKey", true, "Ed25519", false]]);
        calls.length = 0;
        const foreign = { type: "secret" };
        assert.equal(await host.importKey("raw", nothing, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), "host importKey");
        assert.equal(await host.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]), "host generateKey");
        assert.equal(await host.sign("HMAC", foreign, nothing), "host sign");
        assert.equal(await host.verify("HMAC", foreign, nothing, nothing), "host verify");
        assert.equal(await host.exportKey("raw", foreign), "host exportKey");
        assert.equal(await host.digest("SHA-256", nothing), "host digest");
        assert.equal(await host.encrypt("AES-GCM", foreign, nothing), "host encrypt");
        assert.deepEqual(calls.map(([method, bound, args]) => [method, bound, args.length]), [["importKey", true, 5], ["generateKey", true, 3], ["sign", true, 3], ["verify", true, 4], ["exportKey", true, 2], ["digest", true, 2], ["encrypt", true, 3]]);
        // A call whose algorithm this code cannot read is the host's to answer or refuse.
        calls.length = 0;
        assert.equal(await host.generateKey({}, true, ["sign"]), "host generateKey");
        assert.equal(await host.importKey("raw", nothing, { hash: "SHA-256" }, true, ["sign"]), "host importKey");
        assert.equal(await host.digest({}, nothing), "host digest");
        assert.equal(calls.length, 3);
        assert.deepEqual(await installed.ready(), { ed25519: "artemis", digest: "host" });
        installed.uninstall();
        assert.deepEqual(Reflect.ownKeys(host), []);
        assert.equal(host.sign, prototype.sign);
    }
    // The first Ed25519 calls of a host that has it are the host's too, though they arrive before it has been asked.
    {
        const { host, calls } = fakeHost(true);
        const installed = installArtemisWebCrypto({ target: { crypto: { subtle: host } } });
        const answers = await Promise.all([host.importKey("raw", publicKey, "Ed25519", true, ["verify"]), host.generateKey("Ed25519", true, ["sign"])]);
        assert.deepEqual(answers, ["host importKey", "host generateKey"]);
        assert.deepEqual(calls.map(([method]) => method), ["generateKey", "importKey", "generateKey"]);
        assert.equal(installed.ed25519, "host");
        installed.uninstall();
    }
    // Over a host without Ed25519 a key made here signs here, and the methods put in place are the object's own, unlisted like a prototype's.
    {
        const { host, calls } = fakeHost(false);
        const installed = installArtemisWebCrypto({ target: { crypto: { subtle: host } }, ed25519: "artemis" });
        const key = await host.importKey("pkcs8", pkcs8(fromHex(RFC[0][0])), "Ed25519", false, ["sign"]);
        assert.equal(hex(await host.sign("Ed25519", key, nothing)), RFC[0][3]);
        assert.equal(await refusal(() => host.exportKey("pkcs8", key)), "InvalidAccessError");
        assert.equal(calls.length, 0);
        for (const method of ["generateKey", "importKey", "exportKey", "sign", "verify", "digest"]) {
            const { value, ...flags } = Object.getOwnPropertyDescriptor(host, method);
            assert.deepEqual(flags, { writable: true, enumerable: false, configurable: true });
        }
        assert.deepEqual(Object.keys(host), []);
        installed.uninstall();
        installed.uninstall();
        assert.deepEqual(Reflect.ownKeys(host), []);
    }
    // A host that has Ed25519 keeps serving it, and its keys never come here.
    {
        const { host, calls } = fakeHost(true);
        const installed = installArtemisWebCrypto({ target: { crypto: { subtle: host } } });
        assert.deepEqual(await installed.ready(), { ed25519: "host", digest: "host" });
        assert.equal(await host.importKey("raw", publicKey, "Ed25519", true, ["verify"]), "host importKey");
        assert.equal(await host.generateKey("Ed25519", false, ["sign"]), "host generateKey");
        assert.equal(await host.verify("Ed25519", "host importKey", signature, nothing), "host verify");
        assert.equal(calls.length, 4);
        installed.uninstall();
    }
    // The same host told to step aside for Ed25519, for digest, or for both: it is not asked.
    for (const [options, digestServer] of [[{ ed25519: "artemis" }, "host"], [{ ed25519: "artemis", digest: "artemis" }, "artemis"]]) {
        const { host, calls } = fakeHost(true);
        const installed = installArtemisWebCrypto({ target: { crypto: { subtle: host } }, ...options });
        assert.deepEqual([installed.ed25519, installed.digest], ["artemis", digestServer]);
        const key = await host.importKey("raw", publicKey, "Ed25519", true, ["verify"]);
        assert.equal(await host.verify("Ed25519", key, signature, nothing), true);
        const digest = await host.digest("SHA-256", nothing);
        assert.equal(digestServer === "host" ? digest : hex(digest), digestServer === "host" ? "host digest" : "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert.equal(await host.digest("SHA-1", nothing), "host digest");
        assert.deepEqual(calls.map(([method]) => method), digestServer === "host" ? ["digest", "digest"] : ["digest"]);
        installed.uninstall();
    }
    // A host whose SubtleCrypto is frozen is refused and left as it was.
    {
        const { host } = fakeHost(false);
        const crypto = { subtle: Object.freeze(host) };
        assert.throws(() => installArtemisWebCrypto({ target: { crypto }, random: () => {} }), TypeError);
        assert.deepEqual(Reflect.ownKeys(host), []);
        assert.deepEqual(Reflect.ownKeys(crypto), ["subtle"]);
    }
    // A host with keys and no digest gets digest; one whose methods are its own properties gets them back.
    {
        const { host } = fakeHost(false, ["generateKey", "importKey", "exportKey", "sign", "verify"]);
        const own = function () { return Promise.resolve("own sign"); };
        Object.defineProperty(host, "sign", { value: own, writable: false, enumerable: true, configurable: true });
        const installed = installArtemisWebCrypto({ target: { crypto: { subtle: host } } });
        assert.equal(installed.digest, "artemis");
        assert.equal((await host.digest("SHA-512", nothing)).byteLength, 64);
        assert.equal(await refusal(() => host.digest("SHA-1", nothing)), "NotSupportedError");
        assert.equal(await host.sign("HMAC", {}, nothing), "own sign");
        installed.uninstall();
        assert.deepEqual(Object.getOwnPropertyDescriptor(host, "sign"), { value: own, writable: false, enumerable: true, configurable: true });
        assert.equal("digest" in host, false);
    }
});

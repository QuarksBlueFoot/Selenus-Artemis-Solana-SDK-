"use strict";
// The same ML-DSA-44 and SHAKE as typed-signers.contract.cjs, against the
// platform's own where Node has them: SHAKE on every supported release, and
// ML-DSA from the release that first ships it, where a key made here must be
// the key the platform makes and each must accept the other's signatures.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const typed = require("./typed-signers-core.js");
const vectors = require("./typed-signers.vectors.json");

// Deterministic bytes: nothing here is a key anyone holds.
function stream(seed) {
    let state = seed >>> 0;
    const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
    return { bytes: length => Uint8Array.from({ length }, next), int: below => ((next() << 8) | next()) % below };
}
const native = (() => {
    try { crypto.generateKeyPairSync("ml-dsa-44"); return true; } catch { return false; }
})();
const url = bytes => Buffer.from(bytes).toString("base64url");

test("SHAKE128 and SHAKE256 are the platform's for every length of input and output", () => {
    const source = stream(0x5a4e);
    for (const [name, shake, block] of [["shake128", typed.artemisShake128, 168], ["shake256", typed.artemisShake256, 136]]) {
        for (let length = 0; length <= 2 * block + 9; length++) {
            const input = source.bytes(length);
            for (const size of [0, 1, 31, 32, block - 1, block, block + 1, 3 * block + 5]) {
                const expected = size === 0 ? Buffer.alloc(0) : crypto.createHash(name, { outputLength: size }).update(input).digest();
                assert.deepEqual(Buffer.from(shake(input, size)), expected, name + " " + length + " -> " + size);
            }
        }
        const input = source.bytes(100000);
        assert.deepEqual(Buffer.from(shake(input, 5000)), crypto.createHash(name, { outputLength: 5000 }).update(input).digest());
    }
});

test("a key made here is the key the platform makes, and each accepts the other's signatures", { skip: !native && "this Node has no ML-DSA" }, () => {
    const source = stream(0x204);
    for (let round = 0; round < 48; round++) {
        const xi = source.bytes(32), message = source.bytes(source.int(900));
        const mine = typed.createArtemisMlDsaKeyPair(xi, { derivation: "fips-204" });
        const publicKey = mine.publicKey;
        const theirs = crypto.createPrivateKey({ key: { kty: "AKP", alg: "ML-DSA-44", pub: url(publicKey), priv: url(xi) }, format: "jwk" });
        const theirPublic = crypto.createPublicKey(theirs);
        assert.equal(theirPublic.export({ format: "jwk" }).pub, url(publicKey));
        const verifier = typed.createArtemisMlDsaVerifier(publicKey);
        for (const options of [{ deterministic: true }, undefined]) {
            const signature = mine.sign(message, options);
            assert.equal(crypto.verify(null, message, theirPublic, signature), true);
            assert.equal(verifier.verify(signature, message), true);
        }
        const signature = new Uint8Array(crypto.sign(null, message, theirs));
        assert.equal(typed.verifyArtemisMlDsaSignature(publicKey, signature, message), true);
        assert.equal(verifier.verify(signature, message), true);
        // One changed bit, wherever it falls, is refused by both.
        const at = source.int(2420), bit = 1 << source.int(8);
        signature[at] ^= bit;
        assert.equal(verifier.verify(signature, message), false, "byte " + at);
        assert.equal(crypto.verify(null, message, theirPublic, signature), false);
        // A context is carried the same way.
        const context = source.bytes(source.int(255));
        const labelled = mine.sign(message, { deterministic: true, context });
        assert.equal(crypto.verify(null, message, { key: theirPublic, context }, labelled), true);
        assert.equal(verifier.verify(new Uint8Array(crypto.sign(null, message, { key: theirs, context })), message, { context }), true);
    }
    // The signatures at the edge of each bound are signatures to the platform too, and the one past the edge is not.
    const edges = vectors.edges, seed = Buffer.from(edges.seed, "hex");
    const pair = typed.createArtemisMlDsaKeyPair(new Uint8Array(seed), { derivation: "fips-204" });
    const platform = crypto.createPublicKey(crypto.createPrivateKey({ key: { kty: "AKP", alg: "ML-DSA-44", pub: url(pair.publicKey), priv: url(seed) }, format: "jwk" }));
    for (const each of edges.cases) {
        assert.equal(crypto.verify(null, Buffer.from(each.message), platform, pair.sign(Buffer.from(each.message), { deterministic: true })), true, each.name);
    }
    assert.equal(crypto.verify(null, Buffer.from(edges.overBound.message), platform, Buffer.from(edges.overBound.signature, "hex")), false);
});

test("signatures over random keys and messages verify, and a changed bit never does", () => {
    const source = stream(0x759);
    const entropy = out => out.set(source.bytes(32));
    for (let round = 0; round < 40; round++) {
        const pair = typed.createArtemisMlDsaKeyPair(source.bytes(32));
        const publicKey = pair.publicKey, verifier = typed.createArtemisMlDsaVerifier(publicKey);
        for (let each = 0; each < 4; each++) {
            const message = source.bytes(source.int(600));
            // Deterministic, hedged from a given source, and hedged from the host's own.
            const signature = pair.sign(message, [{ deterministic: true }, { random: entropy }, undefined][(round + each) % 3]);
            assert.equal(verifier.verify(signature, message), true);
            assert.equal(typed.verifyArtemisMlDsaSignature(publicKey, signature, message), true);
            const changed = signature.slice();
            changed[source.int(2420)] ^= 1 << source.int(8);
            assert.equal(verifier.verify(changed, message), false);
            const otherKey = publicKey.slice();
            otherKey[source.int(1312)] ^= 1 << source.int(8);
            assert.equal(typed.verifyArtemisMlDsaSignature(otherKey, signature, message), false);
        }
    }
    // A generated key pair takes its seed from the host, so two are never the same, and each signs.
    const one = typed.generateArtemisMlDsaKeyPair({ extractable: true }), two = typed.generateArtemisMlDsaKeyPair();
    assert.notEqual(one.address, two.address);
    assert.equal(typed.createArtemisMlDsaKeyPair(one.seed()).address, one.address);
    assert.equal(typed.verifyArtemisMlDsaSignature(two.publicKey, two.sign(source.bytes(40)), source.bytes(0)), false);
    const body = source.bytes(40);
    assert.equal(typed.verifyArtemisMlDsaSignature(two.publicKey, two.sign(body), body), true);
});

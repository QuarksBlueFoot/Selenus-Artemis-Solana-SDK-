"use strict";

// Measure ML-DSA-44, SHAKE and the proposed typed signer transactions.
//
// Kit has no post-quantum signatures, so the library beside Artemis is the one
// a Kit application would install for them today, @noble/post-quantum, taken
// from the same folder Kit is installed in. Where Node carries ML-DSA itself
// (OpenSSL 3.5 and later), that is measured too. Keys and deterministic
// signatures must be the same bytes on every side before anything is timed.
//
// Signing time depends on the message, because a signature is retried until
// it fits its bounds. Every side signs the same 64 messages on every pass.
// Node's own signer is hedged and cannot be made deterministic, so its retries
// differ from pass to pass; over 64 messages the mean is steady.
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const t = require("./typed-signers-core.js");
const { decodeArtemisAddress } = require("./address-core.js");
const { createArtemisKeyPair } = require("./keys-core.js");

let noble = null, nobleShake = null, kit = null, nobleUnavailable, kitUnavailable;
if (process.argv[2] === "--kit") {
    const from = createRequire(resolve(process.argv[3], "package.json"));
    try {
        noble = from("@noble/post-quantum/ml-dsa.js").ml_dsa44;
        nobleShake = from("@noble/hashes/sha3.js").shake256;
    } catch (error) { nobleUnavailable = String(error && error.message || error); noble = null; }
    try {
        kit = from("@solana/kit");
        if (!globalThis.crypto || !globalThis.crypto.subtle) throw new Error("No WebCrypto digest for Kit to derive an address with");
    } catch (error) { kitUnavailable = String(error && error.message || error); kit = null; }
}
// Node's own ML-DSA, where this Node has it.
let native = null;
try {
    const crypto = typeof process.getBuiltinModule === "function" ? process.getBuiltinModule("node:crypto") : null;
    if (crypto) { crypto.generateKeyPairSync("ml-dsa-44"); native = crypto; }
} catch { native = null; }

let state = 0x5eed59;
const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
const bytes = n => Uint8Array.from({ length: n }, next);
const base64url = value => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let out = "";
    for (let i = 0; i < value.length; i += 3) {
        const a = value[i], b = value[i + 1], c = value[i + 2];
        out += alphabet[a >> 2] + alphabet[(a & 3) << 4 | (b || 0) >> 4];
        if (i + 1 < value.length) out += alphabet[(b & 15) << 2 | (c || 0) >> 6];
        if (i + 2 < value.length) out += alphabet[c & 63];
    }
    return out;
};
const fold = (sum, value) => { for (let i = 0; i < value.length; i += 97) sum = (Math.imul(sum, 31) + value[i]) | 0; return sum; };

const SYSTEM = "11111111111111111111111111111111";
const seeds = Array.from({ length: 16 }, () => bytes(32));
const messages = Array.from({ length: 64 }, () => bytes(256));
const seed = seeds[0];
const pair = t.createArtemisMlDsaKeyPair(seed, { derivation: "fips-204", extractable: true });
const publicKey = pair.publicKey, secretKey = pair.secretKey();
const signatures = messages.map(message => pair.sign(message, { deterministic: true }));
const verifier = t.createArtemisMlDsaVerifier(publicKey);
const block = bytes(1312);

if (noble) {
    const theirs = noble.keygen(seed);
    assert.deepStrictEqual(theirs.publicKey, publicKey, "public key");
    assert.deepStrictEqual(theirs.secretKey, secretKey, "private key");
    for (let i = 0; i < 64; i += 21) assert.deepStrictEqual(noble.sign(messages[i], secretKey, { extraEntropy: false }), signatures[i], "signature " + i);
    assert.deepStrictEqual(nobleShake(block, { dkLen: 64 }), t.artemisShake256(block, 64), "SHAKE256");
}
let nativePrivate, nativePublic, nativeJwk;
if (native) {
    nativeJwk = { kty: "AKP", alg: "ML-DSA-44", pub: base64url(publicKey) };
    nativePrivate = native.createPrivateKey({ key: { ...nativeJwk, priv: base64url(seed) }, format: "jwk" });
    nativePublic = native.createPublicKey({ key: nativeJwk, format: "jwk" });
    assert.ok(native.verify(null, messages[0], nativePublic, signatures[0]), "Node accepts an Artemis signature");
    assert.ok(verifier.verify(new Uint8Array(native.sign(null, messages[0], nativePrivate)), messages[0]), "Artemis accepts a Node signature");
}

// A transfer whose fee payer signs with ML-DSA-44, and one more Ed25519 signer.
const second = createArtemisKeyPair(bytes(32));
const payer = decodeArtemisAddress(pair.address);
const transfer = {
    feePayer: payer, recentBlockhash: bytes(32), config: { computeUnitLimit: 450, loadedAccountsDataSizeLimit: 4096, priorityFeeLamports: 5000n },
    typedSigners: [pair],
    instructions: [{ programId: new Uint8Array(32), data: Uint8Array.of(2, 0, 0, 0, 64, 66, 15, 0, 0, 0, 0, 0),
        accounts: [{ publicKey: payer, isSigner: true, isWritable: true }, { publicKey: decodeArtemisAddress(second.address), isSigner: true, isWritable: true }] }]
};
// Sixteen of them, each with its own blockhash, so signing is measured over the same messages on every pass.
const unsigned = Array.from({ length: 16 }, () => t.compileArtemisV2({ ...transfer, recentBlockhash: bytes(32) }).transactionBytes);
const signed = t.signArtemisV2Transaction(unsigned[0], [pair, second], { deterministic: true });
const cached = t.createArtemisV2Verifier();
assert.ok(t.verifyArtemisV2Transaction(signed).valid && cached(signed).valid, "the transfer verifies");

// Each row: [name, operations per pass, { side: pass }]. Sides named in `same` must return the same value.
const rows = [
    ["key pair from a 32-byte seed", 16, {
        artemis: () => { let sum = 0; for (let i = 0; i < 16; i++) sum = fold(sum, t.createArtemisMlDsaKeyPair(seeds[i], { derivation: "fips-204" }).publicKey); return sum; },
        noble: noble && (() => { let sum = 0; for (let i = 0; i < 16; i++) sum = fold(sum, noble.keygen(seeds[i]).publicKey); return sum; }),
        // Node makes its own seed; there is no call that starts from a given one without the public key beside it.
        native: native && (() => { for (let i = 0; i < 16; i++) native.generateKeyPairSync("ml-dsa-44"); return 0; })
    }, ["artemis", "noble"]],
    ["sign 256 bytes (64 fixed messages)", 64, {
        artemis: () => { let sum = 0; for (let i = 0; i < 64; i++) sum = fold(sum, pair.sign(messages[i], { deterministic: true })); return sum; },
        noble: noble && (() => { let sum = 0; for (let i = 0; i < 64; i++) sum = fold(sum, noble.sign(messages[i], secretKey, { extraEntropy: false })); return sum; }),
        native: native && (() => { for (let i = 0; i < 64; i++) native.sign(null, messages[i], nativePrivate); return 0; })
    }, ["artemis", "noble"]],
    ["verify from the public key's bytes", 64, {
        artemis: () => { let sum = 0; for (let i = 0; i < 64; i++) sum += t.verifyArtemisMlDsaSignature(publicKey, signatures[i], messages[i]) ? 1 : 0; return sum; },
        noble: noble && (() => { let sum = 0; for (let i = 0; i < 64; i++) sum += noble.verify(signatures[i], messages[i], publicKey) ? 1 : 0; return sum; }),
        native: native && (() => { let sum = 0; for (let i = 0; i < 64; i++) sum += native.verify(null, messages[i], native.createPublicKey({ key: nativeJwk, format: "jwk" }), signatures[i]) ? 1 : 0; return sum; })
    }, ["artemis", "noble", "native"]],
    ["verify with the key prepared once", 64, {
        artemis: () => { let sum = 0; for (let i = 0; i < 64; i++) sum += verifier.verify(signatures[i], messages[i]) ? 1 : 0; return sum; },
        native: native && (() => { let sum = 0; for (let i = 0; i < 64; i++) sum += native.verify(null, messages[i], nativePublic, signatures[i]) ? 1 : 0; return sum; })
    }, ["artemis", "native"]],
    ["SHAKE256 of 1,312 bytes to 64", 64, {
        artemis: () => { let sum = 0; for (let i = 0; i < 64; i++) { block[0] = i; sum = fold(sum, t.artemisShake256(block, 64)); } return sum; },
        noble: noble && (() => { let sum = 0; for (let i = 0; i < 64; i++) { block[0] = i; sum = fold(sum, nobleShake(block, { dkLen: 64 })); } return sum; }),
        native: native && (() => { let sum = 0; for (let i = 0; i < 64; i++) { block[0] = i; sum = fold(sum, native.createHash("shake256", { outputLength: 64 }).update(block).digest()); } return sum; })
    }, ["artemis", "noble", "native"]],
    ["typed signer address from a public key", 16, {
        artemis: () => { let sum = 0; for (let i = 0; i < 16; i++) sum += t.findArtemisTypedSignerAddress({ scheme: 1, publicKey })[1]; return sum; },
        kit: kit && (async () => {
            let sum = 0;
            for (let i = 0; i < 16; i++) {
                const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", publicKey));
                sum += (await kit.getProgramDerivedAddress({ programAddress: SYSTEM, seeds: ["typed-signer", Uint8Array.of(1), digest] }))[1];
            }
            return sum;
        })
    }, ["artemis", "kit"]],
    ["compile a V2 transfer", 64, {
        artemis: () => { let sum = 0; for (let i = 0; i < 64; i++) sum += t.compileArtemisV2(transfer).transactionBytes.length; return sum; }
    }, []],
    ["sign a V2 transfer, ML-DSA-44 and Ed25519", 16, {
        artemis: () => { let sum = 0; for (let i = 0; i < 16; i++) sum = fold(sum, t.signArtemisV2Transaction(unsigned[i], [pair, second], { deterministic: true })); return sum; }
    }, []],
    ["verify a V2 transfer", 16, {
        artemis: () => { let sum = 0; for (let i = 0; i < 16; i++) sum += t.verifyArtemisV2Transaction(signed).valid ? 1 : 0; return sum; },
        "artemis-cached": () => { let sum = 0; for (let i = 0; i < 16; i++) sum += cached(signed).valid ? 1 : 0; return sum; }
    }, ["artemis", "artemis-cached"]]
];

const rounds = 9;
async function time(side, iterations) {
    let sink = 0;
    const start = performance.now();
    if (side.name === "kit") for (let i = 0; i < iterations; i++) sink += await side.run();
    else for (let i = 0; i < iterations; i++) sink += side.run();
    return [(performance.now() - start) * 1000 / iterations, sink];
}
async function measure(name, per, sides, same) {
    const answers = [];
    for (const side of sides) if (same.includes(side.name)) answers.push(await side.run());
    for (const answer of answers) assert.strictEqual(answer, answers[0], name);
    for (const side of sides) {
        side.samples = [];
        await time(side, 2);
        const [probe] = await time(side, 3);
        side.iterations = Math.max(1, Math.min(500, Math.round(40000 / Math.max(probe, 1))));
        await time(side, side.iterations);
    }
    for (let i = 0; i < rounds; i++) {
        for (const side of i % 2 ? [...sides].reverse() : sides) side.samples.push((await time(side, side.iterations))[0] / per);
    }
    return { name, measurements: sides.map(({ name, samples, iterations }) => ({
        name, iterations: iterations * per, median: [...samples].sort((a, b) => a - b)[rounds >> 1], samples
    })) };
}

(async () => {
    const results = [];
    for (const [name, per, makers, same] of rows) {
        const sides = Object.entries(makers).filter(([, run]) => run).map(([name, run]) => ({ name, run }));
        results.push(await measure(name, per, sides, same));
    }
    console.log(JSON.stringify({
        node: process.version, device: globalThis.__device, rounds, unit: "microseconds per operation",
        proposal: t.ARTEMIS_TYPED_SIGNER_PROPOSAL, transferBytes: signed.length, nobleUnavailable, kitUnavailable, nativeMlDsa: Boolean(native), results
    }, null, 2));
})().catch(error => { console.error(error); process.exit(1); });

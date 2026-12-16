"use strict";
// The same SubtleCrypto calls as webcrypto.contract.cjs, put to Node's own
// SubtleCrypto and to the one under test, side by side: every key format in
// both directions, signatures, digests, and several hundred calls that should
// be refused. Where the two differ, the difference is one of a short list
// written out below, and the test counts them.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createArtemisSubtleCrypto } = require("./webcrypto-core.js");

const native = crypto.webcrypto.subtle, own = createArtemisSubtleCrypto();
const hex = bytes => Buffer.from(bytes).toString("hex");
// Deterministic bytes: nothing here is a key anyone holds.
function stream(seed) {
    let state = seed >>> 0;
    const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
    return { bytes: length => Uint8Array.from({ length }, next), int: below => ((next() << 8) | next()) % below };
}
const pkcs8 = seed => Uint8Array.from([...Buffer.from("302e020100300506032b657004220420", "hex"), ...seed]);
const keyShape = key => [key.type, key.extractable, key.usages.join("+"), key.algorithm.name, Object.prototype.toString.call(key), Object.keys(key).length].join(",");
const sorted = value => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))));
function describe(value) {
    if (value instanceof ArrayBuffer) return "bytes:" + hex(value);
    if (typeof value === "boolean") return String(value);
    if (value && value.privateKey) return "pair:" + keyShape(value.privateKey) + "/" + keyShape(value.publicKey);
    if (value && value.type) return "key:" + keyShape(value);
    return "json:" + sorted(value);
}
async function outcome(make) {
    try { return describe(await make()); } catch (error) { return "throws:" + (error instanceof TypeError ? "TypeError" : error.name); }
}

test("keys cross between the host and this code in every format, and each side's signatures are the other's", async () => {
    const source = stream(0xc0ffee);
    for (let round = 0; round < 40; round++) {
        const seed = source.bytes(32), message = source.bytes(source.int(300));
        const sides = [];
        for (const subtle of [native, own]) {
            const priv = await subtle.importKey("pkcs8", pkcs8(seed), "Ed25519", true, ["sign"]);
            const jwk = await subtle.exportKey("jwk", priv);
            const pub = await subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, "Ed25519", true, ["verify"]);
            sides.push({
                subtle, priv, pub, jwk, publicJwk: await subtle.exportKey("jwk", pub), raw: await subtle.exportKey("raw", pub), spki: await subtle.exportKey("spki", pub),
                pkcs8: await subtle.exportKey("pkcs8", priv), signature: await subtle.sign("Ed25519", priv, message)
            });
        }
        const [host, here] = sides;
        for (const form of ["raw", "spki", "pkcs8", "signature"]) assert.equal(hex(here[form]), hex(host[form]), form);
        assert.equal(sorted(here.jwk), sorted(host.jwk));
        assert.equal(sorted(here.publicJwk), sorted(host.publicJwk));
        // Each side reads what the other wrote, in every format, and the key it gets signs and verifies the same.
        for (const [from, to] of [[host, here], [here, host]]) {
            const publicKeys = [
                await to.subtle.importKey("raw", from.raw, "Ed25519", true, ["verify"]), await to.subtle.importKey("spki", from.spki, "Ed25519", true, ["verify"]),
                await to.subtle.importKey("jwk", from.publicJwk, "Ed25519", true, ["verify"])
            ];
            for (const key of publicKeys) {
                assert.equal(await to.subtle.verify("Ed25519", key, from.signature, message), true);
                assert.equal(await to.subtle.verify("Ed25519", key, from.signature, Uint8Array.of(...message, 0)), false);
                assert.equal(keyShape(key), keyShape(from.pub));
            }
            const privateKeys = [await to.subtle.importKey("pkcs8", from.pkcs8, "Ed25519", true, ["sign"]), await to.subtle.importKey("jwk", from.jwk, "Ed25519", true, ["sign"])];
            for (const key of privateKeys) {
                assert.equal(hex(await to.subtle.sign("Ed25519", key, message)), hex(from.signature));
                assert.equal(keyShape(key), keyShape(from.priv));
            }
        }
    }
});

test("digests are the host's at every length across two blocks", async () => {
    const source = stream(0xd16e57);
    for (const [name, node] of [["SHA-256", "sha256"], ["SHA-512", "sha512"]]) {
        for (let length = 0; length <= 300; length++) {
            const data = source.bytes(length);
            const expected = crypto.createHash(node).update(data).digest("hex");
            assert.equal(hex(await own.digest(name, data)), expected, name + " " + length);
        }
        const data = source.bytes(77);
        assert.equal(hex(await own.digest(name, data)), hex(await native.digest(name, data)));
    }
});

test("valid and invalid calls are answered as the host answers them, but for a listed few", async () => {
    const seed = new Uint8Array(32).fill(7), pk8 = pkcs8(seed);
    const reference = await native.exportKey("jwk", await native.importKey("pkcs8", pk8, "Ed25519", true, ["sign"]));
    const x = reference.x, d = reference.d, publicKey = Uint8Array.from(Buffer.from(x, "base64url"));
    const spki = Buffer.from("302a300506032b6570032100" + hex(publicKey), "hex"), message = Uint8Array.of(1, 2, 3, 4, 5);
    const okp = { kty: "OKP", crv: "Ed25519", x };
    const cases = [];
    const add = (label, run) => cases.push([label, run]);
    const usageSets = [[], ["sign"], ["verify"], ["sign", "verify"], ["verify", "sign", "sign"], ["encrypt"], ["sign", "deriveBits"], ["wrapKey", "verify"], ["bogus"], "sign", null, undefined, 7];
    for (const usages of usageSets) for (const extractable of [true, false]) {
        const tag = JSON.stringify(usages) + " " + extractable;
        add("raw " + tag, s => s.importKey("raw", publicKey, "Ed25519", extractable, usages));
        add("spki " + tag, s => s.importKey("spki", spki, "Ed25519", extractable, usages));
        add("pkcs8 " + tag, s => s.importKey("pkcs8", pk8, "Ed25519", extractable, usages));
        add("jwk public " + tag, s => s.importKey("jwk", okp, "Ed25519", extractable, usages));
        add("jwk private " + tag, s => s.importKey("jwk", { ...okp, d }, "Ed25519", extractable, usages));
    }
    const jwks = {
        "no kty": { crv: "Ed25519", x }, "kty EC": { ...okp, kty: "EC" }, "no crv": { kty: "OKP", x }, "crv X25519": { ...okp, crv: "X25519" }, "crv lower": { ...okp, crv: "ed25519" },
        "no x": { kty: "OKP", crv: "Ed25519" }, "x short": { ...okp, x: x.slice(0, 42) }, "x long": { ...okp, x: x + "A" }, "x number": { ...okp, x: 7 },
        "x padded": { ...okp, x: x + "=" }, "x base64 not url": { ...okp, x: x.replace(/-/g, "+").replace(/_/g, "/") }, "x stray bits": { ...okp, x: x.slice(0, 42) + "x" },
        "alg EdDSA": { ...okp, alg: "EdDSA" }, "alg Ed25519": { ...okp, alg: "Ed25519" }, "alg ES256": { ...okp, alg: "ES256" }, "alg lower": { ...okp, alg: "eddsa" },
        "use sig": { ...okp, use: "sig" }, "use enc": { ...okp, use: "enc" }, "ext false": { ...okp, ext: false }, "ext true": { ...okp, ext: true },
        "ops empty": { ...okp, key_ops: [] }, "ops verify": { ...okp, key_ops: ["verify"] }, "ops both": { ...okp, key_ops: ["sign", "verify"] }, "ops sign": { ...okp, key_ops: ["sign"] },
        "ops text": { ...okp, key_ops: "verify" }, "ops duplicate": { ...okp, key_ops: ["verify", "verify"] },
        "private": { ...okp, d }, "private no x": { kty: "OKP", crv: "Ed25519", d }, "private wrong x": { ...okp, d, x: Buffer.alloc(32, 9).toString("base64url") },
        "private d short": { ...okp, d: d.slice(0, 40) }, "private d stray bits": { ...okp, d: d.slice(0, 42) + "x" }, "private ops sign": { ...okp, d, key_ops: ["sign"] },
        "private ops verify": { ...okp, d, key_ops: ["verify"] }, "private ext false": { ...okp, d, ext: false }, "private use enc": { ...okp, d, use: "enc" },
        "private d empty": { ...okp, d: "" }, "private d null": { ...okp, d: null }
    };
    for (const [name, jwk] of Object.entries(jwks)) for (const usages of [[], ["verify"], ["sign"]]) for (const extractable of [true, false]) {
        add("jwk " + name + " " + JSON.stringify(usages) + " " + extractable, s => s.importKey("jwk", jwk, "Ed25519", extractable, usages));
    }
    add("jwk null", s => s.importKey("jwk", null, "Ed25519", true, ["verify"]));
    add("jwk bytes", s => s.importKey("jwk", publicKey, "Ed25519", true, ["verify"]));
    add("raw from an object", s => s.importKey("raw", { kty: "OKP" }, "Ed25519", true, ["verify"]));
    add("raw from text", s => s.importKey("raw", "abc", "Ed25519", true, ["verify"]));
    for (const length of [0, 31, 33, 64]) add("raw length " + length, s => s.importKey("raw", new Uint8Array(length), "Ed25519", true, ["verify"]));
    add("raw not a point", s => s.importKey("raw", new Uint8Array(32).fill(2), "Ed25519", true, ["verify"]));
    add("raw ArrayBuffer", s => s.importKey("raw", publicKey.buffer.slice(publicKey.byteOffset, publicKey.byteOffset + 32), "Ed25519", true, ["verify"]));
    add("raw DataView at an offset", async s => { const wide = new Uint8Array(40); wide.set(publicKey, 5); return s.exportKey("raw", await s.importKey("raw", new DataView(wide.buffer, 5, 32), "Ed25519", true, ["verify"])); });
    for (const length of [0, 12, 43, 45]) add("spki length " + length, s => s.importKey("spki", Buffer.concat([spki, Buffer.alloc(8)]).subarray(0, length), "Ed25519", true, ["verify"]));
    for (let at = 0; at < 12; at++) add("spki byte " + at, s => { const bytes = Uint8Array.from(spki); bytes[at] ^= 1; return s.importKey("spki", bytes, "Ed25519", true, ["verify"]); });
    for (const length of [0, 16, 47, 49]) add("pkcs8 length " + length, s => s.importKey("pkcs8", Buffer.concat([pk8, Buffer.alloc(8)]).subarray(0, length), "Ed25519", true, ["sign"]));
    for (let at = 0; at < 16; at++) add("pkcs8 byte " + at, s => { const bytes = pk8.slice(); bytes[at] ^= 1; return s.importKey("pkcs8", bytes, "Ed25519", true, ["sign"]); });
    for (const format of ["hex", "RAW", undefined, null, 7]) add("format " + format, s => s.importKey(format, publicKey, "Ed25519", true, ["verify"]));
    for (const algorithm of ["ed25519", "ED25519", { name: "Ed25519" }, { name: "eD25519", extra: 1 }, "Ed25519 ", "Ed448x", {}, null, undefined, 7, { name: 7 }]) {
        add("import under " + JSON.stringify(algorithm), s => s.importKey("raw", publicKey, algorithm, true, ["verify"]));
        add("generate under " + JSON.stringify(algorithm), async s => (await s.generateKey(algorithm, true, ["sign", "verify"])).privateKey);
    }
    for (const usages of usageSets) for (const extractable of [true, false, 1, 0, "yes", undefined]) add("generate " + JSON.stringify(usages) + " " + extractable, s => s.generateKey("Ed25519", extractable, usages));
    // Exports, signing and verification, each side using keys it made itself.
    const keysOf = async s => ({
        pub: await s.importKey("raw", publicKey, "Ed25519", true, ["verify"]), pubLocked: await s.importKey("raw", publicKey, "Ed25519", false, ["verify"]),
        pubIdle: await s.importKey("raw", publicKey, "Ed25519", true, []), priv: await s.importKey("pkcs8", pk8, "Ed25519", true, ["sign"]),
        privLocked: await s.importKey("pkcs8", pk8, "Ed25519", false, ["sign"]), bad: await s.importKey("raw", new Uint8Array(32).fill(2), "Ed25519", true, ["verify"])
    });
    const made = new Map([[native, await keysOf(native)], [own, await keysOf(own)]]);
    const signature = new Uint8Array(await native.sign("Ed25519", made.get(native).priv, message));
    for (const which of ["pub", "pubLocked", "pubIdle", "priv", "privLocked", "bad"]) {
        for (const format of ["raw", "spki", "pkcs8", "jwk", "hex", undefined]) add("export " + format + " " + which, s => s.exportKey(format, made.get(s)[which]));
        for (const algorithm of ["Ed25519", "ed25519", { name: "Ed25519" }, "ECDSA", "HMAC", "nothing", undefined]) {
            add("sign under " + JSON.stringify(algorithm) + " " + which, s => s.sign(algorithm, made.get(s)[which], message));
            add("verify under " + JSON.stringify(algorithm) + " " + which, s => s.verify(algorithm, made.get(s)[which], signature, message));
        }
        add("verify changed " + which, s => s.verify("Ed25519", made.get(s)[which], signature, new Uint8Array(5)));
        for (const length of [0, 63, 65]) add("verify length " + length + " " + which, s => s.verify("Ed25519", made.get(s)[which], new Uint8Array(length), message));
    }
    for (const data of ["abc", null, undefined, 7, [1, 2], {}]) {
        add("sign data " + JSON.stringify(data), s => s.sign("Ed25519", made.get(s).priv, data));
        add("verify data " + JSON.stringify(data), s => s.verify("Ed25519", made.get(s).pub, signature, data));
        add("verify signature " + JSON.stringify(data), s => s.verify("Ed25519", made.get(s).pub, data, message));
        add("digest data " + JSON.stringify(data), s => s.digest("SHA-256", data));
    }
    add("sign Uint16Array", s => s.sign("Ed25519", made.get(s).priv, new Uint16Array([1, 2, 3])));
    add("sign Float64Array at an offset", s => s.sign("Ed25519", made.get(s).priv, new Float64Array(new ArrayBuffer(64), 8, 3)));
    add("sign DataView at an offset", s => s.sign("Ed25519", made.get(s).priv, new DataView(Uint8Array.from({ length: 20 }, (_, i) => i).buffer, 3, 9)));
    add("sign nothing", s => s.sign("Ed25519", made.get(s).priv, new ArrayBuffer(0)));
    for (const key of [null, undefined, {}, "key", { type: "private", usages: ["sign"], algorithm: { name: "Ed25519" }, extractable: true }]) {
        add("sign with " + JSON.stringify(key), s => s.sign("Ed25519", key, message));
        add("verify with " + JSON.stringify(key), s => s.verify("Ed25519", key, signature, message));
        add("export of " + JSON.stringify(key), s => s.exportKey("raw", key));
    }
    for (const algorithm of ["SHA-256", "sha-256", "SHA-512", { name: "sha-512" }, "SHA-999", "Ed25519", null, undefined, {}]) add("digest " + JSON.stringify(algorithm), s => s.digest(algorithm, message));
    // Memory from another realm is data like any other; shared memory is not data at all, whole or through a view.
    const elsewhere = code => require("node:vm").runInNewContext(code);
    const sources = {
        "a buffer from another realm": () => elsewhere("const b = new ArrayBuffer(8); new Uint8Array(b).set([1, 2, 3, 4, 5, 6, 7, 8]); b"),
        "a view from another realm": () => elsewhere("new Uint16Array([1, 2, 3])"),
        "shared memory": () => new SharedArrayBuffer(8),
        "a view of shared memory": () => new Uint8Array(new SharedArrayBuffer(8), 2, 3),
        "shared memory from another realm": () => elsewhere("new SharedArrayBuffer(4)"),
        "a resizable buffer": () => new ArrayBuffer(4, { maxByteLength: 8 })
    };
    for (const [name, make] of Object.entries(sources)) {
        add("digest of " + name, s => s.digest("SHA-512", make()));
        add("sign " + name, s => s.sign("Ed25519", made.get(s).priv, make()));
        add("verify " + name, s => s.verify("Ed25519", made.get(s).pub, signature, make()));
        add("verify a signature in " + name, s => s.verify("Ed25519", made.get(s).pub, make(), message));
        add("raw key in " + name, s => s.importKey("raw", make(), "Ed25519", true, ["verify"]));
        add("JSON Web Key in " + name, s => s.importKey("jwk", make(), "Ed25519", true, ["verify"]));
    }
    const publicShared = new Uint8Array(new SharedArrayBuffer(32));
    publicShared.set(publicKey);
    add("raw key of the right length in shared memory", s => s.importKey("raw", publicShared, "Ed25519", true, ["verify"]));
    add("raw key of the right length in a buffer from another realm", async s => s.exportKey("raw", await s.importKey("raw", elsewhere("new ArrayBuffer(32)"), "Ed25519", true, ["verify"])));

    // The host reads some encodings this code refuses: Base64 with padding, with the other alphabet or with
    // stray bits in its last character; a public key whose bit string claims unused bits; a key followed
    // by another byte; a private key marked as the version that may carry a public key.
    const lenient = /^jwk x (padded|base64 not url|stray bits) |^spki byte 11$|^spki length 45$|^pkcs8 length 49$|^pkcs8 byte 4$/;
    // The host wants a hash named before it looks at the key; here the key is looked at first.
    const hashless = /^(sign|verify) under "ECDSA" /;
    // An older host judges a JSON Web Key's fields before the usages, where the specification and newer
    // hosts judge the usages first, and names one refusal InvalidAccessException.
    const usagesFirst = await outcome(() => native.importKey("jwk", { crv: "Ed25519", x }, "Ed25519", true, ["sign"])) === "throws:SyntaxError";
    // Some hosts refuse to export a key in a format that does not fit its kind as an unsupported operation,
    // where the specification and other hosts call it invalid access.
    const misfit = /^export (raw|spki|pkcs8) /;
    const counts = { same: 0, lenient: 0, hashless: 0, misfit: 0, older: 0 };
    for (const [label, run] of cases) {
        let theirs = await outcome(() => run(native)), ours = await outcome(() => run(own));
        // Generated keys differ by design; their shapes are what is compared.
        if (label.startsWith("generate")) { theirs = theirs.replace(/bytes:.*/, "bytes"); ours = ours.replace(/bytes:.*/, "bytes"); }
        if (theirs === ours) counts.same++;
        else if (lenient.test(label)) {
            assert.equal(ours, "throws:DataError", label);
            assert.match(theirs, /^key:/, label);
            counts.lenient++;
        } else if (hashless.test(label)) {
            assert.deepEqual([theirs, ours], ["throws:TypeError", "throws:InvalidAccessError"], label);
            counts.hashless++;
        } else if (misfit.test(label) && theirs === "throws:NotSupportedError") {
            assert.equal(ours, "throws:InvalidAccessError", label);
            counts.misfit++;
        } else {
            assert.equal(usagesFirst, false, label + ": host " + theirs + ", here " + ours);
            const pair = theirs + " " + ours;
            assert.ok(["throws:DataError throws:SyntaxError", "throws:DataError throws:TypeError", "throws:InvalidAccessException throws:InvalidAccessError"].includes(pair), label + ": " + pair);
            counts.older++;
        }
    }
    assert.equal(counts.lenient, 16);
    assert.equal(counts.hashless, 12);
    assert.equal(counts.same + counts.lenient + counts.hashless + counts.misfit + counts.older, cases.length);
    assert.ok(counts.misfit === 0 || counts.misfit === 5);
    if (usagesFirst) assert.equal(counts.older, 0);
    assert.ok(cases.length >= 700);
});

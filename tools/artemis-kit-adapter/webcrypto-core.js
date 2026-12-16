"use strict";

const { artemisSha256, artemisSha512, createArtemisKeyPair, generateArtemisKeyPair, verifyArtemisSignature, createArtemisVerifier } = require("./keys-core.js");

// The part of SubtleCrypto that Solana code calls, for a runtime that has no
// Ed25519 there or no SubtleCrypto at all: generateKey, importKey, exportKey,
// sign and verify for Ed25519, and digest for SHA-256 and SHA-512. Keys are
// objects with the properties of a CryptoKey whose material is held in this
// module and is not reachable from them.
//
// Nothing here calls the host's cryptography except for random bytes when a
// key is generated, so it behaves the same on Node, in a browser and on Hermes.

const ED25519 = "Ed25519";
const KEY_USAGES = ["encrypt", "decrypt", "sign", "verify", "deriveKey", "deriveBits", "wrapKey", "unwrapKey"];
const KEY_FORMATS = ["raw", "pkcs8", "spki", "jwk"];
// PrivateKeyInfo and SubjectPublicKeyInfo for id-Ed25519 (1.3.101.112), up to the key's 32 bytes.
const PKCS8_PREFIX = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];
const SPKI_PREFIX = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00];

/** A DOMException where the host has one, and an Error with the same name where it has not. */
function fault(name, message) {
    if (typeof DOMException === "function") return new DOMException(message, name);
    const error = new Error(message);
    error.name = name;
    return error;
}

/** The name an algorithm identifier carries, or undefined when it is not one. An object with no name is a mistake in the call. */
function algorithmName(algorithm) {
    if (typeof algorithm === "string") return algorithm;
    if (algorithm === null || typeof algorithm !== "object") return undefined;
    if (algorithm.name === undefined) throw new TypeError("The algorithm of a SubtleCrypto call has no name");
    return typeof algorithm.name === "string" ? algorithm.name : undefined;
}
// Algorithm names match without regard to ASCII case.
const fold = code => code >= 65 && code <= 90 ? code + 32 : code;
function named(name, expected) {
    if (name === undefined || name.length !== expected.length) return false;
    for (let i = 0; i < name.length; i++) if (fold(name.charCodeAt(i)) !== fold(expected.charCodeAt(i))) return false;
    return true;
}
const isEd25519 = algorithm => named(algorithmName(algorithm), ED25519);
// The other algorithms a key can sign with. Naming one of them with an Ed25519
// key is a misuse of the key; any other name is an algorithm nobody has.
const SIGNING = ["HMAC", "ECDSA", "RSASSA-PKCS1-v1_5", "RSA-PSS", "Ed448", "ML-DSA-44", "ML-DSA-65", "ML-DSA-87"];
function requireEd25519(algorithm) {
    if (isEd25519(algorithm)) return;
    const name = algorithmName(algorithm);
    throw SIGNING.some(each => named(name, each)) ? fault("InvalidAccessError", "The key is an Ed25519 key") : fault("NotSupportedError", "Unrecognized algorithm name");
}

// An ArrayBuffer by what it is, so that one from another realm counts.
const tagOf = value => Object.prototype.toString.call(value);
const isBuffer = data => tagOf(data) === "[object ArrayBuffer]";
/**
 * The bytes a BufferSource covers, as a view and not a copy. Shared memory is
 * refused, as the platform refuses it: another thread could change the bytes
 * while they are being read.
 */
function viewOf(data, method, what) {
    if (ArrayBuffer.isView(data)) {
        if (tagOf(data.buffer) !== "[object SharedArrayBuffer]") return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } else if (isBuffer(data)) return new Uint8Array(data);
    throw new TypeError("Failed to execute '" + method + "' on 'SubtleCrypto': " + what + " is not an ArrayBuffer or a view of one, or is shared memory");
}
/** A new ArrayBuffer holding the bytes, which is what SubtleCrypto resolves with. */
function bufferOf(bytes) {
    const out = new Uint8Array(bytes.length);
    out.set(bytes);
    return out.buffer;
}

function usagesOf(usages, method) {
    if (usages === null || typeof usages !== "object" || typeof usages[Symbol.iterator] !== "function") {
        throw new TypeError("Failed to execute '" + method + "' on 'SubtleCrypto': key usages must be a sequence");
    }
    const seen = [];
    for (const usage of usages) {
        if (!KEY_USAGES.includes(usage)) throw new TypeError("Failed to execute '" + method + "' on 'SubtleCrypto': '" + usage + "' is not a key usage");
        if (!seen.includes(usage)) seen.push(usage);
    }
    return seen;
}
function allow(usages, allowed) {
    for (const usage of usages) if (!allowed.includes(usage)) throw fault("SyntaxError", "Unsupported key usage for an Ed25519 key");
}

// ---- Base64url, as a JSON Web Key carries key bytes ------------------------

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const VALUES = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) VALUES[ALPHABET.charCodeAt(i)] = i;

function toBase64Url(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
        const left = bytes.length - i;
        const word = (bytes[i] << 16) | ((left > 1 ? bytes[i + 1] : 0) << 8) | (left > 2 ? bytes[i + 2] : 0);
        out += ALPHABET[word >>> 18] + ALPHABET[(word >>> 12) & 63];
        if (left > 1) out += ALPHABET[(word >>> 6) & 63];
        if (left > 2) out += ALPHABET[word & 63];
    }
    return out;
}
/** The 32 bytes a field of a key holds, or null when the text is not exactly that. */
function keyFromBase64Url(text) {
    // 32 bytes are 43 characters with no padding, and the last character carries four bits.
    if (typeof text !== "string" || text.length !== 43) return null;
    const out = new Uint8Array(32);
    let bits = 0, held = 0, at = 0;
    for (let i = 0; i < 43; i++) {
        const code = text.charCodeAt(i), value = code < 128 ? VALUES[code] : -1;
        if (value < 0) { out.fill(0); return null; }
        held = (held << 6) | value;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out[at++] = (held >>> bits) & 255;
        }
    }
    if ((held & 3) !== 0) { out.fill(0); return null; }
    return out;
}

// ---- Keys ------------------------------------------------------------------

// What a key object stands for. A private key holds an Artemis key pair, which
// keeps its seed only when it was made extractable. A public key holds its 32
// bytes; the table of multiples that speeds its later checks belongs to the
// bytes and not to the object (see verify).
const material = new WeakMap();

class ArtemisCryptoKey {
    constructor(guard) {
        if (guard !== material) throw new TypeError("Illegal constructor");
    }
    get type() { return held(this).type; }
    get extractable() { return held(this).extractable; }
    get algorithm() { return held(this) && { name: ED25519 }; }
    get usages() { return held(this).usages.slice(); }
    get [Symbol.toStringTag]() { return "CryptoKey"; }
}
function held(key) {
    const state = material.get(key);
    if (state === undefined) throw new TypeError("Not a CryptoKey made by this module");
    return state;
}
function keyFor(state) {
    const key = Object.freeze(new ArtemisCryptoKey(material));
    material.set(key, state);
    return key;
}
const publicKeyFor = (bytes, extractable, usages) => keyFor({ type: "public", extractable, usages, bytes, record: undefined });
const privateKeyFor = (pair, extractable, usages) => keyFor({ type: "private", extractable, usages, pair });

/** True for a key object this module made. */
function isArtemisCryptoKey(value) {
    return material.has(value);
}

function seedOf(state) {
    const secret = state.pair.secretKey(), seed = secret.slice(0, 32);
    secret.fill(0);
    return seed;
}

function generateKey(extractable, usages, random) {
    allow(usages, ["sign", "verify"]);
    if (!usages.includes("sign")) throw fault("SyntaxError", "Usages cannot be empty when creating a key.");
    const pair = generateArtemisKeyPair(random === undefined ? { extractable } : { extractable, random });
    return Object.freeze({
        privateKey: privateKeyFor(pair, extractable, ["sign"]),
        publicKey: publicKeyFor(pair.publicKey, true, usages.includes("verify") ? ["verify"] : [])
    });
}

// Takes ownership of the seed. A private key that nothing may be done with is refused last, as a host refuses it.
function importPrivate(seed, extractable, usages, expectedPublic) {
    try {
        const pair = createArtemisKeyPair(seed, { extractable });
        if (expectedPublic !== undefined) {
            const actual = pair.publicKey;
            let differ = 0;
            for (let i = 0; i < 32; i++) differ |= actual[i] ^ expectedPublic[i];
            if (differ !== 0) {
                pair.destroy();
                throw fault("DataError", "The public key of the JSON Web Key does not belong to its private key");
            }
        }
        if (usages.length === 0) {
            pair.destroy();
            throw fault("SyntaxError", "Usages cannot be empty when importing a private key.");
        }
        return privateKeyFor(pair, extractable, usages);
    } finally {
        seed.fill(0);
    }
}

function importKey(format, keyData, extractable, usages) {
    if (format === "raw" || format === "spki") {
        allow(usages, ["verify"]);
        const bytes = viewOf(keyData, "importKey", "the key data");
        if (format === "raw") {
            if (bytes.length !== 32) throw fault("DataError", "A raw Ed25519 key is 32 bytes");
            return publicKeyFor(bytes.slice(), extractable, usages);
        }
        if (bytes.length !== 44) throw fault("DataError", "Not the SubjectPublicKeyInfo of an Ed25519 key");
        for (let i = 0; i < 12; i++) if (bytes[i] !== SPKI_PREFIX[i]) throw fault("DataError", "Not the SubjectPublicKeyInfo of an Ed25519 key");
        return publicKeyFor(bytes.slice(12), extractable, usages);
    }
    if (format === "pkcs8") {
        allow(usages, ["sign"]);
        const bytes = viewOf(keyData, "importKey", "the key data");
        let differ = bytes.length === 48 ? 0 : 1;
        for (let i = 0; i < 16 && differ === 0; i++) differ |= bytes[i] ^ PKCS8_PREFIX[i];
        if (differ !== 0) throw fault("DataError", "Not the PrivateKeyInfo of an Ed25519 key");
        return importPrivate(bytes.slice(16), extractable, usages);
    }
    // A JSON Web Key. The usages are judged first, then its fields, then the key bytes.
    if (ArrayBuffer.isView(keyData) || isBuffer(keyData)) throw new TypeError("Failed to execute 'importKey' on 'SubtleCrypto': a JSON Web Key is not bytes");
    const jwk = keyData !== null && typeof keyData === "object" ? keyData : {}, isPrivate = jwk.d !== undefined;
    if (jwk.key_ops !== undefined && !Array.isArray(jwk.key_ops)) throw new TypeError("Failed to execute 'importKey' on 'SubtleCrypto': the key operations of a JSON Web Key are a list");
    allow(usages, isPrivate ? ["sign"] : ["verify"]);
    if (jwk.kty !== "OKP") throw fault("DataError", "The JSON Web Key is not an octet key pair");
    if (jwk.crv !== ED25519) throw fault("DataError", "The JSON Web Key is not for Ed25519");
    if (usages.length !== 0 && jwk.use !== undefined && jwk.use !== "sig") throw fault("DataError", "The JSON Web Key is not for signatures");
    if (jwk.key_ops !== undefined) {
        for (let i = 0; i < jwk.key_ops.length; i++) if (jwk.key_ops.indexOf(jwk.key_ops[i]) !== i) throw fault("DataError", "The JSON Web Key repeats a key operation");
        for (const usage of usages) if (!jwk.key_ops.includes(usage)) throw fault("DataError", "The JSON Web Key does not allow " + usage);
    }
    if (jwk.ext === false && extractable) throw fault("DataError", "The JSON Web Key may not be extracted");
    if (jwk.alg !== undefined && jwk.alg !== ED25519 && jwk.alg !== "EdDSA") throw fault("DataError", "The JSON Web Key names another algorithm");
    const publicBytes = keyFromBase64Url(jwk.x);
    if (publicBytes === null) throw fault("DataError", "The JSON Web Key has no 32-byte public key");
    if (!isPrivate) return publicKeyFor(publicBytes, extractable, usages);
    const seed = keyFromBase64Url(jwk.d);
    if (seed === null) throw fault("DataError", "The JSON Web Key has no 32-byte private key");
    return importPrivate(seed, extractable, usages, publicBytes);
}

function exportKey(format, key) {
    const state = held(key);
    if (!state.extractable) throw fault("InvalidAccessError", "The key is not extractable");
    const isPrivate = state.type === "private";
    if (format === "raw" || format === "spki") {
        if (isPrivate) throw fault("InvalidAccessError", "Only a public key has this form");
        if (format === "raw") return bufferOf(state.bytes);
        const out = new Uint8Array(44);
        out.set(SPKI_PREFIX);
        out.set(state.bytes, 12);
        return out.buffer;
    }
    if (format === "pkcs8") {
        if (!isPrivate) throw fault("InvalidAccessError", "Only a private key has this form");
        const out = new Uint8Array(48), seed = seedOf(state);
        out.set(PKCS8_PREFIX);
        out.set(seed, 16);
        seed.fill(0);
        return out.buffer;
    }
    const jwk = { key_ops: state.usages.slice(), ext: true, alg: ED25519, kty: "OKP", crv: ED25519, x: toBase64Url(isPrivate ? state.pair.publicKey : state.bytes) };
    if (isPrivate) {
        const seed = seedOf(state);
        jwk.d = toBase64Url(seed);
        seed.fill(0);
    }
    return jwk;
}

function sign(key, data) {
    const state = held(key);
    if (state.type !== "private" || !state.usages.includes("sign")) throw fault("InvalidAccessError", "Unable to use this key to sign");
    return state.pair.sign(viewOf(data, "sign", "the data")).buffer;
}

// A key checked once is checked plainly, which is the cheapest way to check
// once. A key that comes back is given a table of its multiples, and every
// later check under it is a sum of table entries. Checks are counted for the
// public key, not for the key object: code that starts from an address makes a
// new key object for every check, and its second check is as much a return as
// a held object's. The few keys seen last are remembered by their bytes, which
// are public; a key object keeps its record for as long as the object lives.
const REMEMBERED_KEYS = 16;
const remembered = new Map();
function recordFor(bytes) {
    const name = String.fromCharCode.apply(null, bytes);
    let record = remembered.get(name);
    if (record !== undefined) remembered.delete(name);
    else {
        record = { checks: 0, verifier: undefined };
        if (remembered.size === REMEMBERED_KEYS) remembered.delete(remembered.keys().next().value);
    }
    // Set last, so the key that goes when room is needed is the one unused longest.
    remembered.set(name, record);
    return record;
}
function verify(key, signature, data) {
    const state = held(key);
    if (state.type !== "public" || !state.usages.includes("verify")) throw fault("InvalidAccessError", "Unable to use this key to verify");
    const signatureBytes = viewOf(signature, "verify", "the signature"), message = viewOf(data, "verify", "the data");
    if (signatureBytes.length !== 64) return false;
    const record = state.record === undefined ? (state.record = recordFor(state.bytes)) : state.record;
    if (record.verifier !== undefined) return record.verifier.verify(signatureBytes, message);
    if (++record.checks > 1) {
        record.verifier = createArtemisVerifier(state.bytes);
        return record.verifier.verify(signatureBytes, message);
    }
    return verifyArtemisSignature(state.bytes, signatureBytes, message);
}

function digestName(algorithm) {
    const name = algorithmName(algorithm);
    return named(name, "SHA-256") ? "SHA-256" : named(name, "SHA-512") ? "SHA-512" : undefined;
}
function digest(name, data) {
    const bytes = viewOf(data, "digest", "the data");
    return (name === "SHA-256" ? artemisSha256(bytes) : artemisSha512(bytes)).buffer;
}

// ---- The SubtleCrypto object ----------------------------------------------

function requireOptions(options) {
    if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("Invalid WebCrypto options");
    return options ?? {};
}
function formatOf(format, method) {
    if (!KEY_FORMATS.includes(format)) throw new TypeError("Failed to execute '" + method + "' on 'SubtleCrypto': '" + format + "' is not a key format");
    return format;
}

/** One call, served here. The work is done before it returns, and a refusal is thrown. */
function serve(method, args, random) {
    switch (method) {
        case "generateKey": return generateKey(Boolean(args[1]), usagesOf(args[2], method), random);
        case "importKey": return importKey(formatOf(args[0], method), args[1], Boolean(args[3]), usagesOf(args[4], method));
        case "exportKey": return exportKey(formatOf(args[0], method), args[1]);
        case "sign": requireEd25519(args[0]); return sign(args[1], args[2]);
        case "verify": requireEd25519(args[0]); return verify(args[1], args[2], args[3]);
        default: return digest(digestName(args[0]), args[1]);
    }
}

/**
 * A SubtleCrypto for Ed25519 and SHA-256/512. Calls for another algorithm,
 * or with a key this module did not make, go to options.fallback when one is
 * given and are refused otherwise. Every method returns a promise, as
 * SubtleCrypto's do, and rejects where SubtleCrypto rejects.
 */
function createArtemisSubtleCrypto(options) {
    const { fallback, random } = requireOptions(options);
    if (random !== undefined && typeof random !== "function") throw new TypeError("options.random must fill a Uint8Array");
    if (fallback !== undefined && (fallback === null || typeof fallback !== "object")) throw new TypeError("options.fallback must be a SubtleCrypto");
    const elsewhere = (method, args, key) => {
        if (fallback !== undefined && typeof fallback[method] === "function") return fallback[method](...args);
        if (key) throw new TypeError("Failed to execute '" + method + "' on 'SubtleCrypto': not a CryptoKey made by this module");
        throw fault("NotSupportedError", "Unrecognized algorithm name");
    };
    return Object.freeze({
        async generateKey(...args) {
            return isEd25519(args[0]) ? serve("generateKey", args, random) : elsewhere("generateKey", args);
        },
        async importKey(...args) {
            return isEd25519(args[2]) ? serve("importKey", args) : elsewhere("importKey", args);
        },
        async exportKey(...args) {
            return material.has(args[1]) ? serve("exportKey", args) : elsewhere("exportKey", args, true);
        },
        async sign(...args) {
            return material.has(args[1]) ? serve("sign", args) : elsewhere("sign", args, true);
        },
        async verify(...args) {
            return material.has(args[1]) ? serve("verify", args) : elsewhere("verify", args, true);
        },
        async digest(...args) {
            return digestName(args[0]) !== undefined ? serve("digest", args) : elsewhere("digest", args);
        }
    });
}

const METHODS = ["generateKey", "importKey", "exportKey", "sign", "verify", "digest"];

/** crypto.getRandomValues over a source the caller supplies: integer arrays only, 65,536 bytes at most. */
function randomValuesFrom(random) {
    return function getRandomValues(array) {
        if (!ArrayBuffer.isView(array) || array instanceof DataView || /^Float/.test(Object.prototype.toString.call(array).slice(8, -1))) {
            throw fault("TypeMismatchError", "Random values fill an integer typed array");
        }
        if (array.byteLength > 65536) throw fault("QuotaExceededError", "At most 65,536 bytes of random values at a time");
        const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
        if (bytes.length !== 0) Reflect.apply(random, undefined, [bytes]);
        return array;
    };
}

/**
 * Give a runtime the SubtleCrypto calls Solana code makes. Where the host
 * has no crypto.subtle, one is put there. Where it has one, the six methods
 * are wrapped: a host that has Ed25519 keeps serving it unless
 * options.ed25519 is "artemis", and a host that has digest keeps serving it
 * unless options.digest is "artemis". Calls for anything else reach the host
 * unchanged. A host with no crypto.getRandomValues is given one when
 * options.random is supplied, drawing from it. Returns what was decided and
 * a function that undoes the change.
 */
function installArtemisWebCrypto(options) {
    const { target = globalThis, ed25519 = "auto", digest: digestChoice = "auto", random } = requireOptions(options);
    if (target === null || (typeof target !== "object" && typeof target !== "function")) throw new TypeError("options.target must be an object");
    for (const choice of [ed25519, digestChoice]) if (choice !== "auto" && choice !== "artemis") throw new TypeError("Expected \"auto\" or \"artemis\"");
    if (random !== undefined && typeof random !== "function") throw new TypeError("options.random must fill a Uint8Array");
    // Each change is paired with what undoes it; undone last to first, they leave the target as it was found.
    const undone = [];
    const place = (object, name, value) => {
        const before = Object.getOwnPropertyDescriptor(object, name);
        Object.defineProperty(object, name, { value, configurable: true, writable: true, enumerable: true });
        undone.push(() => {
            if (before === undefined) delete object[name];
            else Object.defineProperty(object, name, before);
        });
    };
    const undo = () => { while (undone.length !== 0) undone.pop()(); };
    if (target.crypto === undefined || target.crypto === null) place(target, "crypto", {});
    const host = target.crypto, subtle = host.subtle;
    if (random !== undefined && typeof host.getRandomValues !== "function") place(host, "getRandomValues", randomValuesFrom(random));
    const serves = { ed25519: "artemis", digest: "artemis" };
    let settle = () => Promise.resolve();
    if (subtle === undefined || subtle === null) {
        place(host, "subtle", createArtemisSubtleCrypto({ random }));
    } else {
        const before = METHODS.map(method => ({ method, descriptor: Object.getOwnPropertyDescriptor(subtle, method), hosted: subtle[method] }));
        const hosted = Object.fromEntries(before.map(each => [each.method, typeof each.hosted === "function" ? each.hosted : undefined]));
        const call = (method, args) => {
            if (hosted[method] === undefined) throw fault("NotSupportedError", "No SubtleCrypto here handles this call to " + method);
            return Reflect.apply(hosted[method], subtle, args);
        };
        // Whether the host has Ed25519 is learned from its own answer, once.
        let hostHasEd25519 = ed25519 === "artemis" || hosted.generateKey === undefined ? false : undefined;
        if (hostHasEd25519 === undefined) serves.ed25519 = "undecided";
        settle = () => {
            if (hostHasEd25519 === undefined) {
                hostHasEd25519 = Promise.resolve().then(() => call("generateKey", [ED25519, false, ["sign", "verify"]])).then(() => true, () => false)
                    .then(answer => {
                        hostHasEd25519 = answer;
                        serves.ed25519 = answer ? "host" : "artemis";
                        return answer;
                    });
            }
            return hostHasEd25519;
        };
        const hostDigest = digestChoice === "auto" && hosted.digest !== undefined;
        serves.digest = hostDigest ? "host" : "artemis";
        // A call the host should judge is never judged here: an algorithm this code cannot read is the host's to refuse.
        const quietly = test => algorithm => { try { return test(algorithm); } catch { return false; } };
        const forEd25519 = quietly(isEd25519), forDigest = quietly(algorithm => !hostDigest && digestName(algorithm) !== undefined);
        const routed = {
            async generateKey(...args) {
                return !forEd25519(args[0]) || await settle() ? call("generateKey", args) : serve("generateKey", args, random);
            },
            async importKey(...args) {
                return !forEd25519(args[2]) || await settle() ? call("importKey", args) : serve("importKey", args);
            },
            async exportKey(...args) {
                return material.has(args[1]) ? serve("exportKey", args) : call("exportKey", args);
            },
            async sign(...args) {
                return material.has(args[1]) ? serve("sign", args) : call("sign", args);
            },
            async verify(...args) {
                return material.has(args[1]) ? serve("verify", args) : call("verify", args);
            },
            async digest(...args) {
                return forDigest(args[0]) ? serve("digest", args) : call("digest", args);
            }
        };
        try {
            for (const { method, descriptor } of before) {
                // A method the host inherits is covered by a property of the object itself, which is not enumerable either.
                Object.defineProperty(subtle, method, { value: routed[method], configurable: true, writable: true, enumerable: false });
                undone.push(() => {
                    if (descriptor === undefined) delete subtle[method];
                    else Object.defineProperty(subtle, method, descriptor);
                });
            }
        } catch (error) {
            // A host whose SubtleCrypto cannot be extended is left exactly as it was.
            undo();
            throw new TypeError("The host's SubtleCrypto does not accept new methods: " + error.message);
        }
    }
    return Object.freeze({
        /** Who serves Ed25519: "artemis", "host", or "undecided" until the host has been asked. */
        get ed25519() { return serves.ed25519; },
        /** Who serves SHA-256 and SHA-512: "artemis" or "host". */
        get digest() { return serves.digest; },
        /** Asks the host, if it has not been asked, and resolves with who serves what. */
        async ready() {
            await settle();
            return { ed25519: serves.ed25519, digest: serves.digest };
        },
        uninstall() { undo(); }
    });
}

module.exports = { createArtemisSubtleCrypto, installArtemisWebCrypto, isArtemisCryptoKey };

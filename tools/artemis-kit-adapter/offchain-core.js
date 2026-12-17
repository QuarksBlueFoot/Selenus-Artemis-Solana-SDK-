"use strict";

const { decodeArtemisAddress, encodeArtemisAddress, tryDecodeArtemisAddress } = require("./address-core.js");
const { verifyArtemisSignature } = require("./keys-core.js");
const { createArtemisTextCodec } = require("./text-core.js");

// Solana off-chain messages: text a key signs that can never be taken for a
// transaction, because it begins with a byte no transaction begins with. The
// message and envelope shapes are Kit's, and so are the bytes.

// "\xffsolana offchain"
const DOMAIN = Uint8Array.of(255, 115, 111, 108, 97, 110, 97, 32, 111, 102, 102, 99, 104, 97, 105, 110);
// What a hardware wallet signs in one piece, preamble included.
const SIGNABLE_BYTES = 1232;
const MAX_TEXT_BYTES = 65535;
const V0_FIXED_BYTES = DOMAIN.length + 1 + 32 + 1 + 1 + 2;
const ARTEMIS_OFFCHAIN_FORMATS = Object.freeze({ restrictedAscii: 0, utf8: 1, utf8Long: 2 });
const utf8 = createArtemisTextCodec("utf8");

class ArtemisOffchainError extends Error {
    constructor(reason, message, details) {
        super(message);
        this.name = "ArtemisOffchainError";
        this.reason = reason;
        if (details) Object.assign(this, details);
    }
}
function fail(reason, message, details) {
    throw new ArtemisOffchainError(reason, message, details);
}
function abortReason(signal) {
    return signal.reason === undefined ? Object.assign(new Error("The operation was aborted"), { name: "AbortError" }) : signal.reason;
}

function keyOf(address, reason, what) {
    const key = tryDecodeArtemisAddress(address);
    return key === null ? fail(reason, what + " must be a 32-byte Base58 address") : key;
}
function compareKeys(a, b) {
    for (let i = 0; i < 32; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
}
function signatoryKeys(message) {
    const list = message.requiredSignatories;
    if (!Array.isArray(list) || list.length < 1 || list.length > 255) {
        fail("invalid-signatories", "An off-chain message names between 1 and 255 signatories");
    }
    return list.map(entry => keyOf(typeof entry === "string" ? entry : entry?.address, "invalid-signatories", "A signatory"));
}
function requireDistinct(keys) {
    const sorted = [...keys].sort(compareKeys);
    for (let i = 1; i < sorted.length; i++) {
        if (compareKeys(sorted[i - 1], sorted[i]) === 0) fail("invalid-signatories", "A signatory is named once");
    }
    return sorted;
}
// The UTF-8 size of the text, or a refusal: empty, not well-formed, or too long.
function textSize(text, limit) {
    if (typeof text !== "string" || text.length === 0) fail("invalid-content", "An off-chain message carries text that is not empty");
    let size;
    try {
        // Three bytes a UTF-16 unit at most, so a longer string cannot fit and is not walked.
        size = text.length > MAX_TEXT_BYTES ? MAX_TEXT_BYTES + 1 : utf8.getSizeFromValue(text);
    } catch {
        return fail("invalid-content", "The text is not well-formed Unicode");
    }
    if (size > limit) fail("too-long", "The text is " + (size > MAX_TEXT_BYTES ? "more than " + MAX_TEXT_BYTES : size) + " bytes and " + limit + " fit", { maxBytes: limit });
    return size;
}
const isRestrictedAscii = text => /^[\x20-\x7e]+$/.test(text);
const signableText = signatories => SIGNABLE_BYTES - V0_FIXED_BYTES - 32 * signatories;
function v0TextSize(format, text, signatories) {
    if (format !== 0 && format !== 1 && format !== 2) fail("invalid-content", "Unknown off-chain message format");
    const size = textSize(text, format === 2 ? MAX_TEXT_BYTES : signableText(signatories));
    if (format === 0 && !isRestrictedAscii(text)) fail("invalid-content", "Restricted ASCII is the characters from space to tilde");
    return size;
}

/** The bytes a signatory signs. */
function encodeArtemisOffchainMessage(message) {
    if (message === null || typeof message !== "object") fail("invalid-message", "Expected an off-chain message");
    if (message.version !== 0 && message.version !== 1) fail("unsupported-version", "Off-chain message versions are 0 and 1");
    let keys = signatoryKeys(message);
    const sorted = requireDistinct(keys), n = keys.length;
    let out, at = DOMAIN.length;
    if (message.version === 0) {
        const domain = keyOf(message.applicationDomain, "invalid-message", "The application domain");
        const content = message.content;
        if (content === null || typeof content !== "object") fail("invalid-content", "A version 0 message carries a format and text");
        const size = v0TextSize(content.format, content.text, n);
        out = new Uint8Array(V0_FIXED_BYTES + 32 * n + size);
        out[at++] = 0;
        out.set(domain, at); at += 32;
        out[at++] = content.format;
        out[at++] = n;
        for (const key of keys) { out.set(key, at); at += 32; }
        out[at++] = size & 255;
        out[at++] = size >>> 8;
        utf8.write(content.text, out, at);
    } else {
        // Version 1 has one order for its signatories, so one set of them has one encoding.
        keys = sorted;
        const size = textSize(message.content, MAX_TEXT_BYTES);
        out = new Uint8Array(DOMAIN.length + 2 + 32 * n + size);
        out[at++] = 1;
        out[at++] = n;
        for (const key of keys) { out.set(key, at); at += 32; }
        utf8.write(message.content, out, at);
    }
    out.set(DOMAIN, 0);
    return out;
}

function decodeText(bytes, at) {
    if (bytes.length - at > MAX_TEXT_BYTES) fail("too-long", "The text is more than " + MAX_TEXT_BYTES + " bytes", { maxBytes: MAX_TEXT_BYTES });
    try {
        return utf8.readRange(bytes, at, bytes.length);
    } catch {
        return fail("malformed", "The text is not well-formed UTF-8");
    }
}
/** Read message bytes whole: every field checked, nothing left over. */
function decodeArtemisOffchainMessage(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected off-chain message bytes");
    if (bytes.length < DOMAIN.length + 2) fail("malformed", "Not an off-chain message");
    for (let i = 0; i < DOMAIN.length; i++) if (bytes[i] !== DOMAIN[i]) fail("malformed", "Not an off-chain message");
    const version = bytes[DOMAIN.length];
    if (version > 1) fail("unsupported-version", "Off-chain message versions are 0 and 1", { version });
    let at = DOMAIN.length + 1, applicationDomain, format;
    if (version === 0) {
        if (bytes.length < at + 34) fail("malformed", "The off-chain message is cut short");
        applicationDomain = encodeArtemisAddress(bytes.subarray(at, at + 32));
        format = bytes[at + 32];
        at += 33;
    }
    const n = bytes[at++];
    if (n === 0) fail("invalid-signatories", "An off-chain message names between 1 and 255 signatories");
    if (bytes.length < at + 32 * n + (version === 0 ? 2 : 0)) fail("malformed", "The off-chain message is cut short");
    const keys = [];
    for (let i = 0; i < n; i++, at += 32) keys.push(bytes.subarray(at, at + 32));
    if (version === 1) {
        for (let i = 1; i < n; i++) {
            const order = compareKeys(keys[i - 1], keys[i]);
            if (order === 0) fail("invalid-signatories", "A signatory is named once");
            if (order > 0) fail("invalid-signatories", "Version 1 signatories are in byte order");
        }
    } else requireDistinct(keys);
    const requiredSignatories = Object.freeze(keys.map(key => Object.freeze({ address: encodeArtemisAddress(key) })));
    if (version === 1) {
        const content = decodeText(bytes, at);
        if (content.length === 0) fail("invalid-content", "An off-chain message carries text that is not empty");
        return Object.freeze({ version, content, requiredSignatories });
    }
    const declared = bytes[at] | (bytes[at + 1] << 8);
    at += 2;
    if (declared !== bytes.length - at) fail("malformed", "The text is not the length the message states");
    const text = decodeText(bytes, at);
    v0TextSize(format, text, n);
    return Object.freeze({ version, applicationDomain, content: Object.freeze({ format, text }), requiredSignatories });
}

/**
 * A message from its text. With an application domain it is version 0, in the
 * smallest format that holds the text; without one it is version 1.
 */
function artemisOffchainMessage(text, options) {
    if (options === null || typeof options !== "object" || !Array.isArray(options.signatories)) {
        throw new TypeError("Expected the signatories of the message");
    }
    const requiredSignatories = Object.freeze(options.signatories.map(entry => typeof entry === "string" ? Object.freeze({ address: entry }) : entry));
    const version = options.version ?? (options.applicationDomain === undefined ? 1 : 0);
    let message;
    if (version === 0) {
        const size = textSize(text, MAX_TEXT_BYTES), fits = size <= signableText(requiredSignatories.length);
        const format = !fits ? 2 : isRestrictedAscii(text) ? 0 : 1;
        message = { version, applicationDomain: options.applicationDomain, requiredSignatories, content: Object.freeze({ format, text }) };
    } else {
        if (options.applicationDomain !== undefined) fail("invalid-message", "Only a version 0 message carries an application domain");
        message = { version, requiredSignatories, content: text };
    }
    encodeArtemisOffchainMessage(message);
    return Object.freeze(message);
}

/** Whether two messages are the same bytes to sign. Version 1 signatories compare as a set. */
function artemisOffchainMessagesEqual(a, b) {
    const x = encodeArtemisOffchainMessage(a), y = encodeArtemisOffchainMessage(b);
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
}

function signatoriesOf(content) {
    return decodeArtemisOffchainMessage(content).requiredSignatories.map(signatory => signatory.address);
}
function requireEnvelope(envelope) {
    if (envelope === null || typeof envelope !== "object" || !(envelope.content instanceof Uint8Array) ||
        envelope.signatures === null || typeof envelope.signatures !== "object") {
        throw new TypeError("Expected an off-chain message envelope with content and signatures");
    }
    return envelope;
}
function signatureOf(value, address) {
    if (!(value instanceof Uint8Array) || value.length !== 64) fail("invalid-signature", "A signature is 64 bytes", { address });
    return value;
}

/** The message bytes with an empty place for each signatory's signature. */
function compileArtemisOffchainMessage(message) {
    const content = encodeArtemisOffchainMessage(message), signatures = {};
    for (const address of signatoriesOf(content)) signatures[address] = null;
    return Object.freeze({ content, signatures: Object.freeze(signatures) });
}

/** Signatures in the message's order, then the message. A missing signature is 64 zero bytes. */
function encodeArtemisOffchainEnvelope(envelope) {
    const { content, signatures } = requireEnvelope(envelope), addresses = signatoriesOf(content);
    const unexpected = Object.keys(signatures).filter(address => !addresses.includes(address));
    const missing = addresses.filter(address => !Object.prototype.hasOwnProperty.call(signatures, address));
    if (unexpected.length || missing.length) {
        fail("signers-mismatch", "The envelope's signatures are not for the message's signatories", { missing, unexpected });
    }
    const out = new Uint8Array(1 + 64 * addresses.length + content.length);
    out[0] = addresses.length;
    addresses.forEach((address, i) => {
        if (signatures[address] != null) out.set(signatureOf(signatures[address], address), 1 + 64 * i);
    });
    out.set(content, 1 + 64 * addresses.length);
    return out;
}

/** Read envelope bytes whole. The message inside is checked as decodeArtemisOffchainMessage checks it. */
function decodeArtemisOffchainEnvelope(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected off-chain message envelope bytes");
    const n = bytes[0];
    if (!n || bytes.length < 1 + 64 * n) fail("malformed", "Not an off-chain message envelope");
    const content = bytes.slice(1 + 64 * n), addresses = signatoriesOf(content);
    if (addresses.length !== n) fail("signers-mismatch", "The envelope holds " + n + " signatures for " + addresses.length + " signatories");
    const signatures = {};
    addresses.forEach((address, i) => {
        const signature = bytes.slice(1 + 64 * i, 65 + 64 * i);
        signatures[address] = signature.every(byte => byte === 0) ? null : signature;
    });
    return Object.freeze({ content, signatures: Object.freeze(signatures) });
}

/**
 * Check every signature against the message bytes and say which are missing
 * or wrong, with the message as those bytes state it. Nothing is awaited.
 */
function verifyArtemisOffchainEnvelope(envelope) {
    const { content, signatures } = requireEnvelope(envelope), message = decodeArtemisOffchainMessage(content);
    const addresses = message.requiredSignatories.map(signatory => signatory.address), missing = [], invalid = [];
    for (const address of addresses) {
        const signature = Object.prototype.hasOwnProperty.call(signatures, address) ? signatures[address] : null;
        if (signature == null) missing.push(address);
        else if (!(signature instanceof Uint8Array) || signature.length !== 64 || !verifyArtemisSignature(address, signature, content)) invalid.push(address);
    }
    const unexpected = Object.keys(signatures).filter(address => !addresses.includes(address));
    return Object.freeze({
        valid: missing.length === 0 && invalid.length === 0 && unexpected.length === 0,
        message, missing: Object.freeze(missing), invalid: Object.freeze(invalid), unexpected: Object.freeze(unexpected)
    });
}

const isKeyPair = signer => signer !== null && typeof signer === "object" && typeof signer.address === "string" && typeof signer.sign === "function";
const isMessageSigner = signer => signer !== null && typeof signer === "object" && typeof signer.address === "string" && typeof signer.signMessages === "function";

/**
 * Add the signatures of these signers: key pairs held here, or message signers
 * such as a wallet. A signature a message signer returns is checked against
 * the message before it is kept, and one for another address is refused.
 */
async function partiallySignArtemisOffchainEnvelope(signers, envelope, config) {
    const { content, signatures } = requireEnvelope(envelope), addresses = signatoriesOf(content);
    if (!Array.isArray(signers)) throw new TypeError("Expected a list of signers");
    const signal = config?.abortSignal;
    if (signal?.aborted) throw abortReason(signal);
    for (const signer of signers) {
        if (!isKeyPair(signer) && !isMessageSigner(signer)) throw new TypeError("Expected a key pair or a message signer");
    }
    const strangers = signers.map(signer => signer.address).filter(address => !addresses.includes(address));
    if (strangers.length) fail("signers-mismatch", "A signer is not a signatory of the message", { unexpected: strangers, expected: addresses });
    const added = {};
    await Promise.all(signers.map(async signer => {
        if (isKeyPair(signer)) {
            added[signer.address] = Uint8Array.from(signatureOf(signer.sign(content), signer.address));
            return;
        }
        const [map] = await signer.signMessages([Object.freeze({ content, signatures })], config);
        if (map === null || typeof map !== "object") fail("invalid-signature", "A message signer returns its signatures by address", { address: signer.address });
        for (const [address, signature] of Object.entries(map)) {
            if (!addresses.includes(address)) fail("signers-mismatch", "A signer returned a signature for an address that is not a signatory", { unexpected: [address], expected: addresses });
            if (!verifyArtemisSignature(address, signatureOf(signature, address), content)) {
                fail("invalid-signature", "A signer returned a signature that is not over this message", { address });
            }
            added[address] = Uint8Array.from(signature);
        }
    }));
    if (signal?.aborted) throw abortReason(signal);
    const next = {};
    for (const address of addresses) {
        // A signature already in the envelope is kept as a copy, and only if it is one.
        const held = Object.prototype.hasOwnProperty.call(signatures, address) ? signatures[address] : null;
        next[address] = added[address] ?? (held == null ? null : Uint8Array.from(signatureOf(held, address)));
    }
    return Object.freeze({ content, signatures: Object.freeze(next) });
}

/** As partiallySignArtemisOffchainEnvelope, and every signatory must have signed by the end. */
async function signArtemisOffchainEnvelope(signers, envelope, config) {
    const signed = await partiallySignArtemisOffchainEnvelope(signers, envelope, config);
    const missing = Object.keys(signed.signatures).filter(address => signed.signatures[address] === null);
    if (missing.length) fail("not-signed", "The message is missing signatures", { missing });
    return signed;
}

/** Compile a message and sign it with the signers among its signatories. Every signatory must be one. */
function signArtemisOffchainMessage(message, config) {
    try {
        const envelope = compileArtemisOffchainMessage(message);
        return signArtemisOffchainEnvelope(message.requiredSignatories.filter(entry => isKeyPair(entry) || isMessageSigner(entry)), envelope, config);
    } catch (error) {
        return Promise.reject(error);
    }
}

module.exports = { ARTEMIS_OFFCHAIN_FORMATS, artemisOffchainMessage, artemisOffchainMessagesEqual, encodeArtemisOffchainMessage, decodeArtemisOffchainMessage, compileArtemisOffchainMessage, encodeArtemisOffchainEnvelope, decodeArtemisOffchainEnvelope, partiallySignArtemisOffchainEnvelope, signArtemisOffchainEnvelope, signArtemisOffchainMessage, verifyArtemisOffchainEnvelope, ArtemisOffchainError };

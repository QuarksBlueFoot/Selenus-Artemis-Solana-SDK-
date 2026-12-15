"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ARTEMIS_OFFCHAIN_FORMATS, artemisOffchainMessage, artemisOffchainMessagesEqual, encodeArtemisOffchainMessage, decodeArtemisOffchainMessage,
    compileArtemisOffchainMessage, encodeArtemisOffchainEnvelope, decodeArtemisOffchainEnvelope, partiallySignArtemisOffchainEnvelope,
    signArtemisOffchainEnvelope, signArtemisOffchainMessage, verifyArtemisOffchainEnvelope, ArtemisOffchainError } = require("./offchain-core.js");
const { createArtemisKeyPair, verifyArtemisSignature } = require("./keys-core.js");
const { createArtemisKeyPairSigner } = require("./signers-core.js");
const { decodeArtemisAddress, encodeArtemisAddress } = require("./address-core.js");
const { LegacyAbortController, isAbortError } = require("./legacy-abort.cjs");

// Test keys only: seeds are one repeated byte.
const pair = n => createArtemisKeyPair(new Uint8Array(32).fill(n));
const alice = pair(1), bob = pair(2), carol = pair(3);
const key = n => encodeArtemisAddress(Uint8Array.from({ length: 32 }, (_, i) => i === 0 ? n : 7));
const domain = key(200);
const text = value => Array.from(new TextEncoder().encode(value));
const char = String.fromCharCode;
const DOMAIN = [255, ...text("solana offchain")];
// The wire layouts written out by hand, apart from the code under test.
const wireV0 = (applicationDomain, format, signatories, body) => Uint8Array.from([...DOMAIN, 0, ...decodeArtemisAddress(applicationDomain), format,
    signatories.length, ...signatories.flatMap(address => [...decodeArtemisAddress(address)]), body.length & 255, body.length >>> 8, ...body]);
const wireV1 = (signatories, body) => Uint8Array.from([...DOMAIN, 1, signatories.length, ...signatories.flatMap(address => [...decodeArtemisAddress(address)]), ...body]);
const byBytes = (a, b) => { const x = decodeArtemisAddress(a), y = decodeArtemisAddress(b); for (let i = 0; i < 32; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
const refuses = (run, reason) => assert.throws(run, error => error instanceof ArtemisOffchainError && error.reason === reason, reason);
const v0 = (format, body, signatories = [key(9), key(3)]) => ({ version: 0, applicationDomain: domain, content: { format, text: body },
    requiredSignatories: signatories.map(address => ({ address })) });
const v1 = (body, signatories = [key(9), key(3)]) => ({ version: 1, content: body, requiredSignatories: signatories.map(address => ({ address })) });
const textOf = message => message.version === 1 ? message.content : message.content.text;

test("both versions are written as the layouts state and read back as Kit's message shapes", () => {
    for (const [format, body] of [[0, "Sign in to example.org"], [1, "Zolc gesla jazn " + char(0x17c, 0xf3) + " " + char(0xd83d, 0xde00)], [2, "long form " + char(0x2014) + " " + char(0xfc)]]) {
        const message = v0(format, body), bytes = encodeArtemisOffchainMessage(message);
        assert.deepEqual(bytes, wireV0(domain, format, [key(9), key(3)], text(body)));
        const read = decodeArtemisOffchainMessage(bytes);
        assert.deepEqual(read, message);
        assert.deepEqual(Object.keys(read), ["version", "applicationDomain", "content", "requiredSignatories"]);
        assert.ok(Object.isFrozen(read) && Object.isFrozen(read.content) && Object.isFrozen(read.requiredSignatories) && Object.isFrozen(read.requiredSignatories[0]));
    }
    // The text length is two bytes, low byte first.
    for (const size of [255, 256, 300, 1147, 4660, 65535]) {
        const long = "k".repeat(size), written = encodeArtemisOffchainMessage(v0(2, long, [key(9)]));
        assert.deepEqual(written, wireV0(domain, 2, [key(9)], text(long)));
        assert.deepEqual([written[83], written[84]], [size & 255, size >>> 8]);
        assert.equal(decodeArtemisOffchainMessage(written).content.text, long);
    }
    // Version 0 keeps the order given; version 1 has one order, by key bytes.
    const body = "h" + char(0xe9) + "llo";
    const bytes = encodeArtemisOffchainMessage(v1(body, [key(9), key(3), key(5)]));
    assert.deepEqual(bytes, wireV1([key(3), key(5), key(9)], text(body)));
    const read = decodeArtemisOffchainMessage(bytes);
    assert.deepEqual(read, v1(body, [key(3), key(5), key(9)]));
    assert.deepEqual(Object.keys(read), ["version", "content", "requiredSignatories"]);
    assert.ok(Object.isFrozen(read) && Object.isFrozen(read.requiredSignatories));
    assert.equal(bytes[0], 255);
    assert.deepEqual(ARTEMIS_OFFCHAIN_FORMATS, { restrictedAscii: 0, utf8: 1, utf8Long: 2 });
    // A signatory may be given as an object that carries more than its address.
    assert.deepEqual(encodeArtemisOffchainMessage({ version: 1, content: "x", requiredSignatories: [alice] }), wireV1([alice.address], text("x")));
});

test("signatories are between 1 and 255, each named once, and version 1 reads them only in byte order", () => {
    const wide = Array.from({ length: 256 }, (_, i) => encodeArtemisAddress(Uint8Array.from({ length: 32 }, (_, at) => at < 2 ? (i >>> (8 * at)) & 255 : 1)));
    for (const make of [list => v0(0, "x", list), list => v1("x", list)]) {
        refuses(() => encodeArtemisOffchainMessage(make([])), "invalid-signatories");
        refuses(() => encodeArtemisOffchainMessage(make([key(3), key(3)])), "invalid-signatories");
        refuses(() => encodeArtemisOffchainMessage(make([key(3), "not an address"])), "invalid-signatories");
        refuses(() => encodeArtemisOffchainMessage({ ...make([key(3)]), requiredSignatories: [{}] }), "invalid-signatories");
        refuses(() => encodeArtemisOffchainMessage({ ...make([key(3)]), requiredSignatories: [null] }), "invalid-signatories");
        refuses(() => encodeArtemisOffchainMessage({ ...make([key(3)]), requiredSignatories: "none" }), "invalid-signatories");
        refuses(() => encodeArtemisOffchainMessage(make(wide)), "invalid-signatories");
    }
    const many = wide.slice(0, 255);
    assert.equal(decodeArtemisOffchainMessage(encodeArtemisOffchainMessage(v1("x", many))).requiredSignatories.length, 255);
    assert.equal(decodeArtemisOffchainMessage(encodeArtemisOffchainMessage(v0(2, "x", many))).requiredSignatories.length, 255);
    refuses(() => decodeArtemisOffchainMessage(wireV1([key(5), key(3)], text("x"))), "invalid-signatories");
    refuses(() => decodeArtemisOffchainMessage(wireV1([key(3), key(3)], text("x"))), "invalid-signatories");
    refuses(() => decodeArtemisOffchainMessage(wireV1([], text("x"))), "invalid-signatories");
    refuses(() => decodeArtemisOffchainMessage(wireV0(domain, 0, [key(3), key(3)], text("x"))), "invalid-signatories");
    refuses(() => decodeArtemisOffchainMessage(wireV0(domain, 0, [], text("x"))), "invalid-signatories");
    assert.deepEqual(decodeArtemisOffchainMessage(wireV0(domain, 0, [key(5), key(3)], text("x"))).requiredSignatories, [{ address: key(5) }, { address: key(3) }]);
    // Keys that differ only in their last byte are still ordered by bytes, not by their Base58 text.
    const late = n => encodeArtemisAddress(Uint8Array.from({ length: 32 }, (_, i) => i === 31 ? n : 0));
    assert.deepEqual(decodeArtemisOffchainMessage(encodeArtemisOffchainMessage(v1("x", [late(200), late(2), late(58)]))).requiredSignatories.map(s => s.address), [late(2), late(58), late(200)]);
});

test("text is never empty, strict UTF-8, and held to the format's limit", () => {
    for (const make of [body => v0(0, body), body => v0(1, body), body => v0(2, body), body => v1(body)]) {
        refuses(() => encodeArtemisOffchainMessage(make("")), "invalid-content");
        refuses(() => encodeArtemisOffchainMessage(make(7)), "invalid-content");
    }
    const marked = char(0xfeff) + "a" + char(0) + "b";
    for (const make of [body => v0(1, body), body => v0(2, body), body => v1(body)]) {
        refuses(() => encodeArtemisOffchainMessage(make("a" + char(0xd800) + "b")), "invalid-content");
        refuses(() => encodeArtemisOffchainMessage(make(char(0xdc00))), "invalid-content");
        // A byte order mark and a NUL are characters like any other.
        assert.equal(textOf(decodeArtemisOffchainMessage(encodeArtemisOffchainMessage(make(marked)))), marked);
    }
    // Restricted ASCII is space to tilde: no line break, no DEL, nothing above.
    for (const body of ["a" + char(10) + "b", "tab" + char(9) + "here", "del" + char(0x7f), char(0xe9), char(0x1f)]) {
        refuses(() => encodeArtemisOffchainMessage(v0(0, body)), "invalid-content");
    }
    assert.equal(decodeArtemisOffchainMessage(encodeArtemisOffchainMessage(v0(0, " ~"))).content.text, " ~");
    refuses(() => encodeArtemisOffchainMessage(v0(3, "x")), "invalid-content");
    refuses(() => encodeArtemisOffchainMessage(v0("0", "x")), "invalid-content");
    refuses(() => encodeArtemisOffchainMessage({ ...v0(0, "x"), content: "x" }), "invalid-content");
    refuses(() => encodeArtemisOffchainMessage({ ...v0(0, "x"), applicationDomain: "nope" }), "invalid-message");
    refuses(() => encodeArtemisOffchainMessage(null), "invalid-message");
    for (const version of [2, "1", undefined]) refuses(() => encodeArtemisOffchainMessage({ ...v1("x"), version }), "unsupported-version");

    // Formats 0 and 1 keep the whole message within 1,232 bytes: 53 fixed bytes and 32 a signatory.
    for (const signatories of [1, 2, 5]) {
        const list = Array.from({ length: signatories }, (_, i) => key(i + 1)), room = 1232 - 53 - 32 * signatories;
        for (const format of [0, 1]) {
            assert.equal(encodeArtemisOffchainMessage(v0(format, "a".repeat(room), list)).length, 1232);
            assert.throws(() => encodeArtemisOffchainMessage(v0(format, "a".repeat(room + 1), list)), error => error.reason === "too-long" && error.maxBytes === room);
        }
        // Bytes count, not characters.
        refuses(() => encodeArtemisOffchainMessage(v0(1, char(0xe9).repeat((room >> 1) + 1), list)), "too-long");
        refuses(() => decodeArtemisOffchainMessage(wireV0(domain, 1, list, text("a".repeat(room + 1)))), "too-long");
    }
    const euro = char(0x20ac);
    assert.equal(encodeArtemisOffchainMessage(v0(2, "a".repeat(65535), [key(1)])).length, 53 + 32 + 65535);
    assert.throws(() => encodeArtemisOffchainMessage(v0(2, "a".repeat(65536), [key(1)])), error => error.reason === "too-long" && error.maxBytes === 65535);
    refuses(() => encodeArtemisOffchainMessage(v0(2, euro.repeat(21846), [key(1)])), "too-long");
    assert.equal(encodeArtemisOffchainMessage(v1(euro.repeat(21845), [key(1)])).length, 18 + 32 + 65535);
    refuses(() => encodeArtemisOffchainMessage(v1(euro.repeat(21846), [key(1)])), "too-long");
    refuses(() => encodeArtemisOffchainMessage(v1("a".repeat(200000), [key(1)])), "too-long");
    refuses(() => decodeArtemisOffchainMessage(wireV1([key(1)], new Array(65536).fill(97))), "too-long");
    assert.equal(decodeArtemisOffchainMessage(wireV1([key(1)], new Array(65535).fill(97))).content.length, 65535);
});

test("bytes that are not a whole, well-formed message are refused wherever they are cut or changed", () => {
    assert.throws(() => decodeArtemisOffchainMessage("text"), TypeError);
    assert.throws(() => decodeArtemisOffchainMessage([255]), TypeError);
    const accented = "h" + char(0xe9) + "llo";
    const samples = [encodeArtemisOffchainMessage(v0(0, "hello")), encodeArtemisOffchainMessage(v0(1, accented)), encodeArtemisOffchainMessage(v1(accented))];
    for (const bytes of samples) {
        // A version 1 message has no length of its own: cut inside its text and a shorter text may remain.
        const textStart = bytes[16] === 1 ? 18 + 64 : bytes.length;
        for (let cut = 0; cut < bytes.length; cut++) {
            if (cut <= textStart) { assert.throws(() => decodeArtemisOffchainMessage(bytes.subarray(0, cut)), ArtemisOffchainError, "cut at " + cut); continue; }
            let shorter;
            try { shorter = decodeArtemisOffchainMessage(bytes.subarray(0, cut)).content; } catch (error) { assert.equal(error.reason, "malformed", "cut at " + cut); continue; }
            assert.ok(shorter.length > 0 && shorter.length < accented.length && accented.startsWith(shorter), "cut at " + cut);
        }
        for (let at = 0; at < 16; at++) {
            const changed = Uint8Array.from(bytes); changed[at] ^= 1;
            refuses(() => decodeArtemisOffchainMessage(changed), "malformed");
        }
        const version = Uint8Array.from(bytes); version[16] = 2;
        assert.throws(() => decodeArtemisOffchainMessage(version), error => error.reason === "unsupported-version" && error.version === 2);
    }
    const [ascii] = samples;
    refuses(() => decodeArtemisOffchainMessage(Uint8Array.from([...ascii, 33])), "malformed");
    const format = Uint8Array.from(ascii); format[49] = 3;
    refuses(() => decodeArtemisOffchainMessage(format), "invalid-content");
    // The stated length is the text's, exactly: neither more nor less.
    for (const delta of [-1, 1]) {
        const stated = Uint8Array.from(ascii); stated[51 + 64] += delta;
        refuses(() => decodeArtemisOffchainMessage(stated), "malformed");
    }
    const high = Uint8Array.from(ascii); high[51 + 65] = 1;
    refuses(() => decodeArtemisOffchainMessage(high), "malformed");
    // Text that only a lenient decoder would take: a stray continuation byte, an overlong slash, an encoded surrogate, a cut sequence.
    for (const body of [[0x80], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0x61, 0xe2, 0x82]]) {
        refuses(() => decodeArtemisOffchainMessage(wireV1([key(1)], body)), "malformed");
        refuses(() => decodeArtemisOffchainMessage(wireV0(domain, 2, [key(1)], body)), "malformed");
    }
    refuses(() => decodeArtemisOffchainMessage(wireV0(domain, 0, [key(1)], text(char(0xe9)))), "invalid-content");
    refuses(() => decodeArtemisOffchainMessage(wireV1([key(1)], [])), "invalid-content");
    refuses(() => decodeArtemisOffchainMessage(wireV0(domain, 0, [key(1)], [])), "invalid-content");
});

test("a message is built from its text in the smallest form that holds it", () => {
    const of = (body, options) => artemisOffchainMessage(body, { signatories: [alice.address], ...options });
    assert.deepEqual(of("hello"), { version: 1, content: "hello", requiredSignatories: [{ address: alice.address }] });
    assert.deepEqual(of("hello", { applicationDomain: domain }).content, { format: 0, text: "hello" });
    assert.deepEqual(of(char(0xe9), { applicationDomain: domain }).content, { format: 1, text: char(0xe9) });
    assert.equal(of("line" + char(10) + "break", { applicationDomain: domain }).content.format, 1);
    const room = 1232 - 53 - 32;
    assert.equal(of("a".repeat(room), { applicationDomain: domain }).content.format, 0);
    assert.equal(of("a".repeat(room + 1), { applicationDomain: domain }).content.format, 2);
    assert.equal(of(char(0xe9).repeat(room >> 1), { applicationDomain: domain }).content.format, 1);
    assert.equal(of(char(0xe9).repeat((room >> 1) + 1), { applicationDomain: domain }).content.format, 2);
    assert.equal(of("x", { applicationDomain: domain }).version, 0);
    assert.ok(Object.isFrozen(of("x")) && Object.isFrozen(of("x").requiredSignatories));
    // Signers stay in the message, so it can be signed as it stands.
    assert.equal(artemisOffchainMessage("x", { signatories: [alice] }).requiredSignatories[0], alice);
    refuses(() => of(""), "invalid-content");
    refuses(() => of("a".repeat(65536), { applicationDomain: domain }), "too-long");
    refuses(() => of("x", { applicationDomain: domain, version: 1 }), "invalid-message");
    refuses(() => of("x", { version: 0 }), "invalid-message");
    refuses(() => of("x", { version: 2 }), "unsupported-version");
    refuses(() => artemisOffchainMessage("x", { signatories: [] }), "invalid-signatories");
    assert.throws(() => artemisOffchainMessage("x"), TypeError);
    assert.throws(() => artemisOffchainMessage("x", { signatories: alice.address }), TypeError);

    assert.equal(artemisOffchainMessagesEqual(v1("x", [key(3), key(9)]), v1("x", [key(9), key(3)])), true);
    assert.equal(artemisOffchainMessagesEqual(v1("x"), v1("y")), false);
    assert.equal(artemisOffchainMessagesEqual(v1("x"), v1("xy")), false);
    assert.equal(artemisOffchainMessagesEqual(v1("x", [key(3)]), v1("x", [key(4)])), false);
    assert.equal(artemisOffchainMessagesEqual(v0(0, "x", [key(3), key(9)]), v0(0, "x", [key(9), key(3)])), false);
    assert.equal(artemisOffchainMessagesEqual(v0(0, "x"), v0(1, "x")), false);
    assert.equal(artemisOffchainMessagesEqual(v0(0, "x"), v0(0, "x")), true);
});

test("an envelope is the signatures in the message's order and then the message", () => {
    const message = v1("sign me", [bob.address, alice.address]), envelope = compileArtemisOffchainMessage(message);
    const order = [alice.address, bob.address].sort(byBytes);
    assert.deepEqual(Object.keys(envelope.signatures), order);
    assert.deepEqual(Object.values(envelope.signatures), [null, null]);
    assert.ok(Object.isFrozen(envelope) && Object.isFrozen(envelope.signatures));
    assert.deepEqual(envelope.content, encodeArtemisOffchainMessage(message));
    const signature = alice.sign(envelope.content), half = { content: envelope.content, signatures: { ...envelope.signatures, [alice.address]: signature } };
    const wire = encodeArtemisOffchainEnvelope(half);
    const expected = new Uint8Array(1 + 128 + envelope.content.length);
    expected[0] = 2; expected.set(signature, 1 + 64 * order.indexOf(alice.address)); expected.set(envelope.content, 129);
    assert.deepEqual(wire, expected);
    const read = decodeArtemisOffchainEnvelope(wire);
    assert.deepEqual(read, half);
    assert.ok(Object.isFrozen(read) && Object.isFrozen(read.signatures));
    // The bytes read are copies: changing the input afterwards changes nothing that was returned.
    wire.fill(0);
    assert.deepEqual(read.signatures[alice.address], signature);
    assert.deepEqual(decodeArtemisOffchainMessage(read.content), v1("sign me", order));
    // Version 0 keeps the caller's order.
    assert.deepEqual(Object.keys(compileArtemisOffchainMessage(v0(0, "x", [bob.address, alice.address])).signatures), [bob.address, alice.address]);

    refuses(() => encodeArtemisOffchainEnvelope({ content: envelope.content, signatures: { [alice.address]: null } }), "signers-mismatch");
    assert.throws(() => encodeArtemisOffchainEnvelope({ content: envelope.content, signatures: { ...envelope.signatures, [carol.address]: null } }),
        error => error.reason === "signers-mismatch" && error.unexpected[0] === carol.address && error.missing.length === 0);
    refuses(() => encodeArtemisOffchainEnvelope({ content: envelope.content, signatures: { ...envelope.signatures, [alice.address]: new Uint8Array(63) } }), "invalid-signature");
    refuses(() => encodeArtemisOffchainEnvelope({ content: envelope.content, signatures: { ...envelope.signatures, [alice.address]: [...signature] } }), "invalid-signature");
    refuses(() => encodeArtemisOffchainEnvelope({ content: Uint8Array.of(1, 2, 3), signatures: {} }), "malformed");
    assert.throws(() => encodeArtemisOffchainEnvelope({ content: [1], signatures: {} }), TypeError);
    assert.throws(() => encodeArtemisOffchainEnvelope({ content: envelope.content }), TypeError);
    assert.throws(() => decodeArtemisOffchainEnvelope("bytes"), TypeError);
    refuses(() => decodeArtemisOffchainEnvelope(new Uint8Array(0)), "malformed");
    refuses(() => decodeArtemisOffchainEnvelope(Uint8Array.of(0, ...envelope.content)), "malformed");
    refuses(() => decodeArtemisOffchainEnvelope(expected.subarray(0, 100)), "malformed");
    // One signature for two signatories, and three for two.
    refuses(() => decodeArtemisOffchainEnvelope(Uint8Array.from([1, ...new Uint8Array(64), ...envelope.content])), "signers-mismatch");
    refuses(() => decodeArtemisOffchainEnvelope(Uint8Array.from([3, ...new Uint8Array(192), ...envelope.content])), "signers-mismatch");
    // The message inside is read whole, not only its signatories.
    refuses(() => decodeArtemisOffchainEnvelope(Uint8Array.from([1, ...new Uint8Array(64), ...wireV1([alice.address], [0xc0, 0xaf])])), "malformed");
});

test("key pairs and message signers sign, and only signatures over this message by its signatories are kept", async () => {
    const body = "Sign in to example.org" + char(10) + "Nonce: 8f3a";
    const message = v1(body, [alice.address, bob.address]), envelope = compileArtemisOffchainMessage(message);
    const half = await partiallySignArtemisOffchainEnvelope([alice], envelope);
    assert.deepEqual(half.signatures[alice.address], alice.sign(envelope.content));
    assert.equal(half.signatures[bob.address], null);
    assert.ok(Object.isFrozen(half) && Object.isFrozen(half.signatures));
    assert.equal(envelope.signatures[alice.address], null);
    await assert.rejects(signArtemisOffchainEnvelope([alice], envelope), error => error.reason === "not-signed" && error.missing[0] === bob.address && error.missing.length === 1);
    assert.deepEqual(Object.values((await partiallySignArtemisOffchainEnvelope([], envelope)).signatures), [null, null]);

    // Kit's message signer shape: createArtemisKeyPairSigner, or a wallet.
    const full = await signArtemisOffchainEnvelope([createArtemisKeyPairSigner(bob)], half);
    assert.deepEqual(full.signatures[bob.address], bob.sign(envelope.content));
    assert.deepEqual(full.signatures[alice.address], half.signatures[alice.address]);
    assert.deepEqual(await signArtemisOffchainEnvelope([alice, bob], envelope), full);
    assert.ok(verifyArtemisSignature(alice.address, full.signatures[alice.address], full.content));
    // The signer is handed the envelope as it stands and the caller's config.
    const seen = [], config = { abortSignal: new LegacyAbortController().signal };
    const watching = { address: bob.address, async signMessages(messages, given) { seen.push(messages, given); return [{ [bob.address]: bob.sign(messages[0].content) }]; } };
    assert.deepEqual(await signArtemisOffchainEnvelope([watching], half, config), full);
    assert.equal(seen[0].length, 1);
    assert.deepEqual(seen[0][0], half);
    assert.equal(seen[1], config);
    // A signature is copied, so a signer that reuses its buffer cannot change an envelope later.
    const reused = new Uint8Array(64);
    const recycling = { address: bob.address, sign(bytes) { reused.set(bob.sign(bytes)); return reused; } };
    const kept = await signArtemisOffchainEnvelope([recycling], half);
    reused.fill(0);
    assert.deepEqual(kept.signatures[bob.address], bob.sign(envelope.content));

    // A signer that is not a signatory is refused before anyone is asked to sign.
    let asked = 0;
    const counting = { address: alice.address, sign(bytes) { asked++; return alice.sign(bytes); } };
    await assert.rejects(partiallySignArtemisOffchainEnvelope([counting, carol], envelope),
        error => error.reason === "signers-mismatch" && error.unexpected[0] === carol.address && error.expected.length === 2);
    assert.equal(asked, 0);
    // A wallet that signs something else, answers for someone else, or answers with the wrong thing.
    const wallet = answer => ({ address: bob.address, signMessages: async messages => answer(messages[0]) });
    await assert.rejects(signArtemisOffchainEnvelope([wallet(() => [{ [bob.address]: bob.sign(Uint8Array.of(1, 2, 3)) }])], half), error => error.reason === "invalid-signature" && error.address === bob.address);
    await assert.rejects(signArtemisOffchainEnvelope([wallet(m => [{ [bob.address]: alice.sign(m.content) }])], half), error => error.reason === "invalid-signature");
    await assert.rejects(signArtemisOffchainEnvelope([wallet(m => [{ [carol.address]: carol.sign(m.content) }])], half), error => error.reason === "signers-mismatch" && error.unexpected[0] === carol.address);
    await assert.rejects(signArtemisOffchainEnvelope([wallet(() => [{ [bob.address]: new Uint8Array(63) }])], half), error => error.reason === "invalid-signature");
    await assert.rejects(signArtemisOffchainEnvelope([wallet(() => [null])], half), error => error.reason === "invalid-signature");
    await assert.rejects(signArtemisOffchainEnvelope([wallet(() => [{}])], half), error => error.reason === "not-signed");
    await assert.rejects(signArtemisOffchainEnvelope([{ address: bob.address, sign: () => new Uint8Array(10) }], half), error => error.reason === "invalid-signature");
    // A wallet may answer for the other signatory too, when the signature is right.
    assert.deepEqual(await signArtemisOffchainEnvelope([wallet(m => [{ [bob.address]: bob.sign(m.content), [alice.address]: alice.sign(m.content) }])], envelope), full);
    // What the envelope already holds is kept only if it is a signature, and as a copy.
    await assert.rejects(signArtemisOffchainEnvelope([alice], { content: envelope.content, signatures: { ...envelope.signatures, [bob.address]: "signed" } }), error => error.reason === "invalid-signature" && error.address === bob.address);
    await assert.rejects(signArtemisOffchainEnvelope([alice], { content: envelope.content, signatures: Object.create({ [bob.address]: full.signatures[bob.address] }) }), error => error.reason === "not-signed");
    const lent = Uint8Array.from(full.signatures[bob.address]);
    const borrowed = await signArtemisOffchainEnvelope([alice], { content: envelope.content, signatures: { [bob.address]: lent } });
    lent.fill(0);
    assert.deepEqual(borrowed, full);
    await assert.rejects(partiallySignArtemisOffchainEnvelope([{ address: bob.address }], envelope), TypeError);
    await assert.rejects(partiallySignArtemisOffchainEnvelope(alice, envelope), TypeError);
    await assert.rejects(partiallySignArtemisOffchainEnvelope([alice], { content: envelope.content }), TypeError);
    await assert.rejects(partiallySignArtemisOffchainEnvelope([alice], { content: Uint8Array.of(9), signatures: {} }), error => error.reason === "malformed");

    // Cancelled before, and cancelled while a wallet is deciding. React Native's signal carries no reason.
    for (const Controller of [AbortController, LegacyAbortController]) {
        const before = new Controller(); before.abort();
        let reached = 0;
        const waiting = { address: alice.address, sign(bytes) { reached++; return alice.sign(bytes); } };
        await assert.rejects(partiallySignArtemisOffchainEnvelope([waiting], envelope, { abortSignal: before.signal }), isAbortError);
        assert.equal(reached, 0);
        const during = new Controller();
        const slow = { address: bob.address, async signMessages(messages) { during.abort(); return [{ [bob.address]: bob.sign(messages[0].content) }]; } };
        await assert.rejects(partiallySignArtemisOffchainEnvelope([slow], envelope, { abortSignal: during.signal }), isAbortError);
    }

    // Signers named in the message sign it in one call.
    const ready = artemisOffchainMessage(body, { signatories: [alice, createArtemisKeyPairSigner(bob)] });
    assert.deepEqual(await signArtemisOffchainMessage(ready), full);
    await assert.rejects(signArtemisOffchainMessage(artemisOffchainMessage("x", { signatories: [alice, bob.address] })), error => error.reason === "not-signed" && error.missing[0] === bob.address);
    await assert.rejects(signArtemisOffchainMessage({ version: 1, content: "", requiredSignatories: [alice] }), error => error.reason === "invalid-content");
    const zero = await signArtemisOffchainMessage(artemisOffchainMessage("hello", { signatories: [carol], applicationDomain: domain }));
    assert.equal(verifyArtemisOffchainEnvelope(zero).valid, true);
});

test("verification reports who has not signed and whose signature is wrong, from the bytes that were signed", async () => {
    const message = v0(1, "Zgoda na regulamin " + char(0x2713), [alice.address, bob.address, carol.address]);
    const full = await signArtemisOffchainEnvelope([alice, bob, carol], compileArtemisOffchainMessage(message));
    const report = verifyArtemisOffchainEnvelope(full);
    assert.deepEqual(report, { valid: true, message, missing: [], invalid: [], unexpected: [] });
    assert.ok(Object.isFrozen(report) && Object.isFrozen(report.missing) && Object.isFrozen(report.message));
    assert.deepEqual(verifyArtemisOffchainEnvelope(decodeArtemisOffchainEnvelope(encodeArtemisOffchainEnvelope(full))), report);

    const flipped = Uint8Array.from(full.signatures[bob.address]); flipped[5] ^= 1;
    const tampered = { content: full.content, signatures: { ...full.signatures, [bob.address]: flipped, [carol.address]: null } };
    assert.deepEqual(verifyArtemisOffchainEnvelope(tampered), { valid: false, message, missing: [carol.address], invalid: [bob.address], unexpected: [] });
    const unsigned = verifyArtemisOffchainEnvelope({ content: full.content, signatures: { ...full.signatures, [carol.address]: null } });
    assert.deepEqual([unsigned.valid, unsigned.missing, unsigned.invalid], [false, [carol.address], []]);
    // Someone else's signature in a signatory's place, and signatures over other text.
    assert.deepEqual(verifyArtemisOffchainEnvelope({ content: full.content, signatures: { ...full.signatures, [alice.address]: full.signatures[bob.address] } }).invalid, [alice.address]);
    const other = encodeArtemisOffchainMessage({ ...message, content: { format: 1, text: "Zgoda na regulamin " + char(0x2717) } });
    assert.deepEqual(verifyArtemisOffchainEnvelope({ content: other, signatures: full.signatures }).invalid, [alice.address, bob.address, carol.address]);
    // A place that is absent or holds the wrong thing, and a place for a stranger.
    const { [alice.address]: dropped, ...rest } = full.signatures;
    assert.deepEqual(verifyArtemisOffchainEnvelope({ content: full.content, signatures: rest }).missing, [alice.address]);
    assert.deepEqual(verifyArtemisOffchainEnvelope({ content: full.content, signatures: { ...full.signatures, [bob.address]: new Uint8Array(63) } }).invalid, [bob.address]);
    assert.deepEqual(verifyArtemisOffchainEnvelope({ content: full.content, signatures: { ...full.signatures, [bob.address]: "sig" } }).invalid, [bob.address]);
    const extra = verifyArtemisOffchainEnvelope({ content: full.content, signatures: { ...full.signatures, [key(77)]: dropped } });
    assert.deepEqual([extra.valid, extra.missing, extra.invalid, extra.unexpected], [false, [], [], [key(77)]]);
    // A name on the prototype is not a signature.
    assert.equal(verifyArtemisOffchainEnvelope({ content: full.content, signatures: Object.create(full.signatures) }).missing.length, 3);
    refuses(() => verifyArtemisOffchainEnvelope({ content: Uint8Array.of(255, 1), signatures: {} }), "malformed");
    assert.throws(() => verifyArtemisOffchainEnvelope({ content: full.content }), TypeError);
    assert.throws(() => verifyArtemisOffchainEnvelope(null), TypeError);
});

test("generated messages round-trip, and no damaged byte string is read as a message it is not", () => {
    let state = 0x0ffc4a1;
    const next = n => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 12) % n;
    const glyphs = ["a", "Z", " ", "~", char(0xe9), char(0x20ac), char(0xd83d, 0xde00), char(10), char(0)];
    let read = 0, refused = 0;
    for (let round = 0; round < 1500; round++) {
        const signatories = Array.from({ length: 1 + next(4) }, (_, i) => encodeArtemisAddress(Uint8Array.from({ length: 32 }, (_, at) => at === 0 ? i : next(256))));
        let body = "";
        for (let i = 1 + next(40); i > 0; i--) body += glyphs[next(glyphs.length)];
        const format = /^[ -~]+$/.test(body) ? next(3) : 1 + next(2);
        const message = next(2) ? v1(body, signatories) : v0(format, body, signatories);
        const bytes = encodeArtemisOffchainMessage(message), back = decodeArtemisOffchainMessage(bytes);
        assert.deepEqual(encodeArtemisOffchainMessage(back), bytes);
        assert.equal(artemisOffchainMessagesEqual(back, message), true);
        assert.equal(textOf(back), body);
        const envelope = compileArtemisOffchainMessage(message);
        assert.deepEqual(decodeArtemisOffchainEnvelope(encodeArtemisOffchainEnvelope(envelope)), envelope);
        // One changed bit: refused as an Artemis error, or a different message that writes back as exactly those bytes.
        const damaged = Uint8Array.from(bytes);
        damaged[next(damaged.length)] ^= 1 << next(8);
        let other;
        try { other = decodeArtemisOffchainMessage(damaged); } catch (error) { assert.ok(error instanceof ArtemisOffchainError, String(error)); refused++; continue; }
        assert.deepEqual(encodeArtemisOffchainMessage(other), damaged);
        read++;
    }
    // Most bits belong to a key or to the text, where a change is simply another message.
    assert.ok(read > 500 && refused > 100, read + " read, " + refused + " refused");
});

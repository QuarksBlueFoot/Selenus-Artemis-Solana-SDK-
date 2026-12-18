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

// The twelve cases of "Taming the many EdDSAs" (Chalkias, Garillot, Nikolaenko;
// github.com/novifinancial/ed25519-speccheck, Apache-2.0), as message, key, signature.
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
// Signatures made with the scalar itself for a key that is an ordinary key plus
// the point of order eight taken `key` times, and a nonce that is an ordinary
// nonce plus that point taken `nonce` times. S*B - k*A is then the ordinary
// nonce less k * key times the point of order eight, which is R exactly when
// nonce + k * key is a multiple of eight. keys.contract.cjs makes hundreds of
// these with bigint; these fourteen are here for engines without it.
const mixed = [
    ["6d6573736167652030", "30ca8c86eed8cb1afa5889bd966cd58650840cb753c4db68389298e8d9f4f7cb", "3a5aaa13b48b637e642eaf2685adb2c550c1b7b35e0fe39492e1d2a51f5e9e5018b5f709fd98e2f9984d517267c5e436633261c63dda9ef6fcd33be295427d09", false, 1, 0],
    ["6d6573736167652031", "9dd62e84a9ac188f7b592b8fe076bf71eeb737250b9b7da3cb542218002b5bc8", "b8235c070f70139d6af021507b307c5966dd30fdbeee94b0fba63e77a129bf1f47926e0e00bd68d37fabf0a47d3022bbdde412df6b017a876e1e256bf613ee05", false, 2, 0],
    ["6d6573736167652032", "e9106f84e2e96ae38bb0641563f86492dc70d0fd1247e76a039e2c2d5fe15add", "8ca0b35873486720f7ea650758a16f2c47d620b5cf78548f16b1050250d9a9ac4472a5ade4571e905dd33dd50d68532bef5114750c1d4cd313599c73345fdd01", false, 3, 0],
    ["6d6573736167652033", "5fb86b0238e4591831ad9b36ac67abcef704d405d52fb15e07d8f69130f7d8b3", "bc7d75833c339a05fe563e6c9dc9bbcd9fe7366d8ba50e540be6b3d399b2334a7e60626ec199eceb798a25cf83d76fba1a37d90aec84e858e13ca4c43258360d", true, 4, 0],
    ["6d6573736167652034", "bd357379112734e505a7764269932a79af7bf348ac3b2497c76d6717260b0834", "af970d912053590f2ce295ea2c7301fb3a1df557acc625904d9abb29212dbd2bcec256c54575e0586b8b6212972b69670d8c937791e4a742cf4c663582f2370b", false, 5, 0],
    ["6d6573736167652035", "5029d17b5653e77084a6d4701f89408e1148c8daf464825c34abdde7ffd4a437", "12b0efaacf01e4a67cb3c397d919784dd04be43b5e4627e4ed71cb7729cc7328903c27a972fc6bb2de453abd665f44675834cf7332fc5270d87f90d834d40c03", false, 6, 0],
    ["6d6573736167652036", "04ef907b1d16951c744f9bea9c079b6d238f2f02edb81895fc61d3d2a01ea522", "31b35fad3417131c9917ee98b2f9e30ece2e840ee9d97705e61219590b3836c2b5d17829d0f035aaefc601f9a8d5575240aa330cf324a655962c9106a5553c0d", false, 7, 0],
    ["6d6573736167652038", "9dd62e84a9ac188f7b592b8fe076bf71eeb737250b9b7da3cb542218002b5bc8", "616fe54ac084259ea9c714029c4b313b0233ca605f563f04614d2e59e8f1a7e36a54f504e412683f9cf3fb0ed0f38301a87a52bfcefab315b5d41d9f6f134a09", false, 2, 1],
    ["6d657373616765203133", "04ef907b1d16951c744f9bea9c079b6d238f2f02edb81895fc61d3d2a01ea522", "d559ab66c4e35594a272c8f55036c636953fae141e6200780c54e1039725a8b4e4204cb73fc7c2c6340e13fb7260d43a0e11919814fa7502914b528a67adb002", true, 7, 1],
    ["6d657373616765203231", "30ca8c86eed8cb1afa5889bd966cd58650840cb753c4db68389298e8d9f4f7cb", "0bc2e14ac26e811d11778e0970be92a3b2d00a42c685e5114b09d6aae186cd70504b889b2ef3c4b5d0d186d42859f30302c2b8d45b142a7bdf0f41e17c60bd04", true, 1, 2],
    ["6d657373616765203233", "e9106f84e2e96ae38bb0641563f86492dc70d0fd1247e76a039e2c2d5fe15add", "66dae9f35b2bc42b527d2be72a3e267894c73fa37bdf9b54c6964f0178396c9a7783fd9eea4f95ac26c35e200ee91ea0f1090cb09ff7f8aba0c3251c4b8f080d", true, 3, 2],
    ["6d657373616765203337", "e9106f84e2e96ae38bb0641563f86492dc70d0fd1247e76a039e2c2d5fe15add", "9efa9ea434aa5530b47b8571f20d8c88a169076006a24f8bb729d3f80e43c61dbf2de33b19d630d71972ddcd18786ccc4b750d0eb632416e686ab2c26d8a2c02", true, 3, 4],
    ["6d657373616765203338", "5fb86b0238e4591831ad9b36ac67abcef704d405d52fb15e07d8f69130f7d8b3", "40d2529737e35d344ccbf4d3054d2d54bf7f1ff3f446a5951c4bd502a2faa53234937752c3384e14fcf5643251781dbf069071aecf4ca982a761743f1df5520d", true, 4, 4],
    ["6d657373616765203432", "30ca8c86eed8cb1afa5889bd966cd58650840cb753c4db68389298e8d9f4f7cb", "5e4f42b08b52568ef98cbd1ecceb0292efdd84159bd0378a4d2afcc030fa184669d4e7e901b7505813261ff37f57190537ef6e3f8d34ea90ce27e111ac64b20e", true, 1, 5]
];
const unhex = text => Uint8Array.from({ length: text.length / 2 }, (_, i) => parseInt(text.slice(2 * i, 2 * i + 2), 16));

test("the strict rule holds for keys and nonces with a part of small order on every engine", () => {
    const outcome = speccheck.map(([message, key, signature]) => keys.verifyArtemisSignature(unhex(key), unhex(signature), unhex(message)) ? "V" : "X");
    assert.equal(outcome.join(""), "XXXVXXXXXXXX");
    let accepted = 0;
    for (const [message, key, signature, expected, keyPart, noncePart] of mixed) {
        const what = "key part " + keyPart + ", nonce part " + noncePart;
        assert.equal(keys.verifyArtemisSignature(unhex(key), unhex(signature), unhex(message)), expected, what);
        const verifier = keys.createArtemisVerifier(unhex(key));
        for (let check = 0; check < 7; check++) assert.equal(verifier.verify(unhex(signature), unhex(message)), expected, what);
        if (!expected) continue;
        accepted++;
        // Every bit of an accepted signature matters.
        for (let bit = 0; bit < 512; bit += 7) {
            const changed = unhex(signature);
            changed[bit >> 3] ^= 1 << (bit & 7);
            assert.equal(keys.verifyArtemisSignature(unhex(key), changed, unhex(message)), false, what + ", bit " + bit);
        }
    }
    assert.equal(accepted, 7);
});

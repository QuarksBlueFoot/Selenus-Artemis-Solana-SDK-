"use strict";
// Key files on a real file system, in a directory made for the test and
// removed after it. The keys are from fixed seeds: nothing here is a key
// anyone holds.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { writeArtemisKeyFile, readArtemisKeyFile } = require("./key-files.cjs");
const keys = require("./keys-core.js");
const { createArtemisSubtleCrypto } = require("./webcrypto-core.js");

const POSIX = process.platform !== "win32";
const pairOf = fill => keys.createArtemisKeyPair(new Uint8Array(32).fill(fill), { extractable: true });
const textOf = pair => JSON.stringify(Array.from(pair.secretKey()));
const mode = file => fs.statSync(file).mode & 0o777;
const outcome = promise => promise.then(value => ({ value }), error => ({ error }));
function scratch(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "artemis-key-files-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    return directory;
}
/** Replace one function of fs.promises for the length of a test. */
function replacing(t, name, make) {
    const original = fs.promises[name];
    fs.promises[name] = make(original);
    t.after(() => { fs.promises[name] = original; });
    return () => { fs.promises[name] = original; };
}

test("a key is written as solana-keygen writes it and read back as the same key", async t => {
    const directory = scratch(t), pair = pairOf(1);
    const file = path.join(directory, "wallets", "dev", "id.json");
    const written = await writeArtemisKeyFile(file, pair.secretKey());
    assert.deepEqual(written, { path: file, address: pair.address, ownerOnly: POSIX });
    assert.equal(fs.readFileSync(file, "utf8"), textOf(pair));
    // Nothing else is left beside it.
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["id.json"]);
    if (POSIX) {
        assert.equal(mode(file), 0o600);
        assert.equal(mode(path.dirname(file)), 0o700);
        assert.equal(mode(path.join(directory, "wallets")), 0o700);
    }
    const read = await readArtemisKeyFile(file);
    assert.deepEqual(Object.keys(read), ["path", "address", "keyPair", "ownerOnly"]);
    assert.equal(read.path, file);
    assert.equal(read.address, pair.address);
    assert.equal(read.ownerOnly, POSIX ? true : null);
    // The key signs as the one written, and keeps its secret unless asked for it.
    const message = new Uint8Array([1, 2, 3]);
    assert.deepEqual(read.keyPair.sign(message), pair.sign(message));
    assert.equal(read.keyPair.extractable, false);
    assert.throws(() => read.keyPair.secretKey(), /not extractable/);
    assert.deepEqual((await readArtemisKeyFile(file, { extractable: true })).keyPair.secretKey(), pair.secretKey());
    // A relative path is taken from the working directory, and the absolute one is reported.
    const relative = path.relative(process.cwd(), path.join(directory, "relative.json"));
    if (!path.isAbsolute(relative)) {
        assert.equal((await writeArtemisKeyFile(relative, pair.secretKey())).path, path.join(directory, "relative.json"));
        assert.equal((await readArtemisKeyFile(relative)).path, path.join(directory, "relative.json"));
    }
    // A directory that was already there keeps the mode it had.
    if (POSIX) {
        const open = path.join(directory, "open");
        fs.mkdirSync(open, { mode: 0o755 });
        fs.chmodSync(open, 0o755);
        await writeArtemisKeyFile(path.join(open, "id.json"), pair.secretKey());
        assert.equal(mode(open), 0o755);
        assert.equal(mode(path.join(open, "id.json")), 0o600);
    }
});

test("a file that is already there is refused whole, or replaced in one step when asked", async t => {
    const directory = scratch(t), first = pairOf(2), second = pairOf(3);
    const file = path.join(directory, "id.json");
    await writeArtemisKeyFile(file, first);
    const refused = await outcome(writeArtemisKeyFile(file, second));
    assert.equal(refused.error.code, "EEXIST");
    assert.equal(refused.error.path, file);
    assert.match(refused.error.message, /nothing was written/);
    assert.equal(fs.readFileSync(file, "utf8"), textOf(first));
    assert.deepEqual(fs.readdirSync(directory), ["id.json"]);
    // The same for a name that is taken by something that is not a key file.
    fs.mkdirSync(path.join(directory, "taken"));
    assert.equal((await outcome(writeArtemisKeyFile(path.join(directory, "taken"), second))).error.code, "EEXIST");
    fs.writeFileSync(path.join(directory, "notes.txt"), "not a key");
    assert.equal((await outcome(writeArtemisKeyFile(path.join(directory, "notes.txt"), second))).error.code, "EEXIST");
    assert.equal(fs.readFileSync(path.join(directory, "notes.txt"), "utf8"), "not a key");

    const replaced = await writeArtemisKeyFile(file, second, { replaceExisting: true });
    assert.equal(replaced.address, second.address);
    assert.equal(fs.readFileSync(file, "utf8"), textOf(second));
    assert.deepEqual(fs.readdirSync(directory).sort(), ["id.json", "notes.txt", "taken"]);
    if (POSIX) assert.equal(mode(file), 0o600);
    // Only true replaces.
    for (const replaceExisting of [false, undefined, 1, "yes"]) {
        assert.equal((await outcome(writeArtemisKeyFile(file, first, { replaceExisting }))).error.code, "EEXIST");
    }
    assert.equal(fs.readFileSync(file, "utf8"), textOf(second));

    // Two writers for one name: one of them has it, whole, and the other is refused.
    const race = path.join(directory, "race.json");
    const results = await Promise.all([4, 5, 6, 7].map(fill => outcome(writeArtemisKeyFile(race, pairOf(fill)))));
    const won = results.filter(result => "value" in result);
    assert.equal(won.length, 1);
    assert.ok(results.filter(result => "error" in result).every(result => result.error.code === "EEXIST" && /nothing was written/.test(result.error.message) && result.error.path === race));
    assert.equal((await readArtemisKeyFile(race)).address, won[0].value.address);
    assert.deepEqual(fs.readdirSync(directory).sort(), ["id.json", "notes.txt", "race.json", "taken"]);
});

test("every kind of key that can give up its secret is written, and no other", async t => {
    const directory = scratch(t), pair = pairOf(8);
    let n = 0;
    const next = () => path.join(directory, "key" + n++ + ".json");
    const writes = async (key, options) => fs.readFileSync((await writeArtemisKeyFile(next(), key, options)).path, "utf8");
    assert.equal(await writes(pair.secretKey()), textOf(pair));
    assert.equal(await writes(pair), textOf(pair));
    // CryptoKey pairs: from /webcrypto, which is told which SubtleCrypto made them, and from the host where it has Ed25519.
    const subtle = createArtemisSubtleCrypto();
    const pkcs8 = Uint8Array.from([48, 46, 2, 1, 0, 48, 5, 6, 3, 43, 101, 112, 4, 34, 4, 32, ...pair.secretKey().subarray(0, 32)]);
    const made = async (crypto, extractable) => ({
        privateKey: await crypto.importKey("pkcs8", pkcs8, "Ed25519", extractable, ["sign"]),
        publicKey: await crypto.importKey("raw", pair.publicKey, "Ed25519", true, ["verify"])
    });
    assert.equal(await writes(await made(subtle, true), { subtle }), textOf(pair));
    // A signer of Kit's holds its pair as keyPair.
    assert.equal(await writes({ address: pair.address, keyPair: await made(subtle, true) }, { subtle }), textOf(pair));
    let host = null;
    try { host = await made(globalThis.crypto.subtle, true); } catch { /* This host has no Ed25519. */ }
    if (host !== null) {
        assert.equal(await writes(host), textOf(pair));
        const locked = await outcome(writeArtemisKeyFile(next(), await made(globalThis.crypto.subtle, false)));
        assert.match(locked.error.message, /not extractable/);
    }
    assert.match((await outcome(writeArtemisKeyFile(next(), await made(subtle, false), { subtle }))).error.message, /not extractable/);
    assert.match((await outcome(writeArtemisKeyFile(next(), keys.createArtemisKeyPair(new Uint8Array(32).fill(8))))).error.message, /not extractable/);
    // A pair whose halves do not belong together, and things that are no key at all.
    const mismatched = pair.secretKey();
    mismatched.set(pairOf(9).publicKey, 32);
    assert.ok((await outcome(writeArtemisKeyFile(next(), mismatched))).error instanceof RangeError);
    for (const bad of [undefined, null, 5, "key", {}, { privateKey: {} }, { privateKey: {}, publicKey: null }, { privateKey: null, publicKey: {} }, { keyPair: null }, { keyPair: {} }]) {
        const refused = (await outcome(writeArtemisKeyFile(next(), bad))).error;
        assert.ok(refused instanceof TypeError, String(bad));
        assert.match(refused.message, /^Expected a secret key, a key pair or a signer$/);
    }
    for (const bad of [new Uint8Array(32), new Uint8Array(65)]) assert.ok((await outcome(writeArtemisKeyFile(next(), bad))).error instanceof RangeError);
    // A CryptoKey pair with nothing to export it, and a pair of another curve.
    assert.match((await outcome(writeArtemisKeyFile(next(), await made(subtle, true), { subtle: {} }))).error.message, /needs SubtleCrypto/);
    let curve = null;
    try { curve = await globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]); } catch { /* This host has no such curve. */ }
    if (curve !== null) {
        const other = (await outcome(writeArtemisKeyFile(next(), curve))).error;
        assert.ok(other instanceof RangeError);
        assert.match(other.message, /Expected an Ed25519 private key/);
    }
    for (const bad of [undefined, null, 5, "", {}]) await assert.rejects(writeArtemisKeyFile(bad, pair), TypeError);
    await assert.rejects(writeArtemisKeyFile(next(), pair, 5), TypeError);
    // Nothing was created by any of the refusals: only the writes that succeeded are there.
    const there = fs.readdirSync(directory);
    assert.equal(there.length, host !== null ? 5 : 4);
    assert.ok(there.every(name => /^key\d+\.json$/.test(name)));
    // The caller's bytes are as they were.
    const mine = pair.secretKey();
    await writeArtemisKeyFile(next(), mine);
    assert.deepEqual(mine, pair.secretKey());
});

test("a file that is not a key file is refused when read", async t => {
    const directory = scratch(t), pair = pairOf(10);
    const file = name => path.join(directory, name);
    assert.equal((await outcome(readArtemisKeyFile(file("missing.json")))).error.code, "ENOENT");
    fs.writeFileSync(file("empty.json"), "");
    assert.ok((await outcome(readArtemisKeyFile(file("empty.json")))).error instanceof SyntaxError);
    fs.writeFileSync(file("short.json"), JSON.stringify(Array.from(pair.secretKey().subarray(0, 32))));
    assert.match((await outcome(readArtemisKeyFile(file("short.json")))).error.message, /expected 64 numbers and found 32/);
    fs.writeFileSync(file("long.json"), "[" + "1,".repeat(4000) + "1]");
    assert.ok((await outcome(readArtemisKeyFile(file("long.json")))).error instanceof RangeError);
    fs.writeFileSync(file("edge.json"), " ".repeat(4096 - textOf(pair).length) + textOf(pair));
    assert.equal((await readArtemisKeyFile(file("edge.json"))).address, pair.address);
    fs.writeFileSync(file("over.json"), " ".repeat(4097 - textOf(pair).length) + textOf(pair));
    assert.ok((await outcome(readArtemisKeyFile(file("over.json")))).error instanceof RangeError);
    const wrong = Array.from(pair.secretKey());
    wrong[40] ^= 1;
    fs.writeFileSync(file("wrong.json"), JSON.stringify(wrong));
    assert.ok((await outcome(readArtemisKeyFile(file("wrong.json")))).error instanceof RangeError);
    // An error never repeats the file.
    fs.writeFileSync(file("trailing.json"), textOf(pair) + "x");
    const trailing = (await outcome(readArtemisKeyFile(file("trailing.json")))).error;
    assert.ok(trailing instanceof SyntaxError);
    assert.equal(trailing.message.includes(textOf(pair).slice(1, 12)), false);
    // A directory is not a file.
    const folder = (await outcome(readArtemisKeyFile(directory))).error;
    assert.ok(folder instanceof Error);
    if (POSIX) assert.match(folder.message, /^Not an ordinary file: /);
    // The form with spaces and line breaks that a formatter leaves is read.
    fs.writeFileSync(file("pretty.json"), JSON.stringify(Array.from(pair.secretKey()), null, 2) + "\n");
    assert.equal((await readArtemisKeyFile(file("pretty.json"))).address, pair.address);
    for (const bad of [undefined, null, 5, ""]) await assert.rejects(readArtemisKeyFile(bad), TypeError);
    await assert.rejects(readArtemisKeyFile(file("pretty.json"), 5), TypeError);
});

test("who else can read the file is reported, and refused when asked", async t => {
    const directory = scratch(t), pair = pairOf(11);
    const file = path.join(directory, "id.json");
    await writeArtemisKeyFile(file, pair);
    if (!POSIX) {
        // Windows keeps this in a list that is not read here: the answer is not known, and asking for certainty refuses.
        assert.equal((await readArtemisKeyFile(file)).ownerOnly, null);
        const refused = (await outcome(readArtemisKeyFile(file, { requireOwnerOnly: true }))).error;
        assert.equal(refused.code, "EACCES");
        assert.match(refused.message, /cannot be told on this platform/);
        return;
    }
    assert.equal((await readArtemisKeyFile(file, { requireOwnerOnly: true })).address, pair.address);
    for (const open of [0o640, 0o604, 0o644, 0o660, 0o606, 0o601, 0o610, 0o777]) {
        fs.chmodSync(file, open);
        const read = await readArtemisKeyFile(file);
        assert.equal(read.ownerOnly, false, open.toString(8));
        assert.equal(read.address, pair.address);
        const refused = (await outcome(readArtemisKeyFile(file, { requireOwnerOnly: true }))).error;
        assert.equal(refused.code, "EACCES");
        assert.ok(refused.message.includes("mode " + open.toString(8)), refused.message);
    }
    for (const closed of [0o600, 0o400, 0o700]) {
        fs.chmodSync(file, closed);
        assert.equal((await readArtemisKeyFile(file, { requireOwnerOnly: true })).ownerOnly, true);
    }
    // Replacing a file that others could read leaves one that only its owner can.
    fs.chmodSync(file, 0o644);
    await writeArtemisKeyFile(file, pair, { replaceExisting: true });
    assert.equal(mode(file), 0o600);
});

test("a write that cannot finish leaves no file under the name", async t => {
    const directory = scratch(t), pair = pairOf(12);
    const file = path.join(directory, "id.json");
    // The disk fills while the bytes are going out.
    const full = Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    let restore = replacing(t, "open", original => async (...args) => {
        const handle = await original(...args);
        if (String(args[1]).includes("w")) handle.write = async () => { throw full; };
        return handle;
    });
    assert.equal((await outcome(writeArtemisKeyFile(file, pair))).error, full);
    restore();
    assert.deepEqual(fs.readdirSync(directory), []);
    // The same while replacing: the file that was there is still there, whole.
    await writeArtemisKeyFile(file, pairOf(13));
    restore = replacing(t, "open", original => async (...args) => {
        const handle = await original(...args);
        if (String(args[1]).includes("w")) handle.write = async () => { throw full; };
        return handle;
    });
    assert.equal((await outcome(writeArtemisKeyFile(file, pair, { replaceExisting: true }))).error, full);
    restore();
    assert.deepEqual(fs.readdirSync(directory), ["id.json"]);
    assert.equal((await readArtemisKeyFile(file)).address, pairOf(13).address);
    // A write that takes several calls is finished: every byte is there.
    restore = replacing(t, "open", original => async (...args) => {
        const handle = await original(...args);
        if (String(args[1]).includes("w")) {
            const write = handle.write.bind(handle);
            handle.write = (bytes, offset, length, position) => write(bytes, offset, Math.min(length, 7), position);
        }
        return handle;
    });
    const slow = path.join(directory, "slow.json");
    await writeArtemisKeyFile(slow, pair);
    restore();
    assert.equal(fs.readFileSync(slow, "utf8"), textOf(pair));
});

test("on a file system with no links a name is still claimed only once", async t => {
    const directory = scratch(t), pair = pairOf(14);
    for (const code of ["EPERM", "ENOTSUP", "ENOSYS", "EXDEV"]) {
        const restore = replacing(t, "link", () => async () => { throw Object.assign(new Error(code + ": operation not permitted, link"), { code }); });
        const file = path.join(directory, code + ".json");
        assert.equal((await writeArtemisKeyFile(file, pair)).address, pair.address);
        assert.equal(fs.readFileSync(file, "utf8"), textOf(pair));
        if (POSIX) assert.equal(mode(file), 0o600);
        const refused = await outcome(writeArtemisKeyFile(file, pairOf(15)));
        assert.equal(refused.error.code, "EEXIST");
        assert.equal(fs.readFileSync(file, "utf8"), textOf(pair));
        restore();
    }
    assert.deepEqual(fs.readdirSync(directory).sort(), ["ENOSYS.json", "ENOTSUP.json", "EPERM.json", "EXDEV.json"]);
    // With no links and the disk filling as the destination itself is written: the failure is the caller's, and no part of a key stays under the name.
    const full = Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    const restoreLink = replacing(t, "link", () => async () => { throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM" }); });
    const partial = path.join(directory, "partial.json");
    let restoreOpen = replacing(t, "open", original => async (...args) => {
        const handle = await original(...args);
        if (path.resolve(String(args[0])) === partial) handle.write = async () => { throw full; };
        return handle;
    });
    assert.equal((await outcome(writeArtemisKeyFile(partial, pair))).error, full);
    restoreOpen();
    assert.equal(fs.existsSync(partial), false);
    // Another writer takes the name after it was looked at and before it is claimed: refused, and the other's file is as it was.
    const raced = path.join(directory, "raced.json");
    restoreOpen = replacing(t, "open", original => async (...args) => {
        if (path.resolve(String(args[0])) === raced) fs.writeFileSync(raced, "theirs");
        return original(...args);
    });
    const lost = (await outcome(writeArtemisKeyFile(raced, pair))).error;
    restoreOpen();
    restoreLink();
    assert.equal(lost.code, "EEXIST");
    assert.match(lost.message, /nothing was written/);
    assert.equal(fs.readFileSync(raced, "utf8"), "theirs");
    fs.unlinkSync(raced);
    assert.equal(fs.readdirSync(directory).length, 4);
    // Any other failure to link is passed on, and nothing is left behind.
    const denied = Object.assign(new Error("EIO: i/o error, link"), { code: "EIO" });
    replacing(t, "link", () => async () => { throw denied; });
    assert.equal((await outcome(writeArtemisKeyFile(path.join(directory, "io.json"), pair))).error, denied);
    assert.equal(fs.existsSync(path.join(directory, "io.json")), false);
    assert.equal(fs.readdirSync(directory).length, 4);
});

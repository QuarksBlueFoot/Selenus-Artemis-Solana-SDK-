"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { createArtemisKeyPair, encodeArtemisKeyFile, decodeArtemisKeyFile } = require("./keys-core.js");

// Key files on disk, in the form solana-keygen writes and the Solana command
// line reads. A file is written whole or not at all: the bytes go to a
// temporary file beside the destination, are flushed to disk, and only then
// take the destination's name. The secret is written from a byte array that
// is cleared afterwards and is never held in a string.

const POSIX = process.platform !== "win32";
const MOST = 4096;
// Linking is how a name is claimed without replacing a file. These are the ways a file system says it has no links.
const NO_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EMLINK", "EACCES"]);

function existsError(file) {
    return Object.assign(new Error("A file already exists at " + file + "; nothing was written"), { code: "EEXIST", path: file });
}
/** The 64 secret key bytes behind whatever was given. The caller clears them. */
async function secretOf(key, subtle) {
    if (key instanceof Uint8Array) return key.slice();
    if (key === null || typeof key !== "object") throw new TypeError("Expected a secret key, a key pair or a signer");
    if (typeof key.secretKey === "function") return key.secretKey();
    // A signer of Kit's holds its key pair as keyPair.
    const pair = key.keyPair !== null && typeof key.keyPair === "object" ? key.keyPair : key;
    if (pair.privateKey === null || typeof pair.privateKey !== "object" || pair.publicKey === null || typeof pair.publicKey !== "object") {
        throw new TypeError("Expected a secret key, a key pair or a signer");
    }
    if (pair.privateKey.extractable !== true) throw new Error("The private key is not extractable, so it cannot be written to a file");
    const crypto = subtle ?? globalThis.crypto?.subtle;
    if (crypto === undefined || crypto === null || typeof crypto.exportKey !== "function") throw new TypeError("A CryptoKey pair needs SubtleCrypto to be exported");
    const pkcs8 = new Uint8Array(await crypto.exportKey("pkcs8", pair.privateKey));
    try {
        if (pkcs8.length !== 48) throw new RangeError("Expected an Ed25519 private key");
        const out = new Uint8Array(64);
        out.set(pkcs8.subarray(16));
        // The public half is derived, so a pair whose halves do not belong together cannot be written.
        const derived = createArtemisKeyPair(out.subarray(0, 32));
        out.set(derived.publicKey, 32);
        derived.destroy();
        return out;
    } finally {
        pkcs8.fill(0);
    }
}
async function writeAll(handle, bytes) {
    for (let done = 0; done < bytes.length;) done += (await handle.write(bytes, done, bytes.length - done, null)).bytesWritten;
    await handle.sync();
}
/** Flush a directory, so that a new name in it survives a power cut. Not every platform can. */
async function syncDirectory(directory) {
    if (!POSIX) return;
    let handle;
    try {
        handle = await fs.promises.open(directory, "r");
        await handle.sync();
    } catch {
        // The file is whole; only how soon its name is durable is left to the system.
    } finally {
        await handle?.close();
    }
}
const remove = file => fs.promises.unlink(file).catch(() => {});

/**
 * Write a secret key to a file as the JSON array solana-keygen writes. The
 * file is created for its owner alone, in a directory created for its owner
 * alone where one had to be made. An existing file is never replaced unless
 * `replaceExisting` is true, and then it is replaced in one step.
 */
async function writeArtemisKeyFile(file, key, options) {
    if (typeof file !== "string" || file.length === 0) throw new TypeError("Expected the path as text");
    if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("Expected the options as an object");
    const replace = options?.replaceExisting === true;
    const target = path.resolve(file), directory = path.dirname(target);
    const secret = await secretOf(key, options?.subtle);
    let bytes = null, address;
    try {
        const pair = createArtemisKeyPair(secret);
        address = pair.address;
        pair.destroy();
        bytes = encodeArtemisKeyFile(secret);
    } finally {
        secret.fill(0);
    }
    const temporary = path.join(directory, "." + path.basename(target) + "." + process.pid + "." + randomBytes(6).toString("hex") + ".tmp");
    try {
        await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
        // Looked at first so that the usual refusal costs nothing; the link below is what decides.
        if (!replace && fs.existsSync(target)) throw existsError(target);
        const handle = await fs.promises.open(temporary, "wx", 0o600);
        try { await writeAll(handle, bytes); } finally { await handle.close(); }
        if (replace) {
            await fs.promises.rename(temporary, target);
        } else {
            let linked = false;
            try {
                await fs.promises.link(temporary, target);
                linked = true;
            } catch (error) {
                if (error.code === "EEXIST") throw existsError(target);
                if (!NO_LINKS.has(error.code)) throw error;
            }
            if (!linked) {
                // No links here: the destination is created directly, still only if nothing has that name.
                let direct;
                try {
                    direct = await fs.promises.open(target, "wx", 0o600);
                } catch (error) {
                    throw error.code === "EEXIST" ? existsError(target) : error;
                }
                try {
                    await writeAll(direct, bytes);
                } catch (error) {
                    await direct.close();
                    direct = null;
                    await remove(target);
                    throw error;
                } finally {
                    await direct?.close();
                }
            }
            await remove(temporary);
        }
        await syncDirectory(directory);
    } catch (error) {
        await remove(temporary);
        throw error;
    } finally {
        bytes.fill(0);
    }
    return { path: target, address, ownerOnly: POSIX };
}

/**
 * Read a key file into a key pair. The file has to be an ordinary file
 * holding one JSON array of 64 numbers whose public half belongs to its
 * secret half. `ownerOnly` in the result says whether the file is closed to
 * everyone but its owner; with `requireOwnerOnly` a file that is not is
 * refused before it is read.
 */
async function readArtemisKeyFile(file, options) {
    if (typeof file !== "string" || file.length === 0) throw new TypeError("Expected the path as text");
    if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("Expected the options as an object");
    const target = path.resolve(file);
    const handle = await fs.promises.open(target, "r");
    let buffer = null;
    try {
        const stat = await handle.stat();
        if (!stat.isFile()) throw new TypeError("Not an ordinary file: " + target);
        if (stat.size > MOST) throw new RangeError("Too long to be a key file: " + target);
        // Windows keeps who may read a file in a list this does not read, so there the answer is not known.
        const ownerOnly = POSIX ? (stat.mode & 0o077) === 0 : null;
        if (options?.requireOwnerOnly === true && ownerOnly !== true) {
            throw Object.assign(new Error(POSIX
                ? "The key file can be read by others than its owner (mode " + (stat.mode & 0o777).toString(8) + "): " + target
                : "Whether others can read the key file cannot be told on this platform: " + target), { code: "EACCES", path: target });
        }
        buffer = new Uint8Array(MOST + 1);
        let length = 0;
        for (;;) {
            const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
            if (bytesRead === 0) break;
            length += bytesRead;
            if (length > MOST) throw new RangeError("Too long to be a key file: " + target);
        }
        const secret = decodeArtemisKeyFile(buffer.subarray(0, length));
        try {
            const keyPair = createArtemisKeyPair(secret, { extractable: options?.extractable === true });
            return { path: target, address: keyPair.address, keyPair, ownerOnly };
        } finally {
            secret.fill(0);
        }
    } finally {
        buffer?.fill(0);
        await handle.close();
    }
}

module.exports = { writeArtemisKeyFile, readArtemisKeyFile };

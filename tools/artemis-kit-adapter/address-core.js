"use strict";

const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const digit = new Int8Array(128).fill(-1);
for (let i = 0; i < alphabet.length; i++) digit[alphabet.charCodeAt(i)] = i;
const chunkWidth = 5;
const radix = 58 ** chunkWidth;
const width = 32;

/**
 * Solana public keys and lifetime specifiers are exactly 32 bytes. Work in
 * five-digit Base58 chunks so every arithmetic intermediate is a safe
 * integer (less than 256 * 58^5), without bigint or an external codec.
 */
function decodeArtemisAddress(address) {
    if (typeof address !== "string" || address.length < 32 || address.length > 44) {
        throw new RangeError("Expected a canonical 32-byte Solana Base58 address");
    }
    let zeros = 0;
    while (zeros < address.length && address.charCodeAt(zeros) === 49) zeros++;
    const result = new Uint8Array(width);
    let pos = zeros;
    let group = (address.length - pos) % chunkWidth || chunkWidth;
    while (pos < address.length) {
        let value = 0;
        for (let j = 0; j < group; j++) {
            const code = address.charCodeAt(pos++);
            const n = code < digit.length ? digit[code] : -1;
            if (n < 0) throw new RangeError("Invalid Base58 character");
            value = value * 58 + n;
        }
        const factor = group === chunkWidth ? radix : 58 ** group;
        let carry = value;
        for (let i = width - 1; i >= 0; i--) {
            const total = result[i] * factor + carry;
            result[i] = total % 256;
            carry = Math.floor(total / 256);
        }
        if (carry !== 0) throw new RangeError("Base58 address exceeds 32 bytes");
        group = chunkWidth;
    }
    let actualZeros = 0;
    while (actualZeros < width && result[actualZeros] === 0) actualZeros++;
    if (actualZeros !== zeros) throw new RangeError("Noncanonical 32-byte Base58 address");
    return result;
}

/** Encode exactly 32 bytes; never alter the caller's array. */
function encodeArtemisAddress(address) {
    if (!(address instanceof Uint8Array) || address.length !== width) {
        throw new RangeError("Expected exactly 32 address bytes");
    }
    const scratch = Uint8Array.from(address);
    let zeros = 0;
    while (zeros < width && scratch[zeros] === 0) zeros++;
    let first = zeros;
    const chunks = [];
    while (first < width) {
        let carry = 0;
        for (let i = first; i < width; i++) {
            const total = carry * 256 + scratch[i];
            scratch[i] = Math.floor(total / radix);
            carry = total % radix;
        }
        while (first < width && scratch[first] === 0) first++;
        let group = "";
        for (let i = 0; i < chunkWidth; i++) {
            group = alphabet[carry % 58] + group;
            carry = Math.floor(carry / 58);
        }
        // Only the most significant chunk may omit leading zero digits.
        if (first === width) group = group.replace(/^1+/, "");
        chunks.push(group);
    }
    return "1".repeat(zeros) + chunks.reverse().join("");
}

module.exports = { decodeArtemisAddress, encodeArtemisAddress };

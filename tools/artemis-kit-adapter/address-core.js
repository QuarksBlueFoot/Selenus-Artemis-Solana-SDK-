"use strict";

const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const digit = new Int8Array(128).fill(-1);
const symbol = new Uint8Array(58);
for (let i = 0; i < alphabet.length; i++) {
    digit[alphabet.charCodeAt(i)] = i;
    symbol[i] = alphabet.charCodeAt(i);
}
const width = 32;
// Five Base58 digits fit one chunk below 2^30. A 32-byte value is at most
// nine chunks or sixteen 16-bit limbs, so each direction needs one table of
// constants: the powers of one radix written in the other.
const radix = 58 ** 5;
const chunkPowers = [], limbPowers = [];
for (let k = 0, power = 1n; k < 9; k++, power *= BigInt(radix)) {
    const limbs = [];
    for (let rest = power; rest > 0n; rest >>= 16n) limbs.push(Number(rest & 0xffffn));
    chunkPowers.push(Float64Array.from(limbs));
}
for (let i = 0, power = 1n; i < 16; i++, power <<= 16n) {
    const chunks = [];
    for (let rest = power; rest > 0n; rest /= BigInt(radix)) chunks.push(Number(rest % BigInt(radix)));
    limbPowers.push(Float64Array.from(chunks));
}
// Scratch space for one synchronous call. Results never alias it.
const limbSums = new Float64Array(16), chunkSums = new Float64Array(9), text = new Uint8Array(45);

/**
 * Solana public keys and lifetime specifiers are exactly 32 bytes. Each
 * chunk of five digits is multiplied by its constant power once. Every sum
 * stays below 2^49, exact in a double, and no step divides by 58 or needs
 * bigint or an external codec.
 */
function decodeArtemisAddress(address) {
    if (typeof address !== "string" || address.length < 32 || address.length > 44) {
        throw new RangeError("Expected a canonical 32-byte Solana Base58 address");
    }
    let zeros = 0;
    while (zeros < address.length && address.charCodeAt(zeros) === 49) zeros++;
    limbSums.fill(0);
    for (let end = address.length, k = 0; end > zeros; end -= 5, k++) {
        const start = end - 5 > zeros ? end - 5 : zeros;
        let value = 0;
        for (let i = start; i < end; i++) {
            const code = address.charCodeAt(i);
            const n = code < 128 ? digit[code] : -1;
            if (n < 0) throw new RangeError("Invalid Base58 character");
            value = value * 58 + n;
        }
        if (value !== 0) {
            const power = chunkPowers[k];
            for (let j = 0; j < power.length; j++) limbSums[j] += value * power[j];
        }
    }
    const result = new Uint8Array(width);
    let carry = 0;
    for (let j = 0; j < 16; j++) {
        // Dividing by a power of two is exact, so no modulo is needed.
        const total = limbSums[j] + carry;
        carry = Math.floor(total / 65536);
        const limb = total - carry * 65536;
        result[31 - 2 * j] = limb & 255;
        result[30 - 2 * j] = limb >>> 8;
    }
    if (carry !== 0) throw new RangeError("Base58 address exceeds 32 bytes");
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
    let zeros = 0;
    while (zeros < width && address[zeros] === 0) zeros++;
    chunkSums.fill(0);
    for (let i = 0; i < 16; i++) {
        const limb = (address[30 - 2 * i] << 8) | address[31 - 2 * i];
        if (limb !== 0) {
            const power = limbPowers[i];
            for (let j = 0; j < power.length; j++) chunkSums[j] += limb * power[j];
        }
    }
    let carry = 0, at = 45;
    for (let j = 0; j < 9; j++) {
        // The quotient estimate is never off by more than one; correct it.
        const total = chunkSums[j] + carry;
        carry = Math.floor(total / radix);
        let chunk = total - carry * radix;
        if (chunk < 0) { carry--; chunk += radix; }
        else if (chunk >= radix) { carry++; chunk -= radix; }
        for (let d = 0; d < 5; d++) {
            const rest = (chunk / 58) | 0;
            text[--at] = symbol[chunk - rest * 58];
            chunk = rest;
        }
    }
    // Zero bytes are written as '1' digits; the magnitude has no leading zero digit.
    let first = 0;
    while (first < 45 && text[first] === 49) first++;
    return "1".repeat(zeros) + String.fromCharCode.apply(null, text.subarray(first));
}

module.exports = { decodeArtemisAddress, encodeArtemisAddress };

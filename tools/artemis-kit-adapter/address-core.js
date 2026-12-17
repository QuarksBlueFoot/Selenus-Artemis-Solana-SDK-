"use strict";

const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const digit = new Int8Array(256).fill(-1);
const symbol = new Uint8Array(58);
for (let i = 0; i < alphabet.length; i++) {
    digit[alphabet.charCodeAt(i)] = i;
    symbol[i] = alphabet.charCodeAt(i);
}
const width = 32;
// Five Base58 digits fit one chunk below 2^30. A 32-byte value is at most
// nine chunks or sixteen 16-bit limbs, so each direction is one fixed sum of
// products: every chunk times the limbs of its power of 58^5, or every limb
// times the chunks of its power of 2^16. The sums are written out below with
// their constants, which address.contract.cjs checks against BigInt. Written
// as loops over tables of those constants, the same work took three times as
// long on Hermes, which has no compiler: 13.4 against 4.2 microseconds to
// decode on a Solana Seeker, and 13.5 against 4.4 to encode.
// Scratch space for one synchronous call. Results never alias it.
const text = new Uint8Array(44), ascii = new Uint8Array(160);
// Reading an address through TextEncoder costs one call where charCodeAt
// costs one for each character. It is used only where it writes what it should.
let encoder = null;
try {
    const candidate = new TextEncoder(), wrote = candidate.encodeInto("1Az", ascii);
    if (wrote.written === 3 && wrote.read === 3 && ascii[0] === 49 && ascii[1] === 65 && ascii[2] === 122) encoder = candidate;
} catch { /* an engine without one reads the characters */ }

// Why the last text was refused, for the caller that throws.
const REFUSALS = ["Expected a canonical 32-byte Solana Base58 address", "Invalid Base58 character", "Base58 address exceeds 32 bytes", "Noncanonical 32-byte Base58 address"];
let refusal = 0;

/** The bytes of nine chunks of five digits, least significant first, or null with the reason in `refusal`. Each sum stays below 2^49, exact in a double. */
function bytesOfChunks(c0, c1, c2, c3, c4, c5, c6, c7, c8, zeros) {
    const result = new Uint8Array(width);
    let carry = 0, t = 0, limb = 0, high = 0, low = 0;
    t = c0 + c1 * 13728 + c2 * 41984 + c3 * 32768; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[31] = limb & 255; result[30] = limb >>> 8;
    t = c1 * 10015 + c2 * 51195 + c3 * 62010 + c4 * 272 + c5 * 64000 + c6 * 16384 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[29] = limb & 255; result[28] = limb >>> 8;
    t = c2 * 34340 + c3 * 472 + c4 * 20563 + c5 * 62472 + c6 * 42846 + c7 * 56872 + c8 * 8448 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[27] = limb & 255; result[26] = limb >>> 8;
    t = c2 * 1530 + c3 * 29509 + c4 * 39599 + c5 * 22633 + c6 * 7402 + c7 * 18296 + c8 * 45153 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[25] = limb & 255; result[24] = limb >>> 8;
    t = c3 * 58630 + c4 * 62088 + c5 * 19934 + c6 * 35911 + c7 * 42328 + c8 * 44915 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[23] = limb & 255; result[22] = limb >>> 8;
    t = c3 * 233 + c4 * 46576 + c5 * 50921 + c6 * 60500 + c7 * 2022 + c8 * 10486 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[21] = limb & 255; result[20] = limb >>> 8;
    t = c4 * 48743 + c5 * 13980 + c6 * 14407 + c7 * 36989 + c8 * 18662 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[19] = limb & 255; result[18] = limb >>> 8;
    t = c4 * 35 + c5 * 22537 + c6 * 27994 + c7 * 52160 + c8 * 49564 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[17] = limb & 255; result[16] = limb >>> 8;
    t = c5 * 30301 + c6 * 24064 + c7 * 54119 + c8 * 41058 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[15] = limb & 255; result[14] = limb >>> 8;
    t = c5 * 5 + c6 * 45730 + c7 * 46502 + c8 * 31652 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[13] = limb & 255; result[12] = limb >>> 8;
    t = c6 * 54706 + c7 * 60582 + c8 * 54581 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[11] = limb & 255; result[10] = limb >>> 8;
    t = c7 * 18077 + c8 * 57998 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[9] = limb & 255; result[8] = limb >>> 8;
    t = c7 * 8360 + c8 * 56311 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[7] = limb & 255; result[6] = limb >>> 8;
    t = c8 * 40441 + carry; high = (t / 4294967296) | 0; low = (t - high * 4294967296) >>> 0; limb = low & 65535; carry = high * 65536 + (low >>> 16); result[5] = limb & 255; result[4] = limb >>> 8;
    t = c8 * 1277 + carry; limb = t % 65536; carry = (t - limb) / 65536; result[3] = limb & 255; result[2] = limb >>> 8;
    // What is left is the top limb, and anything past sixteen bits of it does not fit.
    if (carry > 65535) { refusal = 2; return null; }
    result[1] = carry & 255; result[0] = carry >>> 8;
    let actualZeros = 0;
    while (actualZeros < width && result[actualZeros] === 0) actualZeros++;
    if (actualZeros !== zeros) { refusal = 3; return null; }
    return result;
}

/**
 * The 32 bytes of an address, or null for anything that is not the canonical
 * text of exactly 32 bytes. Nothing is thrown, for any value: making and
 * catching an error costs more than the conversion where there is no
 * compiler, and a caller that only asks whether text is an address, or that
 * has another way to read it, should not pay for one.
 */
function tryDecodeArtemisAddress(address) {
    if (typeof address !== "string" || address.length < 32 || address.length > 44) {
        refusal = 0;
        return null;
    }
    const length = address.length;
    let zeros = 0, c0 = 0, c1 = 0, c2 = 0, c3 = 0, c4 = 0, c5 = 0, c6 = 0, c7 = 0, c8 = 0;
    if (encoder !== null) {
        // A character outside ASCII is written as more than one byte, and no Base58 digit is one.
        if (encoder.encodeInto(address, ascii).written !== length) { refusal = 1; return null; }
        while (zeros < length && ascii[zeros] === 49) zeros++;
        for (let end = length, k = 0; end > zeros; end -= 5, k++) {
            let value = 0;
            for (let i = end - 5 > zeros ? end - 5 : zeros; i < end; i++) {
                const n = digit[ascii[i]];
                if (n < 0) { refusal = 1; return null; }
                value = value * 58 + n;
            }
            switch (k) {
                case 0: c0 = value; break; case 1: c1 = value; break; case 2: c2 = value; break;
                case 3: c3 = value; break; case 4: c4 = value; break; case 5: c5 = value; break;
                case 6: c6 = value; break; case 7: c7 = value; break; default: c8 = value;
            }
        }
    } else {
        while (zeros < length && address.charCodeAt(zeros) === 49) zeros++;
        for (let end = length, k = 0; end > zeros; end -= 5, k++) {
            let value = 0;
            for (let i = end - 5 > zeros ? end - 5 : zeros; i < end; i++) {
                const code = address.charCodeAt(i), n = code < 256 ? digit[code] : -1;
                if (n < 0) { refusal = 1; return null; }
                value = value * 58 + n;
            }
            switch (k) {
                case 0: c0 = value; break; case 1: c1 = value; break; case 2: c2 = value; break;
                case 3: c3 = value; break; case 4: c4 = value; break; case 5: c5 = value; break;
                case 6: c6 = value; break; case 7: c7 = value; break; default: c8 = value;
            }
        }
    }
    return bytesOfChunks(c0, c1, c2, c3, c4, c5, c6, c7, c8, zeros);
}

/**
 * Solana public keys and lifetime specifiers are exactly 32 bytes. Each
 * chunk of five digits is multiplied by its constant power once, and no step
 * divides by 58 or needs bigint or an external codec.
 */
function decodeArtemisAddress(address) {
    const bytes = tryDecodeArtemisAddress(address);
    if (bytes === null) throw new RangeError(REFUSALS[refusal]);
    return bytes;
}

/** Encode exactly 32 bytes; never alter the caller's array. */
function encodeArtemisAddress(address) {
    if (!(address instanceof Uint8Array) || address.length !== width) {
        throw new RangeError("Expected exactly 32 address bytes");
    }
    let zeros = 0;
    while (zeros < width && address[zeros] === 0) zeros++;
    // Each sum stays below 2^50, so the remainder and the quotient by 58^5 are exact.
    let carry = 0, t = 0, chunk = 0, rest = 0;
    const l0 = (address[30] << 8) | address[31], l1 = (address[28] << 8) | address[29], l2 = (address[26] << 8) | address[27], l3 = (address[24] << 8) | address[25], l4 = (address[22] << 8) | address[23], l5 = (address[20] << 8) | address[21], l6 = (address[18] << 8) | address[19], l7 = (address[16] << 8) | address[17], l8 = (address[14] << 8) | address[15], l9 = (address[12] << 8) | address[13], l10 = (address[10] << 8) | address[11], l11 = (address[8] << 8) | address[9], l12 = (address[6] << 8) | address[7], l13 = (address[4] << 8) | address[5], l14 = (address[2] << 8) | address[3], l15 = (address[0] << 8) | address[1];
    t = l0 + l1 * 65536 + l2 * 356826688 + l3 * 314894464 + l4 * 410450016 + l5 * 439182400 + l6 * 357132832 + l7 * 31287840 + l8 * 21339008 + l9 * 433312448 + l10 * 289024608 + l11 * 373098944 + l12 * 153715680 + l13 * 147129216 + l14 * 379377856 + l15 * 112798976; chunk = t % 656356768; carry = (t - chunk) / 656356768;
    rest = (chunk / 58) | 0; text[43] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[42] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[41] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[40] = symbol[chunk - rest * 58]; chunk = rest;
    text[39] = symbol[chunk];
    t = l2 * 6 + l3 * 428844 + l4 * 537767569 + l5 * 58785206 + l6 * 389432875 + l7 * 96364747 + l8 * 551597588 + l9 * 650531698 + l10 * 247894721 + l11 * 542099546 + l12 * 413102373 + l13 * 329522580 + l14 * 141436834 + l15 * 134113208 + carry; chunk = t % 656356768; carry = (t - chunk) / 656356768;
    rest = (chunk / 58) | 0; text[38] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[37] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[36] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[35] = symbol[chunk - rest * 58]; chunk = rest;
    text[34] = symbol[chunk];
    t = l4 * 42 + l5 * 2806207 + l6 * 127692781 + l7 * 581699268 + l8 * 385795061 + l9 * 602469411 + l10 * 294005210 + l11 * 572542671 + l12 * 209184527 + l13 * 449746271 + l14 * 214625350 + l15 * 617770250 + carry; chunk = t % 656356768; carry = (t - chunk) / 656356768;
    rest = (chunk / 58) | 0; text[33] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[32] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[31] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[30] = symbol[chunk - rest * 58]; chunk = rest;
    text[29] = symbol[chunk];
    t = l6 * 280 + l7 * 18362829 + l8 * 324463681 + l9 * 61623640 + l10 * 3737691 + l11 * 132272267 + l12 * 91512303 + l13 * 218521078 + l14 * 605448490 + l15 * 592922933 + carry; chunk = t % 656356768; carry = (t - chunk) / 656356768;
    rest = (chunk / 58) | 0; text[28] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[27] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[26] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[25] = symbol[chunk - rest * 58]; chunk = rest;
    text[24] = symbol[chunk];
    t = l8 * 1833 + l9 * 120159885 + l10 * 486083817 + l11 * 369653173 + l12 * 118408823 + l13 * 590921969 + l14 * 300156666 + l15 * 54986468 + carry; chunk = t % 656356768; carry = (t - chunk) / 656356768;
    rest = (chunk / 58) | 0; text[23] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[22] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[21] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[20] = symbol[chunk - rest * 58]; chunk = rest;
    text[19] = symbol[chunk];
    t = l10 * 11997 + l11 * 129927158 + l12 * 646269101 + l13 * 502289454 + l14 * 437087610 + l15 * 251569874 + carry; chunk = t % 656356768; carry = (t - chunk) / 656356768;
    rest = (chunk / 58) | 0; text[18] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[17] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[16] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[15] = symbol[chunk - rest * 58]; chunk = rest;
    text[14] = symbol[chunk];
    t = l11 * 1 + l12 * 78508 + l13 * 550667440 + l14 * 77223048 + l15 * 379036090 + carry; chunk = t % 656356768; carry = (t - chunk) / 656356768;
    rest = (chunk / 58) | 0; text[13] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[12] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[11] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[10] = symbol[chunk - rest * 58]; chunk = rest;
    text[9] = symbol[chunk];
    t = l13 * 7 + l14 * 513735 + l15 * 193949502 + carry; chunk = t % 656356768; carry = (t - chunk) / 656356768;
    rest = (chunk / 58) | 0; text[8] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[7] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[6] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[5] = symbol[chunk - rest * 58]; chunk = rest;
    text[4] = symbol[chunk];
    chunk = l15 * 51 + carry;
    rest = (chunk / 58) | 0; text[3] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[2] = symbol[chunk - rest * 58]; chunk = rest;
    rest = (chunk / 58) | 0; text[1] = symbol[chunk - rest * 58]; chunk = rest;
    text[0] = symbol[chunk];
    // Zero bytes are written as '1' digits; the magnitude has no leading zero digit.
    let first = 0;
    while (first < 44 && text[first] === 49) first++;
    return "1".repeat(zeros) + String.fromCharCode.apply(null, text.subarray(first));
}

module.exports = { decodeArtemisAddress, encodeArtemisAddress, tryDecodeArtemisAddress };

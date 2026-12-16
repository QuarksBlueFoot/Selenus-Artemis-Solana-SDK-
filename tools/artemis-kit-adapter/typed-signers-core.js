"use strict";

const { decodeArtemisAddress, encodeArtemisAddress } = require("./address-core.js");
const { artemisSha256, verifyArtemisSignature, createArtemisVerifier, isArtemisOnCurve } = require("./keys-core.js");
const { measureArtemisV1, compileArtemisV1, inspectArtemisV1Transaction } = require("./v1-core.js");

// Typed transaction signers as SIMD-0759 proposes them: ML-DSA-44 (FIPS 204)
// keys, the address a key signs for, and the v2 transaction that carries a
// signature of either scheme. The proposal is not active on any cluster and may
// change; ARTEMIS_TYPED_SIGNER_PROPOSAL names the revision this follows.
//
// Nothing here calls SubtleCrypto or uses bigint arithmetic, so the same code
// signs and verifies on Node, in a browser and on Hermes.

const ARTEMIS_TYPED_SIGNER_PROPOSAL = Object.freeze({
    simd: "0759",
    status: "Idea",
    revision: "7058bab1f6cdce3dd1e33a7f7b1e9e3175daa7d5",
    versionByte: 130
});

function requireBytes(value, length, what) {
    if (!(value instanceof Uint8Array) || (length !== undefined && value.length !== length)) {
        throw new RangeError("Expected " + what + (length === undefined ? "" : " of " + length + " bytes"));
    }
    return value;
}
function requireOptions(options, what) {
    if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("Invalid " + what + " options");
    return options ?? {};
}
const ascii = text => Uint8Array.from(text, each => each.charCodeAt(0));

// ---- SHAKE128 and SHAKE256 ------------------------------------------------

// The sponge state is twenty-five 64-bit lanes. Each is held as two words, its
// even bits and its odd bits, so that rotating a lane is one 32-bit rotation of
// each word. Lanes 1, 2, 8, 12, 17 and 20 are held inverted, which leaves one
// NOT in each row of the non-linear step. One synchronous call owns the state
// from start to last squeeze.
const S = new Int32Array(50), SWAP = new Int32Array(50), INVERTED = new Int32Array(50);
for (const lane of [1, 2, 8, 12, 17, 20]) INVERTED[2 * lane] = INVERTED[2 * lane + 1] = -1;
// Round constants in the same form: twenty-four even words, then twenty-four odd words.
const RC = new Int32Array(48);
{
    let register = 1;
    for (let round = 0; round < 24; round++) {
        for (let j = 0; j < 7; j++) {
            if (register & 1) {
                if (j === 0) RC[round] ^= 1;
                else RC[round + 24] ^= 1 << ((1 << (j - 1)) - 1);
            }
            register = register & 0x80 ? ((register << 1) ^ 0x71) & 0xff : register << 1;
        }
    }
}

// The permutation, two rounds a turn: from the state into the spare and back.
// A round writes each row from the five lanes that land in it, and gathers the
// column sums the next round starts from as it goes.
function keccak() {
    const s = S, w = SWAP;
    let c0 = s[0] ^ s[10] ^ s[20] ^ s[30] ^ s[40],
        c1 = s[1] ^ s[11] ^ s[21] ^ s[31] ^ s[41],
        c2 = s[2] ^ s[12] ^ s[22] ^ s[32] ^ s[42],
        c3 = s[3] ^ s[13] ^ s[23] ^ s[33] ^ s[43],
        c4 = s[4] ^ s[14] ^ s[24] ^ s[34] ^ s[44],
        c5 = s[5] ^ s[15] ^ s[25] ^ s[35] ^ s[45],
        c6 = s[6] ^ s[16] ^ s[26] ^ s[36] ^ s[46],
        c7 = s[7] ^ s[17] ^ s[27] ^ s[37] ^ s[47],
        c8 = s[8] ^ s[18] ^ s[28] ^ s[38] ^ s[48],
        c9 = s[9] ^ s[19] ^ s[29] ^ s[39] ^ s[49];
    let d0, d1, d2, d3, d4, d5, d6, d7, d8, d9, e0, e1, e2, e3, e4, t, n;
    for (let round = 0; round < 24; round += 2) {
        d0 = c8 ^ (c3 << 1 | c3 >>> 31); d1 = c9 ^ c2;
        d2 = c0 ^ (c5 << 1 | c5 >>> 31); d3 = c1 ^ c4;
        d4 = c2 ^ (c7 << 1 | c7 >>> 31); d5 = c3 ^ c6;
        d6 = c4 ^ (c9 << 1 | c9 >>> 31); d7 = c5 ^ c8;
        d8 = c6 ^ (c1 << 1 | c1 >>> 31); d9 = c7 ^ c0;
        e0 = s[0] ^ d0; e1 = (t = s[12] ^ d2, t << 22 | t >>> 10); e2 = (t = s[25] ^ d5, t << 22 | t >>> 10); e3 = (t = s[37] ^ d7, t << 11 | t >>> 21); e4 = (t = s[48] ^ d8, t << 7 | t >>> 25); n = ~e2;
        w[0] = t = e0 ^ (e1 | e2) ^ RC[round]; c0 = t; w[2] = t = e1 ^ (n | e3); c2 = t; w[4] = t = e2 ^ (e3 & e4); c4 = t; w[6] = t = e3 ^ (e4 | e0); c6 = t; w[8] = t = e4 ^ (e0 & e1); c8 = t;
        e0 = s[1] ^ d1; e1 = (t = s[13] ^ d3, t << 22 | t >>> 10); e2 = (t = s[24] ^ d4, t << 21 | t >>> 11); e3 = (t = s[36] ^ d6, t << 10 | t >>> 22); e4 = (t = s[49] ^ d9, t << 7 | t >>> 25); n = ~e2;
        w[1] = t = e0 ^ (e1 | e2) ^ RC[round + 24]; c1 = t; w[3] = t = e1 ^ (n | e3); c3 = t; w[5] = t = e2 ^ (e3 & e4); c5 = t; w[7] = t = e3 ^ (e4 | e0); c7 = t; w[9] = t = e4 ^ (e0 & e1); c9 = t;
        e0 = (t = s[6] ^ d6, t << 14 | t >>> 18); e1 = (t = s[18] ^ d8, t << 10 | t >>> 22); e2 = (t = s[21] ^ d1, t << 2 | t >>> 30); e3 = (t = s[33] ^ d3, t << 23 | t >>> 9); e4 = (t = s[45] ^ d5, t << 31 | t >>> 1); n = ~e4;
        w[10] = t = e0 ^ (e1 | e2); c0 ^= t; w[12] = t = e1 ^ (e2 & e3); c2 ^= t; w[14] = t = e2 ^ (e3 | n); c4 ^= t; w[16] = t = e3 ^ (e4 | e0); c6 ^= t; w[18] = t = e4 ^ (e0 & e1); c8 ^= t;
        e0 = (t = s[7] ^ d7, t << 14 | t >>> 18); e1 = (t = s[19] ^ d9, t << 10 | t >>> 22); e2 = (t = s[20] ^ d0, t << 1 | t >>> 31); e3 = (t = s[32] ^ d2, t << 22 | t >>> 10); e4 = (t = s[44] ^ d4, t << 30 | t >>> 2); n = ~e4;
        w[11] = t = e0 ^ (e1 | e2); c1 ^= t; w[13] = t = e1 ^ (e2 & e3); c3 ^= t; w[15] = t = e2 ^ (e3 | n); c5 ^= t; w[17] = t = e3 ^ (e4 | e0); c7 ^= t; w[19] = t = e4 ^ (e0 & e1); c9 ^= t;
        e0 = (t = s[3] ^ d3, t << 1 | t >>> 31); e1 = (t = s[14] ^ d4, t << 3 | t >>> 29); e2 = (t = s[27] ^ d7, t << 13 | t >>> 19); e3 = (t = s[38] ^ d8, t << 4 | t >>> 28); e4 = (t = s[40] ^ d0, t << 9 | t >>> 23); n = ~e3;
        w[20] = t = e0 ^ (e1 | e2); c0 ^= t; w[22] = t = e1 ^ (e2 & e3); c2 ^= t; w[24] = t = e2 ^ (n & e4); c4 ^= t; w[26] = t = n ^ (e4 | e0); c6 ^= t; w[28] = t = e4 ^ (e0 & e1); c8 ^= t;
        e0 = s[2] ^ d2; e1 = (t = s[15] ^ d5, t << 3 | t >>> 29); e2 = (t = s[26] ^ d6, t << 12 | t >>> 20); e3 = (t = s[39] ^ d9, t << 4 | t >>> 28); e4 = (t = s[41] ^ d1, t << 9 | t >>> 23); n = ~e3;
        w[21] = t = e0 ^ (e1 | e2); c1 ^= t; w[23] = t = e1 ^ (e2 & e3); c3 ^= t; w[25] = t = e2 ^ (n & e4); c5 ^= t; w[27] = t = n ^ (e4 | e0); c7 ^= t; w[29] = t = e4 ^ (e0 & e1); c9 ^= t;
        e0 = (t = s[9] ^ d9, t << 14 | t >>> 18); e1 = (t = s[10] ^ d0, t << 18 | t >>> 14); e2 = (t = s[22] ^ d2, t << 5 | t >>> 27); e3 = (t = s[35] ^ d5, t << 8 | t >>> 24); e4 = (t = s[46] ^ d6, t << 28 | t >>> 4); n = ~e3;
        w[30] = t = e0 ^ (e1 & e2); c0 ^= t; w[32] = t = e1 ^ (e2 | e3); c2 ^= t; w[34] = t = e2 ^ (n | e4); c4 ^= t; w[36] = t = n ^ (e4 & e0); c6 ^= t; w[38] = t = e4 ^ (e0 | e1); c8 ^= t;
        e0 = (t = s[8] ^ d8, t << 13 | t >>> 19); e1 = (t = s[11] ^ d1, t << 18 | t >>> 14); e2 = (t = s[23] ^ d3, t << 5 | t >>> 27); e3 = (t = s[34] ^ d4, t << 7 | t >>> 25); e4 = (t = s[47] ^ d7, t << 28 | t >>> 4); n = ~e3;
        w[31] = t = e0 ^ (e1 & e2); c1 ^= t; w[33] = t = e1 ^ (e2 | e3); c3 ^= t; w[35] = t = e2 ^ (n | e4); c5 ^= t; w[37] = t = n ^ (e4 & e0); c7 ^= t; w[39] = t = e4 ^ (e0 | e1); c9 ^= t;
        e0 = (t = s[4] ^ d4, t << 31 | t >>> 1); e1 = (t = s[17] ^ d7, t << 28 | t >>> 4); e2 = (t = s[29] ^ d9, t << 20 | t >>> 12); e3 = (t = s[31] ^ d1, t << 21 | t >>> 11); e4 = (t = s[42] ^ d2, t << 1 | t >>> 31); n = ~e1;
        w[40] = t = e0 ^ (n & e2); c0 ^= t; w[42] = t = n ^ (e2 | e3); c2 ^= t; w[44] = t = e2 ^ (e3 & e4); c4 ^= t; w[46] = t = e3 ^ (e4 | e0); c6 ^= t; w[48] = t = e4 ^ (e0 & e1); c8 ^= t;
        e0 = (t = s[5] ^ d5, t << 31 | t >>> 1); e1 = (t = s[16] ^ d6, t << 27 | t >>> 5); e2 = (t = s[28] ^ d8, t << 19 | t >>> 13); e3 = (t = s[30] ^ d0, t << 20 | t >>> 12); e4 = (t = s[43] ^ d3, t << 1 | t >>> 31); n = ~e1;
        w[41] = t = e0 ^ (n & e2); c1 ^= t; w[43] = t = n ^ (e2 | e3); c3 ^= t; w[45] = t = e2 ^ (e3 & e4); c5 ^= t; w[47] = t = e3 ^ (e4 | e0); c7 ^= t; w[49] = t = e4 ^ (e0 & e1); c9 ^= t;
        d0 = c8 ^ (c3 << 1 | c3 >>> 31); d1 = c9 ^ c2;
        d2 = c0 ^ (c5 << 1 | c5 >>> 31); d3 = c1 ^ c4;
        d4 = c2 ^ (c7 << 1 | c7 >>> 31); d5 = c3 ^ c6;
        d6 = c4 ^ (c9 << 1 | c9 >>> 31); d7 = c5 ^ c8;
        d8 = c6 ^ (c1 << 1 | c1 >>> 31); d9 = c7 ^ c0;
        e0 = w[0] ^ d0; e1 = (t = w[12] ^ d2, t << 22 | t >>> 10); e2 = (t = w[25] ^ d5, t << 22 | t >>> 10); e3 = (t = w[37] ^ d7, t << 11 | t >>> 21); e4 = (t = w[48] ^ d8, t << 7 | t >>> 25); n = ~e2;
        s[0] = t = e0 ^ (e1 | e2) ^ RC[round + 1]; c0 = t; s[2] = t = e1 ^ (n | e3); c2 = t; s[4] = t = e2 ^ (e3 & e4); c4 = t; s[6] = t = e3 ^ (e4 | e0); c6 = t; s[8] = t = e4 ^ (e0 & e1); c8 = t;
        e0 = w[1] ^ d1; e1 = (t = w[13] ^ d3, t << 22 | t >>> 10); e2 = (t = w[24] ^ d4, t << 21 | t >>> 11); e3 = (t = w[36] ^ d6, t << 10 | t >>> 22); e4 = (t = w[49] ^ d9, t << 7 | t >>> 25); n = ~e2;
        s[1] = t = e0 ^ (e1 | e2) ^ RC[round + 1 + 24]; c1 = t; s[3] = t = e1 ^ (n | e3); c3 = t; s[5] = t = e2 ^ (e3 & e4); c5 = t; s[7] = t = e3 ^ (e4 | e0); c7 = t; s[9] = t = e4 ^ (e0 & e1); c9 = t;
        e0 = (t = w[6] ^ d6, t << 14 | t >>> 18); e1 = (t = w[18] ^ d8, t << 10 | t >>> 22); e2 = (t = w[21] ^ d1, t << 2 | t >>> 30); e3 = (t = w[33] ^ d3, t << 23 | t >>> 9); e4 = (t = w[45] ^ d5, t << 31 | t >>> 1); n = ~e4;
        s[10] = t = e0 ^ (e1 | e2); c0 ^= t; s[12] = t = e1 ^ (e2 & e3); c2 ^= t; s[14] = t = e2 ^ (e3 | n); c4 ^= t; s[16] = t = e3 ^ (e4 | e0); c6 ^= t; s[18] = t = e4 ^ (e0 & e1); c8 ^= t;
        e0 = (t = w[7] ^ d7, t << 14 | t >>> 18); e1 = (t = w[19] ^ d9, t << 10 | t >>> 22); e2 = (t = w[20] ^ d0, t << 1 | t >>> 31); e3 = (t = w[32] ^ d2, t << 22 | t >>> 10); e4 = (t = w[44] ^ d4, t << 30 | t >>> 2); n = ~e4;
        s[11] = t = e0 ^ (e1 | e2); c1 ^= t; s[13] = t = e1 ^ (e2 & e3); c3 ^= t; s[15] = t = e2 ^ (e3 | n); c5 ^= t; s[17] = t = e3 ^ (e4 | e0); c7 ^= t; s[19] = t = e4 ^ (e0 & e1); c9 ^= t;
        e0 = (t = w[3] ^ d3, t << 1 | t >>> 31); e1 = (t = w[14] ^ d4, t << 3 | t >>> 29); e2 = (t = w[27] ^ d7, t << 13 | t >>> 19); e3 = (t = w[38] ^ d8, t << 4 | t >>> 28); e4 = (t = w[40] ^ d0, t << 9 | t >>> 23); n = ~e3;
        s[20] = t = e0 ^ (e1 | e2); c0 ^= t; s[22] = t = e1 ^ (e2 & e3); c2 ^= t; s[24] = t = e2 ^ (n & e4); c4 ^= t; s[26] = t = n ^ (e4 | e0); c6 ^= t; s[28] = t = e4 ^ (e0 & e1); c8 ^= t;
        e0 = w[2] ^ d2; e1 = (t = w[15] ^ d5, t << 3 | t >>> 29); e2 = (t = w[26] ^ d6, t << 12 | t >>> 20); e3 = (t = w[39] ^ d9, t << 4 | t >>> 28); e4 = (t = w[41] ^ d1, t << 9 | t >>> 23); n = ~e3;
        s[21] = t = e0 ^ (e1 | e2); c1 ^= t; s[23] = t = e1 ^ (e2 & e3); c3 ^= t; s[25] = t = e2 ^ (n & e4); c5 ^= t; s[27] = t = n ^ (e4 | e0); c7 ^= t; s[29] = t = e4 ^ (e0 & e1); c9 ^= t;
        e0 = (t = w[9] ^ d9, t << 14 | t >>> 18); e1 = (t = w[10] ^ d0, t << 18 | t >>> 14); e2 = (t = w[22] ^ d2, t << 5 | t >>> 27); e3 = (t = w[35] ^ d5, t << 8 | t >>> 24); e4 = (t = w[46] ^ d6, t << 28 | t >>> 4); n = ~e3;
        s[30] = t = e0 ^ (e1 & e2); c0 ^= t; s[32] = t = e1 ^ (e2 | e3); c2 ^= t; s[34] = t = e2 ^ (n | e4); c4 ^= t; s[36] = t = n ^ (e4 & e0); c6 ^= t; s[38] = t = e4 ^ (e0 | e1); c8 ^= t;
        e0 = (t = w[8] ^ d8, t << 13 | t >>> 19); e1 = (t = w[11] ^ d1, t << 18 | t >>> 14); e2 = (t = w[23] ^ d3, t << 5 | t >>> 27); e3 = (t = w[34] ^ d4, t << 7 | t >>> 25); e4 = (t = w[47] ^ d7, t << 28 | t >>> 4); n = ~e3;
        s[31] = t = e0 ^ (e1 & e2); c1 ^= t; s[33] = t = e1 ^ (e2 | e3); c3 ^= t; s[35] = t = e2 ^ (n | e4); c5 ^= t; s[37] = t = n ^ (e4 & e0); c7 ^= t; s[39] = t = e4 ^ (e0 | e1); c9 ^= t;
        e0 = (t = w[4] ^ d4, t << 31 | t >>> 1); e1 = (t = w[17] ^ d7, t << 28 | t >>> 4); e2 = (t = w[29] ^ d9, t << 20 | t >>> 12); e3 = (t = w[31] ^ d1, t << 21 | t >>> 11); e4 = (t = w[42] ^ d2, t << 1 | t >>> 31); n = ~e1;
        s[40] = t = e0 ^ (n & e2); c0 ^= t; s[42] = t = n ^ (e2 | e3); c2 ^= t; s[44] = t = e2 ^ (e3 & e4); c4 ^= t; s[46] = t = e3 ^ (e4 | e0); c6 ^= t; s[48] = t = e4 ^ (e0 & e1); c8 ^= t;
        e0 = (t = w[5] ^ d5, t << 31 | t >>> 1); e1 = (t = w[16] ^ d6, t << 27 | t >>> 5); e2 = (t = w[28] ^ d8, t << 19 | t >>> 13); e3 = (t = w[30] ^ d0, t << 20 | t >>> 12); e4 = (t = w[43] ^ d3, t << 1 | t >>> 31); n = ~e1;
        s[41] = t = e0 ^ (n & e2); c1 ^= t; s[43] = t = n ^ (e2 | e3); c3 ^= t; s[45] = t = e2 ^ (e3 & e4); c5 ^= t; s[47] = t = e3 ^ (e4 | e0); c7 ^= t; s[49] = t = e4 ^ (e0 & e1); c9 ^= t;
    }
}

// A block of input waiting to be folded in, and the block of output last
// produced, as ordinary little-endian words.
const IN = new Int32Array(42), OUT = new Int32Array(42);
let rate = 136, at = 0;

/** Fold the waiting block into the state and permute. */
function absorbBlock() {
    for (let i = 0, n = rate >> 2; i < n; i += 2) {
        let low = IN[i], upper = IN[i + 1], t;
        t = (low ^ low >>> 1) & 0x22222222; low ^= t ^ t << 1;
        t = (low ^ low >>> 2) & 0x0c0c0c0c; low ^= t ^ t << 2;
        t = (low ^ low >>> 4) & 0x00f000f0; low ^= t ^ t << 4;
        t = (low ^ low >>> 8) & 0x0000ff00; low ^= t ^ t << 8;
        t = (upper ^ upper >>> 1) & 0x22222222; upper ^= t ^ t << 1;
        t = (upper ^ upper >>> 2) & 0x0c0c0c0c; upper ^= t ^ t << 2;
        t = (upper ^ upper >>> 4) & 0x00f000f0; upper ^= t ^ t << 4;
        t = (upper ^ upper >>> 8) & 0x0000ff00; upper ^= t ^ t << 8;
        S[i] ^= (low & 0xffff) | upper << 16;
        S[i + 1] ^= low >>> 16 | (upper & 0xffff0000);
    }
    IN.fill(0);
    keccak();
}
/** Read the state's first `rate` bytes out as words. */
function emitBlock() {
    for (let i = 0, n = rate >> 2; i < n; i += 2) {
        const even = S[i] ^ INVERTED[i], odd = S[i + 1] ^ INVERTED[i + 1];
        let low = (even & 0xffff) | odd << 16, upper = even >>> 16 | (odd & 0xffff0000), t;
        t = (low ^ low >>> 8) & 0x0000ff00; low ^= t ^ t << 8;
        t = (low ^ low >>> 4) & 0x00f000f0; low ^= t ^ t << 4;
        t = (low ^ low >>> 2) & 0x0c0c0c0c; low ^= t ^ t << 2;
        t = (low ^ low >>> 1) & 0x22222222; low ^= t ^ t << 1;
        t = (upper ^ upper >>> 8) & 0x0000ff00; upper ^= t ^ t << 8;
        t = (upper ^ upper >>> 4) & 0x00f000f0; upper ^= t ^ t << 4;
        t = (upper ^ upper >>> 2) & 0x0c0c0c0c; upper ^= t ^ t << 2;
        t = (upper ^ upper >>> 1) & 0x22222222; upper ^= t ^ t << 1;
        OUT[i] = low; OUT[i + 1] = upper;
    }
}
/** The next block of output, in OUT. */
function nextBlock() {
    keccak();
    emitBlock();
}
function xofStart(bytesPerBlock) {
    S.set(INVERTED);
    IN.fill(0);
    rate = bytesPerBlock;
    at = 0;
}
function xofAbsorb(data, from, to) {
    let p = at, i = from;
    while (i < to) {
        if ((p & 3) === 0) {
            let words = (to - i) >> 2;
            const room = (rate - p) >> 2;
            if (words > room) words = room;
            for (; words > 0; words--, i += 4, p += 4) {
                IN[p >> 2] = data[i] | data[i + 1] << 8 | data[i + 2] << 16 | data[i + 3] << 24;
            }
            if (p === rate) { absorbBlock(); p = 0; continue; }
            if (i === to) break;
        }
        IN[p >> 2] |= data[i++] << ((p & 3) << 3);
        if (++p === rate) { absorbBlock(); p = 0; }
    }
    at = p;
}
/** Pad, and leave the first block of output in OUT. */
function xofFinish() {
    const last = rate - 1;
    IN[at >> 2] ^= 0x1f << ((at & 3) << 3);
    IN[last >> 2] ^= 0x80 << ((last & 3) << 3);
    absorbBlock();
    emitBlock();
    at = 0;
}
function xofSqueeze(out, from, to) {
    let p = at, i = from;
    while (i < to) {
        if (p === rate) { nextBlock(); p = 0; }
        if ((p & 3) === 0) {
            let words = (to - i) >> 2;
            const room = (rate - p) >> 2;
            if (words > room) words = room;
            for (; words > 0; words--, i += 4, p += 4) {
                const word = OUT[p >> 2];
                out[i] = word; out[i + 1] = word >>> 8; out[i + 2] = word >>> 16; out[i + 3] = word >>> 24;
            }
            if (i === to || p === rate) continue;
        }
        out[i++] = OUT[p >> 2] >>> ((p & 3) << 3);
        p++;
    }
    at = p;
}
function xofClear() {
    S.fill(0); SWAP.fill(0); IN.fill(0); OUT.fill(0);
}
/** Hash up to four byte arrays as one message into out[0, length). */
function shake256(out, length, a, b, c, d) {
    xofStart(136);
    xofAbsorb(a, 0, a.length);
    if (b !== undefined) xofAbsorb(b, 0, b.length);
    if (c !== undefined) xofAbsorb(c, 0, c.length);
    if (d !== undefined) xofAbsorb(d, 0, d.length);
    xofFinish();
    xofSqueeze(out, 0, length);
}
function shake(bytesPerBlock, bytes, length) {
    requireBytes(bytes, undefined, "a Uint8Array");
    if (!Number.isSafeInteger(length) || length < 0 || length > 0x7fffffff) throw new RangeError("Invalid output length");
    const out = new Uint8Array(length);
    xofStart(bytesPerBlock);
    xofAbsorb(bytes, 0, bytes.length);
    xofFinish();
    xofSqueeze(out, 0, length);
    xofClear();
    return out;
}
/** SHAKE128 of one byte array, as `length` new bytes. */
function artemisShake128(bytes, length) { return shake(168, bytes, length); }
/** SHAKE256 of one byte array, as `length` new bytes. */
function artemisShake256(bytes, length) { return shake(136, bytes, length); }

// ---- Arithmetic modulo q = 8380417 ----------------------------------------

// A coefficient is a double. A product of two values below 2^26 is exact, and
// its remainder comes from one multiplication by 1/q and a rounding done by
// adding and removing 1.5 * 2^52: no division, no bigint and no branch. A
// remainder lies within q/2 + 2 of zero, so the butterflies add and subtract
// through all eight layers without reducing in between.
const Q = 8380417, QINV = 1 / Q, ROUND = 6755399441055744;
const GAMMA1 = 131072, GAMMA2 = 95232, BETA = 78, TAU = 39, OMEGA = 80;
const PUBLIC_BYTES = 1312, SECRET_BYTES = 2560, SIGNATURE_BYTES = 2420;
const Z_LIMIT = (GAMMA1 - BETA) * (GAMMA1 - BETA), LOW_LIMIT = (GAMMA2 - BETA) * (GAMMA2 - BETA), HINT_LIMIT = GAMMA2 * GAMMA2;
const INVERSE_256 = -32736;

// zeta^bitrev(k) for zeta = 1753, between -q/2 and q/2.
const ZETA = new Float64Array(256);
{
    const powers = new Float64Array(256);
    let power = 1;
    for (let i = 0; i < 256; i++) { powers[i] = power; power = (power * 1753) % Q; }
    for (let k = 0; k < 256; k++) {
        let reversed = 0;
        for (let bit = 0; bit < 8; bit++) reversed |= ((k >> bit) & 1) << (7 - bit);
        ZETA[k] = powers[reversed] > Q / 2 ? powers[reversed] - Q : powers[reversed];
    }
}

// Each pass takes two layers: four coefficients are loaded once, go through
// both butterflies and are stored once.

// The factor of the last inverse layer, times 1/256.
const LAST_ZETA = (() => { const p = -ZETA[1] * INVERSE_256; return p - Q * ((p * QINV + ROUND) - ROUND); })();

/** In place. Takes values up to 2^30 in size; leaves them within 5q of zero for inputs within q. */
function ntt(a) {
    for (let len = 64; len >= 1; len >>= 2) {
        const upper = 64 / len, lower = 128 / len;
        for (let start = 0, b = 0; start < 256; start += 4 * len, b++) {
            const z1 = ZETA[upper + b], z2 = ZETA[lower + 2 * b], z3 = ZETA[lower + 2 * b + 1];
            for (let j = start, end = start + len; j < end; j++) {
                let a0 = a[j], a1 = a[j + len], a2 = a[j + 2 * len], a3 = a[j + 3 * len], t;
                t = z1 * a2; t -= Q * ((t * QINV + ROUND) - ROUND); a2 = a0 - t; a0 += t;
                t = z1 * a3; t -= Q * ((t * QINV + ROUND) - ROUND); a3 = a1 - t; a1 += t;
                t = z2 * a1; t -= Q * ((t * QINV + ROUND) - ROUND); a1 = a0 - t; a0 += t;
                t = z3 * a3; t -= Q * ((t * QINV + ROUND) - ROUND); a3 = a2 - t; a2 += t;
                a[j] = a0; a[j + len] = a1; a[j + 2 * len] = a2; a[j + 3 * len] = a3;
            }
        }
    }
}
/**
 * In place. Takes remainders (within q/2 + 2 of zero) and leaves remainders.
 * The last pass also divides by 256, folded into its factors.
 */
function inverseNtt(a) {
    for (let len = 1; len <= 16; len <<= 2) {
        const lower = 256 / len - 1, upper = 128 / len - 1;
        for (let start = 0, b = 0; start < 256; start += 4 * len, b++) {
            const z1 = -ZETA[lower - 2 * b], z2 = -ZETA[lower - 2 * b - 1], z3 = -ZETA[upper - b];
            for (let j = start, end = start + len; j < end; j++) {
                let a0 = a[j], a1 = a[j + len], a2 = a[j + 2 * len], a3 = a[j + 3 * len], t;
                t = (a0 - a1) * z1; a0 += a1; a1 = t - Q * ((t * QINV + ROUND) - ROUND);
                t = (a2 - a3) * z2; a2 += a3; a3 = t - Q * ((t * QINV + ROUND) - ROUND);
                t = (a0 - a2) * z3; a0 += a2; a2 = t - Q * ((t * QINV + ROUND) - ROUND);
                t = (a1 - a3) * z3; a1 += a3; a3 = t - Q * ((t * QINV + ROUND) - ROUND);
                a[j] = a0; a[j + len] = a1; a[j + 2 * len] = a2; a[j + 3 * len] = a3;
            }
        }
    }
    const z1 = -ZETA[3], z2 = -ZETA[2];
    for (let j = 0; j < 64; j++) {
        let a0 = a[j], a1 = a[j + 64], a2 = a[j + 128], a3 = a[j + 192], t;
        t = (a0 - a1) * z1; a0 += a1; a1 = t - Q * ((t * QINV + ROUND) - ROUND);
        t = (a2 - a3) * z2; a2 += a3; a3 = t - Q * ((t * QINV + ROUND) - ROUND);
        t = (a0 + a2) * INVERSE_256; a[j] = t - Q * ((t * QINV + ROUND) - ROUND);
        t = (a0 - a2) * LAST_ZETA; a[j + 128] = t - Q * ((t * QINV + ROUND) - ROUND);
        t = (a1 + a3) * INVERSE_256; a[j + 64] = t - Q * ((t * QINV + ROUND) - ROUND);
        t = (a1 - a3) * LAST_ZETA; a[j + 192] = t - Q * ((t * QINV + ROUND) - ROUND);
    }
}
/** out = a * b coefficient by coefficient, as remainders. */
function multiply(out, a, b) {
    for (let n = 0; n < 256; n++) {
        const p = a[n] * b[n];
        out[n] = p - Q * ((p * QINV + ROUND) - ROUND);
    }
}
/** out = row `row` of the matrix times the vector: four products summed, then one remainder. */
function rowTimes(out, matrix, row, vector) {
    const a0 = matrix[4 * row], a1 = matrix[4 * row + 1], a2 = matrix[4 * row + 2], a3 = matrix[4 * row + 3];
    const v0 = vector[0], v1 = vector[1], v2 = vector[2], v3 = vector[3];
    for (let n = 0; n < 256; n++) {
        const p = a0[n] * v0[n] + a1[n] * v1[n] + a2[n] * v2[n] + a3[n] * v3[n];
        out[n] = p - Q * ((p * QINV + ROUND) - ROUND);
    }
}
/** out = row times vector, less c * t. */
function rowTimesLess(out, matrix, row, vector, c, t) {
    const a0 = matrix[4 * row], a1 = matrix[4 * row + 1], a2 = matrix[4 * row + 2], a3 = matrix[4 * row + 3];
    const v0 = vector[0], v1 = vector[1], v2 = vector[2], v3 = vector[3];
    for (let n = 0; n < 256; n++) {
        const p = a0[n] * v0[n] + a1[n] * v1[n] + a2[n] * v2[n] + a3[n] * v3[n] - c[n] * t[n];
        out[n] = p - Q * ((p * QINV + ROUND) - ROUND);
    }
}

// A remainder x becomes the integer in [0, q) by x - q * round(x / q - 1/2),
// and the high part of that integer, r1 with r = r1 * 2 * GAMMA2 + r0, comes
// from two shifts and a multiplication, as in the reference implementation.

// ---- Sampling -------------------------------------------------------------

const stage = new Uint8Array(66), block = new Uint8Array(136);

/** The public matrix, already in the transformed domain: sixteen polynomials of values below q, from the first 32 bytes of `rho`. */
function expandMatrix(matrix, rho) {
    for (let i = 0; i < 32; i++) stage[i] = rho[i];
    for (let row = 0; row < 4; row++) {
        for (let column = 0; column < 4; column++) {
            stage[32] = column; stage[33] = row;
            xofStart(168);
            xofAbsorb(stage, 0, 34);
            xofFinish();
            const a = matrix[4 * row + column];
            // Twelve bytes are three words and four candidates of 23 bits.
            fill: for (let n = 0; ;) {
                for (let w = 0; w < 42; w += 3) {
                    const w0 = OUT[w], w1 = OUT[w + 1], w2 = OUT[w + 2];
                    let t = w0 & 0x7fffff;
                    if (t < Q) { a[n++] = t; if (n === 256) break fill; }
                    t = (w0 >>> 24 | w1 << 8) & 0x7fffff;
                    if (t < Q) { a[n++] = t; if (n === 256) break fill; }
                    t = (w1 >>> 16 | w2 << 16) & 0x7fffff;
                    if (t < Q) { a[n++] = t; if (n === 256) break fill; }
                    t = (w2 >>> 8) & 0x7fffff;
                    if (t < Q) { a[n++] = t; if (n === 256) break fill; }
                }
                nextBlock();
            }
        }
    }
}
/** One secret polynomial with coefficients from -2 to 2. `index` continues across s1 and s2. */
function sampleSecret(a, seed, index) {
    stage.set(seed, 0);
    stage[64] = index; stage[65] = 0;
    xofStart(136);
    xofAbsorb(stage, 0, 66);
    xofFinish();
    for (let n = 0; ;) {
        for (let w = 0; w < 34; w++) {
            let word = OUT[w];
            for (let k = 0; k < 8; k++) {
                const nibble = word & 15;
                word >>>= 4;
                if (nibble < 15) { a[n++] = 2 - nibble % 5; if (n === 256) return; }
            }
        }
        nextBlock();
    }
}
/** The challenge: thirty-nine coefficients of 1 or -1 placed by the hash, the rest zero. */
function sampleChallenge(c, bytes, from) {
    xofStart(136);
    xofAbsorb(bytes, from, from + 32);
    xofFinish();
    xofSqueeze(block, 0, 136);
    let low = block[0] | block[1] << 8 | block[2] << 16 | block[3] << 24;
    let high = block[4] | block[5] << 8 | block[6] << 16 | block[7] << 24;
    let p = 8;
    c.fill(0);
    for (let i = 256 - TAU; i < 256; i++) {
        let j;
        do {
            if (p === 136) { xofSqueeze(block, 0, 136); p = 0; }
            j = block[p++];
        } while (j > i);
        c[i] = c[j];
        c[j] = 1 - 2 * (low & 1);
        low = low >>> 1 | high << 31;
        high >>>= 1;
    }
}

// ---- Encodings ------------------------------------------------------------

/** Pack `bits` bits of base + scale * a[n] for each coefficient. */
function packBits(out, from, a, bits, base, scale) {
    let held = 0, count = 0, p = from;
    for (let n = 0; n < 256; n++) {
        held |= (base + scale * a[n]) << count;
        count += bits;
        while (count >= 8) { out[p++] = held; held >>>= 8; count -= 8; }
    }
    return p;
}
/** The reverse. False when a packed value is above `most`. */
function unpackBits(a, bytes, from, bits, base, scale, most) {
    const mask = (1 << bits) - 1;
    let held = 0, count = 0, p = from, valid = true;
    for (let n = 0; n < 256; n++) {
        while (count < bits) { held |= bytes[p++] << count; count += 8; }
        const value = held & mask;
        held >>>= bits; count -= bits;
        if (value > most) valid = false;
        a[n] = base + scale * value;
    }
    return valid;
}
/** Eighteen bits of GAMMA1 - a[n]: four coefficients to nine bytes. */
function packMask(out, from, a) {
    let p = from;
    for (let n = 0; n < 256; n += 4, p += 9) {
        const t0 = GAMMA1 - a[n], t1 = GAMMA1 - a[n + 1], t2 = GAMMA1 - a[n + 2], t3 = GAMMA1 - a[n + 3];
        out[p] = t0; out[p + 1] = t0 >> 8; out[p + 2] = t0 >> 16 | t1 << 2;
        out[p + 3] = t1 >> 6; out[p + 4] = t1 >> 14 | t2 << 4;
        out[p + 5] = t2 >> 4; out[p + 6] = t2 >> 12 | t3 << 6;
        out[p + 7] = t3 >> 2; out[p + 8] = t3 >> 10;
    }
}
function unpackMask(a, bytes, from) {
    let p = from;
    for (let n = 0; n < 256; n += 4, p += 9) {
        const b2 = bytes[p + 2], b4 = bytes[p + 4], b6 = bytes[p + 6];
        a[n] = GAMMA1 - (bytes[p] | bytes[p + 1] << 8 | (b2 & 3) << 16);
        a[n + 1] = GAMMA1 - (b2 >> 2 | bytes[p + 3] << 6 | (b4 & 15) << 14);
        a[n + 2] = GAMMA1 - (b4 >> 4 | bytes[p + 5] << 4 | (b6 & 63) << 12);
        a[n + 3] = GAMMA1 - (b6 >> 6 | bytes[p + 7] << 2 | bytes[p + 8] << 10);
    }
}
/** Six bits of each high part: four coefficients to three bytes. */
function packHigh(out, from, parts, first) {
    let p = from;
    for (let n = first, end = first + 256; n < end; n += 4, p += 3) {
        const a1 = parts[n + 1], a2 = parts[n + 2];
        out[p] = parts[n] | a1 << 6;
        out[p + 1] = a1 >> 2 | a2 << 4;
        out[p + 2] = a2 >> 4 | parts[n + 3] << 2;
    }
}

// ---- Keys -----------------------------------------------------------------

const newPolynomial = () => new Float64Array(256);
const newVector = () => [newPolynomial(), newPolynomial(), newPolynomial(), newPolynomial()];
const newKept = () => [new Int32Array(256), new Int32Array(256), new Int32Array(256), new Int32Array(256)];
const newMatrix = () => Array.from({ length: 16 }, () => new Int32Array(256));

// Scratch for one synchronous call. Whatever a signature leaves here is cleared before it returns.
const Y = newVector(), YH = newVector(), W = newVector(), R = newVector(), ZV = newVector();
const C = newPolynomial(), T = newPolynomial();
const highParts = new Uint8Array(1024), kept1 = new Uint8Array(1024), hints = new Uint8Array(1024);
const mask = new Uint8Array(576), packedHigh = new Uint8Array(768);
const mu = new Uint8Array(64), private128 = new Uint8Array(128), messagePrefix = new Uint8Array(2);
const FOUR_BY_FOUR = Uint8Array.of(4, 4);
const SOLANA_DERIVATION = ascii("solana-ml-dsa-44-key-derive-v1");

function scrubSecrets() {
    for (let i = 0; i < 4; i++) { Y[i].fill(0); YH[i].fill(0); W[i].fill(0); R[i].fill(0); ZV[i].fill(0); }
    C.fill(0); T.fill(0);
    highParts.fill(0); kept1.fill(0); hints.fill(0); mask.fill(0); packedHigh.fill(0);
    private128.fill(0); stage.fill(0); block.fill(0);
    xofClear();
}

/**
 * Everything a key needs to sign, from the four parts of the private key:
 * the matrix, s1 transformed, and s2 and t0 as they are until the first
 * signature transforms them. Also writes the public key
 * and, when `secretOut` is given, the 2,560-byte private key of FIPS 204.
 * Returns null when `expected` (a t0 read from an imported key) is not the t0
 * these parts produce.
 */
function buildKey(rho, keySeed, s1, s2, publicOut, secretOut, expected) {
    const matrix = newMatrix();
    expandMatrix(matrix, rho);
    const s1h = newKept(), pending = { s2: new Int8Array(1024), t0: new Int16Array(1024) };
    for (let i = 0; i < 4; i++) { YH[i].set(s1[i]); ntt(YH[i]); s1h[i].set(YH[i]); }
    publicOut.set(rho, 0);
    let matches = true;
    for (let i = 0; i < 4; i++) {
        rowTimes(T, matrix, i, YH);
        inverseNtt(T);
        const low = W[i], top = R[i];
        for (let n = 0; n < 256; n++) {
            // t = A * s1 + s2 in [0, q), split as t1 * 2^13 + t0 with t0 in (-2^12, 2^12].
            const x = T[n] + s2[i][n];
            const t = (x - Q * (((x * QINV - 0.5) + ROUND) - ROUND)) | 0;
            const t1 = (t + 4095) >> 13;
            top[n] = t1;
            low[n] = t - (t1 << 13);
            if (expected !== undefined && expected[i][n] !== low[n]) matches = false;
        }
        packBits(publicOut, 32 + 320 * i, top, 10, 0, 1);
    }
    if (!matches) return null;
    const tr = new Uint8Array(64);
    shake256(tr, 64, publicOut);
    if (secretOut !== undefined) {
        secretOut.set(rho, 0); secretOut.set(keySeed, 32); secretOut.set(tr, 64);
        for (let i = 0; i < 4; i++) {
            packBits(secretOut, 128 + 96 * i, s1[i], 3, 2, -1);
            packBits(secretOut, 512 + 96 * i, s2[i], 3, 2, -1);
            packBits(secretOut, 896 + 416 * i, W[i], 13, 4096, -1);
        }
    }
    for (let i = 0; i < 4; i++) { pending.s2.set(s2[i], 256 * i); pending.t0.set(W[i], 256 * i); }
    return { matrix, s1h, s2h: null, t0h: null, pending, tr, keySeed: keySeed.slice() };
}
/** Transform s2 and t0, which only a signature uses, the first time one is made. */
function prepareSigning(key) {
    const { s2, t0 } = key.pending, s2h = newKept(), t0h = newKept();
    for (let i = 0; i < 4; i++) {
        for (let n = 0; n < 256; n++) T[n] = s2[256 * i + n];
        ntt(T); s2h[i].set(T);
        for (let n = 0; n < 256; n++) T[n] = t0[256 * i + n];
        ntt(T); t0h[i].set(T);
    }
    s2.fill(0); t0.fill(0);
    key.s2h = s2h; key.t0h = t0h; key.pending = null;
}
function destroyKey(key) {
    key.keySeed.fill(0);
    for (let i = 0; i < 4; i++) {
        key.s1h[i].fill(0);
        if (key.s2h !== null) { key.s2h[i].fill(0); key.t0h[i].fill(0); }
    }
    if (key.pending !== null) { key.pending.s2.fill(0); key.pending.t0.fill(0); }
}
/** ML-DSA.KeyGen_internal: the key for the 32-byte value FIPS 204 calls xi. */
function keyFromXi(xi, publicOut, secretOut) {
    shake256(private128, 128, xi, FOUR_BY_FOUR);
    const rho = private128.subarray(0, 32), rhoPrime = private128.subarray(32, 96), keySeed = private128.subarray(96, 128);
    for (let i = 0; i < 4; i++) { sampleSecret(Y[i], rhoPrime, i); sampleSecret(ZV[i], rhoPrime, 4 + i); }
    return buildKey(rho, keySeed, Y, ZV, publicOut, secretOut, undefined);
}
/** The key for a private key in the FIPS 204 encoding, or null when its parts disagree. */
function keyFromSecret(secret, publicOut) {
    let valid = true;
    for (let i = 0; i < 4; i++) {
        if (!unpackBits(Y[i], secret, 128 + 96 * i, 3, 2, -1, 4)) valid = false;
        if (!unpackBits(ZV[i], secret, 512 + 96 * i, 3, 2, -1, 4)) valid = false;
        unpackBits(R[i], secret, 896 + 416 * i, 13, 4096, -1, 8191);
    }
    if (!valid) return null;
    const expected = [Int32Array.from(R[0]), Int32Array.from(R[1]), Int32Array.from(R[2]), Int32Array.from(R[3])];
    const key = buildKey(secret.subarray(0, 32), secret.subarray(32, 64), Y, ZV, publicOut, undefined, expected);
    for (const each of expected) each.fill(0);
    if (key === null) return null;
    let differ = 0;
    for (let i = 0; i < 64; i++) differ |= key.tr[i] ^ secret[64 + i];
    return differ === 0 ? key : null;
}

/** mu = H(tr, 0, the context's length, the context, the message). */
function hashMessage(tr, context, message) {
    messagePrefix[0] = 0;
    messagePrefix[1] = context === undefined ? 0 : context.length;
    xofStart(136);
    xofAbsorb(tr, 0, 64);
    xofAbsorb(messagePrefix, 0, 2);
    if (context !== undefined) xofAbsorb(context, 0, context.length);
    xofAbsorb(message, 0, message.length);
    xofFinish();
    xofSqueeze(mu, 0, 64);
}

/** ML-DSA.Sign_internal over the mu already in scratch. */
function signInto(out, key, random) {
    if (key.pending !== null) prepareSigning(key);
    const { matrix, s1h, s2h, t0h } = key;
    shake256(stage, 64, key.keySeed, random, mu);
    for (let kappa = 0; ; kappa += 4) {
        if (kappa > 65532) throw new Error("No signature was found");
        for (let i = 0; i < 4; i++) {
            stage[64] = kappa + i; stage[65] = (kappa + i) >> 8;
            xofStart(136);
            xofAbsorb(stage, 0, 66);
            xofFinish();
            xofSqueeze(mask, 0, 576);
            unpackMask(Y[i], mask, 0);
            YH[i].set(Y[i]);
            ntt(YH[i]);
        }
        for (let i = 0; i < 4; i++) {
            const w = W[i];
            rowTimes(w, matrix, i, YH);
            inverseNtt(w);
            for (let n = 0, h = 256 * i; n < 256; n++, h++) {
                const x = w[n];
                const r = (x - Q * (((x * QINV - 0.5) + ROUND) - ROUND)) | 0;
                let r1 = (r + 127) >> 7;
                r1 = (r1 * 11275 + 8388608) >> 24;
                r1 ^= ((43 - r1) >> 31) & r1;
                w[n] = r;
                highParts[h] = r1;
            }
            packHigh(packedHigh, 192 * i, highParts, 256 * i);
        }
        shake256(out, 32, mu, packedHigh);
        sampleChallenge(C, out, 0);
        ntt(C);
        let rejected = false;
        // z = y + c * s1, every coefficient short of GAMMA1 - BETA.
        for (let i = 0; i < 4 && !rejected; i++) {
            const z = ZV[i], y = Y[i];
            multiply(T, C, s1h[i]);
            inverseNtt(T);
            for (let n = 0; n < 256; n++) {
                const value = y[n] + T[n];
                z[n] = value;
                if (value * value >= Z_LIMIT) rejected = true;
            }
        }
        // The low part of w - c * s2, every coefficient short of GAMMA2 - BETA.
        for (let i = 0; i < 4 && !rejected; i++) {
            const r = R[i], w = W[i];
            multiply(T, C, s2h[i]);
            inverseNtt(T);
            for (let n = 0, h = 256 * i; n < 256; n++, h++) {
                const x = w[n] - T[n];
                const value = (x - Q * (((x * QINV - 0.5) + ROUND) - ROUND)) | 0;
                let r1 = (value + 127) >> 7;
                r1 = (r1 * 11275 + 8388608) >> 24;
                r1 ^= ((43 - r1) >> 31) & r1;
                let r0 = value - r1 * 190464;
                r0 -= ((4190208 - r0) >> 31) & Q;
                r[n] = value;
                kept1[h] = r1;
                if (r0 * r0 >= LOW_LIMIT) rejected = true;
            }
        }
        // A hint wherever adding c * t0 changes the high part: at most eighty of them.
        let count = 0;
        for (let i = 0; i < 4 && !rejected; i++) {
            const r = R[i];
            multiply(T, C, t0h[i]);
            inverseNtt(T);
            for (let n = 0, h = 256 * i; n < 256; n++, h++) {
                const ct0 = T[n];
                if (ct0 * ct0 >= HINT_LIMIT) rejected = true;
                const x = r[n] + ct0;
                const value = (x - Q * (((x * QINV - 0.5) + ROUND) - ROUND)) | 0;
                let r1 = (value + 127) >> 7;
                r1 = (r1 * 11275 + 8388608) >> 24;
                r1 ^= ((43 - r1) >> 31) & r1;
                const hint = r1 !== kept1[h] ? 1 : 0;
                hints[h] = hint;
                count += hint;
            }
        }
        if (rejected || count > OMEGA) continue;
        for (let i = 0; i < 4; i++) packMask(out, 32 + 576 * i, ZV[i]);
        let index = 0;
        out.fill(0, 2336, 2420);
        for (let i = 0; i < 4; i++) {
            for (let n = 0, h = 256 * i; n < 256; n++, h++) if (hints[h] !== 0) out[2336 + index++] = n;
            out[2336 + OMEGA + i] = index;
        }
        return;
    }
}

/** What verification needs from a public key: the matrix, t1 * 2^13 transformed, and the key's hash. */
function publicKeyParts(publicKey) {
    const matrix = newMatrix();
    expandMatrix(matrix, publicKey);
    const t1h = newKept();
    for (let i = 0; i < 4; i++) {
        unpackBits(T, publicKey, 32 + 320 * i, 10, 0, 8192, 1023);
        ntt(T);
        t1h[i].set(T);
    }
    const tr = new Uint8Array(64);
    shake256(tr, 64, publicKey);
    return { matrix, t1h, tr };
}
/** ML-DSA.Verify_internal over the mu already in scratch. */
function verifyParts(parts, signature, from) {
    const { matrix, t1h } = parts;
    for (let i = 0; i < 4; i++) {
        const z = YH[i];
        unpackMask(z, signature, from + 32 + 576 * i);
        let over = false;
        for (let n = 0; n < 256; n++) if (z[n] * z[n] >= Z_LIMIT) over = true;
        if (over) return false;
    }
    // The hints: positions rising within each polynomial, counts rising across them, nothing after the last.
    hints.fill(0);
    const hintAt = from + 2336;
    let index = 0;
    for (let i = 0; i < 4; i++) {
        const end = signature[hintAt + OMEGA + i];
        if (end < index || end > OMEGA) return false;
        for (const first = index; index < end; index++) {
            if (index > first && signature[hintAt + index - 1] >= signature[hintAt + index]) return false;
            hints[256 * i + signature[hintAt + index]] = 1;
        }
    }
    for (; index < OMEGA; index++) if (signature[hintAt + index] !== 0) return false;
    for (let i = 0; i < 4; i++) ntt(YH[i]);
    sampleChallenge(C, signature, from);
    ntt(C);
    for (let i = 0; i < 4; i++) {
        rowTimesLess(T, matrix, i, YH, C, t1h[i]);
        inverseNtt(T);
        for (let n = 0, h = 256 * i; n < 256; n++, h++) {
            const x = T[n];
            const r = (x - Q * (((x * QINV - 0.5) + ROUND) - ROUND)) | 0;
            let r1 = (r + 127) >> 7;
            r1 = (r1 * 11275 + 8388608) >> 24;
            r1 ^= ((43 - r1) >> 31) & r1;
            if (hints[h] !== 0) {
                let r0 = r - r1 * 190464;
                r0 -= ((4190208 - r0) >> 31) & Q;
                r1 = r0 > 0 ? (r1 === 43 ? 0 : r1 + 1) : (r1 === 0 ? 43 : r1 - 1);
            }
            highParts[h] = r1;
        }
        packHigh(packedHigh, 192 * i, highParts, 256 * i);
    }
    shake256(block, 32, mu, packedHigh);
    let differ = 0;
    for (let i = 0; i < 32; i++) differ |= block[i] ^ signature[from + i];
    return differ === 0;
}

function readContext(options) {
    const context = options.context;
    if (context !== undefined && (!(context instanceof Uint8Array) || context.length > 255)) {
        throw new RangeError("A context is a Uint8Array of at most 255 bytes");
    }
    return context;
}
function fillRandom(out, options) {
    const random = options.random;
    if (random !== undefined) {
        if (typeof random !== "function") throw new TypeError("options.random must fill a Uint8Array");
        Reflect.apply(random, options, [out]);
    } else {
        const host = globalThis.crypto;
        if (!host || typeof host.getRandomValues !== "function") {
            throw new Error("No secure random source is available; pass options.random, or deterministic: true where it applies");
        }
        host.getRandomValues(out);
    }
    let any = 0;
    for (let i = 0; i < out.length; i++) any |= out[i];
    if (any === 0) throw new Error("The random source returned no entropy");
}

// ---- Typed signer addresses -----------------------------------------------

const ED25519 = Object.freeze({ id: 0, name: "Ed25519", bumpBytes: 0, publicKeyBytes: 0, signatureBytes: 64, entryBytes: 65 });
const ML_DSA_44 = Object.freeze({ id: 1, name: "ML-DSA-44", bumpBytes: 1, publicKeyBytes: PUBLIC_BYTES, signatureBytes: SIGNATURE_BYTES, entryBytes: 2 + PUBLIC_BYTES + SIGNATURE_BYTES });
const ARTEMIS_SIGNATURE_SCHEMES = Object.freeze({ ed25519: ED25519, mlDsa44: ML_DSA_44 });
const schemeById = id => id === 0 ? ED25519 : id === 1 ? ML_DSA_44 : undefined;

// "typed-signer", the scheme, the key's hash, the bump, the System Program's address, the derived-address marker.
const addressInput = new Uint8Array(99);
addressInput.set(ascii("typed-signer"), 0);
addressInput.set(ascii("ProgramDerivedAddress"), 78);

function typedScheme(id) {
    const scheme = schemeById(id);
    if (scheme === undefined || scheme.id === 0) throw new RangeError("Expected a signature scheme whose address is derived from its public key");
    return scheme;
}
/** The 32 bytes for this scheme, key hash and bump, or null when they are a point on the curve. */
function deriveTypedAddress(scheme, keyHash, bump) {
    addressInput[12] = scheme;
    addressInput.set(keyHash, 13);
    addressInput[45] = bump;
    const derived = artemisSha256(addressInput);
    return isArtemisOnCurve(derived) ? null : derived;
}
function typedSignerInput(input, what) {
    if (input === null || typeof input !== "object") throw new TypeError("Expected " + what);
    const scheme = typedScheme(input.scheme);
    requireBytes(input.publicKey, scheme.publicKeyBytes, "a public key");
    return scheme;
}

/**
 * The address a typed signer's key signs for, and its bump: the highest bump
 * whose derivation is off the curve, as find_program_address returns.
 */
function findArtemisTypedSignerAddress(input) {
    const scheme = typedSignerInput(input, "{ scheme, publicKey }");
    const keyHash = artemisSha256(input.publicKey);
    for (let bump = 255; bump > 0; bump--) {
        const derived = deriveTypedAddress(scheme.id, keyHash, bump);
        if (derived !== null) return Object.freeze([encodeArtemisAddress(derived), bump]);
    }
    throw new RangeError("No bump produces an address off the curve");
}
/** The address for a given bump, or an error when that derivation lands on the curve. */
function createArtemisTypedSignerAddress(input) {
    const scheme = typedSignerInput(input, "{ scheme, publicKey, bump }");
    const bump = input.bump;
    if (!Number.isInteger(bump) || bump < 0 || bump > 255) throw new RangeError("A bump is an integer from 0 to 255");
    const derived = deriveTypedAddress(scheme.id, artemisSha256(input.publicKey), bump);
    if (derived === null) throw new RangeError("This bump produces an address on the curve");
    return encodeArtemisAddress(derived);
}

// ---- ML-DSA-44 key pairs --------------------------------------------------

/** The address and bump of a key, derived the first time either is read. */
// The key pairs and verifiers made here, each with the public key it holds and its address,
// so a transaction naming one does not derive that address again.
const issued = new WeakMap();

function lazyAddress(publicKey) {
    let found;
    return () => found ?? (found = findArtemisTypedSignerAddress({ scheme: 1, publicKey }));
}

/**
 * A signing key from a 32-byte seed, or from a 2,560-byte private key in the
 * FIPS 204 encoding. A seed is taken the way SIMD-0759 derives a key from it
 * unless options.derivation is "fips-204", which uses the seed as the standard's
 * own key generation input. An imported private key is refused unless its
 * parts agree with each other. The secret stays inside the closure unless the
 * pair was created extractable.
 */
function createArtemisMlDsaKeyPair(secret, options) {
    if (!(secret instanceof Uint8Array) || (secret.length !== 32 && secret.length !== SECRET_BYTES)) {
        throw new RangeError("Expected a 32-byte seed or a 2,560-byte private key");
    }
    const { extractable: wanted, derivation = "simd-0759" } = requireOptions(options, "key pair");
    if (derivation !== "simd-0759" && derivation !== "fips-204") throw new RangeError("Unknown key derivation");
    const extractable = wanted === true;
    const publicKey = new Uint8Array(PUBLIC_BYTES);
    let key, seed = null, encoded = null;
    try {
        if (secret.length === 32) {
            if (extractable) { seed = secret.slice(); encoded = new Uint8Array(SECRET_BYTES); }
            if (derivation === "fips-204") key = keyFromXi(secret, publicKey, encoded ?? undefined);
            else {
                const joined = new Uint8Array(SOLANA_DERIVATION.length + 32);
                joined.set(SOLANA_DERIVATION, 0);
                joined.set(secret, SOLANA_DERIVATION.length);
                const xi = artemisSha256(joined);
                joined.fill(0);
                try { key = keyFromXi(xi, publicKey, encoded ?? undefined); } finally { xi.fill(0); }
            }
        } else {
            key = keyFromSecret(secret, publicKey);
            if (key === null) throw new RangeError("The parts of this private key do not belong together");
            if (extractable) encoded = secret.slice();
        }
    } finally {
        scrubSecrets();
    }
    const where = lazyAddress(publicKey);
    let live = true;
    const alive = () => { if (!live) throw new Error("This key pair was destroyed"); };
    const extract = () => { alive(); if (!extractable) throw new Error("This key pair is not extractable"); };
    const pair = Object.freeze({
        scheme: 1,
        algorithm: "ML-DSA-44",
        get address() { return where()[0]; },
        get bump() { return where()[1]; },
        extractable,
        get publicKey() { return publicKey.slice(); },
        /**
         * A 2,420-byte signature. Hedged with 32 fresh random bytes unless
         * options.deterministic is true, as FIPS 204 allows either.
         */
        sign(message, options) {
            alive();
            requireBytes(message, undefined, "message bytes");
            const settings = requireOptions(options, "signing");
            const context = readContext(settings);
            const random = new Uint8Array(32);
            if (settings.deterministic !== true) fillRandom(random, settings);
            const out = new Uint8Array(SIGNATURE_BYTES);
            try {
                hashMessage(key.tr, context, message);
                signInto(out, key, random);
            } finally {
                random.fill(0);
                mu.fill(0);
                scrubSecrets();
            }
            return out;
        },
        /** The seed this pair was created from. */
        seed() {
            extract();
            if (seed === null) throw new Error("This key pair was not created from a seed");
            return seed.slice();
        },
        /** The 2,560-byte private key of FIPS 204. */
        secretKey() {
            extract();
            return encoded.slice();
        },
        destroy() {
            live = false;
            destroyKey(key);
            if (seed !== null) seed.fill(0);
            if (encoded !== null) encoded.fill(0);
        }
    });
    issued.set(pair, { publicKey, where });
    return pair;
}

/**
 * A new key pair from 32 random bytes, taken the way SIMD-0759 derives a key
 * from a seed. The bytes come from options.random when given, otherwise from
 * the host's crypto.getRandomValues; there is no weaker fallback.
 */
function generateArtemisMlDsaKeyPair(options) {
    const settings = requireOptions(options, "key pair");
    const seed = new Uint8Array(32);
    try {
        fillRandom(seed, settings);
        return createArtemisMlDsaKeyPair(seed, { extractable: settings.extractable, derivation: settings.derivation });
    } finally {
        seed.fill(0);
    }
}

/**
 * A verifier that has done the work a public key costs once: expanding its
 * matrix, transforming t1, hashing the key and deriving its address.
 */
function createArtemisMlDsaVerifier(publicKey) {
    const held = requireBytes(publicKey, PUBLIC_BYTES, "a public key").slice();
    const parts = publicKeyParts(held), where = lazyAddress(held);
    const verifier = Object.freeze({
        scheme: 1,
        algorithm: "ML-DSA-44",
        get address() { return where()[0]; },
        get bump() { return where()[1]; },
        get publicKey() { return held.slice(); },
        verify(signature, message, options) {
            requireBytes(signature, SIGNATURE_BYTES, "a signature");
            requireBytes(message, undefined, "message bytes");
            hashMessage(parts.tr, readContext(requireOptions(options, "verification")), message);
            return verifyParts(parts, signature, 0);
        }
    });
    issued.set(verifier, { publicKey: held, where });
    return verifier;
}

/**
 * Verify an ML-DSA-44 signature as FIPS 204 specifies. Returns false for a
 * signature that does not verify; throws only when an argument has the wrong
 * type or length.
 */
function verifyArtemisMlDsaSignature(publicKey, signature, message, options) {
    requireBytes(publicKey, PUBLIC_BYTES, "a public key");
    requireBytes(signature, SIGNATURE_BYTES, "a signature");
    requireBytes(message, undefined, "message bytes");
    const context = readContext(requireOptions(options, "verification"));
    const parts = publicKeyParts(publicKey);
    hashMessage(parts.tr, context, message);
    return verifyParts(parts, signature, 0);
}

// ---- V2 transactions ------------------------------------------------------

const PROPOSED_V2_LIMITS = Object.freeze({ maxTransactionSize: 8192, maxSignatures: 12, maxAccounts: 64, maxInstructions: 64 });
const WIDE = 65535;
// Signing is not where a size policy is applied.
const UNBOUNDED = Object.freeze({ maxTransactionSize: WIDE, maxSignatures: 255, maxAccounts: 255, maxInstructions: 255 });
const fail = message => { throw new RangeError(message); };

function v2Limits(limits) {
    if (limits === undefined) return PROPOSED_V2_LIMITS;
    if (limits === null || typeof limits !== "object") throw new TypeError("Invalid V2 limits");
    const size = limits.maxTransactionSize;
    if (!Number.isSafeInteger(size) || size < 107 || size > WIDE) fail("Invalid transaction limit");
    return limits;
}
// The message is laid out and checked as a V1 message whose size is settled afterwards.
const asV1 = limits => ({ maxTransactionSize: WIDE, maxSignatures: limits.maxSignatures, maxAccounts: limits.maxAccounts, maxInstructions: limits.maxInstructions });

function addressBytes(value) {
    return typeof value === "string" ? decodeArtemisAddress(value) : requireBytes(value, 32, "an address");
}
/** Typed signers by address, each checked against the address its key and bump derive. */
function readTypedSigners(list) {
    const byAddress = new Map();
    if (list === undefined) return byAddress;
    if (!Array.isArray(list)) throw new TypeError("Expected an array of typed signers");
    for (const each of list) {
        if (each === null || typeof each !== "object") throw new TypeError("Expected a typed signer");
        const own = issued.get(each);
        let scheme, publicKey, address, bump;
        if (own !== undefined) {
            [address, bump] = own.where();
            scheme = ML_DSA_44;
            publicKey = own.publicKey;
        } else {
            scheme = typedScheme(each.scheme);
            publicKey = requireBytes(each.publicKey, scheme.publicKeyBytes, "a public key");
            bump = each.bump;
            address = createArtemisTypedSignerAddress({ scheme: scheme.id, publicKey, bump });
            if (each.address !== undefined && encodeArtemisAddress(addressBytes(each.address)) !== address) {
                fail("A typed signer's address is not the one its key and bump derive");
            }
        }
        if (byAddress.has(address)) fail("Duplicate typed signer");
        byAddress.set(address, { scheme, publicKey, bump });
    }
    return byAddress;
}
function v2Footprint(v1, typed, limits) {
    const transactionBytes = v1.messageBytes + 65 * (v1.signatures - typed) + ML_DSA_44.entryBytes * typed;
    if (transactionBytes > limits.maxTransactionSize) fail("V2 transaction byte limit exceeded");
    return Object.freeze({ version: 2, messageBytes: v1.messageBytes, transactionBytes, accounts: v1.accounts,
        signatures: v1.signatures, typedSignatures: typed, instructions: v1.instructions });
}

/** Measure the exact signed size of a V2 transaction. Every typed signer listed is counted as a signer. */
function measureArtemisV2(input) {
    if (input === null || typeof input !== "object") throw new TypeError("Expected a V2 transaction input");
    const limits = v2Limits(input.limits);
    const typed = readTypedSigners(input.typedSigners);
    const v1 = measureArtemisV1({ ...input, limits: asV1(limits) });
    if (typed.size > v1.signatures) fail("A typed signer is not a signer of this transaction");
    return v2Footprint(v1, typed.size, limits);
}

/**
 * Compile instructions into a V2 transaction: the V1 message under version
 * byte 130, then one typed entry for each signer with its scheme, and for a
 * typed signer its bump and public key, in place and its signature zeroed.
 * A signer not listed in typedSigners signs with Ed25519.
 */
function compileArtemisV2(input) {
    if (input === null || typeof input !== "object") throw new TypeError("Expected a V2 transaction input");
    const limits = v2Limits(input.limits);
    const typed = readTypedSigners(input.typedSigners);
    const v1 = compileArtemisV1({ ...input, limits: asV1(limits) });
    const messageLength = v1.footprint.messageBytes;
    const entries = [];
    let found = 0;
    for (const key of v1.signerKeys) {
        const address = encodeArtemisAddress(key);
        const entry = typed.get(address);
        if (entry !== undefined) found++;
        entries.push({ address, entry });
    }
    if (found !== typed.size) fail("A typed signer is not a signer of this transaction");
    const footprint = v2Footprint(v1.footprint, found, limits);
    const wire = new Uint8Array(footprint.transactionBytes);
    wire.set(v1.messageBytes, 0);
    wire[0] = 0x82;
    const signers = [];
    let p = messageLength;
    for (const { address, entry } of entries) {
        if (entry === undefined) {
            wire[p] = 0;
            signers.push(Object.freeze({ address, scheme: 0, signatureOffset: p + 1, signatureBytes: 64 }));
            p += 65;
        } else {
            wire[p] = entry.scheme.id;
            wire[p + 1] = entry.bump;
            wire.set(entry.publicKey, p + 2);
            signers.push(Object.freeze({ address, scheme: entry.scheme.id, signatureOffset: p + 2 + entry.scheme.publicKeyBytes, signatureBytes: entry.scheme.signatureBytes }));
            p += entry.scheme.entryBytes;
        }
    }
    return { footprint, transactionBytes: wire, messageBytes: wire.subarray(0, messageLength), signerKeys: v1.signerKeys, signers: Object.freeze(signers) };
}

/** Where the message of a V2 transaction ends, found by reading it forward. */
function v2MessageEnd(wire) {
    if (wire.length < 42) fail("Truncated V2 header");
    if (wire[0] !== 0x82) fail("Expected V2 transaction");
    let words = 0;
    for (let i = 4; i < 8; i++) for (let bits = wire[i]; bits !== 0; bits >>= 1) words += bits & 1;
    const headers = 42 + 32 * wire[41] + 4 * words, count = wire[40];
    let end = headers + 4 * count;
    if (end > wire.length) fail("Truncated V2 message");
    for (let i = 0; i < count; i++) {
        const h = headers + 4 * i;
        end += wire[h + 1] + (wire[h + 2] | wire[h + 3] << 8);
    }
    if (end > wire.length) fail("Truncated V2 message");
    return end;
}

/**
 * Inspect a complete V2 transaction. The message is held to every rule a V1
 * message is, and the typed entries must name known schemes and end exactly
 * where the transaction does. Byte accessors copy only the requested region.
 */
function inspectArtemisV2Transaction(input, limits) {
    const policy = v2Limits(limits);
    requireBytes(input, undefined, "a V2 transaction");
    if (input.length > policy.maxTransactionSize) fail("V2 transaction byte limit exceeded");
    const wire = new Uint8Array(input);
    const messageEnd = v2MessageEnd(wire), signers = wire[1];
    const image = new Uint8Array(messageEnd + 64 * signers);
    image.set(wire.subarray(0, messageEnd), 0);
    image[0] = 0x81;
    const message = inspectArtemisV1Transaction(image, asV1(policy));
    const offsets = new Uint32Array(signers), schemes = [];
    let p = messageEnd, typed = 0;
    for (let i = 0; i < signers; i++) {
        if (p >= wire.length) fail("Truncated V2 signatures");
        const scheme = schemeById(wire[p]);
        if (scheme === undefined) fail("Unknown signature scheme");
        if (scheme.id !== 0) typed++;
        offsets[i] = p;
        schemes.push(scheme);
        p += scheme.entryBytes;
    }
    if (p !== wire.length) fail("Unexpected V2 signature length");
    const footprint = Object.freeze({ version: 2, messageBytes: messageEnd, transactionBytes: wire.length,
        accounts: message.footprint.accounts, signatures: signers, typedSignatures: typed, instructions: message.footprint.instructions });
    function entry(index) {
        if (!Number.isSafeInteger(index) || index < 0 || index >= signers) fail("Invalid signature index");
        return index;
    }
    const signatureStart = i => offsets[i] + 1 + schemes[i].bumpBytes + schemes[i].publicKeyBytes;
    return Object.freeze({
        footprint, header: message.header, config: message.config,
        getLifetime: message.getLifetime, getAccount: message.getAccount, isSigner: message.isSigner,
        isWritable: message.isWritable, getInstruction: message.getInstruction,
        validateResourceConfig: message.validateResourceConfig,
        getSignerScheme(index) { return schemes[entry(index)].id; },
        /** The bump a typed signer's entry carries, or undefined for Ed25519. */
        getSignerBump(index) { const i = entry(index); return schemes[i].bumpBytes === 0 ? undefined : wire[offsets[i] + 1]; },
        /** The public key a typed signer's entry carries, or undefined for Ed25519, whose address is its key. */
        getSignerPublicKey(index) {
            const i = entry(index);
            return schemes[i].publicKeyBytes === 0 ? undefined : wire.slice(offsets[i] + 2, offsets[i] + 2 + schemes[i].publicKeyBytes);
        },
        getSignature(index) { const i = entry(index), start = signatureStart(i); return wire.slice(start, start + schemes[i].signatureBytes); },
        hasSignature(index) {
            const i = entry(index), start = signatureStart(i);
            for (let q = start, end = start + schemes[i].signatureBytes; q < end; q++) if (wire[q] !== 0) return true;
            return false;
        },
        getMessageBytes() { return wire.slice(0, messageEnd); },
        getTransactionBytes() { return wire.slice(); }
    });
}

/**
 * Write the signatures of the given key pairs into a copy of a V2 transaction.
 * Each key pair must be a signer of it, with the scheme its entry names and,
 * for a typed signer, the bump and public key its entry carries. Signing
 * options (deterministic, random) apply to ML-DSA-44 signatures.
 */
function signArtemisV2Transaction(transactionBytes, keyPairs, options) {
    const settings = requireOptions(options, "signing");
    const view = inspectArtemisV2Transaction(transactionBytes, settings.limits ?? UNBOUNDED);
    if (!Array.isArray(keyPairs)) throw new TypeError("Expected an array of key pairs");
    const wire = view.getTransactionBytes(), message = view.getMessageBytes();
    const count = view.footprint.signatures;
    const positions = new Map();
    let p = message.length;
    for (let i = 0; i < count; i++) {
        const scheme = schemeById(view.getSignerScheme(i));
        positions.set(encodeArtemisAddress(view.getAccount(i)), { scheme, at: p });
        p += scheme.entryBytes;
    }
    for (const pair of keyPairs) {
        if (pair === null || typeof pair !== "object" || typeof pair.sign !== "function") throw new TypeError("Expected a key pair");
        const place = positions.get(pair.address);
        if (place === undefined) fail("A key pair is not a signer of this transaction");
        const scheme = pair.scheme === undefined ? 0 : pair.scheme;
        if (scheme !== place.scheme.id) fail("A key pair does not sign with the scheme its entry names");
        if (scheme === 0) {
            wire.set(requireBytes(pair.sign(message), 64, "a signature"), place.at + 1);
        } else {
            const publicKey = pair.publicKey;
            let differ = wire[place.at + 1] ^ pair.bump;
            for (let i = 0; i < publicKey.length; i++) differ |= wire[place.at + 2 + i] ^ publicKey[i];
            if (differ !== 0) fail("A key pair is not the one its entry carries");
            const signature = pair.sign(message, { deterministic: settings.deterministic, random: settings.random });
            wire.set(requireBytes(signature, place.scheme.signatureBytes, "a signature"), place.at + 2 + place.scheme.publicKeyBytes);
        }
    }
    return wire;
}

/**
 * A verifier of V2 transactions that keeps the prepared keys of the signers
 * it has seen, up to options.keys of each scheme (16 unless given). A typed
 * signer's key is kept from its first transaction; an Ed25519 key is prepared
 * when it signs a second one. A transaction is verified from its bytes alone:
 * an Ed25519 entry against the address in its place, a typed entry against
 * the address its scheme, bump and public key derive, which must be off the
 * curve and equal to that address.
 */
function createArtemisV2Verifier(options) {
    const settings = requireOptions(options, "verifier");
    const limits = v2Limits(settings.limits);
    const most = settings.keys === undefined ? 16 : settings.keys;
    if (!Number.isSafeInteger(most) || most < 0 || most > 4096) fail("Invalid key count");
    const prepared = new Map(), seen = new Map();
    // An Ed25519 address maps to null from its first signature and to a verifier from its second.
    function verifyEd25519(address, key, signature, message) {
        if (most === 0) return verifyArtemisSignature(key, signature, message);
        const known = seen.get(address);
        if (known === undefined) {
            if (seen.size >= most) seen.delete(seen.keys().next().value);
            seen.set(address, null);
            return verifyArtemisSignature(key, signature, message);
        }
        const verifier = known === null ? createArtemisVerifier(key) : known;
        seen.delete(address);
        seen.set(address, verifier);
        return verifier.verify(signature, message);
    }
    function partsFor(address, bump, publicKey) {
        const known = prepared.get(address);
        if (known !== undefined && known.bump === bump) {
            let differ = 0;
            for (let i = 0; i < PUBLIC_BYTES; i++) differ |= known.publicKey[i] ^ publicKey[i];
            if (differ === 0) {
                prepared.delete(address);
                prepared.set(address, known);
                return known.parts;
            }
        }
        const derived = deriveTypedAddress(1, artemisSha256(publicKey), bump);
        if (derived === null || encodeArtemisAddress(derived) !== address) return null;
        const parts = publicKeyParts(publicKey);
        if (most > 0) {
            if (prepared.size >= most && !prepared.has(address)) prepared.delete(prepared.keys().next().value);
            prepared.set(address, { bump, publicKey, parts });
        }
        return parts;
    }
    return function verifyArtemisV2(transactionBytes) {
        const view = inspectArtemisV2Transaction(transactionBytes, limits);
        const message = view.getMessageBytes();
        const signers = [];
        let valid = true;
        for (let i = 0; i < view.footprint.signatures; i++) {
            const address = encodeArtemisAddress(view.getAccount(i)), scheme = view.getSignerScheme(i);
            let status;
            if (scheme === 0) {
                status = !view.hasSignature(i) ? "missing"
                    : verifyEd25519(address, view.getAccount(i), view.getSignature(i), message) ? "valid" : "invalid";
            } else {
                const parts = partsFor(address, view.getSignerBump(i), view.getSignerPublicKey(i));
                if (parts === null) status = "wrong-address";
                else if (!view.hasSignature(i)) status = "missing";
                else {
                    hashMessage(parts.tr, undefined, message);
                    status = verifyParts(parts, view.getSignature(i), 0) ? "valid" : "invalid";
                }
            }
            if (status !== "valid") valid = false;
            signers.push(Object.freeze({ address, scheme, status }));
        }
        return Object.freeze({ valid, signers: Object.freeze(signers) });
    };
}

/** Verify every signature of a V2 transaction from its bytes alone. */
function verifyArtemisV2Transaction(transactionBytes, options) {
    return createArtemisV2Verifier({ limits: requireOptions(options, "verification").limits, keys: 0 })(transactionBytes);
}

module.exports = { ARTEMIS_TYPED_SIGNER_PROPOSAL, ARTEMIS_SIGNATURE_SCHEMES, PROPOSED_V2_LIMITS, artemisShake128, artemisShake256, createArtemisMlDsaKeyPair, generateArtemisMlDsaKeyPair, createArtemisMlDsaVerifier, verifyArtemisMlDsaSignature, findArtemisTypedSignerAddress, createArtemisTypedSignerAddress, measureArtemisV2, compileArtemisV2, inspectArtemisV2Transaction, signArtemisV2Transaction, createArtemisV2Verifier, verifyArtemisV2Transaction };

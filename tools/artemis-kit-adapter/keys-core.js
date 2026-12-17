"use strict";

const { decodeArtemisAddress, encodeArtemisAddress } = require("./address-core.js");

// Hashing, Ed25519 and address derivation with no host cryptography. The primitives
// never call SubtleCrypto or use bigint arithmetic, so the same code
// signs and derives on Node, in a browser and on Hermes.

function requireBytes(value, length, what) {
    if (!(value instanceof Uint8Array) || (length !== undefined && value.length !== length)) {
        throw new RangeError("Expected " + (what ?? "a Uint8Array") + (length === undefined ? "" : " of " + length + " bytes"));
    }
    return value;
}
function fromHex(text) {
    const bytes = new Uint8Array(text.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(text.slice(2 * i, 2 * i + 2), 16);
    return bytes;
}

// ---- SHA-256 and SHA-512 --------------------------------------------------

const K256 = new Int32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);
const K512 = new Int32Array([
    0x428a2f98, 0xd728ae22, 0x71374491, 0x23ef65cd, 0xb5c0fbcf, 0xec4d3b2f, 0xe9b5dba5, 0x8189dbbc,
    0x3956c25b, 0xf348b538, 0x59f111f1, 0xb605d019, 0x923f82a4, 0xaf194f9b, 0xab1c5ed5, 0xda6d8118,
    0xd807aa98, 0xa3030242, 0x12835b01, 0x45706fbe, 0x243185be, 0x4ee4b28c, 0x550c7dc3, 0xd5ffb4e2,
    0x72be5d74, 0xf27b896f, 0x80deb1fe, 0x3b1696b1, 0x9bdc06a7, 0x25c71235, 0xc19bf174, 0xcf692694,
    0xe49b69c1, 0x9ef14ad2, 0xefbe4786, 0x384f25e3, 0x0fc19dc6, 0x8b8cd5b5, 0x240ca1cc, 0x77ac9c65,
    0x2de92c6f, 0x592b0275, 0x4a7484aa, 0x6ea6e483, 0x5cb0a9dc, 0xbd41fbd4, 0x76f988da, 0x831153b5,
    0x983e5152, 0xee66dfab, 0xa831c66d, 0x2db43210, 0xb00327c8, 0x98fb213f, 0xbf597fc7, 0xbeef0ee4,
    0xc6e00bf3, 0x3da88fc2, 0xd5a79147, 0x930aa725, 0x06ca6351, 0xe003826f, 0x14292967, 0x0a0e6e70,
    0x27b70a85, 0x46d22ffc, 0x2e1b2138, 0x5c26c926, 0x4d2c6dfc, 0x5ac42aed, 0x53380d13, 0x9d95b3df,
    0x650a7354, 0x8baf63de, 0x766a0abb, 0x3c77b2a8, 0x81c2c92e, 0x47edaee6, 0x92722c85, 0x1482353b,
    0xa2bfe8a1, 0x4cf10364, 0xa81a664b, 0xbc423001, 0xc24b8b70, 0xd0f89791, 0xc76c51a3, 0x0654be30,
    0xd192e819, 0xd6ef5218, 0xd6990624, 0x5565a910, 0xf40e3585, 0x5771202a, 0x106aa070, 0x32bbd1b8,
    0x19a4c116, 0xb8d2d0c8, 0x1e376c08, 0x5141ab53, 0x2748774c, 0xdf8eeb99, 0x34b0bcb5, 0xe19b48a8,
    0x391c0cb3, 0xc5c95a63, 0x4ed8aa4a, 0xe3418acb, 0x5b9cca4f, 0x7763e373, 0x682e6ff3, 0xd6b2b8a3,
    0x748f82ee, 0x5defb2fc, 0x78a5636f, 0x43172f60, 0x84c87814, 0xa1f0ab72, 0x8cc70208, 0x1a6439ec,
    0x90befffa, 0x23631e28, 0xa4506ceb, 0xde82bde9, 0xbef9a3f7, 0xb2c67915, 0xc67178f2, 0xe372532b,
    0xca273ece, 0xea26619c, 0xd186b8c7, 0x21c0c207, 0xeada7dd6, 0xcde0eb1e, 0xf57d4f7f, 0xee6ed178,
    0x06f067aa, 0x72176fba, 0x0a637dc5, 0xa2c898a6, 0x113f9804, 0xbef90dae, 0x1b710b35, 0x131c471b,
    0x28db77f5, 0x23047d84, 0x32caab7b, 0x40c72493, 0x3c9ebe0a, 0x15c9bebc, 0x431d67c4, 0x9c100d4c,
    0x4cc5d4be, 0xcb3e42b6, 0x597f299c, 0xfc657e2a, 0x5fcb6fab, 0x3ad6faec, 0x6c44198c, 0x4a475817
]);
const H256 = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
const H512 = new Int32Array([
    0x6a09e667, 0xf3bcc908, 0xbb67ae85, 0x84caa73b, 0x3c6ef372, 0xfe94f82b, 0xa54ff53a, 0x5f1d36f1,
    0x510e527f, 0xade682d1, 0x9b05688c, 0x2b3e6c1f, 0x1f83d9ab, 0xfb41bd6b, 0x5be0cd19, 0x137e2179
]);
// Scratch for one synchronous call. Results never alias it.
const W256 = new Int32Array(64), W512 = new Int32Array(160);
const state256 = new Int32Array(8), state512 = new Int32Array(16);
const block256 = new Uint8Array(64), block512 = new Uint8Array(128);

function compress256(h, data, at, blocks) {
    const w = W256;
    for (; blocks > 0; blocks--, at += 64) {
        for (let i = 0; i < 16; i++) {
            const j = at + 4 * i;
            w[i] = (data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3];
        }
        for (let i = 16; i < 64; i++) {
            const x = w[i - 15], y = w[i - 2];
            w[i] = (w[i - 16] + ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ (x >>> 3)) +
                w[i - 7] + ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ (y >>> 10))) | 0;
        }
        let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
        for (let i = 0; i < 64; i++) {
            const t1 = (k + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) +
                ((e & f) ^ (~e & g)) + K256[i] + w[i]) | 0;
            const t2 = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) +
                ((a & b) ^ (a & c) ^ (b & c))) | 0;
            k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
        }
        h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
        h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0;
    }
}

// Each 64-bit word is a high and a low half. Low halves are summed as
// doubles, which hold five 32-bit terms exactly, and the overflow is carried.
const TWO32 = 4294967296;
function compress512(h, data, at, blocks) {
    const w = W512;
    for (; blocks > 0; blocks--, at += 128) {
        for (let i = 0; i < 32; i++) {
            const j = at + 4 * i;
            w[i] = (data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3];
        }
        for (let i = 32; i < 160; i += 2) {
            const xh = w[i - 30], xl = w[i - 29], yh = w[i - 4], yl = w[i - 3];
            const s0h = (xh >>> 1 | xl << 31) ^ (xh >>> 8 | xl << 24) ^ (xh >>> 7);
            const s0l = (xl >>> 1 | xh << 31) ^ (xl >>> 8 | xh << 24) ^ (xl >>> 7 | xh << 25);
            const s1h = (yh >>> 19 | yl << 13) ^ (yh << 3 | yl >>> 29) ^ (yh >>> 6);
            const s1l = (yl >>> 19 | yh << 13) ^ (yl << 3 | yh >>> 29) ^ (yl >>> 6 | yh << 26);
            const low = (w[i - 31] >>> 0) + (s0l >>> 0) + (w[i - 13] >>> 0) + (s1l >>> 0);
            w[i + 1] = low | 0;
            w[i] = (w[i - 32] + s0h + w[i - 14] + s1h + ((low / TWO32) | 0)) | 0;
        }
        let ah = h[0], al = h[1], bh = h[2], bl = h[3], ch = h[4], cl = h[5], dh = h[6], dl = h[7];
        let eh = h[8], el = h[9], fh = h[10], fl = h[11], gh = h[12], gl = h[13], hh = h[14], hl = h[15];
        for (let i = 0; i < 160; i += 2) {
            const s1h = (eh >>> 14 | el << 18) ^ (eh >>> 18 | el << 14) ^ (el >>> 9 | eh << 23);
            const s1l = (el >>> 14 | eh << 18) ^ (el >>> 18 | eh << 14) ^ (eh >>> 9 | el << 23);
            const low1 = (hl >>> 0) + (s1l >>> 0) + (((el & fl) ^ (~el & gl)) >>> 0) + (K512[i + 1] >>> 0) + (w[i + 1] >>> 0);
            const t1l = low1 | 0;
            const t1h = (hh + s1h + ((eh & fh) ^ (~eh & gh)) + K512[i] + w[i] + ((low1 / TWO32) | 0)) | 0;
            const s0h = (ah >>> 28 | al << 4) ^ (al >>> 2 | ah << 30) ^ (al >>> 7 | ah << 25);
            const s0l = (al >>> 28 | ah << 4) ^ (ah >>> 2 | al << 30) ^ (ah >>> 7 | al << 25);
            const low2 = (s0l >>> 0) + (((al & bl) ^ (al & cl) ^ (bl & cl)) >>> 0);
            const t2l = low2 | 0;
            const t2h = (s0h + ((ah & bh) ^ (ah & ch) ^ (bh & ch)) + ((low2 / TWO32) | 0)) | 0;
            hh = gh; hl = gl; gh = fh; gl = fl; fh = eh; fl = el;
            const lowE = (dl >>> 0) + (t1l >>> 0);
            el = lowE | 0; eh = (dh + t1h + ((lowE / TWO32) | 0)) | 0;
            dh = ch; dl = cl; ch = bh; cl = bl; bh = ah; bl = al;
            const lowA = (t1l >>> 0) + (t2l >>> 0);
            al = lowA | 0; ah = (t1h + t2h + ((lowA / TWO32) | 0)) | 0;
        }
        let low = (h[1] >>> 0) + (al >>> 0); h[1] = low | 0; h[0] = (h[0] + ah + ((low / TWO32) | 0)) | 0;
        low = (h[3] >>> 0) + (bl >>> 0); h[3] = low | 0; h[2] = (h[2] + bh + ((low / TWO32) | 0)) | 0;
        low = (h[5] >>> 0) + (cl >>> 0); h[5] = low | 0; h[4] = (h[4] + ch + ((low / TWO32) | 0)) | 0;
        low = (h[7] >>> 0) + (dl >>> 0); h[7] = low | 0; h[6] = (h[6] + dh + ((low / TWO32) | 0)) | 0;
        low = (h[9] >>> 0) + (el >>> 0); h[9] = low | 0; h[8] = (h[8] + eh + ((low / TWO32) | 0)) | 0;
        low = (h[11] >>> 0) + (fl >>> 0); h[11] = low | 0; h[10] = (h[10] + fh + ((low / TWO32) | 0)) | 0;
        low = (h[13] >>> 0) + (gl >>> 0); h[13] = low | 0; h[12] = (h[12] + gh + ((low / TWO32) | 0)) | 0;
        low = (h[15] >>> 0) + (hl >>> 0); h[15] = low | 0; h[14] = (h[14] + hh + ((low / TWO32) | 0)) | 0;
    }
}

/**
 * Hash up to three byte ranges as one message without joining them. Whole
 * blocks are read in place; only the tail of a range is staged.
 */
function absorb(state, block, compress, a, aEnd, b, c) {
    const size = block.length;
    let staged = 0, total = 0;
    for (let p = 0; p < 3; p++) {
        const part = p === 0 ? a : p === 1 ? b : c;
        if (part === undefined) continue;
        const n = p === 0 ? aEnd : part.length;
        let at = 0;
        total += n;
        if (staged !== 0) {
            while (at < n && staged < size) block[staged++] = part[at++];
            if (staged < size) continue;
            compress(state, block, 0, 1);
            staged = 0;
        }
        const whole = ((n - at) / size) | 0;
        if (whole !== 0) { compress(state, part, at, whole); at += whole * size; }
        while (at < n) block[staged++] = part[at++];
    }
    block[staged++] = 0x80;
    if (staged > size - (size >> 3)) { block.fill(0, staged); compress(state, block, 0, 1); staged = 0; }
    block.fill(0, staged);
    const high = Math.floor(total / 0x20000000), low = total << 3;
    block[size - 8] = high >>> 24; block[size - 7] = high >>> 16; block[size - 6] = high >>> 8; block[size - 5] = high;
    block[size - 4] = low >>> 24; block[size - 3] = low >>> 16; block[size - 2] = low >>> 8; block[size - 1] = low;
    compress(state, block, 0, 1);
}
function emit(state, words, out, at) {
    for (let i = 0; i < words; i++) {
        const word = state[i];
        out[at++] = word >>> 24; out[at++] = word >>> 16; out[at++] = word >>> 8; out[at++] = word;
    }
}
function digest256(out, at, a, aEnd, b, c) {
    state256.set(H256);
    absorb(state256, block256, compress256, a, aEnd, b, c);
    emit(state256, 8, out, at);
}
function digest512(out, a, b, c) {
    state512.set(H512);
    absorb(state512, block512, compress512, a, a.length, b, c);
    emit(state512, 16, out, 0);
}

/** SHA-256 of one byte array, as 32 new bytes. */
function artemisSha256(bytes) {
    requireBytes(bytes);
    const out = new Uint8Array(32);
    digest256(out, 0, bytes, bytes.length);
    return out;
}
/** SHA-512 of one byte array, as 64 new bytes. */
function artemisSha512(bytes) {
    requireBytes(bytes);
    const out = new Uint8Array(64);
    digest512(out, bytes);
    return out;
}

// ---- The field GF(2^255 - 19) ---------------------------------------------

// Fifteen signed limbs of 17 bits in doubles: 15 * 17 is exactly 255, so the
// wrap constant is 19 and a column of fifteen products stays below 2^53 for
// limbs up to 2^20 in magnitude. Sums and differences of up to four products
// feed the next product without a carry in between.
//
// Every product ends with two passes in which each limb hands its excess to
// the next, then one more step from limb 0. The excess is the limb divided by
// the radix and rounded to nearest, which adding and subtracting 1.5 * 2^52
// does exactly for magnitudes below 2^51 without a call to Math.floor.
const RADIX = 131072, INV = 1 / 131072, MAGIC = 6755399441055744;
const fe = () => new Float64Array(15);

function fmul(o, a, b) {
    const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7],
        a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11], a12 = a[12], a13 = a[13], a14 = a[14];
    const b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3], b4 = b[4], b5 = b[5], b6 = b[6], b7 = b[7],
        b8 = b[8], b9 = b[9], b10 = b[10], b11 = b[11], b12 = b[12], b13 = b[13], b14 = b[14];
    const c1 = 19 * b1, c2 = 19 * b2, c3 = 19 * b3, c4 = 19 * b4, c5 = 19 * b5, c6 = 19 * b6, c7 = 19 * b7,
        c8 = 19 * b8, c9 = 19 * b9, c10 = 19 * b10, c11 = 19 * b11, c12 = 19 * b12, c13 = 19 * b13, c14 = 19 * b14;
    let t0 = a0*b0 + a1*c14 + a2*c13 + a3*c12 + a4*c11 + a5*c10 + a6*c9 + a7*c8 + a8*c7 + a9*c6 + a10*c5 + a11*c4 + a12*c3 + a13*c2 + a14*c1;
    let t1 = a0*b1 + a1*b0 + a2*c14 + a3*c13 + a4*c12 + a5*c11 + a6*c10 + a7*c9 + a8*c8 + a9*c7 + a10*c6 + a11*c5 + a12*c4 + a13*c3 + a14*c2;
    let t2 = a0*b2 + a1*b1 + a2*b0 + a3*c14 + a4*c13 + a5*c12 + a6*c11 + a7*c10 + a8*c9 + a9*c8 + a10*c7 + a11*c6 + a12*c5 + a13*c4 + a14*c3;
    let t3 = a0*b3 + a1*b2 + a2*b1 + a3*b0 + a4*c14 + a5*c13 + a6*c12 + a7*c11 + a8*c10 + a9*c9 + a10*c8 + a11*c7 + a12*c6 + a13*c5 + a14*c4;
    let t4 = a0*b4 + a1*b3 + a2*b2 + a3*b1 + a4*b0 + a5*c14 + a6*c13 + a7*c12 + a8*c11 + a9*c10 + a10*c9 + a11*c8 + a12*c7 + a13*c6 + a14*c5;
    let t5 = a0*b5 + a1*b4 + a2*b3 + a3*b2 + a4*b1 + a5*b0 + a6*c14 + a7*c13 + a8*c12 + a9*c11 + a10*c10 + a11*c9 + a12*c8 + a13*c7 + a14*c6;
    let t6 = a0*b6 + a1*b5 + a2*b4 + a3*b3 + a4*b2 + a5*b1 + a6*b0 + a7*c14 + a8*c13 + a9*c12 + a10*c11 + a11*c10 + a12*c9 + a13*c8 + a14*c7;
    let t7 = a0*b7 + a1*b6 + a2*b5 + a3*b4 + a4*b3 + a5*b2 + a6*b1 + a7*b0 + a8*c14 + a9*c13 + a10*c12 + a11*c11 + a12*c10 + a13*c9 + a14*c8;
    let t8 = a0*b8 + a1*b7 + a2*b6 + a3*b5 + a4*b4 + a5*b3 + a6*b2 + a7*b1 + a8*b0 + a9*c14 + a10*c13 + a11*c12 + a12*c11 + a13*c10 + a14*c9;
    let t9 = a0*b9 + a1*b8 + a2*b7 + a3*b6 + a4*b5 + a5*b4 + a6*b3 + a7*b2 + a8*b1 + a9*b0 + a10*c14 + a11*c13 + a12*c12 + a13*c11 + a14*c10;
    let t10 = a0*b10 + a1*b9 + a2*b8 + a3*b7 + a4*b6 + a5*b5 + a6*b4 + a7*b3 + a8*b2 + a9*b1 + a10*b0 + a11*c14 + a12*c13 + a13*c12 + a14*c11;
    let t11 = a0*b11 + a1*b10 + a2*b9 + a3*b8 + a4*b7 + a5*b6 + a6*b5 + a7*b4 + a8*b3 + a9*b2 + a10*b1 + a11*b0 + a12*c14 + a13*c13 + a14*c12;
    let t12 = a0*b12 + a1*b11 + a2*b10 + a3*b9 + a4*b8 + a5*b7 + a6*b6 + a7*b5 + a8*b4 + a9*b3 + a10*b2 + a11*b1 + a12*b0 + a13*c14 + a14*c13;
    let t13 = a0*b13 + a1*b12 + a2*b11 + a3*b10 + a4*b9 + a5*b8 + a6*b7 + a7*b6 + a8*b5 + a9*b4 + a10*b3 + a11*b2 + a12*b1 + a13*b0 + a14*c14;
    let t14 = a0*b14 + a1*b13 + a2*b12 + a3*b11 + a4*b10 + a5*b9 + a6*b8 + a7*b7 + a8*b6 + a9*b5 + a10*b4 + a11*b3 + a12*b2 + a13*b1 + a14*b0;
    let k0, k1, k2, k3, k4, k5, k6, k7, k8, k9, k10, k11, k12, k13, k14;
    k0 = (t0 * INV + MAGIC) - MAGIC, k1 = (t1 * INV + MAGIC) - MAGIC, k2 = (t2 * INV + MAGIC) - MAGIC, k3 = (t3 * INV + MAGIC) - MAGIC, k4 = (t4 * INV + MAGIC) - MAGIC, k5 = (t5 * INV + MAGIC) - MAGIC, k6 = (t6 * INV + MAGIC) - MAGIC, k7 = (t7 * INV + MAGIC) - MAGIC, k8 = (t8 * INV + MAGIC) - MAGIC, k9 = (t9 * INV + MAGIC) - MAGIC, k10 = (t10 * INV + MAGIC) - MAGIC, k11 = (t11 * INV + MAGIC) - MAGIC, k12 = (t12 * INV + MAGIC) - MAGIC, k13 = (t13 * INV + MAGIC) - MAGIC, k14 = (t14 * INV + MAGIC) - MAGIC;
    t0 += 19 * k14 - k0 * RADIX; t1 += k0 - k1 * RADIX; t2 += k1 - k2 * RADIX; t3 += k2 - k3 * RADIX; t4 += k3 - k4 * RADIX; t5 += k4 - k5 * RADIX; t6 += k5 - k6 * RADIX; t7 += k6 - k7 * RADIX; t8 += k7 - k8 * RADIX; t9 += k8 - k9 * RADIX; t10 += k9 - k10 * RADIX; t11 += k10 - k11 * RADIX; t12 += k11 - k12 * RADIX; t13 += k12 - k13 * RADIX; t14 += k13 - k14 * RADIX;
    k0 = (t0 * INV + MAGIC) - MAGIC, k1 = (t1 * INV + MAGIC) - MAGIC, k2 = (t2 * INV + MAGIC) - MAGIC, k3 = (t3 * INV + MAGIC) - MAGIC, k4 = (t4 * INV + MAGIC) - MAGIC, k5 = (t5 * INV + MAGIC) - MAGIC, k6 = (t6 * INV + MAGIC) - MAGIC, k7 = (t7 * INV + MAGIC) - MAGIC, k8 = (t8 * INV + MAGIC) - MAGIC, k9 = (t9 * INV + MAGIC) - MAGIC, k10 = (t10 * INV + MAGIC) - MAGIC, k11 = (t11 * INV + MAGIC) - MAGIC, k12 = (t12 * INV + MAGIC) - MAGIC, k13 = (t13 * INV + MAGIC) - MAGIC, k14 = (t14 * INV + MAGIC) - MAGIC;
    t0 += 19 * k14 - k0 * RADIX; t1 += k0 - k1 * RADIX; t2 += k1 - k2 * RADIX; t3 += k2 - k3 * RADIX; t4 += k3 - k4 * RADIX; t5 += k4 - k5 * RADIX; t6 += k5 - k6 * RADIX; t7 += k6 - k7 * RADIX; t8 += k7 - k8 * RADIX; t9 += k8 - k9 * RADIX; t10 += k9 - k10 * RADIX; t11 += k10 - k11 * RADIX; t12 += k11 - k12 * RADIX; t13 += k12 - k13 * RADIX; t14 += k13 - k14 * RADIX;
    k0 = (t0 * INV + MAGIC) - MAGIC;
    o[0] = t0 - k0 * RADIX; o[1] = t1 + k0; o[2] = t2; o[3] = t3; o[4] = t4; o[5] = t5; o[6] = t6; o[7] = t7; o[8] = t8; o[9] = t9; o[10] = t10; o[11] = t11; o[12] = t12; o[13] = t13; o[14] = t14;
}
function fsq(o, a) {
    const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7],
        a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11], a12 = a[12], a13 = a[13], a14 = a[14];
    let t0 = a0*a0 + 38 * (a1*a14 + a2*a13 + a3*a12 + a4*a11 + a5*a10 + a6*a9 + a7*a8);
    let t1 = 2 * (a0*a1) + 38 * (a2*a14 + a3*a13 + a4*a12 + a5*a11 + a6*a10 + a7*a9) + 19 * a8*a8;
    let t2 = 2 * (a0*a2) + a1*a1 + 38 * (a3*a14 + a4*a13 + a5*a12 + a6*a11 + a7*a10 + a8*a9);
    let t3 = 2 * (a0*a3 + a1*a2) + 38 * (a4*a14 + a5*a13 + a6*a12 + a7*a11 + a8*a10) + 19 * a9*a9;
    let t4 = 2 * (a0*a4 + a1*a3) + a2*a2 + 38 * (a5*a14 + a6*a13 + a7*a12 + a8*a11 + a9*a10);
    let t5 = 2 * (a0*a5 + a1*a4 + a2*a3) + 38 * (a6*a14 + a7*a13 + a8*a12 + a9*a11) + 19 * a10*a10;
    let t6 = 2 * (a0*a6 + a1*a5 + a2*a4) + a3*a3 + 38 * (a7*a14 + a8*a13 + a9*a12 + a10*a11);
    let t7 = 2 * (a0*a7 + a1*a6 + a2*a5 + a3*a4) + 38 * (a8*a14 + a9*a13 + a10*a12) + 19 * a11*a11;
    let t8 = 2 * (a0*a8 + a1*a7 + a2*a6 + a3*a5) + a4*a4 + 38 * (a9*a14 + a10*a13 + a11*a12);
    let t9 = 2 * (a0*a9 + a1*a8 + a2*a7 + a3*a6 + a4*a5) + 38 * (a10*a14 + a11*a13) + 19 * a12*a12;
    let t10 = 2 * (a0*a10 + a1*a9 + a2*a8 + a3*a7 + a4*a6) + a5*a5 + 38 * (a11*a14 + a12*a13);
    let t11 = 2 * (a0*a11 + a1*a10 + a2*a9 + a3*a8 + a4*a7 + a5*a6) + 38 * (a12*a14) + 19 * a13*a13;
    let t12 = 2 * (a0*a12 + a1*a11 + a2*a10 + a3*a9 + a4*a8 + a5*a7) + a6*a6 + 38 * (a13*a14);
    let t13 = 2 * (a0*a13 + a1*a12 + a2*a11 + a3*a10 + a4*a9 + a5*a8 + a6*a7) + 19 * a14*a14;
    let t14 = 2 * (a0*a14 + a1*a13 + a2*a12 + a3*a11 + a4*a10 + a5*a9 + a6*a8) + a7*a7;
    let k0, k1, k2, k3, k4, k5, k6, k7, k8, k9, k10, k11, k12, k13, k14;
    k0 = (t0 * INV + MAGIC) - MAGIC, k1 = (t1 * INV + MAGIC) - MAGIC, k2 = (t2 * INV + MAGIC) - MAGIC, k3 = (t3 * INV + MAGIC) - MAGIC, k4 = (t4 * INV + MAGIC) - MAGIC, k5 = (t5 * INV + MAGIC) - MAGIC, k6 = (t6 * INV + MAGIC) - MAGIC, k7 = (t7 * INV + MAGIC) - MAGIC, k8 = (t8 * INV + MAGIC) - MAGIC, k9 = (t9 * INV + MAGIC) - MAGIC, k10 = (t10 * INV + MAGIC) - MAGIC, k11 = (t11 * INV + MAGIC) - MAGIC, k12 = (t12 * INV + MAGIC) - MAGIC, k13 = (t13 * INV + MAGIC) - MAGIC, k14 = (t14 * INV + MAGIC) - MAGIC;
    t0 += 19 * k14 - k0 * RADIX; t1 += k0 - k1 * RADIX; t2 += k1 - k2 * RADIX; t3 += k2 - k3 * RADIX; t4 += k3 - k4 * RADIX; t5 += k4 - k5 * RADIX; t6 += k5 - k6 * RADIX; t7 += k6 - k7 * RADIX; t8 += k7 - k8 * RADIX; t9 += k8 - k9 * RADIX; t10 += k9 - k10 * RADIX; t11 += k10 - k11 * RADIX; t12 += k11 - k12 * RADIX; t13 += k12 - k13 * RADIX; t14 += k13 - k14 * RADIX;
    k0 = (t0 * INV + MAGIC) - MAGIC, k1 = (t1 * INV + MAGIC) - MAGIC, k2 = (t2 * INV + MAGIC) - MAGIC, k3 = (t3 * INV + MAGIC) - MAGIC, k4 = (t4 * INV + MAGIC) - MAGIC, k5 = (t5 * INV + MAGIC) - MAGIC, k6 = (t6 * INV + MAGIC) - MAGIC, k7 = (t7 * INV + MAGIC) - MAGIC, k8 = (t8 * INV + MAGIC) - MAGIC, k9 = (t9 * INV + MAGIC) - MAGIC, k10 = (t10 * INV + MAGIC) - MAGIC, k11 = (t11 * INV + MAGIC) - MAGIC, k12 = (t12 * INV + MAGIC) - MAGIC, k13 = (t13 * INV + MAGIC) - MAGIC, k14 = (t14 * INV + MAGIC) - MAGIC;
    t0 += 19 * k14 - k0 * RADIX; t1 += k0 - k1 * RADIX; t2 += k1 - k2 * RADIX; t3 += k2 - k3 * RADIX; t4 += k3 - k4 * RADIX; t5 += k4 - k5 * RADIX; t6 += k5 - k6 * RADIX; t7 += k6 - k7 * RADIX; t8 += k7 - k8 * RADIX; t9 += k8 - k9 * RADIX; t10 += k9 - k10 * RADIX; t11 += k10 - k11 * RADIX; t12 += k11 - k12 * RADIX; t13 += k12 - k13 * RADIX; t14 += k13 - k14 * RADIX;
    k0 = (t0 * INV + MAGIC) - MAGIC;
    o[0] = t0 - k0 * RADIX; o[1] = t1 + k0; o[2] = t2; o[3] = t3; o[4] = t4; o[5] = t5; o[6] = t6; o[7] = t7; o[8] = t8; o[9] = t9; o[10] = t10; o[11] = t11; o[12] = t12; o[13] = t13; o[14] = t14;
}
function fsqn(o, a, count) {
    fsq(o, a);
    for (let i = 1; i < count; i++) fsq(o, o);
}
function fadd(o, a, b) { for (let i = 0; i < 15; i++) o[i] = a[i] + b[i]; }
function fsub(o, a, b) { for (let i = 0; i < 15; i++) o[i] = a[i] - b[i]; }
function fcopy(o, a) { for (let i = 0; i < 15; i++) o[i] = a[i]; }
function fone(o) { o.fill(0); o[0] = 1; }

function funpack(o, bytes, at) {
    for (let i = 0; i < 15; i++) {
        const bit = 17 * i, j = at + (bit >> 3);
        o[i] = ((bytes[j] | (bytes[j + 1] << 8) | (bytes[j + 2] << 16)) >>> (bit & 7)) & 0x1ffff;
    }
}
const packed = fe();
/** Write the one canonical encoding: fully carried, and reduced below the prime. */
function fpack(out, at, a) {
    const t = packed;
    fcopy(t, a);
    for (let pass = 0; pass < 3; pass++) {
        let c = 0;
        for (let i = 0; i < 15; i++) { const v = t[i] + c; c = Math.floor(v * INV); t[i] = v - c * RADIX; }
        t[0] += 19 * c;
    }
    // Adding 19 overflows 2^255 exactly when the value is at least the prime.
    let c = 19;
    for (let i = 0; i < 15; i++) c = Math.floor((t[i] + c) * INV);
    c *= 19;
    for (let i = 0; i < 15; i++) { const v = t[i] + c; c = Math.floor(v * INV); t[i] = v - c * RADIX; }
    let acc = 0, bits = 0;
    for (let i = 0; i < 15; i++) {
        acc += t[i] * (1 << bits);
        bits += 17;
        while (bits >= 8) { out[at++] = acc & 255; acc >>>= 8; bits -= 8; }
    }
    out[at] = acc;
}
const canonical = new Uint8Array(32);
function fzero(a) {
    fpack(canonical, 0, a);
    let any = 0;
    for (let i = 0; i < 32; i++) any |= canonical[i];
    return any === 0;
}
function fodd(a) {
    fpack(canonical, 0, a);
    return canonical[0] & 1;
}

const pA = fe(), pB = fe(), pC = fe(), pD = fe(), p11 = fe();
/** o = z^(2^250 - 1), leaving z^11 in p11. */
function pow250(o, z) {
    fsq(pA, z);
    fsqn(pB, pA, 2);
    fmul(pB, z, pB);
    fmul(p11, pA, pB);
    fsq(pA, p11);
    fmul(pA, pB, pA);
    fsqn(pB, pA, 5); fmul(pA, pB, pA);
    fsqn(pB, pA, 10); fmul(pB, pB, pA);
    fsqn(pC, pB, 20); fmul(pB, pC, pB);
    fsqn(pB, pB, 10); fmul(pA, pB, pA);
    fsqn(pB, pA, 50); fmul(pB, pB, pA);
    fsqn(pC, pB, 100); fmul(pB, pC, pB);
    fsqn(pB, pB, 50); fmul(o, pB, pA);
}
function finv(o, z) {
    pow250(pD, z);
    fsqn(pD, pD, 5);
    fmul(o, pD, p11);
}

const D = fe(), D2 = fe(), SQRTM1 = fe(), BX = fe(), BY = fe();
funpack(D, fromHex("a3785913ca4deb75abd841414d0a700098e879777940c78c73fe6f2bee6c0352"), 0);
funpack(SQRTM1, fromHex("b0a00e4a271beec478e42fad0618432fa7d7fb3d99004d2b0bdfc14f8024832b"), 0);
funpack(BX, fromHex("1ad5258f602d56c9b2a7259560c72c695cdcd6fd31e2a4c0fe536ecdd3366921"), 0);
funpack(BY, fromHex("5866666666666666666666666666666666666666666666666666666666666666"), 0);
fadd(D2, D, D);

// ---- Points on the curve --------------------------------------------------

const point = () => ({ X: fe(), Y: fe(), Z: fe(), T: fe() });
const rU = fe(), rV = fe(), rV3 = fe(), rT = fe(), rW = fe();

/**
 * Recover x from a compressed point the way the validator's curve library
 * does: y is taken modulo the prime and the sign bit is applied to whichever
 * root exists, so y of p + k and a set sign bit on x = 0 are both accepted.
 * Returns false when y is not the coordinate of any point.
 */
function decompress(x, y, bytes, at) {
    funpack(y, bytes, at);
    fsq(rU, y);
    fmul(rV, rU, D);
    rU[0] -= 1;
    rV[0] += 1;
    fsq(rV3, rV); fmul(rV3, rV3, rV);
    fsq(rT, rV3); fmul(rT, rT, rV); fmul(rT, rT, rU);
    pow250(pD, rT); fsqn(pD, pD, 2); fmul(rT, pD, rT);
    fmul(x, rT, rV3); fmul(x, x, rU);
    fsq(rT, x); fmul(rT, rT, rV);
    fsub(rW, rT, rU);
    if (!fzero(rW)) {
        fadd(rW, rT, rU);
        if (!fzero(rW)) return false;
        fmul(x, x, SQRTM1);
    }
    if (fodd(x) !== bytes[at + 31] >>> 7) for (let i = 0; i < 15; i++) x[i] = -x[i];
    return true;
}
// Squares and inverses modulo the prime without raising to a power. The pair
// (prime, value) is walked down by halving and adding, the way a binary
// greatest-common-divisor runs, until the prime's side reaches one. Twenty-six
// steps at a time are worked out on the low bits alone and then applied to
// the whole numbers as one 2 by 2 matrix of non-negative entries, so nothing
// goes below zero and every product stays under 2^53, where doubles are
// exact. Along the way the sign of the Jacobi symbol is carried for the
// square test, and for an inverse the same matrices are applied to a second
// pair kept modulo the prime. The time taken depends on the value, so this
// is for public values only: secrets keep the fixed chain of squarings.
const JR = 67108864, JINV = 1 / 67108864, JTOP = 2097152, JTURNS = 96, INVERSE_OF_19 = 7064091;
const jF = new Float64Array(10), jG = new Float64Array(10), jD = new Float64Array(10), jE = new Float64Array(10);
const NEGATED_INVERSE = new Uint8Array(128);
for (let i = 0; i < 128; i++) {
    const f = 2 * i + 1;
    let x = f;
    x = (x * (2 - f * x)) & 255;
    x = (x * (2 - f * x)) & 255;
    NEGATED_INVERSE[i] = -x & 255;
}
/**
 * Walk the prime and a non-zero value below it, given as 32 bytes. Returns 0
 * when the value is a square, 1 when it is not, and -1 if the walk did not
 * finish in the turns allowed. With `invert`, jD is left holding the inverse,
 * below 2^255 + 2^26.
 */
function walk(bytes, invert) {
    for (let i = 0; i < 10; i++) {
        const bit = 26 * i, j = bit >> 3;
        jG[i] = ((bytes[j] | (bytes[j + 1] << 8) | (bytes[j + 2] << 16) | ((j + 3 < 32 ? bytes[j + 3] : 0) << 24)) >>> (bit & 7)) & 0x3ffffff;
        jF[i] = 0x3ffffff;
    }
    jF[0] = 0x3ffffed; jF[9] = 0x1fffff;
    if (invert) { jD.fill(0); jE.fill(0); jE[0] = 1; }
    let eta = -1, sign = 0, length = 10;
    for (let turn = 0; turn < JTURNS; turn++) {
        let f = jF[0] | (jF[1] << 26), g = jG[0] | (jG[1] << 26);
        let u = 1, v = 0, q = 0, r = 1, left = 26;
        for (;;) {
            // Halve the value while it is even: each halving doubles the other row.
            const marked = g | (-1 << left);
            const zeros = 31 - Math.clz32(marked & -marked);
            g >>>= zeros; u <<= zeros; v <<= zeros; eta -= zeros; left -= zeros;
            sign ^= zeros & ((f >>> 1) ^ (f >>> 2));
            if (left === 0) break;
            if (eta < 0) {
                eta = -eta;
                sign ^= (f & g) >>> 1;
                let t = f; f = g; g = t;
                t = u; u = q; q = t;
                t = v; v = r; r = t;
            }
            // Add the multiple of f that clears as many low bits of g as the steps left allow.
            const limit = eta + 1 > left ? left : eta + 1;
            const w = Math.imul(g, NEGATED_INVERSE[(f >>> 1) & 127]) & (0xffffffff >>> (32 - limit)) & 255;
            g = (g + Math.imul(f, w)) | 0; q += u * w; r += v * w;
        }
        if (invert) {
            // The same matrix on (d, e), with the multiple of the prime added
            // that makes each sum divisible by 2^26: the prime is -19 there.
            let x = u * jD[0] + v * jE[0], y = q * jD[0] + r * jE[0];
            const mx = Math.imul(x, INVERSE_OF_19) & 0x3ffffff, my = Math.imul(y, INVERSE_OF_19) & 0x3ffffff;
            let cx = (x - 19 * mx) * JINV, cy = (y - 19 * my) * JINV;
            for (let i = 1; i < 9; i++) {
                const a = jD[i], b = jE[i];
                x = u * a + v * b + cx; y = q * a + r * b + cy;
                cx = Math.floor(x * JINV); cy = Math.floor(y * JINV);
                jD[i - 1] = x - cx * JR; jE[i - 1] = y - cy * JR;
            }
            x = u * jD[9] + v * jE[9] + mx * JTOP + cx; y = q * jD[9] + r * jE[9] + my * JTOP + cy;
            cx = Math.floor(x * JINV); cy = Math.floor(y * JINV);
            jD[8] = x - cx * JR; jE[8] = y - cy * JR;
            // Whatever reaches bit 255 comes back in as 19.
            let over = Math.floor(cx / JTOP);
            jD[9] = cx - over * JTOP; jD[0] += 19 * over;
            over = Math.floor(cy / JTOP);
            jE[9] = cy - over * JTOP; jE[0] += 19 * over;
        }
        let carryF = (u * jF[0] + v * jG[0]) * JINV, carryG = (q * jF[0] + r * jG[0]) * JINV;
        for (let i = 1; i < length; i++) {
            const a = jF[i], b = jG[i];
            const x = u * a + v * b + carryF, y = q * a + r * b + carryG;
            carryF = Math.floor(x * JINV); carryG = Math.floor(y * JINV);
            jF[i - 1] = x - carryF * JR; jG[i - 1] = y - carryG * JR;
        }
        jF[length - 1] = carryF; jG[length - 1] = carryG;
        if (carryF === 0 && carryG === 0 && length > 1) length--;
        if (jF[0] === 1) {
            let rest = 0;
            for (let i = 1; i < length; i++) rest += jF[i];
            if (rest === 0) return sign & 1;
        }
    }
    return -1;
}
const walked = new Uint8Array(32);
/** 1 for a square (zero included), 0 for a non-square, -1 when the walk did not finish. */
function isSquare(a) {
    fpack(walked, 0, a);
    let any = 0;
    for (let i = 0; i < 32; i++) any |= walked[i];
    if (any === 0) return 1;
    const sign = walk(walked, false);
    return sign < 0 ? -1 : 1 - sign;
}
/** o = 1 / z for a public z, and zero for zero, as the chain of squarings gives. */
function finvPublic(o, z) {
    fpack(walked, 0, z);
    let any = 0;
    for (let i = 0; i < 32; i++) any |= walked[i];
    if (any === 0 || walk(walked, true) < 0) { finv(o, z); return; }
    let acc = 0, bits = 0, k = 0;
    for (let i = 0; i < 10; i++) {
        acc += jD[i] * (1 << bits);
        bits += 26;
        while (bits >= 17 && k < 15) {
            const high = Math.floor(acc / RADIX);
            o[k++] = acc - high * RADIX;
            acc = high;
            bits -= 17;
        }
    }
    o[0] += 19 * acc;
}
const curveX = fe(), curveY = fe();
/**
 * Whether these bytes are the y coordinate of a point, as the validator's
 * curve library decides it: x^2 = (y^2 - 1) / (d y^2 + 1) has a root exactly
 * when the numerator times the denominator is a square.
 */
function onCurve(bytes, at) {
    funpack(curveY, bytes, at);
    fsq(rU, curveY);
    fmul(rV, rU, D);
    rU[0] -= 1;
    rV[0] += 1;
    fmul(rT, rU, rV);
    const square = isSquare(rT);
    return square < 0 ? decompress(curveX, curveY, bytes, at) : square === 1;
}

// The eight points of order 1, 2, 4 and 8 share five y coordinates.
const SMALL_ORDER = [
    "0000000000000000000000000000000000000000000000000000000000000000",
    "0100000000000000000000000000000000000000000000000000000000000000",
    "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
    "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a"
].map(fromHex);
const orderY = fe(), orderBytes = new Uint8Array(32);
function smallOrder(bytes, at) {
    funpack(orderY, bytes, at);
    fpack(orderBytes, 0, orderY);
    for (const y of SMALL_ORDER) {
        let differ = 0;
        for (let i = 0; i < 32; i++) differ |= y[i] ^ orderBytes[i];
        if (differ === 0) return true;
    }
    return false;
}

const tA = fe(), tB = fe(), tC = fe(), tD = fe(), tE = fe(), tF = fe(), tG = fe(), tH = fe();
/** r = 2p. T is only read by an addition, so a doubling followed by another may skip it. */
function pdouble(r, p, skipT) {
    fsq(tA, p.X); fsq(tB, p.Y); fsq(tC, p.Z); fadd(tC, tC, tC);
    fadd(tH, tA, tB);
    fadd(tE, p.X, p.Y); fsq(tE, tE); fsub(tE, tH, tE);
    fsub(tG, tA, tB);
    fadd(tF, tC, tG);
    fmul(r.X, tE, tF); fmul(r.Y, tG, tH); fmul(r.Z, tF, tG);
    if (!skipT) fmul(r.T, tE, tH);
}
/** r = p + q, or p - q, for q held as (y + x, y - x, 2dxy) over z. A missing z is one. */
function padd(r, p, plus, minus, t2d, z, subtract) {
    fsub(tA, p.Y, p.X); fmul(tA, tA, subtract ? plus : minus);
    fadd(tB, p.Y, p.X); fmul(tB, tB, subtract ? minus : plus);
    fmul(tC, p.T, t2d);
    if (z === undefined) fadd(tD, p.Z, p.Z);
    else { fmul(tD, p.Z, z); fadd(tD, tD, tD); }
    fsub(tE, tB, tA); fadd(tH, tB, tA);
    if (subtract) { fadd(tF, tD, tC); fsub(tG, tD, tC); }
    else { fsub(tF, tD, tC); fadd(tG, tD, tC); }
    fmul(r.X, tE, tF); fmul(r.Y, tG, tH); fmul(r.T, tE, tH); fmul(r.Z, tF, tG);
}
function pidentity(r) { r.X.fill(0); fone(r.Y); fone(r.Z); r.T.fill(0); }
const cZ = fe(), cX = fe(), cY = fe();
/** The 32-byte encoding. `open` takes the quicker inverse, for a point that is no secret. */
function pcompress(out, at, p, open) {
    if (open) finvPublic(cZ, p.Z);
    else finv(cZ, p.Z);
    fmul(cX, p.X, cZ);
    fmul(cY, p.Y, cZ);
    fpack(out, at, cY);
    out[at + 31] ^= fodd(cX) << 7;
}

// Tables of a point's multiples, for the base point and for keys that
// signatures are checked against. A chain holds S^i * P for consecutive i,
// four field elements each, where S is two to the power of the spacing; a
// table row holds j times one chain entry for j from 1 to 8, as affine
// (y + x, y - x, 2dxy) in 32-bit integers. Every point here is public.
const mP = point(), mQ = point(), mThree = point(), mFive = point(), mPlus = fe(), mMinus = fe(), mT2d = fe();
function readChain(p, chain, index) {
    const at = 60 * index;
    for (let k = 0; k < 15; k++) { p.X[k] = chain[at + k]; p.Y[k] = chain[at + 15 + k]; p.Z[k] = chain[at + 30 + k]; p.T[k] = chain[at + 45 + k]; }
}
/** Start a chain of `length` entries at the affine point (x, y). */
function startChain(x, y, length) {
    const chain = new Float64Array(60 * length);
    chain.set(x, 0); chain.set(y, 15); chain[30] = 1;
    fmul(mP.T, x, y);
    chain.set(mP.T, 45);
    return chain;
}
/** Fill entries from + 1 to `to`: each is the one before it doubled `spacing` times. */
function extendChain(chain, from, to, spacing) {
    readChain(mP, chain, from);
    for (let i = from + 1; i <= to; i++) {
        for (let k = 0; k < spacing; k++) pdouble(mP, mP, k < spacing - 1);
        chain.set(mP.X, 60 * i); chain.set(mP.Y, 60 * i + 15); chain.set(mP.Z, 60 * i + 30); chain.set(mP.T, 60 * i + 45);
    }
}
/** Write the table rows for the listed chain entries, with one inversion for all of their points. */
function fillRows(table, chain, rows) {
    const count = 8 * rows.length;
    const xs = new Float64Array(15 * count), ys = new Float64Array(15 * count), zs = new Float64Array(15 * count);
    const before = new Float64Array(15 * count);
    const keep = (index, from) => { xs.set(from.X, 15 * index); ys.set(from.Y, 15 * index); zs.set(from.Z, 15 * index); };
    for (let n = 0; n < rows.length; n++) {
        const at = 8 * n;
        readChain(mP, chain, rows[n]);
        fadd(mPlus, mP.Y, mP.X); fsub(mMinus, mP.Y, mP.X); fmul(mT2d, mP.T, D2);
        keep(at, mP);
        pdouble(mQ, mP); keep(at + 1, mQ);
        padd(mThree, mQ, mPlus, mMinus, mT2d, mP.Z, false); keep(at + 2, mThree);
        pdouble(mQ, mQ); keep(at + 3, mQ);
        padd(mFive, mQ, mPlus, mMinus, mT2d, mP.Z, false); keep(at + 4, mFive);
        pdouble(mThree, mThree); keep(at + 5, mThree);
        padd(mThree, mThree, mPlus, mMinus, mT2d, mP.Z, false); keep(at + 6, mThree);
        pdouble(mQ, mQ, true); keep(at + 7, mQ);
    }
    const running = fe(), inverse = fe(), x = fe(), y = fe(), z = fe();
    fone(running);
    for (let k = 0; k < count; k++) { before.set(running, 15 * k); fmul(running, running, zs.subarray(15 * k, 15 * k + 15)); }
    finvPublic(running, running);
    for (let k = count - 1; k >= 0; k--) {
        const from = 15 * k, to = (8 * rows[k >> 3] + (k & 7)) * 45;
        for (let i = 0; i < 15; i++) { z[i] = zs[from + i]; x[i] = xs[from + i]; y[i] = ys[from + i]; inverse[i] = before[from + i]; }
        fmul(inverse, running, inverse);
        fmul(running, running, z);
        fmul(x, x, inverse); fmul(y, y, inverse);
        fmul(mT2d, x, y); fmul(mT2d, mT2d, D2);
        for (let i = 0; i < 15; i++) {
            table[to + i] = y[i] + x[i];
            table[to + 15 + i] = y[i] - x[i];
            table[to + 30 + i] = mT2d[i];
        }
    }
}
// The base point's table: 32 rows, one for each byte of a scalar. Built on first use.
let baseTable = null;
function baseMultiples() {
    if (baseTable !== null) return baseTable;
    const chain = startChain(BX, BY, 32), table = new Int32Array(45 * 256);
    extendChain(chain, 0, 31, 8);
    fillRows(table, chain, Array.from({ length: 32 }, (_, i) => i));
    return baseTable = table;
}

const digits = new Int8Array(64), chosen = new Int32Array(45);
const sPlus = fe(), sMinus = fe(), sT2d = fe();
/**
 * Read digit * 256^row * B without indexing by the digit: every candidate is
 * visited and kept or dropped by a mask, and a negative digit swaps and
 * negates by mask as well.
 */
function selectBase(table, row, digit) {
    const negative = digit >> 31, magnitude = (digit ^ negative) - negative;
    const m1 = -(((magnitude ^ 1) - 1) >>> 31), m2 = -(((magnitude ^ 2) - 1) >>> 31), m3 = -(((magnitude ^ 3) - 1) >>> 31),
        m4 = -(((magnitude ^ 4) - 1) >>> 31), m5 = -(((magnitude ^ 5) - 1) >>> 31), m6 = -(((magnitude ^ 6) - 1) >>> 31),
        m7 = -(((magnitude ^ 7) - 1) >>> 31), m8 = -(((magnitude ^ 8) - 1) >>> 31);
    for (let k = 0, at = row * 360; k < 45; k++, at++) {
        chosen[k] = (table[at] & m1) | (table[at + 45] & m2) | (table[at + 90] & m3) | (table[at + 135] & m4) |
            (table[at + 180] & m5) | (table[at + 225] & m6) | (table[at + 270] & m7) | (table[at + 315] & m8);
    }
    const zero = -((magnitude - 1) >>> 31);
    chosen[0] |= 1 & zero;
    chosen[15] |= 1 & zero;
    for (let k = 0; k < 15; k++) {
        const swap = (chosen[k] ^ chosen[15 + k]) & negative;
        sPlus[k] = chosen[k] ^ swap;
        sMinus[k] = chosen[15 + k] ^ swap;
        sT2d[k] = (chosen[30 + k] ^ negative) - negative;
    }
}
/** The 64 base-16 digits of a canonical scalar, each from -8 to 8, lowest first. */
function recode(out, scalar, at) {
    let borrow = 0;
    for (let i = 0; i < 32; i++) {
        const byte = scalar[at + i];
        const low = (byte & 15) + borrow, c1 = (low + 8) >> 4;
        const high = (byte >>> 4) + c1, c2 = (high + 8) >> 4;
        out[2 * i] = low - (c1 << 4);
        out[2 * i + 1] = high - (c2 << 4);
        borrow = c2;
    }
    out[63] += borrow << 4;
}
/** r = scalar * B for a canonical 32-byte scalar, in a number of steps that does not depend on it. */
function scalarBase(r, scalar) {
    const table = baseMultiples();
    recode(digits, scalar, 0);
    pidentity(r);
    for (let i = 1; i < 64; i += 2) { selectBase(table, i >> 1, digits[i]); padd(r, r, sPlus, sMinus, sT2d, undefined, false); }
    for (let i = 0; i < 4; i++) pdouble(r, r, i < 3);
    for (let i = 0; i < 64; i += 2) { selectBase(table, i >> 1, digits[i]); padd(r, r, sPlus, sMinus, sT2d, undefined, false); }
}

/** r = r + digit * 256^row * P, or minus that, read straight from P's table: for public digits only. */
function addPublic(r, table, row, digit, negate) {
    if (digit === 0) return;
    const at = (8 * row + (digit < 0 ? -digit : digit) - 1) * 45;
    for (let k = 0; k < 15; k++) {
        sPlus[k] = table[at + k];
        sMinus[k] = table[at + 15 + k];
        sT2d[k] = table[at + 30 + k];
    }
    padd(r, r, sPlus, sMinus, sT2d, undefined, (digit < 0) !== negate);
}

const naf = new Int8Array(256);
const oddMultiples = Array.from({ length: 8 }, () => ({ plus: fe(), minus: fe(), z: fe(), t2d: fe() }));
const twice = point(), walker = point(), twicePlus = fe(), twiceMinus = fe(), twiceT2d = fe();
function cache(entry, p) {
    fadd(entry.plus, p.Y, p.X); fsub(entry.minus, p.Y, p.X); fcopy(entry.z, p.Z); fmul(entry.t2d, p.T, D2);
}
/** r = scalar * p for public inputs only: the steps taken depend on the scalar. */
function scalarPublic(r, scalar, p) {
    for (let i = 0; i < 256; i++) naf[i] = 1 & (scalar[i >> 3] >> (i & 7));
    for (let i = 0; i < 256; i++) {
        if (naf[i] === 0) continue;
        for (let b = 1; b <= 6 && i + b < 256; b++) {
            if (naf[i + b] === 0) continue;
            const shifted = naf[i + b] << b;
            if (naf[i] + shifted <= 15) { naf[i] += shifted; naf[i + b] = 0; }
            else if (naf[i] - shifted >= -15) {
                naf[i] -= shifted;
                for (let k = i + b; k < 256; k++) {
                    if (naf[k] === 0) { naf[k] = 1; break; }
                    naf[k] = 0;
                }
            } else break;
        }
    }
    pdouble(twice, p);
    fadd(twicePlus, twice.Y, twice.X); fsub(twiceMinus, twice.Y, twice.X); fmul(twiceT2d, twice.T, D2);
    fcopy(walker.X, p.X); fcopy(walker.Y, p.Y); fcopy(walker.Z, p.Z); fcopy(walker.T, p.T);
    cache(oddMultiples[0], walker);
    for (let i = 1; i < 8; i++) {
        padd(walker, walker, twicePlus, twiceMinus, twiceT2d, twice.Z, false);
        cache(oddMultiples[i], walker);
    }
    pidentity(r);
    let i = 255;
    while (i >= 0 && naf[i] === 0) i--;
    for (; i >= 0; i--) {
        const digit = naf[i];
        pdouble(r, r, digit === 0 && i > 0);
        if (digit === 0) continue;
        const entry = oddMultiples[(digit > 0 ? digit : -digit) >> 1];
        padd(r, r, entry.plus, entry.minus, entry.t2d, entry.z, digit < 0);
    }
}

// ---- Scalars modulo the group order ---------------------------------------

// L = 2^252 + DELTA. Thirteen limbs of 21 bits put bit 252 on a limb
// boundary, so a value folds down by subtracting its high limbs times DELTA.
const DELTA = Float64Array.of(1430509, 1626855, 1442968, 997804, 1960495, 683900);
const ORDER = fromHex("edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010");
const SR = 2097152, SINV = 1 / 2097152;
const wide = new Float64Array(27), folded = new Float64Array(27);

function scarry(x, n) {
    let c = 0;
    for (let i = 0; i < n - 1; i++) { const v = x[i] + c; c = Math.floor(v * SINV); x[i] = v - c * SR; }
    x[n - 1] += c;
}
function sload(bytes, at, length, limbs) {
    const end = at + length;
    for (let i = 0; i < limbs; i++) {
        const bit = 21 * i, j = at + (bit >> 3);
        const word = (j < end ? bytes[j] : 0) | (j + 1 < end ? bytes[j + 1] << 8 : 0) |
            (j + 2 < end ? bytes[j + 2] << 16 : 0) | (j + 3 < end ? bytes[j + 3] << 24 : 0);
        wide[i] = (word >>> (bit & 7)) & 0x1fffff;
    }
}
/** Reduce the n signed limbs in `wide` to the canonical scalar in limbs 0 to 12. */
function sreduce(n) {
    const x = wide;
    scarry(x, n);
    while (n > 13) {
        const high = n - 12, next = (high + 6 > 12 ? high + 6 : 12) + 1;
        folded.fill(0, 0, next);
        for (let i = 0; i < 12; i++) folded[i] = x[i];
        for (let i = 0; i < high; i++) {
            const h = x[12 + i];
            for (let j = 0; j < 6; j++) folded[i + j] -= h * DELTA[j];
        }
        x.fill(0, next, n);
        for (let i = 0; i < next; i++) x[i] = folded[i];
        n = next;
        scarry(x, n);
    }
    const top = x[12];
    x[12] = 0;
    for (let j = 0; j < 6; j++) x[j] -= top * DELTA[j];
    scarry(x, 13);
    // The value is now within one L of the range: add L if negative, then take L off if it fits.
    const negative = x[12] < 0 ? 1 : 0;
    for (let j = 0; j < 6; j++) x[j] += negative * DELTA[j];
    x[12] += negative;
    scarry(x, 13);
    let c = 0;
    for (let i = 0; i < 12; i++) {
        const v = x[i] - (i < 6 ? DELTA[i] : 0) + c;
        c = Math.floor(v * SINV);
        folded[i] = v - c * SR;
    }
    folded[12] = x[12] - 1 + c;
    const over = folded[12] >= 0 ? 1 : 0;
    for (let i = 0; i < 13; i++) x[i] += over * (folded[i] - x[i]);
}
function sstore(out, at, x) {
    const end = at + 32;
    let acc = 0, bits = 0;
    for (let i = 0; i < 13; i++) {
        acc += x[i] * (1 << bits);
        bits += 21;
        while (bits >= 8 && at < end) { out[at++] = acc & 255; acc >>>= 8; bits -= 8; }
    }
}
function scalarBelowOrder(bytes, at) {
    for (let i = 31; i >= 0; i--) {
        if (bytes[at + i] !== ORDER[i]) return bytes[at + i] < ORDER[i];
    }
    return false;
}

// ---- Ed25519 --------------------------------------------------------------

const hash = new Uint8Array(64), nonce = new Uint8Array(32), challenge = new Uint8Array(32), encoded = new Uint8Array(32);
const nonceLimbs = new Float64Array(13), challengeLimbs = new Float64Array(13);
const work = point(), other = point(), keyPoint = point();

/** Expand a seed into the secret scalar, the nonce prefix and the public key. */
function expand(seed, scalar, prefix, publicKey) {
    digest512(hash, seed);
    hash[0] &= 248;
    hash[31] = (hash[31] & 127) | 64;
    prefix.set(hash.subarray(32));
    sload(hash, 0, 32, 13);
    sreduce(13);
    for (let i = 0; i < 13; i++) scalar[i] = wide[i];
    sstore(nonce, 0, wide);
    scalarBase(work, nonce);
    pcompress(publicKey, 0, work);
    scrub();
}
/** Clear everything a signature or key expansion leaves in shared scratch. */
function scrub() {
    hash.fill(0); nonce.fill(0); wide.fill(0); folded.fill(0); nonceLimbs.fill(0); digits.fill(0); chosen.fill(0);
    W512.fill(0); block512.fill(0); state512.fill(0);
    sPlus.fill(0); sMinus.fill(0); sT2d.fill(0);
}
function signInto(out, scalar, prefix, publicKey, message) {
    digest512(hash, prefix, message);
    sload(hash, 0, 64, 25);
    sreduce(25);
    for (let i = 0; i < 13; i++) nonceLimbs[i] = wide[i];
    sstore(nonce, 0, wide);
    scalarBase(work, nonce);
    pcompress(encoded, 0, work);
    digest512(hash, encoded, publicKey, message);
    sload(hash, 0, 64, 25);
    sreduce(25);
    for (let i = 0; i < 13; i++) challengeLimbs[i] = wide[i];
    wide.fill(0);
    for (let i = 0; i < 13; i++) wide[i] = nonceLimbs[i];
    for (let i = 0; i < 13; i++) {
        const k = challengeLimbs[i];
        for (let j = 0; j < 13; j++) wide[i + j] += k * scalar[j];
    }
    sreduce(26);
    out.set(encoded);
    sstore(out, 32, wide);
    scrub();
}
/**
 * The validator's rule: S below the group order, neither the key nor R of
 * small order, and R equal byte for byte to the encoding of S*B - k*A.
 */
function verifyBytes(publicKey, signature, message) {
    if (!scalarBelowOrder(signature, 32)) return false;
    if (smallOrder(publicKey, 0) || smallOrder(signature, 0)) return false;
    if (!decompress(keyPoint.X, keyPoint.Y, publicKey, 0)) return false;
    encoded.set(signature.subarray(0, 32));
    digest512(hash, encoded, publicKey, message);
    sload(hash, 0, 64, 25);
    sreduce(25);
    sstore(challenge, 0, wide);
    for (let i = 0; i < 15; i++) keyPoint.X[i] = -keyPoint.X[i];
    fone(keyPoint.Z);
    fmul(keyPoint.T, keyPoint.X, keyPoint.Y);
    scalarPublic(other, challenge, keyPoint);
    const base = baseMultiples();
    recode(digits, signature, 32);
    pidentity(work);
    for (let i = 1; i < 64; i += 2) addPublic(work, base, i >> 1, digits[i], false);
    for (let i = 0; i < 4; i++) pdouble(work, work, i < 3);
    for (let i = 0; i < 64; i += 2) addPublic(work, base, i >> 1, digits[i], false);
    fadd(sPlus, other.Y, other.X); fsub(sMinus, other.Y, other.X); fmul(sT2d, other.T, D2);
    padd(work, work, sPlus, sMinus, sT2d, other.Z, false);
    return encodesTo(work, signature);
}
/** Whether the point's encoding is the first 32 bytes of the signature. */
function encodesTo(p, signature) {
    pcompress(encoded, 0, p, true);
    let differ = 0;
    for (let i = 0; i < 32; i++) differ |= encoded[i] ^ signature[i];
    return differ === 0;
}
// A key's table has sixteen rows, one for each two bytes of a scalar. It
// starts with every fourth row, which costs about what one ordinary check
// does, and the chain those rows were read from is kept so the other twelve
// can be added later without walking it again.
const FIRST_ROWS = [0, 4, 8, 12], LATER_ROWS = [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15];
/** The first rows for a key, or null for a key no signature verifies under: small order, or off the curve. */
function prepareKey(key) {
    if (smallOrder(key, 0) || !decompress(keyPoint.X, keyPoint.Y, key, 0)) return null;
    const chain = startChain(keyPoint.X, keyPoint.Y, 16), table = new Int32Array(45 * 128);
    extendChain(chain, 0, 12, 16);
    fillRows(table, chain, FIRST_ROWS);
    return { table, chain, rows: 4 };
}
function widenKey(prepared) {
    extendChain(prepared.chain, 12, 15, 16);
    fillRows(prepared.table, prepared.chain, LATER_ROWS);
    prepared.chain = null;
    prepared.rows = 16;
}
const keyDigits = new Int8Array(64);
/**
 * The same rule as verifyBytes for a key whose multiples are in a table. S*B
 * and k*A are both sums of table entries: each row in use serves 64 / rows
 * digits of k, taken highest first with four doublings between one turn and
 * the next, and the base point's digits join in the last two turns.
 */
function verifyPrepared(prepared, publicKey, signature, message) {
    if (!scalarBelowOrder(signature, 32) || smallOrder(signature, 0)) return false;
    encoded.set(signature.subarray(0, 32));
    digest512(hash, encoded, publicKey, message);
    sload(hash, 0, 64, 25);
    sreduce(25);
    sstore(challenge, 0, wide);
    const base = baseMultiples(), table = prepared.table, rows = prepared.rows, span = 64 / rows, stride = 16 / rows;
    recode(digits, signature, 32);
    recode(keyDigits, challenge, 0);
    pidentity(work);
    for (let turn = span - 1; turn >= 0; turn--) {
        if (turn < span - 1) for (let i = 0; i < 4; i++) pdouble(work, work, i < 3);
        for (let row = 0; row < rows; row++) addPublic(work, table, stride * row, keyDigits[span * row + turn], true);
        if (turn < 2) for (let i = turn; i < 64; i += 2) addPublic(work, base, i >> 1, digits[i], false);
    }
    return encodesTo(work, signature);
}

function keyBytes(value, what) {
    if (typeof value === "string") return decodeArtemisAddress(value);
    return requireBytes(value, 32, what);
}

/**
 * Verify an Ed25519 signature the way a validator does. Returns false for a
 * signature that does not verify; throws only when an argument has the wrong
 * type or length.
 */
function verifyArtemisSignature(publicKey, signature, message) {
    const key = keyBytes(publicKey, "a public key");
    requireBytes(signature, 64, "a signature");
    requireBytes(message, undefined, "message bytes");
    return verifyBytes(key, signature, message);
}

const WIDEN_AFTER = 5;
/**
 * A public key made ready to check many signatures. The first check builds a
 * table of the key's multiples, and from then on a check is a sum of table
 * entries with a few doublings in place of the whole chain. The table starts
 * small and is completed after five checks, to 23 KB. Results are those of
 * verifyArtemisSignature, signature for signature.
 */
function createArtemisVerifier(publicKey) {
    const key = keyBytes(publicKey, "a public key").slice();
    const address = encodeArtemisAddress(key);
    let prepared, checks = 0;
    return Object.freeze({
        address,
        get publicKey() { return key.slice(); },
        verify(signature, message) {
            requireBytes(signature, 64, "a signature");
            requireBytes(message, undefined, "message bytes");
            if (prepared === undefined) prepared = prepareKey(key);
            if (prepared === null) return false;
            if (prepared.rows === 4 && ++checks > WIDEN_AFTER) widenKey(prepared);
            return verifyPrepared(prepared, key, signature, message);
        }
    });
}

/** True when 32 bytes, or an address, are the encoding of a curve point by the validator's rule. */
function isArtemisOnCurve(value) {
    return onCurve(keyBytes(value, "an address"), 0);
}

/**
 * A signing key from a 32-byte seed or a 64-byte secret key (seed, then
 * public key). The 64-byte form is refused unless its public half is the one
 * the seed produces. The secret stays inside the closure unless the pair was
 * created extractable.
 */
function createArtemisKeyPair(secret, options) {
    if (!(secret instanceof Uint8Array) || (secret.length !== 32 && secret.length !== 64)) {
        throw new RangeError("Expected a 32-byte seed or a 64-byte secret key");
    }
    if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("Invalid key pair options");
    const extractable = options?.extractable === true;
    const seed = secret.slice(0, 32);
    const scalar = new Float64Array(13), prefix = new Uint8Array(32), publicKey = new Uint8Array(32);
    expand(seed, scalar, prefix, publicKey);
    if (!extractable) seed.fill(0);
    let differ = 0;
    if (secret.length === 64) for (let i = 0; i < 32; i++) differ |= secret[32 + i] ^ publicKey[i];
    if (differ !== 0) {
        scalar.fill(0); prefix.fill(0); seed.fill(0);
        throw new RangeError("The public key does not belong to the secret key");
    }
    return keyPairFrom(seed, scalar, prefix, publicKey, extractable);
}

/** The key pair object over an expanded key. It takes ownership of every array given. */
function keyPairFrom(seed, scalar, prefix, publicKey, extractable) {
    const address = encodeArtemisAddress(publicKey);
    let live = true;
    const alive = () => { if (!live) throw new Error("This key pair was destroyed"); };
    return Object.freeze({
        address,
        extractable,
        get publicKey() { return publicKey.slice(); },
        sign(message) {
            alive();
            requireBytes(message, undefined, "message bytes");
            const out = new Uint8Array(64);
            signInto(out, scalar, prefix, publicKey, message);
            return out;
        },
        secretKey() {
            alive();
            if (!extractable) throw new Error("This key pair is not extractable");
            const out = new Uint8Array(64);
            out.set(seed);
            out.set(publicKey, 32);
            return out;
        },
        destroy() {
            live = false;
            scalar.fill(0); prefix.fill(0); seed.fill(0);
        }
    });
}

/**
 * A new key pair from 32 random bytes. The bytes come from options.random
 * when given, otherwise from the host's crypto.getRandomValues; there is no
 * weaker fallback.
 */
function generateArtemisKeyPair(options) {
    if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("Invalid key pair options");
    const seed = new Uint8Array(32);
    try {
        fillSeed(seed, options?.random, options);
        return createArtemisKeyPair(seed, options);
    } finally {
        seed.fill(0);
    }
}

function fillSeed(seed, random, options) {
    if (random !== undefined) {
        if (typeof random !== "function") throw new TypeError("options.random must fill a Uint8Array");
        Reflect.apply(random, options, [seed]);
    } else {
        const host = globalThis.crypto;
        if (!host || typeof host.getRandomValues !== "function") {
            throw new Error("No secure random source is available; pass options.random");
        }
        host.getRandomValues(seed);
    }
    let any = 0;
    for (let i = 0; i < 32; i++) any |= seed[i];
    if (any === 0) throw new Error("The random source returned no entropy");
}

// Normalize a window of projective points with one field inversion. No caller
// code runs until the window has been encoded and scalar scratch cleared.
function grindWindow(rows, size) {
    const product = fe(), inverse = fe();
    fone(product);
    try {
        for (let i = 0; i < size; i++) {
            const { seed, p, before } = rows[i];
            digest512(hash, seed);
            hash[0] &= 248;
            hash[31] = (hash[31] & 127) | 64;
            scalarBase(p, hash);
            fcopy(before, product);
            fmul(product, product, p.Z);
        }
        finv(product, product);
        for (let i = size - 1; i >= 0; i--) {
            const { p, before, bytes } = rows[i];
            fmul(inverse, product, before);
            fmul(product, product, p.Z);
            fmul(cX, p.X, inverse);
            fmul(cY, p.Y, inverse);
            fpack(bytes, 0, cY);
            bytes[31] ^= fodd(cX) << 7;
        }
    } finally {
        scrub();
    }
}

// ---- Searching along the curve --------------------------------------------
//
// A key that will never be exported needs no seed, only a secret scalar and a
// nonce prefix. So a search for one hashes a single seed into a starting
// scalar a and point P, and then visits P + 8jB and P - 8jB for j from 1 to
// SPAN, whose scalars are a + 8j and a - 8j. In affine coordinates the two
// sums share their products and swap their denominators, and the negative of
// each point has the same y with the other sign of x, so one table step
// yields four candidates for fifteen field products and a share of one
// inversion, in place of a hash and a full base multiplication each.
//
// Every key returned comes from its own seed: a match retires the rest of its
// walk, so no two results are a known distance apart or share a nonce prefix.
const SPAN = 256, WALK = SPAN * 4;
let walkTable = null, walkScratch = null;

/** Affine x, y and d*x*y of 8jB for j from 1 to SPAN, built once with one inversion. */
function walkSteps() {
    if (walkTable !== null) return walkTable;
    const step = point(), q = point(), plus = fe(), minus = fe(), t2d = fe();
    fcopy(step.X, BX); fcopy(step.Y, BY); fone(step.Z); fmul(step.T, BX, BY);
    for (let i = 0; i < 3; i++) pdouble(step, step);
    fadd(plus, step.Y, step.X); fsub(minus, step.Y, step.X); fmul(t2d, step.T, D2);
    fcopy(q.X, step.X); fcopy(q.Y, step.Y); fcopy(q.Z, step.Z); fcopy(q.T, step.T);
    const table = [], before = [], running = fe(), inverse = fe();
    fone(running);
    for (let j = 0; j < SPAN; j++) {
        table.push({ x: q.X.slice(), y: q.Y.slice(), d: q.Z.slice() });
        before.push(running.slice());
        fmul(running, running, q.Z);
        padd(q, q, plus, minus, t2d, step.Z, false);
    }
    finv(running, running);
    for (let j = SPAN - 1; j >= 0; j--) {
        const entry = table[j];
        fmul(inverse, running, before[j]);
        fmul(running, running, entry.d);
        fmul(entry.x, entry.x, inverse); fmul(entry.y, entry.y, inverse);
        fmul(entry.d, entry.x, entry.y); fmul(entry.d, entry.d, D);
    }
    return walkTable = table;
}

const wA = fe(), wB = fe(), wC = fe(), wE = fe(), wT = fe(), wI = fe(), wJ = fe(), wRun = fe();
/**
 * Write the compressed points P + Q and P - Q for `count` table steps from
 * `from`, 64 bytes a step, for P = (x, y) with m = x*y.
 */
function walkWindow(out, x, y, m, from, count) {
    const table = walkSteps();
    const rows = walkScratch ??= Array.from({ length: SPAN }, () => ({
        xp: fe(), yp: fe(), xm: fe(), ym: fe(), u: fe(), v: fe(), w: fe(), before: fe()
    }));
    fone(wRun);
    for (let k = 0; k < count; k++) {
        const q = table[from + k], row = rows[k];
        fmul(wA, x, q.x); fmul(wB, y, q.y); fmul(wC, x, q.y); fmul(wE, y, q.x); fmul(wT, m, q.d);
        fadd(row.xp, wC, wE); fsub(row.xm, wC, wE);
        fadd(row.yp, wB, wA); fsub(row.ym, wB, wA);
        fcopy(row.u, wT); row.u[0] += 1;
        for (let i = 0; i < 15; i++) row.v[i] = -wT[i];
        row.v[0] += 1;
        fmul(row.w, row.u, row.v);
        fcopy(row.before, wRun);
        fmul(wRun, wRun, row.w);
    }
    // The curve's addition law is complete, so no denominator is zero.
    finv(wRun, wRun);
    for (let k = count - 1; k >= 0; k--) {
        const row = rows[k], at = k * 64;
        fmul(wI, wRun, row.before);
        fmul(wRun, wRun, row.w);
        fmul(wJ, wI, row.u);
        fmul(wI, wI, row.v);
        fmul(wA, row.xp, wI); fmul(wB, row.yp, wJ);
        fmul(wC, row.xm, wJ); fmul(wE, row.ym, wI);
        fpack(out, at, wB);
        out[at + 31] ^= fodd(wA) << 7;
        fpack(out, at + 32, wE);
        out[at + 63] ^= fodd(wC) << 7;
    }
}

/** One search's walk. Candidate c of a walk is step c >> 2: plus, minus, then their negatives. */
function createWalk(random, options) {
    const scalar = new Float64Array(13), prefix = new Uint8Array(32), x = fe(), y = fe(), m = fe();
    const points = new Uint8Array(SPAN * 64), candidate = new Uint8Array(32);
    let next = WALK, first = 0, base = 0;
    const retire = () => { next = WALK; scalar.fill(0); prefix.fill(0); x.fill(0); y.fill(0); m.fill(0); };
    return {
        /** Compute up to `size` further candidates and return how many there are. */
        fill(size) {
            if (next === WALK) {
                const seed = new Uint8Array(32);
                try {
                    fillSeed(seed, random, options);
                    digest512(hash, seed);
                    hash[0] &= 248;
                    hash[31] = (hash[31] & 127) | 64;
                    prefix.set(hash.subarray(32));
                    sload(hash, 0, 32, 13);
                    sreduce(13);
                    for (let i = 0; i < 13; i++) scalar[i] = wide[i];
                    sstore(nonce, 0, wide);
                    scalarBase(work, nonce);
                    finv(cZ, work.Z);
                    fmul(x, work.X, cZ); fmul(y, work.Y, cZ); fmul(m, x, y);
                    next = 0;
                } finally {
                    seed.fill(0);
                    scrub();
                }
            }
            const count = Math.min(size, WALK - next);
            first = next;
            base = first >> 2;
            walkWindow(points, x, y, m, base, ((first + count - 1) >> 2) - base + 1);
            next += count;
            return count;
        },
        /** The public key of candidate i of the last fill. The array is reused. */
        read(i) {
            const c = first + i, at = ((c >> 2) - base) * 64 + (c & 1) * 32;
            for (let k = 0; k < 32; k++) candidate[k] = points[at + k];
            candidate[31] ^= (c & 2) << 6;
            return candidate;
        },
        /** The key pair of candidate i, checked against a fresh base multiplication. Ends the walk. */
        claim(i) {
            const c = first + i, sign = c & 2 ? -1 : 1, shift = (c & 1 ? -8 : 8) * ((c >> 2) + 1);
            const expected = this.read(i).slice(), found = new Float64Array(13), publicKey = new Uint8Array(32);
            try {
                wide.fill(0);
                for (let k = 0; k < 13; k++) wide[k] = sign * scalar[k];
                wide[0] += sign * shift;
                sreduce(13);
                for (let k = 0; k < 13; k++) found[k] = wide[k];
                sstore(nonce, 0, wide);
                scalarBase(work, nonce);
                pcompress(publicKey, 0, work);
                let differ = 0;
                for (let k = 0; k < 32; k++) differ |= publicKey[k] ^ expected[k];
                if (differ !== 0) {
                    found.fill(0);
                    throw new Error("Inconsistent search result");
                }
                return keyPairFrom(new Uint8Array(32), found, prefix.slice(), publicKey, false);
            } finally {
                scrub();
                retire();
            }
        },
        clear() { retire(); points.fill(0); candidate.fill(0); }
    };
}

async function grindArtemisKeyPairs(options) {
    const { matches, amount = 1, maxAttempts = 1000000, abortSignal, extractable = false, random } = options;
    const concurrency = options.concurrency ?? (extractable ? 16 : 256);
    if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(maxAttempts) || maxAttempts < amount ||
        !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 256) {
        throw new RangeError("Invalid amount, concurrency or attempt limit");
    }
    const regex = matches instanceof RegExp ? new RegExp(matches.source, matches.flags) : null;
    if (!regex && typeof matches !== "function") throw new TypeError("Expected a RegExp or address predicate");
    if (regex && /^\^?[a-zA-Z0-9]+\$?$/.test(regex.source) &&
        (regex.ignoreCase ? /[0]/ : /[0OIl]/).test(regex.source)) throw new RangeError("Invalid Base58 pattern");
    const check = () => {
        if (abortSignal?.aborted) throw abortSignal.reason ?? Object.assign(new Error("Search aborted"), { name: "AbortError" });
    };
    check();
    if (!amount) return [];
    const most = Math.min(concurrency, maxAttempts);
    const walk = extractable ? null : createWalk(random, options);
    const rows = walk ? [] : Array.from({ length: most }, () => ({
        seed: new Uint8Array(32), p: point(), before: fe(), bytes: new Uint8Array(32)
    }));
    const found = [], seen = new Set();
    // Probe with two points before letting a large window monopolize a slow host.
    const targetMs = 6;
    const clock = globalThis.performance;
    const now = typeof clock?.now === "function" ? () => clock.now() : Date.now;
    let width = Math.min(2, most), remaining = maxAttempts, start = now(), windows = 0;
    try {
        while (remaining) {
            let size = Math.min(remaining, width);
            const began = now();
            try {
                if (walk) {
                    check();
                    size = walk.fill(size);
                }
                for (let i = 0; i < rows.length && i < size; i++) {
                    check();
                    const seed = new Uint8Array(32);
                    try {
                        fillSeed(seed, random, options);
                        rows[i].seed.set(seed);
                    } finally {
                        seed.fill(0);
                    }
                }
                if (!walk) grindWindow(rows, size);
                for (let i = 0; i < size; i++) {
                    check();
                    const address = encodeArtemisAddress(walk ? walk.read(i) : rows[i].bytes);
                    if (regex) regex.lastIndex = 0;
                    const accept = regex ? regex.test(address) : matches(address);
                    check();
                    if (typeof accept !== "boolean") throw new TypeError("Address predicate must return a boolean");
                    if (!accept || seen.has(address)) continue;
                    seen.add(address);
                    const pair = walk ? walk.claim(i) : createArtemisKeyPair(rows[i].seed, { extractable });
                    found.push(pair);
                    if (pair.address !== address) throw new Error("Inconsistent search result");
                    if (found.length === amount) return found;
                    // The next key starts from a seed of its own.
                    if (walk) { size = i + 1; break; }
                }
            } finally {
                for (const row of rows) row.seed.fill(0);
            }
            remaining -= size;
            const end = now(), cost = Math.max(0, end - began);
            const estimate = cost ? Math.max(1, Math.floor(size * targetMs / cost)) : size * 2;
            width = Math.min(most, size * 2, estimate);
            if (remaining && (++windows === 32 || end - start + cost * width / size >= targetMs)) {
                await new Promise(resolve => {
                    if (typeof setImmediate === "function" && globalThis.process?.versions?.node) setImmediate(resolve);
                    else setTimeout(resolve, 0);
                });
                start = now();
                windows = 0;
            }
        }
        throw new RangeError("Key search exhausted its attempt limit");
    } catch (error) {
        for (const pair of found) pair.destroy();
        throw error;
    } finally {
        walk?.clear();
    }
}

async function grindArtemisKeyPair(options) {
    return (await grindArtemisKeyPairs({ ...options, amount: 1 }))[0];
}

// ---- Derived addresses ----------------------------------------------------

const MARKER = Uint8Array.of(80, 114, 111, 103, 114, 97, 109, 68, 101, 114, 105, 118, 101, 100, 65, 100, 100, 114, 101, 115, 115);
const preimage = new Uint8Array(16 * 32 + 32 + MARKER.length), derived = new Uint8Array(32);

/** Append one seed: bytes as given, or a string as strict UTF-8. At most 32 bytes. */
function writeSeed(seed, at, index) {
    const limit = at + 32;
    const tooLong = () => new RangeError("Seed " + index + " is longer than 32 bytes");
    if (seed instanceof Uint8Array) {
        if (seed.length > 32) throw tooLong();
        preimage.set(seed, at);
        return at + seed.length;
    }
    if (typeof seed !== "string") throw new TypeError("Seed " + index + " must be a string or a Uint8Array");
    for (let i = 0; i < seed.length; i++) {
        let code = seed.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdfff) {
            const next = i + 1 < seed.length ? seed.charCodeAt(i + 1) : 0;
            if (code > 0xdbff || next < 0xdc00 || next > 0xdfff) throw new RangeError("Seed " + index + " is not well-formed text");
            code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
            i++;
        }
        const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
        if (at + size > limit) throw tooLong();
        if (size === 1) preimage[at++] = code;
        else if (size === 2) { preimage[at++] = 0xc0 | (code >> 6); preimage[at++] = 0x80 | (code & 63); }
        else if (size === 3) { preimage[at++] = 0xe0 | (code >> 12); preimage[at++] = 0x80 | ((code >> 6) & 63); preimage[at++] = 0x80 | (code & 63); }
        else { preimage[at++] = 0xf0 | (code >> 18); preimage[at++] = 0x80 | ((code >> 12) & 63); preimage[at++] = 0x80 | ((code >> 6) & 63); preimage[at++] = 0x80 | (code & 63); }
    }
    return at;
}
function writeSeeds(input, most) {
    if (input === null || typeof input !== "object") throw new TypeError("Expected { programAddress, seeds }");
    const { programAddress, seeds } = input;
    if (!Array.isArray(seeds)) throw new TypeError("Expected an array of seeds");
    if (seeds.length > most) throw new RangeError("At most " + most + " seeds fit");
    const program = decodeArtemisAddress(programAddress);
    let at = 0;
    for (let i = 0; i < seeds.length; i++) at = writeSeed(seeds[i], at, i);
    return { at, program };
}

/**
 * The address for these seeds and program, or an error when the hash lands on
 * the curve. Up to 16 seeds of at most 32 bytes each; a string seed is UTF-8.
 */
function createArtemisProgramAddress(input) {
    const { at, program } = writeSeeds(input, 16);
    preimage.set(program, at);
    preimage.set(MARKER, at + 32);
    digest256(derived, 0, preimage, at + 32 + MARKER.length);
    if (onCurve(derived, 0)) throw new RangeError("These seeds produce an address on the curve");
    return encodeArtemisAddress(derived);
}

/**
 * The canonical program-derived address and its bump: the highest bump from
 * 255 down to 1 whose hash is off the curve, as the runtime searches.
 */
function findArtemisProgramAddress(input) {
    const { at, program } = writeSeeds(input, 15);
    preimage.set(program, at + 1);
    preimage.set(MARKER, at + 33);
    const length = at + 33 + MARKER.length;
    for (let bump = 255; bump > 0; bump--) {
        preimage[at] = bump;
        digest256(derived, 0, preimage, length);
        if (!onCurve(derived, 0)) return Object.freeze([encodeArtemisAddress(derived), bump]);
    }
    throw new RangeError("No bump produces an address off the curve");
}

/** The address derived from a base address, a seed and an owning program (createAccountWithSeed). */
function createArtemisAddressWithSeed(input) {
    if (input === null || typeof input !== "object") throw new TypeError("Expected { baseAddress, programAddress, seed }");
    const base = decodeArtemisAddress(input.baseAddress), program = decodeArtemisAddress(input.programAddress);
    let differ = 0;
    for (let i = 0; i < MARKER.length; i++) differ |= program[32 - MARKER.length + i] ^ MARKER[i];
    if (differ === 0) throw new RangeError("The program address ends with the derived-address marker");
    preimage.set(base, 0);
    const at = writeSeed(input.seed, 32, 0);
    preimage.set(program, at);
    digest256(derived, 0, preimage, at + 32);
    return encodeArtemisAddress(derived);
}

// ---- Signatures as text ---------------------------------------------------

// The 32-byte address technique at 64 bytes: five Base58 digits per chunk and
// one table of powers per direction, built here without bigint.
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const CHUNK = 58 ** 5;
const digitOf = new Int8Array(128).fill(-1), symbolOf = new Uint8Array(58);
for (let i = 0; i < 58; i++) { digitOf[ALPHABET.charCodeAt(i)] = i; symbolOf[i] = ALPHABET.charCodeAt(i); }
function powers(count, base, radix) {
    const table = [];
    let current = [1];
    for (let k = 0; k < count; k++) {
        table.push(Float64Array.from(current));
        const next = [];
        let over = 0;
        for (let i = 0; i < current.length; i++) {
            const v = current[i] * base + over;
            over = Math.floor(v / radix);
            next.push(v - over * radix);
        }
        while (over > 0) { const q = Math.floor(over / radix); next.push(over - q * radix); over = q; }
        current = next;
    }
    return table;
}
const chunkPowers = powers(18, CHUNK, 65536), limbPowers = powers(32, 65536, CHUNK);
const limbSums = new Float64Array(32), chunkSums = new Float64Array(18), text = new Uint8Array(90);

/** A 64-byte signature as canonical Base58 text. */
function encodeArtemisSignature(signature) {
    requireBytes(signature, 64, "a signature");
    let zeros = 0;
    while (zeros < 64 && signature[zeros] === 0) zeros++;
    chunkSums.fill(0);
    for (let i = 0; i < 32; i++) {
        const limb = (signature[62 - 2 * i] << 8) | signature[63 - 2 * i];
        if (limb !== 0) {
            const power = limbPowers[i];
            for (let j = 0; j < power.length; j++) chunkSums[j] += limb * power[j];
        }
    }
    let over = 0, at = 90;
    for (let j = 0; j < 18; j++) {
        const total = chunkSums[j] + over;
        over = Math.floor(total / CHUNK);
        let chunk = total - over * CHUNK;
        if (chunk < 0) { over--; chunk += CHUNK; }
        else if (chunk >= CHUNK) { over++; chunk -= CHUNK; }
        for (let d = 0; d < 5; d++) {
            const rest = (chunk / 58) | 0;
            text[--at] = symbolOf[chunk - rest * 58];
            chunk = rest;
        }
    }
    let first = 0;
    while (first < 90 && text[first] === 49) first++;
    return "1".repeat(zeros) + String.fromCharCode.apply(null, text.subarray(first));
}

/** Canonical Base58 text as the 64 signature bytes it stands for. */
function decodeArtemisSignature(signature) {
    if (typeof signature !== "string" || signature.length < 64 || signature.length > 88) {
        throw new RangeError("Expected a canonical 64-byte Base58 signature");
    }
    let zeros = 0;
    while (zeros < signature.length && signature.charCodeAt(zeros) === 49) zeros++;
    limbSums.fill(0);
    for (let end = signature.length, k = 0; end > zeros; end -= 5, k++) {
        const start = end - 5 > zeros ? end - 5 : zeros;
        let value = 0;
        for (let i = start; i < end; i++) {
            const code = signature.charCodeAt(i);
            const n = code < 128 ? digitOf[code] : -1;
            if (n < 0) throw new RangeError("Invalid Base58 character");
            value = value * 58 + n;
        }
        if (value !== 0) {
            const power = chunkPowers[k];
            for (let j = 0; j < power.length; j++) limbSums[j] += value * power[j];
        }
    }
    const result = new Uint8Array(64);
    let over = 0;
    for (let j = 0; j < 32; j++) {
        const total = limbSums[j] + over;
        over = Math.floor(total / 65536);
        const limb = total - over * 65536;
        result[63 - 2 * j] = limb & 255;
        result[62 - 2 * j] = limb >>> 8;
    }
    if (over !== 0) throw new RangeError("Base58 signature exceeds 64 bytes");
    let actual = 0;
    while (actual < 64 && result[actual] === 0) actual++;
    if (actual !== zeros) throw new RangeError("Noncanonical 64-byte Base58 signature");
    return result;
}

// ---- Key files -------------------------------------------------------------

const KEY_FILE_MOST = 4096;
/**
 * A secret key as the file solana-keygen writes and reads: its 64 bytes as a
 * JSON array of numbers. The file is returned as bytes and never passes
 * through a string, which could not be cleared afterwards; fill the result
 * with zeros once it is written. A key whose public half does not belong to
 * its secret half is refused, since no tool would load the file.
 */
function encodeArtemisKeyFile(secret) {
    const fromPair = secret !== null && typeof secret === "object" && typeof secret.secretKey === "function";
    const bytes = fromPair ? secret.secretKey() : secret;
    if (!(bytes instanceof Uint8Array) || bytes.length !== 64) throw new RangeError("Expected a 64-byte secret key or an extractable key pair");
    const out = new Uint8Array(64 * 4 + 1);
    let at = 0;
    try {
        if (!fromPair) createArtemisKeyPair(bytes).destroy();
        out[at++] = 91;
        for (let i = 0; i < 64; i++) {
            const byte = bytes[i];
            if (i !== 0) out[at++] = 44;
            if (byte >= 100) out[at++] = 48 + (byte / 100 | 0);
            if (byte >= 10) out[at++] = 48 + (byte / 10 | 0) % 10;
            out[at++] = 48 + byte % 10;
        }
        out[at++] = 93;
        return out.slice(0, at);
    } finally {
        out.fill(0);
        if (fromPair) bytes.fill(0);
    }
}
/**
 * The 64 secret key bytes in a key file, given as the file's bytes or as
 * text. Exactly 64 whole numbers from 0 to 255 in one JSON array are
 * accepted, with JSON's white space between them, and the public half has to
 * belong to the secret half. An error says where the file went wrong and
 * never what it held.
 */
function decodeArtemisKeyFile(file) {
    const isText = typeof file === "string";
    if (!isText && !(file instanceof Uint8Array)) throw new TypeError("Expected the key file as bytes or text");
    const length = file.length;
    if (length > KEY_FILE_MOST) throw new RangeError("Too long to be a key file");
    const at = isText ? i => file.charCodeAt(i) : i => file[i];
    const out = new Uint8Array(64);
    const bad = (what, where) => { out.fill(0); return new SyntaxError("Not a key file: " + what + " at position " + where); };
    let i = 0, count = 0;
    const skip = () => {
        for (; i < length; i++) { const c = at(i); if (c !== 32 && c !== 9 && c !== 10 && c !== 13) break; }
    };
    skip();
    if (i >= length || at(i) !== 91) throw bad("expected [", i);
    i++;
    for (;;) {
        skip();
        const start = i;
        let value = 0;
        for (; i < length; i++) {
            const c = at(i);
            if (c < 48 || c > 57) break;
            if (i - start === 3) throw bad("expected a number from 0 to 255", start);
            value = value * 10 + c - 48;
        }
        if (i === start) throw bad("expected a number", i);
        if (value > 255 || (i - start > 1 && at(start) === 48)) throw bad("expected a number from 0 to 255", start);
        if (count === 64) throw bad("expected 64 numbers and found more", start);
        out[count++] = value;
        skip();
        const c = i < length ? at(i) : -1;
        if (c === 93) { i++; break; }
        if (c !== 44) throw bad("expected , or ]", i);
        i++;
    }
    skip();
    if (i !== length) throw bad("expected nothing after ]", i);
    if (count !== 64) throw bad("expected 64 numbers and found " + count, i);
    try {
        createArtemisKeyPair(out).destroy();
    } catch (error) {
        out.fill(0);
        throw error;
    }
    return out;
}

module.exports = { artemisSha256, artemisSha512, createArtemisKeyPair, generateArtemisKeyPair, grindArtemisKeyPair, grindArtemisKeyPairs, verifyArtemisSignature, createArtemisVerifier, isArtemisOnCurve, createArtemisProgramAddress, findArtemisProgramAddress, createArtemisAddressWithSeed, encodeArtemisSignature, decodeArtemisSignature, encodeArtemisKeyFile, decodeArtemisKeyFile };

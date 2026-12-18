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
// The constants of SHA-512 apart: high halves signed, low halves unsigned.
const K512H = new Int32Array(80), K512L = new Float64Array(80);
for (let i = 0; i < 80; i++) { K512H[i] = K512[2 * i]; K512L[i] = K512[2 * i + 1] >>> 0; }
const H256 = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
const H512 = new Int32Array([
    0x6a09e667, 0xf3bcc908, 0xbb67ae85, 0x84caa73b, 0x3c6ef372, 0xfe94f82b, 0xa54ff53a, 0x5f1d36f1,
    0x510e527f, 0xade682d1, 0x9b05688c, 0x2b3e6c1f, 0x1f83d9ab, 0xfb41bd6b, 0x5be0cd19, 0x137e2179
]);
// Scratch for one synchronous call. Results never alias it.
const state256 = new Int32Array(8), state512 = new Int32Array(16);
const block256 = new Uint8Array(64), block512 = new Uint8Array(128);

// Both compressions keep the sixteen words of the message window and the
// eight working words in variables, and write sixteen rounds out in full: a
// round's words change roles by name instead of moving, and the window is
// read without an array. An engine that compiles to bytecode ahead of time
// and interprets it, as Hermes does, runs each move and each array access as
// written, and those were a third of a round; an engine that compiles while
// it runs takes the same code about as well as the loop it replaces. The
// next sixteen words of the window are made after a block's rounds and a
// test for the last of them, not before the rounds under a test of their
// own: with the test first, Hermes keeps both versions of every word alive
// at once, and SHA-512 needs more than its 256 short registers. Ch(e, f, g)
// is written as g ^ (e & (f ^ g)) and Maj(a, b, c) as (a & b) | (c & (a | b)),
// one operation fewer each than their definitions.
function compress256(h, data, at, blocks) {
    const K = K256;
    let w0, w1, w2, w3, w4, w5, w6, w7, w8, w9, w10, w11, w12, w13, w14, w15, t;
    for (; blocks > 0; blocks--, at += 64) {
        w0 = (data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3];
        w1 = (data[at + 4] << 24) | (data[at + 5] << 16) | (data[at + 6] << 8) | data[at + 7];
        w2 = (data[at + 8] << 24) | (data[at + 9] << 16) | (data[at + 10] << 8) | data[at + 11];
        w3 = (data[at + 12] << 24) | (data[at + 13] << 16) | (data[at + 14] << 8) | data[at + 15];
        w4 = (data[at + 16] << 24) | (data[at + 17] << 16) | (data[at + 18] << 8) | data[at + 19];
        w5 = (data[at + 20] << 24) | (data[at + 21] << 16) | (data[at + 22] << 8) | data[at + 23];
        w6 = (data[at + 24] << 24) | (data[at + 25] << 16) | (data[at + 26] << 8) | data[at + 27];
        w7 = (data[at + 28] << 24) | (data[at + 29] << 16) | (data[at + 30] << 8) | data[at + 31];
        w8 = (data[at + 32] << 24) | (data[at + 33] << 16) | (data[at + 34] << 8) | data[at + 35];
        w9 = (data[at + 36] << 24) | (data[at + 37] << 16) | (data[at + 38] << 8) | data[at + 39];
        w10 = (data[at + 40] << 24) | (data[at + 41] << 16) | (data[at + 42] << 8) | data[at + 43];
        w11 = (data[at + 44] << 24) | (data[at + 45] << 16) | (data[at + 46] << 8) | data[at + 47];
        w12 = (data[at + 48] << 24) | (data[at + 49] << 16) | (data[at + 50] << 8) | data[at + 51];
        w13 = (data[at + 52] << 24) | (data[at + 53] << 16) | (data[at + 54] << 8) | data[at + 55];
        w14 = (data[at + 56] << 24) | (data[at + 57] << 16) | (data[at + 58] << 8) | data[at + 59];
        w15 = (data[at + 60] << 24) | (data[at + 61] << 16) | (data[at + 62] << 8) | data[at + 63];
        let x0 = h[0], x1 = h[1], x2 = h[2], x3 = h[3], x4 = h[4], x5 = h[5], x6 = h[6], x7 = h[7];
        for (let j = 0; ; j += 16) {
            t = (x7 + ((x4 >>> 6 | x4 << 26) ^ (x4 >>> 11 | x4 << 21) ^ (x4 >>> 25 | x4 << 7)) + (x6 ^ (x4 & (x5 ^ x6))) + K[j] + w0) | 0;
            x3 = (x3 + t) | 0;
            x7 = (t + ((x0 >>> 2 | x0 << 30) ^ (x0 >>> 13 | x0 << 19) ^ (x0 >>> 22 | x0 << 10)) + ((x0 & x1) | (x2 & (x0 | x1)))) | 0;
            t = (x6 + ((x3 >>> 6 | x3 << 26) ^ (x3 >>> 11 | x3 << 21) ^ (x3 >>> 25 | x3 << 7)) + (x5 ^ (x3 & (x4 ^ x5))) + K[j + 1] + w1) | 0;
            x2 = (x2 + t) | 0;
            x6 = (t + ((x7 >>> 2 | x7 << 30) ^ (x7 >>> 13 | x7 << 19) ^ (x7 >>> 22 | x7 << 10)) + ((x7 & x0) | (x1 & (x7 | x0)))) | 0;
            t = (x5 + ((x2 >>> 6 | x2 << 26) ^ (x2 >>> 11 | x2 << 21) ^ (x2 >>> 25 | x2 << 7)) + (x4 ^ (x2 & (x3 ^ x4))) + K[j + 2] + w2) | 0;
            x1 = (x1 + t) | 0;
            x5 = (t + ((x6 >>> 2 | x6 << 30) ^ (x6 >>> 13 | x6 << 19) ^ (x6 >>> 22 | x6 << 10)) + ((x6 & x7) | (x0 & (x6 | x7)))) | 0;
            t = (x4 + ((x1 >>> 6 | x1 << 26) ^ (x1 >>> 11 | x1 << 21) ^ (x1 >>> 25 | x1 << 7)) + (x3 ^ (x1 & (x2 ^ x3))) + K[j + 3] + w3) | 0;
            x0 = (x0 + t) | 0;
            x4 = (t + ((x5 >>> 2 | x5 << 30) ^ (x5 >>> 13 | x5 << 19) ^ (x5 >>> 22 | x5 << 10)) + ((x5 & x6) | (x7 & (x5 | x6)))) | 0;
            t = (x3 + ((x0 >>> 6 | x0 << 26) ^ (x0 >>> 11 | x0 << 21) ^ (x0 >>> 25 | x0 << 7)) + (x2 ^ (x0 & (x1 ^ x2))) + K[j + 4] + w4) | 0;
            x7 = (x7 + t) | 0;
            x3 = (t + ((x4 >>> 2 | x4 << 30) ^ (x4 >>> 13 | x4 << 19) ^ (x4 >>> 22 | x4 << 10)) + ((x4 & x5) | (x6 & (x4 | x5)))) | 0;
            t = (x2 + ((x7 >>> 6 | x7 << 26) ^ (x7 >>> 11 | x7 << 21) ^ (x7 >>> 25 | x7 << 7)) + (x1 ^ (x7 & (x0 ^ x1))) + K[j + 5] + w5) | 0;
            x6 = (x6 + t) | 0;
            x2 = (t + ((x3 >>> 2 | x3 << 30) ^ (x3 >>> 13 | x3 << 19) ^ (x3 >>> 22 | x3 << 10)) + ((x3 & x4) | (x5 & (x3 | x4)))) | 0;
            t = (x1 + ((x6 >>> 6 | x6 << 26) ^ (x6 >>> 11 | x6 << 21) ^ (x6 >>> 25 | x6 << 7)) + (x0 ^ (x6 & (x7 ^ x0))) + K[j + 6] + w6) | 0;
            x5 = (x5 + t) | 0;
            x1 = (t + ((x2 >>> 2 | x2 << 30) ^ (x2 >>> 13 | x2 << 19) ^ (x2 >>> 22 | x2 << 10)) + ((x2 & x3) | (x4 & (x2 | x3)))) | 0;
            t = (x0 + ((x5 >>> 6 | x5 << 26) ^ (x5 >>> 11 | x5 << 21) ^ (x5 >>> 25 | x5 << 7)) + (x7 ^ (x5 & (x6 ^ x7))) + K[j + 7] + w7) | 0;
            x4 = (x4 + t) | 0;
            x0 = (t + ((x1 >>> 2 | x1 << 30) ^ (x1 >>> 13 | x1 << 19) ^ (x1 >>> 22 | x1 << 10)) + ((x1 & x2) | (x3 & (x1 | x2)))) | 0;
            t = (x7 + ((x4 >>> 6 | x4 << 26) ^ (x4 >>> 11 | x4 << 21) ^ (x4 >>> 25 | x4 << 7)) + (x6 ^ (x4 & (x5 ^ x6))) + K[j + 8] + w8) | 0;
            x3 = (x3 + t) | 0;
            x7 = (t + ((x0 >>> 2 | x0 << 30) ^ (x0 >>> 13 | x0 << 19) ^ (x0 >>> 22 | x0 << 10)) + ((x0 & x1) | (x2 & (x0 | x1)))) | 0;
            t = (x6 + ((x3 >>> 6 | x3 << 26) ^ (x3 >>> 11 | x3 << 21) ^ (x3 >>> 25 | x3 << 7)) + (x5 ^ (x3 & (x4 ^ x5))) + K[j + 9] + w9) | 0;
            x2 = (x2 + t) | 0;
            x6 = (t + ((x7 >>> 2 | x7 << 30) ^ (x7 >>> 13 | x7 << 19) ^ (x7 >>> 22 | x7 << 10)) + ((x7 & x0) | (x1 & (x7 | x0)))) | 0;
            t = (x5 + ((x2 >>> 6 | x2 << 26) ^ (x2 >>> 11 | x2 << 21) ^ (x2 >>> 25 | x2 << 7)) + (x4 ^ (x2 & (x3 ^ x4))) + K[j + 10] + w10) | 0;
            x1 = (x1 + t) | 0;
            x5 = (t + ((x6 >>> 2 | x6 << 30) ^ (x6 >>> 13 | x6 << 19) ^ (x6 >>> 22 | x6 << 10)) + ((x6 & x7) | (x0 & (x6 | x7)))) | 0;
            t = (x4 + ((x1 >>> 6 | x1 << 26) ^ (x1 >>> 11 | x1 << 21) ^ (x1 >>> 25 | x1 << 7)) + (x3 ^ (x1 & (x2 ^ x3))) + K[j + 11] + w11) | 0;
            x0 = (x0 + t) | 0;
            x4 = (t + ((x5 >>> 2 | x5 << 30) ^ (x5 >>> 13 | x5 << 19) ^ (x5 >>> 22 | x5 << 10)) + ((x5 & x6) | (x7 & (x5 | x6)))) | 0;
            t = (x3 + ((x0 >>> 6 | x0 << 26) ^ (x0 >>> 11 | x0 << 21) ^ (x0 >>> 25 | x0 << 7)) + (x2 ^ (x0 & (x1 ^ x2))) + K[j + 12] + w12) | 0;
            x7 = (x7 + t) | 0;
            x3 = (t + ((x4 >>> 2 | x4 << 30) ^ (x4 >>> 13 | x4 << 19) ^ (x4 >>> 22 | x4 << 10)) + ((x4 & x5) | (x6 & (x4 | x5)))) | 0;
            t = (x2 + ((x7 >>> 6 | x7 << 26) ^ (x7 >>> 11 | x7 << 21) ^ (x7 >>> 25 | x7 << 7)) + (x1 ^ (x7 & (x0 ^ x1))) + K[j + 13] + w13) | 0;
            x6 = (x6 + t) | 0;
            x2 = (t + ((x3 >>> 2 | x3 << 30) ^ (x3 >>> 13 | x3 << 19) ^ (x3 >>> 22 | x3 << 10)) + ((x3 & x4) | (x5 & (x3 | x4)))) | 0;
            t = (x1 + ((x6 >>> 6 | x6 << 26) ^ (x6 >>> 11 | x6 << 21) ^ (x6 >>> 25 | x6 << 7)) + (x0 ^ (x6 & (x7 ^ x0))) + K[j + 14] + w14) | 0;
            x5 = (x5 + t) | 0;
            x1 = (t + ((x2 >>> 2 | x2 << 30) ^ (x2 >>> 13 | x2 << 19) ^ (x2 >>> 22 | x2 << 10)) + ((x2 & x3) | (x4 & (x2 | x3)))) | 0;
            t = (x0 + ((x5 >>> 6 | x5 << 26) ^ (x5 >>> 11 | x5 << 21) ^ (x5 >>> 25 | x5 << 7)) + (x7 ^ (x5 & (x6 ^ x7))) + K[j + 15] + w15) | 0;
            x4 = (x4 + t) | 0;
            x0 = (t + ((x1 >>> 2 | x1 << 30) ^ (x1 >>> 13 | x1 << 19) ^ (x1 >>> 22 | x1 << 10)) + ((x1 & x2) | (x3 & (x1 | x2)))) | 0;
            if (j === 48) break;
            w0 = (w0 + ((w1 >>> 7 | w1 << 25) ^ (w1 >>> 18 | w1 << 14) ^ (w1 >>> 3)) + w9 + ((w14 >>> 17 | w14 << 15) ^ (w14 >>> 19 | w14 << 13) ^ (w14 >>> 10))) | 0;
            w1 = (w1 + ((w2 >>> 7 | w2 << 25) ^ (w2 >>> 18 | w2 << 14) ^ (w2 >>> 3)) + w10 + ((w15 >>> 17 | w15 << 15) ^ (w15 >>> 19 | w15 << 13) ^ (w15 >>> 10))) | 0;
            w2 = (w2 + ((w3 >>> 7 | w3 << 25) ^ (w3 >>> 18 | w3 << 14) ^ (w3 >>> 3)) + w11 + ((w0 >>> 17 | w0 << 15) ^ (w0 >>> 19 | w0 << 13) ^ (w0 >>> 10))) | 0;
            w3 = (w3 + ((w4 >>> 7 | w4 << 25) ^ (w4 >>> 18 | w4 << 14) ^ (w4 >>> 3)) + w12 + ((w1 >>> 17 | w1 << 15) ^ (w1 >>> 19 | w1 << 13) ^ (w1 >>> 10))) | 0;
            w4 = (w4 + ((w5 >>> 7 | w5 << 25) ^ (w5 >>> 18 | w5 << 14) ^ (w5 >>> 3)) + w13 + ((w2 >>> 17 | w2 << 15) ^ (w2 >>> 19 | w2 << 13) ^ (w2 >>> 10))) | 0;
            w5 = (w5 + ((w6 >>> 7 | w6 << 25) ^ (w6 >>> 18 | w6 << 14) ^ (w6 >>> 3)) + w14 + ((w3 >>> 17 | w3 << 15) ^ (w3 >>> 19 | w3 << 13) ^ (w3 >>> 10))) | 0;
            w6 = (w6 + ((w7 >>> 7 | w7 << 25) ^ (w7 >>> 18 | w7 << 14) ^ (w7 >>> 3)) + w15 + ((w4 >>> 17 | w4 << 15) ^ (w4 >>> 19 | w4 << 13) ^ (w4 >>> 10))) | 0;
            w7 = (w7 + ((w8 >>> 7 | w8 << 25) ^ (w8 >>> 18 | w8 << 14) ^ (w8 >>> 3)) + w0 + ((w5 >>> 17 | w5 << 15) ^ (w5 >>> 19 | w5 << 13) ^ (w5 >>> 10))) | 0;
            w8 = (w8 + ((w9 >>> 7 | w9 << 25) ^ (w9 >>> 18 | w9 << 14) ^ (w9 >>> 3)) + w1 + ((w6 >>> 17 | w6 << 15) ^ (w6 >>> 19 | w6 << 13) ^ (w6 >>> 10))) | 0;
            w9 = (w9 + ((w10 >>> 7 | w10 << 25) ^ (w10 >>> 18 | w10 << 14) ^ (w10 >>> 3)) + w2 + ((w7 >>> 17 | w7 << 15) ^ (w7 >>> 19 | w7 << 13) ^ (w7 >>> 10))) | 0;
            w10 = (w10 + ((w11 >>> 7 | w11 << 25) ^ (w11 >>> 18 | w11 << 14) ^ (w11 >>> 3)) + w3 + ((w8 >>> 17 | w8 << 15) ^ (w8 >>> 19 | w8 << 13) ^ (w8 >>> 10))) | 0;
            w11 = (w11 + ((w12 >>> 7 | w12 << 25) ^ (w12 >>> 18 | w12 << 14) ^ (w12 >>> 3)) + w4 + ((w9 >>> 17 | w9 << 15) ^ (w9 >>> 19 | w9 << 13) ^ (w9 >>> 10))) | 0;
            w12 = (w12 + ((w13 >>> 7 | w13 << 25) ^ (w13 >>> 18 | w13 << 14) ^ (w13 >>> 3)) + w5 + ((w10 >>> 17 | w10 << 15) ^ (w10 >>> 19 | w10 << 13) ^ (w10 >>> 10))) | 0;
            w13 = (w13 + ((w14 >>> 7 | w14 << 25) ^ (w14 >>> 18 | w14 << 14) ^ (w14 >>> 3)) + w6 + ((w11 >>> 17 | w11 << 15) ^ (w11 >>> 19 | w11 << 13) ^ (w11 >>> 10))) | 0;
            w14 = (w14 + ((w15 >>> 7 | w15 << 25) ^ (w15 >>> 18 | w15 << 14) ^ (w15 >>> 3)) + w7 + ((w12 >>> 17 | w12 << 15) ^ (w12 >>> 19 | w12 << 13) ^ (w12 >>> 10))) | 0;
            w15 = (w15 + ((w0 >>> 7 | w0 << 25) ^ (w0 >>> 18 | w0 << 14) ^ (w0 >>> 3)) + w8 + ((w13 >>> 17 | w13 << 15) ^ (w13 >>> 19 | w13 << 13) ^ (w13 >>> 10))) | 0;
        }
        h[0] = (h[0] + x0) | 0; h[1] = (h[1] + x1) | 0; h[2] = (h[2] + x2) | 0; h[3] = (h[3] + x3) | 0; h[4] = (h[4] + x4) | 0; h[5] = (h[5] + x5) | 0; h[6] = (h[6] + x6) | 0; h[7] = (h[7] + x7) | 0;
    }
}

// Each 64-bit word is a high half, held as a signed 32-bit value, and a low
// half, held as an unsigned one, so a low half is summed as it is. Low halves
// are summed as doubles, which hold five 32-bit terms exactly; the new half
// is that sum's low 32 bits, and the sum divided by 2^32 and rounded down is
// the carry into the sum of the high halves. Sums of high halves stay sums of
// 32-bit integers, reduced once, which an engine that compiles while it runs
// keeps in integer registers throughout.
function compress512(h, data, at, blocks) {
    const KH = K512H, KL = K512L;
    let w0h, w0l, w1h, w1l, w2h, w2l, w3h, w3l, w4h, w4l, w5h, w5l, w6h, w6l, w7h, w7l, w8h, w8l, w9h, w9l, w10h, w10l, w11h, w11l, w12h, w12l, w13h, w13l, w14h, w14l, w15h, w15l, lo, t1h, t1l;
    for (; blocks > 0; blocks--, at += 128) {
        w0h = (data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3];
        w0l = ((data[at + 4] << 24) | (data[at + 5] << 16) | (data[at + 6] << 8) | data[at + 7]) >>> 0;
        w1h = (data[at + 8] << 24) | (data[at + 9] << 16) | (data[at + 10] << 8) | data[at + 11];
        w1l = ((data[at + 12] << 24) | (data[at + 13] << 16) | (data[at + 14] << 8) | data[at + 15]) >>> 0;
        w2h = (data[at + 16] << 24) | (data[at + 17] << 16) | (data[at + 18] << 8) | data[at + 19];
        w2l = ((data[at + 20] << 24) | (data[at + 21] << 16) | (data[at + 22] << 8) | data[at + 23]) >>> 0;
        w3h = (data[at + 24] << 24) | (data[at + 25] << 16) | (data[at + 26] << 8) | data[at + 27];
        w3l = ((data[at + 28] << 24) | (data[at + 29] << 16) | (data[at + 30] << 8) | data[at + 31]) >>> 0;
        w4h = (data[at + 32] << 24) | (data[at + 33] << 16) | (data[at + 34] << 8) | data[at + 35];
        w4l = ((data[at + 36] << 24) | (data[at + 37] << 16) | (data[at + 38] << 8) | data[at + 39]) >>> 0;
        w5h = (data[at + 40] << 24) | (data[at + 41] << 16) | (data[at + 42] << 8) | data[at + 43];
        w5l = ((data[at + 44] << 24) | (data[at + 45] << 16) | (data[at + 46] << 8) | data[at + 47]) >>> 0;
        w6h = (data[at + 48] << 24) | (data[at + 49] << 16) | (data[at + 50] << 8) | data[at + 51];
        w6l = ((data[at + 52] << 24) | (data[at + 53] << 16) | (data[at + 54] << 8) | data[at + 55]) >>> 0;
        w7h = (data[at + 56] << 24) | (data[at + 57] << 16) | (data[at + 58] << 8) | data[at + 59];
        w7l = ((data[at + 60] << 24) | (data[at + 61] << 16) | (data[at + 62] << 8) | data[at + 63]) >>> 0;
        w8h = (data[at + 64] << 24) | (data[at + 65] << 16) | (data[at + 66] << 8) | data[at + 67];
        w8l = ((data[at + 68] << 24) | (data[at + 69] << 16) | (data[at + 70] << 8) | data[at + 71]) >>> 0;
        w9h = (data[at + 72] << 24) | (data[at + 73] << 16) | (data[at + 74] << 8) | data[at + 75];
        w9l = ((data[at + 76] << 24) | (data[at + 77] << 16) | (data[at + 78] << 8) | data[at + 79]) >>> 0;
        w10h = (data[at + 80] << 24) | (data[at + 81] << 16) | (data[at + 82] << 8) | data[at + 83];
        w10l = ((data[at + 84] << 24) | (data[at + 85] << 16) | (data[at + 86] << 8) | data[at + 87]) >>> 0;
        w11h = (data[at + 88] << 24) | (data[at + 89] << 16) | (data[at + 90] << 8) | data[at + 91];
        w11l = ((data[at + 92] << 24) | (data[at + 93] << 16) | (data[at + 94] << 8) | data[at + 95]) >>> 0;
        w12h = (data[at + 96] << 24) | (data[at + 97] << 16) | (data[at + 98] << 8) | data[at + 99];
        w12l = ((data[at + 100] << 24) | (data[at + 101] << 16) | (data[at + 102] << 8) | data[at + 103]) >>> 0;
        w13h = (data[at + 104] << 24) | (data[at + 105] << 16) | (data[at + 106] << 8) | data[at + 107];
        w13l = ((data[at + 108] << 24) | (data[at + 109] << 16) | (data[at + 110] << 8) | data[at + 111]) >>> 0;
        w14h = (data[at + 112] << 24) | (data[at + 113] << 16) | (data[at + 114] << 8) | data[at + 115];
        w14l = ((data[at + 116] << 24) | (data[at + 117] << 16) | (data[at + 118] << 8) | data[at + 119]) >>> 0;
        w15h = (data[at + 120] << 24) | (data[at + 121] << 16) | (data[at + 122] << 8) | data[at + 123];
        w15l = ((data[at + 124] << 24) | (data[at + 125] << 16) | (data[at + 126] << 8) | data[at + 127]) >>> 0;
        let x0h = h[0], x0l = h[1] >>> 0, x1h = h[2], x1l = h[3] >>> 0, x2h = h[4], x2l = h[5] >>> 0, x3h = h[6], x3l = h[7] >>> 0, x4h = h[8], x4l = h[9] >>> 0, x5h = h[10], x5l = h[11] >>> 0, x6h = h[12], x6l = h[13] >>> 0, x7h = h[14], x7l = h[15] >>> 0;
        for (let j = 0; ; j += 16) {
            lo = x7l + (((x4l >>> 14 | x4h << 18) ^ (x4l >>> 18 | x4h << 14) ^ (x4h >>> 9 | x4l << 23)) >>> 0) + ((x6l ^ (x4l & (x5l ^ x6l))) >>> 0) + KL[j] + w0l;
            t1l = lo >>> 0;
            t1h = (x7h + ((x4h >>> 14 | x4l << 18) ^ (x4h >>> 18 | x4l << 14) ^ (x4l >>> 9 | x4h << 23)) + (x6h ^ (x4h & (x5h ^ x6h))) + KH[j] + w0h + ((lo / 4294967296) | 0)) | 0;
            lo = x3l + t1l; x3l = lo >>> 0; x3h = (x3h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x0l >>> 28 | x0h << 4) ^ (x0h >>> 2 | x0l << 30) ^ (x0h >>> 7 | x0l << 25)) >>> 0) + (((x0l & x1l) | (x2l & (x0l | x1l))) >>> 0);
            x7l = lo >>> 0;
            x7h = (t1h + ((x0h >>> 28 | x0l << 4) ^ (x0l >>> 2 | x0h << 30) ^ (x0l >>> 7 | x0h << 25)) + ((x0h & x1h) | (x2h & (x0h | x1h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x6l + (((x3l >>> 14 | x3h << 18) ^ (x3l >>> 18 | x3h << 14) ^ (x3h >>> 9 | x3l << 23)) >>> 0) + ((x5l ^ (x3l & (x4l ^ x5l))) >>> 0) + KL[j + 1] + w1l;
            t1l = lo >>> 0;
            t1h = (x6h + ((x3h >>> 14 | x3l << 18) ^ (x3h >>> 18 | x3l << 14) ^ (x3l >>> 9 | x3h << 23)) + (x5h ^ (x3h & (x4h ^ x5h))) + KH[j + 1] + w1h + ((lo / 4294967296) | 0)) | 0;
            lo = x2l + t1l; x2l = lo >>> 0; x2h = (x2h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x7l >>> 28 | x7h << 4) ^ (x7h >>> 2 | x7l << 30) ^ (x7h >>> 7 | x7l << 25)) >>> 0) + (((x7l & x0l) | (x1l & (x7l | x0l))) >>> 0);
            x6l = lo >>> 0;
            x6h = (t1h + ((x7h >>> 28 | x7l << 4) ^ (x7l >>> 2 | x7h << 30) ^ (x7l >>> 7 | x7h << 25)) + ((x7h & x0h) | (x1h & (x7h | x0h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x5l + (((x2l >>> 14 | x2h << 18) ^ (x2l >>> 18 | x2h << 14) ^ (x2h >>> 9 | x2l << 23)) >>> 0) + ((x4l ^ (x2l & (x3l ^ x4l))) >>> 0) + KL[j + 2] + w2l;
            t1l = lo >>> 0;
            t1h = (x5h + ((x2h >>> 14 | x2l << 18) ^ (x2h >>> 18 | x2l << 14) ^ (x2l >>> 9 | x2h << 23)) + (x4h ^ (x2h & (x3h ^ x4h))) + KH[j + 2] + w2h + ((lo / 4294967296) | 0)) | 0;
            lo = x1l + t1l; x1l = lo >>> 0; x1h = (x1h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x6l >>> 28 | x6h << 4) ^ (x6h >>> 2 | x6l << 30) ^ (x6h >>> 7 | x6l << 25)) >>> 0) + (((x6l & x7l) | (x0l & (x6l | x7l))) >>> 0);
            x5l = lo >>> 0;
            x5h = (t1h + ((x6h >>> 28 | x6l << 4) ^ (x6l >>> 2 | x6h << 30) ^ (x6l >>> 7 | x6h << 25)) + ((x6h & x7h) | (x0h & (x6h | x7h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x4l + (((x1l >>> 14 | x1h << 18) ^ (x1l >>> 18 | x1h << 14) ^ (x1h >>> 9 | x1l << 23)) >>> 0) + ((x3l ^ (x1l & (x2l ^ x3l))) >>> 0) + KL[j + 3] + w3l;
            t1l = lo >>> 0;
            t1h = (x4h + ((x1h >>> 14 | x1l << 18) ^ (x1h >>> 18 | x1l << 14) ^ (x1l >>> 9 | x1h << 23)) + (x3h ^ (x1h & (x2h ^ x3h))) + KH[j + 3] + w3h + ((lo / 4294967296) | 0)) | 0;
            lo = x0l + t1l; x0l = lo >>> 0; x0h = (x0h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x5l >>> 28 | x5h << 4) ^ (x5h >>> 2 | x5l << 30) ^ (x5h >>> 7 | x5l << 25)) >>> 0) + (((x5l & x6l) | (x7l & (x5l | x6l))) >>> 0);
            x4l = lo >>> 0;
            x4h = (t1h + ((x5h >>> 28 | x5l << 4) ^ (x5l >>> 2 | x5h << 30) ^ (x5l >>> 7 | x5h << 25)) + ((x5h & x6h) | (x7h & (x5h | x6h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x3l + (((x0l >>> 14 | x0h << 18) ^ (x0l >>> 18 | x0h << 14) ^ (x0h >>> 9 | x0l << 23)) >>> 0) + ((x2l ^ (x0l & (x1l ^ x2l))) >>> 0) + KL[j + 4] + w4l;
            t1l = lo >>> 0;
            t1h = (x3h + ((x0h >>> 14 | x0l << 18) ^ (x0h >>> 18 | x0l << 14) ^ (x0l >>> 9 | x0h << 23)) + (x2h ^ (x0h & (x1h ^ x2h))) + KH[j + 4] + w4h + ((lo / 4294967296) | 0)) | 0;
            lo = x7l + t1l; x7l = lo >>> 0; x7h = (x7h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x4l >>> 28 | x4h << 4) ^ (x4h >>> 2 | x4l << 30) ^ (x4h >>> 7 | x4l << 25)) >>> 0) + (((x4l & x5l) | (x6l & (x4l | x5l))) >>> 0);
            x3l = lo >>> 0;
            x3h = (t1h + ((x4h >>> 28 | x4l << 4) ^ (x4l >>> 2 | x4h << 30) ^ (x4l >>> 7 | x4h << 25)) + ((x4h & x5h) | (x6h & (x4h | x5h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x2l + (((x7l >>> 14 | x7h << 18) ^ (x7l >>> 18 | x7h << 14) ^ (x7h >>> 9 | x7l << 23)) >>> 0) + ((x1l ^ (x7l & (x0l ^ x1l))) >>> 0) + KL[j + 5] + w5l;
            t1l = lo >>> 0;
            t1h = (x2h + ((x7h >>> 14 | x7l << 18) ^ (x7h >>> 18 | x7l << 14) ^ (x7l >>> 9 | x7h << 23)) + (x1h ^ (x7h & (x0h ^ x1h))) + KH[j + 5] + w5h + ((lo / 4294967296) | 0)) | 0;
            lo = x6l + t1l; x6l = lo >>> 0; x6h = (x6h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x3l >>> 28 | x3h << 4) ^ (x3h >>> 2 | x3l << 30) ^ (x3h >>> 7 | x3l << 25)) >>> 0) + (((x3l & x4l) | (x5l & (x3l | x4l))) >>> 0);
            x2l = lo >>> 0;
            x2h = (t1h + ((x3h >>> 28 | x3l << 4) ^ (x3l >>> 2 | x3h << 30) ^ (x3l >>> 7 | x3h << 25)) + ((x3h & x4h) | (x5h & (x3h | x4h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x1l + (((x6l >>> 14 | x6h << 18) ^ (x6l >>> 18 | x6h << 14) ^ (x6h >>> 9 | x6l << 23)) >>> 0) + ((x0l ^ (x6l & (x7l ^ x0l))) >>> 0) + KL[j + 6] + w6l;
            t1l = lo >>> 0;
            t1h = (x1h + ((x6h >>> 14 | x6l << 18) ^ (x6h >>> 18 | x6l << 14) ^ (x6l >>> 9 | x6h << 23)) + (x0h ^ (x6h & (x7h ^ x0h))) + KH[j + 6] + w6h + ((lo / 4294967296) | 0)) | 0;
            lo = x5l + t1l; x5l = lo >>> 0; x5h = (x5h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x2l >>> 28 | x2h << 4) ^ (x2h >>> 2 | x2l << 30) ^ (x2h >>> 7 | x2l << 25)) >>> 0) + (((x2l & x3l) | (x4l & (x2l | x3l))) >>> 0);
            x1l = lo >>> 0;
            x1h = (t1h + ((x2h >>> 28 | x2l << 4) ^ (x2l >>> 2 | x2h << 30) ^ (x2l >>> 7 | x2h << 25)) + ((x2h & x3h) | (x4h & (x2h | x3h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x0l + (((x5l >>> 14 | x5h << 18) ^ (x5l >>> 18 | x5h << 14) ^ (x5h >>> 9 | x5l << 23)) >>> 0) + ((x7l ^ (x5l & (x6l ^ x7l))) >>> 0) + KL[j + 7] + w7l;
            t1l = lo >>> 0;
            t1h = (x0h + ((x5h >>> 14 | x5l << 18) ^ (x5h >>> 18 | x5l << 14) ^ (x5l >>> 9 | x5h << 23)) + (x7h ^ (x5h & (x6h ^ x7h))) + KH[j + 7] + w7h + ((lo / 4294967296) | 0)) | 0;
            lo = x4l + t1l; x4l = lo >>> 0; x4h = (x4h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x1l >>> 28 | x1h << 4) ^ (x1h >>> 2 | x1l << 30) ^ (x1h >>> 7 | x1l << 25)) >>> 0) + (((x1l & x2l) | (x3l & (x1l | x2l))) >>> 0);
            x0l = lo >>> 0;
            x0h = (t1h + ((x1h >>> 28 | x1l << 4) ^ (x1l >>> 2 | x1h << 30) ^ (x1l >>> 7 | x1h << 25)) + ((x1h & x2h) | (x3h & (x1h | x2h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x7l + (((x4l >>> 14 | x4h << 18) ^ (x4l >>> 18 | x4h << 14) ^ (x4h >>> 9 | x4l << 23)) >>> 0) + ((x6l ^ (x4l & (x5l ^ x6l))) >>> 0) + KL[j + 8] + w8l;
            t1l = lo >>> 0;
            t1h = (x7h + ((x4h >>> 14 | x4l << 18) ^ (x4h >>> 18 | x4l << 14) ^ (x4l >>> 9 | x4h << 23)) + (x6h ^ (x4h & (x5h ^ x6h))) + KH[j + 8] + w8h + ((lo / 4294967296) | 0)) | 0;
            lo = x3l + t1l; x3l = lo >>> 0; x3h = (x3h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x0l >>> 28 | x0h << 4) ^ (x0h >>> 2 | x0l << 30) ^ (x0h >>> 7 | x0l << 25)) >>> 0) + (((x0l & x1l) | (x2l & (x0l | x1l))) >>> 0);
            x7l = lo >>> 0;
            x7h = (t1h + ((x0h >>> 28 | x0l << 4) ^ (x0l >>> 2 | x0h << 30) ^ (x0l >>> 7 | x0h << 25)) + ((x0h & x1h) | (x2h & (x0h | x1h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x6l + (((x3l >>> 14 | x3h << 18) ^ (x3l >>> 18 | x3h << 14) ^ (x3h >>> 9 | x3l << 23)) >>> 0) + ((x5l ^ (x3l & (x4l ^ x5l))) >>> 0) + KL[j + 9] + w9l;
            t1l = lo >>> 0;
            t1h = (x6h + ((x3h >>> 14 | x3l << 18) ^ (x3h >>> 18 | x3l << 14) ^ (x3l >>> 9 | x3h << 23)) + (x5h ^ (x3h & (x4h ^ x5h))) + KH[j + 9] + w9h + ((lo / 4294967296) | 0)) | 0;
            lo = x2l + t1l; x2l = lo >>> 0; x2h = (x2h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x7l >>> 28 | x7h << 4) ^ (x7h >>> 2 | x7l << 30) ^ (x7h >>> 7 | x7l << 25)) >>> 0) + (((x7l & x0l) | (x1l & (x7l | x0l))) >>> 0);
            x6l = lo >>> 0;
            x6h = (t1h + ((x7h >>> 28 | x7l << 4) ^ (x7l >>> 2 | x7h << 30) ^ (x7l >>> 7 | x7h << 25)) + ((x7h & x0h) | (x1h & (x7h | x0h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x5l + (((x2l >>> 14 | x2h << 18) ^ (x2l >>> 18 | x2h << 14) ^ (x2h >>> 9 | x2l << 23)) >>> 0) + ((x4l ^ (x2l & (x3l ^ x4l))) >>> 0) + KL[j + 10] + w10l;
            t1l = lo >>> 0;
            t1h = (x5h + ((x2h >>> 14 | x2l << 18) ^ (x2h >>> 18 | x2l << 14) ^ (x2l >>> 9 | x2h << 23)) + (x4h ^ (x2h & (x3h ^ x4h))) + KH[j + 10] + w10h + ((lo / 4294967296) | 0)) | 0;
            lo = x1l + t1l; x1l = lo >>> 0; x1h = (x1h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x6l >>> 28 | x6h << 4) ^ (x6h >>> 2 | x6l << 30) ^ (x6h >>> 7 | x6l << 25)) >>> 0) + (((x6l & x7l) | (x0l & (x6l | x7l))) >>> 0);
            x5l = lo >>> 0;
            x5h = (t1h + ((x6h >>> 28 | x6l << 4) ^ (x6l >>> 2 | x6h << 30) ^ (x6l >>> 7 | x6h << 25)) + ((x6h & x7h) | (x0h & (x6h | x7h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x4l + (((x1l >>> 14 | x1h << 18) ^ (x1l >>> 18 | x1h << 14) ^ (x1h >>> 9 | x1l << 23)) >>> 0) + ((x3l ^ (x1l & (x2l ^ x3l))) >>> 0) + KL[j + 11] + w11l;
            t1l = lo >>> 0;
            t1h = (x4h + ((x1h >>> 14 | x1l << 18) ^ (x1h >>> 18 | x1l << 14) ^ (x1l >>> 9 | x1h << 23)) + (x3h ^ (x1h & (x2h ^ x3h))) + KH[j + 11] + w11h + ((lo / 4294967296) | 0)) | 0;
            lo = x0l + t1l; x0l = lo >>> 0; x0h = (x0h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x5l >>> 28 | x5h << 4) ^ (x5h >>> 2 | x5l << 30) ^ (x5h >>> 7 | x5l << 25)) >>> 0) + (((x5l & x6l) | (x7l & (x5l | x6l))) >>> 0);
            x4l = lo >>> 0;
            x4h = (t1h + ((x5h >>> 28 | x5l << 4) ^ (x5l >>> 2 | x5h << 30) ^ (x5l >>> 7 | x5h << 25)) + ((x5h & x6h) | (x7h & (x5h | x6h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x3l + (((x0l >>> 14 | x0h << 18) ^ (x0l >>> 18 | x0h << 14) ^ (x0h >>> 9 | x0l << 23)) >>> 0) + ((x2l ^ (x0l & (x1l ^ x2l))) >>> 0) + KL[j + 12] + w12l;
            t1l = lo >>> 0;
            t1h = (x3h + ((x0h >>> 14 | x0l << 18) ^ (x0h >>> 18 | x0l << 14) ^ (x0l >>> 9 | x0h << 23)) + (x2h ^ (x0h & (x1h ^ x2h))) + KH[j + 12] + w12h + ((lo / 4294967296) | 0)) | 0;
            lo = x7l + t1l; x7l = lo >>> 0; x7h = (x7h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x4l >>> 28 | x4h << 4) ^ (x4h >>> 2 | x4l << 30) ^ (x4h >>> 7 | x4l << 25)) >>> 0) + (((x4l & x5l) | (x6l & (x4l | x5l))) >>> 0);
            x3l = lo >>> 0;
            x3h = (t1h + ((x4h >>> 28 | x4l << 4) ^ (x4l >>> 2 | x4h << 30) ^ (x4l >>> 7 | x4h << 25)) + ((x4h & x5h) | (x6h & (x4h | x5h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x2l + (((x7l >>> 14 | x7h << 18) ^ (x7l >>> 18 | x7h << 14) ^ (x7h >>> 9 | x7l << 23)) >>> 0) + ((x1l ^ (x7l & (x0l ^ x1l))) >>> 0) + KL[j + 13] + w13l;
            t1l = lo >>> 0;
            t1h = (x2h + ((x7h >>> 14 | x7l << 18) ^ (x7h >>> 18 | x7l << 14) ^ (x7l >>> 9 | x7h << 23)) + (x1h ^ (x7h & (x0h ^ x1h))) + KH[j + 13] + w13h + ((lo / 4294967296) | 0)) | 0;
            lo = x6l + t1l; x6l = lo >>> 0; x6h = (x6h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x3l >>> 28 | x3h << 4) ^ (x3h >>> 2 | x3l << 30) ^ (x3h >>> 7 | x3l << 25)) >>> 0) + (((x3l & x4l) | (x5l & (x3l | x4l))) >>> 0);
            x2l = lo >>> 0;
            x2h = (t1h + ((x3h >>> 28 | x3l << 4) ^ (x3l >>> 2 | x3h << 30) ^ (x3l >>> 7 | x3h << 25)) + ((x3h & x4h) | (x5h & (x3h | x4h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x1l + (((x6l >>> 14 | x6h << 18) ^ (x6l >>> 18 | x6h << 14) ^ (x6h >>> 9 | x6l << 23)) >>> 0) + ((x0l ^ (x6l & (x7l ^ x0l))) >>> 0) + KL[j + 14] + w14l;
            t1l = lo >>> 0;
            t1h = (x1h + ((x6h >>> 14 | x6l << 18) ^ (x6h >>> 18 | x6l << 14) ^ (x6l >>> 9 | x6h << 23)) + (x0h ^ (x6h & (x7h ^ x0h))) + KH[j + 14] + w14h + ((lo / 4294967296) | 0)) | 0;
            lo = x5l + t1l; x5l = lo >>> 0; x5h = (x5h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x2l >>> 28 | x2h << 4) ^ (x2h >>> 2 | x2l << 30) ^ (x2h >>> 7 | x2l << 25)) >>> 0) + (((x2l & x3l) | (x4l & (x2l | x3l))) >>> 0);
            x1l = lo >>> 0;
            x1h = (t1h + ((x2h >>> 28 | x2l << 4) ^ (x2l >>> 2 | x2h << 30) ^ (x2l >>> 7 | x2h << 25)) + ((x2h & x3h) | (x4h & (x2h | x3h))) + ((lo / 4294967296) | 0)) | 0;
            lo = x0l + (((x5l >>> 14 | x5h << 18) ^ (x5l >>> 18 | x5h << 14) ^ (x5h >>> 9 | x5l << 23)) >>> 0) + ((x7l ^ (x5l & (x6l ^ x7l))) >>> 0) + KL[j + 15] + w15l;
            t1l = lo >>> 0;
            t1h = (x0h + ((x5h >>> 14 | x5l << 18) ^ (x5h >>> 18 | x5l << 14) ^ (x5l >>> 9 | x5h << 23)) + (x7h ^ (x5h & (x6h ^ x7h))) + KH[j + 15] + w15h + ((lo / 4294967296) | 0)) | 0;
            lo = x4l + t1l; x4l = lo >>> 0; x4h = (x4h + t1h + ((lo / 4294967296) | 0)) | 0;
            lo = t1l + (((x1l >>> 28 | x1h << 4) ^ (x1h >>> 2 | x1l << 30) ^ (x1h >>> 7 | x1l << 25)) >>> 0) + (((x1l & x2l) | (x3l & (x1l | x2l))) >>> 0);
            x0l = lo >>> 0;
            x0h = (t1h + ((x1h >>> 28 | x1l << 4) ^ (x1l >>> 2 | x1h << 30) ^ (x1l >>> 7 | x1h << 25)) + ((x1h & x2h) | (x3h & (x1h | x2h))) + ((lo / 4294967296) | 0)) | 0;
            if (j === 64) break;
            lo = w0l + (((w1l >>> 1 | w1h << 31) ^ (w1l >>> 8 | w1h << 24) ^ (w1l >>> 7 | w1h << 25)) >>> 0) + w9l + (((w14l >>> 19 | w14h << 13) ^ (w14l << 3 | w14h >>> 29) ^ (w14l >>> 6 | w14h << 26)) >>> 0);
            w0l = lo >>> 0;
            w0h = (w0h + ((w1h >>> 1 | w1l << 31) ^ (w1h >>> 8 | w1l << 24) ^ (w1h >>> 7)) + w9h + ((w14h >>> 19 | w14l << 13) ^ (w14h << 3 | w14l >>> 29) ^ (w14h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w1l + (((w2l >>> 1 | w2h << 31) ^ (w2l >>> 8 | w2h << 24) ^ (w2l >>> 7 | w2h << 25)) >>> 0) + w10l + (((w15l >>> 19 | w15h << 13) ^ (w15l << 3 | w15h >>> 29) ^ (w15l >>> 6 | w15h << 26)) >>> 0);
            w1l = lo >>> 0;
            w1h = (w1h + ((w2h >>> 1 | w2l << 31) ^ (w2h >>> 8 | w2l << 24) ^ (w2h >>> 7)) + w10h + ((w15h >>> 19 | w15l << 13) ^ (w15h << 3 | w15l >>> 29) ^ (w15h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w2l + (((w3l >>> 1 | w3h << 31) ^ (w3l >>> 8 | w3h << 24) ^ (w3l >>> 7 | w3h << 25)) >>> 0) + w11l + (((w0l >>> 19 | w0h << 13) ^ (w0l << 3 | w0h >>> 29) ^ (w0l >>> 6 | w0h << 26)) >>> 0);
            w2l = lo >>> 0;
            w2h = (w2h + ((w3h >>> 1 | w3l << 31) ^ (w3h >>> 8 | w3l << 24) ^ (w3h >>> 7)) + w11h + ((w0h >>> 19 | w0l << 13) ^ (w0h << 3 | w0l >>> 29) ^ (w0h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w3l + (((w4l >>> 1 | w4h << 31) ^ (w4l >>> 8 | w4h << 24) ^ (w4l >>> 7 | w4h << 25)) >>> 0) + w12l + (((w1l >>> 19 | w1h << 13) ^ (w1l << 3 | w1h >>> 29) ^ (w1l >>> 6 | w1h << 26)) >>> 0);
            w3l = lo >>> 0;
            w3h = (w3h + ((w4h >>> 1 | w4l << 31) ^ (w4h >>> 8 | w4l << 24) ^ (w4h >>> 7)) + w12h + ((w1h >>> 19 | w1l << 13) ^ (w1h << 3 | w1l >>> 29) ^ (w1h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w4l + (((w5l >>> 1 | w5h << 31) ^ (w5l >>> 8 | w5h << 24) ^ (w5l >>> 7 | w5h << 25)) >>> 0) + w13l + (((w2l >>> 19 | w2h << 13) ^ (w2l << 3 | w2h >>> 29) ^ (w2l >>> 6 | w2h << 26)) >>> 0);
            w4l = lo >>> 0;
            w4h = (w4h + ((w5h >>> 1 | w5l << 31) ^ (w5h >>> 8 | w5l << 24) ^ (w5h >>> 7)) + w13h + ((w2h >>> 19 | w2l << 13) ^ (w2h << 3 | w2l >>> 29) ^ (w2h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w5l + (((w6l >>> 1 | w6h << 31) ^ (w6l >>> 8 | w6h << 24) ^ (w6l >>> 7 | w6h << 25)) >>> 0) + w14l + (((w3l >>> 19 | w3h << 13) ^ (w3l << 3 | w3h >>> 29) ^ (w3l >>> 6 | w3h << 26)) >>> 0);
            w5l = lo >>> 0;
            w5h = (w5h + ((w6h >>> 1 | w6l << 31) ^ (w6h >>> 8 | w6l << 24) ^ (w6h >>> 7)) + w14h + ((w3h >>> 19 | w3l << 13) ^ (w3h << 3 | w3l >>> 29) ^ (w3h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w6l + (((w7l >>> 1 | w7h << 31) ^ (w7l >>> 8 | w7h << 24) ^ (w7l >>> 7 | w7h << 25)) >>> 0) + w15l + (((w4l >>> 19 | w4h << 13) ^ (w4l << 3 | w4h >>> 29) ^ (w4l >>> 6 | w4h << 26)) >>> 0);
            w6l = lo >>> 0;
            w6h = (w6h + ((w7h >>> 1 | w7l << 31) ^ (w7h >>> 8 | w7l << 24) ^ (w7h >>> 7)) + w15h + ((w4h >>> 19 | w4l << 13) ^ (w4h << 3 | w4l >>> 29) ^ (w4h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w7l + (((w8l >>> 1 | w8h << 31) ^ (w8l >>> 8 | w8h << 24) ^ (w8l >>> 7 | w8h << 25)) >>> 0) + w0l + (((w5l >>> 19 | w5h << 13) ^ (w5l << 3 | w5h >>> 29) ^ (w5l >>> 6 | w5h << 26)) >>> 0);
            w7l = lo >>> 0;
            w7h = (w7h + ((w8h >>> 1 | w8l << 31) ^ (w8h >>> 8 | w8l << 24) ^ (w8h >>> 7)) + w0h + ((w5h >>> 19 | w5l << 13) ^ (w5h << 3 | w5l >>> 29) ^ (w5h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w8l + (((w9l >>> 1 | w9h << 31) ^ (w9l >>> 8 | w9h << 24) ^ (w9l >>> 7 | w9h << 25)) >>> 0) + w1l + (((w6l >>> 19 | w6h << 13) ^ (w6l << 3 | w6h >>> 29) ^ (w6l >>> 6 | w6h << 26)) >>> 0);
            w8l = lo >>> 0;
            w8h = (w8h + ((w9h >>> 1 | w9l << 31) ^ (w9h >>> 8 | w9l << 24) ^ (w9h >>> 7)) + w1h + ((w6h >>> 19 | w6l << 13) ^ (w6h << 3 | w6l >>> 29) ^ (w6h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w9l + (((w10l >>> 1 | w10h << 31) ^ (w10l >>> 8 | w10h << 24) ^ (w10l >>> 7 | w10h << 25)) >>> 0) + w2l + (((w7l >>> 19 | w7h << 13) ^ (w7l << 3 | w7h >>> 29) ^ (w7l >>> 6 | w7h << 26)) >>> 0);
            w9l = lo >>> 0;
            w9h = (w9h + ((w10h >>> 1 | w10l << 31) ^ (w10h >>> 8 | w10l << 24) ^ (w10h >>> 7)) + w2h + ((w7h >>> 19 | w7l << 13) ^ (w7h << 3 | w7l >>> 29) ^ (w7h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w10l + (((w11l >>> 1 | w11h << 31) ^ (w11l >>> 8 | w11h << 24) ^ (w11l >>> 7 | w11h << 25)) >>> 0) + w3l + (((w8l >>> 19 | w8h << 13) ^ (w8l << 3 | w8h >>> 29) ^ (w8l >>> 6 | w8h << 26)) >>> 0);
            w10l = lo >>> 0;
            w10h = (w10h + ((w11h >>> 1 | w11l << 31) ^ (w11h >>> 8 | w11l << 24) ^ (w11h >>> 7)) + w3h + ((w8h >>> 19 | w8l << 13) ^ (w8h << 3 | w8l >>> 29) ^ (w8h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w11l + (((w12l >>> 1 | w12h << 31) ^ (w12l >>> 8 | w12h << 24) ^ (w12l >>> 7 | w12h << 25)) >>> 0) + w4l + (((w9l >>> 19 | w9h << 13) ^ (w9l << 3 | w9h >>> 29) ^ (w9l >>> 6 | w9h << 26)) >>> 0);
            w11l = lo >>> 0;
            w11h = (w11h + ((w12h >>> 1 | w12l << 31) ^ (w12h >>> 8 | w12l << 24) ^ (w12h >>> 7)) + w4h + ((w9h >>> 19 | w9l << 13) ^ (w9h << 3 | w9l >>> 29) ^ (w9h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w12l + (((w13l >>> 1 | w13h << 31) ^ (w13l >>> 8 | w13h << 24) ^ (w13l >>> 7 | w13h << 25)) >>> 0) + w5l + (((w10l >>> 19 | w10h << 13) ^ (w10l << 3 | w10h >>> 29) ^ (w10l >>> 6 | w10h << 26)) >>> 0);
            w12l = lo >>> 0;
            w12h = (w12h + ((w13h >>> 1 | w13l << 31) ^ (w13h >>> 8 | w13l << 24) ^ (w13h >>> 7)) + w5h + ((w10h >>> 19 | w10l << 13) ^ (w10h << 3 | w10l >>> 29) ^ (w10h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w13l + (((w14l >>> 1 | w14h << 31) ^ (w14l >>> 8 | w14h << 24) ^ (w14l >>> 7 | w14h << 25)) >>> 0) + w6l + (((w11l >>> 19 | w11h << 13) ^ (w11l << 3 | w11h >>> 29) ^ (w11l >>> 6 | w11h << 26)) >>> 0);
            w13l = lo >>> 0;
            w13h = (w13h + ((w14h >>> 1 | w14l << 31) ^ (w14h >>> 8 | w14l << 24) ^ (w14h >>> 7)) + w6h + ((w11h >>> 19 | w11l << 13) ^ (w11h << 3 | w11l >>> 29) ^ (w11h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w14l + (((w15l >>> 1 | w15h << 31) ^ (w15l >>> 8 | w15h << 24) ^ (w15l >>> 7 | w15h << 25)) >>> 0) + w7l + (((w12l >>> 19 | w12h << 13) ^ (w12l << 3 | w12h >>> 29) ^ (w12l >>> 6 | w12h << 26)) >>> 0);
            w14l = lo >>> 0;
            w14h = (w14h + ((w15h >>> 1 | w15l << 31) ^ (w15h >>> 8 | w15l << 24) ^ (w15h >>> 7)) + w7h + ((w12h >>> 19 | w12l << 13) ^ (w12h << 3 | w12l >>> 29) ^ (w12h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
            lo = w15l + (((w0l >>> 1 | w0h << 31) ^ (w0l >>> 8 | w0h << 24) ^ (w0l >>> 7 | w0h << 25)) >>> 0) + w8l + (((w13l >>> 19 | w13h << 13) ^ (w13l << 3 | w13h >>> 29) ^ (w13l >>> 6 | w13h << 26)) >>> 0);
            w15l = lo >>> 0;
            w15h = (w15h + ((w0h >>> 1 | w0l << 31) ^ (w0h >>> 8 | w0l << 24) ^ (w0h >>> 7)) + w8h + ((w13h >>> 19 | w13l << 13) ^ (w13h << 3 | w13l >>> 29) ^ (w13h >>> 6)) + ((lo / 4294967296) | 0)) | 0;
        }
        lo = (h[1] >>> 0) + x0l; h[1] = lo | 0; h[0] = (h[0] + x0h + (lo >= 4294967296 ? 1 : 0)) | 0;
        lo = (h[3] >>> 0) + x1l; h[3] = lo | 0; h[2] = (h[2] + x1h + (lo >= 4294967296 ? 1 : 0)) | 0;
        lo = (h[5] >>> 0) + x2l; h[5] = lo | 0; h[4] = (h[4] + x2h + (lo >= 4294967296 ? 1 : 0)) | 0;
        lo = (h[7] >>> 0) + x3l; h[7] = lo | 0; h[6] = (h[6] + x3h + (lo >= 4294967296 ? 1 : 0)) | 0;
        lo = (h[9] >>> 0) + x4l; h[9] = lo | 0; h[8] = (h[8] + x4h + (lo >= 4294967296 ? 1 : 0)) | 0;
        lo = (h[11] >>> 0) + x5l; h[11] = lo | 0; h[10] = (h[10] + x5h + (lo >= 4294967296 ? 1 : 0)) | 0;
        lo = (h[13] >>> 0) + x6l; h[13] = lo | 0; h[12] = (h[12] + x6h + (lo >= 4294967296 ? 1 : 0)) | 0;
        lo = (h[15] >>> 0) + x7l; h[15] = lo | 0; h[14] = (h[14] + x7h + (lo >= 4294967296 ? 1 : 0)) | 0;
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

// Thirteen signed limbs in doubles. Limb i starts at bit ceil(255 * i / 13),
// so the limbs are 20 and 19 bits wide and 255 bits fill them exactly: the
// wrap constant is 19. Two limbs whose starts add up to one bit more than
// the start of the limb their product lands in give a product that counts
// twice, so a term is taken with 1, 2, 19 or 38, and a column of thirteen
// terms stays below 2^53 while each limb of both factors is within eight
// times half its width. Carried limbs are within about half their width, so
// sums and differences of up to four products feed the next product without
// a carry in between. Thirteen limbs make 169 terms where fifteen limbs of
// 17 bits make 225.
//
// Every product ends by handing each limb's excess to the next. The excess
// is the limb divided by its radix and rounded to nearest, which adding and
// subtracting 1.5 * 2^52 does exactly for magnitudes below 2^51 without a
// call to Math.floor. A multiplication hands on in one chain, from limb 0
// round to limb 0 again and one step more: half the operations of carrying
// every limb at once and then again. fsq and fsqn run two chains side by
// side, from limb 0 and from limb 7, with one step more where each ends. That
// is a few operations more than one chain, but half as many of them wait on
// the one before, and that wait is what a run of squarings straight after one
// another is held up by. (The point steps written out further on carry every
// product in one chain.) After either, every limb is within half its width
// except the ones that take a last carry, limb 1 and after two chains limb 8,
// which stay within 0.8 of it.
const R20 = 1048576, INV20 = 1 / 1048576, R19 = 524288, INV19 = 1 / 524288, MAGIC = 6755399441055744;
const LIMB_WIDTH = Uint8Array.of(20, 20, 19, 20, 20, 19, 20, 19, 20, 20, 19, 20, 19);
const LIMB_RADIX = Float64Array.from(LIMB_WIDTH, width => 2 ** width), LIMB_INV = Float64Array.from(LIMB_WIDTH, width => 2 ** -width);
const fe = () => new Float64Array(13);

function fmul(o, a, b) {
    const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7], a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11], a12 = a[12];
    const b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3], b4 = b[4], b5 = b[5], b6 = b[6], b7 = b[7], b8 = b[8], b9 = b[9], b10 = b[10], b11 = b[11], b12 = b[12];
    const d1 = 2 * b1, d2 = 2 * b2, d3 = 2 * b3, d4 = 2 * b4, d5 = 2 * b5, d6 = 2 * b6, d7 = 2 * b7, d9 = 2 * b9, d10 = 2 * b10, c3 = 19 * b3, c4 = 19 * b4, c6 = 19 * b6, c7 = 19 * b7, c8 = 19 * b8, c9 = 19 * b9, c10 = 19 * b10, c11 = 19 * b11, c12 = 19 * b12, e1 = 38 * b1, e2 = 38 * b2, e3 = 38 * b3, e4 = 38 * b4, e5 = 38 * b5, e6 = 38 * b6, e7 = 38 * b7, e8 = 38 * b8, e9 = 38 * b9, e10 = 38 * b10, e11 = 38 * b11, e12 = 38 * b12;
    let t0 = a0*b0 + a1*e12 + a2*e11 + a3*e10 + a4*e9 + a5*e8 + a6*e7 + a7*e6 + a8*e5 + a9*e4 + a10*e3 + a11*e2 + a12*e1;
    let t1 = a0*b1 + a1*b0 + a2*e12 + a3*c11 + a4*e10 + a5*e9 + a6*c8 + a7*e7 + a8*c6 + a9*e5 + a10*e4 + a11*c3 + a12*e2;
    let t2 = a0*b2 + a1*b1 + a2*b0 + a3*c12 + a4*c11 + a5*e10 + a6*c9 + a7*c8 + a8*c7 + a9*c6 + a10*e5 + a11*c4 + a12*c3;
    let t3 = a0*b3 + a1*d2 + a2*d1 + a3*b0 + a4*e12 + a5*e11 + a6*e10 + a7*e9 + a8*c8 + a9*e7 + a10*e6 + a11*e5 + a12*e4;
    let t4 = a0*b4 + a1*b3 + a2*d2 + a3*b1 + a4*b0 + a5*e12 + a6*c11 + a7*e10 + a8*c9 + a9*c8 + a10*e7 + a11*c6 + a12*e5;
    let t5 = a0*b5 + a1*b4 + a2*b3 + a3*b2 + a4*b1 + a5*b0 + a6*c12 + a7*c11 + a8*c10 + a9*c9 + a10*c8 + a11*c7 + a12*c6;
    let t6 = a0*b6 + a1*d5 + a2*d4 + a3*b3 + a4*d2 + a5*d1 + a6*b0 + a7*e12 + a8*c11 + a9*e10 + a10*e9 + a11*c8 + a12*e7;
    let t7 = a0*b7 + a1*b6 + a2*d5 + a3*b4 + a4*b3 + a5*d2 + a6*b1 + a7*b0 + a8*c12 + a9*c11 + a10*e10 + a11*c9 + a12*c8;
    let t8 = a0*b8 + a1*d7 + a2*d6 + a3*d5 + a4*d4 + a5*d3 + a6*d2 + a7*d1 + a8*b0 + a9*e12 + a10*e11 + a11*e10 + a12*e9;
    let t9 = a0*b9 + a1*b8 + a2*d7 + a3*b6 + a4*d5 + a5*d4 + a6*b3 + a7*d2 + a8*b1 + a9*b0 + a10*e12 + a11*c11 + a12*e10;
    let t10 = a0*b10 + a1*b9 + a2*b8 + a3*b7 + a4*b6 + a5*d5 + a6*b4 + a7*b3 + a8*b2 + a9*b1 + a10*b0 + a11*c12 + a12*c11;
    let t11 = a0*b11 + a1*d10 + a2*d9 + a3*b8 + a4*d7 + a5*d6 + a6*d5 + a7*d4 + a8*b3 + a9*d2 + a10*d1 + a11*b0 + a12*e12;
    let t12 = a0*b12 + a1*b11 + a2*d10 + a3*b9 + a4*b8 + a5*d7 + a6*b6 + a7*d5 + a8*b4 + a9*b3 + a10*d2 + a11*b1 + a12*b0;
    let k;
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    o[0] = t0 - k * R20; o[1] = t1 + k; o[2] = t2; o[3] = t3; o[4] = t4; o[5] = t5; o[6] = t6; o[7] = t7; o[8] = t8; o[9] = t9; o[10] = t10; o[11] = t11; o[12] = t12;
}
function fsq(o, a) {
    const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7], a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11], a12 = a[12];
    let t0 = a0*a0 + 76 * (a1*a12 + a2*a11 + a3*a10 + a4*a9 + a5*a8 + a6*a7);
    let t1 = 2 * a0*a1 + 38 * (a3*a11 + a6*a8 + a7*a7) + 76 * (a2*a12 + a4*a10 + a5*a9);
    let t2 = a1*a1 + 2 * a0*a2 + 38 * (a3*a12 + a4*a11 + a6*a9 + a7*a8) + 76 * a5*a10;
    let t3 = 2 * a0*a3 + 4 * a1*a2 + 19 * a8*a8 + 76 * (a4*a12 + a5*a11 + a6*a10 + a7*a9);
    let t4 = 2 * (a0*a4 + a1*a3 + a2*a2) + 38 * (a6*a11 + a8*a9) + 76 * (a5*a12 + a7*a10);
    let t5 = 2 * (a0*a5 + a1*a4 + a2*a3) + 19 * a9*a9 + 38 * (a6*a12 + a7*a11 + a8*a10);
    let t6 = a3*a3 + 2 * a0*a6 + 4 * (a1*a5 + a2*a4) + 38 * a8*a11 + 76 * (a7*a12 + a9*a10);
    let t7 = 2 * (a0*a7 + a1*a6 + a3*a4) + 4 * a2*a5 + 38 * (a8*a12 + a9*a11 + a10*a10);
    let t8 = 2 * (a0*a8 + a4*a4) + 4 * (a1*a7 + a2*a6 + a3*a5) + 76 * (a9*a12 + a10*a11);
    let t9 = 2 * (a0*a9 + a1*a8 + a3*a6) + 4 * (a2*a7 + a4*a5) + 19 * a11*a11 + 76 * a10*a12;
    let t10 = 2 * (a0*a10 + a1*a9 + a2*a8 + a3*a7 + a4*a6 + a5*a5) + 38 * a11*a12;
    let t11 = 2 * (a0*a11 + a3*a8) + 4 * (a1*a10 + a2*a9 + a4*a7 + a5*a6) + 38 * a12*a12;
    let t12 = a6*a6 + 2 * (a0*a12 + a1*a11 + a3*a9 + a4*a8) + 4 * (a2*a10 + a5*a7);
    let k, j;
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; j = (t7 * INV19 + MAGIC) - MAGIC; t7 -= j * R19; t8 += j; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; j = (t8 * INV20 + MAGIC) - MAGIC; t8 -= j * R20; t9 += j; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; j = (t9 * INV20 + MAGIC) - MAGIC; t9 -= j * R20; t10 += j; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; j = (t10 * INV19 + MAGIC) - MAGIC; t10 -= j * R19; t11 += j; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; j = (t11 * INV20 + MAGIC) - MAGIC; t11 -= j * R20; t12 += j; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; j = (t12 * INV19 + MAGIC) - MAGIC; t12 -= j * R19; t0 += 19 * j; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    o[0] = t0 - k * R20; o[1] = t1 + k; o[2] = t2; o[3] = t3; o[4] = t4; o[5] = t5; o[6] = t6; o[7] = t7; o[8] = t8; o[9] = t9; o[10] = t10; o[11] = t11; o[12] = t12;
}
/** o = a^(2^count): squaring after squaring with the limbs kept in variables. */
function fsqn(o, a, count) {
    let a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7], a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11], a12 = a[12];
    let t0, t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11, t12, k, j;
    for (; count > 0; count--) {
        t0 = a0*a0 + 76 * (a1*a12 + a2*a11 + a3*a10 + a4*a9 + a5*a8 + a6*a7);
        t1 = 2 * a0*a1 + 38 * (a3*a11 + a6*a8 + a7*a7) + 76 * (a2*a12 + a4*a10 + a5*a9);
        t2 = a1*a1 + 2 * a0*a2 + 38 * (a3*a12 + a4*a11 + a6*a9 + a7*a8) + 76 * a5*a10;
        t3 = 2 * a0*a3 + 4 * a1*a2 + 19 * a8*a8 + 76 * (a4*a12 + a5*a11 + a6*a10 + a7*a9);
        t4 = 2 * (a0*a4 + a1*a3 + a2*a2) + 38 * (a6*a11 + a8*a9) + 76 * (a5*a12 + a7*a10);
        t5 = 2 * (a0*a5 + a1*a4 + a2*a3) + 19 * a9*a9 + 38 * (a6*a12 + a7*a11 + a8*a10);
        t6 = a3*a3 + 2 * a0*a6 + 4 * (a1*a5 + a2*a4) + 38 * a8*a11 + 76 * (a7*a12 + a9*a10);
        t7 = 2 * (a0*a7 + a1*a6 + a3*a4) + 4 * a2*a5 + 38 * (a8*a12 + a9*a11 + a10*a10);
        t8 = 2 * (a0*a8 + a4*a4) + 4 * (a1*a7 + a2*a6 + a3*a5) + 76 * (a9*a12 + a10*a11);
        t9 = 2 * (a0*a9 + a1*a8 + a3*a6) + 4 * (a2*a7 + a4*a5) + 19 * a11*a11 + 76 * a10*a12;
        t10 = 2 * (a0*a10 + a1*a9 + a2*a8 + a3*a7 + a4*a6 + a5*a5) + 38 * a11*a12;
        t11 = 2 * (a0*a11 + a3*a8) + 4 * (a1*a10 + a2*a9 + a4*a7 + a5*a6) + 38 * a12*a12;
        t12 = a6*a6 + 2 * (a0*a12 + a1*a11 + a3*a9 + a4*a8) + 4 * (a2*a10 + a5*a7);
        k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; j = (t7 * INV19 + MAGIC) - MAGIC; t7 -= j * R19; t8 += j; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; j = (t8 * INV20 + MAGIC) - MAGIC; t8 -= j * R20; t9 += j; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; j = (t9 * INV20 + MAGIC) - MAGIC; t9 -= j * R20; t10 += j; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; j = (t10 * INV19 + MAGIC) - MAGIC; t10 -= j * R19; t11 += j; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; j = (t11 * INV20 + MAGIC) - MAGIC; t11 -= j * R20; t12 += j; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; j = (t12 * INV19 + MAGIC) - MAGIC; t12 -= j * R19; t0 += 19 * j; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k;
        k = (t0 * INV20 + MAGIC) - MAGIC;
        a0 = t0 - k * R20; a1 = t1 + k; a2 = t2; a3 = t3; a4 = t4; a5 = t5; a6 = t6; a7 = t7; a8 = t8; a9 = t9; a10 = t10; a11 = t11; a12 = t12;
    }
    o[0] = a0; o[1] = a1; o[2] = a2; o[3] = a3; o[4] = a4; o[5] = a5; o[6] = a6; o[7] = a7; o[8] = a8; o[9] = a9; o[10] = a10; o[11] = a11; o[12] = a12;
}
function fadd(o, a, b) {
    o[0] = a[0] + b[0]; o[1] = a[1] + b[1]; o[2] = a[2] + b[2]; o[3] = a[3] + b[3]; o[4] = a[4] + b[4]; o[5] = a[5] + b[5]; o[6] = a[6] + b[6]; o[7] = a[7] + b[7]; o[8] = a[8] + b[8]; o[9] = a[9] + b[9]; o[10] = a[10] + b[10]; o[11] = a[11] + b[11]; o[12] = a[12] + b[12];
}
function fsub(o, a, b) {
    o[0] = a[0] - b[0]; o[1] = a[1] - b[1]; o[2] = a[2] - b[2]; o[3] = a[3] - b[3]; o[4] = a[4] - b[4]; o[5] = a[5] - b[5]; o[6] = a[6] - b[6]; o[7] = a[7] - b[7]; o[8] = a[8] - b[8]; o[9] = a[9] - b[9]; o[10] = a[10] - b[10]; o[11] = a[11] - b[11]; o[12] = a[12] - b[12];
}
function fcopy(o, a) {
    o[0] = a[0]; o[1] = a[1]; o[2] = a[2]; o[3] = a[3]; o[4] = a[4]; o[5] = a[5]; o[6] = a[6]; o[7] = a[7]; o[8] = a[8]; o[9] = a[9]; o[10] = a[10]; o[11] = a[11]; o[12] = a[12];
}
function fnegate(o) {
    o[0] = -o[0]; o[1] = -o[1]; o[2] = -o[2]; o[3] = -o[3]; o[4] = -o[4]; o[5] = -o[5]; o[6] = -o[6]; o[7] = -o[7]; o[8] = -o[8]; o[9] = -o[9]; o[10] = -o[10]; o[11] = -o[11]; o[12] = -o[12];
}
function fone(o) { o.fill(0); o[0] = 1; }

function funpack(o, bytes, at) {
    o[0] = (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)) & 0xfffff;
    o[1] = ((bytes[at + 2] | (bytes[at + 3] << 8) | (bytes[at + 4] << 16)) >>> 4) & 0xfffff;
    o[2] = (bytes[at + 5] | (bytes[at + 6] << 8) | (bytes[at + 7] << 16)) & 0x7ffff;
    o[3] = ((bytes[at + 7] | (bytes[at + 8] << 8) | (bytes[at + 9] << 16)) >>> 3) & 0xfffff;
    o[4] = ((bytes[at + 9] | (bytes[at + 10] << 8) | (bytes[at + 11] << 16) | (bytes[at + 12] << 24)) >>> 7) & 0xfffff;
    o[5] = ((bytes[at + 12] | (bytes[at + 13] << 8) | (bytes[at + 14] << 16)) >>> 3) & 0x7ffff;
    o[6] = ((bytes[at + 14] | (bytes[at + 15] << 8) | (bytes[at + 16] << 16) | (bytes[at + 17] << 24)) >>> 6) & 0xfffff;
    o[7] = ((bytes[at + 17] | (bytes[at + 18] << 8) | (bytes[at + 19] << 16)) >>> 2) & 0x7ffff;
    o[8] = ((bytes[at + 19] | (bytes[at + 20] << 8) | (bytes[at + 21] << 16) | (bytes[at + 22] << 24)) >>> 5) & 0xfffff;
    o[9] = ((bytes[at + 22] | (bytes[at + 23] << 8) | (bytes[at + 24] << 16)) >>> 1) & 0xfffff;
    o[10] = ((bytes[at + 24] | (bytes[at + 25] << 8) | (bytes[at + 26] << 16)) >>> 5) & 0x7ffff;
    o[11] = (bytes[at + 27] | (bytes[at + 28] << 8) | (bytes[at + 29] << 16)) & 0xfffff;
    o[12] = ((bytes[at + 29] | (bytes[at + 30] << 8) | (bytes[at + 31] << 16)) >>> 4) & 0x7ffff;
}
const packed = fe();
/** Write the one canonical encoding: fully carried, and reduced below the prime. */
function fpack(out, at, a) {
    const t = packed;
    fcopy(t, a);
    for (let pass = 0; pass < 3; pass++) {
        let c = 0;
        for (let i = 0; i < 13; i++) { const v = t[i] + c; c = Math.floor(v * LIMB_INV[i]); t[i] = v - c * LIMB_RADIX[i]; }
        t[0] += 19 * c;
    }
    // Adding 19 overflows 2^255 exactly when the value is at least the prime.
    let c = 19;
    for (let i = 0; i < 13; i++) c = Math.floor((t[i] + c) * LIMB_INV[i]);
    c *= 19;
    for (let i = 0; i < 13; i++) { const v = t[i] + c; c = Math.floor(v * LIMB_INV[i]); t[i] = v - c * LIMB_RADIX[i]; }
    let acc = 0, bits = 0;
    for (let i = 0; i < 13; i++) {
        acc += t[i] * (1 << bits);
        bits += LIMB_WIDTH[i];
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
    if (fodd(x) !== bytes[at + 31] >>> 7) fnegate(x);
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
            // The multiplier is below 256, so f times it is taken in two products that each
            // stay inside 32 bits: no call to Math.imul, which an interpreter makes as a call.
            const limit = eta + 1 > left ? left : eta + 1;
            const w = ((g & 255) * NEGATED_INVERSE[(f >>> 1) & 127]) & (0xffffffff >>> (32 - limit)) & 255;
            g = (g + (((f >> 8) * w) << 8) + (f & 255) * w) | 0; q += u * w; r += v * w;
        }
        if (invert) {
            // The same matrix on (d, e), with the multiple of the prime added
            // that makes each sum divisible by 2^26: the prime is -19 there.
            let x = u * jD[0] + v * jE[0], y = q * jD[0] + r * jE[0];
            // Times the inverse of 19 modulo 2^26, from pieces of 14 and 12 bits.
            const mx = ((x & 0x3fff) * INVERSE_OF_19 + ((((x >>> 14) & 0xfff) * INVERSE_OF_19) << 14)) & 0x3ffffff;
            const my = ((y & 0x3fff) * INVERSE_OF_19 + ((((y >>> 14) & 0xfff) * INVERSE_OF_19) << 14)) & 0x3ffffff;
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
/** The inverse the walk left in jD, as field limbs. */
function walkedInverse(o) {
    let acc = 0, bits = 0, k = 0;
    for (let i = 0; i < 10; i++) {
        acc += jD[i] * (1 << bits);
        bits += 26;
        while (k < 13 && bits >= LIMB_WIDTH[k]) {
            const high = Math.floor(acc * LIMB_INV[k]);
            bits -= LIMB_WIDTH[k];
            o[k] = acc - high * LIMB_RADIX[k];
            acc = high;
            k++;
        }
    }
    o[0] += 19 * acc;
}
/** o = 1 / z for a public z, and zero for zero, as the chain of squarings gives. */
function finvPublic(o, z) {
    fpack(walked, 0, z);
    let any = 0;
    for (let i = 0; i < 32; i++) any |= walked[i];
    if (any === 0 || walk(walked, true) < 0) { finv(o, z); return; }
    walkedInverse(o);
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
function pdoubleCalled(r, p, skipT) {
    fsq(tA, p.X); fsq(tB, p.Y); fsq(tC, p.Z); fadd(tC, tC, tC);
    fadd(tH, tA, tB);
    fadd(tE, p.X, p.Y); fsq(tE, tE); fsub(tE, tH, tE);
    fsub(tG, tA, tB);
    fadd(tF, tC, tG);
    fmul(r.X, tE, tF); fmul(r.Y, tG, tH); fmul(r.Z, tF, tG);
    if (!skipT) fmul(r.T, tE, tH);
}
/** r = p + q, or p - q, for q held as (y + x, y - x, 2dxy) over z. A missing z is one. */
function paddCalled(r, p, plus, minus, t2d, z, subtract) {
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
// The same two steps with every field step written into them, the limbs in
// variables from the first read to the last write. An engine that compiles
// ahead of time to bytecode and interprets it, as Hermes does, runs each call
// and each array access as written, and those are a third of a step when the
// field functions are called. An engine that compiles while it runs does
// better with the small functions, so the choice is made once, by engine. The
// names are few on purpose: past 256 of them Hermes falls back to longer
// forms of its instructions, and the step is slower than the one it replaces.
function pdoubleWritten(r, p, skipT) {
    const X = p.X, Y = p.Y, Z = p.Z, rX = r.X, rY = r.Y, rZ = r.Z, rT = r.T;
    const R20 = 1048576, INV20 = 1 / 1048576, R19 = 524288, INV19 = 1 / 524288, MAGIC = 6755399441055744;
    let t0, t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11, t12, k, d1, d2, d3, d4, d5, d6, d7, d9, d10, c3, c4, c6, c7, c8, c9, c10, c11, c12, e1, e2, e3, e4, e5, e6, e7, e8, e9, e10, e11, e12;
    let sa0, sa1, sa2, sa3, sa4, sa5, sa6, sa7, sa8, sa9, sa10, sa11, sa12, sb0, sb1, sb2, sb3, sb4, sb5, sb6, sb7, sb8, sb9, sb10, sb11, sb12, sc0, sc1, sc2, sc3, sc4, sc5, sc6, sc7, sc8, sc9, sc10, sc11, sc12, ve0, ve1, ve2, ve3, ve4, ve5, ve6, ve7, ve8, ve9, ve10, ve11, ve12, vf0, vf1, vf2, vf3, vf4, vf5, vf6, vf7, vf8, vf9, vf10, vf11, vf12, vg0, vg1, vg2, vg3, vg4, vg5, vg6, vg7, vg8, vg9, vg10, vg11, vg12, vh0, vh1, vh2, vh3, vh4, vh5, vh6, vh7, vh8, vh9, vh10, vh11, vh12;
    vg0 = +X[0], vh0 = +Y[0], vf0 = +Z[0], vg1 = +X[1], vh1 = +Y[1], vf1 = +Z[1], vg2 = +X[2], vh2 = +Y[2], vf2 = +Z[2], vg3 = +X[3], vh3 = +Y[3], vf3 = +Z[3], vg4 = +X[4], vh4 = +Y[4], vf4 = +Z[4], vg5 = +X[5], vh5 = +Y[5], vf5 = +Z[5], vg6 = +X[6], vh6 = +Y[6], vf6 = +Z[6], vg7 = +X[7], vh7 = +Y[7], vf7 = +Z[7], vg8 = +X[8], vh8 = +Y[8], vf8 = +Z[8], vg9 = +X[9], vh9 = +Y[9], vf9 = +Z[9], vg10 = +X[10], vh10 = +Y[10], vf10 = +Z[10], vg11 = +X[11], vh11 = +Y[11], vf11 = +Z[11], vg12 = +X[12], vh12 = +Y[12], vf12 = +Z[12];
    ve0 = vg0 + vh0, ve1 = vg1 + vh1, ve2 = vg2 + vh2, ve3 = vg3 + vh3, ve4 = vg4 + vh4, ve5 = vg5 + vh5, ve6 = vg6 + vh6, ve7 = vg7 + vh7, ve8 = vg8 + vh8, ve9 = vg9 + vh9, ve10 = vg10 + vh10, ve11 = vg11 + vh11, ve12 = vg12 + vh12;
    t0 = vg0*vg0 + 76 * (vg1*vg12 + vg2*vg11 + vg3*vg10 + vg4*vg9 + vg5*vg8 + vg6*vg7);
    t1 = 2 * vg0*vg1 + 38 * (vg3*vg11 + vg6*vg8 + vg7*vg7) + 76 * (vg2*vg12 + vg4*vg10 + vg5*vg9);
    t2 = vg1*vg1 + 2 * vg0*vg2 + 38 * (vg3*vg12 + vg4*vg11 + vg6*vg9 + vg7*vg8) + 76 * vg5*vg10;
    t3 = 2 * vg0*vg3 + 4 * vg1*vg2 + 19 * vg8*vg8 + 76 * (vg4*vg12 + vg5*vg11 + vg6*vg10 + vg7*vg9);
    t4 = 2 * (vg0*vg4 + vg1*vg3 + vg2*vg2) + 38 * (vg6*vg11 + vg8*vg9) + 76 * (vg5*vg12 + vg7*vg10);
    t5 = 2 * (vg0*vg5 + vg1*vg4 + vg2*vg3) + 19 * vg9*vg9 + 38 * (vg6*vg12 + vg7*vg11 + vg8*vg10);
    t6 = vg3*vg3 + 2 * vg0*vg6 + 4 * (vg1*vg5 + vg2*vg4) + 38 * vg8*vg11 + 76 * (vg7*vg12 + vg9*vg10);
    t7 = 2 * (vg0*vg7 + vg1*vg6 + vg3*vg4) + 4 * vg2*vg5 + 38 * (vg8*vg12 + vg9*vg11 + vg10*vg10);
    t8 = 2 * (vg0*vg8 + vg4*vg4) + 4 * (vg1*vg7 + vg2*vg6 + vg3*vg5) + 76 * (vg9*vg12 + vg10*vg11);
    t9 = 2 * (vg0*vg9 + vg1*vg8 + vg3*vg6) + 4 * (vg2*vg7 + vg4*vg5) + 19 * vg11*vg11 + 76 * vg10*vg12;
    t10 = 2 * (vg0*vg10 + vg1*vg9 + vg2*vg8 + vg3*vg7 + vg4*vg6 + vg5*vg5) + 38 * vg11*vg12;
    t11 = 2 * (vg0*vg11 + vg3*vg8) + 4 * (vg1*vg10 + vg2*vg9 + vg4*vg7 + vg5*vg6) + 38 * vg12*vg12;
    t12 = vg6*vg6 + 2 * (vg0*vg12 + vg1*vg11 + vg3*vg9 + vg4*vg8) + 4 * (vg2*vg10 + vg5*vg7);
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    sa0 = t0 - k * R20; sa1 = t1 + k; sa2 = t2; sa3 = t3; sa4 = t4; sa5 = t5; sa6 = t6; sa7 = t7; sa8 = t8; sa9 = t9; sa10 = t10; sa11 = t11; sa12 = t12;
    t0 = vh0*vh0 + 76 * (vh1*vh12 + vh2*vh11 + vh3*vh10 + vh4*vh9 + vh5*vh8 + vh6*vh7);
    t1 = 2 * vh0*vh1 + 38 * (vh3*vh11 + vh6*vh8 + vh7*vh7) + 76 * (vh2*vh12 + vh4*vh10 + vh5*vh9);
    t2 = vh1*vh1 + 2 * vh0*vh2 + 38 * (vh3*vh12 + vh4*vh11 + vh6*vh9 + vh7*vh8) + 76 * vh5*vh10;
    t3 = 2 * vh0*vh3 + 4 * vh1*vh2 + 19 * vh8*vh8 + 76 * (vh4*vh12 + vh5*vh11 + vh6*vh10 + vh7*vh9);
    t4 = 2 * (vh0*vh4 + vh1*vh3 + vh2*vh2) + 38 * (vh6*vh11 + vh8*vh9) + 76 * (vh5*vh12 + vh7*vh10);
    t5 = 2 * (vh0*vh5 + vh1*vh4 + vh2*vh3) + 19 * vh9*vh9 + 38 * (vh6*vh12 + vh7*vh11 + vh8*vh10);
    t6 = vh3*vh3 + 2 * vh0*vh6 + 4 * (vh1*vh5 + vh2*vh4) + 38 * vh8*vh11 + 76 * (vh7*vh12 + vh9*vh10);
    t7 = 2 * (vh0*vh7 + vh1*vh6 + vh3*vh4) + 4 * vh2*vh5 + 38 * (vh8*vh12 + vh9*vh11 + vh10*vh10);
    t8 = 2 * (vh0*vh8 + vh4*vh4) + 4 * (vh1*vh7 + vh2*vh6 + vh3*vh5) + 76 * (vh9*vh12 + vh10*vh11);
    t9 = 2 * (vh0*vh9 + vh1*vh8 + vh3*vh6) + 4 * (vh2*vh7 + vh4*vh5) + 19 * vh11*vh11 + 76 * vh10*vh12;
    t10 = 2 * (vh0*vh10 + vh1*vh9 + vh2*vh8 + vh3*vh7 + vh4*vh6 + vh5*vh5) + 38 * vh11*vh12;
    t11 = 2 * (vh0*vh11 + vh3*vh8) + 4 * (vh1*vh10 + vh2*vh9 + vh4*vh7 + vh5*vh6) + 38 * vh12*vh12;
    t12 = vh6*vh6 + 2 * (vh0*vh12 + vh1*vh11 + vh3*vh9 + vh4*vh8) + 4 * (vh2*vh10 + vh5*vh7);
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    sb0 = t0 - k * R20; sb1 = t1 + k; sb2 = t2; sb3 = t3; sb4 = t4; sb5 = t5; sb6 = t6; sb7 = t7; sb8 = t8; sb9 = t9; sb10 = t10; sb11 = t11; sb12 = t12;
    t0 = vf0*vf0 + 76 * (vf1*vf12 + vf2*vf11 + vf3*vf10 + vf4*vf9 + vf5*vf8 + vf6*vf7);
    t1 = 2 * vf0*vf1 + 38 * (vf3*vf11 + vf6*vf8 + vf7*vf7) + 76 * (vf2*vf12 + vf4*vf10 + vf5*vf9);
    t2 = vf1*vf1 + 2 * vf0*vf2 + 38 * (vf3*vf12 + vf4*vf11 + vf6*vf9 + vf7*vf8) + 76 * vf5*vf10;
    t3 = 2 * vf0*vf3 + 4 * vf1*vf2 + 19 * vf8*vf8 + 76 * (vf4*vf12 + vf5*vf11 + vf6*vf10 + vf7*vf9);
    t4 = 2 * (vf0*vf4 + vf1*vf3 + vf2*vf2) + 38 * (vf6*vf11 + vf8*vf9) + 76 * (vf5*vf12 + vf7*vf10);
    t5 = 2 * (vf0*vf5 + vf1*vf4 + vf2*vf3) + 19 * vf9*vf9 + 38 * (vf6*vf12 + vf7*vf11 + vf8*vf10);
    t6 = vf3*vf3 + 2 * vf0*vf6 + 4 * (vf1*vf5 + vf2*vf4) + 38 * vf8*vf11 + 76 * (vf7*vf12 + vf9*vf10);
    t7 = 2 * (vf0*vf7 + vf1*vf6 + vf3*vf4) + 4 * vf2*vf5 + 38 * (vf8*vf12 + vf9*vf11 + vf10*vf10);
    t8 = 2 * (vf0*vf8 + vf4*vf4) + 4 * (vf1*vf7 + vf2*vf6 + vf3*vf5) + 76 * (vf9*vf12 + vf10*vf11);
    t9 = 2 * (vf0*vf9 + vf1*vf8 + vf3*vf6) + 4 * (vf2*vf7 + vf4*vf5) + 19 * vf11*vf11 + 76 * vf10*vf12;
    t10 = 2 * (vf0*vf10 + vf1*vf9 + vf2*vf8 + vf3*vf7 + vf4*vf6 + vf5*vf5) + 38 * vf11*vf12;
    t11 = 2 * (vf0*vf11 + vf3*vf8) + 4 * (vf1*vf10 + vf2*vf9 + vf4*vf7 + vf5*vf6) + 38 * vf12*vf12;
    t12 = vf6*vf6 + 2 * (vf0*vf12 + vf1*vf11 + vf3*vf9 + vf4*vf8) + 4 * (vf2*vf10 + vf5*vf7);
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    sc0 = t0 - k * R20; sc1 = t1 + k; sc2 = t2; sc3 = t3; sc4 = t4; sc5 = t5; sc6 = t6; sc7 = t7; sc8 = t8; sc9 = t9; sc10 = t10; sc11 = t11; sc12 = t12;
    t0 = ve0*ve0 + 76 * (ve1*ve12 + ve2*ve11 + ve3*ve10 + ve4*ve9 + ve5*ve8 + ve6*ve7);
    t1 = 2 * ve0*ve1 + 38 * (ve3*ve11 + ve6*ve8 + ve7*ve7) + 76 * (ve2*ve12 + ve4*ve10 + ve5*ve9);
    t2 = ve1*ve1 + 2 * ve0*ve2 + 38 * (ve3*ve12 + ve4*ve11 + ve6*ve9 + ve7*ve8) + 76 * ve5*ve10;
    t3 = 2 * ve0*ve3 + 4 * ve1*ve2 + 19 * ve8*ve8 + 76 * (ve4*ve12 + ve5*ve11 + ve6*ve10 + ve7*ve9);
    t4 = 2 * (ve0*ve4 + ve1*ve3 + ve2*ve2) + 38 * (ve6*ve11 + ve8*ve9) + 76 * (ve5*ve12 + ve7*ve10);
    t5 = 2 * (ve0*ve5 + ve1*ve4 + ve2*ve3) + 19 * ve9*ve9 + 38 * (ve6*ve12 + ve7*ve11 + ve8*ve10);
    t6 = ve3*ve3 + 2 * ve0*ve6 + 4 * (ve1*ve5 + ve2*ve4) + 38 * ve8*ve11 + 76 * (ve7*ve12 + ve9*ve10);
    t7 = 2 * (ve0*ve7 + ve1*ve6 + ve3*ve4) + 4 * ve2*ve5 + 38 * (ve8*ve12 + ve9*ve11 + ve10*ve10);
    t8 = 2 * (ve0*ve8 + ve4*ve4) + 4 * (ve1*ve7 + ve2*ve6 + ve3*ve5) + 76 * (ve9*ve12 + ve10*ve11);
    t9 = 2 * (ve0*ve9 + ve1*ve8 + ve3*ve6) + 4 * (ve2*ve7 + ve4*ve5) + 19 * ve11*ve11 + 76 * ve10*ve12;
    t10 = 2 * (ve0*ve10 + ve1*ve9 + ve2*ve8 + ve3*ve7 + ve4*ve6 + ve5*ve5) + 38 * ve11*ve12;
    t11 = 2 * (ve0*ve11 + ve3*ve8) + 4 * (ve1*ve10 + ve2*ve9 + ve4*ve7 + ve5*ve6) + 38 * ve12*ve12;
    t12 = ve6*ve6 + 2 * (ve0*ve12 + ve1*ve11 + ve3*ve9 + ve4*ve8) + 4 * (ve2*ve10 + ve5*ve7);
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    ve0 = t0 - k * R20; ve1 = t1 + k; ve2 = t2; ve3 = t3; ve4 = t4; ve5 = t5; ve6 = t6; ve7 = t7; ve8 = t8; ve9 = t9; ve10 = t10; ve11 = t11; ve12 = t12;
    vh0 = sa0 + sb0, vh1 = sa1 + sb1, vh2 = sa2 + sb2, vh3 = sa3 + sb3, vh4 = sa4 + sb4, vh5 = sa5 + sb5, vh6 = sa6 + sb6, vh7 = sa7 + sb7, vh8 = sa8 + sb8, vh9 = sa9 + sb9, vh10 = sa10 + sb10, vh11 = sa11 + sb11, vh12 = sa12 + sb12;
    ve0 = vh0 - ve0, ve1 = vh1 - ve1, ve2 = vh2 - ve2, ve3 = vh3 - ve3, ve4 = vh4 - ve4, ve5 = vh5 - ve5, ve6 = vh6 - ve6, ve7 = vh7 - ve7, ve8 = vh8 - ve8, ve9 = vh9 - ve9, ve10 = vh10 - ve10, ve11 = vh11 - ve11, ve12 = vh12 - ve12;
    vg0 = sa0 - sb0, vg1 = sa1 - sb1, vg2 = sa2 - sb2, vg3 = sa3 - sb3, vg4 = sa4 - sb4, vg5 = sa5 - sb5, vg6 = sa6 - sb6, vg7 = sa7 - sb7, vg8 = sa8 - sb8, vg9 = sa9 - sb9, vg10 = sa10 - sb10, vg11 = sa11 - sb11, vg12 = sa12 - sb12;
    vf0 = sc0 + sc0 + vg0, vf1 = sc1 + sc1 + vg1, vf2 = sc2 + sc2 + vg2, vf3 = sc3 + sc3 + vg3, vf4 = sc4 + sc4 + vg4, vf5 = sc5 + sc5 + vg5, vf6 = sc6 + sc6 + vg6, vf7 = sc7 + sc7 + vg7, vf8 = sc8 + sc8 + vg8, vf9 = sc9 + sc9 + vg9, vf10 = sc10 + sc10 + vg10, vf11 = sc11 + sc11 + vg11, vf12 = sc12 + sc12 + vg12;
    d1 = 2 * vf1, d2 = 2 * vf2, d3 = 2 * vf3, d4 = 2 * vf4, d5 = 2 * vf5, d6 = 2 * vf6, d7 = 2 * vf7, d9 = 2 * vf9, d10 = 2 * vf10, c3 = 19 * vf3, c4 = 19 * vf4, c6 = 19 * vf6, c7 = 19 * vf7, c8 = 19 * vf8, c9 = 19 * vf9, c10 = 19 * vf10, c11 = 19 * vf11, c12 = 19 * vf12, e1 = 38 * vf1, e2 = 38 * vf2, e3 = 38 * vf3, e4 = 38 * vf4, e5 = 38 * vf5, e6 = 38 * vf6, e7 = 38 * vf7, e8 = 38 * vf8, e9 = 38 * vf9, e10 = 38 * vf10, e11 = 38 * vf11, e12 = 38 * vf12;
    t0 = ve0*vf0 + ve1*e12 + ve2*e11 + ve3*e10 + ve4*e9 + ve5*e8 + ve6*e7 + ve7*e6 + ve8*e5 + ve9*e4 + ve10*e3 + ve11*e2 + ve12*e1;
    t1 = ve0*vf1 + ve1*vf0 + ve2*e12 + ve3*c11 + ve4*e10 + ve5*e9 + ve6*c8 + ve7*e7 + ve8*c6 + ve9*e5 + ve10*e4 + ve11*c3 + ve12*e2;
    t2 = ve0*vf2 + ve1*vf1 + ve2*vf0 + ve3*c12 + ve4*c11 + ve5*e10 + ve6*c9 + ve7*c8 + ve8*c7 + ve9*c6 + ve10*e5 + ve11*c4 + ve12*c3;
    t3 = ve0*vf3 + ve1*d2 + ve2*d1 + ve3*vf0 + ve4*e12 + ve5*e11 + ve6*e10 + ve7*e9 + ve8*c8 + ve9*e7 + ve10*e6 + ve11*e5 + ve12*e4;
    t4 = ve0*vf4 + ve1*vf3 + ve2*d2 + ve3*vf1 + ve4*vf0 + ve5*e12 + ve6*c11 + ve7*e10 + ve8*c9 + ve9*c8 + ve10*e7 + ve11*c6 + ve12*e5;
    t5 = ve0*vf5 + ve1*vf4 + ve2*vf3 + ve3*vf2 + ve4*vf1 + ve5*vf0 + ve6*c12 + ve7*c11 + ve8*c10 + ve9*c9 + ve10*c8 + ve11*c7 + ve12*c6;
    t6 = ve0*vf6 + ve1*d5 + ve2*d4 + ve3*vf3 + ve4*d2 + ve5*d1 + ve6*vf0 + ve7*e12 + ve8*c11 + ve9*e10 + ve10*e9 + ve11*c8 + ve12*e7;
    t7 = ve0*vf7 + ve1*vf6 + ve2*d5 + ve3*vf4 + ve4*vf3 + ve5*d2 + ve6*vf1 + ve7*vf0 + ve8*c12 + ve9*c11 + ve10*e10 + ve11*c9 + ve12*c8;
    t8 = ve0*vf8 + ve1*d7 + ve2*d6 + ve3*d5 + ve4*d4 + ve5*d3 + ve6*d2 + ve7*d1 + ve8*vf0 + ve9*e12 + ve10*e11 + ve11*e10 + ve12*e9;
    t9 = ve0*vf9 + ve1*vf8 + ve2*d7 + ve3*vf6 + ve4*d5 + ve5*d4 + ve6*vf3 + ve7*d2 + ve8*vf1 + ve9*vf0 + ve10*e12 + ve11*c11 + ve12*e10;
    t10 = ve0*vf10 + ve1*vf9 + ve2*vf8 + ve3*vf7 + ve4*vf6 + ve5*d5 + ve6*vf4 + ve7*vf3 + ve8*vf2 + ve9*vf1 + ve10*vf0 + ve11*c12 + ve12*c11;
    t11 = ve0*vf11 + ve1*d10 + ve2*d9 + ve3*vf8 + ve4*d7 + ve5*d6 + ve6*d5 + ve7*d4 + ve8*vf3 + ve9*d2 + ve10*d1 + ve11*vf0 + ve12*e12;
    t12 = ve0*vf12 + ve1*vf11 + ve2*d10 + ve3*vf9 + ve4*vf8 + ve5*d7 + ve6*vf6 + ve7*d5 + ve8*vf4 + ve9*vf3 + ve10*d2 + ve11*vf1 + ve12*vf0;
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    rX[0] = t0 - k * R20; rX[1] = t1 + k; rX[2] = t2; rX[3] = t3; rX[4] = t4; rX[5] = t5; rX[6] = t6; rX[7] = t7; rX[8] = t8; rX[9] = t9; rX[10] = t10; rX[11] = t11; rX[12] = t12;
    d1 = 2 * vh1, d2 = 2 * vh2, d3 = 2 * vh3, d4 = 2 * vh4, d5 = 2 * vh5, d6 = 2 * vh6, d7 = 2 * vh7, d9 = 2 * vh9, d10 = 2 * vh10, c3 = 19 * vh3, c4 = 19 * vh4, c6 = 19 * vh6, c7 = 19 * vh7, c8 = 19 * vh8, c9 = 19 * vh9, c10 = 19 * vh10, c11 = 19 * vh11, c12 = 19 * vh12, e1 = 38 * vh1, e2 = 38 * vh2, e3 = 38 * vh3, e4 = 38 * vh4, e5 = 38 * vh5, e6 = 38 * vh6, e7 = 38 * vh7, e8 = 38 * vh8, e9 = 38 * vh9, e10 = 38 * vh10, e11 = 38 * vh11, e12 = 38 * vh12;
    t0 = vg0*vh0 + vg1*e12 + vg2*e11 + vg3*e10 + vg4*e9 + vg5*e8 + vg6*e7 + vg7*e6 + vg8*e5 + vg9*e4 + vg10*e3 + vg11*e2 + vg12*e1;
    t1 = vg0*vh1 + vg1*vh0 + vg2*e12 + vg3*c11 + vg4*e10 + vg5*e9 + vg6*c8 + vg7*e7 + vg8*c6 + vg9*e5 + vg10*e4 + vg11*c3 + vg12*e2;
    t2 = vg0*vh2 + vg1*vh1 + vg2*vh0 + vg3*c12 + vg4*c11 + vg5*e10 + vg6*c9 + vg7*c8 + vg8*c7 + vg9*c6 + vg10*e5 + vg11*c4 + vg12*c3;
    t3 = vg0*vh3 + vg1*d2 + vg2*d1 + vg3*vh0 + vg4*e12 + vg5*e11 + vg6*e10 + vg7*e9 + vg8*c8 + vg9*e7 + vg10*e6 + vg11*e5 + vg12*e4;
    t4 = vg0*vh4 + vg1*vh3 + vg2*d2 + vg3*vh1 + vg4*vh0 + vg5*e12 + vg6*c11 + vg7*e10 + vg8*c9 + vg9*c8 + vg10*e7 + vg11*c6 + vg12*e5;
    t5 = vg0*vh5 + vg1*vh4 + vg2*vh3 + vg3*vh2 + vg4*vh1 + vg5*vh0 + vg6*c12 + vg7*c11 + vg8*c10 + vg9*c9 + vg10*c8 + vg11*c7 + vg12*c6;
    t6 = vg0*vh6 + vg1*d5 + vg2*d4 + vg3*vh3 + vg4*d2 + vg5*d1 + vg6*vh0 + vg7*e12 + vg8*c11 + vg9*e10 + vg10*e9 + vg11*c8 + vg12*e7;
    t7 = vg0*vh7 + vg1*vh6 + vg2*d5 + vg3*vh4 + vg4*vh3 + vg5*d2 + vg6*vh1 + vg7*vh0 + vg8*c12 + vg9*c11 + vg10*e10 + vg11*c9 + vg12*c8;
    t8 = vg0*vh8 + vg1*d7 + vg2*d6 + vg3*d5 + vg4*d4 + vg5*d3 + vg6*d2 + vg7*d1 + vg8*vh0 + vg9*e12 + vg10*e11 + vg11*e10 + vg12*e9;
    t9 = vg0*vh9 + vg1*vh8 + vg2*d7 + vg3*vh6 + vg4*d5 + vg5*d4 + vg6*vh3 + vg7*d2 + vg8*vh1 + vg9*vh0 + vg10*e12 + vg11*c11 + vg12*e10;
    t10 = vg0*vh10 + vg1*vh9 + vg2*vh8 + vg3*vh7 + vg4*vh6 + vg5*d5 + vg6*vh4 + vg7*vh3 + vg8*vh2 + vg9*vh1 + vg10*vh0 + vg11*c12 + vg12*c11;
    t11 = vg0*vh11 + vg1*d10 + vg2*d9 + vg3*vh8 + vg4*d7 + vg5*d6 + vg6*d5 + vg7*d4 + vg8*vh3 + vg9*d2 + vg10*d1 + vg11*vh0 + vg12*e12;
    t12 = vg0*vh12 + vg1*vh11 + vg2*d10 + vg3*vh9 + vg4*vh8 + vg5*d7 + vg6*vh6 + vg7*d5 + vg8*vh4 + vg9*vh3 + vg10*d2 + vg11*vh1 + vg12*vh0;
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    rY[0] = t0 - k * R20; rY[1] = t1 + k; rY[2] = t2; rY[3] = t3; rY[4] = t4; rY[5] = t5; rY[6] = t6; rY[7] = t7; rY[8] = t8; rY[9] = t9; rY[10] = t10; rY[11] = t11; rY[12] = t12;
    d1 = 2 * vg1, d2 = 2 * vg2, d3 = 2 * vg3, d4 = 2 * vg4, d5 = 2 * vg5, d6 = 2 * vg6, d7 = 2 * vg7, d9 = 2 * vg9, d10 = 2 * vg10, c3 = 19 * vg3, c4 = 19 * vg4, c6 = 19 * vg6, c7 = 19 * vg7, c8 = 19 * vg8, c9 = 19 * vg9, c10 = 19 * vg10, c11 = 19 * vg11, c12 = 19 * vg12, e1 = 38 * vg1, e2 = 38 * vg2, e3 = 38 * vg3, e4 = 38 * vg4, e5 = 38 * vg5, e6 = 38 * vg6, e7 = 38 * vg7, e8 = 38 * vg8, e9 = 38 * vg9, e10 = 38 * vg10, e11 = 38 * vg11, e12 = 38 * vg12;
    t0 = vf0*vg0 + vf1*e12 + vf2*e11 + vf3*e10 + vf4*e9 + vf5*e8 + vf6*e7 + vf7*e6 + vf8*e5 + vf9*e4 + vf10*e3 + vf11*e2 + vf12*e1;
    t1 = vf0*vg1 + vf1*vg0 + vf2*e12 + vf3*c11 + vf4*e10 + vf5*e9 + vf6*c8 + vf7*e7 + vf8*c6 + vf9*e5 + vf10*e4 + vf11*c3 + vf12*e2;
    t2 = vf0*vg2 + vf1*vg1 + vf2*vg0 + vf3*c12 + vf4*c11 + vf5*e10 + vf6*c9 + vf7*c8 + vf8*c7 + vf9*c6 + vf10*e5 + vf11*c4 + vf12*c3;
    t3 = vf0*vg3 + vf1*d2 + vf2*d1 + vf3*vg0 + vf4*e12 + vf5*e11 + vf6*e10 + vf7*e9 + vf8*c8 + vf9*e7 + vf10*e6 + vf11*e5 + vf12*e4;
    t4 = vf0*vg4 + vf1*vg3 + vf2*d2 + vf3*vg1 + vf4*vg0 + vf5*e12 + vf6*c11 + vf7*e10 + vf8*c9 + vf9*c8 + vf10*e7 + vf11*c6 + vf12*e5;
    t5 = vf0*vg5 + vf1*vg4 + vf2*vg3 + vf3*vg2 + vf4*vg1 + vf5*vg0 + vf6*c12 + vf7*c11 + vf8*c10 + vf9*c9 + vf10*c8 + vf11*c7 + vf12*c6;
    t6 = vf0*vg6 + vf1*d5 + vf2*d4 + vf3*vg3 + vf4*d2 + vf5*d1 + vf6*vg0 + vf7*e12 + vf8*c11 + vf9*e10 + vf10*e9 + vf11*c8 + vf12*e7;
    t7 = vf0*vg7 + vf1*vg6 + vf2*d5 + vf3*vg4 + vf4*vg3 + vf5*d2 + vf6*vg1 + vf7*vg0 + vf8*c12 + vf9*c11 + vf10*e10 + vf11*c9 + vf12*c8;
    t8 = vf0*vg8 + vf1*d7 + vf2*d6 + vf3*d5 + vf4*d4 + vf5*d3 + vf6*d2 + vf7*d1 + vf8*vg0 + vf9*e12 + vf10*e11 + vf11*e10 + vf12*e9;
    t9 = vf0*vg9 + vf1*vg8 + vf2*d7 + vf3*vg6 + vf4*d5 + vf5*d4 + vf6*vg3 + vf7*d2 + vf8*vg1 + vf9*vg0 + vf10*e12 + vf11*c11 + vf12*e10;
    t10 = vf0*vg10 + vf1*vg9 + vf2*vg8 + vf3*vg7 + vf4*vg6 + vf5*d5 + vf6*vg4 + vf7*vg3 + vf8*vg2 + vf9*vg1 + vf10*vg0 + vf11*c12 + vf12*c11;
    t11 = vf0*vg11 + vf1*d10 + vf2*d9 + vf3*vg8 + vf4*d7 + vf5*d6 + vf6*d5 + vf7*d4 + vf8*vg3 + vf9*d2 + vf10*d1 + vf11*vg0 + vf12*e12;
    t12 = vf0*vg12 + vf1*vg11 + vf2*d10 + vf3*vg9 + vf4*vg8 + vf5*d7 + vf6*vg6 + vf7*d5 + vf8*vg4 + vf9*vg3 + vf10*d2 + vf11*vg1 + vf12*vg0;
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    rZ[0] = t0 - k * R20; rZ[1] = t1 + k; rZ[2] = t2; rZ[3] = t3; rZ[4] = t4; rZ[5] = t5; rZ[6] = t6; rZ[7] = t7; rZ[8] = t8; rZ[9] = t9; rZ[10] = t10; rZ[11] = t11; rZ[12] = t12;
    if (!skipT) {
        d1 = 2 * vh1, d2 = 2 * vh2, d3 = 2 * vh3, d4 = 2 * vh4, d5 = 2 * vh5, d6 = 2 * vh6, d7 = 2 * vh7, d9 = 2 * vh9, d10 = 2 * vh10, c3 = 19 * vh3, c4 = 19 * vh4, c6 = 19 * vh6, c7 = 19 * vh7, c8 = 19 * vh8, c9 = 19 * vh9, c10 = 19 * vh10, c11 = 19 * vh11, c12 = 19 * vh12, e1 = 38 * vh1, e2 = 38 * vh2, e3 = 38 * vh3, e4 = 38 * vh4, e5 = 38 * vh5, e6 = 38 * vh6, e7 = 38 * vh7, e8 = 38 * vh8, e9 = 38 * vh9, e10 = 38 * vh10, e11 = 38 * vh11, e12 = 38 * vh12;
        t0 = ve0*vh0 + ve1*e12 + ve2*e11 + ve3*e10 + ve4*e9 + ve5*e8 + ve6*e7 + ve7*e6 + ve8*e5 + ve9*e4 + ve10*e3 + ve11*e2 + ve12*e1;
        t1 = ve0*vh1 + ve1*vh0 + ve2*e12 + ve3*c11 + ve4*e10 + ve5*e9 + ve6*c8 + ve7*e7 + ve8*c6 + ve9*e5 + ve10*e4 + ve11*c3 + ve12*e2;
        t2 = ve0*vh2 + ve1*vh1 + ve2*vh0 + ve3*c12 + ve4*c11 + ve5*e10 + ve6*c9 + ve7*c8 + ve8*c7 + ve9*c6 + ve10*e5 + ve11*c4 + ve12*c3;
        t3 = ve0*vh3 + ve1*d2 + ve2*d1 + ve3*vh0 + ve4*e12 + ve5*e11 + ve6*e10 + ve7*e9 + ve8*c8 + ve9*e7 + ve10*e6 + ve11*e5 + ve12*e4;
        t4 = ve0*vh4 + ve1*vh3 + ve2*d2 + ve3*vh1 + ve4*vh0 + ve5*e12 + ve6*c11 + ve7*e10 + ve8*c9 + ve9*c8 + ve10*e7 + ve11*c6 + ve12*e5;
        t5 = ve0*vh5 + ve1*vh4 + ve2*vh3 + ve3*vh2 + ve4*vh1 + ve5*vh0 + ve6*c12 + ve7*c11 + ve8*c10 + ve9*c9 + ve10*c8 + ve11*c7 + ve12*c6;
        t6 = ve0*vh6 + ve1*d5 + ve2*d4 + ve3*vh3 + ve4*d2 + ve5*d1 + ve6*vh0 + ve7*e12 + ve8*c11 + ve9*e10 + ve10*e9 + ve11*c8 + ve12*e7;
        t7 = ve0*vh7 + ve1*vh6 + ve2*d5 + ve3*vh4 + ve4*vh3 + ve5*d2 + ve6*vh1 + ve7*vh0 + ve8*c12 + ve9*c11 + ve10*e10 + ve11*c9 + ve12*c8;
        t8 = ve0*vh8 + ve1*d7 + ve2*d6 + ve3*d5 + ve4*d4 + ve5*d3 + ve6*d2 + ve7*d1 + ve8*vh0 + ve9*e12 + ve10*e11 + ve11*e10 + ve12*e9;
        t9 = ve0*vh9 + ve1*vh8 + ve2*d7 + ve3*vh6 + ve4*d5 + ve5*d4 + ve6*vh3 + ve7*d2 + ve8*vh1 + ve9*vh0 + ve10*e12 + ve11*c11 + ve12*e10;
        t10 = ve0*vh10 + ve1*vh9 + ve2*vh8 + ve3*vh7 + ve4*vh6 + ve5*d5 + ve6*vh4 + ve7*vh3 + ve8*vh2 + ve9*vh1 + ve10*vh0 + ve11*c12 + ve12*c11;
        t11 = ve0*vh11 + ve1*d10 + ve2*d9 + ve3*vh8 + ve4*d7 + ve5*d6 + ve6*d5 + ve7*d4 + ve8*vh3 + ve9*d2 + ve10*d1 + ve11*vh0 + ve12*e12;
        t12 = ve0*vh12 + ve1*vh11 + ve2*d10 + ve3*vh9 + ve4*vh8 + ve5*d7 + ve6*vh6 + ve7*d5 + ve8*vh4 + ve9*vh3 + ve10*d2 + ve11*vh1 + ve12*vh0;
        k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
        k = (t0 * INV20 + MAGIC) - MAGIC;
        rT[0] = t0 - k * R20; rT[1] = t1 + k; rT[2] = t2; rT[3] = t3; rT[4] = t4; rT[5] = t5; rT[6] = t6; rT[7] = t7; rT[8] = t8; rT[9] = t9; rT[10] = t10; rT[11] = t11; rT[12] = t12;
    }
}
function paddWritten(r, p, plus, minus, t2d, z, subtract) {
    const X = p.X, Y = p.Y, Z = p.Z, T = p.T, rX = r.X, rY = r.Y, rZ = r.Z, rT = r.T, P = subtract ? minus : plus, M = subtract ? plus : minus;
    const R20 = 1048576, INV20 = 1 / 1048576, R19 = 524288, INV19 = 1 / 524288, MAGIC = 6755399441055744;
    let t0, t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11, t12, k, d1, d2, d3, d4, d5, d6, d7, d9, d10, c3, c4, c6, c7, c8, c9, c10, c11, c12, e1, e2, e3, e4, e5, e6, e7, e8, e9, e10, e11, e12;
    let qq0, qq1, qq2, qq3, qq4, qq5, qq6, qq7, qq8, qq9, qq10, qq11, qq12, va0, va1, va2, va3, va4, va5, va6, va7, va8, va9, va10, va11, va12, vb0, vb1, vb2, vb3, vb4, vb5, vb6, vb7, vb8, vb9, vb10, vb11, vb12, vc0, vc1, vc2, vc3, vc4, vc5, vc6, vc7, vc8, vc9, vc10, vc11, vc12, vd0, vd1, vd2, vd3, vd4, vd5, vd6, vd7, vd8, vd9, vd10, vd11, vd12, ve0, ve1, ve2, ve3, ve4, ve5, ve6, ve7, ve8, ve9, ve10, ve11, ve12, vf0, vf1, vf2, vf3, vf4, vf5, vf6, vf7, vf8, vf9, vf10, vf11, vf12, vg0, vg1, vg2, vg3, vg4, vg5, vg6, vg7, vg8, vg9, vg10, vg11, vg12, vh0, vh1, vh2, vh3, vh4, vh5, vh6, vh7, vh8, vh9, vh10, vh11, vh12;
    va0 = +Y[0] - +X[0], vb0 = +Y[0] + +X[0], va1 = +Y[1] - +X[1], vb1 = +Y[1] + +X[1], va2 = +Y[2] - +X[2], vb2 = +Y[2] + +X[2], va3 = +Y[3] - +X[3], vb3 = +Y[3] + +X[3], va4 = +Y[4] - +X[4], vb4 = +Y[4] + +X[4], va5 = +Y[5] - +X[5], vb5 = +Y[5] + +X[5], va6 = +Y[6] - +X[6], vb6 = +Y[6] + +X[6], va7 = +Y[7] - +X[7], vb7 = +Y[7] + +X[7], va8 = +Y[8] - +X[8], vb8 = +Y[8] + +X[8], va9 = +Y[9] - +X[9], vb9 = +Y[9] + +X[9], va10 = +Y[10] - +X[10], vb10 = +Y[10] + +X[10], va11 = +Y[11] - +X[11], vb11 = +Y[11] + +X[11], va12 = +Y[12] - +X[12], vb12 = +Y[12] + +X[12];
    qq0 = +M[0], qq1 = +M[1], qq2 = +M[2], qq3 = +M[3], qq4 = +M[4], qq5 = +M[5], qq6 = +M[6], qq7 = +M[7], qq8 = +M[8], qq9 = +M[9], qq10 = +M[10], qq11 = +M[11], qq12 = +M[12];
    d1 = 2 * qq1, d2 = 2 * qq2, d3 = 2 * qq3, d4 = 2 * qq4, d5 = 2 * qq5, d6 = 2 * qq6, d7 = 2 * qq7, d9 = 2 * qq9, d10 = 2 * qq10, c3 = 19 * qq3, c4 = 19 * qq4, c6 = 19 * qq6, c7 = 19 * qq7, c8 = 19 * qq8, c9 = 19 * qq9, c10 = 19 * qq10, c11 = 19 * qq11, c12 = 19 * qq12, e1 = 38 * qq1, e2 = 38 * qq2, e3 = 38 * qq3, e4 = 38 * qq4, e5 = 38 * qq5, e6 = 38 * qq6, e7 = 38 * qq7, e8 = 38 * qq8, e9 = 38 * qq9, e10 = 38 * qq10, e11 = 38 * qq11, e12 = 38 * qq12;
    t0 = va0*qq0 + va1*e12 + va2*e11 + va3*e10 + va4*e9 + va5*e8 + va6*e7 + va7*e6 + va8*e5 + va9*e4 + va10*e3 + va11*e2 + va12*e1;
    t1 = va0*qq1 + va1*qq0 + va2*e12 + va3*c11 + va4*e10 + va5*e9 + va6*c8 + va7*e7 + va8*c6 + va9*e5 + va10*e4 + va11*c3 + va12*e2;
    t2 = va0*qq2 + va1*qq1 + va2*qq0 + va3*c12 + va4*c11 + va5*e10 + va6*c9 + va7*c8 + va8*c7 + va9*c6 + va10*e5 + va11*c4 + va12*c3;
    t3 = va0*qq3 + va1*d2 + va2*d1 + va3*qq0 + va4*e12 + va5*e11 + va6*e10 + va7*e9 + va8*c8 + va9*e7 + va10*e6 + va11*e5 + va12*e4;
    t4 = va0*qq4 + va1*qq3 + va2*d2 + va3*qq1 + va4*qq0 + va5*e12 + va6*c11 + va7*e10 + va8*c9 + va9*c8 + va10*e7 + va11*c6 + va12*e5;
    t5 = va0*qq5 + va1*qq4 + va2*qq3 + va3*qq2 + va4*qq1 + va5*qq0 + va6*c12 + va7*c11 + va8*c10 + va9*c9 + va10*c8 + va11*c7 + va12*c6;
    t6 = va0*qq6 + va1*d5 + va2*d4 + va3*qq3 + va4*d2 + va5*d1 + va6*qq0 + va7*e12 + va8*c11 + va9*e10 + va10*e9 + va11*c8 + va12*e7;
    t7 = va0*qq7 + va1*qq6 + va2*d5 + va3*qq4 + va4*qq3 + va5*d2 + va6*qq1 + va7*qq0 + va8*c12 + va9*c11 + va10*e10 + va11*c9 + va12*c8;
    t8 = va0*qq8 + va1*d7 + va2*d6 + va3*d5 + va4*d4 + va5*d3 + va6*d2 + va7*d1 + va8*qq0 + va9*e12 + va10*e11 + va11*e10 + va12*e9;
    t9 = va0*qq9 + va1*qq8 + va2*d7 + va3*qq6 + va4*d5 + va5*d4 + va6*qq3 + va7*d2 + va8*qq1 + va9*qq0 + va10*e12 + va11*c11 + va12*e10;
    t10 = va0*qq10 + va1*qq9 + va2*qq8 + va3*qq7 + va4*qq6 + va5*d5 + va6*qq4 + va7*qq3 + va8*qq2 + va9*qq1 + va10*qq0 + va11*c12 + va12*c11;
    t11 = va0*qq11 + va1*d10 + va2*d9 + va3*qq8 + va4*d7 + va5*d6 + va6*d5 + va7*d4 + va8*qq3 + va9*d2 + va10*d1 + va11*qq0 + va12*e12;
    t12 = va0*qq12 + va1*qq11 + va2*d10 + va3*qq9 + va4*qq8 + va5*d7 + va6*qq6 + va7*d5 + va8*qq4 + va9*qq3 + va10*d2 + va11*qq1 + va12*qq0;
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    va0 = t0 - k * R20; va1 = t1 + k; va2 = t2; va3 = t3; va4 = t4; va5 = t5; va6 = t6; va7 = t7; va8 = t8; va9 = t9; va10 = t10; va11 = t11; va12 = t12;
    qq0 = +P[0], qq1 = +P[1], qq2 = +P[2], qq3 = +P[3], qq4 = +P[4], qq5 = +P[5], qq6 = +P[6], qq7 = +P[7], qq8 = +P[8], qq9 = +P[9], qq10 = +P[10], qq11 = +P[11], qq12 = +P[12];
    d1 = 2 * qq1, d2 = 2 * qq2, d3 = 2 * qq3, d4 = 2 * qq4, d5 = 2 * qq5, d6 = 2 * qq6, d7 = 2 * qq7, d9 = 2 * qq9, d10 = 2 * qq10, c3 = 19 * qq3, c4 = 19 * qq4, c6 = 19 * qq6, c7 = 19 * qq7, c8 = 19 * qq8, c9 = 19 * qq9, c10 = 19 * qq10, c11 = 19 * qq11, c12 = 19 * qq12, e1 = 38 * qq1, e2 = 38 * qq2, e3 = 38 * qq3, e4 = 38 * qq4, e5 = 38 * qq5, e6 = 38 * qq6, e7 = 38 * qq7, e8 = 38 * qq8, e9 = 38 * qq9, e10 = 38 * qq10, e11 = 38 * qq11, e12 = 38 * qq12;
    t0 = vb0*qq0 + vb1*e12 + vb2*e11 + vb3*e10 + vb4*e9 + vb5*e8 + vb6*e7 + vb7*e6 + vb8*e5 + vb9*e4 + vb10*e3 + vb11*e2 + vb12*e1;
    t1 = vb0*qq1 + vb1*qq0 + vb2*e12 + vb3*c11 + vb4*e10 + vb5*e9 + vb6*c8 + vb7*e7 + vb8*c6 + vb9*e5 + vb10*e4 + vb11*c3 + vb12*e2;
    t2 = vb0*qq2 + vb1*qq1 + vb2*qq0 + vb3*c12 + vb4*c11 + vb5*e10 + vb6*c9 + vb7*c8 + vb8*c7 + vb9*c6 + vb10*e5 + vb11*c4 + vb12*c3;
    t3 = vb0*qq3 + vb1*d2 + vb2*d1 + vb3*qq0 + vb4*e12 + vb5*e11 + vb6*e10 + vb7*e9 + vb8*c8 + vb9*e7 + vb10*e6 + vb11*e5 + vb12*e4;
    t4 = vb0*qq4 + vb1*qq3 + vb2*d2 + vb3*qq1 + vb4*qq0 + vb5*e12 + vb6*c11 + vb7*e10 + vb8*c9 + vb9*c8 + vb10*e7 + vb11*c6 + vb12*e5;
    t5 = vb0*qq5 + vb1*qq4 + vb2*qq3 + vb3*qq2 + vb4*qq1 + vb5*qq0 + vb6*c12 + vb7*c11 + vb8*c10 + vb9*c9 + vb10*c8 + vb11*c7 + vb12*c6;
    t6 = vb0*qq6 + vb1*d5 + vb2*d4 + vb3*qq3 + vb4*d2 + vb5*d1 + vb6*qq0 + vb7*e12 + vb8*c11 + vb9*e10 + vb10*e9 + vb11*c8 + vb12*e7;
    t7 = vb0*qq7 + vb1*qq6 + vb2*d5 + vb3*qq4 + vb4*qq3 + vb5*d2 + vb6*qq1 + vb7*qq0 + vb8*c12 + vb9*c11 + vb10*e10 + vb11*c9 + vb12*c8;
    t8 = vb0*qq8 + vb1*d7 + vb2*d6 + vb3*d5 + vb4*d4 + vb5*d3 + vb6*d2 + vb7*d1 + vb8*qq0 + vb9*e12 + vb10*e11 + vb11*e10 + vb12*e9;
    t9 = vb0*qq9 + vb1*qq8 + vb2*d7 + vb3*qq6 + vb4*d5 + vb5*d4 + vb6*qq3 + vb7*d2 + vb8*qq1 + vb9*qq0 + vb10*e12 + vb11*c11 + vb12*e10;
    t10 = vb0*qq10 + vb1*qq9 + vb2*qq8 + vb3*qq7 + vb4*qq6 + vb5*d5 + vb6*qq4 + vb7*qq3 + vb8*qq2 + vb9*qq1 + vb10*qq0 + vb11*c12 + vb12*c11;
    t11 = vb0*qq11 + vb1*d10 + vb2*d9 + vb3*qq8 + vb4*d7 + vb5*d6 + vb6*d5 + vb7*d4 + vb8*qq3 + vb9*d2 + vb10*d1 + vb11*qq0 + vb12*e12;
    t12 = vb0*qq12 + vb1*qq11 + vb2*d10 + vb3*qq9 + vb4*qq8 + vb5*d7 + vb6*qq6 + vb7*d5 + vb8*qq4 + vb9*qq3 + vb10*d2 + vb11*qq1 + vb12*qq0;
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    vb0 = t0 - k * R20; vb1 = t1 + k; vb2 = t2; vb3 = t3; vb4 = t4; vb5 = t5; vb6 = t6; vb7 = t7; vb8 = t8; vb9 = t9; vb10 = t10; vb11 = t11; vb12 = t12;
    qq0 = +t2d[0], ve0 = +T[0], qq1 = +t2d[1], ve1 = +T[1], qq2 = +t2d[2], ve2 = +T[2], qq3 = +t2d[3], ve3 = +T[3], qq4 = +t2d[4], ve4 = +T[4], qq5 = +t2d[5], ve5 = +T[5], qq6 = +t2d[6], ve6 = +T[6], qq7 = +t2d[7], ve7 = +T[7], qq8 = +t2d[8], ve8 = +T[8], qq9 = +t2d[9], ve9 = +T[9], qq10 = +t2d[10], ve10 = +T[10], qq11 = +t2d[11], ve11 = +T[11], qq12 = +t2d[12], ve12 = +T[12];
    d1 = 2 * qq1, d2 = 2 * qq2, d3 = 2 * qq3, d4 = 2 * qq4, d5 = 2 * qq5, d6 = 2 * qq6, d7 = 2 * qq7, d9 = 2 * qq9, d10 = 2 * qq10, c3 = 19 * qq3, c4 = 19 * qq4, c6 = 19 * qq6, c7 = 19 * qq7, c8 = 19 * qq8, c9 = 19 * qq9, c10 = 19 * qq10, c11 = 19 * qq11, c12 = 19 * qq12, e1 = 38 * qq1, e2 = 38 * qq2, e3 = 38 * qq3, e4 = 38 * qq4, e5 = 38 * qq5, e6 = 38 * qq6, e7 = 38 * qq7, e8 = 38 * qq8, e9 = 38 * qq9, e10 = 38 * qq10, e11 = 38 * qq11, e12 = 38 * qq12;
    t0 = ve0*qq0 + ve1*e12 + ve2*e11 + ve3*e10 + ve4*e9 + ve5*e8 + ve6*e7 + ve7*e6 + ve8*e5 + ve9*e4 + ve10*e3 + ve11*e2 + ve12*e1;
    t1 = ve0*qq1 + ve1*qq0 + ve2*e12 + ve3*c11 + ve4*e10 + ve5*e9 + ve6*c8 + ve7*e7 + ve8*c6 + ve9*e5 + ve10*e4 + ve11*c3 + ve12*e2;
    t2 = ve0*qq2 + ve1*qq1 + ve2*qq0 + ve3*c12 + ve4*c11 + ve5*e10 + ve6*c9 + ve7*c8 + ve8*c7 + ve9*c6 + ve10*e5 + ve11*c4 + ve12*c3;
    t3 = ve0*qq3 + ve1*d2 + ve2*d1 + ve3*qq0 + ve4*e12 + ve5*e11 + ve6*e10 + ve7*e9 + ve8*c8 + ve9*e7 + ve10*e6 + ve11*e5 + ve12*e4;
    t4 = ve0*qq4 + ve1*qq3 + ve2*d2 + ve3*qq1 + ve4*qq0 + ve5*e12 + ve6*c11 + ve7*e10 + ve8*c9 + ve9*c8 + ve10*e7 + ve11*c6 + ve12*e5;
    t5 = ve0*qq5 + ve1*qq4 + ve2*qq3 + ve3*qq2 + ve4*qq1 + ve5*qq0 + ve6*c12 + ve7*c11 + ve8*c10 + ve9*c9 + ve10*c8 + ve11*c7 + ve12*c6;
    t6 = ve0*qq6 + ve1*d5 + ve2*d4 + ve3*qq3 + ve4*d2 + ve5*d1 + ve6*qq0 + ve7*e12 + ve8*c11 + ve9*e10 + ve10*e9 + ve11*c8 + ve12*e7;
    t7 = ve0*qq7 + ve1*qq6 + ve2*d5 + ve3*qq4 + ve4*qq3 + ve5*d2 + ve6*qq1 + ve7*qq0 + ve8*c12 + ve9*c11 + ve10*e10 + ve11*c9 + ve12*c8;
    t8 = ve0*qq8 + ve1*d7 + ve2*d6 + ve3*d5 + ve4*d4 + ve5*d3 + ve6*d2 + ve7*d1 + ve8*qq0 + ve9*e12 + ve10*e11 + ve11*e10 + ve12*e9;
    t9 = ve0*qq9 + ve1*qq8 + ve2*d7 + ve3*qq6 + ve4*d5 + ve5*d4 + ve6*qq3 + ve7*d2 + ve8*qq1 + ve9*qq0 + ve10*e12 + ve11*c11 + ve12*e10;
    t10 = ve0*qq10 + ve1*qq9 + ve2*qq8 + ve3*qq7 + ve4*qq6 + ve5*d5 + ve6*qq4 + ve7*qq3 + ve8*qq2 + ve9*qq1 + ve10*qq0 + ve11*c12 + ve12*c11;
    t11 = ve0*qq11 + ve1*d10 + ve2*d9 + ve3*qq8 + ve4*d7 + ve5*d6 + ve6*d5 + ve7*d4 + ve8*qq3 + ve9*d2 + ve10*d1 + ve11*qq0 + ve12*e12;
    t12 = ve0*qq12 + ve1*qq11 + ve2*d10 + ve3*qq9 + ve4*qq8 + ve5*d7 + ve6*qq6 + ve7*d5 + ve8*qq4 + ve9*qq3 + ve10*d2 + ve11*qq1 + ve12*qq0;
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    vc0 = t0 - k * R20; vc1 = t1 + k; vc2 = t2; vc3 = t3; vc4 = t4; vc5 = t5; vc6 = t6; vc7 = t7; vc8 = t8; vc9 = t9; vc10 = t10; vc11 = t11; vc12 = t12;
    if (z === undefined) { vd0 = 2 * +Z[0]; vd1 = 2 * +Z[1]; vd2 = 2 * +Z[2]; vd3 = 2 * +Z[3]; vd4 = 2 * +Z[4]; vd5 = 2 * +Z[5]; vd6 = 2 * +Z[6]; vd7 = 2 * +Z[7]; vd8 = 2 * +Z[8]; vd9 = 2 * +Z[9]; vd10 = 2 * +Z[10]; vd11 = 2 * +Z[11]; vd12 = 2 * +Z[12]; } else {
        qq0 = +z[0], vf0 = +Z[0], qq1 = +z[1], vf1 = +Z[1], qq2 = +z[2], vf2 = +Z[2], qq3 = +z[3], vf3 = +Z[3], qq4 = +z[4], vf4 = +Z[4], qq5 = +z[5], vf5 = +Z[5], qq6 = +z[6], vf6 = +Z[6], qq7 = +z[7], vf7 = +Z[7], qq8 = +z[8], vf8 = +Z[8], qq9 = +z[9], vf9 = +Z[9], qq10 = +z[10], vf10 = +Z[10], qq11 = +z[11], vf11 = +Z[11], qq12 = +z[12], vf12 = +Z[12];
        d1 = 2 * qq1, d2 = 2 * qq2, d3 = 2 * qq3, d4 = 2 * qq4, d5 = 2 * qq5, d6 = 2 * qq6, d7 = 2 * qq7, d9 = 2 * qq9, d10 = 2 * qq10, c3 = 19 * qq3, c4 = 19 * qq4, c6 = 19 * qq6, c7 = 19 * qq7, c8 = 19 * qq8, c9 = 19 * qq9, c10 = 19 * qq10, c11 = 19 * qq11, c12 = 19 * qq12, e1 = 38 * qq1, e2 = 38 * qq2, e3 = 38 * qq3, e4 = 38 * qq4, e5 = 38 * qq5, e6 = 38 * qq6, e7 = 38 * qq7, e8 = 38 * qq8, e9 = 38 * qq9, e10 = 38 * qq10, e11 = 38 * qq11, e12 = 38 * qq12;
        t0 = vf0*qq0 + vf1*e12 + vf2*e11 + vf3*e10 + vf4*e9 + vf5*e8 + vf6*e7 + vf7*e6 + vf8*e5 + vf9*e4 + vf10*e3 + vf11*e2 + vf12*e1;
        t1 = vf0*qq1 + vf1*qq0 + vf2*e12 + vf3*c11 + vf4*e10 + vf5*e9 + vf6*c8 + vf7*e7 + vf8*c6 + vf9*e5 + vf10*e4 + vf11*c3 + vf12*e2;
        t2 = vf0*qq2 + vf1*qq1 + vf2*qq0 + vf3*c12 + vf4*c11 + vf5*e10 + vf6*c9 + vf7*c8 + vf8*c7 + vf9*c6 + vf10*e5 + vf11*c4 + vf12*c3;
        t3 = vf0*qq3 + vf1*d2 + vf2*d1 + vf3*qq0 + vf4*e12 + vf5*e11 + vf6*e10 + vf7*e9 + vf8*c8 + vf9*e7 + vf10*e6 + vf11*e5 + vf12*e4;
        t4 = vf0*qq4 + vf1*qq3 + vf2*d2 + vf3*qq1 + vf4*qq0 + vf5*e12 + vf6*c11 + vf7*e10 + vf8*c9 + vf9*c8 + vf10*e7 + vf11*c6 + vf12*e5;
        t5 = vf0*qq5 + vf1*qq4 + vf2*qq3 + vf3*qq2 + vf4*qq1 + vf5*qq0 + vf6*c12 + vf7*c11 + vf8*c10 + vf9*c9 + vf10*c8 + vf11*c7 + vf12*c6;
        t6 = vf0*qq6 + vf1*d5 + vf2*d4 + vf3*qq3 + vf4*d2 + vf5*d1 + vf6*qq0 + vf7*e12 + vf8*c11 + vf9*e10 + vf10*e9 + vf11*c8 + vf12*e7;
        t7 = vf0*qq7 + vf1*qq6 + vf2*d5 + vf3*qq4 + vf4*qq3 + vf5*d2 + vf6*qq1 + vf7*qq0 + vf8*c12 + vf9*c11 + vf10*e10 + vf11*c9 + vf12*c8;
        t8 = vf0*qq8 + vf1*d7 + vf2*d6 + vf3*d5 + vf4*d4 + vf5*d3 + vf6*d2 + vf7*d1 + vf8*qq0 + vf9*e12 + vf10*e11 + vf11*e10 + vf12*e9;
        t9 = vf0*qq9 + vf1*qq8 + vf2*d7 + vf3*qq6 + vf4*d5 + vf5*d4 + vf6*qq3 + vf7*d2 + vf8*qq1 + vf9*qq0 + vf10*e12 + vf11*c11 + vf12*e10;
        t10 = vf0*qq10 + vf1*qq9 + vf2*qq8 + vf3*qq7 + vf4*qq6 + vf5*d5 + vf6*qq4 + vf7*qq3 + vf8*qq2 + vf9*qq1 + vf10*qq0 + vf11*c12 + vf12*c11;
        t11 = vf0*qq11 + vf1*d10 + vf2*d9 + vf3*qq8 + vf4*d7 + vf5*d6 + vf6*d5 + vf7*d4 + vf8*qq3 + vf9*d2 + vf10*d1 + vf11*qq0 + vf12*e12;
        t12 = vf0*qq12 + vf1*qq11 + vf2*d10 + vf3*qq9 + vf4*qq8 + vf5*d7 + vf6*qq6 + vf7*d5 + vf8*qq4 + vf9*qq3 + vf10*d2 + vf11*qq1 + vf12*qq0;
        k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
        k = (t0 * INV20 + MAGIC) - MAGIC;
        vd0 = t0 - k * R20; vd1 = t1 + k; vd2 = t2; vd3 = t3; vd4 = t4; vd5 = t5; vd6 = t6; vd7 = t7; vd8 = t8; vd9 = t9; vd10 = t10; vd11 = t11; vd12 = t12;
        vd0 += vd0; vd1 += vd1; vd2 += vd2; vd3 += vd3; vd4 += vd4; vd5 += vd5; vd6 += vd6; vd7 += vd7; vd8 += vd8; vd9 += vd9; vd10 += vd10; vd11 += vd11; vd12 += vd12;
    }
    if (subtract) { vc0 = -vc0; vc1 = -vc1; vc2 = -vc2; vc3 = -vc3; vc4 = -vc4; vc5 = -vc5; vc6 = -vc6; vc7 = -vc7; vc8 = -vc8; vc9 = -vc9; vc10 = -vc10; vc11 = -vc11; vc12 = -vc12; }
    ve0 = vb0 - va0, ve1 = vb1 - va1, ve2 = vb2 - va2, ve3 = vb3 - va3, ve4 = vb4 - va4, ve5 = vb5 - va5, ve6 = vb6 - va6, ve7 = vb7 - va7, ve8 = vb8 - va8, ve9 = vb9 - va9, ve10 = vb10 - va10, ve11 = vb11 - va11, ve12 = vb12 - va12;
    vh0 = vb0 + va0, vh1 = vb1 + va1, vh2 = vb2 + va2, vh3 = vb3 + va3, vh4 = vb4 + va4, vh5 = vb5 + va5, vh6 = vb6 + va6, vh7 = vb7 + va7, vh8 = vb8 + va8, vh9 = vb9 + va9, vh10 = vb10 + va10, vh11 = vb11 + va11, vh12 = vb12 + va12;
    vf0 = vd0 - vc0, vf1 = vd1 - vc1, vf2 = vd2 - vc2, vf3 = vd3 - vc3, vf4 = vd4 - vc4, vf5 = vd5 - vc5, vf6 = vd6 - vc6, vf7 = vd7 - vc7, vf8 = vd8 - vc8, vf9 = vd9 - vc9, vf10 = vd10 - vc10, vf11 = vd11 - vc11, vf12 = vd12 - vc12;
    vg0 = vd0 + vc0, vg1 = vd1 + vc1, vg2 = vd2 + vc2, vg3 = vd3 + vc3, vg4 = vd4 + vc4, vg5 = vd5 + vc5, vg6 = vd6 + vc6, vg7 = vd7 + vc7, vg8 = vd8 + vc8, vg9 = vd9 + vc9, vg10 = vd10 + vc10, vg11 = vd11 + vc11, vg12 = vd12 + vc12;
    d1 = 2 * vf1, d2 = 2 * vf2, d3 = 2 * vf3, d4 = 2 * vf4, d5 = 2 * vf5, d6 = 2 * vf6, d7 = 2 * vf7, d9 = 2 * vf9, d10 = 2 * vf10, c3 = 19 * vf3, c4 = 19 * vf4, c6 = 19 * vf6, c7 = 19 * vf7, c8 = 19 * vf8, c9 = 19 * vf9, c10 = 19 * vf10, c11 = 19 * vf11, c12 = 19 * vf12, e1 = 38 * vf1, e2 = 38 * vf2, e3 = 38 * vf3, e4 = 38 * vf4, e5 = 38 * vf5, e6 = 38 * vf6, e7 = 38 * vf7, e8 = 38 * vf8, e9 = 38 * vf9, e10 = 38 * vf10, e11 = 38 * vf11, e12 = 38 * vf12;
    t0 = ve0*vf0 + ve1*e12 + ve2*e11 + ve3*e10 + ve4*e9 + ve5*e8 + ve6*e7 + ve7*e6 + ve8*e5 + ve9*e4 + ve10*e3 + ve11*e2 + ve12*e1;
    t1 = ve0*vf1 + ve1*vf0 + ve2*e12 + ve3*c11 + ve4*e10 + ve5*e9 + ve6*c8 + ve7*e7 + ve8*c6 + ve9*e5 + ve10*e4 + ve11*c3 + ve12*e2;
    t2 = ve0*vf2 + ve1*vf1 + ve2*vf0 + ve3*c12 + ve4*c11 + ve5*e10 + ve6*c9 + ve7*c8 + ve8*c7 + ve9*c6 + ve10*e5 + ve11*c4 + ve12*c3;
    t3 = ve0*vf3 + ve1*d2 + ve2*d1 + ve3*vf0 + ve4*e12 + ve5*e11 + ve6*e10 + ve7*e9 + ve8*c8 + ve9*e7 + ve10*e6 + ve11*e5 + ve12*e4;
    t4 = ve0*vf4 + ve1*vf3 + ve2*d2 + ve3*vf1 + ve4*vf0 + ve5*e12 + ve6*c11 + ve7*e10 + ve8*c9 + ve9*c8 + ve10*e7 + ve11*c6 + ve12*e5;
    t5 = ve0*vf5 + ve1*vf4 + ve2*vf3 + ve3*vf2 + ve4*vf1 + ve5*vf0 + ve6*c12 + ve7*c11 + ve8*c10 + ve9*c9 + ve10*c8 + ve11*c7 + ve12*c6;
    t6 = ve0*vf6 + ve1*d5 + ve2*d4 + ve3*vf3 + ve4*d2 + ve5*d1 + ve6*vf0 + ve7*e12 + ve8*c11 + ve9*e10 + ve10*e9 + ve11*c8 + ve12*e7;
    t7 = ve0*vf7 + ve1*vf6 + ve2*d5 + ve3*vf4 + ve4*vf3 + ve5*d2 + ve6*vf1 + ve7*vf0 + ve8*c12 + ve9*c11 + ve10*e10 + ve11*c9 + ve12*c8;
    t8 = ve0*vf8 + ve1*d7 + ve2*d6 + ve3*d5 + ve4*d4 + ve5*d3 + ve6*d2 + ve7*d1 + ve8*vf0 + ve9*e12 + ve10*e11 + ve11*e10 + ve12*e9;
    t9 = ve0*vf9 + ve1*vf8 + ve2*d7 + ve3*vf6 + ve4*d5 + ve5*d4 + ve6*vf3 + ve7*d2 + ve8*vf1 + ve9*vf0 + ve10*e12 + ve11*c11 + ve12*e10;
    t10 = ve0*vf10 + ve1*vf9 + ve2*vf8 + ve3*vf7 + ve4*vf6 + ve5*d5 + ve6*vf4 + ve7*vf3 + ve8*vf2 + ve9*vf1 + ve10*vf0 + ve11*c12 + ve12*c11;
    t11 = ve0*vf11 + ve1*d10 + ve2*d9 + ve3*vf8 + ve4*d7 + ve5*d6 + ve6*d5 + ve7*d4 + ve8*vf3 + ve9*d2 + ve10*d1 + ve11*vf0 + ve12*e12;
    t12 = ve0*vf12 + ve1*vf11 + ve2*d10 + ve3*vf9 + ve4*vf8 + ve5*d7 + ve6*vf6 + ve7*d5 + ve8*vf4 + ve9*vf3 + ve10*d2 + ve11*vf1 + ve12*vf0;
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    rX[0] = t0 - k * R20; rX[1] = t1 + k; rX[2] = t2; rX[3] = t3; rX[4] = t4; rX[5] = t5; rX[6] = t6; rX[7] = t7; rX[8] = t8; rX[9] = t9; rX[10] = t10; rX[11] = t11; rX[12] = t12;
    d1 = 2 * vh1, d2 = 2 * vh2, d3 = 2 * vh3, d4 = 2 * vh4, d5 = 2 * vh5, d6 = 2 * vh6, d7 = 2 * vh7, d9 = 2 * vh9, d10 = 2 * vh10, c3 = 19 * vh3, c4 = 19 * vh4, c6 = 19 * vh6, c7 = 19 * vh7, c8 = 19 * vh8, c9 = 19 * vh9, c10 = 19 * vh10, c11 = 19 * vh11, c12 = 19 * vh12, e1 = 38 * vh1, e2 = 38 * vh2, e3 = 38 * vh3, e4 = 38 * vh4, e5 = 38 * vh5, e6 = 38 * vh6, e7 = 38 * vh7, e8 = 38 * vh8, e9 = 38 * vh9, e10 = 38 * vh10, e11 = 38 * vh11, e12 = 38 * vh12;
    t0 = vg0*vh0 + vg1*e12 + vg2*e11 + vg3*e10 + vg4*e9 + vg5*e8 + vg6*e7 + vg7*e6 + vg8*e5 + vg9*e4 + vg10*e3 + vg11*e2 + vg12*e1;
    t1 = vg0*vh1 + vg1*vh0 + vg2*e12 + vg3*c11 + vg4*e10 + vg5*e9 + vg6*c8 + vg7*e7 + vg8*c6 + vg9*e5 + vg10*e4 + vg11*c3 + vg12*e2;
    t2 = vg0*vh2 + vg1*vh1 + vg2*vh0 + vg3*c12 + vg4*c11 + vg5*e10 + vg6*c9 + vg7*c8 + vg8*c7 + vg9*c6 + vg10*e5 + vg11*c4 + vg12*c3;
    t3 = vg0*vh3 + vg1*d2 + vg2*d1 + vg3*vh0 + vg4*e12 + vg5*e11 + vg6*e10 + vg7*e9 + vg8*c8 + vg9*e7 + vg10*e6 + vg11*e5 + vg12*e4;
    t4 = vg0*vh4 + vg1*vh3 + vg2*d2 + vg3*vh1 + vg4*vh0 + vg5*e12 + vg6*c11 + vg7*e10 + vg8*c9 + vg9*c8 + vg10*e7 + vg11*c6 + vg12*e5;
    t5 = vg0*vh5 + vg1*vh4 + vg2*vh3 + vg3*vh2 + vg4*vh1 + vg5*vh0 + vg6*c12 + vg7*c11 + vg8*c10 + vg9*c9 + vg10*c8 + vg11*c7 + vg12*c6;
    t6 = vg0*vh6 + vg1*d5 + vg2*d4 + vg3*vh3 + vg4*d2 + vg5*d1 + vg6*vh0 + vg7*e12 + vg8*c11 + vg9*e10 + vg10*e9 + vg11*c8 + vg12*e7;
    t7 = vg0*vh7 + vg1*vh6 + vg2*d5 + vg3*vh4 + vg4*vh3 + vg5*d2 + vg6*vh1 + vg7*vh0 + vg8*c12 + vg9*c11 + vg10*e10 + vg11*c9 + vg12*c8;
    t8 = vg0*vh8 + vg1*d7 + vg2*d6 + vg3*d5 + vg4*d4 + vg5*d3 + vg6*d2 + vg7*d1 + vg8*vh0 + vg9*e12 + vg10*e11 + vg11*e10 + vg12*e9;
    t9 = vg0*vh9 + vg1*vh8 + vg2*d7 + vg3*vh6 + vg4*d5 + vg5*d4 + vg6*vh3 + vg7*d2 + vg8*vh1 + vg9*vh0 + vg10*e12 + vg11*c11 + vg12*e10;
    t10 = vg0*vh10 + vg1*vh9 + vg2*vh8 + vg3*vh7 + vg4*vh6 + vg5*d5 + vg6*vh4 + vg7*vh3 + vg8*vh2 + vg9*vh1 + vg10*vh0 + vg11*c12 + vg12*c11;
    t11 = vg0*vh11 + vg1*d10 + vg2*d9 + vg3*vh8 + vg4*d7 + vg5*d6 + vg6*d5 + vg7*d4 + vg8*vh3 + vg9*d2 + vg10*d1 + vg11*vh0 + vg12*e12;
    t12 = vg0*vh12 + vg1*vh11 + vg2*d10 + vg3*vh9 + vg4*vh8 + vg5*d7 + vg6*vh6 + vg7*d5 + vg8*vh4 + vg9*vh3 + vg10*d2 + vg11*vh1 + vg12*vh0;
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    rY[0] = t0 - k * R20; rY[1] = t1 + k; rY[2] = t2; rY[3] = t3; rY[4] = t4; rY[5] = t5; rY[6] = t6; rY[7] = t7; rY[8] = t8; rY[9] = t9; rY[10] = t10; rY[11] = t11; rY[12] = t12;
    d1 = 2 * vh1, d2 = 2 * vh2, d3 = 2 * vh3, d4 = 2 * vh4, d5 = 2 * vh5, d6 = 2 * vh6, d7 = 2 * vh7, d9 = 2 * vh9, d10 = 2 * vh10, c3 = 19 * vh3, c4 = 19 * vh4, c6 = 19 * vh6, c7 = 19 * vh7, c8 = 19 * vh8, c9 = 19 * vh9, c10 = 19 * vh10, c11 = 19 * vh11, c12 = 19 * vh12, e1 = 38 * vh1, e2 = 38 * vh2, e3 = 38 * vh3, e4 = 38 * vh4, e5 = 38 * vh5, e6 = 38 * vh6, e7 = 38 * vh7, e8 = 38 * vh8, e9 = 38 * vh9, e10 = 38 * vh10, e11 = 38 * vh11, e12 = 38 * vh12;
    t0 = ve0*vh0 + ve1*e12 + ve2*e11 + ve3*e10 + ve4*e9 + ve5*e8 + ve6*e7 + ve7*e6 + ve8*e5 + ve9*e4 + ve10*e3 + ve11*e2 + ve12*e1;
    t1 = ve0*vh1 + ve1*vh0 + ve2*e12 + ve3*c11 + ve4*e10 + ve5*e9 + ve6*c8 + ve7*e7 + ve8*c6 + ve9*e5 + ve10*e4 + ve11*c3 + ve12*e2;
    t2 = ve0*vh2 + ve1*vh1 + ve2*vh0 + ve3*c12 + ve4*c11 + ve5*e10 + ve6*c9 + ve7*c8 + ve8*c7 + ve9*c6 + ve10*e5 + ve11*c4 + ve12*c3;
    t3 = ve0*vh3 + ve1*d2 + ve2*d1 + ve3*vh0 + ve4*e12 + ve5*e11 + ve6*e10 + ve7*e9 + ve8*c8 + ve9*e7 + ve10*e6 + ve11*e5 + ve12*e4;
    t4 = ve0*vh4 + ve1*vh3 + ve2*d2 + ve3*vh1 + ve4*vh0 + ve5*e12 + ve6*c11 + ve7*e10 + ve8*c9 + ve9*c8 + ve10*e7 + ve11*c6 + ve12*e5;
    t5 = ve0*vh5 + ve1*vh4 + ve2*vh3 + ve3*vh2 + ve4*vh1 + ve5*vh0 + ve6*c12 + ve7*c11 + ve8*c10 + ve9*c9 + ve10*c8 + ve11*c7 + ve12*c6;
    t6 = ve0*vh6 + ve1*d5 + ve2*d4 + ve3*vh3 + ve4*d2 + ve5*d1 + ve6*vh0 + ve7*e12 + ve8*c11 + ve9*e10 + ve10*e9 + ve11*c8 + ve12*e7;
    t7 = ve0*vh7 + ve1*vh6 + ve2*d5 + ve3*vh4 + ve4*vh3 + ve5*d2 + ve6*vh1 + ve7*vh0 + ve8*c12 + ve9*c11 + ve10*e10 + ve11*c9 + ve12*c8;
    t8 = ve0*vh8 + ve1*d7 + ve2*d6 + ve3*d5 + ve4*d4 + ve5*d3 + ve6*d2 + ve7*d1 + ve8*vh0 + ve9*e12 + ve10*e11 + ve11*e10 + ve12*e9;
    t9 = ve0*vh9 + ve1*vh8 + ve2*d7 + ve3*vh6 + ve4*d5 + ve5*d4 + ve6*vh3 + ve7*d2 + ve8*vh1 + ve9*vh0 + ve10*e12 + ve11*c11 + ve12*e10;
    t10 = ve0*vh10 + ve1*vh9 + ve2*vh8 + ve3*vh7 + ve4*vh6 + ve5*d5 + ve6*vh4 + ve7*vh3 + ve8*vh2 + ve9*vh1 + ve10*vh0 + ve11*c12 + ve12*c11;
    t11 = ve0*vh11 + ve1*d10 + ve2*d9 + ve3*vh8 + ve4*d7 + ve5*d6 + ve6*d5 + ve7*d4 + ve8*vh3 + ve9*d2 + ve10*d1 + ve11*vh0 + ve12*e12;
    t12 = ve0*vh12 + ve1*vh11 + ve2*d10 + ve3*vh9 + ve4*vh8 + ve5*d7 + ve6*vh6 + ve7*d5 + ve8*vh4 + ve9*vh3 + ve10*d2 + ve11*vh1 + ve12*vh0;
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    rT[0] = t0 - k * R20; rT[1] = t1 + k; rT[2] = t2; rT[3] = t3; rT[4] = t4; rT[5] = t5; rT[6] = t6; rT[7] = t7; rT[8] = t8; rT[9] = t9; rT[10] = t10; rT[11] = t11; rT[12] = t12;
    d1 = 2 * vg1, d2 = 2 * vg2, d3 = 2 * vg3, d4 = 2 * vg4, d5 = 2 * vg5, d6 = 2 * vg6, d7 = 2 * vg7, d9 = 2 * vg9, d10 = 2 * vg10, c3 = 19 * vg3, c4 = 19 * vg4, c6 = 19 * vg6, c7 = 19 * vg7, c8 = 19 * vg8, c9 = 19 * vg9, c10 = 19 * vg10, c11 = 19 * vg11, c12 = 19 * vg12, e1 = 38 * vg1, e2 = 38 * vg2, e3 = 38 * vg3, e4 = 38 * vg4, e5 = 38 * vg5, e6 = 38 * vg6, e7 = 38 * vg7, e8 = 38 * vg8, e9 = 38 * vg9, e10 = 38 * vg10, e11 = 38 * vg11, e12 = 38 * vg12;
    t0 = vf0*vg0 + vf1*e12 + vf2*e11 + vf3*e10 + vf4*e9 + vf5*e8 + vf6*e7 + vf7*e6 + vf8*e5 + vf9*e4 + vf10*e3 + vf11*e2 + vf12*e1;
    t1 = vf0*vg1 + vf1*vg0 + vf2*e12 + vf3*c11 + vf4*e10 + vf5*e9 + vf6*c8 + vf7*e7 + vf8*c6 + vf9*e5 + vf10*e4 + vf11*c3 + vf12*e2;
    t2 = vf0*vg2 + vf1*vg1 + vf2*vg0 + vf3*c12 + vf4*c11 + vf5*e10 + vf6*c9 + vf7*c8 + vf8*c7 + vf9*c6 + vf10*e5 + vf11*c4 + vf12*c3;
    t3 = vf0*vg3 + vf1*d2 + vf2*d1 + vf3*vg0 + vf4*e12 + vf5*e11 + vf6*e10 + vf7*e9 + vf8*c8 + vf9*e7 + vf10*e6 + vf11*e5 + vf12*e4;
    t4 = vf0*vg4 + vf1*vg3 + vf2*d2 + vf3*vg1 + vf4*vg0 + vf5*e12 + vf6*c11 + vf7*e10 + vf8*c9 + vf9*c8 + vf10*e7 + vf11*c6 + vf12*e5;
    t5 = vf0*vg5 + vf1*vg4 + vf2*vg3 + vf3*vg2 + vf4*vg1 + vf5*vg0 + vf6*c12 + vf7*c11 + vf8*c10 + vf9*c9 + vf10*c8 + vf11*c7 + vf12*c6;
    t6 = vf0*vg6 + vf1*d5 + vf2*d4 + vf3*vg3 + vf4*d2 + vf5*d1 + vf6*vg0 + vf7*e12 + vf8*c11 + vf9*e10 + vf10*e9 + vf11*c8 + vf12*e7;
    t7 = vf0*vg7 + vf1*vg6 + vf2*d5 + vf3*vg4 + vf4*vg3 + vf5*d2 + vf6*vg1 + vf7*vg0 + vf8*c12 + vf9*c11 + vf10*e10 + vf11*c9 + vf12*c8;
    t8 = vf0*vg8 + vf1*d7 + vf2*d6 + vf3*d5 + vf4*d4 + vf5*d3 + vf6*d2 + vf7*d1 + vf8*vg0 + vf9*e12 + vf10*e11 + vf11*e10 + vf12*e9;
    t9 = vf0*vg9 + vf1*vg8 + vf2*d7 + vf3*vg6 + vf4*d5 + vf5*d4 + vf6*vg3 + vf7*d2 + vf8*vg1 + vf9*vg0 + vf10*e12 + vf11*c11 + vf12*e10;
    t10 = vf0*vg10 + vf1*vg9 + vf2*vg8 + vf3*vg7 + vf4*vg6 + vf5*d5 + vf6*vg4 + vf7*vg3 + vf8*vg2 + vf9*vg1 + vf10*vg0 + vf11*c12 + vf12*c11;
    t11 = vf0*vg11 + vf1*d10 + vf2*d9 + vf3*vg8 + vf4*d7 + vf5*d6 + vf6*d5 + vf7*d4 + vf8*vg3 + vf9*d2 + vf10*d1 + vf11*vg0 + vf12*e12;
    t12 = vf0*vg12 + vf1*vg11 + vf2*d10 + vf3*vg9 + vf4*vg8 + vf5*d7 + vf6*vg6 + vf7*d5 + vf8*vg4 + vf9*vg3 + vf10*d2 + vf11*vg1 + vf12*vg0;
    k = (t0 * INV20 + MAGIC) - MAGIC; t0 -= k * R20; t1 += k; k = (t1 * INV20 + MAGIC) - MAGIC; t1 -= k * R20; t2 += k; k = (t2 * INV19 + MAGIC) - MAGIC; t2 -= k * R19; t3 += k; k = (t3 * INV20 + MAGIC) - MAGIC; t3 -= k * R20; t4 += k; k = (t4 * INV20 + MAGIC) - MAGIC; t4 -= k * R20; t5 += k; k = (t5 * INV19 + MAGIC) - MAGIC; t5 -= k * R19; t6 += k; k = (t6 * INV20 + MAGIC) - MAGIC; t6 -= k * R20; t7 += k; k = (t7 * INV19 + MAGIC) - MAGIC; t7 -= k * R19; t8 += k; k = (t8 * INV20 + MAGIC) - MAGIC; t8 -= k * R20; t9 += k; k = (t9 * INV20 + MAGIC) - MAGIC; t9 -= k * R20; t10 += k; k = (t10 * INV19 + MAGIC) - MAGIC; t10 -= k * R19; t11 += k; k = (t11 * INV20 + MAGIC) - MAGIC; t11 -= k * R20; t12 += k; k = (t12 * INV19 + MAGIC) - MAGIC; t12 -= k * R19; t0 += 19 * k;
    k = (t0 * INV20 + MAGIC) - MAGIC;
    rZ[0] = t0 - k * R20; rZ[1] = t1 + k; rZ[2] = t2; rZ[3] = t3; rZ[4] = t4; rZ[5] = t5; rZ[6] = t6; rZ[7] = t7; rZ[8] = t8; rZ[9] = t9; rZ[10] = t10; rZ[11] = t11; rZ[12] = t12;
}
const WRITTEN_OUT = typeof HermesInternal === "object" && HermesInternal !== null;
const pdouble = WRITTEN_OUT ? pdoubleWritten : pdoubleCalled, padd = WRITTEN_OUT ? paddWritten : paddCalled;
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
const cMask = fe();
/**
 * The encoding of a point that a secret scalar produced. Its z says something
 * about that scalar, so the walk, whose time depends on what it inverts, is
 * never given z itself. It is given z times a mask: 255 secret bits that are
 * as good as random and independent of the scalar. The product is then spread
 * evenly over the field whatever z is, and its inverse times the mask is the
 * inverse of z. A product of zero, or a walk that does not finish, takes the
 * fixed chain of squarings.
 */
function pcompressMasked(out, at, p, mask, maskAt) {
    funpack(cMask, mask, maskAt);
    fmul(cZ, p.Z, cMask);
    fpack(walked, 0, cZ);
    let any = 0;
    for (let i = 0; i < 32; i++) any |= walked[i];
    if (any === 0 || walk(walked, true) < 0) finv(cZ, p.Z);
    else { walkedInverse(cZ); fmul(cZ, cZ, cMask); }
    fmul(cX, p.X, cZ);
    fmul(cY, p.Y, cZ);
    fpack(out, at, cY);
    out[at + 31] ^= fodd(cX) << 7;
    walked.fill(0); cMask.fill(0); jD.fill(0); jE.fill(0); jF.fill(0); jG.fill(0);
}

// Tables of a point's multiples, for the base point and for keys that
// signatures are checked against. A chain holds S^i * P for consecutive i,
// four field elements each, where S is two to the power of the spacing; a
// table row holds j times one chain entry for j from 1 to 8, as affine
// (y + x, y - x, 2dxy) in 32-bit integers. Every point here is public.
const mP = point(), mQ = point(), mThree = point(), mFive = point(), mPlus = fe(), mMinus = fe(), mT2d = fe();
function readChain(p, chain, index) {
    const at = 52 * index;
    for (let k = 0; k < 13; k++) { p.X[k] = chain[at + k]; p.Y[k] = chain[at + 13 + k]; p.Z[k] = chain[at + 26 + k]; p.T[k] = chain[at + 39 + k]; }
}
/** Start a chain of `length` entries at the affine point (x, y). */
function startChain(x, y, length) {
    const chain = new Float64Array(52 * length);
    chain.set(x, 0); chain.set(y, 13); chain[26] = 1;
    fmul(mP.T, x, y);
    chain.set(mP.T, 39);
    return chain;
}
/** Fill entries from + 1 to `to`: each is the one before it doubled `spacing` times. */
function extendChain(chain, from, to, spacing) {
    readChain(mP, chain, from);
    for (let i = from + 1; i <= to; i++) {
        for (let k = 0; k < spacing; k++) pdouble(mP, mP, k < spacing - 1);
        chain.set(mP.X, 52 * i); chain.set(mP.Y, 52 * i + 13); chain.set(mP.Z, 52 * i + 26); chain.set(mP.T, 52 * i + 39);
    }
}
/** Write the table rows for the listed chain entries, with one inversion for all of their points. */
function fillRows(table, chain, rows) {
    const count = 8 * rows.length;
    const xs = new Float64Array(13 * count), ys = new Float64Array(13 * count), zs = new Float64Array(13 * count);
    const keep = (index, from) => { xs.set(from.X, 13 * index); ys.set(from.Y, 13 * index); zs.set(from.Z, 13 * index); };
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
    settle(table, xs, ys, zs, count, k => (8 * rows[k >> 3] + (k & 7)) * 39);
}
/** Write `count` projective points as affine table entries at the places given, with one inversion for all. */
function settle(table, xs, ys, zs, count, place) {
    const before = new Float64Array(13 * count);
    const running = fe(), inverse = fe(), x = fe(), y = fe(), z = fe();
    fone(running);
    for (let k = 0; k < count; k++) { before.set(running, 13 * k); fmul(running, running, zs.subarray(13 * k, 13 * k + 13)); }
    finvPublic(running, running);
    for (let k = count - 1; k >= 0; k--) {
        const from = 13 * k, to = place(k);
        for (let i = 0; i < 13; i++) { z[i] = zs[from + i]; x[i] = xs[from + i]; y[i] = ys[from + i]; inverse[i] = before[from + i]; }
        fmul(inverse, running, inverse);
        fmul(running, running, z);
        fmul(x, x, inverse); fmul(y, y, inverse);
        fmul(mT2d, x, y); fmul(mT2d, mT2d, D2);
        for (let i = 0; i < 13; i++) {
            table[to + i] = y[i] + x[i];
            table[to + 13 + i] = y[i] - x[i];
            table[to + 26 + i] = mT2d[i];
        }
    }
}
// The base point's table: 32 rows, one for each byte of a scalar. Built on first use.
let baseTable = null;
function baseMultiples() {
    if (baseTable !== null) return baseTable;
    const chain = startChain(BX, BY, 32), table = new Int32Array(39 * 256);
    extendChain(chain, 0, 31, 8);
    fillRows(table, chain, Array.from({ length: 32 }, (_, i) => i));
    return baseTable = table;
}

const digits = new Int8Array(64);
const sPlus = fe(), sMinus = fe(), sT2d = fe();
// The base point's table again, for secret digits: each entry is 21 doubles,
// a field element's limbs two to a double and the last alone.
let baseBlend = null;
function baseBlended() {
    if (baseBlend !== null) return baseBlend;
    const table = baseMultiples(), blend = new Float64Array(21 * 256);
    for (let entry = 0; entry < 256; entry++) {
        for (let field = 0; field < 3; field++) {
            const from = 39 * entry + 13 * field, to = 21 * entry + 7 * field;
            for (let k = 0; k < 6; k++) blend[to + k] = table[from + 2 * k] + table[from + 2 * k + 1] * LIMB_RADIX[2 * k];
            blend[to + 6] = table[from + 12];
        }
    }
    return baseBlend = blend;
}
/**
 * Read digit * 256^row * B without indexing by the digit and without a branch
 * on it. Every candidate is multiplied by one or by zero and the eight are
 * added, so the work is the same whichever is kept; a negative digit swaps
 * and negates by multiplying as well. These are the multiplications the field
 * itself is made of, and nothing here asks more of them than the field does.
 * Two limbs travel in each double, which makes 21 sums where the limbs alone
 * would make 39.
 */
function selectBase(t, row, digit) {
    const negative = digit >>> 31, magnitude = (digit ^ -negative) + negative, at = row * 168;
    const f1 = ((magnitude ^ 1) - 1) >>> 31, f2 = ((magnitude ^ 2) - 1) >>> 31, f3 = ((magnitude ^ 3) - 1) >>> 31, f4 = ((magnitude ^ 4) - 1) >>> 31,
        f5 = ((magnitude ^ 5) - 1) >>> 31, f6 = ((magnitude ^ 6) - 1) >>> 31, f7 = ((magnitude ^ 7) - 1) >>> 31, f8 = ((magnitude ^ 8) - 1) >>> 31;
    const zero = (magnitude - 1) >>> 31, sign = 1 - 2 * negative;
    let p0 = t[at + 0] * f1 + t[at + 21] * f2 + t[at + 42] * f3 + t[at + 63] * f4 + t[at + 84] * f5 + t[at + 105] * f6 + t[at + 126] * f7 + t[at + 147] * f8;
    let p1 = t[at + 1] * f1 + t[at + 22] * f2 + t[at + 43] * f3 + t[at + 64] * f4 + t[at + 85] * f5 + t[at + 106] * f6 + t[at + 127] * f7 + t[at + 148] * f8;
    let p2 = t[at + 2] * f1 + t[at + 23] * f2 + t[at + 44] * f3 + t[at + 65] * f4 + t[at + 86] * f5 + t[at + 107] * f6 + t[at + 128] * f7 + t[at + 149] * f8;
    let p3 = t[at + 3] * f1 + t[at + 24] * f2 + t[at + 45] * f3 + t[at + 66] * f4 + t[at + 87] * f5 + t[at + 108] * f6 + t[at + 129] * f7 + t[at + 150] * f8;
    let p4 = t[at + 4] * f1 + t[at + 25] * f2 + t[at + 46] * f3 + t[at + 67] * f4 + t[at + 88] * f5 + t[at + 109] * f6 + t[at + 130] * f7 + t[at + 151] * f8;
    let p5 = t[at + 5] * f1 + t[at + 26] * f2 + t[at + 47] * f3 + t[at + 68] * f4 + t[at + 89] * f5 + t[at + 110] * f6 + t[at + 131] * f7 + t[at + 152] * f8;
    let p6 = t[at + 6] * f1 + t[at + 27] * f2 + t[at + 48] * f3 + t[at + 69] * f4 + t[at + 90] * f5 + t[at + 111] * f6 + t[at + 132] * f7 + t[at + 153] * f8;
    let m0 = t[at + 7] * f1 + t[at + 28] * f2 + t[at + 49] * f3 + t[at + 70] * f4 + t[at + 91] * f5 + t[at + 112] * f6 + t[at + 133] * f7 + t[at + 154] * f8;
    let m1 = t[at + 8] * f1 + t[at + 29] * f2 + t[at + 50] * f3 + t[at + 71] * f4 + t[at + 92] * f5 + t[at + 113] * f6 + t[at + 134] * f7 + t[at + 155] * f8;
    let m2 = t[at + 9] * f1 + t[at + 30] * f2 + t[at + 51] * f3 + t[at + 72] * f4 + t[at + 93] * f5 + t[at + 114] * f6 + t[at + 135] * f7 + t[at + 156] * f8;
    let m3 = t[at + 10] * f1 + t[at + 31] * f2 + t[at + 52] * f3 + t[at + 73] * f4 + t[at + 94] * f5 + t[at + 115] * f6 + t[at + 136] * f7 + t[at + 157] * f8;
    let m4 = t[at + 11] * f1 + t[at + 32] * f2 + t[at + 53] * f3 + t[at + 74] * f4 + t[at + 95] * f5 + t[at + 116] * f6 + t[at + 137] * f7 + t[at + 158] * f8;
    let m5 = t[at + 12] * f1 + t[at + 33] * f2 + t[at + 54] * f3 + t[at + 75] * f4 + t[at + 96] * f5 + t[at + 117] * f6 + t[at + 138] * f7 + t[at + 159] * f8;
    let m6 = t[at + 13] * f1 + t[at + 34] * f2 + t[at + 55] * f3 + t[at + 76] * f4 + t[at + 97] * f5 + t[at + 118] * f6 + t[at + 139] * f7 + t[at + 160] * f8;
    let q0 = sign * (t[at + 14] * f1 + t[at + 35] * f2 + t[at + 56] * f3 + t[at + 77] * f4 + t[at + 98] * f5 + t[at + 119] * f6 + t[at + 140] * f7 + t[at + 161] * f8);
    let q1 = sign * (t[at + 15] * f1 + t[at + 36] * f2 + t[at + 57] * f3 + t[at + 78] * f4 + t[at + 99] * f5 + t[at + 120] * f6 + t[at + 141] * f7 + t[at + 162] * f8);
    let q2 = sign * (t[at + 16] * f1 + t[at + 37] * f2 + t[at + 58] * f3 + t[at + 79] * f4 + t[at + 100] * f5 + t[at + 121] * f6 + t[at + 142] * f7 + t[at + 163] * f8);
    let q3 = sign * (t[at + 17] * f1 + t[at + 38] * f2 + t[at + 59] * f3 + t[at + 80] * f4 + t[at + 101] * f5 + t[at + 122] * f6 + t[at + 143] * f7 + t[at + 164] * f8);
    let q4 = sign * (t[at + 18] * f1 + t[at + 39] * f2 + t[at + 60] * f3 + t[at + 81] * f4 + t[at + 102] * f5 + t[at + 123] * f6 + t[at + 144] * f7 + t[at + 165] * f8);
    let q5 = sign * (t[at + 19] * f1 + t[at + 40] * f2 + t[at + 61] * f3 + t[at + 82] * f4 + t[at + 103] * f5 + t[at + 124] * f6 + t[at + 145] * f7 + t[at + 166] * f8);
    let q6 = sign * (t[at + 20] * f1 + t[at + 41] * f2 + t[at + 62] * f3 + t[at + 83] * f4 + t[at + 104] * f5 + t[at + 125] * f6 + t[at + 146] * f7 + t[at + 167] * f8);
    p0 += zero; m0 += zero;
    let k;
    k = negative * (m0 - p0); p0 += k; m0 -= k;
    k = negative * (m1 - p1); p1 += k; m1 -= k;
    k = negative * (m2 - p2); p2 += k; m2 -= k;
    k = negative * (m3 - p3); p3 += k; m3 -= k;
    k = negative * (m4 - p4); p4 += k; m4 -= k;
    k = negative * (m5 - p5); p5 += k; m5 -= k;
    k = negative * (m6 - p6); p6 += k; m6 -= k;
    k = (p0 * INV20 + MAGIC) - MAGIC; sPlus[0] = p0 - k * R20; sPlus[1] = k;
    k = (p1 * INV19 + MAGIC) - MAGIC; sPlus[2] = p1 - k * R19; sPlus[3] = k;
    k = (p2 * INV20 + MAGIC) - MAGIC; sPlus[4] = p2 - k * R20; sPlus[5] = k;
    k = (p3 * INV20 + MAGIC) - MAGIC; sPlus[6] = p3 - k * R20; sPlus[7] = k;
    k = (p4 * INV20 + MAGIC) - MAGIC; sPlus[8] = p4 - k * R20; sPlus[9] = k;
    k = (p5 * INV19 + MAGIC) - MAGIC; sPlus[10] = p5 - k * R19; sPlus[11] = k;
    sPlus[12] = p6;
    k = (m0 * INV20 + MAGIC) - MAGIC; sMinus[0] = m0 - k * R20; sMinus[1] = k;
    k = (m1 * INV19 + MAGIC) - MAGIC; sMinus[2] = m1 - k * R19; sMinus[3] = k;
    k = (m2 * INV20 + MAGIC) - MAGIC; sMinus[4] = m2 - k * R20; sMinus[5] = k;
    k = (m3 * INV20 + MAGIC) - MAGIC; sMinus[6] = m3 - k * R20; sMinus[7] = k;
    k = (m4 * INV20 + MAGIC) - MAGIC; sMinus[8] = m4 - k * R20; sMinus[9] = k;
    k = (m5 * INV19 + MAGIC) - MAGIC; sMinus[10] = m5 - k * R19; sMinus[11] = k;
    sMinus[12] = m6;
    k = (q0 * INV20 + MAGIC) - MAGIC; sT2d[0] = q0 - k * R20; sT2d[1] = k;
    k = (q1 * INV19 + MAGIC) - MAGIC; sT2d[2] = q1 - k * R19; sT2d[3] = k;
    k = (q2 * INV20 + MAGIC) - MAGIC; sT2d[4] = q2 - k * R20; sT2d[5] = k;
    k = (q3 * INV20 + MAGIC) - MAGIC; sT2d[6] = q3 - k * R20; sT2d[7] = k;
    k = (q4 * INV20 + MAGIC) - MAGIC; sT2d[8] = q4 - k * R20; sT2d[9] = k;
    k = (q5 * INV19 + MAGIC) - MAGIC; sT2d[10] = q5 - k * R19; sT2d[11] = k;
    sT2d[12] = q6;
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
    const table = baseBlended();
    recode(digits, scalar, 0);
    pidentity(r);
    for (let i = 1; i < 64; i += 2) { selectBase(table, i >> 1, digits[i]); padd(r, r, sPlus, sMinus, sT2d, undefined, false); }
    for (let i = 0; i < 4; i++) pdouble(r, r, i < 3);
    for (let i = 0; i < 64; i += 2) { selectBase(table, i >> 1, digits[i]); padd(r, r, sPlus, sMinus, sT2d, undefined, false); }
}

/** r = r + digit * 256^row * P, or minus that, read straight from P's table: for public digits only. */
function addPublic(r, table, row, digit, negate) {
    if (digit === 0) return;
    const at = (8 * row + (digit < 0 ? -digit : digit) - 1) * 39;
    for (let k = 0; k < 13; k++) {
        sPlus[k] = table[at + k];
        sMinus[k] = table[at + 13 + k];
        sT2d[k] = table[at + 26 + k];
    }
    padd(r, r, sPlus, sMinus, sT2d, undefined, (digit < 0) !== negate);
}

const oddMultiples = () => Array.from({ length: 8 }, () => ({ plus: fe(), minus: fe(), z: fe(), t2d: fe() }));
const twice = point(), walker = point(), twicePlus = fe(), twiceMinus = fe(), twiceT2d = fe();
function cache(entry, p) {
    fadd(entry.plus, p.Y, p.X); fsub(entry.minus, p.Y, p.X); fcopy(entry.z, p.Z); fmul(entry.t2d, p.T, D2);
}
/** p, 3p, 5p and so on to 15p, each ready to be added. */
function oddOf(entries, p) {
    pdouble(twice, p);
    fadd(twicePlus, twice.Y, twice.X); fsub(twiceMinus, twice.Y, twice.X); fmul(twiceT2d, twice.T, D2);
    fcopy(walker.X, p.X); fcopy(walker.Y, p.Y); fcopy(walker.Z, p.Z); fcopy(walker.T, p.T);
    cache(entries[0], walker);
    for (let i = 1; i < 8; i++) {
        padd(walker, walker, twicePlus, twiceMinus, twiceT2d, twice.Z, false);
        cache(entries[i], walker);
    }
}

// The odd multiples of the base point to 127 times, and of 2^128 times the
// base point, as affine table entries. Built on first use.
let oddBase = null;
function oddBaseMultiples() {
    if (oddBase !== null) return oddBase;
    const table = new Int32Array(128 * 39);
    const xs = new Float64Array(13 * 128), ys = new Float64Array(13 * 128), zs = new Float64Array(13 * 128);
    fcopy(mP.X, BX); fcopy(mP.Y, BY); fone(mP.Z); fmul(mP.T, BX, BY);
    for (let half = 0; half < 2; half++) {
        if (half === 1) for (let k = 0; k < 128; k++) pdouble(mP, mP, k < 127);
        pdouble(mQ, mP);
        fadd(mPlus, mQ.Y, mQ.X); fsub(mMinus, mQ.Y, mQ.X); fmul(mT2d, mQ.T, D2);
        fcopy(mThree.X, mP.X); fcopy(mThree.Y, mP.Y); fcopy(mThree.Z, mP.Z); fcopy(mThree.T, mP.T);
        for (let j = 0; j < 64; j++) {
            if (j > 0) padd(mThree, mThree, mPlus, mMinus, mT2d, mQ.Z, false);
            const at = 13 * (64 * half + j);
            xs.set(mThree.X, at); ys.set(mThree.Y, at); zs.set(mThree.Z, at);
        }
    }
    settle(table, xs, ys, zs, 128, k => 39 * k);
    return oddBase = table;
}

/** Signed odd digits of at most `most` for the `length` bytes at `at`, lowest first, with zeros between them. */
const SLID = 257;
function slide(out, bytes, at, length, most) {
    const bits = 8 * length, end = bits + 1;
    for (let i = 0; i < bits; i++) out[i] = 1 & (bytes[at + (i >> 3)] >> (i & 7));
    for (let i = bits; i < SLID; i++) out[i] = 0;
    for (let i = 0; i < end; i++) {
        if (out[i] === 0) continue;
        for (let b = 1; b <= 7 && i + b < end; b++) {
            if (out[i + b] === 0) continue;
            const shifted = out[i + b] << b;
            if (out[i] + shifted <= most) { out[i] += shifted; out[i + b] = 0; }
            else if (out[i] - shifted >= -most) {
                out[i] -= shifted;
                for (let k = i + b; k < end; k++) {
                    if (out[k] === 0) { out[k] = 1; break; }
                    out[k] = 0;
                }
            } else break;
        }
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
const work = point(), keyPoint = point(), noncePoint = point();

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
    pcompressMasked(publicKey, 0, work, hash, 32);
    scrub();
}
/** Clear everything a signature or key expansion leaves in shared scratch. */
function scrub() {
    hash.fill(0); nonce.fill(0); wide.fill(0); folded.fill(0); nonceLimbs.fill(0); digits.fill(0);
    block512.fill(0); state512.fill(0);
    sPlus.fill(0); sMinus.fill(0); sT2d.fill(0);
}
function signInto(out, scalar, prefix, publicKey, message) {
    digest512(hash, prefix, message);
    sload(hash, 0, 64, 25);
    sreduce(25);
    for (let i = 0; i < 13; i++) nonceLimbs[i] = wide[i];
    sstore(nonce, 0, wide);
    scalarBase(work, nonce);
    pcompressMasked(encoded, 0, work, hash, 0);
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
// ---- Two short scalars in place of the challenge ---------------------------

// A check asks whether S*B - k*A - R is the neutral point, and the cost of
// asking is the 253 doublings that carry k. For an odd u, that point is
// neutral exactly when u times it is: u is prime to the order of every point
// on the curve, which divides eight times the group order. And when v is
// u*k modulo eight times the group order, u times the point is
// (u*S)*B - v*A - u*R with nothing left over, whatever part of small order
// the key has. Euclid's algorithm on eight times the group order and k passes
// through pairs (u, v) of about 128 bits each, and of two neighbouring pairs
// at least one has an odd u. With u*S cut in two at bit 128 and the base
// point's multiples from there in a table, four scalars of half the length
// share 128 doublings.
const EIGHT_ORDERS = new Float64Array(13);
for (let i = 0; i < 6; i++) EIGHT_ORDERS[i] = 8 * DELTA[i];
EIGHT_ORDERS[12] = 8;
scarry(EIGHT_ORDERS, 13);
const eA = new Float64Array(13), eB = new Float64Array(13), eC = new Float64Array(13), eD = new Float64Array(13);
const shortU = new Float64Array(13), shortV = new Float64Array(13);
/**
 * Leave |u| in shortU and v in shortV for the challenge k, thirteen canonical
 * limbs, and return whether u is negative. Remainders are r and the numbers
 * that multiply k to give them are t, whose signs alternate. A quotient is
 * guessed from the leading limbs, never above the true one, and the division
 * step repeats until the remainder is below the divisor.
 */
function shorten(k) {
    let r0 = eA, r1 = eB, t0 = eC, t1 = eD, negative = false, n = 12;
    for (let i = 0; i < 13; i++) { r0[i] = EIGHT_ORDERS[i]; r1[i] = k[i]; t0[i] = 0; t1[i] = 0; }
    t1[0] = 1;
    for (;;) {
        let m = 12;
        while (m > 6 && r1[m] === 0) m--;
        if (m === 6 && r1[6] < 4) break;
        for (;;) {
            while (n > 0 && r0[n] === 0) n--;
            if (n < m) break;
            let q, shift = 0;
            if (n === m) {
                let i = n;
                while (i > 0 && r0[i] === r1[i]) i--;
                if (r0[i] < r1[i]) break;
                q = Math.floor((r0[n] * SR + r0[n - 1]) / (r1[n] * SR + r1[n - 1] + 1));
                if (q === 0) q = 1;
            } else {
                q = Math.floor((r0[n] * SR + r0[n - 1]) / (r1[m] + 1));
                if (q >= SR) q = SR - 1;
                shift = n - m - 1;
            }
            let c = 0;
            for (let i = 0; i <= m; i++) { const v = r0[i + shift] - q * r1[i] + c; c = Math.floor(v * SINV); r0[i + shift] = v - c * SR; }
            for (let i = m + shift + 1; c !== 0; i++) { const v = r0[i] + c; c = Math.floor(v * SINV); r0[i] = v - c * SR; }
            for (let i = 0; i + shift < 13; i++) { const v = t0[i + shift] + q * t1[i] + c; c = Math.floor(v * SINV); t0[i + shift] = v - c * SR; }
        }
        let t = r0; r0 = r1; r1 = t;
        t = t0; t0 = t1; t1 = t;
        negative = !negative;
        n = m;
    }
    if ((t1[0] & 1) === 0) { t1 = t0; r1 = r0; negative = !negative; }
    for (let i = 0; i < 13; i++) { shortU[i] = t1[i]; shortV[i] = r1[i]; }
    return negative;
}

const slidKey = new Int8Array(SLID), slidNonce = new Int8Array(SLID), slidLow = new Int8Array(SLID), slidHigh = new Int8Array(SLID);
const keyMultiples = oddMultiples(), nonceMultiples = oddMultiples();
const signatureLimbs = new Float64Array(13), scalarBytes = new Uint8Array(32);
function bytesUsed(bytes) {
    let length = 32;
    while (length > 1 && bytes[length - 1] === 0) length--;
    return length;
}
/** r = r + digit * P for an odd digit, from P's table of odd multiples at `at`. */
function addOdd(r, table, at, digit) {
    at += 39 * ((digit < 0 ? -digit : digit) >> 1);
    for (let k = 0; k < 13; k++) {
        sPlus[k] = table[at + k];
        sMinus[k] = table[at + 13 + k];
        sT2d[k] = table[at + 26 + k];
    }
    padd(r, r, sPlus, sMinus, sT2d, undefined, digit < 0);
}
/** Whether 32 bytes hold a y coordinate below the prime, the sign bit aside. */
function belowPrime(bytes, at) {
    if ((bytes[at + 31] & 127) !== 127) return true;
    for (let i = 1; i < 31; i++) if (bytes[at + i] !== 255) return true;
    return bytes[at] < 237;
}
/**
 * The validator's rule: S below the group order, neither the key nor R of
 * small order, and R equal byte for byte to the encoding of S*B - k*A. R's
 * bytes are that encoding exactly when they are the one encoding of a point
 * and the point is S*B - k*A, which is what is checked here.
 */
function verifyBytes(publicKey, signature, message) {
    if (!scalarBelowOrder(signature, 32)) return false;
    if (smallOrder(publicKey, 0) || smallOrder(signature, 0)) return false;
    if (!belowPrime(signature, 0)) return false;
    if (!decompress(keyPoint.X, keyPoint.Y, publicKey, 0)) return false;
    if (!decompress(noncePoint.X, noncePoint.Y, signature, 0)) return false;
    encoded.set(signature.subarray(0, 32));
    digest512(hash, encoded, publicKey, message);
    sload(hash, 0, 64, 25);
    sreduce(25);
    const negative = shorten(wide);
    sload(signature, 32, 32, 13);
    for (let i = 0; i < 13; i++) signatureLimbs[i] = wide[i];
    wide.fill(0);
    for (let i = 0; i < 13; i++) {
        const u = shortU[i];
        if (u !== 0) for (let j = 0; j < 13; j++) wide[i + j] += u * signatureLimbs[j];
    }
    sreduce(26);
    sstore(scalarBytes, 0, wide);
    slide(slidLow, scalarBytes, 0, 16, 127);
    slide(slidHigh, scalarBytes, 16, 16, 127);
    sstore(scalarBytes, 0, shortU);
    slide(slidNonce, scalarBytes, 0, bytesUsed(scalarBytes), 15);
    sstore(scalarBytes, 0, shortV);
    slide(slidKey, scalarBytes, 0, bytesUsed(scalarBytes), 15);
    fone(keyPoint.Z); fmul(keyPoint.T, keyPoint.X, keyPoint.Y);
    fone(noncePoint.Z); fmul(noncePoint.T, noncePoint.X, noncePoint.Y);
    oddOf(keyMultiples, keyPoint);
    oddOf(nonceMultiples, noncePoint);
    const base = oddBaseMultiples();
    let i = SLID - 1;
    while (i > 0 && (slidKey[i] | slidNonce[i] | slidLow[i] | slidHigh[i]) === 0) i--;
    pidentity(work);
    for (; i >= 0; i--) {
        const key = slidKey[i], nonce = slidNonce[i], low = slidLow[i], high = slidHigh[i];
        pdouble(work, work, (key | nonce | low | high) === 0);
        if (key !== 0) {
            const entry = keyMultiples[(key < 0 ? -key : key) >> 1];
            padd(work, work, entry.plus, entry.minus, entry.t2d, entry.z, (key > 0) !== negative);
        }
        if (nonce !== 0) {
            const entry = nonceMultiples[(nonce < 0 ? -nonce : nonce) >> 1];
            padd(work, work, entry.plus, entry.minus, entry.t2d, entry.z, nonce > 0);
        }
        if (low !== 0) addOdd(work, base, 0, low);
        if (high !== 0) addOdd(work, base, 64 * 39, high);
    }
    fsub(tA, work.Y, work.Z);
    return fzero(work.X) && fzero(tA);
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
    const chain = startChain(keyPoint.X, keyPoint.Y, 16), table = new Int32Array(39 * 128);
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
 * small and is completed after five checks, to 20 KB. Results are those of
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
        for (let i = 0; i < 13; i++) row.v[i] = -wT[i];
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

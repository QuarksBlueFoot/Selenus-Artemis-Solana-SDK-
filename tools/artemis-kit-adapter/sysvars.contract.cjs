"use strict";
// Sysvars: Kit's records and refusals, the readers that work in place, epoch
// and rent arithmetic, the stake activation walk, and the fetchers over a
// stand-in RPC. Nothing here needs Node, so the file runs on Hermes as it is;
// upstream.contract.mjs runs the codecs against Kit's @solana/sysvars.
// The fixed answers below come from outside this module: the stake cases from
// solana-stake-interface 5.1.1's walk compiled from its source, the epoch
// cases from a port of solana-epoch-schedule 3.4.0 checked against the crate,
// and the rent cases from solana-rent 4.5.0's try_minimum_balance compiled
// from its source.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
    ARTEMIS_SYSVAR_ADDRESSES, artemisSysvarCodec, readArtemisSlotHistory, readArtemisSlotHashes, readArtemisStakeHistory,
    artemisEpochSchedule, artemisRentExemptMinimum, artemisStakeActivation, fetchArtemisSysvar, fetchArtemisSysvars, fetchArtemisStakeActivations
} = require("./sysvars-core.js");
const { ARTEMIS_SOLANA_ERROR_CODES: CODES, isArtemisSolanaError } = require("./errors-core.js");
const { createArtemisTextCodec } = require("./text-core.js");
const { encodeArtemisAddress } = require("./address-core.js");

const U64_MAX = 0xffffffffffffffffn, U128_MAX = (1n << 128n) - 1n;
const big = value => value === "MAX" ? U64_MAX : BigInt(value);
const base64 = createArtemisTextCodec("base64");
const hex = text => Uint8Array.from(text.match(/../g), pair => parseInt(pair, 16));
const filled = (length, value) => new Uint8Array(length).fill(value);
function putU64(bytes, at, value) {
    for (let i = 0; i < 8; i++) bytes[at + i] = Number(value >> BigInt(8 * i) & 0xffn);
}
const u64Bytes = value => { const bytes = new Uint8Array(8); putU64(bytes, 0, value); return bytes; };
/** Two runs of bytes compared by the first place they differ: a failing deepEqual of 131,097 bytes writes its diff for minutes. */
function sameBytes(actual, expected, label) {
    assert.ok(actual instanceof Uint8Array, label);
    let at = 0;
    while (at < actual.length && at < expected.length && actual[at] === expected[at]) at++;
    assert.equal(at === actual.length && at === expected.length ? -1 : at, -1, (label || "bytes") + ": first difference at this index");
}
/** A validator for assert.throws: Kit's code, and each named field of its context. */
function refusal(code, context) {
    return error => {
        assert.ok(isArtemisSolanaError(error, code), "expected code " + code + ", got " + (error && (error.context && error.context.__code) + " " + error.message));
        for (const key of Object.keys(context || {})) assert.deepEqual(error.context[key], context[key], key);
        return true;
    };
}
const failedToDecode = (address, cause) => error => {
    refusal(CODES.ACCOUNTS__FAILED_TO_DECODE_ACCOUNT, { address })(error);
    if (cause) cause(error.cause);
    return true;
};

// ---- Records ----------------------------------------------------------------------

test("the addresses are the runtime's", () => {
    assert.deepEqual(Object.keys(ARTEMIS_SYSVAR_ADDRESSES), [
        "clock", "epochRewards", "epochSchedule", "instructions", "lastRestartSlot", "recentBlockhashes", "rent", "slotHashes", "slotHistory", "stakeHistory"
    ]);
    assert.equal(ARTEMIS_SYSVAR_ADDRESSES.clock, "SysvarC1ock11111111111111111111111111111111");
    assert.equal(ARTEMIS_SYSVAR_ADDRESSES.instructions, "Sysvar1nstructions1111111111111111111111111");
    assert.ok(Object.isFrozen(ARTEMIS_SYSVAR_ADDRESSES));
    assert.throws(() => artemisSysvarCodec("instructions"), RangeError);
    assert.throws(() => artemisSysvarCodec("toString"), RangeError);
    assert.equal(artemisSysvarCodec("clock"), artemisSysvarCodec("clock"));
});

test("the clock, with Kit's field order and signed timestamps", () => {
    const codec = artemisSysvarCodec("clock");
    const bytes = new Uint8Array(40);
    putU64(bytes, 0, 1n); putU64(bytes, 8, BigInt.asUintN(64, -10n)); putU64(bytes, 16, 2n); putU64(bytes, 24, 3n); putU64(bytes, 32, BigInt.asUintN(64, -20000n));
    const clock = codec.decode(bytes);
    assert.deepEqual(clock, { slot: 1n, epochStartTimestamp: -10n, epoch: 2n, leaderScheduleEpoch: 3n, unixTimestamp: -20000n });
    assert.deepEqual(Object.keys(clock), ["slot", "epochStartTimestamp", "epoch", "leaderScheduleEpoch", "unixTimestamp"]);
    assert.deepEqual(codec.encode(clock), bytes);
    assert.equal(codec.fixedSize, 40);
    assert.deepEqual(codec.decode(filled(40, 255)), { slot: U64_MAX, epochStartTimestamp: -1n, epoch: U64_MAX, leaderScheduleEpoch: U64_MAX, unixTimestamp: -1n });
    // read honours the offset and answers the next one; bytes after the record are left alone.
    const shifted = new Uint8Array(48);
    shifted.set(bytes, 3);
    assert.deepEqual(codec.read(shifted, 3), [clock, 43]);
    assert.deepEqual(codec.decode(shifted.subarray(3)), clock);
    // write needs the room, and a number field may be a number.
    const room = new Uint8Array(41);
    assert.equal(codec.write({ ...clock, slot: 1 }, room, 1), 41);
    assert.deepEqual(room.subarray(1), bytes);
    assert.throws(() => codec.write(clock, new Uint8Array(39), 0), RangeError);
});

test("epoch rewards: a u128, a hash and a flag true only for 1", () => {
    const codec = artemisSysvarCodec("epochRewards");
    const rewards = {
        distributionStartingBlockHeight: 42n, numPartitions: 7n, parentBlockhash: "7yCfKTaamnrmkAfefSgsonQ6rtwCfVaxQJircWb9K4Qj",
        totalPoints: 2633948733309470433656336n, totalRewards: 9000n, distributedRewards: 100n, active: true
    };
    const bytes = codec.encode(rewards);
    assert.equal(bytes.length, 81);
    assert.deepEqual(codec.decode(bytes), rewards);
    assert.deepEqual(Object.keys(codec.decode(bytes)), Object.keys(rewards));
    const ones = codec.decode(filled(81, 255));
    assert.equal(ones.active, false);
    assert.equal(ones.totalPoints, U128_MAX);
    assert.equal(ones.totalRewards, U64_MAX);
    assert.equal(ones.parentBlockhash, "JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG");
    assert.equal(codec.decode(new Uint8Array(81)).parentBlockhash, "11111111111111111111111111111111");
    for (const flag of [0, 2, 7]) {
        const copy = bytes.slice();
        copy[80] = flag;
        assert.equal(codec.decode(copy).active, false);
    }
    // Byte 48 is the low byte of the points and byte 56 the low byte of their high half.
    const points = new Uint8Array(81);
    points[48] = 1;
    assert.equal(codec.decode(points).totalPoints, 1n);
    points[48] = 0; points[56] = 1;
    assert.equal(codec.decode(points).totalPoints, 1n << 64n);
});

test("the epoch schedule, the last restart slot and the rent", () => {
    // Devnet's schedule account, which still holds its genesis epochs.
    const schedule = artemisSysvarCodec("epochSchedule").decode(hex("002000000000000000200000000000000000000000000000000000000000000000"));
    assert.deepEqual(schedule, { slotsPerEpoch: 8192n, leaderScheduleSlotOffset: 8192n, warmup: false, firstNormalEpoch: 0n, firstNormalSlot: 0n });
    const warm = hex("0020000000000000" + "0020000000000000" + "01" + "00".repeat(16));
    assert.equal(artemisSysvarCodec("epochSchedule").decode(warm).warmup, true);
    warm[16] = 2;
    assert.equal(artemisSysvarCodec("epochSchedule").decode(warm).warmup, false);
    // Testnet's schedule, which has warmup: every field in its place, both ways.
    const testnet = hex("8097060000000000" + "8097060000000000" + "01" + "0e00000000000000" + "e0ff070000000000");
    const testnetSchedule = { slotsPerEpoch: 432000n, leaderScheduleSlotOffset: 432000n, warmup: true, firstNormalEpoch: 14n, firstNormalSlot: 524256n };
    assert.deepEqual(artemisSysvarCodec("epochSchedule").decode(testnet), testnetSchedule);
    assert.deepEqual(artemisSysvarCodec("epochSchedule").encode(testnetSchedule), testnet);
    assert.deepEqual(artemisSysvarCodec("epochSchedule").read(Uint8Array.of(7, ...testnet), 1), [testnetSchedule, 34]);
    assert.deepEqual(artemisSysvarCodec("lastRestartSlot").decode(u64Bytes(482932252n)), { lastRestartSlot: 482932252n });
    // The rent every public cluster holds: 2,575 lamports a byte, a threshold of 1 and half burned.
    const live = base64.encode("DwoAAAAAAAAAAAAAAADwPzI=");
    const rent = artemisSysvarCodec("rent").decode(live);
    assert.deepEqual(rent, { lamportsPerByteYear: 2575n, exemptionThreshold: 1, burnPercent: 50 });
    assert.deepEqual(Object.keys(rent), ["lamportsPerByteYear", "exemptionThreshold", "burnPercent"]);
    assert.deepEqual(artemisSysvarCodec("rent").encode(rent), live);
    // Kit's own vector: a subnormal threshold survives.
    const subnormal = new Uint8Array(17);
    subnormal.set([0, 225, 245, 5, 0, 0, 0, 0], 8);
    assert.equal(artemisSysvarCodec("rent").decode(subnormal).exemptionThreshold, 4.94065646e-316);
    // -0 is kept and a threshold given as text is read as a number, as Kit's f64 encoder does.
    assert.ok(Object.is(artemisSysvarCodec("rent").decode(artemisSysvarCodec("rent").encode({ ...rent, exemptionThreshold: -0 })).exemptionThreshold, -0));
    assert.equal(artemisSysvarCodec("rent").decode(artemisSysvarCodec("rent").encode({ ...rent, exemptionThreshold: "2" })).exemptionThreshold, 2);
});

test("the three lists, behind a u64 count, with bytes after the last entry allowed", () => {
    const hashes = [{ slot: 9n, hash: "7yCfKTaamnrmkAfefSgsonQ6rtwCfVaxQJircWb9K4Qj" }, { slot: 8n, hash: "11111111111111111111111111111111" }];
    const slotHashes = artemisSysvarCodec("slotHashes");
    const encoded = slotHashes.encode(hashes);
    assert.equal(encoded.length, 8 + 2 * 40);
    assert.equal(slotHashes.getSizeFromValue(hashes), 88);
    assert.equal(slotHashes.maxSize, undefined);
    const padded = new Uint8Array(20488);
    padded.set(encoded);
    assert.deepEqual(slotHashes.decode(padded), hashes);
    assert.deepEqual(slotHashes.read(padded, 0), [hashes, 88]);
    assert.deepEqual(Object.keys(slotHashes.decode(padded)[0]), ["slot", "hash"]);
    const blockhashes = [{ blockhash: "JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG", feeCalculator: { lamportsPerSignature: 5000n } }];
    const recent = artemisSysvarCodec("recentBlockhashes");
    assert.deepEqual(recent.decode(recent.encode(blockhashes)), blockhashes);
    assert.equal(recent.encode(blockhashes).length, 48);
    const history = [{ epoch: 1236n, stakeHistory: { effective: 415898724874982078n, activating: 3n, deactivating: 4n } }];
    const stake = artemisSysvarCodec("stakeHistory");
    assert.deepEqual(stake.decode(stake.encode(history)), history);
    assert.deepEqual(Object.keys(stake.decode(stake.encode(history))[0].stakeHistory), ["effective", "activating", "deactivating"]);
    // Nothing left for the count is an empty list; so is a count of 0 with bytes after it.
    for (const codec of [slotHashes, recent, stake]) {
        assert.deepEqual(codec.decode(new Uint8Array(0)), []);
        assert.deepEqual(codec.decode(new Uint8Array(15)), []);
        assert.deepEqual(codec.read(new Uint8Array(4), 4), [[], 4]);
        assert.deepEqual(codec.encode([]), new Uint8Array(8));
    }
});

test("slot history: a tag, 16,384 words, the count of bits and the next slot", () => {
    const codec = artemisSysvarCodec("slotHistory");
    const bits = new Array(16384).fill(0n);
    bits[0] = 1n; bits[16383] = 1n << 63n;
    const bytes = codec.encode({ bits, nextSlot: 12n });
    assert.equal(bytes.length, 131097);
    assert.deepEqual(Array.from(bytes.subarray(0, 9)), [1, 0, 64, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(Array.from(bytes.subarray(131081, 131089)), [0, 0, 16, 0, 0, 0, 0, 0]);
    const back = codec.decode(bytes);
    assert.equal(back.nextSlot, 12n);
    assert.equal(back.bits.length, 16384);
    assert.equal(back.bits[16383], 1n << 63n);
    assert.equal(codec.fixedSize, 131097);
    // Words and the next slot may be numbers, as Kit's u64 encoder takes them.
    sameBytes(codec.encode({ bits: bits.map(Number), nextSlot: 12 }), bytes, "numbers");
    // Every word in its place and in its byte order, both ways.
    const words = Array.from({ length: 16384 }, (_, i) => (BigInt(i) << 48n) | (0x0123456789abn ^ BigInt(i * 7919)));
    const wordBytes = codec.encode({ bits: words, nextSlot: (1n << 63n) + 5n });
    for (const i of [0, 1, 255, 8191, 16383]) {
        let word = 0n;
        for (let j = 7; j >= 0; j--) word = word << 8n | BigInt(wordBytes[9 + 8 * i + j]);
        assert.equal(word, words[i], "word " + i);
    }
    const wordsBack = codec.decode(wordBytes);
    for (let i = 0; i < 16384; i++) if (wordsBack.bits[i] !== words[i]) assert.equal(wordsBack.bits[i], words[i], "word " + i);
    assert.equal(wordsBack.nextSlot, (1n << 63n) + 5n);
    assert.deepEqual(Array.from(wordBytes.subarray(131089)), [5, 0, 0, 0, 0, 0, 0, 128]);
});

// ---- Kit's refusals ---------------------------------------------------------------

test("a record cut short is refused by the first field that does not fit", () => {
    const decode = (name, length) => () => artemisSysvarCodec(name).decode(new Uint8Array(length));
    assert.throws(decode("clock", 0), refusal(CODES.CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY, { codecDescription: "u64" }));
    assert.throws(decode("clock", 39), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 7, codecDescription: "i64", expected: 8 }));
    assert.throws(decode("clock", 16), refusal(CODES.CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY, { codecDescription: "u64" }));
    assert.throws(decode("rent", 16), refusal(CODES.CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY, { codecDescription: "u8" }));
    assert.throws(decode("rent", 8), refusal(CODES.CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY, { codecDescription: "f64" }));
    assert.throws(decode("rent", 7), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 7, codecDescription: "u64", expected: 8 }));
    assert.throws(decode("rent", 15), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 7, codecDescription: "f64", expected: 8 }));
    assert.throws(decode("epochSchedule", 32), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 7, codecDescription: "u64", expected: 8 }));
    assert.throws(decode("epochSchedule", 16), refusal(CODES.CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY, { codecDescription: "u8" }));
    assert.throws(decode("lastRestartSlot", 3), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 3, codecDescription: "u64", expected: 8 }));
    // A hash is read through Kit's fixed-size wrapper, which reports too few bytes even when none are left.
    assert.throws(decode("epochRewards", 16), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 0, codecDescription: "fixCodecSize", expected: 32 }));
    assert.throws(decode("epochRewards", 50), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 2, codecDescription: "u128", expected: 16 }));
    assert.throws(decode("epochRewards", 80), refusal(CODES.CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY, { codecDescription: "u8" }));
    // A record that starts past its offset.
    assert.throws(() => artemisSysvarCodec("clock").read(new Uint8Array(45), 6), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 7, codecDescription: "i64", expected: 8 }));
    assert.throws(() => artemisSysvarCodec("clock").decode([0, 1]), TypeError);
    assert.throws(() => artemisSysvarCodec("clock").decode(new Uint8Array(40), -1), RangeError);
});

test("a list cut short is refused entry by entry", () => {
    const one = u64Bytes(1n);
    assert.throws(() => artemisSysvarCodec("slotHashes").decode(one), refusal(CODES.CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY, { codecDescription: "u64" }));
    assert.throws(() => artemisSysvarCodec("stakeHistory").decode(one), refusal(CODES.CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY, { codecDescription: "u64" }));
    assert.throws(() => artemisSysvarCodec("recentBlockhashes").decode(one), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 0, codecDescription: "fixCodecSize", expected: 32 }));
    for (const name of ["slotHashes", "stakeHistory", "recentBlockhashes"]) {
        assert.throws(() => artemisSysvarCodec(name).decode(new Uint8Array(4)), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 4, codecDescription: "u64", expected: 8 }));
    }
    // A count larger than the entries fails at the first entry that is missing.
    const two = new Uint8Array(8 + 40 + 20);
    putU64(two, 0, 2n);
    assert.throws(() => artemisSysvarCodec("slotHashes").decode(two), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 12, codecDescription: "fixCodecSize", expected: 32 }));
    const most = new Uint8Array(8 + 32 + 4);
    putU64(most, 0, U64_MAX);
    assert.throws(() => artemisSysvarCodec("stakeHistory").decode(most), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 4, codecDescription: "u64", expected: 8 }));
});

test("slot history is refused in Kit's order: length, tag, words, bits", () => {
    const codec = artemisSysvarCodec("slotHistory");
    const good = codec.encode({ bits: new Array(16384).fill(0n), nextSlot: 1n });
    const name = "SysvarSlotHistoryCodec";
    const longer = new Uint8Array(131102);
    longer.set(good);
    assert.throws(() => codec.decode(longer), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 131102, codecDescription: name, expected: 131097 }));
    // The length is checked first, so a wrong tag on a wrong length is a length refusal.
    longer[0] = 0;
    assert.throws(() => codec.decode(longer), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 131102 }));
    // Kit checks the whole array, so with an offset the record runs out of bytes.
    const shifted = new Uint8Array(131098);
    shifted.set(good, 1);
    assert.throws(() => codec.read(shifted, 1), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 131098 }));
    assert.throws(() => codec.read(good, 1), refusal(CODES.CODECS__ENUM_DISCRIMINATOR_OUT_OF_RANGE, { discriminator: 0 }));
    for (const tag of [0, 2]) {
        const bad = good.slice();
        bad[0] = tag;
        assert.throws(() => codec.decode(bad), refusal(CODES.CODECS__ENUM_DISCRIMINATOR_OUT_OF_RANGE, { discriminator: tag, formattedValidDiscriminators: "1", validDiscriminators: [1] }));
        assert.throws(() => readArtemisSlotHistory(bad), refusal(CODES.CODECS__ENUM_DISCRIMINATOR_OUT_OF_RANGE, { discriminator: tag }));
    }
    const words = good.slice();
    putU64(words, 1, 16385n);
    assert.throws(() => codec.decode(words), refusal(CODES.CODECS__INVALID_NUMBER_OF_ITEMS, { actual: 16385n, codecDescription: name, expected: 16384 }));
    const count = good.slice();
    putU64(count, 131081, 1048577n);
    assert.throws(() => codec.decode(count), refusal(CODES.CODECS__INVALID_NUMBER_OF_ITEMS, { actual: 1048577n, codecDescription: name, expected: 1048576 }));
    assert.throws(() => readArtemisSlotHistory(count), refusal(CODES.CODECS__INVALID_NUMBER_OF_ITEMS, { actual: 1048577n }));
    assert.throws(() => readArtemisSlotHistory(good.subarray(1)), refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 131096 }));
});

test("encoders refuse what Kit refuses, field by field", () => {
    const clock = { slot: 1n, epochStartTimestamp: 2n, epoch: 3n, leaderScheduleEpoch: 4n, unixTimestamp: 5n };
    assert.throws(() => artemisSysvarCodec("clock").encode({ ...clock, epoch: -1n }), refusal(CODES.CODECS__NUMBER_OUT_OF_RANGE, { codecDescription: "u64", max: U64_MAX, min: 0n, value: -1n }));
    assert.throws(() => artemisSysvarCodec("clock").encode({ ...clock, unixTimestamp: 1n << 63n }), refusal(CODES.CODECS__NUMBER_OUT_OF_RANGE, { codecDescription: "i64", value: 1n << 63n }));
    // The first field to fail is the one named.
    assert.throws(() => artemisSysvarCodec("clock").encode({ ...clock, slot: -2n, epoch: -1n }), refusal(CODES.CODECS__NUMBER_OUT_OF_RANGE, { value: -2n }));
    assert.throws(() => artemisSysvarCodec("clock").encode({ ...clock, slot: 1.5 }), RangeError);
    assert.throws(() => artemisSysvarCodec("clock").encode({ epoch: 1n }), TypeError);
    const rent = { lamportsPerByteYear: 2575n, exemptionThreshold: 1, burnPercent: 50 };
    assert.throws(() => artemisSysvarCodec("rent").encode({ ...rent, burnPercent: 256 }), refusal(CODES.CODECS__NUMBER_OUT_OF_RANGE, { codecDescription: "u8", max: 255, min: 0, value: 256 }));
    assert.equal(artemisSysvarCodec("rent").encode({ ...rent, burnPercent: 101 })[16], 101);
    // Lamports are a bigint or an amount with `raw`, never a number.
    assert.throws(() => artemisSysvarCodec("rent").encode({ ...rent, lamportsPerByteYear: 2575 }), TypeError);
    assert.deepEqual(artemisSysvarCodec("rent").encode({ ...rent, lamportsPerByteYear: { raw: 2575n } }), artemisSysvarCodec("rent").encode(rent));
    assert.throws(() => artemisSysvarCodec("slotHistory").encode({ bits: [0n, 0n], nextSlot: 1n }), refusal(CODES.CODECS__INVALID_NUMBER_OF_ITEMS, { actual: 2, codecDescription: "array", expected: 16384 }));
    // A blockhash: its length as text, then its characters, then its length as bytes.
    const rewards = { distributionStartingBlockHeight: 0n, numPartitions: 0n, parentBlockhash: "", totalPoints: 0n, totalRewards: 0n, distributedRewards: 0n, active: false };
    const withHash = parentBlockhash => () => artemisSysvarCodec("epochRewards").encode({ ...rewards, parentBlockhash });
    assert.throws(withHash("notbase58!"), refusal(CODES.BLOCKHASH_STRING_LENGTH_OUT_OF_RANGE, { actualLength: 10 }));
    assert.throws(withHash("z".repeat(44)), refusal(CODES.INVALID_BLOCKHASH_BYTE_LENGTH, { actualLength: 33 }));
    assert.throws(withHash("0".repeat(32)), refusal(CODES.CODECS__INVALID_STRING_FOR_BASE, { base: 58, value: "0".repeat(32) }));
    assert.throws(() => artemisSysvarCodec("slotHashes").encode([{ slot: 1n, hash: "notbase58!" }]), refusal(CODES.BLOCKHASH_STRING_LENGTH_OUT_OF_RANGE));
    // A refused value leaves the caller's bytes as they were.
    const buffer = filled(17, 0xaa);
    assert.throws(() => artemisSysvarCodec("rent").write({ ...rent, burnPercent: 300 }, buffer, 0), refusal(CODES.CODECS__NUMBER_OUT_OF_RANGE, { value: 300 }));
    assert.deepEqual(buffer, filled(17, 0xaa));
});

test("the list encoders take arrays only", () => {
    const entries = {
        slotHashes: { slot: 1n, hash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi" },
        recentBlockhashes: { blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi", feeCalculator: { lamportsPerSignature: 5000n } },
        stakeHistory: { epoch: 1n, stakeHistory: { effective: 2n, activating: 3n, deactivating: 4n } }
    };
    for (const [name, entry] of Object.entries(entries)) {
        const codec = artemisSysvarCodec(name);
        assert.equal(codec.getSizeFromValue([entry, entry]), name === "stakeHistory" ? 72 : 88);
        // A set, an array-like, an object, a number, text and nothing: Kit sizes some and writes others; here each is refused.
        for (const value of [new Set([entry]), { length: 1, 0: entry }, {}, 5, "ab", null, undefined]) {
            assert.throws(() => codec.getSizeFromValue(value), TypeError, name);
            assert.throws(() => codec.encode(value), TypeError, name);
            assert.throws(() => codec.write(value, new Uint8Array(100), 0), TypeError, name);
        }
        // A list with a hole is refused, where Kit writes zeros in its place.
        assert.throws(() => codec.encode([, entry]), TypeError, name);
    }
});

// ---- Read in place ------------------------------------------------------------------

/** Slot history as the runtime keeps it: SlotHistory::default, add and check from solana-slot-history. */
function slotHistoryModel() {
    const MAX = 1048576n, bits = new Uint8Array(131072);
    const set = (slot, on) => { const i = Number(slot % MAX); if (on) bits[i >> 3] |= 1 << (i & 7); else bits[i >> 3] &= ~(1 << (i & 7)); };
    const model = { nextSlot: 1n };
    set(0n, true);
    model.add = slot => {
        if (slot > model.nextSlot && slot - model.nextSlot >= MAX) bits.fill(0);
        else for (let skipped = model.nextSlot; skipped < slot; skipped++) set(skipped, false);
        set(slot, true);
        model.nextSlot = slot + 1n;
    };
    model.check = slot => {
        const newest = model.nextSlot === 0n ? U64_MAX : model.nextSlot - 1n, oldest = model.nextSlot > MAX ? model.nextSlot - MAX : 0n;
        if (slot > newest) return "future";
        if (slot < oldest) return "tooOld";
        const i = Number(slot % MAX);
        return (bits[i >> 3] >> (i & 7) & 1) === 1 ? "found" : "notFound";
    };
    model.bytes = () => {
        const bytes = new Uint8Array(131097);
        bytes[0] = 1;
        putU64(bytes, 1, 16384n);
        bytes.set(bits, 9);
        putU64(bytes, 131081, 1048576n);
        putU64(bytes, 131089, model.nextSlot);
        return bytes;
    };
    return model;
}

test("slot history read in place answers as the runtime's check", () => {
    const model = slotHistoryModel();
    const compare = probes => {
        const reader = readArtemisSlotHistory(model.bytes());
        assert.equal(reader.nextSlot, model.nextSlot);
        for (const slot of probes) {
            if (slot < 0n) continue;
            assert.equal(reader.check(slot), model.check(slot), "slot " + slot);
            if (slot <= 9007199254740991n) assert.equal(reader.check(Number(slot)), model.check(slot), "slot " + slot + " as a number");
            assert.equal(reader.has(slot), model.check(slot) === "found");
        }
        return reader;
    };
    let reader = compare([0n, 1n, 2n, 5n]);
    assert.equal(reader.newest, 0n);
    assert.equal(reader.oldest, 0n);
    // The model's bytes are the bytes the codec writes.
    sameBytes(artemisSysvarCodec("slotHistory").encode(artemisSysvarCodec("slotHistory").decode(model.bytes())), model.bytes(), "slot history round trip");
    // In a young history the ring past next holds no slot yet.
    const young = slotHistoryModel();
    young.add(10n);
    const youngBytes = young.bytes();
    youngBytes[9 + (20 >> 3)] |= 1 << (20 & 7);
    assert.equal(readArtemisSlotHistory(youngBytes).check(20n), "future");
    assert.equal(readArtemisSlotHistory(youngBytes).check(10), "found");
    assert.equal(readArtemisSlotHistory(youngBytes).check(9), "notFound");
    for (const slot of [1n, 2n, 5n, 6n, 9n, 3000n, 3001n, 3004n]) model.add(slot);
    reader = compare([0n, 1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n, 10n, 2999n, 3000n, 3001n, 3002n, 3003n, 3004n, 3005n, 1048576n]);
    assert.equal(reader.newest, 3004n);
    // A jump past the whole window clears it, and the window then trails next by 2^20.
    model.add(5000000n);
    model.add(5000002n);
    reader = compare([0n, 3004n, 3951425n, 3951426n, 3951427n, 4999999n, 5000000n, 5000001n, 5000002n, 5000003n]);
    assert.equal(reader.oldest, 5000003n - 1048576n);
    // The bit at next's place in the ring answers for the oldest slot, 2^20 before; next itself is in the future.
    const ring = Number(5000003n % 1048576n), marked = model.bytes();
    marked[9 + (ring >> 3)] |= 1 << (ring & 7);
    assert.equal(readArtemisSlotHistory(marked).check(5000003n), "future");
    assert.equal(readArtemisSlotHistory(marked).check(5000003n - 1048576n), "found");
    assert.equal(readArtemisSlotHistory(model.bytes()).check(5000003n - 1048576n), "notFound");
    // Going back moves next backwards and clears nothing.
    model.add(4999990n);
    compare([4999989n, 4999990n, 4999991n, 5000000n, 5000002n]);
    // Past 2^53 the slots are compared as bigints.
    model.add((1n << 60n) + 7n);
    model.add((1n << 60n) + 9n);
    compare([(1n << 60n) + 6n, (1n << 60n) + 7n, (1n << 60n) + 8n, (1n << 60n) + 9n, (1n << 60n) + 10n, 1n << 59n, U64_MAX]);
    // A next slot of 0 wraps the newest to the top of u64, as the runtime's release build does.
    const zero = model.bytes();
    putU64(zero, 131089, 0n);
    const wrapped = readArtemisSlotHistory(zero);
    assert.equal(wrapped.newest, U64_MAX);
    assert.equal(wrapped.check(U64_MAX), (zero[9 + ((1048575 >> 3))] >> 7 & 1) === 1 ? "found" : "notFound");
    assert.notEqual(wrapped.check(5), "future");
    // Nothing is copied: the bits are read from the given bytes when a slot is checked.
    const bytes = model.bytes(), view = readArtemisSlotHistory(bytes), last = (1n << 60n) + 9n;
    assert.equal(view.check(last), "found");
    bytes.fill(0, 9, 131081);
    assert.equal(view.check(last), "notFound");
    // Bytes that are a view inside a larger buffer are read from where the view starts.
    const outer = new Uint8Array(131097 + 13);
    outer.set(model.bytes(), 13);
    outer.fill(0xff, 0, 13);
    const inner = readArtemisSlotHistory(outer.subarray(13));
    for (const slot of [last - 1n, last, last + 1n, (1n << 60n) + 7n]) assert.equal(inner.check(slot), model.check(slot));
    assert.throws(() => view.check(-1), RangeError);
    assert.throws(() => view.check(1.5), RangeError);
    assert.throws(() => view.check(U64_MAX + 1n), RangeError);
    assert.throws(() => view.check("5"), RangeError);
});

test("slot hashes read in place find a slot by halving, newest first", () => {
    const entries = [];
    // Newest first, with the slot after each multiple of 5 missing, as a skipped slot is.
    for (let slot = 534355858n; entries.length < 512; slot -= slot % 5n === 0n ? 2n : 1n) {
        const hash = new Uint8Array(32).fill(Number(slot % 251n));
        hash[0] = Number(slot % 256n);
        entries.push({ slot, hash: encodeArtemisAddress(hash) });
    }
    const bytes = new Uint8Array(20488);
    bytes.set(artemisSysvarCodec("slotHashes").encode(entries));
    const reader = readArtemisSlotHashes(bytes);
    assert.equal(reader.length, 512);
    for (const [index, entry] of entries.entries()) {
        if (index % 7 !== 0 && index !== 511) continue;
        assert.equal(reader.indexOf(entry.slot), index);
        assert.equal(reader.indexOf(Number(entry.slot)), index);
        assert.equal(reader.find(entry.slot), entry.hash);
        assert.equal(reader.slotAt(index), entry.slot);
        assert.equal(reader.hashAt(index), entry.hash);
    }
    for (const missing of [entries[0].slot + 1n, entries[511].slot - 1n, 534355854n, 0n]) {
        assert.equal(reader.find(missing), null);
        assert.equal(reader.indexOf(missing), -1);
    }
    assert.throws(() => reader.slotAt(512), RangeError);
    assert.throws(() => reader.hashAt(-1), RangeError);
    assert.equal(readArtemisSlotHashes(new Uint8Array(0)).length, 0);
    // Slots past 2^53 are compared as bigints.
    const wide = [{ slot: (1n << 62n) + 2n, hash: entries[0].hash }, { slot: (1n << 62n) + 1n, hash: entries[1].hash }, { slot: 5n, hash: entries[2].hash }];
    const far = readArtemisSlotHashes(artemisSysvarCodec("slotHashes").encode(wide));
    assert.equal(far.find((1n << 62n) + 1n), entries[1].hash);
    assert.equal(far.find(5), entries[2].hash);
    assert.equal(far.indexOf((1n << 62n) + 3n), -1);
    assert.throws(() => readArtemisSlotHashes(u64Bytes(2n)), refusal(CODES.CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY, { codecDescription: "u64" }));
    // Nothing is copied: a hash is read from the given bytes when it is asked for.
    bytes[56] ^= 0xff;
    assert.notEqual(reader.hashAt(1), entries[1].hash);
    assert.equal(reader.find(entries[1].slot), reader.hashAt(1));
    bytes[56] ^= 0xff;
    assert.equal(reader.hashAt(1), entries[1].hash);
    // Bytes that are a view inside a larger buffer are read from where the view starts.
    const outer = new Uint8Array(bytes.length + 5).fill(0xee);
    outer.set(bytes, 5);
    const inner = readArtemisSlotHashes(outer.subarray(5));
    assert.equal(inner.length, 512);
    for (const index of [0, 1, 255, 511]) assert.equal(inner.find(entries[index].slot), entries[index].hash);
    assert.equal(inner.indexOf(entries[0].slot + 1n), -1);
});

test("stake history read in place finds an epoch at its distance from the newest", () => {
    const entries = [];
    for (let epoch = 1235n; epoch > 1235n - 512n; epoch--) entries.push({ epoch, stakeHistory: { effective: epoch * 1000n, activating: epoch, deactivating: epoch + 1n } });
    const bytes = new Uint8Array(16392);
    bytes.set(artemisSysvarCodec("stakeHistory").encode(entries));
    const reader = readArtemisStakeHistory(bytes);
    assert.equal(reader.length, 512);
    assert.deepEqual(reader.find(1235n), { epoch: 1235n, effective: 1235000n, activating: 1235n, deactivating: 1236n });
    assert.deepEqual(reader.find(724), { epoch: 724n, effective: 724000n, activating: 724n, deactivating: 725n });
    assert.equal(reader.find(723n), null);
    assert.equal(reader.find(1236n), null);
    assert.equal(reader.indexOf(1000n), 235);
    assert.equal(reader.epochAt(511), 724n);
    assert.deepEqual(reader.entryAt(1), { epoch: 1234n, effective: 1234000n, activating: 1234n, deactivating: 1235n });
    assert.ok(Object.isFrozen(reader.entryAt(1)));
    // With a gap the place is wrong, and the list is halved instead.
    const gapped = artemisSysvarCodec("stakeHistory").encode([entries[0], entries[1], entries[3], entries[4]]);
    const halved = readArtemisStakeHistory(gapped);
    assert.equal(halved.indexOf(1231n), 3);
    assert.equal(halved.indexOf(1233n), -1);
    assert.equal(halved.find(1232n).effective, 1232000n);
    // Epochs past 2^53.
    const far = readArtemisStakeHistory(artemisSysvarCodec("stakeHistory").encode([
        { epoch: (1n << 60n) + 1n, stakeHistory: { effective: 1n, activating: 2n, deactivating: 3n } },
        { epoch: 1n << 60n, stakeHistory: { effective: 4n, activating: 5n, deactivating: 6n } }
    ]));
    assert.equal(far.find(1n << 60n).activating, 5n);
    assert.equal(far.indexOf((1n << 60n) + 2n), -1);
    const history = epochs => readArtemisStakeHistory(artemisSysvarCodec("stakeHistory").encode(epochs.map(epoch => ({ epoch, stakeHistory: { effective: epoch, activating: 0n, deactivating: 0n } }))));
    // The place is tried first: an epoch at its distance from the newest is found there, even in a list out of
    // order where halving would not reach it.
    const unordered = history([10n, 9n, 3n, 7n, 6n]);
    assert.equal(unordered.indexOf(7n), 3);
    assert.equal(unordered.indexOf(8n), -1);
    // Past 2^53 too, and a place that holds another epoch is not taken.
    const farGapped = history([(1n << 60n) + 3n, (1n << 60n) + 1n, 1n << 60n]);
    assert.equal(farGapped.indexOf((1n << 60n) + 1n), 1);
    assert.equal(farGapped.find((1n << 60n) + 2n), null);
    assert.equal(farGapped.find(1n << 60n).effective, 1n << 60n);
    assert.throws(() => reader.find(-1), RangeError);
    assert.throws(() => reader.entryAt(512), RangeError);
    // Nothing is copied: an entry is read from the given bytes when it is asked for.
    bytes[48] ^= 1;
    assert.equal(reader.find(1234n).effective, 1234001n);
    bytes[48] ^= 1;
    assert.equal(reader.find(1234n).effective, 1234000n);
    // Bytes that are a view inside a larger buffer are read from where the view starts.
    const outer = new Uint8Array(bytes.length + 3).fill(0xff);
    outer.set(bytes, 3);
    const inner = readArtemisStakeHistory(outer.subarray(3));
    assert.deepEqual(inner.find(1000n), reader.find(1000n));
    assert.equal(inner.indexOf(724), 511);
    assert.equal(inner.indexOf(1236n), -1);
});

// ---- Epochs -------------------------------------------------------------------------

const EPOCH_SCHEDULES = [
    ["mainnet", { slotsPerEpoch: "432000", leaderScheduleSlotOffset: "432000", warmup: false, firstNormalEpoch: "0", firstNormalSlot: "0" }],
    ["testnet", { slotsPerEpoch: "432000", leaderScheduleSlotOffset: "432000", warmup: true, firstNormalEpoch: "14", firstNormalSlot: "524256" }],
    ["no slots", { slotsPerEpoch: "0", leaderScheduleSlotOffset: "5", warmup: true, firstNormalEpoch: "3", firstNormalSlot: "224" }],
    ["all ones", { slotsPerEpoch: "MAX", leaderScheduleSlotOffset: "MAX", warmup: true, firstNormalEpoch: "MAX", firstNormalSlot: "MAX" }],
    ["2^40", { slotsPerEpoch: "1099511627776", leaderScheduleSlotOffset: "1099511627776", warmup: true, firstNormalEpoch: "35", firstNormalSlot: "1099511627744" }]
];
const EPOCH_VECTORS = [
    [0,"getEpochAndSlotIndex","0",["0","0"]],
    [0,"getLeaderScheduleEpoch","0","1"],
    [0,"getEpochAndSlotIndex","31",["0","31"]],
    [0,"getLeaderScheduleEpoch","31","1"],
    [0,"getEpochAndSlotIndex","32",["0","32"]],
    [0,"getLeaderScheduleEpoch","32","1"],
    [0,"getEpochAndSlotIndex","95",["0","95"]],
    [0,"getLeaderScheduleEpoch","95","1"],
    [0,"getEpochAndSlotIndex","96",["0","96"]],
    [0,"getLeaderScheduleEpoch","96","1"],
    [0,"getEpochAndSlotIndex","524255",["1","92255"]],
    [0,"getLeaderScheduleEpoch","524255","2"],
    [0,"getEpochAndSlotIndex","524256",["1","92256"]],
    [0,"getLeaderScheduleEpoch","524256","2"],
    [0,"getEpochAndSlotIndex","482932252",["1117","388252"]],
    [0,"getLeaderScheduleEpoch","482932252","1118"],
    [0,"getEpochAndSlotIndex","534355293",["1236","403293"]],
    [0,"getLeaderScheduleEpoch","534355293","1237"],
    [0,"getEpochAndSlotIndex","9007199254740993",["20849998274","372993"]],
    [0,"getLeaderScheduleEpoch","9007199254740993","20849998275"],
    [0,"getEpochAndSlotIndex","9223372036854775813",["21350398233460","55813"]],
    [0,"getLeaderScheduleEpoch","9223372036854775813","21350398233461"],
    [0,"getEpochAndSlotIndex","MAX",["42700796466920","111615"]],
    [0,"getLeaderScheduleEpoch","MAX","42700796466920"],
    [0,"getSlotsInEpoch","0","432000"],
    [0,"getFirstSlotInEpoch","0","0"],
    [0,"getLastSlotInEpoch","0","431999"],
    [0,"getSlotsInEpoch","1","432000"],
    [0,"getFirstSlotInEpoch","1","432000"],
    [0,"getLastSlotInEpoch","1","863999"],
    [0,"getSlotsInEpoch","13","432000"],
    [0,"getFirstSlotInEpoch","13","5616000"],
    [0,"getLastSlotInEpoch","13","6047999"],
    [0,"getSlotsInEpoch","14","432000"],
    [0,"getFirstSlotInEpoch","14","6048000"],
    [0,"getLastSlotInEpoch","14","6479999"],
    [0,"getSlotsInEpoch","15","432000"],
    [0,"getFirstSlotInEpoch","15","6480000"],
    [0,"getLastSlotInEpoch","15","6911999"],
    [0,"getSlotsInEpoch","47","432000"],
    [0,"getFirstSlotInEpoch","47","20304000"],
    [0,"getLastSlotInEpoch","47","20735999"],
    [0,"getSlotsInEpoch","48","432000"],
    [0,"getFirstSlotInEpoch","48","20736000"],
    [0,"getLastSlotInEpoch","48","21167999"],
    [0,"getSlotsInEpoch","1117","432000"],
    [0,"getFirstSlotInEpoch","1117","482544000"],
    [0,"getLastSlotInEpoch","1117","482975999"],
    [0,"getSlotsInEpoch","1236","432000"],
    [0,"getFirstSlotInEpoch","1236","533952000"],
    [0,"getLastSlotInEpoch","1236","534383999"],
    [0,"getSlotsInEpoch","4294967301","432000"],
    [0,"getFirstSlotInEpoch","4294967301","1855425874032000"],
    [0,"getLastSlotInEpoch","4294967301","1855425874463999"],
    [0,"getSlotsInEpoch","9007199254740995","432000"],
    [0,"getFirstSlotInEpoch","9007199254740995","MAX"],
    [0,"getLastSlotInEpoch","9007199254740995","18446744073709551614"],
    [0,"getSlotsInEpoch","MAX","432000"],
    [0,"getFirstSlotInEpoch","MAX","MAX"],
    [0,"getLastSlotInEpoch","MAX","18446744073709551614"],
    [1,"getEpochAndSlotIndex","0",["0","0"]],
    [1,"getLeaderScheduleEpoch","0","1"],
    [1,"getEpochAndSlotIndex","31",["0","31"]],
    [1,"getLeaderScheduleEpoch","31","1"],
    [1,"getEpochAndSlotIndex","32",["1","0"]],
    [1,"getLeaderScheduleEpoch","32","2"],
    [1,"getEpochAndSlotIndex","95",["1","63"]],
    [1,"getLeaderScheduleEpoch","95","2"],
    [1,"getEpochAndSlotIndex","96",["2","0"]],
    [1,"getLeaderScheduleEpoch","96","3"],
    [1,"getEpochAndSlotIndex","524255",["13","262143"]],
    [1,"getLeaderScheduleEpoch","524255","14"],
    [1,"getEpochAndSlotIndex","524256",["14","0"]],
    [1,"getLeaderScheduleEpoch","524256","15"],
    [1,"getEpochAndSlotIndex","482932252",["1130","295996"]],
    [1,"getLeaderScheduleEpoch","482932252","1131"],
    [1,"getEpochAndSlotIndex","534355293",["1249","311037"]],
    [1,"getLeaderScheduleEpoch","534355293","1250"],
    [1,"getEpochAndSlotIndex","9007199254740993",["20849998287","280737"]],
    [1,"getLeaderScheduleEpoch","9007199254740993","20849998288"],
    [1,"getEpochAndSlotIndex","9223372036854775813",["21350398233472","395557"]],
    [1,"getLeaderScheduleEpoch","9223372036854775813","21350398233473"],
    [1,"getEpochAndSlotIndex","MAX",["42700796466933","19359"]],
    [1,"getLeaderScheduleEpoch","MAX","42700796466934"],
    [1,"getSlotsInEpoch","0","32"],
    [1,"getFirstSlotInEpoch","0","0"],
    [1,"getLastSlotInEpoch","0","31"],
    [1,"getSlotsInEpoch","1","64"],
    [1,"getFirstSlotInEpoch","1","32"],
    [1,"getLastSlotInEpoch","1","95"],
    [1,"getSlotsInEpoch","13","262144"],
    [1,"getFirstSlotInEpoch","13","262112"],
    [1,"getLastSlotInEpoch","13","524255"],
    [1,"getSlotsInEpoch","14","432000"],
    [1,"getFirstSlotInEpoch","14","524256"],
    [1,"getLastSlotInEpoch","14","956255"],
    [1,"getSlotsInEpoch","15","432000"],
    [1,"getFirstSlotInEpoch","15","956256"],
    [1,"getLastSlotInEpoch","15","1388255"],
    [1,"getSlotsInEpoch","47","432000"],
    [1,"getFirstSlotInEpoch","47","14780256"],
    [1,"getLastSlotInEpoch","47","15212255"],
    [1,"getSlotsInEpoch","48","432000"],
    [1,"getFirstSlotInEpoch","48","15212256"],
    [1,"getLastSlotInEpoch","48","15644255"],
    [1,"getSlotsInEpoch","1117","432000"],
    [1,"getFirstSlotInEpoch","1117","477020256"],
    [1,"getLastSlotInEpoch","1117","477452255"],
    [1,"getSlotsInEpoch","1236","432000"],
    [1,"getFirstSlotInEpoch","1236","528428256"],
    [1,"getLastSlotInEpoch","1236","528860255"],
    [1,"getSlotsInEpoch","4294967301","432000"],
    [1,"getFirstSlotInEpoch","4294967301","1855425868508256"],
    [1,"getLastSlotInEpoch","4294967301","1855425868940255"],
    [1,"getSlotsInEpoch","9007199254740995","432000"],
    [1,"getFirstSlotInEpoch","9007199254740995","MAX"],
    [1,"getLastSlotInEpoch","9007199254740995","18446744073709551614"],
    [1,"getSlotsInEpoch","MAX","432000"],
    [1,"getFirstSlotInEpoch","MAX","MAX"],
    [1,"getLastSlotInEpoch","MAX","18446744073709551614"],
    [2,"getEpochAndSlotIndex","0",["0","0"]],
    [2,"getLeaderScheduleEpoch","0","1"],
    [2,"getEpochAndSlotIndex","31",["0","31"]],
    [2,"getLeaderScheduleEpoch","31","1"],
    [2,"getEpochAndSlotIndex","32",["1","0"]],
    [2,"getLeaderScheduleEpoch","32","2"],
    [2,"getEpochAndSlotIndex","95",["1","63"]],
    [2,"getLeaderScheduleEpoch","95","2"],
    [2,"getEpochAndSlotIndex","96",["2","0"]],
    [2,"getLeaderScheduleEpoch","96","3"],
    [2,"getEpochAndSlotIndex","524255",["3","0"]],
    [2,"getLeaderScheduleEpoch","524255","3"],
    [2,"getEpochAndSlotIndex","524256",["3","0"]],
    [2,"getLeaderScheduleEpoch","524256","3"],
    [2,"getEpochAndSlotIndex","482932252",["3","0"]],
    [2,"getLeaderScheduleEpoch","482932252","3"],
    [2,"getEpochAndSlotIndex","534355293",["3","0"]],
    [2,"getLeaderScheduleEpoch","534355293","3"],
    [2,"getEpochAndSlotIndex","9007199254740993",["3","0"]],
    [2,"getLeaderScheduleEpoch","9007199254740993","3"],
    [2,"getEpochAndSlotIndex","9223372036854775813",["3","0"]],
    [2,"getLeaderScheduleEpoch","9223372036854775813","3"],
    [2,"getEpochAndSlotIndex","MAX",["3","0"]],
    [2,"getLeaderScheduleEpoch","MAX","3"],
    [2,"getSlotsInEpoch","0","32"],
    [2,"getFirstSlotInEpoch","0","0"],
    [2,"getLastSlotInEpoch","0","31"],
    [2,"getSlotsInEpoch","1","64"],
    [2,"getFirstSlotInEpoch","1","32"],
    [2,"getLastSlotInEpoch","1","95"],
    [2,"getSlotsInEpoch","13","0"],
    [2,"getFirstSlotInEpoch","13","224"],
    [2,"getLastSlotInEpoch","13","223"],
    [2,"getSlotsInEpoch","14","0"],
    [2,"getFirstSlotInEpoch","14","224"],
    [2,"getLastSlotInEpoch","14","223"],
    [2,"getSlotsInEpoch","15","0"],
    [2,"getFirstSlotInEpoch","15","224"],
    [2,"getLastSlotInEpoch","15","223"],
    [2,"getSlotsInEpoch","47","0"],
    [2,"getFirstSlotInEpoch","47","224"],
    [2,"getLastSlotInEpoch","47","223"],
    [2,"getSlotsInEpoch","48","0"],
    [2,"getFirstSlotInEpoch","48","224"],
    [2,"getLastSlotInEpoch","48","223"],
    [2,"getSlotsInEpoch","1117","0"],
    [2,"getFirstSlotInEpoch","1117","224"],
    [2,"getLastSlotInEpoch","1117","223"],
    [2,"getSlotsInEpoch","1236","0"],
    [2,"getFirstSlotInEpoch","1236","224"],
    [2,"getLastSlotInEpoch","1236","223"],
    [2,"getSlotsInEpoch","4294967301","0"],
    [2,"getFirstSlotInEpoch","4294967301","224"],
    [2,"getLastSlotInEpoch","4294967301","223"],
    [2,"getSlotsInEpoch","9007199254740995","0"],
    [2,"getFirstSlotInEpoch","9007199254740995","224"],
    [2,"getLastSlotInEpoch","9007199254740995","223"],
    [2,"getSlotsInEpoch","MAX","0"],
    [2,"getFirstSlotInEpoch","MAX","224"],
    [2,"getLastSlotInEpoch","MAX","223"],
    [3,"getEpochAndSlotIndex","0",["0","0"]],
    [3,"getLeaderScheduleEpoch","0","1"],
    [3,"getEpochAndSlotIndex","31",["0","31"]],
    [3,"getLeaderScheduleEpoch","31","1"],
    [3,"getEpochAndSlotIndex","32",["1","0"]],
    [3,"getLeaderScheduleEpoch","32","2"],
    [3,"getEpochAndSlotIndex","95",["1","63"]],
    [3,"getLeaderScheduleEpoch","95","2"],
    [3,"getEpochAndSlotIndex","96",["2","0"]],
    [3,"getLeaderScheduleEpoch","96","3"],
    [3,"getEpochAndSlotIndex","524255",["13","262143"]],
    [3,"getLeaderScheduleEpoch","524255","14"],
    [3,"getEpochAndSlotIndex","524256",["14","0"]],
    [3,"getLeaderScheduleEpoch","524256","15"],
    [3,"getEpochAndSlotIndex","482932252",["23","214496828"]],
    [3,"getLeaderScheduleEpoch","482932252","24"],
    [3,"getEpochAndSlotIndex","534355293",["23","265919869"]],
    [3,"getLeaderScheduleEpoch","534355293","24"],
    [3,"getEpochAndSlotIndex","9007199254740993",["48","33"]],
    [3,"getLeaderScheduleEpoch","9007199254740993","49"],
    [3,"getEpochAndSlotIndex","9223372036854775813",["58","37"]],
    [3,"getLeaderScheduleEpoch","9223372036854775813","59"],
    [3,"getEpochAndSlotIndex","MAX",["MAX","0"]],
    [3,"getLeaderScheduleEpoch","MAX","MAX"],
    [3,"getSlotsInEpoch","0","32"],
    [3,"getFirstSlotInEpoch","0","0"],
    [3,"getLastSlotInEpoch","0","31"],
    [3,"getSlotsInEpoch","1","64"],
    [3,"getFirstSlotInEpoch","1","32"],
    [3,"getLastSlotInEpoch","1","95"],
    [3,"getSlotsInEpoch","13","262144"],
    [3,"getFirstSlotInEpoch","13","262112"],
    [3,"getLastSlotInEpoch","13","524255"],
    [3,"getSlotsInEpoch","14","524288"],
    [3,"getFirstSlotInEpoch","14","524256"],
    [3,"getLastSlotInEpoch","14","1048543"],
    [3,"getSlotsInEpoch","15","1048576"],
    [3,"getFirstSlotInEpoch","15","1048544"],
    [3,"getLastSlotInEpoch","15","2097119"],
    [3,"getSlotsInEpoch","47","4503599627370496"],
    [3,"getFirstSlotInEpoch","47","4503599627370464"],
    [3,"getLastSlotInEpoch","47","9007199254740959"],
    [3,"getSlotsInEpoch","48","9007199254740992"],
    [3,"getFirstSlotInEpoch","48","9007199254740960"],
    [3,"getLastSlotInEpoch","48","18014398509481951"],
    [3,"getSlotsInEpoch","1117","MAX"],
    [3,"getFirstSlotInEpoch","1117","MAX"],
    [3,"getLastSlotInEpoch","1117","18446744073709551614"],
    [3,"getSlotsInEpoch","1236","MAX"],
    [3,"getFirstSlotInEpoch","1236","MAX"],
    [3,"getLastSlotInEpoch","1236","18446744073709551614"],
    [3,"getSlotsInEpoch","4294967301","1024"],
    [3,"getFirstSlotInEpoch","4294967301","992"],
    [3,"getLastSlotInEpoch","4294967301","2015"],
    [3,"getSlotsInEpoch","9007199254740995","256"],
    [3,"getFirstSlotInEpoch","9007199254740995","224"],
    [3,"getLastSlotInEpoch","9007199254740995","479"],
    [3,"getSlotsInEpoch","MAX","MAX"],
    [3,"getFirstSlotInEpoch","MAX","MAX"],
    [3,"getLastSlotInEpoch","MAX","18446744073709551614"],
    [4,"getEpochAndSlotIndex","0",["0","0"]],
    [4,"getLeaderScheduleEpoch","0","1"],
    [4,"getEpochAndSlotIndex","31",["0","31"]],
    [4,"getLeaderScheduleEpoch","31","1"],
    [4,"getEpochAndSlotIndex","32",["1","0"]],
    [4,"getLeaderScheduleEpoch","32","2"],
    [4,"getEpochAndSlotIndex","95",["1","63"]],
    [4,"getLeaderScheduleEpoch","95","2"],
    [4,"getEpochAndSlotIndex","96",["2","0"]],
    [4,"getLeaderScheduleEpoch","96","3"],
    [4,"getEpochAndSlotIndex","524255",["13","262143"]],
    [4,"getLeaderScheduleEpoch","524255","14"],
    [4,"getEpochAndSlotIndex","524256",["14","0"]],
    [4,"getLeaderScheduleEpoch","524256","15"],
    [4,"getEpochAndSlotIndex","482932252",["23","214496828"]],
    [4,"getLeaderScheduleEpoch","482932252","24"],
    [4,"getEpochAndSlotIndex","534355293",["23","265919869"]],
    [4,"getLeaderScheduleEpoch","534355293","24"],
    [4,"getEpochAndSlotIndex","9007199254740993",["8226","33"]],
    [4,"getLeaderScheduleEpoch","9007199254740993","8227"],
    [4,"getEpochAndSlotIndex","9223372036854775813",["8388642","37"]],
    [4,"getLeaderScheduleEpoch","9223372036854775813","8388643"],
    [4,"getEpochAndSlotIndex","MAX",["16777250","31"]],
    [4,"getLeaderScheduleEpoch","MAX","16777250"],
    [4,"getSlotsInEpoch","0","32"],
    [4,"getFirstSlotInEpoch","0","0"],
    [4,"getLastSlotInEpoch","0","31"],
    [4,"getSlotsInEpoch","1","64"],
    [4,"getFirstSlotInEpoch","1","32"],
    [4,"getLastSlotInEpoch","1","95"],
    [4,"getSlotsInEpoch","13","262144"],
    [4,"getFirstSlotInEpoch","13","262112"],
    [4,"getLastSlotInEpoch","13","524255"],
    [4,"getSlotsInEpoch","14","524288"],
    [4,"getFirstSlotInEpoch","14","524256"],
    [4,"getLastSlotInEpoch","14","1048543"],
    [4,"getSlotsInEpoch","15","1048576"],
    [4,"getFirstSlotInEpoch","15","1048544"],
    [4,"getLastSlotInEpoch","15","2097119"],
    [4,"getSlotsInEpoch","47","1099511627776"],
    [4,"getFirstSlotInEpoch","47","14293651161056"],
    [4,"getLastSlotInEpoch","47","15393162788831"],
    [4,"getSlotsInEpoch","48","1099511627776"],
    [4,"getFirstSlotInEpoch","48","15393162788832"],
    [4,"getLastSlotInEpoch","48","16492674416607"],
    [4,"getSlotsInEpoch","1117","1099511627776"],
    [4,"getFirstSlotInEpoch","1117","1190771092881376"],
    [4,"getLastSlotInEpoch","1117","1191870604509151"],
    [4,"getSlotsInEpoch","1236","1099511627776"],
    [4,"getFirstSlotInEpoch","1236","1321612976586720"],
    [4,"getLastSlotInEpoch","1236","1322712488214495"],
    [4,"getSlotsInEpoch","4294967301","1099511627776"],
    [4,"getFirstSlotInEpoch","4294967301","MAX"],
    [4,"getLastSlotInEpoch","4294967301","18446744073709551614"],
    [4,"getSlotsInEpoch","9007199254740995","1099511627776"],
    [4,"getFirstSlotInEpoch","9007199254740995","MAX"],
    [4,"getLastSlotInEpoch","9007199254740995","18446744073709551614"],
    [4,"getSlotsInEpoch","MAX","1099511627776"],
    [4,"getFirstSlotInEpoch","MAX","MAX"],
    [4,"getLastSlotInEpoch","MAX","18446744073709551614"]
];

test("epoch arithmetic agrees with solana-epoch-schedule on the fixed cases", () => {
    const schedules = EPOCH_SCHEDULES.map(([, s]) => artemisEpochSchedule({
        slotsPerEpoch: big(s.slotsPerEpoch), leaderScheduleSlotOffset: big(s.leaderScheduleSlotOffset), warmup: s.warmup,
        firstNormalEpoch: big(s.firstNormalEpoch), firstNormalSlot: big(s.firstNormalSlot)
    }));
    for (const [index, method, input, want] of EPOCH_VECTORS) {
        const expected = Array.isArray(want) ? want.map(big) : big(want);
        const value = big(input);
        assert.deepEqual(schedules[index][method](value), expected, EPOCH_SCHEDULES[index][0] + " " + method + "(" + input + ")");
        if (value <= 9007199254740991n) assert.deepEqual(schedules[index][method](Number(value)), expected, method + "(" + input + ") as a number");
    }
});

test("an epoch schedule from the node's answer, Kit's record or numbers", () => {
    const fromNumbers = artemisEpochSchedule({ slotsPerEpoch: 432000, leaderScheduleSlotOffset: 432000, warmup: false, firstNormalEpoch: 0, firstNormalSlot: 0 });
    assert.equal(fromNumbers.slotsPerEpoch, 432000n);
    assert.deepEqual(fromNumbers.getEpochAndSlotIndex(534355293), [1236n, 403293n]);
    assert.equal(fromNumbers.getEpoch(482932252n), 1117n);
    assert.ok(Object.isFrozen(fromNumbers));
    // The schedule itself is accepted again.
    assert.equal(artemisEpochSchedule(fromNumbers).getFirstSlotInEpoch(1236), 533952000n);
    assert.throws(() => artemisEpochSchedule(null), TypeError);
    assert.throws(() => artemisEpochSchedule({ slotsPerEpoch: 1, leaderScheduleSlotOffset: 1, firstNormalEpoch: 0, firstNormalSlot: 0 }), TypeError);
    assert.throws(() => artemisEpochSchedule({ slotsPerEpoch: -1, leaderScheduleSlotOffset: 1, warmup: false, firstNormalEpoch: 0, firstNormalSlot: 0 }), RangeError);
    assert.throws(() => artemisEpochSchedule({ slotsPerEpoch: U64_MAX + 1n, leaderScheduleSlotOffset: 1, warmup: false, firstNormalEpoch: 0, firstNormalSlot: 0 }), RangeError);
    assert.throws(() => fromNumbers.getEpoch(-1), RangeError);
    assert.throws(() => fromNumbers.getEpoch("1"), RangeError);
});

test("near 2^53 the arithmetic on numbers answers what the crate's u64 arithmetic answers", () => {
    // The crate's formulas on bigints, without the saturation nothing here reaches.
    const model = s => {
        const epochAndIndex = slot => {
            if (slot < s.firstNormalSlot) {
                let power = 64n, epoch = 0n;
                while (power < slot + 33n) { power *= 2n; epoch++; }
                return [epoch, slot - (power / 2n - 32n)];
            }
            const index = slot - s.firstNormalSlot;
            return [s.firstNormalEpoch + index / s.slotsPerEpoch, index % s.slotsPerEpoch];
        };
        const first = epoch => epoch <= s.firstNormalEpoch ? (2n ** epoch - 1n) * 32n : (epoch - s.firstNormalEpoch) * s.slotsPerEpoch + s.firstNormalSlot;
        const length = epoch => epoch < s.firstNormalEpoch ? 2n ** (epoch + 5n) : s.slotsPerEpoch;
        return {
            getEpochAndSlotIndex: epochAndIndex,
            getEpoch: slot => epochAndIndex(slot)[0],
            getFirstSlotInEpoch: first,
            getLastSlotInEpoch: epoch => first(epoch) + length(epoch) - 1n,
            getLeaderScheduleEpoch: slot => slot < s.firstNormalSlot ? epochAndIndex(slot)[0] + 1n
                : s.firstNormalEpoch + (slot - s.firstNormalSlot + s.leaderScheduleSlotOffset) / s.slotsPerEpoch
        };
    };
    const TOP = 2n ** 53n;
    const schedules = [
        // Odd epoch lengths and odd first normal slots, where a sum just past 2^53 rounds to the even number below it.
        { slotsPerEpoch: 321n, leaderScheduleSlotOffset: 321n, warmup: false, firstNormalEpoch: 0n, firstNormalSlot: 0n },
        { slotsPerEpoch: 2n, leaderScheduleSlotOffset: 2n, warmup: false, firstNormalEpoch: 0n, firstNormalSlot: 1n },
        { slotsPerEpoch: 3n, leaderScheduleSlotOffset: 3n, warmup: false, firstNormalEpoch: 0n, firstNormalSlot: 0n },
        { slotsPerEpoch: 7n, leaderScheduleSlotOffset: 3n, warmup: false, firstNormalEpoch: 0n, firstNormalSlot: 5n },
        { slotsPerEpoch: 432000n, leaderScheduleSlotOffset: 432000n, warmup: false, firstNormalEpoch: 0n, firstNormalSlot: 0n },
        // Warmup epochs up to a first normal slot just under 2^53, where slot + 33 passes it.
        { slotsPerEpoch: 432000n, leaderScheduleSlotOffset: 432000n, warmup: true, firstNormalEpoch: 14n, firstNormalSlot: TOP - 1n },
        { slotsPerEpoch: 8192n, leaderScheduleSlotOffset: 8192n, warmup: true, firstNormalEpoch: 8n, firstNormalSlot: TOP - 20n }
    ];
    let checked = 0;
    for (const s of schedules) {
        const schedule = artemisEpochSchedule(s), want = model(s);
        const both = (method, input) => {
            const expected = want[method](input), label = method + "(" + input + ") with " + s.slotsPerEpoch + " slots from " + s.firstNormalSlot;
            assert.deepEqual(schedule[method](input), expected, label);
            if (input <= 9007199254740991n) assert.deepEqual(schedule[method](Number(input)), expected, label + " as a number");
            checked++;
        };
        for (let d = -48n; d <= 2n; d++) {
            for (const method of ["getEpochAndSlotIndex", "getEpoch", "getLeaderScheduleEpoch"]) both(method, TOP + d);
        }
        // The epochs whose first or last slot is near 2^53.
        const near = (TOP - s.firstNormalSlot) / s.slotsPerEpoch + s.firstNormalEpoch;
        for (let d = -3n; d <= 3n; d++) {
            if (near + d <= s.firstNormalEpoch) continue;
            both("getFirstSlotInEpoch", near + d);
            both("getLastSlotInEpoch", near + d);
        }
    }
    assert.ok(checked > 1000, String(checked));
    // The cases as first found: an epoch that ends at 2^53, and a slot whose epoch begins at 2^53 - 32.
    assert.equal(artemisEpochSchedule(schedules[0]).getLastSlotInEpoch(28059810762432), TOP);
    assert.deepEqual(artemisEpochSchedule(schedules[5]).getEpochAndSlotIndex(9007199254740960), [48n, 0n]);
    assert.equal(artemisEpochSchedule(schedules[5]).getLeaderScheduleEpoch(9007199254740960n), 49n);
});

// ---- Rent -----------------------------------------------------------------------------

const RENT_VECTORS = [
["2575", 1, 0, "329600"],
    ["2575", 1, 1, "332175"],
    ["2575", 1, 82, "540750"],
    ["2575", 1, 165, "754475"],
    ["2575", 1, 200, "844600"],
    ["2575", 1, 3762, "10016750"],
    ["2575", 1, 10240, "26697600"],
    ["2575", 1, 10485760, "27001161600"],
    ["3480", 2, 0, "890880"],
    ["3480", 2, 165, "2039280"],
    ["3480", 2, 200, "2282880"],
    ["3480", 2, 10485760, "72981780480"],
    ["6960", 1, 0, "890880"],
    ["6960", 1, 165, "2039280"],
    ["1000", 1.5, 0, "192000"],
    ["1000", 1.5, 7, "202500"],
    ["1000", 1.5, 165, "439500"],
    ["1000", 0.5, 0, "64000"],
    ["1000", 0.5, 3, "65500"],
    ["7", 0.3333333333333333, 0, "298"],
    ["7", 0.3333333333333333, 1, "301"],
    ["7", 0.3333333333333333, 2, "303"],
    ["9007199254740992", 1.0000000000000002, 0, "1152921504606847232"],
    ["9007199254740992", 1.0000000000000002, 1, "1161928703861588224"],
    ["0", 1, 0, "0"],
    ["0", 1, 165, "0"],
    ["5", 0, 0, "0"],
    ["5", NaN, 0, "0"],
    ["5", -1, 10, "0"],
    ["5", Infinity, 0, "18446744073709551615"],
    ["1759197129867", 1, 10485760, "18446744073706816896"],
    ["879598564933", 2, 10485760, "18446744073696331008"],
    ["9223372036854775808", 0.5, 0, "0"],
    ["9223372036854775808", 0.5, 1, "4611686018427387904"],
    ["18446744073709551615", 1e-300, 0, "0"]
];

test("the rent-exempt minimum agrees with solana-rent on the fixed cases", () => {
    for (const [price, threshold, space, want] of RENT_VECTORS) {
        const sysvar = new Uint8Array(17);
        putU64(sysvar, 0, BigInt(price));
        new DataView(sysvar.buffer).setFloat64(8, threshold, true);
        sysvar[16] = 50;
        const expected = BigInt(want) > 0n ? BigInt(want) : 1n;
        const label = price + " at " + threshold + " for " + space;
        assert.equal(artemisRentExemptMinimum(sysvar, space), expected, label);
        assert.equal(artemisRentExemptMinimum(sysvar, BigInt(space)), expected, label);
        assert.equal(artemisRentExemptMinimum(artemisSysvarCodec("rent").decode(sysvar), space), expected, label);
        assert.equal(artemisRentExemptMinimum({ lamportsPerByteYear: price, exemptionThreshold: threshold }, space), expected, label);
        if (threshold === 1) assert.equal(artemisRentExemptMinimum({ lamportsPerByte: price }, space), expected, label);
    }
});

test("rent refusals", () => {
    const live = base64.encode("DwoAAAAAAAAAAAAAAADwPzI=");
    assert.throws(() => artemisRentExemptMinimum(live, 10485761), RangeError);
    for (const space of [-1, 1.5, "1", -1n, U64_MAX, NaN, null]) assert.throws(() => artemisRentExemptMinimum(live, space), RangeError);
    // Past these prices the crate's integer formula leaves 64 bits for the largest account, and it answers nothing.
    const priced = (price, threshold) => { const bytes = new Uint8Array(17); putU64(bytes, 0, price); new DataView(bytes.buffer).setFloat64(8, threshold, true); return bytes; };
    assert.throws(() => artemisRentExemptMinimum(priced(1759197129868n, 1), 0), RangeError);
    assert.throws(() => artemisRentExemptMinimum(priced(879598564934n, 2), 0), RangeError);
    assert.equal(artemisRentExemptMinimum(priced(879598564934n, 1), 0), 879598564934n * 128n);
    assert.throws(() => artemisRentExemptMinimum(null, 0), TypeError);
    assert.throws(() => artemisRentExemptMinimum({ exemptionThreshold: 1 }, 0), TypeError);
    assert.throws(() => artemisRentExemptMinimum({ lamportsPerByteYear: 1n, exemptionThreshold: "1" }, 0), TypeError);
    for (const price of [-1, U64_MAX + 1n, "01", "1.5", 1.5, "", " 1"]) assert.throws(() => artemisRentExemptMinimum({ lamportsPerByte: price }, 0), RangeError);
    assert.throws(() => artemisRentExemptMinimum(new Uint8Array(16), 0), refusal(CODES.CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY, { codecDescription: "u8" }));
    assert.throws(() => artemisRentExemptMinimum(new Uint8Array(0), 0), refusal(CODES.CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY, { codecDescription: "u64" }));
});

// ---- Stake activation ---------------------------------------------------------------------

const STAKE_VECTORS = [
    ["bootstrap stake is fully effective", "500", "MAX", "MAX", "7", "0", [["10","1000","1000","0"],["9","1000","1000","0"],["8","1000","1000","0"],["7","1000","1000","0"],["6","1000","1000","0"],["5","1000","1000","0"]], ["500","0","0"]],
    ["bootstrap stake deactivating", "500", "MAX", "8", "9", "0", [["10","1000","0","1000"],["9","1000","0","1000"],["8","1000","0","1000"],["7","1000","0","1000"],["6","1000","0","1000"],["5","1000","0","1000"]], ["455","0","455"]],
    ["activated and deactivated in one epoch", "500", "7", "7", "9", "0", [["10","1000","1000","0"],["9","1000","1000","0"],["8","1000","1000","0"],["7","1000","1000","0"],["6","1000","1000","0"],["5","1000","1000","0"]], ["0","0","0"]],
    ["the activation epoch: all activating", "500", "7", "MAX", "7", "0", [["10","1000","1000","0"],["9","1000","1000","0"],["8","1000","1000","0"],["7","1000","1000","0"],["6","1000","1000","0"],["5","1000","1000","0"]], ["0","500","0"]],
    ["before the activation epoch: nothing", "500", "7", "MAX", "6", "0", [["10","1000","1000","0"],["9","1000","1000","0"],["8","1000","1000","0"],["7","1000","1000","0"],["6","1000","1000","0"],["5","1000","1000","0"]], ["0","0","0"]],
    ["no history at the activation epoch: fully effective", "500", "2", "MAX", "9", "0", [["10","1000","1000","0"],["9","1000","1000","0"],["8","1000","1000","0"],["7","1000","1000","0"],["6","1000","1000","0"],["5","1000","1000","0"]], ["500","0","0"]],
    ["warming up at 9% from epoch 0", "100", "5", "MAX", "9", "0", [["10","1000","1000","0"],["9","1000","1000","0"],["8","1000","1000","0"],["7","1000","1000","0"],["6","1000","1000","0"],["5","1000","1000","0"]], ["30","70","0"]],
    ["warming up at 25% without the feature", "100", "5", "MAX", "9", null, [["10","1000","1000","0"],["9","1000","1000","0"],["8","1000","1000","0"],["7","1000","1000","0"],["6","1000","1000","0"],["5","1000","1000","0"]], ["67","33","0"]],
    ["the rate changes during warmup", "100", "5", "MAX", "10", "8", [["10","1000","1000","0"],["9","1000","1000","0"],["8","1000","1000","0"],["7","1000","1000","0"],["6","1000","1000","0"],["5","1000","1000","0"]], ["56","44","0"]],
    ["the rate epoch after the target", "100", "5", "MAX", "8", "40", [["10","1000","1000","0"],["9","1000","1000","0"],["8","1000","1000","0"],["7","1000","1000","0"],["6","1000","1000","0"],["5","1000","1000","0"]], ["57","43","0"]],
    ["the whole cluster portion warms up", "1000", "5", "MAX", "11", "0", [["10","1000","1000","0"],["9","1000","1000","0"],["8","1000","1000","0"],["7","1000","1000","0"],["6","1000","1000","0"],["5","1000","1000","0"]], ["429","571","0"]],
    ["past the newest entry the walk stops", "100", "5", "MAX", "30", "0", [["10","1000","1000","0"],["9","1000","1000","0"],["8","1000","1000","0"],["7","1000","1000","0"],["6","1000","1000","0"],["5","1000","1000","0"]], ["41","59","0"]],
    ["the deactivation epoch: all deactivating", "400", "2", "8", "8", "0", [["10","1000","0","1000"],["9","1000","0","1000"],["8","1000","0","1000"],["7","1000","0","1000"],["6","1000","0","1000"],["5","1000","0","1000"]], ["400","0","400"]],
    ["cooling down at 9%", "400", "2", "5", "8", "0", [["10","1000","0","1000"],["9","1000","0","1000"],["8","1000","0","1000"],["7","1000","0","1000"],["6","1000","0","1000"],["5","1000","0","1000"]], ["303","0","303"]],
    ["cooling down at 25%", "400", "2", "5", "8", null, [["10","1000","0","1000"],["9","1000","0","1000"],["8","1000","0","1000"],["7","1000","0","1000"],["6","1000","0","1000"],["5","1000","0","1000"]], ["169","0","169"]],
    ["no history at the deactivation epoch: nothing", "400", "1", "3", "9", "0", [["10","1000","0","1000"],["9","1000","0","1000"],["8","1000","0","1000"],["7","1000","0","1000"],["6","1000","0","1000"],["5","1000","0","1000"]], ["0","0","0"]],
    ["warming and cooling in a busy cluster", "700", "6", "9", "10", "0", [["10","5000","4000","3000"],["9","4000","4000","2000"],["8","3000","2500","1500"],["7","2000","2000","1000"],["6","1000","1500","500"]], ["136","0","136"]],
    ["warming in a busy cluster at 25%", "700", "6", "MAX", "10", null, [["10","5000","4000","3000"],["9","4000","4000","2000"],["8","3000","2500","1500"],["7","2000","2000","1000"],["6","1000","1500","500"]], ["469","231","0"]],
    ["no cluster effective stake: one lamport an epoch", "50", "5", "MAX", "8", "0", [["8","0","100","100"],["7","0","100","100"],["6","0","100","100"],["5","0","100","100"]], ["3","47","0"]],
    ["no cluster effective stake while cooling", "50", "1", "5", "8", "0", [["8","0","100","100"],["7","0","100","100"],["6","0","100","100"],["5","0","100","100"]], ["47","0","47"]],
    ["nothing activating at the activation epoch", "300", "6", "MAX", "8", "0", [["8","1000","1000","1000"],["7","1000","1000","1000"],["6","1000","0","0"],["5","1000","1000","1000"]], ["0","300","0"]],
    ["nothing deactivating at the deactivation epoch", "300", "1", "6", "8", "0", [["8","1000","1000","1000"],["7","1000","1000","1000"],["6","1000","0","0"],["5","1000","1000","1000"]], ["300","0","300"]],
    ["a missing epoch stops the walk", "300", "6", "MAX", "10", "0", [["10","1000","1000","1000"],["9","1000","1000","1000"],["7","1000","1000","1000"],["6","1000","1000","1000"]], ["300","0","0"]],
    ["entries out of order are read by position", "300", "6", "MAX", "10", "0", [["10","1000","1000","0"],["7","50","5000","0"],["9","1000","1000","0"],["6","1000","1000","0"]], ["300","0","0"]],
    ["products past 2^128 saturate", "18446744073709551612", "1", "MAX", "3", null, [["3","MAX","MAX","MAX"],["2","MAX","18446744073709551610","18446744073709551608"],["1","18446744073709551614","MAX","MAX"]], ["3689348814741910","18443054724894809702","0"]],
    ["the largest stake cooling", "MAX", "0", "1", "3", "0", [["3","MAX","MAX","MAX"],["2","MAX","18446744073709551610","18446744073709551608"],["1","18446744073709551614","MAX","MAX"]], ["18443054724894809705","0","18443054724894809705"]],
    ["zero stake", "0", "5", "MAX", "9", "0", [["10","1000","1000","0"],["9","1000","1000","0"],["8","1000","1000","0"],["7","1000","1000","0"],["6","1000","1000","0"],["5","1000","1000","0"]], ["0","0","0"]],
    ["mainnet-sized numbers", "2282880000", "1234", "MAX", "1236", "0", [["1236","415898724874982078","3104823948567","2899457210041"],["1235","415897519500000000","2900000000000","3100000000000"],["1234","415896000000000000","45000000000000000","41000000000000000"]], ["2282880000","0","0"]],
    ["mainnet-sized numbers cooling", "98765432101", "1233", "1234", "1237", "0", [["1236","415898724874982078","3104823948567","2899457210041"],["1235","415897519500000000","2900000000000","3100000000000"],["1234","415896000000000000","45000000000000000","41000000000000000"]], ["0","0","0"]],
    ["random 1", "1368", "29", "31", "34", "0", [["29","0","0","0"]], ["0","0","0"]],
    ["random 2", "4059", "15", "16", "19", null, [["20","84160","54484","150225"],["19","95778","0","0"],["18","24763","11402","34769"],["17","59170","51854","0"],["16","0","0","0"],["15","66890","15824","0"]], ["4059","0","4059"]],
    ["random 3", "598", "20", "MAX", "24", "24", [["24","0","0","0"],["23","88558","56291","147047"],["22","90477","70421","2003"]], ["598","0","0"]],
    ["random 4", "2419", "28", "31", "34", null, [["29","100184","64774","195023"],["28","81309","147885","0"],["27","38074","24247","10043"]], ["0","0","0"]],
    ["random 5", "842", "23", "MAX", "24", "0", [["23","88855","89685","148835"],["22","13002","23394","15855"],["21","33057","39238","19203"]], ["75","767","0"]],
    ["random 6", "408", "20", "MAX", "27", "0", [["25","0","0","0"],["24","56748","0","0"],["23","43993","79146","82804"],["22","23502","34418","28312"]], ["408","0","0"]],
    ["random 7", "4995", "23", "25", "26", "0", [["25","45058","49787","41515"]], ["4508","0","4508"]],
    ["random 8", "2526", "20", "MAX", "25", "0", [["26","16184","1058","0"],["25","81456","35214","122681"],["24","51805","95781","0"],["23","27135","0","0"],["22","29245","0","0"]], ["2526","0","0"]],
    ["random 9", "2636", "26", "26", "28", "25", [["27","7822","13802","4058"],["26","69497","0","16884"],["25","81004","89761","21731"],["24","0","0","0"]], ["0","0","0"]],
    ["random 10", "1574", "26", "29", "27", "0", [["27","2276","3539","0"]], ["1574","0","0"]],
    ["random 11", "879", "24", "MAX", "26", null, [["29","35336","11427","29463"],["28","30399","0","0"],["27","88729","0","0"],["26","0","0","0"]], ["879","0","0"]],
    ["random 12", "3776", "26", "28", "26", null, [["26","58077","39391","38181"]], ["0","3776","0"]],
    ["random 13", "3787", "27", "MAX", "29", null, [["27","99604","105937","0"],["26","95251","2499","39417"]], ["890","2897","0"]],
    ["random 14", "2672", "25", "26", "27", "26", [["26","83314","15628","71627"],["25","46188","52152","0"]], ["190","0","190"]],
    ["random 15", "2537", "21", "MAX", "24", "23", [["23","84331","64128","123511"]], ["2537","0","0"]],
    ["random 16", "82", "18", "MAX", "23", null, [["20","10797","15235","172"]], ["82","0","0"]],
    ["random 17", "271", "27", "MAX", "34", "27", [["28","47763","6158","0"]], ["271","0","0"]],
    ["random 18", "4215", "20", "MAX", "27", "0", [["20","0","0","0"],["19","3131","518","214"]], ["0","4215","0"]],
    ["random 19", "3382", "19", "21", "23", null, [["20","35858","0","11714"],["19","80045","0","0"],["18","96274","111600","25276"],["17","0","0","0"]], ["0","0","0"]],
    ["random 20", "4880", "20", "23", "24", null, [["25","43426","52282","55401"],["24","75153","130493","45537"],["23","13866","13971","3812"],["22","17036","0","15484"]], ["443","0","443"]],
    ["random 21", "3778", "22", "MAX", "23", null, [["22","22546","30807","8305"],["21","29512","31987","43723"],["20","67316","106620","28644"],["19","65532","52359","13215"]], ["691","3087","0"]],
    ["random 22", "2361", "25", "MAX", "25", "23", [["25","35266","12558","0"]], ["0","2361","0"]],
    ["random 23", "3610", "22", "MAX", "28", "24", [["24","28589","51764","24005"]], ["3610","0","0"]],
    ["random 24", "511", "22", "MAX", "27", "0", [["26","78247","152822","0"],["25","30333","15518","28075"],["24","33125","44322","45915"]], ["511","0","0"]]
];

function historyBytes(items, padded) {
    const bytes = new Uint8Array(padded ? Math.max(16392, 8 + 32 * items.length) : 8 + 32 * items.length);
    putU64(bytes, 0, BigInt(items.length));
    items.forEach((item, i) => item.forEach((value, k) => putU64(bytes, 8 + 32 * i + 8 * k, big(value))));
    return bytes;
}
function stakeAccountBytes(stake, activation, deactivation, tag = 2) {
    const bytes = new Uint8Array(200);
    bytes[0] = tag;
    putU64(bytes, 4, 2282880n);
    if (tag === 2) {
        bytes.fill(7, 124, 156);
        putU64(bytes, 156, stake);
        putU64(bytes, 164, activation);
        putU64(bytes, 172, deactivation);
        bytes.set([0, 0, 0, 0, 0, 0, 0xd0, 0x3f], 180);
    }
    return bytes;
}

test("the stake walk agrees with solana-stake-interface on the fixed cases, in every form", () => {
    STAKE_VECTORS.forEach(([name, stake, activation, deactivation, target, rate, items, want], i) => {
        const expected = { effective: big(want[0]), activating: big(want[1]), deactivating: big(want[2]) };
        const delegation = { stake: big(stake), activationEpoch: big(activation), deactivationEpoch: big(deactivation) };
        const newRateEpoch = rate === null ? null : big(rate);
        const bytes = historyBytes(items, i % 2 === 0);
        const record = items.map(([epoch, effective, activating, deactivating]) => ({ epoch: big(epoch), stakeHistory: { effective: big(effective), activating: big(activating), deactivating: big(deactivating) } }));
        const forms = [
            ["bytes", () => artemisStakeActivation(delegation, { epoch: big(target), history: bytes, newRateEpoch })],
            ["Kit's record", () => artemisStakeActivation(delegation, { epoch: big(target), history: record, newRateEpoch })],
            ["reader", () => artemisStakeActivation(delegation, { epoch: big(target), history: readArtemisStakeHistory(bytes), newRateEpoch })],
            ["account", () => artemisStakeActivation(stakeAccountBytes(big(stake), big(activation), big(deactivation)), { epoch: big(target), history: bytes, newRateEpoch })],
            ["text", () => artemisStakeActivation({ stake: String(big(stake)), activationEpoch: String(big(activation)), deactivationEpoch: String(big(deactivation)) },
                { epoch: String(big(target)), history: bytes, newRateEpoch: rate === null ? null : String(big(rate)) })]
        ];
        for (const [form, run] of forms) assert.deepEqual(run(), expected, name + " from " + form);
    });
});

test("stake activation inputs", () => {
    const history = [{ epoch: 3n, stakeHistory: { effective: 1000n, activating: 1000n, deactivating: 0n } }];
    const delegation = { stake: 100n, activationEpoch: 2n, deactivationEpoch: U64_MAX };
    // Without newRateEpoch the rate is 9% from epoch 0, as the stake program has it.
    assert.deepEqual(artemisStakeActivation(delegation, { epoch: 3n, history }), artemisStakeActivation(delegation, { epoch: 3n, history, newRateEpoch: 0n }));
    assert.ok(Object.isFrozen(artemisStakeActivation(delegation, { epoch: 3n, history })));
    // An initialized account has no delegation, and so nothing staked.
    assert.deepEqual(artemisStakeActivation(stakeAccountBytes(0n, 0n, 0n, 1), { epoch: 3n, history }), { effective: 0n, activating: 0n, deactivating: 0n });
    assert.deepEqual(artemisStakeActivation(stakeAccountBytes(0n, 0n, 0n, 0), { epoch: 3n, history }), { effective: 0n, activating: 0n, deactivating: 0n });
    assert.throws(() => artemisStakeActivation(stakeAccountBytes(0n, 0n, 0n, 4), { epoch: 3n, history }), RangeError);
    assert.throws(() => artemisStakeActivation(stakeAccountBytes(5n, 0n, 0n).subarray(0, 196), { epoch: 3n, history }), RangeError);
    assert.throws(() => artemisStakeActivation(delegation, null), TypeError);
    assert.throws(() => artemisStakeActivation(delegation, { epoch: 3n, history: 5 }), TypeError);
    assert.throws(() => artemisStakeActivation(delegation, { epoch: -1, history }), RangeError);
    assert.throws(() => artemisStakeActivation({ ...delegation, stake: 1.5 }, { epoch: 3n, history }), RangeError);
    assert.throws(() => artemisStakeActivation(null, { epoch: 3n, history }), TypeError);
});

// ---- Fetching over a stand-in RPC -------------------------------------------------------------

const SYSVAR_OWNER = "Sysvar1111111111111111111111111111111111111";
const STAKE_OWNER = "Stake11111111111111111111111111111111111111";
const FEATURE_OWNER = "Feature111111111111111111111111111111111111";
const NEW_RATE_FEATURE = "GwtDQBghCTBgmX2cpEGNPxTEBUTQRaDMGTr5qychdGMj";
const encoded = (owner, bytes, lamports = 1n) => ({ data: [base64.decode(bytes), "base64"], executable: false, lamports, owner, space: BigInt(bytes.length), rentEpoch: U64_MAX });
const clockAccount = (slot, epoch) => encoded(SYSVAR_OWNER, artemisSysvarCodec("clock").encode({ slot, epochStartTimestamp: 0n, epoch, leaderScheduleEpoch: epoch + 1n, unixTimestamp: 0n }));
const LIVE_RENT = base64.encode("DwoAAAAAAAAAAAAAAADwPzI=");
const RESERVE = 844600n;
const addressOf = n => encodeArtemisAddress(Uint8Array.from({ length: 32 }, (_, i) => (n * 7 + i * 13 + (n >> 8)) & 255));

/** A node with fixed accounts; `clockAt(call)` gives the clock each call sees, `slotAt(call)` its slot. */
function standInRpc(accounts, options = {}) {
    const rpc = {
        calls: [], scheduleCalls: 0,
        getEpochSchedule() {
            return { send: async () => { rpc.scheduleCalls++; return { slotsPerEpoch: 432000n, leaderScheduleSlotOffset: 432000n, warmup: false, firstNormalEpoch: 0n, firstNormalSlot: 0n }; } };
        },
        getMultipleAccounts(addresses, config) {
            return {
                send: async sendOptions => {
                    const call = rpc.calls.length;
                    rpc.calls.push({ addresses: addresses.slice(), config: { ...config }, sendOptions });
                    const slot = options.slotAt ? options.slotAt(call) : 1000n;
                    const value = addresses.map(address => {
                        if (address === ARTEMIS_SYSVAR_ADDRESSES.clock) return options.clockAt ? options.clockAt(call, slot) : clockAccount(slot, 100n);
                        return Object.prototype.hasOwnProperty.call(accounts, address) ? accounts[address] : null;
                    });
                    return { context: { slot }, value };
                }
            };
        },
        getAccountInfo(address, config) {
            return {
                send: async sendOptions => {
                    rpc.calls.push({ address, config: { ...config }, sendOptions });
                    return { context: { slot: 1000n }, value: Object.prototype.hasOwnProperty.call(accounts, address) ? accounts[address] : null };
                }
            };
        }
    };
    return rpc;
}
function stakeCluster(extra) {
    const history = [];
    for (let epoch = 99n; epoch >= 95n; epoch--) history.push({ epoch, stakeHistory: { effective: 1000000000n, activating: 1000000000n, deactivating: 1000000000n } });
    const historyBytesPadded = new Uint8Array(16392);
    historyBytesPadded.set(artemisSysvarCodec("stakeHistory").encode(history));
    const feature = new Uint8Array(9);
    feature[0] = 1;
    return Object.assign({
        [ARTEMIS_SYSVAR_ADDRESSES.stakeHistory]: encoded(SYSVAR_OWNER, historyBytesPadded),
        [ARTEMIS_SYSVAR_ADDRESSES.rent]: encoded(SYSVAR_OWNER, LIVE_RENT),
        [NEW_RATE_FEATURE]: encoded(FEATURE_OWNER, feature)
    }, extra);
}

test("one sysvar, as Kit's fetchSysvarX fetches it", async () => {
    const clock = clockAccount(1000n, 100n);
    const rpc = standInRpc({ [ARTEMIS_SYSVAR_ADDRESSES.clock]: clock, [ARTEMIS_SYSVAR_ADDRESSES.rent]: encoded(SYSVAR_OWNER, new Uint8Array(7)) });
    const signal = new AbortController().signal;
    const record = await fetchArtemisSysvar(rpc, "clock", { abortSignal: signal, commitment: "finalized", minContextSlot: 5n, encoding: "jsonParsed", dataSlice: { offset: 0, length: 40 } });
    assert.deepEqual(record, { slot: 1000n, epochStartTimestamp: 0n, epoch: 100n, leaderScheduleEpoch: 101n, unixTimestamp: 0n });
    assert.equal(rpc.calls[0].address, ARTEMIS_SYSVAR_ADDRESSES.clock);
    assert.deepEqual(rpc.calls[0].config, { commitment: "finalized", minContextSlot: 5n, dataSlice: { offset: 0, length: 40 }, encoding: "base64" });
    assert.equal(rpc.calls[0].sendOptions.abortSignal, signal);
    await assert.rejects(fetchArtemisSysvar(rpc, "epochRewards"), refusal(CODES.ACCOUNTS__ACCOUNT_NOT_FOUND, { address: ARTEMIS_SYSVAR_ADDRESSES.epochRewards }));
    // Kit drops the decoder's error; here it is the cause.
    await assert.rejects(fetchArtemisSysvar(rpc, "rent"), failedToDecode(ARTEMIS_SYSVAR_ADDRESSES.rent,
        cause => refusal(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: 7, codecDescription: "u64", expected: 8 })(cause)));
    const parsed = standInRpc({ [ARTEMIS_SYSVAR_ADDRESSES.clock]: { ...clock, data: { parsed: {} } } });
    await assert.rejects(fetchArtemisSysvar(parsed, "clock"), failedToDecode(ARTEMIS_SYSVAR_ADDRESSES.clock, cause => assert.ok(cause instanceof TypeError)));
    await assert.rejects(fetchArtemisSysvar(rpc, "instructions"), RangeError);
    await assert.rejects(fetchArtemisSysvar({}, "clock"), TypeError);
    assert.equal(rpc.calls.length, 3);
});

test("several sysvars from one request, all of one slot", async () => {
    const slotHashes = artemisSysvarCodec("slotHashes").encode([{ slot: 999n, hash: "7yCfKTaamnrmkAfefSgsonQ6rtwCfVaxQJircWb9K4Qj" }]);
    const accounts = stakeCluster({ [ARTEMIS_SYSVAR_ADDRESSES.slotHashes]: encoded(SYSVAR_OWNER, slotHashes) });
    const rpc = standInRpc(accounts);
    const fetched = await fetchArtemisSysvars(rpc, ["clock", "rent", "clock", "slotHashes"], { commitment: "confirmed" });
    assert.equal(rpc.calls.length, 1);
    assert.deepEqual(rpc.calls[0].addresses, [ARTEMIS_SYSVAR_ADDRESSES.clock, ARTEMIS_SYSVAR_ADDRESSES.rent, ARTEMIS_SYSVAR_ADDRESSES.slotHashes]);
    assert.deepEqual(rpc.calls[0].config, { commitment: "confirmed", encoding: "base64" });
    assert.deepEqual(Object.keys(fetched), ["slot", "clock", "rent", "slotHashes"]);
    assert.equal(fetched.slot, 1000n);
    assert.equal(fetched.clock.epoch, 100n);
    assert.deepEqual(fetched.rent, { lamportsPerByteYear: 2575n, exemptionThreshold: 1, burnPercent: 50 });
    assert.deepEqual(fetched.slotHashes, [{ slot: 999n, hash: "7yCfKTaamnrmkAfefSgsonQ6rtwCfVaxQJircWb9K4Qj" }]);
    assert.ok(Object.isFrozen(fetched));
    const readers = await fetchArtemisSysvars(rpc, ["slotHashes", "stakeHistory"], { inPlace: true });
    assert.deepEqual(rpc.calls[1].config, { encoding: "base64" });
    assert.equal(readers.slotHashes.find(999n), "7yCfKTaamnrmkAfefSgsonQ6rtwCfVaxQJircWb9K4Qj");
    assert.equal(readers.stakeHistory.find(97n).effective, 1000000000n);
    // The signal goes with the request, and the configuration without it.
    const signal = new AbortController().signal;
    await fetchArtemisSysvars(rpc, ["clock", "rent"], { abortSignal: signal, commitment: "confirmed" });
    assert.equal(rpc.calls[2].sendOptions.abortSignal, signal);
    assert.deepEqual(rpc.calls[2].config, { commitment: "confirmed", encoding: "base64" });
    await assert.rejects(fetchArtemisSysvars(rpc, ["clock", "slotHistory", "epochRewards"]),
        refusal(CODES.ACCOUNTS__ONE_OR_MORE_ACCOUNTS_NOT_FOUND, { addresses: [ARTEMIS_SYSVAR_ADDRESSES.slotHistory, ARTEMIS_SYSVAR_ADDRESSES.epochRewards] }));
    await assert.rejects(fetchArtemisSysvars(rpc, []), TypeError);
    await assert.rejects(fetchArtemisSysvars(rpc, ["clock", "fees"]), RangeError);
    assert.equal(rpc.calls.length, 4);
});

test("stake activations: what getStakeActivation answered, from one slot", async () => {
    const MAX = U64_MAX;
    const accounts = {
        full: [500000000n, 0n, MAX, 500000000n + RESERVE + 1000n],
        fresh: [400000000n, 100n, MAX, 400000000n + RESERVE + 7n],
        warming: [300000000n, 98n, MAX, 300000000n + RESERVE],
        leaving: [200000000n, 0n, 100n, 200000000n + RESERVE],
        gone: [100000000n, 0n, 90n, 100000000n + RESERVE + 5n],
        genesis: [700000000n, MAX, MAX, 700000000n + RESERVE],
        short: [600000000n, 0n, MAX, 10n]
    };
    const names = Object.keys(accounts);
    const addresses = names.map((_, i) => addressOf(i));
    const nodeAccounts = {};
    names.forEach((name, i) => {
        const [stake, activation, deactivation, lamports] = accounts[name];
        nodeAccounts[addresses[i]] = encoded(STAKE_OWNER, stakeAccountBytes(stake, activation, deactivation), lamports);
    });
    const initialized = addressOf(50);
    nodeAccounts[initialized] = encoded(STAKE_OWNER, stakeAccountBytes(0n, 0n, 0n, 1), RESERVE + 123n);
    const rpc = standInRpc(stakeCluster(nodeAccounts));
    const signal = new AbortController().signal;
    const result = await fetchArtemisStakeActivations(rpc, addresses.concat([initialized]), { commitment: "confirmed", abortSignal: signal });
    assert.equal(rpc.calls.length, 1);
    assert.deepEqual(rpc.calls[0].addresses.slice(0, 4), [ARTEMIS_SYSVAR_ADDRESSES.stakeHistory, ARTEMIS_SYSVAR_ADDRESSES.clock, ARTEMIS_SYSVAR_ADDRESSES.rent, NEW_RATE_FEATURE]);
    assert.deepEqual(rpc.calls[0].config, { commitment: "confirmed", encoding: "base64" });
    assert.equal(rpc.calls[0].sendOptions.abortSignal, signal);
    assert.equal(result.slot, 1000n);
    assert.equal(result.epoch, 100n);
    assert.ok(Object.isFrozen(result) && Object.isFrozen(result.activations) && Object.isFrozen(result.activations[0]));
    const byName = Object.fromEntries(names.map((name, i) => [name, result.activations[i]]));
    assert.deepEqual(byName.full, { address: addresses[0], state: "active", active: 500000000n, inactive: 1000n, effective: 500000000n, activating: 0n, deactivating: 0n });
    assert.deepEqual(byName.fresh, { address: addresses[1], state: "activating", active: 0n, inactive: 400000007n, effective: 0n, activating: 400000000n, deactivating: 0n });
    const warming = artemisStakeActivation({ stake: 300000000n, activationEpoch: 98n, deactivationEpoch: MAX }, { epoch: 100n, history: readArtemisStakeHistory(base64.encode(stakeCluster({})[ARTEMIS_SYSVAR_ADDRESSES.stakeHistory].data[0])) });
    assert.ok(warming.effective > 0n && warming.activating > 0n);
    assert.equal(byName.warming.state, "activating");
    assert.equal(byName.warming.effective, warming.effective);
    assert.equal(byName.warming.inactive, 300000000n - warming.effective);
    assert.deepEqual(byName.leaving, { address: addresses[3], state: "deactivating", active: 200000000n, inactive: 0n, effective: 200000000n, activating: 0n, deactivating: 200000000n });
    assert.deepEqual(byName.gone, { address: addresses[4], state: "inactive", active: 0n, inactive: 100000005n, effective: 0n, activating: 0n, deactivating: 0n });
    assert.equal(byName.genesis.state, "active");
    assert.equal(byName.genesis.active, 700000000n);
    // A balance under the stake and the reserve is no inactive stake at all.
    assert.equal(byName.short.inactive, 0n);
    assert.deepEqual(result.activations[7], { address: initialized, state: "inactive", active: 0n, inactive: 123n, effective: 0n, activating: 0n, deactivating: 0n });
    // The schedule is asked for once for each RPC object, by reads that begin together too, and not at all when it is given.
    await fetchArtemisStakeActivations(rpc, addresses.slice(0, 1));
    assert.equal(rpc.scheduleCalls, 1);
    const together = standInRpc(stakeCluster(nodeAccounts));
    const both = await Promise.all([fetchArtemisStakeActivations(together, addresses.slice(0, 1)), fetchArtemisStakeActivations(together, addresses.slice(1, 3))]);
    assert.deepEqual(both.map(read => read.activations.length), [1, 2]);
    assert.equal(together.scheduleCalls, 1);
    const given = standInRpc(stakeCluster(nodeAccounts));
    delete given.getEpochSchedule;
    const withSchedule = await fetchArtemisStakeActivations(given, addresses, { epochSchedule: { slotsPerEpoch: 432000, leaderScheduleSlotOffset: 432000, warmup: false, firstNormalEpoch: 0, firstNormalSlot: 0 } });
    assert.deepEqual(withSchedule.activations, result.activations.slice(0, 7));
    await assert.rejects(fetchArtemisStakeActivations(given, addresses), TypeError);
});

test("stake activations: without the feature the rate is 25%", async () => {
    const address = addressOf(1);
    const accounts = stakeCluster({ [address]: encoded(STAKE_OWNER, stakeAccountBytes(300000000n, 98n, U64_MAX), 300000000n + RESERVE) });
    const history = readArtemisStakeHistory(base64.encode(accounts[ARTEMIS_SYSVAR_ADDRESSES.stakeHistory].data[0]));
    const delegation = { stake: 300000000n, activationEpoch: 98n, deactivationEpoch: U64_MAX };
    delete accounts[NEW_RATE_FEATURE];
    const slow = await fetchArtemisStakeActivations(standInRpc(accounts), [address]);
    assert.equal(slow.activations[0].effective, artemisStakeActivation(delegation, { epoch: 100n, history, newRateEpoch: null }).effective);
    // A feature account not yet activated, or not under the feature program, counts as none.
    accounts[NEW_RATE_FEATURE] = encoded(FEATURE_OWNER, new Uint8Array(9));
    assert.deepEqual(await fetchArtemisStakeActivations(standInRpc(accounts), [address]), slow);
    const feature = new Uint8Array(9);
    feature[0] = 1;
    accounts[NEW_RATE_FEATURE] = encoded(SYSVAR_OWNER, feature);
    assert.deepEqual(await fetchArtemisStakeActivations(standInRpc(accounts), [address]), slow);
    // Activated at a slot of epoch 100: the step into epoch 99 is at 25% and the step into 100 at 9%.
    putU64(feature, 1, 100n * 432000n + 5n);
    accounts[NEW_RATE_FEATURE] = encoded(FEATURE_OWNER, feature);
    const dated = await fetchArtemisStakeActivations(standInRpc(accounts), [address]);
    const fast = artemisStakeActivation(delegation, { epoch: 100n, history, newRateEpoch: 0n }).effective;
    assert.equal(dated.activations[0].effective, artemisStakeActivation(delegation, { epoch: 100n, history, newRateEpoch: 100n }).effective);
    assert.notEqual(dated.activations[0].effective, slow.activations[0].effective);
    assert.notEqual(dated.activations[0].effective, fast);
});

test("stake activations past 96 accounts: later requests at the first one's slot or after, with the clock", async () => {
    const addresses = Array.from({ length: 250 }, (_, i) => addressOf(i + 100));
    const nodeAccounts = {};
    for (const address of addresses) nodeAccounts[address] = encoded(STAKE_OWNER, stakeAccountBytes(5000000n, 0n, U64_MAX), 5000000n + RESERVE);
    const rpc = standInRpc(stakeCluster(nodeAccounts), { slotAt: call => 1000n + BigInt(call) });
    const result = await fetchArtemisStakeActivations(rpc, addresses, { maxConcurrentRequests: 2, minContextSlot: 900n });
    assert.equal(rpc.calls.length, 3);
    assert.equal(rpc.calls[0].addresses.length, 100);
    assert.deepEqual(rpc.calls[0].addresses.slice(4), addresses.slice(0, 96));
    assert.equal(rpc.calls[0].config.minContextSlot, 900n);
    const later = rpc.calls.slice(1).sort((a, b) => a.addresses.length - b.addresses.length);
    assert.deepEqual(later.map(call => call.addresses.length), [56, 100]);
    for (const call of later) {
        assert.equal(call.addresses[0], ARTEMIS_SYSVAR_ADDRESSES.clock);
        assert.equal(call.config.minContextSlot, 1000n);
    }
    assert.deepEqual(result.activations.map(a => a.address), addresses);
    assert.ok(result.activations.every(a => a.state === "active" && a.active === 5000000n && a.inactive === 0n));
    assert.equal(result.slot, 1000n);
    await assert.rejects(fetchArtemisStakeActivations(rpc, addresses, { maxConcurrentRequests: 0 }), RangeError);
    await assert.rejects(fetchArtemisStakeActivations(rpc, addresses, { maxConcurrentRequests: 65 }), RangeError);
    await assert.rejects(fetchArtemisStakeActivations(rpc, "abc"), TypeError);
});

test("stake activations: an epoch that begins between requests means reading everything again", async () => {
    const addresses = Array.from({ length: 120 }, (_, i) => addressOf(i + 400));
    const nodeAccounts = {};
    for (const address of addresses) nodeAccounts[address] = encoded(STAKE_OWNER, stakeAccountBytes(5000000n, 0n, U64_MAX), 5000000n + RESERVE);
    // The second request lands in epoch 101; from then on every request does.
    const rpc = standInRpc(stakeCluster(nodeAccounts), {
        slotAt: call => call === 0 ? 432000n * 101n - 1n : 432000n * 101n + BigInt(call),
        clockAt: (call, slot) => clockAccount(slot, call === 0 ? 100n : 101n)
    });
    const result = await fetchArtemisStakeActivations(rpc, addresses);
    assert.equal(rpc.calls.length, 4);
    assert.equal(rpc.calls[2].addresses.length, 100);
    assert.equal(rpc.calls[2].config.minContextSlot, 432000n * 101n + 1n);
    assert.equal(rpc.calls[3].config.minContextSlot, 432000n * 101n + 2n);
    assert.equal(result.epoch, 101n);
    assert.equal(result.slot, 432000n * 101n + 2n);
    // An epoch that begins during each of three reads is an error.
    const restless = standInRpc(stakeCluster(nodeAccounts), { slotAt: call => 1000n + BigInt(call), clockAt: (call, slot) => clockAccount(slot, BigInt(call)) });
    await assert.rejects(fetchArtemisStakeActivations(restless, addresses), error => error instanceof Error && /three reads/.test(error.message));
    assert.equal(restless.calls.length, 6);
});

test("stake activations: the schedule's request is shared without a caller's signal, and one that fails is asked again", async () => {
    const address = addressOf(7);
    const nodeAccounts = { [address]: encoded(STAKE_OWNER, stakeAccountBytes(5000000n, 0n, U64_MAX), 5000000n + RESERVE) };
    const schedule = { slotsPerEpoch: 432000n, leaderScheduleSlotOffset: 432000n, warmup: false, firstNormalEpoch: 0n, firstNormalSlot: 0n };
    // One caller's abort ends that caller's wait; the read that began beside it still gets the schedule.
    const slow = standInRpc(stakeCluster(nodeAccounts));
    let answer;
    const gate = new Promise(resolve => { answer = resolve; });
    slow.getEpochSchedule = () => ({ send: async (...sendArguments) => { slow.scheduleSends = (slow.scheduleSends || 0) + 1; slow.scheduleArguments = sendArguments; await gate; return schedule; } });
    const controller = new AbortController(), reason = new Error("first gave up");
    const first = fetchArtemisStakeActivations(slow, [address], { abortSignal: controller.signal });
    const second = fetchArtemisStakeActivations(slow, [address]);
    controller.abort(reason);
    answer();
    await assert.rejects(first, error => error === reason);
    assert.equal((await second).activations[0].state, "active");
    assert.equal(slow.scheduleSends, 1);
    assert.deepEqual(slow.scheduleArguments, []);
    // A schedule that fails reaches each read that waited on it, and the next read asks again.
    const flaky = standInRpc(stakeCluster(nodeAccounts));
    let refusals = 1;
    flaky.getEpochSchedule = () => ({ send: async () => {
        flaky.scheduleSends = (flaky.scheduleSends || 0) + 1;
        if (refusals-- > 0) throw new Error("busy");
        return schedule;
    } });
    const settled = read => read.then(() => "answered", error => "refused: " + error.message);
    assert.deepEqual(await Promise.all([settled(fetchArtemisStakeActivations(flaky, [address])), settled(fetchArtemisStakeActivations(flaky, [address]))]), ["refused: busy", "refused: busy"]);
    assert.equal(flaky.scheduleSends, 1);
    assert.equal((await fetchArtemisStakeActivations(flaky, [address])).activations[0].state, "active");
    await fetchArtemisStakeActivations(flaky, [address]);
    assert.equal(flaky.scheduleSends, 2);
});

test("stake activations: a request that fails ends the read, and no request is sent after it", async () => {
    const addresses = Array.from({ length: 1000 }, (_, i) => addressOf(i + 2000));
    const nodeAccounts = {};
    for (const address of addresses) nodeAccounts[address] = encoded(STAKE_OWNER, stakeAccountBytes(5000000n, 0n, U64_MAX), 5000000n + RESERVE);
    const node = standInRpc(stakeCluster(nodeAccounts));
    // Each request waits until the test answers or refuses it.
    const pending = [];
    const rpc = {
        getEpochSchedule: node.getEpochSchedule,
        getMultipleAccounts: (keys, config) => ({
            send: sendOptions => new Promise((resolve, reject) => pending.push({ answer: () => node.getMultipleAccounts(keys, config).send(sendOptions).then(resolve), reject }))
        })
    };
    const turn = () => new Promise(resolve => setTimeout(resolve, 0));
    const read = fetchArtemisStakeActivations(rpc, addresses);
    read.catch(() => {});
    await turn();
    assert.equal(pending.length, 1);
    pending[0].answer();
    await turn();
    // Ten more requests are needed; four lanes send one each.
    assert.equal(pending.length, 5);
    pending[2].reject(new Error("node refused part 2"));
    await assert.rejects(read, /node refused part 2/);
    for (const i of [1, 3, 4]) pending[i].answer();
    await turn();
    await turn();
    assert.equal(pending.length, 5);
});

test("stake activations: missing and foreign accounts", async () => {
    const good = addressOf(1), missing = addressOf(2), foreign = addressOf(3), empty = addressOf(4), pool = addressOf(5);
    const nodeAccounts = {
        [good]: encoded(STAKE_OWNER, stakeAccountBytes(5n, 0n, U64_MAX), 5n + RESERVE),
        [foreign]: encoded("11111111111111111111111111111111", stakeAccountBytes(5n, 0n, U64_MAX), 5n + RESERVE),
        [empty]: encoded(STAKE_OWNER, new Uint8Array(200), RESERVE),
        [pool]: encoded(STAKE_OWNER, stakeAccountBytes(0n, 0n, 0n, 3), RESERVE)
    };
    const rpc = standInRpc(stakeCluster(nodeAccounts));
    await assert.rejects(fetchArtemisStakeActivations(rpc, [good, missing]), refusal(CODES.ACCOUNTS__ONE_OR_MORE_ACCOUNTS_NOT_FOUND, { addresses: [missing] }));
    await assert.rejects(fetchArtemisStakeActivations(rpc, [good, foreign]), failedToDecode(foreign, cause => assert.ok(cause instanceof TypeError)));
    await assert.rejects(fetchArtemisStakeActivations(rpc, [empty]), failedToDecode(empty, cause => assert.ok(cause instanceof RangeError)));
    await assert.rejects(fetchArtemisStakeActivations(rpc, [pool]), failedToDecode(pool, cause => assert.ok(cause instanceof RangeError)));
    const noRent = stakeCluster(nodeAccounts);
    delete noRent[ARTEMIS_SYSVAR_ADDRESSES.rent];
    await assert.rejects(fetchArtemisStakeActivations(standInRpc(noRent), [good]), refusal(CODES.ACCOUNTS__ONE_OR_MORE_ACCOUNTS_NOT_FOUND, { addresses: [ARTEMIS_SYSVAR_ADDRESSES.rent] }));
    const badHistory = stakeCluster(nodeAccounts);
    badHistory[ARTEMIS_SYSVAR_ADDRESSES.stakeHistory] = encoded(SYSVAR_OWNER, u64Bytes(3n));
    await assert.rejects(fetchArtemisStakeActivations(standInRpc(badHistory), [good]), failedToDecode(ARTEMIS_SYSVAR_ADDRESSES.stakeHistory));
    assert.deepEqual((await fetchArtemisStakeActivations(rpc, [])).activations, []);
});

"use strict";

const { encodeArtemisAddress, tryDecodeArtemisAddress } = require("./address-core.js");
const { createArtemisTextCodec } = require("./text-core.js");
const { ArtemisSolanaError, ARTEMIS_SOLANA_ERROR_CODES } = require("./errors-core.js");
const { getArtemisAbortablePromise } = require("./promises-core.js");

// The runtime's sysvar accounts. Kit's @solana/sysvars reads them into records,
// and so does artemisSysvarCodec: the same records from the same bytes, and the
// same codes and contexts when the bytes are wrong. Beyond that package, slot
// history, slot hashes and stake history are read in place, where a lookup is
// a few reads of the account's bytes, nothing is copied, and a decoded record
// is 16,384 bigints or 512 hashes as text.

const ARTEMIS_SYSVAR_ADDRESSES = Object.freeze({
    clock: "SysvarC1ock11111111111111111111111111111111",
    epochRewards: "SysvarEpochRewards1111111111111111111111111",
    epochSchedule: "SysvarEpochSchedu1e111111111111111111111111",
    instructions: "Sysvar1nstructions1111111111111111111111111",
    lastRestartSlot: "SysvarLastRestartS1ot1111111111111111111111",
    recentBlockhashes: "SysvarRecentB1ockHashes11111111111111111111",
    rent: "SysvarRent111111111111111111111111111111111",
    slotHashes: "SysvarS1otHashes111111111111111111111111111",
    slotHistory: "SysvarS1otHistory11111111111111111111111111",
    stakeHistory: "SysvarStakeHistory1111111111111111111111111"
});

const CODES = ARTEMIS_SOLANA_ERROR_CODES;
const TWO32 = 4294967296;
const U8_RANGE = [0, 255], U64_RANGE = [0n, 0xffffffffffffffffn];
const I64_RANGE = [-0x8000000000000000n, 0x7fffffffffffffffn], U128_RANGE = [0n, 0xffffffffffffffffffffffffffffffffn];

// ---- Numbers in little-endian bytes ------------------------------------------
// A record or a list is read and written through one DataView, made once for
// each call of a decoder or an encoder: getBigUint64 on a view at hand is one
// call, where a bigint put together from two halves is four operations. On a
// Seeker (Hermes) 16,384 words were read in 2.2 ms that way against 9.0 ms, and
// written in 0.9 ms against 7.6 ms; on Node the gain is of the same order. Kit
// makes a view, and a copy of the bytes, for each number. A single number on
// its own, as the readers ask for, is read byte by byte instead, where a view
// would be an object made for one read.

/** A view of the same memory as the bytes: nothing is copied. */
const viewOf = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function u32(bytes, at) {
    return (bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16 | bytes[at + 3] << 24) >>> 0;
}
function u64(bytes, at) {
    const low = u32(bytes, at), high = u32(bytes, at + 4);
    return high < 0x200000 ? BigInt(high * TWO32 + low) : BigInt(high) << 32n | BigInt(low);
}
const float = new Float64Array(1), floatBytes = new Uint8Array(float.buffer);
const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
function f64(bytes, at) {
    for (let i = 0; i < 8; i++) floatBytes[LITTLE ? i : 7 - i] = bytes[at + i];
    return float[0];
}
function putU32(bytes, at, value) {
    bytes[at] = value; bytes[at + 1] = value >>> 8; bytes[at + 2] = value >>> 16; bytes[at + 3] = value >>> 24;
}
/** A bigint between -2^63 and 2^64: its low 64 bits, which is the two's complement of a negative one. */
function putU64(bytes, at, value) {
    putU32(bytes, at, Number(value & 0xffffffffn));
    putU32(bytes, at + 4, Number(value >> 32n & 0xffffffffn));
}

// ---- Kit's refusals -----------------------------------------------------------

/** Kit's check before writing a number: the value itself goes into the context. */
function inRange(name, range, value) {
    if (value < range[0] || value > range[1]) {
        throw new ArtemisSolanaError(CODES.CODECS__NUMBER_OUT_OF_RANGE, { codecDescription: name, max: range[1], min: range[0], value });
    }
    return value;
}
// A field is checked and converted where Kit writes it, so of the values the
// first to fail is the one Kit names. Nothing is written until every field has
// passed: a refused value leaves the caller's bytes as they were, where Kit has
// written the fields before it, and a buffer too short is reported once the
// values have passed, where Kit reports it at the first field that does not fit.
const toU64 = value => BigInt(inRange("u64", U64_RANGE, value));
const toI64 = value => BigInt(inRange("i64", I64_RANGE, value));
const toU128 = value => BigInt(inRange("u128", U128_RANGE, value));
const toU8 = value => Number(inRange("u8", U8_RANGE, value));
/** Kit's u64 read: nothing left is an empty array, too little is a short one. */
function kitU64(bytes, at) {
    if (bytes.length - at < 8) refuseShort(bytes, at, LAST_RESTART);
    return u64(bytes, at);
}
/**
 * Kit reads a record field by field, so a record that is too short is refused
 * by the first field that does not fit: a number with nothing left as empty,
 * otherwise as too few bytes, and a hash, read through Kit's fixed-size
 * wrapper, always as too few bytes.
 */
function refuseShort(bytes, at, fields) {
    for (let i = 0; i < fields.length; i += 2) {
        const name = fields[i], size = fields[i + 1], left = bytes.length - at;
        if (left < size) {
            if (left <= 0 && name !== "fixCodecSize") throw new ArtemisSolanaError(CODES.CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY, { codecDescription: name });
            throw new ArtemisSolanaError(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: left, codecDescription: name, expected: size });
        }
        at += size;
    }
    throw new RangeError("Expected a record that does not fit");
}
function requireBytes(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected the account's bytes as a Uint8Array");
    return bytes;
}
function requireOffset(offset) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError("Expected a byte offset");
    return offset;
}
function requireRoom(bytes, offset, size) {
    requireBytes(bytes);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset + size > bytes.length) throw new RangeError("offset is out of bounds");
}

let base58Text;
const base58 = () => base58Text ??= createArtemisTextCodec("base58");
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Kit's blockhash check, with Kit's three refusals: its length as text, a character that is not a digit, its length as bytes. */
function hashBytes(value) {
    const bytes = tryDecodeArtemisAddress(value);
    if (bytes !== null) return bytes;
    if (typeof value !== "string") throw new TypeError("Expected a blockhash as text");
    if (value.length < 32 || value.length > 44) throw new ArtemisSolanaError(CODES.BLOCKHASH_STRING_LENGTH_OUT_OF_RANGE, { actualLength: value.length });
    for (let i = 0; i < value.length; i++) {
        if (BASE58_ALPHABET.indexOf(value[i]) < 0) throw new ArtemisSolanaError(CODES.CODECS__INVALID_STRING_FOR_BASE, { alphabet: BASE58_ALPHABET, base: 58, value });
    }
    throw new ArtemisSolanaError(CODES.INVALID_BLOCKHASH_BYTE_LENGTH, { actualLength: base58().encode(value).length });
}
const hashText = (bytes, at) => encodeArtemisAddress(bytes.subarray(at, at + 32));
/** Kit's lamports encoder takes a bigint or an amount object and writes its `raw`. */
const lamportsOf = value => typeof value === "bigint" ? value : value.raw;

// ---- Kit's records -------------------------------------------------------------
// Field order, key order, number types and refusals as Kit 8.6.0's decoders
// give them: bigints for every 64- and 128-bit field, a number for the rent
// threshold and burn, text for hashes, and a flag true only for the byte 1.

const CLOCK = ["u64", 8, "i64", 8, "u64", 8, "u64", 8, "i64", 8];
function readClock(bytes, offset) {
    if (bytes.length - offset < 40) refuseShort(bytes, offset, CLOCK);
    const view = viewOf(bytes);
    return [{
        slot: view.getBigUint64(offset, true), epochStartTimestamp: view.getBigInt64(offset + 8, true), epoch: view.getBigUint64(offset + 16, true),
        leaderScheduleEpoch: view.getBigUint64(offset + 24, true), unixTimestamp: view.getBigInt64(offset + 32, true)
    }, offset + 40];
}
function writeClock(value, bytes, offset) {
    const slot = toU64(value.slot), start = toI64(value.epochStartTimestamp), epoch = toU64(value.epoch);
    const leader = toU64(value.leaderScheduleEpoch), now = toI64(value.unixTimestamp);
    requireRoom(bytes, offset, 40);
    const view = viewOf(bytes);
    view.setBigUint64(offset, slot, true); view.setBigInt64(offset + 8, start, true); view.setBigUint64(offset + 16, epoch, true);
    view.setBigUint64(offset + 24, leader, true); view.setBigInt64(offset + 32, now, true);
    return offset + 40;
}

const EPOCH_REWARDS = ["u64", 8, "u64", 8, "fixCodecSize", 32, "u128", 16, "u64", 8, "u64", 8, "u8", 1];
function readEpochRewards(bytes, offset) {
    if (bytes.length - offset < 81) refuseShort(bytes, offset, EPOCH_REWARDS);
    const view = viewOf(bytes);
    return [{
        distributionStartingBlockHeight: view.getBigUint64(offset, true), numPartitions: view.getBigUint64(offset + 8, true),
        parentBlockhash: hashText(bytes, offset + 16), totalPoints: view.getBigUint64(offset + 56, true) << 64n | view.getBigUint64(offset + 48, true),
        totalRewards: view.getBigUint64(offset + 64, true), distributedRewards: view.getBigUint64(offset + 72, true), active: bytes[offset + 80] === 1
    }, offset + 81];
}
function writeEpochRewards(value, bytes, offset) {
    const height = toU64(value.distributionStartingBlockHeight), partitions = toU64(value.numPartitions);
    const hash = hashBytes(value.parentBlockhash), points = toU128(value.totalPoints);
    const total = toU64(lamportsOf(value.totalRewards)), paid = toU64(lamportsOf(value.distributedRewards));
    requireRoom(bytes, offset, 81);
    const view = viewOf(bytes);
    view.setBigUint64(offset, height, true); view.setBigUint64(offset + 8, partitions, true); bytes.set(hash, offset + 16);
    // setBigUint64 writes a value's low 64 bits.
    view.setBigUint64(offset + 48, points, true); view.setBigUint64(offset + 56, points >> 64n, true);
    view.setBigUint64(offset + 64, total, true); view.setBigUint64(offset + 72, paid, true);
    bytes[offset + 80] = value.active ? 1 : 0;
    return offset + 81;
}

const EPOCH_SCHEDULE = ["u64", 8, "u64", 8, "u8", 1, "u64", 8, "u64", 8];
function readEpochSchedule(bytes, offset) {
    if (bytes.length - offset < 33) refuseShort(bytes, offset, EPOCH_SCHEDULE);
    const view = viewOf(bytes);
    return [{
        slotsPerEpoch: view.getBigUint64(offset, true), leaderScheduleSlotOffset: view.getBigUint64(offset + 8, true), warmup: bytes[offset + 16] === 1,
        firstNormalEpoch: view.getBigUint64(offset + 17, true), firstNormalSlot: view.getBigUint64(offset + 25, true)
    }, offset + 33];
}
function writeEpochSchedule(value, bytes, offset) {
    const slots = toU64(value.slotsPerEpoch), leader = toU64(value.leaderScheduleSlotOffset);
    const warmup = value.warmup ? 1 : 0, epoch = toU64(value.firstNormalEpoch), slot = toU64(value.firstNormalSlot);
    requireRoom(bytes, offset, 33);
    const view = viewOf(bytes);
    view.setBigUint64(offset, slots, true); view.setBigUint64(offset + 8, leader, true); bytes[offset + 16] = warmup;
    view.setBigUint64(offset + 17, epoch, true); view.setBigUint64(offset + 25, slot, true);
    return offset + 33;
}

const LAST_RESTART = ["u64", 8];
function readLastRestartSlot(bytes, offset) {
    if (bytes.length - offset < 8) refuseShort(bytes, offset, LAST_RESTART);
    return [{ lastRestartSlot: u64(bytes, offset) }, offset + 8];
}
function writeLastRestartSlot(value, bytes, offset) {
    const slot = toU64(value.lastRestartSlot);
    requireRoom(bytes, offset, 8);
    putU64(bytes, offset, slot);
    return offset + 8;
}

const RENT = ["u64", 8, "f64", 8, "u8", 1];
function readRent(bytes, offset) {
    if (bytes.length - offset < 17) refuseShort(bytes, offset, RENT);
    const view = viewOf(bytes);
    return [{ lamportsPerByteYear: view.getBigUint64(offset, true), exemptionThreshold: view.getFloat64(offset + 8, true), burnPercent: bytes[offset + 16] }, offset + 17];
}
function writeRent(value, bytes, offset) {
    const price = toU64(lamportsOf(value.lamportsPerByteYear)), threshold = Number(value.exemptionThreshold), burn = toU8(value.burnPercent);
    requireRoom(bytes, offset, 17);
    const view = viewOf(bytes);
    view.setBigUint64(offset, price, true); view.setFloat64(offset + 8, threshold, true); bytes[offset + 16] = burn;
    return offset + 17;
}

// Lists behind a u64 count. Kit answers an empty list when no byte is left for
// the count, and otherwise reads entry by entry until one does not fit.
function readCount(bytes, offset, entry, name) {
    const left = bytes.length - offset;
    if (left < 8) throw new ArtemisSolanaError(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: left, codecDescription: "u64", expected: 8 });
    const count = u64(bytes, offset), room = Math.floor((left - 8) / entry.size);
    if (count > BigInt(room)) refuseShort(bytes, offset + 8 + room * entry.size, entry.fields);
    return Number(count);
}
const HASH_ENTRY = { size: 40, fields: ["u64", 8, "fixCodecSize", 32] };
const BLOCKHASH_ENTRY = { size: 40, fields: ["fixCodecSize", 32, "u64", 8] };
const STAKE_ENTRY = { size: 32, fields: ["u64", 8, "u64", 8, "u64", 8, "u64", 8] };

function readSlotHashes(bytes, offset) {
    if (offset >= bytes.length) return [[], offset];
    const count = readCount(bytes, offset, HASH_ENTRY), list = new Array(count), view = viewOf(bytes);
    for (let i = 0, at = offset + 8; i < count; i++, at += 40) list[i] = { slot: view.getBigUint64(at, true), hash: hashText(bytes, at + 8) };
    return [list, offset + 8 + count * 40];
}
function writeSlotHashes(list, bytes, offset) {
    const slots = new Array(list.length), hashes = new Array(list.length);
    for (let i = 0; i < list.length; i++) {
        slots[i] = toU64(list[i].slot);
        hashes[i] = hashBytes(list[i].hash);
    }
    requireRoom(bytes, offset, 8 + 40 * list.length);
    const view = viewOf(bytes);
    view.setBigUint64(offset, BigInt(list.length), true);
    for (let i = 0, at = offset + 8; i < list.length; i++, at += 40) {
        view.setBigUint64(at, slots[i], true);
        bytes.set(hashes[i], at + 8);
    }
    return offset + 8 + 40 * list.length;
}

function readRecentBlockhashes(bytes, offset) {
    if (offset >= bytes.length) return [[], offset];
    const count = readCount(bytes, offset, BLOCKHASH_ENTRY), list = new Array(count), view = viewOf(bytes);
    for (let i = 0, at = offset + 8; i < count; i++, at += 40) {
        list[i] = { blockhash: hashText(bytes, at), feeCalculator: { lamportsPerSignature: view.getBigUint64(at + 32, true) } };
    }
    return [list, offset + 8 + count * 40];
}
function writeRecentBlockhashes(list, bytes, offset) {
    const hashes = new Array(list.length), fees = new Array(list.length);
    for (let i = 0; i < list.length; i++) {
        hashes[i] = hashBytes(list[i].blockhash);
        fees[i] = toU64(lamportsOf(list[i].feeCalculator.lamportsPerSignature));
    }
    requireRoom(bytes, offset, 8 + 40 * list.length);
    const view = viewOf(bytes);
    view.setBigUint64(offset, BigInt(list.length), true);
    for (let i = 0, at = offset + 8; i < list.length; i++, at += 40) {
        bytes.set(hashes[i], at);
        view.setBigUint64(at + 32, fees[i], true);
    }
    return offset + 8 + 40 * list.length;
}

function readStakeHistory(bytes, offset) {
    if (offset >= bytes.length) return [[], offset];
    const count = readCount(bytes, offset, STAKE_ENTRY), list = new Array(count), view = viewOf(bytes);
    for (let i = 0, at = offset + 8; i < count; i++, at += 32) {
        list[i] = {
            epoch: view.getBigUint64(at, true),
            stakeHistory: { effective: view.getBigUint64(at + 8, true), activating: view.getBigUint64(at + 16, true), deactivating: view.getBigUint64(at + 24, true) }
        };
    }
    return [list, offset + 8 + count * 32];
}
function writeStakeHistory(list, bytes, offset) {
    const values = new Array(list.length * 4);
    for (let i = 0; i < list.length; i++) {
        const entry = list[i], stake = entry.stakeHistory;
        values[4 * i] = toU64(entry.epoch);
        values[4 * i + 1] = toU64(lamportsOf(stake.effective));
        values[4 * i + 2] = toU64(lamportsOf(stake.activating));
        values[4 * i + 3] = toU64(lamportsOf(stake.deactivating));
    }
    requireRoom(bytes, offset, 8 + 32 * list.length);
    const view = viewOf(bytes);
    view.setBigUint64(offset, BigInt(list.length), true);
    for (let i = 0, at = offset + 8; i < values.length; i++, at += 8) view.setBigUint64(at, values[i], true);
    return offset + 8 + 32 * list.length;
}

// Slot history is a bit for each of the last 2^20 slots: a one-byte option tag,
// a count of 16,384 words, the words, the count of bits and the next slot.
const HISTORY_SIZE = 131097, HISTORY_WORDS = 16384, HISTORY_BITS = 1048576, HISTORY_TAIL = 9 + 8 * HISTORY_WORDS;
const HISTORY_NAME = "SysvarSlotHistoryCodec";
/**
 * Kit's checks in Kit's order: the whole array's length, the tag, the count of
 * words and the count of bits. Kit checks the length of the array and not of
 * what follows the offset, so with an offset past zero the last field runs out
 * of bytes, as it does there.
 */
function readSlotHistory(bytes, offset) {
    if (bytes.length !== HISTORY_SIZE) {
        throw new ArtemisSolanaError(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: bytes.length, codecDescription: HISTORY_NAME, expected: HISTORY_SIZE });
    }
    const discriminator = bytes[offset];
    if (discriminator !== 1) {
        throw new ArtemisSolanaError(CODES.CODECS__ENUM_DISCRIMINATOR_OUT_OF_RANGE, { discriminator, formattedValidDiscriminators: "1", validDiscriminators: [1] });
    }
    const words = kitU64(bytes, offset + 1);
    if (words !== 16384n) throw new ArtemisSolanaError(CODES.CODECS__INVALID_NUMBER_OF_ITEMS, { actual: words, codecDescription: HISTORY_NAME, expected: HISTORY_WORDS });
    const start = offset + 9, tail = start + 8 * HISTORY_WORDS;
    if (bytes.length < tail) refuseShort(bytes, start + 8 * Math.floor((bytes.length - start) / 8), LAST_RESTART);
    const bits = new Array(HISTORY_WORDS), view = viewOf(bytes);
    for (let i = 0, at = start; i < HISTORY_WORDS; i++, at += 8) bits[i] = view.getBigUint64(at, true);
    const length = kitU64(bytes, tail);
    if (length !== 1048576n) throw new ArtemisSolanaError(CODES.CODECS__INVALID_NUMBER_OF_ITEMS, { actual: length, codecDescription: HISTORY_NAME, expected: HISTORY_BITS });
    return [{ bits, nextSlot: kitU64(bytes, tail + 8) }, tail + 16];
}
function writeSlotHistory(value, bytes, offset) {
    const bits = value.bits;
    if (bits.length !== HISTORY_WORDS) throw new ArtemisSolanaError(CODES.CODECS__INVALID_NUMBER_OF_ITEMS, { actual: bits.length, codecDescription: "array", expected: HISTORY_WORDS });
    const words = new Array(HISTORY_WORDS);
    for (let i = 0; i < HISTORY_WORDS; i++) words[i] = toU64(bits[i]);
    const next = toU64(value.nextSlot);
    requireRoom(bytes, offset, HISTORY_SIZE);
    const view = viewOf(bytes);
    bytes[offset] = 1;
    view.setBigUint64(offset + 1, 16384n, true);
    for (let i = 0, at = offset + 9; i < HISTORY_WORDS; i++, at += 8) view.setBigUint64(at, words[i], true);
    view.setBigUint64(offset + HISTORY_TAIL, 1048576n, true);
    view.setBigUint64(offset + HISTORY_TAIL + 8, next, true);
    return offset + HISTORY_SIZE;
}

function fixedCodec(fixedSize, read, write) {
    return Object.freeze({
        fixedSize,
        read: (bytes, offset = 0) => read(requireBytes(bytes), requireOffset(offset)),
        write,
        decode: (bytes, offset = 0) => read(requireBytes(bytes), requireOffset(offset))[0],
        encode: value => {
            const bytes = new Uint8Array(fixedSize);
            write(value, bytes, 0);
            return bytes;
        }
    });
}
/** A list to encode is an array: anything else would be sized as NaN, or an array-like taken where Kit refuses it. */
function requireList(list) {
    if (!Array.isArray(list)) throw new TypeError("Expected the entries as an array");
    return list;
}
function listCodec(entrySize, read, write) {
    const size = list => 8 + entrySize * requireList(list).length;
    return Object.freeze({
        getSizeFromValue: size,
        maxSize: undefined,
        read: (bytes, offset = 0) => read(requireBytes(bytes), requireOffset(offset)),
        write: (list, bytes, offset) => write(requireList(list), bytes, offset),
        decode: (bytes, offset = 0) => read(requireBytes(bytes), requireOffset(offset))[0],
        encode: list => {
            const bytes = new Uint8Array(size(list));
            write(list, bytes, 0);
            return bytes;
        }
    });
}
const CODEC_MAKERS = {
    clock: () => fixedCodec(40, readClock, writeClock),
    epochRewards: () => fixedCodec(81, readEpochRewards, writeEpochRewards),
    epochSchedule: () => fixedCodec(33, readEpochSchedule, writeEpochSchedule),
    lastRestartSlot: () => fixedCodec(8, readLastRestartSlot, writeLastRestartSlot),
    recentBlockhashes: () => listCodec(40, readRecentBlockhashes, writeRecentBlockhashes),
    rent: () => fixedCodec(17, readRent, writeRent),
    slotHashes: () => listCodec(40, readSlotHashes, writeSlotHashes),
    slotHistory: () => fixedCodec(HISTORY_SIZE, readSlotHistory, writeSlotHistory),
    stakeHistory: () => listCodec(32, readStakeHistory, writeStakeHistory)
};
const codecs = Object.create(null);
/**
 * Kit's encoder, decoder and codec for one sysvar, in one object: `read` and
 * `decode`, `write` and `encode`, and `fixedSize` or `getSizeFromValue`.
 */
function artemisSysvarCodec(name) {
    if (typeof name !== "string" || !Object.prototype.hasOwnProperty.call(CODEC_MAKERS, name)) {
        throw new RangeError("Expected one of " + Object.keys(CODEC_MAKERS).join(", "));
    }
    return codecs[name] ??= CODEC_MAKERS[name]();
}

// ---- Read in place ---------------------------------------------------------------
// Slots and epochs are kept as numbers while they fit in 53 bits, which a slot
// does for some 57 million years at 200 ms a slot; a larger one is compared
// as a bigint. Answers are bigints, as Kit's types have them.

const MAX_SAFE = 9007199254740991;
const SAFE_BIG = 9007199254740991n;
/** A slot or epoch as a number when it fits in 53 bits, else as a bigint; anything else is refused. */
function wholeOf(value, what) {
    if (typeof value === "number") {
        if (Number.isSafeInteger(value) && value >= 0) return value;
    } else if (typeof value === "bigint") {
        if (value >= 0n && value <= 0xffffffffffffffffn) return value <= SAFE_BIG ? Number(value) : value;
    }
    throw new RangeError("Expected " + what + " as a whole number from 0 to 2^64 - 1");
}
/** A u64 field as a number when it fits in 53 bits, else as a bigint. */
function plainU64(bytes, at) {
    const low = u32(bytes, at), high = u32(bytes, at + 4);
    return high < 0x200000 ? high * TWO32 + low : BigInt(high) << 32n | BigInt(low);
}
const big = value => typeof value === "bigint" ? value : BigInt(value);

/**
 * Slot history read in place: the runtime's check of one slot against the
 * last 2^20, without the 16,384 bigints of the record. Nothing is copied: the
 * bits are read from the given bytes when a slot is checked, so the bytes are
 * to stay as they are while the reader is in use.
 */
function readArtemisSlotHistory(bytes) {
    requireBytes(bytes);
    readSlotHistoryHeader(bytes);
    const nextSlot = u64(bytes, HISTORY_TAIL + 8), next = plainU64(bytes, HISTORY_TAIL + 8);
    // The newest slot is the one before next, which for a next of 0 wraps to the top of u64 as
    // the runtime's release build wraps it; the oldest is 2^20 slots before next, or slot 0.
    const newest = nextSlot === 0n ? U64_MAX : nextSlot - 1n, oldest = nextSlot > 1048576n ? nextSlot - 1048576n : 0n;
    const newestPlain = typeof next === "number" && next > 0 ? next - 1 : newest, oldestPlain = typeof next === "number" ? Math.max(0, next - HISTORY_BITS) : oldest;
    function check(slot) {
        const s = wholeOf(slot, "a slot");
        if (typeof s === "number" && typeof newestPlain === "number") {
            if (s > newestPlain) return "future";
            if (s < oldestPlain) return "tooOld";
            const bit = s % HISTORY_BITS;
            return (bytes[9 + (bit >>> 3)] >> (bit & 7) & 1) === 1 ? "found" : "notFound";
        }
        const wide = big(s);
        if (wide > newest) return "future";
        if (wide < oldest) return "tooOld";
        const bit = Number(wide % 1048576n);
        return (bytes[9 + (bit >>> 3)] >> (bit & 7) & 1) === 1 ? "found" : "notFound";
    }
    return Object.freeze({ nextSlot, newest, oldest, check, has: slot => check(slot) === "found" });
}
function readSlotHistoryHeader(bytes) {
    if (bytes.length !== HISTORY_SIZE) {
        throw new ArtemisSolanaError(CODES.CODECS__INVALID_BYTE_LENGTH, { bytesLength: bytes.length, codecDescription: HISTORY_NAME, expected: HISTORY_SIZE });
    }
    if (bytes[0] !== 1) {
        throw new ArtemisSolanaError(CODES.CODECS__ENUM_DISCRIMINATOR_OUT_OF_RANGE, { discriminator: bytes[0], formattedValidDiscriminators: "1", validDiscriminators: [1] });
    }
    const words = u64(bytes, 1), length = u64(bytes, HISTORY_TAIL);
    if (words !== 16384n) throw new ArtemisSolanaError(CODES.CODECS__INVALID_NUMBER_OF_ITEMS, { actual: words, codecDescription: HISTORY_NAME, expected: HISTORY_WORDS });
    if (length !== 1048576n) throw new ArtemisSolanaError(CODES.CODECS__INVALID_NUMBER_OF_ITEMS, { actual: length, codecDescription: HISTORY_NAME, expected: HISTORY_BITS });
}

/**
 * The number of entries in a list behind a u64 count, checked against the
 * bytes the way Kit's decoder checks it. The entries follow from byte 8, and
 * bytes past the last one are allowed, as the runtime keeps these accounts at
 * their full size.
 */
function listCount(bytes, entry) {
    requireBytes(bytes);
    return bytes.length === 0 ? 0 : readCount(bytes, 0, entry);
}
/**
 * The index of `key` in a list kept newest first, as the runtime keeps it, by
 * halving; -1 when it is not there. Each key is read from the bytes when the
 * halving reaches it, as a number while it fits in 53 bits, as `key` is: a
 * number and a bigint are then never equal, and the bigint is the larger.
 */
function search(bytes, count, size, key) {
    let low = 0, high = count;
    while (low < high) {
        const middle = (low + high) >>> 1, probe = plainU64(bytes, 8 + middle * size);
        if (probe === key) return middle;
        if (typeof probe === typeof key ? probe > key : typeof probe === "bigint") low = middle + 1; else high = middle;
    }
    return -1;
}
/**
 * The index of an epoch in stake history. The runtime keeps one entry for
 * each epoch, newest first, and reads an epoch at its distance from the
 * newest; that place is tried first, and the list is halved only when the
 * entry there is for another epoch.
 */
function locateEpoch(bytes, count, epoch) {
    if (count > 0) {
        const newest = plainU64(bytes, 8);
        if (typeof newest === "number" && typeof epoch === "number") {
            const index = newest - epoch;
            if (index >= 0 && index < count && plainU64(bytes, 8 + index * 32) === epoch) return index;
        } else {
            const top = big(newest), wide = big(epoch);
            if (wide <= top && top - wide < BigInt(count)) {
                const index = Number(top - wide);
                if (u64(bytes, 8 + index * 32) === wide) return index;
            }
        }
    }
    return search(bytes, count, 32, epoch);
}
function requireIndex(index, count) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= count) throw new RangeError("Expected an index below " + count);
    return index;
}

/**
 * Slot hashes read in place: the hash of a slot found by halving the list,
 * as the runtime finds it, with no hash turned into text until it is asked
 * for. Nothing is copied, so the bytes are to stay as they are while the
 * reader is in use.
 */
function readArtemisSlotHashes(bytes) {
    const count = listCount(bytes, HASH_ENTRY);
    return Object.freeze({
        length: count,
        slotAt: index => u64(bytes, 8 + requireIndex(index, count) * 40),
        hashAt: index => hashText(bytes, 16 + requireIndex(index, count) * 40),
        find(slot) {
            const index = search(bytes, count, 40, wholeOf(slot, "a slot"));
            return index < 0 ? null : hashText(bytes, 16 + index * 40);
        },
        indexOf: slot => search(bytes, count, 40, wholeOf(slot, "a slot"))
    });
}

/**
 * Stake history read in place: the cluster's effective, activating and
 * deactivating stake for an epoch, looked for first at its distance from the
 * newest epoch, where the runtime looks, then by halving the list. On a history
 * with a gap, which a running cluster does not leave, the runtime's
 * StakeHistory::get answers from the distance alone, so the two can differ;
 * the stake functions here read it as the runtime does. Nothing is copied, so
 * the bytes are to stay as they are while the reader is in use.
 */
function readArtemisStakeHistory(bytes) {
    const count = listCount(bytes, STAKE_ENTRY), view = viewOf(bytes);
    const entry = index => {
        const at = 8 + index * 32;
        return Object.freeze({
            epoch: view.getBigUint64(at, true), effective: view.getBigUint64(at + 8, true),
            activating: view.getBigUint64(at + 16, true), deactivating: view.getBigUint64(at + 24, true)
        });
    };
    return Object.freeze({
        length: count,
        epochAt: index => u64(bytes, 8 + requireIndex(index, count) * 32),
        entryAt: index => entry(requireIndex(index, count)),
        find(epoch) {
            const index = locateEpoch(bytes, count, wholeOf(epoch, "an epoch"));
            return index < 0 ? null : entry(index);
        },
        indexOf: epoch => locateEpoch(bytes, count, wholeOf(epoch, "an epoch"))
    });
}

// ---- Epochs ------------------------------------------------------------------------
// solana-epoch-schedule 3.4.0, the crate Agave 4.5 runs, step for step: u64
// arithmetic that saturates instead of wrapping, the epoch cast to u32 where
// the crate casts it, and a quotient of 0 for a schedule of 0 slots. Kit has no
// counterpart; web3.js 1.x had the five getters, on floating-point numbers.

const U64_MAX = 0xffffffffffffffffn;
const capped = value => value > U64_MAX ? U64_MAX : value;
const lessOrZero = (a, b) => a > b ? a - b : 0n;
const powerOfTwo = exponent => exponent >= 64 ? U64_MAX : 1n << BigInt(exponent);
/** Rust's u64 next_power_of_two, which wraps to 0 above 2^63 in a release build, as Agave is built. */
function nextPowerOfTwo(value) {
    if (value <= 1n) return 1n;
    if (value > 0x8000000000000000n) return 0n;
    let power = 1n;
    while (power < value) power <<= 1n;
    return power;
}
function trailingZeros(value) {
    if (value === 0n) return 64;
    let count = 0;
    while ((value & 1n) === 0n) { value >>= 1n; count++; }
    return count;
}
const asU32 = value => Number(value & 0xffffffffn);

function exactSlotsInEpoch(s, epoch) {
    return epoch < s.firstNormalEpoch ? powerOfTwo(Math.min(asU32(epoch) + 5, 4294967295)) : s.slotsPerEpoch;
}
function exactEpochAndIndex(s, slot) {
    if (slot < s.firstNormalSlot) {
        const zeros = trailingZeros(nextPowerOfTwo(capped(slot + 33n)));
        const epoch = Math.max(0, Math.max(0, zeros - 5) - 1);
        const length = powerOfTwo(epoch + 5);
        return [BigInt(epoch), lessOrZero(slot, lessOrZero(length, 32n))];
    }
    const index = slot - s.firstNormalSlot;
    if (s.slotsPerEpoch === 0n) return [s.firstNormalEpoch, 0n];
    return [capped(s.firstNormalEpoch + index / s.slotsPerEpoch), index % s.slotsPerEpoch];
}
function exactLeaderScheduleEpoch(s, slot) {
    if (slot < s.firstNormalSlot) return capped(exactEpochAndIndex(s, slot)[0] + 1n);
    const shifted = capped(slot - s.firstNormalSlot + s.leaderScheduleSlotOffset);
    return capped(s.firstNormalEpoch + (s.slotsPerEpoch === 0n ? 0n : shifted / s.slotsPerEpoch));
}
function exactFirstSlotInEpoch(s, epoch) {
    if (epoch <= s.firstNormalEpoch) return capped(lessOrZero(powerOfTwo(asU32(epoch)), 1n) * 32n);
    return capped(capped((epoch - s.firstNormalEpoch) * s.slotsPerEpoch) + s.firstNormalSlot);
}
function exactLastSlotInEpoch(s, epoch) {
    return lessOrZero(capped(exactFirstSlotInEpoch(s, epoch) + exactSlotsInEpoch(s, epoch)), 1n);
}

/** A schedule's five fields as bigints, from Kit's record, the node's getEpochSchedule answer or numbers. */
function scheduleOf(schedule) {
    if (schedule === null || typeof schedule !== "object") throw new TypeError("Expected an epoch schedule");
    const field = name => {
        const value = schedule[name];
        if (typeof value === "bigint" ? value < 0n || value > U64_MAX : !(Number.isSafeInteger(value) && value >= 0)) {
            throw new RangeError("Expected the schedule's " + name + " as a whole number from 0 to 2^64 - 1");
        }
        return BigInt(value);
    };
    if (typeof schedule.warmup !== "boolean") throw new TypeError("Expected the schedule's warmup as a boolean");
    return {
        slotsPerEpoch: field("slotsPerEpoch"), leaderScheduleSlotOffset: field("leaderScheduleSlotOffset"), warmup: schedule.warmup,
        firstNormalEpoch: field("firstNormalEpoch"), firstNormalSlot: field("firstNormalSlot")
    };
}

/**
 * Epoch arithmetic over a cluster's schedule: the epoch of a slot and its
 * place in it, an epoch's first and last slots and length, and the epoch
 * whose leader schedule a slot fixes. Give it the node's getEpochSchedule
 * answer: on devnet the schedule's sysvar account still holds the 8,192-slot
 * epochs of its genesis while the cluster runs 432,000 (Agave issue 3801), so
 * arithmetic on the account is wrong there.
 */
function artemisEpochSchedule(schedule) {
    const s = scheduleOf(schedule);
    // While every field and answer fits in 53 bits, which it does on every
    // cluster, the arithmetic runs on numbers; past that, on bigints.
    const plain = s.slotsPerEpoch <= SAFE_BIG && s.leaderScheduleSlotOffset <= SAFE_BIG && s.firstNormalEpoch <= SAFE_BIG && s.firstNormalSlot <= SAFE_BIG;
    const spe = Number(s.slotsPerEpoch), lsso = Number(s.leaderScheduleSlotOffset), fne = Number(s.firstNormalEpoch), fns = Number(s.firstNormalSlot);
    /** The epoch and index of a slot on numbers, or null when a value leaves 53 bits. */
    function quickEpochAndIndex(slot) {
        if (slot < fns) {
            // The warmup epochs double from 32 slots: epoch e starts at 32 * (2^e - 1).
            // power - 33 < slot, and not power < slot + 33: near 2^53 the sum rounds, the difference does not.
            let power = 64, epoch = 0;
            while (power - 33 < slot) { power *= 2; epoch++; }
            return [epoch, slot - (power / 2 - 32)];
        }
        const index = slot - fns;
        if (spe === 0) return [fne, 0];
        const remainder = index % spe, epoch = fne + (index - remainder) / spe;
        return epoch <= MAX_SAFE ? [epoch, remainder] : null;
    }
    const view = {
        slotsPerEpoch: s.slotsPerEpoch,
        leaderScheduleSlotOffset: s.leaderScheduleSlotOffset,
        warmup: s.warmup,
        firstNormalEpoch: s.firstNormalEpoch,
        firstNormalSlot: s.firstNormalSlot,
        getEpochAndSlotIndex(slot) {
            const value = wholeOf(slot, "a slot");
            if (plain && typeof value === "number") {
                const quick = quickEpochAndIndex(value);
                if (quick !== null) return [BigInt(quick[0]), BigInt(quick[1])];
            }
            return exactEpochAndIndex(s, big(value));
        },
        getEpoch(slot) {
            const value = wholeOf(slot, "a slot");
            if (plain && typeof value === "number") {
                const quick = quickEpochAndIndex(value);
                if (quick !== null) return BigInt(quick[0]);
            }
            return exactEpochAndIndex(s, big(value))[0];
        },
        getSlotsInEpoch(epoch) {
            const value = wholeOf(epoch, "an epoch");
            if (plain && typeof value === "number" && value < 48) return value < fne ? BigInt(2 ** (value + 5)) : s.slotsPerEpoch;
            return exactSlotsInEpoch(s, big(value));
        },
        getFirstSlotInEpoch(epoch) {
            const value = wholeOf(epoch, "an epoch");
            if (plain && typeof value === "number") {
                if (value <= fne && value < 48) return BigInt((2 ** value - 1) * 32);
                if (value > fne) {
                    const first = (value - fne) * spe + fns;
                    if (first <= MAX_SAFE) return BigInt(first);
                }
            }
            return exactFirstSlotInEpoch(s, big(value));
        },
        getLastSlotInEpoch(epoch) {
            const value = wholeOf(epoch, "an epoch");
            if (plain && typeof value === "number" && value > fne) {
                // The end is tested before one is taken off: a sum past 2^53 - 1 cannot round back under it, its predecessor can.
                const end = (value - fne + 1) * spe + fns;
                if (end <= MAX_SAFE && spe > 0) return BigInt(end - 1);
            }
            return exactLastSlotInEpoch(s, big(value));
        },
        getLeaderScheduleEpoch(slot) {
            const value = wholeOf(slot, "a slot");
            if (plain && typeof value === "number") {
                if (value < fns) {
                    const quick = quickEpochAndIndex(value);
                    return BigInt(quick[0] + 1);
                }
                const shifted = value - fns + lsso;
                if (shifted <= MAX_SAFE && spe > 0) {
                    const epoch = fne + (shifted - shifted % spe) / spe;
                    if (epoch <= MAX_SAFE) return BigInt(epoch);
                }
            }
            return exactLeaderScheduleEpoch(s, big(value));
        }
    };
    return Object.freeze(view);
}

// ---- Rent ----------------------------------------------------------------------------
// solana-rent 4.5.0, the crate Agave 4.5 runs. An account pays for its bytes
// and 128 more at the price of a byte when the old threshold field holds
// exactly 1.0, which SIMD-0194 made it on every cluster, and twice that when it
// holds 2.0, as it did before; any other value goes through the crate's float
// formula. The node's getMinimumBalanceForRentExemption answers the same, but
// never less than 1, and refuses a size past 10 MiB. The price is read from the
// sysvar and never assumed: feature gates have moved it from 6,960 to 2,575 on
// the public clusters and may move it again at any epoch's first slot.

const RENT_HEADER = 128n, RENT_MAX_SPACE = 10485760;
// Above these prices the crate's integer formulas leave 64 bits for the largest size, and it panics.
const PRICE_LIMIT_ONE = 1759197129867n, PRICE_LIMIT_TWO = 879598564933n;

/** Rust's f64-to-u64 cast: toward zero, with NaN and everything below 1 to 0 and everything past the top to the top. */
function floatToU64(value) {
    if (!(value >= 1)) return 0n;
    return value >= 18446744073709551616 ? U64_MAX : BigInt(Math.trunc(value));
}
/** A u64 as a bigint, from a bigint, a whole number or the digits of a node's parsed answer. */
function u64Of(value, what) {
    if (typeof value === "bigint") {
        if (value >= 0n && value <= U64_MAX) return value;
    } else if (typeof value === "number") {
        if (Number.isSafeInteger(value) && value >= 0) return BigInt(value);
    } else if (typeof value === "string" && /^(0|[1-9][0-9]{0,19})$/.test(value)) {
        const wide = BigInt(value);
        if (wide <= U64_MAX) return wide;
    }
    throw new RangeError("Expected " + what + " as a whole number from 0 to 2^64 - 1");
}
/**
 * The price and threshold from the sysvar's 17 bytes, from Kit's record of it
 * (lamportsPerByteYear and exemptionThreshold), or from the node's parsed form,
 * which since Agave 4.1 is lamportsPerByte alone and so stands for a threshold
 * of 1.0, as solana-rent 4 builds a rent from a price.
 */
function rentOf(rent) {
    if (rent instanceof Uint8Array) {
        if (rent.length < 17) refuseShort(rent, 0, RENT);
        return { price: u64(rent, 0), threshold: f64(rent, 8) };
    }
    if (rent === null || typeof rent !== "object") throw new TypeError("Expected the rent sysvar as its bytes or its record");
    const named = rent.lamportsPerByte !== undefined ? rent.lamportsPerByte : rent.lamportsPerByteYear;
    if (named === undefined) throw new TypeError("Expected the rent's lamportsPerByteYear or lamportsPerByte");
    const threshold = rent.exemptionThreshold === undefined && rent.lamportsPerByte !== undefined ? 1 : rent.exemptionThreshold;
    if (typeof threshold !== "number") throw new TypeError("Expected the rent's exemptionThreshold as a number");
    return { price: u64Of(named, "the price of a byte"), threshold };
}
/** The crate's minimum_balance for a size already checked: what the stake program holds back, with no floor. */
function rentMinimum(rent, bytes) {
    const size = RENT_HEADER + BigInt(bytes), price = rent.price;
    if (rent.threshold === 1) {
        if (price > PRICE_LIMIT_ONE) throw new RangeError("The price of a byte is past what the runtime can work out");
        return size * price;
    }
    if (rent.threshold === 2) {
        if (price > PRICE_LIMIT_TWO) throw new RangeError("The price of a byte is past what the runtime can work out");
        return 2n * size * price;
    }
    // The crate's float formula: the u64 product, wrapping as a release build does, as a float, times the threshold, cast back.
    return floatToU64(Number(BigInt.asUintN(64, size * price)) * rent.threshold);
}
/**
 * The lamports an account of `space` bytes must hold to be exempt from rent,
 * worked out from the rent sysvar as the bank works it out: the node's answer
 * to getMinimumBalanceForRentExemption, with no request. The rent changes only
 * at an epoch's first slot, so one read of the sysvar serves a whole epoch.
 */
function artemisRentExemptMinimum(rent, space) {
    const parsed = rentOf(rent);
    const bytes = typeof space === "bigint" && space >= 0n && space <= BigInt(RENT_MAX_SPACE) ? Number(space) : space;
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > RENT_MAX_SPACE) {
        throw new RangeError("Expected the space as a whole number of bytes from 0 to 10,485,760, the most an account may hold");
    }
    const minimum = rentMinimum(parsed, bytes);
    return minimum > 0n ? minimum : 1n;
}

// ---- Stake activation -------------------------------------------------------------------
// solana-stake-interface 5.1.1, the walk Agave 4.5 runs for every epoch since
// SIMD-0391 took the floats out of it. From the epoch a stake is delegated,
// each epoch adds its share of the cluster's allowance until all of it is
// effective, and once it is deactivated each epoch takes its share away. The
// allowance is 25% of the cluster's effective stake, in basis points and whole
// lamports, before the epoch of the reduce_stake_warmup_cooldown feature and 9%
// from it. Agave 2.0 removed the getStakeActivation method that answered this.

const U128_MAX = (1n << 128n) - 1n;
const ZERO_STATUS = Object.freeze({ effective: 0n, activating: 0n, deactivating: 0n });

/** One account's share of the cluster's allowance in one epoch, as warmup_cooldown_allowance works it out. */
function allowance(epoch, account, portion, effective, newRateEpoch) {
    if (account === 0n || portion === 0n || effective === 0n) return 0n;
    const product = account * effective * (newRateEpoch !== null && epoch >= newRateEpoch ? 900n : 2500n);
    const change = (product > U128_MAX ? U128_MAX : product) / (portion * 10000n);
    return change < account ? change : account;
}
/**
 * The runtime's lookup in stake history: the entry as many places from the
 * newest as the epoch is older than the newest, with the entry's own epoch not
 * checked, from the account's bytes, Kit's record or this module's reader.
 */
function historyLookup(history) {
    let count, newest, at;
    if (history instanceof Uint8Array) {
        count = history.length === 0 ? 0 : readCount(history, 0, STAKE_ENTRY);
        newest = count > 0 ? u64(history, 8) : 0n;
        at = index => {
            const from = 8 + index * 32;
            return { effective: u64(history, from + 8), activating: u64(history, from + 16), deactivating: u64(history, from + 24) };
        };
    } else if (Array.isArray(history)) {
        count = history.length;
        newest = count > 0 ? u64Of(history[0].epoch, "an epoch") : 0n;
        at = index => {
            const entry = history[index].stakeHistory;
            return { effective: u64Of(entry.effective, "stake"), activating: u64Of(entry.activating, "stake"), deactivating: u64Of(entry.deactivating, "stake") };
        };
    } else if (history !== null && typeof history === "object" && typeof history.entryAt === "function" && Number.isSafeInteger(history.length)) {
        count = history.length;
        newest = count > 0 ? history.epochAt(0) : 0n;
        at = index => history.entryAt(index);
    } else {
        throw new TypeError("Expected stake history as the account's bytes, Kit's record or readArtemisStakeHistory's reader");
    }
    const size = BigInt(count);
    return epoch => epoch > newest || newest - epoch >= size ? null : at(Number(newest - epoch));
}
/** A stake account's state: its tag, and its delegation when it has one. */
function stakeStateOf(bytes) {
    const tag = bytes.length >= 4 ? u32(bytes, 0) : -1;
    if (tag < 0 || tag > 3 || tag === 1 && bytes.length < 124 || tag === 2 && bytes.length < 197) {
        throw new RangeError("Expected a stake account's 200 bytes");
    }
    return { tag, delegation: tag === 2 ? { stake: u64(bytes, 156), activation: u64(bytes, 164), deactivation: u64(bytes, 172) } : null };
}
function delegationOf(stake) {
    if (stake instanceof Uint8Array) return stakeStateOf(stake).delegation;
    if (stake === null || typeof stake !== "object") throw new TypeError("Expected a stake account's bytes or its delegation");
    return {
        stake: u64Of(stake.stake, "the delegated stake"),
        activation: u64Of(stake.activationEpoch, "the activation epoch"),
        deactivation: u64Of(stake.deactivationEpoch, "the deactivation epoch")
    };
}
/** stake_and_activating_v2: the stake effective and the stake still activating at the target epoch. */
function warmup(d, target, get, newRateEpoch) {
    const delegated = d.stake;
    if (d.activation === U64_MAX) return [delegated, 0n];
    if (d.activation === d.deactivation) return [0n, 0n];
    if (target === d.activation) return [0n, delegated];
    if (target < d.activation) return [0n, 0n];
    let cluster = get(d.activation);
    if (cluster === null) return [delegated, 0n];
    let epoch = d.activation, effective = 0n;
    for (;;) {
        const current = epoch + 1n;
        if (cluster.activating === 0n) break;
        const newly = allowance(current, delegated - effective, cluster.activating, cluster.effective, newRateEpoch);
        effective += newly > 0n ? newly : 1n;
        if (effective >= delegated) { effective = delegated; break; }
        if (current >= target || current >= d.deactivation) break;
        const next = get(current);
        if (next === null) break;
        epoch = current;
        cluster = next;
    }
    return [effective, delegated - effective];
}
/** stake_activating_and_deactivating_v2: effective, activating and deactivating stake at the target epoch. */
function activationOf(d, target, get, newRateEpoch) {
    const [effective, activating] = warmup(d, target, get, newRateEpoch);
    if (target < d.deactivation) return [effective, activating, 0n];
    if (target === d.deactivation) return [effective, 0n, effective];
    let cluster = get(d.deactivation);
    if (cluster === null) return [0n, 0n, 0n];
    let epoch = d.deactivation, remaining = effective;
    for (;;) {
        const current = epoch + 1n;
        if (cluster.deactivating === 0n) break;
        const newly = allowance(current, remaining, cluster.deactivating, cluster.effective, newRateEpoch);
        const step = newly > 0n ? newly : 1n;
        remaining = remaining > step ? remaining - step : 0n;
        if (remaining === 0n || current >= target) break;
        const next = get(current);
        if (next === null) break;
        epoch = current;
        cluster = next;
    }
    return [remaining, 0n, remaining];
}
/**
 * A stake's effective, activating and deactivating lamports at an epoch, as
 * the runtime works them out: from the stake account's bytes or a delegation
 * (stake, activationEpoch and deactivationEpoch), the epoch, the stake history
 * and the epoch the 9% rate began. That epoch defaults to 0, the stake
 * program's own choice: every epoch the public clusters' history still holds
 * is past it. Give null for a cluster without the feature, where the rate is
 * 25% throughout. For an epoch before SIMD-0391 reached the cluster (epoch
 * 1026 on mainnet-beta), the runtime of that day rounded floats instead, and
 * where the cluster's limit held a stake back its answer can differ by that
 * rounding.
 */
function artemisStakeActivation(stake, options) {
    const d = delegationOf(stake);
    if (options === null || typeof options !== "object") throw new TypeError("Expected the epoch and the stake history");
    const target = u64Of(options.epoch, "the epoch");
    const get = historyLookup(options.history);
    const newRateEpoch = options.newRateEpoch === undefined ? 0n : options.newRateEpoch === null ? null : u64Of(options.newRateEpoch, "the epoch of the 9% rate");
    if (d === null) return ZERO_STATUS;
    const [effective, activating, deactivating] = activationOf(d, target, get, newRateEpoch);
    return Object.freeze({ effective, activating, deactivating });
}

// ---- Fetching ----------------------------------------------------------------------------

const STAKE_PROGRAM = "Stake11111111111111111111111111111111111111";
const FEATURE_PROGRAM = "Feature111111111111111111111111111111111111";
/** reduce_stake_warmup_cooldown, whose activation dates the 9% rate. */
const NEW_RATE_FEATURE = "GwtDQBghCTBgmX2cpEGNPxTEBUTQRaDMGTr5qychdGMj";
const STAKE_SYSVARS = [ARTEMIS_SYSVAR_ADDRESSES.stakeHistory, ARTEMIS_SYSVAR_ADDRESSES.clock, ARTEMIS_SYSVAR_ADDRESSES.rent, NEW_RATE_FEATURE];
// A node answers at most 100 accounts at once: the first request carries the four above, each later one the clock.
const FIRST_STAKES = 100 - STAKE_SYSVARS.length, MORE_STAKES = 99;

let base64Text;
const base64 = () => base64Text ??= createArtemisTextCodec("base64");
function requireRpc(rpc, method) {
    if (rpc === null || typeof rpc !== "object" || typeof rpc[method] !== "function") throw new TypeError("Expected an RPC object with " + method);
    return rpc;
}
function configOf(config) {
    if (config !== undefined && (config === null || typeof config !== "object")) throw new TypeError("Expected a configuration object");
    const { abortSignal, ...rest } = config ?? {};
    return { abortSignal, rest };
}
function bytesOf(address, account) {
    const data = account.data;
    if (!Array.isArray(data) || data[1] !== "base64" || typeof data[0] !== "string") throw new TypeError("Account " + address + " was not answered as base64");
    return base64().encode(data[0]);
}
function answerOf(response, count) {
    if (response === null || typeof response !== "object" || !Array.isArray(response.value) || response.value.length !== count) {
        throw new Error("The node answered a different number of accounts than were asked for");
    }
    return response;
}
const missingOf = (addresses, values) => addresses.filter((_, i) => values[i] === null || values[i] === undefined);
/** Kit's decode step for a sysvar: its decoder's error becomes Kit's failed-to-decode error, kept as the cause. */
function decodeSysvar(name, address, account, inPlace) {
    try {
        const bytes = bytesOf(address, account);
        if (inPlace) {
            if (name === "slotHashes") return readArtemisSlotHashes(bytes);
            if (name === "slotHistory") return readArtemisSlotHistory(bytes);
            if (name === "stakeHistory") return readArtemisStakeHistory(bytes);
        }
        return artemisSysvarCodec(name).decode(bytes);
    } catch (cause) {
        throw new ArtemisSolanaError(CODES.ACCOUNTS__FAILED_TO_DECODE_ACCOUNT, { address, cause });
    }
}

/**
 * One sysvar as Kit's fetchSysvarX answers it: Kit's record, with Kit's codes
 * when the account is missing or does not decode. The decoder's own error is
 * kept as the cause, where Kit drops it.
 */
async function fetchArtemisSysvar(rpc, name, config) {
    artemisSysvarCodec(name);
    requireRpc(rpc, "getAccountInfo");
    const { abortSignal, rest } = configOf(config);
    const address = ARTEMIS_SYSVAR_ADDRESSES[name];
    const response = await rpc.getAccountInfo(address, { ...rest, encoding: "base64" }).send({ abortSignal });
    const account = response.value;
    if (account === null || account === undefined) throw new ArtemisSolanaError(CODES.ACCOUNTS__ACCOUNT_NOT_FOUND, { address });
    return decodeSysvar(name, address, account, false);
}

/**
 * Several sysvars from one request, so all of them describe one slot, which
 * comes back as `slot`: the clock, rent and stake history of one moment,
 * where a fetch for each can straddle slots and even an epoch. With `inPlace`,
 * slot hashes, slot history and stake history come back as their readers
 * rather than as Kit's records.
 */
async function fetchArtemisSysvars(rpc, names, config) {
    if (!Array.isArray(names) || names.length === 0) throw new TypeError("Expected the sysvars' names as a list");
    const wanted = [];
    for (const name of names) {
        artemisSysvarCodec(name);
        if (!wanted.includes(name)) wanted.push(name);
    }
    requireRpc(rpc, "getMultipleAccounts");
    const { abortSignal, rest } = configOf(config);
    const { inPlace, ...settings } = rest;
    const addresses = wanted.map(name => ARTEMIS_SYSVAR_ADDRESSES[name]);
    const response = answerOf(await rpc.getMultipleAccounts(addresses, { ...settings, encoding: "base64" }).send({ abortSignal }), addresses.length);
    const missing = missingOf(addresses, response.value);
    if (missing.length > 0) throw new ArtemisSolanaError(CODES.ACCOUNTS__ONE_OR_MORE_ACCOUNTS_NOT_FOUND, { addresses: missing });
    const result = { slot: response.context.slot };
    for (let i = 0; i < wanted.length; i++) result[wanted[i]] = decodeSysvar(wanted[i], addresses[i], response.value[i], inPlace === true);
    return Object.freeze(result);
}

// A cluster's schedule never changes, so it is asked for once for each RPC
// object, and reads that begin together wait on that one request. It carries
// no caller's signal: an abort ends the wait of the caller whose signal it is,
// and the others' answer still comes. An answer that fails is not kept, so the
// next read asks again.
const schedules = new WeakMap();
function clusterSchedule(rpc, abortSignal) {
    let shared = schedules.get(rpc);
    if (shared === undefined) {
        shared = (async () => artemisEpochSchedule(await rpc.getEpochSchedule().send()))();
        schedules.set(rpc, shared);
        shared.catch(() => {
            if (schedules.get(rpc) === shared) schedules.delete(rpc);
        });
    }
    return getArtemisAbortablePromise(shared, abortSignal);
}
/** The epoch a feature took effect, from its account: a tag of 1 and the slot, under the feature program; null otherwise. */
function featureEpoch(account, schedule) {
    if (account === null || account === undefined || account.owner !== FEATURE_PROGRAM) return null;
    const bytes = bytesOf(NEW_RATE_FEATURE, account);
    return bytes.length >= 9 && bytes[0] === 1 ? schedule.getEpoch(u64(bytes, 1)) : null;
}
function clockEpoch(account) {
    return decodeSysvar("clock", ARTEMIS_SYSVAR_ADDRESSES.clock, account, false).epoch;
}
/** What getStakeActivation answered for one account, and the runtime's three figures behind it. */
function stakeActivation(address, account, epoch, get, rent, newRateEpoch) {
    let bytes, state;
    try {
        if (account.owner !== STAKE_PROGRAM) throw new TypeError("Account " + address + " is not owned by the stake program");
        bytes = bytesOf(address, account);
        state = stakeStateOf(bytes);
        if (state.tag === 0 || state.tag === 3) throw new RangeError("Stake account " + address + " is not initialized");
    } catch (cause) {
        throw new ArtemisSolanaError(CODES.ACCOUNTS__FAILED_TO_DECODE_ACCOUNT, { address, cause });
    }
    const [effective, activating, deactivating] = state.delegation === null ? [0n, 0n, 0n] : activationOf(state.delegation, epoch, get, newRateEpoch);
    const left = u64Of(account.lamports, "the account's lamports") - effective - rentMinimum(rent, bytes.length);
    return Object.freeze({
        address,
        state: deactivating > 0n ? "deactivating" : activating > 0n ? "activating" : effective > 0n ? "active" : "inactive",
        active: effective,
        inactive: left > 0n ? left : 0n,
        effective,
        activating,
        deactivating
    });
}

/**
 * What the getStakeActivation method answered, which Agave 2.0 removed, for
 * any number of stake accounts: worked out here from the accounts and the
 * sysvars the runtime reads, all from one request and so from one slot. The
 * clock gives the epoch, stake history the cluster's past, the rent each
 * account's reserve, and the reduce_stake_warmup_cooldown feature account the
 * epoch of the 9% rate, dated by the node's getEpochSchedule, not by the
 * schedule's sysvar account, which on devnet still holds its genesis epochs.
 * The reserve is the rent-exempt minimum the stake program now holds back,
 * not the fixed figure its Meta still records. Past 96 accounts, later
 * requests are pinned to the first one's slot or later and carry the clock;
 * if an epoch begins between them, everything is read again.
 */
async function fetchArtemisStakeActivations(rpc, addresses, config) {
    if (!Array.isArray(addresses)) throw new TypeError("Expected the stake accounts' addresses as a list");
    requireRpc(rpc, "getMultipleAccounts");
    const { abortSignal, rest } = configOf(config);
    const { epochSchedule, maxConcurrentRequests, ...settings } = rest;
    const lanes = maxConcurrentRequests ?? 4;
    if (!Number.isSafeInteger(lanes) || lanes < 1 || lanes > 64) throw new RangeError("Expected 1 to 64 concurrent requests");
    const given = epochSchedule === undefined ? undefined : artemisEpochSchedule(epochSchedule);
    if (given === undefined) requireRpc(rpc, "getEpochSchedule");
    const list = addresses.slice();
    const ask = async (keys, floor) => {
        const options = { ...settings, encoding: "base64" };
        if (floor !== undefined) options.minContextSlot = floor;
        return answerOf(await rpc.getMultipleAccounts(keys, options).send({ abortSignal }), keys.length);
    };
    const scheduled = given !== undefined ? Promise.resolve(given) : clusterSchedule(rpc, abortSignal);
    // A failure here is reported where the schedule is awaited, or not at all when a read fails first.
    scheduled.catch(() => {});
    let floor = settings.minContextSlot;
    for (let attempt = 0; attempt < 3; attempt++) {
        const head = await ask(STAKE_SYSVARS.concat(list.slice(0, FIRST_STAKES)), floor);
        const missing = missingOf(STAKE_SYSVARS.slice(0, 3), head.value);
        if (missing.length > 0) throw new ArtemisSolanaError(CODES.ACCOUNTS__ONE_OR_MORE_ACCOUNTS_NOT_FOUND, { addresses: missing });
        const epoch = clockEpoch(head.value[1]);
        const accounts = head.value.slice(STAKE_SYSVARS.length);
        let next = FIRST_STAKES, newest = head.context.slot, crossed = false, failed = false;
        // A request that fails ends the read, and the lanes take no more of the list.
        const lane = async () => {
            while (!failed && next < list.length) {
                const start = next, keys = list.slice(start, start + MORE_STAKES);
                next += MORE_STAKES;
                try {
                    const answer = await ask([ARTEMIS_SYSVAR_ADDRESSES.clock].concat(keys), head.context.slot);
                    if (answer.value[0] === null || answer.value[0] === undefined) {
                        throw new ArtemisSolanaError(CODES.ACCOUNTS__ONE_OR_MORE_ACCOUNTS_NOT_FOUND, { addresses: [ARTEMIS_SYSVAR_ADDRESSES.clock] });
                    }
                    if (clockEpoch(answer.value[0]) !== epoch) crossed = true;
                    if (answer.context.slot > newest) newest = answer.context.slot;
                    for (let i = 0; i < keys.length; i++) accounts[start + i] = answer.value[1 + i];
                } catch (error) {
                    failed = true;
                    throw error;
                }
            }
        };
        const more = Math.ceil(Math.max(0, list.length - FIRST_STAKES) / MORE_STAKES);
        await Promise.all(Array.from({ length: Math.min(lanes, more) }, lane));
        // Stake history, rent and features change only as an epoch begins; within one, every read agrees with the first.
        if (crossed) {
            floor = newest;
            continue;
        }
        const absent = missingOf(list, accounts);
        if (absent.length > 0) throw new ArtemisSolanaError(CODES.ACCOUNTS__ONE_OR_MORE_ACCOUNTS_NOT_FOUND, { addresses: absent });
        let get, rent;
        try {
            get = historyLookup(bytesOf(STAKE_SYSVARS[0], head.value[0]));
        } catch (cause) {
            throw new ArtemisSolanaError(CODES.ACCOUNTS__FAILED_TO_DECODE_ACCOUNT, { address: STAKE_SYSVARS[0], cause });
        }
        try {
            rent = rentOf(bytesOf(STAKE_SYSVARS[2], head.value[2]));
        } catch (cause) {
            throw new ArtemisSolanaError(CODES.ACCOUNTS__FAILED_TO_DECODE_ACCOUNT, { address: STAKE_SYSVARS[2], cause });
        }
        const newRateEpoch = featureEpoch(head.value[3], await scheduled);
        const activations = list.map((address, i) => stakeActivation(address, accounts[i], epoch, get, rent, newRateEpoch));
        return Object.freeze({ slot: head.context.slot, epoch, activations: Object.freeze(activations) });
    }
    throw new Error("An epoch began during each of three reads of the stake accounts");
}

module.exports = { ARTEMIS_SYSVAR_ADDRESSES, artemisSysvarCodec, readArtemisSlotHistory, readArtemisSlotHashes, readArtemisStakeHistory, artemisEpochSchedule, artemisRentExemptMinimum, artemisStakeActivation, fetchArtemisSysvar, fetchArtemisSysvars, fetchArtemisStakeActivations };

"use strict";

// Amounts as whole numbers of their smallest unit: SOL in lamports, a token in
// its base units, a price in binary fractions. The values have the shape of
// Kit's fixed points, so either library reads the other's. A kind of amount is
// described once, with its range and scale worked out then, and the operations
// take either kind.

const DECIMAL = "decimalFixedPoint", BINARY = "binaryFixedPoint";
const MAX_SAFE = Number.MAX_SAFE_INTEGER, MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const ZEROS = "0000000000000000";
// Powers of ten a number holds exactly and that leave room for a product below 2^53.
const TEN_NUMBER = [1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15];
const TEN = [1n], FIVE = [1n];
// Wide enough for any ledger, and far inside what every engine's bigint holds: Hermes stops at 65,536 bits.
const MAX_BITS = 1024;
const RANGES = { signed: new Map(), unsigned: new Map() };
const ROUNDING = Object.assign(Object.create(null), { strict: 0, trunc: 1, floor: 2, ceil: 3, round: 4 });
const TEXT = /^-?(?:[0-9]+\.?[0-9]*|\.[0-9]+)$/;

class ArtemisAmountError extends Error {
    constructor(reason, message, details) {
        super(message);
        this.name = "ArtemisAmountError";
        this.reason = reason;
        if (details) Object.assign(this, details);
    }
}
function fail(reason, message, details) {
    throw new ArtemisAmountError(reason, message, details);
}

function power(list, base, exponent) {
    for (let i = list.length; i <= exponent; i++) list[i] = list[i - 1] * base;
    return list[exponent];
}
const ten = exponent => TEN[exponent] ?? power(TEN, 10n, exponent);
const five = exponent => FIVE[exponent] ?? power(FIVE, 5n, exponent);

function rangeOf(signedness, totalBits) {
    const known = RANGES[signedness];
    let range = known.get(totalBits);
    if (range === undefined) {
        if (signedness === "signed") {
            const half = 1n << BigInt(totalBits - 1);
            range = { min: -half, max: half - 1n };
        } else range = { min: 0n, max: (1n << BigInt(totalBits)) - 1n };
        known.set(totalBits, range);
    }
    return range;
}

function checkSignedness(signedness) {
    if (signedness !== "signed" && signedness !== "unsigned") throw new TypeError("Expected \"signed\" or \"unsigned\"");
}
function checkTotalBits(totalBits) {
    if (!Number.isInteger(totalBits) || totalBits <= 0 || totalBits > MAX_BITS) throw new TypeError("Expected a width of 1 to 1,024 bits");
}
function checkScale(scale, what) {
    if (!Number.isInteger(scale) || scale < 0 || scale > MAX_BITS) throw new TypeError("Expected " + what + " from 0 to 1,024");
}
function modeOf(rounding) {
    const mode = rounding === undefined ? 0 : typeof rounding === "string" ? ROUNDING[rounding] : undefined;
    if (mode === undefined) throw new TypeError("Expected a rounding of strict, trunc, floor, ceil or round");
    return mode;
}

const decimal = (signedness, totalBits, decimals, raw) => Object.freeze({ decimals, kind: DECIMAL, raw, signedness, totalBits });
const binary = (signedness, totalBits, fractionalBits, raw) => Object.freeze({ fractionalBits, kind: BINARY, raw, signedness, totalBits });
const sibling = (value, raw) => value.kind === DECIMAL ? decimal(value.signedness, value.totalBits, value.decimals, raw) : binary(value.signedness, value.totalBits, value.fractionalBits, raw);
const noun = kind => kind === DECIMAL ? "decimals" : "fractional bits";

// The decimals or fractional bits of an amount, or a refusal of what is not one.
function scaleOf(value) {
    if (value !== null && typeof value === "object" && typeof value.raw === "bigint" && (value.signedness === "signed" || value.signedness === "unsigned")
        && Number.isInteger(value.totalBits) && value.totalBits > 0) {
        const scale = value.kind === DECIMAL ? value.decimals : value.kind === BINARY ? value.fractionalBits : -1;
        if (Number.isInteger(scale) && scale >= 0) return scale;
    }
    fail("not-an-amount", "Expected an amount: a decimal or binary fixed point with a bigint in raw");
}
const describe = (value, scale) => value.signedness + " " + value.totalBits + "-bit " + (value.kind === DECIMAL ? "decimal" : "binary") + " amount with " + scale + " " + noun(value.kind);
function mismatch(operation, a, scaleA, b, scaleB) {
    fail("mismatch", "Cannot " + operation + " a " + describe(a, scaleA) + " and a " + describe(b, scaleB), { operation });
}
// One unit of the amount's whole, in its raw units.
const unitOf = (value, scale) => value.kind === DECIMAL ? ten(scale) : 1n << BigInt(scale);

function fitted(value, operation, result) {
    const range = rangeOf(value.signedness, value.totalBits);
    if (result < range.min || result > range.max) {
        fail("overflow", "The result of " + operation + ", " + result + " raw units, does not fit a " + value.signedness + " " + value.totalBits + "-bit amount",
            { operation, result, min: range.min, max: range.max });
    }
    return sibling(value, result);
}

// numerator / denominator as a whole number, by the rounding asked for.
function quotient(operation, numerator, denominator, mode) {
    const whole = numerator / denominator, remainder = numerator - whole * denominator;
    if (remainder === 0n || mode === 1) return whole;
    if (mode === 0) fail("precision-loss", "The result of " + operation + " is not exact, and no rounding was asked for", { operation });
    const sameSign = numerator < 0n === denominator < 0n;
    if (mode === 2) return sameSign ? whole : whole - 1n;
    if (mode === 3) return sameSign ? whole + 1n : whole;
    // Half goes away from zero.
    const twice = (remainder < 0n ? -remainder : remainder) * 2n;
    if (twice < (denominator < 0n ? -denominator : denominator)) return whole;
    return sameSign ? whole + 1n : whole - 1n;
}

// Digits alone, as the number they spell, or -1. Only a whole number a
// double holds exactly reads back as the text it came from.
function plain(text) {
    const number = +text;
    if (number >= 0 && Number.isInteger(number)) {
        const back = "" + number, short = text.length - back.length;
        if (short === 0 ? back === text : short > 0 && ZEROS.slice(0, short) + back === text) return number;
    }
    return -1;
}

// The whole and fractional digits of decimal text, for the long way round.
function digitsOf(text) {
    if (typeof text !== "string" || !TEXT.test(text)) {
        fail("invalid-text", "Expected a decimal number such as 1.5, and got " + (typeof text === "string" ? JSON.stringify(text.length > 40 ? text.slice(0, 40) + "..." : text) : typeof text));
    }
    const negative = text.charCodeAt(0) === 45, dot = text.indexOf(".");
    const whole = dot === -1 ? text.slice(negative ? 1 : 0) : text.slice(negative ? 1 : 0, dot);
    const part = dot === -1 ? "" : text.slice(dot + 1);
    return { negative, whole, part };
}

function inRange(type, raw) {
    if (raw < type.min || raw > type.max) {
        fail("out-of-range", raw + " raw units do not fit a " + type.signedness + " " + type.totalBits + "-bit amount", { raw, min: type.min, max: type.max });
    }
    return raw;
}

function parseDecimal(type, roomy, text, rounding) {
    const decimals = type.decimals, mode = modeOf(rounding);
    // The short way: both sides of the point read as numbers, and the raw units are
    // worked out in a double while they stay below 2^53. No regular expression and
    // one bigint, which is most of the cost where there is no compiler.
    if (typeof text === "string" && text.length <= 17 && decimals <= 15) {
        const negative = text.charCodeAt(0) === 45, dot = text.indexOf("."), from = negative ? 1 : 0;
        const wholeLength = (dot === -1 ? text.length : dot) - from, partLength = dot === -1 ? 0 : text.length - dot - 1;
        if (partLength <= decimals && wholeLength + partLength > 0) {
            const whole = wholeLength === 0 ? 0 : plain(dot === -1 ? (negative ? text.slice(1) : text) : text.slice(from, dot));
            const part = partLength === 0 ? 0 : plain(text.slice(dot + 1));
            if (whole >= 0 && part >= 0) {
                const units = whole * TEN_NUMBER[decimals] + part * TEN_NUMBER[decimals - partLength];
                if (units <= MAX_SAFE) {
                    if (roomy && (!negative || units === 0 || type.signedness === "signed")) return decimal(type.signedness, type.totalBits, decimals, BigInt(negative ? -units : units));
                    return decimal(type.signedness, type.totalBits, decimals, inRange(type, BigInt(negative ? -units : units)));
                }
            }
        }
    }
    const { negative, whole, part } = digitsOf(text);
    let raw;
    if (part.length <= decimals) raw = BigInt(whole + part + "0".repeat(decimals - part.length));
    else {
        // More digits than the amount keeps. The ones kept are read as they are, and the rest decide the rounding.
        const kept = BigInt(whole + part.slice(0, decimals) || "0"), rest = part.slice(decimals);
        let nonzero = false;
        for (let i = 0; i < rest.length; i++) if (rest.charCodeAt(i) !== 48) { nonzero = true; break; }
        if (!nonzero || mode === 1) raw = kept;
        else if (mode === 0) fail("precision-loss", "The text has more than " + decimals + " decimals, and no rounding was asked for", { operation: "parse" });
        else if (mode === 2) raw = negative ? kept + 1n : kept;
        else if (mode === 3) raw = negative ? kept : kept + 1n;
        else raw = rest.charCodeAt(0) >= 53 ? kept + 1n : kept;
    }
    return decimal(type.signedness, type.totalBits, decimals, inRange(type, negative ? -raw : raw));
}

function parseBinary(type, text, rounding) {
    const mode = modeOf(rounding), { negative, whole, part } = digitsOf(text);
    const digits = BigInt(whole + part || "0") << BigInt(type.fractionalBits), scaled = negative ? -digits : digits;
    return binary(type.signedness, type.totalBits, type.fractionalBits, inRange(type, part.length === 0 ? scaled : quotient("parse", scaled, ten(part.length), mode)));
}

// Raw units to and from bytes. Eight bytes holding less than 2^53, which is
// every balance there is, go through two halves of a double: no view is made
// over the caller's bytes and no bigint is shifted.
const TWO_32 = 4294967296;
function writeRaw(bytes, offset, raw, size, littleEndian) {
    if (size === 8 && raw >= 0n && raw <= MAX_SAFE_BIG) {
        const number = Number(raw), low = number >>> 0, high = (number - low) / TWO_32;
        if (littleEndian) {
            bytes[offset] = low; bytes[offset + 1] = low >>> 8; bytes[offset + 2] = low >>> 16; bytes[offset + 3] = low >>> 24;
            bytes[offset + 4] = high; bytes[offset + 5] = high >>> 8; bytes[offset + 6] = high >>> 16; bytes[offset + 7] = 0;
        } else {
            bytes[offset + 7] = low; bytes[offset + 6] = low >>> 8; bytes[offset + 5] = low >>> 16; bytes[offset + 4] = low >>> 24;
            bytes[offset + 3] = high; bytes[offset + 2] = high >>> 8; bytes[offset + 1] = high >>> 16; bytes[offset] = 0;
        }
        return;
    }
    // A negative bigint gives up its low bytes as two's complement does.
    let rest = raw;
    for (let i = 0; i < size; i++) {
        bytes[littleEndian ? offset + i : offset + size - 1 - i] = Number(rest & 0xffn);
        rest >>= 8n;
    }
}
function readRaw(bytes, offset, size, signed, littleEndian) {
    let raw;
    if (size === 8) {
        const low = littleEndian ? (bytes[offset] | bytes[offset + 1] << 8 | bytes[offset + 2] << 16 | bytes[offset + 3] << 24) >>> 0 : (bytes[offset + 7] | bytes[offset + 6] << 8 | bytes[offset + 5] << 16 | bytes[offset + 4] << 24) >>> 0;
        const high = littleEndian ? (bytes[offset + 4] | bytes[offset + 5] << 8 | bytes[offset + 6] << 16 | bytes[offset + 7] << 24) >>> 0 : (bytes[offset + 3] | bytes[offset + 2] << 8 | bytes[offset + 1] << 16 | bytes[offset] << 24) >>> 0;
        if (high < 0x200000) return BigInt(high * TWO_32 + low);
        raw = BigInt(high) << 32n | BigInt(low);
    } else {
        raw = 0n;
        for (let i = size - 1; i >= 0; i--) raw = raw << 8n | BigInt(bytes[littleEndian ? offset + i : offset + size - 1 - i]);
    }
    return signed && raw >> BigInt(size * 8 - 1) === 1n ? raw - (1n << BigInt(size * 8)) : raw;
}

function describeType(kind, signedness, totalBits, scale, config) {
    checkSignedness(signedness);
    checkTotalBits(totalBits);
    checkScale(scale, kind === DECIMAL ? "decimals" : "fractional bits");
    if (config !== undefined && (config === null || typeof config !== "object")) throw new TypeError("Expected a configuration object");
    const endian = config?.endian;
    if (endian !== undefined && endian !== "le" && endian !== "be") throw new TypeError("Expected an endian of \"le\" or \"be\"");
    const range = rangeOf(signedness, totalBits), littleEndian = endian !== "be", signed = signedness === "signed";
    const size = totalBits % 8 === 0 ? totalBits / 8 : undefined;
    const make = kind === DECIMAL ? decimal : binary;
    const type = { kind, signedness, totalBits, min: range.min, max: range.max, size };
    // Whether every whole number a double holds exactly is within the range, apart from the sign.
    const roomy = totalBits >= (signed ? 54 : 53);
    if (kind === DECIMAL) type.decimals = scale; else type.fractionalBits = scale;
    const isOfType = value => value !== null && typeof value === "object" && value.kind === kind && value.signedness === signedness && value.totalBits === totalBits
        && (kind === DECIMAL ? value.decimals : value.fractionalBits) === scale;
    const needByteWidth = () => {
        if (size === undefined) throw new TypeError("An amount of " + totalBits + " bits has no whole number of bytes");
    };
    /** The amount a decimal text spells. More decimals than the amount keeps are refused unless a rounding is given. */
    type.parse = kind === DECIMAL ? (text, rounding) => parseDecimal(type, roomy, text, rounding) : (text, rounding) => parseBinary(type, text, rounding);
    /** The amount of this many raw units. */
    type.of = raw => {
        if (typeof raw !== "bigint") throw new TypeError("Expected raw units as a bigint");
        return make(signedness, totalBits, scale, inRange(type, raw));
    };
    /** numerator / denominator as an amount. */
    type.ratio = (numerator, denominator, rounding) => {
        if (typeof numerator !== "bigint" || typeof denominator !== "bigint") throw new TypeError("Expected a numerator and a denominator as bigints");
        const mode = modeOf(rounding);
        if (denominator === 0n) fail("division-by-zero", "A ratio cannot have a denominator of zero", { operation: "ratio" });
        return make(signedness, totalBits, scale, inRange(type, quotient("ratio", numerator * (kind === DECIMAL ? ten(scale) : 1n << BigInt(scale)), denominator, mode)));
    };
    /** Whether a value is an amount of this kind, with its raw units in range. */
    type.is = value => isOfType(value) && typeof value.raw === "bigint" && value.raw >= range.min && value.raw <= range.max;
    type.assert = value => {
        const valueScale = scaleOf(value);
        if (!isOfType(value)) fail("mismatch", "Expected a " + describe(type, scale) + " and got a " + describe(value, valueScale), { operation: "assert" });
        inRange(type, value.raw);
    };
    /** Write an amount at an offset and return the offset after it. */
    type.write = (value, bytes, offset = 0) => {
        needByteWidth();
        if (!type.is(value)) type.assert(value);
        if (!(bytes instanceof Uint8Array) || !Number.isInteger(offset) || offset < 0 || offset + size > bytes.length) fail("truncated", "There is no room for " + size + " bytes at offset " + offset, { offset, size });
        writeRaw(bytes, offset, value.raw, size, littleEndian);
        return offset + size;
    };
    type.encode = value => {
        needByteWidth();
        if (!type.is(value)) type.assert(value);
        const bytes = new Uint8Array(size);
        writeRaw(bytes, 0, value.raw, size, littleEndian);
        return bytes;
    };
    /** The amount in the bytes at an offset. Bytes after it are left alone. */
    type.decode = (bytes, offset = 0) => {
        needByteWidth();
        if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected bytes");
        if (!Number.isInteger(offset) || offset < 0 || offset + size > bytes.length) fail("truncated", "An amount takes " + size + " bytes and " + Math.max(0, bytes.length - offset) + " are there at offset " + offset, { offset, size });
        return make(signedness, totalBits, scale, readRaw(bytes, offset, size, signed, littleEndian));
    };
    type.zero = make(signedness, totalBits, scale, 0n);
    return Object.freeze(type);
}

/** Amounts counted in decimal fractions: `decimals` digits after the point. */
function artemisDecimalAmounts(signedness, totalBits, decimals, config) {
    return describeType(DECIMAL, signedness, totalBits, decimals, config);
}
/** Amounts counted in binary fractions: `fractionalBits` bits after the point. */
function artemisBinaryAmounts(signedness, totalBits, fractionalBits, config) {
    return describeType(BINARY, signedness, totalBits, fractionalBits, config);
}

const TOKENS = [];
/** Amounts of a token with this many decimals, as its accounts hold them: unsigned, 64 bits. */
function artemisTokenAmounts(decimals) {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new TypeError("Expected token decimals from 0 to 255");
    return TOKENS[decimals] ??= describeType(DECIMAL, "unsigned", 64, decimals);
}
/** SOL: unsigned, 64 bits, nine decimals. One raw unit is a lamport. */
const artemisSolAmounts = artemisTokenAmounts(9);
const artemisSol = (text, rounding) => artemisSolAmounts.parse(text, rounding);
const artemisLamportsToSol = lamports => artemisSolAmounts.of(lamports);
function artemisSolToLamports(sol) {
    artemisSolAmounts.assert(sol);
    return sol.raw;
}

function same(operation, a, b) {
    const scaleA = scaleOf(a), scaleB = scaleOf(b);
    if (a.kind !== b.kind || scaleA !== scaleB || a.signedness !== b.signedness || a.totalBits !== b.totalBits) mismatch(operation, a, scaleA, b, scaleB);
}
function addArtemisAmounts(a, b) {
    same("add", a, b);
    return fitted(a, "add", a.raw + b.raw);
}
function subtractArtemisAmounts(a, b) {
    same("subtract", a, b);
    return fitted(a, "subtract", a.raw - b.raw);
}
/** The sum of amounts of one kind, checked against the range once. */
function sumArtemisAmounts(amounts) {
    if (!Array.isArray(amounts) || amounts.length === 0) throw new TypeError("Expected a list of at least one amount");
    const first = amounts[0];
    let total = 0n;
    for (let i = 0; i < amounts.length; i++) {
        same("sum", first, amounts[i]);
        total += amounts[i].raw;
    }
    return fitted(first, "sum", total);
}
// The other operand of a multiplication or a division: a whole number, or an amount of the same kind and signedness.
function factorOf(operation, a, b) {
    const scaleA = scaleOf(a);
    if (typeof b === "bigint") return 0n;
    const scaleB = scaleOf(b);
    if (a.kind !== b.kind || a.signedness !== b.signedness) mismatch(operation, a, scaleA, b, scaleB);
    return unitOf(b, scaleB);
}
/** a × b, where b is a whole number or an amount. The result has a's kind. */
function multiplyArtemisAmount(a, b, rounding) {
    const mode = modeOf(rounding), unit = factorOf("multiply", a, b);
    return fitted(a, "multiply", unit === 0n ? a.raw * b : quotient("multiply", a.raw * b.raw, unit, mode));
}
/** a ÷ b, where b is a whole number or an amount. The result has a's kind. */
function divideArtemisAmount(a, b, rounding) {
    const mode = modeOf(rounding), unit = factorOf("divide", a, b);
    if ((unit === 0n ? b : b.raw) === 0n) fail("division-by-zero", "An amount cannot be divided by zero", { operation: "divide" });
    return fitted(a, "divide", unit === 0n ? quotient("divide", a.raw, b, mode) : quotient("divide", a.raw * unit, b.raw, mode));
}
/**
 * numerator / denominator of an amount, rounded once and checked against the
 * range once: 9,950 of 10,000 of a u64 near its top does not overflow on the way.
 */
function shareOfArtemisAmount(amount, numerator, denominator, rounding) {
    scaleOf(amount);
    if (typeof numerator !== "bigint" || typeof denominator !== "bigint") throw new TypeError("Expected a numerator and a denominator as bigints");
    const mode = modeOf(rounding);
    if (denominator === 0n) fail("division-by-zero", "A share cannot have a denominator of zero", { operation: "share" });
    return fitted(amount, "share", quotient("share", amount.raw * numerator, denominator, mode));
}
/**
 * An amount divided among parts that add up to it exactly. `parts` is a count,
 * for equal parts, or a list of weights. What does not divide evenly goes one
 * raw unit at a time to the parts that were cut the most, the earlier first.
 */
function splitArtemisAmount(amount, parts) {
    scaleOf(amount);
    const total = amount.raw;
    if (total < 0n) fail("out-of-range", "A negative amount is not split", { raw: total });
    if (typeof parts === "number") {
        if (!Number.isInteger(parts) || parts < 1 || parts > 65536) throw new TypeError("Expected 1 to 65,536 parts");
        const count = BigInt(parts), each = total / count, extra = Number(total - each * count);
        const more = extra === 0 ? null : sibling(amount, each + 1n), less = sibling(amount, each), out = new Array(parts);
        for (let i = 0; i < parts; i++) out[i] = i < extra ? more : less;
        return Object.freeze(out);
    }
    if (!Array.isArray(parts) || parts.length < 1 || parts.length > 65536) throw new TypeError("Expected a count or a list of 1 to 65,536 weights");
    let weight = 0n;
    for (let i = 0; i < parts.length; i++) {
        if (typeof parts[i] !== "bigint" || parts[i] < 0n) throw new TypeError("Expected each weight as a bigint that is not negative");
        weight += parts[i];
    }
    if (weight === 0n) fail("division-by-zero", "The weights add up to zero", { operation: "split" });
    const shares = new Array(parts.length), cut = new Array(parts.length), order = new Array(parts.length);
    let given = 0n;
    for (let i = 0; i < parts.length; i++) {
        const scaled = total * parts[i];
        shares[i] = scaled / weight;
        cut[i] = scaled - shares[i] * weight;
        given += shares[i];
        order[i] = i;
    }
    const left = Number(total - given);
    if (left > 0) {
        order.sort((x, y) => cut[x] > cut[y] ? -1 : cut[x] < cut[y] ? 1 : x - y);
        for (let i = 0; i < left; i++) shares[order[i]] += 1n;
    }
    for (let i = 0; i < parts.length; i++) shares[i] = sibling(amount, shares[i]);
    return Object.freeze(shares);
}
function negateArtemisAmount(amount) {
    scaleOf(amount);
    if (amount.signedness !== "signed") fail("mismatch", "An unsigned amount has no negative", { operation: "negate" });
    return fitted(amount, "negate", -amount.raw);
}
function absoluteArtemisAmount(amount) {
    scaleOf(amount);
    return amount.raw < 0n ? fitted(amount, "absolute", -amount.raw) : amount;
}
/** -1, 0 or 1. The amounts must count in the same fractions; their widths and signedness may differ. */
function compareArtemisAmounts(a, b) {
    const scaleA = scaleOf(a), scaleB = scaleOf(b);
    if (a.kind !== b.kind || scaleA !== scaleB) mismatch("compare", a, scaleA, b, scaleB);
    return a.raw < b.raw ? -1 : a.raw > b.raw ? 1 : 0;
}
/** The same quantity in another width or with other decimals or fractional bits. */
function rescaleArtemisAmount(amount, totalBits, scale, rounding) {
    const from = scaleOf(amount), mode = modeOf(rounding);
    checkTotalBits(totalBits);
    checkScale(scale, noun(amount.kind));
    if (amount.totalBits === totalBits && from === scale) return amount;
    const isDecimal = amount.kind === DECIMAL;
    let raw = amount.raw;
    if (scale > from) raw = isDecimal ? raw * ten(scale - from) : raw << BigInt(scale - from);
    else if (scale < from) raw = quotient("rescale", raw, isDecimal ? ten(from - scale) : 1n << BigInt(from - scale), mode);
    const range = rangeOf(amount.signedness, totalBits);
    if (raw < range.min || raw > range.max) {
        fail("overflow", "The rescaled amount, " + raw + " raw units, does not fit a " + amount.signedness + " " + totalBits + "-bit amount", { operation: "rescale", result: raw, min: range.min, max: range.max });
    }
    return isDecimal ? decimal(amount.signedness, totalBits, scale, raw) : binary(amount.signedness, totalBits, scale, raw);
}
function resign(amount, signedness) {
    const scale = scaleOf(amount);
    if (amount.signedness === signedness) return amount;
    const range = rangeOf(signedness, amount.totalBits);
    if (amount.raw < range.min || amount.raw > range.max) {
        fail("out-of-range", amount.raw + " raw units do not fit a " + signedness + " " + amount.totalBits + "-bit amount", { raw: amount.raw, min: range.min, max: range.max });
    }
    return amount.kind === DECIMAL ? decimal(signedness, amount.totalBits, scale, amount.raw) : binary(signedness, amount.totalBits, scale, amount.raw);
}
const toSignedArtemisAmount = amount => resign(amount, "signed");
const toUnsignedArtemisAmount = amount => resign(amount, "unsigned");

/**
 * The amount as decimal text, exact. `decimals` asks for that many digits after
 * the point, with `rounding` when that drops some; `padTrailingZeros` keeps the zeros.
 */
function artemisAmountToString(amount, options) {
    const scale = scaleOf(amount);
    if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("Expected an options object");
    // Binary fractions are decimal ones: n / 2^f is n × 5^f / 10^f.
    let raw = amount.kind === DECIMAL || scale === 0 ? amount.raw : amount.raw * five(scale), decimals = scale;
    const target = options?.decimals;
    if (target !== undefined && target !== decimals) {
        checkScale(target, "decimals");
        raw = target > decimals ? raw * ten(target - decimals) : quotient("toString", raw, ten(decimals - target), modeOf(options.rounding));
        decimals = target;
    }
    if (decimals === 0) return raw.toString();
    const negative = raw < 0n;
    let digits = (negative ? -raw : raw).toString();
    if (digits.length <= decimals) digits = "0".repeat(decimals + 1 - digits.length) + digits;
    const point = digits.length - decimals;
    let end = digits.length;
    if (!options?.padTrailingZeros) while (end > point && digits.charCodeAt(end - 1) === 48) end--;
    const text = end === point ? digits.slice(0, point) : digits.slice(0, point) + "." + digits.slice(point, end);
    return negative ? "-" + text : text;
}
/** The amount through an Intl.NumberFormat, with every digit: the formatter is given text, not a double. */
function formatArtemisAmount(formatter, amount) {
    const scale = scaleOf(amount);
    if (formatter === null || typeof formatter !== "object" || typeof formatter.format !== "function") throw new TypeError("Expected a number formatter");
    return formatter.format(amount.kind === DECIMAL || scale === 0 ? amount.raw + "E-" + scale : amount.raw * five(scale) + "E-" + scale);
}
/** The nearest double. For charts and estimates; arithmetic belongs on the amount. */
function artemisAmountToNumber(amount) {
    const scale = scaleOf(amount);
    if (amount.kind === DECIMAL) return Number(amount.raw) / 10 ** scale;
    if (scale === 0) return Number(amount.raw);
    const unit = 1n << BigInt(scale), whole = amount.raw / unit;
    return Number(whole) + Number(amount.raw - whole * unit) / 2 ** scale;
}

module.exports = { artemisDecimalAmounts, artemisBinaryAmounts, artemisTokenAmounts, artemisSolAmounts, artemisSol, artemisLamportsToSol, artemisSolToLamports, addArtemisAmounts, subtractArtemisAmounts, sumArtemisAmounts, multiplyArtemisAmount, divideArtemisAmount, shareOfArtemisAmount, splitArtemisAmount, negateArtemisAmount, absoluteArtemisAmount, compareArtemisAmounts, rescaleArtemisAmount, toSignedArtemisAmount, toUnsignedArtemisAmount, artemisAmountToString, formatArtemisAmount, artemisAmountToNumber, ArtemisAmountError };

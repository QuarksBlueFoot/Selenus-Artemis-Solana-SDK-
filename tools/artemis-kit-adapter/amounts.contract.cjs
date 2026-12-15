"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { artemisDecimalAmounts, artemisBinaryAmounts, artemisTokenAmounts, artemisSolAmounts, artemisSol, artemisLamportsToSol, artemisSolToLamports, addArtemisAmounts, subtractArtemisAmounts,
    sumArtemisAmounts, multiplyArtemisAmount, divideArtemisAmount, shareOfArtemisAmount, splitArtemisAmount, negateArtemisAmount, absoluteArtemisAmount, compareArtemisAmounts, rescaleArtemisAmount,
    toSignedArtemisAmount, toUnsignedArtemisAmount, artemisAmountToString, formatArtemisAmount, artemisAmountToNumber, ArtemisAmountError } = require("./amounts-core.js");

const U64_MAX = 18446744073709551615n, I64_MIN = -9223372036854775808n, I64_MAX = 9223372036854775807n;
const reason = name => error => error instanceof ArtemisAmountError && error.reason === name;
const refused = (run, name, label) => assert.throws(run, error => {
    assert.ok(error instanceof ArtemisAmountError, (label ?? "") + " " + String(error));
    assert.equal(error.reason, name, (label ?? "") + " " + error.message);
    return true;
});
const usdc = artemisTokenAmounts(6), signed = artemisDecimalAmounts("signed", 64, 9), q16 = artemisBinaryAmounts("signed", 32, 16), u8 = artemisDecimalAmounts("unsigned", 8, 1);
const modes = ["strict", "trunc", "floor", "ceil", "round"];
let seed = 99;
const next = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 12) % n; };
const digits = n => { let out = ""; for (let i = 0; i < n; i++) out += next(10); return out; };

// Division with rounding, written from the definitions: the exact quotient is n / d, and each mode names which neighbour to take.
function divided(n, d, mode) {
    if (d < 0n) { n = -n; d = -d; }
    let down = n / d;
    if (down * d > n) down -= 1n;
    const exact = down * d === n;
    if (exact) return down;
    if (mode === "strict") return null;
    if (mode === "floor") return down;
    if (mode === "ceil") return down + 1n;
    if (mode === "trunc") return n < 0n ? down + 1n : down;
    const twice = 2n * (n - down * d);
    if (twice > d) return down + 1n;
    if (twice < d) return down;
    return n < 0n ? down : down + 1n;
}
// Decimal text to raw units at a scale, through one big division.
function reference(text, unit, mode) {
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(text)) return "invalid-text";
    const negative = text[0] === "-", body = negative ? text.slice(1) : text, [whole, part = ""] = body.split(".");
    const numerator = BigInt((whole || "0") + part) * unit * (negative ? -1n : 1n), value = divided(numerator, 10n ** BigInt(part.length), mode);
    return value === null ? "precision-loss" : value;
}

test("an amount has the shape of Kit's fixed points and is made from text, raw units or a ratio", () => {
    const sol = artemisSol("1.5");
    assert.deepEqual(sol, { decimals: 9, kind: "decimalFixedPoint", raw: 1500000000n, signedness: "unsigned", totalBits: 64 });
    assert.deepEqual(Object.keys(sol), ["decimals", "kind", "raw", "signedness", "totalBits"]);
    assert.ok(Object.isFrozen(sol));
    const half = q16.parse("0.5");
    assert.deepEqual(half, { fractionalBits: 16, kind: "binaryFixedPoint", raw: 32768n, signedness: "signed", totalBits: 32 });
    assert.deepEqual(Object.keys(half), ["fractionalBits", "kind", "raw", "signedness", "totalBits"]);
    assert.ok(Object.isFrozen(half));
    assert.deepEqual(usdc.of(2500000n), usdc.parse("2.5"));
    assert.deepEqual(usdc.ratio(1n, 4n), usdc.parse("0.25"));
    assert.deepEqual(usdc.ratio(-1n, -4n), usdc.parse("0.25"));
    assert.deepEqual(q16.ratio(-3n, 4n), q16.parse("-0.75"));
    refused(() => usdc.ratio(1n, 3n), "precision-loss");
    assert.equal(usdc.ratio(1n, 3n, "floor").raw, 333333n);
    assert.equal(usdc.ratio(2n, 3n, "round").raw, 666667n);
    assert.equal(signed.ratio(-1n, 3n, "floor").raw, -333333334n);
    assert.equal(signed.ratio(1n, -3n, "ceil").raw, -333333333n);
    refused(() => usdc.ratio(1n, 0n), "division-by-zero");
    refused(() => usdc.ratio(-1n, 4n), "out-of-range");
    refused(() => usdc.of(-1n), "out-of-range");
    refused(() => usdc.of(U64_MAX + 1n), "out-of-range");
    assert.equal(usdc.of(U64_MAX).raw, U64_MAX);
    for (const raw of [1, "1", null, undefined, 1.5]) assert.throws(() => usdc.of(raw), TypeError);
    for (const [n, d] of [[1, 2n], [1n, 2], ["1", 2n], [undefined, 1n], [1, 2]]) assert.throws(() => usdc.ratio(n, d), /^TypeError: Expected a numerator and a denominator as bigints/);

    // A kind of amount states its range and its size.
    assert.deepEqual([usdc.kind, usdc.signedness, usdc.totalBits, usdc.decimals, usdc.min, usdc.max, usdc.size], ["decimalFixedPoint", "unsigned", 64, 6, 0n, U64_MAX, 8]);
    assert.deepEqual([q16.kind, q16.fractionalBits, q16.min, q16.max, q16.size], ["binaryFixedPoint", 16, -2147483648n, 2147483647n, 4]);
    assert.deepEqual([signed.min, signed.max], [I64_MIN, I64_MAX]);
    assert.equal(artemisDecimalAmounts("unsigned", 7, 0).size, undefined);
    assert.deepEqual(artemisDecimalAmounts("signed", 1, 0).min, -1n);
    assert.deepEqual(artemisDecimalAmounts("signed", 1, 0).max, 0n);
    assert.deepEqual(usdc.zero, usdc.of(0n));
    assert.ok(Object.isFrozen(usdc));
    assert.equal(artemisTokenAmounts(6), usdc);
    assert.equal(artemisTokenAmounts(9), artemisSolAmounts);
    for (const args of [["both", 64, 9], [undefined, 64, 9], ["unsigned", 0, 9], ["unsigned", -8, 9], ["unsigned", 64.5, 9], ["unsigned", "64", 9], ["unsigned", 1025, 9], ["unsigned", 64, -1],
        ["unsigned", 64, 1.5], ["unsigned", 64, "9"], ["unsigned", 64, undefined], ["unsigned", 64, 1025], ["unsigned", 64, 9, null], ["unsigned", 64, 9, "be"], ["unsigned", 64, 9, { endian: "big" }]]) {
        assert.throws(() => artemisDecimalAmounts(...args), TypeError, JSON.stringify(args));
        assert.throws(() => artemisBinaryAmounts(...args), TypeError, JSON.stringify(args));
    }
    for (const decimals of [-1, 256, 1.5, "6", undefined, null]) assert.throws(() => artemisTokenAmounts(decimals), TypeError);
    assert.throws(() => artemisDecimalAmounts("both", 64, 9), /^TypeError: Expected "signed" or "unsigned"/);
    assert.throws(() => artemisDecimalAmounts("unsigned", 64, -1), /^TypeError: Expected decimals from 0/);
    assert.throws(() => artemisBinaryAmounts("unsigned", 64, -1), /^TypeError: Expected fractional bits from 0/);
    // The widest and the finest an amount may be.
    assert.equal(artemisDecimalAmounts("unsigned", 1024, 0).max, (1n << 1024n) - 1n);
    assert.equal(artemisBinaryAmounts("signed", 64, 1024).fractionalBits, 1024);
    assert.equal(artemisAmountToString(artemisBinaryAmounts("unsigned", 1024, 1024).of(1n)).length, 1026);
    assert.equal(artemisAmountToString(artemisDecimalAmounts("unsigned", 1024, 1024).parse("0." + "0".repeat(1023) + "1")).length, 1026);
    assert.equal(artemisTokenAmounts(0).parse("7").raw, 7n);
    assert.equal(artemisTokenAmounts(255).decimals, 255);
});

test("decimal text is read exactly, by the short way and the long way alike", () => {
    const cases = [
        [artemisSolAmounts, "0", 0n], [artemisSolAmounts, "-0", 0n], [artemisSolAmounts, "-0.0", 0n], [artemisSolAmounts, ".5", 500000000n], [artemisSolAmounts, "5.", 5000000000n],
        [artemisSolAmounts, "007", 7000000000n], [artemisSolAmounts, "00.10", 100000000n], [artemisSolAmounts, "0.000000001", 1n], [artemisSolAmounts, "1.000000000", 1000000000n],
        [artemisSolAmounts, "9007199.254740991", 9007199254740991n], [artemisSolAmounts, "9007199.254740992", 9007199254740992n], [artemisSolAmounts, "9007199.254740993", 9007199254740993n],
        [artemisSolAmounts, "18446744073.709551615", U64_MAX], [artemisSolAmounts, "18446744073.709551616", "out-of-range"], [artemisSolAmounts, "99999999999999999", "out-of-range"],
        [artemisSolAmounts, "000000000000000000000001.5", 1500000000n], [artemisSolAmounts, "1.0000000000000000000000", 1000000000n],
        [artemisSolAmounts, "1.0000000001", "precision-loss"], [artemisSolAmounts, "-1", "out-of-range"], [artemisSolAmounts, "-0.000000001", "out-of-range"],
        [signed, "-1.5", -1500000000n], [signed, "-.5", -500000000n], [signed, "-9223372036.854775808", I64_MIN], [signed, "-9223372036.854775809", "out-of-range"],
        [signed, "9223372036.854775807", I64_MAX], [signed, "9223372036.854775808", "out-of-range"], [signed, "-9007199.254740991", -9007199254740991n], [signed, "-9007199.254740993", -9007199254740993n],
        [artemisTokenAmounts(0), "9007199254740991", 9007199254740991n], [artemisTokenAmounts(0), "9007199254740993", 9007199254740993n], [artemisTokenAmounts(0), "9999999999999999", 9999999999999999n],
        [artemisTokenAmounts(0), "12345678901234567", 12345678901234567n], [artemisTokenAmounts(0), "1.0", 1n], [artemisTokenAmounts(0), "1.5", "precision-loss"],
        [artemisTokenAmounts(15), "9.007199254740991", 9007199254740991n], [artemisTokenAmounts(15), "9.007199254740993", 9007199254740993n], [artemisTokenAmounts(16), "1.0000000000000001", 10000000000000001n],
        [artemisTokenAmounts(18), "1.5", 1500000000000000000n], [artemisTokenAmounts(18), "18.446744073709551615", U64_MAX], [artemisTokenAmounts(18), "18.446744073709551616", "out-of-range"],
        [u8, "25.5", 255n], [u8, "25.6", "out-of-range"], [u8, "0.05", "precision-loss"], [artemisDecimalAmounts("signed", 8, 1), "-12.8", -128n], [artemisDecimalAmounts("signed", 8, 1), "-12.9", "out-of-range"],
        [artemisDecimalAmounts("unsigned", 128, 30), "340282366.920938463463374607431768211455", (1n << 128n) - 1n]
    ];
    for (const [type, text, expected] of cases) {
        if (typeof expected === "string") refused(() => type.parse(text), expected, text);
        else assert.deepEqual(type.parse(text), type.of(expected), text);
    }
    for (const text of ["", ".", "-", "-.", "+1", " 1", "1 ", "1e3", "1E3", "0x10", "0b1", "1.2.3", "--1", "1-", "1,5", "1_000", "NaN", "Infinity", "-Infinity", "١", "１", "1\n", "\t1", "1.5.", "..5", "5..",
        "1e-3", "0x", "1n", "one", "1/2", "(1)", "1 000"]) {
        for (const type of [artemisSolAmounts, signed, q16, artemisTokenAmounts(18)]) refused(() => type.parse(text), "invalid-text", JSON.stringify(text));
    }
    assert.throws(() => artemisSol("x".repeat(40)), error => error.message.endsWith("got " + JSON.stringify("x".repeat(40))));
    assert.throws(() => artemisSol("x".repeat(41)), error => error.message.endsWith("got " + JSON.stringify("x".repeat(40) + "...")));
    assert.throws(() => artemisSol(5), error => error.message.endsWith("got number"));
    for (const value of [1, 1.5, 1n, null, undefined, {}, ["1"], true, Object("1")]) {
        refused(() => artemisSol(value), "invalid-text");
        refused(() => q16.parse(value), "invalid-text");
    }

    // More digits than the amount keeps: each rounding names the neighbour it takes.
    const rounded = [
        ["1.0000000001", [null, 1000000000n, 1000000000n, 1000000001n, 1000000000n]], ["1.0000000005", [null, 1000000000n, 1000000000n, 1000000001n, 1000000001n]],
        ["1.0000000004999", [null, 1000000000n, 1000000000n, 1000000001n, 1000000000n]], ["1.0000000009", [null, 1000000000n, 1000000000n, 1000000001n, 1000000001n]],
        ["1.0000000010", [1000000001n, 1000000001n, 1000000001n, 1000000001n, 1000000001n]], ["0.99999999999", [null, 999999999n, 999999999n, 1000000000n, 1000000000n]],
        ["-1.0000000001", [null, -1000000000n, -1000000001n, -1000000000n, -1000000000n]], ["-1.0000000005", [null, -1000000000n, -1000000001n, -1000000000n, -1000000001n]],
        ["-0.0000000001", [null, 0n, -1n, 0n, 0n]], ["-0.0000000005", [null, 0n, -1n, 0n, -1n]], ["0.00000000050000000000000000000000001", [null, 0n, 0n, 1n, 1n]],
        ["9223372036.8547758071", [null, I64_MAX, I64_MAX, "out-of-range", I64_MAX]], ["9223372036.8547758075", [null, I64_MAX, I64_MAX, "out-of-range", "out-of-range"]]
    ];
    for (const [text, expected] of rounded) {
        modes.forEach((mode, i) => {
            if (expected[i] === null) refused(() => signed.parse(text, mode), "precision-loss", text + " " + mode);
            else if (typeof expected[i] === "string") refused(() => signed.parse(text, mode), expected[i], text + " " + mode);
            else assert.equal(signed.parse(text, mode).raw, expected[i], text + " " + mode);
        });
    }
    assert.equal(artemisSol("1.1234567891", "round").raw, 1123456789n);
    assert.equal(artemisSol("1.5", undefined).raw, 1500000000n);
    for (const mode of ["ROUND", "up", "down", "half-even", "toString", "constructor", "__proto__", "", 1, 0, null, true, {}, ["round"]]) {
        assert.throws(() => artemisSol("1.5", mode), TypeError, String(mode));
        assert.throws(() => artemisSol("1.0000000001", mode), TypeError, String(mode));
        assert.throws(() => q16.parse("0.1", mode), TypeError, String(mode));
    }

    // Generated text against one big division.
    let exact = 0, declined = 0;
    for (let round = 0; round < 4000; round++) {
        const decimals = [0, 2, 6, 9, 9, 15, 16, 18][next(8)], type = artemisDecimalAmounts(next(2) ? "signed" : "unsigned", [64, 128, 32][next(3)], decimals);
        const text = (next(4) === 0 ? "-" : "") + (next(5) === 0 ? "" : digits(1 + next([3, 9, 17][next(3)]))) + (next(3) === 0 ? "" : "." + digits(next([4, 10, 20][next(3)])));
        const mode = modes[next(5)], expected = reference(text, 10n ** BigInt(decimals), mode);
        if (typeof expected === "string") { refused(() => type.parse(text, mode), expected, text); declined++; }
        else if (expected < type.min || expected > type.max) { refused(() => type.parse(text, mode), "out-of-range", text); declined++; }
        else { assert.equal(type.parse(text, mode).raw, expected, text + " " + mode + " " + decimals); exact++; }
    }
    assert.ok(exact > 1500 && declined > 500, exact + " " + declined);
});

test("binary fractions are read from decimal text and written back exactly", () => {
    assert.equal(q16.parse("1").raw, 65536n);
    assert.equal(q16.parse("-1.5").raw, -98304n);
    assert.equal(q16.parse("0.0000152587890625").raw, 1n);
    assert.equal(q16.parse("-0").raw, 0n);
    refused(() => q16.parse("0.1"), "precision-loss");
    assert.deepEqual(modes.slice(1).map(mode => q16.parse("0.1", mode).raw), [6553n, 6553n, 6554n, 6554n]);
    assert.deepEqual(modes.slice(1).map(mode => q16.parse("-0.1", mode).raw), [-6553n, -6554n, -6553n, -6554n]);
    assert.equal(q16.parse("32767.9999847412109375").raw, 2147483647n);
    refused(() => q16.parse("32768"), "out-of-range");
    assert.equal(q16.parse("-32768").raw, -2147483648n);
    refused(() => artemisBinaryAmounts("unsigned", 32, 16).parse("-0.5"), "out-of-range");
    assert.equal(artemisBinaryAmounts("unsigned", 64, 0).parse("18446744073709551615").raw, U64_MAX);
    assert.equal(artemisAmountToString(q16.parse("-1.5")), "-1.5");
    assert.equal(artemisAmountToString(q16.of(1n)), "0.0000152587890625");
    assert.equal(artemisAmountToString(q16.of(-1n)), "-0.0000152587890625");
    assert.equal(artemisAmountToString(q16.of(21845n), { decimals: 4, rounding: "round" }), "0.3333");
    assert.equal(artemisAmountToString(artemisBinaryAmounts("unsigned", 8, 0).of(200n)), "200");
    assert.equal(artemisAmountToNumber(q16.parse("-1.5")), -1.5);
    assert.equal(artemisAmountToNumber(q16.of(1n)), 1 / 65536);
    assert.equal(artemisAmountToNumber(artemisBinaryAmounts("unsigned", 8, 0).of(200n)), 200);
    assert.equal(artemisAmountToNumber(artemisBinaryAmounts("unsigned", 128, 64).of((5n << 64n) + (1n << 63n))), 5.5);
    for (let round = 0; round < 1500; round++) {
        const bits = [0, 1, 8, 16, 32, 48][next(6)], type = artemisBinaryAmounts(next(2) ? "signed" : "unsigned", [64, 128, 32][next(3)], bits);
        const text = (next(4) === 0 ? "-" : "") + digits(1 + next(8)) + (next(3) === 0 ? "" : "." + digits(next(12))), mode = modes[next(5)];
        const expected = reference(text, 1n << BigInt(bits), mode);
        if (typeof expected === "string") refused(() => type.parse(text, mode), expected, text);
        else if (expected < type.min || expected > type.max) refused(() => type.parse(text, mode), "out-of-range", text);
        else {
            const value = type.parse(text, mode);
            assert.equal(value.raw, expected, text + " " + mode + " " + bits);
            assert.deepEqual(type.parse(artemisAmountToString(value)), value);
        }
    }
});

test("amounts are added, multiplied, divided and compared without leaving their range", () => {
    const a = usdc.parse("10.5"), b = usdc.parse("0.25");
    assert.deepEqual(addArtemisAmounts(a, b), usdc.parse("10.75"));
    assert.deepEqual(subtractArtemisAmounts(a, b), usdc.parse("10.25"));
    assert.ok(Object.isFrozen(addArtemisAmounts(a, b)));
    refused(() => subtractArtemisAmounts(b, a), "overflow");
    refused(() => addArtemisAmounts(usdc.of(U64_MAX), usdc.of(1n)), "overflow");
    assert.equal(addArtemisAmounts(usdc.of(U64_MAX - 1n), usdc.of(1n)).raw, U64_MAX);
    assert.equal(subtractArtemisAmounts(signed.of(I64_MIN + 1n), signed.of(1n)).raw, I64_MIN);
    refused(() => subtractArtemisAmounts(signed.of(I64_MIN), signed.of(1n)), "overflow");
    assert.throws(() => addArtemisAmounts(usdc.of(U64_MAX), usdc.of(1n)), error => error.operation === "add" && error.result === U64_MAX + 1n && error.min === 0n && error.max === U64_MAX);
    // Operands of one kind, width, signedness and scale.
    for (const other of [artemisTokenAmounts(9).of(1n), artemisDecimalAmounts("signed", 64, 6).of(1n), artemisDecimalAmounts("unsigned", 128, 6).of(1n), artemisBinaryAmounts("unsigned", 64, 6).of(1n)]) {
        refused(() => addArtemisAmounts(a, other), "mismatch");
        refused(() => subtractArtemisAmounts(other, a), "mismatch");
        refused(() => sumArtemisAmounts([a, other]), "mismatch");
    }
    const notAmounts = [null, undefined, 5, 5n, "5", {}, { ...a, raw: 5 }, { ...a, raw: "5" }, { ...a, kind: "fixed" }, { ...a, signedness: "both" }, { ...a, totalBits: 0 }, { ...a, totalBits: 6.5 }, { ...a, decimals: -1 },
        { ...a, decimals: 1.5 }, { ...a, decimals: undefined }, { kind: "binaryFixedPoint", raw: 1n, signedness: "signed", totalBits: 8 }, { kind: "decimalFixedPoint", fractionalBits: 2, raw: 1n, signedness: "signed", totalBits: 8 }];
    for (const value of notAmounts) {
        for (const run of [() => addArtemisAmounts(a, value), () => addArtemisAmounts(value, a), () => subtractArtemisAmounts(a, value), () => compareArtemisAmounts(a, value), () => compareArtemisAmounts(value, a),
            () => negateArtemisAmount(value), () => absoluteArtemisAmount(value), () => multiplyArtemisAmount(value, 2n), () => divideArtemisAmount(value, 2n), () => shareOfArtemisAmount(value, 1n, 2n),
            () => splitArtemisAmount(value, 2), () => sumArtemisAmounts([a, value]), () => sumArtemisAmounts([value]), () => rescaleArtemisAmount(value, 64, 6), () => toSignedArtemisAmount(value),
            () => toUnsignedArtemisAmount(value), () => artemisAmountToString(value), () => artemisAmountToNumber(value), () => formatArtemisAmount({ format: String }, value), () => usdc.assert(value), () => usdc.encode(value)]) {
            refused(run, "not-an-amount", JSON.stringify(value, (_, item) => typeof item === "bigint" ? String(item) : item));
        }
        if (typeof value !== "bigint") {
            refused(() => multiplyArtemisAmount(a, value), "not-an-amount");
            refused(() => divideArtemisAmount(a, value), "not-an-amount");
        }
        assert.equal(usdc.is(value), false);
    }

    // By a whole number, and by an amount of the same kind and signedness, whatever its width or scale.
    assert.deepEqual(multiplyArtemisAmount(a, 3n), usdc.parse("31.5"));
    assert.deepEqual(multiplyArtemisAmount(signed.parse("1.5"), -3n), signed.parse("-4.5"));
    refused(() => multiplyArtemisAmount(a, -1n), "overflow");
    refused(() => multiplyArtemisAmount(usdc.of(U64_MAX), 2n), "overflow");
    assert.deepEqual(multiplyArtemisAmount(a, artemisTokenAmounts(2).parse("0.5")), usdc.parse("5.25"));
    assert.deepEqual(multiplyArtemisAmount(a, artemisDecimalAmounts("unsigned", 128, 12).parse("0.000002")), usdc.parse("0.000021"), "strict refuses nothing exact");
    refused(() => multiplyArtemisAmount(usdc.of(1n), artemisTokenAmounts(2).parse("0.5")), "precision-loss");
    assert.deepEqual(modes.slice(1).map(mode => multiplyArtemisAmount(usdc.of(1n), artemisTokenAmounts(2).parse("0.5"), mode).raw), [0n, 0n, 1n, 1n]);
    assert.deepEqual(modes.slice(1).map(mode => multiplyArtemisAmount(signed.of(-1n), artemisDecimalAmounts("signed", 8, 1).parse("0.5"), mode).raw), [0n, -1n, 0n, -1n]);
    assert.deepEqual(modes.slice(1).map(mode => multiplyArtemisAmount(signed.of(-3n), artemisDecimalAmounts("signed", 8, 1).parse("0.1"), mode).raw), [0n, -1n, 0n, 0n]);
    assert.deepEqual(multiplyArtemisAmount(q16.parse("1.5"), q16.parse("-2.5")), q16.parse("-3.75"));
    refused(() => multiplyArtemisAmount(a, signed.of(1n)), "mismatch");
    refused(() => multiplyArtemisAmount(a, artemisBinaryAmounts("unsigned", 64, 6).of(1n)), "mismatch");
    refused(() => divideArtemisAmount(a, signed.of(1n)), "mismatch");
    assert.deepEqual(divideArtemisAmount(a, 4n), usdc.parse("2.625"));
    refused(() => divideArtemisAmount(usdc.of(1n), 2n), "precision-loss");
    assert.deepEqual(modes.slice(1).map(mode => divideArtemisAmount(signed.of(-7n), 2n, mode).raw), [-3n, -4n, -3n, -4n]);
    assert.deepEqual(modes.slice(1).map(mode => divideArtemisAmount(signed.of(7n), -2n, mode).raw), [-3n, -4n, -3n, -4n]);
    assert.deepEqual(modes.slice(1).map(mode => divideArtemisAmount(signed.of(7n), 2n, mode).raw), [3n, 3n, 4n, 4n]);
    assert.deepEqual(modes.slice(1).map(mode => divideArtemisAmount(signed.of(-7n), -2n, mode).raw), [3n, 3n, 4n, 4n]);
    assert.deepEqual(modes.slice(1).map(mode => divideArtemisAmount(signed.of(1n), 3n, mode).raw), [0n, 0n, 1n, 0n]);
    assert.deepEqual(modes.slice(1).map(mode => divideArtemisAmount(signed.of(2n), 3n, mode).raw), [0n, 0n, 1n, 1n]);
    assert.deepEqual(modes.slice(1).map(mode => divideArtemisAmount(signed.of(1n), -3n, mode).raw), [0n, -1n, 0n, 0n]);
    assert.deepEqual(modes.slice(1).map(mode => divideArtemisAmount(signed.of(-1n), -3n, mode).raw), [0n, 0n, 1n, 0n]);
    assert.deepEqual(modes.slice(1).map(mode => divideArtemisAmount(signed.of(-2n), -3n, mode).raw), [0n, 0n, 1n, 1n]);
    assert.deepEqual(divideArtemisAmount(a, artemisTokenAmounts(2).parse("0.25")), usdc.parse("42"));
    assert.deepEqual(divideArtemisAmount(q16.parse("3"), q16.parse("-4")), q16.parse("-0.75"));
    refused(() => divideArtemisAmount(a, 0n), "division-by-zero");
    refused(() => divideArtemisAmount(a, usdc.zero), "division-by-zero");
    refused(() => divideArtemisAmount(usdc.of(U64_MAX), artemisTokenAmounts(2).parse("0.5")), "overflow");
    for (const mode of ["up", 1, null]) {
        assert.throws(() => multiplyArtemisAmount(a, b, mode), TypeError);
        assert.throws(() => divideArtemisAmount(a, 2n, mode), TypeError);
    }
    for (const value of [2, "2", 2.5]) {
        refused(() => multiplyArtemisAmount(a, value), "not-an-amount");
        refused(() => divideArtemisAmount(a, value), "not-an-amount");
    }

    assert.deepEqual(negateArtemisAmount(signed.parse("1.5")), signed.parse("-1.5"));
    assert.deepEqual(negateArtemisAmount(signed.parse("-1.5")), signed.parse("1.5"));
    refused(() => negateArtemisAmount(signed.of(I64_MIN)), "overflow");
    refused(() => negateArtemisAmount(a), "mismatch");
    refused(() => negateArtemisAmount(usdc.zero), "mismatch");
    assert.deepEqual(absoluteArtemisAmount(signed.parse("-1.5")), signed.parse("1.5"));
    assert.deepEqual(absoluteArtemisAmount(signed.parse("1.5")), signed.parse("1.5"));
    assert.deepEqual(absoluteArtemisAmount(a), a);
    refused(() => absoluteArtemisAmount(signed.of(I64_MIN)), "overflow");

    assert.deepEqual([compareArtemisAmounts(a, b), compareArtemisAmounts(b, a), compareArtemisAmounts(a, usdc.parse("10.50"))], [1, -1, 0]);
    assert.equal(compareArtemisAmounts(a, artemisDecimalAmounts("signed", 128, 6).parse("-3")), 1);
    assert.equal(compareArtemisAmounts(q16.of(-1n), artemisBinaryAmounts("unsigned", 64, 16).of(0n)), -1);
    refused(() => compareArtemisAmounts(a, artemisTokenAmounts(9).of(1n)), "mismatch");
    refused(() => compareArtemisAmounts(a, artemisBinaryAmounts("unsigned", 64, 6).of(1n)), "mismatch");
    assert.throws(() => compareArtemisAmounts(a, artemisTokenAmounts(9).of(1n)), error => error.operation === "compare" && /6 decimals/.test(error.message) && /9 decimals/.test(error.message));
    assert.throws(() => compareArtemisAmounts(a, artemisBinaryAmounts("signed", 32, 6).of(1n)), error => error.message === "Cannot compare a unsigned 64-bit decimal amount with 6 decimals and a signed 32-bit binary amount with 6 fractional bits");
});

test("a share is rounded once, a split adds up, and a sum is checked at its end", () => {
    // Half a percent of slippage from an amount near the top of its range. The product on the way does not fit 64 bits.
    const large = usdc.of(U64_MAX - 5n);
    assert.equal(shareOfArtemisAmount(large, 9950n, 10000n, "floor").raw, (U64_MAX - 5n) * 9950n / 10000n);
    refused(() => multiplyArtemisAmount(large, 9950n), "overflow");
    refused(() => shareOfArtemisAmount(usdc.of(3n), 1n, 2n), "precision-loss");
    assert.deepEqual(modes.slice(1).map(mode => shareOfArtemisAmount(usdc.of(3n), 1n, 2n, mode).raw), [1n, 1n, 2n, 2n]);
    assert.deepEqual(modes.slice(1).map(mode => shareOfArtemisAmount(signed.of(-3n), 1n, 2n, mode).raw), [-1n, -2n, -1n, -2n]);
    assert.deepEqual(modes.slice(1).map(mode => shareOfArtemisAmount(signed.of(3n), -1n, 2n, mode).raw), [-1n, -2n, -1n, -2n]);
    assert.deepEqual(modes.slice(1).map(mode => shareOfArtemisAmount(signed.of(3n), 1n, -2n, mode).raw), [-1n, -2n, -1n, -2n]);
    assert.deepEqual(shareOfArtemisAmount(usdc.parse("100"), 1n, 4n), usdc.parse("25"));
    assert.deepEqual(shareOfArtemisAmount(q16.parse("3"), 1n, 4n), q16.parse("0.75"));
    assert.deepEqual(shareOfArtemisAmount(usdc.parse("100"), 3n, 2n), usdc.parse("150"));
    refused(() => shareOfArtemisAmount(large, 3n, 2n), "overflow");
    refused(() => shareOfArtemisAmount(usdc.of(1n), -1n, 1n), "overflow");
    refused(() => shareOfArtemisAmount(usdc.of(1n), 1n, 0n), "division-by-zero");
    assert.throws(() => shareOfArtemisAmount(large, 3n, 2n), error => error.operation === "share" && error.max === U64_MAX);
    for (const [n, d] of [[1, 2n], [1n, 2], ["1", "2"], [undefined, 2n], [1, 2]]) assert.throws(() => shareOfArtemisAmount(usdc.of(4n), n, d), /^TypeError: Expected a numerator and a denominator as bigints/);
    assert.throws(() => shareOfArtemisAmount(usdc.of(4n), 1n, 2n, "up"), TypeError);

    const raws = list => list.map(entry => entry.raw);
    assert.deepEqual(raws(splitArtemisAmount(artemisSol("1"), 3)), [333333334n, 333333333n, 333333333n]);
    assert.deepEqual(raws(splitArtemisAmount(usdc.of(11n), 4)), [3n, 3n, 3n, 2n]);
    assert.deepEqual(raws(splitArtemisAmount(usdc.of(12n), 4)), [3n, 3n, 3n, 3n]);
    assert.deepEqual(raws(splitArtemisAmount(usdc.of(2n), 4)), [1n, 1n, 0n, 0n]);
    assert.deepEqual(raws(splitArtemisAmount(usdc.of(7n), 1)), [7n]);
    assert.deepEqual(raws(splitArtemisAmount(usdc.zero, 3)), [0n, 0n, 0n]);
    assert.deepEqual(raws(splitArtemisAmount(usdc.of(U64_MAX), 2)), [9223372036854775808n, 9223372036854775807n]);
    assert.deepEqual(raws(splitArtemisAmount(usdc.of(10n), [1n, 1n, 2n])), [3n, 2n, 5n], "the two cut by half a unit each: the earlier takes the unit left");
    assert.deepEqual(raws(splitArtemisAmount(usdc.of(10n), [2n, 1n, 1n])), [5n, 3n, 2n]);
    assert.deepEqual(raws(splitArtemisAmount(usdc.of(100n), [50n, 30n, 20n])), [50n, 30n, 20n]);
    assert.deepEqual(raws(splitArtemisAmount(usdc.of(100n), [1n, 0n, 0n])), [100n, 0n, 0n]);
    assert.deepEqual(raws(splitArtemisAmount(usdc.of(100n), [0n, 7n])), [0n, 100n]);
    assert.deepEqual(raws(splitArtemisAmount(usdc.of(10n), [1n, 2n, 3n, 1n])), [2n, 3n, 4n, 1n], "cut by 3/7, 6/7, 2/7 and 3/7 with two units left: one to the second, one to the earlier of the two cut alike");
    assert.deepEqual(raws(splitArtemisAmount(usdc.of(1n), [1n, 1n, 5n])), [0n, 0n, 1n]);
    const parts = splitArtemisAmount(q16.parse("1"), [1n, 2n]);
    assert.deepEqual(parts, [q16.of(21845n), q16.of(43691n)]);
    assert.ok(Object.isFrozen(parts) && Object.isFrozen(parts[0]));
    refused(() => splitArtemisAmount(signed.of(-1n), 2), "out-of-range");
    refused(() => splitArtemisAmount(usdc.of(5n), [0n, 0n]), "division-by-zero");
    for (const bad of [0, -1, 1.5, 65537, "3", null, undefined, [], [1], [1n, -1n], [1n, "2"], { length: 2 }, new Array(65537).fill(1n)]) assert.throws(() => splitArtemisAmount(usdc.of(5n), bad), TypeError);
    assert.equal(splitArtemisAmount(usdc.of(70000n), 65536).length, 65536);
    assert.equal(splitArtemisAmount(usdc.of(70000n), new Array(65536).fill(1n)).length, 65536);
    assert.ok(Object.isFrozen(splitArtemisAmount(usdc.of(7n), 2)) && Object.isFrozen(splitArtemisAmount(usdc.of(7n), 2)[1]));
    for (let round = 0; round < 600; round++) {
        const total = BigInt("0x" + [...Array(1 + next(16))].map(() => next(16).toString(16)).join("")), amount = usdc.of(total);
        const weights = Array.from({ length: 1 + next(9) }, () => next(4) === 0 ? 0n : BigInt(next([10, 1000, 1000000][next(3)]) + 1)), all = weights.reduce((sum, weight) => sum + weight, 0n);
        if (all === 0n) continue;
        const shares = raws(splitArtemisAmount(amount, weights));
        assert.equal(shares.reduce((sum, share) => sum + share, 0n), total);
        // Each part is its exact share rounded down or up, and a part cut more is never passed over for one cut less.
        const cut = weights.map(weight => total * weight % all), up = shares.map((share, i) => share - total * weights[i] / all);
        for (let i = 0; i < weights.length; i++) {
            assert.ok(up[i] === 0n || up[i] === 1n && cut[i] > 0n, "part " + i);
            for (let j = 0; j < weights.length; j++) if (up[i] === 1n && up[j] === 0n) assert.ok(cut[i] > cut[j] || cut[i] === cut[j] && i < j, i + " over " + j);
        }
        const count = 1 + next(12), equal = raws(splitArtemisAmount(amount, count));
        assert.equal(equal.reduce((sum, share) => sum + share, 0n), total);
        assert.deepEqual(equal, raws(splitArtemisAmount(amount, new Array(count).fill(1n))));
    }

    assert.deepEqual(sumArtemisAmounts([usdc.parse("1"), usdc.parse("2.5"), usdc.parse("0.000001")]), usdc.parse("3.500001"));
    assert.deepEqual(sumArtemisAmounts([usdc.of(5n)]), usdc.of(5n));
    refused(() => sumArtemisAmounts([usdc.of(U64_MAX), usdc.of(1n)]), "overflow");
    // Only the total has to fit: adding in order would leave the range on the way.
    assert.equal(sumArtemisAmounts([signed.of(I64_MAX), signed.of(I64_MAX), signed.of(-I64_MAX)]).raw, I64_MAX);
    refused(() => addArtemisAmounts(signed.of(I64_MAX), signed.of(I64_MAX)), "overflow");
    for (const bad of [[], null, undefined, usdc.of(1n), "1"]) assert.throws(() => sumArtemisAmounts(bad), TypeError);
});

test("an amount moves to another scale, width or signedness only when it fits", () => {
    const a = usdc.parse("1.5");
    assert.equal(rescaleArtemisAmount(a, 64, 6), a);
    assert.deepEqual(rescaleArtemisAmount(a, 64, 9), artemisSol("1.5"));
    assert.deepEqual(rescaleArtemisAmount(a, 128, 6), artemisDecimalAmounts("unsigned", 128, 6).parse("1.5"));
    assert.deepEqual(rescaleArtemisAmount(a, 16, 1), artemisDecimalAmounts("unsigned", 16, 1).parse("1.5"));
    assert.deepEqual(rescaleArtemisAmount(a, 8, 0, "floor"), artemisDecimalAmounts("unsigned", 8, 0).parse("1"));
    refused(() => rescaleArtemisAmount(a, 8, 0), "precision-loss");
    assert.deepEqual(modes.slice(1).map(mode => rescaleArtemisAmount(signed.parse("-1.5"), 64, 0, mode).raw), [-1n, -2n, -1n, -2n]);
    refused(() => rescaleArtemisAmount(usdc.parse("300"), 8, 0), "overflow");
    assert.equal(rescaleArtemisAmount(usdc.parse("255"), 8, 0).raw, 255n);
    refused(() => rescaleArtemisAmount(usdc.parse("256"), 8, 0), "overflow");
    assert.equal(rescaleArtemisAmount(signed.parse("-128"), 8, 0).raw, -128n);
    refused(() => rescaleArtemisAmount(signed.parse("-129"), 8, 0), "overflow");
    assert.equal(rescaleArtemisAmount(usdc.zero, 1024, 0).totalBits, 1024);
    assert.equal(rescaleArtemisAmount(usdc.zero, 64, 1024).decimals, 1024);
    refused(() => rescaleArtemisAmount(usdc.of(U64_MAX), 64, 7), "overflow");
    assert.throws(() => rescaleArtemisAmount(usdc.parse("300"), 8, 0), error => error.operation === "rescale" && error.result === 300n && error.max === 255n);
    assert.deepEqual(rescaleArtemisAmount(q16.parse("-1.5"), 64, 32), artemisBinaryAmounts("signed", 64, 32).parse("-1.5"));
    assert.deepEqual(rescaleArtemisAmount(q16.parse("-1.5"), 32, 1), artemisBinaryAmounts("signed", 32, 1).parse("-1.5"));
    assert.deepEqual(modes.slice(1).map(mode => rescaleArtemisAmount(q16.parse("-1.5"), 32, 0, mode).raw), [-1n, -2n, -1n, -2n]);
    refused(() => rescaleArtemisAmount(q16.parse("-1.5"), 32, 0), "precision-loss");
    for (const [bits, scale, mode] of [[0, 6], [64.5, 6], ["64", 6], [64, -1], [64, 1.5], [64, undefined], [undefined, 6], [64, 3, "up"], [1025, 6], [64, 1025]]) assert.throws(() => rescaleArtemisAmount(a, bits, scale, mode), TypeError);

    assert.equal(toUnsignedArtemisAmount(a), a);
    assert.equal(toSignedArtemisAmount(signed.zero), signed.zero);
    assert.deepEqual(toSignedArtemisAmount(a), artemisDecimalAmounts("signed", 64, 6).parse("1.5"));
    assert.deepEqual(toUnsignedArtemisAmount(signed.parse("1.5")), artemisSol("1.5"));
    assert.deepEqual(toUnsignedArtemisAmount(q16.parse("1.5")), artemisBinaryAmounts("unsigned", 32, 16).parse("1.5"));
    assert.equal(toSignedArtemisAmount(usdc.of(I64_MAX)).raw, I64_MAX);
    assert.deepEqual(toUnsignedArtemisAmount(signed.zero), artemisSolAmounts.zero);
    refused(() => toSignedArtemisAmount(usdc.of(I64_MAX + 1n)), "out-of-range");
    refused(() => toUnsignedArtemisAmount(signed.of(-1n)), "out-of-range");
    assert.ok(Object.isFrozen(toSignedArtemisAmount(a)));
});

test("an amount is written as exact text, through a formatter, or as the nearest double", () => {
    const text = [
        [artemisSol("1.5"), undefined, "1.5"], [artemisSol("1.5"), {}, "1.5"], [artemisSol("1.5"), { padTrailingZeros: true }, "1.500000000"], [artemisSol("0"), undefined, "0"],
        [artemisSol("0"), { padTrailingZeros: true }, "0.000000000"], [artemisSol("0.000000001"), undefined, "0.000000001"], [artemisSol("1"), undefined, "1"], [artemisSol("10"), undefined, "10"],
        [artemisSol("100.0001"), undefined, "100.0001"], [artemisSolAmounts.of(U64_MAX), undefined, "18446744073.709551615"], [signed.parse("-1.5"), undefined, "-1.5"],
        [signed.parse("-0.000000001"), undefined, "-0.000000001"], [signed.of(I64_MIN), undefined, "-9223372036.854775808"], [artemisTokenAmounts(0).of(42n), undefined, "42"],
        [artemisTokenAmounts(0).of(42n), { padTrailingZeros: true }, "42"], [artemisTokenAmounts(0).of(42n), { decimals: 2, padTrailingZeros: true }, "42.00"], [artemisTokenAmounts(0).of(42n), { decimals: 2 }, "42"],
        [artemisSol("1.123456789"), { decimals: 2, rounding: "round" }, "1.12"], [artemisSol("1.125"), { decimals: 2, rounding: "round" }, "1.13"], [artemisSol("1.125"), { decimals: 2, rounding: "floor" }, "1.12"],
        [artemisSol("1.999"), { decimals: 0, rounding: "ceil" }, "2"], [artemisSol("1.999"), { decimals: 0, rounding: "trunc" }, "1"], [artemisSol("1.5"), { decimals: 9 }, "1.5"], [artemisSol("1.5"), { decimals: 1 }, "1.5"],
        [artemisSol("1.5"), { decimals: 12, padTrailingZeros: true }, "1.500000000000"], [artemisSol("1.10"), { decimals: 2, padTrailingZeros: true }, "1.10"], [signed.parse("-1.125"), { decimals: 2, rounding: "round" }, "-1.13"],
        [signed.parse("-1.125"), { decimals: 2, rounding: "ceil" }, "-1.12"], [signed.parse("-0.004"), { decimals: 2, rounding: "trunc" }, "0"], [signed.parse("-0.004"), { decimals: 2, rounding: "trunc", padTrailingZeros: true }, "0.00"],
        [artemisTokenAmounts(18).of(1n), undefined, "0.000000000000000001"], [artemisDecimalAmounts("unsigned", 128, 30).of((1n << 128n) - 1n), undefined, "340282366.920938463463374607431768211455"]
    ];
    for (const [amount, options, expected] of text) assert.equal(artemisAmountToString(amount, options), expected, expected + " " + JSON.stringify(options));
    refused(() => artemisAmountToString(artemisSol("1.125"), { decimals: 2 }), "precision-loss");
    refused(() => artemisAmountToString(artemisSol("1.125"), { decimals: 2, rounding: "strict" }), "precision-loss");
    for (const options of [null, 5, "2", { decimals: -1 }, { decimals: 1.5 }, { decimals: "2" }, { decimals: 2, rounding: "up" }, { decimals: 1025 }]) assert.throws(() => artemisAmountToString(artemisSol("1.125"), options), TypeError, JSON.stringify(options));
    // Text written is text read, for every amount.
    for (let round = 0; round < 2000; round++) {
        const type = artemisDecimalAmounts(next(2) ? "signed" : "unsigned", [8, 64, 128][next(3)], [0, 1, 6, 9, 18, 30][next(6)]);
        const span = type.max - type.min + 1n, raw = type.min + BigInt("0x" + [...Array(1 + next(34))].map(() => next(16).toString(16)).join("")) % span, amount = type.of(next(3) === 0 ? raw % 1000n < type.min ? 0n : raw % 1000n : raw);
        assert.deepEqual(type.parse(artemisAmountToString(amount)), amount);
        assert.deepEqual(type.parse(artemisAmountToString(amount, { padTrailingZeros: true })), amount);
    }

    // A formatter is handed every digit as text in scientific notation, which Intl.NumberFormat reads exactly.
    const seen = [], formatter = { format(value) { seen.push(value); return "formatted"; } };
    assert.equal(formatArtemisAmount(formatter, artemisSol("1.5")), "formatted");
    formatArtemisAmount(formatter, signed.parse("-0.000000001"));
    formatArtemisAmount(formatter, artemisTokenAmounts(0).of(42n));
    formatArtemisAmount(formatter, q16.parse("-1.5"));
    formatArtemisAmount(formatter, artemisBinaryAmounts("unsigned", 8, 0).of(7n));
    formatArtemisAmount(formatter, artemisSolAmounts.of(U64_MAX));
    assert.deepEqual(seen, ["1500000000E-9", "-1E-9", "42E-0", "-" + 98304n * 5n ** 16n + "E-16", "7E-0", "18446744073709551615E-9"]);
    for (const bad of [null, undefined, {}, { format: 1 }, "en-US", String]) assert.throws(() => formatArtemisAmount(bad, artemisSol("1")), /^TypeError: Expected a number formatter/);
    const exact = new Intl.NumberFormat("en-US", { minimumFractionDigits: 9, maximumFractionDigits: 9 });
    if (exact.format("18446744073709551615E-9") === "18,446,744,073.709551615") {
        assert.equal(formatArtemisAmount(exact, artemisSolAmounts.of(U64_MAX)), "18,446,744,073.709551615");
        assert.equal(formatArtemisAmount(new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }), usdc.parse("1234.5")), "$1,234.50");
    }

    assert.equal(artemisAmountToNumber(artemisSol("1.5")), 1.5);
    assert.equal(artemisAmountToNumber(signed.parse("-0.000000001")), -1e-9);
    assert.equal(artemisAmountToNumber(artemisTokenAmounts(0).of(42n)), 42);
    assert.equal(artemisAmountToNumber(artemisSolAmounts.of(U64_MAX)), Number(U64_MAX) / 1e9);
});

test("amounts are written to bytes and read from them at any byte width", () => {
    const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    const big = artemisDecimalAmounts("unsigned", 64, 9, { endian: "be" });
    const vectors = [
        [artemisSolAmounts, 1000000000n, "00ca9a3b00000000"], [big, 1000000000n, "000000003b9aca00"], [artemisSolAmounts, 0n, "0000000000000000"], [artemisSolAmounts, U64_MAX, "ffffffffffffffff"],
        [artemisSolAmounts, 9007199254740991n, "ffffffffffff1f00"], [artemisSolAmounts, 9007199254740992n, "0000000000002000"], [artemisSolAmounts, 9007199254740993n, "0100000000002000"],
        [big, 9007199254740991n, "001fffffffffffff"], [big, 9007199254740993n, "0020000000000001"], [big, 0x0102030405060708n, "0102030405060708"], [artemisSolAmounts, 0x0102030405060708n, "0807060504030201"],
        [artemisSolAmounts, 0x00000001ffffffffn, "ffffffff01000000"], [artemisSolAmounts, 0x0000000100000000n, "0000000001000000"], [artemisSolAmounts, 0x80000000n, "0000008000000000"],
        [signed, -1n, "ffffffffffffffff"], [signed, I64_MIN, "0000000000000080"], [signed, I64_MAX, "ffffffffffffff7f"], [signed, 1n, "0100000000000000"], [signed, -9007199254740993n, "ffffffffffffdfff"],
        [artemisDecimalAmounts("signed", 64, 9, { endian: "be" }), -2n, "fffffffffffffffe"], [artemisDecimalAmounts("signed", 64, 9, { endian: "le" }), -2n, "feffffffffffffff"],
        [q16, -98304n, "0080feff"], [artemisBinaryAmounts("signed", 32, 16, { endian: "be" }), -98304n, "fffe8000"], [u8, 255n, "ff"], [artemisDecimalAmounts("signed", 8, 0), -128n, "80"],
        [artemisDecimalAmounts("unsigned", 24, 0), 0x010203n, "030201"], [artemisDecimalAmounts("unsigned", 24, 0, { endian: "be" }), 0x010203n, "010203"], [artemisDecimalAmounts("signed", 16, 0), -2n, "feff"],
        [artemisDecimalAmounts("unsigned", 128, 0), (1n << 128n) - 2n, "feffffffffffffffffffffffffffffff"], [artemisDecimalAmounts("signed", 128, 0), -(1n << 127n), "00000000000000000000000000000080"],
        [artemisDecimalAmounts("unsigned", 128, 0, { endian: "be" }), 0x0102n, "00000000000000000000000000000102"], [artemisDecimalAmounts("unsigned", 72, 0), 0x010203040506070809n, "090807060504030201"]
    ];
    for (const [type, raw, expected] of vectors) {
        const bytes = type.encode(type.of(raw));
        assert.equal(hex(bytes), expected, raw + " " + type.totalBits);
        assert.deepEqual(type.decode(bytes), type.of(raw), expected);
        assert.equal(bytes.length, type.size);
    }
    // At an offset, among other bytes, and in a view that does not start where its buffer does.
    const buffer = new Uint8Array(32).fill(0xee), window = buffer.subarray(5, 25);
    assert.equal(artemisSolAmounts.write(artemisSol("1"), window, 3), 11);
    assert.equal(hex(buffer), "ee".repeat(8) + "00ca9a3b00000000" + "ee".repeat(16));
    assert.deepEqual(artemisSolAmounts.decode(window, 3), artemisSol("1"));
    assert.deepEqual(artemisSolAmounts.decode(buffer, 8), artemisSol("1"));
    assert.equal(signed.write(signed.of(-2n), window, 12), 20);
    assert.deepEqual(signed.decode(buffer, 17), signed.of(-2n));
    assert.equal(usdc.write(usdc.of(1n), new Uint8Array(8)), 8);
    // Nothing beside the amount is touched, at any width.
    for (const endian of ["le", "be"]) {
        const three = artemisDecimalAmounts("signed", 24, 0, { endian }), room = new Uint8Array(7).fill(0xee);
        assert.equal(three.write(three.of(-2n), room, 2), 5);
        assert.equal(hex(room), endian === "le" ? "eeeefeffffeeee" : "eeeefffffeeeee");
        assert.deepEqual(three.decode(room, 2), three.of(-2n));
    }
    const wide = artemisDecimalAmounts("unsigned", 128, 0);
    assert.equal(wide.write(wide.of(5n), window, 4), 20);
    assert.deepEqual(wide.decode(window, 4), wide.of(5n));
    for (const [bytes, offset] of [[new Uint8Array(7), 0], [new Uint8Array(8), 1], [new Uint8Array(0), 0], [window, 13], [window, -1], [window, 1.5], [window, "0"]]) {
        refused(() => artemisSolAmounts.decode(bytes, offset), "truncated");
        refused(() => artemisSolAmounts.write(artemisSol("1"), bytes, offset), "truncated");
    }
    refused(() => artemisSolAmounts.write(artemisSol("1"), [0, 0, 0, 0, 0, 0, 0, 0], 0), "truncated");
    for (const bad of [null, undefined, "00", [0, 0, 0, 0, 0, 0, 0, 0], buffer.buffer]) assert.throws(() => artemisSolAmounts.decode(bad), TypeError);
    // What is written is of the kind, and in its range.
    refused(() => artemisSolAmounts.encode(usdc.of(1n)), "mismatch");
    refused(() => artemisSolAmounts.encode(signed.of(1n)), "mismatch");
    refused(() => artemisSolAmounts.encode({ ...artemisSol("1"), raw: -1n }), "out-of-range");
    refused(() => artemisSolAmounts.encode({ ...artemisSol("1"), raw: U64_MAX + 1n }), "out-of-range");
    refused(() => artemisSolAmounts.write({ ...artemisSol("1"), raw: -1n }, new Uint8Array(8)), "out-of-range");
    refused(() => artemisSolAmounts.assert({ ...artemisSol("1"), raw: -1n }), "out-of-range");
    refused(() => artemisSolAmounts.assert(usdc.of(1n)), "mismatch");
    refused(() => q16.assert(artemisBinaryAmounts("signed", 32, 8).of(1n)), "mismatch");
    assert.equal(artemisSolAmounts.assert(artemisSol("1")), undefined);
    assert.deepEqual([signed.is(signed.of(I64_MIN)), signed.is(signed.of(I64_MAX)), usdc.is(usdc.of(U64_MAX)), usdc.is(usdc.zero), signed.is({ ...signed.zero, raw: I64_MIN - 1n }), signed.is({ ...signed.zero, raw: I64_MAX + 1n })],
        [true, true, true, true, false, false]);
    assert.deepEqual([artemisSolAmounts.is(artemisSol("1")), artemisSolAmounts.is({ ...artemisSol("1") }), artemisSolAmounts.is(usdc.of(1n)), artemisSolAmounts.is(signed.of(1n)), artemisSolAmounts.is({ ...artemisSol("1"), raw: -1n }),
        artemisSolAmounts.is({ ...artemisSol("1"), raw: U64_MAX + 1n }), artemisSolAmounts.is({ ...artemisSol("1"), totalBits: 32 }), q16.is(q16.zero), q16.is(artemisBinaryAmounts("signed", 32, 8).zero)],
        [true, true, false, false, false, false, false, true, false]);
    const odd = artemisDecimalAmounts("unsigned", 7, 0);
    assert.throws(() => odd.encode(odd.of(1n)), TypeError);
    assert.throws(() => odd.decode(new Uint8Array(1)), TypeError);
    assert.throws(() => odd.write(odd.of(1n), new Uint8Array(1)), TypeError);

    // Generated values against bytes worked out one at a time.
    for (let round = 0; round < 3000; round++) {
        const size = [1, 2, 3, 4, 8, 8, 8, 9, 16][next(9)], signedness = next(2) ? "signed" : "unsigned", endian = next(2) ? "be" : "le";
        const type = artemisBinaryAmounts(signedness, size * 8, 0, { endian }), span = type.max - type.min + 1n;
        const wideRaw = BigInt("0x" + [...Array(1 + next(34))].map(() => next(16).toString(16)).join("")) % span + type.min, narrow = BigInt(next(2000)) - 1000n;
        const raw = next(3) === 0 && narrow >= type.min && narrow <= type.max ? narrow : wideRaw;
        let rest = raw < 0n ? raw + (1n << BigInt(size * 8)) : raw;
        const expected = new Uint8Array(size);
        for (let i = 0; i < size; i++) { expected[endian === "le" ? i : size - 1 - i] = Number(rest % 256n); rest /= 256n; }
        assert.deepEqual(type.encode(type.of(raw)), expected, raw + " " + size + " " + signedness + " " + endian);
        assert.equal(type.decode(expected).raw, raw, raw + " " + size + " " + signedness + " " + endian);
    }
});

test("SOL is nine decimals of lamports", () => {
    assert.equal(artemisSol("1.5").raw, 1500000000n);
    assert.deepEqual(artemisLamportsToSol(1500000000n), artemisSol("1.5"));
    assert.equal(artemisSolToLamports(artemisSol("0.000000001")), 1n);
    assert.equal(artemisSolToLamports(artemisLamportsToSol(U64_MAX)), U64_MAX);
    refused(() => artemisLamportsToSol(-1n), "out-of-range");
    refused(() => artemisLamportsToSol(U64_MAX + 1n), "out-of-range");
    assert.throws(() => artemisLamportsToSol(5), TypeError);
    refused(() => artemisSolToLamports(usdc.of(1n)), "mismatch");
    refused(() => artemisSolToLamports({ ...artemisSol("1"), raw: -1n }), "out-of-range");
    refused(() => artemisSolToLamports(1n), "not-an-amount");
    assert.equal(artemisAmountToString(sumArtemisAmounts(["0.1", "0.2"].map(text => artemisSol(text)))), "0.3");
    const fee = artemisLamportsToSol(5000n), balance = artemisSol("2");
    assert.equal(artemisAmountToString(subtractArtemisAmounts(balance, fee)), "1.999995");
    assert.ok(reason("overflow")((() => { try { subtractArtemisAmounts(fee, balance); } catch (error) { return error; } })()));
});

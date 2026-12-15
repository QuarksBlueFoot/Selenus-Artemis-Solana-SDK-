"use strict";

// Measure amounts: text to raw units and back, arithmetic and bytes. Each row
// works through the same 200 values on both sides, which must produce the
// same results before anything is timed.
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { artemisSol, artemisSolAmounts, artemisTokenAmounts, artemisBinaryAmounts, addArtemisAmounts, sumArtemisAmounts, multiplyArtemisAmount, divideArtemisAmount,
    shareOfArtemisAmount, compareArtemisAmounts, artemisAmountToString } = require("./amounts-core.js");

const kit = process.argv[2] === "--kit" ? createRequire(resolve(process.argv[3], "package.json"))("@solana/kit") : null;
const rounds = 9, COUNT = 200;
let sink = 0, seed = 7;
const next = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 12) % n; };
const digits = n => { let out = String(1 + next(9)); for (let i = 1; i < n; i++) out += next(10); return out; };

// What a person types or an API returns: SOL to nine decimals and a six-decimal token.
const solTexts = Array.from({ length: COUNT }, () => digits(1 + next(5)) + (next(4) === 0 ? "" : "." + digits(1 + next(9))));
const tokenTexts = Array.from({ length: COUNT }, () => digits(1 + next(7)) + "." + digits(6));
const priceTexts = Array.from({ length: COUNT }, () => digits(1 + next(4)) + "." + pick(["5", "25", "125", "0625", "75"]));
function pick(list) { return list[next(list.length)]; }
const token = artemisTokenAmounts(6), price = artemisBinaryAmounts("unsigned", 64, 32);
const sols = solTexts.map(text => artemisSol(text)), tokens = tokenTexts.map(text => token.parse(text));
const bytes = new Uint8Array(8 * COUNT);
tokens.forEach((amount, i) => token.write(amount, bytes, 8 * i));

const kitToken = kit && kit.decimalFixedPoint("unsigned", 64, 6), kitPrice = kit && kit.binaryFixedPoint("unsigned", 64, 32);
const kitTokenCodec = kit && kit.getDecimalFixedPointCodec("unsigned", 64, 6);

function each(list, run) {
    return () => {
        const out = new Array(list.length);
        for (let i = 0; i < list.length; i++) out[i] = run(list[i], i);
        return out;
    };
}
const rows = [
    ["SOL from text", each(solTexts, text => artemisSol(text)), kit && each(solTexts, text => kit.sol(text))],
    ["a six-decimal token amount from text", each(tokenTexts, text => token.parse(text)), kit && each(tokenTexts, text => kitToken(text))],
    ["a binary fixed point from text", each(priceTexts, text => price.parse(text)), kit && each(priceTexts, text => kitPrice(text))],
    ["SOL to text", each(sols, amount => artemisAmountToString(amount)), kit && each(sols, amount => kit.decimalFixedPointToString(amount))],
    ["add two amounts", each(tokens, (amount, i) => addArtemisAmounts(amount, tokens[(i + 1) % COUNT])), kit && each(tokens, (amount, i) => kit.addDecimalFixedPoint(amount, tokens[(i + 1) % COUNT]))],
    ["compare two amounts", each(tokens, (amount, i) => compareArtemisAmounts(amount, tokens[(i + 1) % COUNT])), kit && each(tokens, (amount, i) => kit.cmpDecimalFixedPoint(amount, tokens[(i + 1) % COUNT]))],
    ["99.5% of an amount, rounded down", each(tokens, amount => shareOfArtemisAmount(amount, 9950n, 10000n, "floor")),
        kit && each(tokens, amount => kit.divideDecimalFixedPoint(kit.multiplyDecimalFixedPoint(amount, 9950n), 10000n, "floor"))],
    ["the same in two steps", each(tokens, amount => divideArtemisAmount(multiplyArtemisAmount(amount, 9950n), 10000n, "floor")),
        kit && each(tokens, amount => kit.divideDecimalFixedPoint(kit.multiplyDecimalFixedPoint(amount, 9950n), 10000n, "floor"))],
    ["an amount in SOL at a price in SOL", each(sols, (amount, i) => multiplyArtemisAmount(amount, sols[(i + 1) % COUNT], "round")),
        kit && each(sols, (amount, i) => kit.multiplyDecimalFixedPoint(amount, sols[(i + 1) % COUNT], "round"))],
    ["the total of the 200", () => [sumArtemisAmounts(tokens)], kit && (() => [tokens.reduce((total, amount) => kit.addDecimalFixedPoint(total, amount))])],
    ["a u64 amount to bytes", each(tokens, amount => token.encode(amount)), kit && each(tokens, amount => kitTokenCodec.encode(amount))],
    ["a u64 amount from bytes", each(tokens, (_, i) => token.decode(bytes, 8 * i)), kit && each(tokens, (_, i) => kitTokenCodec.read(bytes, 8 * i)[0])]
];

const plain = value => JSON.parse(JSON.stringify(value, (_, item) => typeof item === "bigint" ? item + "n" : item instanceof Uint8Array ? Array.from(item) : item));
function time(run, iterations) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) sink += run().length;
    return (performance.now() - start) * 1000 / iterations;
}
function measure(name, sides) {
    if (sides.length > 1) assert.deepStrictEqual(plain(sides[0].run()), plain(sides[1].run()), name);
    for (const side of sides) {
        side.samples = [];
        time(side.run, 4);
        const probe = time(side.run, 8);
        side.iterations = Math.max(1, Math.min(10000, Math.round(30000 / Math.max(probe, 0.1))));
        time(side.run, side.iterations);
    }
    for (let i = 0; i < rounds; i++) {
        for (const side of i % 2 ? [...sides].reverse() : sides) side.samples.push(time(side.run, side.iterations));
    }
    return { name, measurements: sides.map(({ name, samples, iterations }) => ({
        name, iterations, median: [...samples].sort((a, b) => a - b)[rounds >> 1], samples
    })) };
}

const results = [];
for (const [name, ours, theirs] of rows) {
    const sides = [{ name: "artemis", run: ours }];
    if (theirs) sides.push({ name: "kit", run: theirs });
    results.push(measure(name, sides));
}
console.log(JSON.stringify({ node: process.version, device: globalThis.__device, rounds, unit: "microseconds per 200 values", results, sink }, null, 2));

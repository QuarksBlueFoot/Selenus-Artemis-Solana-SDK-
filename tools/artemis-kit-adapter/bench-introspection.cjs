"use strict";

// Measure reading a getTransaction response into walked instructions. Both
// sides start from the same response object and must produce the same
// instructions before anything is timed.
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { encodeArtemisAddress } = require("./address-core.js");
const { createArtemisTextCodec } = require("./text-core.js");
const { compileArtemisKitTransaction, encodeArtemisKitTransaction } = require("./kit-transaction-core.js");
const { readArtemisTransaction, nestArtemisInstructions } = require("./introspection-core.js");

const kit = process.argv[2] === "--kit" ? createRequire(resolve(process.argv[3], "package.json"))("@solana/kit") : null;
const base64 = createArtemisTextCodec("base64"), base58 = createArtemisTextCodec("base58");
// Distinct for every n below 256.
const key = n => encodeArtemisAddress(Uint8Array.from({ length: 32 }, (_, i) => i === 0 ? n : (i * 119 + 7) & 255));
const blockhash = key(250), payer = key(1), rounds = 9;
let sink = 0;

// The response a node gives for a message, in the base64 and json encodings, with invoked instructions recorded.
function responsesFor(version, instructions, invoked) {
    const message = { version, feePayer: { address: payer }, lifetimeConstraint: { blockhash, lastValidBlockHeight: 9n }, instructions };
    const wire = encodeArtemisKitTransaction(compileArtemisKitTransaction(message));
    const reading = readArtemisTransaction(wire), total = reading.accounts.length;
    const innerInstructions = invoked.map(index => ({ index, instructions: Array.from({ length: 4 }, (_, i) => ({
        programIdIndex: total - 1 - (i % 2), accounts: [1, 2, 3, 4].map(a => (a + i + index) % total),
        data: base58.decode(Uint8Array.from({ length: 9 }, (_, b) => (b * 31 + i * 7 + index) & 255)), stackHeight: 2 + (i % 2)
    })) }));
    const meta = { err: null, innerInstructions, loadedAddresses: { writable: [], readonly: [] } };
    const count = role => reading.accounts.filter(each => each.role === role).length;
    const json = version === 1 ? undefined : { meta, version, transaction: { signatures: [base58.decode(new Uint8Array(64).fill(1))], message: {
        accountKeys: reading.accounts.map(each => each.address), recentBlockhash: blockhash,
        header: { numRequiredSignatures: count(3) + count(2), numReadonlySignedAccounts: count(2), numReadonlyUnsignedAccounts: count(0) },
        instructions: reading.instructions.map(each => ({
            programIdIndex: reading.accounts.findIndex(account => account.address === each.programAddress),
            accounts: (each.accounts ?? []).map(meta => reading.accounts.indexOf(meta)),
            data: each.data ? base58.decode(each.data) : "", stackHeight: 1
        })),
        ...(version === 0 ? { addressTableLookups: [] } : null)
    } } };
    return { bytes: wire.length, base64: { meta, version, transaction: [base64.decode(wire), "base64"] }, json };
}
const program = n => key(200 + n), account = n => key(10 + n);
const transfer = { programAddress: program(0), accounts: [{ address: payer, role: 3 }, { address: account(0), role: 1 }], data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) };
// Six instructions over twenty-two accounts, three of them invoking four more each: the size of a routed swap.
const swap = Array.from({ length: 6 }, (_, i) => ({
    programAddress: program(i % 3),
    accounts: Array.from({ length: 8 }, (_, j) => ({ address: account((i * 3 + j) % 18), role: j % 2 })),
    data: Uint8Array.from({ length: 24 }, (_, b) => (b * 13 + i) & 255)
}));

const artemisRead = response => readArtemisTransaction(response).instructions;
const kitRead = kit && (response => {
    const decoded = kit.decodeTransactionFromRpcResponse(response);
    return kit.walkInstructions({ compiledMessage: decoded.compiledMessage, loadedAddresses: decoded.loadedAddresses, meta: response.meta });
});
const plain = value => JSON.parse(JSON.stringify(value, (_, each) => each instanceof Uint8Array ? Array.from(each) : each));

function time(run, iterations) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) sink += run().length;
    return (performance.now() - start) * 1000 / iterations;
}
function measure(name, sides) {
    if (sides.length > 1) assert.deepStrictEqual(plain(sides[0].run()), plain(sides[1].run()));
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
function both(name, response) {
    const sides = [{ name: "artemis", run: () => artemisRead(response) }];
    if (kit) sides.push({ name: "kit", run: () => kitRead(response) });
    return measure(name, sides);
}

const results = [];
const legacy = responsesFor("legacy", [transfer], []);
const zero = responsesFor(0, swap, [0, 2, 5]);
const one = responsesFor(1, swap, [0, 2, 5]);
results.push(both("legacy transfer from base64 (" + legacy.bytes + " bytes)", legacy.base64));
results.push(both("legacy transfer from json", legacy.json));
results.push(both("V0 swap with 12 invoked instructions from base64 (" + zero.bytes + " bytes)", zero.base64));
results.push(both("V0 swap with 12 invoked instructions from json", zero.json));
results.push(both("V1 swap with 12 invoked instructions from base64 (" + one.bytes + " bytes)", one.base64));
// Artemis only: the call tree of the swap's eighteen instructions.
const walked = artemisRead(zero.base64);
assert.equal(nestArtemisInstructions(walked).length, 6);
results.push(measure("call tree of the V0 swap", [{ name: "artemis", run: () => nestArtemisInstructions(walked) }]));

console.log(JSON.stringify({ node: process.version, device: globalThis.__device, rounds, unit: "microseconds per call", results, sink }, null, 2));

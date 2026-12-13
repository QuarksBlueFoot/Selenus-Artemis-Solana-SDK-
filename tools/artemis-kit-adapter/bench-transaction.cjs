'use strict';
// Transaction object mapping against Kit: compile, size, encode, decode,
// decompile and lookup compression on a legacy transfer, a version 0 swap
// and a version 1 batch. Prints samples; it is not a CI gate.
//
// Where the runtime exposes V8's cumulative allocation counter (Node 24 and
// later) the V8 heap bytes one call allocates are reported too. Array buffer
// backing stores above 64 bytes live outside that heap and are not counted.
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { getHeapStatistics } = require('node:v8');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { cpus, platform, arch } = require('node:os');
const artemis = require('./kit-transaction-core.js');
const { encodeArtemisAddress } = require('./address-core.js');

let kit = null;
for (let i = 2; i < process.argv.length; i += 2) {
    const path = process.argv[i + 1];
    if (process.argv[i] !== '--kit' || !path) throw new Error('Expected --kit <installed fixture directory>');
    kit = createRequire(resolve(path, 'package.json'))('@solana/kit');
}

let state = 0x7a11c0de;
const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
const address = () => encodeArtemisAddress(Uint8Array.from({ length: 32 }, next));
const bytes = n => Uint8Array.from({ length: n }, next);
const SYSTEM = '1'.repeat(32);
const lifetime = () => ({ blockhash: address(), lastValidBlockHeight: 250000000n });

function transfer() {
    const payer = address();
    return { version: 'legacy', feePayer: { address: payer }, lifetimeConstraint: lifetime(), instructions: [
        { programAddress: SYSTEM, accounts: [{ address: payer, role: 3 }, { address: address(), role: 1 }], data: bytes(12) }] };
}
// Six instructions over 26 accounts, as a routed swap with a budget and two token programs would use.
function swap() {
    const payer = address(), programs = [address(), address(), address(), address()];
    const accounts = Array.from({ length: 21 }, address);
    const instructions = [
        { programAddress: programs[0], data: bytes(5) },
        { programAddress: programs[0], data: bytes(9) },
        { programAddress: programs[1], data: bytes(1), accounts: [0, 1, 2, 3].map(i => ({ address: accounts[i], role: i % 2 })).concat({ address: payer, role: 3 }) },
        { programAddress: programs[2], data: bytes(40), accounts: accounts.slice(2, 18).map((a, i) => ({ address: a, role: i % 3 === 0 ? 0 : 1 })) },
        { programAddress: programs[3], data: bytes(24), accounts: accounts.slice(10, 21).map((a, i) => ({ address: a, role: i % 2 })) },
        { programAddress: programs[1], data: bytes(1), accounts: [{ address: accounts[0], role: 1 }, { address: payer, role: 3 }] }
    ];
    const message = { version: 0, feePayer: { address: payer }, lifetimeConstraint: lifetime(), instructions };
    // Three resolved tables: two that overlap and one that holds a single account of the message.
    const filler = n => Array.from({ length: n }, address);
    const tables = {
        [address()]: [...filler(40), ...accounts.slice(4, 14), ...filler(30)],
        [address()]: [accounts[20], ...filler(60)],
        [address()]: [...filler(12), ...accounts.slice(8, 20), ...filler(80)]
    };
    return { message, tables };
}
function batch() {
    const payer = address(), programs = [address(), address(), address()];
    const accounts = Array.from({ length: 36 }, address);
    const instructions = Array.from({ length: 12 }, (_, i) => ({
        programAddress: programs[i % 3], data: bytes(48 + 8 * i),
        accounts: Array.from({ length: 9 }, (_, j) => ({ address: accounts[(i * 3 + j) % 36], role: j === 0 && i % 4 === 0 ? 2 : j % 2 }))
    }));
    return { version: 1, feePayer: { address: payer }, lifetimeConstraint: lifetime(), instructions,
        config: { priorityFeeLamports: 5000n, computeUnitLimit: 600000, loadedAccountsDataSizeLimit: 262144 } };
}

const swapFixture = swap();
const packed = artemis.compressArtemisKitTransactionMessage(swapFixture.message, swapFixture.tables);
const fixtures = [
    { name: 'legacy-transfer', message: transfer() },
    { name: 'v0-swap', message: packed, tables: swapFixture.tables },
    { name: 'v1-batch', message: batch() }
];

const kitEncoder = kit && kit.getTransactionEncoder();
const kitDecoder = kit && kit.getTransactionDecoder();
const kitMessageDecoder = kit && kit.getCompiledTransactionMessageDecoder();
function operations(fixture) {
    const { message, tables } = fixture;
    const transaction = artemis.compileArtemisKitTransaction(message);
    const signatures = {};
    for (const key of Object.keys(transaction.signatures)) signatures[key] = bytes(64).fill(7, 0, 1);
    const signed = { messageBytes: transaction.messageBytes, signatures };
    const wire = artemis.encodeArtemisKitTransaction(signed);
    const config = { addressesByLookupTableAddress: tables || {}, lastValidBlockHeight: 250000000n };
    const list = [
        ['compile', () => artemis.compileArtemisKitTransaction(message), kit && (() => kit.compileTransaction(message))],
        ['measure', () => artemis.measureArtemisKitTransaction(message).transactionBytes, kit && (() => kit.getTransactionMessageSize(message))],
        ['encode', () => artemis.encodeArtemisKitTransaction(signed), kit && (() => kitEncoder.encode(signed))],
        ['decode', () => artemis.decodeArtemisKitTransaction(wire), kit && (() => kitDecoder.decode(wire))],
        ['decompile', () => artemis.decompileArtemisKitTransactionMessage(transaction.messageBytes, config),
            kit && (() => kit.decompileTransactionMessage(kitMessageDecoder.decode(transaction.messageBytes), config))]
    ];
    if (kit) {
        // Equal results first: a faster wrong answer is not a result.
        assert.deepStrictEqual(artemis.compileArtemisKitTransaction(message), kit.compileTransaction(message));
        assert.equal(artemis.measureArtemisKitTransaction(message).transactionBytes, kit.getTransactionMessageSize(message));
        assert.deepStrictEqual(artemis.encodeArtemisKitTransaction(signed), new Uint8Array(kitEncoder.encode(signed)));
        assert.deepStrictEqual(artemis.decodeArtemisKitTransaction(wire).signatures, kitDecoder.decode(wire).signatures);
        assert.deepStrictEqual(artemis.decompileArtemisKitTransactionMessage(transaction.messageBytes, config),
            kit.decompileTransactionMessage(kitMessageDecoder.decode(transaction.messageBytes), config));
    }
    return { list, wireBytes: wire.length };
}

const rounds = 15;
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
// With --expose-gc every sample starts from a collected heap, so a collection
// owed to an earlier sample is not charged to this one.
const collect = typeof gc === 'function' ? gc : null;
function time(fn, iterations) {
    if (collect) collect();
    const start = performance.now();
    for (let i = 0; i < iterations; i++) fn();
    return (performance.now() - start) * 1000 / iterations;
}
const counted = 'total_allocated_bytes' in getHeapStatistics();
function allocated(fn, iterations) {
    if (!counted) return undefined;
    const calls = Math.max(500, Math.min(iterations, 20000));
    const before = getHeapStatistics().total_allocated_bytes;
    for (let i = 0; i < calls; i++) fn();
    return Math.round((getHeapStatistics().total_allocated_bytes - before) / calls);
}

const results = [];
function run(fixture, operation, tasks, extra) {
    tasks = tasks.filter(task => task.fn);
    // Results that hold a wire buffer allocate outside the V8 heap. Keep one
    // sample under 4 MB of that, or collections of it dominate both sides.
    const ceiling = Math.ceil(4e6 / (extra.wireBytes || extra.staticBytes));
    for (const task of tasks) {
        // Size each sample to about 25 ms, whatever one call costs.
        time(task.fn, 50);
        task.iterations = Math.max(20, Math.min(ceiling, Math.round(25000 / time(task.fn, 50))));
        task.samples = [];
        time(task.fn, task.iterations);
    }
    for (let round = 0; round < rounds; round++) {
        for (const task of round % 2 === 0 ? tasks : [...tasks].reverse()) task.samples.push(time(task.fn, task.iterations));
    }
    results.push({ fixture, operation, ...extra, measurements: tasks.map(task => ({
        name: task.name, medianUs: median(task.samples), allocatedBytes: allocated(task.fn, task.iterations),
        iterations: task.iterations, samplesUs: task.samples })) });
}
for (const fixture of fixtures) {
    const { list, wireBytes } = operations(fixture);
    for (const [operation, ours, theirs] of list) {
        run(fixture.name, operation, [{ name: 'artemis', fn: ours }, { name: 'kit', fn: theirs }], { wireBytes });
    }
}
{
    // Compression starts from the same static message and the same resolved tables.
    const { message, tables } = swapFixture;
    const size = m => artemis.measureArtemisKitTransaction(m).transactionBytes;
    const extra = { staticBytes: size(message), artemisBytes: size(artemis.compressArtemisKitTransactionMessage(message, tables)) };
    if (kit) extra.kitBytes = size(kit.compressTransactionMessageUsingAddressLookupTables(message, tables));
    run('v0-swap', 'compress', [
        { name: 'artemis', fn: () => artemis.compressArtemisKitTransactionMessage(message, tables) },
        { name: 'kit', fn: kit && (() => kit.compressTransactionMessageUsingAddressLookupTables(message, tables)) }
    ], extra);
}
console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, platform: platform(), arch: arch(),
    cpu: cpus()[0]?.model, rounds, allocation: counted ? 'V8 heap bytes per call' : 'not measured', collectedBetweenSamples: collect !== null, results }, null, 2));

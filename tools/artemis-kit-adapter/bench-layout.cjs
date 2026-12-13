'use strict';
// Compiled layouts against the equivalent Kit codec compositions: a token
// account with Base58 addresses, the same record with raw 32-byte keys, and a
// variable-length metadata record. Prints samples; it is not a CI gate.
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
const { compileArtemisLayout } = require('./binary-core.js');
const { encodeArtemisAddress } = require('./address-core.js');

let kit = null;
for (let i = 2; i < process.argv.length; i += 2) {
    const path = process.argv[i + 1];
    if (process.argv[i] !== '--kit' || !path) throw new Error('Expected --kit <installed fixture directory>');
    kit = createRequire(resolve(path, 'package.json'))('@solana/kit');
}

let state = 0x1a7e57;
const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
const bytes = n => Uint8Array.from({ length: n }, next);
const address = () => encodeArtemisAddress(bytes(32));

// The token program's 165-byte account. Authorities sit in fixed slots behind a four-byte tag.
function tokenAccount(name, key, kitKey, makeKey) {
    const slot = item => ({ kind: 'option', item, tag: 'u32', fixed: true });
    const states = ['uninitialized', 'initialized', 'frozen'];
    const layout = compileArtemisLayout({ kind: 'struct', fields: [
        ['mint', key], ['owner', key], ['amount', 'u64'], ['delegate', slot(key)], ['state', { kind: 'enum', variants: states }],
        ['isNative', slot('u64')], ['delegatedAmount', 'u64'], ['closeAuthority', slot(key)]] });
    let codec = null;
    if (kit) {
        const kitSlot = item => kit.getNullableCodec(item, { prefix: kit.getU32Codec(), noneValue: 'zeroes' });
        codec = kit.getStructCodec([['mint', kitKey()], ['owner', kitKey()], ['amount', kit.getU64Codec()], ['delegate', kitSlot(kitKey())],
            ['state', kit.getLiteralUnionCodec(states)], ['isNative', kitSlot(kit.getU64Codec())], ['delegatedAmount', kit.getU64Codec()],
            ['closeAuthority', kitSlot(kitKey())]]);
    }
    const value = { mint: makeKey(), owner: makeKey(), amount: 18446744073709551615n, delegate: makeKey(), state: 'initialized',
        isNative: null, delegatedAmount: 1000000n, closeAuthority: null };
    return { name, layout, codec, value };
}
// A discriminator, two addresses, three length-prefixed strings and an optional list of creators.
function metadata() {
    const discriminator = bytes(8);
    const layout = compileArtemisLayout({ kind: 'struct', fields: [
        ['discriminator', { kind: 'constant', bytes: discriminator }], ['updateAuthority', 'address'], ['mint', 'address'],
        ['name', { kind: 'utf8', maxLength: 32 }], ['symbol', { kind: 'utf8', maxLength: 10 }], ['uri', { kind: 'utf8', maxLength: 200 }],
        ['sellerFeeBasisPoints', 'u16'],
        ['creators', { kind: 'option', item: { kind: 'array', maxLength: 5,
            item: { kind: 'struct', fields: [['address', 'address'], ['verified', 'bool'], ['share', 'u8']] } } }],
        ['primarySaleHappened', 'bool'], ['isMutable', 'bool']] });
    let codec = null;
    if (kit) {
        const string = () => kit.addCodecSizePrefix(kit.getUtf8Codec(), kit.getU32Codec());
        codec = kit.getStructCodec([['discriminator', kit.getConstantCodec(discriminator)], ['updateAuthority', kit.getAddressCodec()],
            ['mint', kit.getAddressCodec()], ['name', string()], ['symbol', string()], ['uri', string()],
            ['sellerFeeBasisPoints', kit.getU16Codec()],
            ['creators', kit.getNullableCodec(kit.getArrayCodec(kit.getStructCodec([['address', kit.getAddressCodec()],
                ['verified', kit.getBooleanCodec()], ['share', kit.getU8Codec()]]), { size: kit.getU32Codec() }))],
            ['primarySaleHappened', kit.getBooleanCodec()], ['isMutable', kit.getBooleanCodec()]]);
    }
    const value = { updateAuthority: address(), mint: address(), name: 'Artemis Launch Edition #1042', symbol: 'ARTM',
        uri: 'https://arweave.net/' + encodeArtemisAddress(bytes(32)) + '/metadata.json', sellerFeeBasisPoints: 500,
        creators: [{ address: address(), verified: true, share: 70 }, { address: address(), verified: false, share: 30 }],
        primarySaleHappened: true, isMutable: false };
    return { name: 'metadata', layout, codec, value };
}
const fixtures = [
    tokenAccount('token-account', 'address', () => kit.getAddressCodec(), address),
    tokenAccount('token-account-raw-keys', { kind: 'bytes', length: 32 }, () => kit.fixCodecSize(kit.getBytesCodec(), 32), () => bytes(32)),
    metadata()
];

// Kit returns a key holding undefined for a constant member.
const clean = record => Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
function operations({ name, layout, codec, value }) {
    const wire = layout.encode(value), target = new Uint8Array(wire.length);
    const list = [
        ['decode', [['artemis', () => layout.decode(wire)], ['kit', codec && (() => codec.decode(wire))]]],
        ['encode', [['artemis', () => layout.encode(value)], ['kit', codec && (() => codec.encode(value))]]],
        // Into a buffer the caller already owns.
        ['write', [['artemis', () => layout.write(value, target, 0)], ['kit', codec && (() => codec.write(value, target, 0))]]]
    ];
    if (name === 'token-account-raw-keys') {
        list[0][1].push(['artemis-borrowed', () => layout.decode(wire, { borrowBytes: true })]);
    }
    if (name === 'token-account') {
        // One field out of the record. Kit has no projection, so its rows are
        // a full decode and a decoder a caller positions by hand.
        const amount = kit && kit.getU64Decoder();
        list.push(['read-amount', [['artemis', () => layout.readField(wire, 'amount')],
            ['kit', codec && (() => codec.decode(wire).amount)], ['kit-manual-offset', amount && (() => amount.read(wire, 64)[0])]]]);
    }
    if (codec) {
        // Equal results first: a faster wrong answer is not a result.
        assert.deepStrictEqual(wire, new Uint8Array(codec.encode(value)));
        assert.deepStrictEqual(layout.decode(wire), value);
        assert.deepStrictEqual(clean(codec.decode(wire)), value);
        assert.equal(codec.write(value, target, 0), layout.write(value, target, 0));
        assert.deepStrictEqual(target, wire);
        assert.equal(layout.fixedSize, codec.fixedSize);
        if (name === 'token-account') assert.equal(layout.readField(wire, 'amount'), kit.getU64Decoder().read(wire, 64)[0]);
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
for (const fixture of fixtures) {
    const { list, wireBytes } = operations(fixture);
    for (const [operation, entries] of list) {
        const tasks = entries.filter(([, fn]) => fn).map(([name, fn]) => ({ name, fn }));
        for (const task of tasks) {
            // Size each sample to about 25 ms, whatever one call costs.
            time(task.fn, 2000);
            task.iterations = Math.max(200, Math.min(200000, Math.round(25000 / time(task.fn, 2000))));
            task.samples = [];
            time(task.fn, task.iterations);
        }
        for (let round = 0; round < rounds; round++) {
            for (const task of round % 2 === 0 ? tasks : [...tasks].reverse()) task.samples.push(time(task.fn, task.iterations));
        }
        results.push({ fixture: fixture.name, operation, wireBytes, measurements: tasks.map(task => ({
            name: task.name, medianUs: median(task.samples), allocatedBytes: allocated(task.fn, task.iterations),
            iterations: task.iterations, samplesUs: task.samples })) });
    }
}
console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, platform: platform(), arch: arch(),
    cpu: cpus()[0]?.model, rounds, allocation: counted ? 'V8 heap bytes per call' : 'not measured', collectedBetweenSamples: collect !== null, results }, null, 2));

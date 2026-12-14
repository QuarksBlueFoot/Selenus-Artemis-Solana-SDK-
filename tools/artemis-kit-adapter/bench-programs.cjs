'use strict';
// Program clients compiled from definitions against the clients generated for
// Kit 8.6.0 from the same Codama IDLs: building, reading and identifying
// instructions, deriving an associated token address, decoding accounts, and
// the source each side ships. Prints samples; it is not a CI gate.
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { createRequire } = require('node:module');
const { resolve, dirname, join } = require('node:path');
const { readFileSync } = require('node:fs');
const { cpus, platform, arch } = require('node:os');
const { defineArtemisProgram } = require('./programs-core.js');
const { artemisProgramDefinitionFromCodama } = require('./codama-core.js');
const { artemisSystemProgram, artemisTokenProgram, artemisAssociatedTokenProgram, artemisToken2022Program, artemisSolanaProgramDefinition } = require('./solana-programs-core.js');
const { encodeArtemisAddress } = require('./address-core.js');

let load = null, idl = null;
for (let i = 2; i < process.argv.length; i += 2) {
    const path = process.argv[i + 1];
    if (process.argv[i] === '--kit' && path) load = createRequire(resolve(path, 'package.json'));
    else if (process.argv[i] === '--idl' && path) idl = path;
    else throw new Error('Expected --kit <installed fixture directory> and optionally --idl <directory of pinned IDLs>');
}

let state = 0x5eed03;
const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
const key = () => encodeArtemisAddress(Uint8Array.from({ length: 32 }, next));
const rounds = 15;
const median = samples => [...samples].sort((a, b) => a - b)[samples.length >> 1];
let sink = 0;
function time(fn, iterations) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) sink += fn().data?.length ?? 1;
    return (performance.now() - start) * 1000 / iterations;
}
async function timeAsync(fn, iterations) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) sink += (await fn()).data.length;
    return (performance.now() - start) * 1000 / iterations;
}

async function main() {
    const system = artemisSystemProgram(), token = artemisTokenProgram(), associated = artemisAssociatedTokenProgram();
    const tasks = [], sizes = [];
    const task = (operation, workload, artemis, asynchronous) => { const entry = { operation, workload, asynchronous: asynchronous === true, sides: [['artemis', artemis]] }; tasks.push(entry); return entry; };
    const signerOf = address => ({ address, signTransactions: async () => [] });
    const [a, b, c, d, e] = [key(), key(), key(), key(), key()];
    let payer = signerOf(a), cosigners = [signerOf(d), signerOf(e)];
    let kit = null, systemClient = null, tokenClient = null, token2022Client = null;
    if (load) {
        kit = load('@solana/kit');
        systemClient = load('@solana-program/system');
        tokenClient = load('@solana-program/token');
        // Kit's own signer objects on both sides, so the instructions compare equal.
        payer = kit.createNoopSigner(kit.address(a));
        cosigners = [kit.createNoopSigner(kit.address(d)), kit.createNoopSigner(kit.address(e))];
    }

    const transferInput = { source: payer, destination: b, amount: 1_000_000n };
    const transfer = task('build System transferSol', 'two accounts, twelve bytes of data', () => system.instructions.transferSol(transferInput));
    const checkedInput = { source: b, mint: c, destination: d, authority: a, amount: 250n, decimals: 6, multiSigners: cosigners };
    const checked = task('build Token transferChecked', 'four accounts and two multisig signers', () => token.instructions.transferChecked(checkedInput));
    const createInput = { payer, owner: b, mint: c };
    const create = task('build createAssociatedTokenIdempotent', 'derives the token account address, then six accounts', () => associated.instructions.createAssociatedTokenIdempotent(createInput), true);
    const built = token.instructions.transferChecked(checkedInput);
    const parse = task('read Token transferChecked back', 'accounts by name and decoded arguments', () => token.instructions.transferChecked.parse(built));

    // One instruction of every kind the Token program has, so identification is measured across the whole list and not at its head.
    const account = () => key();
    const everyToken = Object.keys(token.instructions).filter(name => name !== 'batch').map(name => {
        const spec = artemisSolanaProgramDefinition('token').instructions[name], layout = token.instructions[name].dataLayout, record = {};
        for (const argument of spec.args) record[argument.name] = 'value' in argument ? argument.value : sample(argument.type);
        return { name, data: layout.encode(normal(record, spec.args)), accounts: spec.accounts.map(() => ({ address: account(), role: 0 })), programAddress: token.address };
    });
    const identify = task('identify ' + everyToken.length + ' Token instructions', 'one of each kind', () => { let n = 0; for (const instruction of everyToken) n += token.identifyInstruction(instruction).length; return { data: { length: n } }; });
    const parseAny = task('identify and read ' + everyToken.length + ' Token instructions', 'one of each kind, name not known in advance', () => { let n = 0; for (const instruction of everyToken) n += token.parseInstruction(instruction).name.length; return { data: { length: n } }; });

    const tokenData = token.accounts.token.encode({ mint: c, owner: b, amount: 42n, delegate: null, state: 'initialized', isNative: null, delegatedAmount: 0n, closeAuthority: null });
    const decode = task('decode a token account', '165 bytes', () => { const record = token.accounts.token.decode(tokenData); return { data: { length: record.owner.length } }; });
    const tokenDefinition = artemisSolanaProgramDefinition('token');
    task('compile the Token client from its definition', '28 instructions, 3 account types, 20 errors; paid once per program', () => { const client = defineArtemisProgram(tokenDefinition); return { data: { length: client.name.length } }; });

    const mint = artemisToken2022Program().accounts.mint;
    const metadata = { __kind: 'TokenMetadata', mint: c, updateAuthority: a, name: 'Example', symbol: 'EX',
        uri: 'https://example.com/metadata.json', additionalMetadata: new Map([['version', '2'], ['category', 'demo']]) };
    const mintInput = { mintAuthority: a, freezeAuthority: null, supply: 5000000n, decimals: 6, isInitialized: true,
        extensions: [{ __kind: 'MetadataPointer', authority: a, metadataAddress: c }, metadata] };
    const mintData = mint.encode(mintInput);
    const workload = mintData.length + ' bytes, metadata pointer and two metadata entries';
    const readMint = task('decode a Token-2022 mint', workload, () => ({ data: mint.decode(mintData).extensions[1].name }));
    const pointer = task('read the Token-2022 metadata pointer', workload + ', readExtension vs full decode and find',
        () => ({ data: mint.readExtension(mintData, 'MetadataPointer').metadataAddress }));
    const space = task('size a Token-2022 mint for rent', workload, () => ({ data: { length: mint.sizeForExtensions(mintInput.extensions) } }));
    const writeMint = task('encode a Token-2022 mint', workload, () => ({ data: mint.encode(mintInput) }));
    if (load) {
        token2022Client = load('@solana-program/token-2022');
        const codec = token2022Client.getMintCodec();
        assert.deepStrictEqual(Uint8Array.from(codec.encode(mintInput)), mintData);
        assert.deepStrictEqual([...codec.decode(mintData).extensions.value[1].additionalMetadata], [...metadata.additionalMetadata]);
        readMint.sides.push(['kit-generated', () => ({ data: codec.decode(mintData).extensions.value[1].name })]);
        const findPointer = () => ({ data: codec.decode(mintData).extensions.value.find(entry => entry.__kind === 'MetadataPointer').metadataAddress.value });
        assert.deepStrictEqual(findPointer(), pointer.sides[0][1]());
        pointer.sides.push(['kit-generated', findPointer]);
        assert.equal(space.sides[0][1]().data.length, token2022Client.getMintSize(mintInput.extensions));
        space.sides.push(['kit-generated', () => ({ data: { length: token2022Client.getMintSize(mintInput.extensions) } })]);
        writeMint.sides.push(['kit-generated', () => ({ data: codec.encode(mintInput) })]);
    }

    let every2022 = null;
    if (idl) {
        const definition = artemisProgramDefinitionFromCodama(JSON.parse(readFileSync(join(idl, 'token-2022.json'), 'utf8')));
        const token2022 = defineArtemisProgram(definition);
        every2022 = Object.keys(token2022.instructions).filter(name => name !== 'batch').map(name => {
            const spec = definition.instructions[name], record = {};
            for (const argument of spec.args) record[argument.name] = 'value' in argument ? argument.value : sample(argument.type);
            return { name, data: token2022.instructions[name].dataLayout.encode(normal(record, spec.args)), programAddress: token2022.address };
        });
        const row = task('identify ' + every2022.length + ' Token-2022 instructions', 'one of each kind, client read from the IDL', () => { let n = 0; for (const instruction of every2022) n += token2022.identifyInstruction(instruction).length; return { data: { length: n } }; });
        if (load) {
            const pascal = name => name[0].toUpperCase() + name.slice(1);
            for (const instruction of every2022) assert.equal(token2022Client.Token2022Instruction[token2022Client.identifyToken2022Instruction(instruction)], pascal(instruction.name));
            row.sides.push(['kit-generated', () => { let n = 0; for (const instruction of every2022) n += token2022Client.identifyToken2022Instruction(instruction) + 1; return { data: { length: n } }; }]);
        }
    }

    if (load) {
        const pascal = name => name[0].toUpperCase() + name.slice(1);
        const kitTransfer = () => systemClient.getTransferSolInstruction(transferInput);
        const kitChecked = () => tokenClient.getTransferCheckedInstruction(checkedInput);
        const kitCreate = () => tokenClient.getCreateAssociatedTokenIdempotentInstructionAsync(createInput);
        assert.deepStrictEqual(transfer.sides[0][1](), kitTransfer());
        assert.deepStrictEqual(checked.sides[0][1](), kitChecked());
        assert.deepStrictEqual(create.sides[0][1](), await kitCreate());
        transfer.sides.push(['kit-generated', kitTransfer]);
        checked.sides.push(['kit-generated', kitChecked]);
        create.sides.push(['kit-generated', kitCreate]);
        assert.deepStrictEqual({ ...token.instructions.transferChecked.parse(built).accounts }, tokenClient.parseTransferCheckedInstruction(built).accounts);
        parse.sides.push(['kit-generated', () => tokenClient.parseTransferCheckedInstruction(built)]);
        for (const instruction of everyToken) assert.equal(tokenClient.TokenInstruction[tokenClient.identifyTokenInstruction(instruction)], pascal(instruction.name));
        identify.sides.push(['kit-generated', () => { let n = 0; for (const instruction of everyToken) n += tokenClient.identifyTokenInstruction(instruction) + 1; return { data: { length: n } }; }]);
        // The generated package has no single parser: a caller identifies, then picks the parse function by name.
        const parsers = new Map(everyToken.map(({ name }) => [tokenClient.TokenInstruction[pascal(name)], tokenClient['parse' + pascal(name) + 'Instruction']]));
        parseAny.sides.push(['kit-generated', () => { let n = 0; for (const instruction of everyToken) n += parsers.get(tokenClient.identifyTokenInstruction(instruction))(instruction).data.discriminator + 1; return { data: { length: n } }; }]);
        const kitToken = tokenClient.getTokenDecoder();
        assert.equal(kitToken.decode(tokenData).owner, token.accounts.token.decode(tokenData).owner);
        decode.sides.push(['kit-generated', () => { const record = kitToken.decode(tokenData); return { data: { length: record.owner.length } }; }]);

        // What each side ships for the same eight programs: definitions plus the engine that compiles them, against generated modules.
        const here = name => readFileSync(join(__dirname, name), 'utf8').replace(/\r\n/g, '\n').length;
        const generated = name => readFileSync(join(dirname(load.resolve(name)), 'index.mjs'), 'utf8').length;
        const packages = ['@solana-program/system', '@solana-program/token', '@solana-program/compute-budget', '@solana-program/memo', '@solana-program/address-lookup-table', '@solana-program/stake', '@solana-program/token-2022'];
        sizes.push({ what: 'eight programs as data', characters: here('solana-programs-core.js') },
            { what: 'the engine that compiles any definition', characters: here('programs-core.js') },
            { what: 'the IDL reader, needed only to load an IDL at run time', characters: here('codama-core.js') },
            ...packages.map(name => ({ what: name + ' generated module', characters: generated(name) })),
            { what: 'seven generated modules together', characters: packages.reduce((sum, name) => sum + generated(name), 0) });
    }

    const results = [];
    for (const { operation, workload, asynchronous, sides } of tasks) {
        const run = asynchronous ? timeAsync : async (fn, iterations) => time(fn, iterations);
        const timed = [];
        for (const [name, fn] of sides) {
            // Calibrate after warm-up. A single slow first call can leave a fast decoder with only a few samples per round.
            let n = 8, probe;
            do {
                probe = await run(fn, n);
                if (probe * n >= 10000 || n >= 65536) break;
                n *= 4;
            } while (true);
            const warmed = await run(fn, n);
            timed.push({ name, fn, iterations: Math.max(5, Math.min(200000, Math.round(60000 / Math.max(warmed, 0.05)))), samples: [] });
        }
        for (const entry of timed) await run(entry.fn, entry.iterations);
        for (let round = 0; round < rounds; round++) {
            for (const entry of round % 2 === 0 ? timed : [...timed].reverse()) entry.samples.push(await run(entry.fn, entry.iterations));
        }
        results.push({ operation, workload,
            measurements: timed.map(entry => ({ name: entry.name, median: +median(entry.samples).toFixed(3), iterations: entry.iterations, samples: entry.samples.map(sample => +sample.toFixed(3)) })) });
    }
    console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, platform: platform(), arch: arch(), cpu: cpus()[0]?.model, rounds, unit: 'microseconds per call', results, sizes, sink: sink > 0 }, null, 2));
}

// A fixed value for each argument type, enough to write data that carries the instruction's discriminator.
function sample(schema) {
    if (typeof schema === 'string') return schema === 'bool' ? true : schema === 'address' ? encodeArtemisAddress(new Uint8Array(32).fill(7)) : /^[ui](64|128|256)$/.test(schema) ? 5n : schema === 'f32' || schema === 'f64' ? 0.5 : 5;
    switch (schema.kind) {
        case 'utf8': return 'abc'.slice(0, schema.length ?? 3).padEnd(schema.length ?? 0, 'a');
        case 'bytes': return new Uint8Array(schema.length ?? 4);
        case 'option': return schema.remainder ? null : sample(schema.item);
        case 'enum': return schema.variants[0];
        case 'array': return Array.from({ length: schema.length ?? 1 }, () => sample(schema.item));
        case 'tuple': return schema.items.map(sample);
        case 'struct': return Object.fromEntries(schema.fields.filter(([, type]) => type.kind !== 'constant' && type.kind !== 'padding').map(([name, type]) => [name, sample(type)]));
        case 'union': return { tag: schema.variants[0][0], value: sample(schema.variants[0][1]) };
        case 'map': return new Map();
        case 'set': return new Set();
        case 'sentinelArray': return [];
        default: throw new Error('no sample for ' + schema.kind);
    }
}
// Fixed arguments arrive as the definition wrote them; a wide integer written as a number becomes the bigint a layout takes.
function normal(record, args) {
    for (const argument of args) if (typeof record[argument.name] === 'number' && /^[ui](64|128|256)$/.test(String(argument.type))) record[argument.name] = BigInt(record[argument.name]);
    return record;
}

main().catch(error => { console.error(error); process.exit(1); });

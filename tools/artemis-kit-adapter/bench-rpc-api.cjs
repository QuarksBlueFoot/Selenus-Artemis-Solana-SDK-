'use strict';
// The RPC API layer against Kit 8.6.0: from a method call to the values the
// caller receives, over a host that answers prepared text. No socket is
// involved on either side. Kit's side is createSolanaRpcFromTransport over a
// transport that parses as its default HTTP transport does. Prints samples; it
// is not a CI gate.
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { cpus, platform, arch } = require('node:os');
const { createArtemisRpc } = require('./rpc-api-core.js');
const { createArtemisRpcTransport } = require('./kit-rpc-core.js');
const { artemisRpcJsonCodec } = require('./rpc-json.js');
const { fetchArtemisAccounts, fetchArtemisAccountFields } = require('./accounts-core.js');
const { compileArtemisLayout } = require('./binary-core.js');
const { encodeArtemisAddress } = require('./address-core.js');

let kit = null, kitTypes = null;
for (let i = 2; i < process.argv.length; i += 2) {
    const path = process.argv[i + 1];
    if (process.argv[i] !== '--kit' || !path) throw new Error('Expected --kit <installed fixture directory>');
    const load = createRequire(resolve(path, 'package.json'));
    kit = load('@solana/kit');
    kitTypes = load('@solana/rpc-spec-types');
}

let state = 0x5eed02;
const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
const bytes = n => Uint8Array.from({ length: n }, next);
const key = () => encodeArtemisAddress(bytes(32));
const rounds = 15;
const median = samples => [...samples].sort((a, b) => a - b)[samples.length >> 1];
async function timeAsync(fn, iterations) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) await fn();
    return (performance.now() - start) * 1000 / iterations;
}

const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const authority = { kind: 'option', item: 'address', tag: 'u32', fixed: true };
const tokenAccount = compileArtemisLayout({ kind: 'struct', fields: [
    ['mint', 'address'], ['owner', 'address'], ['amount', 'u64'], ['delegate', authority],
    ['state', { kind: 'enum', variants: ['uninitialized', 'initialized', 'frozen'] }],
    ['isNative', { kind: 'option', item: 'u64', tag: 'u32', fixed: true }], ['delegatedAmount', 'u64'], ['closeAuthority', authority]
] });
const mint = key();
const holdings = Array.from({ length: 1000 }, (_, i) => ({ address: key(), record: { mint, owner: key(), amount: BigInt(i + 1) * 1_000_000n, delegate: null,
    state: 'initialized', isNative: null, delegatedAmount: 0n, closeAuthority: null } }));
const base64Account = (record, slice) => {
    const data = tokenAccount.encode(record);
    return { data: [Buffer.from(slice ? data.subarray(slice.offset, slice.offset + slice.length) : data).toString('base64'), 'base64'],
        executable: false, lamports: 2039280, owner: TOKEN, rentEpoch: 0, space: 165 };
};
const parsedAccount = (record, i) => ({ data: { program: 'spl-token', space: 165, parsed: { type: 'account', info: { isNative: false, mint: record.mint, owner: record.owner, state: 'initialized',
    tokenAmount: { amount: String(record.amount), decimals: 6, uiAmount: i + 1, uiAmountString: String(i + 1) } } } },
    executable: false, lamports: 2039280, owner: TOKEN, rentEpoch: 0, space: 165 });
const transaction = {
    slot: 301234567, blockTime: 1765600000, version: 0,
    meta: { err: null, fee: 5000, computeUnitsConsumed: 48211, status: { Ok: null }, logMessages: Array.from({ length: 24 }, (_, i) => 'Program log: step ' + i + ' ' + key()),
        preBalances: Array.from({ length: 26 }, (_, i) => 2039280 + i), postBalances: Array.from({ length: 26 }, (_, i) => 2039280 - i), rewards: [],
        loadedAddresses: { writable: Array.from({ length: 6 }, key), readonly: Array.from({ length: 8 }, key) },
        innerInstructions: Array.from({ length: 4 }, (_, index) => ({ index, instructions: Array.from({ length: 5 }, (_, i) => ({ programIdIndex: 9 + i, accounts: [1, 2, 3, 4 + i], data: '3Bxs4h24hBtQy9rw', stackHeight: 2 })) })),
        preTokenBalances: Array.from({ length: 6 }, (_, i) => ({ accountIndex: i + 2, mint, owner: key(), programId: TOKEN, uiTokenAmount: { amount: '1500000', decimals: 6, uiAmount: 1.5, uiAmountString: '1.5' } })),
        postTokenBalances: Array.from({ length: 6 }, (_, i) => ({ accountIndex: i + 2, mint, owner: key(), programId: TOKEN, uiTokenAmount: { amount: '2500000', decimals: 6, uiAmount: 2.5, uiAmountString: '2.5' } })) },
    transaction: { signatures: [key() + key()], message: { accountKeys: Array.from({ length: 12 }, key), recentBlockhash: key(),
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 5 },
        instructions: Array.from({ length: 6 }, (_, i) => ({ programIdIndex: 7 + (i % 4), accounts: [0, 1, 2, 3, 4, 5 + i], data: '3Bxs4h24hBtQy9rw' + i, stackHeight: null })),
        addressTableLookups: [{ accountKey: key(), writableIndexes: [1, 2, 3, 4, 5, 6], readonlyIndexes: [7, 8, 9, 10, 11, 12, 13, 14] }] } }
};
const answers = {
    getBalance: () => ({ context: { apiVersion: '4.5.0', slot: 301234567 }, value: 2039280 }),
    getMultipleAccounts: params => ({ context: { apiVersion: '4.5.0', slot: 301234567 }, value: params[0].map(address => base64Account(byAddress.get(address), params[1]?.dataSlice)) }),
    getProgramAccounts: () => holdings.map(({ address, record }, i) => ({ pubkey: address, account: parsedAccount(record, i) })),
    getTransaction: () => transaction,
    getSignaturesForAddress: () => Array.from({ length: 1000 }, (_, i) => ({ signature: signatures[i], slot: 301234567 - i, err: null, memo: null, blockTime: 1765600000 - i, confirmationStatus: 'finalized', transactionIndex: i % 900 }))
};
const byAddress = new Map(holdings.map(({ address, record }) => [address, record]));
const signatures = Array.from({ length: 1000 }, () => key() + key());
const hundred = holdings.slice(0, 100).map(entry => entry.address);
// Each answer is serialized once. A request is read only as far as its
// identifier and method, so the host costs both sides the same small amount.
const prepared = new Map();
for (const method of Object.keys(answers)) {
    prepared.set(method, '{"jsonrpc":"2.0","result":' + JSON.stringify(answers[method]([hundred, {}])) + ',"id":');
}
prepared.set('getMultipleAccounts:slice', '{"jsonrpc":"2.0","result":' + JSON.stringify(answers.getMultipleAccounts([hundred, { dataSlice: { offset: 64, length: 8 } }])) + ',"id":');
function answerTo(body) {
    const id = /"id":("\d+")/.exec(body)[1], method = /"method":"(\w+)"/.exec(body)[1];
    return prepared.get(method === 'getMultipleAccounts' && body.includes('"dataSlice"') ? 'getMultipleAccounts:slice' : method) + id + '}';
}
const host = { request: body => Promise.resolve(answerTo(body)) };

async function main() {
    const artemis = createArtemisRpc(host, { coalesce: false }), shared = createArtemisRpc(host);
    const list = [
        ['getBalance', 'a balance', rpc => rpc.getBalance(hundred[0])],
        ['getMultipleAccounts', '100 token accounts in base64', rpc => rpc.getMultipleAccounts(hundred, { encoding: 'base64' })],
        ['getProgramAccounts', '1,000 parsed token accounts', rpc => rpc.getProgramAccounts(TOKEN, { encoding: 'jsonParsed' })],
        ['getTransaction', 'a V0 swap with inner instructions and token balances', rpc => rpc.getTransaction(signatures[0], { maxSupportedTransactionVersion: 0 })],
        ['getSignaturesForAddress', '1,000 signatures', rpc => rpc.getSignaturesForAddress(hundred[0])]
    ].map(([operation, workload, ask]) => ({ operation, workload, responseChars: 0, sides: [['artemis', () => ask(artemis).send()], ['artemis-coalescing', () => ask(shared).send()]], ask }));
    const reads = [
        { operation: 'read 100 token accounts into records', workload: 'getMultipleAccounts, base64, decoded by a layout', sides: [['artemis', () => fetchArtemisAccounts(artemis, hundred, tokenAccount)]] },
        { operation: 'read 100 token balances', workload: 'one u64 per account', sides: [['artemis-projected', () => fetchArtemisAccountFields(artemis, hundred, tokenAccount, ['amount'])]] }
    ];
    if (kit) {
        // What Kit's HTTP transport does around the socket: write the request with its bigint writer, read the answer with its bigint parser.
        const parsedTransport = async ({ payload }) => kitTypes.parseJsonWithBigInts(answerTo(kitTypes.stringifyJsonWithBigInts(payload)));
        const kitRpc = kit.createSolanaRpcFromTransport(parsedTransport);
        const kitOnArtemis = kit.createSolanaRpcFromTransport(createArtemisRpcTransport(host, artemisRpcJsonCodec));
        for (const task of list) {
            task.sides.push(['kit', () => task.ask(kitRpc).send()], ['kit-on-artemis-transport', () => task.ask(kitOnArtemis).send()]);
            assert.deepStrictEqual(await task.sides[0][1](), await task.sides[2][1](), task.operation);
            assert.deepStrictEqual(await task.sides[1][1](), await task.sides[3][1](), task.operation);
        }
        const slot = item => kit.getNullableCodec(item, { prefix: kit.getU32Codec(), noneValue: 'zeroes' });
        const kitToken = kit.getStructCodec([['mint', kit.getAddressCodec()], ['owner', kit.getAddressCodec()], ['amount', kit.getU64Codec()], ['delegate', slot(kit.getAddressCodec())],
            ['state', kit.getLiteralUnionCodec(['uninitialized', 'initialized', 'frozen'])], ['isNative', slot(kit.getU64Codec())], ['delegatedAmount', kit.getU64Codec()],
            ['closeAuthority', slot(kit.getAddressCodec())]]);
        const kitRead = async () => (await kit.fetchEncodedAccounts(kitRpc, hundred)).map(account => kit.decodeAccount(account, kitToken));
        reads[0].sides.push(['kit', kitRead]);
        // Kit has no projected read; the nearest equivalent fetches whole accounts and decodes one field at its offset by hand.
        const u64 = kit.getU64Decoder();
        reads[1].sides.push(['kit-whole-accounts', async () => (await kit.fetchEncodedAccounts(kitRpc, hundred)).map(account => u64.decode(account.data, 64))]);
        assert.deepStrictEqual(await reads[0].sides[0][1](), await kitRead());
        assert.deepStrictEqual((await reads[1].sides[0][1]()).map(account => account.data.amount), await reads[1].sides[1][1]());
    }
    for (const task of list) task.responseChars = prepared.get(task.operation).length + 4;
    const results = [];
    for (const { operation, workload, responseChars, sides } of list.concat(reads)) {
        const tasks = [];
        for (const [name, fn] of sides) {
            const probe = await timeAsync(fn, 3);
            tasks.push({ name, fn, iterations: Math.max(5, Math.min(20000, Math.round(60000 / Math.max(probe, 0.05)))), samples: [] });
        }
        for (const task of tasks) await timeAsync(task.fn, task.iterations);
        for (let round = 0; round < rounds; round++) {
            for (const task of round % 2 === 0 ? tasks : [...tasks].reverse()) task.samples.push(await timeAsync(task.fn, task.iterations));
        }
        results.push({ operation, workload, ...(responseChars ? { responseChars } : {}),
            measurements: tasks.map(task => ({ name: task.name, median: +median(task.samples).toFixed(3), iterations: task.iterations, samples: task.samples.map(sample => +sample.toFixed(3)) })) });
    }
    console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, platform: platform(), arch: arch(), cpu: cpus()[0]?.model, rounds, unit: 'microseconds per call', results }, null, 2));
}
main().catch(error => { console.error(error); process.exit(1); });

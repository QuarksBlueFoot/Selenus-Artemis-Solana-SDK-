'use strict';
// Transaction planning against the planner of Kit 8.6.0: the same instruction
// plan and the same message factory on both sides, and the two transaction
// plans compared before anything is timed. Prints samples; it is not a CI gate.
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { cpus, platform, arch } = require('node:os');
const { artemisSequentialPlan, artemisParallelPlan, artemisAtomicPlan, artemisLinearPackerPlan,
    createArtemisTransactionPlanner, planArtemisTransactions, flattenArtemisPlan } = require('./plans-core.js');
const { encodeArtemisAddress } = require('./address-core.js');

// --only keeps the workloads whose name contains the text, and --rounds sets the samples per side: on an engine
// where Kit needs minutes for one of the larger plans, the smaller ones can still be measured.
let load = null, rounds = 9;
const only = [];
for (let i = 2; i < process.argv.length; i += 2) {
    const flag = process.argv[i], value = process.argv[i + 1];
    if (flag === '--kit' && value) load = createRequire(resolve(value, 'package.json'));
    else if (flag === '--only' && value) only.push(value);
    else if (flag === '--rounds' && Number(value) >= 1) rounds = Math.floor(Number(value));
    else throw new Error('Expected --kit <installed fixture directory>, --only <text in a workload name> or --rounds <count>');
}

let state = 0x5eed04;
const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
const key = () => encodeArtemisAddress(Uint8Array.from({ length: 32 }, next));
const median = samples => [...samples].sort((a, b) => a - b)[samples.length >> 1];

const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', SYSTEM = '11111111111111111111111111111111';
const payer = key(), source = key(), mint = key(), loader = key(), buffer = key();
// A token transfer to its own destination: the shape of an airdrop.
const transfer = () => Object.freeze({ programAddress: TOKEN, accounts: Object.freeze([
    { address: source, role: 1 }, { address: mint, role: 0 }, { address: key(), role: 1 }, { address: payer, role: 3 }]),
    data: Uint8Array.of(12, 64, 66, 15, 0, 0, 0, 0, 0, 6) });
// Create an account and initialize it: two instructions that must share a transaction.
const createAndInitialize = () => {
    const account = key();
    return [
        Object.freeze({ programAddress: SYSTEM, accounts: Object.freeze([{ address: payer, role: 3 }, { address: account, role: 3 }]),
            data: new Uint8Array(52) }),
        Object.freeze({ programAddress: TOKEN, accounts: Object.freeze([{ address: account, role: 1 }, { address: mint, role: 0 }]),
            data: new Uint8Array(35) })];
};
const write = (offset, length) => ({ programAddress: loader, accounts: [{ address: buffer, role: 1 }, { address: payer, role: 3 }],
    data: new Uint8Array(16 + length) });

async function main() {
    const kit = load ? load('@solana/kit') : null;
    const workloads = [];
    function workload(name, description, version, plans, options) {
        if (only.length === 0 || only.some(text => name.includes(text))) workloads.push({ name, description, version, plans, options: options || {} });
    }
    const transfers = count => Array.from({ length: count }, transfer);
    const pairs = count => Array.from({ length: count }, createAndInitialize);
    const t200 = transfers(200), t1000 = transfers(1000), p200 = pairs(200);
    workload('sequence of 200 transfers', 'legacy messages, each transfer to its own destination', 'legacy',
        api => api.sequential(t200));
    workload('1,000 transfers in any order', 'legacy messages, each transfer to its own destination', 'legacy',
        api => api.parallel(t1000));
    workload('1,000 transfers in any order, version 1', '4,096-byte messages', 1, api => api.parallel(t1000),
        { maxInstructionsPerTransaction: 64 });
    workload('200 account creations in any order', 'each a create and an initialize that must share a transaction', 0,
        api => api.parallel(p200.map(pair => api.atomic(pair))));
    workload('100,000 bytes written through a packer', 'one write instruction per transaction, filled to the byte', 'legacy',
        api => api.linear({ getInstruction: write, totalLength: 100000 }));
    workload('sequence of 200 transfers, update hook set', 'the hook returns its message unchanged', 'legacy',
        api => api.sequential(t200), { hook: true });

    const artemisApi = { sequential: artemisSequentialPlan, parallel: artemisParallelPlan, atomic: artemisAtomicPlan,
        linear: artemisLinearPackerPlan };
    const kitApi = kit && { sequential: kit.sequentialInstructionPlan, parallel: kit.parallelInstructionPlan,
        atomic: kit.nonDivisibleSequentialInstructionPlan, linear: kit.getLinearMessagePackerInstructionPlan };
    const results = [];
    for (const { name, description, version, plans, options } of workloads) {
        const create = () => Object.freeze({ feePayer: Object.freeze({ address: payer }), instructions: Object.freeze([]), version });
        const config = { createTransactionMessage: create };
        if (options.maxInstructionsPerTransaction) config.maxInstructionsPerTransaction = options.maxInstructionsPerTransaction;
        if (options.hook) config.onTransactionMessageUpdated = message => message;
        const artemisPlan = plans(artemisApi);
        const planner = createArtemisTransactionPlanner(config);
        const sides = [
            ['artemis', () => planner(artemisPlan)],
            ['artemis, no promise', () => planArtemisTransactions(artemisPlan, config)]];
        const planned = await planner(artemisPlan);
        assert.deepEqual(planArtemisTransactions(artemisPlan, config), planned);
        if (kit) {
            const kitPlan = plans(kitApi), kitPlanner = kit.createTransactionPlanner(config);
            // The same transactions, instruction for instruction.
            assert.deepEqual(planned, await kitPlanner(kitPlan));
            sides.push(['kit', () => kitPlanner(kitPlan)]);
        }
        const timed = [];
        for (const [side, fn] of sides) {
            const once = async () => { const start = performance.now(); await fn(); return performance.now() - start; };
            await once();
            const warmed = await once();
            const iterations = Math.max(1, Math.min(200, Math.round(150 / Math.max(warmed, 0.01))));
            timed.push({ side, fn, iterations, samples: [] });
        }
        for (let round = 0; round < rounds; round++) {
            for (const entry of round % 2 === 0 ? timed : [...timed].reverse()) {
                const start = performance.now();
                for (let i = 0; i < entry.iterations; i++) await entry.fn();
                entry.samples.push((performance.now() - start) / entry.iterations);
            }
        }
        results.push({ workload: name, description, transactions: flattenArtemisPlan(planned).length,
            measurements: timed.map(entry => ({ name: entry.side, median: +median(entry.samples).toFixed(4), iterations: entry.iterations,
                samples: entry.samples.map(sample => +sample.toFixed(4)) })) });
    }
    console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, platform: platform(), arch: arch(),
        cpu: cpus()[0]?.model, rounds, unit: 'milliseconds per plan', results }, null, 2));
}

main().catch(error => { console.error(error); process.exit(1); });

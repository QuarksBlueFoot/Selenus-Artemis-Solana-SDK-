"use strict";

// Measure coded errors and plugin clients against Kit's: what a node reports
// turned into an error, an error recognised by its code, a client grown from
// plugins and disposed, and twelve account sizes priced. Both sides must give
// the same code, context or result before anything is timed. Kit's messages
// come from a table in a development build and are left out of a production
// one, so run this once as it is and once with NODE_ENV=production, or with
// --production after the other arguments where the environment cannot be
// set from outside, as on a device.
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
if (process.argv.includes("--production")) process.env.NODE_ENV = "production";

const kit = process.argv[2] === "--kit" ? createRequire(resolve(process.argv[3], "package.json"))("@solana/kit") : null;
// Hermes has no Symbol.dispose. Kit's withCleanup then files its method under the text "undefined", which is
// recorded here before the symbol an application would install for it is installed for both sides.
const engineDisposes = typeof Symbol.dispose === "symbol";
const kitKeysWithoutTheSymbol = engineDisposes || !kit ? null : Object.keys(kit.withCleanup(kit.createClient(), () => {})).filter(key => key !== "use" && !key.startsWith("__PRIVATE__"));
if (!engineDisposes) Object.defineProperty(Symbol, "dispose", { value: Symbol.for("Symbol.dispose") });
const e = require("./errors-core.js");
const c = require("./client-core.js");
const rounds = 9;

const custom = { InstructionError: [1, { Custom: 6001 }] };
const rent = { InsufficientFundsForRent: { account_index: 2 } };
const preflight = {
    code: -32002, message: "Transaction simulation failed: Error processing Instruction 0: custom program error: 0x1",
    data: {
        accounts: null, err: { InstructionError: [0, { Custom: 1 }] }, innerInstructions: null, loadedAccountsDataSize: 99, replacementBlockhash: null, returnData: null, unitsConsumed: 5000,
        logs: Array.from({ length: 20 }, (_, i) => "Program log: line " + i)
    }
};
const behind = { code: -32005, message: "Node is behind by 42 slots", data: { numSlotsBehind: 42 } };

/** A node that prices by the rule and answers on the next turn of the loop. */
function pricingRpc(counter) {
    return {
        getMinimumBalanceForRentExemption: space => ({
            send: () => new Promise(done => { counter.asked++; setImmediate(done, 6960n * (128n + BigInt(space))); })
        }),
        getAccountInfo: () => ({ send: async () => ({ context: { slot: 1n }, value: null }) }),
        getMultipleAccounts: addresses => ({ send: async () => ({ context: { slot: 1n }, value: addresses.map(() => null) }) })
    };
}
const sizes = [165, 82, 0, 200, 165, 3762, 1, 82, 10485760, 44, 165, 2000];
const asked = { artemis: { asked: 0 }, kit: { asked: 0 } };

const ours = {
    name: "artemis",
    transaction: e.artemisErrorFromTransactionError, rpc: e.artemisErrorFromJsonRpcError, is: e.isArtemisSolanaError,
    code: name => e.ARTEMIS_SOLANA_ERROR_CODES[name.slice("SOLANA_ERROR__".length)],
    create: c.createArtemisClient, extend: c.extendArtemisClient, cleanup: c.withArtemisCleanup,
    interfaces: () => c.createArtemisRpcInterfaces(pricingRpc(asked.artemis))
};
const theirs = kit && {
    name: "kit",
    transaction: kit.getSolanaErrorFromTransactionError, rpc: kit.getSolanaErrorFromJsonRpcError, is: kit.isSolanaError,
    code: name => kit[name],
    create: kit.createClient, extend: kit.extendClient, cleanup: kit.withCleanup,
    interfaces: () => kit.createClientWithInterfacesFromRpc(pricingRpc(asked.kit))
};

/** What an error says, in a form two libraries can be compared by. */
const told = error => [error.name, error.context.__code, Object.keys(error.context).sort().join(), error.cause === undefined ? null : error.cause.context.__code];

const rows = [
    ["a failed transaction: an instruction's custom error", lib => ({ check: () => told(lib.transaction(custom)), run: () => lib.transaction(custom).context.__code })],
    ["a failed transaction: insufficient funds for rent", lib => ({ check: () => told(lib.transaction(rent)), run: () => lib.transaction(rent).context.__code })],
    ["a JSON-RPC error: node is behind", lib => ({ check: () => told(lib.rpc(behind)), run: () => lib.rpc(behind).context.__code })],
    ["a JSON-RPC error: preflight failure with 20 log lines", lib => ({ check: () => told(lib.rpc(preflight)), run: () => lib.rpc(preflight).context.__code })],
    ["recognise an error among eight codes", lib => {
        const error = lib.transaction(custom);
        const codes = ["SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND", "SOLANA_ERROR__TRANSACTION_ERROR__ACCOUNT_IN_USE", "SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED",
            "SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE", "SOLANA_ERROR__INSTRUCTION_ERROR__INVALID_ARGUMENT", "SOLANA_ERROR__INSTRUCTION_ERROR__INSUFFICIENT_FUNDS",
            "SOLANA_ERROR__JSON_RPC__INVALID_PARAMS", "SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM"].map(lib.code);
        const count = () => { let found = 0; for (let i = 0; i < codes.length; i++) if (lib.is(error, codes[i])) found += i; return found; };
        return { check: count, run: count };
    }],
    ["a client from five plugins, each with a cleanup, then disposed", lib => {
        const plugin = index => client => lib.cleanup(lib.extend(client, { ["part" + index]: index }), () => {});
        const plugins = [0, 1, 2, 3, 4].map(plugin);
        const grow = () => { let client = lib.create(); for (const each of plugins) client = client.use(each); return client; };
        return {
            check: () => { const client = grow(); const keys = Object.keys(client).filter(key => key !== "use" && !key.startsWith("__PRIVATE__")).sort(); client[Symbol.dispose](); return keys; },
            run: () => { const client = grow(); client[Symbol.dispose](); return client.part4; }
        };
    }],
    ["price twelve account sizes from a new client", lib => {
        const price = async () => { const client = lib.interfaces(); let sum = 0n; for (const size of sizes) sum += await client.getMinimumBalance(size); return Number(sum % 1000003n); };
        return { check: price, run: price };
    }]
];

async function time(run, iterations) {
    let sink = 0;
    const start = performance.now();
    for (let i = 0; i < iterations; i++) sink += await run();
    return [(performance.now() - start) * 1000 / iterations, sink];
}
async function measure(name, sides) {
    if (sides.length > 1) assert.deepStrictEqual(await sides[0].check(), await sides[1].check(), name);
    for (const side of sides) {
        side.samples = [];
        await time(side.run, 20);
        const [probe] = await time(side.run, 50);
        side.iterations = Math.max(1, Math.min(200000, Math.round(30000 / Math.max(probe, 0.01))));
        await time(side.run, side.iterations);
    }
    for (let i = 0; i < rounds; i++) {
        for (const side of i % 2 ? [...sides].reverse() : sides) side.samples.push((await time(side.run, side.iterations))[0]);
    }
    return { name, measurements: sides.map(({ name, samples, iterations }) => ({
        name, iterations, median: [...samples].sort((a, b) => a - b)[rounds >> 1], samples: samples.map(sample => Math.round(sample * 1000) / 1000)
    })) };
}

(async () => {
    // Requests for twelve sizes, counted once and apart from the timing.
    const requests = {};
    for (const lib of theirs ? [ours, theirs] : [ours]) {
        const counter = asked[lib.name];
        const client = lib.interfaces();
        counter.asked = 0;
        for (const size of sizes) await client.getMinimumBalance(size);
        requests[lib.name] = counter.asked;
    }
    const results = [];
    for (const [name, make] of rows) {
        const sides = [{ name: "artemis", ...make(ours) }];
        if (theirs) sides.push({ name: "kit", ...make(theirs) });
        results.push(await measure(name, sides));
    }
    console.log(JSON.stringify({
        node: process.version, device: globalThis.__device, kitMessages: process.env.NODE_ENV === "production" ? "production" : "development",
        rounds, unit: "microseconds per call", requestsForTwelveSizes: requests,
        symbolDispose: engineDisposes ? "the engine's" : "installed by this benchmark", ...(kitKeysWithoutTheSymbol && { kitCleanupKeysWithoutIt: kitKeysWithoutTheSymbol }), results
    }, null, 2));
})().catch(error => { console.error(error && error.stack || error); process.exit(1); });

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createArtemisResourceEstimator, reserveArtemisResourceLimits, ArtemisResourceError } = require("./resources-core.js");
const { decodeArtemisKitTransaction, decompileArtemisKitTransactionMessage, measureArtemisKitTransaction } = require("./kit-transaction-core.js");
const { createArtemisTextCodec } = require("./text-core.js");
const { encodeArtemisAddress } = require("./address-core.js");
const { createArtemisRpc } = require("./rpc-api-core.js");
const { LegacyAbortController, isAbortError } = require("./legacy-abort.cjs");
const { createArtemisTransactionMessageSender } = require("./confirmation-core.js");
const { planArtemisTransactions, flattenArtemisPlan } = require("./plans-core.js");

const key = n => encodeArtemisAddress(new Uint8Array(32).fill(n));
const payer = Object.freeze({ address: key(1), signTransactions() { throw new Error("Must not sign"); } });
const ix = { programAddress: key(2), data: Uint8Array.of(2, 1, 0, 0, 0) };
const budget = "ComputeBudget111111111111111111111111111111";
const limit = n => ({ programAddress: budget, data: Uint8Array.of(2, n, n >>> 8, n >>> 16, n >>> 24) });
const message = version => ({ version, feePayer: payer, instructions: [ix] });
const result = { err: null, unitsConsumed: 105n, loadedAccountsDataSize: 50000, logs: [] };
function fixture(value = result) {
    const calls = [];
    const rpc = { simulateTransaction(encoded, config) {
        const tx = decodeArtemisKitTransaction(createArtemisTextCodec("base64").encode(encoded));
        assert.deepEqual(Object.values(tx.signatures), [null]);
        const probe = decompileArtemisKitTransactionMessage(tx.messageBytes);
        return { async send({ abortSignal }) {
            calls.push({ probe, config, abortSignal });
            return { context: { slot: 42n }, value };
        } };
    } };
    return { rpc, calls, estimate: createArtemisResourceEstimator({ rpc }) };
}
const reason = name => error => error instanceof ArtemisResourceError && error.reason === name;

test("an unsigned probe replaces the blockhash and fills the space reserved while planning", async () => {
    for (const version of ["legacy", 0, 1]) {
        const { estimate, calls } = fixture();
        const input = message(version);
        Object.freeze(input.instructions);
        Object.freeze(input);
        const planned = reserveArtemisResourceLimits(input);
        assert.equal(reserveArtemisResourceLimits(planned), planned);
        const abortSignal = new AbortController().signal;
        const estimated = await estimate(input, { commitment: "confirmed", minContextSlot: 9n, abortSignal });
        assert.deepEqual(estimated, { computeUnitLimit: 105, loadedAccountsDataSizeLimit: 50000 });
        assert.equal(calls[0].abortSignal, abortSignal);
        assert.deepEqual(calls[0].config, { commitment: "confirmed", minContextSlot: 9n, encoding: "base64",
            sigVerify: false, replaceRecentBlockhash: true });
        const prepared = await estimate.prepare(planned);
        assert.equal(prepared.feePayer, payer);
        assert.equal(prepared.instructions[0], ix);
        assert.equal(measureArtemisKitTransaction(prepared).transactionBytes, measureArtemisKitTransaction(planned).transactionBytes);
        if (version === 1) {
            assert.deepEqual(calls[0].probe.config, { computeUnitLimit: 1400000, loadedAccountsDataSizeLimit: 67108864 });
            assert.deepEqual(prepared.config, estimated);
        } else {
            assert.deepEqual(calls[0].probe.instructions[1].data, limit(1400000).data);
            assert.deepEqual(prepared.instructions, [ix, limit(105)]);
        }
        assert.equal(await estimate.prepare(prepared), prepared);
        assert.equal(calls.length, 2);
    }
});

test("prepare respects explicit limits, rounds compute up and caps only the margin", async () => {
    const { rpc, calls } = fixture();
    const estimate = createArtemisResourceEstimator({ rpc, computeMarginBps: 1000, loadedAccountsMarginBytes: 32 });
    const config = { priorityFeeLamports: 5n, heapSize: 65536, computeUnitLimit: 0n, loadedAccountsDataSizeLimit: 67108864n };
    const input = { ...message(1), config };
    assert.deepEqual((await estimate.prepare(input)).config, { ...config, computeUnitLimit: 116 });
    assert.deepEqual(calls[0].probe.config, { ...config, computeUnitLimit: 1400000, loadedAccountsDataSizeLimit: 67108864 });
    assert.deepEqual((await estimate.prepare({ ...input, config: { computeUnitLimit: 7n } })).config,
        { computeUnitLimit: 7n, loadedAccountsDataSizeLimit: 50032 });
    const price = { programAddress: budget, data: Uint8Array.of(3, 1, 0, 0, 0, 0, 0, 0, 0) };
    const old = { ...message(0), instructions: [price, limit(1400000), ix] };
    assert.deepEqual((await estimate.prepare(old)).instructions, [price, limit(116), ix]);
    assert.deepEqual(old.instructions[1], limit(1400000));
    const near = fixture({ ...result, unitsConsumed: 1399999n, loadedAccountsDataSize: 67108863 });
    const capped = createArtemisResourceEstimator({ rpc: near.rpc, computeMarginBps: 500, loadedAccountsMarginBytes: 32 });
    assert.deepEqual((await capped.prepare(message(1))).config, { computeUnitLimit: 1400000, loadedAccountsDataSizeLimit: 67108864 });
});

test("durable nonces survive simulation and an invalid advance never reaches the node", async () => {
    const { estimate, calls } = fixture();
    const advance = { programAddress: "1".repeat(32), data: Uint8Array.of(4, 0, 0, 0), accounts: [
        { address: key(3), role: 1 }, { address: "SysvarRecentB1ockHashes11111111111111111111", role: 0 },
        { address: payer.address, role: 2 }
    ] };
    const input = { ...message(0), lifetimeConstraint: { nonce: key(5) }, instructions: [advance, ix] };
    assert.deepEqual((await estimate.prepare(input)).instructions, [advance, ix, limit(105)]);
    assert.equal(calls[0].config.replaceRecentBlockhash, false);
    assert.deepEqual(calls[0].probe.lifetimeConstraint, input.lifetimeConstraint);
    await assert.rejects(estimate({ ...input, instructions: [ix, advance] }), reason("invalid-nonce"));
    assert.equal(calls.length, 1);
});

test("failed and incomplete simulations cannot become a budget", async () => {
    const error = { InstructionError: [0, { Custom: 6 }] };
    const failed = { err: error, logs: ["failed"], unitsConsumed: 20n };
    await assert.rejects(fixture(failed).estimate(message(1)), e =>
        reason("simulation")(e) && e.cause === error && e.simulation === failed && e.slot === 42n);
    const partial = fixture({ err: null, unitsConsumed: 0n });
    assert.deepEqual(await partial.estimate(message(0)), { computeUnitLimit: 0 });
    await assert.rejects(partial.estimate(message(1)), reason("missing-size"));
    await assert.rejects(fixture({ err: null }).estimate(message(0)), reason("missing-units"));
    for (const value of [{}, null, { ...result, unitsConsumed: "12" }, { ...result, unitsConsumed: -1n },
        { ...result, unitsConsumed: 0.5 }, { ...result, loadedAccountsDataSize: -1 }, { ...result, loadedAccountsDataSize: 0.5 },
        { ...result, loadedAccountsDataSize: 0x100000000 }, { ...result, loadedAccountsDataSize: Infinity }]) {
        await assert.rejects(fixture(value).estimate(message(0)), reason("invalid-response"));
    }
    const oversized = fixture({ ...result, loadedAccountsDataSize: 67108865 });
    await assert.rejects(oversized.estimate.prepare(message(1)), reason("out-of-range"));
    const large = fixture({ err: null, unitsConsumed: 2n ** 62n });
    assert.deepEqual(await large.estimate(message(0)), { computeUnitLimit: 0xffffffff });
    await assert.rejects(large.estimate.prepare(message(0)), reason("out-of-range"));
    const { estimate, calls, rpc } = fixture();
    for (const instructions of [[limit(1), limit(2)], [{ programAddress: budget, data: Uint8Array.of(2) }]]) {
        await assert.rejects(estimate.prepare({ ...message("legacy"), instructions }), reason("invalid-budget"));
    }
    for (const version of [0, 1]) {
        await assert.rejects(estimate({ ...message(version), instructions: [{ ...ix, data: new Uint8Array(version ? 4096 : 1232) }] }), reason("too-large"));
    }
    assert.equal(calls.length, 0);
    assert.throws(() => createArtemisResourceEstimator({ rpc, computeMarginBps: -1 }), RangeError);
    assert.throws(() => createArtemisResourceEstimator({ rpc, loadedAccountsMarginBytes: 0.1 }), RangeError);
});

test("cancellation works without a signal reason even if the transport ignores it", async () => {
    const controller = new LegacyAbortController(), options = { abortSignal: controller.signal };
    let finish, sent = 0;
    const rpc = { simulateTransaction: () => ({ send: () => new Promise(resolve => { sent++; finish = resolve; }) }) };
    const estimate = createArtemisResourceEstimator({ rpc });
    const pending = estimate.prepare(message(0), options);
    controller.abort();
    await assert.rejects(pending, isAbortError);
    finish({ value: result });
    await assert.rejects(estimate(message(1), options), isAbortError);
    assert.equal(sent, 1);
    const failure = new Error("transport offline");
    const offline = createArtemisResourceEstimator({ rpc: { simulateTransaction: () => ({ send() { throw failure; } }) } });
    await assert.rejects(offline(message(0), { abortSignal: new AbortController().signal }), e => e === failure);
});

test("identical probes share one exchange while each caller keeps its own margin and cancellation", async () => {
    const calls = [];
    const rpc = createArtemisRpc({ async request(body, signal) {
        const { id, method, params } = JSON.parse(body);
        calls.push({ method, params, signal });
        return JSON.stringify({ jsonrpc: "2.0", id, result: { context: { slot: 42 },
            value: { err: null, logs: [], unitsConsumed: 105, loadedAccountsDataSize: 50000 } } });
    } });
    const estimate = createArtemisResourceEstimator({ rpc });
    const padded = createArtemisResourceEstimator({ rpc, computeMarginBps: 1000, loadedAccountsMarginBytes: 32 });
    const input = message(1), leaving = new LegacyAbortController();
    const cancelled = estimate(input, { abortSignal: leaving.signal });
    const pending = Array.from({ length: 256 }, (_, i) => i % 2 ? padded.prepare(input) : estimate(input));
    leaving.abort();
    await assert.rejects(cancelled, isAbortError);
    const results = await Promise.all(pending);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "simulateTransaction");
    assert.equal(calls[0].signal.aborted, false);
    for (let i = 0; i < results.length; i++) {
        if (i % 2) assert.deepEqual(results[i].config, { computeUnitLimit: 116, loadedAccountsDataSizeLimit: 50032 });
        else assert.deepEqual(results[i], { computeUnitLimit: 105, loadedAccountsDataSizeLimit: 50000 });
    }
    await Promise.all([estimate(input), estimate(input, { minContextSlot: 42n }), estimate(message(0))]);
    assert.equal(calls.length, 4);
    assert.equal(calls[2].params[1].minContextSlot, 42);
    assert.ok(calls[1].params[0] !== calls[3].params[0]);
});

test("the planner splits at the limit including the bytes needed after simulation", async () => {
    for (const version of ["legacy", 0, 1]) {
        const create = () => ({ version, feePayer: payer, instructions: [] });
        const cap = version === 1 ? 4096 : 1232;
        const first = { ...ix, data: new Uint8Array(200) };
        const size = measureArtemisKitTransaction({ ...create(), instructions: [first, first] }).transactionBytes;
        const second = { ...ix, data: new Uint8Array(200 + cap - size) };
        const plan = head => flattenArtemisPlan(planArtemisTransactions([first, second], { createTransactionMessage: head }));
        const full = plan(create);
        assert.equal(full.length, 1);
        const { estimate, calls } = fixture();
        await assert.rejects(estimate.prepare(full[0].message), reason("too-large"));
        assert.equal(calls.length, 0);
        const reserved = plan(() => reserveArtemisResourceLimits(create()));
        assert.equal(reserved.length, 2);
        for (const { message } of reserved) {
            const prepared = await estimate.prepare(message);
            assert.deepEqual(measureArtemisKitTransaction(prepared), measureArtemisKitTransaction(message));
        }
    }
});

test("the sender prepares a budget before asking a wallet to sign", async () => {
    const { rpc, calls, estimate } = fixture();
    rpc.getLatestBlockhash = () => ({ send: async () => ({ value: { blockhash: key(8), lastValidBlockHeight: 19n } }) });
    const tracker = { confirm: async signature => ({ signature, slot: 45n, confirmationStatus: "confirmed" }) };
    let prepared;
    const execute = createArtemisTransactionMessageSender({ rpc, tracker, prepareTransactionMessage: estimate.prepare,
        signAndSendTransactionMessage: async m => { prepared = m; return "signature"; } });
    await execute({}, message(1));
    assert.equal(calls.length, 1);
    assert.equal(prepared.lifetimeConstraint.blockhash, key(8));
    assert.deepEqual(prepared.config, { computeUnitLimit: 105, loadedAccountsDataSizeLimit: 50000 });
});

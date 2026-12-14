"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { encodeArtemisAddress } = require("./address-core.js");
const { encodeArtemisKitTransaction } = require("./kit-transaction-core.js");
const { createArtemisTextCodec } = require("./text-core.js");
const { createArtemisKeyPairSigner, signArtemisKitTransactionMessage, getArtemisKitTransactionSignature,
    signAndSendArtemisKitTransactionMessage } = require("./signers-core.js");
const { planArtemisTransactions, createArtemisTransactionPlanExecutor, artemisParallelPlan, ArtemisPlanError } = require("./plans-core.js");
const { createArtemisConfirmationTracker, createArtemisTransactionMessageSender, ArtemisConfirmationError } = require("./confirmation-core.js");
const { withLegacyAbort, isAbortError } = require("./legacy-abort.cjs");

const SYSTEM = "11111111111111111111111111111111";
const BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const base64 = createArtemisTextCodec("base64"), base58 = createArtemisTextCodec("base58");
// Fixed-fill seeds: nothing here is a key anyone holds.
const payer = createArtemisKeyPairSigner(new Uint8Array(32).fill(7));
const destination = encodeArtemisAddress(new Uint8Array(32).fill(9));
const nonceAccount = encodeArtemisAddress(new Uint8Array(32).fill(11));
const nonceText = n => base58.decode(new Uint8Array(32).fill(n));

function transferMessage(lamports, lifetimeConstraint) {
    const data = new Uint8Array(12);
    data[0] = 2;
    new DataView(data.buffer).setBigUint64(4, BigInt(lamports), true);
    const message = { version: 0, feePayer: payer, instructions: [{ programAddress: SYSTEM, data,
        accounts: [{ address: payer.address, role: 3, signer: payer }, { address: destination, role: 1 }] }] };
    if (lifetimeConstraint !== undefined) message.lifetimeConstraint = lifetimeConstraint;
    return message;
}
const signed = (lamports, lifetimeConstraint) => signArtemisKitTransactionMessage(transferMessage(lamports, lifetimeConstraint));
/** A durable nonce transaction: its first instruction advances the nonce account. */
function nonceMessage(lamports, nonce) {
    const message = transferMessage(lamports, { nonce, nonceAccountAddress: nonceAccount });
    message.instructions.unshift({ programAddress: SYSTEM, data: Uint8Array.of(4, 0, 0, 0), accounts: [
        { address: nonceAccount, role: 1 }, { address: "SysvarRecentB1ockHashes11111111111111111111", role: 0 },
        { address: payer.address, role: 2, signer: payer }] });
    return message;
}

/**
 * A cluster on a virtual clock. A slot is 400 ms and every slot has a block;
 * `confirmed` trails the tip by two slots and `finalized` by thirty-two.
 */
function createWorld() {
    let time = 0, serial = 0;
    const timers = new Map();
    const clock = {
        now: () => time,
        setTimeout(run, ms) { const id = ++serial; timers.set(id, { at: time + ms, run }); return id; },
        clearTimeout(id) { timers.delete(id); }
    };
    const settle = () => new Promise(resolve => setImmediate(resolve));
    async function advance(ms) {
        const end = time + ms;
        for (;;) {
            await settle();
            let next = null;
            for (const [id, timer] of timers) {
                if (timer.at <= end && (next === null || timer.at < next.timer.at)) next = { id, timer };
            }
            if (next === null) break;
            timers.delete(next.id);
            if (next.timer.at > time) time = next.timer.at;
            next.timer.run();
        }
        time = end;
        await settle();
    }
    const BASE_SLOT = 1000n, BASE_HEIGHT = 800n;
    const world = {
        clock, advance, settle, timers,
        requests: [],
        landed: new Map(),
        nonces: new Map(),
        /** How many slots behind the tip the node that answers status requests is. */
        statusLag: 0n,
        /** Return an error to fail a request with it. */
        fail: () => undefined,
        onSend: () => {},
        tip: () => BASE_SLOT + BigInt(Math.floor(time / 400)),
        slotAt(commitment) {
            const tip = world.tip();
            return commitment === "finalized" ? tip - 32n : commitment === "confirmed" ? tip - 2n : tip;
        },
        heightOf: slot => BASE_HEIGHT + slot - BASE_SLOT,
        /** A height that is passed, at `confirmed`, a little after `ms` from the start. */
        lastValidAfter: ms => BASE_HEIGHT + BigInt(Math.floor(ms / 400)) - 2n,
        land(signature, err) { world.landed.set(signature, { slot: world.tip(), err: err === undefined ? null : err }); },
        count: method => world.requests.filter(request => request.method === method).length,
        times: method => world.requests.filter(request => request.method === method).map(request => request.at)
    };
    function pending(method, params, answer) {
        return { send: async options => {
            world.requests.push({ method, params, at: time, options });
            const error = world.fail(method, params);
            if (error) throw error;
            return answer();
        } };
    }
    world.rpc = {
        getSignatureStatuses: (signatures, config) => pending("getSignatureStatuses", [signatures, config], () => {
            const slot = world.tip() - world.statusLag;
            return { context: { slot }, value: signatures.map(signature => {
                const landing = world.landed.get(signature);
                if (landing === undefined || landing.slot > slot) return null;
                const depth = slot - landing.slot;
                return depth >= 32n ? { slot: landing.slot, confirmations: null, err: landing.err, confirmationStatus: "finalized" }
                    : { slot: landing.slot, confirmations: depth, err: landing.err, confirmationStatus: depth >= 2n ? "confirmed" : "processed" };
            }) };
        }),
        getEpochInfo: config => pending("getEpochInfo", [config], () => {
            const slot = world.slotAt(config && config.commitment ? config.commitment : "finalized");
            return { absoluteSlot: slot, blockHeight: world.heightOf(slot), epoch: 1n, slotIndex: 0n, slotsInEpoch: 432000n };
        }),
        getMultipleAccounts: (addresses, config) => pending("getMultipleAccounts", [addresses, config], () => ({
            context: { slot: world.slotAt(config.commitment) },
            value: addresses.map(address => {
                const nonce = world.nonces.get(address);
                // A string is a nonce; bytes are whatever the slice of some other account holds.
                return nonce == null ? null : { data: [base64.decode(typeof nonce === "string" ? base58.encode(nonce) : nonce), "base64"], executable: false,
                    lamports: 1447680n, owner: SYSTEM, space: 80n };
            })
        })),
        sendTransaction: (wire, config) => pending("sendTransaction", [wire, config], () => {
            world.onSend(wire, config);
            return "unused";
        }),
        getLatestBlockhash: config => pending("getLatestBlockhash", [config], () => {
            const slot = world.slotAt(config.commitment);
            return { context: { slot }, value: { blockhash: BLOCKHASH, lastValidBlockHeight: world.heightOf(slot) + 150n } };
        }),
        requestAirdrop: (address, lamports, config) => pending("requestAirdrop", [address, lamports, config], () => "airdrop-signature")
    };
    world.tracker = options => createArtemisConfirmationTracker(world.rpc, { clock, ...options });
    return world;
}
/** The state of a promise, read without waiting for it. */
function watchPromise(promise) {
    const seen = { state: "pending" };
    promise.then(value => { seen.state = "resolved"; seen.value = value; }, error => { seen.state = "rejected"; seen.error = error; });
    return seen;
}
const reasonIs = reason => error => error instanceof ArtemisConfirmationError && error.reason === reason;

test("a sent transaction is confirmed by polling, with no block height read and no subscription", async () => {
    const world = createWorld(), tracker = world.tracker();
    const transaction = await signed(1, { blockhash: BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(60000) });
    const signature = getArtemisKitTransactionSignature(transaction);
    world.onSend = () => world.land(signature);
    const result = watchPromise(tracker.sendAndConfirm(transaction));
    await world.advance(399);
    assert.equal(world.count("getSignatureStatuses"), 0, "the first poll waits one interval after a send");
    await world.advance(1);
    assert.equal(world.count("getSignatureStatuses"), 1);
    assert.equal(result.state, "pending", "processed is below the commitment asked for");
    await world.advance(400);
    assert.equal(result.state, "resolved");
    assert.deepEqual(result.value, { signature, status: "confirmed", slot: 1000n, confirmationStatus: "confirmed" });
    assert.equal(Object.isFrozen(result.value), true);
    assert.deepEqual(tracker.stats(), { pending: 0, statusRequests: 2, heightRequests: 0, accountRequests: 0, sendRequests: 1,
        resends: 0, unansweredSends: 0, notifications: 0, pollFailures: 0 });
    assert.equal(world.timers.size, 0, "an idle tracker holds no timer");
    // The transaction went out once, in base64, with preflight at the confirmation commitment.
    const [wire, config] = world.requests.find(request => request.method === "sendTransaction").params;
    assert.deepEqual(base64.encode(wire), encodeArtemisKitTransaction(transaction));
    assert.deepEqual(config, { encoding: "base64", preflightCommitment: "confirmed" });
});

test("send options pass through, and preflight is left at the node's default only for finalized", async () => {
    const world = createWorld(), tracker = world.tracker();
    const transaction = await signed(2, { blockhash: BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(60000) });
    const configs = () => world.requests.filter(request => request.method === "sendTransaction").map(request => request.params[1]);
    assert.equal(await tracker.send(transaction, { commitment: "processed", skipPreflight: true, maxRetries: 3n, minContextSlot: 9n }),
        getArtemisKitTransactionSignature(transaction));
    await tracker.send(transaction, { commitment: "finalized" });
    await tracker.send(transaction, { commitment: "finalized", preflightCommitment: "processed" });
    await tracker.send(transaction, { preflightCommitment: "processed" });
    assert.deepEqual(configs(), [
        { encoding: "base64", maxRetries: 3n, minContextSlot: 9n, preflightCommitment: "processed", skipPreflight: true },
        { encoding: "base64" },
        { encoding: "base64", preflightCommitment: "processed" },
        { encoding: "base64", preflightCommitment: "processed" }
    ]);
    assert.equal(tracker.stats().pending, 0, "send does not track");
    const controller = new AbortController();
    const sending = tracker.send(transaction, { abortSignal: controller.signal });
    await world.settle();
    assert.equal(world.requests.at(-1).options.abortSignal, controller.signal, "the caller's signal reaches the request");
    await sending;
});

test("every pending transaction is covered by one status request, in batches of 256", async () => {
    const world = createWorld(), tracker = world.tracker();
    const results = [];
    for (let i = 0; i < 300; i++) results.push(watchPromise(tracker.watch("signature-" + i, { timeoutMs: 5000 })));
    // The same signature watched twice is asked about once.
    results.push(watchPromise(tracker.watch("signature-0", { timeoutMs: 5000 })));
    await world.advance(0);
    assert.equal(world.count("getSignatureStatuses"), 2);
    assert.deepEqual(world.requests.map(request => request.params[0].length), [256, 44]);
    assert.equal(world.requests[0].params[1], undefined, "transaction history is not searched unless asked");
    for (let i = 0; i < 300; i += 2) world.land("signature-" + i);
    await world.advance(1200);
    assert.equal(results.filter(result => result.state === "resolved").length, 151);
    assert.equal(tracker.stats().pending, 150);
    const before = world.count("getSignatureStatuses");
    await world.advance(400);
    assert.equal(world.count("getSignatureStatuses") - before, 1, "what is left fits one request");
    await world.advance(5000);
    assert.equal(results.filter(result => result.state === "resolved" && result.value.status === "timeout").length, 150);
    assert.equal(world.count("getEpochInfo"), 0, "a signature without a lifetime needs no block height");

    const history = createWorld(), searching = history.tracker({ searchTransactionHistory: true });
    const old = watchPromise(searching.watch("old-signature"));
    await history.advance(0);
    assert.deepEqual(history.requests[0].params[1], { searchTransactionHistory: true });
    searching.close();
    await history.settle();
    assert.ok(reasonIs("closed")(old.error));
});

test("polling is quick while a transaction is new and backs off as it ages", async () => {
    const world = createWorld(), tracker = world.tracker();
    const result = watchPromise(tracker.watch("slow", { timeoutMs: 20000 }));
    await world.advance(20000);
    assert.equal(result.value.status, "timeout");
    assert.equal(result.value.timeoutMs, 20000);
    const times = world.times("getSignatureStatuses");
    assert.deepEqual(times.slice(0, 4), [0, 400, 800, 1200]);
    assert.deepEqual(times.filter(at => at >= 4000 && at < 12000).slice(0, 3), [4000, 4800, 5600]);
    assert.deepEqual(times.filter(at => at >= 12000), [12000, 14000, 16000, 18000]);
    // A newer transaction brings the pace back for everything pending.
    const again = createWorld(), second = again.tracker();
    second.watch("first", { timeoutMs: 30000 }).catch(() => {});
    await again.advance(15000);
    second.watch("second", { timeoutMs: 30000 }).catch(() => {});
    await again.advance(1000);
    assert.deepEqual(again.times("getSignatureStatuses").filter(at => at >= 15000), [15000, 15400, 15800]);
    second.close();
});

test("a failure is reported at the commitment asked for, with the node's error", async () => {
    const world = createWorld(), tracker = world.tracker();
    const err = { InstructionError: [0n, { Custom: 6001n }] };
    const confirmed = watchPromise(tracker.confirm("failing"));
    const processed = watchPromise(tracker.watch("failing", { commitment: "processed" }));
    const finalized = watchPromise(tracker.watch("failing", { commitment: "finalized", timeoutMs: 60000 }));
    world.land("failing", err);
    await world.advance(0);
    assert.deepEqual(processed.value, { signature: "failing", status: "failed", slot: 1000n, confirmationStatus: "processed", err });
    assert.equal(confirmed.state, "pending", "a failure in a block that may still be dropped is not final");
    await world.advance(800);
    assert.ok(reasonIs("failed")(confirmed.error));
    assert.deepEqual({ ...confirmed.error }, { name: "ArtemisConfirmationError", reason: "failed", signature: "failing", slot: 1000n, confirmationStatus: "confirmed", err });
    assert.equal(confirmed.error.message, "The transaction failed");
    assert.equal(finalized.state, "pending");
    await world.advance(14000);
    assert.equal(finalized.value.status, "failed");
    assert.equal(finalized.value.confirmationStatus, "finalized");
    // A status from a node that predates confirmationStatus: no confirmation count means rooted.
    const legacy = createWorld(), old = legacy.tracker();
    legacy.rpc.getSignatureStatuses = signatures => ({ send: async () => ({ context: { slot: 5n },
        value: signatures.map(() => ({ slot: 4n, confirmations: legacy.clock.now() < 400 ? 3n : null, err: null })) }) });
    const rooted = watchPromise(old.confirm("legacy"));
    await legacy.advance(0);
    assert.equal(rooted.state, "pending");
    await legacy.advance(400);
    assert.equal(rooted.value.confirmationStatus, "finalized");
});

test("a transaction that never lands is reported expired only once a node past its lifetime does not know it", async () => {
    const world = createWorld(), tracker = world.tracker({ resendIntervalMs: 0 });
    const lastValidBlockHeight = world.lastValidAfter(61000);
    const transaction = await signed(3, { blockhash: BLOCKHASH, lastValidBlockHeight });
    const result = watchPromise(tracker.sendAndWatch(transaction));
    await world.advance(61199);
    assert.equal(result.state, "pending", "the block after its last has not been confirmed yet");
    await world.advance(1);
    assert.equal(result.state, "resolved");
    assert.equal(result.value.status, "expired");
    assert.equal(result.value.lastValidBlockHeight, lastValidBlockHeight);
    assert.equal(result.value.blockHeight, lastValidBlockHeight + 1n);
    // The height is read when the blocks left could have been produced, not on every slot.
    assert.deepEqual(world.times("getEpochInfo"), [2000, 32000, 55040, 59840, 60800, 61200]);
    assert.deepEqual(world.requests.find(request => request.method === "getEpochInfo").params, [{ commitment: "confirmed" }]);
    assert.deepEqual(world.times("getSignatureStatuses").slice(-2), [60000, 61200], "the status that settles it is asked for at once");
    assert.equal(world.count("sendTransaction"), 1);
    assert.equal(world.timers.size, 0);
});

test("an answer from a node that has not reached the end of the lifetime does not expire a transaction", async () => {
    const world = createWorld(), tracker = world.tracker();
    world.statusLag = 40n;
    const result = watchPromise(tracker.watch("lagging", { lastValidBlockHeight: world.lastValidAfter(4000) }));
    await world.advance(8000);
    assert.equal(result.state, "pending", "the status node is sixteen seconds behind the height that was read");
    assert.ok(world.count("getEpochInfo") >= 2);
    // The node catches up and still has no record: now it is certain.
    world.statusLag = 0n;
    await world.advance(2000);
    assert.equal(result.value.status, "expired");
    // While it waits for that answer, a transaction whose lifetime is over is not sent again.
    const sending = createWorld(), sender = sending.tracker({ lifetimeCheckDelayMs: 0 });
    sending.statusLag = 40n;
    const unsettled = watchPromise(sender.sendAndWatch(await signed(30, { blockhash: BLOCKHASH, lastValidBlockHeight: sending.lastValidAfter(3000) })));
    await sending.advance(12000);
    assert.equal(unsettled.state, "pending");
    assert.deepEqual(sending.times("sendTransaction"), [0, 2000]);
    sender.close();
    await sending.settle();

    // The lagging node was hiding a transaction that had landed in time.
    const other = createWorld(), second = other.tracker();
    other.statusLag = 40n;
    const late = watchPromise(second.confirm("landed", { lastValidBlockHeight: other.lastValidAfter(4000) }));
    await other.advance(1200);
    other.land("landed");
    await other.advance(6800);
    assert.equal(late.state, "pending");
    other.statusLag = 0n;
    await other.advance(2000);
    assert.equal(late.value.status, "confirmed");
    assert.equal(late.value.slot, 1003n);
});

test("a transaction seen below the commitment when its lifetime ends is waited for, not expired", async () => {
    const world = createWorld(), tracker = world.tracker({ pollIntervalMs: 200, lifetimeCheckDelayMs: 0 });
    const result = watchPromise(tracker.watch("last-block", { commitment: "finalized", lastValidBlockHeight: world.lastValidAfter(2000) }));
    await world.advance(1600);
    world.land("last-block");
    await world.advance(6000);
    assert.equal(result.state, "pending", "confirmed, with the lifetime over, and finalized was asked for");
    assert.ok(world.times("getEpochInfo").length >= 1);
    const reads = world.count("getEpochInfo");
    await world.advance(10000);
    assert.equal(result.value.status, "confirmed");
    assert.equal(result.value.confirmationStatus, "finalized");
    assert.equal(world.count("getEpochInfo"), reads, "a lifetime that is over is not read again");

    // A block that is dropped takes its transaction with it: the signature becomes unknown again.
    const fork = createWorld(), second = fork.tracker({ lifetimeCheckDelayMs: 0 });
    const dropped = watchPromise(second.watch("dropped", { lastValidBlockHeight: fork.lastValidAfter(1200) }));
    fork.land("dropped");
    await fork.advance(400);
    assert.equal(dropped.state, "pending");
    fork.landed.delete("dropped");
    await fork.advance(2400);
    assert.equal(dropped.value.status, "expired");
});

test("one block height reading serves every lifetime, and a later transaction reuses it", async () => {
    const world = createWorld(), tracker = world.tracker();
    const results = [];
    for (let i = 0; i < 40; i++) {
        results.push(watchPromise(tracker.watch("many-" + i, { lastValidBlockHeight: world.lastValidAfter(3000 + i * 10) })));
    }
    await world.advance(6000);
    assert.equal(results.filter(result => result.state === "resolved" && result.value.status === "expired").length, 40);
    assert.ok(world.count("getEpochInfo") <= 5, "forty lifetimes are read with the requests of one: " + world.count("getEpochInfo"));
    // A lifetime already over by the reading held costs one status request and no height request.
    const reads = world.count("getEpochInfo"), polls = world.count("getSignatureStatuses");
    const stale = watchPromise(tracker.watch("stale", { lastValidBlockHeight: world.lastValidAfter(1000) }));
    await world.advance(0);
    assert.equal(stale.value.status, "expired");
    assert.equal(world.count("getEpochInfo"), reads);
    assert.equal(world.count("getSignatureStatuses"), polls + 1);
    // And one with plenty of blocks left is not read for until they could have run out.
    const fresh = watchPromise(tracker.watch("fresh", { lastValidBlockHeight: world.lastValidAfter(60000) }));
    await world.advance(15000);
    assert.equal(world.count("getEpochInfo"), reads);
    assert.equal(fresh.state, "pending");
    tracker.close();
    // The lifetime that ends first sets the next reading, whatever order they were added in.
    const mixed = createWorld(), second = mixed.tracker();
    const short = watchPromise(second.watch("short", { lastValidBlockHeight: mixed.lastValidAfter(6000) }));
    const long = watchPromise(second.watch("long", { lastValidBlockHeight: mixed.lastValidAfter(120000) }));
    await mixed.advance(8000);
    assert.equal(short.value.status, "expired");
    assert.deepEqual(mixed.times("getEpochInfo"), [2000, 5200, 5840, 6240, 6640]);
    assert.equal(long.state, "pending");
    second.close();
});

test("a transaction is resent while it is unknown and its lifetime is open", async () => {
    const world = createWorld(), tracker = world.tracker();
    const transaction = await signed(4, { blockhash: BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(60000) });
    const signature = getArtemisKitTransactionSignature(transaction);
    // The node drops the first three copies and takes the fourth.
    let copies = 0;
    world.onSend = () => { if (++copies === 4) world.land(signature); };
    let limited = false;
    world.fail = method => {
        if (method !== "sendTransaction" || copies !== 2 || limited) return undefined;
        limited = true;
        return new Error("rate limited");
    };
    const result = watchPromise(tracker.sendAndConfirm(transaction));
    await world.advance(10000);
    assert.equal(result.value.status, "confirmed");
    const sends = world.requests.filter(request => request.method === "sendTransaction");
    assert.deepEqual(sends.map(request => request.at), [0, 2000, 4000, 6000, 8000],
        "a resend that fails is not held against the transaction, and resending stops once the node knows it");
    assert.deepEqual(sends[1].params, [sends[0].params[0], { encoding: "base64", maxRetries: 0n, skipPreflight: true }]);
    assert.equal(tracker.stats().resends, 4);
    assert.equal(tracker.stats().sendRequests, 1);

    // Once the node knows the signature, resending stops, and it resumes if the block is dropped.
    const fork = createWorld(), second = fork.tracker();
    const other = await signed(5, { blockhash: BLOCKHASH, lastValidBlockHeight: fork.lastValidAfter(60000) });
    const otherSignature = getArtemisKitTransactionSignature(other);
    const watching = watchPromise(second.sendAndWatch(other, { commitment: "finalized" }));
    fork.land(otherSignature);
    await fork.advance(6000);
    assert.equal(fork.count("sendTransaction"), 1);
    fork.landed.delete(otherSignature);
    await fork.advance(4000);
    assert.ok(fork.count("sendTransaction") >= 2);
    // After the lifetime is over nothing more is sent.
    await fork.advance(52000);
    assert.equal(watching.value.status, "expired");
    const sent = fork.count("sendTransaction");
    await fork.advance(10000);
    assert.equal(fork.count("sendTransaction"), sent);

    // With resending off, the transaction goes out once.
    const quiet = createWorld(), third = quiet.tracker({ resendIntervalMs: 0 });
    third.sendAndWatch(await signed(6, { blockhash: BLOCKHASH, lastValidBlockHeight: quiet.lastValidAfter(60000) })).catch(() => {});
    await quiet.advance(10000);
    assert.equal(quiet.count("sendTransaction"), 1);
    third.close();
});

test("a send whose reply is lost keeps the transaction tracked, and a refusal by the node is thrown", async () => {
    const lost = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    const http = status => Object.assign(new Error("RPC HTTP status " + status), { name: "ArtemisRpcHttpError", status });
    const kitHttp = statusCode => Object.assign(new Error("HTTP error (" + statusCode + ")"), { name: "SolanaError", context: { __code: 8100002, statusCode } });
    for (const failure of [lost, http(500), http(503), http(408), http(429), kitHttp(429), kitHttp(502), "a string was thrown"]) {
        const world = createWorld(), tracker = world.tracker();
        const transaction = await signed(7, { blockhash: BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(60000) });
        const signature = getArtemisKitTransactionSignature(transaction);
        // The node took the transaction and the reply never arrived.
        world.fail = method => {
            if (method !== "sendTransaction" || world.count("sendTransaction") > 1) return undefined;
            world.land(signature);
            return failure;
        };
        const result = watchPromise(tracker.sendAndConfirm(transaction));
        await world.advance(1200);
        assert.equal(result.state, "resolved", String(failure));
        assert.equal(result.value.status, "confirmed");
        assert.equal(tracker.stats().unansweredSends, 1);
    }
    const preflight = Object.assign(new Error("Transaction simulation failed"), { name: "ArtemisRpcError", code: -32002,
        data: { err: { InstructionError: [0n, { Custom: 1n }] } } });
    const kitRefused = Object.assign(new Error("Transaction simulation failed"), { name: "SolanaError", context: { __code: -32002 } });
    for (const failure of [preflight, http(400), http(403), http(404), kitHttp(401), kitRefused]) {
        const world = createWorld(), tracker = world.tracker();
        const transaction = await signed(8, { blockhash: BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(60000) });
        world.fail = method => method === "sendTransaction" ? failure : undefined;
        await assert.rejects(tracker.sendAndConfirm(transaction), error => error === failure);
        assert.equal(tracker.stats().pending, 0);
        assert.equal(world.timers.size, 0);
    }
    // Without resending there is nothing to make up for a lost send, so it is thrown.
    const world = createWorld(), tracker = world.tracker({ resendIntervalMs: 0 });
    const transaction = await signed(9, { blockhash: BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(60000) });
    world.fail = method => method === "sendTransaction" ? lost : undefined;
    await assert.rejects(tracker.sendAndConfirm(transaction), error => error === lost);
    // Sending without confirming reports every failure.
    await assert.rejects(world.tracker().send(transaction), error => error === lost);
    // An abort during the send is the caller's, and is thrown as it is.
    const controller = new AbortController(), reason = new Error("stop");
    world.fail = method => { if (method === "sendTransaction") { controller.abort(reason); return lost; } };
    await assert.rejects(world.tracker().sendAndConfirm(transaction, { abortSignal: controller.signal }), error => error === lost);
});

test("a node that gives no answer does not settle anything, and the wait resumes when it answers", async () => {
    const world = createWorld(), tracker = world.tracker();
    let down = true;
    world.fail = () => down ? new TypeError("fetch failed") : undefined;
    const result = watchPromise(tracker.watch("patient", { lastValidBlockHeight: world.lastValidAfter(8000) }));
    await world.advance(30000);
    assert.equal(result.state, "pending", "no answer is not an answer");
    // Requests are spaced further apart while the node is down.
    assert.deepEqual(world.times("getSignatureStatuses"), [0, 800, 2400, 8800, 16800, 24800]);
    assert.equal(tracker.stats().pollFailures, world.requests.length);
    down = false;
    await world.advance(8000);
    assert.equal(result.value.status, "expired");

    // After a minute without an answer, or the time asked for, the wait ends as unreachable: nothing is known.
    const limited = createWorld(), second = limited.tracker({ unreachableAfterMs: 10000 });
    const cause = new TypeError("fetch failed");
    limited.fail = () => cause;
    const stopped = watchPromise(second.confirm("unreachable"));
    await limited.advance(9999);
    assert.equal(stopped.state, "pending");
    await limited.advance(1);
    assert.ok(reasonIs("unreachable")(stopped.error));
    assert.equal(stopped.error.cause, cause);
    assert.equal(stopped.error.message, "The node could not be asked about the transaction");
    assert.deepEqual(limited.times("getSignatureStatuses"), [0, 800, 2400, 5600]);
    assert.equal(limited.timers.size, 0);
    const byDefault = createWorld(), third = byDefault.tracker();
    byDefault.fail = () => cause;
    const minute = watchPromise(third.watch("minute", { lastValidBlockHeight: byDefault.lastValidAfter(200000) }));
    await byDefault.advance(59999);
    assert.equal(minute.state, "pending");
    await byDefault.advance(1);
    assert.equal(minute.value.status, "unreachable");
    // An answer in between starts the count again.
    const flaky = createWorld(), fourth = flaky.tracker({ unreachableAfterMs: 10000 });
    flaky.fail = () => flaky.clock.now() >= 5000 && flaky.clock.now() < 6000 ? undefined : cause;
    const recovering = watchPromise(fourth.watch("flaky", { timeoutMs: 40000 }));
    await flaky.advance(16399);
    assert.equal(recovering.state, "pending", "one answer at 5.6 seconds, and none from 6.4 seconds on");
    await flaky.advance(1);
    assert.equal(recovering.value.status, "unreachable");

    // Only the block height cannot be read: a wait that needs it ends, and one that does not goes on.
    const partial = createWorld(), fifth = partial.tracker({ unreachableAfterMs: 10000 });
    partial.fail = method => method === "getEpochInfo" ? cause : undefined;
    const needsHeight = watchPromise(fifth.watch("needs-height", { lastValidBlockHeight: partial.lastValidAfter(60000) }));
    const needsNone = watchPromise(fifth.watch("needs-none", { timeoutMs: 40000 }));
    await partial.advance(11999);
    assert.equal(needsHeight.state, "pending", "the first height request fails two seconds in");
    await partial.advance(1);
    assert.equal(needsHeight.value.status, "unreachable");
    assert.equal(needsNone.state, "pending");
    assert.deepEqual(partial.times("getEpochInfo"), [2000, 6000, 10000], "a height that cannot be read is asked for again after a pause");
    partial.land("needs-none");
    await partial.advance(2800);
    assert.equal(needsNone.value.status, "confirmed");
    // The same for a nonce account that cannot be read.
    const blind = createWorld(), sixth = blind.tracker({ unreachableAfterMs: 5000 });
    blind.fail = method => method === "getMultipleAccounts" ? cause : undefined;
    const needsNonce = watchPromise(sixth.watch("needs-nonce", { nonce: { nonce: nonceText(1), nonceAccountAddress: nonceAccount } }));
    await blind.advance(6999);
    assert.equal(needsNonce.state, "pending");
    await blind.advance(1);
    assert.equal(needsNonce.value.status, "unreachable");
    // A lifetime already found over needs no further height, so a height outage does not end its wait.
    const settled = createWorld(), eighth = settled.tracker({ unreachableAfterMs: 5000 });
    settled.statusLag = 200n;
    const over = watchPromise(eighth.watch("over", { lastValidBlockHeight: settled.lastValidAfter(1000) }));
    await settled.advance(3000);
    assert.equal(over.state, "pending", "the height read at two seconds is past the lifetime, and the status node is behind it");
    settled.fail = method => method === "getEpochInfo" ? cause : undefined;
    const open = watchPromise(eighth.watch("open", { lastValidBlockHeight: settled.lastValidAfter(200000) }));
    await settled.advance(35000);
    assert.equal(open.value.status, "unreachable");
    assert.equal(over.state, "pending");
    settled.statusLag = 0n;
    await settled.advance(2000);
    assert.equal(over.value.status, "expired");
    // A height request that fails once and then answers is not an outage.
    const brief = createWorld(), ninth = brief.tracker({ unreachableAfterMs: 5000 });
    let heightFailures = 0;
    brief.fail = method => method === "getEpochInfo" && heightFailures++ === 0 ? cause : undefined;
    const steady = watchPromise(ninth.watch("steady", { lastValidBlockHeight: brief.lastValidAfter(200000) }));
    await brief.advance(20000);
    assert.equal(steady.state, "pending");
    brief.land("steady");
    await brief.advance(3000);
    assert.equal(steady.value.status, "confirmed");
    // With no limit the wait outlasts any outage.
    const endless = createWorld(), seventh = endless.tracker({ unreachableAfterMs: Infinity });
    endless.fail = () => cause;
    const waiting = watchPromise(seventh.watch("endless", { lastValidBlockHeight: endless.lastValidAfter(8000) }));
    await endless.advance(600000);
    assert.equal(waiting.state, "pending");
    endless.fail = () => undefined;
    await endless.advance(8000);
    assert.equal(waiting.value.status, "expired");
});

test("a signature with no lifetime is waited for as long as Kit waits, or as long as asked", async () => {
    const world = createWorld(), tracker = world.tracker();
    const confirmed = watchPromise(tracker.confirm("a"));
    const processed = watchPromise(tracker.watch("b", { commitment: "processed" }));
    const custom = watchPromise(tracker.watch("c", { timeoutMs: 1500 }));
    // The largest u64 is how a transaction says it has no last valid block height.
    const unbounded = watchPromise(tracker.watch("d", { lastValidBlockHeight: 0xffffffffffffffffn }));
    await world.advance(1499);
    assert.equal(custom.state, "pending");
    await world.advance(1);
    assert.deepEqual(custom.value, { signature: "c", status: "timeout", timeoutMs: 1500 });
    await world.advance(28500);
    assert.equal(processed.value.status, "timeout");
    assert.equal(confirmed.state, "pending");
    await world.advance(30000);
    assert.ok(reasonIs("timeout")(confirmed.error));
    assert.equal(confirmed.error.timeoutMs, 60000);
    assert.equal(unbounded.value.status, "timeout");
    assert.equal(world.count("getEpochInfo"), 0);
    // A transaction added later does not push back a time limit that is already set.
    const crowded = createWorld(), busy = crowded.tracker();
    const quick = watchPromise(busy.watch("quick", { timeoutMs: 150 }));
    await crowded.advance(10);
    busy.sendAndWatch(await signed(40, { blockhash: BLOCKHASH, lastValidBlockHeight: crowded.lastValidAfter(60000) })).catch(() => {});
    await crowded.advance(140);
    assert.equal(quick.value.status, "timeout");
    busy.close();
    // A lifetime and a time limit can both apply; the first to end decides.
    const both = watchPromise(tracker.watch("e", { lastValidBlockHeight: world.lastValidAfter(200000), timeoutMs: 3000 }));
    await world.advance(3000);
    assert.equal(both.value.status, "timeout");
});

test("a durable nonce transaction ends when its nonce has moved on and the node does not know it", async () => {
    const world = createWorld(), tracker = world.tracker();
    world.nonces.set(nonceAccount, nonceText(1));
    const lifetime = { nonce: nonceText(1), nonceAccountAddress: nonceAccount };
    const transaction = await signArtemisKitTransactionMessage(nonceMessage(10, nonceText(1)));
    assert.deepEqual(transaction.lifetimeConstraint, lifetime);
    const signature = getArtemisKitTransactionSignature(transaction);
    const result = watchPromise(tracker.sendAndWatch(transaction));
    await world.advance(9000);
    assert.equal(result.state, "pending", "the nonce is unchanged");
    assert.equal(world.count("getEpochInfo"), 0, "a nonce lifetime has no block height");
    assert.deepEqual(world.times("getMultipleAccounts"), [2000, 4000, 6000, 8000]);
    assert.deepEqual(world.requests.find(request => request.method === "getMultipleAccounts").params,
        [[nonceAccount], { commitment: "confirmed", dataSlice: { length: 32, offset: 40 }, encoding: "base64" }]);
    // Another transaction consumed the nonce.
    world.nonces.set(nonceAccount, nonceText(2));
    await world.advance(1000);
    assert.deepEqual(result.value, { signature, status: "nonce-invalid", nonceAccountAddress: nonceAccount, expectedNonce: nonceText(1),
        actualNonce: nonceText(2) });
    assert.equal(world.times("getSignatureStatuses").at(-1), 9600, "a status newer than the slot of the reading settles it with no further request");

    // The nonce moved because this transaction landed: that is a confirmation.
    const own = createWorld(), second = own.tracker();
    own.nonces.set(nonceAccount, nonceText(1));
    const landing = watchPromise(second.confirm("own", { nonce: lifetime, commitment: "finalized" }));
    await own.advance(3000);
    own.land("own");
    own.nonces.set(nonceAccount, nonceText(3));
    await own.advance(6000);
    assert.equal(landing.state, "pending", "known to the node, and not yet finalized");
    await own.advance(8000);
    assert.equal(landing.value.status, "confirmed");

    // An account that is gone, or that is too short to be a nonce account, cannot carry the nonce.
    for (const present of [null, undefined, new Uint8Array(10).fill(3)]) {
        const gone = createWorld(), third = gone.tracker();
        if (present !== undefined) gone.nonces.set(nonceAccount, present);
        const missing = watchPromise(third.confirm("gone", { nonce: lifetime }));
        await gone.advance(2400);
        assert.ok(reasonIs("nonce-invalid")(missing.error));
        assert.equal(missing.error.actualNonce, null);
        assert.equal(missing.error.message, "The transaction's nonce is no longer valid");
    }
    // Two transactions on one nonce account are read with one address.
    const shared = createWorld(), fourth = shared.tracker();
    shared.nonces.set(nonceAccount, nonceText(1));
    fourth.watch("one", { nonce: lifetime }).catch(() => {});
    fourth.watch("two", { nonce: lifetime }).catch(() => {});
    await shared.advance(2000);
    assert.deepEqual(shared.requests.find(request => request.method === "getMultipleAccounts").params[0], [nonceAccount]);
    fourth.close();
    // Many nonce accounts are read a hundred to a request.
    const wide = createWorld(), fifth = wide.tracker();
    for (let i = 0; i < 101; i++) {
        const bytes = new Uint8Array(32).fill(200);
        bytes[0] = i;
        const address = encodeArtemisAddress(bytes);
        wide.nonces.set(address, nonceText(1));
        fifth.watch("wide-" + i, { nonce: { nonce: nonceText(1), nonceAccountAddress: address } }).catch(() => {});
    }
    await wide.advance(2000);
    assert.deepEqual(wide.requests.filter(request => request.method === "getMultipleAccounts").map(request => request.params[0].length), [100, 1]);
    fifth.close();
    // The nonce is read on its own schedule, not only when a status request happens to be due.
    const paced = createWorld(), sixth = paced.tracker({ lifetimeCheckDelayMs: 1000 });
    paced.nonces.set(nonceAccount, nonceText(1));
    sixth.watch("paced", { nonce: lifetime }).catch(() => {});
    await paced.advance(5500);
    assert.deepEqual(paced.times("getMultipleAccounts"), [1000, 3000, 5000]);
    sixth.close();
});

test("a subscription shortens the wait, and its loss costs nothing", async () => {
    function createSession() {
        const session = { leases: [], subscribe(method, params, options) {
            const lease = { method, params, signal: options.signal, queue: [], waiting: null, closed: false,
                push(value) { if (lease.waiting) { lease.waiting({ done: false, value }); lease.waiting = null; } else lease.queue.push(value); },
                fail(error) { lease.error = error; if (lease.waiting) lease.waiting(Promise.reject(error)); },
                [Symbol.asyncIterator]() { return lease; },
                next() {
                    if (lease.error) return Promise.reject(lease.error);
                    if (lease.queue.length) return Promise.resolve({ done: false, value: lease.queue.shift() });
                    return new Promise(resolve => { lease.waiting = resolve; });
                },
                return() { lease.closed = true; return Promise.resolve({ done: true, value: undefined }); }
            };
            session.leases.push(lease);
            return lease;
        } };
        return session;
    }
    const world = createWorld(), session = createSession(), tracker = world.tracker({ subscriptions: session });
    const transaction = await signed(11, { blockhash: BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(60000) });
    const signature = getArtemisKitTransactionSignature(transaction);
    const result = watchPromise(tracker.sendAndConfirm(transaction));
    await world.advance(900);
    assert.equal(world.count("getSignatureStatuses"), 0, "with a subscription the poll is only a safety net");
    const [lease] = session.leases;
    assert.equal(lease.method, "signatureSubscribe");
    assert.deepEqual(lease.params, [signature, { commitment: "confirmed" }]);
    lease.push({ context: { slot: 1001n }, value: "receivedSignature" });
    await world.settle();
    assert.equal(result.state, "pending", "a received notice is not a status");
    lease.push({ context: { slot: 1002n }, value: { err: null } });
    await world.settle();
    assert.deepEqual(result.value, { signature, status: "confirmed", slot: 1002n, confirmationStatus: "confirmed" });
    assert.equal(lease.signal.aborted, true, "the subscription is released");
    assert.equal(lease.closed, true);
    assert.equal(tracker.stats().notifications, 1);
    assert.equal(world.count("getSignatureStatuses"), 0);
    assert.equal(world.timers.size, 0);

    // A failure arrives the same way.
    const err = { InstructionError: [1n, "ProgramFailedToComplete"] };
    const failing = watchPromise(tracker.watch("failing", { timeoutMs: 9000 }));
    await world.advance(0);
    session.leases[1].push({ context: { slot: 1005n }, value: { err } });
    await world.settle();
    assert.deepEqual(failing.value, { signature: "failing", status: "failed", slot: 1005n, confirmationStatus: "confirmed", err });

    // A subscription that fails, or that cannot be opened, leaves the poll to do the work.
    const from = world.clock.now();
    const silent = watchPromise(tracker.confirm("silent", { timeoutMs: 9000 }));
    await world.advance(0);
    session.leases[2].fail(new Error("disconnected"));
    session.subscribe = () => { throw new Error("session-limit"); };
    const refused = watchPromise(tracker.confirm("refused", { timeoutMs: 9000 }));
    world.land("silent");
    world.land("refused");
    await world.advance(2800);
    assert.equal(silent.value.status, "confirmed");
    assert.equal(refused.value.status, "confirmed");
    assert.equal(tracker.stats().notifications, 2);
    assert.deepEqual(world.times("getSignatureStatuses"), [from, from + 100, from + 2100],
        "waits started one after another share a request, and the safety net polls at the slow pace");

    // Kit's rpcSubscriptions is taken in its own calling shape.
    const kit = createWorld(), kitSession = createSession(), calls = [];
    const rpcSubscriptions = { signatureNotifications: (target, config) => ({ subscribe: async options => {
        calls.push([target, config]);
        return kitSession.subscribe("signatureSubscribe", [target, config], { signal: options.abortSignal });
    } }) };
    const kitTracker = kit.tracker({ subscriptions: rpcSubscriptions, commitment: "processed" });
    const viaKit = watchPromise(kitTracker.confirm("kit-shaped", { timeoutMs: 9000 }));
    await kit.advance(0);
    assert.deepEqual(calls, [["kit-shaped", { commitment: "processed" }]]);
    kitSession.leases[0].push({ context: { slot: 1000n }, value: { err: null } });
    await kit.settle();
    assert.equal(viaKit.value.confirmationStatus, "processed");
    assert.equal(kitSession.leases[0].signal.aborted, true);
});

test("an abort ends one wait, and closing the tracker ends them all", async () => {
    const world = createWorld(), tracker = world.tracker();
    const controller = new AbortController(), reason = new Error("navigated away");
    const aborted = watchPromise(tracker.confirm("aborted", { abortSignal: controller.signal, timeoutMs: 9000 }));
    const kept = watchPromise(tracker.confirm("kept", { timeoutMs: 9000 }));
    await world.advance(400);
    controller.abort(reason);
    await world.settle();
    assert.equal(aborted.error, reason);
    assert.equal(tracker.stats().pending, 1);
    world.land("kept");
    await world.advance(1200);
    assert.equal(kept.value.status, "confirmed");
    assert.equal(world.timers.size, 0);
    // A signal that is already aborted never starts a wait, and never sends.
    await assert.rejects(tracker.confirm("late", { abortSignal: controller.signal }), error => error === reason);
    const transaction = await signed(12, { blockhash: BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(60000) });
    await assert.rejects(tracker.sendAndConfirm(transaction, { abortSignal: controller.signal }), error => error === reason);
    assert.equal(world.count("sendTransaction"), 0);
    const plain = AbortSignal.abort();
    await assert.rejects(tracker.watch("plain", { abortSignal: plain }), error => error === plain.reason);

    // A wait that ends between requests leaves no request behind for the next one to inherit.
    const idle = createWorld(), resting = idle.tracker();
    const gone = new AbortController();
    resting.watch("gone", { abortSignal: gone.signal, timeoutMs: 9000 }).catch(() => {});
    await idle.advance(100);
    gone.abort();
    await idle.advance(1000);
    resting.sendAndWatch(await signed(13, { blockhash: BLOCKHASH, lastValidBlockHeight: idle.lastValidAfter(60000) })).catch(() => {});
    await idle.advance(400);
    assert.deepEqual(idle.times("getSignatureStatuses"), [0, 1500]);
    resting.close();

    const waiting = watchPromise(tracker.watch("open", { timeoutMs: 9000 }));
    await world.advance(400);
    tracker.close();
    tracker.close();
    await world.settle();
    assert.ok(reasonIs("closed")(waiting.error));
    assert.equal(world.timers.size, 0);
    await assert.rejects(tracker.watch("after"), reasonIs("closed"));
    await assert.rejects(tracker.sendAndConfirm(transaction), reasonIs("closed"));
    await assert.rejects(tracker.send(transaction), reasonIs("closed"));
    await assert.rejects(tracker.airdrop({ recipientAddress: destination, lamports: 1n }), reasonIs("closed"));
    assert.equal(world.count("requestAirdrop"), 0, "a closed tracker does not ask the faucet");
    const before = world.requests.length;
    await world.advance(5000);
    assert.equal(world.requests.length, before, "a closed tracker asks nothing");
});

test("what cannot be tracked is refused before anything is sent", async () => {
    const world = createWorld(), tracker = world.tracker();
    const unsigned = { messageBytes: Uint8Array.of(1, 0, 0), signatures: { [payer.address]: null } };
    await assert.rejects(tracker.sendAndConfirm(unsigned), reasonIs("invalid"));
    await assert.rejects(tracker.send(unsigned), reasonIs("invalid"));
    await assert.rejects(tracker.confirm(unsigned), reasonIs("invalid"));
    // The signature of another signer does not name the transaction.
    const cosigned = { messageBytes: Uint8Array.of(2, 0, 0), signatures: { [payer.address]: null, [destination]: new Uint8Array(64).fill(1) } };
    await assert.rejects(tracker.confirm(cosigned), reasonIs("invalid"));
    await assert.rejects(tracker.sendAndConfirm(cosigned), reasonIs("invalid"));
    await assert.rejects(tracker.confirm(42), reasonIs("invalid"));
    await assert.rejects(tracker.confirm("x", { commitment: "recent" }), reasonIs("invalid"));
    await assert.rejects(tracker.confirm("x", { commitment: "toString" }), reasonIs("invalid"));
    await assert.rejects(tracker.confirm("x", { lastValidBlockHeight: 10 }), reasonIs("invalid"));
    await assert.rejects(tracker.confirm("x", { timeoutMs: -1 }), reasonIs("invalid"));
    await assert.rejects(tracker.confirm("x", { nonce: { nonce: nonceText(1) } }), reasonIs("invalid"));
    await assert.rejects(tracker.airdrop(), reasonIs("invalid"));
    const { requestAirdrop, ...mainnet } = world.rpc;
    await assert.rejects(createArtemisConfirmationTracker(mainnet).airdrop({ recipientAddress: destination, lamports: 1n }), reasonIs("invalid"));
    assert.equal(typeof requestAirdrop, "function");
    assert.throws(() => world.tracker({ unreachableAfterMs: -1 }), reasonIs("invalid"));
    assert.throws(() => createArtemisConfirmationTracker(), reasonIs("invalid"));
    assert.throws(() => createArtemisConfirmationTracker({}), reasonIs("invalid"));
    assert.throws(() => world.tracker({ commitment: "max" }), reasonIs("invalid"));
    assert.throws(() => world.tracker({ pollIntervalMs: 0 }), reasonIs("invalid"));
    assert.throws(() => world.tracker({ resendIntervalMs: Infinity }), reasonIs("invalid"));
    assert.equal(world.requests.length, 0);
    assert.equal(tracker.stats().pending, 0);
    assert.equal(world.timers.size, 0);
    // The tracker's default commitment is used where a call gives none.
    const processed = world.tracker({ commitment: "processed" });
    const result = watchPromise(processed.confirm("default"));
    world.land("default");
    await world.advance(0);
    assert.equal(result.value.confirmationStatus, "processed");
});

test("an airdrop resolves with its signature once confirmed", async () => {
    const world = createWorld(), tracker = world.tracker();
    world.fail = method => { if (method === "requestAirdrop") world.land("airdrop-signature"); };
    const result = watchPromise(tracker.airdrop({ recipientAddress: destination, lamports: 5000n, commitment: "processed" }));
    await world.advance(400);
    assert.equal(result.value, "airdrop-signature");
    assert.deepEqual(world.requests[0].params, [destination, 5000n, { commitment: "processed" }]);
    // One that never arrives ends with a timeout, as Kit's does.
    const empty = createWorld(), second = empty.tracker();
    const dry = watchPromise(second.airdrop({ recipientAddress: destination, lamports: 1n }));
    await empty.advance(60400);
    assert.ok(reasonIs("timeout")(dry.error));
    assert.equal(dry.error.signature, "airdrop-signature");
});

test("a plan is signed, sent and confirmed by the sender, on one tracker and one blockhash", async () => {
    const world = createWorld(), tracker = world.tracker();
    const landing = new Map();
    world.onSend = wire => world.land(landing.get(wire));
    const execute = createArtemisTransactionMessageSender({
        rpc: world.rpc, tracker, clock: world.clock,
        signTransactionMessage: async (message, config) => {
            const transaction = await signArtemisKitTransactionMessage(message, config);
            landing.set(base64.decode(encodeArtemisKitTransaction(transaction)), getArtemisKitTransactionSignature(transaction));
            return transaction;
        }
    });
    const steps = [];
    for (let i = 0; i < 40; i++) steps.push(transferMessage(100 + i).instructions[0]);
    const plan = planArtemisTransactions(artemisParallelPlan(steps), {
        createTransactionMessage: () => ({ version: 0, feePayer: payer, instructions: [] }) });
    const run = watchPromise(createArtemisTransactionPlanExecutor({ executeTransactionMessage: execute })(plan));
    await world.advance(1200);
    assert.equal(run.state, "resolved", run.error && run.error.message);
    const singles = run.value.kind === "single" ? [run.value] : run.value.plans;
    assert.ok(singles.length >= 2, "the plan holds several transactions");
    for (const single of singles) {
        assert.equal(single.status, "successful");
        assert.equal(single.context.signature, landing.get([...landing.keys()].find(wire => landing.get(wire) === single.context.signature)));
        assert.equal(single.context.confirmationStatus, "confirmed");
        assert.equal(single.context.slot, 1000n);
    }
    assert.equal(world.count("getLatestBlockhash"), 1, "transactions sent together share a blockhash");
    assert.deepEqual(world.requests.find(request => request.method === "getLatestBlockhash").params, [{ commitment: "confirmed" }]);
    assert.equal(world.count("sendTransaction"), singles.length);
    assert.equal(tracker.stats().sendRequests, singles.length, "through the tracker the sender was given");
    assert.equal(world.count("getSignatureStatuses"), 2, "and each status request covers them all");
    assert.equal(world.count("getEpochInfo"), 0);
    // A blockhash is reused for five seconds and then fetched again.
    await world.advance(3000);
    const again = watchPromise(execute({}, transferMessage(900), {}));
    await world.advance(1200);
    assert.equal(again.value.confirmationStatus, "confirmed");
    assert.equal(world.count("getLatestBlockhash"), 1);
    await world.advance(1000);
    const later = watchPromise(execute({}, transferMessage(901)));
    await world.advance(1200);
    assert.equal(later.state, "resolved");
    assert.equal(world.count("getLatestBlockhash"), 2);
    // The sender's commitment is the one it waits for and the one its blockhash is read at.
    const rooted = createWorld();
    let rootedSignature;
    rooted.onSend = () => rooted.land(rootedSignature);
    const patient = createArtemisTransactionMessageSender({ rpc: rooted.rpc, clock: rooted.clock, commitment: "finalized",
        signTransactionMessage: async message => {
            const transaction = await signArtemisKitTransactionMessage(message);
            rootedSignature = getArtemisKitTransactionSignature(transaction);
            return transaction;
        } });
    const final = watchPromise(patient({}, transferMessage(950)));
    await rooted.advance(12000);
    assert.equal(final.state, "pending", "confirmed, and finalized was asked for");
    await rooted.advance(4000);
    assert.equal(final.value.confirmationStatus, "finalized");
    assert.deepEqual(rooted.requests.find(request => request.method === "getLatestBlockhash").params, [{ commitment: "finalized" }]);
});

test("the sender records the signature before it sends, and a failure names the transaction", async () => {
    const world = createWorld();
    const err = { InstructionError: [0n, { Custom: 1n }] };
    const signatures = [];
    let prepared = 0;
    world.onSend = () => world.land(signatures.at(-1), err);
    const execute = createArtemisTransactionMessageSender({
        rpc: world.rpc, clock: world.clock, skipPreflight: true, maxRetries: 0n,
        prepareTransactionMessage: (message, config) => {
            assert.equal(message.lifetimeConstraint.blockhash, BLOCKHASH, "the hook sees the message with its lifetime");
            assert.ok("abortSignal" in config);
            prepared++;
            return { ...message, instructions: [...message.instructions, transferMessage(1).instructions[0]] };
        },
        signTransactionMessage: async message => {
            assert.equal(message.instructions.length, 2, "what the hook returns is what is signed");
            const transaction = await signArtemisKitTransactionMessage(message);
            signatures.push(getArtemisKitTransactionSignature(transaction));
            return transaction;
        }
    });
    const executor = createArtemisTransactionPlanExecutor({ executeTransactionMessage: execute });
    const run = watchPromise(executor(transferMessage(500)));
    await world.advance(1600);
    assert.ok(run.error instanceof ArtemisPlanError, String(run.error));
    assert.equal(prepared, 1);
    const failure = run.error.result;
    assert.equal(failure.status, "failed");
    assert.equal(failure.context.signature, signatures[0], "what was written to the context is kept");
    assert.ok(reasonIs("failed")(failure.error));
    assert.deepEqual(failure.error.err, err);
    assert.deepEqual(world.requests.find(request => request.method === "sendTransaction").params[1],
        { encoding: "base64", maxRetries: 0n, preflightCommitment: "confirmed", skipPreflight: true });

    // A message that already has a lifetime keeps it, and no blockhash is fetched for it.
    const fixed = createWorld();
    const lastValidBlockHeight = fixed.lastValidAfter(3000);
    const own = createArtemisTransactionMessageSender({ rpc: fixed.rpc, clock: fixed.clock, signTransactionMessage: signArtemisKitTransactionMessage });
    const context = {};
    const expired = watchPromise(own(context, transferMessage(501, { blockhash: BLOCKHASH, lastValidBlockHeight }), {}));
    await fixed.advance(6000);
    assert.ok(reasonIs("expired")(expired.error));
    assert.equal(expired.error.lastValidBlockHeight, lastValidBlockHeight);
    assert.equal(expired.error.signature, context.signature);
    assert.equal(fixed.count("getLatestBlockhash"), 0);
    // After an expiry the next message is given a new blockhash, whatever the age of the cached one.
    const first = watchPromise(own({}, transferMessage(502)));
    await fixed.advance(100);
    assert.equal(fixed.count("getLatestBlockhash"), 1);
    const second = watchPromise(own({}, transferMessage(503, { blockhash: BLOCKHASH, lastValidBlockHeight })));
    await fixed.advance(1000);
    assert.ok(reasonIs("expired")(second.error));
    const third = watchPromise(own({}, transferMessage(504)));
    await fixed.advance(100);
    assert.equal(fixed.count("getLatestBlockhash"), 2);
    // A blockhash request that fails is not kept either.
    fixed.fail = method => method === "getLatestBlockhash" ? new Error("down") : undefined;
    await fixed.advance(6000);
    await assert.rejects(own({}, transferMessage(505)), /down/);
    fixed.fail = () => undefined;
    const fourth = watchPromise(own({}, transferMessage(506)));
    await fixed.advance(100);
    assert.equal(fixed.count("getLatestBlockhash"), 4);
    for (const pending of [first, third, fourth]) assert.equal(pending.state, "pending");
});

test("a wallet that signs and sends for itself is followed by its signature", async () => {
    const world = createWorld();
    const sendingSigner = { address: payer.address, signAndSendTransactions: async transactions => transactions.map(() => {
        world.land(nonceText(21));
        return new Uint8Array(32).fill(21);
    }) };
    const execute = createArtemisTransactionMessageSender({
        rpc: world.rpc, clock: world.clock, commitment: "processed",
        signAndSendTransactionMessage: async message => {
            assert.equal(typeof message.lifetimeConstraint.lastValidBlockHeight, "bigint");
            world.land("wallet-signature");
            return "wallet-signature";
        }
    });
    const context = {};
    const result = watchPromise(execute(context, transferMessage(600), {}));
    await world.advance(0);
    assert.deepEqual(result.value, { signature: "wallet-signature", slot: 1000n, confirmationStatus: "processed" });
    assert.equal(context.signature, "wallet-signature");
    assert.equal(world.count("sendTransaction"), 0, "the wallet sent it");
    // Signature bytes, as Artemis and Kit sending signers return them, are read as Base58.
    const bytes = new Uint8Array(64).fill(5);
    const viaBytes = createArtemisTransactionMessageSender({ rpc: world.rpc, clock: world.clock, timeoutMs: 3000,
        signAndSendTransactionMessage: async () => bytes });
    const waiting = watchPromise(viaBytes({}, nonceMessage(601, nonceText(1))));
    world.nonces.set(nonceAccount, nonceText(1));
    await world.advance(2999);
    assert.equal(waiting.state, "pending");
    assert.equal(world.count("getMultipleAccounts"), 1, "the message's nonce is watched");
    await world.advance(1);
    assert.ok(reasonIs("timeout")(waiting.error), "the sender's time limit applies beside the lifetime");
    assert.equal(waiting.error.signature, base58.decode(bytes));
    // What the wallet sent never lands: the message's own last valid block height ends the wait.
    const lost = createWorld();
    const wallet = createArtemisTransactionMessageSender({ rpc: lost.rpc, clock: lost.clock, signAndSendTransactionMessage: async () => "never-landed" });
    const lastValidBlockHeight = lost.lastValidAfter(3000);
    const never = watchPromise(wallet({}, transferMessage(602, { blockhash: BLOCKHASH, lastValidBlockHeight })));
    await lost.advance(6000);
    assert.ok(reasonIs("expired")(never.error));
    assert.equal(never.error.lastValidBlockHeight, lastValidBlockHeight);
    // An abort given to the sender ends the wait it started.
    const controller = new AbortController(), reason = new Error("left the screen");
    const leaving = watchPromise(wallet({}, transferMessage(603), { abortSignal: controller.signal }));
    await lost.advance(800);
    controller.abort(reason);
    await lost.settle();
    assert.equal(leaving.error, reason);
    assert.equal(lost.timers.size, 0);
    assert.equal(typeof signAndSendArtemisKitTransactionMessage, "function");
    assert.equal(typeof sendingSigner.signAndSendTransactions, "function");

    assert.throws(() => createArtemisTransactionMessageSender(), reasonIs("invalid"));
    assert.throws(() => createArtemisTransactionMessageSender({ rpc: world.rpc }), reasonIs("invalid"));
    assert.throws(() => createArtemisTransactionMessageSender({ rpc: world.rpc, signTransactionMessage() {}, signAndSendTransactionMessage() {} }),
        reasonIs("invalid"));
    assert.throws(() => createArtemisTransactionMessageSender({ signTransactionMessage() {} }), reasonIs("invalid"));
    assert.throws(() => createArtemisTransactionMessageSender({ rpc: { getSignatureStatuses() {} }, signTransactionMessage() {} }), reasonIs("invalid"));
    assert.throws(() => createArtemisTransactionMessageSender({ rpc: world.rpc, signTransactionMessage() {}, commitment: "max" }), reasonIs("invalid"));
    assert.throws(() => createArtemisTransactionMessageSender({ rpc: world.rpc, signTransactionMessage() {}, blockhashMaxAgeMs: -1 }), reasonIs("invalid"));
});

test("with real timers a wait resolves and leaves nothing running", async () => {
    const world = createWorld();
    const tracker = createArtemisConfirmationTracker(world.rpc, { pollIntervalMs: 5 });
    world.land("real");
    const result = await tracker.confirm("real", { commitment: "processed" });
    assert.equal(result.status, "confirmed");
    const pending = tracker.watch("never", { timeoutMs: 40 });
    assert.equal((await pending).status, "timeout");
    assert.equal(tracker.stats().pending, 0);
});

test("a signal with no reason, as React Native's has none, ends a wait with an abort error and releases a subscription", () => withLegacyAbort(async Controller => {
    const world = createWorld(), tracker = world.tracker();
    const controller = new Controller();
    const aborted = watchPromise(tracker.confirm("aborted", { abortSignal: controller.signal, timeoutMs: 9000 }));
    const kept = watchPromise(tracker.confirm("kept", { timeoutMs: 9000 }));
    await world.advance(400);
    controller.abort(new Error("dropped by the platform"));
    await world.settle();
    assert.ok(isAbortError(aborted.error));
    assert.equal(tracker.stats().pending, 1);
    world.land("kept");
    await world.advance(1200);
    assert.equal(kept.value.status, "confirmed");
    // Already aborted: no wait starts and nothing is sent.
    await assert.rejects(tracker.confirm("late", { abortSignal: controller.signal }), isAbortError);
    const transaction = await signed(12, { blockhash: BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(60000) });
    await assert.rejects(tracker.sendAndConfirm(transaction, { abortSignal: controller.signal }), isAbortError);
    await assert.rejects(tracker.sendAndWatch(transaction, { abortSignal: controller.signal }), isAbortError);
    assert.equal(world.count("sendTransaction"), 0);
    assert.equal(world.timers.size, 0);

    // The tracker's own controller for a subscription is the platform's too: the lease is released when the wait ends.
    const leases = [];
    const subscriptions = { subscribe(method, params, options) {
        const lease = { signal: options.signal, [Symbol.asyncIterator]: () => ({
            next: () => new Promise((resolve, reject) => options.signal.addEventListener("abort", () => reject(new Error("released")), { once: true })),
            return: async () => ({ done: true, value: undefined }) }) };
        leases.push(lease);
        return lease;
    } };
    const live = createWorld(), listening = live.tracker({ subscriptions });
    const stopping = new Controller();
    const one = watchPromise(listening.confirm("one", { timeoutMs: 9000 }));
    const two = watchPromise(listening.confirm("two", { abortSignal: stopping.signal, timeoutMs: 9000 }));
    await live.advance(0);
    assert.deepEqual(leases.map(lease => lease.signal.aborted), [false, false]);
    stopping.abort();
    await live.settle();
    assert.ok(isAbortError(two.error));
    assert.deepEqual(leases.map(lease => lease.signal.aborted), [false, true]);
    live.land("one");
    await live.advance(2800);
    assert.equal(one.value.status, "confirmed");
    assert.deepEqual(leases.map(lease => lease.signal.aborted), [true, true]);
    assert.equal(live.timers.size, 0);
}));

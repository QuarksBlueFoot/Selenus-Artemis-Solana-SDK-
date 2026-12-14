"use strict";

const { encodeArtemisKitTransaction } = require("./kit-transaction-core.js");
const { createArtemisTextCodec } = require("./text-core.js");

// One tracker follows every transaction an application has in flight. The
// node is asked about all of them in one request, the block height is read
// only when a lifetime could have ended, and a transaction is reported as
// expired only after the node has answered, at a slot past the end of its
// lifetime, that it does not know the signature.
const LEVEL = { processed: 0, confirmed: 1, finalized: 2 };
// Where a lifetime is read. A processed reading may sit on a fork that is
// dropped, and a finalized one trails the cluster by a dozen seconds.
const LIFETIME_COMMITMENT = "confirmed";
// A block takes a slot, and a slot does not run much faster than this.
const SLOT_FLOOR_MS = 320;
const MAX_HEIGHT_WAIT_MS = 30000;
const STATUS_BATCH = 256;
const ACCOUNT_BATCH = 100;
// Nonce account data: version u32, state u32, authority, then the nonce.
const NONCE_OFFSET = 40;
const NO_HEIGHT = 0xffffffffffffffffn;
const SEND_OPTIONS = ["maxRetries", "minContextSlot", "preflightCommitment", "skipPreflight"];
const base64 = createArtemisTextCodec("base64");
const base58 = createArtemisTextCodec("base58", { maxBytes: 64 });

class ArtemisConfirmationError extends Error {
    constructor(reason, message, detail) {
        super(message);
        this.name = "ArtemisConfirmationError";
        this.reason = reason;
        if (detail) Object.assign(this, detail);
    }
}
function invalid(message) { return new ArtemisConfirmationError("invalid", message); }
function closedError() { return new ArtemisConfirmationError("closed", "The tracker is closed"); }
function isObject(value) { return value !== null && typeof value === "object"; }
function commitmentOf(value, fallback) {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== "string" || !Object.prototype.hasOwnProperty.call(LEVEL, value)) throw invalid("Unknown commitment: " + String(value));
    return value;
}
function interval(value, fallback, name, least) {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== "number" || !(value >= least) || value === Infinity) {
        throw invalid(name + " must be a number of milliseconds of at least " + least);
    }
    return value;
}
function abortReasonOf(signal) {
    return signal.reason === undefined ? Object.assign(new Error("The operation was aborted"), { name: "AbortError" }) : signal.reason;
}
function clockOf(clock) {
    if (clock !== undefined && clock !== null) return clock;
    const now = typeof performance === "object" && performance !== null && typeof performance.now === "function"
        ? () => performance.now() : () => Date.now();
    return { now, setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: id => clearTimeout(id) };
}
/** The identifier of a compiled transaction: the fee payer's signature as Base58 text. */
function signatureOf(transaction) {
    if (!isObject(transaction) || !isObject(transaction.signatures)) throw invalid("Expected a signature or a compiled transaction");
    for (const address in transaction.signatures) {
        const bytes = transaction.signatures[address];
        if (!(bytes instanceof Uint8Array) || bytes.length !== 64) break;
        return base58.decode(bytes);
    }
    throw invalid("The transaction is not signed by its fee payer");
}
function retryableStatus(status) { return status >= 500 || status === 408 || status === 429; }
// A reply in which the node refused the request. Anything else, such as a
// connection that dropped, leaves open whether the node took the transaction.
function refusedByNode(error) {
    if (!isObject(error)) return false;
    if (typeof error.status === "number") return !retryableStatus(error.status);
    if (error.name === "SolanaError") {
        return !(isObject(error.context) && typeof error.context.statusCode === "number" && retryableStatus(error.context.statusCode));
    }
    return error.name === "ArtemisRpcError";
}
function levelOf(status) {
    if (Object.prototype.hasOwnProperty.call(LEVEL, status.confirmationStatus)) return LEVEL[status.confirmationStatus];
    // A node that predates confirmationStatus: no confirmation count means rooted.
    return status.confirmations === null ? 2 : 0;
}
function blocksAsMs(blocks) {
    return Number(blocks > 1000n ? 1000n : blocks) * SLOT_FLOOR_MS;
}

/**
 * Follow transactions to a verdict over an RPC object in Kit's calling shape.
 * No subscription is needed; one given as `subscriptions` shortens the wait.
 */
function createArtemisConfirmationTracker(rpc, options) {
    if (!isObject(rpc) || typeof rpc.getSignatureStatuses !== "function") throw invalid("A tracker needs an RPC object");
    if (options === undefined || options === null) options = {};
    const defaultCommitment = commitmentOf(options.commitment, "confirmed");
    const subscriptions = options.subscriptions == null ? null : options.subscriptions;
    const pollMs = interval(options.pollIntervalMs, 400, "pollIntervalMs", 1);
    const maxPollMs = Math.max(pollMs, interval(options.maxPollIntervalMs, 2000, "maxPollIntervalMs", 1));
    const resendMs = interval(options.resendIntervalMs, 2000, "resendIntervalMs", 0);
    const lifetimeDelayMs = interval(options.lifetimeCheckDelayMs, 2000, "lifetimeCheckDelayMs", 0);
    const unreachableMs = options.unreachableAfterMs === Infinity ? Infinity
        : interval(options.unreachableAfterMs, 60000, "unreachableAfterMs", 0);
    const searchHistory = options.searchTransactionHistory === true;
    const clock = clockOf(options.clock);
    const firstPollAfterSendMs = subscriptions === null ? pollMs : maxPollMs;

    const entries = new Set();
    const counters = { statusRequests: 0, heightRequests: 0, accountRequests: 0, sendRequests: 0, resends: 0,
        unansweredSends: 0, notifications: 0, pollFailures: 0 };
    let timer = null, timerAt = Infinity, running = false, closed = false;
    let failures = 0, newestAt = 0, nextStatusAt = Infinity, nextNonceAt = Infinity, heightHoldUntil = 0, lastError;
    let lastStatusAt = -Infinity;
    // When each kind of request began to fail, with no answer since.
    const failing = { status: null, height: null, nonce: null };
    // Set when a lifetime has just been found over: the status that settles it is asked for at once.
    let urgent = false;
    // The newest block height read, the slot it was read at, and when.
    let reading = null;

    function finish(entry, outcome, error) {
        if (entry.done) return;
        entry.done = true;
        entries.delete(entry);
        if (entry.release !== null) entry.release();
        if (entries.size === 0 && !running) {
            if (timer !== null) { clock.clearTimeout(timer); timer = null; timerAt = Infinity; }
            nextStatusAt = nextNonceAt = Infinity;
        }
        if (error !== undefined) entry.reject(error);
        else entry.resolve(Object.freeze({ signature: entry.signature, ...outcome }));
    }
    function landed(entry, err, confirmationStatus, slot) {
        finish(entry, err == null ? { status: "confirmed", slot, confirmationStatus }
            : { status: "failed", slot, confirmationStatus, err });
    }
    // The lifetime is over as of `entry.deadSlot`. A node that has seen that
    // slot and has no record of the signature settles it.
    function endIfUnknown(entry) {
        if (entry.deadSlot !== null && entry.unknownSlot >= entry.deadSlot) finish(entry, entry.dead);
    }
    function endLifetime(entry, slot, dead) {
        entry.deadSlot = slot;
        entry.dead = dead;
        endIfUnknown(entry);
        if (!entry.done) urgent = true;
    }
    function wake(at) {
        if (closed || running) return;
        if (timer !== null) {
            if (at >= timerAt) return;
            clock.clearTimeout(timer);
        }
        timerAt = at;
        timer = clock.setTimeout(tick, Math.max(0, at - clock.now()));
    }
    function backoff(ms) {
        return failures === 0 ? ms : Math.min(maxPollMs * 4, ms * 2 ** Math.min(failures, 4));
    }
    function statusInterval(time) {
        const base = subscriptions === null ? pollMs : maxPollMs, age = time - newestAt;
        return backoff(age < 4000 ? base : age < 12000 ? Math.min(maxPollMs, base * 2) : maxPollMs);
    }
    // When the block height is next worth reading: no sooner than the blocks
    // left of the shortest lifetime could have been produced.
    function heightDue() {
        let due = Infinity;
        for (const entry of entries) {
            if (entry.lastValid === null || entry.deadSlot !== null) continue;
            // Most transactions land before a first reading is worth its request.
            let at = entry.addedAt + lifetimeDelayMs;
            if (reading !== null) {
                const wait = Math.max(pollMs, Math.min(MAX_HEIGHT_WAIT_MS, blocksAsMs(entry.lastValid - reading.height)));
                if (reading.at + wait > at) at = reading.at + wait;
            }
            if (at < due) due = at;
        }
        return due < heightHoldUntil ? heightHoldUntil : due;
    }
    function failed(kind, error) {
        failures++;
        counters.pollFailures++;
        lastError = error;
        if (failing[kind] === null) failing[kind] = clock.now();
    }
    // What a wait still needs from the node, and for how long the node has not given it.
    function unansweredSince(entry) {
        if (failing.status !== null) return failing.status;
        if (entry.deadSlot !== null) return null;
        return entry.lastValid !== null ? failing.height : entry.nonce !== null ? failing.nonce : null;
    }
    async function pollStatuses() {
        const signatures = [], listed = new Set();
        for (const entry of entries) {
            if (!listed.has(entry.signature)) { listed.add(entry.signature); signatures.push(entry.signature); }
        }
        const requests = [];
        for (let at = 0; at < signatures.length; at += STATUS_BATCH) {
            const batch = signatures.slice(at, at + STATUS_BATCH);
            counters.statusRequests++;
            requests.push(Promise.resolve().then(() => rpc.getSignatureStatuses(batch,
                searchHistory ? { searchTransactionHistory: true } : undefined).send()).then(response => ({ batch, response })));
        }
        const settled = await Promise.allSettled(requests);
        let ok = true;
        const found = new Map();
        for (const result of settled) {
            if (result.status === "rejected") { ok = false; failed("status", result.reason); continue; }
            const { batch, response } = result.value;
            for (let i = 0; i < batch.length; i++) found.set(batch[i], { status: response.value[i], slot: response.context.slot });
        }
        if (ok) { failures = 0; failing.status = null; }
        for (const entry of Array.from(entries)) {
            const answer = found.get(entry.signature);
            if (answer === undefined) continue;
            const status = answer.status;
            if (status == null) {
                entry.seen = false;
                if (answer.slot > entry.unknownSlot) entry.unknownSlot = answer.slot;
                endIfUnknown(entry);
            } else {
                // Known to the node, if not yet at the commitment asked for. A failure is
                // reported at that commitment too: below it the block may still be dropped.
                entry.seen = true;
                entry.unknownSlot = -1n;
                const level = levelOf(status);
                if (level >= entry.level) landed(entry, status.err, level === 2 ? "finalized" : level === 1 ? "confirmed" : "processed", status.slot);
            }
        }
    }
    async function readHeight() {
        counters.heightRequests++;
        let info;
        try {
            info = await rpc.getEpochInfo({ commitment: LIFETIME_COMMITMENT }).send();
        } catch (error) {
            failed("height", error);
            heightHoldUntil = clock.now() + backoff(maxPollMs);
            return;
        }
        failing.height = null;
        reading = { height: BigInt(info.blockHeight), slot: BigInt(info.absoluteSlot), at: clock.now() };
        for (const entry of Array.from(entries)) {
            if (entry.lastValid === null || entry.deadSlot !== null || reading.height <= entry.lastValid) continue;
            endLifetime(entry, reading.slot, { status: "expired", lastValidBlockHeight: entry.lastValid, blockHeight: reading.height });
        }
    }
    async function readNonces() {
        const addresses = [], listed = new Set();
        for (const entry of entries) {
            if (entry.nonce === null || entry.deadSlot !== null) continue;
            if (!listed.has(entry.nonce.address)) { listed.add(entry.nonce.address); addresses.push(entry.nonce.address); }
        }
        const values = new Map();
        let ok = true;
        for (let at = 0; at < addresses.length; at += ACCOUNT_BATCH) {
            const batch = addresses.slice(at, at + ACCOUNT_BATCH);
            counters.accountRequests++;
            let response;
            try {
                response = await rpc.getMultipleAccounts(batch,
                    { commitment: LIFETIME_COMMITMENT, dataSlice: { length: 32, offset: NONCE_OFFSET }, encoding: "base64" }).send();
            } catch (error) { ok = false; failed("nonce", error); continue; }
            for (let i = 0; i < batch.length; i++) {
                const account = response.value[i];
                let value = null;
                if (account != null) {
                    const bytes = base64.encode(account.data[0]);
                    if (bytes.length === 32) value = base58.decode(bytes);
                }
                values.set(batch[i], { value, slot: BigInt(response.context.slot) });
            }
        }
        if (ok) failing.nonce = null;
        for (const entry of Array.from(entries)) {
            if (entry.nonce === null || entry.deadSlot !== null) continue;
            const read = values.get(entry.nonce.address);
            if (read === undefined || read.value === entry.nonce.value) continue;
            // The nonce moved on: by this transaction, or by another in its place.
            endLifetime(entry, read.slot, { status: "nonce-invalid", nonceAccountAddress: entry.nonce.address,
                expectedNonce: entry.nonce.value, actualNonce: read.value });
        }
    }
    function resend(entry, time) {
        entry.nextResend = time + resendMs;
        counters.resends++;
        // The same bytes carry the same signature, so a node that holds them ignores these.
        Promise.resolve().then(() => rpc.sendTransaction(entry.wire, { encoding: "base64", maxRetries: 0n, skipPreflight: true }).send())
            .catch(() => {});
    }
    function resending(entry) { return entry.wire !== null && !entry.seen && entry.deadSlot === null; }
    async function tick() {
        timer = null;
        timerAt = Infinity;
        if (running || closed) return;
        running = true;
        try {
            const time = clock.now();
            const work = [];
            for (const entry of Array.from(entries)) {
                if (entry.deadline !== null && time >= entry.deadline) {
                    finish(entry, { status: "timeout", timeoutMs: entry.timeoutMs });
                    continue;
                }
                if (resending(entry) && time >= entry.nextResend) resend(entry, time);
            }
            if (entries.size > 0 && time >= nextStatusAt) {
                nextStatusAt = Infinity;
                lastStatusAt = time;
                work.push(pollStatuses());
            }
            if (time >= heightDue()) work.push(readHeight());
            if (time >= nextNonceAt) {
                nextNonceAt = time + backoff(maxPollMs);
                work.push(readNonces());
            }
            await Promise.all(work);
            const now = clock.now();
            for (const entry of Array.from(entries)) {
                const since = unansweredSince(entry);
                if (since !== null && now - since >= unreachableMs) finish(entry, { status: "unreachable", cause: lastError });
            }
        } finally {
            running = false;
            if (entries.size === 0) {
                nextStatusAt = nextNonceAt = Infinity;
                // An outage is measured while something waits on the node, not across idle time.
                failures = 0;
                failing.status = failing.height = failing.nonce = null;
            } else if (!closed) {
                const time = clock.now();
                if (urgent) nextStatusAt = time;
                else if (nextStatusAt === Infinity) nextStatusAt = time + statusInterval(time);
                let due = Math.min(nextStatusAt, heightDue());
                for (const entry of entries) {
                    if (entry.deadline !== null && entry.deadline < due) due = entry.deadline;
                    if (resending(entry) && entry.nextResend < due) due = entry.nextResend;
                    if (entry.nonce !== null && entry.deadSlot === null && nextNonceAt < due) due = nextNonceAt;
                    const since = unansweredSince(entry);
                    if (since !== null && since + unreachableMs < due) due = since + unreachableMs;
                }
                wake(due);
            }
            urgent = false;
        }
    }

    // An Artemis subscription session or pool, or Kit's rpcSubscriptions.
    async function notificationsOf(entry, signal) {
        const config = { commitment: entry.commitment };
        if (typeof subscriptions.signatureNotifications === "function") {
            return subscriptions.signatureNotifications(entry.signature, config).subscribe({ abortSignal: signal });
        }
        return subscriptions.subscribe("signatureSubscribe", [entry.signature, config], { signal });
    }
    function listen(entry) {
        const controller = new AbortController();
        entry.release = () => controller.abort();
        (async () => {
            try {
                for await (const notification of await notificationsOf(entry, controller.signal)) {
                    if (!isObject(notification) || !isObject(notification.value)) continue;
                    counters.notifications++;
                    landed(entry, notification.value.err, entry.commitment, notification.context.slot);
                    return;
                }
            } catch { /* A subscription that fails costs nothing: the next poll covers it. */ }
        })();
    }
    function track(target, config, wire, firstPollMs) {
        return new Promise((resolve, reject) => {
            if (closed) throw closedError();
            if (config === undefined || config === null) config = {};
            let signature, lifetime;
            if (typeof target === "string") signature = target;
            else { signature = signatureOf(target); lifetime = target.lifetimeConstraint; }
            const commitment = commitmentOf(config.commitment, defaultCommitment);
            let lastValid = config.lastValidBlockHeight;
            if (lastValid === undefined && isObject(lifetime)) lastValid = lifetime.lastValidBlockHeight;
            if (lastValid !== undefined && lastValid !== null && typeof lastValid !== "bigint") {
                throw invalid("lastValidBlockHeight must be a bigint");
            }
            if (lastValid === undefined || lastValid === NO_HEIGHT) lastValid = null;
            let nonce = null;
            const given = config.nonce !== undefined ? config.nonce : isObject(lifetime) && typeof lifetime.nonce === "string" ? lifetime : null;
            if (given !== null) {
                if (!isObject(given) || typeof given.nonce !== "string" || typeof given.nonceAccountAddress !== "string") {
                    throw invalid("A nonce lifetime needs nonce and nonceAccountAddress");
                }
                nonce = { address: given.nonceAccountAddress, value: given.nonce };
                lastValid = null;
            }
            // With no lifetime to watch, time is the only end, as in Kit: 30 seconds for processed, 60 otherwise.
            const timeoutMs = interval(config.timeoutMs,
                lastValid === null && nonce === null ? (commitment === "processed" ? 30000 : 60000) : null, "timeoutMs", 0);
            const signal = config.abortSignal;
            if (signal && signal.aborted) throw abortReasonOf(signal);
            const time = clock.now();
            const entry = { signature, commitment, level: LEVEL[commitment], lastValid, nonce, timeoutMs,
                deadline: timeoutMs === null ? null : time + timeoutMs, wire: resendMs > 0 ? wire : null, nextResend: time + resendMs,
                addedAt: time, seen: false, unknownSlot: -1n, deadSlot: null, dead: null, done: false, release: null, resolve, reject };
            if (signal) {
                const onAbort = () => finish(entry, null, abortReasonOf(signal));
                signal.addEventListener("abort", onAbort, { once: true });
                entry.resolve = value => { signal.removeEventListener("abort", onAbort); resolve(value); };
                entry.reject = error => { signal.removeEventListener("abort", onAbort); reject(error); };
            }
            // A height already read may show the lifetime is over, at no further cost.
            if (lastValid !== null && reading !== null && reading.height > lastValid) {
                entry.deadSlot = reading.slot;
                entry.dead = { status: "expired", lastValidBlockHeight: lastValid, blockHeight: reading.height };
            }
            entries.add(entry);
            newestAt = time;
            if (subscriptions !== null) listen(entry);
            // Waits that start one after another do not each bring a request of their own.
            const first = Math.max(time + firstPollMs, lastStatusAt + pollMs / 4);
            if (first < nextStatusAt) nextStatusAt = first;
            if (nonce !== null && time + lifetimeDelayMs < nextNonceAt) nextNonceAt = time + lifetimeDelayMs;
            wake(Math.min(nextStatusAt, entry.deadline === null ? Infinity : entry.deadline));
        });
    }
    function verdict(outcome) {
        if (outcome.status === "confirmed") return outcome;
        const text = outcome.status === "failed" ? "The transaction failed"
            : outcome.status === "expired" ? "The transaction's blockhash expired before it landed"
                : outcome.status === "nonce-invalid" ? "The transaction's nonce is no longer valid"
                    : outcome.status === "timeout" ? "The transaction was not confirmed in time"
                        : "The node could not be asked about the transaction";
        const { status, ...detail } = outcome;
        throw new ArtemisConfirmationError(status, text, detail);
    }
    async function submit(transaction, config, tolerant) {
        if (closed) throw closedError();
        if (config === undefined || config === null) config = {};
        const commitment = commitmentOf(config.commitment, defaultCommitment);
        signatureOf(transaction);
        const wire = base64.decode(encodeArtemisKitTransaction(transaction));
        const signal = config.abortSignal;
        if (signal && signal.aborted) throw abortReasonOf(signal);
        const sending = { encoding: "base64" };
        for (const name of SEND_OPTIONS) {
            if (config[name] !== undefined) sending[name] = config[name];
        }
        // Preflight at the node's default, finalized, would not know a blockhash taken at a lower commitment.
        if (sending.preflightCommitment === undefined && LEVEL[commitment] < 2) sending.preflightCommitment = commitment;
        counters.sendRequests++;
        try {
            await rpc.sendTransaction(wire, sending).send({ abortSignal: signal });
        } catch (error) {
            // A lost reply is not a refusal: the transaction may be on its way.
            if (!tolerant || resendMs === 0 || refusedByNode(error) || (signal && signal.aborted)) throw error;
            counters.unansweredSends++;
        }
        return wire;
    }

    return Object.freeze({
        /** How a transaction ended, as a value: confirmed, failed, expired, nonce-invalid, timeout or unreachable. */
        watch(target, config) { return track(target, config, null, 0); },
        /** Resolve once the transaction is confirmed, and throw an ArtemisConfirmationError for any other ending. */
        confirm(target, config) { return track(target, config, null, 0).then(verdict); },
        /** Send a signed transaction and return its signature without waiting for it. */
        async send(transaction, config) {
            await submit(transaction, config, false);
            return signatureOf(transaction);
        },
        /** Send a signed transaction, keep resending it while it can land, and resolve once it is confirmed. */
        async sendAndConfirm(transaction, config) {
            return verdict(await track(transaction, config, await submit(transaction, config, true), firstPollAfterSendMs));
        },
        /** As sendAndConfirm, with the ending as a value. */
        async sendAndWatch(transaction, config) {
            return track(transaction, config, await submit(transaction, config, true), firstPollAfterSendMs);
        },
        /** Ask the cluster's faucet for lamports and resolve with the signature once it is confirmed. */
        async airdrop(config) {
            if (closed) throw closedError();
            if (!isObject(config)) throw invalid("An airdrop needs recipientAddress and lamports");
            if (typeof rpc.requestAirdrop !== "function") throw invalid("This RPC has no faucet");
            const commitment = commitmentOf(config.commitment, defaultCommitment);
            const signature = await rpc.requestAirdrop(config.recipientAddress, config.lamports, { commitment })
                .send({ abortSignal: config.abortSignal });
            verdict(await track(signature, { abortSignal: config.abortSignal, commitment, timeoutMs: config.timeoutMs }, null,
                firstPollAfterSendMs));
            return signature;
        },
        stats() { return Object.freeze({ pending: entries.size, ...counters }); },
        /** Stop the tracker. What is still pending is rejected with the reason `closed`. */
        close() {
            closed = true;
            // The last wait to end takes the timer with it.
            for (const entry of Array.from(entries)) finish(entry, null, closedError());
        }
    });
}

/**
 * The function a transaction plan executor needs: give a planned message a
 * lifetime, sign it, send it and follow it to confirmation. Messages running
 * at once share one tracker and, within `blockhashMaxAgeMs`, one blockhash.
 */
function createArtemisTransactionMessageSender(config) {
    if (!isObject(config)) throw invalid("A sender needs a configuration");
    const sign = config.signTransactionMessage, signAndSend = config.signAndSendTransactionMessage;
    if ((typeof sign === "function") === (typeof signAndSend === "function")) {
        throw invalid("A sender needs signTransactionMessage or signAndSendTransactionMessage, and not both");
    }
    const rpc = config.rpc;
    if (!isObject(rpc) || typeof rpc.getLatestBlockhash !== "function") throw invalid("A sender needs an RPC object");
    const commitment = commitmentOf(config.commitment, "confirmed");
    const clock = clockOf(config.clock);
    const tracker = config.tracker == null ? createArtemisConfirmationTracker(rpc, { clock: config.clock }) : config.tracker;
    const prepare = config.prepareTransactionMessage;
    const maxAge = interval(config.blockhashMaxAgeMs, 5000, "blockhashMaxAgeMs", 0);
    const timeoutMs = interval(config.timeoutMs, undefined, "timeoutMs", 0);
    let cached = null;
    function latestBlockhash() {
        const time = clock.now();
        if (cached === null || time - cached.at > maxAge) {
            const request = Promise.resolve().then(() => rpc.getLatestBlockhash({ commitment }).send()).then(response => Object.freeze(
                { blockhash: response.value.blockhash, lastValidBlockHeight: response.value.lastValidBlockHeight }));
            const entry = cached = { at: time, request };
            request.catch(() => { if (cached === entry) cached = null; });
        }
        return cached.request;
    }
    return async function executeTransactionMessage(context, message, options) {
        const abortSignal = options == null ? undefined : options.abortSignal;
        let prepared = message;
        if (prepared.lifetimeConstraint == null) {
            prepared = Object.freeze({ ...prepared, lifetimeConstraint: await latestBlockhash() });
        }
        if (typeof prepare === "function") prepared = await prepare(prepared, { abortSignal });
        const lifetime = prepared.lifetimeConstraint;
        const watching = { abortSignal, commitment, timeoutMs };
        if (isObject(lifetime)) {
            if (typeof lifetime.nonce === "string") watching.nonce = lifetime;
            else if (typeof lifetime.lastValidBlockHeight === "bigint") watching.lastValidBlockHeight = lifetime.lastValidBlockHeight;
        }
        let confirmation;
        try {
            if (signAndSend !== undefined) {
                // A wallet that sends for itself returns the signature, as text or as its 64 bytes.
                const sent = await signAndSend(prepared, { abortSignal });
                const signature = context.signature = typeof sent === "string" ? sent : base58.decode(sent);
                confirmation = await tracker.confirm(signature, watching);
            } else {
                const transaction = await sign(prepared, { abortSignal });
                context.signature = signatureOf(transaction);
                for (const name of SEND_OPTIONS) {
                    if (config[name] !== undefined) watching[name] = config[name];
                }
                confirmation = await tracker.sendAndConfirm(transaction, watching);
            }
        } catch (error) {
            // The next message must not be given a blockhash that has just run out.
            if (error instanceof ArtemisConfirmationError && error.reason === "expired") cached = null;
            throw error;
        }
        return { signature: confirmation.signature, slot: confirmation.slot, confirmationStatus: confirmation.confirmationStatus };
    };
}

module.exports = { createArtemisConfirmationTracker, createArtemisTransactionMessageSender, ArtemisConfirmationError };

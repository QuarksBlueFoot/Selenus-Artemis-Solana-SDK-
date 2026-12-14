"use strict";

const { compileArtemisKitTransaction, encodeArtemisKitTransaction } = require("./kit-transaction-core.js");
const { createArtemisTextCodec } = require("./text-core.js");

const BUDGET = "ComputeBudget111111111111111111111111111111";
const MAX_UNITS = 1_400_000, MAX_LOADED = 64 * 1024 * 1024;
const base64 = createArtemisTextCodec("base64");

class ArtemisResourceError extends Error {
    constructor(reason, message, response) {
        super(message);
        this.name = "ArtemisResourceError";
        this.reason = reason;
        if (response) {
            this.slot = response.context?.slot;
            this.simulation = response.value;
            if (response.value?.err != null) this.cause = response.value.err;
        }
    }
}

function abortReason(signal) {
    return signal.reason === undefined ? Object.assign(new Error("The operation was aborted"), { name: "AbortError" }) : signal.reason;
}

// Remember the budget instruction's position through the simulation. In particular,
// appending a limit can never displace a durable nonce advance at index zero.
function budget(message) {
    if (!message || !Array.isArray(message.instructions)) throw new TypeError("Expected a transaction message");
    if (message.version === 1) {
        return { v1: true, units: message.config?.computeUnitLimit, loaded: message.config?.loadedAccountsDataSizeLimit };
    }
    if (message.version !== 0 && message.version !== "legacy") throw new RangeError("Unsupported transaction version");
    let index = -1, units;
    for (let i = 0; i < message.instructions.length; i++) {
        const ix = message.instructions[i];
        if (ix.programAddress !== BUDGET || ix.data?.[0] !== 2) continue;
        if (index !== -1 || ix.data.length !== 5) {
            throw new ArtemisResourceError("invalid-budget", "Duplicate or malformed compute unit limit");
        }
        index = i;
        const b = ix.data;
        units = (b[1] | b[2] << 8 | b[3] << 16 | b[4] << 24) >>> 0;
    }
    return { v1: false, index, units };
}

function update(message, current, units, loaded) {
    if (units === current.units && loaded === current.loaded) return message;
    if (current.v1) {
        const config = Object.freeze({ ...message.config, computeUnitLimit: units, loadedAccountsDataSizeLimit: loaded });
        return Object.freeze({ ...message, config });
    }
    const data = Uint8Array.of(2, units, units >>> 8, units >>> 16, units >>> 24);
    const instructions = message.instructions.slice();
    instructions[current.index === -1 ? instructions.length : current.index] = Object.freeze({ programAddress: BUDGET, data });
    return Object.freeze({ ...message, instructions: Object.freeze(instructions) });
}

/** Reserve the exact bytes that filling in missing limits will occupy in the plan. */
function reserveArtemisResourceLimits(message) {
    const current = budget(message);
    return update(message, current, current.units ?? 0, current.v1 ? current.loaded ?? 0 : undefined);
}

function simulationWire(message, current) {
    const probe = update(message, current, MAX_UNITS, current.v1 ? MAX_LOADED : undefined);
    const tx = compileArtemisKitTransaction(probe);
    const nonce = tx.lifetimeConstraint?.nonce !== undefined;
    if (!nonce && message.lifetimeConstraint?.nonce !== undefined) {
        throw new ArtemisResourceError("invalid-nonce", "A durable nonce requires an advance as the first instruction");
    }
    const wire = encodeArtemisKitTransaction(tx);
    if (wire.length > (current.v1 ? 4096 : 1232)) {
        throw new ArtemisResourceError("too-large", "The transaction with its resource limits needs " + wire.length + " bytes");
    }
    return { encoded: base64.decode(wire), replaceRecentBlockhash: !nonce };
}

function limits(response, v1) {
    const value = response?.value;
    if (value?.err != null) throw new ArtemisResourceError("simulation", "The simulated transaction failed", response);
    if (!value || value.err !== null) throw new ArtemisResourceError("invalid-response", "Expected a simulation result", response);
    const units = value.unitsConsumed, loaded = value.loadedAccountsDataSize;
    if (units == null) throw new ArtemisResourceError("missing-units", "The node did not report compute units", response);
    if ((typeof units !== "bigint" && !Number.isSafeInteger(units)) || units < 0) {
        throw new ArtemisResourceError("invalid-response", "Invalid compute unit count", response);
    }
    const computeUnitLimit = units > 0xffffffff ? 0xffffffff : Number(units);
    if (loaded == null) {
        if (v1) throw new ArtemisResourceError("missing-size", "Version 1 requires the loaded account data size", response);
        return { computeUnitLimit };
    }
    if (!Number.isSafeInteger(loaded) || loaded < 0 || loaded > 0xffffffff) {
        throw new ArtemisResourceError("invalid-response", "Invalid loaded account data size", response);
    }
    return { computeUnitLimit, loadedAccountsDataSizeLimit: loaded };
}

// An RPC host may ignore its signal. Stop waiting promptly and leave a handler
// on the outstanding request so a late failure is observed.
function send(request, abortSignal) {
    if (!abortSignal) return request.send({ abortSignal });
    if (abortSignal.aborted) throw abortReason(abortSignal);
    return new Promise((resolve, reject) => {
        const stop = () => reject(abortReason(abortSignal));
        abortSignal.addEventListener("abort", stop, { once: true });
        const release = () => abortSignal.removeEventListener("abort", stop);
        try {
            Promise.resolve(request.send({ abortSignal })).then(
                result => { release(); resolve(result); },
                error => { release(); reject(error); }
            );
        } catch (error) { release(); reject(error); }
    });
}

function createArtemisResourceEstimator({ rpc, computeMarginBps = 0, loadedAccountsMarginBytes = 0 }) {
    if (typeof rpc?.simulateTransaction !== "function") throw new TypeError("Expected an RPC with simulateTransaction");
    if (!Number.isSafeInteger(computeMarginBps) || computeMarginBps < 0 || computeMarginBps > 1_000_000 ||
        !Number.isSafeInteger(loadedAccountsMarginBytes) || loadedAccountsMarginBytes < 0 || loadedAccountsMarginBytes > MAX_LOADED) {
        throw new RangeError("Invalid resource margin");
    }

    async function simulate(message, current, options) {
        const { abortSignal, commitment, minContextSlot } = options ?? {};
        if (abortSignal?.aborted) throw abortReason(abortSignal);
        const { encoded, replaceRecentBlockhash } = simulationWire(message, current);
        const config = { encoding: "base64", sigVerify: false, replaceRecentBlockhash };
        if (commitment !== undefined) config.commitment = commitment;
        if (minContextSlot !== undefined) config.minContextSlot = minContextSlot;
        const response = await send(rpc.simulateTransaction(encoded, config), abortSignal);
        if (abortSignal?.aborted) throw abortReason(abortSignal);
        return limits(response, current.v1);
    }

    async function estimate(message, options) {
        return simulate(message, budget(message), options);
    }

    estimate.prepare = async (message, options) => {
        if (options?.abortSignal?.aborted) throw abortReason(options.abortSignal);
        const current = budget(message);
        const units = current.units == null || current.units === 0 || current.units === 0n ||
            current.units === MAX_UNITS || current.units === 1400000n;
        const loaded = current.v1 && (current.loaded == null || current.loaded === 0 || current.loaded === 0n);
        if (!units && !loaded) return message;
        const measured = await simulate(message, current, options);
        const count = measured.computeUnitLimit, bytes = measured.loadedAccountsDataSizeLimit;
        if ((units && count > MAX_UNITS) || (loaded && bytes > MAX_LOADED)) {
            throw new ArtemisResourceError("out-of-range", "The measured resources exceed the transaction limits");
        }
        return update(message, current,
            units ? Math.min(MAX_UNITS, count + Math.ceil(count * computeMarginBps / 10000)) : current.units,
            loaded ? Math.min(MAX_LOADED, bytes + loadedAccountsMarginBytes) : current.loaded);
    };
    return Object.freeze(estimate);
}

module.exports = { createArtemisResourceEstimator, reserveArtemisResourceLimits, ArtemisResourceError };

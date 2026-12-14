"use strict";

const { stringifyArtemisRpcJson } = require("./rpc-json.js");
const { createArtemisFetchRpcHost, ArtemisKitRpcProtocolError } = require("./kit-rpc-core.js");

// The Solana JSON-RPC API with Kit's calling shape and Kit's results, without
// Kit: rpc.getBalance(address).send(). A response is read once, straight from
// its text, into the values Kit produces after parsing and rewriting the tree.

const MAX_DEPTH = 128, MAX_DIGITS = 1000;

/** A JSON-RPC error answered by the node. */
class ArtemisRpcError extends Error {
    constructor(method, code, message, data) {
        super(message);
        this.name = "ArtemisRpcError";
        this.method = method;
        this.code = code;
        if (data !== undefined) this.data = data;
    }
}

// ---- Which numbers stay numbers -------------------------------------------

// Kit's rule: every integer in a result is a bigint, except at these paths,
// where the value is a JavaScript number. "*" stands for any array index.
const under = (prefix, paths) => paths.map(path => prefix + "." + path);
const TOKEN_ACCOUNT = under("data.parsed.info", [
    "tokenAmount.decimals", "tokenAmount.uiAmount", "rentExemptReserve.decimals", "rentExemptReserve.uiAmount",
    "delegatedAmount.decimals", "delegatedAmount.uiAmount",
    "extensions.*.state.olderTransferFee.transferFeeBasisPoints", "extensions.*.state.newerTransferFee.transferFeeBasisPoints",
    "extensions.*.state.preUpdateAverageRate", "extensions.*.state.currentRate"
]);
const ACCOUNT = TOKEN_ACCOUNT.concat(under("data.parsed.info", [
    "lastExtendedSlotStartIndex", "slashPenalty", "warmupCooldownRate", "decimals", "numRequiredSigners", "numValidSigners",
    "stake.delegation.warmupCooldownRate", "exemptionThreshold", "burnPercent", "blockRevenueCommissionBps", "commission",
    "inflationRewardsCommissionBps", "votes.*.confirmationCount", "votes.*.latency"
]));
const INNER = ["index", "instructions.*.accounts.*", "instructions.*.programIdIndex", "instructions.*.stackHeight"];
const BALANCES = ["accountIndex", "uiTokenAmount.decimals", "uiTokenAmount.uiAmount"];
const MESSAGE = [
    "addressTableLookups.*.writableIndexes.*", "addressTableLookups.*.readonlyIndexes.*",
    "header.numReadonlySignedAccounts", "header.numReadonlyUnsignedAccounts", "header.numRequiredSignatures",
    "instructions.*.accounts.*", "instructions.*.programIdIndex", "instructions.*.stackHeight",
    "transactionConfig.computeUnitLimit", "transactionConfig.heapSize", "transactionConfig.loadedAccountsDataSizeLimit"
];
const balances = prefix => BALANCES.flatMap(path => [prefix + "preTokenBalances.*." + path, prefix + "postTokenBalances.*." + path]);
const transaction = prefix => balances(prefix + "meta.").concat(
    [prefix + "meta.rewards.*.commission", prefix + "version"],
    under(prefix + "meta.innerInstructions.*", INNER), under(prefix + "transaction.message", MESSAGE));
const ARTEMIS_RPC_NUMBER_PATHS = Object.freeze({
    __proto__: null,
    getAccountInfo: under("value", ACCOUNT),
    getAgGenesisCert: ["block.blockId.*", "signature.bitmap.*", "signature.signature.*"],
    getBlock: transaction("transactions.*.").concat(["rewards.*.commission"]),
    getClusterNodes: ["*.featureSet", "*.shredVersion"],
    getInflationGovernor: ["initial", "foundation", "foundationTerm", "taper", "terminal"],
    getInflationRate: ["foundation", "total", "validator"],
    getInflationReward: ["*.commission"],
    getMultipleAccounts: under("value.*", ACCOUNT),
    getProgramAccounts: under("value.*.account", ACCOUNT).concat(under("*.account", ACCOUNT)),
    getRecentPerformanceSamples: ["*.samplePeriodSecs"],
    getSignaturesForAddress: ["*.transactionIndex"],
    getTokenAccountBalance: ["value.decimals", "value.uiAmount"],
    getTokenAccountsByDelegate: under("value.*.account", TOKEN_ACCOUNT),
    getTokenAccountsByOwner: under("value.*.account", TOKEN_ACCOUNT),
    getTokenLargestAccounts: ["value.*.decimals", "value.*.uiAmount"],
    getTokenSupply: ["value.decimals", "value.uiAmount"],
    getTransaction: transaction(""),
    getTransactionsForAddress: ["data.*.transactionIndex"].concat(transaction("data.*.")),
    getVersion: ["feature-set"],
    getVoteAccounts: ["current.*.commission", "current.*.inflationRewardsCommissionBps", "delinquent.*.commission", "delinquent.*.inflationRewardsCommissionBps"],
    simulateTransaction: ["value.loadedAccountsDataSize"].concat(
        under("value.accounts.*", ACCOUNT), under("value.innerInstructions.*", INNER), balances("value."))
});
for (const method of Object.keys(ARTEMIS_RPC_NUMBER_PATHS)) Object.freeze(ARTEMIS_RPC_NUMBER_PATHS[method]);
// The data of a failed preflight is a simulation result without its context.
const PREFLIGHT = ["loadedAccountsDataSize"].concat(under("accounts.*", ACCOUNT), under("innerInstructions.*", INNER));
const PREFLIGHT_FAILURE = -32002;

// The position of the configuration object in each method's parameters,
// where the default commitment is applied.
const CONFIG_AT = Object.freeze({
    __proto__: null,
    getAccountInfo: 1, getBalance: 1, getBlock: 1, getBlockHeight: 0, getBlockProduction: 0, getBlocks: 2, getBlocksWithLimit: 2,
    getEpochInfo: 0, getFeeForMessage: 1, getInflationGovernor: 0, getInflationReward: 1, getLargestAccounts: 0, getLatestBlockhash: 0,
    getLeaderSchedule: 1, getMinimumBalanceForRentExemption: 1, getMultipleAccounts: 1, getProgramAccounts: 1, getSignaturesForAddress: 1,
    getSlot: 0, getSlotLeader: 0, getStakeMinimumDelegation: 0, getSupply: 0, getTokenAccountBalance: 1, getTokenAccountsByDelegate: 2,
    getTokenAccountsByOwner: 2, getTokenLargestAccounts: 1, getTokenSupply: 1, getTransaction: 1, getTransactionCount: 0, getVoteAccounts: 0,
    isBlockhashValid: 1, requestAirdrop: 2, sendTransaction: 1, simulateTransaction: 1
});
const ARTEMIS_RPC_METHODS = Object.freeze([
    "getAccountInfo", "getAgGenesisCert", "getBalance", "getBlock", "getBlockCommitment", "getBlockHeight", "getBlockProduction", "getBlockTime",
    "getBlocks", "getBlocksWithLimit", "getClusterNodes", "getEpochInfo", "getEpochSchedule", "getFeeForMessage", "getFirstAvailableBlock",
    "getGenesisHash", "getHealth", "getHighestSnapshotSlot", "getIdentity", "getInflationGovernor", "getInflationRate", "getInflationReward",
    "getLargestAccounts", "getLatestBlockhash", "getLeaderSchedule", "getMaxRetransmitSlot", "getMaxShredInsertSlot",
    "getMinimumBalanceForRentExemption", "getMultipleAccounts", "getProgramAccounts", "getRecentPerformanceSamples",
    "getRecentPrioritizationFees", "getSignatureStatuses", "getSignaturesForAddress", "getSlot", "getSlotLeader", "getSlotLeaders",
    "getStakeMinimumDelegation", "getSupply", "getTokenAccountBalance", "getTokenAccountsByDelegate", "getTokenAccountsByOwner",
    "getTokenLargestAccounts", "getTokenSupply", "getTransaction", "getTransactionCount", "getTransactionsForAddress", "getVersion",
    "getVoteAccounts", "isBlockhashValid", "minimumLedgerSlot", "requestAirdrop", "sendTransaction", "simulateTransaction"
]);

// Paths compile into a tree walked alongside the response, so deciding what a
// number becomes costs one lookup per container and no path is ever built.
const branch = () => ({ keys: new Map(), each: null, number: false });
function compilePaths(paths) {
    const root = branch();
    for (const path of paths) {
        let at = root;
        for (const part of path.split(".")) {
            if (part === "*") at = at.each ??= branch();
            else {
                let next = at.keys.get(part);
                if (next === undefined) at.keys.set(part, next = branch());
                at = next;
            }
        }
        at.number = true;
    }
    return root;
}
const EMPTY = branch();
const plans = new Map();
/** The plan for a method's whole response object: its result follows the method's paths. */
function planFor(method) {
    let plan = plans.get(method);
    if (plan === undefined) {
        const paths = ARTEMIS_RPC_NUMBER_PATHS[method];
        plan = branch();
        plan.keys.set("result", paths === undefined ? EMPTY : compilePaths(paths));
        plans.set(method, plan);
    }
    return plan;
}
let preflightPlan;

/** Kit's rewrite of an already parsed value: integers to bigint, except where the plan says number. */
function shape(value, at, depth) {
    if (typeof value === "number") return Number.isInteger(value) && !(at !== null && at.number) ? BigInt(value) : value;
    if (typeof value === "bigint") return at !== null && at.number ? Number(value) : value;
    if (value === null || typeof value !== "object") return value;
    if (depth > MAX_DEPTH) throw new ArtemisKitRpcProtocolError("RPC response nesting exceeds bound");
    if (Array.isArray(value)) {
        const out = new Array(value.length), each = at === null ? null : at.each;
        for (let i = 0; i < value.length; i++) out[i] = shape(value[i], each, depth + 1);
        return out;
    }
    const out = {}, keys = at === null ? null : at.keys;
    for (const key of Object.keys(value)) {
        const item = shape(value[key], keys === null ? null : keys.get(key) ?? null, depth + 1);
        // A "__proto__" member stays an ordinary member.
        if (key === "__proto__") Object.defineProperty(out, key, { value: item, enumerable: true, writable: true, configurable: true });
        else out[key] = item;
    }
    return out;
}

const NUMBER = /(-?(?:0|[1-9]\d*))(\.\d+)?(?:[eE]([+-]?\d+))?/y;
/** Parse response text into its final values in one pass. */
function parseShaped(text, plan) {
    let i = 0;
    const fail = message => { throw new SyntaxError(message); };
    function whitespace() {
        while (true) {
            const c = text.charCodeAt(i);
            if (c !== 32 && c !== 10 && c !== 13 && c !== 9) return;
            i++;
        }
    }
    function string() {
        const start = i++;
        let escaped = false;
        while (i < text.length) {
            const c = text.charCodeAt(i++);
            if (c === 34) return escaped ? JSON.parse(text.slice(start, i)) : text.slice(start + 1, i - 1);
            if (c === 92) { escaped = true; i++; }
            else if (c < 32) fail("Unescaped control in JSON string");
        }
        return fail("Unterminated JSON string");
    }
    function number(numeric) {
        NUMBER.lastIndex = i;
        const match = NUMBER.exec(text);
        if (match === null) fail("Invalid JSON token");
        i = NUMBER.lastIndex;
        const mantissa = match[1], exponent = match[3];
        if (match[2] === undefined && (exponent === undefined || exponent.charCodeAt(0) !== 45)) {
            if (exponent === undefined && mantissa.length <= 15) {
                const small = +mantissa;
                return numeric ? small + 0 : BigInt(small);
            }
            const power = exponent === undefined ? 0 : Number(exponent);
            if (mantissa.length - (mantissa.charCodeAt(0) === 45 ? 1 : 0) + power > MAX_DIGITS) fail("RPC integer exceeds digit bound");
            const integer = power === 0 ? BigInt(mantissa) : BigInt(mantissa) * 10n ** BigInt(power);
            return numeric ? Number(integer) : integer;
        }
        const decoded = Number(match[0]);
        if (!Number.isFinite(decoded)) fail("Nonfinite RPC number");
        return !numeric && Number.isInteger(decoded) ? BigInt(decoded) : decoded;
    }
    function value(at, depth) {
        if (depth > MAX_DEPTH) fail("RPC JSON nesting exceeds bound");
        whitespace();
        const c = text.charCodeAt(i);
        if (c === 34) return string();
        if (c === 123) {
            i++;
            const result = {}, keys = at === null ? null : at.keys;
            whitespace();
            if (text.charCodeAt(i) === 125) { i++; return result; }
            while (true) {
                whitespace();
                if (text.charCodeAt(i) !== 34) fail("Expected JSON object key");
                const key = string();
                const inherited = key in result;
                if (inherited && Object.prototype.hasOwnProperty.call(result, key)) fail("Duplicate JSON object key");
                whitespace();
                if (text.charCodeAt(i++) !== 58) fail("Expected JSON colon");
                const decoded = value(keys === null ? null : keys.get(key) ?? null, depth + 1);
                // Never invoke inherited setters, including __proto__.
                if (inherited) Object.defineProperty(result, key, { value: decoded, enumerable: true, writable: true, configurable: true });
                else result[key] = decoded;
                whitespace();
                const delimiter = text.charCodeAt(i++);
                if (delimiter === 125) return result;
                if (delimiter !== 44) fail("Invalid JSON delimiter");
            }
        }
        if (c === 91) {
            i++;
            const result = [], each = at === null ? null : at.each;
            whitespace();
            if (text.charCodeAt(i) === 93) { i++; return result; }
            while (true) {
                result.push(value(each, depth + 1));
                whitespace();
                const delimiter = text.charCodeAt(i++);
                if (delimiter === 93) return result;
                if (delimiter !== 44) fail("Invalid JSON delimiter");
            }
        }
        if (c === 116 && text.startsWith("true", i)) { i += 4; return true; }
        if (c === 102 && text.startsWith("false", i)) { i += 5; return false; }
        if (c === 110 && text.startsWith("null", i)) { i += 4; return null; }
        return number(at !== null && at.number);
    }
    const result = value(plan, 0);
    whitespace();
    if (i !== text.length) fail("Trailing JSON data");
    return result;
}

// ---- Requests -------------------------------------------------------------

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const owns = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const abortReason = signal => signal.reason ?? Object.assign(new Error("RPC request aborted"), { name: "AbortError" });
// React Native's AbortController keeps no reason, so the signal a host is given
// is told why before its listeners run.
function abortWith(controller, reason) {
    const signal = controller.signal;
    if (!("reason" in signal)) {
        try { Object.defineProperty(signal, "reason", { value: reason, configurable: true }); } catch {}
    }
    controller.abort(reason);
}
const COMMITMENTS = ["processed", "confirmed", "finalized"];

/** Kit's rule for the commitment a request carries when the caller names none. */
function withCommitment(method, params, fallback) {
    const at = CONFIG_AT[method];
    if (at === undefined) return params;
    const config = params[at];
    if (config !== undefined && !isObject(config)) return params;
    const name = method === "sendTransaction" ? "preflightCommitment" : "commitment";
    if (config !== undefined && name in config) {
        // "finalized" is the node's own default, so it is not sent.
        if (config[name] && config[name] !== "finalized") return params;
        const next = params.slice(), rest = { ...config };
        delete rest[name];
        if (Object.keys(rest).length > 0) next[at] = rest;
        else if (at === next.length - 1) next.length--;
        else next[at] = undefined;
        return next;
    }
    if (fallback === "finalized") return params;
    const next = params.slice();
    // Positions the caller left out before the configuration are sent as null.
    while (next.length < at) next.push(undefined);
    next[at] = { ...config, [name]: fallback };
    return next;
}
/** A bigint outside the safe range cannot be relied on to survive a node's JSON reader; refuse it by name. */
function refuseOverflow(method, value, path, depth) {
    if (typeof value === "bigint") {
        if (value > 9007199254740991n || value < -9007199254740991n) {
            throw new RangeError(method + ": integer " + value + " at params" + path + " is outside the safe range a node accepts");
        }
    } else if (value !== null && typeof value === "object" && depth <= MAX_DEPTH) {
        if (Array.isArray(value)) for (let i = 0; i < value.length; i++) refuseOverflow(method, value[i], path + "[" + i + "]", depth + 1);
        else for (const key of Object.keys(value)) refuseOverflow(method, value[key], path + "." + key, depth + 1);
    }
}

function rejectedBy(method, error) {
    if (!isObject(error) || typeof error.message !== "string" || typeof error.code !== "bigint" ||
        error.code < -2147483648n || error.code > 2147483647n) {
        throw new ArtemisKitRpcProtocolError("Malformed RPC error");
    }
    const code = Number(error.code);
    let data = error.data;
    if (code === PREFLIGHT_FAILURE && data !== undefined && data !== null) data = shape(data, preflightPlan ??= compilePaths(PREFLIGHT), 0);
    return new ArtemisRpcError(method, code, error.message, data);
}
function resultOf(method, id, response) {
    if (!isObject(response) || response.jsonrpc !== "2.0" || !owns(response, "id") || response.id !== id) {
        throw new ArtemisKitRpcProtocolError("RPC response ID or version mismatch");
    }
    if (owns(response, "result") === owns(response, "error")) throw new ArtemisKitRpcProtocolError("Expected exactly one result or error");
    if (owns(response, "error")) throw rejectedBy(method, response.error);
    return response.result;
}

/**
 * The Solana RPC API over a raw-text host, an endpoint or a parsed transport.
 * Each method returns a pending request; send() performs it.
 */
function createArtemisRpc(source, options = {}) {
    const text = typeof source === "string" || (typeof URL === "function" && source instanceof URL)
        ? createArtemisFetchRpcHost(source, options)
        : source !== null && typeof source === "object" && typeof source.request === "function" ? source : null;
    if (text === null && typeof source !== "function") throw new TypeError("Expected an RPC endpoint, a raw-text host or a transport");
    const fallback = options.defaultCommitment ?? "confirmed";
    if (!COMMITMENTS.includes(fallback)) throw new TypeError("Unknown default commitment");
    const maxRequestChars = options.maxRequestChars ?? 1_048_576, maxResponseChars = options.maxResponseChars ?? 16_777_216;
    for (const size of [maxRequestChars, maxResponseChars]) {
        if (!Number.isSafeInteger(size) || size < 1 || size > 67_108_864) throw new RangeError("Invalid RPC text bound");
    }
    const coalesce = options.coalesce !== false;
    let nextId = 0, shared = null;

    async function exchange(method, params, encoded, signal) {
        const id = String(nextId++);
        if (text === null) {
            const response = await source({ payload: { id, jsonrpc: "2.0", method, params }, signal });
            const result = resultOf(method, id, isObject(response) ? shape(response, planFor(method), 0) : response);
            return result;
        }
        const body = '{"jsonrpc":"2.0","id":"' + id + '","method":"' + method + '","params":' + encoded + "}";
        if (body.length > maxRequestChars) throw new ArtemisKitRpcProtocolError("Invalid RPC request text size");
        const raw = await text.request(body, signal);
        if (signal?.aborted) throw abortReason(signal);
        if (typeof raw !== "string" || raw.length > maxResponseChars) throw new ArtemisKitRpcProtocolError("Invalid RPC response text size");
        return resultOf(method, id, parseShaped(raw, planFor(method)));
    }
    /** Identical requests made in the same tick share one exchange, which stops only when every caller has stopped. */
    function share(key, signal, run) {
        if (shared === null) {
            shared = new Map();
            Promise.resolve().then(() => { shared = null; });
        }
        let entry = shared.get(key);
        if (entry === undefined) {
            const controller = new AbortController();
            entry = { controller, waiting: 0, promise: run(controller.signal) };
            entry.promise.catch(() => {});
            shared.set(key, entry);
        }
        if (!signal) { entry.waiting = Infinity; return entry.promise; }
        entry.waiting++;
        return new Promise((resolve, reject) => {
            const abort = () => {
                signal.removeEventListener("abort", abort);
                entry.waiting--;
                Promise.resolve().then(() => { if (entry.waiting === 0) abortWith(entry.controller, abortReason(signal)); });
                reject(abortReason(signal));
            };
            signal.addEventListener("abort", abort);
            entry.promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
        });
    }
    function pending(method, params) {
        if (typeof method !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(method)) throw new TypeError("Expected an RPC method name");
        if (Array.isArray(params)) params = withCommitment(method, params, fallback);
        else if (!isObject(params)) throw new TypeError("RPC parameters are a list or an object of named values");
        refuseOverflow(method, params, "", 0);
        // Encoding now reports an unusable parameter where the call is written, not where it is sent.
        const encoded = text !== null || coalesce ? stringifyArtemisRpcJson(params) : "";
        return Object.freeze({
            send(sendOptions) {
                const signal = sendOptions?.abortSignal;
                if (signal?.aborted) return Promise.reject(abortReason(signal));
                return coalesce
                    ? share(method + encoded, signal, shared => exchange(method, params, encoded, shared))
                    : exchange(method, params, encoded, signal);
            }
        });
    }
    const rpc = { request: (method, params = []) => pending(method, params) };
    for (const method of ARTEMIS_RPC_METHODS) rpc[method] = (...params) => pending(method, params);
    return Object.freeze(rpc);
}

module.exports = { createArtemisRpc, ArtemisRpcError, ARTEMIS_RPC_METHODS, ARTEMIS_RPC_NUMBER_PATHS };

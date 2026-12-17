"use strict";

const { fetchArtemisAccount, fetchArtemisAccounts } = require("./accounts-core.js");

// A client is a frozen object that grows by plugins: client.use(plugin)
// gives a new client holding what the plugin returned. A plugin is a function
// from one client's value to the next, or to a promise of it, which is Kit's
// plugin exactly, so Kit's plugins are used here and these in Kit's client.
//
// What a plugin opens it can register a cleanup for. Cleanups are kept as a
// chain from each client back to the one it grew from, never as one shared
// list: disposing a client runs its own cleanups and those of the clients
// under it, each once, and leaves alone what a sibling grown from the same
// base registered.

const DISPOSE = typeof Symbol.dispose === "symbol" ? Symbol.dispose : Symbol.for("Symbol.dispose");
// The link behind each dispose function this module made, and behind each one it found on a client it did not make.
const LINKS = new WeakMap();
const KIT_STACK = "__PRIVATE__DISPOSABLE_STACK";

const isObject = value => value !== null && typeof value === "object";
const isThenable = value => (isObject(value) || typeof value === "function") && typeof value.then === "function";
function requireClient(value, what) {
    if (!isObject(value)) throw new TypeError("Expected " + what + " as an object");
    return value;
}
function requirePlugin(plugin) {
    if (typeof plugin !== "function") throw new TypeError("Expected a plugin as a function");
    return plugin;
}
/** What a plugin returned, which has to be the next client's value. */
function resultOf(value) {
    if (!isObject(value)) throw new TypeError("A plugin returned " + (value === null ? "null" : typeof value) + " in place of a client");
    return value;
}

/** Two errors as one, the later on top, as a disposal that failed twice reports them. */
function suppressed(error, earlier) {
    const text = "An error was suppressed during disposal";
    if (typeof globalThis.SuppressedError === "function") return new globalThis.SuppressedError(error, earlier, text);
    return Object.defineProperties(new Error(text), {
        name: { value: "SuppressedError", writable: true, configurable: true },
        error: { value: error, writable: true, configurable: true },
        suppressed: { value: earlier, writable: true, configurable: true }
    });
}
/** Run a link's cleanup and every one under it that has not run, newest first. All run even when one throws. */
function runFrom(link) {
    let failed = false, failure;
    for (let each = link; each !== null; each = each.under) {
        if (each.done) continue;
        each.done = true;
        const cleanup = each.cleanup;
        each.cleanup = null;
        try {
            cleanup();
        } catch (error) {
            failure = failed ? suppressed(error, failure) : error;
            failed = true;
        }
    }
    if (failed) throw failure;
}
/** The link a client's cleanups hang from, or null for a client with nothing to dispose. */
function linkOf(client) {
    const dispose = client[DISPOSE];
    if (typeof dispose !== "function") return null;
    let link = LINKS.get(dispose);
    if (link === undefined) {
        // Disposal this module did not write, such as a client of Kit's: it is one cleanup like any other.
        link = { cleanup: () => { dispose.call(client); }, under: null, done: false };
        LINKS.set(dispose, link);
    }
    return link;
}

const hasOwn = Object.prototype.hasOwnProperty;
// The objects made and frozen here that hold ordinary values and nothing else. Such an object is copied by a
// spread, which on Hermes takes about a tenth of the time of reading each property's descriptor.
const PLAIN = new WeakSet();
// Whether the copy last made holds ordinary values only, for done() to record. It is set as a copy is returned
// and read at once, with nothing of a caller's run in between.
let copiedPlain = false;
/**
 * Put every own property of one object on another, getters as getters, and say whether all were ordinary values.
 * With `replace`, a key the other already has is defined over what is there and not assigned to it.
 */
function put(out, from, replace) {
    const keys = Reflect.ownKeys(from);
    let plain = true;
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i], descriptor = Object.getOwnPropertyDescriptor(from, key);
        // An ordinary value where nothing is yet is assigned, which makes the same property in a fraction of the time.
        if (descriptor.enumerable === true && descriptor.get === undefined && descriptor.set === undefined && key !== "__proto__" && !(replace && hasOwn.call(out, key))) {
            out[key] = descriptor.value;
            continue;
        }
        if (descriptor.enumerable !== true || !("value" in descriptor)) plain = false;
        descriptor.configurable = true;
        Object.defineProperty(out, key, descriptor);
    }
    return plain;
}
function copyOf(value, additions) {
    let out, plain = PLAIN.has(value);
    if (plain) out = { ...value };
    else {
        out = {};
        plain = put(out, value, false);
    }
    // Over ordinary values an addition is assigned. Over anything else it is defined, so that a getter is replaced and not called.
    if (!put(out, additions, !plain)) plain = false;
    copiedPlain = plain;
    return out;
}
/** A copy with one more value under a key of this module's choosing. */
function copyWith(value, key, item) {
    if (PLAIN.has(value)) {
        const out = { ...value };
        out[key] = item;
        copiedPlain = true;
        return out;
    }
    const out = {}, plain = put(out, value, false);
    if (plain) out[key] = item;
    else Object.defineProperty(out, key, { value: item, writable: true, enumerable: true, configurable: true });
    copiedPlain = plain;
    return out;
}
/** Freeze a copy, remembering it when it can be copied by a spread the next time. */
function done(out) {
    if (copiedPlain) PLAIN.add(out);
    return Object.freeze(out);
}
/**
 * A frozen object with a client's properties and the additions over them.
 * Getters stay getters and symbol keys are kept. It is what a plugin returns.
 */
function extendArtemisClient(client, additions) {
    return done(copyOf(requireClient(client, "a client"), requireClient(additions, "the additions")));
}

function withUse(value) {
    const use = plugin => {
        const result = requirePlugin(plugin)(value);
        return isThenable(result) ? pending(Promise.resolve(result).then(resultOf)) : withUse(resultOf(result));
    };
    return done(copyWith(value, "use", use));
}
/** A client that is still being made: more plugins can be added, and awaiting it gives the client. */
function pending(promise) {
    const client = () => promise.then(withUse);
    return Object.freeze({
        use(plugin) {
            requirePlugin(plugin);
            return pending(promise.then(value => plugin(value)).then(resultOf));
        },
        then(onFulfilled, onRejected) { return client().then(onFulfilled, onRejected); },
        catch(onRejected) { return client().catch(onRejected); },
        finally(onFinally) { return client().finally(onFinally); }
    });
}
/**
 * A client holding the value given, or nothing, with `use` to add a plugin.
 * After a plugin that returns a promise, `use` goes on returning something
 * that takes more plugins and is awaited for the client.
 */
function createArtemisClient(value) {
    return withUse(value === undefined || value === null ? {} : requireClient(value, "the client's first value"));
}

/**
 * The client with a cleanup to run when it is disposed, by `using`, by its
 * Symbol.dispose method or by disposeArtemisClient. Cleanups run newest
 * first and each runs once. Two clients grown from one base each dispose
 * what they registered and what the base did; neither runs the other's.
 */
function withArtemisCleanup(client, cleanup) {
    requireClient(client, "a client");
    if (typeof cleanup !== "function") throw new TypeError("Expected a cleanup as a function");
    const link = { cleanup, under: linkOf(client), done: false };
    const dispose = () => runFrom(link);
    LINKS.set(dispose, link);
    const out = copyWith(client, DISPOSE, dispose);
    // Kit keeps its cleanups in a list under this name and adds to the list where it finds one. The list on a
    // client of Kit's is already one link of the chain; left here, a later cleanup of Kit's would run out of turn.
    delete out[KIT_STACK];
    return done(out);
}
/** Run a client's cleanups. For an engine with no `using` and no Symbol.dispose; a client with none is left alone. */
function disposeArtemisClient(client) {
    const link = linkOf(requireClient(client, "a client"));
    if (link !== null) runFrom(link);
}

/**
 * A client from a list of plugins, applied in order, as a chain of `use`
 * applies them. If one throws or rejects, the cleanups registered by those
 * before it are run and the failure is passed on, so a client that could not
 * be finished leaves nothing open. Returns the client, or a promise of it
 * when any plugin returned one.
 */
function buildArtemisClient(plugins, value) {
    if (plugins === null || plugins === undefined || typeof plugins[Symbol.iterator] !== "function") throw new TypeError("Expected the plugins as a list");
    const list = Array.from(plugins, requirePlugin);
    let current = value === undefined || value === null ? {} : requireClient(value, "the client's first value");
    const abandon = error => {
        try { disposeArtemisClient(current); } catch (second) { throw suppressed(second, error); }
        throw error;
    };
    const from = start => {
        for (let i = start; i < list.length; i++) {
            let result;
            try {
                result = list[i](current);
                if (!isThenable(result)) resultOf(result);
            } catch (error) {
                abandon(error);
            }
            if (isThenable(result)) {
                return Promise.resolve(result).then(resultOf).then(next => { current = next; }, abandon).then(() => from(i + 1));
            }
            current = result;
        }
        return withUse(current);
    };
    return from(0);
}

// ---- What a program client asks of a client --------------------------------

const HEADER = 128n;
function wholeNumber(value, what) {
    if (typeof value === "bigint" && value >= 0n) return value;
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
    throw new RangeError("Expected " + what + " as a whole number that is not negative");
}
function rpcWith(rpc, method) {
    if (!isObject(rpc) || typeof rpc[method] !== "function") throw new TypeError("Expected an RPC with " + method);
    return rpc;
}
/**
 * `getMinimumBalance(space, config)` over an RPC, as Kit's client has it.
 * The price of an account is the price of one byte times its bytes and 128
 * more, so two answers for different sizes fix the price, and once they
 * agree with that rule every later size is answered without a request. The
 * price is asked for again after `maxAgeMs`, 5 minutes unless given; with 0
 * every call is a request. Answers that do not fit the rule are never
 * extended: every size is then asked for, until that same age has passed
 * and two answers are compared again.
 */
function createArtemisMinimumBalance(rpc, options) {
    rpcWith(rpc, "getMinimumBalanceForRentExemption");
    if (options !== undefined && options !== null && typeof options !== "object") throw new TypeError("Expected the options as an object");
    const maxAgeMs = options?.maxAgeMs ?? 300000;
    if (typeof maxAgeMs !== "number" || !(maxAgeMs >= 0)) throw new RangeError("maxAgeMs must be zero or more");
    const now = options?.now ?? Date.now;
    if (typeof now !== "function") throw new TypeError("now must be a function");
    // seen: one answer waiting for a second. perByte: the price once two agreed. irregular: they did not.
    let seen = null, perByte = null, irregular = false, since = 0, flights = new Map(), epoch = 0;
    const expire = () => {
        if (perByte === null && seen === null && !irregular) return;
        if (now() - since < maxAgeMs) return;
        seen = null; perByte = null; irregular = false; flights = new Map(); epoch++;
    };
    function learn(space, balance, at) {
        if (maxAgeMs === 0 || irregular || perByte !== null || at !== epoch) return;
        if (seen === null) { seen = { space, balance }; since = now(); return; }
        if (seen.space === space) return;
        const rise = balance - seen.balance, run = space - seen.space;
        const price = rise / run;
        if (price > 0n && price * run === rise && price * (HEADER + space) === balance) { perByte = price; seen = null; }
        else { irregular = true; seen = null; }
    }
    function ask(space) {
        const flying = flights.get(space);
        if (flying !== undefined) return flying;
        const at = epoch, table = flights;
        const flight = Promise.resolve().then(() => rpc.getMinimumBalanceForRentExemption(space).send()).then(answer => {
            const balance = wholeNumber(answer, "the node's answer");
            learn(space, balance, at);
            return balance;
        });
        if (maxAgeMs === 0) return flight;
        // Calls made together for one size share one request.
        table.set(space, flight);
        const settle = () => { if (table.get(space) === flight) table.delete(space); };
        flight.then(settle, settle);
        return flight;
    }
    /** The price of a size that needs no request, or undefined. */
    function known(space) {
        expire();
        if (perByte !== null) return perByte * (HEADER + space);
        if (seen !== null && seen.space === space) return seen.balance;
        return undefined;
    }
    const same = balance => balance;
    return {
        // One promise for a price that is known. Written as an async function that returned another's promise,
        // the same answer took more than twice as long on Hermes.
        getMinimumBalance(space, config) {
            try {
                const bytes = wholeNumber(space, "the space");
                // The price of the header alone is the price of 128 bytes, which is worked out where the price is known.
                if (config !== undefined && config !== null && config.withoutHeader) {
                    const header = known(0n);
                    return header !== undefined ? Promise.resolve(header / HEADER * bytes) : ask(0n).then(balance => balance / HEADER * bytes);
                }
                const balance = known(bytes);
                // A request is shared by the calls that wait for it; each gets a promise of its own to it.
                return balance !== undefined ? Promise.resolve(balance) : ask(bytes).then(same);
            } catch (error) {
                return Promise.reject(error);
            }
        }
    };
}
/**
 * `fetchAccounts(addresses, config)` over an RPC, as Kit's client has it:
 * each account as its raw bytes, or as missing, in the order asked. More
 * than 100 addresses are read in several requests at one slot or later.
 */
function createArtemisAccountFetching(rpc) {
    rpcWith(rpc, "getMultipleAccounts");
    return {
        async fetchAccounts(addresses, config) {
            if (!Array.isArray(addresses)) throw new TypeError("Expected the addresses as an array");
            if (addresses.length === 0) return [];
            if (addresses.length === 1 && typeof rpc.getAccountInfo === "function") return [await fetchArtemisAccount(rpc, addresses[0], null, config)];
            return Array.from(await fetchArtemisAccounts(rpc, addresses, null, config));
        }
    };
}
/** Both of the above in one object, to spread into a client. */
function createArtemisRpcInterfaces(rpc, options) {
    return { ...createArtemisMinimumBalance(rpc, options), ...createArtemisAccountFetching(rpc) };
}

module.exports = { createArtemisClient, extendArtemisClient, withArtemisCleanup, disposeArtemisClient, buildArtemisClient, createArtemisMinimumBalance, createArtemisAccountFetching, createArtemisRpcInterfaces };

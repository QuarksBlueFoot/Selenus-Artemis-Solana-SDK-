"use strict";
// Clients built from plugins, their cleanups, and the two things a program
// client asks of a client. Nothing here needs Node, so the file runs on
// Hermes as it is; upstream.contract.mjs runs the same plugins through Kit's
// client and Kit's through this one.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
    createArtemisClient, extendArtemisClient, withArtemisCleanup, disposeArtemisClient, buildArtemisClient,
    createArtemisMinimumBalance, createArtemisAccountFetching, createArtemisRpcInterfaces
} = require("./client-core.js");

const DISPOSE = typeof Symbol.dispose === "symbol" ? Symbol.dispose : Symbol.for("Symbol.dispose");
const outcome = promise => Promise.resolve(promise).then(value => ({ value }), error => ({ error }));
/** A plugin that adds one property and registers a cleanup that writes its name down. */
const opening = (name, log) => client => withArtemisCleanup(extendArtemisClient(client, { [name]: true }), () => { log.push(name); });

test("a client grows by plugins and each step is a new frozen object", () => {
    const empty = createArtemisClient();
    assert.deepEqual(Object.keys(empty), ["use"]);
    assert.ok(Object.isFrozen(empty));
    const seen = [];
    const one = empty.use(client => { seen.push(Object.keys(client)); return extendArtemisClient(client, { rpc: "r" }); });
    const two = one.use(client => { seen.push(Object.keys(client)); return extendArtemisClient(client, { payer: "p" }); });
    // A plugin is handed the value alone, without use.
    assert.deepEqual(seen, [[], ["rpc"]]);
    assert.deepEqual(Object.keys(two), ["rpc", "payer", "use"]);
    assert.deepEqual([two.rpc, two.payer], ["r", "p"]);
    assert.ok(Object.isFrozen(two));
    // The clients before it are as they were, and can be grown again another way.
    assert.deepEqual(Object.keys(empty), ["use"]);
    assert.deepEqual(Object.keys(one), ["rpc", "use"]);
    assert.deepEqual(Object.keys(one.use(client => extendArtemisClient(client, { other: 1 }))), ["rpc", "other", "use"]);
    assert.deepEqual(Object.getOwnPropertyDescriptor(two, "use"), { value: two.use, writable: false, enumerable: true, configurable: false });

    // A first value is kept, and a plugin may return any object: what it returns is the client.
    const from = createArtemisClient({ cluster: "devnet" });
    assert.equal(from.cluster, "devnet");
    assert.deepEqual(Object.keys(from.use(() => ({ fresh: 1 }))), ["fresh", "use"]);
    assert.deepEqual(Object.keys(createArtemisClient(null)), ["use"]);
    // A value that brought a use of its own gets the client's.
    assert.equal(typeof createArtemisClient({ use: 5 }).use, "function");

    for (const bad of [undefined, null, 5, "plugin", {}]) assert.throws(() => empty.use(bad), TypeError);
    for (const bad of [5, "x", true]) assert.throws(() => createArtemisClient(bad), TypeError);
    // A plugin that forgot to return is named as the trouble.
    for (const returned of [undefined, null, 5, "client"]) {
        assert.throws(() => empty.use(() => returned), { name: "TypeError", message: /^A plugin returned / });
    }
});

test("extending keeps getters, symbols and hidden properties, and the additions win", () => {
    const tag = Symbol("tag");
    let reads = 0;
    const base = Object.defineProperties({ plain: 1 }, {
        computed: { get() { reads++; return "now"; }, enumerable: true },
        hidden: { value: "h", enumerable: false },
        [tag]: { value: "t", enumerable: true }
    });
    const extended = extendArtemisClient(base, { plain: 2, added: 3 });
    assert.equal(reads, 0);
    assert.deepEqual(Object.keys(extended), ["plain", "computed", "added"]);
    assert.deepEqual([extended.plain, extended.added, extended.hidden, extended[tag], extended.computed], [2, 3, "h", "t", "now"]);
    assert.equal(typeof Object.getOwnPropertyDescriptor(extended, "computed").get, "function");
    assert.ok(Object.isFrozen(extended));
    assert.equal(base.plain, 1);
    // A frozen client is extended like any other, and a getter may replace a value.
    const frozen = Object.freeze({ a: 1 });
    assert.equal(extendArtemisClient(frozen, Object.defineProperty({}, "a", { get: () => 9, enumerable: true })).a, 9);
    // A value replaces a getter, a getter with a setter, and a hidden value, without any of them being called or kept.
    let got = 0, set = 0;
    const guarded = Object.defineProperties({}, {
        read: { get() { got++; return 1; }, enumerable: true },
        both: { get() { got++; return 1; }, set() { set++; }, enumerable: true },
        hidden: { value: 1, enumerable: false }
    });
    const replaced = extendArtemisClient(guarded, { read: 2, both: 3, hidden: 4 });
    assert.deepEqual([replaced.read, replaced.both, replaced.hidden, got, set], [2, 3, 4, 0, 0]);
    assert.deepEqual(Object.keys(replaced), ["read", "both", "hidden"]);
    // Names an object inherits are properties like any other, and none of them reaches the prototype.
    const named = extendArtemisClient(JSON.parse('{"__proto__": {"polluted": true}, "toString": 1}'), JSON.parse('{"constructor": 2, "__proto__": 5}'));
    assert.deepEqual([named.toString, named.constructor, named.__proto__, named.polluted], [1, 2, 5, undefined]);
    assert.equal(Object.getPrototypeOf(named), Object.prototype);
    assert.equal({}.polluted, undefined);
    for (const bad of [undefined, null, 5, "x"]) {
        assert.throws(() => extendArtemisClient(bad, {}), TypeError);
        assert.throws(() => extendArtemisClient({}, bad), TypeError);
    }
});

test("what a client holds is the same after any number of copies", () => {
    const tag = Symbol("tag");
    // Ordinary values: copied, replaced in place and added to, generation after generation.
    let plain = createArtemisClient({ rpc: "r", payer: "p" });
    for (let i = 0; i < 4; i++) plain = plain.use(client => extendArtemisClient(client, { ["step" + i]: i, payer: "p" + i, [tag]: i }));
    assert.deepEqual(Object.keys(plain), ["rpc", "payer", "step0", "step1", "step2", "step3", "use"]);
    assert.deepEqual([plain.rpc, plain.payer, plain.step0, plain.step3, plain[tag]], ["r", "p3", 0, 3, 3]);
    assert.deepEqual(Object.getOwnPropertyDescriptor(plain, "payer"), { value: "p3", writable: false, enumerable: true, configurable: false });
    assert.ok(Object.isFrozen(plain));

    // A getter added to a client of ordinary values stays a getter in every client grown from it, and is not called.
    let reads = 0;
    const computing = extendArtemisClient(plain, Object.defineProperty({}, "late", { get() { reads++; return "now"; }, enumerable: true }));
    const grown = createArtemisClient(computing).use(client => extendArtemisClient(client, { more: 1 })).use(client => withArtemisCleanup(client, () => {}));
    const again = extendArtemisClient(grown, { last: 2 });
    assert.equal(reads, 0);
    for (const client of [computing, grown, again]) assert.equal(typeof Object.getOwnPropertyDescriptor(client, "late").get, "function");
    assert.deepEqual([again.late, again.more, again.last, again.step2, reads], ["now", 1, 2, 2, 1]);
    // And a value that is not listed stays unlisted, and stays.
    const quiet = extendArtemisClient(plain, Object.defineProperty({}, "hidden", { value: "h", enumerable: false }));
    const later = extendArtemisClient(createArtemisClient(quiet).use(client => extendArtemisClient(client, { more: 1 })), { last: 2 });
    assert.equal(later.hidden, "h");
    assert.equal(Object.keys(later).includes("hidden"), false);
    assert.equal(Object.getOwnPropertyDescriptor(later, "hidden").enumerable, false);
    // Something that can only be set is carried over the same way.
    let stored = 0;
    const settable = extendArtemisClient(extendArtemisClient(plain, Object.defineProperty({}, "sink", { set(value) { stored = value; }, enumerable: true })), { more: 1 });
    assert.equal(typeof Object.getOwnPropertyDescriptor(settable, "sink").set, "function");
    settable.sink = 7;
    assert.deepEqual([stored, settable.sink], [7, undefined]);
    // A value that replaces the getter ends it, and the clients after that hold the value.
    const settled = extendArtemisClient(extendArtemisClient(computing, { late: "fixed" }), { more: 1 });
    assert.deepEqual([settled.late, reads], ["fixed", 1]);
    assert.equal(Object.getOwnPropertyDescriptor(settled, "late").get, undefined);

    // The client's own two names are listed like any other, on a client of getters as on one of values.
    const disposable = withArtemisCleanup(createArtemisClient(computing), () => {});
    assert.deepEqual(Object.getOwnPropertyDescriptor(disposable, "use"), { value: disposable.use, writable: false, enumerable: true, configurable: false });
    assert.deepEqual(Object.getOwnPropertyDescriptor(disposable, DISPOSE), { value: disposable[DISPOSE], writable: false, enumerable: true, configurable: false });
    assert.deepEqual(Object.getOwnPropertyDescriptor(withArtemisCleanup(plain, () => {}), DISPOSE).enumerable, true);
    // A getter under one of those names is replaced by the client's own, and not called.
    const trapped = Object.defineProperties({}, { use: { get() { reads++; return 1; }, enumerable: true }, [DISPOSE]: { get() { reads++; return undefined; }, enumerable: false } });
    assert.equal(typeof createArtemisClient(trapped).use, "function");
    assert.equal(reads, 1);

    // A name that could be taken for the prototype is a property through every copy.
    const named = createArtemisClient(JSON.parse('{"__proto__": {"polluted": true}, "a": 1}')).use(client => extendArtemisClient(client, { b: 2 })).use(client => extendArtemisClient(client, { c: 3 }));
    assert.deepEqual(Object.keys(named), ["__proto__", "a", "b", "c", "use"]);
    assert.deepEqual([Object.getPrototypeOf(named), named.polluted, {}.polluted], [Object.prototype, undefined, undefined]);
    assert.deepEqual(Object.getOwnPropertyDescriptor(named, "__proto__").value, { polluted: true });
});

test("a plugin that returns a promise makes a client that is awaited", async () => {
    const steps = [];
    const pending = createArtemisClient({ n: 1 })
        .use(async client => { steps.push("a"); return extendArtemisClient(client, { a: 1 }); })
        .use(client => { steps.push("b"); return extendArtemisClient(client, { b: 2 }); })
        .use(client => Promise.resolve(extendArtemisClient(client, { c: 3 })));
    assert.deepEqual(Object.keys(pending).sort(), ["catch", "finally", "then", "use"]);
    assert.ok(Object.isFrozen(pending));
    const client = await pending;
    assert.deepEqual(Object.keys(client), ["n", "a", "b", "c", "use"]);
    assert.deepEqual(steps, ["a", "b"]);
    assert.ok(Object.isFrozen(client));
    // The awaited client is an ordinary one.
    assert.equal(client.use(value => extendArtemisClient(value, { d: 4 })).d, 4);
    // A thenable that is not a Promise is waited for as well.
    const thenable = { then(resolve) { resolve({ late: true }); } };
    assert.equal((await createArtemisClient().use(() => thenable)).late, true);

    // A failure anywhere reaches whoever awaits, by any of the three ways.
    const failure = new Error("no payer");
    const failing = () => createArtemisClient().use(async () => { throw failure; }).use(client => extendArtemisClient(client, { never: 1 }));
    assert.deepEqual(await outcome(failing()), { error: failure });
    assert.equal(await failing().catch(error => error), failure);
    let ran = false;
    assert.deepEqual(await outcome(failing().finally(() => { ran = true; })), { error: failure });
    assert.equal(ran, true);
    assert.deepEqual(await outcome(createArtemisClient().use(async () => ({ ok: 1 })).use(() => { throw failure; })), { error: failure });
    assert.equal((await outcome(createArtemisClient().use(async () => 5))).error.name, "TypeError");
    assert.equal((await outcome(createArtemisClient().use(async () => ({ ok: 1 })).use(() => undefined))).error.name, "TypeError");
    assert.throws(() => createArtemisClient().use(async () => ({})).use(5), TypeError);
});

test("cleanups run newest first, each once, and a sibling's is left alone", () => {
    const log = [];
    const base = createArtemisClient().use(opening("rpc", log));
    const left = base.use(opening("left", log)).use(opening("deeper", log));
    const right = base.use(opening("right", log));
    assert.equal(typeof left[DISPOSE], "function");
    assert.equal(DISPOSE in createArtemisClient(), false);

    left[DISPOSE]();
    assert.deepEqual(log, ["deeper", "left", "rpc"]);
    left[DISPOSE]();
    disposeArtemisClient(left);
    assert.deepEqual(log, ["deeper", "left", "rpc"]);
    // The sibling still has its own to run; what it shared with the first has run and is not run again.
    disposeArtemisClient(right);
    assert.deepEqual(log, ["deeper", "left", "rpc", "right"]);
    disposeArtemisClient(base);
    assert.deepEqual(log, ["deeper", "left", "rpc", "right"]);

    // Disposing the base first leaves each branch its own.
    const order = [];
    const root = createArtemisClient().use(opening("root", order));
    const a = root.use(opening("a", order)), b = root.use(opening("b", order));
    disposeArtemisClient(root);
    disposeArtemisClient(b);
    disposeArtemisClient(a);
    assert.deepEqual(order, ["root", "b", "a"]);

    // The chain is followed through plugins that copied the client by other means.
    const copied = [];
    const client = createArtemisClient().use(opening("first", copied))
        .use(value => ({ ...value, spread: true }))
        .use(value => extendArtemisClient(value, { extended: true }))
        .use(opening("second", copied));
    disposeArtemisClient(client);
    assert.deepEqual(copied, ["second", "first"]);

    // A client with nothing registered, and a plain object, are left alone.
    disposeArtemisClient(createArtemisClient());
    disposeArtemisClient({});
    for (const bad of [undefined, null, 5]) assert.throws(() => disposeArtemisClient(bad), TypeError);
    assert.throws(() => withArtemisCleanup({}, "cleanup"), TypeError);
    assert.throws(() => withArtemisCleanup(null, () => {}), TypeError);
});

test("every cleanup runs when one throws, and disposal someone else wrote is one more of them", () => {
    const log = [];
    const first = new Error("first"), second = new Error("second");
    const client = createArtemisClient()
        .use(opening("bottom", log))
        .use(value => withArtemisCleanup(value, () => { log.push("throws first"); throw first; }))
        .use(opening("middle", log))
        .use(value => withArtemisCleanup(value, () => { log.push("throws second"); throw second; }))
        .use(opening("top", log));
    let thrown;
    try { disposeArtemisClient(client); } catch (error) { thrown = error; }
    assert.deepEqual(log, ["top", "throws second", "middle", "throws first", "bottom"]);
    // The later failure is on top and the earlier one beneath it, as a disposal that failed twice reports them.
    assert.equal(thrown.name, "SuppressedError");
    assert.equal(thrown.error, first);
    assert.equal(thrown.suppressed, second);
    disposeArtemisClient(client);
    assert.equal(log.length, 5);
    // One failure alone is thrown as it is.
    const only = createArtemisClient().use(value => withArtemisCleanup(value, () => { throw first; }));
    assert.throws(() => disposeArtemisClient(only), error => error === first);

    // A value that came with disposal of its own: that disposal runs last, once, with the value as this.
    const calls = [];
    const brought = { name: "socket", [DISPOSE]() { calls.push(this.name); } };
    const grown = createArtemisClient(brought).use(opening("x", calls));
    const twin = createArtemisClient(brought).use(opening("y", calls));
    disposeArtemisClient(grown);
    disposeArtemisClient(twin);
    assert.deepEqual(calls, ["x", "socket", "y"]);
    // A cleanup that registers nothing else can dispose its own client without going round.
    let self;
    const reentrant = [];
    self = withArtemisCleanup({}, () => { reentrant.push("in"); disposeArtemisClient(self); });
    disposeArtemisClient(self);
    assert.deepEqual(reentrant, ["in"]);
});

test("a list of plugins is applied in order, and a failure closes what the earlier ones opened", async () => {
    const log = [];
    const client = buildArtemisClient([opening("a", log), opening("b", log), value => extendArtemisClient(value, { c: 1 })], { start: 0 });
    assert.deepEqual(Object.keys(client), ["start", "a", "b", "c", "use"]);
    assert.equal(typeof client.then, "undefined");
    assert.deepEqual(log, []);
    disposeArtemisClient(client);
    assert.deepEqual(log, ["b", "a"]);
    assert.deepEqual(Object.keys(buildArtemisClient([])), ["use"]);
    assert.deepEqual(Object.keys(buildArtemisClient(new Set([value => extendArtemisClient(value, { s: 1 })]))), ["s", "use"]);

    // A chain of use that fails leaves the first two open; the list closes them, newest first, and passes the failure on.
    const failure = new Error("no payer");
    const chained = [];
    assert.throws(() => createArtemisClient().use(opening("a", chained)).use(opening("b", chained)).use(() => { throw failure; }), error => error === failure);
    assert.deepEqual(chained, []);
    const listed = [];
    assert.throws(() => buildArtemisClient([opening("a", listed), opening("b", listed), () => { throw failure; }, opening("never", listed)]), error => error === failure);
    assert.deepEqual(listed, ["b", "a"]);
    const forgot = [];
    assert.throws(() => buildArtemisClient([opening("a", forgot), () => undefined]), TypeError);
    assert.deepEqual(forgot, ["a"]);

    // The same with plugins that take their time, at whichever step the failure comes.
    const slow = [];
    const pending = buildArtemisClient([opening("a", slow), async value => opening("b", slow)(value), value => extendArtemisClient(value, { c: 1 })]);
    assert.equal(typeof pending.then, "function");
    const built = await pending;
    assert.deepEqual(Object.keys(built), ["a", "b", "c", "use"]);
    disposeArtemisClient(built);
    assert.deepEqual(slow, ["b", "a"]);
    for (const failing of [async () => { throw failure; }, () => { throw failure; }, () => Promise.reject(failure)]) {
        const closed = [];
        assert.deepEqual(await outcome(buildArtemisClient([opening("a", closed), async value => opening("b", closed)(value), failing, opening("never", closed)])), { error: failure });
        assert.deepEqual(closed, ["b", "a"]);
    }
    const returned = [];
    assert.equal((await outcome(buildArtemisClient([opening("a", returned), async () => 5]))).error.name, "TypeError");
    assert.deepEqual(returned, ["a"]);
    // A cleanup that fails while a failure is being passed on does not hide it.
    const cleanupFailure = new Error("close failed");
    let both;
    try { buildArtemisClient([value => withArtemisCleanup(value, () => { throw cleanupFailure; }), () => { throw failure; }]); } catch (error) { both = error; }
    assert.equal(both.name, "SuppressedError");
    assert.equal(both.error, cleanupFailure);
    assert.equal(both.suppressed, failure);

    for (const bad of [undefined, null, 5, {}]) assert.throws(() => buildArtemisClient(bad), TypeError);
    assert.throws(() => buildArtemisClient([() => ({}), 5]), TypeError);
    assert.throws(() => buildArtemisClient([], 5), TypeError);
    assert.equal(typeof buildArtemisClient([], null).use, "function");
});

/** A node that prices accounts by the rule, and counts what it was asked. */
function pricedRpc(perByte = 6960n, header = 128n) {
    const asked = [];
    return {
        asked,
        getMinimumBalanceForRentExemption(space) { return { send: async () => { asked.push(space); return perByte * (header + space); } }; }
    };
}

test("the price of an account is learned from two answers and then worked out", async () => {
    const rpc = pricedRpc();
    const { getMinimumBalance } = createArtemisMinimumBalance(rpc);
    assert.equal(await getMinimumBalance(165), 2039280n);
    assert.equal(await getMinimumBalance(165), 2039280n);
    assert.deepEqual(rpc.asked, [165n]);
    assert.equal(await getMinimumBalance(82), 1461600n);
    assert.deepEqual(rpc.asked, [165n, 82n]);
    // From here every size is answered without the node, the largest included.
    for (const space of [0, 1, 200, 3762, 10485760]) assert.equal(await getMinimumBalance(space), 6960n * (128n + BigInt(space)), String(space));
    assert.equal(await getMinimumBalance(1000, { withoutHeader: true }), 6960000n);
    assert.equal(await getMinimumBalance(0, { withoutHeader: true }), 0n);
    assert.equal(await getMinimumBalance(1000, null), 6960n * 1128n);
    assert.equal(await getMinimumBalance(1000, { withoutHeader: false }), 6960n * 1128n);
    assert.deepEqual(rpc.asked, [165n, 82n]);
    // Every call gives a promise, a known price included, and a refusal is a rejection and never a throw.
    assert.ok(getMinimumBalance(5) instanceof Promise);
    assert.ok(getMinimumBalance(5, { withoutHeader: true }) instanceof Promise);
    const refused = getMinimumBalance(5, { get withoutHeader() { throw new RangeError("no"); } });
    assert.ok(refused instanceof Promise);
    await assert.rejects(refused, RangeError);

    // Without the header and with nothing learned: the price of the header alone is asked for, as Kit does, and counts as an answer.
    const fresh = pricedRpc();
    const bytesOnly = createArtemisMinimumBalance(fresh);
    assert.equal(await bytesOnly.getMinimumBalance(100, { withoutHeader: true }), 696000n);
    assert.deepEqual(fresh.asked, [0n]);
    assert.equal(await bytesOnly.getMinimumBalance(100, { withoutHeader: true }), 696000n);
    assert.equal(await bytesOnly.getMinimumBalance(50), 6960n * 178n);
    assert.equal(await bytesOnly.getMinimumBalance(9999), 6960n * 10127n);
    assert.deepEqual(fresh.asked, [0n, 50n]);

    // Calls made together for one size share a request.
    const together = pricedRpc();
    const shared = createArtemisMinimumBalance(together);
    assert.deepEqual(await Promise.all([165, 165, 82, 165, 82].map(space => shared.getMinimumBalance(space))), [2039280n, 2039280n, 1461600n, 2039280n, 1461600n]);
    assert.deepEqual(together.asked, [165n, 82n]);

    for (const bad of [-1, 1.5, NaN, "165", null, undefined, -1n]) await assert.rejects(getMinimumBalance(bad), RangeError);
    assert.throws(() => createArtemisMinimumBalance({}), TypeError);
    assert.throws(() => createArtemisMinimumBalance(rpc, { maxAgeMs: -1 }), RangeError);
    assert.throws(() => createArtemisMinimumBalance(rpc, { now: 5 }), TypeError);
    assert.throws(() => createArtemisMinimumBalance(rpc, 5), TypeError);
});

test("answers that do not fit the rule are never extended, and a learned price grows old", async () => {
    // A different header, a price with a remainder, and a price that is not a line: each size is asked for.
    const odd = [
        { getMinimumBalanceForRentExemption: space => ({ send: async () => 6960n * (100n + space) }) },
        { getMinimumBalanceForRentExemption: space => ({ send: async () => (128n + space) * 6960n / 7n }) },
        { getMinimumBalanceForRentExemption: space => ({ send: async () => space * space + 890880n }) },
        { getMinimumBalanceForRentExemption: () => ({ send: async () => 890880n }) }
    ];
    for (const node of odd) {
        let asked = 0;
        const rpc = { getMinimumBalanceForRentExemption(space) { asked++; return node.getMinimumBalanceForRentExemption(space); } };
        const { getMinimumBalance } = createArtemisMinimumBalance(rpc);
        for (const space of [165, 82, 200, 300]) {
            assert.equal(await getMinimumBalance(space), await node.getMinimumBalanceForRentExemption(BigInt(space)).send());
        }
        assert.equal(asked, 4);
    }

    // The price is asked for again once it is older than allowed, and what was in flight across that is not trusted.
    let time = 1000, perByte = 6960n;
    const asked = [];
    const rpc = { getMinimumBalanceForRentExemption(space) { return { send: async () => { asked.push(space); return perByte * (128n + space); } }; } };
    const { getMinimumBalance } = createArtemisMinimumBalance(rpc, { maxAgeMs: 60000, now: () => time });
    await getMinimumBalance(165);
    await getMinimumBalance(82);
    time += 59999;
    assert.equal(await getMinimumBalance(500), 6960n * 628n);
    assert.equal(asked.length, 2);
    time += 1;
    perByte = 696n;
    assert.equal(await getMinimumBalance(500), 696n * 628n);
    assert.equal(await getMinimumBalance(165), 696n * 293n);
    assert.equal(await getMinimumBalance(1), 696n * 129n);
    assert.equal(asked.length, 4);

    // With no remembering, every call is a request, as with Kit.
    const plain = pricedRpc();
    const always = createArtemisMinimumBalance(plain, { maxAgeMs: 0 });
    await Promise.all([165, 165, 82].map(space => always.getMinimumBalance(space)));
    await always.getMinimumBalance(165);
    await always.getMinimumBalance(10, { withoutHeader: true });
    assert.deepEqual(plain.asked, [165n, 165n, 82n, 165n, 0n]);

    // A request that fails is a failure for its callers and teaches nothing.
    let fail = true;
    const flaky = { getMinimumBalanceForRentExemption(space) { return { send: async () => { if (fail) throw new Error("offline"); return 6960n * (128n + space); } }; } };
    const retried = createArtemisMinimumBalance(flaky);
    await assert.rejects(retried.getMinimumBalance(165), /offline/);
    fail = false;
    assert.equal(await retried.getMinimumBalance(165), 2039280n);
    // An answer that is not a whole number is refused.
    const wrong = createArtemisMinimumBalance({ getMinimumBalanceForRentExemption: () => ({ send: async () => "890880" }) });
    await assert.rejects(wrong.getMinimumBalance(0), RangeError);
});

test("the price is kept five minutes, an odd answer is distrusted as long, and nothing asked before is trusted after", async () => {
    const turn = () => new Promise(resolve => setTimeout(resolve, 0));
    // Five minutes unless told otherwise, to the millisecond, and for the price of bytes alone as well.
    let time = 0;
    const steady = pricedRpc();
    const byDefault = createArtemisMinimumBalance(steady, { now: () => time });
    assert.equal(await byDefault.getMinimumBalance(0n), 890880n);
    assert.equal(await byDefault.getMinimumBalance(82n), 1461600n);
    time = 299999;
    assert.equal(await byDefault.getMinimumBalance(500), 6960n * 628n);
    assert.equal(await byDefault.getMinimumBalance(7, { withoutHeader: true }), 48720n);
    assert.deepEqual(steady.asked, [0n, 82n]);
    time = 300000;
    assert.equal(await byDefault.getMinimumBalance(7, { withoutHeader: true }), 48720n);
    assert.deepEqual(steady.asked, [0n, 82n, 0n]);
    assert.equal(await createArtemisMinimumBalance(pricedRpc(), null).getMinimumBalance(0), 890880n);

    // A node whose first two answers disagree is asked for every size, however its later answers look, until that age has passed.
    let clock = 0, answers = 0;
    const settling = { getMinimumBalanceForRentExemption: space => ({ send: async () => { answers++; return answers === 1 ? 5n : 6960n * (128n + space); } }) };
    const wary = createArtemisMinimumBalance(settling, { maxAgeMs: 1000, now: () => clock });
    assert.equal(await wary.getMinimumBalance(1), 5n);
    for (const space of [2, 3, 4, 5]) assert.equal(await wary.getMinimumBalance(space), 6960n * (128n + BigInt(space)));
    assert.equal(answers, 5);
    clock = 999;
    assert.equal(await wary.getMinimumBalance(6), 6960n * 134n);
    assert.equal(answers, 6);
    clock = 1000;
    for (const space of [6, 7, 8, 9]) assert.equal(await wary.getMinimumBalance(space), 6960n * (128n + BigInt(space)));
    assert.equal(answers, 8);

    // A request sent before the price grew old answers after it: its caller gets it, and the new price is not worked out from it.
    let when = 0, rate = 6960n;
    const held = [];
    const slow = { getMinimumBalanceForRentExemption: space => ({ send: () => new Promise(resolve => { const balance = rate * (128n + space); held.push(() => resolve(balance)); }) }) };
    const patient = createArtemisMinimumBalance(slow, { maxAgeMs: 1000, now: () => when });
    const first = patient.getMinimumBalance(10);
    await turn();
    held[0]();
    assert.equal(await first, 6960n * 138n);
    const late = patient.getMinimumBalance(20);
    await turn();
    when = 1000;
    rate = 696n;
    // The same size again, after the age: a request of its own, not the one still in flight.
    const fresh = patient.getMinimumBalance(20);
    await turn();
    assert.equal(held.length, 3);
    held[2]();
    assert.equal(await fresh, 696n * 148n);
    held[1]();
    assert.equal(await late, 6960n * 148n);
    const next = patient.getMinimumBalance(40);
    await turn();
    held[3]();
    assert.equal(await next, 696n * 168n);
    assert.equal(await patient.getMinimumBalance(50), 696n * 178n);
    assert.equal(held.length, 4);
});

test("accounts are fetched as raw bytes in the order asked", async () => {
    const DATA = "AQID", address = n => "1".repeat(31) + n;
    const account = { data: [DATA, "base64"], executable: false, lamports: 5n, owner: "1".repeat(32), space: 3n };
    const calls = [];
    const rpc = {
        getAccountInfo(target, config) { return { send: async () => { calls.push(["one", target, config.encoding]); return { context: { slot: 9n }, value: target === address("2") ? null : account }; } }; },
        getMultipleAccounts(targets, config) {
            return { send: async () => { calls.push(["many", targets.length, config.encoding]); return { context: { slot: 9n }, value: targets.map(target => target === address("2") ? null : account) }; } };
        }
    };
    const { fetchAccounts } = createArtemisAccountFetching(rpc);
    assert.deepEqual(await fetchAccounts([]), []);
    assert.deepEqual(calls, []);
    assert.deepEqual(await fetchAccounts([address("3")]), [{ address: address("3"), exists: true, data: new Uint8Array([1, 2, 3]), executable: false, lamports: 5n, programAddress: "1".repeat(32), space: 3n }]);
    assert.deepEqual(await fetchAccounts([address("2")]), [{ address: address("2"), exists: false }]);
    const several = await fetchAccounts([address("3"), address("2"), address("4")]);
    assert.deepEqual(several.map(each => [each.address, each.exists]), [[address("3"), true], [address("2"), false], [address("4"), true]]);
    assert.ok(Array.isArray(several));
    assert.deepEqual(calls, [["one", address("3"), "base64"], ["one", address("2"), "base64"], ["many", 3, "base64"]]);
    // More than a node answers at once: several requests, one list back.
    calls.length = 0;
    const many = Array.from({ length: 250 }, (_, i) => address("3"));
    assert.equal((await fetchAccounts(many)).length, 250);
    assert.deepEqual(calls.map(call => call[1]).sort((a, b) => a - b), [50, 100, 100]);
    // An RPC with only the request for many is enough.
    const only = createArtemisAccountFetching({ getMultipleAccounts: rpc.getMultipleAccounts });
    assert.equal((await only.fetchAccounts([address("3")]))[0].exists, true);
    await assert.rejects(fetchAccounts("address"), TypeError);
    assert.throws(() => createArtemisAccountFetching({}), TypeError);

    const both = createArtemisRpcInterfaces({ ...rpc, ...pricedRpc() });
    assert.deepEqual(Object.keys(both), ["getMinimumBalance", "fetchAccounts"]);
    assert.equal(await both.getMinimumBalance(0), 890880n);
    // As a plugin: the client gains the two functions beside its rpc.
    const client = createArtemisClient({ rpc: { ...rpc, ...pricedRpc() } }).use(value => extendArtemisClient(value, createArtemisRpcInterfaces(value.rpc)));
    assert.deepEqual(Object.keys(client), ["rpc", "getMinimumBalance", "fetchAccounts", "use"]);
    assert.equal(await client.getMinimumBalance(165), 2039280n);
});

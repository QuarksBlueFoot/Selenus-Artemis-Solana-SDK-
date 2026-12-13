"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const accounts = require("./accounts-core.js");
const { createArtemisRpc } = require("./rpc-api-core.js");
const { compileArtemisLayout } = require("./binary-core.js");
const { encodeArtemisAddress } = require("./address-core.js");

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const authority = { kind: "option", item: "address", tag: "u32", fixed: true };
const tokenAccount = compileArtemisLayout({ kind: "struct", fields: [
    ["mint", "address"], ["owner", "address"], ["amount", "u64"], ["delegate", authority],
    ["state", { kind: "enum", variants: ["uninitialized", "initialized", "frozen"] }],
    ["isNative", { kind: "option", item: "u64", tag: "u32", fixed: true }],
    ["delegatedAmount", "u64"], ["closeAuthority", authority]
] });
const address = n => encodeArtemisAddress(new Uint8Array(32).fill(n % 251).map((v, i) => i < 4 ? (n >>> (8 * i)) & 255 : v));
const MINT = address(7), OWNER = address(9);
const holding = (n, extra = {}) => ({ mint: MINT, owner: OWNER, amount: BigInt(n) * 1000n + 2n ** 40n, delegate: null, state: "initialized", isNative: null, delegatedAmount: 0n, closeAuthority: null, ...extra });

/** A node holding token accounts at address(1..count); every third address above 300 is empty. */
function ledger(count) {
    const store = new Map();
    for (let n = 1; n <= count; n++) if (n < 300 || n % 3 !== 0) store.set(address(n), tokenAccount.encode(holding(n)));
    const calls = [];
    let slot = 1000;
    const answer = (bytes, slice) => {
        const data = slice ? bytes.subarray(slice.offset, slice.offset + slice.length) : bytes;
        return { data: [Buffer.from(data).toString("base64"), "base64"], executable: false, lamports: 2039280, owner: TOKEN_PROGRAM, rentEpoch: 18446744073709551615n.toString(), space: bytes.length };
    };
    const host = { request(body) {
        const { id, method, params } = JSON.parse(body);
        calls.push({ method, params, bytes: 0 });
        let result;
        if (method === "getAccountInfo") {
            const bytes = store.get(params[0]);
            result = { context: { slot: ++slot }, value: bytes ? answer(bytes, params[1].dataSlice) : null };
        } else if (method === "getMultipleAccounts") {
            if (params[0].length > 100) return Promise.resolve(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: "Too many inputs provided; max 100" } }));
            if (params[1].minContextSlot !== undefined && params[1].minContextSlot > slot + 1) throw new Error("slot not reached");
            result = { context: { slot: ++slot }, value: params[0].map(key => store.has(key) ? answer(store.get(key), params[1].dataSlice) : null) };
        } else {
            const matches = [...store].filter(([, bytes]) => params[1].filters.every(filter => "dataSize" in filter ? bytes.length === filter.dataSize
                : Buffer.from(filter.memcmp.bytes, "base64").every((byte, i) => bytes[filter.memcmp.offset + i] === byte)));
            const list = matches.map(([pubkey, bytes]) => ({ pubkey, account: answer(bytes, params[1].dataSlice) }));
            result = params[1].withContext ? { context: { slot }, value: list } : list;
        }
        const text = JSON.stringify({ jsonrpc: "2.0", id, result }).replace('"18446744073709551615"', "18446744073709551615");
        calls.at(-1).bytes = text.length;
        return Promise.resolve(text);
    } };
    return { store, calls, rpc: createArtemisRpc(host, { coalesce: false }) };
}

test("one account is Kit's record, decoded by the layout", async () => {
    const { rpc, calls } = ledger(5);
    const raw = await accounts.fetchArtemisAccount(rpc, address(2));
    assert.deepStrictEqual(Object.keys(raw), ["executable", "lamports", "programAddress", "space", "address", "data", "exists"]);
    assert.equal(Object.isFrozen(raw), true);
    assert.deepStrictEqual({ ...raw, data: null }, { executable: false, lamports: 2039280n, programAddress: TOKEN_PROGRAM, space: 165n, address: address(2), data: null, exists: true });
    assert.deepStrictEqual(raw.data, tokenAccount.encode(holding(2)));
    const decoded = await accounts.fetchArtemisAccount(rpc, address(2), tokenAccount, { commitment: "processed", minContextSlot: 3n });
    assert.deepStrictEqual(decoded.data, holding(2));
    assert.deepStrictEqual(calls.at(-1).params, [address(2), { commitment: "processed", minContextSlot: 3, encoding: "base64" }]);
    assert.deepStrictEqual(await accounts.fetchArtemisAccount(rpc, address(77), tokenAccount), { address: address(77), exists: false });
    assert.deepStrictEqual(accounts.parseArtemisAccount("a", null), { address: "a", exists: false });
    // A layout that does not fit the bytes names the account.
    const short = compileArtemisLayout({ kind: "struct", fields: [["mint", "address"]] });
    await assert.rejects(accounts.fetchArtemisAccount(rpc, address(2), short), new RegExp("Account " + address(2) + " does not match the layout"));
    assert.throws(() => accounts.parseArtemisAccount("a", { data: "3Bxs", owner: "x" }), /was not answered as base64/);
    await assert.rejects(accounts.fetchArtemisAccount(rpc, address(2), {}), TypeError);
    await assert.rejects(accounts.fetchArtemisAccount({}, address(2)), TypeError);
    await assert.rejects(accounts.fetchArtemisAccount(rpc, address(2), null, { abortSignal: AbortSignal.abort() }));
});

test("many accounts are read in requests of 100 that never go back in time", async () => {
    const { rpc, calls } = ledger(450);
    const wanted = Array.from({ length: 450 }, (_, i) => address(450 - i));
    const all = await accounts.fetchArtemisAccounts(rpc, wanted, tokenAccount, { commitment: "confirmed" });
    assert.equal(all.length, 450);
    assert.equal(Object.isFrozen(all), true);
    all.forEach((account, i) => {
        const n = 450 - i;
        assert.equal(account.address, address(n));
        if (n >= 300 && n % 3 === 0) assert.equal(account.exists, false);
        else assert.deepStrictEqual(account.data, holding(n));
    });
    assert.deepEqual(calls.map(call => call.params[0].length), [100, 100, 100, 100, 50]);
    // The first answer was at slot 1001; every later request required it.
    assert.deepEqual(calls.map(call => call.params[1].minContextSlot), [undefined, 1001, 1001, 1001, 1001]);
    assert.equal(calls.every(call => call.params[1].commitment === "confirmed" && call.params[1].encoding === "base64" && !("maxConcurrentRequests" in call.params[1])), true);
    // A caller's own floor is kept when it is higher.
    calls.length = 0;
    await assert.rejects(accounts.fetchArtemisAccounts(rpc, wanted, null, { minContextSlot: 5000n }), /slot not reached/);
    calls.length = 0;
    await accounts.fetchArtemisAccounts(rpc, wanted.slice(0, 150), null, { minContextSlot: 1000n });
    assert.deepEqual(calls.map(call => call.params[1].minContextSlot), [1000, 1006]);
    assert.deepStrictEqual(await accounts.fetchArtemisAccounts(rpc, []), []);
    assert.equal(calls.length, 2);
    await assert.rejects(accounts.fetchArtemisAccounts(rpc, wanted, null, { maxConcurrentRequests: 0 }), RangeError);
    // One lane reads the chunks one after another, in order.
    calls.length = 0;
    await accounts.fetchArtemisAccounts(rpc, wanted, null, { maxConcurrentRequests: 1 });
    assert.deepEqual(calls.map(call => call.params[0][0]), [address(450), address(350), address(250), address(150), address(50)]);
    // How many requests run at once is this function's business, not the node's.
    assert.equal(calls.some(call => "maxConcurrentRequests" in call.params[1]), false);
    // A node that answers from an older slot than the caller required does not lower the caller's floor.
    const floors = [];
    const stale = { getMultipleAccounts: (keys, config) => ({ send: async () => { floors.push(config.minContextSlot); return { context: { slot: 5n }, value: keys.map(() => null) }; } }) };
    await accounts.fetchArtemisAccounts(stale, wanted.slice(0, 250), null, { minContextSlot: 1000n });
    assert.deepEqual(floors, [1000n, 1000n, 1000n]);
    // A node that answers the wrong number of accounts is not trusted.
    const lying = { getMultipleAccounts: () => ({ send: async () => ({ context: { slot: 1n }, value: [null] }) }) };
    await assert.rejects(accounts.fetchArtemisAccounts(lying, [address(1), address(2)]), /different number of accounts/);
});

test("named fields are fetched as the one byte range that holds them", async () => {
    const { rpc, calls } = ledger(120);
    const wanted = Array.from({ length: 120 }, (_, i) => address(i + 1));
    const full = await accounts.fetchArtemisAccounts(rpc, wanted, tokenAccount);
    const fullBytes = calls.reduce((sum, call) => sum + call.bytes, 0);
    calls.length = 0;
    const amounts = await accounts.fetchArtemisAccountFields(rpc, wanted.concat(address(999)), tokenAccount, ["amount"]);
    assert.deepEqual(calls.map(call => call.params[1].dataSlice), [{ offset: 64, length: 8 }, { offset: 64, length: 8 }]);
    amounts.slice(0, 120).forEach((account, i) => {
        assert.deepStrictEqual(account.data, { amount: full[i].data.amount });
        assert.equal(account.space, 165n);
        assert.equal(Object.isFrozen(account.data), true);
    });
    assert.deepStrictEqual(amounts[120], { address: address(999), exists: false });
    // Eight bytes of data per account instead of 165.
    const sliceBytes = calls.reduce((sum, call) => sum + call.bytes, 0);
    assert.ok(sliceBytes * 2 < fullBytes, sliceBytes + " against " + fullBytes);
    // Several fields are one range from the first to the last.
    calls.length = 0;
    const [pair] = await accounts.fetchArtemisAccountFields(rpc, [address(4)], tokenAccount, ["state", "owner"]);
    assert.deepEqual(calls[0].params[1].dataSlice, { offset: 32, length: 77 });
    assert.deepStrictEqual(pair.data, { state: "initialized", owner: OWNER });
    assert.throws(() => accounts.fetchArtemisAccountFields(rpc, wanted, tokenAccount, ["nope"]), /Field nope has no fixed position/);
    assert.throws(() => accounts.fetchArtemisAccountFields(rpc, wanted, tokenAccount, ["__proto__"]), RangeError);
    assert.throws(() => accounts.fetchArtemisAccountFields(rpc, wanted, tokenAccount, "amount"), TypeError);
    // A layout object from elsewhere may keep its offsets in an ordinary object; an inherited name is still not a field.
    const foreign = { ...tokenAccount, fieldOffsets: { ...tokenAccount.fieldOffsets } };
    assert.throws(() => accounts.fetchArtemisAccountFields(rpc, wanted, foreign, ["constructor"]), /Field constructor has no fixed position/);
    assert.throws(() => accounts.artemisAccountFilters(foreign, { toString: 1 }), /Field toString has no fixed position/);
    assert.throws(() => accounts.fetchArtemisAccountFields(rpc, wanted, tokenAccount, [5]), RangeError);
    // An account shorter than the range is refused by name, not read as zeros.
    const { rpc: other, store } = ledger(2);
    store.set(address(2), new Uint8Array(70));
    await assert.rejects(accounts.fetchArtemisAccountFields(other, [address(1), address(2)], tokenAccount, ["amount"]), new RegExp("Account " + address(2) + " is too short"));
});

test("a layout writes the filters that select its accounts", async () => {
    assert.deepStrictEqual(accounts.artemisAccountFilters(tokenAccount), [{ dataSize: 165n }]);
    const byOwner = accounts.artemisAccountFilters(tokenAccount, { owner: OWNER });
    assert.deepStrictEqual(byOwner, [{ dataSize: 165n }, { memcmp: { offset: 32n, bytes: Buffer.from(new Uint8Array(32).fill(9).map((v, i) => i < 4 ? [9, 0, 0, 0][i] : v)).toString("base64"), encoding: "base64" } }]);
    assert.equal(Object.isFrozen(byOwner) && Object.isFrozen(byOwner[1]) && Object.isFrozen(byOwner[1].memcmp), true);
    // Adjacent fields become one comparison; a gap starts another.
    const joined = accounts.artemisAccountFilters(tokenAccount, { owner: OWNER, mint: MINT, amount: 5n, state: "frozen" });
    assert.deepEqual(joined.map(filter => filter.dataSize ?? [filter.memcmp.offset, Buffer.from(filter.memcmp.bytes, "base64").length]), [165n, [0n, 72], [108n, 1]]);
    assert.equal(Buffer.from(joined[2].memcmp.bytes, "base64")[0], 2);
    // More than 128 adjacent bytes are split, since a node compares no more at once.
    const wide = compileArtemisLayout({ kind: "struct", fields: [["tag", { kind: "constant", bytes: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) }], ["a", { kind: "bytes", length: 100 }], ["b", { kind: "bytes", length: 100 }], ["tail", { kind: "bytes", maxLength: 10 }]] });
    const split = accounts.artemisAccountFilters(wide, { b: new Uint8Array(100).fill(2), a: new Uint8Array(100).fill(1) });
    assert.deepEqual(split.map(filter => [filter.memcmp.offset, Buffer.from(filter.memcmp.bytes, "base64").length]), [[0n, 108], [108n, 100]]);
    assert.deepEqual(accounts.artemisAccountFilters(wide).map(filter => filter.memcmp.offset), [0n]);
    const long = compileArtemisLayout({ kind: "struct", fields: [["blob", { kind: "bytes", length: 300 }]] });
    assert.deepEqual(accounts.artemisAccountFilters(long, { blob: new Uint8Array(300) }).map(filter => filter.dataSize ?? [filter.memcmp.offset, Buffer.from(filter.memcmp.bytes, "base64").length]),
        [300n, [0n, 128], [128n, 128], [256n, 44]]);
    assert.throws(() => accounts.artemisAccountFilters(wide, { tail: new Uint8Array(1) }), /Field tail has no fixed position/);
    assert.throws(() => accounts.artemisAccountFilters(tokenAccount, { amount: -1n }), RangeError);
    assert.throws(() => accounts.artemisAccountFilters(tokenAccount, ["amount"]), TypeError);
    assert.throws(() => accounts.artemisAccountFilters({}), TypeError);

    const { rpc, calls, store } = ledger(40);
    store.set(address(500), tokenAccount.encode(holding(500, { state: "frozen", owner: address(3) })));
    store.set(address(501), tokenAccount.encode(holding(501, { state: "frozen" })));
    store.set(address(502), new Uint8Array(82));
    const frozen = await accounts.findArtemisProgramAccounts(rpc, TOKEN_PROGRAM, tokenAccount, { where: { state: "frozen", owner: OWNER }, commitment: "finalized" });
    assert.deepStrictEqual(frozen.map(account => [account.address, account.data.amount, account.exists]), [[address(501), holding(501).amount, true]]);
    assert.deepStrictEqual(Object.keys(calls.at(-1).params[1]).sort(), ["encoding", "filters"]);
    assert.equal(calls.at(-1).params[1].filters.length, 3);
    // Selected on the node and projected on the node: addresses and one field.
    const owners = await accounts.findArtemisProgramAccounts(rpc, TOKEN_PROGRAM, tokenAccount, { where: { state: "frozen" }, fields: ["owner"] });
    assert.deepStrictEqual(owners.map(account => account.data), [{ owner: address(3) }, { owner: OWNER }]);
    assert.deepEqual(calls.at(-1).params[1].dataSlice, { offset: 32, length: 32 });
    const none = await accounts.findArtemisProgramAccounts(rpc, TOKEN_PROGRAM, tokenAccount, { fields: [], where: { state: "frozen" } });
    assert.deepStrictEqual(none.map(account => account.data), [{}, {}]);
    assert.deepEqual(calls.at(-1).params[1].dataSlice, { offset: 0, length: 0 });
    // A caller's own filter is sent after the layout's, and a context wrapper is read through.
    const wrapped = { getProgramAccounts: (program, config) => ({ send: async () => ({ context: { slot: 1n }, value: await rpc.getProgramAccounts(program, config).send() }) }) };
    const extra = await accounts.findArtemisProgramAccounts(wrapped, TOKEN_PROGRAM, tokenAccount, { filters: [{ memcmp: { offset: 0n, bytes: Buffer.from(new Uint8Array(32).fill(7).map((v, i) => i < 4 ? [7, 0, 0, 0][i] : v)).toString("base64"), encoding: "base64" } }] });
    assert.equal(extra.length, 42);
    assert.equal(calls.at(-1).params[1].filters.length, 2);
});

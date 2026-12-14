"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createArtemisRpc, ArtemisRpcError, ARTEMIS_RPC_METHODS } = require("./rpc-api-core.js");
const { parseArtemisRpcJson, artemisRpcJsonCodec } = require("./rpc-json.js");
const { createArtemisRpcTransport, ArtemisKitRpcProtocolError } = require("./kit-rpc-core.js");
const { withLegacyAbort, isAbortError } = require("./legacy-abort.cjs");

const ADDRESS = "4zvwRjXUKGfvwnParsHAS3HuSVzV5cA4McphgmoCtajS";
/** A host that records each request body and answers with `reply(request)` as the result, or with raw text. */
function recordingHost(reply = () => null) {
    const bodies = [], signals = [];
    return { bodies, signals, request(body, signal) {
        bodies.push(body); signals.push(signal);
        const request = JSON.parse(body), answer = reply(request);
        return Promise.resolve(typeof answer === "string" ? answer.replaceAll("$ID", JSON.stringify(request.id)) :
            JSON.stringify({ jsonrpc: "2.0", id: request.id, result: answer }));
    } };
}
const sent = async pending => { await pending.send(); };

test("a request carries Kit's default commitment and nothing else is added", async () => {
    const host = recordingHost(), rpc = createArtemisRpc(host);
    assert.equal(Object.isFrozen(rpc), true);
    for (const method of ARTEMIS_RPC_METHODS) assert.equal(typeof rpc[method], "function", method);
    assert.equal(ARTEMIS_RPC_METHODS.length, 54);
    const cases = [
        [rpc.getBalance(ADDRESS), [ADDRESS, { commitment: "confirmed" }]],
        [rpc.getBalance(ADDRESS, { commitment: "finalized" }), [ADDRESS]],
        [rpc.getBalance(ADDRESS, { commitment: "processed" }), [ADDRESS, { commitment: "processed" }]],
        [rpc.getBalance(ADDRESS, { minContextSlot: 5n }), [ADDRESS, { minContextSlot: 5, commitment: "confirmed" }]],
        [rpc.getBalance(ADDRESS, { commitment: "finalized", minContextSlot: 5n }), [ADDRESS, { minContextSlot: 5 }]],
        [rpc.getBalance(ADDRESS, { commitment: undefined, minContextSlot: 5n }), [ADDRESS, { minContextSlot: 5 }]],
        [rpc.getSlot(), [{ commitment: "confirmed" }]],
        [rpc.getSlot({ commitment: "finalized" }), []],
        [rpc.getBlocks(1n), [1, null, { commitment: "confirmed" }]],
        [rpc.getBlocks(1n, 9n, { commitment: "finalized" }), [1, 9]],
        [rpc.getBlocks(1n, undefined, { commitment: "finalized" }), [1, null]],
        [rpc.getTokenAccountsByOwner(ADDRESS, { mint: ADDRESS }, { commitment: "finalized", encoding: "base64" }), [ADDRESS, { mint: ADDRESS }, { encoding: "base64" }]],
        [rpc.sendTransaction("AQ==", { encoding: "base64" }), ["AQ==", { encoding: "base64", preflightCommitment: "confirmed" }]],
        [rpc.sendTransaction("AQ==", { preflightCommitment: "finalized", commitment: "x" }), ["AQ==", { commitment: "x" }]],
        [rpc.getGenesisHash(), []],
        [rpc.getSignatureStatuses(["a"], { searchTransactionHistory: true }), [["a"], { searchTransactionHistory: true }]],
        // A configuration position holding something that is not an object is left alone.
        [rpc.getBalance(ADDRESS, "odd"), [ADDRESS, "odd"]],
        [rpc.request("getBalance", [ADDRESS]), [ADDRESS, { commitment: "confirmed" }]],
        // Named parameters, as indexer extensions take them, pass through untouched.
        [rpc.request("getAsset", { id: ADDRESS, options: { showFungible: true } }), { id: ADDRESS, options: { showFungible: true } }],
        [rpc.request("getHealth"), []]
    ];
    for (const [pending] of cases) await sent(pending);
    cases.forEach(([, params], index) => assert.deepEqual(JSON.parse(host.bodies[index]).params, params, "case " + index));
    assert.equal(host.bodies[0], '{"jsonrpc":"2.0","id":"0","method":"getBalance","params":["' + ADDRESS + '",{"commitment":"confirmed"}]}');
    assert.deepEqual(host.bodies.map(body => JSON.parse(body).id), cases.map((_, index) => String(index)));

    const finalized = recordingHost(), quiet = createArtemisRpc(finalized, { defaultCommitment: "finalized" });
    await sent(quiet.getBalance(ADDRESS));
    await sent(quiet.getBalance(ADDRESS, { commitment: "confirmed" }));
    assert.deepEqual(finalized.bodies.map(body => JSON.parse(body).params), [[ADDRESS], [ADDRESS, { commitment: "confirmed" }]]);
    assert.throws(() => createArtemisRpc(host, { defaultCommitment: "recent" }), TypeError);
    assert.throws(() => createArtemisRpc(null), TypeError);
    assert.throws(() => createArtemisRpc(host, { maxResponseChars: 0 }), RangeError);
});

test("an unusable parameter is refused where the call is written", () => {
    const host = recordingHost(), rpc = createArtemisRpc(host);
    assert.throws(() => rpc.getBlock(2n ** 53n), /getBlock: integer 9007199254740992 at params\[0\] is outside the safe range/);
    assert.throws(() => rpc.getBalance(ADDRESS, { minContextSlot: -(2n ** 53n) }), /at params\[1\]\.minContextSlot/);
    assert.throws(() => rpc.getProgramAccounts(ADDRESS, { filters: [{ dataSize: 2n ** 64n }] }), /params\[1\]\.filters\[0\]\.dataSize/);
    rpc.getBlock(2n ** 53n - 1n);
    assert.throws(() => rpc.getBalance(Symbol("a")), TypeError);
    assert.throws(() => rpc.getSlot({ minContextSlot: 1.5e300 }), RangeError);
    assert.throws(() => rpc.request("get Balance", []), TypeError);
    assert.throws(() => rpc.request("getBalance", "text"), TypeError);
    assert.throws(() => rpc.request("x".repeat(65)), TypeError);
    assert.equal(host.bodies.length, 0);
    const small = createArtemisRpc(host, { maxRequestChars: 80 });
    return assert.rejects(small.getBalance(ADDRESS).send(), ArtemisKitRpcProtocolError);
});

test("integers are bigint except where Kit keeps a number", async () => {
    const results = {
        getBalance: [{ context: { slot: 5 }, value: 12345678901234567890 }, '{"context":{"slot":5},"value":12345678901234567890}',
            { context: { slot: 5n }, value: 12345678901234567890n }],
        getTokenAccountBalance: [null, '{"context":{"slot":7},"value":{"amount":"15","decimals":6,"uiAmount":1.5e-5,"uiAmountString":"0.000015"}}',
            { context: { slot: 7n }, value: { amount: "15", decimals: 6, uiAmount: 1.5e-5, uiAmountString: "0.000015" } }],
        getTokenSupply: [null, '{"context":{"slot":7},"value":{"amount":"3","decimals":0,"uiAmount":3.0,"uiAmountString":"3"}}',
            { context: { slot: 7n }, value: { amount: "3", decimals: 0, uiAmount: 3, uiAmountString: "3" } }],
        // The same member names outside their path are ordinary integers.
        getSlot: [null, '{"decimals":6,"uiAmount":3.0,"value":{"decimals":1}}', { decimals: 6n, uiAmount: 3n, value: { decimals: 1n } }],
        getVersion: [null, '{"feature-set":3640012085,"solana-core":"4.5.0"}', { "feature-set": 3640012085, "solana-core": "4.5.0" }],
        getClusterNodes: [null, '[{"featureSet":1,"shredVersion":2,"pubkey":"a","rpc":null},{"featureSet":null,"shredVersion":3,"other":4}]',
            [{ featureSet: 1, shredVersion: 2, pubkey: "a", rpc: null }, { featureSet: null, shredVersion: 3, other: 4n }]],
        getInflationRate: [null, '{"epoch":100,"foundation":0,"total":0.0415,"validator":0.0415}', { epoch: 100n, foundation: 0, total: 0.0415, validator: 0.0415 }],
        getMultipleAccounts: [null, '{"context":{"slot":1},"value":[null,{"lamports":2039280,"space":165,"rentEpoch":18446744073709551615,"data":{"program":"spl-token","space":165,' +
            '"parsed":{"type":"account","info":{"tokenAmount":{"amount":"1","decimals":9,"uiAmount":1e-9},"extensions":[{"state":{"currentRate":5,"other":5}}],"decimals":9}}}}]}',
            { context: { slot: 1n }, value: [null, { lamports: 2039280n, space: 165n, rentEpoch: 18446744073709551615n, data: { program: "spl-token", space: 165n,
                parsed: { type: "account", info: { tokenAmount: { amount: "1", decimals: 9, uiAmount: 1e-9 }, extensions: [{ state: { currentRate: 5, other: 5n } }], decimals: 9 } } } }] }],
        // Program accounts answer with or without a context wrapper.
        getProgramAccounts: [null, '[{"pubkey":"a","account":{"lamports":1,"data":{"parsed":{"info":{"decimals":2,"supply":"1"}}}}}]',
            [{ pubkey: "a", account: { lamports: 1n, data: { parsed: { info: { decimals: 2, supply: "1" } } } } }]],
        getTransaction: [null, '{"slot":9,"blockTime":1700000000,"version":0,"meta":{"fee":5000,"computeUnitsConsumed":150,"innerInstructions":[{"index":1,"instructions":[{"programIdIndex":2,"accounts":[0,1],"data":"x","stackHeight":2}]}],' +
            '"preTokenBalances":[{"accountIndex":1,"uiTokenAmount":{"decimals":6,"uiAmount":null,"amount":"0"}}],"rewards":[{"commission":7,"lamports":-1,"postBalance":2}]},' +
            '"transaction":{"message":{"header":{"numRequiredSignatures":1,"numReadonlySignedAccounts":0,"numReadonlyUnsignedAccounts":1},"instructions":[{"programIdIndex":2,"accounts":[0,1],"stackHeight":null}],' +
            '"addressTableLookups":[{"accountKey":"t","writableIndexes":[3],"readonlyIndexes":[]}]}}}',
            { slot: 9n, blockTime: 1700000000n, version: 0, meta: { fee: 5000n, computeUnitsConsumed: 150n,
                innerInstructions: [{ index: 1, instructions: [{ programIdIndex: 2, accounts: [0, 1], data: "x", stackHeight: 2 }] }],
                preTokenBalances: [{ accountIndex: 1, uiTokenAmount: { decimals: 6, uiAmount: null, amount: "0" } }], rewards: [{ commission: 7, lamports: -1n, postBalance: 2n }] },
            transaction: { message: { header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
                instructions: [{ programIdIndex: 2, accounts: [0, 1], stackHeight: null }], addressTableLookups: [{ accountKey: "t", writableIndexes: [3], readonlyIndexes: [] }] } } }],
        // A wildcard stands for an array index, never for a member name.
        getInflationReward: [null, '{"0":{"commission":5},"list":[{"commission":5}]}', { 0: { commission: 5n }, list: [{ commission: 5n }] }],
        // Number spellings: an exponent, a negative zero, a whole decimal and a real one.
        getEpochInfo: [null, '[1e3,-0,2.0,2.5,-7,1E+2,12e-1,120e-1,0.0,-0.0]', [1000n, 0n, 2n, 2.5, -7n, 100n, 1.2, 12n, 0n, 0n]],
        getInflationGovernor: [null, '{"initial":-0,"taper":-0.0,"terminal":1e2,"foundation":12345678901234567890,"foundationTerm":5}',
            { initial: 0, taper: -0, terminal: 100, foundation: 12345678901234567000, foundationTerm: 5 }]
    };
    const text = recordingHost(request => '{"jsonrpc":"2.0","result":' + results[request.method][1] + ',"id":$ID}');
    // The same answers through a parsed transport, once from the lossless parser and once from JSON.parse.
    const lossless = createArtemisRpcTransport(text, artemisRpcJsonCodec);
    const plain = createArtemisRpcTransport(text, { toJson: artemisRpcJsonCodec.toJson, fromJson: JSON.parse });
    for (const [name, rpc] of [["text", createArtemisRpc(text)], ["lossless", createArtemisRpc(lossless)], ["plain", createArtemisRpc(plain)]]) {
        for (const method of Object.keys(results)) {
            const [, source, expected] = results[method];
            // JSON.parse cannot hold a 20-digit integer and reads -0 as negative zero; the other two paths read the text.
            if (name === "plain" && /\d{17}|-0[,}]/.test(source)) continue;
            assert.deepStrictEqual(await rpc[method]().send(), expected, name + " " + method);
        }
    }
});

test("reading the text directly equals parsing and then rewriting, on generated responses", async () => {
    const words = ["value", "account", "data", "parsed", "info", "decimals", "uiAmount", "tokenAmount", "meta", "transaction", "message", "instructions",
        "accounts", "programIdIndex", "stackHeight", "innerInstructions", "index", "version", "rewards", "commission", "transactions", "header",
        "numRequiredSignatures", "preTokenBalances", "uiTokenAmount", "accountIndex", "extensions", "state", "currentRate", "votes", "latency", "other", "__proto__"];
    let seed = 0x9e3779b9;
    const next = bound => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % bound; };
    const numbers = ["0", "-0", "7", "-12", "255", "4294967296", "9007199254740993", "18446744073709551615", "1.5", "2.0", "-0.0", "1e3", "5E-1", "20e-1", "0.1e2"];
    function generate(depth) {
        const kind = next(depth > 5 ? 3 : 6);
        if (kind === 0) return numbers[next(numbers.length)];
        if (kind === 1) return ['"text"', "null", "true", "false", '"a\\"b\\u00e9"'][next(5)];
        if (kind === 2) return numbers[next(8)];
        if (kind === 3) return "[" + Array.from({ length: next(4) }, () => generate(depth + 1)).join(",") + "]";
        const names = new Set();
        for (let n = next(5); n > 0; n--) names.add(words[next(words.length)]);
        return "{" + [...names].map(name => JSON.stringify(name) + ": " + generate(depth + 1)).join(" ,") + "}";
    }
    let current = "null";
    const host = { request: body => Promise.resolve('{"id":' + JSON.stringify(JSON.parse(body).id) + ' ,"result":' + current + ',\n"jsonrpc":"2.0"}') };
    const direct = createArtemisRpc(host, { coalesce: false });
    const rewritten = createArtemisRpc(createArtemisRpcTransport(host, artemisRpcJsonCodec), { coalesce: false });
    const methods = ["getAccountInfo", "getMultipleAccounts", "getProgramAccounts", "getTransaction", "getBlock", "simulateTransaction", "getVoteAccounts", "getSlot", "getTokenAccountsByOwner"];
    for (let round = 0; round < 3000; round++) {
        current = generate(0);
        const method = methods[round % methods.length];
        const [a, b] = [await direct[method]().send(), await rewritten[method]().send()];
        assert.deepStrictEqual(a, b, method + " " + current);
        // Every integer the text holds is still exact somewhere in the result.
        if (round % 50 === 0) assert.deepStrictEqual(JSON.stringify(a, (_, v) => typeof v === "bigint" ? Number(v) : v), JSON.stringify(parseArtemisRpcJson(current), (_, v) => typeof v === "bigint" ? Number(v) : v));
    }
    // A member named __proto__ is data, and the result's prototype is untouched.
    current = '{"__proto__":{"polluted":1},"value":{"__proto__":5}}';
    for (const rpc of [direct, rewritten]) {
        const result = await rpc.getSlot().send();
        assert.equal(Object.getPrototypeOf(result), Object.prototype);
        assert.deepStrictEqual(Object.getOwnPropertyDescriptor(result, "__proto__").value, { polluted: 1n });
        assert.equal(Object.getOwnPropertyDescriptor(result.value, "__proto__").value, 5n);
        assert.equal({}.polluted, undefined);
    }
});

test("errors and malformed answers", async () => {
    let answer = "";
    const host = { request: body => Promise.resolve(answer.replaceAll("$ID", JSON.stringify(JSON.parse(body).id))) };
    const transport = createArtemisRpcTransport(host, artemisRpcJsonCodec);
    for (const rpc of [createArtemisRpc(host), createArtemisRpc(transport)]) {
        answer = '{"jsonrpc":"2.0","id":$ID,"error":{"code":-32602,"message":"Invalid param: WrongSize","data":{"n":5}}}';
        await assert.rejects(rpc.getBalance("x").send(), error => {
            assert.equal(error instanceof ArtemisRpcError, true);
            assert.deepStrictEqual([error.name, error.method, error.code, error.message, error.data], ["ArtemisRpcError", "getBalance", -32602, "Invalid param: WrongSize", { n: 5n }]);
            return true;
        });
        answer = '{"jsonrpc":"2.0","id":$ID,"error":{"code":-32005,"message":"Node is behind"}}';
        await assert.rejects(rpc.getHealth().send(), error => error.code === -32005 && !("data" in error));
        // A failed preflight carries a simulation result, read with the simulation's number rule.
        answer = '{"jsonrpc":"2.0","id":$ID,"error":{"code":-32002,"message":"Transaction simulation failed","data":{"err":{"InstructionError":[0,{"Custom":1}]},"logs":[],' +
            '"unitsConsumed":150,"loadedAccountsDataSize":4096,"innerInstructions":[{"index":0,"instructions":[{"programIdIndex":3,"accounts":[1],"stackHeight":2}]}],' +
            '"accounts":[{"lamports":5,"data":{"parsed":{"info":{"decimals":6}}}}]}}}';
        await assert.rejects(rpc.sendTransaction("AQ==").send(), error => {
            assert.deepStrictEqual(error.data, { err: { InstructionError: [0n, { Custom: 1n }] }, logs: [], unitsConsumed: 150n, loadedAccountsDataSize: 4096,
                innerInstructions: [{ index: 0, instructions: [{ programIdIndex: 3, accounts: [1], stackHeight: 2 }] }], accounts: [{ lamports: 5n, data: { parsed: { info: { decimals: 6 } } } }] });
            return error.code === -32002;
        });
        for (const malformed of [
            '{"jsonrpc":"2.0","id":"other","result":1}', '{"jsonrpc":"1.0","id":$ID,"result":1}', '{"jsonrpc":"2.0","id":$ID}',
            '{"jsonrpc":"2.0","id":$ID,"result":1,"error":{"code":1,"message":"m"}}', '{"jsonrpc":"2.0","id":$ID,"error":{"code":"1","message":"m"}}',
            '{"jsonrpc":"2.0","id":$ID,"error":{"code":4294967296,"message":"m"}}', '{"jsonrpc":"2.0","id":$ID,"error":null}', '[]', 'null'
        ]) {
            answer = malformed;
            await assert.rejects(rpc.getSlot().send(), ArtemisKitRpcProtocolError, malformed);
        }
    }
    const direct = createArtemisRpc(host);
    for (const broken of ['{"jsonrpc":"2.0","id":$ID,"result":1} x', '{"jsonrpc":"2.0","id":$ID,"result":01}', '{"jsonrpc":"2.0","id":$ID,"result":1,"result":2}',
        '{"jsonrpc":"2.0","id":$ID,"result":1e999999}', '{"jsonrpc":"2.0","id":$ID,"result":1.5e999}', '{"jsonrpc":"2.0","id":$ID,"result":' + "[".repeat(200) + "]".repeat(200) + "}",
        '{"jsonrpc":"2.0","id":$ID,"result":"\n"}', '{"jsonrpc":"2.0","id":$ID,"result":' + "9".repeat(1001) + "}", ""]) {
        answer = broken;
        await assert.rejects(direct.getSlot().send(), SyntaxError, broken.slice(0, 60));
    }
    answer = '{"jsonrpc":"2.0","id":$ID,"result":' + "9".repeat(1000) + "}";
    assert.equal(await direct.getSlot().send(), BigInt("9".repeat(1000)));
    // A parsed transport is held to the same nesting bound as text.
    let deep = 1;
    for (let i = 0; i < 200; i++) deep = [deep];
    await assert.rejects(createArtemisRpc(async ({ payload }) => ({ jsonrpc: "2.0", id: payload.id, result: deep })).getSlot().send(), ArtemisKitRpcProtocolError);
    answer = 5;
    await assert.rejects(createArtemisRpc({ request: () => Promise.resolve(5) }).getSlot().send(), ArtemisKitRpcProtocolError);
    answer = '{"jsonrpc":"2.0","id":$ID,"result":"' + "x".repeat(200) + '"}';
    await assert.rejects(createArtemisRpc(host, { maxResponseChars: 100 }).getSlot().send(), ArtemisKitRpcProtocolError);
});

test("identical requests in one tick share an exchange, and it stops only when every caller has", async () => {
    let release = [];
    const bodies = [], signals = [];
    const host = { request(body, signal) {
        bodies.push(body); signals.push(signal);
        return new Promise((resolve, reject) => {
            release.push(() => resolve('{"jsonrpc":"2.0","id":' + JSON.stringify(JSON.parse(body).id) + ',"result":{"n":' + bodies.length + "}}"));
            signal?.addEventListener("abort", () => reject(signal.reason));
        });
    } };
    const flush = () => { const pending = release; release = []; pending.forEach(run => run()); };
    const tick = () => new Promise(resolve => setImmediate(resolve));
    const rpc = createArtemisRpc(host);
    const first = rpc.getBalance(ADDRESS).send(), second = rpc.getBalance(ADDRESS).send(), other = rpc.getBalance(ADDRESS, { commitment: "processed" }).send();
    await tick();
    assert.equal(bodies.length, 2);
    flush();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a, b);
    await other;
    // A later tick is a new exchange.
    const later = rpc.getBalance(ADDRESS).send();
    await tick(); flush(); await later;
    assert.equal(bodies.length, 3);

    // One of two callers leaving does not stop the exchange.
    const leaving = new AbortController(), staying = new AbortController();
    const left = rpc.getSlot().send({ abortSignal: leaving.signal }), stayed = rpc.getSlot().send({ abortSignal: staying.signal });
    await tick();
    leaving.abort(new Error("left"));
    await assert.rejects(left, /left/);
    await tick();
    assert.equal(signals.at(-1).aborted, false);
    flush();
    assert.deepStrictEqual(await stayed, { n: 4n });
    // Both leaving stops it.
    const one = new AbortController(), two = new AbortController();
    const gone = [rpc.getSlot().send({ abortSignal: one.signal }), rpc.getSlot().send({ abortSignal: two.signal })];
    await tick();
    one.abort(); two.abort();
    await Promise.all(gone.map(promise => assert.rejects(promise, { name: "AbortError" })));
    await tick();
    assert.equal(signals.at(-1).aborted, true);
    assert.equal(Object.keys(Object.getOwnPropertyDescriptors(signals.at(-1))).includes("reason"), false, "the platform's own reason is used");
    // A caller with no signal keeps the exchange alive whoever else leaves.
    const three = new AbortController();
    const kept = rpc.getSlot().send(), dropped = rpc.getSlot().send({ abortSignal: three.signal });
    await tick();
    three.abort();
    await assert.rejects(dropped);
    await tick();
    assert.equal(signals.at(-1).aborted, false);
    flush();
    assert.deepStrictEqual(await kept, { n: 6n });
    // A signal that is already aborted makes no request.
    const before = bodies.length;
    await assert.rejects(rpc.getSlot().send({ abortSignal: AbortSignal.abort() }));
    await tick();
    assert.equal(bodies.length, before);

    const separate = createArtemisRpc(host, { coalesce: false });
    const pair = [separate.getSlot().send(), separate.getSlot().send()];
    await tick();
    assert.equal(bodies.length, before + 2);
    flush();
    await Promise.all(pair);
    // A failure reaches every caller of the shared exchange.
    const failing = createArtemisRpc({ request: () => Promise.reject(new Error("down")) });
    const failures = await Promise.allSettled([failing.getSlot().send(), failing.getSlot().send()]);
    assert.deepEqual(failures.map(result => result.reason.message), ["down", "down"]);
});

test("a signal with no reason, as React Native's has none, leaves an exchange with an abort error the host can read", () => withLegacyAbort(async Controller => {
    let release = [];
    const signals = [], told = [];
    const host = { request(body, signal) {
        signals.push(signal);
        return new Promise((resolve, reject) => {
            release.push(() => resolve('{"jsonrpc":"2.0","id":' + JSON.stringify(JSON.parse(body).id) + ',"result":7}'));
            signal.addEventListener("abort", () => { told.push(signal.reason); reject(signal.reason); });
        });
    } };
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    const rpc = createArtemisRpc(host);
    const leaving = new Controller(), staying = new Controller();
    const left = rpc.getSlot().send({ abortSignal: leaving.signal }), stayed = rpc.getSlot().send({ abortSignal: staying.signal });
    await tick();
    leaving.abort(new Error("dropped by the platform"));
    await assert.rejects(left, isAbortError);
    await tick();
    assert.equal(signals.length, 1);
    assert.equal(signals[0].aborted, false);
    release.splice(0).forEach(run => run());
    assert.equal(await stayed, 7n);
    // Both leaving stops the exchange, and the signal the host holds says why although its controller kept nothing.
    const one = new Controller(), two = new Controller();
    const gone = [rpc.getSlot().send({ abortSignal: one.signal }), rpc.getSlot().send({ abortSignal: two.signal })];
    await tick();
    one.abort(); two.abort();
    await Promise.all(gone.map(promise => assert.rejects(promise, isAbortError)));
    await tick();
    assert.equal(signals[1].aborted, true);
    assert.ok(isAbortError(signals[1].reason));
    // Two callers left, and the reason is still the one the host was told when it was stopped.
    assert.deepEqual(told, [signals[1].reason]);
    // A signal that is already aborted makes no request.
    await assert.rejects(rpc.getSlot().send({ abortSignal: one.signal }), isAbortError);
    await tick();
    assert.equal(signals.length, 2);
}));

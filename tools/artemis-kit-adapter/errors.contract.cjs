"use strict";
// Coded errors, checked against fixed answers: the numbers Kit 8.6.0 gives
// its codes, the names a node reports failures by, and the text Kit's
// production build writes. Nothing here needs Node, so the file runs on
// Hermes as it is; upstream.contract.mjs compares the same conversions with
// Kit's own.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
    ARTEMIS_SOLANA_ERROR_CODES: CODES, ArtemisSolanaError, isArtemisSolanaError, artemisSolanaErrorName,
    artemisErrorFromJsonRpcError, artemisErrorFromTransactionError, artemisErrorFromInstructionError,
    unwrapArtemisSimulationError, toArtemisSolanaError,
    encodeArtemisSolanaErrorContext, decodeArtemisSolanaErrorContext, decodeArtemisSolanaErrorMessage
} = require("./errors-core.js");
const { createArtemisRpc } = require("./rpc-api-core.js");
const { ArtemisConfirmationError } = require("./confirmation-core.js");

const pascal = name => name.split("_").map(word => word[0] + word.slice(1).toLowerCase()).join("");
const namesUnder = prefix => Object.keys(CODES).filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length));
/** What two errors have to agree on: the name, the whole context, and the same for each cause under them. */
function shapeOf(error) {
    if (!isArtemisSolanaError(error)) return error;
    return { name: error.name, context: { ...error.context }, cause: error.cause === undefined ? undefined : shapeOf(error.cause) };
}

// FNV-1a over every "NAME=number;" in name order, taken from Kit 8.6.0's own exports.
const TABLE_DIGEST = 675335212;
test("the table holds every code once, under the numbers Kit gives them", () => {
    const names = Object.keys(CODES);
    assert.equal(names.length, 340);
    assert.ok(Object.isFrozen(CODES));
    assert.equal(new Set(Object.values(CODES)).size, 340);
    for (const name of names) {
        assert.ok(Number.isSafeInteger(CODES[name]), name);
        assert.match(name, /^[A-Z][A-Z0-9_]*$/);
        assert.equal(artemisSolanaErrorName(CODES[name]), name);
    }
    // Written out from Kit's source, one from each run of numbers that matters to a caller.
    const pinned = {
        JSON_RPC__PARSE_ERROR: -32700, JSON_RPC__INVALID_REQUEST: -32600, JSON_RPC__METHOD_NOT_FOUND: -32601,
        JSON_RPC__INVALID_PARAMS: -32602, JSON_RPC__INTERNAL_ERROR: -32603,
        JSON_RPC__SERVER_ERROR_BLOCK_CLEANED_UP: -32001, JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE: -32002,
        JSON_RPC__SERVER_ERROR_NODE_UNHEALTHY: -32005, JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED: -32016,
        BLOCK_HEIGHT_EXCEEDED: 1, INVALID_NONCE: 2, MALFORMED_JSON_RPC_ERROR: 10,
        ADDRESSES__INVALID_BYTE_LENGTH: 2800000, ACCOUNTS__ACCOUNT_NOT_FOUND: 3230000, ACCOUNTS__ONE_OR_MORE_ACCOUNTS_NOT_FOUND: 32300001,
        INSTRUCTION_ERROR__UNKNOWN: 4615000, INSTRUCTION_ERROR__GENERIC_ERROR: 4615001, INSTRUCTION_ERROR__CUSTOM: 4615026,
        INSTRUCTION_ERROR__BORSH_IO_ERROR: 4615045, INSTRUCTION_ERROR__BUILTIN_PROGRAMS_MUST_CONSUME_COMPUTE_UNITS: 4615054,
        TRANSACTION_ERROR__UNKNOWN: 7050000, TRANSACTION_ERROR__ACCOUNT_IN_USE: 7050001, TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND: 7050008,
        TRANSACTION_ERROR__DUPLICATE_INSTRUCTION: 7050030, TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT: 7050031,
        TRANSACTION_ERROR__UNBALANCED_TRANSACTION: 7050036, CODECS__CANNOT_DECODE_EMPTY_BYTE_ARRAY: 8078000,
        INVARIANT_VIOLATION__INVALID_TRANSACTION_PLAN_KIND: 9900006
    };
    for (const [name, code] of Object.entries(pinned)) assert.equal(CODES[name], code, name);
    // Every name and number together, so that a row moved by one is caught.
    let digest = 0x811c9dc5;
    for (const name of names.slice().sort()) {
        for (const unit of name + "=" + CODES[name] + ";") digest = Math.imul(digest ^ unit.charCodeAt(0), 0x01000193) >>> 0;
    }
    assert.equal(digest, TABLE_DIGEST);
    assert.equal(artemisSolanaErrorName(123456), undefined);
    assert.equal(artemisSolanaErrorName("1"), undefined);
});

test("an error holds its code in a frozen context and keeps a cause apart from it", () => {
    const cause = new Error("why");
    const error = new ArtemisSolanaError(CODES.BLOCK_HEIGHT_EXCEEDED, { currentBlockHeight: 10n, lastValidBlockHeight: 9n, cause });
    assert.ok(error instanceof Error);
    assert.equal(error.name, "SolanaError");
    assert.deepEqual({ ...error.context }, { __code: 1, currentBlockHeight: 10n, lastValidBlockHeight: 9n });
    assert.deepEqual(Object.keys(error.context), ["__code", "currentBlockHeight", "lastValidBlockHeight"]);
    assert.ok(Object.isFrozen(error.context));
    assert.equal(error.cause, cause);
    assert.equal(error.message, "Block height exceeded (currentBlockHeight: 10, lastValidBlockHeight: 9) [#1]");
    assert.equal(typeof error.stack, "string");

    const bare = new ArtemisSolanaError(CODES.TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND);
    assert.deepEqual({ ...bare.context }, { __code: 7050008 });
    assert.equal(bare.cause, undefined);
    assert.ok("cause" in bare);
    assert.equal(bare.message, "Transaction error: blockhash not found [#7050008]");
    assert.deepEqual({ ...new ArtemisSolanaError(5, null).context }, { __code: 5 });

    // A code given among the context does not replace the code the error was made with.
    assert.equal(new ArtemisSolanaError(7, { __code: 8, a: 1 }).context.__code, 7);
    // What is computed stays computed: the getter is carried over, and making the error does not call it.
    let calls = 0;
    const lazy = new ArtemisSolanaError(9, Object.defineProperty({}, "late", { get() { calls++; return "value"; }, enumerable: true }));
    assert.equal(calls, 0);
    assert.equal(lazy.context.late, "value");
    assert.equal(calls, 1);
    // A value that is there but not listed is carried over as it was.
    const hidden = new ArtemisSolanaError(9, Object.defineProperty({}, "quiet", { value: 3, enumerable: false }));
    assert.equal(hidden.context.quiet, 3);
    assert.deepEqual(Object.keys(hidden.context), ["__code"]);

    for (const code of [undefined, null, "1", 1.5, NaN, Infinity, 2 ** 53, 1n, {}]) assert.throws(() => new ArtemisSolanaError(code), TypeError);
    assert.throws(() => new ArtemisSolanaError(1, "context"), TypeError);
    // A number that is in no table is still a code.
    assert.equal(new ArtemisSolanaError(-32099).message, "Solana error [#-32099]");
});

test("an error is recognized by its shape, whoever made it", () => {
    const error = new ArtemisSolanaError(CODES.INVALID_NONCE, { actualNonceValue: "a", expectedNonceValue: "b" });
    assert.equal(isArtemisSolanaError(error), true);
    assert.equal(isArtemisSolanaError(error, 2), true);
    assert.equal(isArtemisSolanaError(error, 1), false);
    // Another library's class, or another realm's Error: the name and the context are what count.
    class Other extends Error { constructor() { super("x"); this.name = "SolanaError"; this.context = Object.freeze({ __code: 7050008 }); } }
    assert.equal(isArtemisSolanaError(new Other(), 7050008), true);
    assert.equal(isArtemisSolanaError({ name: "SolanaError", context: { __code: 3 }, message: "from elsewhere" }, 3), true);
    // An error that only has the name is not one, and asking with a code does not throw.
    const named = Object.assign(new Error("x"), { name: "SolanaError" });
    assert.equal(isArtemisSolanaError(named), false);
    assert.equal(isArtemisSolanaError(named, 1), false);
    for (const value of [undefined, null, 0, "SolanaError", Symbol("x"), () => {}, new Error("x"), { name: "SolanaError" },
        { name: "SolanaError", context: null }, { name: "SolanaError", context: { __code: "1" } }, { name: "Error", context: { __code: 1 } }]) {
        assert.equal(isArtemisSolanaError(value), false);
        assert.equal(isArtemisSolanaError(value, 1), false);
    }
});

test("a message says what failed from the code's name and the context", () => {
    const message = (code, context) => new ArtemisSolanaError(code, context).message;
    assert.equal(message(CODES.ADDRESSES__INVALID_BYTE_LENGTH, { actualLength: 31 }), "Addresses: invalid byte length (actualLength: 31) [#2800000]");
    assert.equal(message(CODES.JSON_RPC__SERVER_ERROR_NODE_UNHEALTHY, { numSlotsBehind: 42 }), "JSON RPC: server error node unhealthy (numSlotsBehind: 42) [#-32005]");
    assert.equal(message(CODES.ADDRESSES__MALFORMED_PDA), "Addresses: malformed PDA [#2800004]");
    assert.equal(message(CODES.RPC__TRANSPORT_HTTP_ERROR, { statusCode: 429, message: "Too Many Requests" }),
        "RPC: transport HTTP error (statusCode: 429, message: Too Many Requests) [#8100002]");
    // A program's own number is shown as programs and logs write it.
    assert.equal(message(CODES.INSTRUCTION_ERROR__CUSTOM, { code: 6001, index: 2 }), "Instruction error: custom (code: 6001 (0x1771), index: 2) [#4615026]");
    // What a node said in words of its own is the message's second half.
    assert.equal(message(CODES.JSON_RPC__INVALID_PARAMS, { __serverMessage: "Invalid param: WrongSize" }), "JSON RPC: invalid params: Invalid param: WrongSize [#-32602]");
    assert.equal(message(CODES.JSON_RPC__INVALID_PARAMS, { __serverMessage: "" }), "JSON RPC: invalid params [#-32602]");

    // Values are shown in a few words each, and none of them is called upon.
    const hostile = { toString() { throw new Error("no"); }, toJSON() { throw new Error("no"); } };
    const shown = message(1, {
        text: "a".repeat(200), list: Array.from({ length: 20 }, (_, i) => i), nested: { a: 1, b: [1, 2], c: { d: 1 } }, bytes: new Uint8Array(32),
        none: null, missing: undefined, big: 18446744073709551615n, flag: false, sign: Symbol("s"), call() {}, hostile,
        failure: new TypeError("inner"), when: new Date(0), empty: {}, bare: Object.create(null)
    });
    assert.equal(shown, "Block height exceeded (text: " + "a".repeat(96) + "..., list: [0, 1, 2, 3, 4, 5, 6, 7, and 12 more], " +
        "nested: {a: 1, b: [2 items], c: {...}}, bytes: Uint8Array(32), none: null, missing: undefined, big: 18446744073709551615, flag: false, " +
        "sign: symbol, call: function, hostile: {toString: function, toJSON: function}, failure: TypeError: inner, when: Date, empty: {}, bare: {}) [#1]");
    // A context of any size gives a message of bounded length.
    const wide = {};
    for (let i = 0; i < 400; i++) wide["key" + i] = "v".repeat(500);
    assert.ok(message(1, wide).length < 560);
    assert.ok(message(1, { logs: Array.from({ length: 5000 }, (_, i) => "Program log: line " + i) }).length < 560);
});

test("an instruction's failure is read by the name the node gives it", () => {
    const names = namesUnder("INSTRUCTION_ERROR__");
    assert.equal(names.length, 55);
    for (const name of names) {
        if (name === "UNKNOWN" || name === "CUSTOM") continue;
        const code = CODES["INSTRUCTION_ERROR__" + name];
        for (const reported of [pascal(name), { [pascal(name)]: null }]) {
            const error = artemisErrorFromInstructionError(3, reported);
            assert.deepEqual({ ...error.context }, { __code: code, index: 3 }, name);
        }
    }
    assert.equal(artemisErrorFromInstructionError(0, "InvalidAccountData").message, "Instruction error: invalid account data (index: 0) [#4615004]");
    assert.deepEqual({ ...artemisErrorFromInstructionError(1, { Custom: 6001 }).context }, { __code: 4615026, code: 6001, index: 1 });
    // A response read with whole numbers as bigints gives the same context.
    assert.deepEqual({ ...artemisErrorFromInstructionError(1n, { Custom: 4294967295n }).context }, { __code: 4615026, code: 4294967295, index: 1 });
    // Older nodes send words with this one; the context holds the position alone.
    assert.deepEqual({ ...artemisErrorFromInstructionError(2, { BorshIoError: "Unexpected length of input" }).context }, { __code: 4615045, index: 2 });
    // A name this table does not hold is kept, with whatever came with it.
    assert.deepEqual({ ...artemisErrorFromInstructionError(4, "SomethingNew").context }, { __code: 4615000, errorName: "SomethingNew", index: 4 });
    assert.deepEqual({ ...artemisErrorFromInstructionError(4, { SomethingNew: { a: 1 } }).context },
        { __code: 4615000, errorName: "SomethingNew", index: 4, instructionErrorContext: { a: 1 } });
    // Names are matched as written, and nothing an object inherits is taken for one.
    for (const name of ["Unknown", "custom", "CUSTOM", "toString", "constructor", "__proto__", ""]) {
        assert.equal(artemisErrorFromInstructionError(0, name).context.__code, 4615000, name);
        assert.equal(artemisErrorFromInstructionError(0, name).context.errorName, name);
    }
    for (const value of [undefined, null, 5, [], {}, true]) assert.throws(() => artemisErrorFromInstructionError(0, value), TypeError);
});

test("a transaction's failure is read by the name the node gives it", () => {
    const names = namesUnder("TRANSACTION_ERROR__");
    assert.equal(names.length, 37);
    const withIndex = new Set(["DUPLICATE_INSTRUCTION"]), withAccount = new Set(["INSUFFICIENT_FUNDS_FOR_RENT", "PROGRAM_EXECUTION_TEMPORARILY_RESTRICTED"]);
    for (const name of names) {
        if (name === "UNKNOWN" || withIndex.has(name) || withAccount.has(name)) continue;
        const code = CODES["TRANSACTION_ERROR__" + name];
        assert.deepEqual({ ...artemisErrorFromTransactionError(pascal(name)).context }, { __code: code }, name);
    }
    assert.deepEqual({ ...artemisErrorFromTransactionError({ DuplicateInstruction: 3 }).context }, { __code: 7050030, index: 3 });
    assert.deepEqual({ ...artemisErrorFromTransactionError({ InsufficientFundsForRent: { account_index: 2 } }).context }, { __code: 7050031, accountIndex: 2 });
    assert.deepEqual({ ...artemisErrorFromTransactionError({ InsufficientFundsForRent: { account_index: 2n } }).context }, { __code: 7050031, accountIndex: 2 });
    assert.deepEqual({ ...artemisErrorFromTransactionError({ ProgramExecutionTemporarilyRestricted: { account_index: 7 } }).context },
        { __code: CODES.TRANSACTION_ERROR__PROGRAM_EXECUTION_TEMPORARILY_RESTRICTED, accountIndex: 7 });
    assert.equal(artemisErrorFromTransactionError("BlockhashNotFound").message, "Transaction error: blockhash not found [#7050008]");
    assert.deepEqual({ ...artemisErrorFromTransactionError("SomethingNew").context }, { __code: 7050000, errorName: "SomethingNew" });
    assert.deepEqual({ ...artemisErrorFromTransactionError({ SomethingNew: [1, 2] }).context },
        { __code: 7050000, errorName: "SomethingNew", transactionErrorContext: [1, 2] });
    // An instruction's failure inside a transaction's is the instruction's error.
    const inner = artemisErrorFromTransactionError({ InstructionError: [1, { Custom: 6001 }] });
    assert.deepEqual({ ...inner.context }, { __code: 4615026, code: 6001, index: 1 });
    assert.deepEqual({ ...artemisErrorFromTransactionError({ InstructionError: [0n, "ProgramFailedToComplete"] }).context },
        { __code: CODES.INSTRUCTION_ERROR__PROGRAM_FAILED_TO_COMPLETE, index: 0 });
    // The same word as a bare name is no instruction's failure, only a name this table does not hold.
    assert.deepEqual({ ...artemisErrorFromTransactionError("InstructionError").context }, { __code: 7050000, errorName: "InstructionError" });
    assert.throws(() => artemisErrorFromTransactionError({ InstructionError: [1] }), TypeError);
    assert.throws(() => artemisErrorFromTransactionError({ InstructionError: "x" }), TypeError);
    for (const value of [undefined, null, 5, [], {}, true]) assert.throws(() => artemisErrorFromTransactionError(value), TypeError);
});

test("a JSON-RPC error is read into its code, with the node's words or its data", () => {
    // In the node's own words.
    const worded = artemisErrorFromJsonRpcError({ code: -32004, message: "Block not available for slot 5" });
    assert.deepEqual({ ...worded.context }, { __code: -32004, __serverMessage: "Block not available for slot 5" });
    assert.equal(worded.message, "JSON RPC: server error block not available: Block not available for slot 5 [#-32004]");
    assert.deepEqual({ ...artemisErrorFromJsonRpcError({ code: -32602n, message: "Invalid params", data: { ignored: true } }).context },
        { __code: -32602, __serverMessage: "Invalid params" });
    // With data of its own.
    assert.deepEqual({ ...artemisErrorFromJsonRpcError({ code: -32005, message: "Node is behind by 42 slots", data: { numSlotsBehind: 42 } }).context },
        { __code: -32005, numSlotsBehind: 42 });
    assert.deepEqual({ ...artemisErrorFromJsonRpcError({ code: -32016, message: "Minimum context slot has not been reached", data: { contextSlot: 9n } }).context },
        { __code: -32016, contextSlot: 9n });
    assert.deepEqual({ ...artemisErrorFromJsonRpcError({ code: -32005, message: "Node is unhealthy" }).context }, { __code: -32005 });
    assert.deepEqual({ ...artemisErrorFromJsonRpcError({ code: -32005, message: "Node is unhealthy", data: [1] }).context }, { __code: -32005 });
    assert.deepEqual({ ...artemisErrorFromJsonRpcError({ code: -32005, message: "Node is unhealthy", data: null }).context }, { __code: -32005 });

    // A failed preflight: the simulation without its err, and the failure as the cause.
    const preflight = artemisErrorFromJsonRpcError({
        code: -32002, message: "Transaction simulation failed: Error processing Instruction 1: custom program error: 0x1771",
        data: { accounts: null, err: { InstructionError: [1, { Custom: 6001 }] }, logs: ["Program log: no"], unitsConsumed: 5000n }
    });
    assert.deepEqual({ ...preflight.context }, { __code: -32002, accounts: null, logs: ["Program log: no"], unitsConsumed: 5000n });
    assert.deepEqual({ ...preflight.cause.context }, { __code: 4615026, code: 6001, index: 1 });
    assert.equal(preflight.message, "JSON RPC: server error send transaction preflight failure (accounts: null, logs: [Program log: no], unitsConsumed: 5000) [#-32002]");
    const blockhash = artemisErrorFromJsonRpcError({ code: -32002, message: "Transaction simulation failed: Blockhash not found", data: { err: "BlockhashNotFound", logs: [] } });
    assert.equal(blockhash.cause.context.__code, 7050008);
    // One that carries no failure, or no data at all, is still a preflight failure.
    assert.deepEqual(shapeOf(artemisErrorFromJsonRpcError({ code: -32002, message: "m", data: { err: null, logs: [] } })),
        { name: "SolanaError", context: { __code: -32002, logs: [] }, cause: undefined });
    assert.deepEqual(shapeOf(artemisErrorFromJsonRpcError({ code: -32002, message: "m" })), { name: "SolanaError", context: { __code: -32002 }, cause: undefined });

    // A code of the provider's own: its number is the code and its words are kept.
    const provider = artemisErrorFromJsonRpcError({ code: -32099, message: "rate limited", data: { retryAfterMs: 500 } });
    assert.deepEqual({ ...provider.context }, { __code: -32099, retryAfterMs: 500, __serverMessage: "rate limited" });
    assert.equal(provider.message, "Solana error: rate limited (retryAfterMs: 500) [#-32099]");
    assert.equal(isArtemisSolanaError(provider, -32099), true);
    assert.deepEqual({ ...artemisErrorFromJsonRpcError({ code: 429, message: "Too many requests" }).context }, { __code: 429, __serverMessage: "Too many requests" });

    // Anything that is not a JSON-RPC error says so, and nothing throws.
    for (const value of [undefined, null, "oops", 5, [], {}, { code: -32004 }, { message: "only words" }, { code: "-32004", message: "m" },
        { code: 1.5, message: "m" }, { code: 2n ** 70n, message: "m" }, { code: -32004, message: 5 }]) {
        const error = artemisErrorFromJsonRpcError(value);
        assert.equal(error.context.__code, CODES.MALFORMED_JSON_RPC_ERROR);
        assert.equal(error.context.error, value);
        assert.equal(error.context.message, value !== null && typeof value === "object" && typeof value.message === "string" ? value.message
            : "Malformed JSON-RPC error with no message attribute");
    }
    // A cause among a node's data is data, not this error's cause.
    assert.equal(artemisErrorFromJsonRpcError({ code: -32005, message: "m", data: { cause: "x", numSlotsBehind: 1 } }).cause, undefined);
    // The names this package keeps for itself are not a node's to set: the code stays the code, the cause stays
    // apart, and a key that could be taken for the prototype reaches neither the context nor anything it inherits.
    for (const code of [-32005, -32002, -32099]) {
        const odd = artemisErrorFromJsonRpcError({ code, message: "m", data: JSON.parse('{"__code": 1, "cause": "x", "__proto__": {"polluted": true}, "kept": 2}') });
        assert.deepEqual(Object.keys(odd.context), code === -32099 ? ["__code", "kept", "__serverMessage"] : ["__code", "kept"]);
        assert.deepEqual([odd.context.__code, odd.context.kept, odd.cause, odd.context.polluted], [code, 2, undefined, undefined]);
        assert.equal(Object.getPrototypeOf(odd.context), Object.prototype);
        assert.ok(Object.isFrozen(odd.context));
    }
    assert.equal({}.polluted, undefined);
    // An error made from a node's answer leaves nothing behind for the next error made by hand.
    assert.throws(() => artemisErrorFromJsonRpcError({ code: -32002, message: "m", data: { err: 5, logs: ["kept back"] } }), TypeError);
    const after = new ArtemisSolanaError(5, { a: 1 });
    assert.deepEqual([{ ...after.context }, after.cause], [{ __code: 5, a: 1 }, undefined]);
    assert.deepEqual({ ...new ArtemisSolanaError(6).context }, { __code: 6 });
    // A sentence worked out once is the same sentence the second time, whatever the context was the first.
    assert.equal(artemisErrorFromJsonRpcError({ code: -32005, message: "m", data: { numSlotsBehind: 7 } }).message, "JSON RPC: server error node unhealthy (numSlotsBehind: 7) [#-32005]");
    assert.equal(artemisErrorFromJsonRpcError({ code: -32005, message: "m" }).message, "JSON RPC: server error node unhealthy [#-32005]");
});

test("the failure inside a failed simulation is unwrapped, and nothing else is", () => {
    const failure = artemisErrorFromTransactionError("BlockhashNotFound");
    for (const code of [CODES.JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE, CODES.TRANSACTION__FAILED_WHEN_SIMULATING_TO_ESTIMATE_COMPUTE_LIMIT,
        CODES.TRANSACTION__FAILED_WHEN_SIMULATING_TO_ESTIMATE_RESOURCE_LIMITS]) {
        assert.equal(unwrapArtemisSimulationError(new ArtemisSolanaError(code, { cause: failure })), failure);
        const alone = new ArtemisSolanaError(code);
        assert.equal(unwrapArtemisSimulationError(alone), alone);
    }
    const other = new ArtemisSolanaError(CODES.BLOCK_HEIGHT_EXCEEDED, { cause: failure });
    assert.equal(unwrapArtemisSimulationError(other), other);
    const plain = new Error("x", { cause: failure });
    assert.equal(unwrapArtemisSimulationError(plain), plain);
    for (const value of [undefined, null, 5, "x"]) assert.equal(unwrapArtemisSimulationError(value), value);
});

test("errors from the other entry points are given their codes", async () => {
    // What /rpc-api throws for a node's answer.
    const answer = error => createArtemisRpc({ request: async body => JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(body).id, error }) });
    const thrown = async (rpc, call) => { try { await call(rpc).send(); } catch (error) { return error; } throw new Error("Expected a failure"); };
    const behind = await thrown(answer({ code: -32005, message: "Node is behind by 42 slots", data: { numSlotsBehind: 42 } }), rpc => rpc.getSlot());
    assert.equal(behind.name, "ArtemisRpcError");
    assert.deepEqual({ ...toArtemisSolanaError(behind).context }, { __code: -32005, numSlotsBehind: 42n });
    const failed = await thrown(answer({
        code: -32002, message: "Transaction simulation failed",
        data: { accounts: null, err: { InstructionError: [0, { Custom: 1 }] }, logs: ["Program log: no"], unitsConsumed: 150 }
    }), rpc => rpc.sendTransaction("AQ==", { encoding: "base64" }));
    const coded = toArtemisSolanaError(failed);
    assert.equal(coded.context.__code, -32002);
    assert.deepEqual(coded.context.logs, ["Program log: no"]);
    assert.equal(coded.context.unitsConsumed, 150n);
    assert.equal("err" in coded.context, false);
    assert.deepEqual({ ...unwrapArtemisSimulationError(coded).context }, { __code: 4615026, code: 1, index: 0 });
    const limited = await thrown(answer({ code: -32429, message: "rate limited" }), rpc => rpc.getSlot());
    assert.deepEqual({ ...toArtemisSolanaError(limited).context }, { __code: -32429, __serverMessage: "rate limited" });

    // What /confirmation throws for a transaction that did not make it.
    const expired = toArtemisSolanaError(new ArtemisConfirmationError("expired", "x", { lastValidBlockHeight: 9n, blockHeight: 10n }));
    assert.deepEqual({ ...expired.context }, { __code: 1, currentBlockHeight: 10n, lastValidBlockHeight: 9n });
    const nonce = toArtemisSolanaError(new ArtemisConfirmationError("nonce-invalid", "x", { nonceAccountAddress: "n", expectedNonce: "e", actualNonce: "a" }));
    assert.deepEqual({ ...nonce.context }, { __code: 2, actualNonceValue: "a", expectedNonceValue: "e" });
    const landed = toArtemisSolanaError(new ArtemisConfirmationError("failed", "x", { slot: 5n, confirmationStatus: "confirmed", err: { InstructionError: [2, "InvalidAccountData"] } }));
    assert.deepEqual({ ...landed.context }, { __code: 4615004, index: 2 });
    // The rest have no code and are passed back as they came, as is anything else.
    for (const reason of ["timeout", "unreachable", "invalid", "closed"]) {
        const error = new ArtemisConfirmationError(reason, "x");
        assert.equal(toArtemisSolanaError(error), error);
    }
    const already = new ArtemisSolanaError(1);
    assert.equal(toArtemisSolanaError(already), already);
    const plain = new Error("x");
    assert.equal(toArtemisSolanaError(plain), plain);
    for (const value of [undefined, null, 5, "x"]) assert.equal(toArtemisSolanaError(value), value);
});

test("a context is written and read as Kit's production build writes it", () => {
    // The two texts are what Kit 8.6.0 puts in its message for these contexts.
    assert.equal(encodeArtemisSolanaErrorContext({ __code: 7050031, accountIndex: 2 }), "X19jb2RlPTcwNTAwMzEmYWNjb3VudEluZGV4PTI=");
    const mixed = { __code: 2800000, actualLength: 31, list: [1, "a b", 2n], big: 7n, obj: { a: 1 }, nul: null, und: undefined, s: "a&b=c d%" };
    const text = "X19jb2RlPTI4MDAwMDAmYWN0dWFsTGVuZ3RoPTMxJmxpc3Q9JTVCMSUyQyUyMGElMjBiJTJDJTIwMm4lNUQmYmlnPTduJm9iaj0lNUJvYmplY3QlMjBPYmplY3QlNUQmbnVsPW51bGwmdW5kPXVuZGVmaW5lZCZzPWElMjZiJTNEYyUyMGQlMjU=";
    assert.equal(encodeArtemisSolanaErrorContext(mixed), text);
    assert.deepEqual(decodeArtemisSolanaErrorContext(text), {
        __code: "2800000", actualLength: "31", list: "[1, a b, 2n]", big: "7n", obj: "[object Object]", nul: "null", und: "undefined", s: "a&b=c d%"
    });
    assert.equal(encodeArtemisSolanaErrorContext({}), "");
    assert.deepEqual(decodeArtemisSolanaErrorContext(""), {});
    assert.equal(encodeArtemisSolanaErrorContext({ bare: Object.assign(Object.create(null), { a: 1 }) }), encodeArtemisSolanaErrorContext({ bare: "[object Object]" }));
    // Text of any language comes back as it went in, and half a surrogate pair becomes U+FFFD in place of a failure.
    for (const value of ["é中😀", "+ / = & % #", "line\nbreak", ""]) {
        assert.deepEqual(decodeArtemisSolanaErrorContext(encodeArtemisSolanaErrorContext({ value })), { value });
    }
    assert.deepEqual(decodeArtemisSolanaErrorContext(encodeArtemisSolanaErrorContext({ value: "a\ud83db\ude00" })), { value: "a\ufffdb\ufffd" });
    // A key named as something every object answers to is still only a key.
    const proto = decodeArtemisSolanaErrorContext(encodeArtemisSolanaErrorContext(JSON.parse('{"__proto__":"x","constructor":"y"}')));
    assert.deepEqual(Object.keys(proto), ["__proto__", "constructor"]);
    assert.equal(Object.getPrototypeOf(proto), Object.prototype);
    for (const bad of ["!", "abc", "YQ==", "YT0lRTA=", "PWE="]) assert.equal(decodeArtemisSolanaErrorContext(bad), null, bad);
    assert.throws(() => decodeArtemisSolanaErrorContext(5), TypeError);
    assert.throws(() => encodeArtemisSolanaErrorContext(null), TypeError);
});

test("a production build's message is read back into a code, a name and a context", () => {
    const logged = "E/ReactNativeJS: Solana error #7050031; Decode this error by running `npx @solana/errors decode -- 7050031 'X19jb2RlPTcwNTAwMzEmYWNjb3VudEluZGV4PTI='`\n    at anonymous";
    const read = decodeArtemisSolanaErrorMessage(logged);
    assert.deepEqual(read, {
        code: 7050031, name: "TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT", context: { __code: 7050031, accountIndex: "2" },
        message: "Transaction error: insufficient funds for rent (accountIndex: 2) [#7050031]"
    });
    assert.ok(Object.isFrozen(read.context));
    // With no context, and with a negative code.
    assert.deepEqual(decodeArtemisSolanaErrorMessage("Solana error #7050008; Decode this error by running `npx @solana/errors decode -- 7050008`"),
        { code: 7050008, name: "TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND", context: { __code: 7050008 }, message: "Transaction error: blockhash not found [#7050008]" });
    const worded = "Solana error #-32004; Decode this error by running `npx @solana/errors decode -- -32004 '" +
        encodeArtemisSolanaErrorContext({ __code: -32004, __serverMessage: "Block not available for slot 5" }) + "'`";
    assert.equal(decodeArtemisSolanaErrorMessage(worded).message, "JSON RPC: server error block not available: Block not available for slot 5 [#-32004]");
    // A number in no table, a context that is not one, and the bare first half are each read as far as they go.
    assert.deepEqual(decodeArtemisSolanaErrorMessage("Solana error #-32099; Decode this error by running `npx @solana/errors decode -- -32099`"),
        { code: -32099, name: undefined, context: { __code: -32099 }, message: "Solana error [#-32099]" });
    assert.deepEqual({ ...decodeArtemisSolanaErrorMessage("Solana error #1; Decode this error by running `npx @solana/errors decode -- 1 'abc'`").context }, { __code: 1 });
    assert.equal(decodeArtemisSolanaErrorMessage("Solana error #1").code, 1);
    for (const text of ["", "Solana error", "Solana error #", "Solana error #x", "an ordinary message"]) assert.equal(decodeArtemisSolanaErrorMessage(text), null);
    assert.throws(() => decodeArtemisSolanaErrorMessage(null), TypeError);
});

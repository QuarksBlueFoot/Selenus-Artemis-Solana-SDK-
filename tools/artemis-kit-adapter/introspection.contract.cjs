"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readArtemisTransaction, walkArtemisInstructions, nestArtemisInstructions, parseArtemisInstructions, ArtemisIntrospectionError } = require("./introspection-core.js");
const { decodeArtemisAddress, encodeArtemisAddress } = require("./address-core.js");
const { compileArtemisKitTransaction, encodeArtemisKitTransaction, compressArtemisKitTransactionMessage } = require("./kit-transaction-core.js");
const { createArtemisTextCodec } = require("./text-core.js");
const { artemisSystemProgram, artemisMemoProgram } = require("./solana-programs-core.js");

const base64 = createArtemisTextCodec("base64"), base58 = createArtemisTextCodec("base58");
const key = n => encodeArtemisAddress(Uint8Array.from({ length: 32 }, (_, i) => i === 0 ? n : 3));
const raw = address => Array.from(decodeArtemisAddress(address));
const refuses = (run, reason) => assert.throws(run, error => error instanceof ArtemisIntrospectionError && error.reason === reason, reason);
const blockhash = key(250);

// A legacy or version 0 transaction written out by hand, apart from the code under test.
function wireOf({ version = "legacy", signers = 1, readonlySigned = 0, readonlyUnsigned = 0, keys, instructions, lookups = [] }) {
    const out = [signers];
    for (let i = 0; i < signers; i++) for (let b = 0; b < 64; b++) out.push(i + 1);
    if (version === 0) out.push(0x80);
    out.push(signers, readonlySigned, readonlyUnsigned, keys.length);
    for (const each of keys) out.push(...raw(each));
    out.push(...raw(blockhash), instructions.length);
    for (const [program, accounts, data] of instructions) out.push(program, accounts.length, ...accounts, data.length, ...data);
    if (version === 0) {
        out.push(lookups.length);
        for (const [table, writable, readonly] of lookups) out.push(...raw(table), writable.length, ...writable, readonly.length, ...readonly);
    }
    return Uint8Array.from(out);
}
const asBase64 = (wire, more) => ({ transaction: [base64.decode(wire), "base64"], ...more });
const asBase58 = (wire, more) => ({ transaction: [base58.decode(wire), "base58"], ...more });
// The node's "json" encoding of the same transaction.
function asJson({ version = "legacy", signers = 1, readonlySigned = 0, readonlyUnsigned = 0, keys, instructions, lookups = [] }, more) {
    return { version, ...more, transaction: { signatures: Array.from({ length: signers }, (_, i) => base58.decode(new Uint8Array(64).fill(i + 1))), message: {
        accountKeys: keys, recentBlockhash: blockhash,
        header: { numRequiredSignatures: signers, numReadonlySignedAccounts: readonlySigned, numReadonlyUnsignedAccounts: readonlyUnsigned },
        instructions: instructions.map(([programIdIndex, accounts, data]) => ({ programIdIndex, accounts, data: base58.decode(Uint8Array.from(data)), stackHeight: 1 })),
        ...(version === 0 ? { addressTableLookups: lookups.map(([accountKey, writableIndexes, readonlyIndexes]) => ({ accountKey, writableIndexes, readonlyIndexes })) } : null)
    } } };
}
const inner = (programIdIndex, accounts, data, stackHeight) => ({ programIdIndex, accounts, data: base58.decode(Uint8Array.from(data)), ...(stackHeight === undefined ? null : { stackHeight }) });

// Two signers, one of them readonly; two writable; two readonly, the second a program.
const legacy = { signers: 2, readonlySigned: 1, readonlyUnsigned: 2, keys: [key(1), key(2), key(3), key(4), key(5), key(6)],
    instructions: [[5, [0, 2, 4], [9, 8, 7]], [5, [], []], [4, [1, 3, 3], [1]]] };
const legacyRoles = [3, 2, 1, 1, 0, 0];

test("a legacy transaction is read from each encoding a node offers into the same accounts and instructions", () => {
    const wire = wireOf(legacy);
    const expected = {
        version: "legacy", feePayer: key(1), lifetimeToken: blockhash, staticAccounts: 6, addressTableLookups: [],
        accounts: legacy.keys.map((address, i) => ({ address, role: legacyRoles[i] })),
        instructions: [
            { accounts: [{ address: key(1), role: 3 }, { address: key(3), role: 1 }, { address: key(5), role: 0 }], data: Uint8Array.of(9, 8, 7), programAddress: key(6), trace: { index: 0, kind: "outer" } },
            { programAddress: key(6), trace: { index: 1, kind: "outer" } },
            { accounts: [{ address: key(2), role: 2 }, { address: key(4), role: 1 }, { address: key(4), role: 1 }], data: Uint8Array.of(1), programAddress: key(5), trace: { index: 2, kind: "outer" } }
        ],
        signatures: [1, 2].map(n => base58.decode(new Uint8Array(64).fill(n)))
    };
    for (const source of [wire, asBase64(wire), asBase58(wire), asJson(legacy), asBase64(wire, { meta: null, version: "legacy", slot: 5n })]) {
        const reading = readArtemisTransaction(source);
        assert.deepEqual(reading, expected);
        // No empty lists: an instruction without accounts or data has neither key, as in Kit.
        assert.deepEqual(Object.keys(reading.instructions[1]), ["programAddress", "trace"]);
        assert.deepEqual(Object.keys(reading.instructions[0]), ["accounts", "data", "programAddress", "trace"]);
        // An account named twice is one object, and everything read is frozen.
        assert.equal(reading.instructions[2].accounts[1], reading.accounts[3]);
        for (const part of [reading, reading.accounts, reading.accounts[0], reading.instructions, reading.instructions[0], reading.instructions[0].accounts,
            reading.instructions[0].trace, reading.signatures, reading.addressTableLookups]) assert.ok(Object.isFrozen(part));
    }
    // The bytes are copies: the source can change afterwards.
    const reading = readArtemisTransaction(wire);
    wire.fill(0);
    assert.deepEqual(reading.instructions[0].data, Uint8Array.of(9, 8, 7));
    assert.equal(reading.accounts[5].address, key(6));
    // A signature slot that is still zero is null.
    const unsigned = wireOf(legacy);
    unsigned.fill(0, 65, 129);
    assert.deepEqual(readArtemisTransaction(unsigned).signatures, [base58.decode(new Uint8Array(64).fill(1)), null]);
});

// Static: payer, a writable account, a program. Loaded: two writable from one table, one writable and two readonly from another.
const zero = { version: 0, signers: 1, readonlyUnsigned: 1, keys: [key(1), key(2), key(9)],
    instructions: [[2, [0, 3, 5, 7], [4]], [2, [6, 4, 1], []]], lookups: [[key(100), [7, 2], [5]], [key(101), [0], [1]]] };
const tables = { [key(100)]: [key(20), key(21), key(22), key(23), key(24), key(25), key(26), key(27)], [key(101)]: [key(30), key(31)] };
const loadedAddresses = { writable: [key(27), key(22), key(30)], readonly: [key(25), key(31)] };

test("version 0 accounts come from the loaded addresses a node reports or from the tables, and must be exactly what the message asks for", () => {
    const wire = wireOf(zero), meta = { err: null, loadedAddresses };
    const expected = [
        { address: key(1), role: 3 }, { address: key(2), role: 1 }, { address: key(9), role: 0 },
        { address: key(27), role: 1 }, { address: key(22), role: 1 }, { address: key(30), role: 1 }, { address: key(25), role: 0 }, { address: key(31), role: 0 }
    ];
    const sources = [[asBase64(wire, { meta, version: 0 })], [asBase58(wire, { meta })], [asJson(zero, { meta })], [wire, { loadedAddresses }], [wire, { meta }],
        [wire, { addressesByLookupTableAddress: tables }], [asJson(zero), { addressesByLookupTableAddress: tables }],
        // What the caller gives outranks what the response carries.
        [asBase64(wire, { meta: { loadedAddresses: { writable: [], readonly: [] } } }), { loadedAddresses }]];
    for (const [source, options] of sources) {
        const reading = readArtemisTransaction(source, options);
        assert.deepEqual(reading.accounts, expected);
        assert.equal(reading.staticAccounts, 3);
        assert.equal(reading.version, 0);
        assert.deepEqual(reading.addressTableLookups, [{ lookupTableAddress: key(100), writableIndexes: [7, 2], readonlyIndexes: [5] }, { lookupTableAddress: key(101), writableIndexes: [0], readonlyIndexes: [1] }]);
        assert.deepEqual(reading.instructions.map(each => each.accounts.map(meta => meta.address)), [[key(1), key(27), key(30), key(31)], [key(25), key(22), key(2)]]);
        assert.deepEqual(reading.instructions[0].accounts.map(each => each.role), [3, 1, 1, 0]);
    }
    // Nothing given, one short, one over, the two kinds swapped, a table missing, a table too short.
    assert.throws(() => readArtemisTransaction(wire), error => error.reason === "lookups-unresolved" && error.lookupTableAddress === key(100) && error.expected.writable === 3 && error.expected.readonly === 2);
    refuses(() => readArtemisTransaction(asBase64(wire, { meta: { err: null } })), "lookups-unresolved");
    refuses(() => readArtemisTransaction(wire, { loadedAddresses: { writable: loadedAddresses.writable.slice(1), readonly: loadedAddresses.readonly } }), "lookups-unresolved");
    refuses(() => readArtemisTransaction(wire, { loadedAddresses: { writable: loadedAddresses.writable, readonly: [...loadedAddresses.readonly, key(77)] } }), "lookups-unresolved");
    refuses(() => readArtemisTransaction(wire, { loadedAddresses: { writable: [key(27), key(22)], readonly: [key(30), key(25), key(31)] } }), "lookups-unresolved");
    refuses(() => readArtemisTransaction(wire, { loadedAddresses: { writable: [], readonly: [] } }), "lookups-unresolved");
    assert.throws(() => readArtemisTransaction(wire, { addressesByLookupTableAddress: { [key(100)]: tables[key(100)] } }), error => error.reason === "lookups-unresolved" && error.lookupTableAddress === key(101));
    assert.throws(() => readArtemisTransaction(wire, { addressesByLookupTableAddress: { ...tables, [key(100)]: tables[key(100)].slice(0, 7) } }), error => error.reason === "lookups-unresolved" && error.index === 7);
    refuses(() => readArtemisTransaction(wire, { addressesByLookupTableAddress: Object.create(tables) }), "lookups-unresolved");
    refuses(() => readArtemisTransaction(wire, { loadedAddresses: { writable: [key(27), key(22), "not an address"], readonly: loadedAddresses.readonly } }), "malformed");
    refuses(() => readArtemisTransaction(wire, { addressesByLookupTableAddress: { ...tables, [key(101)]: ["nope", key(31)] } }), "malformed");
    // A legacy transaction loads nothing, and says so if told otherwise.
    refuses(() => readArtemisTransaction(wireOf(legacy), { loadedAddresses: { writable: [key(50)], readonly: [] } }), "lookups-unresolved");
    assert.equal(readArtemisTransaction(wireOf(legacy), { loadedAddresses: { writable: [], readonly: [] } }).accounts.length, 6);
});

test("instructions that programs invoked follow the instruction that began them, with Kit's trace", () => {
    const wire = wireOf(zero);
    const meta = { err: null, loadedAddresses, innerInstructions: [
        { index: 1, instructions: [inner(2, [0, 6], [1, 2], 2), inner(7, [], [], 3), inner(2, [3], [5], 2)] },
        { index: 0, instructions: [inner(7, [1], [], 2)] }
    ] };
    for (const source of [asBase64(wire, { meta }), asJson(zero, { meta })]) {
        const { instructions } = readArtemisTransaction(source);
        assert.deepEqual(instructions.map(each => each.trace), [
            { index: 0, kind: "outer" }, { innerIndex: 0, kind: "inner", outerIndex: 0, stackHeight: 2 },
            { index: 1, kind: "outer" }, { innerIndex: 0, kind: "inner", outerIndex: 1, stackHeight: 2 }, { innerIndex: 1, kind: "inner", outerIndex: 1, stackHeight: 3 },
            { innerIndex: 2, kind: "inner", outerIndex: 1, stackHeight: 2 }
        ]);
        assert.deepEqual(instructions[3], { accounts: [{ address: key(1), role: 3 }, { address: key(25), role: 0 }], data: Uint8Array.of(1, 2), programAddress: key(9),
            trace: { innerIndex: 0, kind: "inner", outerIndex: 1, stackHeight: 2 } });
        assert.deepEqual(Object.keys(instructions[4]), ["programAddress", "trace"]);
        assert.equal(instructions[4].programAddress, key(31));
        assert.ok(Object.isFrozen(instructions[3]) && Object.isFrozen(instructions[3].trace));
    }
    const read = innerInstructions => readArtemisTransaction(wire, { meta: { loadedAddresses, innerInstructions } });
    // An older node records no stack height, and the trace then carries none.
    assert.deepEqual(read([{ index: 0, instructions: [inner(2, [], [])] }]).instructions[1].trace, { innerIndex: 0, kind: "inner", outerIndex: 0 });
    assert.deepEqual(read([{ index: 0, instructions: [{ ...inner(2, [], []), stackHeight: null }] }]).instructions[1].trace, { innerIndex: 0, kind: "inner", outerIndex: 0 });
    assert.equal(read(null).instructions.length, 2);
    assert.equal(read([]).instructions.length, 2);
    assert.equal(read([{ index: 1, instructions: [] }]).instructions.length, 2);
    // Two groups for one instruction are read in the order given.
    assert.deepEqual(read([{ index: 0, instructions: [inner(2, [], [1])] }, { index: 0, instructions: [inner(2, [], [2])] }]).instructions.map(each => each.data?.[0]), [4, 1, 2, undefined]);
    assert.throws(() => read([{ index: 2, instructions: [inner(2, [], [])] }]), error => error.reason === "index-out-of-range" && error.index === 2);
    assert.throws(() => read([{ index: 0, instructions: [inner(8, [], [])] }]), error => error.reason === "index-out-of-range" && error.index === 8);
    assert.throws(() => read([{ index: 0, instructions: [inner(2, [0, 8], [])] }]), error => error.reason === "index-out-of-range" && error.index === 8);
    refuses(() => read([{ index: 0, instructions: [{ ...inner(2, [], []), data: "0OIl" }] }]), "malformed");
    refuses(() => read([{ index: 0, instructions: [inner(2, [1.5], [])] }]), "malformed");
    refuses(() => read([{ index: 0, instructions: [inner(-1, [], [])] }]), "malformed");
    refuses(() => read([{ index: "0", instructions: [] }]), "malformed");
    refuses(() => read([{ index: 0 }]), "malformed");
    refuses(() => read({}), "malformed");
    refuses(() => read([{ index: 0, instructions: [null] }]), "malformed");
    // jsonParsed inner instructions name a program and carry no indexes.
    refuses(() => read([{ index: 0, instructions: [{ program: "system", programId: key(9), parsed: { type: "transfer", info: {} }, stackHeight: 2 }] }]), "json-parsed");
    refuses(() => read([{ index: 0, instructions: [{ programId: key(9), accounts: [key(1)], data: "3Bxs", stackHeight: 2 }] }]), "json-parsed");
    refuses(() => readArtemisTransaction(wire, { meta: 5 }), "malformed");
    // A meta given beside the response is the one read.
    const given = { loadedAddresses, innerInstructions: [{ index: 0, instructions: [inner(2, [], [8], 2)] }] };
    assert.deepEqual(readArtemisTransaction(asBase64(wire, { meta }), { meta: given }).instructions.map(each => each.trace.kind), ["outer", "inner", "outer"]);
});

test("the call tree follows the stack heights, and is refused where they cannot be a tree", () => {
    const outer = index => ({ programAddress: key(9), trace: { index, kind: "outer" } });
    const call = (outerIndex, innerIndex, stackHeight) => ({ programAddress: key(8), trace: { innerIndex, kind: "inner", outerIndex, ...(stackHeight === undefined ? null : { stackHeight }) } });
    const shape = nodes => nodes.map(node => [node.depth, node.instruction.trace.kind === "outer" ? "o" + node.instruction.trace.index : "i" + node.instruction.trace.innerIndex, shape(node.calls)]);
    const walked = [outer(0), outer(1), call(1, 0, 2), call(1, 1, 3), call(1, 2, 4), call(1, 3, 3), call(1, 4, 2), call(1, 5, 3), outer(2), call(2, 0, 2)];
    const tree = nestArtemisInstructions(walked);
    assert.deepEqual(shape(tree), [
        [1, "o0", []],
        [1, "o1", [[2, "i0", [[3, "i1", [[4, "i2", []]]], [3, "i3", []]]], [2, "i4", [[3, "i5", []]]]]],
        [1, "o2", [[2, "i0", []]]]
    ]);
    assert.equal(tree[1].calls[0].calls[0].instruction, walked[3]);
    assert.ok(Object.isFrozen(tree) && Object.isFrozen(tree[1]) && Object.isFrozen(tree[1].calls) && Object.isFrozen(tree[1].calls[0].calls));
    // Without stack heights every invoked instruction is listed under the outer one.
    assert.deepEqual(shape(nestArtemisInstructions([outer(0), call(0, 0), call(0, 1), outer(1), call(1, 0, 2)])), [[1, "o0", [[2, "i0", []], [2, "i1", []]]], [1, "o1", [[2, "i0", []]]]]);
    assert.deepEqual(nestArtemisInstructions([]), []);
    const cannot = list => assert.throws(() => nestArtemisInstructions(list), error => error instanceof ArtemisIntrospectionError && error.reason === "malformed");
    cannot([outer(0), call(0, 0, 3)]);
    cannot([outer(0), call(0, 0, 2), call(0, 1, 4)]);
    cannot([outer(0), call(0, 0, 1)]);
    cannot([outer(0), call(0, 0, 0)]);
    cannot([outer(0), call(0, 0, 2.5)]);
    cannot([outer(0), call(0, 0, 2), call(0, 1, 2.5)]);
    cannot([outer(0), { programAddress: key(8), trace: { kind: "other", outerIndex: 0, innerIndex: 0, stackHeight: 2 } }]);
    cannot([outer(0), call(0, 0, 2), call(0, 1)]);
    cannot([outer(0), call(0, 0), call(0, 1, 2)]);
    cannot([call(0, 0, 2)]);
    cannot([outer(0), call(1, 0, 2)]);
    cannot([outer(0), { programAddress: key(8), trace: { kind: "other" } }]);
    assert.throws(() => nestArtemisInstructions([{ programAddress: key(8) }]), TypeError);
    assert.throws(() => nestArtemisInstructions({}), TypeError);
    // What readArtemisTransaction returns is what this takes.
    const reading = readArtemisTransaction(wireOf(zero), { meta: { loadedAddresses, innerInstructions: [{ index: 1, instructions: [inner(2, [], [], 2), inner(2, [], [], 3)] }] } });
    assert.deepEqual(shape(nestArtemisInstructions(reading.instructions)), [[1, "o0", []], [1, "o1", [[2, "i0", [[3, "i1", []]]]]]]);
});

test("Kit's compiled messages are walked as Kit walks them, legacy, version 0 and version 1", () => {
    const header = { numSignerAccounts: 2, numReadonlySignerAccounts: 1, numReadonlyNonSignerAccounts: 2 };
    const compiled = { version: "legacy", header, lifetimeToken: blockhash, staticAccounts: legacy.keys,
        instructions: [{ programAddressIndex: 5, accountIndices: [0, 2, 4], data: Uint8Array.of(9, 8, 7) }, { programAddressIndex: 5 }, { programAddressIndex: 4, accountIndices: [1, 3, 3], data: Uint8Array.of(1) }] };
    const fromWire = readArtemisTransaction(wireOf(legacy)).instructions;
    assert.deepEqual(walkArtemisInstructions({ compiledMessage: compiled }), fromWire);
    assert.deepEqual(walkArtemisInstructions({ compiledMessage: compiled, meta: null, loadedAddresses: null }), fromWire);
    const one = { version: 1, header, lifetimeToken: blockhash, staticAccounts: legacy.keys, numInstructions: 2, numStaticAccounts: 6, configMask: 0, configValues: [],
        instructionHeaders: [{ programAccountIndex: 5, numInstructionAccounts: 3, numInstructionDataBytes: 3 }, { programAccountIndex: 4, numInstructionAccounts: 0, numInstructionDataBytes: 0 }],
        instructionPayloads: [{ instructionAccountIndices: [0, 2, 4], instructionData: Uint8Array.of(9, 8, 7) }, { instructionAccountIndices: [], instructionData: new Uint8Array(0) }] };
    const walkedOne = walkArtemisInstructions({ compiledMessage: one, meta: { innerInstructions: [{ index: 1, instructions: [inner(5, [3], [6], 2)] }] } });
    assert.deepEqual(walkedOne, [fromWire[0], { programAddress: key(5), trace: { index: 1, kind: "outer" } },
        { accounts: [{ address: key(4), role: 1 }], data: Uint8Array.of(6), programAddress: key(6), trace: { innerIndex: 0, kind: "inner", outerIndex: 1, stackHeight: 2 } }]);
    const zeroCompiled = { version: 0, header: { numSignerAccounts: 1, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: 1 }, lifetimeToken: blockhash, staticAccounts: zero.keys,
        instructions: zero.instructions.map(([programAddressIndex, accountIndices, data]) => ({ programAddressIndex, accountIndices, ...(data.length ? { data: Uint8Array.from(data) } : null) })),
        addressTableLookups: zero.lookups.map(([lookupTableAddress, writableIndexes, readonlyIndexes]) => ({ lookupTableAddress, writableIndexes, readonlyIndexes })) };
    const expected = readArtemisTransaction(wireOf(zero), { loadedAddresses }).instructions;
    assert.deepEqual(walkArtemisInstructions({ compiledMessage: zeroCompiled, loadedAddresses }), expected);
    assert.deepEqual(walkArtemisInstructions({ compiledMessage: zeroCompiled, meta: { loadedAddresses } }), expected);
    assert.deepEqual(walkArtemisInstructions({ compiledMessage: zeroCompiled, addressesByLookupTableAddress: tables }), expected);
    refuses(() => walkArtemisInstructions({ compiledMessage: zeroCompiled }), "lookups-unresolved");
    // Only a version 0 message loads accounts: lookups on another version are not read.
    assert.deepEqual(walkArtemisInstructions({ compiledMessage: { ...compiled, addressTableLookups: zeroCompiled.addressTableLookups } }), fromWire);
    // The data is a copy: the compiled message can change afterwards.
    const lent = Uint8Array.of(9, 8, 7), kept = walkArtemisInstructions({ compiledMessage: { ...compiled, instructions: [{ programAddressIndex: 5, data: lent }] } });
    lent.fill(0);
    assert.deepEqual(kept[0].data, Uint8Array.of(9, 8, 7));
    refuses(() => walkArtemisInstructions({ compiledMessage: { ...one, instructionPayloads: one.instructionPayloads.slice(1) } }), "malformed");
    refuses(() => walkArtemisInstructions({ compiledMessage: { ...compiled, version: 2 } }), "unsupported-version");
    refuses(() => walkArtemisInstructions({ compiledMessage: { ...compiled, instructions: [{ programAddressIndex: 6 }] } }), "index-out-of-range");
    refuses(() => walkArtemisInstructions({ compiledMessage: { ...compiled, instructions: [{ programAddressIndex: 5, accountIndices: [6] }] } }), "index-out-of-range");
    refuses(() => walkArtemisInstructions({ compiledMessage: { ...compiled, instructions: [{ programAddressIndex: 5, data: [1, 2] }] } }), "malformed");
    // A header that cannot describe the accounts is refused, where arithmetic on it would give wrong roles.
    for (const bad of [{ numSignerAccounts: 0 }, { numReadonlySignerAccounts: 2 }, { numReadonlyNonSignerAccounts: 5 }, { numSignerAccounts: 7 }, { numReadonlyNonSignerAccounts: -1 }, { numSignerAccounts: 1.5 }]) {
        refuses(() => walkArtemisInstructions({ compiledMessage: { ...compiled, header: { ...header, ...bad } } }), "malformed");
    }
    assert.throws(() => walkArtemisInstructions({ compiledMessage: null }), TypeError);
    assert.throws(() => walkArtemisInstructions(null), TypeError);
    assert.throws(() => walkArtemisInstructions({ compiledMessage: { version: 0, header } }), TypeError);
});

test("what is not a transaction a node returned is refused by reason", () => {
    const wire = wireOf(legacy);
    assert.throws(() => readArtemisTransaction(null), TypeError);
    assert.throws(() => readArtemisTransaction("text"), TypeError);
    assert.throws(() => readArtemisTransaction(wire, 5), TypeError);
    refuses(() => readArtemisTransaction({}), "unrecognized");
    refuses(() => readArtemisTransaction({ transaction: [base64.decode(wire), "base32"] }), "unrecognized");
    refuses(() => readArtemisTransaction({ transaction: [5, "base64"] }), "unrecognized");
    refuses(() => readArtemisTransaction({ transaction: { message: { instructions: [], header: 7 } } }), "unrecognized");
    refuses(() => readArtemisTransaction({ transaction: { message: { accountKeys: [] } } }), "unrecognized");
    // jsonParsed: account keys are objects and there is no header.
    refuses(() => readArtemisTransaction({ transaction: { signatures: [], message: { accountKeys: [{ pubkey: key(1), signer: true, writable: true, source: "transaction" }], instructions: [], recentBlockhash: blockhash } } }), "json-parsed");
    refuses(() => readArtemisTransaction({ transaction: ["not base64!", "base64"] }), "malformed");
    refuses(() => readArtemisTransaction({ transaction: ["0OIl", "base58"] }), "malformed");
    // Cut anywhere, the wire is refused as malformed and as nothing else.
    for (const bytes of [wire, wireOf(zero)]) {
        for (let cut = 0; cut < bytes.length; cut++) refuses(() => readArtemisTransaction(bytes.subarray(0, cut), { loadedAddresses }), "malformed");
        refuses(() => readArtemisTransaction(Uint8Array.from([...bytes, 0]), { loadedAddresses }), "malformed");
    }
    refuses(() => readArtemisTransaction(Uint8Array.of(0x81, 1, 0, 0)), "malformed");
    const json = asJson(legacy), message = json.transaction.message;
    const withMessage = change => ({ ...json, transaction: { ...json.transaction, message: { ...message, ...change } } });
    refuses(() => readArtemisTransaction({ ...json, version: 2 }), "unsupported-version");
    refuses(() => readArtemisTransaction(withMessage({ accountKeys: [...legacy.keys.slice(0, 5), "short"] })), "malformed");
    refuses(() => readArtemisTransaction(withMessage({ accountKeys: "keys" })), "malformed");
    refuses(() => readArtemisTransaction(withMessage({ recentBlockhash: "x" })), "malformed");
    refuses(() => readArtemisTransaction(withMessage({ instructions: [{ programIdIndex: 5, accounts: [0], data: "0" }] })), "malformed");
    refuses(() => readArtemisTransaction(withMessage({ instructions: [{ programIdIndex: 5, accounts: "0", data: "" }] })), "malformed");
    refuses(() => readArtemisTransaction(withMessage({ instructions: [{ programIdIndex: "5", accounts: [], data: "" }] })), "malformed");
    refuses(() => readArtemisTransaction(withMessage({ instructions: [7] })), "malformed");
    refuses(() => readArtemisTransaction(withMessage({ instructions: [null] })), "malformed");
    refuses(() => readArtemisTransaction(withMessage({ instructions: [{ programIdIndex: 6, accounts: [], data: "" }] })), "index-out-of-range");
    refuses(() => readArtemisTransaction(withMessage({ instructions: [{ programIdIndex: 5, accounts: [0, 6], data: "" }] })), "index-out-of-range");
    for (const header of [{ numRequiredSignatures: 0 }, { numReadonlySignedAccounts: 2 }, { numReadonlyUnsignedAccounts: 5 }, { numRequiredSignatures: "2" }, { numReadonlyUnsignedAccounts: -1 }]) {
        refuses(() => readArtemisTransaction(withMessage({ header: { ...message.header, ...header } })), "malformed");
    }
    refuses(() => readArtemisTransaction({ ...json, transaction: { ...json.transaction, signatures: [5] } }), "malformed");
    refuses(() => readArtemisTransaction({ ...asJson(zero), transaction: { message: { ...asJson(zero).transaction.message, addressTableLookups: [{ accountKey: "x", writableIndexes: [], readonlyIndexes: [] }] } } }), "malformed");
    refuses(() => readArtemisTransaction({ ...asJson(zero), transaction: { message: { ...asJson(zero).transaction.message, addressTableLookups: "none" } } }), "malformed");
    // A node may state counts as bigint; they are read as the same numbers.
    const wide = withMessage({ header: { numRequiredSignatures: 2n, numReadonlySignedAccounts: 1n, numReadonlyUnsignedAccounts: 2n }, instructions: [{ programIdIndex: 5n, accounts: [0n, 2n], data: "" }] });
    assert.deepEqual(readArtemisTransaction(wide).instructions[0].accounts.map(each => each.address), [key(1), key(3)]);
});

test("version 1 transactions are read from the wire and from the node's json, resource limits included", () => {
    const payer = { address: key(1) };
    const message = { version: 1, feePayer: payer, lifetimeConstraint: { blockhash, lastValidBlockHeight: 9n },
        config: { computeUnitLimit: 250000, priorityFeeLamports: 5000n, loadedAccountsDataSizeLimit: 70000 },
        instructions: [{ programAddress: key(9), accounts: [{ address: key(1), role: 3 }, { address: key(2), role: 1 }, { address: key(4), role: 0 }], data: Uint8Array.of(7, 7) }, { programAddress: key(8) }] };
    const wire = encodeArtemisKitTransaction(compileArtemisKitTransaction(message));
    const meta = { err: null, loadedAddresses: { writable: [], readonly: [] }, innerInstructions: [{ index: 0, instructions: [inner(1, [0], [3], 2)] }] };
    const reading = readArtemisTransaction(asBase64(wire, { meta, version: 1 }));
    assert.equal(reading.version, 1);
    assert.equal(reading.feePayer, key(1));
    assert.equal(reading.lifetimeToken, blockhash);
    assert.deepEqual(reading.config, { computeUnitLimit: 250000, priorityFeeLamports: 5000n, loadedAccountsDataSizeLimit: 70000 });
    assert.ok(Object.isFrozen(reading.config));
    assert.deepEqual(reading.signatures, [null]);
    assert.deepEqual(reading.instructions.map(each => [each.programAddress, (each.accounts ?? []).map(account => account.address), Array.from(each.data ?? [])]),
        [[key(9), [key(1), key(2), key(4)], [7, 7]], [reading.accounts[1].address, [key(1)], [3]], [key(8), [], []]]);
    assert.deepEqual(reading.instructions[0].accounts.map(each => each.role), [3, 1, 0]);
    // The node's json of the same transaction.
    const index = address => reading.accounts.findIndex(each => each.address === address);
    const readonlyUnsigned = reading.accounts.filter(each => each.role === 0).length;
    const json = { version: 1, meta, transaction: { signatures: ["1".repeat(64)], message: {
        accountKeys: reading.accounts.map(each => each.address), recentBlockhash: blockhash,
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: readonlyUnsigned },
        instructions: [{ programIdIndex: index(key(9)), accounts: [0, index(key(2)), index(key(4))], data: base58.decode(Uint8Array.of(7, 7)) }, { programIdIndex: index(key(8)), accounts: [], data: "" }],
        transactionConfig: { computeUnitLimit: 250000, priorityFee: 5000n, loadedAccountsDataSizeLimit: 70000, heapSize: null }
    } } };
    const fromJson = readArtemisTransaction(json);
    assert.deepEqual(fromJson.instructions, reading.instructions);
    assert.deepEqual(fromJson.accounts, reading.accounts);
    assert.deepEqual(fromJson.config, reading.config);
    // A json node may state the fee as a number, and may state no config at all.
    assert.equal(readArtemisTransaction({ ...json, transaction: { message: { ...json.transaction.message, transactionConfig: { priorityFee: 5000 } } } }).config.priorityFeeLamports, 5000n);
    assert.deepEqual(readArtemisTransaction({ ...json, transaction: { message: { ...json.transaction.message, transactionConfig: undefined } } }).config, {});
    assert.equal(readArtemisTransaction(wireOf(legacy)).config, undefined);
});

test("program clients name the instructions that were sent to them", () => {
    const system = artemisSystemProgram(), memo = artemisMemoProgram();
    const payer = { address: key(1), signTransactions: async () => [] };
    const transfer = system.instructions.transferSol({ source: payer, destination: key(2), amount: 5000n });
    const message = { version: 0, feePayer: payer, lifetimeConstraint: { blockhash, lastValidBlockHeight: 9n },
        instructions: [transfer, { programAddress: key(60), accounts: [{ address: key(2), role: 1 }], data: Uint8Array.of(1) }, { programAddress: system.address, data: Uint8Array.of(250, 250, 250, 250) }] };
    const wire = encodeArtemisKitTransaction(compileArtemisKitTransaction(message));
    const systemIndex = readArtemisTransaction(wire).accounts.findIndex(each => each.address === system.address);
    const amount = Uint8Array.of(2, 0, 0, 0, 0x39, 0x30, 0, 0, 0, 0, 0, 0);
    const reading = readArtemisTransaction(wire, { meta: { innerInstructions: [{ index: 1, instructions: [inner(systemIndex, [0, 1], amount, 2)] }] } });
    const named = parseArtemisInstructions(reading.instructions, [memo, system]);
    assert.equal(named.length, 4);
    assert.deepEqual(named.map(each => [each.program, each.parsed?.name]), [["system", "transferSol"], [undefined, undefined], ["system", "transferSol"], ["system", undefined]]);
    assert.equal(named[0].parsed.data.amount, 5000n);
    assert.equal(named[0].parsed.accounts.source.address, key(1));
    assert.equal(named[0].parsed.accounts.destination.address, key(2));
    // The transfer a program made on the way is read the same.
    assert.equal(named[2].parsed.data.amount, 12345n);
    assert.equal(named[2].instruction.trace.kind, "inner");
    assert.equal(named[0].instruction, reading.instructions[0]);
    // Data the client cannot read is reported on the entry, and the rest are still named.
    assert.ok(named[3].problem instanceof Error);
    assert.deepEqual(Object.keys(named[1]), ["instruction"]);
    assert.ok(Object.isFrozen(named) && Object.isFrozen(named[0]));
    // The first client given for an address is the one used.
    const other = { name: "mine", address: system.address, parseInstruction: () => ({ name: "anything" }) };
    assert.equal(parseArtemisInstructions(reading.instructions, [other, system])[0].program, "mine");
    assert.deepEqual(parseArtemisInstructions([], [system]), []);
    assert.throws(() => parseArtemisInstructions(reading.instructions, system), TypeError);
    assert.throws(() => parseArtemisInstructions(reading.instructions, [{ address: system.address }]), TypeError);
    assert.throws(() => parseArtemisInstructions(null, [system]), TypeError);
});

test("generated messages are read back as the instructions they were compiled from", () => {
    let state = 0x51ced;
    const next = n => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 12) % n;
    const random = () => encodeArtemisAddress(Uint8Array.from({ length: 32 }, () => next(256)));
    let withLookups = 0;
    for (let round = 0; round < 400; round++) {
        const version = ["legacy", 0, 1][next(3)], payer = random();
        const pool = Array.from({ length: 2 + next(10) }, random), programs = Array.from({ length: 1 + next(3) }, random);
        const instructions = Array.from({ length: next(6) }, () => {
            const accounts = Array.from({ length: next(5) }, () => ({ address: pool[next(pool.length)], role: next(4) }));
            const data = Uint8Array.from({ length: next(40) }, () => next(256));
            return { programAddress: programs[next(programs.length)], ...(accounts.length ? { accounts } : null), ...(data.length ? { data } : null) };
        });
        let message = { version, feePayer: { address: payer }, lifetimeConstraint: { blockhash, lastValidBlockHeight: 9n }, instructions };
        const contents = {};
        if (version === 0 && next(3)) {
            // A table is used only where it saves bytes: two accounts that are neither signers nor programs.
            contents[random()] = [random(), ...pool, random()];
            message = compressArtemisKitTransactionMessage(message, contents);
        }
        const wire = encodeArtemisKitTransaction(compileArtemisKitTransaction(message));
        const reading = readArtemisTransaction(wire, { addressesByLookupTableAddress: contents });
        if (reading.addressTableLookups.length) withLookups++;
        assert.equal(reading.version, version);
        assert.equal(reading.feePayer, payer);
        assert.equal(reading.instructions.length, instructions.length);
        reading.instructions.forEach((read, i) => {
            const given = instructions[i];
            assert.equal(read.programAddress, given.programAddress);
            assert.deepEqual(read.data ?? new Uint8Array(0), given.data ?? new Uint8Array(0));
            assert.deepEqual((read.accounts ?? []).map(each => each.address), (given.accounts ?? []).map(each => each.address));
            // A message gives an account the widest role any instruction asks of it.
            (read.accounts ?? []).forEach((each, at) => {
                assert.equal(each.role & given.accounts[at].role, given.accounts[at].role);
                assert.equal(each, reading.accounts.find(account => account.address === each.address));
            });
            assert.deepEqual(read.trace, { index: i, kind: "outer" });
        });
        // The same transaction through the node's encodings.
        const loaded = { writable: reading.accounts.slice(reading.staticAccounts).filter(each => each.role === 1).map(each => each.address),
            readonly: reading.accounts.slice(reading.staticAccounts).filter(each => each.role === 0).map(each => each.address) };
        for (const response of [asBase64(wire, { meta: { loadedAddresses: loaded } }), asBase58(wire, { meta: { loadedAddresses: loaded } })]) {
            assert.deepEqual(readArtemisTransaction(response), reading);
        }
    }
    assert.ok(withLookups > 25, withLookups + " with lookups");
});

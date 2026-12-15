"use strict";

const { decodeArtemisAddress, encodeArtemisAddress } = require("./address-core.js");
const { encodeArtemisSignature } = require("./keys-core.js");
const { inspectArtemisLegacyTransaction } = require("./legacy-core.js");
const { inspectArtemisV1Transaction } = require("./v1-core.js");
const { createArtemisTextCodec } = require("./text-core.js");

// Reading a transaction that has landed: what a node returns for it, turned
// into the instructions it ran, the ones programs invoked among them. The
// instruction and trace shapes are Kit's, and so is their order.

const base64 = createArtemisTextCodec("base64"), base58 = createArtemisTextCodec("base58");
const EMPTY = Object.freeze([]);

class ArtemisIntrospectionError extends Error {
    constructor(reason, message, details) {
        super(message);
        this.name = "ArtemisIntrospectionError";
        this.reason = reason;
        if (details) Object.assign(this, details);
    }
}
function fail(reason, message, details) {
    throw new ArtemisIntrospectionError(reason, message, details);
}
const isObject = value => value !== null && typeof value === "object";

// A count or an index as a node states it: a whole number that is not negative.
function whole(value, what) {
    const number = typeof value === "bigint" && value >= 0n && value <= 65535n ? Number(value) : value;
    if (!Number.isInteger(number) || number < 0 || number > 65535) fail("malformed", what + " is not a count or an index");
    return number;
}
function indexes(list, what) {
    if (list == null) return EMPTY;
    if (list instanceof Uint8Array) return Array.from(list);
    if (!Array.isArray(list)) fail("malformed", what + " is not a list of indexes");
    return list.map(value => whole(value, what));
}
function address(value, what) {
    try {
        decodeArtemisAddress(value);
    } catch {
        fail("malformed", what + " is not a 32-byte Base58 address");
    }
    return value;
}
function addresses(list, what) {
    if (!Array.isArray(list)) fail("malformed", what + " is not a list of addresses");
    return list.map(value => address(value, what));
}
function bytesOfBase58(text, what) {
    if (text === "" || text == null) return new Uint8Array(0);
    try {
        return base58.encode(text);
    } catch {
        return fail("malformed", what + " is not Base58");
    }
}

// One form for the three ways a message arrives: wire bytes, the node's JSON, Kit's compiled message.
function fromWire(wire, limits) {
    if (!(wire instanceof Uint8Array)) throw new TypeError("Expected transaction bytes");
    const v1 = wire[0] === 0x81;
    let read;
    try {
        read = v1 ? inspectArtemisV1Transaction(wire, ...(limits ? [limits] : [])) : inspectArtemisLegacyTransaction(wire, ...(limits ? [limits] : []));
    } catch (cause) {
        if (!(cause instanceof RangeError)) throw cause;
        return fail("malformed", "Not a transaction: " + cause.message, { cause });
    }
    const { footprint, header } = read, staticCount = v1 ? footprint.accounts : footprint.staticAccounts;
    const staticAccounts = [], instructions = [], lookups = [], signatures = [];
    for (let i = 0; i < staticCount; i++) staticAccounts.push(encodeArtemisAddress(read.getAccount(i)));
    for (let i = 0; i < footprint.instructions; i++) {
        const { programIdIndex, accountIndexes, data } = read.getInstruction(i);
        instructions.push({ program: programIdIndex, accounts: Array.from(accountIndexes), data });
    }
    for (let i = 0; !v1 && i < footprint.lookupTables; i++) {
        const { accountKey, writableIndexes, readonlyIndexes } = read.getLookup(i);
        lookups.push({ lookupTableAddress: encodeArtemisAddress(accountKey), writableIndexes: Array.from(writableIndexes), readonlyIndexes: Array.from(readonlyIndexes) });
    }
    for (let i = 0; i < footprint.signatures; i++) signatures.push(read.hasSignature(i) ? encodeArtemisSignature(read.getSignature(i)) : null);
    return {
        version: footprint.version, signatures, staticAccounts, instructions, lookups,
        signers: header.numRequiredSignatures, readonlySigned: header.numReadonlySigned, readonlyUnsigned: header.numReadonlyUnsigned,
        lifetimeToken: encodeArtemisAddress(read.getLifetime()), config: v1 ? read.config : undefined
    };
}
function version(value) {
    const stated = value ?? "legacy";
    if (stated !== "legacy" && stated !== 0 && stated !== 1) fail("unsupported-version", "Transaction versions are legacy, 0 and 1", { version: stated });
    return stated;
}
function fromJson(response) {
    const { message, signatures } = response.transaction, stated = version(response.version);
    const header = message.header, staticAccounts = addresses(message.accountKeys, "An account key");
    const instructions = message.instructions.map((instruction, i) => {
        if (!isObject(instruction)) fail("malformed", "Instruction " + i + " is not an object");
        return {
            program: whole(instruction.programIdIndex, "The program index of instruction " + i),
            accounts: indexes(instruction.accounts, "The accounts of instruction " + i),
            data: bytesOfBase58(instruction.data, "The data of instruction " + i)
        };
    });
    const tables = stated === 0 && message.addressTableLookups != null ? message.addressTableLookups : EMPTY;
    if (!Array.isArray(tables)) fail("malformed", "The address table lookups are not a list");
    const lookups = tables.map(lookup => {
        if (!isObject(lookup)) fail("malformed", "An address table lookup is not an object");
        return {
            lookupTableAddress: address(lookup.accountKey, "A lookup table"),
            writableIndexes: indexes(lookup.writableIndexes, "A lookup's writable indexes"),
            readonlyIndexes: indexes(lookup.readonlyIndexes, "A lookup's readonly indexes")
        };
    });
    let config;
    if (stated === 1) {
        const given = isObject(message.transactionConfig) ? message.transactionConfig : {};
        config = {};
        for (const name of ["computeUnitLimit", "loadedAccountsDataSizeLimit", "heapSize"]) {
            if (given[name] != null) config[name] = Number(given[name]);
        }
        if (given.priorityFee != null) config.priorityFeeLamports = BigInt(given.priorityFee);
    }
    return {
        version: stated, staticAccounts, instructions, lookups, config,
        signatures: Array.isArray(signatures) ? signatures.map(signature => typeof signature === "string" ? signature : fail("malformed", "A signature is not text")) : undefined,
        signers: whole(header.numRequiredSignatures, "The signer count"),
        readonlySigned: whole(header.numReadonlySignedAccounts, "The readonly signer count"),
        readonlyUnsigned: whole(header.numReadonlyUnsignedAccounts, "The readonly account count"),
        lifetimeToken: address(message.recentBlockhash, "The recent blockhash")
    };
}
function fromCompiled(compiled) {
    if (!isObject(compiled) || !isObject(compiled.header) || !Array.isArray(compiled.staticAccounts)) {
        throw new TypeError("Expected a compiled transaction message");
    }
    const stated = version(compiled.version);
    let instructions;
    if (stated === 1) {
        const headers = compiled.instructionHeaders, payloads = compiled.instructionPayloads;
        if (!Array.isArray(headers) || !Array.isArray(payloads) || headers.length !== payloads.length) {
            fail("malformed", "A version 1 message has one payload for each instruction header");
        }
        instructions = headers.map((header, i) => ({ program: header.programAccountIndex, accounts: payloads[i].instructionAccountIndices, data: payloads[i].instructionData }));
    } else {
        if (!Array.isArray(compiled.instructions)) throw new TypeError("Expected a compiled transaction message");
        instructions = compiled.instructions.map(each => ({ program: each.programAddressIndex, accounts: each.accountIndices, data: each.data }));
    }
    return {
        version: stated, lifetimeToken: compiled.lifetimeToken, signatures: undefined, config: undefined,
        staticAccounts: addresses(compiled.staticAccounts, "A static account"),
        instructions: instructions.map((each, i) => ({
            program: whole(each.program, "The program index of instruction " + i),
            accounts: indexes(each.accounts, "The accounts of instruction " + i),
            data: each.data == null ? new Uint8Array(0) : each.data instanceof Uint8Array ? each.data : fail("malformed", "The data of instruction " + i + " is not bytes")
        })),
        lookups: (stated === 0 && compiled.addressTableLookups != null ? compiled.addressTableLookups : EMPTY).map(lookup => ({
            lookupTableAddress: address(lookup.lookupTableAddress, "A lookup table"),
            writableIndexes: indexes(lookup.writableIndexes, "A lookup's writable indexes"),
            readonlyIndexes: indexes(lookup.readonlyIndexes, "A lookup's readonly indexes")
        })),
        signers: whole(compiled.header.numSignerAccounts, "The signer count"),
        readonlySigned: whole(compiled.header.numReadonlySignerAccounts, "The readonly signer count"),
        readonlyUnsigned: whole(compiled.header.numReadonlyNonSignerAccounts, "The readonly account count")
    };
}

// The accounts a version 0 message loads through its lookup tables: as the node
// reports them, or read from the tables' contents. Either must be exactly what the message asks for.
function loadedFor(form, given, tables) {
    let writable = 0, readonly = 0;
    for (const lookup of form.lookups) { writable += lookup.writableIndexes.length; readonly += lookup.readonlyIndexes.length; }
    if (given != null) {
        if (!isObject(given)) fail("malformed", "The loaded addresses are not an object");
        const loaded = { writable: addresses(given.writable ?? [], "A loaded address"), readonly: addresses(given.readonly ?? [], "A loaded address") };
        if (loaded.writable.length !== writable || loaded.readonly.length !== readonly) {
            fail("lookups-unresolved", "The message loads " + writable + " writable and " + readonly + " readonly accounts and " +
                loaded.writable.length + " and " + loaded.readonly.length + " were given", { expected: { writable, readonly } });
        }
        return loaded;
    }
    const loaded = { writable: [], readonly: [] };
    if (writable + readonly === 0) return loaded;
    for (const lookup of form.lookups) {
        const contents = isObject(tables) && Object.prototype.hasOwnProperty.call(tables, lookup.lookupTableAddress) ? tables[lookup.lookupTableAddress] : undefined;
        if (!Array.isArray(contents)) {
            fail("lookups-unresolved", "The message loads accounts from lookup table " + lookup.lookupTableAddress + " and neither the loaded addresses nor that table were given",
                { lookupTableAddress: lookup.lookupTableAddress, expected: { writable, readonly } });
        }
        for (const [indexesOf, into] of [[lookup.writableIndexes, loaded.writable], [lookup.readonlyIndexes, loaded.readonly]]) {
            for (const index of indexesOf) {
                if (index >= contents.length) {
                    fail("lookups-unresolved", "Lookup table " + lookup.lookupTableAddress + " has " + contents.length + " addresses and index " + index + " was asked for",
                        { lookupTableAddress: lookup.lookupTableAddress, index });
                }
                into.push(address(contents[index], "A lookup table entry"));
            }
        }
    }
    return loaded;
}

// Kit's account metas: writable signers, readonly signers, writable, readonly, then loaded writable and loaded readonly.
function metasOf(form, loaded) {
    const { staticAccounts, signers, readonlySigned, readonlyUnsigned } = form, count = staticAccounts.length;
    // At least one signer, and the first of them writable: the fee payer.
    if (readonlySigned >= signers || signers + readonlyUnsigned > count) {
        fail("malformed", "The header does not describe " + count + " accounts");
    }
    const metas = staticAccounts.map((each, i) => Object.freeze({
        address: each,
        role: i < signers ? (i < signers - readonlySigned ? 3 : 2) : i < count - readonlyUnsigned ? 1 : 0
    }));
    for (const each of loaded.writable) metas.push(Object.freeze({ address: each, role: 1 }));
    for (const each of loaded.readonly) metas.push(Object.freeze({ address: each, role: 0 }));
    return Object.freeze(metas);
}
function resolve(each, metas, trace, what) {
    const program = metas[each.program];
    if (!program) fail("index-out-of-range", "The program of " + what + " is account " + each.program + " of " + metas.length, { index: each.program });
    const accounts = each.accounts.map(index => metas[index] ?? fail("index-out-of-range", what + " names account " + index + " of " + metas.length, { index }));
    const instruction = {};
    if (accounts.length) instruction.accounts = Object.freeze(accounts);
    if (each.data.length) instruction.data = Uint8Array.from(each.data);
    instruction.programAddress = program.address;
    instruction.trace = Object.freeze(trace);
    return Object.freeze(instruction);
}
// The instructions programs invoked, grouped by the instruction of the message that began them.
function innerOf(meta, metas, outerCount) {
    const groups = new Map(), list = meta?.innerInstructions;
    if (list == null) return groups;
    if (!Array.isArray(list)) fail("malformed", "The inner instructions are not a list");
    for (const group of list) {
        if (!isObject(group) || !Array.isArray(group.instructions)) fail("malformed", "A group of inner instructions is not a list");
        const outerIndex = whole(group.index, "The index of a group of inner instructions");
        if (outerIndex >= outerCount) {
            fail("index-out-of-range", "Inner instructions are recorded for instruction " + outerIndex + " of " + outerCount, { index: outerIndex });
        }
        const into = groups.get(outerIndex) ?? [];
        groups.set(outerIndex, into);
        group.instructions.forEach((each, innerIndex) => {
            const what = "Inner instruction " + innerIndex + " of instruction " + outerIndex;
            if (!isObject(each)) fail("malformed", what + " is not an object");
            if (each.programIdIndex === undefined && ("parsed" in each || "programId" in each)) {
                fail("json-parsed", what + " is in the jsonParsed encoding; ask the node for base64 or json");
            }
            const trace = { innerIndex, kind: "inner", outerIndex };
            if (each.stackHeight != null) trace.stackHeight = whole(each.stackHeight, "The stack height of " + what.toLowerCase());
            into.push(resolve({
                program: whole(each.programIdIndex, "The program index of " + what.toLowerCase()),
                accounts: indexes(each.accounts, "The accounts of " + what.toLowerCase()),
                data: bytesOfBase58(each.data, "The data of " + what.toLowerCase())
            }, metas, trace, what));
        });
    }
    return groups;
}
function walk(form, metas, meta) {
    const inner = innerOf(meta, metas, form.instructions.length), result = [];
    form.instructions.forEach((each, index) => {
        result.push(resolve(each, metas, { index, kind: "outer" }, "Instruction " + index));
        const group = inner.get(index);
        if (group) for (const invoked of group) result.push(invoked);
    });
    return Object.freeze(result);
}

function messageOf(response) {
    const transaction = response.transaction;
    if (!isObject(transaction) || Array.isArray(transaction) || !isObject(transaction.message) || !Array.isArray(transaction.message.instructions)) return undefined;
    return transaction.message;
}
/**
 * Read a transaction a node returned, or its wire bytes: the accounts with
 * their roles, and every instruction it ran in the order it ran them.
 */
function readArtemisTransaction(source, options) {
    if (options != null && !isObject(options)) throw new TypeError("Expected options");
    let form, meta = options?.meta;
    if (source instanceof Uint8Array) form = fromWire(source, options?.limits);
    else {
        if (!isObject(source)) throw new TypeError("Expected a getTransaction response or transaction bytes");
        if (meta === undefined) meta = source.meta;
        const transaction = source.transaction;
        if (Array.isArray(transaction) && (transaction[1] === "base64" || transaction[1] === "base58") && typeof transaction[0] === "string") {
            let wire;
            try {
                wire = (transaction[1] === "base64" ? base64 : base58).encode(transaction[0]);
            } catch (cause) {
                fail("malformed", "The transaction is not " + (transaction[1] === "base64" ? "Base64" : "Base58"), { cause });
            }
            form = fromWire(wire, options?.limits);
        } else {
            const message = messageOf(source);
            if (!message) fail("unrecognized", "Not a getTransaction response in the base64, base58 or json encoding");
            if (!("header" in message)) fail("json-parsed", "The transaction is in the jsonParsed encoding; ask the node for base64 or json");
            if (!isObject(message.header)) fail("unrecognized", "Not a getTransaction response in the base64, base58 or json encoding");
            form = fromJson(source);
        }
    }
    if (meta != null && !isObject(meta)) fail("malformed", "The transaction's meta is not an object");
    const loaded = loadedFor(form, options?.loadedAddresses ?? meta?.loadedAddresses, options?.addressesByLookupTableAddress);
    const accounts = metasOf(form, loaded);
    const reading = {
        version: form.version,
        feePayer: accounts[0].address,
        lifetimeToken: form.lifetimeToken,
        accounts,
        staticAccounts: form.staticAccounts.length,
        addressTableLookups: Object.freeze(form.lookups.map(lookup => Object.freeze({
            lookupTableAddress: lookup.lookupTableAddress,
            writableIndexes: Object.freeze([...lookup.writableIndexes]), readonlyIndexes: Object.freeze([...lookup.readonlyIndexes])
        }))),
        instructions: walk(form, accounts, meta)
    };
    if (form.signatures) reading.signatures = Object.freeze(form.signatures);
    if (form.config) reading.config = Object.freeze({ ...form.config });
    return Object.freeze(reading);
}

/** Kit's `walkInstructions`: outer instructions in order, each followed by the instructions it invoked. */
function walkArtemisInstructions(args) {
    if (!isObject(args)) throw new TypeError("Expected a compiled message, with the loaded addresses and meta of its transaction");
    const form = fromCompiled(args.compiledMessage), meta = args.meta;
    if (meta != null && !isObject(meta)) fail("malformed", "The transaction's meta is not an object");
    const loaded = loadedFor(form, args.loadedAddresses ?? meta?.loadedAddresses, args.addressesByLookupTableAddress);
    return walk(form, metasOf(form, loaded), meta);
}

/**
 * The call tree of walked instructions: each outer instruction with the
 * instructions it invoked, and under each of those the ones it invoked in
 * turn, from the stack height the node recorded.
 */
function nestArtemisInstructions(instructions) {
    if (!Array.isArray(instructions)) throw new TypeError("Expected walked instructions");
    const roots = [];
    let path = [], outer = -1, counted = 0, known = false;
    for (const instruction of instructions) {
        const trace = instruction?.trace;
        if (!isObject(trace)) throw new TypeError("Expected walked instructions, each with its trace");
        const node = { instruction, depth: 1, calls: [] };
        if (trace.kind === "outer") {
            outer = trace.index;
            path = [node];
            counted = 0;
            roots.push(node);
            continue;
        }
        if (trace.kind !== "inner" || trace.outerIndex !== outer || path.length === 0) {
            fail("malformed", "An inner instruction does not follow the instruction that began it");
        }
        // Nodes before stack heights were recorded give none: every inner instruction is then listed under its outer one.
        const height = trace.stackHeight;
        if (counted > 0 && (height !== undefined) !== known) {
            fail("malformed", "Some inner instructions of instruction " + outer + " have a stack height and some have none");
        }
        known = height !== undefined;
        counted++;
        const depth = height ?? 2;
        if (!Number.isInteger(depth) || depth < 2 || depth > path.length + 1) {
            fail("malformed", "Inner instruction " + trace.innerIndex + " of instruction " + outer + " is at stack height " + depth + " under one at " + path.length, { stackHeight: depth });
        }
        node.depth = depth;
        path.length = depth - 1;
        path[depth - 2].calls.push(node);
        path.push(node);
    }
    const seal = node => { node.calls.forEach(seal); Object.freeze(node.calls); return Object.freeze(node); };
    return Object.freeze(roots.map(seal));
}

/**
 * Name walked instructions with program clients: for each, the client whose
 * address it was sent to and what that client reads from its data and accounts.
 */
function parseArtemisInstructions(instructions, programs) {
    if (!Array.isArray(instructions) || !Array.isArray(programs)) throw new TypeError("Expected walked instructions and a list of program clients");
    const byAddress = new Map();
    for (const program of programs) {
        if (!isObject(program) || typeof program.address !== "string" || typeof program.parseInstruction !== "function") {
            throw new TypeError("Expected program clients");
        }
        if (!byAddress.has(program.address)) byAddress.set(program.address, program);
    }
    return Object.freeze(instructions.map(instruction => {
        const program = byAddress.get(instruction?.programAddress), entry = { instruction };
        if (program) {
            entry.program = program.name;
            try {
                entry.parsed = program.parseInstruction(instruction);
            } catch (problem) {
                entry.problem = problem;
            }
        }
        return Object.freeze(entry);
    }));
}

module.exports = { readArtemisTransaction, walkArtemisInstructions, nestArtemisInstructions, parseArtemisInstructions, ArtemisIntrospectionError };

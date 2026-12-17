"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const tx = require("./kit-transaction-core.js");
const { encodeArtemisAddress, decodeArtemisAddress } = require("./address-core.js");
const { inspectArtemisLegacyTransaction } = require("./legacy-core.js");
const { inspectArtemisV1Transaction } = require("./v1-core.js");

const {
    compileArtemisKitTransaction: compile, measureArtemisKitTransaction: measure,
    encodeArtemisKitTransaction: encode, decodeArtemisKitTransaction: decode,
    decompileArtemisKitTransactionMessage: decompile, compressArtemisKitTransactionMessage: compress
} = tx;
const hex = bytes => Buffer.from(bytes).toString("hex");
const unhex = text => Uint8Array.from(Buffer.from(text, "hex"));
const at = n => encodeArtemisAddress(new Uint8Array(32).fill(n));
const SYSTEM = "1".repeat(32);
const RECENT = "SysvarRecentB1ockHashes11111111111111111111";
const READONLY = 0, WRITABLE = 1, READONLY_SIGNER = 2, WRITABLE_SIGNER = 3;
const collator = new Intl.Collator("en", { caseFirst: "lower", ignorePunctuation: false, localeMatcher: "best fit",
    numeric: false, sensitivity: "variant", usage: "sort" }).compare;

function generator(seed) {
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const int = n => Math.floor(next() * n);
    const address = () => encodeArtemisAddress(Uint8Array.from({ length: 32 }, () => int(256)));
    return { next, int, address, pick: list => list[int(list.length)] };
}
// Text that differs from a real address only by letter case, where it still names 32 bytes.
function caseVariants(text, random) {
    const out = [];
    for (let attempt = 0; attempt < 40 && out.length < 3; attempt++) {
        let next = "";
        for (const ch of text) {
            const other = ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase();
            next += random.next() < 0.3 && other !== ch && !"IOl".includes(other) ? other : ch;
        }
        try { decodeArtemisAddress(next); } catch { continue; }
        if (next !== text && !out.includes(next)) out.push(next);
    }
    return out;
}

// fixtures:start
function fixtures() {
    const payer = at(9), other = at(200), authority = at(77), nonceAccount = at(41);
    const tableA = at(150), tableB = at(151);
    const legacy = {
        version: "legacy", feePayer: { address: payer },
        instructions: [{
            programAddress: SYSTEM,
            accounts: [{ address: payer, role: WRITABLE_SIGNER }, { address: other, role: WRITABLE }],
            data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0)
        }],
        lifetimeConstraint: { blockhash: at(5), lastValidBlockHeight: 1234n }
    };
    const v0 = {
        version: 0, feePayer: { address: payer },
        instructions: [
            { programAddress: SYSTEM, data: Uint8Array.of(4, 0, 0, 0), accounts: [
                { address: nonceAccount, role: WRITABLE }, { address: RECENT, role: READONLY },
                { address: authority, role: READONLY_SIGNER }] },
            { programAddress: at(60), data: Uint8Array.of(7, 7), accounts: [
                { address: at(30), addressIndex: 3, lookupTableAddress: tableB, role: WRITABLE },
                { address: at(31), addressIndex: 9, lookupTableAddress: tableA, role: READONLY },
                { address: at(32), addressIndex: 1, lookupTableAddress: tableA, role: WRITABLE },
                { address: at(33), role: READONLY },
                { address: at(30), addressIndex: 200, lookupTableAddress: tableA, role: READONLY }] },
            { programAddress: at(61) }
        ],
        lifetimeConstraint: { nonce: at(6) }
    };
    const v1 = {
        version: 1, feePayer: { address: payer },
        instructions: [
            { programAddress: at(60), data: Uint8Array.of(1, 2, 3), accounts: [
                { address: other, role: WRITABLE }, { address: authority, role: READONLY_SIGNER },
                { address: at(33), role: READONLY }] },
            { programAddress: at(61), accounts: [{ address: other, role: READONLY }] }
        ],
        lifetimeConstraint: { blockhash: at(5), lastValidBlockHeight: 99n },
        config: { priorityFeeLamports: 18446744073709551615n, computeUnitLimit: 200000,
            loadedAccountsDataSizeLimit: 65536, heapSize: 262144 }
    };
    const tables = {
        [tableA]: Array.from({ length: 256 }, (_, i) => at(i === 9 ? 31 : i === 1 ? 32 : i === 200 ? 30 : 100)),
        [tableB]: Array.from({ length: 8 }, (_, i) => at(i === 3 ? 30 : 101))
    };
    return { legacy, v0, v1, tables };
}
// fixtures:end

// Message bytes compiled by @solana/kit 8.6.0 from the fixtures above.
const kit = {
    legacy: "010001030909090909090909090909090909090909090909090909090909090909090909c8c8c8c8c8c8c8c8c8c8c8c8" +
        "c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c800000000000000000000000000000000000000000000000000000000" +
        "00000000050505050505050505050505050505050505050505050505050505050505050501020200010c020000000100" +
        "000000000000",
    v0: "800201050809090909090909090909090909090909090909090909090909090909090909094d4d4d4d4d4d4d4d4d4d4d" +
        "4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d292929292929292929292929292929292929292929292929292929" +
        "292929292900000000000000000000000000000000000000000000000000000000000000002121212121212121212121" +
        "2121212121212121212121212121212121212121213c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c" +
        "3c3c3c3c3c3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d06a7d517192c568ee08a84" +
        "5f73d29788cf035c3145b21ab344d8062ea9400000060606060606060606060606060606060606060606060606060606" +
        "060606060603030302070104040000000505080a09040802070706000001969696969696969696969696969696969696" +
        "969696969696969696969696969602c8010109",
    v1: "810201031f00000005050505050505050505050505050505050505050505050505050505050505050206090909090909" +
        "09090909090909090909090909090909090909090909090909094d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d" +
        "4d4d4d4d4d4d4d4d4d4dc8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8212121212121" +
        "21212121212121212121212121212121212121212121212121213c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c" +
        "3c3c3c3c3c3c3c3c3c3c3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3dffffffffffff" +
        "ffff400d03000000010000000400040303000501000002010301020302"
};

test("compiled bytes equal the pinned Kit 8.6.0 output for legacy, version 0 and version 1", () => {
    const { legacy, v0, v1, tables } = fixtures();
    for (const [name, message] of [["legacy", legacy], ["v0", v0], ["v1", v1]]) {
        const transaction = compile(message);
        assert.equal(hex(transaction.messageBytes), kit[name]);
        assert.ok(Object.isFrozen(transaction) && Object.isFrozen(transaction.signatures));
        assert.deepEqual(measure(message).messageBytes, transaction.messageBytes.length);
        const wire = encode(transaction);
        assert.equal(measure(message).transactionBytes, wire.length);
        assert.deepEqual(decode(wire), { messageBytes: transaction.messageBytes, signatures: transaction.signatures });
        // The independent wire inspectors read the same structure.
        const view = name === "v1" ? inspectArtemisV1Transaction(wire) : inspectArtemisLegacyTransaction(wire);
        assert.equal(view.footprint.signatures, Object.keys(transaction.signatures).length);
        assert.equal(encodeArtemisAddress(view.getAccount(0)), message.feePayer.address);
        const rebuilt = decompile(transaction.messageBytes, { addressesByLookupTableAddress: tables });
        assert.equal(hex(compile(rebuilt).messageBytes), kit[name]);
    }
    const one = compile(legacy);
    assert.deepEqual(Object.keys(one), ["lifetimeConstraint", "messageBytes", "signatures"]);
    assert.deepEqual(one.lifetimeConstraint, { blockhash: at(5), lastValidBlockHeight: 1234n });
    assert.deepEqual(one.signatures, { [at(9)]: null });
    const two = compile(v0);
    assert.deepEqual(two.lifetimeConstraint, { nonce: at(6), nonceAccountAddress: at(41) });
    assert.deepEqual(Object.keys(two.signatures), [at(9), at(77)]);
    const view = inspectArtemisLegacyTransaction(encode(two));
    // at(30) is named from both tables; the table that sorts first wins and its role widens.
    assert.equal(view.footprint.lookupTables, 1);
    assert.deepEqual(view.getLookup(0), { accountKey: decodeArtemisAddress(at(150)),
        writableIndexes: Uint8Array.of(200, 1), readonlyIndexes: Uint8Array.of(9) });
    const three = inspectArtemisV1Transaction(encode(compile(v1)));
    assert.deepEqual(three.config, { priorityFeeLamports: 18446744073709551615n, computeUnitLimit: 200000,
        loadedAccountsDataSizeLimit: 65536, heapSize: 262144 });
    // Without a lifetime the token is zero and no constraint is reported.
    const bare = compile({ ...legacy, lifetimeConstraint: undefined });
    assert.deepEqual(Object.keys(bare), ["messageBytes", "signatures"]);
    assert.deepEqual(inspectArtemisLegacyTransaction(encode(bare)).getLifetime(), new Uint8Array(32));
});

test("accounts follow Kit's collation without Intl", () => {
    const random = generator(7);
    for (let round = 0; round < 120; round++) {
        const addresses = new Set();
        while (addresses.size < 30) {
            const address = random.address();
            addresses.add(address);
            for (const variant of caseVariants(address, random)) addresses.add(variant);
        }
        const list = [...addresses].slice(0, 30), payer = random.address(), program = random.address();
        const message = { version: "legacy", feePayer: { address: payer },
            instructions: [{ programAddress: program, accounts: list.map(address => ({ address, role: READONLY })) }] };
        const view = inspectArtemisLegacyTransaction(encode(compile(message)));
        const actual = Array.from({ length: view.footprint.staticAccounts }, (_, i) => encodeArtemisAddress(view.getAccount(i)));
        assert.deepEqual(actual, [payer, ...[...list, program].sort(collator)]);
    }
    // Lookup tables are ordered the same way, and so are the accounts within one.
    const tables = [random.address()];
    tables.push(...caseVariants(tables[0], random), random.address());
    assert.ok(tables.length > 2);
    const loaded = Array.from({ length: 12 }, (_, i) => ({ address: random.address(), addressIndex: i,
        lookupTableAddress: tables[i % tables.length], role: i % 3 ? READONLY : WRITABLE }));
    const view = inspectArtemisLegacyTransaction(encode(compile({ version: 0, feePayer: { address: random.address() },
        instructions: [{ programAddress: random.address(), accounts: loaded }] })));
    const ordered = [...tables].sort(collator);
    assert.equal(view.footprint.lookupTables, tables.length);
    ordered.forEach((table, i) => {
        const lookup = view.getLookup(i);
        assert.equal(encodeArtemisAddress(lookup.accountKey), table);
        for (const [indexes, role] of [[lookup.writableIndexes, WRITABLE], [lookup.readonlyIndexes, READONLY]]) {
            const expected = loaded.filter(meta => meta.lookupTableAddress === table && meta.role === role)
                .sort((l, r) => collator(l.address, r.address)).map(meta => meta.addressIndex);
            assert.deepEqual(Array.from(indexes), expected);
        }
    });
});

test("roles merge, programs stay static and signers leave their lookup table", () => {
    const payer = at(1), program = at(2), a = at(3), b = at(4), c = at(5), low = at(10), high = at(11);
    const shape = message => {
        const view = inspectArtemisLegacyTransaction(encode(compile(message)));
        return { header: view.header, statics: view.footprint.staticAccounts, tables: view.footprint.lookupTables,
            writable: view.footprint.loadedWritable, readonly: view.footprint.loadedReadonly };
    };
    const base = { version: 0, feePayer: { address: payer } };
    const lookup = (address, role, table = low, addressIndex = 0) => ({ address, role, lookupTableAddress: table, addressIndex });
    // The fee payer listed as a readonly account remains the writable signer.
    assert.deepEqual(shape({ ...base, instructions: [{ programAddress: program, accounts: [
        { address: payer, role: READONLY }, { address: a, role: READONLY }, { address: a, role: WRITABLE },
        { address: b, role: READONLY_SIGNER }, { address: b, role: WRITABLE }] }] }),
    { header: { numRequiredSignatures: 2, numReadonlySigned: 0, numReadonlyUnsigned: 1 }, statics: 4, tables: 0, writable: 0, readonly: 0 });
    // A static account named again through a table is loaded; a later signer use undoes that.
    assert.deepEqual(shape({ ...base, instructions: [{ programAddress: program, accounts: [
        { address: a, role: READONLY }, lookup(a, WRITABLE), lookup(b, READONLY, low, 1), lookup(c, READONLY, low, 2),
        { address: c, role: READONLY_SIGNER }] }] }),
    { header: { numRequiredSignatures: 2, numReadonlySigned: 1, numReadonlyUnsigned: 1 }, statics: 3, tables: 1, writable: 1, readonly: 1 });
    // A signer is never loaded, whichever use comes first.
    assert.equal(shape({ ...base, instructions: [{ programAddress: program, accounts: [
        { address: a, role: WRITABLE_SIGNER }, lookup(a, WRITABLE)] }] }).tables, 0);
    // An invoked program is static even when an account entry offers a table.
    assert.equal(shape({ ...base, instructions: [
        { programAddress: program, accounts: [lookup(a, READONLY), lookup(b, WRITABLE, low, 1)] },
        { programAddress: a, accounts: [lookup(a, READONLY)] }] }).readonly, 0);
    // The table that sorts first wins, with the index it was given.
    const view = inspectArtemisLegacyTransaction(encode(compile({ ...base, instructions: [{ programAddress: program,
        accounts: [lookup(a, READONLY, high, 7), lookup(a, READONLY, low, 8), lookup(a, WRITABLE, high, 9), lookup(a, READONLY, low, 10)] }] })));
    assert.deepEqual(view.getLookup(0), { accountKey: decodeArtemisAddress(low), writableIndexes: Uint8Array.of(8), readonlyIndexes: new Uint8Array() });
    // A program may sign, and may never be writable or pay.
    assert.equal(shape({ ...base, instructions: [{ programAddress: program, accounts: [{ address: program, role: READONLY_SIGNER }] }] })
        .header.numReadonlySigned, 1);
    for (const instructions of [
        [{ programAddress: program, accounts: [{ address: program, role: WRITABLE }] }],
        [{ programAddress: a, accounts: [{ address: b, role: WRITABLE }] }, { programAddress: b }],
        [{ programAddress: a, accounts: [lookup(b, WRITABLE)] }, { programAddress: b }],
        [{ programAddress: payer }]
    ]) assert.throws(() => compile({ ...base, instructions }), /Invoked programs/);
});

test("limits and unusable input are rejected before any bytes are produced", () => {
    const random = generator(3);
    const payer = { address: at(1) }, program = at(2);
    const metas = (n, role) => Array.from({ length: n }, () => ({ address: random.address(), role }));
    const message = (extra, version = "legacy") => ({ version, feePayer: payer, instructions: [], ...extra });
    const ix = (accounts, more) => ({ programAddress: program, accounts, ...more });
    assert.equal(measure(message({ instructions: [ix(metas(62, READONLY))] })).accounts, 64);
    for (const [input, pattern] of [
        [message({ instructions: [ix(metas(63, READONLY))] }), /Too many account addresses/],
        [message({ instructions: [ix(metas(12, READONLY_SIGNER))] }), /Too many signer addresses/],
        [message({ instructions: Array.from({ length: 65 }, () => ix([])) }), /Too many instructions/],
        [message({ instructions: [ix(Array.from({ length: 256 }, () => ({ address: at(3), role: READONLY })))] }), /Too many accounts in instruction/],
        [message({ instructions: [ix([{ address: at(3), role: 4 }])] }), /role/],
        [message({ instructions: [ix([{ address: at(3), role: READONLY, lookupTableAddress: at(4), addressIndex: 0 }])] }), /version 0/],
        [message({ instructions: [ix([{ address: at(3), role: READONLY, lookupTableAddress: at(4), addressIndex: 0 }])] }, 1), /version 0/],
        [message({ instructions: [ix([{ address: at(3), role: READONLY_SIGNER, lookupTableAddress: at(4), addressIndex: 0 }])] }, 0), /lookup/],
        [message({ instructions: [ix([{ address: at(3), role: READONLY, lookupTableAddress: at(4), addressIndex: 256 }])] }, 0), /lookup/],
        [message({ instructions: [ix([{ address: at(3), role: READONLY, lookupTableAddress: undefined, addressIndex: 0 }])] }, 0), /lookup/],
        [message({ instructions: [ix([], { data: [1, 2] })] }), /data/],
        [message({ instructions: [ix([], { data: new Uint8Array(65536) })] }), /too long/],
        [message({}, 2), /version/],
        [{ version: 0, instructions: [] }, /fee payer/],
        [message({ config: { computeUnitLimit: 4294967296 } }, 1), /compute unit limit/],
        [message({ config: { priorityFeeLamports: -1n } }, 1), /priority fee/],
        [message({ config: { heapSize: 1.5 } }, 1), /heap size/]
    ]) {
        assert.throws(() => compile(input), pattern);
        assert.throws(() => measure(input), pattern);
    }
    // Sizes need no address decoding; compiling validates every address it writes.
    const text = message({ instructions: [ix([{ address: "not-an-address", role: READONLY }])] });
    assert.equal(measure(text).accounts, 3);
    assert.throws(() => compile(text), RangeError);
    assert.throws(() => compile(message({ lifetimeConstraint: { blockhash: "1".repeat(31), lastValidBlockHeight: 1n } })), RangeError);
    assert.throws(() => compile(message({ feePayer: { address: "0".repeat(44) } })), RangeError);
    // A lifetime Kit would not recognise still supplies the token and is not reported.
    const odd = compile(message({ lifetimeConstraint: { blockhash: at(5) } }));
    assert.deepEqual(Object.keys(odd), ["messageBytes", "signatures"]);
    assert.deepEqual(inspectArtemisLegacyTransaction(encode(odd)).getLifetime(), new Uint8Array(32).fill(5));
    // A lifetime that names both a nonce and a blockhash: the nonce is the token written, and the blockhash is
    // reported as the lifetime only when it is the text of 32 bytes. Otherwise the nonce is, when the first
    // instruction advances one, and nothing is when it does not.
    const both = blockhash => ({ nonce: at(6), blockhash, lastValidBlockHeight: 7n });
    const named = compile(message({ lifetimeConstraint: both(at(5)) }));
    assert.deepEqual(named.lifetimeConstraint, { blockhash: at(5), lastValidBlockHeight: 7n });
    assert.deepEqual(inspectArtemisLegacyTransaction(encode(named)).getLifetime(), new Uint8Array(32).fill(6));
    for (const notOne of ["not-a-blockhash", "", "1".repeat(31), "1".repeat(33), "0".repeat(32), "z".repeat(44)]) {
        assert.deepEqual(Object.keys(compile(message({ lifetimeConstraint: both(notOne) }))), ["messageBytes", "signatures"], notOne);
        const advancing = compile({ ...fixtures().v0, lifetimeConstraint: both(notOne) });
        assert.deepEqual(advancing.lifetimeConstraint, { nonce: at(6), nonceAccountAddress: at(41) }, notOne);
    }
    assert.deepEqual(compile({ ...fixtures().v0, lifetimeConstraint: both(at(5)) }).lifetimeConstraint, { blockhash: at(5), lastValidBlockHeight: 7n });
    // Configuration is ignored below version 1, as Kit does.
    assert.equal(measure(message({ config: { heapSize: 1.5 } })).messageBytes, 3 + 1 + 32 + 32 + 1);
});

function randomMessage(random, version, pool, tables) {
    const local = Array.from({ length: 3 + random.int(20) }, () => random.pick(pool));
    const programs = pool.slice(0, 4);
    const instructions = [];
    for (let i = random.int(6); i > 0; i--) {
        const accounts = [];
        for (let j = random.int(8); j > 0; j--) {
            const address = random.pick(local);
            let role = random.pick([0, 0, 1, 1, 2, 3]);
            if (programs.includes(address)) role &= 2;
            if (version === 0 && tables && role < 2 && random.next() < 0.5) {
                const table = random.pick(Object.keys(tables));
                accounts.push({ address, addressIndex: tables[table].indexOf(address), lookupTableAddress: table, role });
            } else accounts.push({ address, role });
        }
        const instruction = { programAddress: random.pick(programs) };
        if (random.next() < 0.9) instruction.accounts = accounts;
        if (random.next() < 0.8) instruction.data = Uint8Array.from({ length: random.int(40) }, () => random.int(256));
        instructions.push(instruction);
    }
    const message = { version, feePayer: { address: pool[4 + random.int(pool.length - 4)] }, instructions };
    if (random.next() < 0.7) message.lifetimeConstraint = { blockhash: random.address(), lastValidBlockHeight: BigInt(random.int(1e9)) };
    if (version === 1 && random.next() < 0.7) message.config = { computeUnitLimit: random.int(1400000), priorityFeeLamports: BigInt(random.int(1e9)) };
    return message;
}

test("measure, encode, decode and decompile agree with the compiler on generated messages", () => {
    const random = generator(11);
    const pool = Array.from({ length: 40 }, () => random.address());
    const tables = { [random.address()]: pool.slice().reverse(), [random.address()]: pool.slice(5, 30) };
    // Every pool address sits in the first table; give the second the rest so indexOf never misses.
    tables[Object.keys(tables)[1]] = pool.slice();
    let compiled = 0, loaded = 0;
    for (let round = 0; round < 1500; round++) {
        const version = random.pick(["legacy", 0, 0, 1]);
        const message = randomMessage(random, version, pool, tables);
        let transaction;
        try { transaction = compile(message); } catch (error) { assert.ok(error instanceof RangeError); continue; }
        compiled++;
        const footprint = measure(message);
        assert.equal(footprint.messageBytes, transaction.messageBytes.length);
        assert.equal(footprint.signatures, Object.keys(transaction.signatures).length);
        const signatures = {};
        for (const key of Object.keys(transaction.signatures)) {
            signatures[key] = random.next() < 0.5 ? Uint8Array.from({ length: 64 }, () => 1 + random.int(255)) : null;
        }
        const wire = encode({ messageBytes: transaction.messageBytes, signatures });
        assert.equal(footprint.transactionBytes, wire.length);
        // The independent inspectors enforce the packet limit; compiling does not.
        if (wire.length <= (version === 1 ? 4096 : 1232)) {
            const view = version === 1 ? inspectArtemisV1Transaction(wire) : inspectArtemisLegacyTransaction(wire);
            assert.equal(view.footprint.accounts, footprint.accounts);
            assert.equal(view.footprint.instructions, footprint.instructions);
            if (version === 0) assert.equal(view.footprint.lookupTables, footprint.lookupTables);
        }
        if (footprint.lookupTables) loaded++;
        const parsed = decode(wire);
        assert.deepEqual(parsed, { messageBytes: transaction.messageBytes, signatures });
        assert.deepEqual(Object.keys(parsed.signatures), Object.keys(signatures));
        assert.deepEqual(encode(parsed), wire);
        // Decompiling and compiling again reproduces the message bytes exactly.
        const rebuilt = decompile(transaction.messageBytes, { addressesByLookupTableAddress: tables });
        assert.deepEqual(compile(rebuilt).messageBytes, transaction.messageBytes);
        assert.equal(rebuilt.feePayer.address, message.feePayer.address);
        assert.equal(rebuilt.instructions.length, message.instructions.length);
        rebuilt.instructions.forEach((instruction, i) => {
            const source = message.instructions[i];
            assert.equal(instruction.programAddress, source.programAddress);
            assert.deepEqual((instruction.accounts || []).map(meta => meta.address), (source.accounts || []).map(meta => meta.address));
            assert.deepEqual(instruction.data || new Uint8Array(), source.data || new Uint8Array());
        });
    }
    assert.ok(compiled > 1200 && loaded > 300);
});

test("the wire codec owns its bytes and rejects framing it cannot represent", () => {
    const { legacy, v0, v1, tables } = fixtures();
    for (const message of [legacy, v0, v1]) {
        const transaction = compile(message);
        const signature = new Uint8Array(64).fill(9);
        const signed = { messageBytes: transaction.messageBytes, signatures: { ...transaction.signatures, [at(9)]: signature } };
        const wire = encode(signed), parsed = decode(wire);
        assert.deepEqual(parsed.signatures[at(9)], signature);
        assert.ok(Object.isFrozen(parsed.signatures));
        const snapshot = hex(parsed.messageBytes);
        wire.fill(0);
        signature.fill(0);
        assert.equal(hex(parsed.messageBytes), snapshot);
        assert.deepEqual(parsed.signatures[at(9)], new Uint8Array(64).fill(9));
        const again = encode(signed.signatures[at(9)].fill(9) && signed);
        // Like Kit, decoding reads the envelope and the signer keys, not the rest of the message.
        const keys = Object.keys(signed.signatures).length;
        for (let length = 0; length < 64 * keys + 32 * keys; length++) assert.throws(() => decode(again.subarray(0, length)), RangeError);
        assert.throws(() => encode({ messageBytes: transaction.messageBytes, signatures: {} }), /without signatures/);
        assert.throws(() => encode({ messageBytes: transaction.messageBytes, signatures: { ...signed.signatures, [at(250)]: null } }), /count/);
        assert.throws(() => encode({ messageBytes: transaction.messageBytes, signatures: { ...transaction.signatures, [at(9)]: new Uint8Array(63) } }), /64-byte/);
        const message2 = decompile(transaction.messageBytes, { addressesByLookupTableAddress: tables });
        assert.ok(Object.isFrozen(message2) && Object.isFrozen(message2.instructions) && Object.isFrozen(message2.feePayer));
        for (let length = 0; length < transaction.messageBytes.length; length++) {
            assert.throws(() => decompile(transaction.messageBytes.subarray(0, length), { addressesByLookupTableAddress: tables }), RangeError);
        }
        assert.throws(() => decompile(Uint8Array.of(...transaction.messageBytes, 0), { addressesByLookupTableAddress: tables }), /Trailing/);
    }
    const zero = compile(v0), one = compile(v1);
    assert.throws(() => decode(zero.messageBytes), /signatures first/);
    assert.throws(() => decode(Uint8Array.of(0x82, 1, 0, 0)), /Unsupported/);
    assert.throws(() => decode(new Uint8Array()), RangeError);
    assert.throws(() => decode(Uint8Array.of(1, ...new Uint8Array(64), ...one.messageBytes)), /message first/);
    assert.throws(() => decode(Uint8Array.of(2, ...new Uint8Array(128), ...compile(fixtures().legacy).messageBytes)), /count/);
    assert.throws(() => encode({ messageBytes: Uint8Array.of(0x82, 1), signatures: { [at(9)]: null } }), /Unsupported/);
    assert.throws(() => decompile(zero.messageBytes), /Missing address lookup table/);
    assert.throws(() => decompile(zero.messageBytes, { addressesByLookupTableAddress: { [at(150)]: [at(1)] } }), /out of range/);
    // Kit reports a durable nonce from the first instruction and a blockhash otherwise.
    assert.deepEqual(decompile(zero.messageBytes, { addressesByLookupTableAddress: tables }).lifetimeConstraint, { nonce: at(6) });
    assert.deepEqual(decompile(one.messageBytes).lifetimeConstraint, { blockhash: at(5), lastValidBlockHeight: 18446744073709551615n });
    assert.deepEqual(decompile(one.messageBytes, { lastValidBlockHeight: 5n }).lifetimeConstraint.lastValidBlockHeight, 5n);
    assert.deepEqual(decompile(one.messageBytes).config, v1.config);
});

test("lookup compression is chosen by wire bytes and never grows a message", () => {
    const payer = at(1), program = at(2), signer = at(3);
    const [a, b, c, d, e, f] = [10, 11, 12, 13, 14, 15].map(at);
    const [t1, t2, t3, t4] = [100, 101, 102, 103].map(at);
    const accounts = [a, b, c, d, e, f].map((address, i) => ({ address, role: i % 2 ? WRITABLE : READONLY }));
    const message = Object.freeze({ version: 0, feePayer: { address: payer }, instructions: Object.freeze([
        Object.freeze({ programAddress: program, accounts: [...accounts, { address: signer, role: READONLY_SIGNER }], data: Uint8Array.of(1) }),
        Object.freeze({ programAddress: at(4), accounts: [{ address: a, role: WRITABLE }] }),
        Object.freeze({ programAddress: at(5) })
    ]) });
    const plain = measure(message).transactionBytes;
    // A table that would load one account costs three bytes more than it saves.
    assert.equal(compress(message, { [t1]: [a], [t2]: [b, payer, program, signer] }), message);
    // The five-account table alone beats adding a second table for one more account.
    const best = compress(message, { [t1]: [a, b, c, d], [t2]: [a], [t3]: [b, c, d, e, f] });
    assert.deepEqual(measure(best), { ...measure(message), messageBytes: measure(message).messageBytes - 121,
        transactionBytes: plain - 121, staticAccounts: 6, lookupTables: 1 });
    assert.ok(Object.isFrozen(best) && Object.isFrozen(best.instructions) && Object.isFrozen(best.instructions[0].accounts));
    assert.equal(best.instructions[2], message.instructions[2]);
    assert.equal(best.instructions[1], message.instructions[1]);
    assert.deepEqual(best.instructions[0].accounts[1], { address: b, addressIndex: 0, lookupTableAddress: t3, role: WRITABLE });
    assert.deepEqual(best.instructions[0].accounts[6], { address: signer, role: READONLY_SIGNER });
    // Two tables pay for themselves when each loads enough accounts of its own.
    const two = compress(message, { [t1]: [a, b, c], [t2]: [d, e, f], [t3]: [a, d] });
    assert.equal(measure(two).lookupTables, 2);
    assert.equal(measure(two).transactionBytes, plain - (6 * 31 - 68));
    // Signers, invoked programs and the fee payer are never moved.
    const kept = compress(message, { [t1]: [payer, program, signer, at(4), at(5), e, f] });
    assert.equal(measure(kept).staticAccounts, measure(message).staticAccounts - 2);
    // A table the message already references is reused for a single account at no cost.
    const partial = { ...message, instructions: [
        { programAddress: program, accounts: [{ address: a, role: READONLY, lookupTableAddress: t4, addressIndex: 0 },
            { address: b, role: WRITABLE }, { address: c, role: READONLY }] }] };
    const reused = compress(partial, { [t4]: [a, b], [t1]: [c] });
    assert.deepEqual(reused.instructions[0].accounts.map(meta => meta.lookupTableAddress), [t4, t4, undefined]);
    assert.equal(measure(reused).transactionBytes, measure(partial).transactionBytes - 31);
    // The same roles and addresses come back out.
    const tables = { [t1]: [a, b, c, d], [t3]: [b, c, d, e, f] };
    const rebuilt = decompile(compile(compress(message, tables)).messageBytes, { addressesByLookupTableAddress: tables });
    assert.deepEqual(rebuilt.instructions[0].accounts.map(meta => [meta.address, meta.role]),
        [[a, WRITABLE], [b, WRITABLE], [c, READONLY], [d, WRITABLE], [e, READONLY], [f, WRITABLE], [signer, READONLY_SIGNER]]);
    assert.throws(() => compress({ ...message, version: "legacy" }, tables), /version 0/);
    assert.throws(() => compress(message, { [t1]: "abc" }), RangeError);

    // Generated messages: never larger, and always the same accounts.
    const random = generator(5);
    const pool = Array.from({ length: 50 }, () => random.address());
    let smaller = 0;
    for (let round = 0; round < 600; round++) {
        const source = randomMessage(random, 0, pool, null);
        try { compile(source); } catch { continue; }
        const used = source.instructions.flatMap(ix => (ix.accounts || []).map(meta => meta.address));
        const candidates = {};
        for (let t = 1 + random.int(round % 5 ? 5 : 18); t > 0; t--) {
            candidates[random.address()] = Array.from({ length: 1 + random.int(10) },
                () => random.pick(used.length && random.next() < 0.8 ? used : pool));
        }
        const packed = compress(source, candidates);
        const before = measure(source), after = measure(packed);
        assert.ok(after.transactionBytes <= before.transactionBytes);
        assert.equal(before.transactionBytes - after.transactionBytes,
            31 * (before.staticAccounts - after.staticAccounts) - 34 * after.lookupTables);
        if (after.transactionBytes < before.transactionBytes) smaller++;
        const view = decompile(compile(packed).messageBytes, { addressesByLookupTableAddress: candidates });
        const original = decompile(compile(source).messageBytes);
        assert.deepEqual(view.instructions.map(ix => [ix.programAddress, (ix.accounts || []).map(meta => [meta.address, meta.role])]),
            original.instructions.map(ix => [ix.programAddress, (ix.accounts || []).map(meta => [meta.address, meta.role])]));
        assert.equal(compress(packed, candidates), packed);
    }
    assert.ok(smaller > 200);
});

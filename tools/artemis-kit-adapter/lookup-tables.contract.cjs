"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { fetchArtemisLookupTables, decodeArtemisLookupTable, artemisLookupTableAddressesAt, decompileArtemisKitTransactionMessageFetchingLookupTables, ArtemisLookupTableError } = require("./lookup-tables-core.js");
const { compileArtemisKitTransaction, decompileArtemisKitTransactionMessage, compressArtemisKitTransactionMessage } = require("./kit-transaction-core.js");
const { createArtemisTextCodec } = require("./text-core.js");
const { encodeArtemisAddress, decodeArtemisAddress } = require("./address-core.js");
const { createArtemisRpc } = require("./rpc-api-core.js");
const { artemisAddressLookupTableProgram } = require("./solana-programs-core.js");
const { LegacyAbortController, isAbortError } = require("./legacy-abort.cjs");

const PROGRAM = "AddressLookupTab1e1111111111111111111111111", NEVER = 0xffffffffffffffffn;
const base64 = createArtemisTextCodec("base64");
// Distinct addresses: the number in the first four bytes, the rest a fixed fill.
const key = n => encodeArtemisAddress(Uint8Array.from({ length: 32 }, (_, i) => i < 4 ? (n >>> (8 * i)) & 255 : 7));
// The four things a fetch returns, `tables` read through its getter.
const view = fetched => ({ slot: fetched.slot, tables: fetched.tables, addressesByLookupTableAddress: fetched.addressesByLookupTableAddress, usableAddressesByLookupTableAddress: fetched.usableAddressesByLookupTableAddress });
const reason = name => error => error instanceof ArtemisLookupTableError && error.reason === name;

/** The bytes of a lookup table account, written out field by field. */
function accountBytes({ kind = 1, deactivationSlot = NEVER, lastExtendedSlot = 0n, lastExtendedSlotStartIndex = 0, authority, addresses = [] }) {
    const bytes = new Uint8Array(56 + 32 * addresses.length), view = new DataView(bytes.buffer);
    view.setUint32(0, kind, true);
    view.setBigUint64(4, deactivationSlot, true);
    view.setBigUint64(12, lastExtendedSlot, true);
    bytes[20] = lastExtendedSlotStartIndex;
    if (authority) { bytes[21] = 1; bytes.set(decodeArtemisAddress(authority), 22); }
    addresses.forEach((address, i) => bytes.set(decodeArtemisAddress(address), 56 + 32 * i));
    return bytes;
}
/** A table as a node answers it with the jsonParsed encoding. */
function parsedAccount({ deactivationSlot = NEVER, lastExtendedSlot = 0n, lastExtendedSlotStartIndex = 0, authority, addresses = [] }) {
    const info = { addresses, deactivationSlot: String(deactivationSlot), lastExtendedSlot: String(lastExtendedSlot), lastExtendedSlotStartIndex };
    if (authority) info.authority = authority;
    return { data: { parsed: { info, type: "lookupTable" }, program: "address-lookup-table", space: 56n + 32n * BigInt(addresses.length) }, executable: false, lamports: 1n, owner: PROGRAM, space: 56n + 32n * BigInt(addresses.length) };
}
const rawAccount = fields => ({ data: [base64.decode(accountBytes(fields)), "base64"], executable: false, lamports: 1n, owner: PROGRAM, space: 0n });

/** An RPC object answering from a map of accounts, one slot later for each request. */
function fixture(accounts, firstSlot = 500n) {
    const calls = [];
    let slot = firstSlot;
    const rpc = { getMultipleAccounts(addresses, config) {
        return { async send(options) {
            calls.push({ addresses, config, options });
            return { context: { slot: slot++ }, value: addresses.map(address => address in accounts ? accounts[address] : null) };
        } };
    } };
    return { rpc, calls };
}
const payer = key(1), programAddress = key(2);
const tableA = key(100), tableB = key(101);
const held = { [tableA]: [key(10), key(11), key(12)], [tableB]: [key(20), key(21)] };
function swap(version = 0) {
    const message = {
        version, feePayer: { address: payer }, lifetimeConstraint: { blockhash: key(9), lastValidBlockHeight: 77n },
        instructions: [
            { programAddress, accounts: [{ address: key(10), role: 1 }, { address: key(12), role: 0 }, { address: key(21), role: 1 }], data: Uint8Array.of(1, 2, 3) },
            { programAddress, accounts: [{ address: payer, role: 3 }, { address: key(20), role: 0 }], data: Uint8Array.of(4) }
        ]
    };
    return version === 0 ? compressArtemisKitTransactionMessage(message, held) : message;
}

test("a table's bytes are read field by field and nothing else is taken for a table", () => {
    const fields = { deactivationSlot: 0x0102030405060708n, lastExtendedSlot: 0x1112131415161718n, lastExtendedSlotStartIndex: 2, authority: key(5), addresses: [key(10), key(11), key(12)] };
    const bytes = accountBytes(fields);
    assert.deepEqual(decodeArtemisLookupTable(bytes), fields);
    assert.ok(Object.isFrozen(decodeArtemisLookupTable(bytes)) && Object.isFrozen(decodeArtemisLookupTable(bytes).addresses));
    // A view into a larger buffer reads the same.
    const wide = new Uint8Array(bytes.length + 9);
    wide.set(bytes, 5);
    assert.deepEqual(decodeArtemisLookupTable(wide.subarray(5, 5 + bytes.length)), fields);
    // A frozen table has no authority, and the bytes where one would be are not read.
    const frozen = accountBytes({ addresses: [key(3)] });
    frozen.fill(0xee, 22, 54);
    assert.deepEqual(decodeArtemisLookupTable(frozen), { deactivationSlot: NEVER, lastExtendedSlot: 0n, lastExtendedSlotStartIndex: 0, addresses: [key(3)] });
    assert.equal("authority" in decodeArtemisLookupTable(frozen), false);
    assert.deepEqual(decodeArtemisLookupTable(accountBytes({})).addresses, []);
    assert.equal(decodeArtemisLookupTable(accountBytes({ addresses: Array.from({ length: 256 }, (_, i) => key(i)) })).addresses.length, 256);

    // The program client compiled from the program's description reads the same fields.
    const client = artemisAddressLookupTableProgram().accounts.addressLookupTable.decode(bytes);
    assert.deepEqual(client.addresses, fields.addresses);
    assert.equal(client.deactivationSlot, fields.deactivationSlot);
    assert.equal(client.lastExtendedSlot, fields.lastExtendedSlot);
    assert.equal(client.lastExtendedSlotStartIndex, 2);

    for (let length = 0; length < 56; length++) assert.throws(() => decodeArtemisLookupTable(bytes.subarray(0, length)), reason("malformed"));
    for (let extra = 1; extra < 32; extra++) assert.throws(() => decodeArtemisLookupTable(Uint8Array.from([...bytes, ...new Uint8Array(extra)])), reason("malformed"));
    assert.throws(() => decodeArtemisLookupTable(new Uint8Array(56 + 32 * 257).fill(0, 0).map((_, i) => i === 0 ? 1 : 0)), reason("malformed"));
    assert.throws(() => decodeArtemisLookupTable(accountBytes({ kind: 0 })), reason("not-a-lookup-table"));
    assert.throws(() => decodeArtemisLookupTable(accountBytes({ kind: 2 })), reason("malformed"));
    assert.throws(() => decodeArtemisLookupTable(accountBytes({ kind: 257 })), reason("malformed"));
    const tagged = accountBytes({});
    tagged[21] = 2;
    assert.throws(() => decodeArtemisLookupTable(tagged), reason("malformed"));
    for (const value of [null, undefined, "AQ==", [1, 0, 0, 0], bytes.buffer]) assert.throws(() => decodeArtemisLookupTable(value), TypeError);
});

test("tables are fetched once each, in the order asked, with what Kit returns for them", async () => {
    const accounts = {
        [tableA]: parsedAccount({ lastExtendedSlot: 400n, authority: key(5), addresses: held[tableA] }),
        [tableB]: parsedAccount({ lastExtendedSlot: 300n, lastExtendedSlotStartIndex: 1, addresses: held[tableB] })
    };
    const { rpc, calls } = fixture(accounts);
    const abortSignal = new AbortController().signal;
    const fetched = await fetchArtemisLookupTables(rpc, [tableB, tableA, tableB], { commitment: "confirmed", minContextSlot: 9n, abortSignal });
    assert.equal(calls.length, 1);
    // The request is the list as given, as Kit sends it; a table named twice is kept once.
    assert.deepEqual(calls[0].addresses, [tableB, tableA, tableB]);
    assert.deepEqual(calls[0].config, { commitment: "confirmed", minContextSlot: 9n, encoding: "jsonParsed" });
    assert.equal(calls[0].options.abortSignal, abortSignal);
    assert.equal(fetched.slot, 500n);
    assert.deepEqual(fetched.addressesByLookupTableAddress, { [tableB]: held[tableB], [tableA]: held[tableA] });
    assert.deepEqual(Object.keys(fetched.addressesByLookupTableAddress), [tableB, tableA]);
    // Every table here is wholly loadable, so the usable map is Kit's map itself, not a second one.
    assert.equal(fetched.usableAddressesByLookupTableAddress, fetched.addressesByLookupTableAddress);
    // The tables' state is converted when asked for, once.
    assert.equal(fetched.tables, fetched.tables);
    assert.deepEqual(Object.keys(fetched), ["slot", "addressesByLookupTableAddress", "usableAddressesByLookupTableAddress"]);
    assert.ok(Object.isFrozen(fetched.tables) && !Object.keys(fetched).includes("tables") && "tables" in fetched);
    assert.deepEqual(fetched.tables, [
        { address: tableB, slot: 500n, active: true, deactivationSlot: NEVER, lastExtendedSlot: 300n, lastExtendedSlotStartIndex: 1, addresses: held[tableB], usableAddresses: held[tableB] },
        { address: tableA, slot: 500n, active: true, deactivationSlot: NEVER, lastExtendedSlot: 400n, lastExtendedSlotStartIndex: 0, addresses: held[tableA], usableAddresses: held[tableA], authority: key(5) }
    ]);
    assert.ok(Object.isFrozen(fetched) && Object.isFrozen(fetched.tables) && Object.isFrozen(fetched.tables[0]) && Object.isFrozen(fetched.addressesByLookupTableAddress));
    // The lists are the node's own, as in Kit: nothing is copied for a table that is only read.
    assert.equal(fetched.tables[0].addresses, accounts[tableB].data.parsed.info.addresses);
    assert.equal(fetched.addressesByLookupTableAddress[tableA], accounts[tableA].data.parsed.info.addresses);

    // No configuration asks for nothing but the encoding; nothing asked for is no request.
    const bare = fixture(accounts);
    await fetchArtemisLookupTables(bare.rpc, [tableA]);
    assert.deepEqual(bare.calls[0].config, { encoding: "jsonParsed" });
    // The encoding is not the caller's to choose: the answer is read as this one.
    const fixed = fixture(accounts);
    await fetchArtemisLookupTables(fixed.rpc, [tableA], { encoding: "base64", commitment: "processed" });
    assert.deepEqual(fixed.calls[0].config, { commitment: "processed", encoding: "jsonParsed" });
    assert.equal(bare.calls[0].options.abortSignal, undefined);
    const none = await fetchArtemisLookupTables(bare.rpc, []);
    assert.equal(bare.calls.length, 1);
    assert.deepEqual(view(none), { slot: undefined, tables: [], addressesByLookupTableAddress: {}, usableAddressesByLookupTableAddress: {} });

    // A node that cannot parse an account answers its bytes: the same table comes of them.
    const raw = fixture({ [tableA]: rawAccount({ lastExtendedSlot: 400n, authority: key(5), addresses: held[tableA] }), [tableB]: accounts[tableB] });
    const fromBytes = await fetchArtemisLookupTables(raw.rpc, [tableB, tableA]);
    assert.deepEqual(view(fromBytes), view(fetched));
});

test("a new transaction is offered only the addresses it can load", async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => key(200 + i));
    const accounts = {
        [key(100)]: parsedAccount({ lastExtendedSlot: 499n, lastExtendedSlotStartIndex: 8, addresses: twelve }),
        [key(101)]: parsedAccount({ lastExtendedSlot: 500n, lastExtendedSlotStartIndex: 8, addresses: twelve }),
        [key(102)]: parsedAccount({ lastExtendedSlot: 501n, lastExtendedSlotStartIndex: 0, addresses: twelve }),
        [key(103)]: parsedAccount({ deactivationSlot: 450n, lastExtendedSlot: 100n, addresses: twelve }),
        [key(104)]: parsedAccount({ lastExtendedSlot: 500n, lastExtendedSlotStartIndex: 12, addresses: twelve }),
        [key(105)]: parsedAccount({ deactivationSlot: 0n, addresses: [] })
    };
    const { rpc } = fixture(accounts);
    const fetched = await fetchArtemisLookupTables(rpc, Object.keys(accounts));
    const [settled, extending, ahead, deactivating, appendedNothing, closed] = fetched.tables;
    assert.equal(settled.usableAddresses, settled.addresses);
    assert.deepEqual(extending.usableAddresses, twelve.slice(0, 8));
    assert.deepEqual(extending.addresses, twelve);
    assert.deepEqual(ahead.usableAddresses, []);
    assert.deepEqual([deactivating.active, deactivating.deactivationSlot, deactivating.usableAddresses, deactivating.addresses], [false, 450n, [], twelve]);
    assert.equal(appendedNothing.usableAddresses, appendedNothing.addresses);
    assert.deepEqual([closed.active, closed.usableAddresses], [false, []]);
    // Reading keeps every table whole; building leaves out what cannot be loaded, in a map of its own.
    assert.notEqual(fetched.usableAddressesByLookupTableAddress, fetched.addressesByLookupTableAddress);
    assert.ok(Object.isFrozen(fetched.usableAddressesByLookupTableAddress) && Object.isFrozen(fetched.addressesByLookupTableAddress));
    assert.deepEqual(Object.keys(fetched.addressesByLookupTableAddress), Object.keys(accounts));
    for (const address of Object.keys(accounts)) assert.deepEqual(fetched.addressesByLookupTableAddress[address], accounts[address].data.parsed.info.addresses);
    assert.deepEqual(fetched.usableAddressesByLookupTableAddress, {
        [key(100)]: twelve, [key(101)]: twelve.slice(0, 8), [key(102)]: [], [key(104)]: twelve
    });
    // The compressor takes the usable view as it is, and uses nothing outside it.
    const message = { version: 0, feePayer: { address: payer }, lifetimeConstraint: { blockhash: key(9), lastValidBlockHeight: 1n },
        instructions: [{ programAddress, accounts: [0, 1, 2, 3, 10].map(i => ({ address: twelve[i], role: 1 })), data: Uint8Array.of(1) }] };
    const only = { [key(101)]: fetched.usableAddressesByLookupTableAddress[key(101)] };
    const compressed = compressArtemisKitTransactionMessage(message, only);
    assert.deepEqual(compressed.instructions[0].accounts.map(account => account.lookupTableAddress), [key(101), key(101), key(101), key(101), undefined]);

    // The same question for any other slot.
    assert.deepEqual(artemisLookupTableAddressesAt(extending, 500n), twelve.slice(0, 8));
    assert.deepEqual(artemisLookupTableAddressesAt(extending, 499n), twelve.slice(0, 8));
    assert.deepEqual(artemisLookupTableAddressesAt(extending, 501n), twelve);
    assert.deepEqual(artemisLookupTableAddressesAt(deactivating, 501n), []);
    assert.deepEqual(artemisLookupTableAddressesAt(decodeArtemisLookupTable(accountBytes({ lastExtendedSlot: 7n, lastExtendedSlotStartIndex: 1, addresses: held[tableA] })), 7n), [key(10)]);
    const whole = artemisLookupTableAddressesAt(settled, 900n);
    assert.ok(Object.isFrozen(whole) && whole !== settled.addresses);
    for (const value of [null, {}, { addresses: [] }, "table"]) assert.throws(() => artemisLookupTableAddressesAt(value, 1n), TypeError);
    for (const slot of [1, "1", -1n, undefined]) assert.throws(() => artemisLookupTableAddressesAt(settled, slot), TypeError);
});

test("what is not a lookup table is refused by name", async () => {
    const good = parsedAccount({ addresses: held[tableA] });
    const refused = async (account, name, details) => {
        const { rpc } = fixture({ [tableA]: good, [tableB]: account });
        await assert.rejects(fetchArtemisLookupTables(rpc, [tableA, tableB]), error => {
            assert.ok(error instanceof ArtemisLookupTableError, String(error));
            assert.equal(error.reason, name, error.message);
            assert.equal(error.address, tableB);
            assert.ok(error.message.includes(tableB));
            if (details) for (const [field, value] of Object.entries(details)) assert.equal(error[field], value);
            return true;
        });
    };
    const info = changes => ({ ...good, data: { parsed: { type: "lookupTable", info: { ...good.data.parsed.info, ...changes } } } });
    await refused(null, "not-found", { slot: 500n });
    await refused(undefined, "not-found");
    await refused({ ...good, owner: "11111111111111111111111111111111" }, "not-a-lookup-table");
    await refused({ ...good, data: { parsed: { type: "uninitialized" }, program: "address-lookup-table" } }, "not-a-lookup-table");
    await refused(rawAccount({ kind: 0 }), "not-a-lookup-table");
    await refused("account", "malformed");
    await refused({ ...good, data: ["AQ==", "base58"] }, "malformed");
    await refused({ ...good, data: [rawAccount({ addresses: held[tableB] }).data[0], "base58"] }, "malformed");
    await refused(info({ addresses: undefined }), "malformed");
    await refused({ ...good, data: [7, "base64"] }, "malformed");
    await refused({ ...good, data: ["AQ==", "base64"] }, "malformed");
    await refused({ ...good, data: ["not base64!", "base64"] }, "malformed");
    await refused({ ...good, data: "AQ==" }, "malformed");
    await refused({ ...good, data: { program: "address-lookup-table" } }, "malformed");
    assert.equal((await fetchArtemisLookupTables(fixture({ [tableA]: info({}) }).rpc, [tableA])).tables[0].addresses.length, 3);
    await refused({ ...good, data: { parsed: { type: "lookupTable" } } }, "malformed");
    await refused(info({ addresses: "none" }), "malformed");
    await refused(info({ addresses: Array.from({ length: 257 }, (_, i) => key(i)) }), "malformed");
    for (const slot of ["", "-1", "-0", "+5", " 5", "5 ", "1.5", "1.0", "01", "0x10", "0b1", "9e2", "1e3", "Infinity", "NaN", "18446744073709551616", "09007199254740993", "9007199254740993.0", "900719925474099x", "1" + "0".repeat(20), null, undefined, -1, 1.5, 2 ** 53, NaN, -1n, NEVER + 1n, {}, true]) {
        await refused(info({ deactivationSlot: slot }), "malformed");
        await refused(info({ lastExtendedSlot: slot }), "malformed");
    }
    for (const start of [-1, 256, 1.5, "1", null, undefined, 256n, -1n]) await refused(info({ lastExtendedSlotStartIndex: start }), "malformed");
    await refused(info({ authority: 5 }), "malformed");
    await refused(info({ authority: "short" }), "malformed");
    // Slots as a number or a bigint, a start index as a bigint, and a null authority are what some transports hand over.
    const { rpc } = fixture({ [tableA]: info({ deactivationSlot: NEVER, lastExtendedSlot: 12, lastExtendedSlotStartIndex: 2n, authority: null }) });
    const [loose] = (await fetchArtemisLookupTables(rpc, [tableA])).tables;
    assert.deepEqual([loose.active, loose.lastExtendedSlot, loose.lastExtendedSlotStartIndex, "authority" in loose], [true, 12n, 2, false]);
    // Slots past what a number holds exactly are compared as exactly as the small ones.
    const far = async (lastExtendedSlot, slot) => (await fetchArtemisLookupTables(fixture({ [tableA]: info({ lastExtendedSlot, lastExtendedSlotStartIndex: 1 }) }, slot).rpc, [tableA])).tables[0];
    for (const [extended, slot, loadable] of [["9007199254740993", 9007199254740993n, 1], ["9007199254740993", 9007199254740994n, 3], ["9007199254740992", 9007199254740993n, 3], ["9007199254740991", 9007199254740991n, 1],
        ["9007199254740991", 9007199254740992n, 3], [9007199254740993n, 9007199254740992n, 1], ["18446744073709551615", 18446744073709551615n, 1], ["1000000000000000", 999999999999999n, 1], ["5", 6, 3], [6, 6, 1]]) {
        const entry = await far(extended, slot);
        assert.deepEqual([entry.lastExtendedSlot, entry.slot, entry.usableAddresses.length], [BigInt(extended), BigInt(slot), loadable], String(extended) + " at " + slot);
    }
    const zero = (await fetchArtemisLookupTables(fixture({ [tableA]: info({ deactivationSlot: "0", lastExtendedSlot: "18446744073709551615" }) }).rpc, [tableA])).tables[0];
    assert.deepEqual([zero.active, zero.deactivationSlot, zero.lastExtendedSlot], [false, 0n, NEVER]);

    // An answer of another shape, and arguments that are not what they should be.
    for (const response of [null, {}, { context: { slot: 1n }, value: [] }, { context: { slot: 1n }, value: [good, good, good] }, { context: { slot: 1n }, value: "none" }]) {
        await assert.rejects(fetchArtemisLookupTables({ getMultipleAccounts: () => ({ send: async () => response }) }, [tableA, tableB]), /different number of accounts/);
    }
    for (const context of [undefined, {}, { slot: "soon" }, { slot: -1 }]) {
        await assert.rejects(fetchArtemisLookupTables({ getMultipleAccounts: () => ({ send: async () => ({ context, value: [good] }) }) }, [tableA]), reason("malformed"));
    }
    const { rpc: fine, calls } = fixture({ [tableA]: good });
    for (const client of [null, undefined, {}, { getMultipleAccounts: 1 }, "rpc"]) await assert.rejects(fetchArtemisLookupTables(client, [tableA]), /^TypeError: Expected an RPC object/);
    for (const source of [null, undefined, 5, "table", {}, { messageBytes: [1] }, [5], [null], ["short"], ["1".repeat(45)]]) await assert.rejects(fetchArtemisLookupTables(fine, source), TypeError);
    for (const config of [null, 5, "confirmed"]) await assert.rejects(fetchArtemisLookupTables(fine, [tableA], config), TypeError);
    assert.equal(calls.length, 0);
});

test("more than 100 tables are asked for in parts, none older than the first", async () => {
    const addresses = Array.from({ length: 250 }, (_, i) => key(1000 + i));
    const accounts = Object.fromEntries(addresses.map((address, i) => [address, parsedAccount({ addresses: [key(5000 + i)] })]));
    const { rpc, calls } = fixture(accounts, 800n);
    const fetched = await fetchArtemisLookupTables(rpc, addresses, { commitment: "finalized" });
    assert.deepEqual(calls.map(call => call.addresses.length), [100, 100, 50]);
    assert.deepEqual(calls.map(call => call.config), [
        { commitment: "finalized", encoding: "jsonParsed" },
        { commitment: "finalized", encoding: "jsonParsed", minContextSlot: 800n },
        { commitment: "finalized", encoding: "jsonParsed", minContextSlot: 800n }
    ]);
    assert.deepEqual(fetched.tables.map(entry => entry.address), addresses);
    assert.deepEqual(fetched.tables.map(entry => entry.addresses[0]), addresses.map((_, i) => key(5000 + i)));
    assert.equal(fetched.slot, 800n);
    assert.deepEqual([fetched.tables[0].slot, fetched.tables[100].slot, fetched.tables[249].slot], [800n, 801n, 802n]);
    assert.equal(Object.keys(fetched.addressesByLookupTableAddress).length, 250);

    // A floor the caller set is kept when it is the higher one, and each table is judged at the slot of its own answer.
    const judged = { ...accounts, [addresses[0]]: parsedAccount({ lastExtendedSlot: 800n, lastExtendedSlotStartIndex: 0, addresses: [key(1)] }), [addresses[100]]: parsedAccount({ lastExtendedSlot: 800n, lastExtendedSlotStartIndex: 0, addresses: [key(1)] }) };
    const higher = fixture(judged, 800n);
    const again = await fetchArtemisLookupTables(higher.rpc, addresses, { minContextSlot: 900n });
    assert.deepEqual(higher.calls.map(call => call.config.minContextSlot), [900n, 900n, 900n]);
    assert.deepEqual([again.tables[0].usableAddresses, again.tables[100].usableAddresses], [[], [key(1)]]);
    const lower = fixture(accounts, 800n);
    await fetchArtemisLookupTables(lower.rpc, addresses, { minContextSlot: 700n });
    assert.deepEqual(lower.calls.map(call => call.config.minContextSlot), [700n, 800n, 800n]);
    // A node that states its slot as a number is given the floor as a bigint, and every slot handed back is one.
    const plain = fixture(accounts, 800);
    const counted = await fetchArtemisLookupTables(plain.rpc, addresses);
    assert.deepEqual(plain.calls.map(call => call.config.minContextSlot), [undefined, 800n, 800n]);
    assert.deepEqual([counted.slot, counted.tables[0].slot, counted.tables[249].slot], [800n, 800n, 802n]);
    // Exactly 100 is one request; one more is two. A missing table in a later part is named.
    const exact = fixture(accounts);
    await fetchArtemisLookupTables(exact.rpc, addresses.slice(0, 100));
    await fetchArtemisLookupTables(exact.rpc, addresses.slice(0, 101));
    assert.deepEqual(exact.calls.map(call => call.addresses.length), [100, 100, 1]);
    const { [addresses[180]]: gone, ...rest } = accounts;
    await assert.rejects(fetchArtemisLookupTables(fixture(rest).rpc, addresses), error => error.reason === "not-found" && error.address === addresses[180] && error.slot === 501n);
    await assert.rejects(fetchArtemisLookupTables(fixture(rest, 500).rpc, addresses), error => error.reason === "not-found" && error.slot === 501n);
});

test("the tables a message references are found in its bytes, and its indexes are checked against them", async () => {
    const accounts = { [tableA]: parsedAccount({ addresses: held[tableA] }), [tableB]: parsedAccount({ addresses: held[tableB] }) };
    const transaction = compileArtemisKitTransaction(swap());
    const expected = await fetchArtemisLookupTables(fixture(accounts).rpc, [tableA, tableB]);
    const compiled = { version: 0, staticAccounts: [payer, programAddress], addressTableLookups: [
        { lookupTableAddress: tableA, writableIndexes: [0], readonlyIndexes: [2] }, { lookupTableAddress: tableB, writableIndexes: [1], readonlyIndexes: [0] }] };
    for (const source of [transaction.messageBytes, transaction, { messageBytes: transaction.messageBytes }, compiled,
        { ...compiled, addressTableLookups: compiled.addressTableLookups.map(lookup => ({ ...lookup, writableIndexes: Uint8Array.from(lookup.writableIndexes), readonlyIndexes: lookup.readonlyIndexes.map(BigInt) })) }]) {
        const { rpc, calls } = fixture(accounts);
        const fetched = await fetchArtemisLookupTables(rpc, source);
        assert.equal(calls.length, 1);
        assert.deepEqual(new Set(calls[0].addresses), new Set([tableA, tableB]));
        assert.deepEqual(fetched.addressesByLookupTableAddress[tableA], expected.addressesByLookupTableAddress[tableA]);
        assert.deepEqual(fetched.addressesByLookupTableAddress[tableB], expected.addressesByLookupTableAddress[tableB]);
    }
    // Messages that reference no table ask for nothing.
    const { rpc, calls } = fixture(accounts);
    for (const version of ["legacy", 1]) {
        const plain = compileArtemisKitTransaction(swap(version));
        assert.deepEqual((await fetchArtemisLookupTables(rpc, plain)).tables, []);
        assert.deepEqual(await decompileArtemisKitTransactionMessageFetchingLookupTables(plain.messageBytes, rpc), decompileArtemisKitTransactionMessage(plain.messageBytes));
    }
    for (const empty of [{ version: 0, staticAccounts: [payer] }, { version: "legacy", staticAccounts: [payer] }, { addressTableLookups: [] }, { addressTableLookups: null }, { addressTableLookups: undefined }]) {
        assert.deepEqual((await fetchArtemisLookupTables(rpc, empty)).tables, []);
    }
    assert.equal(calls.length, 0);

    // A table that has fewer addresses than the message asks of it.
    const short = { ...accounts, [tableA]: parsedAccount({ addresses: held[tableA].slice(0, 2) }) };
    for (const source of [transaction.messageBytes, compiled]) {
        await assert.rejects(fetchArtemisLookupTables(fixture(short).rpc, source), error => {
            assert.ok(reason("index-out-of-range")(error), String(error));
            assert.deepEqual([error.address, error.index, error.length, error.slot], [tableA, 2, 2, 500n]);
            return true;
        });
    }
    await assert.rejects(decompileArtemisKitTransactionMessageFetchingLookupTables(transaction.messageBytes, fixture(short).rpc), reason("index-out-of-range"));
    for (const index of [-1, 3, 1.5, "0", 256n]) {
        for (const asked of [{ lookupTableAddress: tableA, writableIndexes: [0], readonlyIndexes: [index] }, { lookupTableAddress: tableA, writableIndexes: [index], readonlyIndexes: [0] }]) {
            await assert.rejects(fetchArtemisLookupTables(fixture(accounts).rpc, { addressTableLookups: [asked] }), reason("index-out-of-range"));
        }
    }
    // In bytes, a writable index the table does not hold; tableB holds two addresses and index 1 is asked of it.
    const shortB = { ...accounts, [tableB]: parsedAccount({ addresses: held[tableB].slice(0, 1) }) };
    await assert.rejects(fetchArtemisLookupTables(fixture(shortB).rpc, transaction.messageBytes), error => reason("index-out-of-range")(error) && error.address === tableB && error.index === 1 && error.length === 1);
    await assert.rejects(fetchArtemisLookupTables(fixture(short, 500).rpc, compiled), error => reason("index-out-of-range")(error) && error.slot === 500n);
    // Lengths of 128 and more take two bytes in a message, and the lookups after them are still found.
    const long = swap();
    const wide = compileArtemisKitTransaction({ ...long, instructions: [{ ...long.instructions[0], data: new Uint8Array(300).fill(9) }, long.instructions[1]] });
    const afterLong = fixture(accounts);
    assert.deepEqual((await fetchArtemisLookupTables(afterLong.rpc, wide.messageBytes)).addressesByLookupTableAddress, expected.addressesByLookupTableAddress);
    // A table named twice is asked for as it was named, kept once, and both lookups are checked.
    const twice = { addressTableLookups: [{ lookupTableAddress: tableA, writableIndexes: [0] }, { lookupTableAddress: tableA, readonlyIndexes: [3] }] };
    const double = fixture(accounts);
    await assert.rejects(fetchArtemisLookupTables(double.rpc, twice), reason("index-out-of-range"));
    assert.deepEqual(double.calls[0].addresses, [tableA, tableA]);
    assert.equal((await fetchArtemisLookupTables(fixture(accounts).rpc, { addressTableLookups: [{ lookupTableAddress: tableA }] })).tables.length, 1);
    assert.equal((await fetchArtemisLookupTables(fixture({ [tableA]: parsedAccount({}) }).rpc, [tableA, tableA])).tables.length, 1);
    for (const lookups of ["none", 5, {}]) await assert.rejects(fetchArtemisLookupTables(rpc, { addressTableLookups: lookups }), reason("malformed"));
    await assert.rejects(fetchArtemisLookupTables(rpc, { addressTableLookups: [null] }), reason("malformed"));
    await assert.rejects(fetchArtemisLookupTables(rpc, { addressTableLookups: [{ lookupTableAddress: 5 }] }), TypeError);

    // Message bytes cut anywhere, or with a byte added, are refused before a request.
    const bytes = transaction.messageBytes, quiet = fixture(accounts);
    for (let length = 0; length < bytes.length; length++) await assert.rejects(fetchArtemisLookupTables(quiet.rpc, bytes.subarray(0, length)), reason("malformed"));
    await assert.rejects(fetchArtemisLookupTables(quiet.rpc, Uint8Array.from([...bytes, 0])), reason("malformed"));
    const longLength = Uint8Array.from(bytes);
    longLength.set([0x80, 0x80, 0x80, 0x80], 4);
    await assert.rejects(fetchArtemisLookupTables(quiet.rpc, longLength), reason("malformed"));
    assert.equal(quiet.calls.length, 0);
});

test("a message is decompiled with its tables fetched, as when they are given", async () => {
    const accounts = { [tableA]: parsedAccount({ addresses: held[tableA] }), [tableB]: parsedAccount({ addresses: held[tableB] }) };
    const { messageBytes } = compileArtemisKitTransaction(swap());
    const { rpc, calls } = fixture(accounts);
    const abortSignal = new AbortController().signal;
    const message = await decompileArtemisKitTransactionMessageFetchingLookupTables(messageBytes, rpc, { commitment: "processed", minContextSlot: 3n, lastValidBlockHeight: 77n, abortSignal });
    assert.deepEqual(message, decompileArtemisKitTransactionMessage(messageBytes, { addressesByLookupTableAddress: held, lastValidBlockHeight: 77n }));
    assert.deepEqual(calls[0].config, { commitment: "processed", minContextSlot: 3n, encoding: "jsonParsed" });
    assert.equal(calls[0].options.abortSignal, abortSignal);
    assert.equal(message.lifetimeConstraint.lastValidBlockHeight, 77n);
    assert.deepEqual(message.instructions[0].accounts[0], { address: key(10), addressIndex: 0, lookupTableAddress: tableA, role: 1 });
    // Reading is not building: a table extended in the slot of the answer still resolves every index.
    const fresh = fixture({ [tableA]: parsedAccount({ lastExtendedSlot: 500n, addresses: held[tableA] }), [tableB]: parsedAccount({ deactivationSlot: 400n, addresses: held[tableB] }) });
    assert.deepEqual(await decompileArtemisKitTransactionMessageFetchingLookupTables(messageBytes, fresh.rpc, { lastValidBlockHeight: 77n }), message);
    // Without a height the default of decompiling stands.
    assert.deepEqual(await decompileArtemisKitTransactionMessageFetchingLookupTables(messageBytes, rpc), decompileArtemisKitTransactionMessage(messageBytes, { addressesByLookupTableAddress: held }));
    // The message compiles back to the bytes it came from.
    assert.deepEqual(compileArtemisKitTransaction(message).messageBytes, messageBytes);
    const { [tableB]: gone, ...missing } = accounts;
    await assert.rejects(decompileArtemisKitTransactionMessageFetchingLookupTables(messageBytes, fixture(missing).rpc), error => reason("not-found")(error) && error.address === tableB);
    const asked = calls.length;
    for (const value of [null, "AQ==", [128], [tableA], { messageBytes }, messageBytes.buffer]) await assert.rejects(decompileArtemisKitTransactionMessageFetchingLookupTables(value, rpc), /^TypeError: Expected transaction message bytes/);
    assert.equal(calls.length, asked);
    for (const config of [null, 5]) await assert.rejects(decompileArtemisKitTransactionMessageFetchingLookupTables(messageBytes, rpc, config), TypeError);
    await assert.rejects(decompileArtemisKitTransactionMessageFetchingLookupTables(messageBytes, null), TypeError);
});

test("the typed RPC API carries the request and the answer", async () => {
    const seen = [];
    const rpc = createArtemisRpc({ async request(body) {
        const { id, method, params } = JSON.parse(body);
        seen.push({ method, params });
        const value = params[0].map(address => address === tableA
            ? { data: { parsed: { info: { addresses: held[tableA], authority: key(5), deactivationSlot: "18446744073709551615", lastExtendedSlot: "533391335", lastExtendedSlotStartIndex: 1 }, type: "lookupTable" }, program: "address-lookup-table", space: 152 },
                executable: false, lamports: 1948800, owner: PROGRAM, rentEpoch: 18446744073709551615, space: 152 }
            : address === tableB ? { data: [base64.decode(accountBytes({ lastExtendedSlot: 533391335n, addresses: held[tableB] })), "base64"], executable: false, lamports: 1, owner: PROGRAM, space: 120 } : null);
        return JSON.stringify({ jsonrpc: "2.0", id, result: { context: { apiVersion: "3.1.8", slot: 533391335 }, value } });
    } });
    const fetched = await fetchArtemisLookupTables(rpc, [tableA, tableB], { commitment: "confirmed", minContextSlot: 533391000n });
    assert.deepEqual(seen, [{ method: "getMultipleAccounts", params: [[tableA, tableB], { commitment: "confirmed", minContextSlot: 533391000, encoding: "jsonParsed" }] }]);
    assert.equal(fetched.slot, 533391335n);
    assert.deepEqual(fetched.tables[0], { address: tableA, slot: 533391335n, active: true, deactivationSlot: NEVER, lastExtendedSlot: 533391335n, lastExtendedSlotStartIndex: 1,
        addresses: held[tableA], usableAddresses: [key(10)], authority: key(5) });
    assert.deepEqual(fetched.tables[1].usableAddresses, []);
    assert.deepEqual(fetched.addressesByLookupTableAddress, held);
    await assert.rejects(fetchArtemisLookupTables(rpc, [tableA, key(7)]), error => reason("not-found")(error) && error.slot === 533391335n);
});

test("a cancelled fetch stops waiting, with the caller's reason", async () => {
    const accounts = { [tableA]: parsedAccount({ addresses: held[tableA] }) };
    for (const Controller of [AbortController, LegacyAbortController]) {
        const before = new Controller();
        before.abort();
        const { rpc, calls } = fixture(accounts);
        await assert.rejects(fetchArtemisLookupTables(rpc, [tableA], { abortSignal: before.signal }), isAbortError);
        await assert.rejects(fetchArtemisLookupTables(rpc, [], { abortSignal: before.signal }), isAbortError);
        assert.equal(calls.length, 0);
        // A host that ignores its signal is not waited for.
        const controller = new Controller();
        let sent = 0, finish;
        const deaf = { getMultipleAccounts: () => ({ send: () => new Promise(resolve => { sent++; finish = resolve; }) }) };
        const pending = fetchArtemisLookupTables(deaf, [tableA], { abortSignal: controller.signal });
        await Promise.resolve();
        controller.abort();
        await assert.rejects(pending, isAbortError);
        assert.equal(sent, 1);
        finish({ context: { slot: 1n }, value: [accounts[tableA]] });
        const { messageBytes } = compileArtemisKitTransaction(swap());
        const during = new Controller();
        const decompiling = decompileArtemisKitTransactionMessageFetchingLookupTables(messageBytes, deaf, { abortSignal: during.signal });
        await Promise.resolve();
        during.abort();
        await assert.rejects(decompiling, isAbortError);
    }
    // A signal that carries a reason, as a current platform's does; React Native's carries none.
    const why = new Error("left the screen"), named = { aborted: true, reason: why, addEventListener() {}, removeEventListener() {} };
    await assert.rejects(fetchArtemisLookupTables(fixture(accounts).rpc, [tableA], { abortSignal: named }), error => error === why);
    let stop;
    const later = { aborted: false, reason: undefined, addEventListener(_, listener) { stop = listener; }, removeEventListener() {} };
    const waiting = fetchArtemisLookupTables({ getMultipleAccounts: () => ({ send: () => new Promise(() => {}) }) }, [tableA], { abortSignal: later });
    await Promise.resolve();
    later.reason = why;
    stop();
    await assert.rejects(waiting, error => error === why);
    // A failure of the host is the caller's to see, with or without a signal.
    const failure = new Error("offline");
    const offline = { getMultipleAccounts: () => ({ send() { throw failure; } }) };
    await assert.rejects(fetchArtemisLookupTables(offline, [tableA]), error => error === failure);
    await assert.rejects(fetchArtemisLookupTables(offline, [tableA], { abortSignal: new AbortController().signal }), error => error === failure);
    const late = { getMultipleAccounts: () => ({ send: async () => { throw failure; } }) };
    await assert.rejects(fetchArtemisLookupTables(late, [tableA], { abortSignal: new AbortController().signal }), error => error === failure);
});

test("generated tables read the same from bytes and from a parsed answer", async () => {
    let state = 90210;
    const next = n => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 12) % n;
    const client = artemisAddressLookupTableProgram().accounts.addressLookupTable;
    let trimmed = 0, inactive = 0;
    for (let round = 0; round < 300; round++) {
        const count = next(4) === 0 ? next(257) : next(12);
        const fields = {
            deactivationSlot: next(4) === 0 ? BigInt(next(1000)) : NEVER,
            lastExtendedSlot: BigInt(495 + next(10)),
            lastExtendedSlotStartIndex: count === 0 ? 0 : next(count + 1),
            addresses: Array.from({ length: count }, () => encodeArtemisAddress(Uint8Array.from({ length: 32 }, () => next(256))))
        };
        if (next(2)) fields.authority = key(next(1 << 20));
        const bytes = accountBytes(fields);
        const decoded = decodeArtemisLookupTable(bytes);
        assert.deepEqual(decoded, fields);
        const other = client.decode(bytes);
        assert.deepEqual([other.addresses, other.deactivationSlot, other.lastExtendedSlot, other.lastExtendedSlotStartIndex], [fields.addresses, fields.deactivationSlot, fields.lastExtendedSlot, fields.lastExtendedSlotStartIndex]);
        const address = key(round);
        const [fromParsed] = (await fetchArtemisLookupTables(fixture({ [address]: parsedAccount(fields) }).rpc, [address])).tables;
        const [fromBytes] = (await fetchArtemisLookupTables(fixture({ [address]: rawAccount(fields) }).rpc, [address])).tables;
        assert.deepEqual(fromParsed, fromBytes);
        // The runtime's rule, stated independently: everything once the slot has passed the extension, else what was there before it.
        const expected = fields.deactivationSlot !== NEVER ? [] : 500n > fields.lastExtendedSlot ? fields.addresses : fields.addresses.slice(0, fields.lastExtendedSlotStartIndex);
        assert.deepEqual(fromParsed.usableAddresses, expected);
        assert.deepEqual(artemisLookupTableAddressesAt(decoded, 500n), expected);
        if (fields.deactivationSlot !== NEVER) inactive++;
        else if (expected.length < count) trimmed++;
    }
    assert.ok(trimmed > 40 && inactive > 40, trimmed + " " + inactive);
});

// The fetch is a plain function that answers a promise. Whatever the request object is made of,
// the caller gets a promise of this realm, and nothing is thrown at the call itself.
test("a fetch answers a promise whatever the request gives back", async () => {
    const accounts = { [tableA]: parsedAccount({ addresses: held[tableA] }) };
    const answer = { context: { slot: 500n }, value: [accounts[tableA]] };
    const seen = [];
    const from = send => ({ getMultipleAccounts(addresses, config) { seen.push(config); return { send }; } });
    const thenable = { then(resolve) { resolve(answer); } };
    for (const send of [() => answer, () => thenable, async () => answer, () => Promise.resolve(thenable)]) {
        const pending = fetchArtemisLookupTables(from(send), [tableA]);
        assert.ok(pending instanceof Promise);
        const fetched = await pending;
        assert.equal(fetched.slot, 500n);
        assert.deepEqual(fetched.addressesByLookupTableAddress, { [tableA]: held[tableA] });
    }
    // Without a configuration every request carries the same frozen options, and with one a copy of it.
    assert.deepEqual(seen[0], { encoding: "jsonParsed" });
    assert.ok(seen.every(config => config === seen[0]) && Object.isFrozen(seen[0]));
    const config = Object.freeze({ commitment: "finalized" });
    await fetchArtemisLookupTables(from(() => answer), [tableA], config);
    assert.deepEqual(seen.at(-1), { commitment: "finalized", encoding: "jsonParsed" });
    assert.notEqual(seen.at(-1), config);
    await fetchArtemisLookupTables(from(() => answer), [tableA], {});
    assert.deepEqual(seen.at(-1), { encoding: "jsonParsed" });
    // A request that throws, at either step, and an answer that is refused all come back as rejections.
    const why = new Error("offline");
    const failing = [
        { getMultipleAccounts() { throw why; } },
        from(() => { throw why; }),
        from(() => Promise.reject(why)),
        from(() => ({ then(resolve, reject) { reject(why); } }))
    ];
    for (const rpc of failing) {
        const pending = fetchArtemisLookupTables(rpc, [tableA]);
        assert.ok(pending instanceof Promise);
        await assert.rejects(pending, error => error === why);
    }
    for (const value of [undefined, null, 5, { context: { slot: 500n } }, { context: { slot: 500n }, value: [] }]) {
        const pending = fetchArtemisLookupTables(from(() => value), [tableA]);
        assert.ok(pending instanceof Promise);
        await assert.rejects(pending, /different number of accounts/);
    }
    // Nothing asked for is nothing requested.
    const none = fetchArtemisLookupTables(from(() => { throw why; }), []);
    assert.ok(none instanceof Promise);
    const empty = await none;
    assert.deepEqual([empty.slot, empty.addressesByLookupTableAddress, empty.usableAddressesByLookupTableAddress, empty.tables], [undefined, {}, {}, []]);
});

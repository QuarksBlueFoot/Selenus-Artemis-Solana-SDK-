"use strict";

const { encodeArtemisAddress } = require("./address-core.js");
const { decompileArtemisKitTransactionMessage } = require("./kit-transaction-core.js");
const { createArtemisTextCodec } = require("./text-core.js");

// Address lookup tables as a node holds them: fetched for a list of addresses
// or for the message that references them, with the contents Kit returns and,
// beside them, the addresses a new transaction can load at the answered slot.

const PROGRAM = "AddressLookupTab1e1111111111111111111111111";
const META = 56, MAX_ADDRESSES = 256, MAX_PER_REQUEST = 100, NEVER = 0xffffffffffffffffn;
const EMPTY = Object.freeze([]);
const NEVER_TEXT = "18446744073709551615";
let base64;

class ArtemisLookupTableError extends Error {
    constructor(reason, message, details) {
        super(message);
        this.name = "ArtemisLookupTableError";
        this.reason = reason;
        if (details) Object.assign(this, details);
    }
}
function fail(reason, message, details) {
    throw new ArtemisLookupTableError(reason, message, details);
}
const isObject = value => value !== null && typeof value === "object";

function abortReason(signal) {
    return signal.reason === undefined ? Object.assign(new Error("The operation was aborted"), { name: "AbortError" }) : signal.reason;
}

// An RPC host may ignore its signal. Stop waiting promptly and leave a handler
// on the outstanding request so a late failure is observed.
function send(request, abortSignal) {
    if (!abortSignal) return request.send({ abortSignal });
    return new Promise((resolve, reject) => {
        const stop = () => reject(abortReason(abortSignal));
        abortSignal.addEventListener("abort", stop, { once: true });
        const release = () => abortSignal.removeEventListener("abort", stop);
        try {
            Promise.resolve(request.send({ abortSignal })).then(
                result => { release(); resolve(result); },
                error => { release(); reject(error); }
            );
        } catch (error) { release(); reject(error); }
    });
}

// The runtime loads an address only in a slot after the one that appended it,
// and nothing new should be built on a table that is being deactivated.
// Slots are compared as they are held, numbers and bigints alike.
function usable(addresses, active, lastExtendedSlot, startIndex, slot) {
    if (!active) return EMPTY;
    if (slot > lastExtendedSlot || startIndex >= addresses.length) return addresses;
    return addresses.slice(0, startIndex);
}

// A slot as a node states it, kept as a number when a number holds it exactly.
// Where there is no compiler a BigInt or a regular expression costs more than
// the rest of reading a table, and only what is asked for is converted.
function slotOf(value, what, address) {
    if (typeof value === "string") {
        const number = +value;
        // Only the canonical decimal of a whole number reads back as itself.
        if (number >= 0 && number <= Number.MAX_SAFE_INTEGER && Number.isInteger(number) && "" + number === value) return number;
        if (/^[1-9][0-9]{15,19}$/.test(value)) {
            const slot = BigInt(value);
            if (slot <= NEVER) return slot;
        }
    } else if (typeof value === "bigint") {
        if (value >= 0n && value <= NEVER) return value;
    } else if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
    fail("malformed", "Lookup table " + address + " has a " + what + " that is not a slot", { address });
}
const big = value => typeof value === "bigint" ? value : BigInt(value);

// What reading a table keeps: enough to say what is loadable, with nothing converted yet.
function held(address, slot, deactivationSlot, lastExtendedSlot, startIndex, authority, addresses) {
    const active = deactivationSlot === NEVER;
    return { address, slot, active, deactivationSlot, lastExtendedSlot, startIndex, authority, addresses, usable: usable(addresses, active, lastExtendedSlot, startIndex, slot) };
}
// The table as the caller sees it, made when the caller asks for it.
function record(entry) {
    const out = {
        address: entry.address, slot: big(entry.slot), active: entry.active,
        deactivationSlot: big(entry.deactivationSlot),
        lastExtendedSlot: big(entry.lastExtendedSlot),
        lastExtendedSlotStartIndex: entry.startIndex,
        addresses: entry.addresses,
        usableAddresses: entry.usable
    };
    if (entry.authority !== undefined) out.authority = entry.authority;
    return Object.freeze(out);
}

/**
 * The bytes of a lookup table account: 56 bytes of state, then the addresses.
 * Every length and tag is checked and nothing may be left over.
 */
function decodeArtemisLookupTable(bytes) {
    const fields = decode(bytes);
    Object.freeze(fields.addresses);
    return Object.freeze(fields);
}
function decode(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected the bytes of a lookup table account");
    if (bytes.length < META) fail("malformed", "A lookup table account has at least " + META + " bytes and " + bytes.length + " were given");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const kind = view.getUint32(0, true);
    if (kind === 0) fail("not-a-lookup-table", "The account is an uninitialized lookup table");
    if (kind !== 1) fail("malformed", "A lookup table account starts with 1 and this one starts with " + kind);
    if (bytes[21] > 1) fail("malformed", "The authority tag is " + bytes[21]);
    const count = (bytes.length - META) / 32;
    if (!Number.isInteger(count) || count > MAX_ADDRESSES) fail("malformed", "A lookup table holds up to " + MAX_ADDRESSES + " addresses of 32 bytes and " + (bytes.length - META) + " bytes follow the state");
    const addresses = new Array(count);
    for (let i = 0; i < count; i++) addresses[i] = encodeArtemisAddress(bytes.subarray(META + 32 * i, META + 32 * i + 32));
    const out = {
        deactivationSlot: view.getBigUint64(4, true),
        lastExtendedSlot: view.getBigUint64(12, true),
        lastExtendedSlotStartIndex: bytes[20],
        addresses
    };
    if (bytes[21] === 1) out.authority = encodeArtemisAddress(bytes.subarray(22, 54));
    return out;
}

/** The addresses of a fetched table that a transaction executing in `slot` can load. */
function artemisLookupTableAddressesAt(lookupTable, slot) {
    if (!isObject(lookupTable) || !Array.isArray(lookupTable.addresses) || typeof lookupTable.deactivationSlot !== "bigint" || typeof lookupTable.lastExtendedSlot !== "bigint") {
        throw new TypeError("Expected a lookup table");
    }
    if (typeof slot !== "bigint" || slot < 0n) throw new TypeError("Expected a slot as a bigint");
    const loadable = usable(lookupTable.addresses, lookupTable.deactivationSlot === NEVER, lookupTable.lastExtendedSlot, lookupTable.lastExtendedSlotStartIndex, slot);
    return Object.freeze(loadable === lookupTable.addresses ? loadable.slice() : loadable);
}

// The lookups of compiled message bytes. Only a version 0 message has any.
function scan(wire) {
    if (wire.length === 0) fail("malformed", "The message is empty");
    if (wire[0] !== 0x80) return EMPTY;
    const end = wire.length;
    let at = 1;
    function take(n) {
        if (n > end - at) fail("malformed", "The message ends inside its lookups or before them");
        const start = at;
        at += n;
        return start;
    }
    function compact() {
        let value = 0, shift = 0;
        for (;;) {
            if (shift > 14) fail("malformed", "A length in the message is malformed");
            const byte = wire[take(1)];
            value |= (byte & 0x7f) << shift;
            if (byte < 0x80) return value;
            shift += 7;
        }
    }
    take(3);
    take(32 * compact());
    take(32);
    for (let i = compact(); i > 0; i--) {
        take(1);
        take(compact());
        take(compact());
    }
    const lookups = [];
    for (let i = compact(); i > 0; i--) {
        const key = take(32);
        const writable = compact(), writableAt = take(writable), readonly = compact(), readonlyAt = take(readonly);
        lookups.push({
            lookupTableAddress: encodeArtemisAddress(wire.subarray(key, key + 32)),
            writableIndexes: wire.subarray(writableAt, writableAt + writable),
            readonlyIndexes: wire.subarray(readonlyAt, readonlyAt + readonly)
        });
    }
    if (at !== end) fail("malformed", "Bytes follow the message's lookups");
    return lookups;
}

// What was asked for: table addresses, or something that references tables.
function wanted(source) {
    let lookups = null, list;
    if (source instanceof Uint8Array) lookups = scan(source);
    else if (Array.isArray(source)) list = source;
    else if (isObject(source) && source.messageBytes instanceof Uint8Array) lookups = scan(source.messageBytes);
    else if (isObject(source) && ("addressTableLookups" in source || "staticAccounts" in source)) {
        lookups = source.addressTableLookups == null ? EMPTY : source.addressTableLookups;
        if (!Array.isArray(lookups)) fail("malformed", "The address table lookups are not a list");
    } else throw new TypeError("Expected lookup table addresses, message bytes, a transaction or a compiled message");
    if (lookups) {
        list = lookups.map(lookup => {
            if (!isObject(lookup)) fail("malformed", "An address table lookup is not an object");
            return lookup.lookupTableAddress;
        });
    }
    for (let i = 0; i < list.length; i++) {
        const address = list[i];
        if (typeof address !== "string" || address.length < 32 || address.length > 44) throw new TypeError("Expected a lookup table address");
    }
    return { addresses: list, lookups };
}

function read(address, account, slot) {
    if (account === null || account === undefined) fail("not-found", "Lookup table " + address + " does not exist at slot " + slot, { address, slot: big(slot) });
    if (!isObject(account)) fail("malformed", "Lookup table " + address + " was not answered as an account", { address });
    if (account.owner !== PROGRAM) fail("not-a-lookup-table", "Account " + address + " belongs to " + account.owner + ", not to the lookup table program", { address });
    const data = account.data;
    if (Array.isArray(data)) {
        // A node that cannot parse the account answers its bytes instead.
        if (data[1] !== "base64" || typeof data[0] !== "string") fail("malformed", "Lookup table " + address + " was answered in an encoding that was not asked for", { address });
        let fields;
        try {
            fields = decode((base64 ??= createArtemisTextCodec("base64")).encode(data[0]));
        } catch (error) {
            if (error instanceof ArtemisLookupTableError) fail(error.reason, "Lookup table " + address + ": " + error.message, { address });
            fail("malformed", "Lookup table " + address + " is not base64: " + (error?.message ?? error), { address });
        }
        return held(address, slot, fields.deactivationSlot, fields.lastExtendedSlot, fields.lastExtendedSlotStartIndex, fields.authority, fields.addresses);
    }
    if (!isObject(data) || !isObject(data.parsed)) fail("malformed", "Lookup table " + address + " was answered without its contents", { address });
    if (data.parsed.type !== "lookupTable") fail("not-a-lookup-table", "Account " + address + " is " + String(data.parsed.type) + ", not a lookup table", { address });
    const info = data.parsed.info;
    if (!isObject(info) || !Array.isArray(info.addresses) || info.addresses.length > MAX_ADDRESSES) {
        fail("malformed", "Lookup table " + address + " was answered without a list of up to " + MAX_ADDRESSES + " addresses", { address });
    }
    const start = typeof info.lastExtendedSlotStartIndex === "bigint" ? Number(info.lastExtendedSlotStartIndex) : info.lastExtendedSlotStartIndex;
    if (!Number.isInteger(start) || start < 0 || start > 255) fail("malformed", "Lookup table " + address + " has a start index that is not a byte", { address });
    const authority = info.authority == null ? undefined : info.authority;
    if (authority !== undefined && (typeof authority !== "string" || authority.length < 32 || authority.length > 44)) {
        fail("malformed", "Lookup table " + address + " has an authority that is not an address", { address });
    }
    // The list is the node's own, like Kit's: copying 256 addresses for every table costs
    // more than the rest of the read, and compiling with them decodes each one.
    return held(address, slot,
        // What a node writes for a table that is not being deactivated.
        info.deactivationSlot === NEVER_TEXT ? NEVER : slotOf(info.deactivationSlot, "deactivation slot", address),
        slotOf(info.lastExtendedSlot, "last extended slot", address), start, authority, info.addresses);
}

// What a fetch returns. The two maps are there at once; each table's state is
// converted and frozen when `tables` is first read. The getter is on the
// prototype, since defining one on every result costs more than the fetch's
// own work, so `tables` is not among the result's own keys. What is not yet
// converted is held under a symbol, in an object the frozen result can fill.
const UNREAD = Symbol("artemis.lookupTables");
class FetchedLookupTables {
    constructor(slot, all, loadable, entries) {
        this.slot = slot;
        this.addressesByLookupTableAddress = all;
        this.usableAddressesByLookupTableAddress = loadable;
        this[UNREAD] = { entries, tables: undefined };
    }
    get tables() {
        const state = this[UNREAD];
        if (state.tables === undefined) {
            state.tables = Object.freeze(state.entries.map(record));
            state.entries = undefined;
        }
        return state.tables;
    }
}

/**
 * The lookup tables at `source`: a list of table addresses, compiled message
 * bytes, a transaction holding them, or a compiled message object. When the
 * source references the tables, every index it asks for must be in its table.
 */
function fetchArtemisLookupTables(rpc, source, config) {
    // One batch, which is nearly every message, is one request and one step after it. Without
    // a compiler an async function costs more than that step, so this is a plain function that
    // answers a promise, and what it refuses it refuses through that promise.
    try {
        if (!isObject(rpc) || typeof rpc.getMultipleAccounts !== "function") throw new TypeError("Expected an RPC object with getMultipleAccounts");
        if (config !== undefined && !isObject(config)) throw new TypeError("Expected a configuration object");
        let abortSignal, rest = null;
        if (config != null) ({ abortSignal, ...rest } = config);
        const asked = wanted(source), addresses = asked.addresses, count = addresses.length;
        if (abortSignal?.aborted) throw abortReason(abortSignal);
        if (count === 0) return Promise.resolve(gathered(EMPTY, undefined, asked.lookups));
        if (count > MAX_PER_REQUEST) return fetchInBatches(rpc, addresses, asked.lookups, abortSignal, rest ?? {});
        const sent = send(rpc.getMultipleAccounts(addresses, rest === null ? PARSED : { ...rest, encoding: "jsonParsed" }), abortSignal);
        return (sent instanceof Promise ? sent : Promise.resolve(sent)).then(response => {
            const answered = new Array(count);
            return gathered(answered, taken(answered, 0, addresses, response), asked.lookups);
        });
    } catch (error) {
        return thrown(error);
    }
}
// The request for one batch when the caller gave no configuration. It is never changed here.
const PARSED = Object.freeze({ encoding: "jsonParsed" });
const thrown = error => Promise.reject(error);

// One answer into its places in `answered`. Returns the slot the node answered at.
function taken(answered, start, chunk, response) {
    if (!isObject(response) || !Array.isArray(response.value) || response.value.length !== chunk.length) throw new Error("The node answered a different number of accounts than were asked for");
    const slot = slotOf(response.context?.slot, "context slot", chunk[0]), value = response.value;
    for (let i = 0; i < chunk.length; i++) answered[start + i] = read(chunk[i], value[i], slot);
    return slot;
}

// A node answers at most 100 accounts at once. The first answer fixes a
// slot that the others must have reached, so no table is older than it.
async function fetchInBatches(rpc, addresses, lookups, abortSignal, rest) {
    const count = addresses.length, answered = new Array(count), head = addresses.slice(0, MAX_PER_REQUEST);
    const first = taken(answered, 0, head, await send(rpc.getMultipleAccounts(head, { ...rest, encoding: "jsonParsed" }), abortSignal));
    let lowest = first;
    const floor = rest.minContextSlot !== undefined && rest.minContextSlot > first ? rest.minContextSlot : big(first);
    const more = [];
    for (let start = MAX_PER_REQUEST; start < count; start += MAX_PER_REQUEST) {
        const chunk = addresses.slice(start, start + MAX_PER_REQUEST);
        more.push(send(rpc.getMultipleAccounts(chunk, { ...rest, encoding: "jsonParsed", minContextSlot: floor }), abortSignal).then(response => {
            const slot = taken(answered, start, chunk, response);
            if (slot < lowest) lowest = slot;
        }));
    }
    await Promise.all(more);
    return gathered(answered, lowest, lookups);
}

function gathered(answered, lowest, lookups) {
    const count = answered.length;
    // One walk builds Kit's map, and the usable one only from the first table that is
    // not wholly loadable: until then the two are the same map. A table asked for
    // twice was answered twice and is kept once.
    const all = {}, entries = [];
    let loadable = null;
    for (let i = 0; i < count; i++) {
        const entry = answered[i], address = entry.address;
        if (all[address] !== undefined) continue;
        all[address] = entry.addresses;
        if (loadable === null && entry.usable !== entry.addresses) {
            loadable = {};
            for (let j = 0; j < entries.length; j++) loadable[entries[j].address] = entries[j].addresses;
        }
        if (loadable !== null && entry.active) loadable[address] = entry.usable;
        entries.push(entry);
    }
    if (lookups) {
        const byAddress = new Map();
        for (const entry of entries) byAddress.set(entry.address, entry);
        for (const lookup of lookups) {
            const entry = byAddress.get(lookup.lookupTableAddress), length = entry.addresses.length;
            for (const list of [lookup.writableIndexes, lookup.readonlyIndexes]) {
                if (list == null) continue;
                for (const value of list) {
                    const index = typeof value === "bigint" ? Number(value) : value;
                    if (!Number.isInteger(index) || index < 0 || index >= length) {
                        fail("index-out-of-range", "Lookup table " + entry.address + " has " + length + " addresses at slot " + entry.slot + " and index " + String(value) + " was asked for",
                            { address: entry.address, index: value, length, slot: big(entry.slot) });
                    }
                }
            }
        }
    }
    Object.freeze(all);
    return Object.freeze(new FetchedLookupTables(lowest === undefined ? undefined : big(lowest), all, loadable === null ? all : Object.freeze(loadable), entries));
}

/**
 * Kit's decompileTransactionMessageFetchingLookupTables, from compiled message
 * bytes. A message without lookups is decompiled without a request.
 */
async function decompileArtemisKitTransactionMessageFetchingLookupTables(messageBytes, rpc, config) {
    if (!(messageBytes instanceof Uint8Array)) throw new TypeError("Expected transaction message bytes");
    if (config !== undefined && !isObject(config)) throw new TypeError("Expected a configuration object");
    const { lastValidBlockHeight, ...fetchConfig } = config ?? {};
    const fetched = await fetchArtemisLookupTables(rpc, messageBytes, fetchConfig);
    const settings = { addressesByLookupTableAddress: fetched.addressesByLookupTableAddress };
    if (lastValidBlockHeight !== undefined) settings.lastValidBlockHeight = lastValidBlockHeight;
    return decompileArtemisKitTransactionMessage(messageBytes, settings);
}

module.exports = { fetchArtemisLookupTables, decodeArtemisLookupTable, artemisLookupTableAddressesAt, decompileArtemisKitTransactionMessageFetchingLookupTables, ArtemisLookupTableError };

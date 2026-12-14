"use strict";

const { decodeArtemisAddress, encodeArtemisAddress } = require("./address-core.js");
const { selectArtemisLookupCoverage } = require("./legacy-core.js");

// Structural mapping between Kit's transaction objects and wire bytes. No
// upstream package is imported: a Kit message is read as plain data and the
// result has the exact shape Kit's own compiler and codec return.
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const RECENT_BLOCKHASHES = "SysvarRecentB1ockHashes11111111111111111111";
const PAYER = 0, STATIC = 1, LOOKUP = 2;
const MAX_U64 = 0xffffffffffffffffn;

function fail(message) { throw new RangeError(message); }
function compactSize(n) { return n < 128 ? 1 : n < 16384 ? 2 : 3; }
function writeCompact(out, at, n) {
    while (n >= 128) { out[at++] = (n & 127) | 128; n >>>= 7; }
    out[at++] = n;
    return at;
}

/**
 * Kit orders accounts with an English collator: digits before letters,
 * letters without regard to case, and lowercase first only when nothing else
 * differs. Base58 text is ASCII, so the same order needs no Intl and no
 * collator object per sort.
 */
function compareAddresses(a, b) {
    const n = a.length < b.length ? a.length : b.length;
    let caseOrder = 0;
    for (let i = 0; i < n; i++) {
        const x = a.charCodeAt(i), y = b.charCodeAt(i);
        if (x === y) continue;
        const p = x < 65 ? x : x | 32, q = y < 65 ? y : y | 32;
        if (p !== q) return p - q;
        if (caseOrder === 0) caseOrder = x > y ? -1 : 1;
    }
    return a.length !== b.length ? a.length - b.length : caseOrder;
}
function byAddress(left, right) { return compareAddresses(left.address, right.address); }
function byTable(left, right) {
    return left.table !== right.table ? compareAddresses(left.table, right.table)
        : compareAddresses(left.address, right.address);
}

function unsigned(value, max, name) {
    if (typeof value === "bigint" ? value < 0n || value > max
        : !Number.isSafeInteger(value) || value < 0 || BigInt(value) > max) fail("Invalid " + name);
    return value;
}
function resourceConfig(message) {
    const config = message.config == null ? {} : message.config;
    const fee = config.priorityFeeLamports, units = config.computeUnitLimit;
    const loaded = config.loadedAccountsDataSizeLimit, heap = config.heapSize;
    if (fee !== undefined) unsigned(fee, MAX_U64, "priority fee");
    if (units !== undefined) unsigned(units, 0xffffffffn, "compute unit limit");
    if (loaded !== undefined) unsigned(loaded, 0xffffffffn, "loaded accounts data size limit");
    if (heap !== undefined) unsigned(heap, 0xffffffffn, "heap size");
    return {
        fee, units, loaded, heap,
        mask: (fee !== undefined ? 3 : 0) | (units !== undefined ? 4 : 0) | (loaded !== undefined ? 8 : 0) |
            (heap !== undefined ? 16 : 0),
        size: (fee !== undefined ? 8 : 0) + (units !== undefined ? 4 : 0) + (loaded !== undefined ? 4 : 0) +
            (heap !== undefined ? 4 : 0)
    };
}

// One pass over the message. Accounts are keyed by their address text, so a
// repeated account costs a map probe and no Base58 work. The merge rules are
// Kit's: roles accumulate, the fee payer stays a writable signer, an invoked
// program is static and never writable, and a lookup account that must sign
// becomes static again. With capture, each instruction is recorded as it is
// read, so the caller's objects are never consulted a second time.
function scan(message, capture) {
    if (message === null || typeof message !== "object") fail("Expected a transaction message");
    const version = message.version;
    if (version !== "legacy" && version !== 0 && version !== 1) fail("Unsupported transaction version");
    const payer = message.feePayer == null ? undefined : message.feePayer.address;
    if (typeof payer !== "string") fail("Expected a fee payer address");
    const instructions = message.instructions;
    if (!Array.isArray(instructions)) fail("Expected an instruction array");
    if (instructions.length > 64) fail("Too many instructions");
    const accounts = new Map();
    accounts.set(payer, { address: payer, kind: PAYER, role: 3, invoked: false, table: "", tableIndex: 0, index: 0 });
    const records = capture ? [] : null;
    let payload = 0;
    for (let i = 0; i < instructions.length; i++) {
        const instruction = instructions[i];
        if (instruction === null || typeof instruction !== "object") fail("Expected an instruction");
        const program = instruction.programAddress;
        if (typeof program !== "string") fail("Expected a program address");
        let entry = accounts.get(program);
        if (entry === undefined) {
            entry = { address: program, kind: STATIC, role: 0, invoked: true, table: "", tableIndex: 0, index: 0 };
            accounts.set(program, entry);
        } else {
            if (entry.role & 1) {
                fail(entry.kind === PAYER ? "Invoked programs cannot pay fees" : "Invoked programs must not be writable");
            }
            entry.invoked = true;
            if (entry.kind === LOOKUP) { entry.kind = STATIC; entry.role = 0; }
        }
        const invoked = entry, entries = capture ? [] : null;
        const metas = instruction.accounts;
        let metaCount = 0;
        if (metas) {
            if (!Array.isArray(metas)) fail("Expected an account array");
            metaCount = metas.length;
            if (metaCount > 255) fail("Too many accounts in instruction");
            for (let j = 0; j < metaCount; j++) {
                const meta = metas[j];
                if (meta === null || typeof meta !== "object") fail("Expected an account");
                const address = meta.address, role = meta.role, table = meta.lookupTableAddress;
                if (typeof address !== "string") fail("Expected an account address");
                if (role !== 0 && role !== 1 && role !== 2 && role !== 3) fail("Invalid account role");
                const lookup = table !== undefined || "lookupTableAddress" in meta;
                let tableIndex = 0;
                if (lookup) {
                    // A lookup can never sign, and only version 0 can carry one.
                    if (version !== 0) fail("Address lookups require a version 0 message");
                    tableIndex = meta.addressIndex;
                    if (typeof table !== "string" || role > 1 || !Number.isInteger(tableIndex) ||
                        tableIndex < 0 || tableIndex > 255) fail("Invalid address lookup account");
                }
                entry = accounts.get(address);
                if (entry === undefined) {
                    entry = { address, kind: lookup ? LOOKUP : STATIC, role, invoked: false,
                        table: lookup ? table : "", tableIndex, index: 0 };
                    accounts.set(address, entry);
                } else if (entry.kind === LOOKUP) {
                    if (lookup) {
                        if (entry.table !== table && compareAddresses(table, entry.table) < 0) {
                            entry.table = table;
                            entry.tableIndex = tableIndex;
                        }
                    } else if (role > 1) entry.kind = STATIC;
                    entry.role |= role;
                } else if (entry.kind === STATIC) {
                    if (entry.invoked) {
                        if (role & 1) fail("Invoked programs must not be writable");
                    } else if (lookup && entry.role < 2) {
                        entry.kind = LOOKUP;
                        entry.table = table;
                        entry.tableIndex = tableIndex;
                    }
                    entry.role |= role;
                }
                if (capture) entries.push(entry);
            }
        }
        const data = instruction.data;
        let dataLength = 0;
        if (data) {
            if (!(data instanceof Uint8Array)) fail("Expected instruction data bytes");
            dataLength = data.length;
            if (dataLength > 65535) fail("Instruction data too long");
        }
        payload += version === 1 ? 4 + metaCount + dataLength
            : 1 + compactSize(metaCount) + metaCount + compactSize(dataLength) + dataLength;
        if (capture) records.push({ program: invoked, entries, data: data || null, first: i === 0 ? instruction : null });
    }
    if (accounts.size > 64) fail("Too many account addresses");
    // Static accounts by role, then accounts loaded from a table by role.
    const groups = [[], [], [], []], loaded = [[], []];
    for (const entry of accounts.values()) {
        if (entry.kind === STATIC) groups[entry.role].push(entry);
        else if (entry.kind === LOOKUP) loaded[entry.role].push(entry);
    }
    const signers = 1 + groups[3].length + groups[2].length;
    if (signers > 12) fail("Too many signer addresses");
    const loadedCount = loaded[0].length + loaded[1].length;
    const staticCount = accounts.size - loadedCount;
    let tableCount = 0;
    if (loadedCount) {
        const seen = new Set();
        for (const group of loaded) for (const entry of group) seen.add(entry.table);
        tableCount = seen.size;
    }
    const settings = version === 1 ? resourceConfig(message) : null;
    // Every count here is at most 64, so each length prefix is one byte.
    const messageSize = version === 1 ? 42 + 32 * staticCount + settings.size + payload
        : (version === 0 ? 1 : 0) + 3 + 1 + 32 * staticCount + 32 + 1 + payload +
            (version === 0 ? 1 + 34 * tableCount + loadedCount : 0);
    const transactionSize = messageSize + 64 * signers + (version === 1 ? 0 : 1);
    return { version, payer: accounts.get(payer), instructionCount: instructions.length, records, accounts, groups,
        loaded, signers, staticCount, tableCount, settings, messageSize, transactionSize };
}

function lifetimeToken(message) {
    const lifetime = message.lifetimeConstraint;
    if (!lifetime) return undefined;
    return "nonce" in lifetime ? lifetime.nonce : lifetime.blockhash;
}
function isAddressText(value) {
    try { decodeArtemisAddress(value); return true; } catch { return false; }
}
function isAdvanceNonce(instruction) {
    const data = instruction.data, accounts = instruction.accounts;
    return instruction.programAddress === SYSTEM_PROGRAM && data != null && data.byteLength === 4 &&
        data[0] === 4 && data[1] === 0 && data[2] === 0 && data[3] === 0 &&
        accounts != null && accounts.length === 3 &&
        accounts[0].address != null && accounts[0].role === 1 &&
        accounts[1].address === RECENT_BLOCKHASHES && accounts[1].role === 0 &&
        accounts[2].address != null && accounts[2].role >= 2;
}

/**
 * Compile a Kit transaction message into the transaction object Kit's own
 * compiler returns: identical message bytes, the same signer order, and the
 * same lifetime constraint. Addresses are sorted and decoded once each.
 */
function compileArtemisKitTransaction(message) {
    const plan = scan(message, true);
    const { version, groups, loaded, staticCount, records } = plan;
    for (const group of groups) if (group.length > 1) group.sort(byAddress);
    for (const group of loaded) if (group.length > 1) group.sort(byTable);
    const ordered = [plan.payer, ...groups[3], ...groups[2], ...groups[1], ...groups[0], ...loaded[1], ...loaded[0]];
    for (let i = 0; i < ordered.length; i++) ordered[i].index = i;
    const wire = new Uint8Array(plan.messageSize);
    const token = lifetimeToken(message);
    const lifetime = token === undefined || token === null ? null : decodeArtemisAddress(token);
    let at = 0;
    if (version !== "legacy") wire[at++] = 0x80 | version;
    wire[at++] = plan.signers;
    wire[at++] = groups[2].length;
    wire[at++] = groups[0].length;
    if (version === 1) {
        const view = new DataView(wire.buffer);
        const { fee, units, loaded: loadedLimit, heap, mask } = plan.settings;
        view.setUint32(at, mask, true); at += 4;
        if (lifetime) wire.set(lifetime, at);
        at += 32;
        wire[at++] = records.length;
        wire[at++] = staticCount;
        for (let i = 0; i < staticCount; i++) { wire.set(decodeArtemisAddress(ordered[i].address), at); at += 32; }
        if (fee !== undefined) { view.setBigUint64(at, BigInt(fee), true); at += 8; }
        for (const value of [units, loadedLimit, heap]) {
            if (value !== undefined) { view.setUint32(at, Number(value), true); at += 4; }
        }
        // Fixed-size instruction headers first, then every payload.
        let payloadAt = at + 4 * records.length;
        for (const { program, entries, data } of records) {
            wire[at] = program.index;
            wire[at + 1] = entries.length;
            view.setUint16(at + 2, data ? data.length : 0, true);
            at += 4;
            for (let j = 0; j < entries.length; j++) wire[payloadAt++] = entries[j].index;
            if (data) { wire.set(data, payloadAt); payloadAt += data.length; }
        }
        at = payloadAt;
    } else {
        wire[at++] = staticCount;
        for (let i = 0; i < staticCount; i++) { wire.set(decodeArtemisAddress(ordered[i].address), at); at += 32; }
        if (lifetime) wire.set(lifetime, at);
        at += 32;
        wire[at++] = records.length;
        for (const { program, entries, data } of records) {
            wire[at++] = program.index;
            at = writeCompact(wire, at, entries.length);
            for (let j = 0; j < entries.length; j++) wire[at++] = entries[j].index;
            at = writeCompact(wire, at, data ? data.length : 0);
            if (data) { wire.set(data, at); at += data.length; }
        }
        if (version === 0) {
            // Tables in address order. Each index list follows the order in
            // which its accounts were numbered above.
            const tables = [], byKey = new Map();
            for (let i = staticCount; i < ordered.length; i++) {
                const entry = ordered[i];
                let table = byKey.get(entry.table);
                if (table === undefined) {
                    table = { address: entry.table, writable: [], readonly: [] };
                    byKey.set(entry.table, table);
                    tables.push(table);
                }
                (entry.role === 1 ? table.writable : table.readonly).push(entry.tableIndex);
            }
            if (tables.length > 1) tables.sort(byAddress);
            wire[at++] = tables.length;
            for (const table of tables) {
                wire.set(decodeArtemisAddress(table.address), at); at += 32;
                wire[at++] = table.writable.length;
                for (const index of table.writable) wire[at++] = index;
                wire[at++] = table.readonly.length;
                for (const index of table.readonly) wire[at++] = index;
            }
        }
    }
    if (at !== plan.messageSize) throw new Error("Kit message wire accounting mismatch");
    const signatures = {};
    for (let i = 0; i < plan.signers; i++) signatures[ordered[i].address] = null;
    Object.freeze(signatures);
    const constraint = message.lifetimeConstraint;
    let lifetimeConstraint;
    if (constraint) {
        const first = records.length ? records[0].first : null;
        if (typeof constraint.blockhash === "string" && typeof constraint.lastValidBlockHeight === "bigint" &&
            (constraint.blockhash === token || isAddressText(constraint.blockhash))) {
            lifetimeConstraint = { blockhash: constraint.blockhash, lastValidBlockHeight: constraint.lastValidBlockHeight };
        } else if (typeof constraint.nonce === "string" && first != null && isAdvanceNonce(first)) {
            lifetimeConstraint = { nonce: constraint.nonce, nonceAccountAddress: first.accounts[0].address };
        }
    }
    return Object.freeze(lifetimeConstraint ? { lifetimeConstraint, messageBytes: wire, signatures }
        : { messageBytes: wire, signatures });
}

/**
 * Exact wire sizes for a Kit message without sorting accounts, decoding an
 * address or allocating the message. Address text is not validated here.
 */
function measureArtemisKitTransaction(message) {
    const plan = scan(message, false);
    return Object.freeze({
        version: plan.version, messageBytes: plan.messageSize, transactionBytes: plan.transactionSize,
        signatures: plan.signers, accounts: plan.accounts.size, staticAccounts: plan.staticCount,
        instructions: plan.instructionCount, lookupTables: plan.tableCount
    });
}

/** Serialize a Kit transaction object. A missing signature is written as 64 zero bytes. */
function encodeArtemisKitTransaction(transaction) {
    if (transaction === null || typeof transaction !== "object") fail("Expected a transaction");
    const message = transaction.messageBytes;
    if (!(message instanceof Uint8Array) || message.length < 2) fail("Expected transaction message bytes");
    const map = transaction.signatures;
    if (map === null || typeof map !== "object") fail("Expected a signature map");
    const signatures = Object.values(map), count = signatures.length;
    if (count === 0) fail("Cannot encode a transaction without signatures");
    const first = message[0], messageFirst = first === 0x81;
    if (first > 0x81) fail("Unsupported transaction version");
    if (message[first < 0x80 ? 0 : 1] !== count) fail("Signature count does not match the message");
    const prefix = messageFirst ? 0 : compactSize(count);
    const wire = new Uint8Array(prefix + 64 * count + message.length);
    let at = messageFirst ? message.length : writeCompact(wire, 0, count);
    wire.set(message, messageFirst ? 0 : at + 64 * count);
    for (const signature of signatures) {
        if (signature) {
            if (!(signature instanceof Uint8Array) || signature.length !== 64) fail("Expected a 64-byte signature");
            wire.set(signature, at);
        }
        at += 64;
    }
    return wire;
}

/**
 * Parse a wire transaction into a Kit transaction object. Only signer
 * addresses are converted to text. The result owns its bytes and never
 * aliases the input.
 */
function decodeArtemisKitTransaction(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) fail("Expected transaction bytes");
    const first = bytes[0];
    let count, signatureStart, messageStart, messageEnd = bytes.length, keyStart;
    if (first & 0x80) {
        if (first === 0x80) fail("Version 0 transactions are encoded with signatures first");
        if (first !== 0x81) fail("Unsupported transaction version");
        if (bytes.length < 2) fail("Malformed transaction message");
        count = bytes[1];
        messageStart = 0;
        messageEnd = bytes.length - 64 * count;
        keyStart = 42;
        if (messageEnd < 0 || (count && messageEnd < keyStart + 32 * count)) {
            fail("Signature count is too high for the transaction bytes");
        }
        signatureStart = messageEnd;
    } else {
        let at = 0, shift = 0;
        count = 0;
        for (;;) {
            if (at >= bytes.length || shift > 14) fail("Malformed signature count");
            const byte = bytes[at++];
            count |= (byte & 127) << shift;
            if (byte < 128) break;
            shift += 7;
        }
        signatureStart = at;
        messageStart = at + 64 * count;
        let cursor = messageStart;
        if (cursor >= bytes.length) fail("Truncated transaction");
        if (bytes[cursor] & 0x80) {
            if (bytes[cursor] === 0x81) fail("Version 1 transactions are encoded with the message first");
            if (bytes[cursor] !== 0x80) fail("Unsupported transaction version");
            cursor++;
        }
        if (cursor + 4 > bytes.length) fail("Truncated transaction");
        const required = bytes[cursor];
        cursor += 3;
        let staticCount = 0;
        shift = 0;
        for (;;) {
            if (cursor >= bytes.length || shift > 14) fail("Malformed account count");
            const byte = bytes[cursor++];
            staticCount |= (byte & 127) << shift;
            if (byte < 128) break;
            shift += 7;
        }
        keyStart = cursor;
        if (keyStart + 32 * staticCount > bytes.length) fail("Truncated transaction");
        if (Math.min(required, staticCount) !== count) fail("Signature count does not match the message");
    }
    const signatures = {};
    for (let i = 0; i < count; i++) {
        const address = encodeArtemisAddress(bytes.subarray(keyStart + 32 * i, keyStart + 32 * (i + 1)));
        const start = signatureStart + 64 * i;
        let present = false;
        for (let j = start; j < start + 64; j++) if (bytes[j] !== 0) { present = true; break; }
        signatures[address] = present ? bytes.slice(start, start + 64) : null;
    }
    return { messageBytes: bytes.slice(messageStart, messageEnd), signatures: Object.freeze(signatures) };
}

/**
 * Rebuild the Kit transaction message a compiled message describes. Lookup
 * accounts need the table contents that were valid for the transaction.
 */
function decompileArtemisKitTransactionMessage(messageBytes, config) {
    if (!(messageBytes instanceof Uint8Array) || messageBytes.length === 0) fail("Expected transaction message bytes");
    const wire = messageBytes, end = wire.length;
    let at = 0;
    function take(n) {
        if (n > end - at) fail("Truncated transaction message");
        const start = at;
        at += n;
        return start;
    }
    function compact() {
        let value = 0, shift = 0;
        for (;;) {
            if (shift > 14) fail("Malformed length");
            const byte = wire[take(1)];
            value |= (byte & 127) << shift;
            if (byte < 128) return value;
            shift += 7;
        }
    }
    function text(start) { return encodeArtemisAddress(wire.subarray(start, start + 32)); }
    const prefix = wire[0];
    if (prefix > 0x81) fail("Unsupported transaction version");
    const version = prefix === 0x81 ? 1 : prefix === 0x80 ? 0 : "legacy";
    if (version !== "legacy") at = 1;
    const header = take(3);
    const signers = wire[header], readonlySigners = wire[header + 1], readonlyOthers = wire[header + 2];
    const view = new DataView(wire.buffer, wire.byteOffset, wire.byteLength);
    let mask = 0, lifetime = "", instructionCount = 0, staticCount;
    if (version === 1) {
        mask = view.getUint32(take(4), true);
        if ((mask & ~31) !== 0 || ((mask & 3) !== 0 && (mask & 3) !== 3)) fail("Invalid transaction config mask");
        lifetime = text(take(32));
        instructionCount = wire[take(1)];
        staticCount = wire[take(1)];
    } else {
        staticCount = compact();
    }
    if (staticCount === 0) fail("Transaction message has no fee payer");
    const writableSigners = signers - readonlySigners, writableOthers = staticCount - signers - readonlyOthers;
    if (readonlySigners > signers || writableOthers < 0) fail("Invalid transaction header");
    // Static accounts are stored in role order: the header alone gives each role.
    const metas = [];
    for (let i = 0; i < staticCount; i++) {
        const role = i < writableSigners ? 3 : i < signers ? 2 : i < signers + writableOthers ? 1 : 0;
        metas.push({ address: text(take(32)), role });
    }
    const compiled = [], transactionConfig = {};
    if (version === 1) {
        if (mask & 3) transactionConfig.priorityFeeLamports = view.getBigUint64(take(8), true);
        if (mask & 4) transactionConfig.computeUnitLimit = view.getUint32(take(4), true);
        if (mask & 8) transactionConfig.loadedAccountsDataSizeLimit = view.getUint32(take(4), true);
        if (mask & 16) transactionConfig.heapSize = view.getUint32(take(4), true);
        const headers = take(4 * instructionCount);
        for (let i = 0; i < instructionCount; i++) {
            const h = headers + 4 * i, count = wire[h + 1], length = view.getUint16(h + 2, true);
            const accounts = take(count), data = take(length);
            compiled.push({ program: wire[h], accounts, count, data, length });
        }
    } else {
        lifetime = text(take(32));
        instructionCount = compact();
        for (let i = 0; i < instructionCount; i++) {
            const program = wire[take(1)], count = compact(), accounts = take(count);
            const length = compact(), data = take(length);
            compiled.push({ program, accounts, count, data, length });
        }
        if (version === 0) {
            const tables = config == null || config.addressesByLookupTableAddress == null ? {}
                : config.addressesByLookupTableAddress;
            // The runtime numbers every writable loaded account before any readonly one.
            const writable = [], readonly = [];
            const lookups = compact();
            for (let i = 0; i < lookups; i++) {
                const table = text(take(32));
                const addresses = Object.prototype.hasOwnProperty.call(tables, table) ? tables[table] : undefined;
                if (!Array.isArray(addresses)) fail("Missing address lookup table contents: " + table);
                for (const [list, role] of [[writable, 1], [readonly, 0]]) {
                    const count = compact(), start = take(count);
                    for (let j = 0; j < count; j++) {
                        const addressIndex = wire[start + j];
                        if (addressIndex >= addresses.length) fail("Address lookup table index out of range: " + table);
                        list.push({ address: addresses[addressIndex], addressIndex, lookupTableAddress: table, role });
                    }
                }
            }
            metas.push(...writable, ...readonly);
        }
    }
    if (at !== end) fail("Trailing transaction message bytes");
    const instructions = compiled.map(({ program, accounts, count, data, length }) => {
        if (program >= metas.length) fail("Instruction program index out of range");
        const instruction = { programAddress: metas[program].address };
        if (count) {
            const list = [];
            for (let j = 0; j < count; j++) {
                const index = wire[accounts + j];
                if (index >= metas.length) fail("Instruction account index out of range");
                list.push(metas[index]);
            }
            instruction.accounts = Object.freeze(list);
        }
        if (length) instruction.data = wire.slice(data, data + length);
        return Object.freeze(instruction);
    });
    const first = instructions[0];
    const lifetimeConstraint = first !== undefined && isAdvanceNonce(first) ? { nonce: lifetime }
        : { blockhash: lifetime, lastValidBlockHeight: config == null || config.lastValidBlockHeight == null
            ? MAX_U64 : config.lastValidBlockHeight };
    const message = { instructions: Object.freeze(instructions), version };
    if (version === 1 && Object.keys(transactionConfig).length) message.config = Object.freeze(transactionConfig);
    message.feePayer = Object.freeze({ address: metas[0].address });
    message.lifetimeConstraint = Object.freeze(lifetimeConstraint);
    return Object.freeze(message);
}

/**
 * Move accounts of a version 0 message into address lookup tables, choosing
 * the tables by signed wire bytes. A table costs 34 bytes and each account it
 * loads saves 31, so a table that would load one account is left out and
 * overlapping tables are not all referenced. Signers, invoked programs and
 * the fee payer stay static. The result is never larger than the input.
 */
function compressArtemisKitTransactionMessage(message, addressesByLookupTableAddress) {
    if (message === null || typeof message !== "object" || !Array.isArray(message.instructions)) {
        fail("Expected a transaction message");
    }
    if (message.version !== 0) fail("Address lookups require a version 0 message");
    if (addressesByLookupTableAddress === null || typeof addressesByLookupTableAddress !== "object") {
        fail("Expected lookup table contents");
    }
    const pinned = new Set(), referenced = new Set(), seen = new Set();
    if (message.feePayer != null && typeof message.feePayer.address === "string") pinned.add(message.feePayer.address);
    for (const instruction of message.instructions) {
        pinned.add(instruction.programAddress);
        for (const meta of instruction.accounts || []) {
            if ("lookupTableAddress" in meta) {
                pinned.add(meta.address);
                referenced.add(meta.lookupTableAddress);
            } else if (meta.role > 1) pinned.add(meta.address);
            else seen.add(meta.address);
        }
    }
    const movable = new Map();
    for (const address of seen) {
        if (!pinned.has(address)) movable.set(address, { ordinal: movable.size, table: "", tableIndex: 0 });
    }
    if (movable.size === 0) return message;
    if (movable.size > 64) fail("Too many account addresses");
    const prepaid = [], candidates = [];
    for (const [table, addresses] of Object.entries(addressesByLookupTableAddress)) {
        if (!Array.isArray(addresses)) fail("Expected lookup table addresses");
        const hits = [], found = new Set();
        const length = addresses.length < 256 ? addresses.length : 256;
        for (let i = 0; i < length; i++) {
            const entry = movable.get(addresses[i]);
            if (entry === undefined || found.has(entry)) continue;
            found.add(entry);
            hits.push({ entry, tableIndex: i });
        }
        if (hits.length) (referenced.has(table) ? prepaid : candidates).push({ table, hits, lo: 0, hi: 0 });
    }
    function load(group) {
        for (const { table, hits } of group) {
            for (const { entry, tableIndex } of hits) {
                if (entry.table === "") { entry.table = table; entry.tableIndex = tableIndex; }
            }
        }
    }
    // A table the message already references costs nothing more to reuse.
    load(prepaid);
    const relevant = [];
    for (const candidate of candidates) {
        let free = 0;
        for (const { entry } of candidate.hits) {
            if (entry.table !== "") continue;
            free++;
            if (entry.ordinal < 32) candidate.lo |= 1 << entry.ordinal;
            else candidate.hi |= 1 << (entry.ordinal - 32);
        }
        if (free >= 2) relevant.push(candidate);
    }
    if (relevant.length > 256) fail("Too many lookup tables");
    load(selectArtemisLookupCoverage(relevant, "auto").tables);
    let changed = false;
    const instructions = message.instructions.map(instruction => {
        const metas = instruction.accounts;
        if (!metas) return instruction;
        let next = null;
        for (let i = 0; i < metas.length; i++) {
            const meta = metas[i], entry = movable.get(meta.address);
            if (entry === undefined || entry.table === "") continue;
            if (next === null) next = metas.slice();
            next[i] = Object.freeze({ address: meta.address, addressIndex: entry.tableIndex,
                lookupTableAddress: entry.table, role: meta.role });
        }
        if (next === null) return instruction;
        changed = true;
        return Object.freeze({ ...instruction, accounts: Object.freeze(next) });
    });
    return changed ? Object.freeze({ ...message, instructions: Object.freeze(instructions) }) : message;
}

const METER_LIMITS = { instructions: "Too many instructions", accounts: "Too many account addresses",
    signers: "Too many signer addresses", "instruction-accounts": "Too many accounts in instruction",
    bytes: "Transaction is too large" };

// The account rules of the one-pass scan above, kept as running state. An
// append changes entries in place and notes each prior value, so an
// instruction that turns out not to fit is taken back out exactly.
class ArtemisKitTransactionMeter {
    constructor(message) {
        if (message === null || typeof message !== "object") fail("Expected a transaction message");
        const version = message.version;
        if (version !== "legacy" && version !== 0 && version !== 1) fail("Unsupported transaction version");
        const payer = message.feePayer == null ? undefined : message.feePayer.address;
        if (typeof payer !== "string") fail("Expected a fee payer address");
        this.version = version;
        this.refusal = null;
        this.instructions = 0;
        this._settings = version === 1 ? resourceConfig(message).size : 0;
        this._accounts = new Map();
        this._accounts.set(payer, { kind: PAYER, role: 3, invoked: false, table: "", epoch: 0 });
        this._tables = new Map();
        this._signers = 1;
        this._loaded = 0;
        this._payload = 0;
        this._epoch = 0;
        this._journal = [];
        this._created = [];
        this.transactionBytes = this._size(1, 1, 0, 0);
    }
    get messageBytes() { return this.transactionBytes - 64 * this._signers - (this.version === 1 ? 0 : 1); }
    get signatures() { return this._signers; }
    get accounts() { return this._accounts.size; }
    get staticAccounts() { return this._accounts.size - this._loaded; }
    get lookupTables() { return this._tables.size; }
    _size(total, signers, loaded, payload) {
        const version = this.version, statics = total - loaded;
        return version === 1 ? 42 + 32 * statics + this._settings + payload + 64 * signers
            : (version === 0 ? 2 + 34 * this._tables.size + loaded : 0) + 38 + 32 * statics + payload + 64 * signers;
    }
    _table(table, by) {
        const count = (this._tables.get(table) || 0) + by;
        if (count === 0) this._tables.delete(table);
        else this._tables.set(table, count);
    }
    _undo() {
        const journal = this._journal, accounts = this._accounts, created = this._created;
        for (let i = 0; i < created.length; i++) accounts.delete(created[i]);
        for (let i = 0; i < journal.length; i += 5) {
            const entry = journal[i];
            entry.kind = journal[i + 1];
            entry.role = journal[i + 2];
            entry.invoked = journal[i + 3];
            entry.table = journal[i + 4];
        }
    }
    _note(entry) {
        if (entry.epoch === this._epoch) return;
        entry.epoch = this._epoch;
        this._journal.push(entry, entry.kind, entry.role, entry.invoked, entry.table);
    }
    // The bytes an instruction occupies by itself, after its shape is checked.
    _own(instruction) {
        if (instruction === null || typeof instruction !== "object") fail("Expected an instruction");
        const metas = instruction.accounts, data = instruction.data;
        let metaCount = 0, dataLength = 0;
        if (metas) {
            if (!Array.isArray(metas)) fail("Expected an account array");
            metaCount = metas.length;
        }
        if (data) {
            if (!(data instanceof Uint8Array)) fail("Expected instruction data bytes");
            dataLength = data.length;
            if (dataLength > 65535) fail("Instruction data too long");
        }
        if (metaCount > 255) return -1;
        return this.version === 1 ? 4 + metaCount + dataLength
            : 1 + compactSize(metaCount) + metaCount + compactSize(dataLength) + dataLength;
    }
    _apply(instruction) {
        const accounts = this._accounts, created = this._created, epoch = this._epoch, version = this.version;
        const program = instruction.programAddress;
        if (typeof program !== "string") fail("Expected a program address");
        let entry = accounts.get(program);
        if (entry === undefined) {
            accounts.set(program, { kind: STATIC, role: 0, invoked: true, table: "", epoch });
            created.push(program);
        } else {
            if (entry.role & 1) {
                fail(entry.kind === PAYER ? "Invoked programs cannot pay fees" : "Invoked programs must not be writable");
            }
            if (!entry.invoked) {
                this._note(entry);
                entry.invoked = true;
                if (entry.kind === LOOKUP) { entry.kind = STATIC; entry.table = ""; }
            }
        }
        const metas = instruction.accounts;
        if (!metas) return;
        for (let j = 0; j < metas.length; j++) {
            const meta = metas[j];
            if (meta === null || typeof meta !== "object") fail("Expected an account");
            const address = meta.address, role = meta.role, table = meta.lookupTableAddress;
            if (typeof address !== "string") fail("Expected an account address");
            if (role !== 0 && role !== 1 && role !== 2 && role !== 3) fail("Invalid account role");
            const lookup = table !== undefined || "lookupTableAddress" in meta;
            if (lookup) {
                if (version !== 0) fail("Address lookups require a version 0 message");
                const tableIndex = meta.addressIndex;
                if (typeof table !== "string" || role > 1 || !Number.isInteger(tableIndex) ||
                    tableIndex < 0 || tableIndex > 255) fail("Invalid address lookup account");
            }
            entry = accounts.get(address);
            if (entry === undefined) {
                accounts.set(address, { kind: lookup ? LOOKUP : STATIC, role, invoked: false,
                    table: lookup ? table : "", epoch });
                created.push(address);
            } else if (entry.kind === LOOKUP) {
                if (lookup) {
                    if (entry.table !== table && compareAddresses(table, entry.table) < 0) {
                        this._note(entry);
                        entry.table = table;
                    }
                } else if (role > 1) { this._note(entry); entry.kind = STATIC; entry.table = ""; }
                if ((entry.role | role) !== entry.role) { this._note(entry); entry.role |= role; }
            } else if (entry.kind === STATIC) {
                if (entry.invoked) {
                    if (role & 1) fail("Invoked programs must not be writable");
                } else if (lookup && entry.role < 2) { this._note(entry); entry.kind = LOOKUP; entry.table = table; }
                if ((entry.role | role) !== entry.role) { this._note(entry); entry.role |= role; }
            }
        }
    }
    // Applies the instructions, then keeps them only when `keep` is set and
    // every limit holds. Returns the transaction size they lead to, or -1.
    _run(one, many, byteLimit, instructionLimit, keep) {
        const count = many === null ? 1 : many.length;
        const cap = instructionLimit === undefined || instructionLimit > 64 ? 64 : instructionLimit;
        let own = 0;
        for (let i = 0; i < count; i++) {
            const bytes = this._own(many === null ? one : many[i]);
            if (bytes < 0) { this.refusal = "instruction-accounts"; return -1; }
            own += bytes;
        }
        if (this.instructions + count > cap) { this.refusal = "instructions"; return -1; }
        // With no lookup in play an instruction adds at least its own bytes.
        if (byteLimit !== undefined && this._tables.size === 0 && this.transactionBytes + own > byteLimit) {
            this.refusal = "bytes";
            return -1;
        }
        const accounts = this._accounts, journal = this._journal, created = this._created;
        this._epoch++;
        journal.length = 0;
        created.length = 0;
        try {
            if (many === null) this._apply(one);
            else for (let i = 0; i < count; i++) this._apply(many[i]);
        } catch (error) {
            this._undo();
            throw error;
        }
        let signers = this._signers, loaded = this._loaded;
        for (let i = 0; i < created.length; i++) {
            const entry = accounts.get(created[i]);
            if (entry.kind === LOOKUP) { loaded++; this._table(entry.table, 1); }
            else if (entry.role > 1) signers++;
        }
        for (let i = 0; i < journal.length; i += 5) {
            const entry = journal[i];
            if (journal[i + 1] === LOOKUP) { loaded--; this._table(journal[i + 4], -1); }
            else if (journal[i + 2] > 1) signers--;
            if (entry.kind === LOOKUP) { loaded++; this._table(entry.table, 1); }
            else if (entry.role > 1) signers++;
        }
        const bytes = this._size(accounts.size, signers, loaded, this._payload + own);
        const refusal = accounts.size > 64 ? "accounts" : signers > 12 ? "signers"
            : byteLimit !== undefined && bytes > byteLimit ? "bytes" : null;
        this.refusal = refusal;
        if (refusal === null && keep) {
            this._signers = signers;
            this._loaded = loaded;
            this._payload += own;
            this.instructions += count;
            this.transactionBytes = bytes;
            return bytes;
        }
        for (let i = 0; i < created.length; i++) {
            const entry = accounts.get(created[i]);
            if (entry.kind === LOOKUP) this._table(entry.table, -1);
        }
        for (let i = 0; i < journal.length; i += 5) {
            if (journal[i].kind === LOOKUP) this._table(journal[i].table, -1);
            if (journal[i + 1] === LOOKUP) this._table(journal[i + 4], 1);
        }
        this._undo();
        return refusal === null ? bytes : -1;
    }
    append(instruction, byteLimit, instructionLimit) {
        return this._run(instruction, null, byteLimit, instructionLimit, true) >= 0;
    }
    appendAll(instructions, byteLimit, instructionLimit) {
        if (!Array.isArray(instructions)) fail("Expected an instruction array");
        return instructions.length === 0 || this._run(null, instructions, byteLimit, instructionLimit, true) >= 0;
    }
    sizeWith(instructions, byteLimit, instructionLimit) {
        if (!Array.isArray(instructions)) fail("Expected an instruction array");
        if (instructions.length === 0) return this.transactionBytes;
        return this._run(null, instructions, byteLimit, instructionLimit, false);
    }
}

/**
 * Running wire size of a Kit message that grows one instruction at a time.
 * Each append costs the accounts of that instruction, never the message so
 * far, and an instruction that would pass a limit is left out with the
 * meter unchanged. The sizes equal those of measureArtemisKitTransaction for
 * the same instructions.
 */
function createArtemisKitTransactionMeter(message) {
    const meter = new ArtemisKitTransactionMeter(message);
    const instructions = message.instructions;
    if (!Array.isArray(instructions)) fail("Expected an instruction array");
    if (instructions.length > 64) fail(METER_LIMITS.instructions);
    for (let i = 0; i < instructions.length; i++) {
        if (!meter.append(instructions[i])) fail(METER_LIMITS[meter.refusal]);
    }
    return meter;
}

module.exports = { compileArtemisKitTransaction, measureArtemisKitTransaction, encodeArtemisKitTransaction, decodeArtemisKitTransaction, decompileArtemisKitTransactionMessage, compressArtemisKitTransactionMessage, createArtemisKitTransactionMeter };

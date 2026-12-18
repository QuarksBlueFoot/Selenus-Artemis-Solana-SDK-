"use strict";

const { createArtemisTextCodec } = require("./text-core.js");
const { ArtemisSolanaError, ARTEMIS_SOLANA_ERROR_CODES } = require("./errors-core.js");

// Account reads driven by a compiled layout, over any RPC object with Kit's
// calling shape: the one from /rpc-api or Kit's own. The layout supplies what
// Kit leaves to the caller: the filters that select its accounts, the byte
// range a field lives in, and the decoding.

const MAX_PER_REQUEST = 100, MAX_COMPARE = 128;
/** The bytes an account costs before its data: Kit's BASE_ACCOUNT_SIZE. */
const ARTEMIS_BASE_ACCOUNT_SIZE = 128;
const CODES = ARTEMIS_SOLANA_ERROR_CODES;
let base64, base58;
const text = () => base64 ??= createArtemisTextCodec("base64");
const base58Text = () => base58 ??= createArtemisTextCodec("base58");

function requireLayout(layout) {
    if (layout === null || typeof layout !== "object" || typeof layout.decode !== "function" || typeof layout.readField !== "function" ||
        typeof layout.encodeField !== "function" || typeof layout.getConstants !== "function" || typeof layout.fieldOffsets !== "object") {
        throw new TypeError("Expected a compiled layout");
    }
    return layout;
}
function requireRpc(rpc, method) {
    if (rpc === null || typeof rpc !== "object" || typeof rpc[method] !== "function") throw new TypeError("Expected an RPC object with " + method);
    return rpc;
}
function bytesOf(address, account) {
    const data = account.data;
    if (!Array.isArray(data) || data[1] !== "base64" || typeof data[0] !== "string") throw new TypeError("Account " + address + " was not answered as base64");
    return text().encode(data[0]);
}
function decodeWith(layout, address, bytes) {
    try {
        return layout.decode(bytes);
    } catch (error) {
        throw new RangeError("Account " + address + " does not match the layout: " + (error?.message ?? error), { cause: error });
    }
}
/** Kit's account record: executable, lamports, programAddress, space, address, data, exists. */
function record(address, account, data) {
    return Object.freeze({ executable: account.executable, lamports: account.lamports, programAddress: account.owner, space: account.space, address, data, exists: true });
}
const absent = address => Object.freeze({ address, exists: false });

/**
 * An account as a node answers it in base64, as Kit's account record. With a
 * layout, `data` is the decoded record and trailing bytes are an error.
 */
function parseArtemisAccount(address, account, layout) {
    if (layout !== undefined && layout !== null) requireLayout(layout);
    if (account === null || account === undefined) return absent(address);
    const bytes = bytesOf(address, account);
    return record(address, account, layout ? decodeWith(layout, address, bytes) : bytes);
}

/** The smallest byte range holding every named field. */
function spanOf(layout, fields) {
    if (!Array.isArray(fields)) throw new TypeError("Expected a list of field names");
    let start = Infinity, end = 0;
    for (const name of fields) {
        const range = typeof name === "string" && Object.prototype.hasOwnProperty.call(layout.fieldOffsets, name) ? layout.fieldOffsets[name] : undefined;
        if (range === undefined) throw new RangeError("Field " + String(name) + " has no fixed position in this layout");
        start = Math.min(start, range.offset);
        end = Math.max(end, range.offset + range.size);
    }
    return fields.length === 0 ? { offset: 0, length: 0 } : { offset: start, length: end - start };
}
function project(layout, fields, slice, address, account) {
    const bytes = bytesOf(address, account);
    if (bytes.length < slice.length) throw new RangeError("Account " + address + " is too short to hold the requested fields");
    // The slice goes back to its own offset so each field is read where the layout expects it.
    const window = new Uint8Array(slice.offset + slice.length);
    window.set(bytes.subarray(0, slice.length), slice.offset);
    const values = {};
    for (const name of fields) values[name] = layout.readField(window, name);
    return record(address, account, Object.freeze(values));
}

/**
 * The filters that select this layout's accounts on a node: the exact size
 * when the layout has one, its constants, and each field of `where` equal to
 * the given value. Adjacent comparisons are joined, since nodes cap the
 * number of filters.
 */
function artemisAccountFilters(layout, where) {
    requireLayout(layout);
    const ranges = layout.getConstants();
    if (where !== undefined && where !== null) {
        if (typeof where !== "object" || Array.isArray(where)) throw new TypeError("Expected field values by name");
        for (const name of Object.keys(where)) {
            const range = Object.prototype.hasOwnProperty.call(layout.fieldOffsets, name) ? layout.fieldOffsets[name] : undefined;
            if (range === undefined) throw new RangeError("Field " + name + " has no fixed position in this layout");
            ranges.push({ offset: range.offset, bytes: layout.encodeField(name, where[name]) });
        }
    }
    ranges.sort((a, b) => a.offset - b.offset);
    const joined = [];
    for (const range of ranges) {
        if (range.bytes.length === 0) continue;
        const last = joined[joined.length - 1];
        if (last !== undefined && last.offset + last.bytes.length === range.offset && last.bytes.length + range.bytes.length <= MAX_COMPARE) {
            const bytes = new Uint8Array(last.bytes.length + range.bytes.length);
            bytes.set(last.bytes);
            bytes.set(range.bytes, last.bytes.length);
            last.bytes = bytes;
        } else {
            // A node compares at most 128 bytes at a time.
            for (let at = 0; at < range.bytes.length; at += MAX_COMPARE) {
                joined.push({ offset: range.offset + at, bytes: range.bytes.subarray(at, Math.min(range.bytes.length, at + MAX_COMPARE)) });
            }
        }
    }
    const filters = [];
    if (layout.fixedSize !== undefined) filters.push(Object.freeze({ dataSize: BigInt(layout.fixedSize) }));
    for (const { offset, bytes } of joined) {
        filters.push(Object.freeze({ memcmp: Object.freeze({ offset: BigInt(offset), bytes: text().decode(bytes), encoding: "base64" }) }));
    }
    return Object.freeze(filters);
}

function split(config) {
    if (config !== undefined && (config === null || typeof config !== "object")) throw new TypeError("Expected a configuration object");
    const { abortSignal, maxConcurrentRequests, ...rest } = config ?? {};
    const lanes = maxConcurrentRequests ?? 4;
    if (!Number.isSafeInteger(lanes) || lanes < 1 || lanes > 64) throw new RangeError("Expected 1 to 64 concurrent requests");
    return { abortSignal, lanes, rest };
}

/** One account, as Kit's fetchEncodedAccount answers it, decoded when a layout is given. */
async function fetchArtemisAccount(rpc, address, layout, config) {
    requireRpc(rpc, "getAccountInfo");
    if (layout !== undefined && layout !== null) requireLayout(layout);
    const { abortSignal, rest } = split(config);
    const response = await rpc.getAccountInfo(address, { ...rest, encoding: "base64" }).send({ abortSignal });
    return parseArtemisAccount(address, response.value, layout);
}

async function readMany(rpc, addresses, config, extra, each) {
    requireRpc(rpc, "getMultipleAccounts");
    const { abortSignal, lanes, rest } = split(config);
    // An ordinary array, as Kit's is; each record in it is frozen.
    const list = Array.from(addresses), out = new Array(list.length);
    const read = async (start, floor) => {
        const chunk = list.slice(start, start + MAX_PER_REQUEST);
        const settings = { ...rest, encoding: "base64", ...extra };
        if (floor !== undefined) settings.minContextSlot = floor;
        const response = await rpc.getMultipleAccounts(chunk, settings).send({ abortSignal });
        if (!Array.isArray(response.value) || response.value.length !== chunk.length) throw new Error("The node answered a different number of accounts than were asked for");
        for (let i = 0; i < chunk.length; i++) out[start + i] = each(chunk[i], response.value[i]);
        // A node always says the slot it answered at; an RPC object that does not leaves the later requests without a floor.
        return response.context?.slot;
    };
    if (list.length === 0) return out;
    // A node answers at most 100 accounts at once. The first answer fixes a slot
    // that every later request must have reached, so no part of the result is older than it.
    const first = await read(0, rest.minContextSlot);
    const floor = rest.minContextSlot !== undefined && (first === undefined || BigInt(rest.minContextSlot) > BigInt(first)) ? rest.minContextSlot : first;
    // A request that fails ends the call, and the lanes take no more of the list:
    // a node that refused one part, for its rate limit or a bad address, is not asked for the rest.
    let next = MAX_PER_REQUEST, failed = false;
    const lane = async () => {
        while (!failed && next < list.length) {
            const start = next;
            next += MAX_PER_REQUEST;
            try {
                await read(start, floor);
            } catch (error) {
                failed = true;
                throw error;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(lanes, Math.ceil(list.length / MAX_PER_REQUEST) - 1) }, lane));
    return out;
}

/** Any number of accounts, in the order asked, decoded when a layout is given. */
function fetchArtemisAccounts(rpc, addresses, layout, config) {
    if (layout !== undefined && layout !== null) requireLayout(layout);
    return readMany(rpc, addresses, config, undefined, (address, account) => parseArtemisAccount(address, account, layout));
}

// ---- Kit's other account helpers ----------------------------------------------
// Kit's parsed reads, its decode step and its four assertions, with Kit's codes.

const parsedOf = account => account !== null && typeof account === "object" && account.data !== null &&
    typeof account.data === "object" && !Array.isArray(account.data) && "parsed" in account.data;
/**
 * An account a node answered with `jsonParsed`, as Kit's record: the parsed
 * `info`, with `parsedAccountMeta` naming the program and type. Kit adds that
 * key to the node's own object; here `data` is a copy and the answer is left as
 * it was. A list stays a list: a node sends slot hashes, stake history and
 * recent blockhashes as arrays.
 */
function parseArtemisParsedAccount(address, account) {
    if (account === null || account === undefined) return absent(address);
    const parsed = account.data.parsed, info = parsed.info;
    const data = Array.isArray(info) ? info.slice() : { ...(info || {}) };
    if (account.data.program || parsed.type) data.parsedAccountMeta = { program: account.data.program, type: parsed.type };
    return record(address, account, data);
}
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Base58 text as bytes; a character outside the alphabet is refused with Kit's code and context. */
function base58Bytes(value) {
    try {
        return base58Text().encode(value);
    } catch (error) {
        if (typeof value === "string") {
            for (let i = 0; i < value.length; i++) {
                if (BASE58_ALPHABET.indexOf(value[i]) < 0) throw new ArtemisSolanaError(CODES.CODECS__INVALID_STRING_FOR_BASE, { alphabet: BASE58_ALPHABET, base: 58, value });
            }
        }
        throw error;
    }
}
/** An account a node answered in base58, as Kit's parseBase58RpcAccount reads it. */
function parseArtemisBase58Account(address, account) {
    if (account === null || account === undefined) return absent(address);
    return record(address, account, base58Bytes(typeof account.data === "string" ? account.data : account.data[0]));
}
const parsedOrBytes = (address, account) => parsedOf(account) ? parseArtemisParsedAccount(address, account) : parseArtemisAccount(address, account);
/** One account read with `jsonParsed`: its parsed record, or its bytes when the node has no parser for it. Kit's fetchJsonParsedAccount. */
async function fetchArtemisParsedAccount(rpc, address, config) {
    requireRpc(rpc, "getAccountInfo");
    const { abortSignal, rest } = split(config);
    const response = await rpc.getAccountInfo(address, { ...rest, encoding: "jsonParsed" }).send({ abortSignal });
    return parsedOrBytes(address, response.value);
}
/** Any number of accounts read with `jsonParsed`, in the order asked and in requests of 100. Kit's fetchJsonParsedAccounts. */
function fetchArtemisParsedAccounts(rpc, addresses, config) {
    return readMany(rpc, addresses, config, { encoding: "jsonParsed" }, parsedOrBytes);
}

/**
 * Kit's decodeAccount: an account's bytes through any decoder with Kit's
 * `decode`, among them Kit's own, a compiled layout and a sysvar codec. A
 * missing account is returned as it is. The decoder's error is kept as the cause.
 */
function decodeArtemisAccount(account, decoder) {
    if (account === null || typeof account !== "object") throw new TypeError("Expected an account record");
    if ("exists" in account && !account.exists) return account;
    try {
        return Object.freeze({ ...account, data: decoder.decode(account.data) });
    } catch (cause) {
        throw new ArtemisSolanaError(CODES.ACCOUNTS__FAILED_TO_DECODE_ACCOUNT, { address: account.address, cause });
    }
}
// An account without `exists` is one that is there, as Kit reads it.
const present = account => !("exists" in account) || Boolean(account.exists);
/** Throws Kit's account-not-found error for a missing account. */
function assertArtemisAccountExists(account) {
    if (!account.exists) throw new ArtemisSolanaError(CODES.ACCOUNTS__ACCOUNT_NOT_FOUND, { address: account.address });
}
/** Throws Kit's error naming every missing account. */
function assertArtemisAccountsExist(accounts) {
    const missing = [];
    for (const account of accounts) if (!account.exists) missing.push(account.address);
    if (missing.length > 0) throw new ArtemisSolanaError(CODES.ACCOUNTS__ONE_OR_MORE_ACCOUNTS_NOT_FOUND, { addresses: missing });
}
/** Throws Kit's error for an account that is still bytes. */
function assertArtemisAccountDecoded(account) {
    if (present(account) && account.data instanceof Uint8Array) throw new ArtemisSolanaError(CODES.ACCOUNTS__EXPECTED_DECODED_ACCOUNT, { address: account.address });
}
/** Throws Kit's error naming every account that is still bytes. */
function assertArtemisAccountsDecoded(accounts) {
    const encoded = [];
    for (const account of accounts) if (present(account) && account.data instanceof Uint8Array) encoded.push(account.address);
    if (encoded.length > 0) throw new ArtemisSolanaError(CODES.ACCOUNTS__EXPECTED_ALL_ACCOUNTS_TO_BE_DECODED, { addresses: encoded });
}
/**
 * Only the named fields of each account. The node is asked for the one byte
 * range that holds them, so a balance costs eight bytes on the wire instead
 * of the whole account.
 */
function fetchArtemisAccountFields(rpc, addresses, layout, fields, config) {
    const slice = spanOf(requireLayout(layout), fields), names = fields.slice();
    return readMany(rpc, addresses, config, { dataSlice: slice },
        (address, account) => account === null || account === undefined ? absent(address) : project(layout, names, slice, address, account));
}

/**
 * The accounts of a program that hold this layout, selected on the node by
 * the layout's size and constants and by `where`. With `fields`, only those
 * fields are fetched and decoded.
 */
async function findArtemisProgramAccounts(rpc, programAddress, layout, options, excludedSize) {
    requireRpc(rpc, "getProgramAccounts");
    requireLayout(layout);
    const { where, fields, filters: more, withContext: _, ...config } = options ?? {};
    const { abortSignal, rest } = split(config);
    const filters = artemisAccountFilters(layout, where).concat(more ?? []);
    const slice = fields === undefined ? undefined : spanOf(layout, fields), names = fields?.slice();
    const settings = { ...rest, encoding: "base64", filters };
    if (slice !== undefined) settings.dataSlice = slice;
    const response = await rpc.getProgramAccounts(programAddress, settings).send({ abortSignal });
    const list = Array.isArray(response) ? response : response?.value;
    if (!Array.isArray(list)) throw new Error("The node did not answer a list of accounts");
    const matches = excludedSize === undefined ? list : list.filter(({ pubkey, account }) => {
        if (account.space != null) return Number(account.space) !== excludedSize;
        if (settings.dataSlice) throw new Error("Account " + pubkey + " is missing the full size of its sliced data");
        return bytesOf(pubkey, account).length !== excludedSize;
    });
    return Object.freeze(matches.map(({ pubkey, account }) => slice === undefined
        ? parseArtemisAccount(pubkey, account, layout)
        : project(layout, names, slice, pubkey, account)));
}

module.exports = { ARTEMIS_BASE_ACCOUNT_SIZE, parseArtemisAccount, fetchArtemisAccount, fetchArtemisAccounts, fetchArtemisAccountFields, findArtemisProgramAccounts, artemisAccountFilters, parseArtemisParsedAccount, parseArtemisBase58Account, fetchArtemisParsedAccount, fetchArtemisParsedAccounts, decodeArtemisAccount, assertArtemisAccountExists, assertArtemisAccountsExist, assertArtemisAccountDecoded, assertArtemisAccountsDecoded };

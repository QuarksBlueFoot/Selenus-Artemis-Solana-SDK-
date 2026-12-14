"use strict";

const { compileArtemisLayout } = require("./binary-core.js");
const { createArtemisTextCodec } = require("./text-core.js");
const { findArtemisProgramAddress } = require("./keys-core.js");
const { fetchArtemisAccount, fetchArtemisAccounts, findArtemisProgramAccounts } = require("./accounts-core.js");

// A program client built from a definition when the program starts, in place
// of generated source. A definition is data: each instruction's accounts and
// arguments, the account types, the derived addresses and the errors. The
// client compiles one layout per instruction and account type, builds the
// instruction object Kit's generated clients build, and reads instructions
// and accounts back through one lookup on their discriminator.

const ACCOUNT_HEADER = 128, MAX_NAMES = 4096;
const WIDE = new Set(["u64", "i64", "u128", "i128", "u256", "i256"]);
const UNSET = Symbol("unset"), BUSY = Symbol("busy");
const EMPTY = new Uint8Array(0);
const own = (object, name) => Object.prototype.hasOwnProperty.call(object, name);
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);

class ArtemisProgramError extends Error {
    constructor(reason, message) {
        super(message);
        this.name = "ArtemisProgramError";
        this.reason = reason;
    }
}
const fail = (reason, message) => { throw new ArtemisProgramError(reason, message); };

// Names become keys of plain objects, so anything Object.prototype answers to is refused.
function nameOf(value, what) {
    if (typeof value !== "string" || value.length === 0 || value.length > 128 || value in Object.prototype) throw new TypeError("Invalid " + what + " name: " + String(value));
    return value;
}
function entriesOf(group, what) {
    if (group === undefined || group === null) return [];
    if (!isRecord(group)) throw new TypeError("Expected " + what + " by name");
    const names = Object.keys(group);
    if (names.length > MAX_NAMES) throw new RangeError("Too many " + what);
    return names.map(name => [nameOf(name, what), group[name]]);
}
function listOf(value, what) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > MAX_NAMES) throw new TypeError("Expected a list of " + what);
    return value;
}
function bytesOf(value, what) {
    if (value instanceof Uint8Array) return Uint8Array.from(value);
    if (Array.isArray(value) && value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) return Uint8Array.from(value);
    throw new TypeError("Expected bytes for " + what);
}
function addressOf(value, what) {
    const address = typeof value === "string" ? value : Array.isArray(value) ? value[0] : value !== null && typeof value === "object" ? value.address : undefined;
    if (typeof address !== "string") throw new TypeError("Expected an address for " + what);
    return address;
}
const isSigner = value => value !== null && typeof value === "object" && typeof value.address === "string" &&
    (typeof value.signTransactions === "function" || typeof value.modifyAndSignTransactions === "function" || typeof value.signAndSendTransactions === "function");

// Callers hand over what Kit's generated clients accept: a safe integer for a
// 64-bit field, a missing or Kit-style option, the position of an enum variant.
const widen = value => typeof value === "number" && Number.isSafeInteger(value) ? BigInt(value) : value;
function normalizer(schema) {
    if (typeof schema === "string") return WIDE.has(schema) ? widen : null;
    if (schema === null || typeof schema !== "object") return null;
    switch (schema.kind) {
        case "bigEndian": case "sizePrefix": case "hiddenPrefix": return normalizer(schema.item);
        case "option": {
            const inner = normalizer(schema.item);
            return value => {
                if (value === undefined || value === null) return null;
                if (typeof value === "object" && typeof value.__option === "string") {
                    if (value.__option === "None") return null;
                    value = value.value;
                }
                return inner ? inner(value) : value;
            };
        }
        case "enum": {
            const names = Array.isArray(schema.variants) ? schema.variants : [];
            return value => typeof value === "number" && Number.isInteger(value) && value >= 0 && value < names.length ? names[value] : value;
        }
        case "struct": {
            const parts = [];
            for (const pair of Array.isArray(schema.fields) ? schema.fields : []) {
                const inner = Array.isArray(pair) ? normalizer(pair[1]) : null;
                if (inner) parts.push([pair[0], inner]);
            }
            if (parts.length === 0) return null;
            return value => {
                if (!isRecord(value)) return value;
                const out = { ...value };
                for (const [name, inner] of parts) out[name] = inner(value[name]);
                return out;
            };
        }
        case "array": case "sentinelArray": {
            const inner = normalizer(schema.item);
            return inner && (value => Array.isArray(value) ? value.map(inner) : value);
        }
        case "tuple": {
            const inners = (Array.isArray(schema.items) ? schema.items : []).map(normalizer);
            if (!inners.some(Boolean)) return null;
            return value => Array.isArray(value) ? value.map((item, i) => inners[i] ? inners[i](item) : item) : value;
        }
        case "union": {
            const variants = Array.isArray(schema.variants) ? schema.variants.filter(Array.isArray) : [], inners = new Map(), named = new Map();
            for (const [tag, item] of variants) {
                const inner = normalizer(item);
                if (inner) inners.set(tag, inner);
            }
            variantNames(schema).forEach((name, i) => { named.set(name, variants[i]); named.set(kindName(name), variants[i]); });
            if (inners.size === 0 && named.size === 0) return null;
            return value => {
                if (!isRecord(value)) return value;
                if (typeof value.__kind === "string" && named.has(value.__kind)) {
                    // A named variant, as Kit's generated clients write it.
                    const [tag, item] = named.get(value.__kind), form = formOf(item);
                    value = { tag, value: form === "struct" ? value : form === "tuple" ? value.fields : value.value };
                }
                return inners.has(value.tag) ? { tag: value.tag, value: inners.get(value.tag)(value.value) } : value;
            };
        }
        default: return null;
    }
}
// A union whose variants are named reads as Kit's generated clients read a data
// enum: { __kind: "Name", ...fields } for a struct variant, { __kind, fields }
// for a tuple, { __kind, value } for anything else.
const kindName = name => name.length === 0 ? name : name[0].toUpperCase() + name.slice(1);
function formOf(schema) {
    while (schema?.kind === "sizePrefix" || schema?.kind === "hiddenPrefix") schema = schema.item;
    return schema?.kind === "struct" || schema?.kind === "tuple" ? schema.kind : "value";
}
function variantNames(schema) {
    const names = schema.names, variants = schema.variants;
    if (names === undefined) return [];
    if (!Array.isArray(names) || !Array.isArray(variants) || names.length !== variants.length || new Set(names).size !== names.length ||
        names.some(name => typeof name !== "string" || name.length === 0)) throw new TypeError("Expected one distinct name for each union variant");
    return names;
}
/** The reshaping of a decoded value, or null when the schema holds no named union. */
function presenter(schema) {
    if (schema === null || typeof schema !== "object") return null;
    switch (schema.kind) {
        case "sizePrefix": case "hiddenPrefix": return presenter(schema.item);
        case "option": {
            const inner = presenter(schema.item);
            return inner && (value => value === null ? null : inner(value));
        }
        case "struct": {
            const parts = [];
            for (const pair of Array.isArray(schema.fields) ? schema.fields : []) {
                const inner = Array.isArray(pair) ? presenter(pair[1]) : null;
                if (inner) parts.push([pair[0], inner]);
            }
            if (parts.length === 0) return null;
            return value => {
                for (const [name, inner] of parts) value[name] = inner(value[name]);
                return value;
            };
        }
        case "array": case "sentinelArray": {
            const inner = presenter(schema.item);
            return inner && (value => value.map(inner));
        }
        case "tuple": {
            const inners = (Array.isArray(schema.items) ? schema.items : []).map(presenter);
            if (!inners.some(Boolean)) return null;
            return value => value.map((item, i) => inners[i] ? inners[i](item) : item);
        }
        case "union": {
            const variants = Array.isArray(schema.variants) ? schema.variants.filter(Array.isArray) : [], names = variantNames(schema), byTag = new Map();
            variants.forEach(([tag, item], i) => byTag.set(tag, { kind: names.length > 0 ? kindName(names[i]) : undefined, form: formOf(item), inner: presenter(item) }));
            if (names.length === 0 && ![...byTag.values()].some(variant => variant.inner)) return null;
            return value => {
                const variant = byTag.get(value.tag), inner = variant.inner ? variant.inner(value.value) : value.value;
                if (variant.kind === undefined) return { tag: value.tag, value: inner };
                return variant.form === "struct" ? { __kind: variant.kind, ...inner } : variant.form === "tuple" ? { __kind: variant.kind, fields: inner } : { __kind: variant.kind, value: inner };
            };
        }
        default: return null;
    }
}
const isOption = schema => schema !== null && typeof schema === "object" && schema.kind === "option";

// Discriminators: byte comparisons at fixed offsets and an optional exact length.
function tester(size, parts) {
    return data => {
        if (size !== undefined && data.length !== size) return false;
        for (const { offset, bytes } of parts) {
            if (data.length < offset + bytes.length) return false;
            for (let i = 0; i < bytes.length; i++) if (data[offset + i] !== bytes[i]) return false;
        }
        return true;
    };
}
function keyOf(bytes, offset, length) {
    let key = 0;
    for (let i = Math.min(length, 4) - 1; i >= 0; i--) key = key * 256 + bytes[offset + i];
    return key;
}
/**
 * The first entry, in definition order, that the data matches. Entries are
 * indexed by their leading comparison, so the common case is one map lookup.
 */
function identifierOf(entries) {
    const groups = new Map(), loose = [];
    entries.forEach((entry, index) => {
        const first = entry.parts[0];
        if (first === undefined) { loose.push(index); return; }
        const id = first.offset + ":" + first.bytes.length;
        let group = groups.get(id);
        if (group === undefined) groups.set(id, group = { offset: first.offset, length: first.bytes.length, byKey: new Map() });
        const key = keyOf(first.bytes, 0, first.bytes.length), list = group.byKey.get(key);
        if (list) list.push(index); else group.byKey.set(key, [index]);
    });
    const indexed = [...groups.values()], count = entries.length;
    return data => {
        let best = count;
        for (const group of indexed) {
            if (data.length < group.offset + group.length) continue;
            const list = group.byKey.get(keyOf(data, group.offset, group.length));
            if (list === undefined) continue;
            for (const index of list) {
                if (index >= best) break;
                if (entries[index].test(data)) { best = index; break; }
            }
        }
        for (const index of loose) {
            if (index >= best) break;
            if (entries[index].test(data)) { best = index; break; }
        }
        return best === count ? undefined : entries[best].name;
    };
}
function dataOf(source) {
    if (source instanceof Uint8Array) return source;
    if (source !== null && typeof source === "object") {
        if (source.data instanceof Uint8Array) return source.data;
        if (source.data === undefined) return EMPTY;
    }
    throw new TypeError("Expected bytes, or an object holding them as data");
}

function compileSeeds(spec, what) {
    if (!isRecord(spec)) throw new TypeError("Expected a derived address definition for " + what);
    const program = spec.program === undefined || spec.program === null ? undefined : addressOf(spec.program, what);
    const address = compileArtemisLayout("address");
    const seeds = listOf(spec.seeds, "seeds").map(seed => {
        if (!isRecord(seed)) throw new TypeError("Expected a seed for " + what);
        if (seed.programId === true) return { program: true };
        if (seed.bytes !== undefined) return { bytes: bytesOf(seed.bytes, what) };
        const layout = compileArtemisLayout(seed.type), normalize = normalizer(seed.type), isAddress = seed.type === "address";
        if (seed.name === undefined) return { bytes: layout.encode(normalize ? normalize(seed.value) : seed.value) };
        return { name: nameOf(seed.name, "seed"), layout, normalize, isAddress };
    });
    // The program is the one the caller names, else the one the definition names, else the program in use.
    return (values, programAddress, named) => {
        const target = named ?? program ?? programAddress, list = new Array(seeds.length);
        for (let i = 0; i < seeds.length; i++) {
            const seed = seeds[i];
            if (seed.bytes !== undefined) { list[i] = seed.bytes; continue; }
            if (seed.program) { list[i] = address.encode(target); continue; }
            let value = values === null || values === undefined ? undefined : values[seed.name];
            if (value === undefined || value === null) fail("missing-seed", what + " needs seed " + seed.name);
            if (seed.isAddress) value = addressOf(value, "seed " + seed.name);
            else if (seed.normalize) value = seed.normalize(value);
            list[i] = seed.layout.encode(value);
        }
        return findArtemisProgramAddress({ programAddress: target, seeds: list });
    };
}

function accountValue(call, index) {
    let value = call.accounts[index];
    if (value === BUSY) fail("cycle", call.plan.label + ": default values refer to each other");
    if (value !== UNSET) return value;
    const account = call.plan.accounts[index];
    value = call.input[account.name];
    if (!value && account.resolve) {
        call.accounts[index] = BUSY;
        value = account.resolve(call);
    }
    return call.accounts[index] = value ? value : null;
}
function argumentValue(call, index) {
    let value = call.args[index];
    if (value === BUSY) fail("cycle", call.plan.label + ": default values refer to each other");
    if (value !== UNSET) return value;
    const argument = call.plan.args[index];
    if (argument.fixed) return call.args[index] = argument.value;
    value = call.input[argument.name];
    if (value === undefined && argument.resolve) {
        call.args[index] = BUSY;
        value = argument.resolve(call);
    }
    if (argument.normalize) value = argument.normalize(value);
    return call.args[index] = value;
}

function compileInstruction(program, name, spec, shared) {
    if (!isRecord(spec)) throw new TypeError("Expected a definition for instruction " + name);
    const label = program.name + "." + name;
    const strategy = spec.optionalAccounts ?? program.optionalAccounts;
    if (strategy !== "programId" && strategy !== "omitted") throw new TypeError(label + ": optionalAccounts is programId or omitted");

    const accountIndex = new Map(), argumentIndex = new Map();
    const accounts = listOf(spec.accounts, "accounts").map((account, index) => {
        if (!isRecord(account)) throw new TypeError(label + ": expected an account definition");
        const signer = account.signer ?? false;
        if (signer !== true && signer !== false && signer !== "either") throw new TypeError(label + ": signer is true, false or either");
        const entry = { name: nameOf(account.name, "account"), signer, writable: account.writable === true, optional: account.optional === true, resolve: null };
        if (accountIndex.has(entry.name)) throw new TypeError(label + ": duplicate account " + entry.name);
        accountIndex.set(entry.name, index);
        return entry;
    });
    const args = [], fields = [];
    const declare = (argument, extra) => {
        if (!isRecord(argument)) throw new TypeError(label + ": expected an argument definition");
        const entry = { name: nameOf(argument.name, "argument"), extra, fixed: false, value: undefined, normalize: null, resolve: null, optional: false };
        if (argumentIndex.has(entry.name) || accountIndex.has(entry.name)) throw new TypeError(label + ": duplicate input " + entry.name);
        if (!extra) {
            entry.normalize = normalizer(argument.type);
            entry.optional = isOption(argument.type);
            fields.push([entry.name, argument.type]);
            if (own(argument, "value")) {
                entry.fixed = true;
                entry.value = entry.normalize ? entry.normalize(argument.value) : argument.value;
            }
        }
        argumentIndex.set(entry.name, args.length);
        args.push(entry);
        return entry;
    };
    const argumentSpecs = listOf(spec.args, "arguments"), extraSpecs = listOf(spec.extraArgs, "extra arguments");
    for (const argument of argumentSpecs) declare(argument, false);
    const serialized = args.length;
    for (const argument of extraSpecs) declare(argument, true);
    const layout = compileArtemisLayout({ kind: "struct", fields }, shared.layoutOptions), present = presenter({ kind: "struct", fields });

    // An input that is named only by a default is read from the caller as given.
    const argumentAt = argument => {
        const known = argumentIndex.get(nameOf(argument, "argument"));
        return known !== undefined ? known : argumentIndex.get(declare({ name: argument }, true).name);
    };
    const accountAt = account => {
        const index = accountIndex.get(account);
        if (index === undefined) throw new TypeError(label + ": no account named " + String(account));
        return index;
    };
    const resolverOf = resolver => {
        nameOf(resolver, "resolver");
        return call => {
            const run = own(shared.resolvers, resolver) ? shared.resolvers[resolver] : undefined;
            if (typeof run !== "function") fail("missing-resolver", label + " needs the resolver " + resolver);
            return run(Object.freeze({
                programAddress: call.programAddress,
                account: other => accountValue(call, accountAt(other)),
                argument: other => argumentIndex.has(other) ? argumentValue(call, argumentIndex.get(other)) : call.input[nameOf(other, "argument")]
            }));
        };
    };
    const compileSpec = (value, what) => {
        if (!isRecord(value)) throw new TypeError(label + ": expected a default for " + what);
        if (own(value, "value")) { const constant = value.value; return () => constant; }
        if (own(value, "address")) { const constant = addressOf(value.address, what); return () => constant; }
        if (value.programId === true) return call => call.programAddress;
        if (value.payer === true) return call => call.config?.payer ?? shared.payer;
        if (value.identity === true) return call => call.config?.identity ?? shared.identity;
        if (own(value, "account")) { const index = accountAt(value.account); return call => accountValue(call, index); }
        if (own(value, "arg")) { const index = argumentAt(value.arg); return call => argumentValue(call, index); }
        if (own(value, "bump")) {
            const index = accountAt(value.bump);
            return call => {
                const account = accountValue(call, index);
                if (!Array.isArray(account) || !Number.isInteger(account[1])) fail("not-derived", label + ": " + value.bump + " must be a derived address with its bump");
                return account[1];
            };
        }
        if (own(value, "resolver")) return resolverOf(value.resolver);
        if (own(value, "pda")) {
            const derive = typeof value.pda === "string" ? shared.pda(value.pda) : compileSeeds(value.pda, label);
            const seeds = entriesOf(value.seeds, "seeds").map(([seed, from]) => [seed, compileSpec(from, what)]);
            const target = value.program === undefined ? null : compileSpec(value.program, what);
            return call => {
                const values = {};
                for (const [seed, from] of seeds) values[seed] = from(call);
                return derive(values, call.programAddress, target ? addressOf(target(call), what) : undefined);
            };
        }
        if (own(value, "when")) {
            const condition = value.when;
            if (!isRecord(condition)) throw new TypeError(label + ": expected a condition for " + what);
            const read = own(condition, "account") ? (index => call => accountValue(call, index))(accountAt(condition.account))
                : own(condition, "arg") ? (index => call => argumentValue(call, index))(argumentAt(condition.arg))
                : own(condition, "resolver") ? resolverOf(condition.resolver) : undefined;
            if (read === undefined) throw new TypeError(label + ": a condition names an account, an arg or a resolver");
            const compare = own(condition, "is"), expected = condition.is;
            const then = value.then === undefined ? null : compileSpec(value.then, what), otherwise = value.else === undefined ? null : compileSpec(value.else, what);
            return call => {
                let actual = read(call);
                if (compare && actual !== null && typeof actual === "object") actual = addressOf(actual, what);
                const branch = (compare ? actual === expected : Boolean(actual)) ? then : otherwise;
                return branch ? branch(call) : undefined;
            };
        }
        throw new TypeError(label + ": unknown default for " + what);
    };
    listOf(spec.accounts, "accounts").forEach((account, index) => {
        if (account.default !== undefined) accounts[index].resolve = compileSpec(account.default, account.name);
    });
    argumentSpecs.concat(extraSpecs).forEach((argument, index) => {
        if (argument.default !== undefined && !args[index].fixed) args[index].resolve = compileSpec(argument.default, argument.name);
    });
    const remaining = listOf(spec.remainingAccounts, "remaining accounts").map(entry => {
        if (!isRecord(entry)) throw new TypeError(label + ": expected a remaining accounts definition");
        const signer = entry.signer ?? false;
        if (signer !== true && signer !== false && signer !== "either") throw new TypeError(label + ": signer is true, false or either");
        const read = own(entry, "resolver") ? resolverOf(entry.resolver) : (index => call => argumentValue(call, index))(argumentAt(entry.arg));
        return { read, signer, writable: entry.writable === true, what: own(entry, "resolver") ? entry.resolver : entry.arg };
    });
    const deltas = listOf(spec.byteDeltas, "byte deltas").map(entry => {
        if (!isRecord(entry)) throw new TypeError(label + ": expected a byte delta");
        const from = entry.value;
        const read = typeof from === "number" ? () => from
            : isRecord(from) && own(from, "arg") ? (index => call => Number(argumentValue(call, index)))(argumentAt(from.arg))
            : isRecord(from) && own(from, "account") ? (size => () => size)(shared.accountSize(from.account))
            : isRecord(from) && own(from, "resolver") ? resolverOf(from.resolver) : undefined;
        if (read === undefined) throw new TypeError(label + ": a byte delta is a number, an arg, an account type or a resolver");
        const header = (entry.header ?? !(isRecord(from) && own(from, "resolver"))) ? ACCOUNT_HEADER : 0, sign = entry.subtract === true ? -1 : 1;
        return call => {
            const bytes = Number(read(call));
            if (Number.isNaN(bytes)) fail("missing-argument", label + ": the size of the account data is missing");
            return sign * (bytes + header);
        };
    });

    // What tells this instruction from the others.
    let size;
    const parts = [];
    const fieldPart = field => {
        const index = argumentIndex.get(field), range = own(layout.fieldOffsets, field) ? layout.fieldOffsets[field] : undefined;
        if (index === undefined || !args[index].fixed) throw new TypeError(label + ": discriminator " + String(field) + " is not an argument with a fixed value");
        if (range === undefined) throw new TypeError(label + ": discriminator " + field + " has no fixed position");
        return { offset: range.offset, bytes: layout.encodeField(field, args[index].value) };
    };
    if (spec.discriminators === undefined) {
        for (let i = 0; i < serialized; i++) if (args[i].fixed && own(layout.fieldOffsets, args[i].name) && layout.fieldOffsets[args[i].name] !== undefined) parts.push(fieldPart(args[i].name));
    } else {
        for (const entry of listOf(spec.discriminators, "discriminators")) {
            if (!isRecord(entry)) throw new TypeError(label + ": expected a discriminator");
            if (own(entry, "field")) parts.push(fieldPart(entry.field));
            else if (own(entry, "bytes")) parts.push({ offset: integerOf(entry.offset ?? 0, "discriminator offset"), bytes: bytesOf(entry.bytes, "discriminator") });
            else if (own(entry, "size")) size = integerOf(entry.size, "discriminator size");
            else throw new TypeError(label + ": a discriminator is a field, bytes or a size");
        }
    }
    parts.sort((a, b) => a.offset - b.offset);
    const test = tester(size, parts);
    const required = accounts.filter(account => !account.optional).length;
    const minimum = strategy === "omitted" ? required : accounts.length;
    const plan = { label, accounts, args }, bare = accounts.length === 0 && remaining.length === 0 && deltas.length === 0;

    const metaOf = (what, value, signer, writable) => {
        if (typeof value === "object" && typeof value.role === "number") {
            // An account meta is taken as given, role included.
            return Object.freeze(value.signer ? { address: addressOf(value, what), role: value.role, signer: value.signer } : { address: addressOf(value, what), role: value.role });
        }
        const signs = signer !== false && isSigner(value);
        if (!signs && signer === true) fail("must-sign", label + ": " + what + " signs, so pass a signer or an account meta with a signer role");
        const role = (writable ? 1 : 0) | (signs ? 2 : 0);
        return Object.freeze(signs ? { address: value.address, role, signer: value } : { address: addressOf(value, what), role });
    };
    const build = (input, config) => {
        if (input === undefined || input === null) input = EMPTY_INPUT;
        else if (!isRecord(input)) throw new TypeError(label + ": expected accounts and arguments by name");
        const programAddress = config?.programAddress === undefined || config.programAddress === null ? program.address : addressOf(config.programAddress, "the program address");
        const call = { plan, input, config, programAddress, accounts: new Array(accounts.length).fill(UNSET), args: new Array(args.length).fill(UNSET) };
        const metas = [];
        for (let i = 0; i < accounts.length; i++) {
            const account = accounts[i], value = accountValue(call, i);
            if (value !== null) metas.push(metaOf(account.name, value, account.signer, account.writable));
            else if (!account.optional) fail("missing-account", label + " needs account " + account.name);
            else if (strategy === "programId") metas.push(Object.freeze({ address: programAddress, role: 0 }));
        }
        for (const group of remaining) {
            const list = group.read(call);
            if (list === undefined || list === null) continue;
            if (!Array.isArray(list)) throw new TypeError(label + ": " + group.what + " is a list of accounts");
            for (const value of list) {
                if (!value) fail("missing-account", label + ": " + group.what + " holds an empty entry");
                metas.push(metaOf(group.what, value, group.signer, group.writable));
            }
        }
        const record = {};
        for (let i = 0; i < serialized; i++) {
            const value = argumentValue(call, i);
            if (value === undefined) {
                if (!args[i].optional) fail("missing-argument", label + " needs argument " + args[i].name);
                record[args[i].name] = null;
            } else record[args[i].name] = value;
        }
        const data = layout.encode(record);
        // An instruction that names no accounts carries no account list, as Kit's generated clients build it.
        if (bare) return Object.freeze({ data, programAddress });
        if (deltas.length === 0) return Object.freeze({ accounts: Object.freeze(metas), data, programAddress });
        let byteDelta = 0;
        for (const delta of deltas) byteDelta += delta(call);
        return Object.freeze({ accounts: Object.freeze(metas), byteDelta, data, programAddress });
    };
    const parse = instruction => {
        if (instruction === null || typeof instruction !== "object") throw new TypeError("Expected an instruction");
        const data = dataOf(instruction), given = instruction.accounts ?? [];
        if (!test(data)) fail("not-this-instruction", "The data is not a " + label + " instruction");
        if (!Array.isArray(given) || given.length < minimum) fail("insufficient-accounts", label + " names " + minimum + " accounts and the instruction holds " + (Array.isArray(given) ? given.length : 0));
        const programAddress = instruction.programAddress ?? program.address, named = {};
        let at = 0, spare = given.length - required;
        for (const account of accounts) {
            if (!account.optional) named[account.name] = given[at++];
            else if (strategy === "omitted") named[account.name] = spare > 0 ? (spare--, given[at++]) : undefined;
            else { const meta = given[at++]; named[account.name] = meta?.address === programAddress ? undefined : meta; }
        }
        // Bytes after the last argument are ignored, as the programs themselves ignore them.
        const decoded = layout.read(data, 0, data.length)[0];
        return Object.freeze({ name, programAddress, accounts: Object.freeze(named), data: present ? present(decoded) : decoded, remainingAccounts: Object.freeze(given.slice(at)) });
    };
    build.parse = parse;
    build.matches = source => test(dataOf(source));
    build.dataLayout = layout;
    build.accountNames = Object.freeze(accounts.map(account => account.name));
    return { name, test, parts, build: Object.freeze(build), parse };
}
const EMPTY_INPUT = Object.freeze({});
function integerOf(value, what) {
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError("Invalid " + what);
    return value;
}

// The header and the length of each visited entry are checked even when its
// type is newer than the IDL. Only the requested payload needs a decoder.
function extensionMethods(spec, marker, test, allocationSize, maxSize, options, label) {
    const tail = spec.type.fields?.at(-1);
    const prefix = tail?.[1]?.item, list = prefix?.item, union = list?.item;
    if (tail?.[0] !== "extensions" || !tail[1].remainder || prefix?.kind !== "hiddenPrefix" ||
        prefix.bytes.length !== marker.bytes.length || !marker.bytes.every((byte, i) => prefix.bytes[i] === byte) ||
        !list?.zeroTerminated || union?.kind !== "union" || !union.names ||
        union.variants.some(([, item]) => item.kind !== "sizePrefix" || item.prefix !== "u16")) {
        throw new TypeError(label + ": expected a list of length-prefixed extensions");
    }
    const tags = new Map(variantNames(union).map((name, i) => [kindName(name), union.variants[i][0]]));
    const layout = compileArtemisLayout(list, options), present = presenter(union), normalize = normalizer(list);
    const start = marker.offset + marker.bytes.length, limit = Math.min(list.maxLength, options?.maxItems ?? 65536);
    const sizeForExtensions = extensions => extensions == null ? allocationSize(marker.offset)
        : allocationSize(start + layout.getSizeFromValue(normalize(extensions)));
    const readExtension = (source, kind) => {
        const wanted = tags.get(kind);
        if (wanted === undefined) throw new TypeError(label + ": unknown extension " + String(kind));
        const bytes = dataOf(source), end = bytes.length;
        if (end > maxSize || !test(bytes)) throw new RangeError(label + ": invalid account size or extension marker");
        let at = start, count = 0;
        while (at < end) {
            const tag = bytes[at] | (bytes[at + 1] << 8);
            if (!tag) break;
            if (at + 4 > end) throw new RangeError(label + ": truncated extension header");
            const next = at + 4 + (bytes[at + 2] | (bytes[at + 3] << 8));
            if (next > end || ++count > limit) throw new RangeError(label + ": invalid extension length or count");
            if (tag === wanted) return present(layout.read(bytes, at, next)[0][0]);
            at = next;
        }
        return undefined;
    };
    return { readExtension, sizeForExtensions };
}

function compileAccountType(program, name, spec, shared) {
    if (!isRecord(spec)) throw new TypeError("Expected a definition for account " + name);
    const label = program.name + "." + name;
    const layout = compileArtemisLayout(spec.type, shared.layoutOptions);
    const rules = listOf(spec.discriminators, "discriminators");
    const sizeRule = rules.find(entry => isRecord(entry) && own(entry, "size"));
    const size = spec.size === undefined || spec.size === null ? (sizeRule === undefined ? undefined : integerOf(sizeRule.size, "discriminator size")) : integerOf(spec.size, "account size");
    const parts = layout.getConstants(), where = {};
    for (const entry of rules) {
        if (!isRecord(entry)) throw new TypeError(label + ": expected a discriminator");
        if (own(entry, "field")) {
            const range = own(layout.fieldOffsets, entry.field) ? layout.fieldOffsets[entry.field] : undefined;
            if (range === undefined) throw new TypeError(label + ": discriminator " + String(entry.field) + " has no fixed position");
            const inner = normalizer(fieldType(spec.type, entry.field)), value = inner ? inner(entry.value) : entry.value;
            parts.push({ offset: range.offset, bytes: layout.encodeField(entry.field, value) });
            where[entry.field] = value;
        } else if (own(entry, "bytes")) parts.push({ offset: integerOf(entry.offset ?? 0, "discriminator offset"), bytes: bytesOf(entry.bytes, "discriminator"), raw: true });
        else if (!own(entry, "size") || entry.size !== size) throw new TypeError(label + ": a discriminator is a field, bytes, or the declared size");
    }
    parts.sort((a, b) => a.offset - b.offset);
    const baseTest = tester(sizeRule === undefined ? undefined : size, parts);
    const extension = spec.extension;
    let test = baseTest, marker, reserved;
    if (extension !== undefined) {
        const offset = integerOf(extension.offset, "extension offset");
        reserved = integerOf(extension.reservedSize, "reserved size");
        const bytes = bytesOf(extension.bytes, "extension marker");
        const base = Object.values(layout.fieldOffsets).reduce((end, field) => Math.max(end, field.offset + field.size), 0);
        if (!bytes.length || offset !== base || offset !== size || !sizeRule || reserved < offset + bytes.length || parts.length) {
            throw new TypeError(label + ": invalid extension marker or base size");
        }
        marker = { offset, bytes };
        const extended = tester(undefined, [marker]), last = offset + bytes.length - 1;
        test = data => baseTest(data) || (data.length !== reserved && data[last] === bytes[bytes.length - 1] && extended(data));
    }
    const raw = parts.filter(part => part.raw), shape = presenter(spec.type);
    // Account data is read up to the end of the record. Padding after it is ignored, as Kit's decoders ignore it.
    const reader = Object.freeze({
        fixedSize: size,
        fieldOffsets: layout.fieldOffsets,
        decode(bytes) {
            if (marker && !test(bytes)) throw new RangeError(label + ": invalid base size or extension marker");
            const value = marker ? layout.decode(bytes) : layout.read(bytes, 0, bytes.length)[0];
            return shape ? shape(value) : value;
        },
        readField: (bytes, field, offset, end, options) => layout.readField(bytes, field, offset, end, options),
        encodeField: (field, value) => layout.encodeField(field, value),
        getConstants: () => layout.getConstants()
    });
    const fixed = {}, defaults = {};
    for (const [field, value] of entriesOf(spec.fixed, "fixed fields")) fixed[field] = value;
    for (const [field, value] of entriesOf(spec.defaults, "field defaults")) defaults[field] = value;
    const normalize = normalizer(spec.type);
    const present = (address, account) => account.exists ? account : fail("account-not-found", "No " + label + " account at " + address);
    const decode = source => {
        if (source instanceof Uint8Array) return reader.decode(source);
        if (source === null || typeof source !== "object") throw new TypeError("Expected account data or an account record");
        if (source.exists === false) return source;
        if (!(source.data instanceof Uint8Array)) throw new TypeError("Expected an account record holding bytes");
        return Object.freeze({ ...source, data: reader.decode(source.data) });
    };
    const find = (rpc, options) => {
        const { programAddress, where: wanted, filters, ...rest } = options ?? {};
        const extra = raw.map(part => ({ memcmp: { offset: BigInt(part.offset), bytes: shared.base64().decode(part.bytes), encoding: "base64" } }));
        const address = programAddress === undefined ? program.address : addressOf(programAddress, "the program address");
        const settings = { ...rest, where: { ...where, ...wanted }, filters: extra.concat(filters ?? []) };
        const base = findArtemisProgramAccounts(rpc, address, reader, settings);
        if (!marker) return base;
        // RPC filters are conjunctive. Query each form separately, preserving
        // field projection, and exclude the reserved size before decoding.
        const extended = { ...reader, fixedSize: undefined, getConstants: () => [marker] };
        const more = findArtemisProgramAccounts(rpc, address, extended, settings, reserved);
        return Promise.all([base, more]).then(([plain, extra]) => {
            const byAddress = new Map(plain.map(account => [account.address, account]));
            for (const account of extra) byAddress.set(account.address, account);
            return Object.freeze([...byAddress.values()]);
        });
    };
    const allocationSize = length => {
        const allocated = length === reserved ? length + 2 : length;
        if (allocated > layout.maxSize) throw new RangeError(label + ": padded size exceeds byte limit");
        return allocated;
    };
    const type = Object.freeze({
        name, layout, size: marker ? undefined : size,
        ...(marker && extensionMethods(spec, marker, test, allocationSize, layout.maxSize, shared.layoutOptions, label)),
        matches: source => test(dataOf(source)),
        /** The account data for a record. Fields the definition gives a value, such as a discriminator, are filled in. */
        encode: value => {
            if (!isRecord(value)) throw new TypeError("Expected a record for " + label);
            const full = { ...defaults, ...value, ...fixed };
            const bytes = layout.encode(normalize ? normalize(full) : full);
            if (!marker || bytes.length !== reserved) return bytes;
            const padded = new Uint8Array(allocationSize(bytes.length));
            padded.set(bytes);
            return padded;
        },
        decode,
        fetchMaybe: (rpc, address, config) => fetchArtemisAccount(rpc, address, reader, config),
        fetch: async (rpc, address, config) => present(address, await fetchArtemisAccount(rpc, address, reader, config)),
        fetchAllMaybe: (rpc, addresses, config) => fetchArtemisAccounts(rpc, addresses, reader, config),
        fetchAll: async (rpc, addresses, config) => (await fetchArtemisAccounts(rpc, addresses, reader, config)).map(account => present(account.address, account)),
        find
    });
    return { name, test, parts, type, size: type.size ?? layout.fixedSize };
}
function fieldType(schema, field) {
    const pair = isRecord(schema) && Array.isArray(schema.fields) ? schema.fields.find(entry => Array.isArray(entry) && entry[0] === field) : undefined;
    return pair === undefined ? undefined : pair[1];
}

function compileErrors(errors) {
    const byName = {}, byCode = new Map();
    const list = Array.isArray(errors) ? errors.map(entry => [entry?.name, entry]) : entriesOf(errors, "errors");
    if (list.length > MAX_NAMES) throw new RangeError("Too many errors");
    for (const [name, entry] of list) {
        if (!isRecord(entry) || !Number.isSafeInteger(entry.code) || entry.code < 0) throw new TypeError("Expected a code for error " + String(name));
        const error = Object.freeze({ code: entry.code, name: nameOf(name, "error"), message: typeof entry.message === "string" ? entry.message : "" });
        if (own(byName, error.name) || byCode.has(error.code)) throw new TypeError("Duplicate error " + error.name);
        byName[error.name] = error;
        byCode.set(error.code, error);
    }
    return { byName: Object.freeze(byName), byCode };
}
// Where a failed instruction and its custom code sit in what a node, the Artemis RPC or Kit reports.
function customErrorOf(source, depth) {
    if (source === null || typeof source !== "object" || depth > 4) return undefined;
    const failure = source.InstructionError;
    if (Array.isArray(failure) && failure.length === 2 && failure[1] !== null && typeof failure[1] === "object" && own(failure[1], "Custom")) {
        return { index: Number(failure[0]), code: Number(failure[1].Custom) };
    }
    const context = source.context;
    if (context !== null && typeof context === "object" && context.code !== undefined && context.index !== undefined) {
        return { index: Number(context.index), code: Number(context.code) };
    }
    for (const key of ["err", "data", "value", "meta", "cause"]) {
        const found = own(source, key) || key === "cause" ? customErrorOf(source[key], depth + 1) : undefined;
        if (found !== undefined) return found;
    }
    return undefined;
}

/**
 * A program client from a definition. Nothing is generated: instruction and
 * account layouts are compiled here, once.
 */
function defineArtemisProgram(definition, options) {
    if (!isRecord(definition)) throw new TypeError("Expected a program definition");
    if (options !== undefined && !isRecord(options)) throw new TypeError("Expected an options object");
    const program = { name: nameOf(definition.name ?? "program", "program"), address: addressOf(definition.address, "the program"), optionalAccounts: definition.optionalAccounts ?? "programId" };
    compileArtemisLayout("address").encode(program.address);
    let base64;
    const pdaSpecs = entriesOf(definition.pdas, "derived addresses"), derivations = new Map();
    for (const [name, spec] of pdaSpecs) derivations.set(name, compileSeeds(spec, program.name + "." + name));
    const accountSpecs = entriesOf(definition.accounts, "accounts");
    const shared = {
        layoutOptions: options?.layoutOptions,
        resolvers: isRecord(options?.resolvers) ? options.resolvers : {},
        payer: options?.payer,
        identity: options?.identity,
        base64: () => base64 ??= createArtemisTextCodec("base64"),
        pda: name => derivations.get(name) ?? (() => { throw new TypeError(program.name + ": no derived address named " + String(name)); })(),
        accountSize: name => {
            const type = accountTypes.find(entry => entry.name === name);
            if (type === undefined || type.size === undefined) throw new TypeError(program.name + ": account type " + String(name) + " has no fixed size");
            return type.size;
        }
    };
    const accountTypes = accountSpecs.map(([name, spec]) => compileAccountType(program, name, spec, shared));
    const instructionList = entriesOf(definition.instructions, "instructions").map(([name, spec]) => compileInstruction(program, name, spec, shared));
    const errors = compileErrors(definition.errors);

    const instructions = {}, parsers = new Map(), accounts = {}, pdas = {};
    for (const instruction of instructionList) { instructions[instruction.name] = instruction.build; parsers.set(instruction.name, instruction.parse); }
    for (const type of accountTypes) accounts[type.name] = type.type;
    for (const [name] of pdaSpecs) {
        const derive = derivations.get(name);
        pdas[name] = (seeds, config) => derive(seeds, program.address, config?.programAddress === undefined || config.programAddress === null ? undefined : addressOf(config.programAddress, "the program address"));
    }
    const whichInstruction = identifierOf(instructionList), whichAccount = identifierOf(accountTypes);
    const getError = code => errors.byCode.get(typeof code === "bigint" ? Number(code) : code);
    return Object.freeze({
        name: program.name,
        address: program.address,
        instructions: Object.freeze(instructions),
        accounts: Object.freeze(accounts),
        pdas: Object.freeze(pdas),
        errors: errors.byName,
        /** The name of the instruction this data belongs to, or undefined. */
        identifyInstruction: source => whichInstruction(dataOf(source)),
        /** The instruction's name, its accounts by name and its decoded arguments. */
        parseInstruction: instruction => {
            const name = whichInstruction(dataOf(instruction));
            if (name === undefined) fail("unknown-instruction", "The data matches no " + program.name + " instruction");
            return parsers.get(name)(instruction);
        },
        /** The name of the account type this data belongs to, or undefined. */
        identifyAccount: source => whichAccount(dataOf(source)),
        getError,
        /**
         * The program error behind a failed transaction: the `err` a node
         * reports, a simulation or status holding one, or an error thrown by
         * the Artemis RPC or by Kit. With the transaction message, the failed
         * instruction must be one of this program's.
         */
        findError: (source, message) => {
            const found = customErrorOf(source, 0);
            if (found === undefined || !Number.isSafeInteger(found.index) || !Number.isSafeInteger(found.code)) return undefined;
            if (message !== undefined && message !== null && message.instructions?.[found.index]?.programAddress !== program.address) return undefined;
            const known = errors.byCode.get(found.code);
            return known === undefined ? undefined : Object.freeze({ ...known, instructionIndex: found.index });
        }
    });
}

module.exports = { defineArtemisProgram, ArtemisProgramError };

"use strict";

const { compileArtemisLayout } = require("./binary-core.js");
const { createArtemisTextCodec } = require("./text-core.js");
const { defineArtemisProgram } = require("./programs-core.js");

// Reads a Codama IDL, the JSON description a program publishes, into a program
// definition. Kit's clients are generated from the same file ahead of time;
// here it is interpreted when the program starts, so a client needs the IDL
// and nothing else. A node this reader cannot express is refused by name and
// path, never approximated.

const NUMBERS = new Set(["u8", "i8", "u16", "i16", "u32", "i32", "u64", "i64", "u128", "i128", "f32", "f64", "shortU16"]);
const PREFIXES = new Set(["u8", "u16", "u32", "u64", "shortU16"]), TAGS = new Set(["u8", "u16", "u32"]);
const PREFIX_LIMIT = { u8: 255, u16: 65535, shortU16: 65535 };
const NUMBER_WRAPPERS = new Set(["amountTypeNode", "dateTimeTypeNode", "solAmountTypeNode"]);
const own = (object, name) => Object.prototype.hasOwnProperty.call(object, name);
const isNode = (node, kind) => node !== null && typeof node === "object" && node.kind === kind;

class ArtemisCodamaError extends Error {
    constructor(path, message) {
        super(message + " at " + path);
        this.name = "ArtemisCodamaError";
        this.path = path;
    }
}
const refuse = (path, message) => { throw new ArtemisCodamaError(path, message); };
const kindOf = node => node !== null && typeof node === "object" && typeof node.kind === "string" ? node.kind : typeof node;
const list = value => Array.isArray(value) ? value : [];

function numberOf(node, path, scalar = false) {
    while (node !== null && typeof node === "object" && NUMBER_WRAPPERS.has(node.kind)) node = node.number;
    if (!isNode(node, "numberTypeNode") || !NUMBERS.has(node.format)) refuse(path, "Expected a number type, found " + kindOf(node));
    if (node.endian === "be" && node.format !== "u8" && node.format !== "i8") {
        if (!scalar || node.format === "shortU16") refuse(path, "Expected a little-endian prefix");
        return { kind: "bigEndian", item: node.format };
    }
    return node.format;
}
function prefixOf(node, path) {
    const format = numberOf(node, path);
    if (!PREFIXES.has(format)) refuse(path, "A length cannot be written as " + format);
    return format;
}
function tagOf(node, path) {
    const format = numberOf(node, path);
    if (!TAGS.has(format)) refuse(path, "A tag cannot be written as " + format);
    return format;
}
const within = (limit, prefix) => Math.min(limit, PREFIX_LIMIT[prefix] ?? limit);

function reader(root, options) {
    if (!isNode(root, "rootNode") || root.standard !== "codama" || !isNode(root.program, "programNode")) throw new TypeError("Expected a Codama root node");
    const programs = [root.program, ...list(root.additionalPrograms)];
    const wanted = options?.program;
    const program = wanted === undefined ? root.program : programs.find(entry => isNode(entry, "programNode") && entry.name === wanted);
    if (program === undefined) throw new TypeError("The IDL holds no program named " + String(wanted));
    const hex = createArtemisTextCodec("hex"), base58 = createArtemisTextCodec("base58"), base64 = createArtemisTextCodec("base64");
    const programOf = (link, path) => {
        if (link === undefined || link === null) return program;
        const found = programs.find(entry => isNode(entry, "programNode") && entry.name === (typeof link === "string" ? link : link.name));
        return found ?? refuse(path, "The IDL holds no program named " + String(link?.name ?? link));
    };
    const linked = (group, link, path) => {
        const from = programOf(link.program, path), found = list(from[group]).find(entry => entry?.name === link.name);
        return [found ?? refuse(path, "Nothing named " + String(link.name) + " in " + from.name + "." + group), from];
    };
    const resolving = [];
    const token2022 = program.publicKey === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

    // The innermost string or bytes type behind links, for the wrappers that give it a length.
    const textOf = (node, path) => {
        while (isNode(node, "definedTypeLinkNode")) node = linked("definedTypes", node, path)[0].type;
        if (isNode(node, "bytesTypeNode")) return "bytes";
        if (isNode(node, "stringTypeNode")) {
            if (node.encoding !== undefined && node.encoding !== "utf8") refuse(path, "Text encoded as " + node.encoding + " is not supported");
            return "utf8";
        }
        return refuse(path, "Only text and bytes can be given a length here, found " + kindOf(node));
    };
    const extentOf = (count, limit, path) => {
        if (isNode(count, "fixedCountNode")) return { length: count.value };
        if (isNode(count, "remainderCountNode")) return { maxLength: limit, remainder: true };
        if (isNode(count, "prefixedCountNode")) {
            const prefix = prefixOf(count.prefix, path);
            return prefix === "u32" ? { maxLength: within(limit, prefix) } : { maxLength: within(limit, prefix), prefix };
        }
        return refuse(path, "Unknown count " + kindOf(count));
    };
    const constantOf = (node, limit, path) => {
        if (!isNode(node, "constantValueNode")) refuse(path, "Expected a constant, found " + kindOf(node));
        let type = node.type, padding = 0;
        if (isNode(type, "preOffsetTypeNode") && type.strategy === "padded") {
            padding = type.offset;
            if (!Number.isSafeInteger(padding) || padding < 0 || padding > 65536) refuse(path, "Invalid constant padding");
            type = type.type;
        }
        const bytes = compileArtemisLayout(typeOf(type, limit, path)).encode(valueOf(node.value, path));
        if (!padding) return bytes;
        const out = new Uint8Array(padding + bytes.length);
        out.set(bytes, padding);
        return out;
    };
    function valueOf(node, path) {
        switch (kindOf(node)) {
            case "numberValueNode": return node.number;
            case "stringValueNode": return node.string;
            case "booleanValueNode": return node.boolean;
            case "publicKeyValueNode": return node.publicKey;
            case "noneValueNode": return null;
            case "someValueNode": return valueOf(node.value, path);
            case "bytesValueNode":
                if (node.encoding === "base16") return hex.encode(node.data);
                if (node.encoding === "base58") return base58.encode(node.data);
                if (node.encoding === "base64") return base64.encode(node.data);
                if (node.encoding === "utf8") return createArtemisTextCodec("utf8").encode(node.data);
                return refuse(path, "Bytes encoded as " + String(node.encoding) + " are not supported");
            case "constantValueNode": return constantOf(node, 4096, path);
            case "arrayValueNode": case "tupleValueNode": return list(node.items).map((item, i) => valueOf(item, path + "[" + i + "]"));
            case "structValueNode": {
                const out = {};
                for (const field of list(node.fields)) Object.defineProperty(out, field.name, { value: valueOf(field.value, path + "." + field.name), enumerable: true, writable: true, configurable: true });
                return out;
            }
            case "enumValueNode":
                if (node.value !== undefined) refuse(path, "Enum values with a payload are not supported");
                return node.variant;
            default: return refuse(path, "Unsupported value " + kindOf(node));
        }
    }
    function structOf(node, limit, path) {
        const fields = [];
        for (const field of list(node.fields)) {
            const at = path + "." + field.name;
            let type = field.type, before = [], after = [];
            // Hidden constants around a field become constants beside it; the record keeps the field alone.
            while (isNode(type, "hiddenPrefixTypeNode") || isNode(type, "hiddenSuffixTypeNode")) {
                if (type.kind === "hiddenPrefixTypeNode") before = before.concat(list(type.prefix)); else after = list(type.suffix).concat(after);
                type = type.type;
            }
            before.forEach((constant, i) => fields.push([field.name + "$before" + i, { kind: "constant", bytes: constantOf(constant, limit, at) }]));
            fields.push([field.name, typeOf(type, limit, at)]);
            after.forEach((constant, i) => fields.push([field.name + "$after" + i, { kind: "constant", bytes: constantOf(constant, limit, at) }]));
        }
        return { kind: "struct", fields };
    }
    function typeOf(node, limit, path) {
        switch (kindOf(node)) {
            case "numberTypeNode": case "amountTypeNode": case "dateTimeTypeNode": case "solAmountTypeNode": return numberOf(node, path, true);
            case "publicKeyTypeNode": return "address";
            case "booleanTypeNode":
                if (node.size !== undefined && numberOf(node.size, path) !== "u8") refuse(path, "A boolean wider than one byte is not supported");
                return "bool";
            case "stringTypeNode": case "bytesTypeNode": return { kind: textOf(node, path), maxLength: limit, remainder: true };
            case "hiddenPrefixTypeNode": {
                const constants = list(node.prefix);
                if (constants.length !== 1) refuse(path, "Expected one hidden prefix");
                return { kind: "hiddenPrefix", bytes: constantOf(constants[0], limit, path), item: typeOf(node.type, limit, path) };
            }
            case "sizePrefixTypeNode": {
                const prefix = prefixOf(node.prefix, path);
                if (isNode(node.type, "structTypeNode") || isNode(node.type, "tupleTypeNode")) {
                    return { kind: "sizePrefix", prefix, maxLength: within(limit, prefix), item: typeOf(node.type, limit, path) };
                }
                const kind = textOf(node.type, path);
                return prefix === "u32" ? { kind, maxLength: within(limit, prefix) } : { kind, maxLength: within(limit, prefix), prefix };
            }
            case "fixedSizeTypeNode": return { kind: textOf(node.type, path), length: node.size };
            case "optionTypeNode": {
                const tag = node.prefix === undefined ? "u8" : tagOf(node.prefix, path), out = { kind: "option", item: typeOf(node.item, limit, path) };
                if (tag !== "u8") out.tag = tag;
                if (node.fixed === true) { out.tag = tag; out.fixed = true; }
                return out;
            }
            case "remainderOptionTypeNode": return { kind: "option", item: typeOf(node.item, limit, path), remainder: true };
            case "zeroableOptionTypeNode":
                if (node.zeroValue !== undefined) return {
                    kind: "option", item: typeOf(node.item, limit, path), tag: "none",
                    noneValue: constantOf(node.zeroValue, limit, path)
                };
                return { kind: "option", item: typeOf(node.item, limit, path), tag: "none" };
            case "arrayTypeNode": return { kind: "array", item: typeOf(node.item, limit, path), ...extentOf(node.count, limit, path) };
            case "setTypeNode": {
                const extent = extentOf(node.count, limit, path);
                if (own(extent, "length") || own(extent, "remainder")) refuse(path, "A set needs a count prefix");
                return { kind: "set", item: typeOf(node.item, limit, path), ...extent };
            }
            case "mapTypeNode": {
                const extent = extentOf(node.count, limit, path);
                if (own(extent, "length") || own(extent, "remainder")) refuse(path, "A map needs a count prefix");
                const map = { kind: "map", key: typeOf(node.key, limit, path), value: typeOf(node.value, limit, path), ...extent };
                if (token2022 && resolving.includes(program.name + ".extension")) map.order = "insertion";
                return map;
            }
            case "tupleTypeNode": return { kind: "tuple", items: list(node.items).map((item, i) => typeOf(item, limit, path + "[" + i + "]")) };
            case "structTypeNode": return structOf(node, limit, path);
            case "enumTypeNode": {
                const variants = list(node.variants), tag = node.size === undefined ? "u8" : tagOf(node.size, path);
                variants.forEach((variant, i) => { if (variant.discriminator !== undefined && variant.discriminator !== i) refuse(path, "Enum variants numbered out of order are not supported"); });
                if (variants.every(variant => isNode(variant, "enumEmptyVariantTypeNode"))) {
                    const names = variants.map(variant => variant.name);
                    return tag === "u8" ? { kind: "enum", variants: names } : { kind: "enum", variants: names, tag };
                }
                // Variants that carry data keep their names, so values read as { __kind: "Name", ... }.
                const cases = variants.map((variant, i) => [i,
                    isNode(variant, "enumStructVariantTypeNode") ? typeOf(variant.struct, limit, path + "." + variant.name)
                        : isNode(variant, "enumTupleVariantTypeNode") ? typeOf(variant.tuple, limit, path + "." + variant.name)
                        : { kind: "struct", fields: [] }]);
                const names = variants.map(variant => variant.name);
                return tag === "u8" ? { kind: "union", variants: cases, names } : { kind: "union", variants: cases, names, tag };
            }
            case "sentinelTypeNode": {
                if (!isNode(node.type, "arrayTypeNode") || !isNode(node.type.count, "remainderCountNode")) refuse(path, "A sentinel is supported after an array only");
                return { kind: "sentinelArray", item: typeOf(node.type.item, limit, path), sentinel: constantOf(node.sentinel, limit, path), maxLength: limit };
            }
            case "definedTypeLinkNode": {
                const [found, from] = linked("definedTypes", node, path), id = from.name + "." + found.name;
                if (resolving.includes(id)) refuse(path, "A type that contains itself is not supported");
                resolving.push(id);
                try { return typeOf(found.type, limit, path + "<" + found.name + ">"); } finally { resolving.pop(); }
            }
            default: return refuse(path, "Unsupported type " + kindOf(node));
        }
    }
    function pdaOf(node, from, path) {
        const out = { seeds: list(node.seeds).map((seed, i) => {
            const at = path + ".seeds[" + i + "]";
            if (isNode(seed, "variablePdaSeedNode")) return { name: seed.name, type: seedTypeOf(seed.type, at) };
            if (!isNode(seed, "constantPdaSeedNode")) refuse(at, "Unknown seed " + kindOf(seed));
            if (isNode(seed.value, "programIdValueNode")) return { programId: true };
            return { bytes: compileArtemisLayout(seedTypeOf(seed.type, at)).encode(valueOf(seed.value, at)) };
        }) };
        if (typeof node.programId === "string") out.program = node.programId;
        else if (from !== program) out.program = from.publicKey;
        return out;
    }
    // A seed is at most 32 bytes, and bare text is written without a length.
    const seedTypeOf = (type, path) => typeOf(type, 32, path);
    function defaultOf(node, path) {
        switch (kindOf(node)) {
            case "publicKeyValueNode": return { address: node.publicKey };
            case "programIdValueNode": return { programId: true };
            case "programLinkNode": return { address: programOf(node, path).publicKey };
            case "payerValueNode": return { payer: true };
            case "identityValueNode": return { identity: true };
            case "accountValueNode": return { account: node.name };
            case "argumentValueNode": return { arg: node.name };
            case "accountBumpValueNode": return { bump: node.name };
            case "resolverValueNode": return { resolver: node.name };
            case "pdaValueNode": {
                const [pda, from] = isNode(node.pda, "pdaLinkNode") ? linked("pdas", node.pda, path) : [node.pda, program];
                if (!isNode(pda, "pdaNode")) refuse(path, "Expected a derived address, found " + kindOf(pda));
                const seeds = {};
                for (const seed of list(node.seeds)) Object.defineProperty(seeds, seed.name, { value: defaultOf(seed.value, path + "." + seed.name), enumerable: true, writable: true, configurable: true });
                // A derived address of this program is named; one from elsewhere is carried whole.
                const out = { pda: isNode(node.pda, "pdaLinkNode") && from === program ? pda.name : pdaOf(pda, from, path), seeds };
                if (node.programId !== undefined) out.program = defaultOf(node.programId, path);
                return out;
            }
            case "conditionalValueNode": {
                const condition = isNode(node.condition, "accountValueNode") ? { account: node.condition.name }
                    : isNode(node.condition, "argumentValueNode") ? { arg: node.condition.name }
                    : isNode(node.condition, "resolverValueNode") ? { resolver: node.condition.name }
                    : refuse(path, "Unknown condition " + kindOf(node.condition));
                if (node.value !== undefined) condition.is = valueOf(node.value, path);
                const out = { when: condition };
                if (node.ifTrue !== undefined) out.then = defaultOf(node.ifTrue, path);
                if (node.ifFalse !== undefined) out.else = defaultOf(node.ifFalse, path);
                return out;
            }
            default: return { value: valueOf(node, path) };
        }
    }
    function instructionOf(node, limit, path) {
        const out = {};
        if (node.optionalAccountStrategy === "omitted") out.optionalAccounts = "omitted";
        // Codama resolves the signer flag through defaults before it renders a client: an account
        // that falls back to an address cannot be required to sign, and one that falls back to
        // another account signs only when both do.
        const signers = new Map();
        const signerOf = account => {
            if (signers.has(account.name)) return signers.get(account.name);
            signers.set(account.name, account.isSigner);
            let signer = account.isSigner;
            const value = account.defaultValue;
            if (isNode(value, "accountValueNode")) {
                const other = list(node.accounts).find(entry => entry.name === value.name);
                const theirs = other === undefined ? false : signerOf(other);
                signer = account.isSigner === false && theirs === false ? false : account.isSigner === true && theirs === true ? true : "either";
            } else if (isNode(value, "publicKeyValueNode") || isNode(value, "programLinkNode") || isNode(value, "programIdValueNode") || isNode(value, "pdaValueNode")) {
                signer = account.isSigner === false ? false : "either";
            }
            signers.set(account.name, signer);
            return signer;
        };
        out.accounts = list(node.accounts).map(account => {
            const entry = { name: account.name }, signer = signerOf(account);
            if (signer === true || signer === "either") entry.signer = signer;
            if (account.isWritable === true) entry.writable = true;
            if (account.isOptional === true) entry.optional = true;
            if (account.defaultValue !== undefined) entry.default = defaultOf(account.defaultValue, path + ".accounts." + account.name);
            return entry;
        });
        const argumentOf = extra => argument => {
            const at = path + ".arguments." + argument.name, entry = { name: argument.name };
            if (!extra) entry.type = typeOf(argument.type, limit, at);
            if (argument.defaultValue !== undefined) {
                if (argument.defaultValueStrategy === "omitted" && !extra) entry.value = valueOf(argument.defaultValue, at);
                else entry.default = defaultOf(argument.defaultValue, at);
            }
            return entry;
        };
        out.args = list(node.arguments).map(argumentOf(false));
        if (list(node.extraArguments).length > 0) out.extraArgs = node.extraArguments.map(argumentOf(true));
        if (list(node.remainingAccounts).length > 0) {
            out.remainingAccounts = node.remainingAccounts.map(group => {
                const entry = isNode(group.value, "argumentValueNode") ? { arg: group.value.name }
                    : isNode(group.value, "resolverValueNode") ? { resolver: group.value.name }
                    : refuse(path + ".remainingAccounts", "Unknown source " + kindOf(group.value));
                if (group.isSigner === true || group.isSigner === "either") entry.signer = group.isSigner;
                if (group.isWritable === true) entry.writable = true;
                return entry;
            });
        }
        out.discriminators = list(node.discriminators).map(rule => {
            if (isNode(rule, "fieldDiscriminatorNode")) return { field: rule.name };
            if (isNode(rule, "sizeDiscriminatorNode")) return { size: rule.size };
            if (isNode(rule, "constantDiscriminatorNode")) return { bytes: constantOf(rule.constant, limit, path + ".discriminators"), offset: rule.offset ?? 0 };
            return refuse(path + ".discriminators", "Unknown discriminator " + kindOf(rule));
        });
        if (list(node.byteDeltas).length > 0) {
            out.byteDeltas = node.byteDeltas.map(delta => {
                const from = delta.value;
                const entry = { value: isNode(from, "numberValueNode") ? from.number
                    : isNode(from, "argumentValueNode") ? { arg: from.name }
                    : isNode(from, "accountLinkNode") ? { account: from.name }
                    : isNode(from, "resolverValueNode") ? { resolver: from.name }
                    : refuse(path + ".byteDeltas", "Unknown size " + kindOf(from)) };
                if (delta.withHeader === false) entry.header = false;
                else if (delta.withHeader === true && isNode(from, "resolverValueNode")) entry.header = true;
                if (delta.subtract === true) entry.subtract = true;
                return entry;
            });
        }
        return out;
    }
    function accountOf(node, limit, path) {
        let data = node.data;
        while (isNode(data, "definedTypeLinkNode")) data = linked("definedTypes", data, path)[0].type;
        if (!isNode(data, "structTypeNode")) refuse(path, "Expected account data to be a struct, found " + kindOf(data));
        const out = { type: structOf(data, limit, path) };
        if (typeof node.size === "number") out.size = node.size;
        const rules = list(node.discriminators).map(rule => {
            if (isNode(rule, "sizeDiscriminatorNode")) return { size: rule.size };
            if (isNode(rule, "constantDiscriminatorNode")) return { bytes: constantOf(rule.constant, limit, path + ".discriminators"), offset: rule.offset ?? 0 };
            if (!isNode(rule, "fieldDiscriminatorNode")) refuse(path + ".discriminators", "Unknown discriminator " + kindOf(rule));
            const field = list(data.fields).find(entry => entry.name === rule.name);
            if (field === undefined || field.defaultValue === undefined) refuse(path + ".discriminators", "Field " + String(rule.name) + " has no value to compare");
            return { field: rule.name, value: valueOf(field.defaultValue, path + "." + rule.name) };
        });
        if (rules.length > 0) out.discriminators = rules;
        // The IDL lists only unextended sizes. The program reserves 355 for
        // multisig and treats a zero extension tag as the start of free space.
        if (token2022 && (node.name === "mint" || node.name === "token")) {
            const [name, tail] = out.type.fields.at(-1) ?? [];
            const prefix = tail?.item, array = prefix?.item;
            const mint = node.name === "mint", size = mint ? 82 : 165;
            if (name !== "extensions" || tail.kind !== "option" || !tail.remainder ||
                prefix?.kind !== "hiddenPrefix" || prefix.bytes.length !== 166 - size ||
                prefix.bytes.at(-1) !== (mint ? 1 : 2) || array?.kind !== "array" || !array.remainder ||
                array.item?.kind !== "union" || array.item.tag !== "u16" || array.item.names[0] !== "uninitialized" ||
                rules.length !== 1 || rules[0].size !== size) refuse(path, "Unrecognized Token-2022 account layout");
            array.zeroTerminated = true;
            array.item.names.shift();
            array.item.variants.shift();
            out.extension = { offset: size, bytes: prefix.bytes, reservedSize: 355 };
        }
        // Fields with a value of their own, such as a discriminator, are filled in when a record is
        // encoded: always when the IDL omits them from the input, otherwise when the record leaves them out.
        const fixed = {}, defaults = {};
        for (const field of list(data.fields)) {
            if (field.defaultValue === undefined) continue;
            Object.defineProperty(field.defaultValueStrategy === "omitted" ? fixed : defaults, field.name,
                { value: valueOf(field.defaultValue, path + "." + field.name), enumerable: true, writable: true, configurable: true });
        }
        if (Object.keys(fixed).length > 0) out.fixed = fixed;
        if (Object.keys(defaults).length > 0) out.defaults = defaults;
        if (isNode(node.pda, "pdaLinkNode")) out.pda = node.pda.name;
        return out;
    }

    const limit = options?.maxLength ?? 4096, accountLimit = options?.maxAccountLength ?? 65536;
    for (const value of [limit, accountLimit]) if (!Number.isSafeInteger(value) || value < 1) throw new RangeError("Expected a positive length limit");
    const skip = options?.skipUnsupported === true, unsupported = [];
    const collect = (group, nodes, convert) => {
        const out = {};
        for (const node of list(nodes)) {
            const path = program.name + "." + group + "." + String(node?.name);
            try {
                Object.defineProperty(out, node.name, { value: convert(node, path), enumerable: true, writable: true, configurable: true });
            } catch (error) {
                if (!skip || !(error instanceof ArtemisCodamaError)) throw error;
                unsupported.push({ group, name: node.name, path: error.path, reason: error.message });
            }
        }
        return out;
    };
    const definition = {
        name: program.name,
        address: program.publicKey,
        instructions: collect("instructions", program.instructions, (node, path) => instructionOf(node, limit, path)),
        accounts: collect("accounts", program.accounts, (node, path) => accountOf(node, accountLimit, path)),
        pdas: collect("pdas", program.pdas, (node, path) => pdaOf(node, program, path)),
        errors: collect("errors", program.errors, node => ({ code: node.code, message: node.message }))
    };
    if (skip) definition.unsupported = unsupported;
    return definition;
}

/**
 * The program definition a Codama IDL describes: plain data that
 * defineArtemisProgram accepts and that can be stored or inspected.
 */
function artemisProgramDefinitionFromCodama(root, options) {
    if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("Expected an options object");
    return reader(root, options);
}

/** A program client straight from a Codama IDL. */
function artemisProgramFromCodama(root, options) {
    return defineArtemisProgram(artemisProgramDefinitionFromCodama(root, options), options);
}

module.exports = { artemisProgramDefinitionFromCodama, artemisProgramFromCodama, ArtemisCodamaError };

"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { compileArtemisLayout: compile } = require("./binary-core.js");

test("hidden field names never read a property of the input", () => {
    const value = { n: 2, body: Uint8Array.of(5, 6),
        get tag() { throw new Error("read a constant"); },
        get gap() { throw new Error("read padding"); } };
    for (const extent of [{ length: 2 }, { countFrom: "n", maxLength: 8 }, { maxLength: 8, remainder: true }]) {
        const layout = compile({ kind: "struct", fields: [
            ["n", "u8"], ["tag", { kind: "constant", bytes: Uint8Array.of(7) }],
            ["gap", { kind: "padding", length: 1 }], ["body", { kind: "bytes", ...extent }]
        ] });
        const expected = Uint8Array.of(2, 7, 0, 5, 6);
        assert.deepEqual(layout.encode(value), expected);
        const out = new Uint8Array(7).fill(9);
        assert.equal(layout.write(value, out, 1), 6);
        assert.deepEqual(out, Uint8Array.of(9, ...expected, 9));
    }
});

// An independent encoder built from plain arrays and BigInt arithmetic. It
// uses no DataView and none of the engine's helpers, and it states what each
// form puts on the wire.
const widths = { u8: 1, u16: 2, u32: 4, u64: 8 };
function le(value, width) {
    const out = [];
    let rest = BigInt.asUintN(width * 8, BigInt(value));
    for (let i = 0; i < width; i++) { out.push(Number(rest & 255n)); rest >>= 8n; }
    return out;
}
function short(n) {
    const out = [];
    while (n >= 128) { out.push((n & 127) | 128); n = Math.floor(n / 128); }
    out.push(n);
    return out;
}
const count = (prefix, n) => prefix === "shortU16" ? short(n) : le(n, widths[prefix]);
const text = value => Array.from(new TextEncoder().encode(value));
// Base58 by long division, unrelated to the table-driven address codec.
const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes) {
    let n = 0n, out = "", zeros = 0;
    for (const b of bytes) n = (n << 8n) | BigInt(b);
    for (; n > 0n; n /= 58n) out = alphabet[Number(n % 58n)] + out;
    while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
    return "1".repeat(zeros) + out;
}
function unbase58(value) {
    let n = 0n;
    for (const ch of value) n = n * 58n + BigInt(alphabet.indexOf(ch));
    return le(n, 32).reverse();
}
const zeros = n => new Array(n).fill(0);
function widthOf(schema) {
    if (typeof schema === "string") return schema === "bool" ? 1 : schema === "address" ? 32 : Number(schema.slice(1)) / 8;
    switch (schema.kind) {
    case "bytes": case "utf8": case "padding": return schema.length;
    case "constant": return schema.bytes.length;
    case "enum": return widths[schema.tag ?? "u8"];
    case "option": return (schema.tag === "none" ? 0 : widths[schema.tag ?? "u8"]) + widthOf(schema.item);
    case "array": return schema.length * widthOf(schema.item);
    case "tuple": return schema.items.reduce((sum, item) => sum + widthOf(item), 0);
    case "struct": return schema.fields.reduce((sum, [, shape]) => sum + widthOf(shape), 0);
    }
    throw new Error("no fixed width");
}
function reference(schema, value) {
    if (typeof schema === "string") {
        if (schema === "bool") return [value ? 1 : 0];
        if (schema === "shortU16") return short(value);
        if (schema === "address") return unbase58(value);
        return le(value, Number(schema.slice(1)) / 8);
    }
    const sized = body => schema.length !== undefined || schema.remainder ? body
        : [...count(schema.prefix ?? "u32", schema.kind === "array" ? value.length : body.length), ...body];
    switch (schema.kind) {
    case "bytes": return sized(Array.from(value));
    case "utf8": {
        const body = text(value);
        return schema.length !== undefined ? [...body, ...zeros(schema.length - body.length)] : sized(body);
    }
    case "option": {
        if (schema.remainder) return value === null ? [] : reference(schema.item, value);
        const tag = schema.tag === "none" ? [] : le(value === null ? 0 : 1, widths[schema.tag ?? "u8"]);
        if (value !== null) return [...tag, ...reference(schema.item, value)];
        return schema.tag === "none" || schema.fixed ? [...tag, ...zeros(widthOf(schema.item))] : tag;
    }
    case "array": return sized(value.flatMap(item => reference(schema.item, item)));
    case "union": return [...le(value.tag, widths[schema.tag ?? "u8"]),
        ...reference(new Map(schema.variants).get(value.tag), value.value)];
    case "enum": return le(schema.variants.indexOf(value), widths[schema.tag ?? "u8"]);
    case "tuple": return schema.items.flatMap((item, i) => reference(item, value[i]));
    case "constant": return Array.from(schema.bytes);
    case "padding": return zeros(schema.length);
    case "struct": return schema.fields.flatMap(([name, shape]) => reference(shape, value[name]));
    }
    throw new Error("unsupported reference schema");
}

function generator(seed) {
    let state = seed >>> 0;
    const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
    const int = n => Math.floor(next() * n);
    const pick = list => list[int(list.length)];
    const bytes = (n, first) => Uint8Array.from({ length: n }, (_, i) => i === 0 && first ? 1 + int(255) : int(256));
    const glyphs = ["a", "Z", "7", " ", "é", "π", "€", "😀"];
    const string = max => {
        let out = "";
        for (let room = int(max + 1); ;) {
            const glyph = pick(glyphs), cost = new TextEncoder().encode(glyph).length;
            if (cost > room) return out;
            out += glyph; room -= cost;
        }
    };
    // Some keys start with zero bytes, which Base58 writes as leading "1" digits.
    const address = solid => {
        const key = bytes(32, solid);
        for (let zero = solid || int(4) ? 0 : 1 + int(3); zero > 0; zero--) key[zero - 1] = 0;
        return base58(key);
    };
    const prefixes = ["u8", "u16", "u32", "u64", "shortU16"], tags = ["u8", "u16", "u32"];
    const scalar = () => pick(["u8", "u16", "u32", "u64", "i16", "i64", "bool", "shortU16", "address"]);
    function fixedShape(depth) {
        const roll = int(depth > 1 ? 4 : 8);
        if (roll < 2) return pick(["u8", "u16", "u32", "u64", "i16", "i64", "bool", "address"]);
        if (roll === 2) return { kind: "bytes", length: 1 + int(6) };
        if (roll === 3) return { kind: "enum", variants: ["idle", "live", "frozen", "closed"].slice(0, 2 + int(3)), tag: pick(tags) };
        if (roll === 4) return { kind: "utf8", length: 4 + int(12) };
        if (roll === 5) return { kind: "tuple", items: [fixedShape(depth + 1), fixedShape(depth + 1)] };
        if (roll === 6) return { kind: "option", item: fixedShape(depth + 1), tag: pick(tags), fixed: true };
        return { kind: "struct", fields: [["a", fixedShape(depth + 1)], ["gap", { kind: "padding", length: 1 + int(3) }], ["b", fixedShape(depth + 1)]] };
    }
    function shape(depth, tail) {
        const roll = int(depth > 2 ? 6 : 16);
        if (roll < 2) return scalar();
        if (roll === 2) return fixedShape(depth);
        if (roll === 3) return tail && next() < 0.5 ? { kind: "bytes", maxLength: 40, remainder: true }
            : { kind: "bytes", maxLength: 40, prefix: pick(prefixes) };
        if (roll === 4) return tail && next() < 0.5 ? { kind: "utf8", maxLength: 40, remainder: true }
            : { kind: "utf8", maxLength: 40, prefix: pick(prefixes) };
        if (roll === 5) return { kind: "option", item: next() < 0.3 ? "address" : { kind: "bytes", length: 2 + int(6) }, tag: "none" };
        if (roll === 6) return tail && next() < 0.3 ? { kind: "option", item: fixedShape(depth + 1), remainder: true }
            : { kind: "option", item: shape(depth + 1, tail), tag: pick(tags) };
        if (roll === 7) return { kind: "option", item: fixedShape(depth + 1), tag: pick(tags), fixed: true };
        if (roll === 8) return tail && next() < 0.5 ? { kind: "array", item: fixedShape(depth + 1), maxLength: 6, remainder: true }
            : { kind: "array", item: shape(depth + 1, false), maxLength: 6, prefix: pick(prefixes) };
        if (roll === 9) return { kind: "array", item: shape(depth + 1, false), length: int(4) };
        if (roll === 10) {
            const tag = pick(tags), top = widths[tag] === 1 ? 255 : widths[tag] === 2 ? 65535 : 4294967295;
            return { kind: "union", tag, variants: [[0, shape(depth + 1, tail)], [7, shape(depth + 1, tail)], [top, shape(depth + 1, tail)]] };
        }
        if (roll === 11) return { kind: "tuple", items: [shape(depth + 1, false), shape(depth + 1, tail)] };
        if (roll === 12) return { kind: "enum", variants: ["a", "b", "c"], tag: pick(tags) };
        const fields = [["magic", { kind: "constant", bytes: bytes(1 + int(8)) }]];
        for (let i = 0, n = 1 + int(4); i < n; i++) fields.push(["f" + i, shape(depth + 1, tail && i === n - 1)]);
        return { kind: "struct", fields };
    }
    function value(schema) {
        if (typeof schema === "string") {
            if (schema === "bool") return next() < 0.5;
            if (schema === "shortU16") return pick([0, 127, 128, 16383, 16384, 65535, int(65536)]);
            if (schema === "address") return address(false);
            const bits = Number(schema.slice(1)), signed = schema[0] === "i";
            let n = 0n;
            for (let i = 0; i < bits; i += 8) n = (n << 8n) | BigInt(int(256));
            n = signed ? BigInt.asIntN(bits, n) : n;
            return bits >= 64 ? n : Number(n);
        }
        switch (schema.kind) {
        case "bytes": return bytes(schema.length ?? int(schema.maxLength + 1));
        case "utf8": return string(schema.length ?? schema.maxLength);
        case "option":
            if (next() < 0.35) return null;
            if (schema.tag !== "none" || schema.remainder) return value(schema.item);
            return schema.item === "address" ? address(true) : bytes(schema.item.length, true);
        case "array": return Array.from({ length: schema.length ?? int(schema.maxLength + 1) }, () => value(schema.item));
        case "union": { const [tag, item] = pick(schema.variants); return { tag, value: value(item) }; }
        case "enum": return pick(schema.variants);
        case "tuple": return schema.items.map(value);
        case "constant": case "padding": return undefined;
        case "struct": {
            const out = {};
            for (const [name, item] of schema.fields) if (item.kind !== "constant" && item.kind !== "padding") out[name] = value(item);
            return out;
        }
        }
        throw new Error("unsupported schema");
    }
    const hasRemainder = schema => typeof schema === "object" && (schema.remainder === true ||
        [schema.item, ...(schema.items || []), ...(schema.fields || []).map(f => f[1]), ...(schema.variants || []).map(v => v[1])]
            .some(child => child !== undefined && typeof child !== "string" ? hasRemainder(child) : false));
    return { next, int, bytes, shape, value, hasRemainder };
}

test("generated layouts match an independent reference encoder and decode to the same value", () => {
    let fixedLayouts = 0, remainders = 0, total = 0;
    for (const seed of [11, 12, 13]) {
        const random = generator(seed);
        for (let round = 0; round < 1500; round++) {
            const schema = random.shape(0, true), layout = compile(schema);
            for (let sample = 0; sample < 3; sample++) {
                const value = random.value(schema);
                const expected = Uint8Array.from(reference(schema, value));
                const encoded = layout.encode(value);
                assert.deepEqual(encoded, expected);
                assert.equal(layout.getSizeFromValue(value), expected.length);
                if (layout.fixedSize !== undefined) { assert.equal(layout.fixedSize, expected.length); fixedLayouts++; }
                assert.deepEqual(layout.decode(expected), value);
                // A write touches exactly its own range.
                const offset = random.int(5), target = new Uint8Array(offset + expected.length + 3).fill(0xa5);
                assert.equal(layout.write(value, target, offset), offset + expected.length);
                assert.deepEqual(target.subarray(offset, offset + expected.length), expected);
                assert.ok(target.subarray(0, offset).every(b => b === 0xa5) && target.subarray(offset + expected.length).every(b => b === 0xa5));
                assert.deepEqual(layout.read(target, offset, offset + expected.length), [value, offset + expected.length]);
                if (random.hasRemainder(schema)) { remainders++; continue; }
                // Without a remainder field the encoding delimits itself.
                for (let cut = 0; cut < expected.length; cut += 1 + random.int(4)) {
                    assert.throws(() => layout.decode(expected.subarray(0, cut)), RangeError);
                }
                assert.throws(() => layout.decode(Uint8Array.from([...expected, 0])), RangeError);
                total++;
            }
        }
    }
    assert.ok(total > 9000 && fixedLayouts > 1500 && remainders > 500);
});

test("token program layouts have static offsets through absent authority slots", () => {
    const key = { kind: "bytes", length: 32 };
    const authority = { kind: "option", item: key, tag: "u32", fixed: true };
    const mint = compile({ kind: "struct", fields: [
        ["mintAuthority", authority], ["supply", "u64"], ["decimals", "u8"], ["isInitialized", "bool"], ["freezeAuthority", authority]
    ] });
    assert.equal(mint.fixedSize, 82);
    assert.deepEqual({ ...mint.fieldOffsets }, {
        mintAuthority: { offset: 0, size: 36 }, supply: { offset: 36, size: 8 }, decimals: { offset: 44, size: 1 },
        isInitialized: { offset: 45, size: 1 }, freezeAuthority: { offset: 46, size: 36 }
    });
    const account = compile({ kind: "struct", fields: [
        ["mint", key], ["owner", key], ["amount", "u64"], ["delegate", authority],
        ["state", { kind: "enum", variants: ["uninitialized", "initialized", "frozen"] }],
        ["isNative", { kind: "option", item: "u64", tag: "u32", fixed: true }],
        ["delegatedAmount", "u64"], ["closeAuthority", authority]
    ] });
    assert.equal(account.fixedSize, 165);
    assert.equal(account.fieldOffsets.amount.offset, 64);
    assert.equal(account.fieldOffsets.state.offset, 108);
    assert.equal(account.fieldOffsets.delegatedAmount.offset, 121);

    const owner = Uint8Array.from({ length: 32 }, (_, i) => i + 1), token = Uint8Array.from({ length: 32 }, (_, i) => 200 - i);
    const record = { mint: token, owner, amount: 18446744073709551615n, delegate: null, state: "frozen",
        isNative: 2039280n, delegatedAmount: 0n, closeAuthority: owner };
    const bytes = account.encode(record);
    assert.deepEqual(bytes, Uint8Array.from([...token, ...owner, ...le(record.amount, 8), ...zeros(36), 2,
        1, 0, 0, 0, ...le(2039280n, 8), ...zeros(8), 1, 0, 0, 0, ...owner]));
    assert.deepEqual(account.decode(bytes), record);
    // A program that clears an authority resets the tag and leaves the key
    // bytes behind. The slot is still absent, and later offsets do not move.
    bytes.fill(0xee, 76, 108);
    assert.deepEqual(account.decode(bytes), record);
    assert.equal(account.readField(bytes, "amount"), 18446744073709551615n);
    assert.equal(account.readField(bytes, "state"), "frozen");
    assert.equal(account.readField(bytes, "delegate"), null);
    assert.deepEqual(account.readField(bytes, "closeAuthority"), owner);
    bytes[72] = 2;
    assert.throws(() => account.decode(bytes), /Invalid option tag/);
    bytes[72] = 0; bytes[108] = 3;
    assert.throws(() => account.readField(bytes, "state"), /Unknown enum tag/);
});

test("a zero-filled slot means absent and a colliding value is refused before any write", () => {
    const layout = compile({ kind: "struct", fields: [["authority", { kind: "option", item: { kind: "bytes", length: 32 }, tag: "none" }], ["bump", "u8"]] });
    assert.equal(layout.fixedSize, 33);
    assert.equal(layout.fieldOffsets.bump.offset, 32);
    const key = Uint8Array.from({ length: 32 }, (_, i) => i === 31 ? 9 : 0);
    assert.deepEqual(layout.encode({ authority: null, bump: 7 }), Uint8Array.from([...zeros(32), 7]));
    assert.deepEqual(layout.decode(Uint8Array.from([...zeros(32), 7])), { authority: null, bump: 7 });
    assert.deepEqual(layout.decode(layout.encode({ authority: key, bump: 1 })), { authority: key, bump: 1 });
    // An all-zero key would read back as absent, so it is never written.
    assert.throws(() => layout.encode({ authority: new Uint8Array(32), bump: 1 }), /empty slot/);
    const target = new Uint8Array(40).fill(0x5a);
    assert.throws(() => layout.write({ authority: new Uint8Array(32), bump: 1 }, target, 2), /empty slot/);
    assert.ok(target.every(b => b === 0x5a));
    assert.equal(layout.write({ authority: key, bump: 3 }, target, 2), 35);
    assert.deepEqual(layout.read(target, 2), [{ authority: key, bump: 3 }, 35]);
    assert.throws(() => layout.decode(new Uint8Array(20)), RangeError);
    for (const bad of [{ kind: "option", item: { kind: "bytes", maxLength: 4 }, tag: "none" },
        { kind: "option", item: { kind: "bytes", maxLength: 4 }, fixed: true },
        { kind: "option", item: { kind: "bytes", length: 0 }, tag: "none" },
        { kind: "option", item: "u8", fixed: false }, { kind: "option", item: "u8", tag: "u64" },
        { kind: "option", item: "u8", tag: "shortU16" }]) {
        assert.throws(() => compile(bad), RangeError);
    }
});

test("each length prefix is exact at its boundaries and bounded at compile time", () => {
    const edge = { u8: 255, u16: 65535, u32: 70000, u64: 70000, shortU16: 65535 };
    for (const prefix of ["u8", "u16", "u32", "u64", "shortU16"]) {
        const layout = compile({ kind: "bytes", maxLength: edge[prefix], prefix });
        for (const n of [0, 1, 127, 128, 255, 256, 16383, 16384, 65535, 70000].filter(n => n <= edge[prefix])) {
            const body = Uint8Array.from({ length: n }, (_, i) => i * 7 + 1);
            const encoded = layout.encode(body);
            assert.deepEqual(encoded, Uint8Array.from([...count(prefix, n), ...body]));
            assert.deepEqual(layout.decode(encoded), body);
        }
        assert.throws(() => layout.encode(new Uint8Array(edge[prefix] + 1)), RangeError);
        const list = compile({ kind: "array", item: "u16", maxLength: 300 > edge[prefix] ? edge[prefix] : 300, prefix });
        const items = Array.from({ length: Math.min(300, edge[prefix]) }, (_, i) => i * 211 % 65536);
        assert.deepEqual(list.encode(items), Uint8Array.from([...count(prefix, items.length), ...items.flatMap(v => le(v, 2))]));
        assert.deepEqual(list.decode(list.encode(items)), items);
        const names = compile({ kind: "map", key: { kind: "utf8", maxLength: 8, prefix }, value: "u8", maxLength: 4, prefix });
        const encoded = names.encode(new Map([["b", 2], ["a", 1]]));
        assert.deepEqual(encoded, Uint8Array.from([...count(prefix, 2), ...count(prefix, 1), 97, 1, ...count(prefix, 1), 98, 2]));
        assert.deepEqual(names.decode(encoded), new Map([["a", 1], ["b", 2]]));
        const tags = compile({ kind: "set", item: "u16", maxLength: 4, prefix });
        assert.deepEqual(tags.encode(new Set([9, 3])), Uint8Array.from([...count(prefix, 2), 3, 0, 9, 0]));
    }
    // A bound the prefix cannot express is a schema error, not a late failure.
    for (const [prefix, limit] of [["u8", 256], ["u16", 65536], ["shortU16", 65536]]) {
        assert.throws(() => compile({ kind: "bytes", maxLength: limit, prefix }), /exceeds its length prefix/);
        assert.throws(() => compile({ kind: "array", item: "u8", maxLength: limit, prefix }), /exceeds its length prefix/);
        assert.throws(() => compile({ kind: "set", item: "u8", maxLength: limit, prefix }), /exceeds its length prefix/);
    }
    for (const bad of [{ kind: "bytes", maxLength: 4, prefix: "i8" }, { kind: "bytes", maxLength: 4, prefix: 2 },
        { kind: "bytes", length: 4, prefix: "u8" }, { kind: "array", item: "u8", length: 2, prefix: "u8" }]) {
        assert.throws(() => compile(bad), RangeError);
    }
    const compact = compile({ kind: "bytes", maxLength: 300, prefix: "shortU16" });
    assert.throws(() => compact.decode(Uint8Array.from([0x80, 0x00])), /Noncanonical/);
    assert.throws(() => compact.decode(Uint8Array.from([0xad, 0x02])), RangeError);
    const wide = compile({ kind: "bytes", maxLength: 4, prefix: "u64" });
    assert.deepEqual(wide.decode(Uint8Array.from([2, 0, 0, 0, 0, 0, 0, 0, 5, 6])), Uint8Array.of(5, 6));
    assert.throws(() => wide.decode(Uint8Array.from([2, 0, 0, 0, 0, 0, 0, 1, 5, 6])), RangeError);
    assert.throws(() => wide.decode(Uint8Array.from([0, 0, 0, 0, 0, 0, 0x20, 0, 5, 6])), /safe integer/);
    // The default stays the four-byte count earlier layouts were written with.
    assert.deepEqual(compile({ kind: "bytes", maxLength: 4 }).encode(Uint8Array.of(1)), Uint8Array.of(1, 0, 0, 0, 1));
});

test("a remainder field takes the rest of its window and is only accepted in last position", () => {
    const tail = { kind: "bytes", maxLength: 16, remainder: true };
    const layout = compile({ kind: "struct", fields: [["kind", "u8"], ["data", tail]] });
    assert.equal(layout.fixedSize, undefined);
    assert.deepEqual(layout.encode({ kind: 3, data: Uint8Array.of(9, 8, 7) }), Uint8Array.of(3, 9, 8, 7));
    assert.deepEqual(layout.decode(Uint8Array.of(3)), { kind: 3, data: new Uint8Array(0) });
    assert.deepEqual(layout.decode(Uint8Array.of(3, 9, 8)), { kind: 3, data: Uint8Array.of(9, 8) });
    assert.throws(() => layout.decode(new Uint8Array(18)), /length exceeded/);
    // The window given to read is the bound, not the whole buffer.
    assert.deepEqual(layout.read(Uint8Array.of(0, 3, 9, 8, 7, 6), 1, 4), [{ kind: 3, data: Uint8Array.of(9, 8) }, 4]);

    const entries = compile({ kind: "struct", fields: [["count", "u8"],
        ["pairs", { kind: "array", item: { kind: "tuple", items: ["u8", "u16"] }, maxLength: 3, remainder: true }]] });
    assert.deepEqual(entries.decode(Uint8Array.of(2, 1, 2, 0, 3, 4, 0)), { count: 2, pairs: [[1, 2], [3, 4]] });
    assert.deepEqual(entries.decode(Uint8Array.of(0)), { count: 0, pairs: [] });
    assert.throws(() => entries.decode(Uint8Array.of(2, 1, 2, 0, 3, 4)), /Truncated remainder item/);
    assert.throws(() => entries.decode(new Uint8Array(13)), /count exceeded/);
    assert.equal(compile({ kind: "utf8", maxLength: 8, remainder: true }).decode(Uint8Array.of(0xcf, 0x80, 0x21)), "π!");
    // Reaching the end through an option, a union or the last tuple slot still counts as last.
    const nested = compile({ kind: "tuple", items: ["u8", { kind: "option", item: { kind: "union", variants: [[4, tail]] } }] });
    assert.deepEqual(nested.decode(Uint8Array.of(5, 1, 4, 1, 2)), [5, { tag: 4, value: Uint8Array.of(1, 2) }]);

    // An optional trailing argument: present when anything is left to read.
    const transfer = compile({ kind: "struct", fields: [["amount", "u64"],
        ["memo", { kind: "option", item: { kind: "utf8", maxLength: 8, prefix: "u8" }, remainder: true }]] });
    assert.deepEqual(transfer.encode({ amount: 5n, memo: null }), Uint8Array.from(le(5n, 8)));
    assert.deepEqual(transfer.encode({ amount: 5n, memo: "" }), Uint8Array.from([...le(5n, 8), 0]));
    assert.deepEqual(transfer.encode({ amount: 5n, memo: "hi" }), Uint8Array.from([...le(5n, 8), 2, 104, 105]));
    assert.deepEqual(transfer.decode(Uint8Array.from(le(5n, 8))), { amount: 5n, memo: null });
    assert.deepEqual(transfer.decode(Uint8Array.from([...le(5n, 8), 0])), { amount: 5n, memo: "" });
    assert.deepEqual(transfer.decode(Uint8Array.from([...le(5n, 8), 2, 104, 105])), { amount: 5n, memo: "hi" });
    assert.throws(() => transfer.decode(Uint8Array.from([...le(5n, 8), 2, 104])), RangeError);
    assert.throws(() => transfer.decode(Uint8Array.from([...le(5n, 8), 1, 104, 105])), /Trailing binary data/);
    assert.equal(transfer.fixedSize, undefined);
    // Its item is still the last thing in the layout, so it may end in a remainder of its own.
    const extension = compile({ kind: "option", remainder: true, item: { kind: "struct", fields: [["kind", "u8"], ["rest", tail]] } });
    assert.deepEqual(extension.decode(Uint8Array.of(4, 1, 2)), { kind: 4, rest: Uint8Array.of(1, 2) });
    assert.deepEqual(extension.encode({ kind: 4, rest: new Uint8Array(0) }), Uint8Array.of(4));
    assert.equal(extension.decode(new Uint8Array(0)), null);
    for (const schema of [
        { kind: "struct", fields: [["memo", { kind: "option", item: "u8", remainder: true }], ["after", "u8"]] },
        { kind: "option", item: "u8", remainder: true, tag: "u8" }, { kind: "option", item: "u8", remainder: true, tag: "none" },
        { kind: "option", item: "u8", remainder: true, fixed: true },
        // An empty value would read back as absent.
        { kind: "option", item: { kind: "bytes", maxLength: 4, remainder: true }, remainder: true },
        { kind: "option", item: { kind: "tuple", items: [] }, remainder: true },
        { kind: "array", item: { kind: "option", item: "u8", remainder: true }, maxLength: 2 }]) {
        assert.throws(() => compile(schema), RangeError);
    }

    const refused = [
        { kind: "struct", fields: [["data", tail], ["after", "u8"]] },
        { kind: "tuple", items: [tail, "u8"] },
        { kind: "array", item: tail, maxLength: 2 },
        { kind: "array", item: tail, length: 2 },
        { kind: "map", key: "u8", value: tail, maxLength: 2 },
        { kind: "sentinelArray", item: { kind: "struct", fields: [["a", "u8"], ["b", tail]] }, sentinel: Uint8Array.of(0), maxLength: 2 },
        { kind: "option", item: tail, fixed: true },
        { kind: "struct", fields: [["inner", { kind: "struct", fields: [["data", tail]] }], ["after", "u8"]] }
    ];
    for (const schema of refused) assert.throws(() => compile(schema), RangeError);
    for (const schema of [{ kind: "bytes", length: 4, remainder: true }, { kind: "bytes", maxLength: 4, remainder: true, prefix: "u8" },
        { kind: "bytes", maxLength: 4, remainder: false }, { kind: "enum", variants: ["a"], remainder: true },
        { kind: "array", item: { kind: "bytes", maxLength: 4, remainder: true }, maxLength: 4, remainder: true },
        { kind: "array", item: { kind: "tuple", items: [] }, maxLength: 4, remainder: true }]) {
        assert.throws(() => compile(schema), RangeError);
    }
});

test("tag widths, named variants and tuples follow the declared wire width", () => {
    // The System program numbers its instructions with a four-byte tag.
    const system = compile({ kind: "union", tag: "u32", variants: [
        [2, { kind: "struct", fields: [["lamports", "u64"]] }],
        [8, { kind: "struct", fields: [["space", "u64"]] }],
        [4294967295, { kind: "tuple", items: [] }]
    ] });
    assert.equal(system.fixedSize, undefined);
    assert.deepEqual(system.encode({ tag: 2, value: { lamports: 1000n } }), Uint8Array.from([2, 0, 0, 0, ...le(1000n, 8)]));
    assert.deepEqual(system.decode(Uint8Array.from([8, 0, 0, 0, ...le(5n, 8)])), { tag: 8, value: { space: 5n } });
    assert.deepEqual(system.encode({ tag: 4294967295, value: [] }), Uint8Array.of(255, 255, 255, 255));
    assert.throws(() => system.decode(Uint8Array.from([2, 1, 0, 0, ...le(5n, 8)])), /Unknown union tag/);
    assert.throws(() => system.encode({ tag: 3, value: { lamports: 1n } }), /Unknown union tag/);
    assert.equal(compile({ kind: "union", tag: "u16", variants: [[300, "u8"], [2, "u8"]] }).fixedSize, 3);
    assert.throws(() => compile({ kind: "union", variants: [[256, "u8"]] }), RangeError);
    assert.throws(() => compile({ kind: "union", tag: "u64", variants: [[1, "u8"]] }), RangeError);

    const state = compile({ kind: "enum", variants: ["uninitialized", "initialized", "frozen"], tag: "u16" });
    assert.equal(state.fixedSize, 2);
    assert.deepEqual(state.encode("frozen"), Uint8Array.of(2, 0));
    assert.equal(state.decode(Uint8Array.of(1, 0)), "initialized");
    assert.throws(() => state.decode(Uint8Array.of(3, 0)), /Unknown enum tag/);
    assert.throws(() => state.decode(Uint8Array.of(0, 1)), /Unknown enum tag/);
    for (const value of ["Frozen", 2, undefined, "toString"]) assert.throws(() => state.encode(value), /Unknown enum variant/);
    for (const variants of [[], ["a", "a"], ["a", ""], ["a", 1], "ab", Array.from({ length: 257 }, (_, i) => "v" + i)]) {
        assert.throws(() => compile({ kind: "enum", variants }), RangeError);
    }
    assert.equal(compile({ kind: "enum", variants: Array.from({ length: 256 }, (_, i) => "v" + i) }).decode(Uint8Array.of(255)), "v255");

    const pair = compile({ kind: "tuple", items: ["u8", { kind: "bytes", length: 2 }, "bool"] });
    assert.equal(pair.fixedSize, 4);
    assert.deepEqual(pair.encode([7, Uint8Array.of(1, 2), true]), Uint8Array.of(7, 1, 2, 1));
    assert.deepEqual(pair.decode(Uint8Array.of(7, 1, 2, 0)), [7, Uint8Array.of(1, 2), false]);
    for (const value of [[7, Uint8Array.of(1, 2)], [7, Uint8Array.of(1, 2), true, 1], { 0: 7 }, null]) {
        assert.throws(() => pair.encode(value), RangeError);
    }
    assert.throws(() => compile({ kind: "tuple", items: "u8" }), RangeError);
    // An array that can hold nothing is zero bytes wide, so what follows it keeps a static offset.
    const hollow = compile({ kind: "struct", fields: [["none", { kind: "array", item: { kind: "utf8", maxLength: 8 }, length: 0 }], ["after", "u16"]] });
    assert.equal(hollow.fixedSize, 2);
    assert.deepEqual(hollow.fieldOffsets.after, { offset: 0, size: 2 });
    assert.equal(hollow.readField(hollow.encode({ none: [], after: 513 }), "after"), 513);
    assert.equal(compile({ kind: "array", item: { kind: "utf8", maxLength: 8 }, length: 2 }).fixedSize, undefined);
    // Around a zero-width item an option is its tag and nothing else.
    const flag = compile({ kind: "option", item: { kind: "tuple", items: [] }, tag: "u16" });
    assert.equal(flag.fixedSize, 2);
    assert.deepEqual([flag.encode(null), flag.encode([])], [Uint8Array.of(0, 0), Uint8Array.of(1, 0)]);
    assert.deepEqual([flag.decode(Uint8Array.of(0, 0)), flag.decode(Uint8Array.of(1, 0))], [null, []]);
    assert.equal(compile({ kind: "option", item: "u8" }).fixedSize, undefined);
    // Tuples count against the same item budget as arrays and structs.
    const budget = compile({ kind: "array", item: { kind: "tuple", items: ["u8", "u8"] }, maxLength: 8 }, { maxItems: 10 });
    assert.equal(budget.decode(budget.encode([[1, 2], [3, 4]])).length, 2);
    assert.throws(() => budget.encode([[1, 2], [3, 4], [5, 6], [7, 8]]), /item budget/);
});

test("constants and padding take no value, and a discriminator is checked without decoding", () => {
    const discriminator = Uint8Array.of(0x9f, 0x75, 0x5f, 0xe3, 0xef, 0x97, 0x3a, 0xec);
    const schema = { kind: "struct", fields: [
        ["discriminator", { kind: "constant", bytes: discriminator }],
        ["authority", { kind: "bytes", length: 32 }],
        ["bump", "u8"], ["reserved", { kind: "padding", length: 7 }], ["total", "u64"],
        ["label", { kind: "utf8", length: 12 }]
    ] };
    const layout = compile(schema);
    assert.equal(layout.fixedSize, 68);
    assert.deepEqual(layout.fieldOffsets.total, { offset: 48, size: 8 });
    assert.deepEqual(layout.fieldOffsets.discriminator, { offset: 0, size: 8 });
    const authority = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
    const record = { authority, bump: 254, total: 77n, label: "vault π" };
    const bytes = layout.encode(record);
    assert.deepEqual(bytes, Uint8Array.from([...discriminator, ...authority, 254, ...zeros(7), ...le(77n, 8), ...text("vault π"), ...zeros(4)]));
    assert.deepEqual(layout.decode(bytes), record);
    assert.deepEqual(Object.keys(layout.decode(bytes)), ["authority", "bump", "total", "label"]);
    // The schema owns the discriminator: a caller cannot supply another one.
    discriminator[0] = 0;
    assert.equal(layout.encode(record)[0], 0x9f);
    assert.throws(() => compile({ kind: "constant", bytes: Uint8Array.of(1) }).encode(1), /takes no value/);
    assert.throws(() => compile({ kind: "padding", length: 2 }).encode(0), /takes no value/);
    assert.deepEqual(layout.encode({ ...record, discriminator: Uint8Array.of(1), reserved: 9 }), bytes);

    assert.equal(layout.matchesConstants(bytes), true);
    assert.equal(layout.readField(bytes, "total"), 77n);
    assert.equal(layout.readField(bytes, "label"), "vault π");
    // Padding is not inspected; other programs leave data there.
    const padded = Uint8Array.from(bytes); padded.fill(0xcc, 41, 48);
    assert.deepEqual(layout.decode(padded), record);
    const other = Uint8Array.from(bytes); other[7] ^= 1;
    assert.equal(layout.matchesConstants(other), false);
    assert.throws(() => layout.decode(other), /Constant bytes do not match/);
    assert.throws(() => layout.readField(other, "discriminator"), /Constant bytes do not match/);
    // A projection reads its own field only, so check the discriminator first.
    assert.equal(layout.readField(other, "total"), 77n);
    assert.equal(layout.matchesConstants(bytes.subarray(0, 7)), false);
    const framed = Uint8Array.from([1, 2, ...bytes, 3]);
    assert.equal(layout.matchesConstants(framed, 2), true);
    assert.equal(layout.matchesConstants(framed, 2, 9), false);
    assert.equal(layout.matchesConstants(framed), false);
    assert.equal(compile("u8").matchesConstants(Uint8Array.of(1)), true);
    assert.throws(() => layout.matchesConstants(bytes, 99), RangeError);

    // A fixed string is NUL padded: no NUL inside it, nothing after its end.
    const label = compile({ kind: "utf8", length: 6 });
    assert.deepEqual(label.encode("né"), Uint8Array.of(0x6e, 0xc3, 0xa9, 0, 0, 0));
    assert.equal(label.decode(Uint8Array.of(0x6e, 0xc3, 0xa9, 0, 0, 0)), "né");
    assert.equal(label.decode(new Uint8Array(6)), "");
    assert.equal(label.decode(Uint8Array.from(text("sixsix"))), "sixsix");
    assert.throws(() => label.encode("a\0b"), /cannot contain NUL/);
    assert.throws(() => label.encode("sevenxx"), RangeError);
    assert.throws(() => label.encode("ééé€"), RangeError);
    assert.throws(() => label.decode(Uint8Array.of(0x61, 0, 0x62, 0, 0, 0)), /after its terminator/);
    assert.throws(() => label.decode(Uint8Array.of(0x61, 0xff, 0, 0, 0, 0)), TypeError);
    for (const bad of [{ kind: "constant", bytes: new Uint8Array(0) }, { kind: "constant", bytes: [1, 2] },
        { kind: "padding", length: 0 }, { kind: "padding", length: 1.5 }, { kind: "utf8", length: 4, maxLength: 4 }]) {
        assert.throws(() => compile(bad), RangeError);
    }
});

test("an address is Base58 text in the record and 32 bytes on the wire", () => {
    const random = generator(41);
    const key = () => {
        const out = random.bytes(32, true);
        for (let zero = random.int(3) ? 0 : 1 + random.int(3); zero > 0; zero--) out[zero - 1] = 0;
        return out;
    };
    const layout = compile({ kind: "struct", fields: [["mint", "address"], ["owner", "address"], ["amount", "u64"],
        ["delegate", { kind: "option", item: "address", tag: "u32", fixed: true }],
        ["closeAuthority", { kind: "option", item: "address", tag: "none" }]] });
    assert.equal(layout.fixedSize, 140);
    assert.deepEqual(layout.fieldOffsets.amount, { offset: 64, size: 8 });
    let record;
    for (let round = 0; round < 300; round++) {
        const [mint, owner, delegate, close] = [key(), key(), key(), key()];
        record = { mint: base58(mint), owner: base58(owner), amount: BigInt(round) << 40n,
            delegate: round % 3 ? base58(delegate) : null, closeAuthority: round % 2 ? base58(close) : null };
        const expected = Uint8Array.from([...mint, ...owner, ...le(record.amount, 8),
            ...(round % 3 ? [1, 0, 0, 0, ...delegate] : zeros(36)), ...(round % 2 ? close : zeros(32))]);
        assert.deepEqual(layout.encode(record), expected);
        assert.deepEqual(layout.decode(expected), record);
        assert.equal(layout.readField(expected, "owner"), record.owner);
        assert.equal(layout.readField(expected, "closeAuthority"), record.closeAuthority);
    }
    // The default key is all zero bytes, which an untagged slot reads as absent.
    assert.throws(() => layout.encode({ ...record, closeAuthority: "1".repeat(32) }), /empty slot/);
    assert.equal(layout.encode({ ...record, owner: "1".repeat(32) }).subarray(32, 64).every(b => b === 0), true);
    // Text that is not one canonical 32-byte key is refused before a byte is written.
    const target = new Uint8Array(160).fill(0x5a);
    for (const bad of ["", "1".repeat(31), "1".repeat(33), "0".repeat(32), "l".repeat(44), "z".repeat(44), "1" + base58(key().fill(9)),
        base58(key().fill(9)).slice(1), base58(key().fill(9)) + " ", 5, null, undefined, key()]) {
        for (const field of ["mint", "owner", "delegate", "closeAuthority"]) {
            assert.throws(() => layout.write({ ...record, [field]: bad === null && field !== "mint" && field !== "owner" ? 0 : bad }, target, 3), RangeError);
            assert.throws(() => layout.getSizeFromValue({ ...record, [field]: bad === null && field !== "mint" && field !== "owner" ? 0 : bad }), RangeError);
        }
    }
    assert.ok(target.every(b => b === 0x5a));
    assert.equal(layout.write(record, target, 3), 143);
    assert.deepEqual(layout.read(target, 3, 143), [record, 143]);

    // Canonical key order is the order of the bytes, which is not the order of the text.
    const keys = [new Uint8Array(32), new Uint8Array(32).fill(255), Uint8Array.from({ length: 32 }, (_, i) => i === 31 ? 1 : 0),
        Uint8Array.from({ length: 32 }, (_, i) => i < 2 ? 0 : 255), Uint8Array.from({ length: 32 }, (_, i) => i ? 0 : 1),
        Uint8Array.from({ length: 32 }, (_, i) => i ? 255 : 0), ...Array.from({ length: 58 }, key)];
    const byBytes = (a, b) => { for (let i = 0; i < 32; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
    const ordered = [...keys].sort(byBytes), names = ordered.map(base58);
    assert.notDeepEqual([...names].sort(), names);
    const set = compile({ kind: "set", item: "address", maxLength: 64 });
    const encoded = set.encode(new Set(keys.map(base58)));
    assert.deepEqual(encoded, Uint8Array.from([...le(keys.length, 4), ...ordered.flatMap(k => [...k])]));
    assert.deepEqual([...set.decode(encoded)], names);
    const swapped = Uint8Array.from(encoded);
    swapped.set(ordered[5], 4 + 32 * 4); swapped.set(ordered[4], 4 + 32 * 5);
    assert.throws(() => set.decode(swapped), /Noncanonical collection order/);
    assert.throws(() => set.encode(new Set([names[0], "1" + names[9]])), RangeError);
    const owners = compile({ kind: "map", key: "address", value: { kind: "tuple", items: ["address", "u8"] }, maxLength: 64 });
    const entries = names.map((name, i) => [name, [names[names.length - 1 - i], i]]);
    const mapped = owners.encode(new Map([...entries].reverse()));
    assert.deepEqual(mapped, Uint8Array.from([...le(entries.length, 4),
        ...ordered.flatMap((k, i) => [...k, ...ordered[ordered.length - 1 - i], i])]));
    assert.deepEqual([...owners.decode(mapped)], entries);
    // A nested collection keeps its own schedule apart from the addresses around it.
    const nested = compile({ kind: "array", item: { kind: "struct", fields: [["who", "address"],
        ["tags", { kind: "set", item: "address", maxLength: 4 }], ["then", "address"]] }, maxLength: 4 });
    const rows = [0, 1, 2].map(i => ({ who: names[i], tags: new Set([names[40 + i], names[20 + i], names[30 + i]]), then: names[10 + i] }));
    assert.deepEqual(nested.encode(rows), Uint8Array.from([...le(3, 4), ...[0, 1, 2].flatMap(i => [...ordered[i], ...le(3, 4),
        ...ordered[20 + i], ...ordered[30 + i], ...ordered[40 + i], ...ordered[10 + i]])]));
    assert.deepEqual(nested.decode(nested.encode(rows)), rows.map(r => ({ ...r, tags: new Set([...r.tags].sort((a, b) => names.indexOf(a) - names.indexOf(b))) })));
});
test("one field is encoded to the bytes it occupies, and constants are listed with their offsets", () => {
    const names = [0, 1, 2, 3].map(n => base58(new Uint8Array(32).fill(n + 1)));
    const slot = { kind: "option", item: "address", tag: "u32", fixed: true };
    const layout = compile({ kind: "struct", fields: [
        ["tag", { kind: "constant", bytes: Uint8Array.of(7, 8, 9) }], ["owner", "address"], ["amount", "u64"], ["delegate", slot],
        ["state", { kind: "enum", variants: ["off", "on"], tag: "u16" }], ["gap", { kind: "padding", length: 2 }], ["name", { kind: "utf8", length: 6 }],
        ["pair", { kind: "tuple", items: ["u8", "i32"] }], ["version", { kind: "constant", bytes: Uint8Array.of(1) }], ["rate", "f64"], ["flag", "bool"],
        ["note", { kind: "utf8", maxLength: 8 }], ["after", "u8"]] });
    const records = [
        { owner: names[1], amount: 0xfedcba9876543210n, delegate: names[2], state: "on", name: "abc", pair: [200, -5], rate: 1.5, flag: true, note: "hi", after: 3 },
        { owner: names[3], amount: 0n, delegate: null, state: "off", name: "sixsix", pair: [0, 2147483647], rate: -0.25, flag: false, note: "", after: 0 }
    ];
    for (const record of records) {
        const whole = layout.encode(record);
        for (const name of ["owner", "amount", "delegate", "state", "name", "pair", "rate", "flag"]) {
            const { offset, size } = layout.fieldOffsets[name];
            const part = layout.encodeField(name, record[name]);
            assert.deepEqual(part, whole.subarray(offset, offset + size), name);
            assert.deepEqual(layout.readField(whole, name), record[name]);
        }
    }
    // Only a field at a fixed position can be compared on a node.
    for (const name of ["note", "after", "missing", "__proto__"]) assert.throws(() => layout.encodeField(name, 1), /Field has no static byte range/);
    assert.throws(() => layout.encodeField("amount", -1n), RangeError);
    assert.throws(() => layout.encodeField("owner", "not an address"), RangeError);
    assert.throws(() => layout.encodeField("state", "maybe"), RangeError);
    assert.throws(() => layout.encodeField("name", "sevenxx"), RangeError);
    const constants = layout.getConstants();
    assert.deepEqual(constants, [{ offset: 0, bytes: Uint8Array.of(7, 8, 9) }, { offset: layout.fieldOffsets.version.offset, bytes: Uint8Array.of(1) }]);
    // The list is a copy; changing it does not change what the layout checks.
    constants[0].bytes[0] = 0;
    assert.deepEqual(layout.getConstants()[0].bytes, Uint8Array.of(7, 8, 9));
    assert.equal(layout.matchesConstants(layout.encode(records[0])), true);
    assert.deepEqual(compile("u64").getConstants(), []);
    assert.throws(() => compile("u64").encodeField("value", 1n), /Field has no static byte range/);
});

test("a layout of one width is composed in one walk, and refuses what the two walks refuse", () => {
    const random = generator(41), pick = list => list[random.int(list.length)];
    const scalars = ["u8", "u16", "u32", "u64", "u128", "i8", "i32", "i64", "i128", "f32", "f64", "bool", "address"];
    function shape(depth) {
        const roll = random.int(depth > 2 ? 4 : 13);
        if (roll < 2) return pick(scalars);
        if (roll === 2) return { kind: "bytes", length: 1 + random.int(6) };
        if (roll === 3) return { kind: "enum", variants: ["idle", "live", "frozen"], tag: pick(["u8", "u16", "u32"]) };
        if (roll === 4) return { kind: "utf8", length: 4 + random.int(8) };
        if (roll === 5) return { kind: "tuple", items: [shape(depth + 1), shape(depth + 1)] };
        if (roll === 6) return { kind: "option", item: shape(depth + 1), tag: pick(["u8", "u32"]), fixed: true };
        if (roll === 7) return { kind: "option", item: { kind: "bytes", length: 2 + random.int(4) }, tag: "none" };
        if (roll === 8) return { kind: "array", item: shape(depth + 1), length: random.int(4) };
        if (roll === 9) { const item = shape(depth + 1); return { kind: "union", variants: [[1, item], [4, item]] }; }
        if (roll === 10) return { kind: "hiddenPrefix", bytes: random.bytes(2), item: shape(depth + 1) };
        if (roll === 11) return { kind: "sizePrefix", prefix: "u16", maxLength: 4096, item: shape(depth + 1) };
        return { kind: "struct", fields: [["magic", { kind: "constant", bytes: random.bytes(3) }], ["a", shape(depth + 1)],
            ["gap", { kind: "padding", length: 1 + random.int(3) }], ["b", shape(depth + 1)]] };
    }
    const hidden = item => item.kind === "constant" || item.kind === "padding";
    function value(s) {
        if (s === "f32" || s === "f64") return random.int(4000) / 4 - 500;
        if (typeof s === "string" || s.kind === "bytes" || s.kind === "utf8" || s.kind === "enum") return random.value(s);
        switch (s.kind) {
        case "option": return random.next() < 0.35 ? null : s.tag === "none" ? random.bytes(s.item.length, true) : value(s.item);
        case "array": return Array.from({ length: s.length }, () => value(s.item));
        case "union": { const [tag, item] = pick(s.variants); return { tag, value: value(item) }; }
        case "tuple": return s.items.map(value);
        case "hiddenPrefix": case "sizePrefix": return value(s.item);
        default: return Object.fromEntries(s.fields.filter(([, item]) => !hidden(item)).map(([name, item]) => [name, value(item)]));
        }
    }
    // A value its own node refuses, whatever surrounds it. Never null, which an optional slot takes as absent.
    function wrong(s, v) {
        if (random.next() < 0.2) return undefined;
        if (s === "bool") return pick([1, "true", 0]);
        if (s === "address") return pick([7, "0" + v.slice(1), "l" + v.slice(1), v.slice(0, 20)]);
        if (s === "f32" || s === "f64") return pick(["1", 1n, [1]]);
        if (typeof s === "string") {
            const bits = Number(s.slice(1));
            return bits >= 64 ? pick([1, 1n << BigInt(bits), -(1n << BigInt(bits)), "1"]) : pick([1.5, 1n, 2 ** bits, -(2 ** bits), "1"]);
        }
        switch (s.kind) {
        case "bytes": return pick([new Uint8Array(s.length + 1), new Uint8Array(s.length - 1), Array.from(v), "bytes"]);
        case "utf8": return pick([7, "a\0b", "\0ab", "x".repeat(s.length + 1), "\ud800"]);
        case "enum": return pick(["missing", 0, ["idle"]]);
        case "option": return s.tag === "none" ? pick([new Uint8Array(s.item.length), new Uint8Array(s.item.length + 1)]) : undefined;
        case "array": return pick([[...v, v[0]], s.length ? v.slice(1) : [0], { length: s.length }, "items"]);
        case "union": return pick([{ tag: 9, value: v.value }, { tag: v.tag }, { value: v.value }, [v.tag, v.value],
            Object.defineProperty({ value: v.value }, "tag", { get: () => v.tag, enumerable: true }),
            Object.defineProperty({ tag: v.tag }, "value", { get: () => v.value, enumerable: true })]);
        case "tuple": return pick([[v[0]], [...v, v[0]], { 0: v[0], 1: v[1], length: 2 }]);
        case "hiddenPrefix": case "sizePrefix": return undefined;
        default: {
            const name = pick(s.fields.filter(([, item]) => !hidden(item)))[0], { [name]: taken, ...rest } = v;
            return pick([rest, Object.values(v), Object.create(v), { ...rest, magic: 1, get [name]() { return taken; } }, 5]);
        }
        }
    }
    // One fault: in this node, or somewhere under it.
    function spoil(s, v) {
        const under = [];
        if (typeof s === "object") {
            if (s.kind === "option" && v !== null && s.tag !== "none") under.push([s.item, v, x => x]);
            if (s.kind === "hiddenPrefix" || s.kind === "sizePrefix") under.push([s.item, v, x => x]);
            if (s.kind === "array") v.forEach((entry, i) => under.push([s.item, entry, x => v.map((old, at) => at === i ? x : old)]));
            if (s.kind === "tuple") v.forEach((entry, i) => under.push([s.items[i], entry, x => v.map((old, at) => at === i ? x : old)]));
            if (s.kind === "union") under.push([new Map(s.variants).get(v.tag), v.value, x => ({ tag: v.tag, value: x })]);
            if (s.kind === "struct") for (const [name, item] of s.fields) if (!hidden(item)) under.push([item, v[name], x => ({ ...v, [name]: x })]);
        }
        if (under.length === 0 || random.next() < 0.25) return wrong(s, v);
        const [item, entry, rebuilt] = pick(under);
        return rebuilt(spoil(item, entry));
    }
    const outcome = run => { try { return { bytes: run() }; } catch (error) { return { error }; } };
    const refusals = new Set();
    let accepted = 0, budgeted = 0;
    for (let round = 0; round < 2500; round++) {
        const schema = shape(0), layout = compile(schema), width = layout.fixedSize;
        assert.equal(typeof width, "number");
        // The same forms inside a layout whose width varies, which is sized in one walk and written in another.
        const varying = { kind: "tuple", items: [schema, "shortU16"] }, twoWalks = compile(varying);
        assert.equal(twoWalks.fixedSize, undefined);
        for (let sample = 0; sample < 3; sample++) {
            const good = value(schema), encoded = layout.encode(good);
            const target = new Uint8Array(width + 5).fill(0xa5);
            assert.equal(encoded.length, width);
            assert.equal(layout.write(good, target, 2), width + 2);
            assert.deepEqual(target.subarray(2, width + 2), encoded);
            assert.ok(target[0] === 0xa5 && target[1] === 0xa5 && target.subarray(width + 2).every(b => b === 0xa5));
            assert.deepEqual(layout.decode(encoded), good);
            assert.deepEqual(twoWalks.encode([good, 0]), Uint8Array.of(...encoded, 0));
            accepted++;

            // A refused value: the same refusal either way, and nothing written for it.
            const bad = spoil(schema, good);
            target.fill(0xa5);
            const composed = outcome(() => layout.encode(bad)), written = outcome(() => layout.write(bad, target, 2));
            const walked = outcome(() => twoWalks.encode([bad, 0]));
            assert.ok(walked.error instanceof RangeError, JSON.stringify(schema));
            assert.ok(composed.error instanceof RangeError && written.error instanceof RangeError);
            assert.equal(composed.error.message, walked.error.message);
            assert.equal(written.error.message, walked.error.message);
            assert.ok(target.every(b => b === 0xa5));
            refusals.add(composed.error.message.replace(/[ui]\d+|f\d+|: \w+$/g, "#"));
            // The area a write is composed in is left clean for the next one.
            target.fill(0);
            layout.write(good, target, 2);
            assert.deepEqual(target.subarray(2, width + 2), encoded);

            // The item budget is spent the same way by one walk and by two.
            const items = random.int(8), tight = compile(schema, { maxItems: items });
            const one = outcome(() => tight.encode(good)), staged = outcome(() => tight.write(good, target.fill(0xa5), 2));
            // The surrounding tuple spends two items of its own before the forms under test.
            const two = outcome(() => compile(varying, { maxItems: items + 2 }).encode([good, 0]));
            assert.equal(one.error?.message, two.error?.message);
            assert.equal(staged.error?.message, two.error?.message);
            if (one.error) { assert.match(one.error.message, /item budget exceeded/); assert.ok(target.every(b => b === 0xa5)); budgeted++; }
            else {
                assert.deepEqual(one.bytes, encoded);
                // Each write starts with the whole budget, however many came before it.
                for (let again = 0; again < 3; again++) assert.equal(tight.write(good, target, 2), width + 2);
            }
        }
    }
    assert.ok(accepted === 7500 && budgeted > 500 && budgeted < 7000 && refusals.size >= 16, budgeted + ": " + [...refusals].join(" | "));

    // A destination that is too small is reported after the value has been checked, and is left alone.
    const pair = compile({ kind: "tuple", items: ["u32", "u32"] }), small = new Uint8Array(7).fill(9);
    assert.throws(() => pair.write([1, "2"], small), /Invalid u32/);
    assert.throws(() => pair.write([1, 2], small), /Insufficient destination bytes/);
    assert.throws(() => pair.write([1, 2], new Uint8Array(9), 2), /Insufficient destination bytes/);
    assert.ok(small.every(b => b === 9));
    const exact = new Uint8Array(10);
    assert.equal(pair.write([1, 2], exact, 2), 10);
    assert.deepEqual(exact, Uint8Array.of(0, 0, 1, 0, 0, 0, 2, 0, 0, 0));
    // Bytes taken from the destination itself are refused, as they are by a layout of varying width.
    const keyed = compile({ kind: "struct", fields: [["key", { kind: "bytes", length: 4 }], ["n", "u8"]] }), room = new Uint8Array(16).fill(3);
    assert.throws(() => keyed.write({ key: room.subarray(8, 12), n: 1 }, room), /aliases write destination/);
    assert.ok(room.every(b => b === 3));
    assert.deepEqual(keyed.encode({ key: room.subarray(8, 12), n: 1 }), Uint8Array.of(3, 3, 3, 3, 1));
    // Fixed bytes are refused by their length, short or long, and a record is a record even with no field to read.
    for (const key of [Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2, 3, 4, 5)]) {
        assert.throws(() => keyed.encode({ key, n: 1 }), /Binary byte length exceeded/);
    }
    const gap = compile({ kind: "struct", fields: [["gap", { kind: "padding", length: 2 }]] });
    assert.deepEqual(gap.encode({}), Uint8Array.of(0, 0));
    for (const record of [[], null, 7]) assert.throws(() => gap.encode(record), /Expected struct record/);
    // A write that begins inside another one is composed apart from it.
    const outer = { n: 7 };
    const nested = new Proxy({ key: Uint8Array.of(1, 2, 3, 4), n: 1 }, { getOwnPropertyDescriptor(record, name) {
        if (name === "n") outer.bytes = keyed.encode({ key: Uint8Array.of(9, 9, 9, 9), n: outer.n }), keyed.write({ key: Uint8Array.of(8, 8, 8, 8), n: 2 }, room, 8);
        return Reflect.getOwnPropertyDescriptor(record, name);
    } });
    assert.equal(keyed.write(nested, room, 0), 5);
    assert.deepEqual(room.subarray(0, 13), Uint8Array.of(1, 2, 3, 4, 1, 3, 3, 3, 8, 8, 8, 8, 2));
    assert.deepEqual(outer.bytes, Uint8Array.of(9, 9, 9, 9, 7));
    // Above the staged size a layout of one width is still written in two walks, with the same result.
    const wide = compile({ kind: "struct", fields: [["body", { kind: "bytes", length: 5000 }], ["n", "u16"]] });
    const body = random.bytes(5000), big = new Uint8Array(5004).fill(1);
    assert.equal(wide.write({ body, n: 513 }, big, 1), 5003);
    assert.deepEqual(big.subarray(1, 5003), wide.encode({ body, n: 513 }));
    assert.throws(() => wide.write({ body, n: -1 }, big.fill(1), 1), /Invalid u16/);
    assert.ok(big.every(b => b === 1));
});

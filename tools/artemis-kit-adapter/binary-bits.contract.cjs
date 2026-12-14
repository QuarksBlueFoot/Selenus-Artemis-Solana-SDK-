"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { compileArtemisLayout: compile, asArtemisCodec, offsetArtemisCodec } = require("./binary-core.js");

test("big-endian fields leave adjacent little-endian words intact", () => {
    const word = { kind: "bigEndian", item: "i128" };
    const pair = compile({ kind: "tuple", items: [word, "u16"] });
    const wire = Uint8Array.of(128, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 1, 2);
    const value = [0x800102030405060708090a0b0c0d0e0fn - (1n << 128n), 513];
    assert.deepEqual(pair.encode(value), wire);
    assert.deepEqual(pair.decode(wire), value);
    assert.throws(() => compile({ ...word, item: "shortU16" }), RangeError);
});

test("packed bits use both ends of a window and preserve all 16-bit patterns", () => {
    for (const backward of [false, true]) {
        const schema = { kind: "bitArray", size: 2, backward };
        const layout = compile(schema);
        const window = new Uint8Array(4).fill(17);
        for (let n = 0; n < 65536; n++) {
            window[1] = n >>> 8;
            window[2] = n;
            const [bits, end] = layout.read(window, 1, 3);
            assert.equal(end, 3);
            let expected = 0;
            for (let i = 0; i < 16; i++) expected = 2 * expected + Number(bits[backward ? 15 - i : i]);
            assert.equal(expected, n);
            const bytes = layout.encode(bits);
            assert.equal(bytes[0] * 256 + bytes[1], n);
        }
        assert.deepEqual(layout.encode([true]), backward ? Uint8Array.of(0, 1) : Uint8Array.of(128, 0));
        const before = window.slice();
        for (const invalid of [[true, 1], [undefined], Array(17).fill(false)]) {
            assert.throws(() => layout.write(invalid, window, 1), RangeError);
            assert.deepEqual(window, before);
        }
        assert.throws(() => layout.read(window, 1, 2), RangeError);
        assert.throws(() => compile(schema, { maxItems: 15 }), RangeError);
        const pair = compile({ kind: "tuple", items: [schema, schema] }, { maxItems: 31 });
        assert.throws(() => pair.decode(window), RangeError);
    }
    assert.deepEqual(compile({ kind: "bitArray", size: 0 }).decode(new Uint8Array()), []);
});

test("a missing value may have its own width, but never consumes a neighbor's bytes", () => {
    const marker = Uint8Array.of(9, 8);
    const tagged = compile({ kind: "option", noneValue: marker, item: "u32" });
    marker.fill(0);
    assert.equal(tagged.fixedSize, undefined);
    assert.deepEqual(tagged.encode(null), Uint8Array.of(0, 9, 8));
    assert.equal(tagged.decode(tagged.encode(0x809)), 0x809);
    assert.throws(() => tagged.decode(Uint8Array.of(0, 9, 7)), RangeError);
    assert.throws(() => tagged.decode(Uint8Array.of(2, 9, 8)), RangeError);
    const opt = { kind: "option", tag: "none", noneValue: Uint8Array.of(9, 8), item: "u16" };
    const layout = compile(opt);
    assert.equal(layout.fixedSize, 2);
    assert.equal(layout.decode(Uint8Array.of(9, 8)), null);
    assert.equal(layout.decode(Uint8Array.of(9, 7)), 0x709);
    assert.throws(() => layout.encode(0x809), RangeError);
    const bytes = new Uint8Array(8).fill(7);
    const record = compile({ kind: "tuple", items: ["shortU16", { ...opt, item: "u32" }] });
    assert.throws(() => record.write([3, 0x10809], bytes, 1), RangeError);
    assert.ok(bytes.every(v => v === 7));
    assert.throws(() => compile({ kind: "tuple", items: [{ ...opt, item: "u8" }, "u8"] }), RangeError);
    assert.throws(() => compile({ ...opt, noneValue: new Uint8Array() }), RangeError);
    const text = compile({ ...opt, item: { kind: "utf8", maxLength: 20, prefix: "u8" } });
    for (const value of [null, "", "abc"]) assert.equal(text.decode(text.encode(value)), value);
});

test("offset rules see the window before and after a write, including a wrapped tail", () => {
    const original = new Uint8Array(10).fill(3);
    const bytes = original.subarray(2, 8);
    const codec = asArtemisCodec(compile("u16"));
    const tail = offsetArtemisCodec(codec, {
        preOffset: ({ wrapBytes }) => wrapBytes(-8),
        postOffset: ({ preOffset, newPreOffset, postOffset, bytes }) => {
            assert.equal(postOffset, 6);
            assert.equal(bytes[newPreOffset], 42);
            return preOffset;
        }
    });
    assert.equal(tail.write(42, bytes, 1), 1);
    assert.deepEqual(tail.read(bytes, 1), [42, 1]);
    assert.deepEqual(original, Uint8Array.of(3, 3, 3, 3, 3, 3, 42, 0, 3, 3));
    const before = original.slice();
    for (const position of ["preOffset", "postOffset"]) {
        for (const offset of [-1, 7, 0.1, NaN]) {
            const invalid = offsetArtemisCodec(codec, { [position]: () => offset });
            assert.throws(() => invalid.write(1, bytes, 1), RangeError);
            assert.throws(() => invalid.read(bytes, 1), RangeError);
            assert.deepEqual(original, before);
        }
    }
    const variable = offsetArtemisCodec(asArtemisCodec(compile("shortU16")), { postOffset: () => 0 });
    assert.equal(variable.getSizeFromValue(130), 2);
    assert.deepEqual(variable.read(variable.encode(130), 0), [130, 0]);
});

test("reflected enums freeze the declaration order and reject accessors", () => {
    const members = { 2: "Pending", 7: "Done", Pending: 2, Done: 7, None: "missing" };
    const layout = compile({ kind: "tsEnum", members });
    members.Pending = 4;
    assert.deepEqual(layout.encode("Pending"), Uint8Array.of(0));
    assert.equal(layout.decode(Uint8Array.of(0)), 2);
    assert.equal(layout.decode(layout.encode("None")), "missing");
    let called = false;
    assert.throws(() => compile({ kind: "tsEnum", members: { get value() { called = true; } } }));
    assert.equal(called, false);
    const aliases = compile({ kind: "tsEnum", members: { 5: "B", A: 5, B: 5, C: "A" } });
    assert.deepEqual(aliases.encode(5), Uint8Array.of(0));
    assert.deepEqual(aliases.encode("B"), Uint8Array.of(1));
    assert.deepEqual(aliases.encode("A"), Uint8Array.of(2));
});

test("tagged options preserve Some(null), nested None and marker collisions", () => {
    const tagged = item => ({ kind: "option", representation: "kit", item });
    const some = value => ({ __option: "Some", value });
    const none = { __option: "None" };
    const nested = compile(tagged({ kind: "option", item: "u8" }));
    for (const expected of [none, some(null), some(5)]) {
        assert.deepEqual(nested.decode(nested.encode(expected)), expected);
    }
    const both = compile(tagged(tagged("u8")));
    assert.deepEqual(both.decode(Uint8Array.of(1, 0)), some(none));
    const layout = compile({ ...tagged("u16"), tag: "none", noneValue: Uint8Array.of(0, 7) });
    const target = Uint8Array.of(9, 8, 7);
    for (const bad of [some(1792), { __option: "Some" }, { __option: "other" },
        { __option: "Some", get value() { throw Error("invoked getter"); } }]) {
        assert.throws(() => layout.write(bad, target, 1), RangeError);
        assert.deepEqual(target, Uint8Array.of(9, 8, 7));
    }
    assert.deepEqual(layout.decode(layout.encode(none)), none);
    assert.deepEqual(layout.decode(layout.encode(some(0))), some(0));
    assert.throws(() => both.decode(Uint8Array.of(2)), /option tag/);
});

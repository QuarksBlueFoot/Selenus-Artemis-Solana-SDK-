"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { artemisProgramDefinitionFromCodama, artemisProgramFromCodama, ArtemisCodamaError } = require("./codama-core.js");
const { defineArtemisProgram } = require("./programs-core.js");
const { compileArtemisLayout } = require("./binary-core.js");
const { findArtemisProgramAddress } = require("./keys-core.js");
const { encodeArtemisAddress, decodeArtemisAddress } = require("./address-core.js");

const address = n => encodeArtemisAddress(new Uint8Array(32).fill(n));
const PROGRAM = address(200), OTHER = address(201), SYSTEM = "1".repeat(32);
const signer = n => ({ address: address(n), signTransactions: async () => [] });
const utf8 = text => new TextEncoder().encode(text);
const u64 = value => { const out = new Uint8Array(8); new DataView(out.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(value)), true); return out; };
const join = (...parts) => Uint8Array.from(parts.flatMap(part => typeof part === "number" ? [part] : Array.from(part)));

// The nodes of a Codama IDL, as its JSON spells them.
const num = (format, endian = "le") => ({ kind: "numberTypeNode", format, endian });
const text = { kind: "stringTypeNode", encoding: "utf8" }, bytes = { kind: "bytesTypeNode" }, key = { kind: "publicKeyTypeNode" };
const numberValue = number => ({ kind: "numberValueNode", number });
const hexValue = data => ({ kind: "bytesValueNode", encoding: "base16", data });
const constant = (type, value) => ({ kind: "constantValueNode", type, value });
const link = (name, program) => ({ kind: "definedTypeLinkNode", name, ...(program ? { program: { kind: "programLinkNode", name: program } } : {}) });
const defined = (name, type) => ({ kind: "definedTypeNode", name, type });
const field = (name, type, extra) => ({ kind: "structFieldTypeNode", name, type, ...extra });
const struct = (...fields) => ({ kind: "structTypeNode", fields });
const sized = (prefix, type) => ({ kind: "sizePrefixTypeNode", prefix: num(prefix), type });
const prefixed = prefix => ({ kind: "prefixedCountNode", prefix: num(prefix) });
const empty = (name, extra) => ({ kind: "enumEmptyVariantTypeNode", name, ...extra });
const argument = (name, type, extra) => ({ kind: "instructionArgumentNode", name, type, ...extra });
const account = (name, extra) => ({ kind: "instructionAccountNode", name, isSigner: false, isWritable: false, ...extra });
const instruction = (name, extra) => ({ kind: "instructionNode", name, accounts: [], arguments: [], discriminators: [], ...extra });
const programNode = (name, publicKey, extra) => ({ kind: "programNode", name, publicKey, version: "0.0.0", accounts: [], instructions: [], definedTypes: [], pdas: [], errors: [], ...extra });
const root = (extra, additionalPrograms = []) => ({ kind: "rootNode", standard: "codama", version: "1.0.0", program: programNode("counter", PROGRAM, extra), additionalPrograms });
const omitted = number => ({ defaultValue: numberValue(number), defaultValueStrategy: "omitted" });
const byField = { kind: "fieldDiscriminatorNode", name: "discriminator", offset: 0 };

const counterIdl = () => root({
    definedTypes: [
        defined("mode", { kind: "enumTypeNode", size: num("u8"), variants: [empty("off"), empty("on")] }),
        defined("label", { kind: "fixedSizeTypeNode", size: 8, type: text }),
        defined("state", { kind: "enumTypeNode", size: num("u32"), variants: [
            empty("idle"),
            { kind: "enumStructVariantTypeNode", name: "running", struct: struct(field("since", num("i64")), field("mode", link("mode"))) },
            { kind: "enumTupleVariantTypeNode", name: "halted", tuple: { kind: "tupleTypeNode", items: [num("u8"), key] } }
        ] })
    ],
    pdas: [{ kind: "pdaNode", name: "counter", seeds: [
        { kind: "constantPdaSeedNode", type: text, value: { kind: "stringValueNode", string: "counter" } },
        { kind: "variablePdaSeedNode", name: "authority", type: key },
        { kind: "constantPdaSeedNode", type: key, value: { kind: "programIdValueNode" } }
    ] }],
    accounts: [{
        kind: "accountNode", name: "counter", size: 96, pda: { kind: "pdaLinkNode", name: "counter" },
        data: struct(field("discriminator", num("u8"), omitted(1)), field("version", num("u8"), { defaultValue: numberValue(2) }), field("authority", key),
            field("count", num("u64")), field("label", link("label")), field("state", link("state"))),
        discriminators: [byField]
    }],
    instructions: [instruction("increment", {
        optionalAccountStrategy: "omitted",
        accounts: [
            account("counter", { isWritable: true, defaultValue: { kind: "pdaValueNode", pda: { kind: "pdaLinkNode", name: "counter" },
                seeds: [{ kind: "pdaSeedValueNode", name: "authority", value: { kind: "accountValueNode", name: "authority" } }] } }),
            account("authority", { isSigner: true }),
            account("payer", { isSigner: true, isWritable: true, defaultValue: { kind: "payerValueNode" } }),
            account("log", { isOptional: true }),
            account("systemProgram", { defaultValue: { kind: "publicKeyValueNode", publicKey: SYSTEM } })
        ],
        arguments: [
            argument("discriminator", num("u8"), omitted(3)),
            argument("amount", { kind: "amountTypeNode", decimals: 0, number: num("u64") }),
            argument("step", num("u16"), { defaultValue: numberValue(1) }),
            argument("memo", { kind: "optionTypeNode", prefix: num("u8"), item: sized("u8", text) })
        ],
        extraArguments: [argument("watchers", { kind: "arrayTypeNode", item: key, count: prefixed("u32") })],
        remainingAccounts: [{ kind: "instructionRemainingAccountsNode", value: { kind: "argumentValueNode", name: "watchers" }, isWritable: true }],
        byteDeltas: [{ kind: "instructionByteDeltaNode", value: { kind: "accountLinkNode", name: "counter" }, withHeader: true },
            { kind: "instructionByteDeltaNode", value: numberValue(8), withHeader: false, subtract: true }],
        discriminators: [byField]
    })],
    errors: [{ kind: "errorNode", name: "overflow", code: 6000, message: "The counter is full" }]
});
const counterDefinition = () => ({
    name: "counter", address: PROGRAM,
    instructions: { increment: {
        optionalAccounts: "omitted",
        accounts: [
            { name: "counter", writable: true, default: { pda: "counter", seeds: { authority: { account: "authority" } } } },
            { name: "authority", signer: true },
            { name: "payer", signer: true, writable: true, default: { payer: true } },
            { name: "log", optional: true },
            { name: "systemProgram", default: { address: SYSTEM } }
        ],
        args: [
            { name: "discriminator", type: "u8", value: 3 },
            { name: "amount", type: "u64" },
            { name: "step", type: "u16", default: { value: 1 } },
            { name: "memo", type: { kind: "option", item: { kind: "utf8", maxLength: 255, prefix: "u8" } } }
        ],
        extraArgs: [{ name: "watchers" }],
        remainingAccounts: [{ arg: "watchers", writable: true }],
        discriminators: [{ field: "discriminator" }],
        byteDeltas: [{ value: { account: "counter" } }, { value: 8, header: false, subtract: true }]
    } },
    accounts: { counter: {
        type: { kind: "struct", fields: [["discriminator", "u8"], ["version", "u8"], ["authority", "address"], ["count", "u64"], ["label", { kind: "utf8", length: 8 }],
            ["state", { kind: "union", tag: "u32", names: ["idle", "running", "halted"], variants: [
                [0, { kind: "struct", fields: [] }],
                [1, { kind: "struct", fields: [["since", "i64"], ["mode", { kind: "enum", variants: ["off", "on"] }]] }],
                [2, { kind: "tuple", items: ["u8", "address"] }]] }]] },
        size: 96, discriminators: [{ field: "discriminator", value: 1 }], fixed: { discriminator: 1 }, defaults: { version: 2 }, pda: "counter"
    } },
    pdas: { counter: { seeds: [{ bytes: utf8("counter") }, { name: "authority", type: "address" }, { programId: true }] } },
    errors: { overflow: { code: 6000, message: "The counter is full" } }
});

test("a Codama IDL reads into the definition a program would be given by hand, and the client behaves as that definition does", () => {
    const definition = artemisProgramDefinitionFromCodama(counterIdl());
    assert.deepStrictEqual(definition, counterDefinition());
    // The definition is plain data: it survives a structured copy and reads the same.
    assert.deepStrictEqual(structuredClone(definition), definition);

    const payer = signer(3), authority = signer(1);
    const client = artemisProgramFromCodama(counterIdl(), { payer }), byHand = defineArtemisProgram(counterDefinition(), { payer });
    const [derived] = findArtemisProgramAddress({ programAddress: PROGRAM, seeds: [utf8("counter"), decodeArtemisAddress(authority.address), decodeArtemisAddress(PROGRAM)] });
    const input = { authority, amount: 5, memo: "go", log: address(7), watchers: [address(9)] };
    const built = client.instructions.increment(input);
    assert.deepStrictEqual(built, {
        accounts: [{ address: derived, role: 1 }, { address: authority.address, role: 2, signer: authority }, { address: payer.address, role: 3, signer: payer },
            { address: address(7), role: 0 }, { address: SYSTEM, role: 0 }, { address: address(9), role: 1 }],
        byteDelta: 96 + 128 - 8, data: join(3, u64(5), 1, 0, 1, 2, utf8("go")), programAddress: PROGRAM
    });
    assert.deepStrictEqual(byHand.instructions.increment(input), built);
    assert.equal(client.instructions.increment({ authority, amount: 1n }).accounts.length, 4);
    assert.deepStrictEqual(client.parseInstruction(built).data, { discriminator: 3, amount: 5n, step: 1, memo: "go" });
    assert.deepStrictEqual(client.pdas.counter({ authority: authority.address })[0], derived);

    const record = { authority: authority.address, count: 9, label: "main", state: { __kind: "Running", since: -1, mode: 1 } };
    const data = client.accounts.counter.encode(record);
    assert.deepStrictEqual(data, join(1, 2, decodeArtemisAddress(authority.address), u64(9), utf8("main"), 0, 0, 0, 0, 1, 0, 0, 0, u64(-1), 1));
    assert.deepStrictEqual(byHand.accounts.counter.encode(record), data);
    assert.deepStrictEqual(client.accounts.counter.decode(data),
        { discriminator: 1, version: 2, authority: authority.address, count: 9n, label: "main", state: { __kind: "Running", since: -1n, mode: "on" } });
    assert.equal(client.identifyAccount(data), "counter");
    assert.equal(client.accounts.counter.size, 96);
    assert.deepStrictEqual(client.getError(6000), { code: 6000, name: "overflow", message: "The counter is full" });
});

test("an account's signer flag is resolved through its default as Codama resolves it before rendering a client", () => {
    const from = name => ({ kind: "accountValueNode", name }), fixed = { kind: "publicKeyValueNode", publicKey: SYSTEM };
    const inline = { kind: "pdaValueNode", pda: { kind: "pdaNode", name: "inline", programId: OTHER, seeds: [{ kind: "variablePdaSeedNode", name: "owner", type: key }] },
        seeds: [{ kind: "pdaSeedValueNode", name: "owner", value: from("signs") }], programId: from("plain") };
    const elsewhere = { kind: "pdaValueNode", pda: { kind: "pdaLinkNode", name: "vault", program: { kind: "programLinkNode", name: "other" } },
        seeds: [{ kind: "pdaSeedValueNode", name: "seed", value: { kind: "argumentValueNode", name: "seed" } }] };
    const choice = { kind: "conditionalValueNode", condition: { kind: "argumentValueNode", name: "mode" }, value: { kind: "enumValueNode", enum: link("mode"), variant: "on" },
        ifTrue: fixed, ifFalse: { kind: "conditionalValueNode", condition: from("plain"), ifTrue: { kind: "identityValueNode" } } };
    const cases = [
        ["signs", true, undefined, true, undefined],
        ["plain", false, undefined, undefined, undefined],
        ["bothSign", true, from("signs"), true, { account: "signs" }],
        ["onlyThis", true, from("plain"), "either", { account: "plain" }],
        ["onlyThat", false, from("signs"), "either", { account: "signs" }],
        ["neither", false, from("plain"), undefined, { account: "plain" }],
        ["eitherThenSigner", "either", from("signs"), "either", { account: "signs" }],
        ["chained", true, from("onlyThis"), "either", { account: "onlyThis" }],
        ["toAddress", true, fixed, "either", { address: SYSTEM }],
        ["plainToAddress", false, fixed, undefined, { address: SYSTEM }],
        ["toProgramId", true, { kind: "programIdValueNode" }, "either", { programId: true }],
        ["toProgram", true, { kind: "programLinkNode", name: "other" }, "either", { address: OTHER }],
        ["toDerived", true, inline, "either", { pda: { seeds: [{ name: "owner", type: "address" }], program: OTHER }, seeds: { owner: { account: "signs" } }, program: { account: "plain" } }],
        ["toDerivedElsewhere", "either", elsewhere, "either", { pda: { seeds: [{ bytes: Uint8Array.of(7, 0) }, { name: "seed", type: { kind: "utf8", maxLength: 32, remainder: true } }], program: OTHER }, seeds: { seed: { arg: "seed" } } }],
        ["toIdentity", true, { kind: "identityValueNode" }, true, { identity: true }],
        ["toPayer", "either", { kind: "payerValueNode" }, "either", { payer: true }],
        ["toChoice", "either", choice, "either", { when: { arg: "mode", is: "on" }, then: { address: SYSTEM }, else: { when: { account: "plain" }, then: { identity: true } } }],
        ["toResolver", true, { kind: "resolverValueNode", name: "pick" }, true, { resolver: "pick" }]
    ];
    const other = programNode("other", OTHER, { pdas: [{ kind: "pdaNode", name: "vault", seeds: [
        { kind: "constantPdaSeedNode", type: num("u16"), value: numberValue(7) }, { kind: "variablePdaSeedNode", name: "seed", type: text }] }] });
    const idl = root({
        definedTypes: [defined("mode", { kind: "enumTypeNode", variants: [empty("off"), empty("on")] })],
        instructions: [instruction("check", {
            accounts: cases.map(([name, isSigner, defaultValue]) => account(name, defaultValue === undefined ? { isSigner } : { isSigner, defaultValue })),
            arguments: [argument("mode", link("mode")), argument("seed", text)]
        })]
    }, [other]);
    const definition = artemisProgramDefinitionFromCodama(idl);
    assert.deepStrictEqual(definition.instructions.check.accounts, cases.map(([name, , , signs, fallback]) =>
        ({ name, ...(signs === undefined ? {} : { signer: signs }), ...(fallback === undefined ? {} : { default: fallback }) })));

    // The same rules decide what the client accepts: a default that cannot sign no longer forces a signature.
    const signs = signer(1), identity = signer(2), payer = signer(3);
    const client = defineArtemisProgram(definition, { identity, payer, resolvers: { pick: scope => scope.account("signs") } });
    const built = client.instructions.check({ signs, plain: address(5), mode: "on", seed: "s" });
    const byName = Object.fromEntries(cases.map(([name], i) => [name, built.accounts[i]]));
    assert.deepStrictEqual([byName.onlyThis, byName.toAddress, byName.toProgramId, byName.toProgram, byName.toChoice, byName.toResolver, byName.bothSign.signer, byName.toPayer.signer],
        [{ address: address(5), role: 0 }, { address: SYSTEM, role: 0 }, { address: PROGRAM, role: 0 }, { address: OTHER, role: 0 }, { address: SYSTEM, role: 0 },
            { address: signs.address, role: 2, signer: signs }, signs, payer]);
    assert.equal(byName.toDerived.address, findArtemisProgramAddress({ programAddress: address(5), seeds: [decodeArtemisAddress(signs.address)] })[0]);
    assert.equal(byName.toDerivedElsewhere.address, findArtemisProgramAddress({ programAddress: OTHER, seeds: [Uint8Array.of(7, 0), utf8("s")] })[0]);
    assert.equal(client.instructions.check({ signs, plain: address(5), mode: 0, seed: "s" }).accounts[cases.findIndex(([name]) => name === "toChoice")].signer, identity);
    // The second program of the IDL is read when it is asked for by name.
    assert.deepStrictEqual(artemisProgramDefinitionFromCodama(idl, { program: "other" }),
        { name: "other", address: OTHER, instructions: {}, accounts: {}, errors: {}, pdas: { vault: { seeds: [{ bytes: Uint8Array.of(7, 0) }, { name: "seed", type: { kind: "utf8", maxLength: 32, remainder: true } }] } } });
});

const typeOf = (node, options, definedTypes = []) =>
    artemisProgramDefinitionFromCodama(root({ definedTypes, instructions: [instruction("x", { arguments: [argument("value", node)] })] }), options).instructions.x.args[0].type;

test("each type node becomes the layout schema that writes the same bytes", () => {
    const array = (item, count) => ({ kind: "arrayTypeNode", item, count });
    const pairs = [
        [num("u8"), "u8"], [num("i128"), "i128"], [num("shortU16"), "shortU16"], [num("f64"), "f64"], [num("i8", "be"), "i8"],
        [{ kind: "dateTimeTypeNode", number: num("i64") }, "i64"], [{ kind: "solAmountTypeNode", number: num("u64") }, "u64"],
        [{ kind: "amountTypeNode", decimals: 2, unit: "USD", number: num("u32") }, "u32"],
        [key, "address"], [{ kind: "booleanTypeNode", size: num("u8") }, "bool"], [{ kind: "booleanTypeNode" }, "bool"],
        [text, { kind: "utf8", maxLength: 4096, remainder: true }], [bytes, { kind: "bytes", maxLength: 4096, remainder: true }],
        [sized("u32", text), { kind: "utf8", maxLength: 4096 }], [sized("u8", bytes), { kind: "bytes", maxLength: 255, prefix: "u8" }],
        [sized("u16", text), { kind: "utf8", maxLength: 4096, prefix: "u16" }], [sized("u64", bytes), { kind: "bytes", maxLength: 4096, prefix: "u64" }],
        [sized("u8", struct(field("body", bytes))), { kind: "sizePrefix", prefix: "u8", maxLength: 255,
            item: { kind: "struct", fields: [["body", { kind: "bytes", remainder: true, maxLength: 4096 }]] } }],
        [{ kind: "hiddenPrefixTypeNode", prefix: [constant({ kind: "preOffsetTypeNode", strategy: "padded", offset: 2, type: num("u8") }, numberValue(7))], type: num("u16") },
            { kind: "hiddenPrefix", bytes: Uint8Array.of(0, 0, 7), item: "u16" }],
        [sized("shortU16", link("name")), { kind: "utf8", maxLength: 4096, prefix: "shortU16" }],
        [{ kind: "fixedSizeTypeNode", size: 32, type: bytes }, { kind: "bytes", length: 32 }],
        [{ kind: "optionTypeNode", item: num("u64") }, { kind: "option", item: "u64" }],
        [{ kind: "optionTypeNode", item: key, prefix: num("u32") }, { kind: "option", item: "address", tag: "u32" }],
        [{ kind: "optionTypeNode", item: key, prefix: num("u8"), fixed: true }, { kind: "option", item: "address", tag: "u8", fixed: true }],
        [{ kind: "remainderOptionTypeNode", item: num("u16") }, { kind: "option", item: "u16", remainder: true }],
        [num("u32", "be"), { kind: "bigEndian", item: "u32" }],
        [{ kind: "zeroableOptionTypeNode", item: num("u8"), zeroValue: constant(num("u8"), numberValue(255)) },
            { kind: "option", item: "u8", tag: "none", noneValue: Uint8Array.of(255) }],
        [{ kind: "zeroableOptionTypeNode", item: key }, { kind: "option", item: "address", tag: "none" }],
        [array(num("u16"), { kind: "fixedCountNode", value: 3 }), { kind: "array", item: "u16", length: 3 }],
        [array(key, prefixed("u32")), { kind: "array", item: "address", maxLength: 4096 }],
        [array(key, prefixed("u8")), { kind: "array", item: "address", maxLength: 255, prefix: "u8" }],
        [array(num("u8"), { kind: "remainderCountNode" }), { kind: "array", item: "u8", maxLength: 4096, remainder: true }],
        [{ kind: "setTypeNode", item: key, count: prefixed("u32") }, { kind: "set", item: "address", maxLength: 4096 }],
        [{ kind: "mapTypeNode", key: num("u8"), value: sized("u32", text), count: prefixed("u16") }, { kind: "map", key: "u8", value: { kind: "utf8", maxLength: 4096 }, maxLength: 4096, prefix: "u16" }],
        [{ kind: "tupleTypeNode", items: [num("u8"), link("name")] }, { kind: "tuple", items: ["u8", { kind: "utf8", maxLength: 4096, remainder: true }] }],
        [struct(field("body", { kind: "hiddenPrefixTypeNode", prefix: [constant(num("u16"), numberValue(0x0102))],
            type: { kind: "hiddenSuffixTypeNode", suffix: [constant(bytes, hexValue("ff00")), constant(text, { kind: "stringValueNode", string: "ok" })], type: num("u32") } })),
            { kind: "struct", fields: [["body$before0", { kind: "constant", bytes: Uint8Array.of(2, 1) }], ["body", "u32"],
                ["body$after0", { kind: "constant", bytes: Uint8Array.of(0xff, 0) }], ["body$after1", { kind: "constant", bytes: utf8("ok") }]] }],
        [{ kind: "enumTypeNode", size: num("u16"), variants: [empty("a", { discriminator: 0 }), empty("b", { discriminator: 1 })] }, { kind: "enum", variants: ["a", "b"], tag: "u16" }],
        [{ kind: "enumTypeNode", variants: [empty("none"), { kind: "enumTupleVariantTypeNode", name: "some", tuple: { kind: "tupleTypeNode", items: [num("u64")] } }] },
            { kind: "union", names: ["none", "some"], variants: [[0, { kind: "struct", fields: [] }], [1, { kind: "tuple", items: ["u64"] }]] }],
        [{ kind: "sentinelTypeNode", sentinel: constant(bytes, hexValue("ffff")), type: array(num("u16"), { kind: "remainderCountNode" }) },
            { kind: "sentinelArray", item: "u16", sentinel: Uint8Array.of(255, 255), maxLength: 4096 }],
        [link("nested"), { kind: "struct", fields: [["name", { kind: "utf8", maxLength: 4096 }], ["twice", { kind: "array", item: { kind: "utf8", maxLength: 4096 }, length: 2 }]] }]
    ];
    const types = [defined("name", text), defined("short", sized("u32", link("name"))),
        defined("nested", struct(field("name", link("short")), field("twice", array(link("short"), { kind: "fixedCountNode", value: 2 }))))];
    for (const [node, schema] of pairs) {
        assert.deepStrictEqual(typeOf(node, undefined, types), schema, JSON.stringify(node));
        compileArtemisLayout(schema);
    }
    // The limits a caller sets bound every length the IDL leaves open, and a prefix bounds its own.
    assert.deepStrictEqual(typeOf(text, { maxLength: 10 }), { kind: "utf8", maxLength: 10, remainder: true });
    assert.deepStrictEqual(typeOf(sized("u8", bytes), { maxLength: 10 }), { kind: "bytes", maxLength: 10, prefix: "u8" });
    assert.deepStrictEqual(typeOf(sized("u16", bytes), { maxLength: 100000 }), { kind: "bytes", maxLength: 65535, prefix: "u16" });
    const account = (options) => artemisProgramDefinitionFromCodama(root({ accounts: [{ kind: "accountNode", name: "blob", data: struct(field("data", sized("u32", bytes))) }] }), options).accounts.blob;
    assert.deepStrictEqual(account(), { type: { kind: "struct", fields: [["data", { kind: "bytes", maxLength: 65536 }]] } });
    assert.deepStrictEqual(account({ maxLength: 8, maxAccountLength: 1024 }).type.fields[0][1].maxLength, 1024);
    for (const options of [{ maxLength: 0 }, { maxAccountLength: 1.5 }, { maxLength: -1 }]) assert.throws(() => typeOf(text, options), RangeError);
});

test("values, discriminators, sizes and remaining accounts are carried over as written", () => {
    const value = (node, type = num("u8")) => artemisProgramDefinitionFromCodama(root({ instructions: [instruction("x", { arguments: [argument("value", type, { defaultValue: node })] })] })).instructions.x.args[0].default;
    const bytesAs = (encoding, data) => ({ kind: "bytesValueNode", encoding, data });
    assert.throws(() => value(bytesAs("utf8", "\ud800")), /surrogate/);
    assert.deepStrictEqual([
        value(numberValue(4)), value({ kind: "stringValueNode", string: "x" }), value({ kind: "booleanValueNode", boolean: true }), value({ kind: "noneValueNode" }),
        value({ kind: "someValueNode", value: numberValue(4) }), value({ kind: "enumValueNode", enum: link("mode"), variant: "on" }),
        value({ kind: "arrayValueNode", items: [numberValue(1), { kind: "tupleValueNode", items: [numberValue(2)] }] }),
        value(bytesAs("base16", "0aff")), value(bytesAs("base58", "2g")), value(bytesAs("base64", "AQI=")), value(bytesAs("utf8", "hi")),
        value(constant(num("u32"), numberValue(258))), value({ kind: "publicKeyValueNode", publicKey: SYSTEM }), value({ kind: "argumentValueNode", name: "other" })
    ], [
        { value: 4 }, { value: "x" }, { value: true }, { value: null }, { value: 4 }, { value: "on" }, { value: [1, [2]] },
        { value: Uint8Array.of(10, 255) }, { value: Uint8Array.of(97) }, { value: Uint8Array.of(1, 2) }, { value: utf8("hi") },
        { value: Uint8Array.of(2, 1, 0, 0) }, { address: SYSTEM }, { arg: "other" }
    ]);
    // A field may be named anything, including what every object already answers to.
    const record = value({ kind: "structValueNode", fields: [{ kind: "structFieldValueNode", name: "__proto__", value: numberValue(1) }, { kind: "structFieldValueNode", name: "b", value: numberValue(2) }] }).value;
    assert.deepStrictEqual(Object.keys(record), ["__proto__", "b"]);
    assert.equal(Object.getPrototypeOf(record), Object.prototype);
    const hostile = artemisProgramDefinitionFromCodama(root({ instructions: [instruction("__proto__"), instruction("ok")] }));
    assert.deepStrictEqual(Object.keys(hostile.instructions), ["__proto__", "ok"]);
    assert.equal(Object.getPrototypeOf(hostile.instructions), Object.prototype);
    assert.throws(() => defineArtemisProgram(hostile), TypeError);

    const definition = artemisProgramDefinitionFromCodama(root({
        accounts: [
            { kind: "accountNode", name: "sized", data: struct(field("value", num("u64"))), discriminators: [{ kind: "sizeDiscriminatorNode", size: 8 }] },
            { kind: "accountNode", name: "tagged", data: link("taggedData"), discriminators: [{ kind: "constantDiscriminatorNode", constant: constant(bytes, hexValue("a1b2")), offset: 4 }] }
        ],
        definedTypes: [defined("taggedData", link("taggedInner")), defined("taggedInner", struct(field("head", num("u32")), field("tag", { kind: "fixedSizeTypeNode", size: 2, type: bytes })))],
        instructions: [instruction("grow", {
            arguments: [argument("discriminator", { kind: "fixedSizeTypeNode", size: 2, type: bytes }, { defaultValue: hexValue("0102"), defaultValueStrategy: "omitted" }), argument("space", num("u64"))],
            extraArguments: [argument("signers", key, { defaultValue: { kind: "arrayValueNode", items: [] } })],
            remainingAccounts: [{ kind: "instructionRemainingAccountsNode", value: { kind: "argumentValueNode", name: "signers" }, isSigner: true },
                { kind: "instructionRemainingAccountsNode", value: { kind: "resolverValueNode", name: "extras" }, isSigner: "either", isWritable: true, isOptional: true }],
            byteDeltas: [{ kind: "instructionByteDeltaNode", value: { kind: "argumentValueNode", name: "space" }, withHeader: true },
                { kind: "instructionByteDeltaNode", value: { kind: "resolverValueNode", name: "more" }, withHeader: true },
                { kind: "instructionByteDeltaNode", value: { kind: "resolverValueNode", name: "less" }, withHeader: false, subtract: true }],
            discriminators: [{ kind: "constantDiscriminatorNode", constant: constant(bytes, hexValue("0102")), offset: 0 }, { kind: "sizeDiscriminatorNode", size: 10 }]
        })]
    }));
    assert.deepStrictEqual(definition.accounts, {
        sized: { type: { kind: "struct", fields: [["value", "u64"]] }, discriminators: [{ size: 8 }] },
        tagged: { type: { kind: "struct", fields: [["head", "u32"], ["tag", { kind: "bytes", length: 2 }]] }, discriminators: [{ bytes: Uint8Array.of(0xa1, 0xb2), offset: 4 }] }
    });
    assert.deepStrictEqual(definition.instructions.grow, {
        accounts: [],
        args: [{ name: "discriminator", type: { kind: "bytes", length: 2 }, value: Uint8Array.of(1, 2) }, { name: "space", type: "u64" }],
        extraArgs: [{ name: "signers", default: { value: [] } }],
        remainingAccounts: [{ arg: "signers", signer: true }, { resolver: "extras", signer: "either", writable: true }],
        discriminators: [{ bytes: Uint8Array.of(1, 2), offset: 0 }, { size: 10 }],
        byteDeltas: [{ value: { arg: "space" } }, { value: { resolver: "more" }, header: true }, { value: { resolver: "less" }, header: false, subtract: true }]
    });
    const extra = signer(4);
    const client = defineArtemisProgram(definition, { resolvers: { extras: () => [extra, address(5)], more: () => 10, less: scope => Number(scope.argument("space")) / 2 } });
    assert.deepStrictEqual(client.instructions.grow({ space: 100, signers: [extra] }), {
        accounts: [{ address: extra.address, role: 2, signer: extra }, { address: extra.address, role: 3, signer: extra }, { address: address(5), role: 1 }],
        byteDelta: 100 + 128 + 10 + 128 - 50, data: join(1, 2, u64(100)), programAddress: PROGRAM
    });
    assert.equal(client.identifyInstruction(join(1, 2, u64(1))), "grow");
    assert.equal(client.identifyInstruction(join(1, 2, u64(1), 0)), undefined);
    assert.deepStrictEqual([client.identifyAccount(u64(3)), client.identifyAccount(join(0, 0, 0, 0, 0xa1, 0xb2)), client.identifyAccount(join(0, 0, 0, 0, 0xa1, 0xb3)), client.accounts.sized.size],
        ["sized", "tagged", undefined, 8]);
});

test("a node this reader cannot express is refused by name and path, or listed when the caller asks to skip it", () => {
    const at = "counter.instructions.x.arguments.value";
    const array = (item, count) => ({ kind: "arrayTypeNode", item, count });
    const types = [defined("node", struct(field("next", { kind: "optionTypeNode", item: link("node") }))), defined("word", num("u16"))];
    for (const [node, message, path] of [
        [{ kind: "sizePrefixTypeNode", prefix: num("u32", "be"), type: text }, "Expected a little-endian prefix", at],
        [num("u512"), "Expected a number type, found numberTypeNode", at],
        [{ kind: "postOffsetTypeNode", offset: 4, strategy: "padded", type: num("u8") }, "Unsupported type postOffsetTypeNode", at],
        [{ kind: "preOffsetTypeNode", offset: 4, strategy: "absolute", type: num("u8") }, "Unsupported type preOffsetTypeNode", at],
        [{ kind: "hiddenPrefixTypeNode", prefix: [], type: num("u8") }, "Expected one hidden prefix", at],
        [{ kind: "stringTypeNode", encoding: "base58" }, "Text encoded as base58 is not supported", at],
        [{ kind: "zeroableOptionTypeNode", item: num("u8"), zeroValue: numberValue(255) }, "Expected a constant, found numberValueNode", at],
        [{ kind: "enumTypeNode", variants: [empty("a", { discriminator: 1 }), empty("b", { discriminator: 0 })] }, "Enum variants numbered out of order are not supported", at],
        [{ kind: "booleanTypeNode", size: num("u32") }, "A boolean wider than one byte is not supported", at],
        [{ kind: "setTypeNode", item: key, count: { kind: "fixedCountNode", value: 2 } }, "A set needs a count prefix", at],
        [{ kind: "mapTypeNode", key, value: key, count: { kind: "remainderCountNode" } }, "A map needs a count prefix", at],
        [sized("u8", num("u8")), "Only text and bytes can be given a length here, found numberTypeNode", at],
        [sized("i16", text), "A length cannot be written as i16", at],
        [{ kind: "optionTypeNode", item: key, prefix: num("u64") }, "A tag cannot be written as u64", at],
        [array(key, { kind: "someCountNode" }), "Unknown count someCountNode", at],
        [array(key, prefixed("f32")), "A length cannot be written as f32", at],
        [{ kind: "sentinelTypeNode", sentinel: constant(bytes, hexValue("00")), type: text }, "A sentinel is supported after an array only", at],
        [link("ghost"), "Nothing named ghost in counter.definedTypes", at],
        [link("word", "elsewhere"), "The IDL holds no program named elsewhere", at],
        [link("node"), "A type that contains itself is not supported", at + "<node>.next"],
        [{ kind: "tupleTypeNode", items: [num("u8"), struct(field("inner", { kind: "bitArrayTypeNode" }))] }, "Unsupported type bitArrayTypeNode", at + "[1].inner"],
        [undefined, "Unsupported type undefined", at]
    ]) {
        assert.throws(() => typeOf(node, undefined, types), error => {
            assert.ok(error instanceof ArtemisCodamaError, String(error));
            assert.deepStrictEqual([error.path, error.message, error.name], [path, message + " at " + path, "ArtemisCodamaError"]);
            return true;
        }, message);
    }
    const refusal = (extra, message, path) => assert.throws(() => artemisProgramDefinitionFromCodama(root(extra)),
        error => error instanceof ArtemisCodamaError && error.path === path && error.message === message + " at " + path, message);
    const withDefault = defaultValue => ({ instructions: [instruction("x", { arguments: [argument("value", num("u8"), { defaultValue })] })] });
    refusal(withDefault({ kind: "enumValueNode", enum: link("mode"), variant: "on", value: { kind: "tupleValueNode", items: [] } }), "Enum values with a payload are not supported", at);
    refusal(withDefault({ kind: "bytesValueNode", encoding: "utf16", data: "" }), "Bytes encoded as utf16 are not supported", at);
    refusal(withDefault({ kind: "mapValueNode", entries: [] }), "Unsupported value mapValueNode", at);
    refusal(withDefault({ kind: "conditionalValueNode", condition: numberValue(1), ifTrue: numberValue(1) }), "Unknown condition numberValueNode", at);
    refusal({ instructions: [instruction("x", { discriminators: [{ kind: "otherDiscriminatorNode" }] })] }, "Unknown discriminator otherDiscriminatorNode", "counter.instructions.x.discriminators");
    refusal({ instructions: [instruction("x", { remainingAccounts: [{ kind: "instructionRemainingAccountsNode", value: numberValue(1) }] })] }, "Unknown source numberValueNode", "counter.instructions.x.remainingAccounts");
    refusal({ instructions: [instruction("x", { byteDeltas: [{ kind: "instructionByteDeltaNode", value: { kind: "stringValueNode", string: "8" } }] })] }, "Unknown size stringValueNode", "counter.instructions.x.byteDeltas");
    refusal({ instructions: [instruction("x", { accounts: [account("a", { defaultValue: { kind: "pdaValueNode", pda: { kind: "pdaLinkNode", name: "ghost" }, seeds: [] } })] })] }, "Nothing named ghost in counter.pdas", "counter.instructions.x.accounts.a");
    refusal({ pdas: [{ kind: "pdaNode", name: "p", seeds: [{ kind: "otherSeedNode" }] }] }, "Unknown seed otherSeedNode", "counter.pdas.p.seeds[0]");
    refusal({ accounts: [{ kind: "accountNode", name: "a", data: num("u8") }] }, "Expected account data to be a struct, found numberTypeNode", "counter.accounts.a");
    refusal({ accounts: [{ kind: "accountNode", name: "a", data: struct(field("discriminator", num("u8"))), discriminators: [byField] }] }, "Field discriminator has no value to compare", "counter.accounts.a.discriminators");
    refusal({ accounts: [{ kind: "accountNode", name: "a", data: struct(field("x", num("u8"))), discriminators: [{ kind: "otherDiscriminatorNode" }] }] }, "Unknown discriminator otherDiscriminatorNode", "counter.accounts.a.discriminators");

    for (const [source, options] of [[null], [{}], [{ kind: "rootNode", standard: "anchor", program: programNode("a", PROGRAM) }], [{ kind: "rootNode", standard: "codama" }],
        [counterIdl().program], [counterIdl(), { program: "missing" }], [counterIdl(), null], [counterIdl(), "counter"]]) {
        assert.throws(() => artemisProgramDefinitionFromCodama(source, options), TypeError);
    }

    // With skipUnsupported, what cannot be expressed is listed and everything else still works.
    const idl = counterIdl(), bad = { kind: "postOffsetTypeNode", offset: 4, type: num("u8") };
    idl.program.instructions.push(instruction("patch", { arguments: [argument("discriminator", num("u8"), omitted(4)), argument("where", bad)], discriminators: [byField] }));
    idl.program.accounts.push({ kind: "accountNode", name: "sparse", data: struct(field("flags", { kind: "bitArrayTypeNode" })) });
    idl.program.pdas.push({ kind: "pdaNode", name: "odd", seeds: [{ kind: "variablePdaSeedNode", name: "seed", type: num("u512") }] });
    assert.throws(() => artemisProgramDefinitionFromCodama(idl), ArtemisCodamaError);
    assert.equal(artemisProgramDefinitionFromCodama(counterIdl()).unsupported, undefined);
    const partial = artemisProgramDefinitionFromCodama(idl, { skipUnsupported: true });
    assert.deepStrictEqual(partial, { ...counterDefinition(), unsupported: [
        { group: "instructions", name: "patch", path: "counter.instructions.patch.arguments.where", reason: "Unsupported type postOffsetTypeNode at counter.instructions.patch.arguments.where" },
        { group: "accounts", name: "sparse", path: "counter.accounts.sparse.flags", reason: "Unsupported type bitArrayTypeNode at counter.accounts.sparse.flags" },
        { group: "pdas", name: "odd", path: "counter.pdas.odd.seeds[0]", reason: "Expected a number type, found numberTypeNode at counter.pdas.odd.seeds[0]" }
    ] });
    const client = artemisProgramFromCodama(idl, { skipUnsupported: true, payer: signer(3) });
    assert.deepStrictEqual([Object.keys(client.instructions), Object.keys(client.accounts), Object.keys(client.pdas)], [["increment"], ["counter"], ["counter"]]);
    assert.equal(client.identifyInstruction(Uint8Array.of(4, 0)), undefined);
    assert.deepStrictEqual(artemisProgramDefinitionFromCodama(counterIdl(), { skipUnsupported: true }).unsupported, []);
    // Skipping is for what the reader cannot express. An IDL that contradicts itself is still an error.
    const broken = counterIdl();
    broken.program.accounts.push({ kind: "accountNode", name: "broken", data: struct(field("tag", { kind: "hiddenPrefixTypeNode", prefix: [constant(num("u8"), numberValue(999))], type: num("u8") })) });
    assert.throws(() => artemisProgramDefinitionFromCodama(broken, { skipUnsupported: true }), RangeError);
});

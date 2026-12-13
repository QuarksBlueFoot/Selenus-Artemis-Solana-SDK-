"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { defineArtemisProgram, ArtemisProgramError } = require("./programs-core.js");
const { findArtemisProgramAddress } = require("./keys-core.js");
const { encodeArtemisAddress, decodeArtemisAddress } = require("./address-core.js");

const address = n => encodeArtemisAddress(new Uint8Array(32).fill(n));
const PROGRAM = address(200), OTHER = address(201), SYSTEM = "1".repeat(32);
const signer = n => ({ address: address(n), signTransactions: async () => [] });
const READONLY = 0, WRITABLE = 1, READONLY_SIGNER = 2, WRITABLE_SIGNER = 3;
const u64 = value => { const out = new Uint8Array(8); new DataView(out.buffer).setBigUint64(0, BigInt(value), true); return out; };
const join = (...parts) => Uint8Array.from(parts.flatMap(part => typeof part === "number" ? [part] : Array.from(part)));
const refused = (run, reason) => assert.throws(run, error => error instanceof ArtemisProgramError && error.reason === reason, reason);
const TAG = Uint8Array.of(9, 8, 7, 6, 5, 4, 3, 2);

function vault(options) {
    return defineArtemisProgram({
        name: "vault",
        address: PROGRAM,
        instructions: {
            deposit: {
                accounts: [
                    { name: "owner", signer: true, writable: true },
                    { name: "vault", writable: true, default: { pda: "vault", seeds: { owner: { account: "owner" }, index: { arg: "index" } } } },
                    { name: "funder", signer: "either", writable: true, default: { account: "owner" } },
                    { name: "referrer", optional: true },
                    { name: "systemProgram", default: { address: SYSTEM } },
                    { name: "self", default: { programId: true } }
                ],
                args: [
                    { name: "discriminator", type: "u8", value: 7 },
                    { name: "amount", type: "u64" },
                    { name: "index", type: "u16", default: { value: 3 } },
                    { name: "bump", type: "u8", default: { bump: "vault" } },
                    { name: "memo", type: { kind: "option", item: { kind: "utf8", maxLength: 16, prefix: "u8" } } },
                    { name: "mode", type: { kind: "enum", variants: ["open", "locked"] }, default: { value: "open" } }
                ],
                remainingAccounts: [{ arg: "cosigners", signer: true }, { arg: "watchers", writable: true }],
                byteDeltas: [{ value: { account: "vault" } }, { value: { arg: "extra" }, header: false }, { value: 4, header: false, subtract: true }]
            },
            close: {
                optionalAccounts: "omitted",
                accounts: [
                    { name: "vault", writable: true },
                    { name: "authority", signer: true, default: { identity: true } },
                    { name: "payer", signer: "either", writable: true, default: { payer: true } },
                    { name: "receiver", writable: true, optional: true, default: { when: { arg: "sweep" }, then: { account: "authority" } } },
                    { name: "audit", optional: true, default: { when: { arg: "level", is: 2 }, then: { resolver: "auditFor" }, else: { when: { account: "receiver" }, else: { address: OTHER } } } }
                ],
                args: [{ name: "discriminator", type: { kind: "bytes", length: 8 }, value: TAG }, { name: "level", type: "u8", default: { value: 0 } }],
                extraArgs: [{ name: "sweep" }]
            },
            ping: { args: [{ name: "discriminator", type: "u8", value: 9 }] }
        },
        accounts: {
            vault: { type: { kind: "struct", fields: [["owner", "address"], ["total", "u64"], ["bump", "u8"]] }, size: 41 }
        },
        pdas: {
            vault: { seeds: [{ type: { kind: "utf8", maxLength: 32, remainder: true }, value: "vault" }, { name: "owner", type: "address" }, { name: "index", type: "u16" }] },
            mirror: { program: OTHER, seeds: [{ bytes: [1, 2] }, { programId: true }, { name: "id", type: "u64" }] }
        },
        errors: { vaultFrozen: { code: 6000, message: "The vault is frozen" }, tooSmall: { code: 6001 } }
    }, options);
}
const vaultAddress = (owner, index, program = PROGRAM) =>
    findArtemisProgramAddress({ programAddress: program, seeds: ["vault", decodeArtemisAddress(owner), Uint8Array.of(index & 255, index >> 8)] });

test("an instruction carries the accounts, roles, defaults and data its definition describes", () => {
    const program = vault(), owner = signer(1), watcher = address(9), cosigner = signer(8);
    const [derived, bump] = vaultAddress(owner.address, 3);
    const built = program.instructions.deposit({ owner, amount: 5, extra: 10n, cosigners: [cosigner], watchers: [watcher] });
    assert.deepStrictEqual(built, {
        accounts: [
            { address: owner.address, role: WRITABLE_SIGNER, signer: owner },
            { address: derived, role: WRITABLE },
            { address: owner.address, role: WRITABLE_SIGNER, signer: owner },
            { address: PROGRAM, role: READONLY },
            { address: SYSTEM, role: READONLY },
            { address: PROGRAM, role: READONLY },
            { address: cosigner.address, role: READONLY_SIGNER, signer: cosigner },
            { address: watcher, role: WRITABLE }
        ],
        byteDelta: 41 + 128 + 10 - 4,
        data: join(7, u64(5), 3, 0, bump, 0, 0),
        programAddress: PROGRAM
    });
    assert.ok(Object.isFrozen(built) && Object.isFrozen(built.accounts) && built.accounts.every(Object.isFrozen));

    // Everything given: a derived address with its own bump, an account meta taken as it is, Kit's option object, an enum by position.
    const funder = address(4), meta = { address: address(5), role: WRITABLE_SIGNER, signer: owner };
    const given = program.instructions.deposit({ owner: meta, vault: [address(6), 250], funder, referrer: address(7), systemProgram: address(10), self: address(11),
        amount: 2n ** 64n - 1n, index: 513, memo: { __option: "Some", value: "hi" }, mode: 1, extra: 0 }, { programAddress: { address: OTHER } });
    assert.deepStrictEqual(given.accounts, [
        { address: address(5), role: WRITABLE_SIGNER, signer: owner }, { address: address(6), role: WRITABLE }, { address: funder, role: WRITABLE },
        { address: address(7), role: READONLY }, { address: address(10), role: READONLY }, { address: address(11), role: READONLY }
    ]);
    assert.deepStrictEqual(given.data, join(7, new Uint8Array(8).fill(255), 1, 2, 250, 1, 2, 104, 105, 1));
    assert.equal(given.programAddress, OTHER);
    assert.deepStrictEqual(program.instructions.deposit({ owner, amount: 1n, memo: { __option: "None" }, extra: 0 }).data, join(7, u64(1), 3, 0, bump, 0, 0));
    // The derived account follows the program the instruction is built for, and the argument it is derived from.
    const moved = program.instructions.deposit({ owner, amount: 1n, index: 9, extra: 0 }, { programAddress: OTHER });
    assert.equal(moved.accounts[1].address, vaultAddress(owner.address, 9, OTHER)[0]);
    // So does the placeholder for an optional account that is left out, and reading the instruction back removes it again.
    assert.deepStrictEqual([moved.accounts[3], moved.accounts[5], moved.programAddress], [{ address: OTHER, role: READONLY }, { address: OTHER, role: READONLY }, OTHER]);
    assert.deepStrictEqual([program.parseInstruction(moved).accounts.referrer, program.parseInstruction(moved).programAddress], [undefined, OTHER]);

    // Optional accounts that are left out are dropped when the instruction says so, and conditions choose between defaults.
    // An account that is not declared a signer does not sign, even when a signer is passed for it.
    const authority = signer(2), payer = signer(3);
    const closing = vault({ identity: authority, payer, resolvers: { auditFor: scope => scope.argument("level") === 2 && scope.account("vault") === address(6) && scope.programAddress === PROGRAM ? address(12) : undefined } });
    assert.deepStrictEqual(closing.instructions.close({ vault: address(6), receiver: address(7) }), {
        accounts: [{ address: address(6), role: WRITABLE }, { address: authority.address, role: READONLY_SIGNER, signer: authority }, { address: payer.address, role: WRITABLE_SIGNER, signer: payer }, { address: address(7), role: WRITABLE }],
        data: join(TAG, 0), programAddress: PROGRAM
    });
    assert.deepStrictEqual(closing.instructions.close({ vault: address(6) }).accounts.map(account => account.address), [address(6), authority.address, payer.address, OTHER]);
    assert.deepStrictEqual(closing.instructions.close({ vault: address(6), sweep: true, level: 2 }).accounts.map(account => [account.address, account.role]),
        [[address(6), WRITABLE], [authority.address, READONLY_SIGNER], [payer.address, WRITABLE_SIGNER], [authority.address, WRITABLE], [address(12), READONLY]]);
    // A payer given to the call wins over the one given to the program, and an address as payer does not sign.
    const other = signer(14);
    assert.deepStrictEqual(closing.instructions.close({ vault: address(6) }, { payer: address(13), identity: other }).accounts.slice(1, 3),
        [{ address: other.address, role: READONLY_SIGNER, signer: other }, { address: address(13), role: WRITABLE }]);
    // A size a resolver gives is taken as it is; the account header is added only when the definition asks for it.
    const sizedBy = defineArtemisProgram({ address: PROGRAM, instructions: { grow: { accounts: [{ name: "target", writable: true }],
        byteDeltas: [{ value: { resolver: "size" } }, { value: { resolver: "size" }, header: true }] } } }, { resolvers: { size: scope => scope.account("target") === address(1) ? 10 : 0 } });
    assert.equal(sizedBy.instructions.grow({ target: address(1) }).byteDelta, 10 + 10 + 128);
    // An instruction that names no accounts carries no account list.
    assert.deepStrictEqual(program.instructions.ping(), { data: Uint8Array.of(9), programAddress: PROGRAM });
    assert.deepStrictEqual(Object.keys(program.instructions.ping(null)), ["data", "programAddress"]);
    assert.deepStrictEqual(program.instructions.deposit.accountNames, ["owner", "vault", "funder", "referrer", "systemProgram", "self"]);
});

test("an input that cannot be built is refused by name, and a definition that cannot be compiled is refused when it is defined", () => {
    const program = vault(), owner = signer(1);
    refused(() => program.instructions.deposit({ amount: 1n }), "missing-account");
    refused(() => program.instructions.deposit({ owner }), "missing-argument");
    // The argument an account size is taken from is needed even though it is not written to the data.
    refused(() => program.instructions.deposit({ owner, amount: 1n }), "missing-argument");
    refused(() => program.instructions.deposit({ owner: owner.address, amount: 1n }), "must-sign");
    refused(() => program.instructions.deposit({ owner, amount: 1n, vault: address(6) }), "not-derived");
    refused(() => program.instructions.deposit({ owner, amount: 1n, cosigners: [address(8)] }), "must-sign");
    refused(() => program.instructions.deposit({ owner, amount: 1n, watchers: [null] }), "missing-account");
    refused(() => program.instructions.close({ vault: address(6) }), "missing-account");
    refused(() => vault({ identity: owner, payer: owner }).instructions.close({ vault: address(6), level: 2 }), "missing-resolver");
    // A resolver is one the caller listed, not something its object inherits.
    refused(() => vault({ identity: owner, payer: owner, resolvers: Object.create({ auditFor: () => address(12) }) }).instructions.close({ vault: address(6), level: 2 }), "missing-resolver");
    refused(() => program.pdas.vault({ owner: owner.address }), "missing-seed");
    assert.throws(() => program.instructions.deposit({ owner, amount: 1n, extra: 0, watchers: address(9) }), TypeError);
    assert.throws(() => program.instructions.deposit("owner"), TypeError);
    assert.throws(() => program.instructions.deposit({ owner, amount: 1.5 }), RangeError);
    assert.throws(() => program.instructions.deposit({ owner, amount: 1n, memo: "seventeen letters" }), RangeError);
    // A number beyond the safe range is not widened.
    assert.throws(() => program.instructions.deposit({ owner, amount: 2 ** 60 }), RangeError);

    const base = { address: PROGRAM };
    const cycle = defineArtemisProgram({ ...base, instructions: { loop: { accounts: [{ name: "a", default: { account: "b" } }, { name: "b", default: { account: "a" } }] } } });
    refused(() => cycle.instructions.loop({}), "cycle");
    assert.equal(cycle.instructions.loop({ b: address(1) }).accounts[0].address, address(1));
    for (const definition of [
        null, {}, { address: PROGRAM, name: "__proto__" },
        { ...base, instructions: { constructor: {} } },
        { ...base, instructions: { a: { accounts: [{ name: "toString" }] } } },
        { ...base, instructions: { a: { accounts: [{ name: "x" }, { name: "x" }] } } },
        { ...base, instructions: { a: { accounts: [{ name: "x" }], args: [{ name: "x", type: "u8" }] } } },
        { ...base, instructions: { a: { accounts: [{ name: "x", signer: "sometimes" }] } } },
        { ...base, instructions: { a: { accounts: [{ name: "x", default: { account: "missing" } }] } } },
        { ...base, instructions: { a: { accounts: [{ name: "x", default: { unknown: true } }] } } },
        { ...base, instructions: { a: { accounts: [{ name: "x", default: { pda: "missing" } }] } } },
        { ...base, instructions: { a: { optionalAccounts: "sometimes" } } },
        { ...base, instructions: { a: { args: [{ name: "x", type: "u8" }], discriminators: [{ field: "x" }] } } },
        { ...base, instructions: { a: { args: [{ name: "n", type: { kind: "utf8", maxLength: 4 } }, { name: "x", type: "u8", value: 1 }], discriminators: [{ field: "x" }] } } },
        { ...base, instructions: { a: { byteDeltas: [{ value: { account: "missing" } }] } } },
        { ...base, accounts: { a: { type: { kind: "struct", fields: [["x", "u8"]] }, size: 1, discriminators: [{ size: 2 }] } } },
        { ...base, accounts: { a: { type: { kind: "struct", fields: [["x", "u8"]] }, discriminators: [{ field: "y", value: 1 }] } } },
        { ...base, errors: { a: { code: 1 }, b: { code: 1 } } },
        { ...base, errors: { a: { code: -1 } } },
        { ...base, pdas: { a: { seeds: [{ name: "hasOwnProperty", type: "u8" }] } } }
    ]) assert.throws(() => defineArtemisProgram(definition), TypeError, JSON.stringify(definition));
    assert.throws(() => defineArtemisProgram({ ...base }, "options"), TypeError);
    // What the layout engine refuses, it refuses here too.
    assert.throws(() => defineArtemisProgram({ address: "not an address" }), RangeError);
    assert.throws(() => defineArtemisProgram({ ...base, instructions: { a: { args: [{ name: "x", type: "u9" }] } } }), RangeError);
});

test("instructions are identified by one lookup that agrees with trying each in order, and parsed back by name", () => {
    const sized = (name, args, extra) => [name, { args, ...extra }];
    const fixed = (type, value) => ({ name: "discriminator", type, value });
    const entries = [
        sized("first", [fixed("u8", 1)]),
        sized("second", [fixed("u8", 2), { name: "amount", type: "u64" }]),
        sized("secondAgain", [fixed("u8", 2)]),
        sized("wide", [fixed("u32", 0x01020304)]),
        sized("anchorA", [fixed({ kind: "bytes", length: 8 }, Uint8Array.of(10, 11, 12, 13, 1, 1, 1, 1))]),
        sized("anchorB", [fixed({ kind: "bytes", length: 8 }, Uint8Array.of(10, 11, 12, 13, 2, 2, 2, 2))]),
        sized("late", [{ name: "pad", type: "u16" }, { name: "kind", type: "u8", value: 5 }]),
        sized("both", [fixed("u8", 3), { name: "pad", type: "u8" }, { name: "kind", type: "u8", value: 6 }]),
        sized("exact", [{ name: "pad", type: { kind: "bytes", length: 3 } }], { discriminators: [{ size: 3 }] }),
        sized("raw", [{ name: "rest", type: { kind: "bytes", maxLength: 64, remainder: true } }], { discriminators: [{ bytes: [0xaa, 0xbb], offset: 1 }, { size: 5 }] }),
        sized("ignored", [fixed("u8", 1)], { discriminators: [] })
    ];
    const program = defineArtemisProgram({ address: PROGRAM, instructions: Object.fromEntries(entries) });
    const known = [
        [[1], "first"], [[1, 9, 9], "first"], [[2, 0, 0], "second"], [[2], "second"], [[4, 3, 2, 1], "wide"], [[4, 3, 2], "exact"],
        [[10, 11, 12, 13, 1, 1, 1, 1], "anchorA"], [[10, 11, 12, 13, 2, 2, 2, 2, 7], "anchorB"], [[10, 11, 12, 13, 3, 3, 3, 3], "ignored"],
        [[0, 0, 5], "late"], [[3, 0, 6], "both"], [[3, 0, 7], "exact"], [[0, 0xaa, 0xbb, 0, 0], "raw"], [[], "ignored"], [[200], "ignored"],
        // Data that carries two discriminators belongs to the instruction defined first, wherever each is looked up.
        [[2, 0, 5], "second"], [[1, 0xaa, 0xbb, 0, 0], "first"], [[3, 0, 5], "late"], [[4, 3, 5, 1], "late"], [[9, 0xaa, 5, 0, 0], "late"]
    ];
    for (const [bytes, name] of known) assert.equal(program.identifyInstruction(Uint8Array.from(bytes)), name, bytes.join());
    assert.equal(program.identifyInstruction({ data: Uint8Array.of(1) }), "first");
    assert.equal(program.identifyInstruction({ programAddress: PROGRAM }), "ignored");
    assert.throws(() => program.identifyInstruction("01"), TypeError);

    // The index answers as a walk through the definitions in order does, on data built to land near every discriminator.
    const strict = defineArtemisProgram({ address: PROGRAM, instructions: Object.fromEntries(entries.slice(0, -1)) });
    let seed = 0x1234abcd;
    const next = n => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed % n; };
    const starts = known.map(([bytes]) => bytes);
    let named = 0;
    for (let round = 0; round < 20000; round++) {
        const data = Uint8Array.from(starts[next(starts.length)]).slice(0, 9), grown = new Uint8Array(next(3) === 0 ? data.length : next(12));
        grown.set(data.subarray(0, grown.length));
        if (next(3) === 0 && grown.length > 0) grown[next(grown.length)] = next(256);
        const expected = entries.slice(0, -1).find(([name]) => strict.instructions[name].matches(grown))?.[0];
        assert.equal(strict.identifyInstruction(grown), expected, Array.from(grown).join());
        if (expected !== undefined) named++;
    }
    assert.ok(named > 5000 && named < 19000, String(named));

    const client = vault({ identity: signer(2), payer: signer(3) }), owner = signer(1);
    const deposit = client.instructions.deposit({ owner, amount: 7, memo: "hi", mode: "locked", extra: 0, referrer: address(7), watchers: [address(9)] });
    const parsed = client.parseInstruction(deposit);
    assert.deepStrictEqual(parsed, {
        name: "deposit", programAddress: PROGRAM,
        accounts: { owner: deposit.accounts[0], vault: deposit.accounts[1], funder: deposit.accounts[2], referrer: deposit.accounts[3], systemProgram: deposit.accounts[4], self: deposit.accounts[5] },
        data: { discriminator: 7, amount: 7n, index: 3, bump: vaultAddress(owner.address, 3)[1], memo: "hi", mode: "locked" },
        remainingAccounts: [deposit.accounts[6]]
    });
    assert.deepStrictEqual(client.instructions.deposit.parse(deposit), parsed);
    // An optional account left out reads as undefined, whichever way the instruction left it out.
    assert.equal(client.parseInstruction(client.instructions.deposit({ owner, amount: 1n, extra: 0 })).accounts.referrer, undefined);
    const close = client.instructions.close({ vault: address(6), receiver: address(7) }), short = client.instructions.close({ vault: address(6), sweep: false, audit: null, level: 1 });
    assert.deepStrictEqual(Object.entries(client.parseInstruction(close).accounts).map(([name, meta]) => [name, meta?.address]),
        [["vault", address(6)], ["authority", address(2)], ["payer", address(3)], ["receiver", address(7)], ["audit", undefined]]);
    assert.equal(client.parseInstruction(close).data.level, 0);
    assert.deepStrictEqual(client.parseInstruction(short).accounts.receiver?.address, OTHER);
    // Bytes after the last argument are ignored; other data, and too few accounts, are refused.
    assert.equal(client.parseInstruction({ ...close, data: join(close.data, 1, 2, 3) }).name, "close");
    refused(() => client.instructions.close.parse(deposit), "not-this-instruction");
    refused(() => client.parseInstruction({ data: Uint8Array.of(99), accounts: [] }), "unknown-instruction");
    refused(() => client.parseInstruction({ ...close, accounts: close.accounts.slice(0, 2) }), "insufficient-accounts");
    refused(() => client.parseInstruction({ ...deposit, accounts: deposit.accounts.slice(0, 5) }), "insufficient-accounts");
    assert.throws(() => client.parseInstruction({ ...close, data: close.data.subarray(0, 8) }), RangeError);
    assert.ok(client.instructions.close.matches(close) && !client.instructions.close.matches(deposit.data));
});

test("account types encode, decode, identify and read through an RPC object, and a named union reads as its variant", async () => {
    const program = defineArtemisProgram({
        name: "ledger", address: PROGRAM,
        accounts: {
            entry: {
                type: { kind: "struct", fields: [["kind", "u8"], ["version", "u8"], ["owner", "address"], ["total", "u64"],
                    ["state", { kind: "union", names: ["empty", "active", "pair"], variants: [[0, { kind: "struct", fields: [] }], [1, { kind: "struct", fields: [["since", "u64"], ["flag", { kind: "option", item: "u64" }]] }], [2, { kind: "tuple", items: ["u8", "u64"] }]] }]] },
                discriminators: [{ field: "kind", value: 4 }], fixed: { kind: 4 }, defaults: { version: 1 }
            },
            note: { type: { kind: "struct", fields: [["text", { kind: "utf8", length: 6 }]] }, size: 8, discriminators: [{ size: 8 }, { bytes: [0x6e], offset: 7 }] },
            raw: { type: { kind: "struct", fields: [["tag", { kind: "constant", bytes: Uint8Array.of(0xfe, 0xff) }], ["value", "u16"], ["plain", { kind: "union", variants: [[3, "u8"]] }]] } }
        }
    });
    const { entry, note, raw } = program.accounts, owner = address(1);
    const active = entry.encode({ owner, total: 9, state: { __kind: "Active", since: 5, flag: null } });
    assert.deepStrictEqual(active, join(4, 1, decodeArtemisAddress(owner), u64(9), 1, u64(5), 0));
    assert.deepStrictEqual(entry.decode(active), { kind: 4, version: 1, owner, total: 9n, state: { __kind: "Active", since: 5n, flag: null } });
    // A variant is accepted under the name the definition gives it, and a fixed field cannot be overridden while a default can.
    const pair = entry.encode({ kind: 99, version: 2, owner, total: 0n, state: { __kind: "pair", fields: [7, 8] } });
    assert.deepStrictEqual(entry.decode(pair), { kind: 4, version: 2, owner, total: 0n, state: { __kind: "Pair", fields: [7, 8n] } });
    assert.deepStrictEqual(entry.decode(entry.encode({ owner, total: 0n, state: { tag: 0, value: {} } })).state, { __kind: "Empty" });
    assert.deepStrictEqual(raw.decode(raw.encode({ value: 513, plain: { tag: 3, value: 9 } })), { value: 513, plain: { tag: 3, value: 9 } });
    // Kit's option objects are accepted at any depth.
    assert.deepStrictEqual(entry.encode({ owner, total: 9, state: { __kind: "Active", since: 5, flag: { __option: "None" } } }), active);
    assert.deepStrictEqual(entry.decode(entry.encode({ owner, total: 9, state: { __kind: "Active", since: 5, flag: { __option: "Some", value: 6 } } })).state.flag, 6n);
    // A named union reads the same inside an option, a list and a tuple.
    const choice = { kind: "union", names: ["none", "amount"], variants: [[0, { kind: "struct", fields: [] }], [1, "u64"]] };
    const nested = defineArtemisProgram({ address: PROGRAM, accounts: { log: { type: { kind: "struct", fields: [
        ["last", { kind: "option", item: choice }], ["list", { kind: "array", item: choice, maxLength: 4, prefix: "u8" }], ["pair", { kind: "tuple", items: ["u8", choice] }]] } } } }).accounts.log;
    const logged = { last: { __kind: "Amount", value: 7n }, list: [{ __kind: "None" }, { __kind: "Amount", value: 8n }], pair: [1, { __kind: "None" }] };
    assert.deepStrictEqual(nested.encode({ last: { __kind: "amount", value: 7 }, list: [{ __kind: "None" }, { __kind: "Amount", value: 8 }], pair: [1, { tag: 0, value: {} }] }),
        join(1, 1, u64(7), 2, 0, 1, u64(8), 1, 0));
    assert.deepStrictEqual(nested.decode(nested.encode(logged)), logged);
    assert.deepStrictEqual(nested.decode(nested.encode({ ...logged, last: null })).last, null);
    assert.throws(() => entry.encode({ owner, total: 0n, state: { __kind: "Missing" } }), RangeError);
    assert.throws(() => entry.encode(null), TypeError);
    // Padding after the record is ignored, as an account allocated with room to grow has it.
    assert.deepStrictEqual(entry.decode(join(active, 0, 0, 0)).total, 9n);
    assert.throws(() => entry.decode(active.subarray(0, 40)), RangeError);

    const noteData = join(104, 105, 0, 0, 0, 0, 0, 0x6e);
    assert.equal(program.identifyAccount(active), "entry");
    assert.equal(program.identifyAccount({ data: noteData }), "note");
    assert.equal(program.identifyAccount(join(noteData, 0)), undefined);
    assert.equal(program.identifyAccount(Uint8Array.of(0xfe, 0xff, 1, 2, 3, 9)), "raw");
    assert.ok(entry.matches(active) && !entry.matches(noteData) && note.matches(noteData) && !note.matches(noteData.subarray(0, 7)));
    assert.deepStrictEqual([entry.size, note.size, raw.size, entry.name], [undefined, 8, undefined, "entry"]);

    const store = new Map([[address(20), active], [address(21), pair]]), asked = [];
    const answer = bytes => ({ data: [Buffer.from(bytes).toString("base64"), "base64"], executable: false, lamports: 5n, owner: PROGRAM, space: BigInt(bytes.length) });
    const reply = value => ({ send: async () => value });
    const rpc = {
        getAccountInfo: (key, config) => { asked.push(["getAccountInfo", key, config]); return reply({ context: { slot: 1n }, value: store.has(key) ? answer(store.get(key)) : null }); },
        getMultipleAccounts: (keys, config) => { asked.push(["getMultipleAccounts", keys, config]); return reply({ context: { slot: 1n }, value: keys.map(key => store.has(key) ? answer(store.get(key)) : null) }); },
        getProgramAccounts: (key, config) => { asked.push(["getProgramAccounts", key, config]); return reply([...store].map(([pubkey, bytes]) => ({ pubkey, account: answer(bytes) }))); }
    };
    const fetched = await entry.fetch(rpc, address(20), { commitment: "finalized" });
    assert.deepStrictEqual(fetched, { executable: false, lamports: 5n, programAddress: PROGRAM, space: BigInt(active.length), address: address(20), data: entry.decode(active), exists: true });
    assert.deepStrictEqual(asked[0], ["getAccountInfo", address(20), { commitment: "finalized", encoding: "base64" }]);
    assert.deepStrictEqual(await entry.fetchMaybe(rpc, address(22)), { address: address(22), exists: false });
    await assert.rejects(entry.fetch(rpc, address(22)), error => error instanceof ArtemisProgramError && error.reason === "account-not-found");
    assert.deepStrictEqual((await entry.fetchAll(rpc, [address(21), address(20)])).map(account => account.data.state.__kind), ["Pair", "Active"]);
    assert.deepStrictEqual((await entry.fetchAllMaybe(rpc, [address(21), address(22)])).map(account => account.exists), [true, false]);
    await assert.rejects(entry.fetchAll(rpc, [address(20), address(22)]), error => error.reason === "account-not-found");
    // A record that was fetched as bytes is decoded in place; an absent one passes through.
    assert.deepStrictEqual(entry.decode({ address: address(20), exists: true, data: active, lamports: 5n }), { address: address(20), exists: true, data: entry.decode(active), lamports: 5n });
    assert.deepStrictEqual(entry.decode({ address: address(22), exists: false }), { address: address(22), exists: false });
    assert.throws(() => entry.decode({ address: address(20), data: "AQ==" }), TypeError);

    // The node is asked for this type only: its discriminator, the caller's fields, the declared size, a raw comparison.
    asked.length = 0;
    const found = await entry.find(rpc, { where: { owner }, commitment: "confirmed" });
    assert.deepStrictEqual(found.map(account => account.data.state.__kind), ["Active", "Pair"]);
    const base64 = bytes => Buffer.from(bytes).toString("base64");
    assert.deepStrictEqual(asked[0], ["getProgramAccounts", PROGRAM, { commitment: "confirmed", encoding: "base64", filters: [
        { memcmp: { offset: 0n, bytes: base64([4]), encoding: "base64" } }, { memcmp: { offset: 2n, bytes: base64(decodeArtemisAddress(owner)), encoding: "base64" } }] }]);
    store.clear();
    store.set(address(30), noteData);
    assert.deepStrictEqual((await note.find(rpc, { programAddress: OTHER, filters: [{ dataSize: 8n }] }))[0].data, { text: "hi" });
    assert.deepStrictEqual(asked[1], ["getProgramAccounts", OTHER, { encoding: "base64", filters: [{ dataSize: 8n }, { memcmp: { offset: 7n, bytes: base64([0x6e]), encoding: "base64" } }, { dataSize: 8n }] }]);
    assert.deepStrictEqual((await note.find(rpc, { fields: ["text"] })).map(account => account.data), [{ text: "hi" }]);
    assert.deepStrictEqual(asked[2][2].dataSlice, { offset: 0, length: 6 });
});

test("derived addresses are found from named seeds, for this program or the one the definition names", () => {
    const program = vault(), owner = address(1);
    assert.deepStrictEqual(program.pdas.vault({ owner, index: 258 }), vaultAddress(owner, 258));
    assert.deepStrictEqual(program.pdas.vault({ owner: signer(1), index: 0 }), vaultAddress(owner, 0));
    assert.deepStrictEqual(program.pdas.vault({ owner: [owner, 255], index: 0 }, { programAddress: OTHER }), vaultAddress(owner, 0, OTHER));
    // A definition that names its program derives under it, a program-id seed is that program, and the caller can still name another.
    const mirror = under => findArtemisProgramAddress({ programAddress: under, seeds: [Uint8Array.of(1, 2), decodeArtemisAddress(under), u64(77)] });
    assert.deepStrictEqual(program.pdas.mirror({ id: 77 }), mirror(OTHER));
    assert.deepStrictEqual(program.pdas.mirror({ id: 77n }, { programAddress: SYSTEM }), mirror(SYSTEM));
    const linked = defineArtemisProgram({ address: PROGRAM, pdas: { mirror: { program: OTHER, seeds: [{ bytes: [1, 2] }, { programId: true }, { name: "id", type: "u64" }] } },
        instructions: { touch: { accounts: [{ name: "target" }, { name: "fixed", default: { pda: "mirror", seeds: { id: { value: 77 } } } },
            { name: "named", default: { pda: "mirror", seeds: { id: { value: 77 } }, program: { account: "target" } } }] } } });
    assert.deepStrictEqual(linked.instructions.touch({ target: SYSTEM }, { programAddress: address(9) }).accounts.map(account => account.address), [SYSTEM, mirror(OTHER)[0], mirror(SYSTEM)[0]]);
    assert.ok(Object.isFrozen(program.pdas.vault({ owner, index: 1 })));
    assert.throws(() => program.pdas.vault({ owner: "not an address", index: 1 }), RangeError);
    assert.throws(() => program.pdas.vault({ owner, index: 65536 }), RangeError);
});

test("a program error is found in what a node, the Artemis RPC and Kit report, and tied to the failed instruction", () => {
    const program = vault(), frozen = { code: 6000, name: "vaultFrozen", message: "The vault is frozen" };
    assert.deepStrictEqual(program.errors, { vaultFrozen: frozen, tooSmall: { code: 6001, name: "tooSmall", message: "" } });
    assert.deepStrictEqual([program.getError(6000), program.getError(6001n).name, program.getError(1)], [frozen, "tooSmall", undefined]);
    const err = { InstructionError: [1, { Custom: 6000 }] }, found = { ...frozen, instructionIndex: 1 };
    const message = { instructions: [{ programAddress: SYSTEM }, { programAddress: PROGRAM }] };
    for (const source of [
        err,
        { err, logs: [] },
        { context: { slot: 5n }, value: { err, logs: [], unitsConsumed: 5n } },
        { meta: { err, fee: 5000n } },
        { InstructionError: [1n, { Custom: 6000n }] },
        Object.assign(new Error("Transaction simulation failed"), { code: -32002, data: { err, logs: [] } }),
        Object.assign(new Error("custom program error"), { context: { __code: 4615026, code: 6000, index: 1 } }),
        new Error("preflight", { cause: Object.assign(new Error("custom"), { context: { code: 6000, index: 1 } }) })
    ]) {
        assert.deepStrictEqual(program.findError(source), found);
        assert.deepStrictEqual(program.findError(source, message), found);
        assert.equal(program.findError(source, { instructions: [{ programAddress: PROGRAM }, { programAddress: SYSTEM }] }), undefined);
    }
    for (const source of [null, undefined, "error", {}, { err: null }, { InstructionError: [1, "InvalidAccountData"] }, { InstructionError: [1, { Custom: 5 }] },
        { InstructionError: [1, { BorshIoError: "x" }] }, { context: { slot: 5n }, value: null }, new Error("plain")]) assert.equal(program.findError(source), undefined);
    assert.equal(program.findError(err, { instructions: [] }), undefined);
});

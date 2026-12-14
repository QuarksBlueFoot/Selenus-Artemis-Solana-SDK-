"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const programs = require("./solana-programs-core.js");
const { defineArtemisProgram } = require("./programs-core.js");
const { findArtemisProgramAddress } = require("./keys-core.js");
const { encodeArtemisAddress, decodeArtemisAddress } = require("./address-core.js");

const { artemisSystemProgram, artemisTokenProgram, artemisAssociatedTokenProgram, artemisComputeBudgetProgram, artemisMemoProgram,
    artemisAddressLookupTableProgram, artemisStakeProgram, artemisToken2022Program, artemisSolanaProgramDefinition } = programs;
const address = n => encodeArtemisAddress(new Uint8Array(32).fill(n));
const raw = text => decodeArtemisAddress(text);
const signer = n => ({ address: address(n), signTransactions: async () => [] });
const u32 = value => Uint8Array.of(value & 255, (value >>> 8) & 255, (value >>> 16) & 255, value >>> 24);
const u64 = value => { const out = new Uint8Array(8); new DataView(out.buffer).setBigUint64(0, BigInt(value), true); return out; };
const join = (...parts) => Uint8Array.from(parts.flatMap(part => typeof part === "number" ? [part] : Array.from(part)));
const SYSTEM = "11111111111111111111111111111111", TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", ASSOCIATED = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const READONLY = 0, WRITABLE = 1, READONLY_SIGNER = 2, WRITABLE_SIGNER = 3;

// The wire formats below are the programs' own, written out by hand: they do not come from the definitions under test.
test("the bundled programs write the instructions the programs on chain read", () => {
    const payer = signer(1), fresh = signer(2), owner = signer(3);
    assert.deepStrictEqual(artemisSystemProgram().instructions.transferSol({ source: payer, destination: address(9), amount: 1_000_000_000 }), {
        accounts: [{ address: payer.address, role: WRITABLE_SIGNER, signer: payer }, { address: address(9), role: WRITABLE }],
        data: join(u32(2), u64(1_000_000_000)), programAddress: SYSTEM
    });
    assert.deepStrictEqual(artemisSystemProgram({ payer }).instructions.createAccount({ newAccount: fresh, lamports: 2_039_280n, space: 165, programAddress: TOKEN }), {
        accounts: [{ address: payer.address, role: WRITABLE_SIGNER, signer: payer }, { address: fresh.address, role: WRITABLE_SIGNER, signer: fresh }],
        byteDelta: 165 + 128, data: join(u32(0), u64(2_039_280), u64(165), raw(TOKEN)), programAddress: SYSTEM
    });

    const token = artemisTokenProgram();
    assert.deepStrictEqual(token.instructions.transferChecked({ source: address(4), mint: address(5), destination: address(6), authority: owner, amount: 250n, decimals: 6 }), {
        accounts: [{ address: address(4), role: WRITABLE }, { address: address(5), role: READONLY }, { address: address(6), role: WRITABLE }, { address: owner.address, role: READONLY_SIGNER, signer: owner }],
        data: join(12, u64(250), 6), programAddress: TOKEN
    });
    // A multisignature authority does not sign; its signers follow the named accounts.
    assert.deepStrictEqual(token.instructions.transfer({ source: address(4), destination: address(6), authority: address(7), amount: 1, multiSigners: [payer, owner] }).accounts.slice(2),
        [{ address: address(7), role: READONLY }, { address: payer.address, role: READONLY_SIGNER, signer: payer }, { address: owner.address, role: READONLY_SIGNER, signer: owner }]);
    assert.deepStrictEqual(artemisTokenProgram({ identity: owner }).instructions.transfer({ source: address(4), destination: address(6), amount: 1 }).accounts[2],
        { address: owner.address, role: READONLY_SIGNER, signer: owner });

    const [ata, bump] = findArtemisProgramAddress({ programAddress: ASSOCIATED, seeds: [raw(owner.address), raw(TOKEN), raw(address(5))] });
    assert.deepStrictEqual(artemisAssociatedTokenProgram().instructions.createAssociatedTokenIdempotent({ payer, owner: owner.address, mint: address(5) }), {
        accounts: [{ address: payer.address, role: WRITABLE_SIGNER, signer: payer }, { address: ata, role: WRITABLE }, { address: owner.address, role: READONLY },
            { address: address(5), role: READONLY }, { address: SYSTEM, role: READONLY }, { address: TOKEN, role: READONLY }],
        data: Uint8Array.of(1), programAddress: ASSOCIATED
    });
    assert.deepStrictEqual(artemisAssociatedTokenProgram().pdas.associatedToken({ owner: owner.address, tokenProgram: TOKEN, mint: address(5) }), [ata, bump]);
    // The token program named in the instruction is the one the address is derived for.
    const other = artemisAssociatedTokenProgram().instructions.createAssociatedTokenIdempotent({ payer, owner: owner.address, mint: address(5), tokenProgram: address(8) });
    assert.equal(other.accounts[1].address, findArtemisProgramAddress({ programAddress: ASSOCIATED, seeds: [raw(owner.address), raw(address(8)), raw(address(5))] })[0]);

    const budget = artemisComputeBudgetProgram();
    assert.deepStrictEqual(budget.instructions.setComputeUnitLimit({ units: 200_000 }), { data: join(2, u32(200_000)), programAddress: "ComputeBudget111111111111111111111111111111" });
    assert.deepStrictEqual(budget.instructions.setComputeUnitPrice({ microLamports: 5000 }).data, join(3, u64(5000)));
    assert.deepStrictEqual(artemisMemoProgram().instructions.addMemo({ memo: "gm", signers: [payer] }), {
        accounts: [{ address: payer.address, role: READONLY_SIGNER, signer: payer }], data: Uint8Array.of(103, 109), programAddress: "Memo4c2pN8afCj432Lb7RMVKi9PbQnnW7ewFFaV3oAH"
    });
    // The earlier Memo program takes the same instruction at its own address.
    assert.deepStrictEqual(artemisMemoProgram().instructions.addMemo({ memo: "gm" }, { programAddress: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr" }),
        { accounts: [], data: Uint8Array.of(103, 109), programAddress: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr" });

    const tables = artemisAddressLookupTableProgram({ payer, identity: owner });
    const extend = tables.instructions.extendLookupTable({ address: address(10), addresses: [address(11), address(12)] });
    assert.deepStrictEqual(extend, {
        accounts: [{ address: address(10), role: WRITABLE }, { address: owner.address, role: READONLY_SIGNER, signer: owner }, { address: payer.address, role: WRITABLE_SIGNER, signer: payer }, { address: SYSTEM, role: READONLY }],
        byteDelta: 64, data: join(u32(2), u64(2), raw(address(11)), raw(address(12))), programAddress: "AddressLookupTab1e1111111111111111111111111"
    });
    assert.deepStrictEqual(tables.pdas.addressLookupTable({ authority: owner.address, recentSlot: 77 }),
        findArtemisProgramAddress({ programAddress: "AddressLookupTab1e1111111111111111111111111", seeds: [raw(owner.address), u64(77)] }));

    const stake = artemisStakeProgram();
    assert.deepStrictEqual(stake.instructions.delegateStake({ stake: address(13), vote: address(14), stakeAuthority: owner }), {
        accounts: [{ address: address(13), role: WRITABLE }, { address: address(14), role: READONLY }, { address: owner.address, role: READONLY_SIGNER, signer: owner }],
        data: u32(2), programAddress: "Stake11111111111111111111111111111111111111"
    });
    assert.equal(Object.keys(stake.instructions).length, 17);
});

test("the bundled programs read instructions, accounts and errors back", async () => {
    const token = artemisTokenProgram(), owner = address(3), mint = address(5);
    const parsed = token.parseInstruction({ programAddress: TOKEN, data: join(12, u64(250), 6),
        accounts: [{ address: address(4), role: WRITABLE }, { address: mint, role: READONLY }, { address: address(6), role: WRITABLE }, { address: owner, role: READONLY_SIGNER }, { address: address(7), role: READONLY_SIGNER }] });
    assert.deepStrictEqual([parsed.name, parsed.data, parsed.accounts.mint.address, parsed.remainingAccounts], ["transferChecked", { discriminator: 12, amount: 250n, decimals: 6 }, mint, [{ address: address(7), role: READONLY_SIGNER }]]);
    assert.deepStrictEqual([artemisSystemProgram().identifyInstruction(join(u32(2), u64(1))), artemisComputeBudgetProgram().identifyInstruction(join(3, u64(1))), token.identifyInstruction(Uint8Array.of(200))],
        ["transferSol", "setComputeUnitPrice", undefined]);

    // A mint as the token program stores it: 82 bytes, optional keys behind a four-byte tag in a fixed slot.
    const mintData = join(u32(1), raw(owner), u64(1_000_000), 6, 1, u32(0), new Uint8Array(32));
    assert.equal(mintData.length, 82);
    assert.deepStrictEqual(token.accounts.mint.decode(mintData), { mintAuthority: owner, supply: 1_000_000n, decimals: 6, isInitialized: true, freezeAuthority: null });
    assert.deepStrictEqual(token.accounts.mint.encode({ mintAuthority: owner, supply: 1_000_000, decimals: 6, isInitialized: true, freezeAuthority: null }), mintData);
    const tokenData = join(raw(mint), raw(owner), u64(42), u32(0), new Uint8Array(32), 1, u32(1), u64(2_039_280), u64(0), u32(0), new Uint8Array(32));
    assert.equal(tokenData.length, 165);
    assert.deepStrictEqual(token.accounts.token.decode(tokenData),
        { mint, owner, amount: 42n, delegate: null, state: "initialized", isNative: 2_039_280n, delegatedAmount: 0n, closeAuthority: null });
    assert.deepStrictEqual([token.identifyAccount(mintData), token.identifyAccount(tokenData), token.identifyAccount(new Uint8Array(355)), token.identifyAccount(new Uint8Array(83))], ["mint", "token", "multisig", undefined]);
    assert.deepStrictEqual([token.accounts.mint.size, token.accounts.token.size, token.accounts.multisig.size, artemisSystemProgram().accounts.nonce.size], [82, 165, 355, 80]);

    // Every token account of an owner: the node is asked for 165-byte accounts whose owner field matches.
    const asked = [], base64 = bytes => Buffer.from(bytes).toString("base64");
    const rpc = { getProgramAccounts: (program, config) => { asked.push([program, config]); return { send: async () => [{ pubkey: address(20), account: { data: [base64(tokenData), "base64"], executable: false, lamports: 2_039_280n, owner: TOKEN, space: 165n } }] }; } };
    const found = await token.accounts.token.find(rpc, { where: { owner } });
    assert.deepStrictEqual(found.map(account => [account.address, account.data.amount]), [[address(20), 42n]]);
    assert.deepStrictEqual(asked, [[TOKEN, { encoding: "base64", filters: [{ dataSize: 165n }, { memcmp: { offset: 32n, bytes: base64(raw(owner)), encoding: "base64" } }] }]]);

    // A lookup table: a 56-byte header, then the addresses to the end of the account.
    const tables = artemisAddressLookupTableProgram();
    const tableData = join(u32(1), u64(2n ** 64n - 1n), u64(9), 0, 1, raw(owner), 0, 0, raw(address(11)), raw(address(12)));
    assert.deepStrictEqual(tables.accounts.addressLookupTable.decode(tableData),
        { discriminator: 1, deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 9n, lastExtendedSlotStartIndex: 0, authority: owner, padding: 0, addresses: [address(11), address(12)] });
    assert.deepStrictEqual(tables.accounts.addressLookupTable.encode({ deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 9, lastExtendedSlotStartIndex: 0, authority: owner, addresses: [address(11), address(12)] }), tableData);
    assert.equal(tables.identifyAccount(tableData), "addressLookupTable");

    const failure = { InstructionError: [1, { Custom: 1 }] };
    assert.deepStrictEqual(token.findError(failure), { code: 1, name: "insufficientFunds", message: "Insufficient funds", instructionIndex: 1 });
    assert.deepStrictEqual(token.findError(failure, { instructions: [{ programAddress: SYSTEM }, { programAddress: TOKEN }] })?.name, "insufficientFunds");
    assert.equal(token.findError(failure, { instructions: [{ programAddress: TOKEN }, { programAddress: SYSTEM }] }), undefined);
    assert.equal(artemisSystemProgram().getError(0).name, "accountAlreadyInUse");
});

test("a bundled client is shared until it is given options, and its definition is plain data", () => {
    const names = ["system", "token", "associatedToken", "computeBudget", "memo", "addressLookupTable", "stake", "token2022"];
    const clients = [artemisSystemProgram, artemisTokenProgram, artemisAssociatedTokenProgram, artemisComputeBudgetProgram, artemisMemoProgram, artemisAddressLookupTableProgram, artemisStakeProgram, artemisToken2022Program];
    assert.deepStrictEqual(Object.keys(programs).sort(), [...clients.map(client => "artemis" + client().name[0].toUpperCase() + client().name.slice(1) + "Program"), "artemisSolanaProgramDefinition"].sort());
    clients.forEach((client, i) => {
        assert.equal(client(), client());
        assert.equal(client(null), client());
        assert.equal(client().name, names[i]);
        const own = client({});
        assert.notEqual(own, client());
        assert.deepStrictEqual([own.name, own.address, Object.keys(own.instructions)], [client().name, client().address, Object.keys(client().instructions)]);
        assert.throws(() => client("options"), TypeError);
        // The definition is fresh data each time, and compiles to the same client.
        const definition = artemisSolanaProgramDefinition(names[i]);
        assert.notEqual(definition, artemisSolanaProgramDefinition(names[i]));
        assert.deepStrictEqual(definition, artemisSolanaProgramDefinition(names[i]));
        assert.deepStrictEqual(structuredClone(definition), definition);
        definition.instructions = {};
        assert.ok(Object.keys(artemisSolanaProgramDefinition(names[i]).instructions).length > 0);
    });
    for (const name of ["unknown", "__proto__", "constructor", "", undefined, 1]) assert.throws(() => artemisSolanaProgramDefinition(name), TypeError);
    // A caller's resolver replaces the bundled one, and the bundled one stays for everyone else.
    const payer = signer(1), tables = artemisAddressLookupTableProgram({ payer, identity: payer, resolvers: { resolveExtendLookupTableBytes: () => 7 } });
    assert.equal(tables.instructions.extendLookupTable({ address: address(10), addresses: [address(11)] }).byteDelta, 7);
    assert.equal(artemisAddressLookupTableProgram({ payer, identity: payer }).instructions.extendLookupTable({ address: address(10), addresses: [address(11)] }).byteDelta, 32);
    // A definition can be extended before it is compiled.
    const definition = artemisSolanaProgramDefinition("memo");
    definition.errors = { tooLong: { code: 1, message: "The memo is too long" } };
    assert.equal(defineArtemisProgram(definition).getError(1).name, "tooLong");
});

const baseMint = { supply: 5n, decimals: 6, isInitialized: true };
const baseToken = { mint: address(2), owner: address(3), amount: 7n, state: "initialized", delegatedAmount: 0n };
test("Token-2022 identifies both base sizes and checks the padded account type", () => {
    const program = artemisToken2022Program(), { mint, token } = program.accounts;
    const plain = join(new Uint8Array(36), u64(5), 6, 1, new Uint8Array(36));
    const balance = join(raw(baseToken.mint), raw(baseToken.owner), u64(7), new Uint8Array(36), 1, new Uint8Array(56));
    assert.deepEqual(mint.encode(baseMint), plain);
    assert.deepEqual(token.encode(baseToken), balance);
    assert.equal(mint.decode(plain).extensions, null);
    assert.equal(token.decode(balance).extensions, null);
    assert.equal(program.identifyAccount(plain), "mint");
    assert.equal(program.identifyAccount(balance), "token");
    assert.equal(mint.sizeForExtensions(), 82);
    assert.equal(mint.sizeForExtensions([]), 166);
    assert.equal(token.sizeForExtensions(null), 165);
    assert.equal(token.sizeForExtensions([]), 166);
    assert.equal(mint.size, undefined);
    assert.equal(token.size, undefined);
    const extended = join(plain, new Uint8Array(83), 1);
    assert.deepEqual(mint.encode({ ...baseMint, extensions: [] }), extended);
    assert.deepEqual(mint.decode(extended).extensions, []);
    const wire = join(extended, 9, 0, 0, 0);
    assert.equal(program.identifyAccount({ data: wire }), "mint");
    assert.deepEqual(mint.decode(wire).extensions, [{ __kind: "NonTransferable" }]);
    assert.equal(token.matches(wire), false);
    assert.throws(() => token.decode(wire), RangeError);
    for (const at of [82, 164, 165]) {
        const corrupt = wire.slice();
        corrupt[at] = 3;
        assert.equal(mint.matches(corrupt), false);
        assert.equal(program.identifyAccount(corrupt), undefined);
        assert.throws(() => mint.decode(corrupt), RangeError);
    }
    for (const n of [81, 83, 164, 165]) assert.throws(() => mint.decode(wire.slice(0, n)), RangeError);
});

test("Token-2022 reads each extension inside its declared length and stops at free space", () => {
    const program = artemisToken2022Program(), { token } = program.accounts;
    const withheldAmount = (1n << 64n) - 1n;
    const extensions = [{ __kind: "ImmutableOwner" }, { __kind: "TransferFeeAmount", withheldAmount }];
    const header = join(token.encode(baseToken), 2);
    const wire = join(header, 7, 0, 0, 0, 2, 0, 8, 0, u64(withheldAmount));
    assert.deepEqual(token.encode({ ...baseToken, extensions }), wire);
    assert.equal(program.identifyAccount(wire), "token");
    assert.deepEqual(token.decode(wire).extensions, extensions);
    for (const rest of [[0], [0, 0], [0, 0, 3, 4, 5]]) assert.deepEqual(token.decode(join(wire, rest)).extensions, extensions);
    for (const n of [167, 168, 169, 171, 172, 173, 174, 181]) assert.throws(() => token.decode(wire.slice(0, n)), RangeError);
    for (const [at, value] of [[166, 255], [168, 1], [172, 7], [172, 9]]) {
        const bad = wire.slice();
        bad[at] = value;
        assert.throws(() => token.decode(bad), RangeError);
    }
    assert.throws(() => token.encode({ ...baseToken, extensions: [{ __kind: "Uninitialized" }] }), RangeError);
});

test("Token-2022 metadata keeps its key order and leaves the multisig size unambiguous", () => {
    const program = artemisToken2022Program(), { mint } = program.accounts;
    const meta = { __kind: "TokenMetadata", updateAuthority: null, mint: address(3), symbol: "", uri: "",
        name: "x".repeat(105), additionalMetadata: new Map() };
    const wire = mint.encode({ ...baseMint, extensions: [meta] });
    assert.equal(wire.length, 357);
    assert.equal(mint.sizeForExtensions([meta]), 357);
    assert.deepEqual(wire.slice(166, 170), Uint8Array.of(19, 0, 185, 0));
    assert.deepEqual(wire.slice(355), new Uint8Array(2));
    assert.deepEqual(mint.decode(wire).extensions, [meta]);
    assert.equal(program.identifyAccount(wire), "mint");
    const reserved = wire.slice(0, 355);
    assert.equal(program.identifyAccount(reserved), "multisig");
    assert.equal(mint.matches(reserved), false);
    assert.throws(() => mint.decode(reserved), RangeError);
    const pairs = [["z", "\u2603"], ["a", "two"]];
    const rich = { ...meta, name: "\u00e9", additionalMetadata: new Map(pairs) };
    const bytes = mint.encode({ ...baseMint, extensions: [rich, { __kind: "NonTransferable" }] });
    const decoded = mint.decode(bytes);
    assert.deepEqual([...decoded.extensions[0].additionalMetadata], pairs);
    assert.deepEqual(mint.encode(decoded), bytes);
    bytes[168]--;
    assert.throws(() => mint.decode(bytes), RangeError);
});

test("a Token-2022 scan projects both forms, merges addresses and excludes multisigs", async () => {
    const program = artemisToken2022Program(), { mint } = program.accounts;
    const plain = mint.encode(baseMint), extended = mint.encode({ ...baseMint, supply: 9n, extensions: [] });
    const reserved = new Uint8Array(355);
    reserved.set(extended);
    const requests = [];
    let includeSpace = true;
    const rpc = { getProgramAccounts(owner, options) {
        assert.equal(owner, program.address);
        requests.push(options);
        const row = (id, bytes) => {
            const cut = options.dataSlice;
            const data = cut ? bytes.slice(cut.offset, cut.offset + cut.length) : bytes;
            return { pubkey: address(id), account: { data: [Buffer.from(data).toString("base64"), "base64"],
                owner, executable: false, lamports: 5n, space: includeSpace ? BigInt(bytes.length) : undefined } };
        };
        return { send: async () => options.filters[0].dataSize
            ? [row(1, plain), row(2, plain)]
            : [row(2, extended), row(3, reserved), row(4, extended)] };
    } };
    const found = await mint.find(rpc, { fields: ["supply"], where: { decimals: 6 } });
    assert.deepEqual(found.map(entry => [entry.address, entry.data]), [
        [address(1), { supply: 5n }], [address(2), { supply: 9n }], [address(4), { supply: 9n }]
    ]);
    assert.equal(requests.length, 2);
    for (const request of requests) {
        assert.deepEqual(request.dataSlice, { offset: 36, length: 8 });
        assert.ok(request.filters.some(filter => filter.memcmp?.offset === 44n && filter.memcmp.bytes === "Bg=="));
    }
    assert.equal(requests[0].filters[0].dataSize, 82n);
    assert.deepEqual(requests[1].filters[1].memcmp, { encoding: "base64", offset: 82n, bytes: Buffer.from(extended.slice(82)).toString("base64") });
    includeSpace = false;
    const full = await mint.find(rpc);
    assert.deepEqual(full.map(entry => entry.data.extensions), [null, [], []]);
    await assert.rejects(mint.find(rpc, { fields: ["supply"] }), /missing the full size/);
});

test("a single extension can be read across unknown types without decoding the base or unrelated payloads", () => {
    const { token, mint } = artemisToken2022Program().accounts;
    const plain = token.encode(baseToken), header = join(plain, 2);
    const unknown = [222, 0, 4, 0, 2, 0, 0, 0], fee = join(2, 0, 8, 0, u64(37));
    const wire = join(header, unknown, fee, 7, 0, 0, 0);
    const read = bytes => token.readExtension(bytes, "TransferFeeAmount");
    assert.throws(() => token.decode(wire), /Unknown union tag/);
    assert.deepEqual(read({ data: wire }), { __kind: "TransferFeeAmount", withheldAmount: 37n });
    assert.deepEqual(token.readExtension(wire, "ImmutableOwner"), { __kind: "ImmutableOwner" });
    assert.equal(read(plain), undefined);
    assert.equal(read(join(header, 0, 0, fee)), undefined);
    assert.equal(read(join(header, 0)), undefined);
    assert.equal(read(join(header, fee, 1)).withheldAmount, 37n);
    assert.throws(() => mint.readExtension(wire, "TransferFeeAmount"), RangeError);
    assert.throws(() => token.readExtension(wire, "Unknown"), TypeError);
    assert.throws(() => read(join(header, 7)), RangeError);
    assert.throws(() => read(join(header, 77, 0, 255, 255, fee)), RangeError);
    assert.throws(() => read(join(header, 2, 0, 1, 0, 0, fee)), RangeError);
    const limited = artemisToken2022Program({ layoutOptions: { maxItems: 1 } }).accounts.token;
    assert.throws(() => limited.readExtension(wire, "TransferFeeAmount"), RangeError);
    const definition = artemisSolanaProgramDefinition("token2022");
    definition.accounts.token.extension.bytes = Uint8Array.of(3);
    assert.throws(() => defineArtemisProgram(definition), TypeError);
});

test("the account byte limit also covers the two bytes of multisig padding", () => {
    const { address: programAddress, accounts } = artemisSolanaProgramDefinition("token2022");
    const { mint } = accounts;
    const union = mint.type.fields.at(-1)[1].item.item.item;
    union.names = ["example"];
    union.variants = [[1, { kind: "sizePrefix", prefix: "u16", maxLength: 185, item: { kind: "bytes", length: 185 } }]];
    const limited = defineArtemisProgram({ address: programAddress, accounts: { mint } }, { layoutOptions: { maxBytes: 355 } }).accounts.mint;
    const extensions = [{ __kind: "Example", value: new Uint8Array(185) }];
    assert.throws(() => limited.sizeForExtensions(extensions), /padded size/);
    assert.throws(() => limited.encode({ ...baseMint, extensions }), /padded size/);
});

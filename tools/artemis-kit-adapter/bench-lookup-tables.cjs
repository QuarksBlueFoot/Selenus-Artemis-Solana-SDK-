"use strict";

// Measure the client work of reading lookup tables: an account's bytes into a
// table, and a node's parsed answer into the map both libraries return. The
// answers are fixed objects, so network and validator time are excluded.
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { encodeArtemisAddress } = require("./address-core.js");
const { fetchArtemisLookupTables, decodeArtemisLookupTable } = require("./lookup-tables-core.js");

const kit = process.argv[2] === "--kit" ? createRequire(resolve(process.argv[3], "package.json"))("@solana/kit") : null;
const PROGRAM = "AddressLookupTab1e1111111111111111111111111", NEVER = 0xffffffffffffffffn;
// Distinct for every n below 65536.
const raw = n => Uint8Array.from({ length: 32 }, (_, i) => i === 0 ? n & 255 : i === 1 ? n >>> 8 : (i * 119 + 7) & 255);
const key = n => encodeArtemisAddress(raw(n));
const rounds = 9;
let sink = 0;

function tableBytes(count) {
    const bytes = new Uint8Array(56 + 32 * count), view = new DataView(bytes.buffer);
    view.setUint32(0, 1, true);
    view.setBigUint64(4, NEVER, true);
    view.setBigUint64(12, 400n, true);
    bytes[21] = 1;
    bytes.set(raw(60000), 22);
    for (let i = 0; i < count; i++) bytes.set(raw(i), 56 + 32 * i);
    return bytes;
}
// The decoder Kit's generated lookup table client composes from Kit's codecs.
const kitDecoder = kit && kit.getStructDecoder([
    ["discriminator", kit.getU32Decoder()], ["deactivationSlot", kit.getU64Decoder()], ["lastExtendedSlot", kit.getU64Decoder()],
    ["lastExtendedSlotStartIndex", kit.getU8Decoder()], ["authority", kit.getOptionDecoder(kit.getAddressDecoder(), { noneValue: "zeroes" })],
    ["padding", kit.getU16Decoder()], ["addresses", kit.getArrayDecoder(kit.getAddressDecoder(), { size: "remainder" })]
]);

// What a node answers for `tables` tables of `count` addresses with the jsonParsed encoding.
function answer(tables, count) {
    const addresses = Array.from({ length: tables }, (_, i) => key(30000 + i));
    const value = addresses.map((_, t) => ({
        data: { parsed: { info: { addresses: Array.from({ length: count }, (_, i) => key((t * 257 + i) % 29000)), authority: key(60000),
            deactivationSlot: "18446744073709551615", lastExtendedSlot: "400", lastExtendedSlotStartIndex: 0 }, type: "lookupTable" },
        program: "address-lookup-table", space: BigInt(56 + 32 * count) },
        executable: false, lamports: 1000000n, owner: PROGRAM, space: BigInt(56 + 32 * count)
    }));
    const response = { context: { slot: 500n }, value }, pending = { send: async () => response };
    return { addresses, rpc: { getMultipleAccounts: () => pending } };
}

async function time(run, iterations) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) sink += await run();
    return (performance.now() - start) * 1000 / iterations;
}
async function measure(name, sides) {
    for (const side of sides) {
        side.samples = [];
        await time(side.run, 4);
        const probe = await time(side.run, 8);
        side.iterations = Math.max(1, Math.min(10000, Math.round(30000 / Math.max(probe, 0.1))));
        await time(side.run, side.iterations);
    }
    for (let i = 0; i < rounds; i++) {
        for (const side of i % 2 ? [...sides].reverse() : sides) side.samples.push(await time(side.run, side.iterations));
    }
    return { name, measurements: sides.map(({ name, samples, iterations }) => ({
        name, iterations, median: [...samples].sort((a, b) => a - b)[rounds >> 1], samples
    })) };
}

async function main() {
    const results = [];
    for (const count of [30, 256]) {
        const bytes = tableBytes(count);
        const sides = [{ name: "artemis", run: () => decodeArtemisLookupTable(bytes).addresses.length }];
        if (kit) {
            const ours = decodeArtemisLookupTable(bytes), theirs = kitDecoder.decode(bytes);
            assert.deepStrictEqual(theirs.addresses, [...ours.addresses]);
            assert.deepStrictEqual([theirs.deactivationSlot, theirs.lastExtendedSlot, theirs.lastExtendedSlotStartIndex, theirs.authority.value], [ours.deactivationSlot, ours.lastExtendedSlot, ours.lastExtendedSlotStartIndex, ours.authority]);
            sides.push({ name: "kit", run: () => kitDecoder.decode(bytes).addresses.length });
        }
        results.push(await measure("decode a table of " + count + " addresses from its bytes (" + bytes.length + " bytes)", sides));
    }
    for (const [tables, count] of [[3, 256], [30, 256]]) {
        const { addresses, rpc } = answer(tables, count);
        const sides = [{ name: "artemis", run: async () => Object.keys((await fetchArtemisLookupTables(rpc, addresses)).addressesByLookupTableAddress).length }];
        if (kit) {
            const ours = await fetchArtemisLookupTables(rpc, addresses), theirs = await kit.fetchAddressesForLookupTables(addresses, rpc);
            assert.deepStrictEqual(theirs, { ...ours.addressesByLookupTableAddress });
            sides.push({ name: "kit", run: async () => Object.keys(await kit.fetchAddressesForLookupTables(addresses, rpc)).length });
        }
        // Each table's state is made when `tables` is first read. This side reads it on every call.
        sides.push({ name: "artemis, with every table's state", run: async () => (await fetchArtemisLookupTables(rpc, addresses)).tables.length });
        results.push(await measure("read " + tables + " fetched tables of " + count + " addresses from a parsed answer", sides));
    }
    console.log(JSON.stringify({ node: process.version, device: globalThis.__device, rounds, unit: "microseconds per call",
        rpc: "fixed response, no network", results, sink }, null, 2));
}
main().catch(error => { console.error(error); process.exit(1); });

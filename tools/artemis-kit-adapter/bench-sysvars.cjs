"use strict";

// Measure sysvars against Kit's @solana/sysvars: records decoded from their
// accounts and written back, and the questions an application asks of the
// three large ones (did this slot have a block, what was this slot's hash,
// what was the stake in this epoch), which Kit answers by decoding the whole
// account and searching it, and Artemis by reading the account in place. Both
// sides must give the same answers before anything is timed. The last rows
// have no counterpart in Kit and are timed alone.
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const s = require("./sysvars-core.js");
const { encodeArtemisAddress } = require("./address-core.js");

const kit = process.argv[2] === "--kit" ? createRequire(resolve(process.argv[3], "package.json"))("@solana/sysvars") : null;
const rounds = 9;
let sink = 0, seed = 0x5157;
const next = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const bytesOf = length => Uint8Array.from({ length }, () => next(256));
const word = () => { let value = 0n; for (let i = 0; i < 4; i++) value = (value << 16n) | BigInt(next(65536)); return value; };
const hash = () => encodeArtemisAddress(bytesOf(32));

// A cluster's sysvars as the runtime keeps them: the lists newest first, slot hashes with slots skipped.
const SLOT = 534355293n;
const slotHashes = [];
for (let slot = SLOT - 1n; slotHashes.length < 512; slot--) if (next(10) !== 0) slotHashes.push({ slot, hash: hash() });
const stakeHistory = Array.from({ length: 512 }, (_, i) => ({ epoch: 1235n - BigInt(i), stakeHistory: { effective: word() >> 4n, activating: word() >> 24n, deactivating: word() >> 24n } }));
const recentBlockhashes = Array.from({ length: 150 }, () => ({ blockhash: hash(), feeCalculator: { lamportsPerSignature: 5000n } }));
const slotHistory = { bits: Array.from({ length: 16384 }, word), nextSlot: SLOT + 1n };
const clocks = Array.from({ length: 64 }, (_, i) => ({ slot: SLOT - BigInt(i * 977), epochStartTimestamp: 1765900000n, epoch: 1236n, leaderScheduleEpoch: 1237n, unixTimestamp: 1766070000n + BigInt(i) }));
const rents = Array.from({ length: 64 }, (_, i) => ({ lamportsPerByteYear: 2575n + BigInt(i), exemptionThreshold: i % 2 ? 1 : 2, burnPercent: 50 }));
const rewards = Array.from({ length: 64 }, (_, i) => ({ distributionStartingBlockHeight: 521000000n + BigInt(i), numPartitions: 64n, parentBlockhash: hash(),
    totalPoints: word() << 40n, totalRewards: word() >> 8n, distributedRewards: word() >> 12n, active: i % 2 === 0 }));

const codec = name => s.artemisSysvarCodec(name);
const accounts = {
    clocks: clocks.map(clock => codec("clock").encode(clock)), rents: rents.map(rent => codec("rent").encode(rent)), rewards: rewards.map(each => codec("epochRewards").encode(each)),
    slotHashes: codec("slotHashes").encode(slotHashes), stakeHistory: codec("stakeHistory").encode(stakeHistory),
    recentBlockhashes: codec("recentBlockhashes").encode(recentBlockhashes), slotHistory: codec("slotHistory").encode(slotHistory)
};
// What is asked: slots across the history's window and a little past it, hashed slots and skipped ones, epochs held and not.
const slotProbes = Array.from({ length: 64 }, () => SLOT - 1048580n + BigInt(next(1048590)));
const hashProbes = Array.from({ length: 64 }, (_, i) => i % 4 === 3 ? SLOT - 1000n : slotHashes[next(512)].slot);
const epochProbes = Array.from({ length: 64 }, (_, i) => i % 8 === 7 ? 1236n : 1235n - BigInt(next(512)));

const decoder = name => kit["getSysvar" + name[0].toUpperCase() + name.slice(1) + "Decoder"]();
const encoder = name => kit["getSysvar" + name[0].toUpperCase() + name.slice(1) + "Encoder"]();
const kitDecoders = kit && { clock: decoder("clock"), rent: decoder("rent"), epochRewards: decoder("epochRewards"), slotHashes: decoder("slotHashes"),
    stakeHistory: decoder("stakeHistory"), recentBlockhashes: decoder("recentBlockhashes"), slotHistory: decoder("slotHistory") };
const kitEncoders = kit && { clock: encoder("clock"), stakeHistory: encoder("stakeHistory") };
/** Whether a slot has a block, from Kit's record of slot history: the runtime's check, on 16,384 bigints. */
function kitHasBlock(record, slot) {
    if (slot >= record.nextSlot || slot + 1048576n < record.nextSlot) return false;
    const bit = slot % 1048576n;
    return ((record.bits[Number(bit >> 6n)] >> (bit & 63n)) & 1n) === 1n;
}
const each = (list, run) => () => {
    const out = new Array(list.length);
    for (let i = 0; i < list.length; i++) out[i] = run(list[i], i);
    return out;
};
const one = run => () => [run()];

const schedule = s.artemisEpochSchedule({ slotsPerEpoch: 432000n, leaderScheduleSlotOffset: 432000n, warmup: false, firstNormalEpoch: 0n, firstNormalSlot: 0n });
const sizes = Array.from({ length: 64 }, (_, i) => [0, 82, 165, 200, 3762, 10485000][i % 6] + i);
const delegations = Array.from({ length: 64 }, (_, i) => ({ stake: word() >> 12n, activationEpoch: 1235n - BigInt(next(40)), deactivationEpoch: i % 3 ? 18446744073709551615n : 1236n - BigInt(next(4)) }));
const stakeReader = s.readArtemisStakeHistory(accounts.stakeHistory);

const rows = [
    ["64 clocks from their accounts", each(accounts.clocks, bytes => codec("clock").decode(bytes)), kit && each(accounts.clocks, bytes => kitDecoders.clock.decode(bytes))],
    ["64 rent records from their accounts", each(accounts.rents, bytes => codec("rent").decode(bytes)), kit && each(accounts.rents, bytes => kitDecoders.rent.decode(bytes))],
    ["64 epoch rewards records from their accounts", each(accounts.rewards, bytes => codec("epochRewards").decode(bytes)), kit && each(accounts.rewards, bytes => kitDecoders.epochRewards.decode(bytes))],
    ["recent blockhashes: the 150 entries", () => codec("recentBlockhashes").decode(accounts.recentBlockhashes), kit && (() => kitDecoders.recentBlockhashes.decode(accounts.recentBlockhashes))],
    ["slot hashes: the 512 entries", () => codec("slotHashes").decode(accounts.slotHashes), kit && (() => kitDecoders.slotHashes.decode(accounts.slotHashes))],
    ["stake history: the 512 entries", () => codec("stakeHistory").decode(accounts.stakeHistory), kit && (() => kitDecoders.stakeHistory.decode(accounts.stakeHistory))],
    ["slot history: the whole record", one(() => codec("slotHistory").decode(accounts.slotHistory)), kit && one(() => kitDecoders.slotHistory.decode(accounts.slotHistory))],
    ["slot history: whether one slot had a block", one(() => s.readArtemisSlotHistory(accounts.slotHistory).has(slotProbes[0])),
        kit && one(() => kitHasBlock(kitDecoders.slotHistory.decode(accounts.slotHistory), slotProbes[0]))],
    ["slot history: whether each of 64 slots had a block", () => { const history = s.readArtemisSlotHistory(accounts.slotHistory); return slotProbes.map(slot => history.has(slot)); },
        kit && (() => { const record = kitDecoders.slotHistory.decode(accounts.slotHistory); return slotProbes.map(slot => kitHasBlock(record, slot)); })],
    ["slot hashes: one slot's hash", one(() => s.readArtemisSlotHashes(accounts.slotHashes).find(hashProbes[0])),
        kit && one(() => kitDecoders.slotHashes.decode(accounts.slotHashes).find(entry => entry.slot === hashProbes[0])?.hash ?? null)],
    ["slot hashes: the hashes of 64 slots", () => { const hashes = s.readArtemisSlotHashes(accounts.slotHashes); return hashProbes.map(slot => hashes.find(slot)); },
        kit && (() => { const list = kitDecoders.slotHashes.decode(accounts.slotHashes); return hashProbes.map(slot => list.find(entry => entry.slot === slot)?.hash ?? null); })],
    ["stake history: one epoch's stake", one(() => { const entry = s.readArtemisStakeHistory(accounts.stakeHistory).find(epochProbes[0]); return entry && [entry.effective, entry.activating, entry.deactivating]; }),
        kit && one(() => { const entry = kitDecoders.stakeHistory.decode(accounts.stakeHistory).find(item => item.epoch === epochProbes[0]); return entry ? [entry.stakeHistory.effective, entry.stakeHistory.activating, entry.stakeHistory.deactivating] : null; })],
    ["64 clocks to bytes", each(clocks, clock => codec("clock").encode(clock)), kit && each(clocks, clock => kitEncoders.clock.encode(clock))],
    ["stake history: the 512 entries to bytes", one(() => codec("stakeHistory").encode(stakeHistory)), kit && one(() => kitEncoders.stakeHistory.encode(stakeHistory))],
    // Kit has none of these: each is a request to a node there, where one is still offered.
    ["the rent-exempt minimum of 64 sizes", each(sizes, size => s.artemisRentExemptMinimum(rents[1], size)), null],
    ["the epoch and slot index of 64 slots", each(slotProbes, slot => schedule.getEpochAndSlotIndex(slot)), null],
    ["the activation of 64 delegations against 512 epochs of history", each(delegations, delegation => s.artemisStakeActivation(delegation, { epoch: 1236n, history: stakeReader })), null]
];

const plain = value => JSON.parse(JSON.stringify(value, (_, item) => typeof item === "bigint" ? item + "n" : item instanceof Uint8Array ? Array.from(item) : item));
function time(run, iterations) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) sink += run().length;
    return (performance.now() - start) * 1000 / iterations;
}
function measure(name, sides) {
    if (sides.length > 1) assert.deepStrictEqual(plain(sides[0].run()), plain(sides[1].run()), name);
    for (const side of sides) {
        side.samples = [];
        time(side.run, 2);
        const probe = time(side.run, 4);
        side.iterations = Math.max(1, Math.min(20000, Math.round(30000 / Math.max(probe, 0.1))));
        time(side.run, side.iterations);
    }
    for (let i = 0; i < rounds; i++) {
        for (const side of i % 2 ? [...sides].reverse() : sides) side.samples.push(time(side.run, side.iterations));
    }
    return { name, measurements: sides.map(({ name, samples, iterations }) => ({
        name, iterations, median: [...samples].sort((a, b) => a - b)[rounds >> 1], samples: samples.map(sample => Math.round(sample * 1000) / 1000)
    })) };
}

// Every probe gives the same answer on both sides, not only the first one each row times.
if (kit) {
    const record = kitDecoders.slotHistory.decode(accounts.slotHistory), history = s.readArtemisSlotHistory(accounts.slotHistory);
    assert.deepStrictEqual(slotProbes.map(slot => history.has(slot)), slotProbes.map(slot => kitHasBlock(record, slot)));
    const list = kitDecoders.slotHashes.decode(accounts.slotHashes), hashes = s.readArtemisSlotHashes(accounts.slotHashes);
    assert.deepStrictEqual(hashProbes.map(slot => hashes.find(slot)), hashProbes.map(slot => list.find(entry => entry.slot === slot)?.hash ?? null));
    const epochs = kitDecoders.stakeHistory.decode(accounts.stakeHistory);
    assert.deepStrictEqual(plain(epochProbes.map(epoch => { const entry = stakeReader.find(epoch); return entry && [entry.effective, entry.activating, entry.deactivating]; })),
        plain(epochProbes.map(epoch => { const entry = epochs.find(item => item.epoch === epoch); return entry ? [entry.stakeHistory.effective, entry.stakeHistory.activating, entry.stakeHistory.deactivating] : null; })));
}
const results = [];
for (const [name, ours, theirs] of rows) {
    const sides = [{ name: "artemis", run: ours }];
    if (theirs) sides.push({ name: "kit", run: theirs });
    results.push(measure(name, sides));
}
console.log(JSON.stringify({ node: process.version, device: globalThis.__device, rounds, unit: "microseconds per row", results, sink }, null, 2));

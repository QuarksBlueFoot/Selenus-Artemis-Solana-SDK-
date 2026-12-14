"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { encodeArtemisAddress } = require("./address-core.js");
const { measureArtemisKitTransaction, createArtemisKitTransactionMeter, decompileArtemisKitTransactionMessage,
    compileArtemisKitTransaction } = require("./kit-transaction-core.js");
const { artemisInstructionPlan, artemisSequentialPlan, artemisParallelPlan, artemisAtomicPlan,
    artemisInstructionsPackerPlan, artemisLinearPackerPlan, artemisReallocPackerPlan, createArtemisTransactionPlanner,
    planArtemisTransactions, createArtemisTransactionPlanExecutor, flattenArtemisPlan, summarizeArtemisPlanResult,
    remainingArtemisTransactionPlan, ArtemisPlanError } = require("./plans-core.js");
const { withLegacyAbort, isAbortError } = require("./legacy-abort.cjs");

// Deterministic addresses: nothing here is a key anyone holds.
function address(n) {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) bytes[i] = (n * 131 + i * 17 + (n >> 3)) & 255;
    bytes[0] = n & 255;
    bytes[1] = (n >> 8) & 255;
    return encodeArtemisAddress(bytes);
}
const payer = address(9000), program = address(9001), shared = address(9002);
let serial = 0;
function instruction(dataLength, fresh, roles) {
    const accounts = [{ address: shared, role: 1 }];
    for (let i = 0; i < (fresh === undefined ? 1 : fresh); i++) {
        accounts.push({ address: address(++serial), role: roles === undefined ? 1 : roles });
    }
    return Object.freeze({ programAddress: program, accounts: Object.freeze(accounts), data: new Uint8Array(dataLength).fill(serial & 255) });
}
function base(version, instructions) {
    return () => Object.freeze({ version: version === undefined ? "legacy" : version, feePayer: Object.freeze({ address: payer }),
        instructions: Object.freeze(instructions || []) });
}
const sizeOf = message => measureArtemisKitTransaction(message).transactionBytes;
const messagesOf = plan => flattenArtemisPlan(plan).map(single => single.message);
function rejects(fn, reason) {
    assert.throws(fn, error => error instanceof ArtemisPlanError && error.reason === reason, "expected " + reason);
}

test("the meter agrees with a measure of the whole message and takes a refused instruction back out", () => {
    const head = base(0)(), kept = [];
    const meter = createArtemisKitTransactionMeter(head);
    assert.equal(meter.transactionBytes, sizeOf(head));
    const table = address(7000);
    for (let i = 0; i < 40; i++) {
        const next = i % 5 === 4
            ? { programAddress: program, accounts: [{ address: address(8000 + i), role: 0, lookupTableAddress: table, addressIndex: i }], data: new Uint8Array(3) }
            : instruction(10 + i, 1 + (i % 3));
        const before = [meter.transactionBytes, meter.accounts, meter.signatures, meter.lookupTables, meter.instructions];
        if (meter.append(next, 1232, 30)) {
            kept.push(next);
            const whole = measureArtemisKitTransaction({ ...head, instructions: kept });
            assert.deepEqual([meter.transactionBytes, meter.messageBytes, meter.accounts, meter.staticAccounts, meter.signatures, meter.lookupTables, meter.instructions],
                [whole.transactionBytes, whole.messageBytes, whole.accounts, whole.staticAccounts, whole.signatures, whole.lookupTables, whole.instructions]);
            assert.equal(meter.refusal, null);
        } else {
            assert.equal(meter.refusal, "bytes");
            assert.ok(sizeOf({ ...head, instructions: [...kept, next] }) > 1232);
            assert.deepEqual([meter.transactionBytes, meter.accounts, meter.signatures, meter.lookupTables, meter.instructions], before);
        }
    }
    assert.ok(kept.length > 10 && kept.length < 40);
    // A group is recorded whole or not at all, and a prospective size records nothing.
    const pair = [instruction(4), instruction(4)], size = meter.transactionBytes;
    assert.equal(meter.sizeWith(pair), sizeOf({ ...head, instructions: [...kept, ...pair] }));
    assert.equal(meter.transactionBytes, size);
    assert.equal(meter.appendAll([instruction(4), instruction(2000)], 1232), false);
    assert.equal(meter.transactionBytes, size);
    assert.equal(meter.append(instruction(1), 1232, kept.length), false);
    assert.equal(meter.refusal, "instructions");
    // An instruction no message could hold is an error, and leaves the meter as it was.
    assert.throws(() => meter.append({ programAddress: shared, accounts: [], data: new Uint8Array(1) }), /must not be writable/);
    assert.throws(() => meter.appendAll([instruction(1), { programAddress: program, accounts: [{ address: payer, role: 7 }] }]), /Invalid account role/);
    assert.equal(meter.transactionBytes, size);
    assert.equal(createArtemisKitTransactionMeter({ ...head, instructions: kept }).transactionBytes, size);
    // The limits of a transaction are refusals: 64 accounts and 12 signers.
    const wide = createArtemisKitTransactionMeter(base(1)());
    assert.equal(wide.append(instruction(1, 61)), true);
    assert.equal(wide.append(instruction(1, 2)), false);
    assert.equal(wide.refusal, "accounts");
    const signed = createArtemisKitTransactionMeter(base(1)());
    assert.equal(signed.append(instruction(1, 11, 2)), true);
    assert.equal(signed.append(instruction(1, 1, 3)), false);
    assert.equal(signed.refusal, "signers");
    assert.throws(() => createArtemisKitTransactionMeter({ ...base(1)(), instructions: [instruction(1, 70)] }), /Too many account addresses/);
    assert.throws(() => signed.append({ programAddress: payer }), /cannot pay fees/);
    // The settings a version 1 message carries are part of its size.
    const tuned = { ...base(1)(), config: { computeUnitLimit: 200000, priorityFeeLamports: 5n } };
    const tunedMeter = createArtemisKitTransactionMeter(tuned);
    assert.equal(tunedMeter.transactionBytes, sizeOf(tuned));
    assert.equal(tunedMeter.transactionBytes, sizeOf(base(1)()) + 12);
    const nine = instruction(9);
    assert.equal(tunedMeter.append(nine), true);
    assert.equal(tunedMeter.transactionBytes, sizeOf({ ...tuned, instructions: [nine] }));
});

test("an instruction the meter refuses or rejects leaves no trace of its accounts", () => {
    const x = address(9300), table = address(9301);
    // A refused instruction invoked an account: afterwards that account is not a program.
    const meter = createArtemisKitTransactionMeter(base(1)());
    const reads = { programAddress: program, accounts: [{ address: x, role: 0 }], data: new Uint8Array(1) };
    assert.equal(meter.append(reads), true);
    assert.equal(meter.append({ programAddress: x, accounts: instruction(1, 70).accounts, data: new Uint8Array(1) }), false);
    assert.equal(meter.refusal, "accounts");
    const writes = { programAddress: program, accounts: [{ address: x, role: 1 }], data: new Uint8Array(1) };
    assert.equal(meter.append(writes), true);
    assert.equal(meter.transactionBytes, sizeOf({ ...base(1)(), instructions: [reads, writes] }));
    // An account loaded from a table and then invoked is no longer loaded from it.
    const loaded = createArtemisKitTransactionMeter(base(0)());
    const viaTable = { programAddress: program, data: new Uint8Array(1), accounts: [
        { address: x, role: 0, lookupTableAddress: table, addressIndex: 3 },
        { address: address(9302), role: 1, lookupTableAddress: table, addressIndex: 4 }] };
    const calls = { programAddress: x, accounts: [], data: new Uint8Array(1) };
    assert.equal(loaded.append(viaTable), true);
    assert.equal(loaded.append(calls), true);
    const whole = measureArtemisKitTransaction({ ...base(0)(), instructions: [viaTable, calls] });
    assert.deepEqual([loaded.transactionBytes, loaded.staticAccounts, loaded.lookupTables],
        [whole.transactionBytes, whole.staticAccounts, whole.lookupTables]);
    assert.equal(whole.staticAccounts, 3);
    // A program cannot be written to. The instruction that tries is an error, and the account before it is forgotten.
    const count = loaded.accounts;
    assert.throws(() => loaded.append({ programAddress: program, data: new Uint8Array(1),
        accounts: [{ address: address(9303), role: 1 }, { address: x, role: 1 }] }), /must not be writable/);
    assert.equal(loaded.accounts, count);
    const after = instruction(2);
    assert.equal(loaded.append(after), true);
    assert.equal(loaded.transactionBytes, sizeOf({ ...base(0)(), instructions: [viaTable, calls, after] }));
});

test("plans are Kit's plain objects, and nested arrays read as sequences", () => {
    const a = instruction(1), b = instruction(2), c = instruction(3);
    const sequence = artemisSequentialPlan([a, artemisParallelPlan([b, c])]);
    assert.deepEqual(sequence, { divisible: true, kind: "sequential", planType: "instructionPlan", plans: [
        { instruction: a, kind: "single", planType: "instructionPlan" },
        { kind: "parallel", planType: "instructionPlan", plans: [
            { instruction: b, kind: "single", planType: "instructionPlan" },
            { instruction: c, kind: "single", planType: "instructionPlan" }] }] });
    assert.ok(Object.isFrozen(sequence));
    assert.equal(artemisAtomicPlan([a, b]).divisible, false);
    assert.deepEqual(artemisInstructionPlan(a), { instruction: a, kind: "single", planType: "instructionPlan" });
    assert.deepEqual(artemisInstructionPlan([a]), artemisInstructionPlan(a));
    assert.deepEqual(artemisInstructionPlan([a, [b, c]]), artemisSequentialPlan([a, artemisSequentialPlan([b, c])]));
    assert.equal(artemisInstructionPlan(sequence), sequence);
    assert.deepEqual(flattenArtemisPlan(sequence).map(leaf => leaf.instruction), [a, b, c]);
    rejects(() => artemisSequentialPlan(a), "invalid-plan");
});

test("a sequence fills each transaction to the last instruction that fits, in order", () => {
    const instructions = Array.from({ length: 60 }, (_, i) => instruction(20 + (i * 7) % 90));
    const config = { createTransactionMessage: base(), maxInstructionsPerTransaction: 64 };
    const plan = planArtemisTransactions(artemisSequentialPlan(instructions), config);
    assert.equal(plan.kind, "sequential");
    assert.equal(plan.divisible, true);
    assert.equal(plan.planType, "transactionPlan");
    const messages = messagesOf(plan);
    assert.ok(messages.length > 3);
    assert.deepEqual(messages.flatMap(message => message.instructions), instructions);
    let at = 0;
    for (const message of messages) {
        assert.ok(Object.isFrozen(message) && Object.isFrozen(message.instructions));
        assert.ok(sizeOf(message) <= 1232);
        at += message.instructions.length;
        // The next instruction would not have fit.
        if (at < instructions.length) assert.ok(sizeOf({ ...message, instructions: [...message.instructions, instructions[at]] }) > 1232);
        compileArtemisKitTransaction(message);
    }
    // A plan that fits one transaction is that transaction, with no wrapper.
    const one = planArtemisTransactions(instructions.slice(0, 3), config);
    assert.deepEqual(one, { kind: "single", message: { ...base()(), instructions: instructions.slice(0, 3) }, planType: "transactionPlan" });
});

test("a transaction holds 16 instructions unless told otherwise, and never more than 64", async () => {
    const small = Array.from({ length: 40 }, () => instruction(1, 0));
    const config = { createTransactionMessage: base() };
    assert.deepEqual(messagesOf(planArtemisTransactions(small, config)).map(m => m.instructions.length), [16, 16, 8]);
    assert.deepEqual(messagesOf(planArtemisTransactions(small, { ...config, maxInstructionsPerTransaction: 40 })).map(m => m.instructions.length), [40]);
    const planner = createArtemisTransactionPlanner({ ...config, maxInstructionsPerTransaction: 40 });
    assert.deepEqual(messagesOf(await planner(small, { maxInstructionsPerTransaction: 7 })).map(m => m.instructions.length), [7, 7, 7, 7, 7, 5]);
    for (const bad of [0, 65, 1.5, -1]) {
        rejects(() => planArtemisTransactions(small, { ...config, maxInstructionsPerTransaction: bad }), "invalid-max-instructions");
    }
    // The message every transaction starts from counts toward the limit.
    const started = { createTransactionMessage: base("legacy", [instruction(1, 0)]), maxInstructionsPerTransaction: 4 };
    assert.deepEqual(messagesOf(planArtemisTransactions(small.slice(0, 7), started)).map(m => m.instructions.length), [4, 4, 2]);
    // A starting message that is already full leaves no room for anything.
    const full = { createTransactionMessage: base("legacy", small.slice(0, 4)), maxInstructionsPerTransaction: 4 };
    rejects(() => planArtemisTransactions(small[5], full), "max-instructions");
});

test("unordered instructions fill the first transaction with room, and a group that must not be divided stays whole", () => {
    const big = () => instruction(420, 1), small = () => instruction(20, 1);
    const a = big(), b = big(), c = big(), d = small(), e = small();
    const config = { createTransactionMessage: base() };
    // Two large ones fill a transaction, the third opens another, and the small ones go back to the first room.
    const loose = planArtemisTransactions(artemisParallelPlan([a, b, c, d, e]), config);
    assert.equal(loose.kind, "parallel");
    assert.deepEqual(messagesOf(loose).map(m => m.instructions), [[a, b, d, e], [c]]);
    // In a sequence the same instructions keep their order.
    assert.deepEqual(messagesOf(planArtemisTransactions([a, b, c, d, e], config)).map(m => m.instructions), [[a, b], [c, d, e]]);
    // A pair that must share a transaction is not split across the boundary.
    const pair = artemisAtomicPlan([big(), small()]);
    const kept = planArtemisTransactions(artemisSequentialPlan([a, b, pair]), config);
    assert.deepEqual(messagesOf(kept).map(m => m.instructions.length), [2, 2]);
    assert.deepEqual(messagesOf(planArtemisTransactions(artemisSequentialPlan([a, pair]), config)).map(m => m.instructions.length), [3]);
    // Room for the first of two but not the second: both move on, where a plain sequence would fill the gap.
    const twins = [big(), big()];
    assert.deepEqual(messagesOf(planArtemisTransactions(artemisSequentialPlan([a, artemisAtomicPlan(twins)]), config)).map(m => m.instructions.length), [1, 2]);
    assert.deepEqual(messagesOf(planArtemisTransactions(artemisSequentialPlan([a, artemisSequentialPlan(twins)]), config)).map(m => m.instructions.length), [2, 1]);
    const pairs = Array.from({ length: 6 }, () => artemisAtomicPlan([big(), small()]));
    const grouped = planArtemisTransactions(artemisParallelPlan(pairs), config);
    for (const message of messagesOf(grouped)) assert.equal(message.instructions.length % 2, 0);
    assert.deepEqual(messagesOf(grouped).flatMap(m => m.instructions), pairs.flatMap(p => p.plans.map(s => s.instruction)));
    // A group too large for one transaction spans several, marked as landing together.
    const wide = planArtemisTransactions(artemisAtomicPlan([big(), big(), big()]), config);
    assert.equal(wide.kind, "sequential");
    assert.equal(wide.divisible, false);
    assert.deepEqual(messagesOf(wide).map(m => m.instructions.length), [2, 1]);
});

test("packers fill the room that is left, to the byte", () => {
    const write = (offset, length) => ({ programAddress: program, accounts: [{ address: shared, role: 1 }],
        data: Uint8Array.from({ length: 8 + length }, (_, i) => (offset + i) & 255) });
    const config = { createTransactionMessage: base() };
    const plan = planArtemisTransactions(artemisLinearPackerPlan({ getInstruction: write, totalLength: 5000 }), config);
    const messages = messagesOf(plan);
    assert.equal(messages.reduce((sum, m) => sum + m.instructions[0].data.length - 8, 0), 5000);
    // One byte is held back for the data length prefix, which a write this long then uses.
    messages.slice(0, -1).forEach(message => assert.equal(sizeOf(message), 1232));
    assert.ok(sizeOf(messages[messages.length - 1]) <= 1232);
    // After another instruction, the first write takes only what remains.
    const lead = instruction(600);
    const shared1 = messagesOf(planArtemisTransactions([lead, artemisLinearPackerPlan({ getInstruction: write, totalLength: 5000 })], config));
    assert.equal(shared1[0].instructions[0], lead);
    assert.equal(sizeOf(shared1[0]), 1232);
    assert.equal(shared1.reduce((sum, m) => sum + m.instructions[m.instructions.length - 1].data.length - 8, 0), 5000);
    // A list of instructions goes in order, as many per transaction as fit.
    const steps = Array.from({ length: 30 }, () => instruction(120, 0));
    const listed = messagesOf(planArtemisTransactions(artemisInstructionsPackerPlan(steps), { ...config, maxInstructionsPerTransaction: 64 }));
    assert.deepEqual(listed.flatMap(m => m.instructions), steps);
    listed.slice(0, -1).forEach(m => assert.ok(sizeOf(m) <= 1232 && sizeOf({ ...m, instructions: [...m.instructions, steps[0]] }) > 1232));
    // Growing an account takes 10,240 bytes an instruction.
    const sizes = [];
    const grow = artemisReallocPackerPlan({ totalSize: 25000, getInstruction: size => { sizes.push(size); return instruction(4, 0); } });
    assert.deepEqual(sizes, [10240, 10240, 4520]);
    assert.equal(messagesOf(planArtemisTransactions(grow, config))[0].instructions.length, 3);
    // In a version 1 message the account limit is reached before the byte limit. The packer stops there.
    const many = Array.from({ length: 30 }, () => instruction(2, 5));
    const v1 = messagesOf(planArtemisTransactions(artemisInstructionsPackerPlan(many), { createTransactionMessage: base(1), maxInstructionsPerTransaction: 64 }));
    assert.deepEqual(v1.flatMap(m => m.instructions), many);
    assert.deepEqual(v1.map(m => measureArtemisKitTransaction(m).accounts), [63, 63, 33]);
    // A packer plans to a sequence by itself and to unordered transactions inside an unordered plan, where it goes last.
    const upload = () => artemisLinearPackerPlan({ getInstruction: write, totalLength: 3000 });
    const alone = planArtemisTransactions(upload(), config);
    assert.deepEqual([alone.kind, alone.divisible], ["sequential", true]);
    const first = instruction(30);
    const unordered = planArtemisTransactions(artemisParallelPlan([upload(), first]), config);
    assert.equal(unordered.kind, "parallel");
    assert.equal(messagesOf(unordered)[0].instructions[0], first);
    assert.equal(planArtemisTransactions(artemisAtomicPlan([first, upload()]), config).divisible, false);
    // A packer inside a group that must share a transaction is packed whole or the group moves on.
    const short = () => artemisInstructionsPackerPlan([instruction(100, 0), instruction(100, 0)]);
    const together = messagesOf(planArtemisTransactions(artemisSequentialPlan([instruction(700), artemisAtomicPlan([instruction(100), short()])]), config));
    assert.deepEqual(together.map(m => m.instructions.length), [1, 3]);
    assert.deepEqual(messagesOf(planArtemisTransactions(artemisSequentialPlan([instruction(500), artemisAtomicPlan([instruction(100), short()])]), config))
        .map(m => m.instructions.length), [4]);
    // A packer asked for more after it is done says so.
    const packer = artemisInstructionsPackerPlan([instruction(1)]).getMessagePacker();
    packer.packMessageToCapacity(base()());
    assert.equal(packer.done(), true);
    rejects(() => packer.packMessageToCapacity(base()()), "packer-complete");
    // A message already past a limit has no room: that is a refusal, not a message with more in it.
    const over = { ...base(1)(), instructions: [instruction(1, 70)] };
    for (const full of [artemisInstructionsPackerPlan([instruction(1)]), artemisLinearPackerPlan({ getInstruction: write, totalLength: 10 })]) {
        assert.throws(() => full.getMessagePacker().packMessageToCapacity(over),
            error => error instanceof ArtemisPlanError && error.reason === "does-not-fit" && error.limit === "accounts");
    }
});

test("a packer or hook written for Kit is understood, and its Kit error codes mean the next transaction", () => {
    const kitError = code => Object.assign(new Error("from Kit"), { name: "SolanaError", context: { __code: code } });
    const steps = Array.from({ length: 5 }, () => instruction(10, 0));
    let index = 0;
    // Takes one instruction per call and refuses a message that already holds two.
    const foreign = { kind: "messagePacker", planType: "instructionPlan", getMessagePacker: () => ({
        done: () => index >= steps.length,
        packMessageToCapacity: message => {
            if (message.instructions.length >= 2) throw kitError(7618000);
            return Object.freeze({ ...message, instructions: Object.freeze([...message.instructions, steps[index++]]) });
        } }) };
    const plan = planArtemisTransactions(foreign, { createTransactionMessage: base() });
    assert.deepEqual(messagesOf(plan).map(m => m.instructions.length), [1, 1, 1, 1, 1]);
    // Inside a sequence the packer adds to the transaction before it.
    index = 0;
    const lead = instruction(3);
    assert.deepEqual(messagesOf(planArtemisTransactions([lead, foreign], { createTransactionMessage: base() })).map(m => m.instructions.length), [2, 1, 1, 1, 1]);
    // Any other error is the caller's to see.
    const broken = { kind: "messagePacker", planType: "instructionPlan", getMessagePacker: () => ({
        done: () => false, packMessageToCapacity: () => { throw kitError(1); } }) };
    assert.throws(() => planArtemisTransactions([lead, broken], { createTransactionMessage: base() }), /from Kit/);
    // A hook may refuse a message to start the next transaction.
    const picky = { createTransactionMessage: base(), onTransactionMessageUpdated: message => {
        if (message.instructions.length > 3) throw new ArtemisPlanError("rejected", "three is enough");
        return message;
    } };
    assert.deepEqual(messagesOf(planArtemisTransactions(steps, picky)).map(m => m.instructions.length), [3, 2]);
});

test("the update hook sees every message as it grows, and what it returns is what gets measured", async () => {
    const marker = { programAddress: address(9100), accounts: [], data: Uint8Array.of(0) };
    // Keep a first instruction that records how many follow it: a stand-in for a compute unit limit.
    const hook = message => {
        const rest = message.instructions.filter(i => i.programAddress !== marker.programAddress);
        return Object.freeze({ ...message, instructions: Object.freeze([{ ...marker, data: Uint8Array.of(rest.length) }, ...rest]) });
    };
    const instructions = Array.from({ length: 30 }, () => instruction(100));
    const config = { createTransactionMessage: base(), onTransactionMessageUpdated: hook };
    const plan = planArtemisTransactions(instructions, config);
    for (const message of messagesOf(plan)) {
        assert.equal(message.instructions[0].data[0], message.instructions.length - 1);
        assert.ok(sizeOf(message) <= 1232);
    }
    assert.deepEqual(messagesOf(plan).flatMap(m => m.instructions.slice(1)), instructions);
    // An asynchronous hook needs the planner that returns a promise.
    const later = { createTransactionMessage: async () => base()(), onTransactionMessageUpdated: async message => hook(message) };
    rejects(() => planArtemisTransactions(instructions, later), "asynchronous");
    assert.deepEqual(await createArtemisTransactionPlanner(later)(instructions), plan);
});

test("lookup tables are used when a transaction is full as written, and every message comes back compressed", () => {
    const table = address(9200), other = address(9201);
    const destinations = Array.from({ length: 120 }, (_, i) => address(20000 + i));
    const instructions = destinations.map(destination => Object.freeze({ programAddress: program,
        accounts: Object.freeze([{ address: shared, role: 1 }, { address: destination, role: 1 }, { address: payer, role: 3 }]),
        data: new Uint8Array(9) }));
    const tables = { [table]: destinations.slice(0, 100), [other]: [address(1), address(2)] };
    const config = { createTransactionMessage: base(0), maxInstructionsPerTransaction: 64 };
    const plain = messagesOf(planArtemisTransactions(artemisParallelPlan(instructions), config));
    const packed = messagesOf(planArtemisTransactions(artemisParallelPlan(instructions), { ...config, addressesByLookupTableAddress: tables }));
    assert.ok(packed.length < plain.length, packed.length + " < " + plain.length);
    const seen = [];
    for (const message of packed) {
        assert.ok(sizeOf(message) <= 1232);
        // Compiled and read back with the table contents, every instruction names the accounts it was given.
        const restored = decompileArtemisKitTransactionMessage(compileArtemisKitTransaction(message).messageBytes,
            { addressesByLookupTableAddress: tables });
        for (const restoredInstruction of restored.instructions) seen.push(restoredInstruction.accounts.map(meta => meta.address).join());
    }
    assert.deepEqual(seen.sort(), instructions.map(i => i.accounts.map(meta => meta.address).join()).sort());
    assert.ok(packed.some(message => measureArtemisKitTransaction(message).lookupTables === 1));
    // A plan that never ran out of room is compressed all the same.
    const few = planArtemisTransactions(instructions.slice(0, 6), { ...config, addressesByLookupTableAddress: tables });
    assert.equal(few.kind, "single");
    assert.equal(measureArtemisKitTransaction(few.message).lookupTables, 1);
    assert.equal(sizeOf(few.message), sizeOf(planArtemisTransactions(instructions.slice(0, 6), config).message) - 6 * 31 + 34);
    // With an update hook the planner measures whole messages, and arrives at messages of the same sizes.
    const hooked = messagesOf(planArtemisTransactions(artemisParallelPlan(instructions), { ...config, addressesByLookupTableAddress: tables,
        onTransactionMessageUpdated: message => message }));
    assert.equal(hooked.length, packed.length);
    hooked.forEach(message => assert.ok(sizeOf(message) <= 1232));
    // Tables that hold nothing the plan uses change nothing.
    assert.deepEqual(planArtemisTransactions(artemisParallelPlan(instructions), { ...config, addressesByLookupTableAddress: { [other]: tables[other] } }),
        planArtemisTransactions(artemisParallelPlan(instructions), config));
    // A legacy message cannot use a table, so it is planned as written.
    const legacy = { createTransactionMessage: base(), maxInstructionsPerTransaction: 64 };
    assert.deepEqual(planArtemisTransactions(instructions, { ...legacy, addressesByLookupTableAddress: tables }), planArtemisTransactions(instructions, legacy));
});

test("an estimate of compute units keeps each transaction within the limit", () => {
    const instructions = Array.from({ length: 12 }, (_, i) => instruction(8 + i));
    const estimate = each => each.data.length * 10000;
    const config = { createTransactionMessage: base(), computeUnits: { estimate, limit: 400000 } };
    const messages = messagesOf(planArtemisTransactions(instructions, config));
    assert.deepEqual(messages.flatMap(m => m.instructions), instructions);
    assert.ok(messages.length > 1);
    let at = 0;
    for (const message of messages) {
        const units = message.instructions.reduce((sum, each) => sum + estimate(each), 0);
        assert.ok(units <= 400000);
        at += message.instructions.length;
        if (at < instructions.length) assert.ok(units + estimate(instructions[at]) > 400000);
    }
    // Without an estimate all twelve share a transaction.
    assert.equal(messagesOf(planArtemisTransactions(instructions, { createTransactionMessage: base() })).length, 1);
    // The default limit is what a transaction may use.
    const heavy = { createTransactionMessage: base(), computeUnits: { estimate: () => 600000 } };
    assert.deepEqual(messagesOf(planArtemisTransactions(instructions.slice(0, 5), heavy)).map(m => m.instructions.length), [2, 2, 1]);
    const exact = { createTransactionMessage: base(), computeUnits: { estimate: () => 700000 } };
    assert.deepEqual(messagesOf(planArtemisTransactions(instructions.slice(0, 5), exact)).map(m => m.instructions.length), [2, 2, 1]);
    assert.equal(planArtemisTransactions(instructions[0], { createTransactionMessage: base(), computeUnits: { estimate: () => 1400000 } }).kind, "single");
    // The estimate holds through an update hook as well.
    assert.deepEqual(planArtemisTransactions(instructions, { ...config, onTransactionMessageUpdated: message => message }), planArtemisTransactions(instructions, config));
    assert.throws(() => planArtemisTransactions(instructions, { createTransactionMessage: base(), computeUnits: { estimate: () => 1400001 } }),
        error => error.reason === "does-not-fit" && error.limit === "compute-units");
    rejects(() => planArtemisTransactions(instructions, { createTransactionMessage: base(), computeUnits: { estimate: () => -1 } }), "invalid-plan");
});

test("a plan that cannot be carried is refused with the reason", async () => {
    const config = { createTransactionMessage: base() };
    rejects(() => planArtemisTransactions(artemisSequentialPlan([]), config), "empty");
    rejects(() => planArtemisTransactions(artemisParallelPlan([artemisSequentialPlan([])]), config), "empty");
    assert.throws(() => planArtemisTransactions(instruction(1300), config),
        error => error.reason === "does-not-fit" && error.limit === "bytes" && error.bytesFree === 1232 - sizeOf(base()()) &&
            error.bytesRequired === sizeOf({ ...base()(), instructions: [instruction(1300)] }) - sizeOf(base()()));
    assert.throws(() => planArtemisTransactions(instruction(1, 70), { createTransactionMessage: base(1) }),
        error => error.reason === "does-not-fit" && error.limit === "accounts");
    rejects(() => planArtemisTransactions({ kind: "other", planType: "instructionPlan" }, config), "invalid-plan");
    rejects(() => planArtemisTransactions(instruction(1), {}), "invalid-plan");
    rejects(() => planArtemisTransactions(instruction(1), { createTransactionMessage: () => null }), "invalid-plan");
    // The larger message of version 1 takes what a legacy message cannot.
    assert.equal(planArtemisTransactions(instruction(1300), { createTransactionMessage: base(1) }).kind, "single");
    // An aborted signal stops the planner with the signal's reason.
    const controller = new AbortController();
    controller.abort(new Error("stop"));
    await assert.rejects(createArtemisTransactionPlanner(config)(instruction(1), { abortSignal: controller.signal }), /stop/);
    const pending = new AbortController();
    const slow = createArtemisTransactionPlanner({ createTransactionMessage: () => new Promise(() => {}) });
    const waiting = slow(instruction(1), { abortSignal: pending.signal });
    pending.abort(new Error("gave up"));
    await assert.rejects(waiting, /gave up/);
});

function planOf(shape) {
    if (typeof shape === "string") return { kind: "single", message: { name: shape }, planType: "transactionPlan" };
    const [kind, ...rest] = shape;
    return kind === "parallel" ? { kind, planType: "transactionPlan", plans: rest.map(planOf) }
        : { divisible: kind !== "atomic", kind: "sequential", planType: "transactionPlan", plans: rest.map(planOf) };
}
const statuses = result => flattenArtemisPlan(result).map(single => single.plannedMessage.name + ":" + single.status).join(" ");

test("the executor runs a sequence in order and unordered parts together, and keeps what each execution records", async () => {
    const log = [];
    let running = 0, peak = 0;
    const executor = createArtemisTransactionPlanExecutor({ executeTransactionMessage: async (context, message, config) => {
        log.push("start " + message.name);
        context.signature = "sig-" + message.name;
        peak = Math.max(peak, ++running);
        await new Promise(resolve => setTimeout(resolve, 2));
        running--;
        log.push("end " + message.name);
        assert.ok("abortSignal" in config);
        return { slot: 7 };
    } });
    const result = await executor(planOf(["sequential", "a", ["parallel", "b", "c", "d"], "e"]));
    assert.deepEqual(log.slice(0, 2), ["start a", "end a"]);
    assert.deepEqual(log.slice(2, 5), ["start b", "start c", "start d"]);
    assert.deepEqual(log.slice(-2), ["start e", "end e"]);
    assert.equal(peak, 3);
    assert.equal(statuses(result), "a:successful b:successful c:successful d:successful e:successful");
    assert.deepEqual(result.plans[0], { context: { signature: "sig-a", slot: 7 }, kind: "single", planType: "transactionPlanResult",
        plannedMessage: { name: "a" }, status: "successful" });
    assert.equal(result.kind, "sequential");
    assert.equal(result.plans[1].kind, "parallel");
    assert.ok(Object.isFrozen(result) && Object.isFrozen(result.plans[0].context));
    assert.equal(summarizeArtemisPlanResult(result).successful, true);
    assert.equal(remainingArtemisTransactionPlan(result), null);
    // A message is a plan too, and an array of them is a sequence.
    log.length = 0;
    const listed = await executor([{ name: "x" }, { name: "y" }]);
    assert.equal(statuses(listed), "x:successful y:successful");
    assert.deepEqual([listed.kind, listed.divisible], ["sequential", true]);
    assert.deepEqual(log, ["start x", "end x", "start y", "end y"]);
    assert.equal(statuses(await executor({ name: "z" })), "z:successful");
});

test("maxConcurrency bounds how many transactions are in flight, in plan order", async () => {
    let running = 0, peak = 0;
    const started = [];
    const executor = createArtemisTransactionPlanExecutor({ maxConcurrency: 3, executeTransactionMessage: async (context, message) => {
        started.push(message.name);
        peak = Math.max(peak, ++running);
        await new Promise(resolve => setTimeout(resolve, 3));
        running--;
    } });
    const names = Array.from({ length: 14 }, (_, i) => "t" + i);
    const result = await executor(planOf(["parallel", ...names]));
    assert.equal(peak, 3);
    assert.deepEqual(started, names);
    // The bound holds across the parts of a plan, and a finished part gives its places back.
    peak = 0;
    const staged = await executor(planOf(["sequential", ["parallel", "a", "b", "c", "d", "e"], ["parallel", "f", "g", "h", "i"], "j"]));
    assert.equal(peak, 3);
    assert.equal(summarizeArtemisPlanResult(staged).successfulTransactions.length, 10);
    assert.equal(summarizeArtemisPlanResult(result).successfulTransactions.length, 14);
    assert.throws(() => createArtemisTransactionPlanExecutor({ executeTransactionMessage: async () => {}, maxConcurrency: 0 }),
        error => error.reason === "invalid-plan");
});

test("a failure stops what has not started, and the error carries every outcome and a plan for the rest", async () => {
    const attempts = [];
    let broken = true;
    const executor = createArtemisTransactionPlanExecutor({ maxConcurrency: 2, executeTransactionMessage: async (context, message) => {
        attempts.push(message.name);
        context.attempted = true;
        if (message.name === "c" && broken) throw new Error("c failed");
        await new Promise(resolve => setTimeout(resolve, 1));
        return { landed: true };
    } });
    const plan = planOf(["sequential", "a", ["parallel", "b", "c", "d", "e"], "f"]);
    let error;
    try { await executor(plan); } catch (thrown) { error = thrown; }
    assert.ok(error instanceof ArtemisPlanError);
    assert.equal(error.reason, "failed");
    assert.equal(error.cause.message, "c failed");
    assert.equal(error.abortReason, undefined);
    assert.equal(statuses(error.result), "a:successful b:successful c:failed d:canceled e:canceled f:canceled");
    const failed = flattenArtemisPlan(error.result)[2];
    assert.equal(failed.error.message, "c failed");
    assert.deepEqual(failed.context, { attempted: true });
    const summary = summarizeArtemisPlanResult(error.result);
    assert.deepEqual([summary.successful, summary.successfulTransactions.length, summary.failedTransactions.length, summary.canceledTransactions.length],
        [false, 2, 1, 3]);
    // What is left keeps its order and grouping, without what already landed.
    const rest = remainingArtemisTransactionPlan(error.result);
    assert.deepEqual(rest, planOf(["sequential", ["parallel", "c", "d", "e"], "f"]));
    broken = false;
    attempts.length = 0;
    assert.equal(statuses(await executor(rest)), "c:successful d:successful e:successful f:successful");
    assert.deepEqual(attempts, ["c", "d", "e", "f"]);
    assert.throws(() => remainingArtemisTransactionPlan(plan), error2 => error2.reason === "invalid-plan");
    // When one transaction is left, it is the plan.
    const last = createArtemisTransactionPlanExecutor({ executeTransactionMessage: async (context, message) => {
        if (message.name === "f") throw new Error("f failed");
        return {};
    } });
    const tail = await last(plan).catch(thrown => thrown);
    assert.equal(statuses(tail.result), "a:successful b:successful c:successful d:successful e:successful f:failed");
    assert.deepEqual(summarizeArtemisPlanResult(tail.result).canceledTransactions, []);
    assert.equal(summarizeArtemisPlanResult(tail.result).successful, false);
    assert.deepEqual(remainingArtemisTransactionPlan(tail.result), planOf("f"));
    // Two failures in an unordered plan: the cause is the first in the plan, whichever failed first.
    const twice = createArtemisTransactionPlanExecutor({ executeTransactionMessage: async (context, message) => {
        if (message.name === "a") await new Promise(resolve => setTimeout(resolve, 2));
        throw new Error(message.name + " failed");
    } });
    const two = await twice(planOf(["parallel", "a", "b"])).catch(thrown => thrown);
    assert.equal(statuses(two.result), "a:failed b:failed");
    assert.equal(two.cause.message, "a failed");
});

test("an abort cancels what has not started and reaches what is running", async () => {
    const controller = new AbortController();
    const executor = createArtemisTransactionPlanExecutor({ executeTransactionMessage: (context, message, config) => new Promise((resolve, reject) => {
        if (message.name === "b") controller.abort(new Error("user left"));
        config.abortSignal.addEventListener("abort", () => reject(config.abortSignal.reason));
        if (message.name === "a") resolve();
    }) });
    let error;
    try { await executor(planOf(["sequential", "a", "b", "c"]), { abortSignal: controller.signal }); } catch (thrown) { error = thrown; }
    assert.equal(error.reason, "failed");
    assert.equal(error.abortReason.message, "user left");
    assert.equal(statuses(error.result), "a:successful b:failed c:canceled");
    // Already aborted: nothing runs.
    let ran = 0;
    const idle = createArtemisTransactionPlanExecutor({ executeTransactionMessage: async () => { ran++; } });
    await assert.rejects(idle(planOf(["parallel", "a", "b"]), { abortSignal: controller.signal }),
        thrown => thrown.reason === "failed" && statuses(thrown.result) === "a:canceled b:canceled" && thrown.cause.message === "user left" &&
            summarizeArtemisPlanResult(thrown.result).successful === false);
    assert.equal(ran, 0);
    // A failure and then an abort: the cause is the failure, and the abort reason is reported beside it.
    const late = new AbortController();
    const mixed = createArtemisTransactionPlanExecutor({ executeTransactionMessage: (context, message) => new Promise((resolve, reject) => {
        if (message.name === "a") reject(new Error("a failed"));
        else setTimeout(() => late.abort(new Error("too late")), 1);
    }) });
    const both = await mixed(planOf(["parallel", "a", "b"]), { abortSignal: late.signal }).catch(thrown => thrown);
    assert.equal(statuses(both.result), "a:failed b:failed");
    assert.equal(both.cause.message, "a failed");
    assert.equal(both.abortReason.message, "too late");
    // An abort that lands between two transactions: the next one is never handed to the function.
    const outcomes = new Set();
    for (let hops = 0; hops < 16; hops++) {
        const between = new AbortController();
        let handedOverAfterAbort = 0;
        const stepper = createArtemisTransactionPlanExecutor({ executeTransactionMessage: (context, message, config) => {
            if (config.abortSignal.aborted) handedOverAfterAbort++;
            if (message.name === "a") {
                let chain = Promise.resolve();
                for (let i = 0; i < hops; i++) chain = chain.then(() => {});
                chain.then(() => between.abort(new Error("between")));
            }
            return Promise.resolve({});
        } });
        const outcome = await stepper(planOf(["sequential", "a", "b", "c"]), { abortSignal: between.signal }).catch(thrown => thrown);
        assert.equal(handedOverAfterAbort, 0, "after " + hops + " turns");
        outcomes.add(statuses(outcome.result || outcome));
    }
    assert.ok(outcomes.has("a:successful b:canceled c:canceled"), [...outcomes].join(" | "));
});

test("a group that must land together goes to the function given for it, or is refused before anything runs", async () => {
    let ran = 0;
    const plain = createArtemisTransactionPlanExecutor({ executeTransactionMessage: async () => { ran++; } });
    const plan = planOf(["sequential", "a", ["atomic", "b", "c"], "d"]);
    await assert.rejects(plain(plan), error => error.reason === "atomic-unsupported");
    assert.equal(ran, 0);
    const bundles = [];
    let reject = false;
    const executor = createArtemisTransactionPlanExecutor({
        executeTransactionMessage: async (context, message) => ({ single: message.name }),
        executeTransactionMessagesAtomically: async (contexts, messages) => {
            bundles.push(messages.map(message => message.name));
            contexts.forEach((context, i) => { context.position = i; });
            if (reject) throw new Error("bundle dropped");
            return messages.map((message, i) => ({ bundle: "b1", slot: 40 + i }));
        } });
    const result = await executor(plan);
    assert.deepEqual(bundles, [["b", "c"]]);
    assert.equal(statuses(result), "a:successful b:successful c:successful d:successful");
    assert.equal(result.plans[1].divisible, false);
    assert.deepEqual(result.plans[1].plans.map(single => single.context), [{ position: 0, bundle: "b1", slot: 40 }, { position: 1, bundle: "b1", slot: 41 }]);
    // A dropped group fails whole, and comes back whole in what is left.
    reject = true;
    let error;
    try { await executor(plan); } catch (thrown) { error = thrown; }
    assert.equal(statuses(error.result), "a:successful b:failed c:failed d:canceled");
    assert.equal(error.cause.message, "bundle dropped");
    // What the function recorded before it failed is kept.
    assert.deepEqual(flattenArtemisPlan(error.result).slice(1, 3).map(single => single.context), [{ position: 0 }, { position: 1 }]);
    assert.deepEqual(remainingArtemisTransactionPlan(error.result), planOf(["sequential", ["atomic", "b", "c"], "d"]));
});

test("a signal with no reason, as React Native's has none, still stops planning and running with an abort error", () => withLegacyAbort(async Controller => {
    const config = { createTransactionMessage: base() };
    const stopped = new Controller();
    stopped.abort(new Error("dropped by the platform"));
    await assert.rejects(createArtemisTransactionPlanner(config)(instruction(1), { abortSignal: stopped.signal }), isAbortError);
    const pending = new Controller();
    const waiting = createArtemisTransactionPlanner({ createTransactionMessage: () => new Promise(() => {}) })(instruction(1), { abortSignal: pending.signal });
    pending.abort();
    await assert.rejects(waiting, isAbortError);
    // Aborted while the message is being made: what is made afterwards is not awaited.
    const during = new Controller();
    const made = createArtemisTransactionPlanner({ createTransactionMessage: () => { during.abort(); return new Promise(() => {}); } });
    await assert.rejects(made(instruction(1), { abortSignal: during.signal }), isAbortError);
    // Running: what was interrupted fails, what had not started is cancelled, and the error says an abort did it.
    const controller = new Controller();
    const executor = createArtemisTransactionPlanExecutor({ executeTransactionMessage: (context, message, given) => new Promise((resolve, reject) => {
        if (message.name === "b") controller.abort();
        given.abortSignal.addEventListener("abort", () => reject(new Error("interrupted")));
        if (message.name === "a") resolve();
    }) });
    const error = await executor(planOf(["sequential", "a", "b", "c"]), { abortSignal: controller.signal }).catch(thrown => thrown);
    assert.equal(error.reason, "failed");
    assert.equal(statuses(error.result), "a:successful b:failed c:canceled");
    // As where a signal has a reason, the abort is the cause, and it is one error however often it is read.
    assert.ok(isAbortError(error.abortReason));
    assert.equal(error.cause, error.abortReason);
    // Already aborted: nothing runs, and the cause is the abort.
    let ran = 0;
    const idle = createArtemisTransactionPlanExecutor({ executeTransactionMessage: async () => { ran++; } });
    await assert.rejects(idle(planOf(["parallel", "a", "b"]), { abortSignal: controller.signal }),
        thrown => thrown.reason === "failed" && statuses(thrown.result) === "a:canceled b:canceled" && thrown.cause === error.cause);
    assert.equal(ran, 0);
}));

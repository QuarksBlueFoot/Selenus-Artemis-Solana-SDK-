"use strict";

const { createArtemisKitTransactionMeter, compressArtemisKitTransactionMessage } = require("./kit-transaction-core.js");

// Instruction plans, transaction plans and plan results are Kit's plain
// objects, so a tree built here or by Kit is read the same way by both. The
// planner keeps a running size for every transaction it is filling: placing
// an instruction costs that instruction's accounts, not a compile of the
// message it joins.
const EMPTY = Object.freeze([]);
const DEFAULT_MAX_INSTRUCTIONS = 16;
const REALLOC_LIMIT = 10240;
const MAX_COMPUTE_UNITS = 1400000;
// Kit's error codes that mean "this transaction is full, start another".
const KIT_NEXT_TRANSACTION = new Set([7618000, 7618010, 7618012, 5663032, 5663033, 5663034, 5663035]);

// React Native's AbortSignal carries no reason. An abort there reads as an
// abort without one reads elsewhere, and as the same error each time it is read.
const reasonless = new WeakMap();
function reasonOf(signal) {
    if (signal.reason !== undefined) return signal.reason;
    if (!reasonless.has(signal)) reasonless.set(signal, Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
    return reasonless.get(signal);
}

class ArtemisPlanError extends Error {
    constructor(reason, message, detail) {
        super(message);
        this.name = "ArtemisPlanError";
        this.reason = reason;
        if (detail) Object.assign(this, detail);
    }
}
function startsNextTransaction(error) {
    if (error instanceof ArtemisPlanError) {
        return error.reason === "does-not-fit" || error.reason === "max-instructions" || error.reason === "rejected";
    }
    return error instanceof Error && error.name === "SolanaError" && error.context != null &&
        KIT_NEXT_TRANSACTION.has(error.context.__code);
}
function isObject(value) { return value !== null && typeof value === "object"; }
function isThenable(value) { return isObject(value) && typeof value.then === "function"; }
function byteLimitOf(message) { return message.version === 1 ? 4096 : 1232; }
function resolveMaxInstructions(value) {
    if (value === undefined || value === null) return DEFAULT_MAX_INSTRUCTIONS;
    if (!Number.isInteger(value) || value <= 0 || value > 64) {
        throw new ArtemisPlanError("invalid-max-instructions",
            "The most instructions a transaction may hold must be a whole number from 1 to 64");
    }
    return value;
}

function singlePlan(instruction) { return Object.freeze({ instruction, kind: "single", planType: "instructionPlan" }); }
function children(plans) {
    if (!Array.isArray(plans)) throw new ArtemisPlanError("invalid-plan", "Expected an array of plans or instructions");
    return plans.map(plan => isObject(plan) && "kind" in plan ? plan : singlePlan(plan));
}
/** Instructions that must run in this order and may span several transactions. */
function artemisSequentialPlan(plans) {
    return Object.freeze({ divisible: true, kind: "sequential", planType: "instructionPlan", plans: children(plans) });
}
/** Instructions that must run in this order and land together or not at all. */
function artemisAtomicPlan(plans) {
    return Object.freeze({ divisible: false, kind: "sequential", planType: "instructionPlan", plans: children(plans) });
}
/** Instructions with no order between them. */
function artemisParallelPlan(plans) {
    return Object.freeze({ kind: "parallel", planType: "instructionPlan", plans: children(plans) });
}
/** An instruction, a plan, or a nested array of either, as one instruction plan. */
function artemisInstructionPlan(input) {
    if (Array.isArray(input)) {
        return input.length === 1 ? artemisInstructionPlan(input[0]) : artemisSequentialPlan(input.map(artemisInstructionPlan));
    }
    return isObject(input) && input.planType === "instructionPlan" ? input : singlePlan(input);
}

function emptyHead(message) {
    return { version: message.version, feePayer: message.feePayer, config: message.config, instructions: EMPTY };
}
function withInstructions(message, added) {
    return Object.freeze({ ...message, instructions: Object.freeze(message.instructions.concat(added)) });
}
// A message that is already past a limit has no room, which is not an error here.
function meterFor(message) {
    const meter = createArtemisKitTransactionMeter(emptyHead(message));
    if (!meter.appendAll(message.instructions, undefined, 64)) throw refuse(meter);
    return meter;
}
function refuse(meter) {
    if (meter.refusal === "instructions") {
        return new ArtemisPlanError("max-instructions", "The transaction already holds as many instructions as it may");
    }
    return new ArtemisPlanError("does-not-fit", "The transaction has no room for the instruction", { limit: meter.refusal });
}

/**
 * A plan that places these instructions in order, as many per transaction as
 * fit, opening another transaction when one is full.
 */
function artemisInstructionsPackerPlan(instructions) {
    if (!Array.isArray(instructions)) throw new ArtemisPlanError("invalid-plan", "Expected an instruction array");
    return Object.freeze({
        getMessagePacker() {
            let index = 0;
            return Object.freeze({
                done: () => index >= instructions.length,
                packMessageToCapacity(message, config) {
                    if (index >= instructions.length) {
                        throw new ArtemisPlanError("packer-complete", "Every instruction is already placed");
                    }
                    const max = resolveMaxInstructions(config == null ? undefined : config.maxInstructions);
                    const meter = meterFor(message), limit = byteLimitOf(message);
                    if (!meter.append(instructions[index], limit, max)) throw refuse(meter);
                    let end = index + 1;
                    while (end < instructions.length && meter.append(instructions[end], limit, max)) end++;
                    const taken = instructions.slice(index, end);
                    index = end;
                    return withInstructions(message, taken);
                }
            });
        },
        kind: "messagePacker",
        planType: "instructionPlan"
    });
}
/**
 * A plan that spreads `totalLength` bytes over as many instructions as it
 * takes, each one filling its transaction. `getInstruction(offset, length)`
 * builds the instruction that carries `length` bytes from `offset`.
 */
function artemisLinearPackerPlan(config) {
    const getInstruction = config.getInstruction, total = config.totalLength;
    return Object.freeze({
        getMessagePacker() {
            let offset = 0;
            return Object.freeze({
                done: () => offset >= total,
                packMessageToCapacity(message, packing) {
                    if (offset >= total) throw new ArtemisPlanError("packer-complete", "Every byte is already placed");
                    const max = resolveMaxInstructions(packing == null ? undefined : packing.maxInstructions);
                    const meter = meterFor(message), limit = byteLimitOf(message);
                    const before = meter.transactionBytes;
                    if (!meter.append(getInstruction(offset, 0), undefined, max)) throw refuse(meter);
                    // One byte is held back for the data length prefix growing.
                    const free = limit - meter.transactionBytes - 1;
                    if (free <= 0) {
                        throw new ArtemisPlanError("does-not-fit", "The transaction has no room for the instruction",
                            { limit: "bytes", bytesRequired: meter.transactionBytes - before + 1, bytesFree: limit - before - 1 });
                    }
                    const length = Math.min(total - offset, free);
                    const instruction = getInstruction(offset, length);
                    offset += length;
                    return withInstructions(message, [instruction]);
                }
            });
        },
        kind: "messagePacker",
        planType: "instructionPlan"
    });
}
/** A plan that grows an account by `totalSize` bytes, 10,240 bytes per instruction. */
function artemisReallocPackerPlan(config) {
    const instructions = [];
    for (let remaining = config.totalSize; remaining > 0; remaining -= REALLOC_LIMIT) {
        instructions.push(config.getInstruction(Math.min(REALLOC_LIMIT, remaining)));
    }
    return artemisInstructionsPackerPlan(instructions);
}

// A transaction being filled. Instructions gather in `added`, and the message
// object is built only when something outside the planner has to read it.
function messageOf(candidate) {
    if (candidate.added.length) {
        candidate.message = withInstructions(candidate.message, candidate.added);
        candidate.added = [];
    }
    return candidate.message;
}
function meterOf(message, max) {
    const meter = createArtemisKitTransactionMeter(emptyHead(message));
    meter.appendAll(message.instructions, byteLimitOf(message), max);
    return meter;
}
function unlimitedSize(message) {
    return createArtemisKitTransactionMeter(emptyHead(message)).sizeWith(message.instructions);
}
function ownBytes(instructions) {
    // Version 0 only: where lookup tables apply.
    let bytes = 0;
    for (const instruction of instructions) {
        const metas = instruction.accounts ? instruction.accounts.length : 0;
        const data = instruction.data ? instruction.data.length : 0;
        bytes += 1 + (metas < 128 ? 1 : 2) + metas + (data < 128 ? 1 : data < 16384 ? 2 : 3) + data;
    }
    return bytes;
}
function unitsOf(context, instructions) {
    let units = 0;
    for (const instruction of instructions) {
        const estimate = context.estimate(instruction);
        if (typeof estimate !== "number" || !(estimate >= 0)) {
            throw new ArtemisPlanError("invalid-plan", "A compute unit estimate must be a number that is not negative");
        }
        units += estimate;
    }
    return units;
}
function adopt(candidate, message, meter, units) {
    candidate.message = message;
    candidate.added = [];
    candidate.meter = meter;
    candidate.units = units;
    candidate.floor = undefined;
}

// Place a run of instructions in one transaction without building a message.
function tryInstructions(context, candidate, instructions, units) {
    if (candidate.units + units > context.unitLimit) return false;
    const meter = candidate.meter, limit = candidate.limit, max = context.max;
    if (meter.appendAll(instructions, limit, max)) {
        for (let i = 0; i < instructions.length; i++) candidate.added.push(instructions[i]);
        candidate.units += units;
        if (candidate.floor !== undefined) candidate.floor += ownBytes(instructions);
        return true;
    }
    if (meter.refusal !== "bytes" || context.lookups === null || meter.version !== 0) return false;
    // Out of room as written. Moving accounts into the lookup tables may make
    // it. `floor` is the size the transaction compressed to, plus the bytes of
    // what was added since: past the limit there is no point compressing again.
    const own = ownBytes(instructions);
    if (candidate.floor === undefined) {
        const packed = compressArtemisKitTransactionMessage(messageOf(candidate), context.lookups);
        if (packed !== candidate.message) {
            candidate.message = packed;
            candidate.meter = meterOf(packed, 64);
        }
        candidate.floor = candidate.meter.transactionBytes;
        if (candidate.meter.appendAll(instructions, limit, max)) {
            for (let i = 0; i < instructions.length; i++) candidate.added.push(instructions[i]);
            candidate.units += units;
            candidate.floor += own;
            return true;
        }
    }
    if (candidate.floor + own > limit) return false;
    const packed = compressArtemisKitTransactionMessage(
        withInstructions(messageOf(candidate), instructions), context.lookups);
    const packedMeter = meterOf(packed, max);
    if (packedMeter.refusal !== null) return false;
    adopt(candidate, packed, packedMeter, candidate.units + units);
    candidate.floor = packedMeter.transactionBytes;
    return true;
}

// Measure a message something else produced: a packer, or the update hook.
function fitted(context, message, max) {
    let meter = meterOf(message, max);
    if (meter.refusal === "bytes" && context.lookups !== null && message.version === 0) {
        const packed = compressArtemisKitTransactionMessage(message, context.lookups);
        const packedMeter = meterOf(packed, max);
        if (packedMeter.refusal === null) { message = packed; meter = packedMeter; }
    }
    return { message, meter };
}
// Apply a change to one transaction: true when the result is kept.
function* tryChange(context, candidate, change) {
    let message;
    try {
        message = change(messageOf(candidate));
        if (context.update !== null) message = yield () => context.update(message, context.hookConfig);
    } catch (error) {
        if (startsNextTransaction(error)) return false;
        throw error;
    }
    const result = fitted(context, message, context.max);
    if (result.meter.refusal !== null) return false;
    const units = context.estimate === null ? 0 : unitsOf(context, result.message.instructions);
    if (units > context.unitLimit) return false;
    adopt(candidate, result.message, result.meter, units);
    return true;
}
function* place(context, candidates, instructions, change) {
    if (change === null && context.update === null) {
        const units = context.estimate === null ? 0 : unitsOf(context, instructions);
        for (let i = 0; i < candidates.length; i++) {
            if (tryInstructions(context, candidates[i], instructions, units)) return true;
        }
        return false;
    }
    if (change === null) change = message => withInstructions(message, instructions);
    for (let i = 0; i < candidates.length; i++) {
        if (yield* tryChange(context, candidates[i], change)) return true;
    }
    return false;
}
// Start a transaction with a change already applied. A change that does not
// fit an empty transaction fits none, so that is an error.
function* open(context, instructions, change) {
    const fresh = yield () => context.create(context.hookConfig);
    if (!isObject(fresh) || !Array.isArray(fresh.instructions)) {
        throw new ArtemisPlanError("invalid-plan", "createTransactionMessage must return a transaction message");
    }
    if (change === null) change = message => withInstructions(message, instructions);
    let message = change(fresh);
    if (context.update !== null) message = yield () => context.update(message, context.hookConfig);
    const result = fitted(context, message, context.max);
    const refusal = result.meter.refusal;
    if (refusal !== null) {
        if (refusal === "instructions") {
            throw new ArtemisPlanError("max-instructions", "The plan needs " + message.instructions.length +
                " instructions in one transaction and at most " + context.max + " are allowed",
                { maxInstructions: context.max, instructions: message.instructions.length });
        }
        const before = unlimitedSize(fresh), after = unlimitedSize(message);
        throw new ArtemisPlanError("does-not-fit", "Part of the plan cannot fit in a transaction by itself",
            before < 0 || after < 0 ? { limit: refusal }
                : { limit: refusal, bytesRequired: after - before, bytesFree: byteLimitOf(fresh) - before });
    }
    const units = context.estimate === null ? 0 : unitsOf(context, result.message.instructions);
    if (units > context.unitLimit) {
        throw new ArtemisPlanError("does-not-fit", "Part of the plan needs more compute units than a transaction may use",
            { limit: "compute-units", computeUnits: units });
    }
    return { kind: "single", message: result.message, added: [], meter: result.meter, units,
        limit: byteLimitOf(result.message), floor: undefined };
}

function leavesOf(context, plan) {
    let leaves = context.leaves.get(plan);
    if (leaves === undefined) {
        leaves = [];
        (function gather(node) {
            if (node.kind === "single" || node.kind === "messagePacker") leaves.push(node);
            else if (node.kind === "sequential" || node.kind === "parallel") node.plans.forEach(gather);
            else throw new ArtemisPlanError("invalid-plan", "Unknown instruction plan kind: " + String(node.kind));
        })(plan);
        leaves.simple = leaves.every(leaf => leaf.kind === "single");
        if (leaves.simple) leaves.instructions = leaves.map(leaf => leaf.instruction);
        context.leaves.set(plan, leaves);
    }
    return leaves;
}
// Everything under a plan, in one transaction.
function* placeWhole(context, plan, candidates) {
    const leaves = leavesOf(context, plan);
    if (leaves.simple) return yield* place(context, candidates, leaves.instructions, null);
    return yield* place(context, candidates, null, message => {
        for (const leaf of leaves) {
            if (leaf.kind === "single") {
                message = withInstructions(message, [leaf.instruction]);
            } else {
                const packer = leaf.getMessagePacker();
                while (!packer.done()) message = packer.packMessageToCapacity(message, { maxInstructions: context.max });
            }
        }
        return message;
    });
}
function lastCandidate(node) {
    if (node.kind === "single") return node;
    if (node.kind === "sequential" && node.plans.length > 0) return lastCandidate(node.plans[node.plans.length - 1]);
    return null;
}
function gatherCandidates(node, into) {
    if (node.kind === "single") into.push(node);
    else for (let i = 0; i < node.plans.length; i++) gatherCandidates(node.plans[i], into);
}
function collapse(plans, wrap) {
    return plans.length === 1 ? plans[0] : plans.length === 0 ? null : wrap(plans);
}

function* traverse(context, plan, parent, candidates) {
    const signal = context.signal;
    if (signal && signal.aborted) throw reasonOf(signal);
    if (!isObject(plan)) throw new ArtemisPlanError("invalid-plan", "Expected an instruction plan");
    switch (plan.kind) {
        case "single":
            context.one[0] = plan.instruction;
            if (yield* place(context, candidates, context.one, null)) return null;
            return yield* open(context, [plan.instruction], null);
        case "sequential": return yield* traverseSequential(context, plan, parent, candidates);
        case "parallel": return yield* traverseParallel(context, plan, candidates);
        case "messagePacker": return yield* traversePacker(context, plan, parent, candidates);
        default: throw new ArtemisPlanError("invalid-plan", "Unknown instruction plan kind: " + String(plan.kind));
    }
}
function* traverseSequential(context, plan, parent, candidates) {
    let candidate = null;
    if (parent !== null && (parent.kind === "parallel" || !plan.divisible)) {
        if (yield* placeWhole(context, plan, candidates)) return null;
    } else if (candidates.length > 0) {
        candidate = candidates[0];
    }
    const plans = [], slot = [];
    for (const child of plan.plans) {
        slot.length = 0;
        if (candidate !== null) slot.push(candidate);
        const made = yield* traverse(context, child, plan, slot);
        if (made === null) continue;
        candidate = lastCandidate(made);
        if (made.kind === "sequential" && (made.divisible || !plan.divisible)) plans.push(...made.plans);
        else plans.push(made);
    }
    return collapse(plans, all => ({ divisible: plan.divisible, kind: "sequential", plans: all }));
}
function* traverseParallel(context, plan, parentCandidates) {
    const candidates = parentCandidates.slice(), plans = [];
    let ordered = plan.plans;
    if (ordered.some(child => child.kind === "messagePacker")) {
        // A packer takes whatever room is left, so it goes after everything of a fixed size.
        ordered = ordered.filter(child => child.kind !== "messagePacker")
            .concat(ordered.filter(child => child.kind === "messagePacker"));
    }
    for (const child of ordered) {
        const made = yield* traverse(context, child, plan, candidates);
        if (made === null) continue;
        gatherCandidates(made, candidates);
        if (made.kind === "parallel") plans.push(...made.plans);
        else plans.push(made);
    }
    return collapse(plans, all => ({ kind: "parallel", plans: all }));
}
function* traversePacker(context, plan, parent, parentCandidates) {
    const packer = plan.getMessagePacker(), candidates = parentCandidates.slice(), plans = [];
    const pack = message => packer.packMessageToCapacity(message, { maxInstructions: context.max });
    while (!packer.done()) {
        if (!(yield* place(context, candidates, null, pack))) plans.push(yield* open(context, null, pack));
    }
    // Inside a sequence these join it, and the sequence keeps its own divisibility.
    return collapse(plans, all => parent !== null && parent.kind === "parallel" ? { kind: "parallel", plans: all }
        : { divisible: true, kind: "sequential", plans: all });
}
function finish(context, node) {
    if (node.kind === "single") {
        let message = messageOf(node);
        if (context.lookups !== null && message.version === 0) {
            message = compressArtemisKitTransactionMessage(message, context.lookups);
        }
        return Object.freeze({ kind: "single", message, planType: "transactionPlan" });
    }
    const plans = node.plans.map(child => finish(context, child));
    return Object.freeze(node.kind === "parallel" ? { kind: "parallel", planType: "transactionPlan", plans }
        : { divisible: node.divisible, kind: "sequential", planType: "transactionPlan", plans });
}

function abortable(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(reasonOf(signal));
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(reasonOf(signal));
        signal.addEventListener("abort", onAbort, { once: true });
        Promise.resolve(promise).then(
            value => { signal.removeEventListener("abort", onAbort); resolve(value); },
            error => { signal.removeEventListener("abort", onAbort); reject(error); });
    });
}
// The planner is written once, as a generator that pauses where a caller's
// function may be asynchronous. Driven here it never waits, and below it
// waits only for what is in fact a promise.
function driveNow(generator) {
    let step = generator.next();
    while (!step.done) {
        let value, failed = false;
        try { value = step.value(); } catch (error) { failed = true; value = error; }
        if (!failed && isThenable(value)) {
            throw new ArtemisPlanError("asynchronous",
                "planArtemisTransactions cannot wait for a promise: use createArtemisTransactionPlanner");
        }
        step = failed ? generator.throw(value) : generator.next(value);
    }
    return step.value;
}
async function drive(generator, signal) {
    let step = generator.next();
    while (!step.done) {
        let value, failed = false;
        try {
            value = step.value();
            if (isThenable(value)) value = await abortable(value, signal);
        } catch (error) { failed = true; value = error; }
        step = failed ? generator.throw(value) : generator.next(value);
    }
    return step.value;
}
function plannerContext(config, max, signal) {
    if (!isObject(config) || typeof config.createTransactionMessage !== "function") {
        throw new ArtemisPlanError("invalid-plan", "A planner needs createTransactionMessage");
    }
    const units = config.computeUnits;
    if (units != null && typeof units.estimate !== "function") {
        throw new ArtemisPlanError("invalid-plan", "computeUnits needs an estimate function");
    }
    return {
        create: config.createTransactionMessage,
        update: config.onTransactionMessageUpdated == null ? null : config.onTransactionMessageUpdated,
        lookups: config.addressesByLookupTableAddress == null ? null : config.addressesByLookupTableAddress,
        estimate: units == null ? null : units.estimate,
        unitLimit: units == null ? Infinity : units.limit === undefined ? MAX_COMPUTE_UNITS : units.limit,
        max: resolveMaxInstructions(max === undefined || max === null ? config.maxInstructionsPerTransaction : max),
        signal,
        hookConfig: { abortSignal: signal },
        leaves: new Map(),
        one: [null]
    };
}
function planned(context, root) {
    if (root === null) throw new ArtemisPlanError("empty", "The instruction plan holds no instruction");
    return finish(context, root);
}
/**
 * Turn an instruction plan into the transaction messages that carry it. The
 * function it returns has the calling shape of Kit's transaction planner.
 */
function createArtemisTransactionPlanner(config) {
    plannerContext(config, undefined, undefined);
    return async function planTransactions(instructionPlan, options) {
        const signal = options == null ? undefined : options.abortSignal;
        const context = plannerContext(config, options == null ? undefined : options.maxInstructionsPerTransaction, signal);
        return planned(context, await drive(traverse(context, artemisInstructionPlan(instructionPlan), null, EMPTY), signal));
    };
}
/** The same planning without a promise, for a configuration whose functions return at once. */
function planArtemisTransactions(instructionPlan, config) {
    const context = plannerContext(config, undefined, undefined);
    return planned(context, driveNow(traverse(context, artemisInstructionPlan(instructionPlan), null, EMPTY)));
}

function singleResult(status, message, context, error) {
    const result = { context: Object.freeze({ ...context }), kind: "single", planType: "transactionPlanResult",
        plannedMessage: message, status };
    if (status === "failed") result.error = error;
    return Object.freeze(result);
}
function groupResult(plan, plans) {
    return Object.freeze(plan.kind === "parallel" ? { kind: "parallel", planType: "transactionPlanResult", plans }
        : { divisible: plan.divisible, kind: "sequential", planType: "transactionPlanResult", plans });
}
function transactionPlanOf(input) {
    if (Array.isArray(input)) {
        if (input.length === 1) return transactionPlanOf(input[0]);
        return Object.freeze({ divisible: true, kind: "sequential", planType: "transactionPlan", plans: input.map(transactionPlanOf) });
    }
    if (isObject(input) && input.planType === "transactionPlan") return input;
    return Object.freeze({ kind: "single", message: input, planType: "transactionPlan" });
}
function hasAtomicGroup(plan) {
    if (plan.kind === "single") return false;
    return (plan.kind === "sequential" && !plan.divisible) || plan.plans.some(hasAtomicGroup);
}
function firstError(result) {
    if (result.kind === "single") return result.status === "failed" ? result.error : undefined;
    for (const child of result.plans) {
        const error = firstError(child);
        if (error !== undefined) return error;
    }
    return undefined;
}
/**
 * Run a transaction plan: sequential parts in order, parallel parts
 * together. The first failure stops anything not yet started, and the error
 * thrown carries the result of every transaction. The function it returns
 * has the calling shape of Kit's transaction plan executor.
 */
function createArtemisTransactionPlanExecutor(config) {
    if (!isObject(config) || typeof config.executeTransactionMessage !== "function") {
        throw new ArtemisPlanError("invalid-plan", "An executor needs executeTransactionMessage");
    }
    const execute = config.executeTransactionMessage;
    const executeAtomically = config.executeTransactionMessagesAtomically;
    const maxConcurrency = config.maxConcurrency;
    if (maxConcurrency !== undefined && (!Number.isInteger(maxConcurrency) || maxConcurrency < 1)) {
        throw new ArtemisPlanError("invalid-plan", "maxConcurrency must be a whole number of at least 1");
    }
    return async function executeTransactionPlan(input, options) {
        const plan = transactionPlanOf(input);
        const signal = options == null ? undefined : options.abortSignal;
        if (typeof executeAtomically !== "function" && hasAtomicGroup(plan)) {
            throw new ArtemisPlanError("atomic-unsupported",
                "The plan holds transactions that must land together: pass executeTransactionMessagesAtomically");
        }
        const state = { canceled: signal ? signal.aborted : false, running: 0, waiting: [] };
        const onAbort = () => { state.canceled = true; };
        if (signal) signal.addEventListener("abort", onAbort);
        // At most `maxConcurrency` executions at once, started in plan order.
        function enter() {
            if (maxConcurrency === undefined) return undefined;
            if (state.running < maxConcurrency) { state.running++; return undefined; }
            return new Promise(resolve => state.waiting.push(resolve));
        }
        function leave() {
            if (maxConcurrency === undefined) return;
            const next = state.waiting.shift();
            if (next) next();
            else state.running--;
        }
        async function runSingle(node) {
            const context = {};
            if (state.canceled) return singleResult("canceled", node.message, context);
            const wait = enter();
            if (wait !== undefined) await wait;
            try {
                if (state.canceled) return singleResult("canceled", node.message, context);
                const returned = await abortable(execute(context, node.message, { abortSignal: signal }), signal);
                return singleResult("successful", node.message, { ...context, ...returned });
            } catch (error) {
                state.canceled = true;
                return singleResult("failed", node.message, context, error);
            } finally {
                leave();
            }
        }
        async function runAtomic(group) {
            const leaves = [];
            gatherCandidates(group, leaves);
            const contexts = leaves.map(() => ({}));
            let status = "canceled", error, returned;
            if (!state.canceled) {
                const wait = enter();
                if (wait !== undefined) await wait;
                try {
                    if (!state.canceled) {
                        returned = await abortable(executeAtomically(contexts, leaves.map(leaf => leaf.message),
                            { abortSignal: signal }), signal);
                        status = "successful";
                    }
                } catch (thrown) {
                    state.canceled = true;
                    status = "failed";
                    error = thrown;
                } finally {
                    leave();
                }
            }
            let index = 0;
            return (function rebuild(node) {
                if (node.kind !== "single") return groupResult(node, node.plans.map(rebuild));
                const at = index++;
                const context = status === "successful" && Array.isArray(returned) ? { ...contexts[at], ...returned[at] }
                    : contexts[at];
                return singleResult(status, node.message, context, error);
            })(group);
        }
        async function run(node) {
            if (node.kind === "single") return runSingle(node);
            if (node.kind === "parallel") return groupResult(node, await Promise.all(node.plans.map(run)));
            if (node.kind !== "sequential") {
                throw new ArtemisPlanError("invalid-plan", "Unknown transaction plan kind: " + String(node.kind));
            }
            if (!node.divisible) return runAtomic(node);
            const results = [];
            for (const child of node.plans) results.push(await run(child));
            return groupResult(node, results);
        }
        let result;
        try {
            result = await run(plan);
        } finally {
            if (signal) signal.removeEventListener("abort", onAbort);
        }
        if (state.canceled) {
            const abortReason = signal && signal.aborted ? reasonOf(signal) : undefined;
            const cause = firstError(result);
            throw new ArtemisPlanError("failed", "The transaction plan did not complete",
                { result, abortReason, cause: cause === undefined ? abortReason : cause });
        }
        return result;
    };
}

/** The instructions, messages or single results of a plan tree, in order. */
function flattenArtemisPlan(plan) {
    if (!isObject(plan)) throw new ArtemisPlanError("invalid-plan", "Expected a plan");
    if (!Array.isArray(plan.plans)) return [plan];
    const leaves = [];
    (function gather(node) {
        if (Array.isArray(node.plans)) node.plans.forEach(gather);
        else leaves.push(node);
    })(plan);
    return leaves;
}
/** Sort the transactions of a plan result by how they ended. */
function summarizeArtemisPlanResult(result) {
    const successfulTransactions = [], failedTransactions = [], canceledTransactions = [];
    for (const single of flattenArtemisPlan(result)) {
        (single.status === "successful" ? successfulTransactions
            : single.status === "failed" ? failedTransactions : canceledTransactions).push(single);
    }
    return Object.freeze({ canceledTransactions, failedTransactions,
        successful: failedTransactions.length === 0 && canceledTransactions.length === 0, successfulTransactions });
}
/**
 * The transaction plan that finishes what a result left undone: every
 * transaction that failed or never started, in the order and grouping it was
 * planned. A group that must land together comes back whole. Null when
 * nothing is left.
 */
function remainingArtemisTransactionPlan(result) {
    if (!isObject(result) || result.planType !== "transactionPlanResult") {
        throw new ArtemisPlanError("invalid-plan", "Expected a transaction plan result");
    }
    function whole(node) {
        if (node.kind === "single") return Object.freeze({ kind: "single", message: node.plannedMessage, planType: "transactionPlan" });
        const plans = node.plans.map(whole);
        return Object.freeze(node.kind === "parallel" ? { kind: "parallel", planType: "transactionPlan", plans }
            : { divisible: node.divisible, kind: "sequential", planType: "transactionPlan", plans });
    }
    function done(node) {
        return node.kind === "single" ? node.status === "successful" : node.plans.every(done);
    }
    return (function rest(node) {
        if (done(node)) return null;
        if (node.kind === "single" || (node.kind === "sequential" && !node.divisible)) return whole(node);
        const plans = node.plans.map(rest).filter(plan => plan !== null);
        if (plans.length === 1) return plans[0];
        return Object.freeze(node.kind === "parallel" ? { kind: "parallel", planType: "transactionPlan", plans }
            : { divisible: true, kind: "sequential", planType: "transactionPlan", plans });
    })(result);
}

module.exports = { artemisInstructionPlan, artemisSequentialPlan, artemisParallelPlan, artemisAtomicPlan, artemisInstructionsPackerPlan, artemisLinearPackerPlan, artemisReallocPackerPlan, createArtemisTransactionPlanner, planArtemisTransactions, createArtemisTransactionPlanExecutor, flattenArtemisPlan, summarizeArtemisPlanResult, remainingArtemisTransactionPlan, ArtemisPlanError };

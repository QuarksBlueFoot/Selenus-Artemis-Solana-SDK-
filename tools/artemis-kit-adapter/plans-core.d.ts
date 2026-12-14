import type { ArtemisKitInstruction, ArtemisKitTransactionMessage } from "./transaction.cjs";

/**
 * Instruction plans, transaction plans and plan results are plain objects in
 * Kit's shape. A tree built here is read by Kit's helpers, and one built by
 * Kit or returned by a generated client is accepted here.
 */
export interface ArtemisSingleInstructionPlan<I = ArtemisKitInstruction> {
    readonly kind: "single";
    readonly planType: "instructionPlan";
    readonly instruction: I;
}
export interface ArtemisSequentialInstructionPlan<I = ArtemisKitInstruction> {
    readonly kind: "sequential";
    readonly planType: "instructionPlan";
    /** False when every instruction must land in the same transaction, or in transactions that land together. */
    readonly divisible: boolean;
    readonly plans: ArtemisInstructionPlan<I>[];
}
export interface ArtemisParallelInstructionPlan<I = ArtemisKitInstruction> {
    readonly kind: "parallel";
    readonly planType: "instructionPlan";
    readonly plans: ArtemisInstructionPlan<I>[];
}
/** Fills whatever room a transaction has, a call at a time, until `done`. */
export interface ArtemisMessagePacker<M = any> {
    done(): boolean;
    packMessageToCapacity(message: M, config?: { maxInstructions?: number }): M;
}
export interface ArtemisMessagePackerInstructionPlan {
    readonly kind: "messagePacker";
    readonly planType: "instructionPlan";
    getMessagePacker(): ArtemisMessagePacker;
}
export type ArtemisInstructionPlan<I = ArtemisKitInstruction> =
    | ArtemisSingleInstructionPlan<I>
    | ArtemisSequentialInstructionPlan<I>
    | ArtemisParallelInstructionPlan<I>
    | ArtemisMessagePackerInstructionPlan;
/** An instruction, a plan, or an array of either. An array is a sequence. */
export type ArtemisInstructionPlanInput<I = ArtemisKitInstruction> =
    | I
    | ArtemisInstructionPlan<I>
    | readonly ArtemisInstructionPlanInput<I>[];

export interface ArtemisSingleTransactionPlan<M = ArtemisKitTransactionMessage> {
    readonly kind: "single";
    readonly planType: "transactionPlan";
    readonly message: M;
}
export interface ArtemisSequentialTransactionPlan<M = ArtemisKitTransactionMessage> {
    readonly kind: "sequential";
    readonly planType: "transactionPlan";
    readonly divisible: boolean;
    readonly plans: ArtemisTransactionPlan<M>[];
}
export interface ArtemisParallelTransactionPlan<M = ArtemisKitTransactionMessage> {
    readonly kind: "parallel";
    readonly planType: "transactionPlan";
    readonly plans: ArtemisTransactionPlan<M>[];
}
export type ArtemisTransactionPlan<M = ArtemisKitTransactionMessage> =
    | ArtemisSingleTransactionPlan<M>
    | ArtemisSequentialTransactionPlan<M>
    | ArtemisParallelTransactionPlan<M>;

/** What an execution records for a transaction. `signature` is the usual member. */
export type ArtemisPlanResultContext = { [key: number | string | symbol]: unknown };
export interface ArtemisSuccessfulTransactionPlanResult<M = ArtemisKitTransactionMessage, C extends object = ArtemisPlanResultContext> {
    readonly kind: "single";
    readonly planType: "transactionPlanResult";
    readonly plannedMessage: M;
    readonly status: "successful";
    readonly context: Readonly<C>;
}
export interface ArtemisFailedTransactionPlanResult<M = ArtemisKitTransactionMessage, C extends object = ArtemisPlanResultContext> {
    readonly kind: "single";
    readonly planType: "transactionPlanResult";
    readonly plannedMessage: M;
    readonly status: "failed";
    /** Whatever was recorded before the failure. */
    readonly context: Readonly<Partial<C>>;
    readonly error: Error;
}
/** A transaction that was never started, because another failed or the caller aborted. */
export interface ArtemisCanceledTransactionPlanResult<M = ArtemisKitTransactionMessage, C extends object = ArtemisPlanResultContext> {
    readonly kind: "single";
    readonly planType: "transactionPlanResult";
    readonly plannedMessage: M;
    readonly status: "canceled";
    readonly context: Readonly<Partial<C>>;
}
export type ArtemisSingleTransactionPlanResult<M = ArtemisKitTransactionMessage, C extends object = ArtemisPlanResultContext> =
    | ArtemisSuccessfulTransactionPlanResult<M, C>
    | ArtemisFailedTransactionPlanResult<M, C>
    | ArtemisCanceledTransactionPlanResult<M, C>;
export interface ArtemisSequentialTransactionPlanResult<M = ArtemisKitTransactionMessage, C extends object = ArtemisPlanResultContext> {
    readonly kind: "sequential";
    readonly planType: "transactionPlanResult";
    readonly divisible: boolean;
    readonly plans: ArtemisTransactionPlanResult<M, C>[];
}
export interface ArtemisParallelTransactionPlanResult<M = ArtemisKitTransactionMessage, C extends object = ArtemisPlanResultContext> {
    readonly kind: "parallel";
    readonly planType: "transactionPlanResult";
    readonly plans: ArtemisTransactionPlanResult<M, C>[];
}
export type ArtemisTransactionPlanResult<M = ArtemisKitTransactionMessage, C extends object = ArtemisPlanResultContext> =
    | ArtemisSingleTransactionPlanResult<M, C>
    | ArtemisSequentialTransactionPlanResult<M, C>
    | ArtemisParallelTransactionPlanResult<M, C>;

export type ArtemisPlanErrorReason =
    | "empty"
    | "does-not-fit"
    | "max-instructions"
    | "invalid-max-instructions"
    | "invalid-plan"
    | "packer-complete"
    | "rejected"
    | "asynchronous"
    | "atomic-unsupported"
    | "failed";
/**
 * Every refusal of this entry point. A packer or an update hook may throw
 * one with the reason `rejected` to send the planner to the next transaction.
 */
export class ArtemisPlanError extends Error {
    constructor(reason: ArtemisPlanErrorReason, message: string, detail?: object);
    readonly reason: ArtemisPlanErrorReason;
    /** With `does-not-fit`: the limit that was passed. */
    readonly limit?: "bytes" | "accounts" | "signers" | "instruction-accounts" | "compute-units";
    readonly bytesRequired?: number;
    readonly bytesFree?: number;
    /** With `failed`: how every transaction of the plan ended. */
    readonly result?: ArtemisTransactionPlanResult<any, any>;
    /** With `failed`: the reason the caller's signal gave, when it was aborted. */
    readonly abortReason?: unknown;
    /** With `failed`: the first error a transaction failed with, or else the abort reason. */
    readonly cause?: unknown;
}

/** Instructions that must run in this order and may span several transactions. */
export function artemisSequentialPlan<I = ArtemisKitInstruction>(
    plans: readonly (I | ArtemisInstructionPlan<I>)[]
): ArtemisSequentialInstructionPlan<I>;
/** Instructions that must run in this order and land together or not at all. */
export function artemisAtomicPlan<I = ArtemisKitInstruction>(
    plans: readonly (I | ArtemisInstructionPlan<I>)[]
): ArtemisSequentialInstructionPlan<I>;
/** Instructions with no order between them. */
export function artemisParallelPlan<I = ArtemisKitInstruction>(
    plans: readonly (I | ArtemisInstructionPlan<I>)[]
): ArtemisParallelInstructionPlan<I>;
/** Read an instruction, a plan or a nested array of either as one plan. */
export function artemisInstructionPlan<I = ArtemisKitInstruction>(input: ArtemisInstructionPlanInput<I>): ArtemisInstructionPlan<I>;
/** Place instructions in order, as many per transaction as fit. */
export function artemisInstructionsPackerPlan(instructions: readonly ArtemisKitInstruction[]): ArtemisMessagePackerInstructionPlan;
/**
 * Spread `totalLength` bytes over as many instructions as it takes, each
 * filling its transaction. `getInstruction(offset, length)` builds the
 * instruction that carries `length` bytes starting at `offset`.
 */
export function artemisLinearPackerPlan(config: {
    readonly getInstruction: (offset: number, length: number) => ArtemisKitInstruction;
    readonly totalLength: number;
}): ArtemisMessagePackerInstructionPlan;
/** Grow an account by `totalSize` bytes, 10,240 bytes per instruction. */
export function artemisReallocPackerPlan(config: {
    readonly getInstruction: (size: number) => ArtemisKitInstruction;
    readonly totalSize: number;
}): ArtemisMessagePackerInstructionPlan;

export interface ArtemisTransactionPlannerConfig<M extends ArtemisKitTransactionMessage = ArtemisKitTransactionMessage> {
    /** The empty message every transaction starts from: version, fee payer, and any instruction each one needs. */
    readonly createTransactionMessage: (config?: { readonly abortSignal?: AbortSignal }) => M | Promise<M>;
    /**
     * Called with each message after it grows. The planner then measures the
     * whole message again, where without this it measures only what was added.
     */
    readonly onTransactionMessageUpdated?: (message: M, config?: { readonly abortSignal?: AbortSignal }) => M | Promise<M>;
    /** 16 unless set. 64 at most. */
    readonly maxInstructionsPerTransaction?: number;
    /**
     * Lookup table contents for version 0 messages. A transaction that is
     * full as written is refilled with its accounts moved into these tables,
     * and every planned message comes back compressed.
     */
    readonly addressesByLookupTableAddress?: Readonly<Record<string, readonly string[]>>;
    /**
     * Keep the estimated compute units of each transaction within `limit`,
     * 1,400,000 unless set. An instruction that passes it alone is refused.
     */
    readonly computeUnits?: {
        readonly estimate: (instruction: ArtemisKitInstruction) => number;
        readonly limit?: number;
    };
}
/**
 * A transaction planner in the calling shape of Kit's. For a plan Kit's
 * planner accepts, the plan returned is the one Kit's returns.
 */
export function createArtemisTransactionPlanner<M extends ArtemisKitTransactionMessage = ArtemisKitTransactionMessage>(
    config: ArtemisTransactionPlannerConfig<M>
): (
    instructionPlan: ArtemisInstructionPlanInput,
    config?: { readonly abortSignal?: AbortSignal; readonly maxInstructionsPerTransaction?: number }
) => Promise<ArtemisTransactionPlan<M>>;
/**
 * Plan without a promise. Every function of the configuration must return at
 * once: a promise is refused with the reason `asynchronous`.
 */
export function planArtemisTransactions<M extends ArtemisKitTransactionMessage = ArtemisKitTransactionMessage>(
    instructionPlan: ArtemisInstructionPlanInput,
    config: ArtemisTransactionPlannerConfig<M>
): ArtemisTransactionPlan<M>;

export interface ArtemisTransactionPlanExecutorConfig<M = ArtemisKitTransactionMessage, C extends object = ArtemisPlanResultContext> {
    /**
     * Sign, send and confirm one message. What it writes to `context` is kept
     * even when it then throws, and what it returns is added on success.
     */
    readonly executeTransactionMessage: (
        context: Partial<C>,
        message: M,
        config: { readonly abortSignal?: AbortSignal }
    ) => Promise<C>;
    /**
     * Land a group of messages together or not at all, for a plan that holds
     * a group which must not be divided. Without it such a plan is refused.
     */
    readonly executeTransactionMessagesAtomically?: (
        contexts: Partial<C>[],
        messages: readonly M[],
        config: { readonly abortSignal?: AbortSignal }
    ) => Promise<readonly C[]>;
    /** The most transactions in flight at once. Unlimited unless set. */
    readonly maxConcurrency?: number;
}
/**
 * A transaction plan executor in the calling shape of Kit's. It resolves
 * when every transaction succeeded and otherwise throws an ArtemisPlanError
 * with the reason `failed`, whose `result` holds the outcome of each one.
 */
export function createArtemisTransactionPlanExecutor<M = ArtemisKitTransactionMessage, C extends object = ArtemisPlanResultContext>(
    config: ArtemisTransactionPlanExecutorConfig<M, C>
): (
    transactionPlan: ArtemisTransactionPlan<M> | M | readonly (ArtemisTransactionPlan<M> | M)[],
    config?: { readonly abortSignal?: AbortSignal }
) => Promise<ArtemisTransactionPlanResult<M, C>>;

/** The instructions of an instruction plan, in order. */
export function flattenArtemisPlan<I>(plan: ArtemisInstructionPlan<I>): (ArtemisSingleInstructionPlan<I> | ArtemisMessagePackerInstructionPlan)[];
/** The messages of a transaction plan, in order. */
export function flattenArtemisPlan<M>(plan: ArtemisTransactionPlan<M>): ArtemisSingleTransactionPlan<M>[];
/** The transactions of a plan result, in order. */
export function flattenArtemisPlan<M, C extends object>(plan: ArtemisTransactionPlanResult<M, C>): ArtemisSingleTransactionPlanResult<M, C>[];
/** Sort the transactions of a result by how they ended. */
export function summarizeArtemisPlanResult<M, C extends object>(result: ArtemisTransactionPlanResult<M, C>): {
    readonly successful: boolean;
    readonly successfulTransactions: ArtemisSuccessfulTransactionPlanResult<M, C>[];
    readonly failedTransactions: ArtemisFailedTransactionPlanResult<M, C>[];
    readonly canceledTransactions: ArtemisCanceledTransactionPlanResult<M, C>[];
};
/**
 * The plan that finishes what a result left undone: each transaction that
 * failed or never started, in the order and grouping it was planned. A group
 * that must land together comes back whole. Null when nothing is left.
 */
export function remainingArtemisTransactionPlan<M>(result: ArtemisTransactionPlanResult<M, any>): ArtemisTransactionPlan<M> | null;

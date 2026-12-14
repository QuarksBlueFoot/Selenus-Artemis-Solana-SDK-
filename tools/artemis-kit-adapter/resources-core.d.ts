import type { ArtemisKitTransactionMessage } from "./transaction.cjs";
import type { ArtemisCommitment, ArtemisSimulationResult } from "./rpc-api.cjs";

export interface ArtemisResourceRpc {
    simulateTransaction(transaction: any, config: any): {
        send(options?: { readonly abortSignal?: AbortSignal }): Promise<{
            readonly context: { readonly slot: bigint };
            readonly value: { readonly err: unknown; readonly unitsConsumed?: bigint; readonly loadedAccountsDataSize?: number };
        }>;
    };
}
export interface ArtemisResourceOptions {
    readonly commitment?: ArtemisCommitment;
    readonly minContextSlot?: bigint;
    readonly abortSignal?: AbortSignal;
}
export type ArtemisResourceLimits<M extends ArtemisKitTransactionMessage = ArtemisKitTransactionMessage> =
    M extends { readonly version: 1 }
        ? { readonly computeUnitLimit: number; readonly loadedAccountsDataSizeLimit: number }
        : { readonly computeUnitLimit: number; readonly loadedAccountsDataSizeLimit?: number };

export interface ArtemisResourceEstimator {
    /** Unsigned simulation. Returns measured usage without margins, even when limits are already set. */
    <M extends ArtemisKitTransactionMessage>(message: M, options?: ArtemisResourceOptions): Promise<ArtemisResourceLimits<M>>;
    /** Fill missing or provisional limits before signing. Reuse a fully budgeted message without an RPC. */
    prepare<M extends ArtemisKitTransactionMessage>(message: M, options?: ArtemisResourceOptions): Promise<M>;
}
export interface ArtemisResourceEstimatorConfig {
    readonly rpc: ArtemisResourceRpc;
    /** Extra compute in basis points, rounded up. Applies only to prepare. Defaults to zero. */
    readonly computeMarginBps?: number;
    /** Extra loaded account bytes for V1. Applies only to prepare. Defaults to zero. */
    readonly loadedAccountsMarginBytes?: number;
}
export class ArtemisResourceError extends Error {
    readonly reason: "invalid-budget" | "invalid-nonce" | "too-large" | "simulation" | "invalid-response" | "missing-units" | "missing-size" | "out-of-range";
    readonly simulation?: ArtemisSimulationResult;
    readonly slot?: bigint;
    readonly cause?: unknown;
}
/** Reserve space before packing instructions. Zero limits must be filled before signing. */
export function reserveArtemisResourceLimits<M extends ArtemisKitTransactionMessage>(message: M): M;
export function createArtemisResourceEstimator(config: ArtemisResourceEstimatorConfig): ArtemisResourceEstimator;

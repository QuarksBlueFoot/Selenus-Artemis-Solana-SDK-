import type { Address, TransactionPartialSigner, TransactionSendingSigner } from "@solana/kit";

export interface CompiledSigningInput {
    message: string;
    signatures: Record<string, string | null>;
}

export interface ArtemisCompiledSigningBridge {
    signCompiledMessages(address: string, inputs: CompiledSigningInput[]): Promise<string[]>;
}

export interface CompiledSubmissionError {
    kind: "RPC" | "HTTP" | "PROTOCOL" | "TRANSPORT";
    code?: number;
    message: string;
}

export interface CompiledSubmissionOutcome {
    transactionId: string;
    signature: string;
    state: "ACKNOWLEDGED" | "UNCERTAIN" | "NOT_ATTEMPTED";
    error?: CompiledSubmissionError;
}

export interface ArtemisCompiledSubmissionBridge extends ArtemisCompiledSigningBridge {
    submitCompiledMessages(address: string, inputs: CompiledSigningInput[], minContextSlot: string | null): Promise<CompiledSubmissionOutcome[]>;
}

/** Reconcile known IDs and exact signed inputs before retrying. */
export class ArtemisKitSubmissionError extends Error {
    readonly outcomes: readonly Readonly<CompiledSubmissionOutcome>[];
    readonly signedInputs: readonly Readonly<{
        message: string;
        signatures: Readonly<Record<string, string | null>>;
    }>[];
    readonly cause?: unknown;
}

/** Requires a trusted bridge implementing exact native message validation. */
export function createArtemisKitPartialSigner<TAddress extends string>(
    address: Address<TAddress>,
    bridge: ArtemisCompiledSigningBridge
): TransactionPartialSigner<TAddress>;

/** The bridge must verify signatures and submit only the approved bytes. */
export function createArtemisKitSendingSigner<TAddress extends string>(
    address: Address<TAddress>,
    bridge: ArtemisCompiledSubmissionBridge
): TransactionSendingSigner<TAddress>;

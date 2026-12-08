import type { Address, TransactionPartialSigner, TransactionSendingSigner } from "@solana/kit";

export interface CompiledSigningInput {
    message: string;
    signatures: Record<string, string | null>;
}

export interface ArtemisCompiledSigningBridge {
    signCompiledMessages(address: string, inputs: CompiledSigningInput[]): Promise<string[]>;
}

export interface CompiledSubmissionOutcome {
    transactionId: string;
    signature: string;
    state: "ACKNOWLEDGED" | "UNCERTAIN" | "NOT_ATTEMPTED";
}

export interface ArtemisCompiledSubmissionBridge extends ArtemisCompiledSigningBridge {
    submitCompiledMessages(address: string, inputs: CompiledSigningInput[], minContextSlot: string | null): Promise<CompiledSubmissionOutcome[]>;
}

/** Do not resubmit blindly: reconcile acknowledged and potentially submitted transaction IDs first. */
export class ArtemisKitSubmissionError extends Error {
    readonly outcomes: readonly Readonly<CompiledSubmissionOutcome>[];
    readonly signedInputs: readonly Readonly<{
        message: string;
        signatures: Readonly<Record<string, string | null>>;
    }>[];
    readonly cause?: unknown;
}

/**
 * Construct a Kit 8 partial signer for the connected Android wallet.
 * The wallet must advertise sign_transactions and the selected wire version.
 * AbortSignal is checked before and after native approval; it cannot dismiss
 * an already-open wallet UI. minContextSlot is a hint not enforced by MWA sign_transactions.
 */
export function createArtemisKitPartialSigner<TAddress extends string>(
    address: Address<TAddress>,
    bridge?: ArtemisCompiledSigningBridge
): TransactionPartialSigner<TAddress>;

/**
 * Sign via MWA sign_transactions, then submit the exact signed bytes using
 * Artemis's configured native RPC. Other required signatures must be present.
 * minContextSlot is forwarded exactly to RPC; an abort before submission stops
 * the send. Once submission begins, receipt outcomes are retained despite abort.
 * Acknowledgement is not on-chain confirmation.
 */
export function createArtemisKitSendingSigner<TAddress extends string>(
    address: Address<TAddress>,
    bridge?: ArtemisCompiledSubmissionBridge
): TransactionSendingSigner<TAddress>;

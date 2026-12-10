import type { Address, TransactionPartialSigner, TransactionSendingSigner } from "@solana/kit";
import type { ArtemisCompiledSigningBridge, ArtemisCompiledSubmissionBridge } from "./kit-core";

export type {
    CompiledSigningInput, ArtemisCompiledSigningBridge, CompiledSubmissionError,
    CompiledSubmissionOutcome, ArtemisCompiledSubmissionBridge
} from "./kit-core";
export { ArtemisKitSubmissionError } from "./kit-core";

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

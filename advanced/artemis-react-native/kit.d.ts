import type { Address, TransactionPartialSigner } from "@solana/kit";

export interface CompiledSigningInput {
    message: string;
    signatures: Record<string, string | null>;
}

export interface ArtemisCompiledSigningBridge {
    signCompiledMessages(address: string, inputs: CompiledSigningInput[]): Promise<string[]>;
}

/**
 * Construct a Kit 8 partial signer for the connected Android wallet.
 * The wallet must advertise sign_transactions and the selected wire version.
 * An optional bridge permits alternative native transports or contract testing.
 * AbortSignal is checked before and after native approval; it cannot dismiss
 * an already-open wallet UI. minContextSlot is a hint not enforced by MWA sign_transactions.
 */
export function createArtemisKitPartialSigner<TAddress extends string>(
    address: Address<TAddress>,
    bridge?: ArtemisCompiledSigningBridge
): TransactionPartialSigner<TAddress>;

/** Version 0 content formats: printable ASCII or UTF-8 that a hardware wallet signs in one piece, or longer UTF-8. */
export const ARTEMIS_OFFCHAIN_FORMATS: { readonly restrictedAscii: 0; readonly utf8: 1; readonly utf8Long: 2 };
export type ArtemisOffchainFormat = 0 | 1 | 2;
export interface ArtemisOffchainSignatory { readonly address: string }

/** Kit's `OffchainMessageV0`: an application domain, a format and text, signatories in the order given. */
export interface ArtemisOffchainMessageV0 {
    readonly version: 0;
    readonly applicationDomain: string;
    readonly content: { readonly format: ArtemisOffchainFormat; readonly text: string };
    readonly requiredSignatories: readonly ArtemisOffchainSignatory[];
}
/** Kit's `OffchainMessageV1`: text and signatories, written in byte order. */
export interface ArtemisOffchainMessageV1 {
    readonly version: 1;
    readonly content: string;
    readonly requiredSignatories: readonly ArtemisOffchainSignatory[];
}
export type ArtemisOffchainMessage = ArtemisOffchainMessageV0 | ArtemisOffchainMessageV1;

/** Bytes that are only read, which is how Kit types its own. A `Uint8Array` is one. */
export interface ArtemisOffchainBytes {
    readonly length: number;
    readonly [index: number]: number;
    readonly buffer: ArrayBufferLike;
    readonly byteOffset: number;
    readonly byteLength: number;
}
/** An envelope as a caller may give it. Kit's `OffchainMessageEnvelope` is one. */
export interface ArtemisOffchainEnvelopeInput {
    readonly content: ArtemisOffchainBytes;
    readonly signatures: Readonly<Record<string, ArtemisOffchainBytes | null>>;
}
/** Kit's `OffchainMessageEnvelope`: the bytes to sign and one place per signatory, null until signed. */
export interface ArtemisOffchainEnvelope {
    readonly content: Uint8Array;
    readonly signatures: Readonly<Record<string, Uint8Array | null>>;
}
/** A key held here. `createArtemisKeyPair` returns one. */
export interface ArtemisOffchainKeyPair { readonly address: string; sign(message: Uint8Array): Uint8Array }
/** Kit's `MessagePartialSigner`, which a wallet or `createArtemisKeyPairSigner` provides. */
export interface ArtemisOffchainMessageSigner {
    readonly address: string;
    signMessages(messages: readonly ArtemisOffchainEnvelope[], config?: ArtemisOffchainSignConfig): Promise<readonly Readonly<Record<string, Uint8Array>>[]>;
}
export type ArtemisOffchainSigner = ArtemisOffchainKeyPair | ArtemisOffchainMessageSigner;
export interface ArtemisOffchainSignConfig { readonly abortSignal?: AbortSignal }

export type ArtemisOffchainErrorReason =
    | "invalid-message" | "invalid-content" | "invalid-signatories" | "invalid-signature"
    | "unsupported-version" | "too-long" | "malformed" | "signers-mismatch" | "not-signed";
export class ArtemisOffchainError extends Error {
    readonly reason: ArtemisOffchainErrorReason;
    /** Signatories without a signature or without a place in the envelope. */
    readonly missing?: readonly string[];
    /** Addresses that signed or were offered and are not signatories. */
    readonly unexpected?: readonly string[];
    readonly expected?: readonly string[];
    readonly address?: string;
    readonly maxBytes?: number;
    readonly version?: number;
}

export interface ArtemisOffchainMessageOptions {
    /** Addresses, or signers that carry one. Between 1 and 255, each named once. */
    readonly signatories: readonly (string | ArtemisOffchainSignatory)[];
    /** Makes the message version 0. Without it the message is version 1. */
    readonly applicationDomain?: string;
    readonly version?: 0 | 1;
}
/**
 * A message from its text. Version 0 takes the smallest format that holds it: restricted ASCII, then UTF-8,
 * while the whole message stays within the 1,232 bytes a hardware wallet signs, and long UTF-8 past that.
 */
export function artemisOffchainMessage(text: string, options: ArtemisOffchainMessageOptions & { readonly applicationDomain: string; readonly version?: 0 }): ArtemisOffchainMessageV0;
export function artemisOffchainMessage(text: string, options: ArtemisOffchainMessageOptions & { readonly applicationDomain?: undefined; readonly version?: 1 }): ArtemisOffchainMessageV1;
/** Whether two messages are the same bytes to sign. Version 1 signatories compare as a set. */
export function artemisOffchainMessagesEqual(a: ArtemisOffchainMessage, b: ArtemisOffchainMessage): boolean;
/** The bytes a signatory signs, equal to Kit 8.6.0's. Text is strict UTF-8 of at most 65,535 bytes. */
export function encodeArtemisOffchainMessage(message: ArtemisOffchainMessage): Uint8Array<ArrayBuffer>;
/**
 * Read message bytes whole: every field checked, text strict UTF-8, nothing left over. The text is returned as it
 * was signed, a NUL or a leading byte order mark included.
 */
export function decodeArtemisOffchainMessage(bytes: ArtemisOffchainBytes): ArtemisOffchainMessage;
/** The message bytes with an empty place for each signatory, in the order the bytes name them. */
export function compileArtemisOffchainMessage(message: ArtemisOffchainMessage): ArtemisOffchainEnvelope;
/** Signatures in the message's order, then the message. A missing signature is 64 zero bytes. */
export function encodeArtemisOffchainEnvelope(envelope: ArtemisOffchainEnvelopeInput): Uint8Array<ArrayBuffer>;
/** Read envelope bytes whole. The message inside is checked as `decodeArtemisOffchainMessage` checks it. */
export function decodeArtemisOffchainEnvelope(bytes: ArtemisOffchainBytes): ArtemisOffchainEnvelope;

export interface ArtemisOffchainVerification {
    /** Every signatory signed these bytes and nobody else is in the envelope. */
    readonly valid: boolean;
    /** The message as the signed bytes state it. */
    readonly message: ArtemisOffchainMessage;
    readonly missing: readonly string[];
    readonly invalid: readonly string[];
    readonly unexpected: readonly string[];
}
/** Check every signature without awaiting anything and without WebCrypto. Throws only when the content is not a message. */
export function verifyArtemisOffchainEnvelope(envelope: ArtemisOffchainEnvelopeInput): ArtemisOffchainVerification;
/**
 * Add signatures. A signer that is not a signatory is refused, and so is a signature a message signer returns
 * for another address or over other bytes.
 */
export function partiallySignArtemisOffchainEnvelope(signers: readonly ArtemisOffchainSigner[], envelope: ArtemisOffchainEnvelopeInput, config?: ArtemisOffchainSignConfig): Promise<ArtemisOffchainEnvelope>;
/** As above, and every signatory must have signed by the end. */
export function signArtemisOffchainEnvelope(signers: readonly ArtemisOffchainSigner[], envelope: ArtemisOffchainEnvelopeInput, config?: ArtemisOffchainSignConfig): Promise<ArtemisOffchainEnvelope>;
/** Compile a message and sign it with the signers among its signatories. */
export function signArtemisOffchainMessage(message: ArtemisOffchainMessage, config?: ArtemisOffchainSignConfig): Promise<ArtemisOffchainEnvelope>;

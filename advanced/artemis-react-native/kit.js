"use strict";

const { Buffer } = require("buffer");

function nativeBridge() {
    const bridge = require("react-native").NativeModules.ArtemisModule;
    if (!bridge || typeof bridge.signCompiledMessages !== "function") {
        throw new Error("Artemis Android compiled-message signing is unavailable");
    }
    return bridge;
}

function checkAbort(signal) {
    if (signal?.aborted) throw signal.reason ?? new Error("Signing aborted");
}

function bytesToBase64(bytes) {
    return Buffer.from(bytes).toString("base64");
}

function signatureFromBase64(value) {
    if (typeof value !== "string") throw new Error("Invalid native signature response");
    const decoded = Buffer.from(value, "base64");
    if (decoded.length !== 64 || decoded.toString("base64") !== value || !decoded.some(Boolean)) {
        throw new Error("Invalid native signature response");
    }
    return Uint8Array.from(decoded);
}

function requireSigningBridge(address, bridge) {
    if (typeof address !== "string" || !address) throw new Error("A connected wallet address is required");
    if (typeof bridge.signCompiledMessages !== "function") throw new Error("Compiled-message signing is unavailable");
}

function encodeInputs(address, transactions, requireOtherSignatures = false) {
    return transactions.map(transaction => {
        if (!transaction.messageBytes?.length) throw new Error("Empty compiled transaction message");
        if (!Object.prototype.hasOwnProperty.call(transaction.signatures, address)) {
            throw new Error("Wallet is not a required signer");
        }
        const signatures = Object.fromEntries(Object.entries(transaction.signatures).map(([key, value]) => {
            if (value === null) {
                if (requireOtherSignatures && key !== address) throw new Error("Missing cosigner signature");
                return [key, null];
            }
            if (value.length !== 64 || !value.some(Boolean)) throw new Error("Expected a nonzero 64-byte signature");
            return [key, bytesToBase64(value)];
        }));
        return { message: bytesToBase64(transaction.messageBytes), signatures };
    });
}

async function requestSignatures(address, inputs, bridge, signal) {
    checkAbort(signal);
    const response = await bridge.signCompiledMessages(address, inputs);
    checkAbort(signal);
    if (!Array.isArray(response) || response.length !== inputs.length) {
        throw new Error("Native signature count does not match transaction count");
    }
    return response.map(signatureFromBase64);
}

/** Kit TransactionPartialSigner backed by Artemis's exact native signing path. */
function createArtemisKitPartialSigner(address, bridge = nativeBridge()) {
    requireSigningBridge(address, bridge);
    return Object.freeze({
        address,
        async signTransactions(transactions, config = {}) {
            checkAbort(config.abortSignal);
            if (!transactions.length) return Object.freeze([]);
            const inputs = encodeInputs(address, transactions);
            const signatures = await requestSignatures(address, inputs, bridge, config.abortSignal);
            return Object.freeze(signatures.map(value => Object.freeze({ [address]: value })));
        },
    });
}

function encodeContextSlot(slot) {
    if (slot == null) return null;
    if (typeof slot !== "bigint" && !(typeof slot === "number" && Number.isSafeInteger(slot))) {
        throw new Error("Invalid minimum context slot");
    }
    if (slot < 0 || BigInt(slot) > BigInt("9223372036854775807")) throw new Error("Invalid minimum context slot");
    return String(slot);
}

const SUBMISSION_STATES = ["ACKNOWLEDGED", "UNCERTAIN", "NOT_ATTEMPTED"];
const SUBMISSION_ERROR_KINDS = ["RPC", "HTTP", "PROTOCOL", "TRANSPORT"];

/** Copy only the known fields of a native outcome; anything malformed is rejected. */
function readOutcome(item) {
    if (!item || !SUBMISSION_STATES.includes(item.state) || typeof item.transactionId !== "string" || !item.transactionId) {
        throw new Error("Invalid native submission outcome");
    }
    signatureFromBase64(item.signature);
    const outcome = { transactionId: item.transactionId, signature: item.signature, state: item.state };
    if (item.error != null) {
        const { kind, code, message } = item.error;
        // Only an uncertain outcome has a reason; a reason anywhere else is a bridge fault.
        if (item.state !== "UNCERTAIN" || !SUBMISSION_ERROR_KINDS.includes(kind) || typeof message !== "string" ||
            (code != null && !Number.isSafeInteger(code))) {
            throw new Error("Invalid native submission outcome");
        }
        outcome.error = Object.freeze(code == null ? { kind, message } : { kind, code, message });
    }
    return outcome;
}

/** An RPC outcome may be unknown; retain the exact signed inputs for reconciliation. */
class ArtemisKitSubmissionError extends Error {
    constructor(message, outcomes, signedInputs, cause) {
        super(message);
        this.name = "ArtemisKitSubmissionError";
        this.outcomes = Object.freeze(outcomes.map(item => Object.freeze({ ...item })));
        this.signedInputs = Object.freeze(signedInputs.map(item => Object.freeze({
            message: item.message, signatures: Object.freeze({ ...item.signatures }),
        })));
        if (cause !== undefined) this.cause = cause;
    }
}

/** Kit TransactionSendingSigner: sign-only approval, then exact native RPC submission. */
function createArtemisKitSendingSigner(address, bridge = nativeBridge()) {
    requireSigningBridge(address, bridge);
    if (typeof bridge.submitCompiledMessages !== "function") throw new Error("Compiled-message submission is unavailable");
    return Object.freeze({
        address,
        async signAndSendTransactions(transactions, config = {}) {
            checkAbort(config.abortSignal);
            if (!transactions.length) return Object.freeze([]);
            const slot = encodeContextSlot(config.minContextSlot);
            const inputs = encodeInputs(address, transactions, true);
            const signatures = await requestSignatures(address, inputs, bridge, config.abortSignal);
            const signed = inputs.map((input, index) => ({
                message: input.message,
                signatures: { ...input.signatures, [address]: bytesToBase64(signatures[index]) },
            }));
            checkAbort(config.abortSignal);
            // Once submission begins, retain its outcome even if the UI aborts.
            let outcomes;
            let returned;
            try {
                outcomes = await bridge.submitCompiledMessages(address, signed, slot);
                if (!Array.isArray(outcomes) || outcomes.length !== signed.length) throw new Error("Native submission count mismatch");
                outcomes = outcomes.map(readOutcome);
                returned = outcomes.map(item => signatureFromBase64(item.signature));
            } catch (error) {
                throw new ArtemisKitSubmissionError("Native submission outcome unavailable; reconcile signed transactions before retrying", [], signed, error);
            }
            if (outcomes.some(item => item.state !== "ACKNOWLEDGED")) {
                throw new ArtemisKitSubmissionError("Batch was not fully acknowledged; reconcile transaction IDs before retrying", outcomes, signed);
            }
            return Object.freeze(returned);
        },
    });
}

module.exports = { createArtemisKitPartialSigner, createArtemisKitSendingSigner, ArtemisKitSubmissionError };

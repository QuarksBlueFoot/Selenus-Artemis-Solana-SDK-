"use strict";

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_VALUES = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE64.length; i++) BASE64_VALUES[BASE64.charCodeAt(i)] = i;

function checkAbort(signal) {
    if (signal?.aborted) throw signal.reason ?? new Error("Signing aborted");
}

function bytesToBase64(bytes) {
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") {
        throw new Error("Expected Uint8Array");
    }
    let result = "";
    let i = 0;
    for (; i + 2 < bytes.length; i += 3) {
        const word = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
        result += BASE64[word >>> 18] + BASE64[(word >>> 12) & 63] + BASE64[(word >>> 6) & 63] + BASE64[word & 63];
    }
    if (i < bytes.length) {
        const first = bytes[i];
        if (i + 1 === bytes.length) {
            result += BASE64[first >>> 2] + BASE64[(first & 3) << 4] + "==";
        } else {
            const second = bytes[i + 1];
            result += BASE64[first >>> 2] + BASE64[((first & 3) << 4) | (second >>> 4)] + BASE64[(second & 15) << 2] + "=";
        }
    }
    return result;
}

/** Decode exactly 64 bytes of canonical padded Base64 into one owned array. */
function signatureFromBase64(value) {
    const invalid = () => new Error("Invalid native signature response");
    if (typeof value !== "string" || value.length !== 88 || value[86] !== "=" || value[87] !== "=") throw invalid();
    const digit = index => {
        const code = value.charCodeAt(index);
        const decoded = code < 128 ? BASE64_VALUES[code] : -1;
        if (decoded < 0) throw invalid();
        return decoded;
    };
    const bytes = new Uint8Array(64);
    let nonzero = 0;
    for (let i = 0, offset = 0; i < 84; i += 4, offset += 3) {
        const word = (digit(i) << 18) | (digit(i + 1) << 12) | (digit(i + 2) << 6) | digit(i + 3);
        bytes[offset] = word >>> 16;
        bytes[offset + 1] = word >>> 8;
        bytes[offset + 2] = word;
        nonzero |= word;
    }
    const last = digit(85);
    if ((last & 15) !== 0) throw invalid();
    bytes[63] = (digit(84) << 2) | (last >>> 4);
    if ((nonzero | bytes[63]) === 0) throw invalid();
    return bytes;
}

function requireSigningBridge(address, bridge) {
    if (typeof address !== "string" || !address) throw new Error("A connected wallet address is required");
    if (!bridge || typeof bridge.signCompiledMessages !== "function") throw new Error("Compiled-message signing is unavailable");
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
function createArtemisKitPartialSigner(address, bridge) {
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
function createArtemisKitSendingSigner(address, bridge) {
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

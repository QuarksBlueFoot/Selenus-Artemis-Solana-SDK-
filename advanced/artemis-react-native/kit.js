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
    if (signal?.aborted) {
        throw signal.reason ?? new Error("Signing aborted");
    }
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

/**
 * Kit TransactionPartialSigner backed by Artemis's exact native signing path.
 * Only the requested account's signature is returned; other slots stay in Kit.
 */
function createArtemisKitPartialSigner(address, bridge = nativeBridge()) {
    if (typeof address !== "string" || !address) throw new Error("A connected wallet address is required");
    if (typeof bridge.signCompiledMessages !== "function") throw new Error("Compiled-message signing is unavailable");
    return Object.freeze({
        address,
        async signTransactions(transactions, config = {}) {
            checkAbort(config.abortSignal);
            if (!transactions.length) return Object.freeze([]);
            const inputs = transactions.map(transaction => {
                if (!transaction.messageBytes?.length) throw new Error("Empty compiled transaction message");
                if (!Object.prototype.hasOwnProperty.call(transaction.signatures, address)) {
                    throw new Error("Wallet is not a required signer");
                }
                const signatures = Object.fromEntries(Object.entries(transaction.signatures).map(([key, value]) => {
                    if (value === null) return [key, null];
                    if (value.length !== 64) throw new Error("Expected a 64-byte signature");
                    return [key, bytesToBase64(value)];
                }));
                return { message: bytesToBase64(transaction.messageBytes), signatures };
            });
            checkAbort(config.abortSignal);
            const response = await bridge.signCompiledMessages(address, inputs);
            checkAbort(config.abortSignal);
            if (!Array.isArray(response) || response.length !== inputs.length) {
                throw new Error("Native signature count does not match transaction count");
            }
            return Object.freeze(response.map(value => Object.freeze({
                [address]: signatureFromBase64(value),
            })));
        },
    });
}

module.exports = { createArtemisKitPartialSigner };

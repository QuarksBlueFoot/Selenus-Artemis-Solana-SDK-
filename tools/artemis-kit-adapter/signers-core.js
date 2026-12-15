"use strict";

const { createArtemisKeyPair, generateArtemisKeyPair, grindArtemisKeyPair, grindArtemisKeyPairs, verifyArtemisSignature, encodeArtemisSignature } = require("./keys-core.js");
const { compileArtemisKitTransaction, encodeArtemisKitTransaction, decodeArtemisKitTransaction } = require("./kit-transaction-core.js");

// Kit's signer shapes, produced and consumed without Kit. A signer made here
// can be handed to Kit, and a Kit signer can be handed to the functions here.

// React Native's AbortSignal has neither `throwIfAborted` nor a reason.
function stopIfAborted(signal) {
    if (signal?.aborted) throw signal.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
}
const has = (value, method) => value !== null && typeof value === "object" && typeof value[method] === "function";
const isPartial = value => has(value, "signTransactions");
const isModifying = value => has(value, "modifyAndSignTransactions");
const isSending = value => has(value, "signAndSendTransactions");
const isSigner = value => isPartial(value) || isModifying(value) || isSending(value);

function asKeyPair(source, options) {
    if (source instanceof Uint8Array) return createArtemisKeyPair(source, options);
    if (source === null || typeof source !== "object" || typeof source.address !== "string" || typeof source.sign !== "function") {
        throw new TypeError("Expected secret key bytes or a key pair");
    }
    return source;
}
function signatureOf(keyPair, bytes) {
    const signature = keyPair.sign(bytes);
    if (!(signature instanceof Uint8Array) || signature.length !== 64) throw new Error("A key pair must return a 64-byte signature");
    return signature;
}
function requireTransaction(transaction) {
    if (transaction === null || typeof transaction !== "object" || !(transaction.messageBytes instanceof Uint8Array) ||
        transaction.signatures === null || typeof transaction.signatures !== "object") {
        throw new TypeError("Expected a compiled transaction with messageBytes and signatures");
    }
    return transaction;
}

/**
 * A signer for messages and transactions backed by a key held here. Its shape
 * is Kit's MessagePartialSigner and TransactionPartialSigner; the key pair is
 * exposed for the synchronous functions below.
 */
function createArtemisKeyPairSigner(source, options) {
    const keyPair = asKeyPair(source, options), address = keyPair.address;
    return Object.freeze({
        address,
        keyPair,
        signMessages(messages) {
            try {
                return Promise.resolve(Object.freeze(messages.map(message => Object.freeze({ [address]: signatureOf(keyPair, message.content) }))));
            } catch (error) {
                return Promise.reject(error);
            }
        },
        signTransactions(transactions) {
            try {
                return Promise.resolve(Object.freeze(transactions.map(transaction => {
                    if (requireTransaction(transaction).signatures[address] === undefined) {
                        throw new Error("Address " + address + " is not a signer of this transaction");
                    }
                    return Object.freeze({ [address]: signatureOf(keyPair, transaction.messageBytes) });
                })));
            } catch (error) {
                return Promise.reject(error);
            }
        }
    });
}
/** A signer over a freshly generated key. */
function generateArtemisKeyPairSigner(options) {
    return createArtemisKeyPairSigner(generateArtemisKeyPair(options));
}
async function grindArtemisKeyPairSigner(options) {
    return createArtemisKeyPairSigner(await grindArtemisKeyPair(options));
}

async function grindArtemisKeyPairSigners(options) {
    return (await grindArtemisKeyPairs(options)).map(pair => createArtemisKeyPairSigner(pair));
}

/** A signer that claims an address and signs nothing, for a signature added elsewhere. */
function createArtemisNoopSigner(address) {
    if (typeof address !== "string" || !address) throw new TypeError("Expected an address");
    return Object.freeze({
        address,
        signMessages: messages => Promise.resolve(Object.freeze(messages.map(() => Object.freeze({})))),
        signTransactions: transactions => Promise.resolve(Object.freeze(transactions.map(() => Object.freeze({}))))
    });
}

function missingSignatures(transaction) {
    const missing = [];
    for (const address of Object.keys(transaction.signatures)) if (!transaction.signatures[address]) missing.push(address);
    return missing;
}
/** True when every signer slot of the transaction holds a signature. */
function isArtemisKitTransactionFullySigned(transaction) {
    return missingSignatures(requireTransaction(transaction)).length === 0;
}
function requireFullySigned(transaction) {
    const missing = missingSignatures(transaction);
    if (missing.length > 0) throw new Error("Transaction is missing signatures for " + missing.join(", "));
    return transaction;
}
function sameBytes(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

/**
 * Sign a compiled transaction with each key pair, without waiting on anything.
 * A key that is not one of the transaction's signers is refused before any
 * signature is made. Returns the input when nothing changed.
 */
function partiallySignArtemisKitTransaction(keyPairs, transaction) {
    requireTransaction(transaction);
    const pairs = Array.from(keyPairs, pair => asKeyPair(pair));
    const strangers = pairs.filter(pair => transaction.signatures[pair.address] === undefined).map(pair => pair.address);
    if (strangers.length > 0) {
        throw new Error("Addresses " + strangers.join(", ") + " cannot sign this transaction; it expects " + Object.keys(transaction.signatures).join(", "));
    }
    let added = null;
    for (const pair of pairs) {
        const signature = signatureOf(pair, transaction.messageBytes), existing = transaction.signatures[pair.address];
        if (existing !== null && sameBytes(existing, signature)) continue;
        (added ??= {})[pair.address] = signature;
    }
    if (added === null) return transaction;
    return Object.freeze({ ...transaction, signatures: Object.freeze({ ...transaction.signatures, ...added }) });
}
/** As partiallySignArtemisKitTransaction, and an error when a signature is still missing. */
function signArtemisKitTransaction(keyPairs, transaction) {
    return Object.freeze(requireFullySigned(partiallySignArtemisKitTransaction(keyPairs, transaction)));
}

/** The transaction's identifier: its first signature as Base58 text. */
function getArtemisKitTransactionSignature(transaction) {
    const first = Object.values(requireTransaction(transaction).signatures)[0];
    if (!first) throw new Error("The fee payer has not signed this transaction");
    return encodeArtemisSignature(first);
}

/**
 * Check every signature against the message by the validator's rule. Signer
 * addresses are read from the message bytes, in order, never from the keys of
 * the signature map.
 */
function verifyArtemisKitTransaction(transaction) {
    requireTransaction(transaction);
    const decoded = decodeArtemisKitTransaction(encodeArtemisKitTransaction(transaction));
    const signers = Object.keys(decoded.signatures).map(address => {
        const signature = decoded.signatures[address];
        const status = !signature ? "missing" : verifyArtemisSignature(address, signature, decoded.messageBytes) ? "valid" : "invalid";
        return Object.freeze({ address, status });
    });
    return Object.freeze({ valid: signers.every(signer => signer.status === "valid"), signers: Object.freeze(signers) });
}

// ---- Signers carried by a transaction message -----------------------------

/** Kit's rule: two signer objects for one address are accepted only when they are interchangeable. */
function equivalent(a, b) {
    if (a === b) return true;
    const names = Object.getOwnPropertyNames(a);
    if (names.length !== Object.getOwnPropertyNames(b).length) return false;
    return names.every(name => {
        if (!(name in b)) return false;
        const left = a[name], right = b[name];
        return typeof left === "function" && typeof right === "function" ? left.toString() === right.toString() : left === right;
    });
}
function collectSigners(message) {
    if (message === null || typeof message !== "object" || !Array.isArray(message.instructions)) throw new TypeError("Expected a transaction message");
    const found = new Map();
    const add = signer => {
        const known = found.get(signer.address);
        if (known === undefined) found.set(signer.address, signer);
        else if (!equivalent(known, signer)) throw new Error("Address " + signer.address + " has more than one signer");
    };
    if (isSigner(message.feePayer)) add(message.feePayer);
    for (const instruction of message.instructions) {
        for (const account of instruction.accounts ?? []) if (account.signer) add(account.signer);
    }
    return [...found.values()];
}
/** Kit's precedence: a signer that can only send sends; one that can only modify modifies; the rest sign in parallel. */
function categorize(signers, withSender) {
    let sender = null;
    if (withSender) {
        const sending = signers.filter(isSending);
        sender = sending.find(signer => !isModifying(signer) && !isPartial(signer)) ?? sending[0] ?? null;
    }
    const others = signers.filter(signer => signer !== sender && (isModifying(signer) || isPartial(signer)));
    const candidates = others.filter(isModifying), exclusive = candidates.filter(signer => !isPartial(signer));
    const modifying = candidates.length === 0 ? [] : exclusive.length > 0 ? exclusive : [candidates[0]];
    const partial = others.filter(isPartial).filter(signer => !modifying.includes(signer));
    return { sender, modifying, partial };
}
async function applySigners(transaction, modifying, partial, config) {
    const signal = config?.abortSignal;
    for (const signer of modifying) {
        stopIfAborted(signal);
        const [modified] = await signer.modifyAndSignTransactions([transaction], config);
        transaction = Object.freeze(modified);
    }
    stopIfAborted(signal);
    const maps = await Promise.all(partial.map(async signer => (await signer.signTransactions([transaction], config))[0]));
    return Object.freeze({ ...transaction, signatures: Object.freeze(Object.assign({}, transaction.signatures, ...maps)) });
}

/**
 * Compile a transaction message and sign it with the signers it carries: its
 * fee payer when that is a signer, and the `signer` of each account. Slots
 * with no signer in the message stay empty.
 */
async function partiallySignArtemisKitTransactionMessage(message, config) {
    const { modifying, partial } = categorize(collectSigners(message).filter(signer => isModifying(signer) || isPartial(signer)), false);
    return applySigners(compileArtemisKitTransaction(message), modifying, partial, config);
}
/** As partiallySignArtemisKitTransactionMessage, and an error when a signature is still missing. */
async function signArtemisKitTransactionMessage(message, config) {
    return requireFullySigned(await partiallySignArtemisKitTransactionMessage(message, config));
}
/**
 * Sign with every other signer the message carries, then hand the transaction
 * to its one sending signer. Resolves to the signature that signer reports.
 */
async function signAndSendArtemisKitTransactionMessage(message, config) {
    const signers = collectSigners(message), sending = signers.filter(isSending);
    if (sending.length === 0) throw new Error("The transaction message has no sending signer");
    if (sending.filter(signer => !isPartial(signer) && !isModifying(signer)).length > 1) {
        throw new Error("The transaction message has more than one sending signer");
    }
    const signal = config?.abortSignal;
    const { sender, modifying, partial } = categorize(signers, true);
    const transaction = await applySigners(compileArtemisKitTransaction(message), modifying, partial, config);
    stopIfAborted(signal);
    const [signature] = await sender.signAndSendTransactions([transaction], config);
    stopIfAborted(signal);
    return signature;
}

module.exports = { createArtemisKeyPairSigner, generateArtemisKeyPairSigner, grindArtemisKeyPairSigner, grindArtemisKeyPairSigners, createArtemisNoopSigner, partiallySignArtemisKitTransaction, signArtemisKitTransaction, isArtemisKitTransactionFullySigned, getArtemisKitTransactionSignature, verifyArtemisKitTransaction, partiallySignArtemisKitTransactionMessage, signArtemisKitTransactionMessage, signAndSendArtemisKitTransactionMessage };

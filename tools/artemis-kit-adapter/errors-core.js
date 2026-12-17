"use strict";

const { createArtemisTextCodec } = require("./text-core.js");

// Errors that carry a number saying what went wrong, with the numbers Kit
// uses, so code written against Kit reads them: Kit's isSolanaError(error,
// code) answers true for an error made here, and isArtemisSolanaError answers
// true for one Kit made. An error is recognized by its shape, a name of
// "SolanaError" and a context holding __code, and never by its class.
//
// There is no table of messages. A message is made from the code's name and
// the context, so it reads the same in a production build as in development,
// where Kit keeps its wording in one build and prints a number and a command
// to run in the other.

// Each row is a run of consecutive codes: the first number, what every name
// in the run starts with, and the names. The numbers and names are Kit
// 8.6.0's, since a code is only of use where both sides agree on it. A node
// reports a failed transaction by the same names in Pascal case, so
// INSUFFICIENT_FUNDS_FOR_RENT is also how "InsufficientFundsForRent" is read
// and no second list is kept.
const TABLE = [
    [-32700, "JSON_RPC__", "PARSE_ERROR"],
    [-32603, "JSON_RPC__", "INTERNAL_ERROR INVALID_PARAMS METHOD_NOT_FOUND INVALID_REQUEST"],
    [-32021, "JSON_RPC__",
        "SERVER_ERROR_NO_SLOT_HISTORY SERVER_ERROR_FILTER_TRANSACTION_NOT_FOUND SERVER_ERROR_LONG_TERM_STORAGE_UNREACHABLE " +
        "SERVER_ERROR_SLOT_NOT_EPOCH_BOUNDARY SERVER_ERROR_EPOCH_REWARDS_PERIOD_ACTIVE " +
        "SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED SERVER_ERROR_UNSUPPORTED_TRANSACTION_VERSION " +
        "SERVER_ERROR_BLOCK_STATUS_NOT_AVAILABLE_YET SERVER_ERROR_TRANSACTION_SIGNATURE_LEN_MISMATCH SCAN_ERROR " +
        "SERVER_ERROR_TRANSACTION_HISTORY_NOT_AVAILABLE SERVER_ERROR_KEY_EXCLUDED_FROM_SECONDARY_INDEX " +
        "SERVER_ERROR_LONG_TERM_STORAGE_SLOT_SKIPPED SERVER_ERROR_NO_SNAPSHOT SERVER_ERROR_SLOT_SKIPPED " +
        "SERVER_ERROR_TRANSACTION_PRECOMPILE_VERIFICATION_FAILURE SERVER_ERROR_NODE_UNHEALTHY SERVER_ERROR_BLOCK_NOT_AVAILABLE " +
        "SERVER_ERROR_TRANSACTION_SIGNATURE_VERIFICATION_FAILURE SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE " +
        "SERVER_ERROR_BLOCK_CLEANED_UP"],
    [1, "",
        "BLOCK_HEIGHT_EXCEEDED INVALID_NONCE NONCE_ACCOUNT_NOT_FOUND BLOCKHASH_STRING_LENGTH_OUT_OF_RANGE " +
        "INVALID_BLOCKHASH_BYTE_LENGTH LAMPORTS_OUT_OF_RANGE MALFORMED_BIGINT_STRING MALFORMED_NUMBER_STRING " +
        "TIMESTAMP_OUT_OF_RANGE MALFORMED_JSON_RPC_ERROR FAILED_TO_SEND_TRANSACTION FAILED_TO_SEND_TRANSACTIONS " +
        "FAILED_TO_SIGN_TRANSACTION FAILED_TO_SIGN_TRANSACTIONS"],
    [2800000, "ADDRESSES__",
        "INVALID_BYTE_LENGTH STRING_LENGTH_OUT_OF_RANGE INVALID_BASE58_ENCODED_ADDRESS INVALID_ED25519_PUBLIC_KEY MALFORMED_PDA " +
        "PDA_BUMP_SEED_OUT_OF_RANGE MAX_NUMBER_OF_PDA_SEEDS_EXCEEDED MAX_PDA_SEED_LENGTH_EXCEEDED INVALID_SEEDS_POINT_ON_CURVE " +
        "FAILED_TO_FIND_VIABLE_PDA_BUMP_SEED PDA_ENDS_WITH_PDA_MARKER INVALID_OFF_CURVE_ADDRESS"],
    [3230000, "ACCOUNTS__", "ACCOUNT_NOT_FOUND"],
    [3230002, "ACCOUNTS__", "FAILED_TO_DECODE_ACCOUNT EXPECTED_DECODED_ACCOUNT EXPECTED_ALL_ACCOUNTS_TO_BE_DECODED"],
    [3610000, "SUBTLE_CRYPTO__",
        "DISALLOWED_IN_INSECURE_CONTEXT DIGEST_UNIMPLEMENTED ED25519_ALGORITHM_UNIMPLEMENTED EXPORT_FUNCTION_UNIMPLEMENTED " +
        "GENERATE_FUNCTION_UNIMPLEMENTED SIGN_FUNCTION_UNIMPLEMENTED VERIFY_FUNCTION_UNIMPLEMENTED " +
        "CANNOT_EXPORT_NON_EXTRACTABLE_KEY"],
    [3611000, "CRYPTO__", "RANDOM_VALUES_FUNCTION_UNIMPLEMENTED"],
    [3704000, "KEYS__",
        "INVALID_KEY_PAIR_BYTE_LENGTH INVALID_PRIVATE_KEY_BYTE_LENGTH INVALID_SIGNATURE_BYTE_LENGTH " +
        "SIGNATURE_STRING_LENGTH_OUT_OF_RANGE PUBLIC_KEY_MUST_MATCH_PRIVATE_KEY INVALID_BASE58_IN_GRIND_REGEX " +
        "WRITE_KEY_PAIR_UNSUPPORTED_ENVIRONMENT VERIFICATION_REQUIRES_EXTRACTABLE_PUBLIC_KEY"],
    [3712000, "FS__", "UNSUPPORTED_ENVIRONMENT"],
    [4128000, "INSTRUCTION__", "EXPECTED_TO_HAVE_ACCOUNTS EXPECTED_TO_HAVE_DATA PROGRAM_ID_MISMATCH"],
    [4615000, "INSTRUCTION_ERROR__",
        "UNKNOWN GENERIC_ERROR INVALID_ARGUMENT INVALID_INSTRUCTION_DATA INVALID_ACCOUNT_DATA ACCOUNT_DATA_TOO_SMALL " +
        "INSUFFICIENT_FUNDS INCORRECT_PROGRAM_ID MISSING_REQUIRED_SIGNATURE ACCOUNT_ALREADY_INITIALIZED UNINITIALIZED_ACCOUNT " +
        "UNBALANCED_INSTRUCTION MODIFIED_PROGRAM_ID EXTERNAL_ACCOUNT_LAMPORT_SPEND EXTERNAL_ACCOUNT_DATA_MODIFIED " +
        "READONLY_LAMPORT_CHANGE READONLY_DATA_MODIFIED DUPLICATE_ACCOUNT_INDEX EXECUTABLE_MODIFIED RENT_EPOCH_MODIFIED " +
        "NOT_ENOUGH_ACCOUNT_KEYS ACCOUNT_DATA_SIZE_CHANGED ACCOUNT_NOT_EXECUTABLE ACCOUNT_BORROW_FAILED " +
        "ACCOUNT_BORROW_OUTSTANDING DUPLICATE_ACCOUNT_OUT_OF_SYNC CUSTOM INVALID_ERROR EXECUTABLE_DATA_MODIFIED " +
        "EXECUTABLE_LAMPORT_CHANGE EXECUTABLE_ACCOUNT_NOT_RENT_EXEMPT UNSUPPORTED_PROGRAM_ID CALL_DEPTH MISSING_ACCOUNT " +
        "REENTRANCY_NOT_ALLOWED MAX_SEED_LENGTH_EXCEEDED INVALID_SEEDS INVALID_REALLOC COMPUTATIONAL_BUDGET_EXCEEDED " +
        "PRIVILEGE_ESCALATION PROGRAM_ENVIRONMENT_SETUP_FAILURE PROGRAM_FAILED_TO_COMPLETE PROGRAM_FAILED_TO_COMPILE IMMUTABLE " +
        "INCORRECT_AUTHORITY BORSH_IO_ERROR ACCOUNT_NOT_RENT_EXEMPT INVALID_ACCOUNT_OWNER ARITHMETIC_OVERFLOW " +
        "UNSUPPORTED_SYSVAR ILLEGAL_OWNER MAX_ACCOUNTS_DATA_ALLOCATIONS_EXCEEDED MAX_ACCOUNTS_EXCEEDED " +
        "MAX_INSTRUCTION_TRACE_LENGTH_EXCEEDED BUILTIN_PROGRAMS_MUST_CONSUME_COMPUTE_UNITS"],
    [5508000, "SIGNER__",
        "ADDRESS_CANNOT_HAVE_MULTIPLE_SIGNERS EXPECTED_KEY_PAIR_SIGNER EXPECTED_MESSAGE_SIGNER " +
        "EXPECTED_MESSAGE_MODIFYING_SIGNER EXPECTED_MESSAGE_PARTIAL_SIGNER EXPECTED_TRANSACTION_SIGNER " +
        "EXPECTED_TRANSACTION_MODIFYING_SIGNER EXPECTED_TRANSACTION_PARTIAL_SIGNER EXPECTED_TRANSACTION_SENDING_SIGNER " +
        "TRANSACTION_CANNOT_HAVE_MULTIPLE_SENDING_SIGNERS TRANSACTION_SENDING_SIGNER_MISSING WALLET_MULTISIGN_UNIMPLEMENTED " +
        "WALLET_ACCOUNT_CANNOT_SIGN_TRANSACTION"],
    [5607000, "OFFCHAIN_MESSAGE__",
        "MAXIMUM_LENGTH_EXCEEDED RESTRICTED_ASCII_BODY_CHARACTER_OUT_OF_RANGE APPLICATION_DOMAIN_STRING_LENGTH_OUT_OF_RANGE " +
        "INVALID_APPLICATION_DOMAIN_BYTE_LENGTH NUM_SIGNATURES_MISMATCH NUM_REQUIRED_SIGNERS_CANNOT_BE_ZERO " +
        "VERSION_NUMBER_NOT_SUPPORTED MESSAGE_FORMAT_MISMATCH MESSAGE_LENGTH_MISMATCH MESSAGE_MUST_BE_NON_EMPTY " +
        "NUM_ENVELOPE_SIGNATURES_CANNOT_BE_ZERO SIGNATURES_MISSING ENVELOPE_SIGNERS_MISMATCH " +
        "ADDRESSES_CANNOT_SIGN_OFFCHAIN_MESSAGE UNEXPECTED_VERSION SIGNATORIES_MUST_BE_SORTED SIGNATORIES_MUST_BE_UNIQUE " +
        "SIGNATURE_VERIFICATION_FAILURE CONTENT_DOES_NOT_MATCH_EXPECTED REQUIRED_SIGNATORIES_DO_NOT_MATCH_EXPECTED"],
    [5663000, "TRANSACTION__",
        "INVOKED_PROGRAMS_CANNOT_PAY_FEES INVOKED_PROGRAMS_MUST_NOT_BE_WRITABLE EXPECTED_BLOCKHASH_LIFETIME " +
        "EXPECTED_NONCE_LIFETIME VERSION_NUMBER_OUT_OF_RANGE FAILED_TO_DECOMPILE_ADDRESS_LOOKUP_TABLE_CONTENTS_MISSING " +
        "FAILED_TO_DECOMPILE_ADDRESS_LOOKUP_TABLE_INDEX_OUT_OF_RANGE FAILED_TO_DECOMPILE_INSTRUCTION_PROGRAM_ADDRESS_NOT_FOUND " +
        "FAILED_TO_DECOMPILE_FEE_PAYER_MISSING SIGNATURES_MISSING ADDRESS_MISSING FEE_PAYER_MISSING FEE_PAYER_SIGNATURE_MISSING " +
        "INVALID_NONCE_TRANSACTION_INSTRUCTIONS_MISSING INVALID_NONCE_TRANSACTION_FIRST_INSTRUCTION_MUST_BE_ADVANCE_NONCE " +
        "ADDRESSES_CANNOT_SIGN_TRANSACTION CANNOT_ENCODE_WITH_EMPTY_SIGNATURES MESSAGE_SIGNATURES_MISMATCH " +
        "FAILED_TO_ESTIMATE_COMPUTE_LIMIT FAILED_WHEN_SIMULATING_TO_ESTIMATE_COMPUTE_LIMIT EXCEEDS_SIZE_LIMIT " +
        "VERSION_NUMBER_NOT_SUPPORTED NONCE_ACCOUNT_CANNOT_BE_IN_LOOKUP_TABLE MALFORMED_MESSAGE_BYTES " +
        "CANNOT_ENCODE_WITH_EMPTY_MESSAGE_BYTES CANNOT_DECODE_EMPTY_TRANSACTION_BYTES " +
        "VERSION_ZERO_MUST_BE_ENCODED_WITH_SIGNATURES_FIRST SIGNATURE_COUNT_TOO_HIGH_FOR_TRANSACTION_BYTES " +
        "INVALID_CONFIG_MASK_PRIORITY_FEE_BITS INVALID_NONCE_ACCOUNT_INDEX INVALID_CONFIG_VALUE_KIND " +
        "INSTRUCTION_HEADERS_PAYLOADS_MISMATCH TOO_MANY_SIGNER_ADDRESSES TOO_MANY_ACCOUNT_ADDRESSES TOO_MANY_INSTRUCTIONS " +
        "TOO_MANY_ACCOUNTS_IN_INSTRUCTION FAILED_TO_ESTIMATE_LOADED_ACCOUNTS_DATA_SIZE_LIMIT " +
        "FAILED_WHEN_SIMULATING_TO_ESTIMATE_RESOURCE_LIMITS FAILED_TO_DECOMPILE_INSTRUCTION_ACCOUNT_INDEX_OUT_OF_RANGE " +
        "COMPUTE_UNIT_LIMIT_OUT_OF_RANGE INVALID_HEAP_SIZE"],
    [5664000, "TRANSACTION_INTROSPECTION__", "CANNOT_DECODE_JSON_PARSED_TRANSACTION UNRECOGNIZED_GET_TRANSACTION_RESPONSE"],
    [7050000, "TRANSACTION_ERROR__",
        "UNKNOWN ACCOUNT_IN_USE ACCOUNT_LOADED_TWICE ACCOUNT_NOT_FOUND PROGRAM_ACCOUNT_NOT_FOUND INSUFFICIENT_FUNDS_FOR_FEE " +
        "INVALID_ACCOUNT_FOR_FEE ALREADY_PROCESSED BLOCKHASH_NOT_FOUND CALL_CHAIN_TOO_DEEP MISSING_SIGNATURE_FOR_FEE " +
        "INVALID_ACCOUNT_INDEX SIGNATURE_FAILURE INVALID_PROGRAM_FOR_EXECUTION SANITIZE_FAILURE CLUSTER_MAINTENANCE " +
        "ACCOUNT_BORROW_OUTSTANDING WOULD_EXCEED_MAX_BLOCK_COST_LIMIT UNSUPPORTED_VERSION INVALID_WRITABLE_ACCOUNT " +
        "WOULD_EXCEED_MAX_ACCOUNT_COST_LIMIT WOULD_EXCEED_ACCOUNT_DATA_BLOCK_LIMIT TOO_MANY_ACCOUNT_LOCKS " +
        "ADDRESS_LOOKUP_TABLE_NOT_FOUND INVALID_ADDRESS_LOOKUP_TABLE_OWNER INVALID_ADDRESS_LOOKUP_TABLE_DATA " +
        "INVALID_ADDRESS_LOOKUP_TABLE_INDEX INVALID_RENT_PAYING_ACCOUNT WOULD_EXCEED_MAX_VOTE_COST_LIMIT " +
        "WOULD_EXCEED_ACCOUNT_DATA_TOTAL_LIMIT DUPLICATE_INSTRUCTION INSUFFICIENT_FUNDS_FOR_RENT " +
        "MAX_LOADED_ACCOUNTS_DATA_SIZE_EXCEEDED INVALID_LOADED_ACCOUNTS_DATA_SIZE_LIMIT RESANITIZATION_NEEDED " +
        "PROGRAM_EXECUTION_TEMPORARILY_RESTRICTED UNBALANCED_TRANSACTION"],
    [7618000, "INSTRUCTION_PLANS__",
        "MESSAGE_CANNOT_ACCOMMODATE_PLAN MESSAGE_PACKER_ALREADY_COMPLETE EMPTY_INSTRUCTION_PLAN " +
        "FAILED_TO_EXECUTE_TRANSACTION_PLAN NON_DIVISIBLE_TRANSACTION_PLANS_NOT_SUPPORTED " +
        "FAILED_SINGLE_TRANSACTION_PLAN_RESULT_NOT_FOUND UNEXPECTED_INSTRUCTION_PLAN UNEXPECTED_TRANSACTION_PLAN " +
        "UNEXPECTED_TRANSACTION_PLAN_RESULT EXPECTED_SUCCESSFUL_TRANSACTION_PLAN_RESULT " +
        "MAX_INSTRUCTIONS_PER_TRANSACTION_EXCEEDED INVALID_MAX_INSTRUCTIONS_PER_TRANSACTION MESSAGE_REJECTED_BY_PACKER"],
    [8078000, "CODECS__",
        "CANNOT_DECODE_EMPTY_BYTE_ARRAY INVALID_BYTE_LENGTH EXPECTED_FIXED_LENGTH EXPECTED_VARIABLE_LENGTH " +
        "ENCODER_DECODER_SIZE_COMPATIBILITY_MISMATCH ENCODER_DECODER_FIXED_SIZE_MISMATCH ENCODER_DECODER_MAX_SIZE_MISMATCH " +
        "INVALID_NUMBER_OF_ITEMS ENUM_DISCRIMINATOR_OUT_OF_RANGE INVALID_DISCRIMINATED_UNION_VARIANT INVALID_ENUM_VARIANT " +
        "NUMBER_OUT_OF_RANGE INVALID_STRING_FOR_BASE EXPECTED_POSITIVE_BYTE_LENGTH OFFSET_OUT_OF_RANGE " +
        "INVALID_LITERAL_UNION_VARIANT LITERAL_UNION_DISCRIMINATOR_OUT_OF_RANGE UNION_VARIANT_OUT_OF_RANGE INVALID_CONSTANT " +
        "EXPECTED_ZERO_VALUE_TO_MATCH_ITEM_FIXED_SIZE ENCODED_BYTES_MUST_NOT_INCLUDE_SENTINEL SENTINEL_MISSING_IN_DECODED_BYTES " +
        "CANNOT_USE_LEXICAL_VALUES_AS_ENUM_DISCRIMINATORS EXPECTED_DECODER_TO_CONSUME_ENTIRE_BYTE_ARRAY " +
        "INVALID_PATTERN_MATCH_VALUE INVALID_PATTERN_MATCH_BYTES INVALID_UTF8_BYTES INVALID_UTF8_STRING " +
        "SENTINEL_MISSING_AT_END_OF_BYTES SENTINEL_MUST_NOT_BE_EMPTY " +
        "UNEXPECTED_ZERO_FIXED_SIZE_ITEM_FOR_ARRAY_LIKE_SIZE_STRATEGY"],
    [8090000, "FIXED_POINTS__",
        "INVALID_TOTAL_BITS INVALID_FRACTIONAL_BITS INVALID_DECIMALS FRACTIONAL_BITS_EXCEED_TOTAL_BITS VALUE_OUT_OF_RANGE " +
        "INVALID_STRING INVALID_ZERO_DENOMINATOR_RATIO ARITHMETIC_OVERFLOW SHAPE_MISMATCH DIVISION_BY_ZERO " +
        "STRICT_MODE_PRECISION_LOSS MALFORMED_RAW_VALUE TOTAL_BITS_NOT_BYTE_ALIGNED"],
    [8100000, "RPC__", "INTEGER_OVERFLOW TRANSPORT_HTTP_HEADER_FORBIDDEN TRANSPORT_HTTP_ERROR API_PLAN_MISSING_FOR_RPC_METHOD"],
    [8190000, "RPC_SUBSCRIPTIONS__",
        "CANNOT_CREATE_SUBSCRIPTION_PLAN EXPECTED_SERVER_SUBSCRIPTION_ID CHANNEL_CLOSED_BEFORE_MESSAGE_BUFFERED " +
        "CHANNEL_CONNECTION_CLOSED CHANNEL_FAILED_TO_CONNECT"],
    [8195000, "SUBSCRIBABLE__", "RETRY_NOT_SUPPORTED STREAM_CLOSED_WITHOUT_ERROR"],
    [8500000, "PROGRAM_CLIENTS__",
        "INSUFFICIENT_ACCOUNT_METAS UNRECOGNIZED_INSTRUCTION_TYPE FAILED_TO_IDENTIFY_INSTRUCTION " +
        "UNEXPECTED_RESOLVED_INSTRUCTION_INPUT_TYPE RESOLVED_INSTRUCTION_INPUT_MUST_BE_NON_NULL UNRECOGNIZED_ACCOUNT_TYPE " +
        "FAILED_TO_IDENTIFY_ACCOUNT RESOLVED_INSTRUCTION_INPUT_MUST_BE_SIGNER"],
    [8900000, "WALLET__",
        "NOT_CONNECTED NO_SIGNER_CONNECTED SIGNER_NOT_AVAILABLE ACCOUNT_NOT_AVAILABLE INVALID_MESSAGE_SIGNATURE " +
        "INVALID_SIGN_IN_OUTPUT INVALID_NUMBER_OF_OUTPUTS FEATURE_VERSION_UNSUPPORTED"],
    [9000000, "REACT__", "MISSING_PROVIDER MISSING_CAPABILITY SUBSCRIPTION_CLOSED_WITHOUT_ERROR"],
    [9900000, "INVARIANT_VIOLATION__",
        "SUBSCRIPTION_ITERATOR_STATE_MISSING SUBSCRIPTION_ITERATOR_MUST_NOT_POLL_BEFORE_RESOLVING_EXISTING_MESSAGE_PROMISE " +
        "CACHED_ABORTABLE_ITERABLE_CACHE_ENTRY_MISSING SWITCH_MUST_BE_EXHAUSTIVE DATA_PUBLISHER_CHANNEL_UNIMPLEMENTED " +
        "INVALID_INSTRUCTION_PLAN_KIND INVALID_TRANSACTION_PLAN_KIND"],
    [32300001, "ACCOUNTS__", "ONE_OR_MORE_ACCOUNTS_NOT_FOUND"]
];
const INSTRUCTION_ERRORS = 4615000, TRANSACTION_ERRORS = 7050000;
const CODES = { __proto__: null }, NAMES = new Map();
for (const [start, prefix, names] of TABLE) {
    names.split(" ").forEach((name, index) => { CODES[prefix + name] = start + index; NAMES.set(start + index, prefix + name); });
}
const ARTEMIS_SOLANA_ERROR_CODES = Object.freeze(CODES);
const {
    MALFORMED_JSON_RPC_ERROR, BLOCK_HEIGHT_EXCEEDED, INVALID_NONCE,
    JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE: PREFLIGHT_FAILURE,
    INSTRUCTION_ERROR__CUSTOM: CUSTOM, TRANSACTION_ERROR__DUPLICATE_INSTRUCTION: DUPLICATE_INSTRUCTION,
    TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT: INSUFFICIENT_FUNDS_FOR_RENT,
    TRANSACTION_ERROR__PROGRAM_EXECUTION_TEMPORARILY_RESTRICTED: TEMPORARILY_RESTRICTED
} = CODES;
// The answers a node gives in words of its own, which are kept as it gave them.
const SERVER_WORDED = new Set(["INTERNAL_ERROR", "INVALID_PARAMS", "INVALID_REQUEST", "METHOD_NOT_FOUND", "PARSE_ERROR", "SCAN_ERROR",
    "SERVER_ERROR_BLOCK_CLEANED_UP", "SERVER_ERROR_BLOCK_NOT_AVAILABLE", "SERVER_ERROR_BLOCK_STATUS_NOT_AVAILABLE_YET",
    "SERVER_ERROR_FILTER_TRANSACTION_NOT_FOUND", "SERVER_ERROR_KEY_EXCLUDED_FROM_SECONDARY_INDEX",
    "SERVER_ERROR_LONG_TERM_STORAGE_SLOT_SKIPPED", "SERVER_ERROR_SLOT_SKIPPED",
    "SERVER_ERROR_TRANSACTION_PRECOMPILE_VERIFICATION_FAILURE", "SERVER_ERROR_UNSUPPORTED_TRANSACTION_VERSION"
].map(name => CODES["JSON_RPC__" + name]));
// A simulation that failed is reported inside one of these; the failure itself is the cause.
const SIMULATIONS = new Set([PREFLIGHT_FAILURE, CODES.TRANSACTION__FAILED_WHEN_SIMULATING_TO_ESTIMATE_COMPUTE_LIMIT,
    CODES.TRANSACTION__FAILED_WHEN_SIMULATING_TO_ESTIMATE_RESOURCE_LIMITS]);

/** The name of a code, as `TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND`, or undefined for a number that is not listed. */
function artemisSolanaErrorName(code) {
    return NAMES.get(code);
}

// ---- Messages --------------------------------------------------------------

// The loops below count by index and nothing is taken apart into variables: on
// Hermes a for-of loop and a destructured array each run an iterator, and
// reading a property's descriptor costs several plain reads.
const UPPER = new Set(["RPC", "JSON", "PDA", "HTTP", "UTF8", "ASCII", "ED25519", "BASE58", "API", "ID", "FS"]);
const MOST_TEXT = 96, MOST_ITEMS = 8, MOST_DETAIL = 480;
const words = text => text.split("_").map(word => UPPER.has(word) ? word : word.toLowerCase()).join(" ");
function sentenceOf(name) {
    const cut = name.indexOf("__");
    const text = cut < 0 ? words(name) : words(name.slice(0, cut)) + ": " + words(name.slice(cut + 2));
    return text[0].toUpperCase() + text.slice(1);
}
// A code's sentence is worked out the first time an error with that code is made.
const SENTENCES = new Map();
function sentenceFor(code) {
    let text = SENTENCES.get(code);
    if (text !== undefined) return text;
    const name = NAMES.get(code);
    if (name === undefined) return "Solana error";
    SENTENCES.set(code, text = sentenceOf(name));
    return text;
}
const clip = text => text.length > MOST_TEXT ? text.slice(0, MOST_TEXT) + "..." : text;
/** A value as a few words. Nothing is called on it but what reads its own data, so a value that would throw cannot. */
function show(value, nested) {
    switch (typeof value) {
        case "string": return clip(value);
        case "bigint": case "number": case "boolean": case "undefined": return String(value);
        case "symbol": return "symbol";
        case "function": return "function";
    }
    if (value === null) return "null";
    if (Array.isArray(value)) {
        if (nested) return "[" + value.length + " items]";
        const most = value.length < MOST_ITEMS ? value.length : MOST_ITEMS;
        let text = "[";
        for (let i = 0; i < most; i++) text += (i === 0 ? "" : ", ") + show(value[i], true);
        return text + (value.length > MOST_ITEMS ? ", and " + (value.length - MOST_ITEMS) + " more]" : "]");
    }
    const tag = Object.prototype.toString.call(value).slice(8, -1);
    if (ArrayBuffer.isView(value)) return tag + "(" + (value.length ?? value.byteLength) + ")";
    if (tag === "Error") return clip(String(value.name) + ": " + String(value.message));
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) return tag;
    if (nested) return "{...}";
    // The enumerable values the object holds itself. What a getter would compute is left alone.
    const keys = Object.keys(value);
    let text = "{", shown = 0, more = 0;
    for (let i = 0; i < keys.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, keys[i]);
        if (descriptor === undefined || !("value" in descriptor)) continue;
        if (shown === MOST_ITEMS) { more++; continue; }
        text += (shown === 0 ? "" : ", ") + keys[i] + ": " + show(descriptor.value, true);
        shown++;
    }
    return text + (more !== 0 ? ", and " + more + " more}" : "}");
}
/** The message for a code and its context. `plain` says the context holds values only, so each can be read as it is. */
function describe(code, context, plain) {
    let text = sentenceFor(code), detail = "";
    const keys = Object.keys(context);
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (key === "__code") continue;
        let value;
        if (plain) value = context[key];
        else {
            const descriptor = Object.getOwnPropertyDescriptor(context, key);
            if (descriptor === undefined || !("value" in descriptor)) continue;
            value = descriptor.value;
        }
        if (key === "__serverMessage") { if (typeof value === "string" && value.length !== 0) text += ": " + value; continue; }
        if (detail.length !== 0) detail += ", ";
        detail += key + ": " + show(value, false);
        // A program's own error number is written in hexadecimal in its source and in the node's logs.
        if (code === CUSTOM && key === "code" && typeof value === "number" && value >= 0) detail += " (0x" + value.toString(16) + ")";
    }
    if (detail.length > MOST_DETAIL) detail = detail.slice(0, MOST_DETAIL) + "...";
    return text + (detail.length !== 0 ? " (" + detail + ")" : "") + " [#" + code + "]";
}

// ---- The error -------------------------------------------------------------

function trim(error, from) {
    if (typeof Error.captureStackTrace === "function") Error.captureStackTrace(error, from);
    return error;
}
// A context this module built itself is handed to the constructor as it is, in place of being read property by
// property and built again. READY in the context's place says one is waiting; nothing outside this file has it.
const READY = {};
let readyContext = null, readyCause;
/**
 * An error with a code. Whatever is given beside the code becomes the
 * context, a frozen object that also holds the code as __code; a `cause`
 * among it becomes the error's cause and stays out of the context.
 */
class ArtemisSolanaError extends Error {
    constructor(code, contextAndCause) {
        if (typeof code !== "number" || !Number.isSafeInteger(code)) throw new TypeError("Expected an error code as a whole number");
        let context, cause, plain = true;
        if (contextAndCause === READY) {
            context = readyContext; cause = readyCause;
            readyContext = null; readyCause = undefined;
        } else {
            context = { __code: code };
            if (contextAndCause !== undefined && contextAndCause !== null) {
                if (typeof contextAndCause !== "object") throw new TypeError("Expected the context as an object");
                const names = Object.getOwnPropertyNames(contextAndCause);
                for (let i = 0; i < names.length; i++) {
                    const key = names[i], descriptor = Object.getOwnPropertyDescriptor(contextAndCause, key);
                    if (key === "cause") cause = descriptor.value;
                    else if (key === "__code") continue;
                    // An ordinary value is assigned, which makes the same property in a fraction of the time.
                    else if (descriptor.enumerable === true && descriptor.writable === true && descriptor.configurable === true && key !== "__proto__") context[key] = descriptor.value;
                    else {
                        Object.defineProperty(context, key, descriptor);
                        if (!("value" in descriptor)) plain = false;
                    }
                }
            }
        }
        super(describe(code, context, plain));
        this.cause = cause;
        this.context = Object.freeze(context);
        this.name = "SolanaError";
    }
}
/** The error for a context made here: an object whose first key is __code and whose others were assigned. */
function coded(code, context, cause, from) {
    readyContext = context; readyCause = cause;
    return trim(new ArtemisSolanaError(code, READY), from);
}

/**
 * Whether a value is a coded error, made here or by Kit, and with `code`
 * given, whether it is that one. Nothing is thrown for a value that is not.
 */
function isArtemisSolanaError(value, code) {
    if (value === null || typeof value !== "object" || value.name !== "SolanaError") return false;
    const context = value.context;
    if (context === null || typeof context !== "object" || typeof context.__code !== "number") return false;
    return code === undefined || context.__code === code;
}

// ---- What a node reports ---------------------------------------------------

let instructionCodes = null, transactionCodes = null;
/** The node's names for the two kinds of failure, each with its code. */
function wireNames() {
    instructionCodes = new Map(); transactionCodes = new Map();
    for (const [code, name] of NAMES) {
        const codes = code > INSTRUCTION_ERRORS && code < INSTRUCTION_ERRORS + 1000 ? instructionCodes : code > TRANSACTION_ERRORS && code < TRANSACTION_ERRORS + 1000 ? transactionCodes : null;
        if (codes === null) continue;
        codes.set(name.slice(name.indexOf("__") + 2).split("_").map(word => word[0] + word.slice(1).toLowerCase()).join(""), code);
    }
}
/** The name in a failure as the node writes it: the name itself, or the one key of an object whose value is what goes with it. */
function variantName(value, what) {
    if (typeof value === "string") return value;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        const keys = Object.keys(value);
        if (keys.length !== 0) return keys[0];
    }
    throw new TypeError("Expected " + what + " as a name or an object with one key");
}
const withDetail = (context, key, detail) => { if (detail !== undefined) context[key] = detail; return context; };

function instructionError(index, error, from) {
    const name = variantName(error, "an instruction error"), detail = typeof error === "string" ? undefined : error[name];
    const position = Number(index);
    if (instructionCodes === null) wireNames();
    const code = instructionCodes.get(name) ?? INSTRUCTION_ERRORS;
    const context = code === INSTRUCTION_ERRORS ? withDetail({ __code: code, errorName: name, index: position }, "instructionErrorContext", detail)
        : code === CUSTOM ? { __code: code, code: Number(detail), index: position }
            : { __code: code, index: position };
    return coded(code, context, undefined, from);
}
/**
 * The error for an instruction that failed, from its position in the
 * transaction and what the node reported for it, as "InvalidAccountData" or
 * { Custom: 6001 }. A name not listed gives INSTRUCTION_ERROR__UNKNOWN with
 * the name in its context.
 */
function artemisErrorFromInstructionError(index, error) {
    return instructionError(index, error, artemisErrorFromInstructionError);
}
function transactionError(error, from) {
    const name = variantName(error, "a transaction error"), detail = typeof error === "string" ? undefined : error[name];
    if (name === "InstructionError" && typeof error === "object") {
        if (!Array.isArray(detail) || detail.length !== 2) throw new TypeError("Expected an instruction error as [index, error]");
        return instructionError(detail[0], detail[1], from);
    }
    if (transactionCodes === null) wireNames();
    const code = transactionCodes.get(name) ?? TRANSACTION_ERRORS;
    const context = code === TRANSACTION_ERRORS ? withDetail({ __code: code, errorName: name }, "transactionErrorContext", detail)
        : code === DUPLICATE_INSTRUCTION ? { __code: code, index: Number(detail) }
            : code === INSUFFICIENT_FUNDS_FOR_RENT || code === TEMPORARILY_RESTRICTED ? { __code: code, accountIndex: Number(detail?.account_index) }
                : { __code: code };
    return coded(code, context, undefined, from);
}
/**
 * The error for a transaction that failed, from the `err` a node reports in
 * a status, a simulation or a landed transaction. An instruction's failure
 * gives the instruction's error.
 */
function artemisErrorFromTransactionError(error) {
    return transactionError(error, artemisErrorFromTransactionError);
}
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
/**
 * A context holding what a node sent beside an error. The code and the cause are this module's to set, and a key
 * named __proto__ would be taken for the object's prototype, so those three names are left behind, with `skip`.
 */
function contextFrom(code, data, skip) {
    const context = { __code: code };
    if (!isRecord(data)) return context;
    const keys = Object.keys(data);
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (key !== "__code" && key !== "cause" && key !== "__proto__" && key !== skip) context[key] = data[key];
    }
    return context;
}
/**
 * The error for the `error` member of a JSON-RPC response. A failed
 * preflight carries the simulation in its context and the transaction's
 * failure as its cause. A code that is not listed keeps the node's number as
 * the code and the node's message in the context.
 */
function artemisErrorFromJsonRpcError(response) {
    const from = artemisErrorFromJsonRpcError;
    if (!isRecord(response) || typeof response.message !== "string" || (typeof response.code !== "number" && typeof response.code !== "bigint") ||
        !Number.isSafeInteger(Number(response.code))) {
        const message = isRecord(response) && typeof response.message === "string" ? response.message : "Malformed JSON-RPC error with no message attribute";
        return trim(new ArtemisSolanaError(MALFORMED_JSON_RPC_ERROR, { error: response, message }), from);
    }
    const code = Number(response.code), data = response.data;
    if (code === PREFLIGHT_FAILURE) {
        const context = contextFrom(code, data, "err");
        return coded(code, context, isRecord(data) && data.err ? transactionError(data.err, from) : undefined, from);
    }
    if (SERVER_WORDED.has(code)) return coded(code, { __code: code, __serverMessage: response.message }, undefined, from);
    const context = contextFrom(code, data, undefined);
    if (!NAMES.has(code)) context.__serverMessage = response.message;
    return coded(code, context, undefined, from);
}
/** The failure inside an error that reports a failed simulation, or the error itself when it reports anything else. */
function unwrapArtemisSimulationError(error) {
    return isArtemisSolanaError(error) && SIMULATIONS.has(error.context.__code) && error.cause ? error.cause : error;
}
/**
 * The coded error for an error another part of this package threw, where
 * there is one: a node's JSON-RPC answer, and a transaction that failed, ran
 * out of block height or found its nonce changed while it was being
 * confirmed. Anything else, a coded error included, is returned as it is.
 */
function toArtemisSolanaError(error) {
    if (error === null || typeof error !== "object" || isArtemisSolanaError(error)) return error;
    const from = toArtemisSolanaError;
    if (error.name === "ArtemisRpcError" && typeof error.code === "number") {
        return trim(artemisErrorFromJsonRpcError({ code: error.code, message: String(error.message), data: error.data }), from);
    }
    if (error.name === "ArtemisConfirmationError") {
        if (error.reason === "failed" && error.err !== undefined && error.err !== null) return transactionError(error.err, from);
        if (error.reason === "expired") {
            return trim(new ArtemisSolanaError(BLOCK_HEIGHT_EXCEEDED, { currentBlockHeight: error.blockHeight, lastValidBlockHeight: error.lastValidBlockHeight }), from);
        }
        if (error.reason === "nonce-invalid") {
            return trim(new ArtemisSolanaError(INVALID_NONCE, { actualNonceValue: error.actualNonce, expectedNonceValue: error.expectedNonce }), from);
        }
    }
    return error;
}

// ---- Kit's production messages ---------------------------------------------

let base64 = null, utf8 = null;
const base64Codec = () => base64 ??= createArtemisTextCodec("base64");
const utf8Codec = () => utf8 ??= createArtemisTextCodec("utf8");
/** Half of a surrogate pair cannot be written as UTF-8; it becomes U+FFFD, as a text encoder writes it. */
function wellFormed(text) {
    let out = null;
    for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        if (unit < 0xd800 || unit > 0xdfff) continue;
        if (unit < 0xdc00 && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) { i++; continue; }
        }
        out ??= text.split("");
        out[i] = "\ufffd";
    }
    return out === null ? text : out.join("");
}
function encodeValue(value) {
    if (Array.isArray(value)) return "%5B" + value.map(encodeValue).join("%2C%20") + "%5D";
    if (typeof value === "bigint") return value + "n";
    return encodeURIComponent(wellFormed(String(value !== null && value !== undefined && Object.getPrototypeOf(value) === null ? { ...value } : value)));
}
/**
 * A context as the text Kit puts in a production build's message, so that
 * what is logged here can be read by Kit's own decoder and the other way
 * about. Values are written as text: the encoding does not keep their types.
 */
function encodeArtemisSolanaErrorContext(context) {
    if (context === null || typeof context !== "object") throw new TypeError("Expected a context object");
    const text = Object.keys(context).map(key => key + "=" + encodeValue(context[key])).join("&");
    return base64Codec().decode(utf8Codec().encode(text));
}
/** The context in an encoded text, each value as a string. Null for text that is not an encoded context. */
function decodeArtemisSolanaErrorContext(encoded) {
    if (typeof encoded !== "string") throw new TypeError("Expected the encoded context as text");
    let text;
    try { text = utf8Codec().decode(base64Codec().encode(encoded)); } catch { return null; }
    const context = {};
    if (text.length === 0) return context;
    for (const part of text.split("&")) {
        const cut = part.indexOf("=");
        if (cut < 1) return null;
        let value = part.slice(cut + 1);
        try { value = decodeURIComponent(value); } catch { return null; }
        Object.defineProperty(context, part.slice(0, cut), { value, enumerable: true, writable: true, configurable: true });
    }
    return context;
}
const PRODUCTION_MESSAGE = /Solana error #(-?\d{1,16})(?:; Decode this error by running `npx @solana\/errors decode -- -?\d{1,16}(?: '([A-Za-z0-9+/=]*)')?`)?/;
/**
 * Read the message a production build of Kit gives an error, "Solana error
 * #7050003; Decode this error by running ...", wherever it appears in the
 * text: the code, its name, the context as strings and the message this
 * package gives the same error. Null for text with no such message.
 */
function decodeArtemisSolanaErrorMessage(text) {
    if (typeof text !== "string") throw new TypeError("Expected the message as text");
    const match = PRODUCTION_MESSAGE.exec(text);
    if (match === null) return null;
    const code = Number(match[1]);
    const context = { __code: code };
    const decoded = match[2] === undefined ? null : decodeArtemisSolanaErrorContext(match[2]);
    if (decoded !== null) for (const key of Object.keys(decoded)) if (key !== "__code") context[key] = decoded[key];
    return { code, name: NAMES.get(code), context: Object.freeze(context), message: describe(code, context, true) };
}

module.exports = { ARTEMIS_SOLANA_ERROR_CODES, ArtemisSolanaError, isArtemisSolanaError, artemisSolanaErrorName, artemisErrorFromJsonRpcError, artemisErrorFromTransactionError, artemisErrorFromInstructionError, unwrapArtemisSimulationError, toArtemisSolanaError, encodeArtemisSolanaErrorContext, decodeArtemisSolanaErrorContext, decodeArtemisSolanaErrorMessage };

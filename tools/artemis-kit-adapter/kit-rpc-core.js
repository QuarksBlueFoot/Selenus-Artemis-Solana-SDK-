"use strict";

class ArtemisKitRpcProtocolError extends Error {
    constructor(message) {
        super(message);
        this.name = "ArtemisKitRpcProtocolError";
    }
}

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const owns = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const validId = value => typeof value === "string" ||
    typeof value === "bigint" || (typeof value === "number" && Number.isSafeInteger(value));
const sameId = (left, right) => validId(left) && validId(right) &&
    (typeof left === "string" || typeof right === "string" ? left === right : BigInt(left) === BigInt(right));
const abortReason = signal => signal.reason ?? Object.assign(new Error("RPC request aborted"), { name: "AbortError" });

function dispatch(host, body, signal) {
    if (!signal) return Promise.resolve().then(() => host.request(body));
    return new Promise((resolve, reject) => {
        if (signal.aborted) { reject(abortReason(signal)); return; }
        const abort = () => { cleanup(); reject(abortReason(signal)); };
        const cleanup = () => signal.removeEventListener("abort", abort);
        signal.addEventListener("abort", abort, { once: true });
        // Attach handlers even if the host ignores cancellation. A late rejection
        // must not become an unhandled promise or cause a second dispatch.
        Promise.resolve().then(() => {
            if (signal.aborted) throw abortReason(signal);
            return host.request(body, signal);
        }).then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
    });
}

/** Kit transport contract over a trusted raw-text host; no implicit JSON or retries. */
function createArtemisKitRpcTransport(host, codec, options = {}) {
    if (!host || typeof host.request !== "function" || !codec ||
        typeof codec.toJson !== "function" || typeof codec.fromJson !== "function") {
        throw new TypeError("An RPC host and explicit JSON codec are required");
    }
    const maxRequestChars = options.maxRequestChars ?? 1_048_576;
    const maxResponseChars = options.maxResponseChars ?? 16_777_216;
    for (const size of [maxRequestChars, maxResponseChars]) {
        if (!Number.isSafeInteger(size) || size < 1 || size > 67_108_864) throw new RangeError("Invalid RPC text bound");
    }
    return async ({ payload, signal }) => {
        if (signal?.aborted) throw abortReason(signal);
        if (!isObject(payload) || payload.jsonrpc !== "2.0" || typeof payload.method !== "string" ||
            !payload.method || !owns(payload, "id") || !validId(payload.id)) {
            throw new ArtemisKitRpcProtocolError("Expected a single JSON-RPC request with an ID");
        }
        const id = payload.id;
        const body = codec.toJson(payload);
        if (typeof body !== "string" || body.length > maxRequestChars) throw new ArtemisKitRpcProtocolError("Invalid RPC request text size");
        const raw = await dispatch(host, body, signal);
        if (signal?.aborted) throw abortReason(signal);
        if (typeof raw !== "string" || raw.length > maxResponseChars) throw new ArtemisKitRpcProtocolError("Invalid RPC response text size");
        const result = codec.fromJson(raw, payload);
        if (!isObject(result) || result.jsonrpc !== "2.0" || !owns(result, "id") || !sameId(result.id, id)) {
            throw new ArtemisKitRpcProtocolError("RPC response ID or version mismatch");
        }
        if (owns(result, "result") === owns(result, "error")) throw new ArtemisKitRpcProtocolError("Expected exactly one result or error");
        if (owns(result, "error")) {
            const error = result.error;
            if (!isObject(error) || typeof error.message !== "string" ||
                !((typeof error.code === "number" && Number.isSafeInteger(error.code)) || typeof error.code === "bigint") ||
                BigInt(error.code) < -2147483648n || BigInt(error.code) > 2147483647n) {
                throw new ArtemisKitRpcProtocolError("Malformed RPC error");
            }
        }
        return result;
    };
}

module.exports = { createArtemisKitRpcTransport, ArtemisKitRpcProtocolError };

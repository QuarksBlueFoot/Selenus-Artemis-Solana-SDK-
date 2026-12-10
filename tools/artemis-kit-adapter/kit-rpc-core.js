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


class ArtemisRpcHttpError extends Error {
    constructor(status) {
        super("RPC HTTP status " + status);
        this.name = "ArtemisRpcHttpError";
        this.status = status;
    }
}

/** Optional standards-based HTTP host. No global patch, JSON conversion or application retry. */
function createArtemisFetchRpcHost(endpoint, options = {}) {
    const url = new URL(endpoint);
    if (!(["http:", "https:"].includes(url.protocol)) || url.username || url.password || url.hash) {
        throw new TypeError("Expected an HTTP(S) RPC endpoint without credentials or fragment");
    }
    const fetchImpl = options.fetch ?? globalThis.fetch?.bind(globalThis);
    if (typeof fetchImpl !== "function") throw new TypeError("Fetch is unavailable; inject an HTTP host");
    const headers = new Headers(options.headers);
    headers.set("content-type", "application/json");
    headers.set("accept", "application/json");
    const maxRequestBytes = options.maxRequestBytes ?? 1_048_576;
    const maxResponseBytes = options.maxResponseBytes ?? 16_777_216;
    for (const size of [maxRequestBytes, maxResponseBytes]) {
        if (!Number.isSafeInteger(size) || size < 1 || size > 67_108_864) throw new RangeError("Invalid RPC byte bound");
    }
    const encoder = new TextEncoder();
    const cancel = stream => { if (stream) void stream.cancel().catch(() => {}); };
    return Object.freeze({ async request(body, signal) {
        if (signal?.aborted) throw abortReason(signal);
        if (typeof body !== "string" || body.length > maxRequestBytes) throw new ArtemisKitRpcProtocolError("RPC request exceeds byte bound");
        const bytes = encoder.encode(body);
        if (bytes.byteLength > maxRequestBytes) throw new ArtemisKitRpcProtocolError("RPC request exceeds byte bound");
        const response = await fetchImpl(url.href, { method: "POST", headers: new Headers(headers), body: bytes, signal, redirect: "error", credentials: "omit", cache: "no-store" });
        if (signal?.aborted) { cancel(response.body); throw abortReason(signal); }
        if (!response.ok) { cancel(response.body); throw new ArtemisRpcHttpError(response.status); }
        if (!response.body || response.redirected) { cancel(response.body); throw new ArtemisKitRpcProtocolError("Expected a non-redirected streaming RPC response"); }
        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
        let total = 0;
        const parts = [];
        try {
            while (true) {
                if (signal?.aborted) throw abortReason(signal);
                const { value, done } = await reader.read();
                if (signal?.aborted) throw abortReason(signal);
                if (done) break;
                total += value.byteLength;
                if (total > maxResponseBytes) throw new ArtemisKitRpcProtocolError("RPC response exceeds byte bound");
                const text = decoder.decode(value, { stream: true });
                if (text) parts.push(text);
            }
            parts.push(decoder.decode());
            return parts.join("");
        } catch (error) {
            cancel(reader);
            throw error;
        } finally { reader.releaseLock(); }
    } });
}

// A neutral entry point for consumers that do not use Kit.
const createArtemisRpcTransport = createArtemisKitRpcTransport;

module.exports = { createArtemisRpcTransport, createArtemisKitRpcTransport, ArtemisKitRpcProtocolError, createArtemisFetchRpcHost, ArtemisRpcHttpError };

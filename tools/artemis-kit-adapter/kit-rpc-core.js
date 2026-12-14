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

// Scheme, host and port of an absolute HTTP(S) URL in one spelling, or "" when it is not one.
function httpOrigin(text) {
    const match = /^(https?):\/\/([^/?#]*)/i.exec(text);
    if (match === null) return "";
    const scheme = match[1].toLowerCase();
    const parts = /^(\[[^\]]*\]|[^:]+)(?::(\d*))?$/.exec(match[2].toLowerCase());
    if (parts === null) return "";
    return scheme + "://" + parts[1] + ":" + (parts[2] ? Number(parts[2]) : scheme === "https" ? 443 : 80);
}

// The endpoint is checked here, not through the platform's URL class. React Native's accepts any text, and finds a
// user name and password with expressions that also match an "@" in a path or query.
function rpcEndpoint(endpoint) {
    const text = String(endpoint);
    // A readable origin, nothing before the host that could be a user name or password, and no fragment.
    let plain = httpOrigin(text) !== "" && !/^[^/?#]*@|#/.test(text.slice(text.indexOf("//") + 2));
    for (let i = 0; plain && i < text.length; i++) {
        const c = text.charCodeAt(i);
        // No space or control character, and no backslash, which parsers disagree about.
        plain = c > 32 && c !== 92 && c !== 127;
    }
    if (!plain) throw new TypeError("Expected an HTTP(S) RPC endpoint without credentials or fragment");
    return typeof URL === "function" ? new URL(text).href : text;
}

// The UTF-8 size of text, counted only as far as needed to know whether it exceeds a limit.
function exceedsBytes(text, limit) {
    if (text.length * 3 <= limit) return false;
    let size = text.length;
    for (let i = 0; i < text.length && size <= limit; i++) {
        const c = text.charCodeAt(i);
        if (c <= 0x7f) continue;
        if (c <= 0x7ff) { size++; continue; }
        // A pair takes four bytes for two code units. A lone surrogate
        // becomes a three-byte replacement character on UTF-8 encoding.
        size += 2;
        if (c >= 0xd800 && c <= 0xdbff) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) i++;
        }
    }
    return size > limit;
}

/**
 * Optional Fetch HTTP host. No global patch, JSON conversion or application retry. Where a response has a stream it
 * is read within the byte budget; where it has none, as under React Native, the platform's text is taken.
 */
function createArtemisFetchRpcHost(endpoint, options = {}) {
    const href = rpcEndpoint(endpoint), origin = httpOrigin(href);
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
    // A body that is absent or cannot be cancelled is left to the platform.
    const cancel = stream => { try { void stream.cancel().catch(() => {}); } catch { /* Nothing to release. */ } };
    return Object.freeze({ async request(body, signal) {
        if (signal?.aborted) throw abortReason(signal);
        if (typeof body !== "string" || body.length > maxRequestBytes) throw new ArtemisKitRpcProtocolError("RPC request exceeds byte bound");
        const bytes = encoder.encode(body);
        if (bytes.byteLength > maxRequestBytes) throw new ArtemisKitRpcProtocolError("RPC request exceeds byte bound");
        const response = await fetchImpl(href, { method: "POST", headers: new Headers(headers), body: bytes, signal, redirect: "error", credentials: "omit", cache: "no-store" });
        if (signal?.aborted) { cancel(response.body); throw abortReason(signal); }
        // A fetch that follows redirects whatever it is asked, as React Native's does, still says where the
        // response came from. One from another origin is not used.
        const arrived = typeof response.url === "string" && response.url !== "" ? httpOrigin(response.url) : origin;
        if (response.redirected || arrived !== origin) { cancel(response.body); throw new ArtemisKitRpcProtocolError("Expected a non-redirected RPC response"); }
        if (!response.ok) { cancel(response.body); throw new ArtemisRpcHttpError(response.status); }
        if (typeof response.body?.getReader !== "function") {
            // No stream: the platform already holds the whole response and decodes it. The budget can only be
            // applied to what it declared and to what it returns.
            if (typeof response.text !== "function") throw new ArtemisKitRpcProtocolError("Expected a readable RPC response");
            if (Number(response.headers?.get?.("content-length")) > maxResponseBytes) throw new ArtemisKitRpcProtocolError("RPC response exceeds byte bound");
            const text = await response.text();
            if (signal?.aborted) throw abortReason(signal);
            if (typeof text !== "string") throw new ArtemisKitRpcProtocolError("Expected a readable RPC response");
            if (exceedsBytes(text, maxResponseBytes)) throw new ArtemisKitRpcProtocolError("RPC response exceeds byte bound");
            return text;
        }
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

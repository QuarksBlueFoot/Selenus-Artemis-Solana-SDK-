"use strict";

const MAX_TEXT = 16_777_216;
const MAX_DEPTH = 128;
const MAX_DIGITS = 1000;
const fail = message => { throw new SyntaxError(message); };

/** Decode JSON integer tokens directly. Never interpret application objects as numeric markers. */
function parseArtemisRpcJson(text) {
    if (typeof text !== "string" || text.length > MAX_TEXT) fail("RPC JSON text exceeds bound");
    let i = 0;
    const number = /(-?(?:0|[1-9]\d*))(\.\d+)?(?:[eE]([+-]?\d+))?/y;
    function whitespace() {
        while (true) {
            const c = text.charCodeAt(i);
            if (c !== 32 && c !== 10 && c !== 13 && c !== 9) return;
            i++;
        }
    }
    function string() {
        const start = i++;
        let escaped = false;
        while (i < text.length) {
            const c = text.charCodeAt(i++);
            if (c === 34) return escaped ? JSON.parse(text.slice(start, i)) : text.slice(start + 1, i - 1);
            if (c === 92) { escaped = true; i++; }
            else if (c < 32) fail("Unescaped control in JSON string");
        }
        fail("Unterminated JSON string");
    }
    function value(depth) {
        if (depth > MAX_DEPTH) fail("RPC JSON nesting exceeds bound");
        whitespace();
        const c = text[i];
        if (c === '"') return string();
        if (c === "{" || c === "[") {
            i++;
            const object = c === "{";
            const end = object ? "}" : "]";
            const result = object ? {} : [];
            whitespace();
            if (text[i] === end) { i++; return result; }
            while (true) {
                whitespace();
                if (object) {
                    if (text[i] !== '"') fail("Expected JSON object key");
                    const key = string();
                    const inherited = key in result;
                    if (inherited && Object.prototype.hasOwnProperty.call(result, key)) fail("Duplicate JSON object key");
                    whitespace();
                    if (text[i++] !== ":") fail("Expected JSON colon");
                    const decoded = value(depth + 1);
                    // Never invoke inherited setters, including __proto__.
                    if (inherited) Object.defineProperty(result, key, { value: decoded, enumerable: true, writable: true, configurable: true });
                    else result[key] = decoded;
                } else result.push(value(depth + 1));
                whitespace();
                const delimiter = text[i++];
                if (delimiter === end) return result;
                if (delimiter !== ",") fail("Invalid JSON delimiter");
            }
        }
        if (c === "t" && text.startsWith("true", i)) { i += 4; return true; }
        if (c === "f" && text.startsWith("false", i)) { i += 5; return false; }
        if (c === "n" && text.startsWith("null", i)) { i += 4; return null; }
        number.lastIndex = i;
        const match = number.exec(text);
        if (!match) fail("Invalid JSON token");
        i = number.lastIndex;
        const mantissa = match[1], fraction = match[2], exponent = match[3];
        // Integer and decimal tokens retain the upstream distinction, even for e-0.
        if (fraction === undefined && (exponent === undefined || exponent[0] !== "-")) {
            const digits = mantissa.length - (mantissa[0] === "-" ? 1 : 0);
            const power = exponent === undefined ? 0 : Number(exponent);
            if (digits + power > MAX_DIGITS) fail("RPC integer exceeds digit bound");
            const integer = BigInt(mantissa);
            return power === 0 ? integer : integer * 10n ** BigInt(power);
        }
        const decoded = Number(match[0]);
        if (!Number.isFinite(decoded)) fail("Nonfinite RPC number");
        return decoded;
    }
    const result = value(0);
    whitespace();
    if (i !== text.length) fail("Trailing JSON data");
    return result;
}

/** Encode plain JSON data without invoking toJSON or using a magic value object. */
function stringifyArtemisRpcJson(input) {
    const seen = new Set();
    const parts = [];
    let size = 0;
    function emit(text) {
        size += text.length;
        if (size > MAX_TEXT) throw new RangeError("RPC JSON text exceeds bound");
        parts.push(text);
    }
    function value(item, depth) {
        if (depth > MAX_DEPTH) throw new RangeError("RPC JSON nesting exceeds bound");
        if (item === null) { emit("null"); return; }
        switch (typeof item) {
            case "string": emit(JSON.stringify(item)); return;
            case "boolean": emit(item ? "true" : "false"); return;
            case "bigint": {
                const token = item.toString();
                if (token.replace("-", "").length > MAX_DIGITS) throw new RangeError("RPC integer exceeds digit bound");
                emit(token); return;
            }
            case "number":
                if (!Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item))) throw new RangeError("Use bigint for unsafe RPC integers");
                emit(JSON.stringify(item)); return;
            case "object": break;
            default: throw new TypeError("Unsupported RPC JSON value");
        }
        if (seen.has(item)) throw new TypeError("Cyclic RPC JSON value");
        seen.add(item);
        if (Array.isArray(item)) {
            emit("[");
            for (let j = 0; j < item.length; j++) {
                if (j) emit(",");
                const descriptor = Object.getOwnPropertyDescriptor(item, String(j));
                if (!descriptor || !("value" in descriptor)) throw new TypeError("Sparse or accessor RPC array");
                value(descriptor.value === undefined ? null : descriptor.value, depth + 1);
            }
            emit("]");
        } else {
            const prototype = Object.getPrototypeOf(item);
            if (prototype !== null && prototype !== Object.prototype) throw new TypeError("Expected plain RPC JSON object");
            emit("{");
            let first = true;
            for (const key of Object.keys(item)) {
                const descriptor = Object.getOwnPropertyDescriptor(item, key);
                if (!descriptor || !("value" in descriptor)) throw new TypeError("RPC JSON accessors are unsupported");
                if (descriptor.value === undefined) continue;
                if (!first) emit(",");
                first = false;
                emit(JSON.stringify(key)); emit(":"); value(descriptor.value, depth + 1);
            }
            emit("}");
        }
        seen.delete(item);
    }
    value(input, 0);
    return parts.join("");
}

const artemisRpcJsonCodec = Object.freeze({ toJson: stringifyArtemisRpcJson, fromJson: parseArtemisRpcJson });
module.exports = { parseArtemisRpcJson, stringifyArtemisRpcJson, artemisRpcJsonCodec };

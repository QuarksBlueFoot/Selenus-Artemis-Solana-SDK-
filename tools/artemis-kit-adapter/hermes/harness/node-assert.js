"use strict";
// A small strict assert for engines without node:assert. Same call shapes as node:assert/strict.
function show(value, depth) {
    depth = depth || 0;
    if (typeof value === "bigint") return value + "n";
    if (typeof value === "string") return JSON.stringify(value);
    if (typeof value === "function") return "[Function " + (value.name || "anonymous") + "]";
    if (typeof value === "symbol") return value.toString();
    if (value === null || typeof value !== "object") return String(value);
    if (depth > 4) return "…";
    if (value instanceof Error) return "[" + value.name + ": " + value.message + "]";
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
        var items = Array.prototype.slice.call(value, 0, 40).map(function (each) { return show(each); });
        return value.constructor.name + "(" + value.length + ") [" + items.join(", ") + (value.length > 40 ? ", …" : "") + "]";
    }
    if (Array.isArray(value)) return "[" + value.slice(0, 40).map(function (each) { return show(each, depth + 1); }).join(", ") + (value.length > 40 ? ", …" : "") + "]";
    if (value instanceof Map) return "Map(" + value.size + ") {" + Array.from(value).slice(0, 20).map(function (pair) { return show(pair[0], depth + 1) + " => " + show(pair[1], depth + 1); }).join(", ") + "}";
    if (value instanceof Set) return "Set(" + value.size + ") {" + Array.from(value).slice(0, 20).map(function (each) { return show(each, depth + 1); }).join(", ") + "}";
    var keys = Reflect.ownKeys(value).filter(function (key) { return Object.prototype.propertyIsEnumerable.call(value, key); });
    return "{" + keys.slice(0, 40).map(function (key) { return String(key) + ": " + show(value[key], depth + 1); }).join(", ") + (keys.length > 40 ? ", …" : "") + "}";
}
class AssertionError extends Error {
    constructor(message, actual, expected, operator) {
        super(message);
        this.name = "AssertionError";
        this.code = "ERR_ASSERTION";
        this.actual = actual;
        this.expected = expected;
        this.operator = operator;
    }
}
function fail(message, actual, expected, operator, fallback) {
    if (message instanceof Error) throw message;
    throw new AssertionError(message !== undefined ? String(message) : fallback, actual, expected, operator);
}
function enumerableKeys(value) {
    return Reflect.ownKeys(value).filter(function (key) { return Object.prototype.propertyIsEnumerable.call(value, key); });
}
function deep(a, b, seen) {
    if (Object.is(a, b)) return true;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    for (var i = 0; i < seen.length; i += 2) if (seen[i] === a && seen[i + 1] === b) return true;
    seen.push(a, b);
    try {
        if (ArrayBuffer.isView(a)) {
            if (a instanceof DataView) { a = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); b = new Uint8Array(b.buffer, b.byteOffset, b.byteLength); }
            if (a.length !== b.length) return false;
            for (var n = 0; n < a.length; n++) if (!Object.is(a[n], b[n])) return false;
            return true;
        }
        if (a instanceof ArrayBuffer) return deep(new Uint8Array(a), new Uint8Array(b), seen);
        if (a instanceof Date) return a.getTime() === b.getTime();
        if (a instanceof RegExp) return a.source === b.source && a.flags === b.flags && a.lastIndex === b.lastIndex;
        if (a instanceof Error && (a.message !== b.message || a.name !== b.name)) return false;
        if (a instanceof Map) {
            if (a.size !== b.size) return false;
            for (var pair of a) {
                if (b.has(pair[0])) { if (!deep(pair[1], b.get(pair[0]), seen)) return false; continue; }
                var found = false;
                for (var other of b) if (deep(pair[0], other[0], seen) && deep(pair[1], other[1], seen)) { found = true; break; }
                if (!found) return false;
            }
            return true;
        }
        if (a instanceof Set) {
            if (a.size !== b.size) return false;
            for (var item of a) {
                if (b.has(item)) continue;
                var matched = false;
                for (var candidate of b) if (deep(item, candidate, seen)) { matched = true; break; }
                if (!matched) return false;
            }
            return true;
        }
        if (Array.isArray(a) && a.length !== b.length) return false;
        var keysA = enumerableKeys(a), keysB = enumerableKeys(b);
        if (keysA.length !== keysB.length) return false;
        for (var k = 0; k < keysA.length; k++) {
            if (!Object.prototype.propertyIsEnumerable.call(b, keysA[k])) return false;
            if (!deep(a[keysA[k]], b[keysA[k]], seen)) return false;
        }
        return true;
    } finally { seen.length -= 2; }
}
function matches(error, expected, message) {
    if (expected === undefined) return;
    if (typeof expected === "function") {
        if (expected.prototype !== undefined && error instanceof expected) return;
        if (Error.isPrototypeOf(expected)) throw error;
        var verdict = expected.call({}, error);
        if (verdict !== true) fail(message, error, expected, "throws", "The validation function is expected to return \"true\". Received " + show(verdict) + "\n\nCaught error:\n\n" + show(error) + (error && error.stack ? "\n" + error.stack : ""));
        return;
    }
    if (expected instanceof RegExp) {
        if (!expected.test(String(error))) fail(message, error, expected, "throws", "The input did not match the regular expression " + expected + ". Input:\n\n" + String(error));
        return;
    }
    if (typeof expected === "object" && expected !== null) {
        for (var key of Object.keys(expected)) {
            var want = expected[key], got = error == null ? undefined : error[key];
            var same = want instanceof RegExp && typeof got === "string" ? want.test(got) : deep(got, want, []);
            if (!same) fail(message, error, expected, "throws", "Expected the error's " + key + " to be " + show(want) + ", and it is " + show(got));
        }
        return;
    }
    throw new TypeError("Unsupported expectation " + show(expected));
}
function assert(value, message) { if (!value) fail(message, value, true, "==", "The expression evaluated to a falsy value: " + show(value)); }
assert.ok = assert;
assert.equal = assert.strictEqual = function (actual, expected, message) {
    if (!Object.is(actual, expected)) fail(message, actual, expected, "strictEqual", "Expected values to be strictly equal:\n\n" + show(actual) + " !== " + show(expected));
};
assert.notEqual = assert.notStrictEqual = function (actual, expected, message) {
    if (Object.is(actual, expected)) fail(message, actual, expected, "notStrictEqual", "Expected \"actual\" to be strictly unequal to: " + show(expected));
};
assert.deepEqual = assert.deepStrictEqual = function (actual, expected, message) {
    if (!deep(actual, expected, [])) fail(message, actual, expected, "deepStrictEqual", "Expected values to be strictly deep-equal:\n\n" + show(actual) + "\n\nshould equal\n\n" + show(expected));
};
assert.notDeepEqual = assert.notDeepStrictEqual = function (actual, expected, message) {
    if (deep(actual, expected, [])) fail(message, actual, expected, "notDeepStrictEqual", "Expected \"actual\" not to be strictly deep-equal to: " + show(expected));
};
assert.match = function (text, pattern, message) {
    if (typeof text !== "string" || !pattern.test(text)) fail(message, text, pattern, "match", "The input did not match the regular expression " + pattern + ". Input:\n\n" + show(text));
};
assert.fail = function (message) { fail(message, undefined, undefined, "fail", "Failed"); };
assert.throws = function (run, expected, message) {
    if (typeof expected === "string") { message = expected; expected = undefined; }
    var threw = false, error;
    try { run(); } catch (caught) { threw = true; error = caught; }
    if (!threw) fail(message, undefined, expected, "throws", "Missing expected exception.");
    matches(error, expected, message);
};
assert.doesNotThrow = function (run) { run(); };
assert.rejects = async function (promise, expected, message) {
    if (typeof expected === "string") { message = expected; expected = undefined; }
    var threw = false, error;
    try { await (typeof promise === "function" ? promise() : promise); } catch (caught) { threw = true; error = caught; }
    if (!threw) fail(message, undefined, expected, "rejects", "Missing expected rejection.");
    matches(error, expected, message);
};
assert.doesNotReject = async function (promise) { await (typeof promise === "function" ? promise() : promise); };
assert.AssertionError = AssertionError;
assert.strict = assert;
module.exports = assert;

// What the test files expect from Node and Hermes does not have. A React Native
// application gets AbortController from React Native itself; Buffer and
// structuredClone are used by the tests only, never by Artemis Core.
import { Buffer as BufferImpl } from "buffer";

if (typeof globalThis.Buffer === "undefined") globalThis.Buffer = BufferImpl;
if (typeof globalThis.AbortController === "undefined") {
    // A signal as the standard describes it: aborted and reason are read through the prototype, not held as fields.
    const states = new WeakMap();
    class AbortSignalImpl {
        constructor() { states.set(this, { aborted: false, reason: undefined, listeners: [] }); this.onabort = null; }
        get aborted() { return states.get(this).aborted; }
        get reason() { return states.get(this).reason; }
        addEventListener(type, run, options) {
            if (type !== "abort") return;
            states.get(this).listeners.push({ run, once: !!(options && options !== true && options.once) });
        }
        removeEventListener(type, run) {
            if (type !== "abort") return;
            const state = states.get(this);
            state.listeners = state.listeners.filter(each => each.run !== run);
        }
        throwIfAborted() { if (this.aborted) throw this.reason; }
        static abort(reason) {
            const controller = new AbortControllerImpl();
            controller.abort(reason);
            return controller.signal;
        }
    }
    class AbortControllerImpl {
        constructor() { this.signal = new AbortSignalImpl(); }
        abort(reason) {
            const signal = this.signal, state = states.get(signal);
            if (state.aborted) return;
            state.aborted = true;
            state.reason = reason !== undefined ? reason : Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
            const event = { type: "abort", target: signal };
            const listeners = state.listeners.slice();
            state.listeners = state.listeners.filter(each => !each.once);
            if (typeof signal.onabort === "function") signal.onabort(event);
            for (const each of listeners) each.run.call(signal, event);
        }
    }
    globalThis.AbortController = AbortControllerImpl;
    globalThis.AbortSignal = AbortSignalImpl;
}
if (typeof globalThis.structuredClone === "undefined") {
    const clone = value => {
        if (value === null || typeof value !== "object") return value;
        if (Array.isArray(value)) return value.map(clone);
        if (ArrayBuffer.isView(value)) return value.slice();
        if (value instanceof Map) return new Map(Array.from(value, pair => [clone(pair[0]), clone(pair[1])]));
        if (value instanceof Set) return new Set(Array.from(value, clone));
        const out = {};
        for (const key of Object.keys(value)) out[key] = clone(value[key]);
        return out;
    };
    globalThis.structuredClone = clone;
}
if (typeof globalThis.process === "undefined") {
    const properties = typeof HermesInternal === "object" && HermesInternal.getRuntimeProperties ? HermesInternal.getRuntimeProperties() : {};
    globalThis.process = { env: {}, argv: ["hermes", "bundle", ...(globalThis.__argv || [])], platform: "android",
        version: "Hermes " + (properties["OSS Release Version"] || "") + " bytecode " + (properties["Bytecode Version"] || ""), versions: {},
        // The status is kept as well as thrown: a caller that exits from a promise's catch would otherwise end as a success.
        exit(code) { if (code) { globalThis.__exitCode = code; throw new Error("exit " + code); } } };
}
if (typeof globalThis.gc === "undefined" && typeof globalThis.__gc === "function") globalThis.gc = globalThis.__gc;
// The AbortController React Native installs, by the path React Native imports it from. Tests that ask how
// cancellation behaves without a reason use it in place of their own model of it.
import * as legacyAbort from "abort-controller/dist/abort-controller";
globalThis.ARTEMIS_LEGACY_ABORT = { AbortController: legacyAbort.AbortController, AbortSignal: legacyAbort.AbortSignal };

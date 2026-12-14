"use strict";
// Test support. React Native installs abort-controller@3 as AbortController.
// Its signal has `aborted`, `onabort` and the event methods and nothing else:
// no `reason`, no `throwIfAborted`, and `abort()` ignores what it is given.
// This is that shape, for checking that cancellation still says why there.

class LegacyAbortSignal {
    constructor() {
        this._aborted = false;
        this._listeners = [];
        this.onabort = null;
    }
    get aborted() { return this._aborted; }
    addEventListener(type, listener, options) {
        if (type !== "abort" || this._listeners.some(each => each.listener === listener)) return;
        this._listeners.push({ listener, once: typeof options === "object" && options !== null && options.once === true });
    }
    removeEventListener(type, listener) {
        if (type === "abort") this._listeners = this._listeners.filter(each => each.listener !== listener);
    }
}
class LegacyAbortController {
    constructor() { this.signal = new LegacyAbortSignal(); }
    abort() {
        const signal = this.signal;
        if (signal._aborted) return;
        signal._aborted = true;
        const event = { type: "abort", target: signal };
        const listeners = signal._listeners;
        signal._listeners = listeners.filter(each => !each.once);
        if (typeof signal.onabort === "function") signal.onabort(event);
        for (const each of listeners) each.listener.call(signal, event);
    }
}

/**
 * Runs `body` with a reasonless AbortController as the platform's. A host that
 * has the real polyfill names it in ARTEMIS_LEGACY_ABORT and it is used instead.
 */
async function withLegacyAbort(body) {
    const given = globalThis.ARTEMIS_LEGACY_ABORT;
    const Controller = given ? given.AbortController : LegacyAbortController;
    const Signal = given ? given.AbortSignal : LegacyAbortSignal;
    const saved = [globalThis.AbortController, globalThis.AbortSignal];
    globalThis.AbortController = Controller;
    globalThis.AbortSignal = Signal;
    try {
        const probe = new Controller();
        probe.abort(new Error("dropped"));
        if (probe.signal.reason !== undefined || "throwIfAborted" in probe.signal) throw new Error("Expected a signal without a reason");
        return await body(Controller);
    } finally {
        [globalThis.AbortController, globalThis.AbortSignal] = saved;
    }
}
const isAbortError = error => error instanceof Error && error.name === "AbortError";

module.exports = { LegacyAbortController, LegacyAbortSignal, withLegacyAbort, isAbortError };

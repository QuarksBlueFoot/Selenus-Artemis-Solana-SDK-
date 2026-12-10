"use strict";

// IDs are local cancellation handles, not JSON-RPC IDs. Separate reloads
// and separately constructed hosts must not cancel each other's requests.
const session = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
let sequence = 0;
const abortReason = signal => signal.reason ?? Object.assign(new Error("RPC request aborted"), { name: "AbortError" });

function nativeBridge() {
    return require("react-native").NativeModules.ArtemisModule;
}

function createArtemisNativeRpcHost(bridge = nativeBridge()) {
    if (!bridge || typeof bridge.rawRpcRequest !== "function" || typeof bridge.cancelRawRpcRequest !== "function") {
        throw new Error("Artemis Android raw RPC is unavailable; install matching native artifacts");
    }
    return Object.freeze({ request(body, signal) {
        if (typeof body !== "string") return Promise.reject(new TypeError("Expected raw RPC JSON text"));
        if (signal?.aborted) return Promise.reject(abortReason(signal));
        if (sequence === Number.MAX_SAFE_INTEGER) return Promise.reject(new RangeError("RPC request handle exhausted"));
        const id = session + "-" + (++sequence).toString(36);
        return new Promise((resolve, reject) => {
            let settled = false;
            const finish = (callback, value) => {
                if (settled) return;
                settled = true;
                signal?.removeEventListener("abort", abort);
                callback(value);
            };
            const abort = () => {
                finish(reject, abortReason(signal));
                // A cancelled write can still have reached the endpoint.
                // Observe any late failure of the cancellation bridge itself.
                try { Promise.resolve(bridge.cancelRawRpcRequest(id)).catch(() => {}); } catch {}
            };
            signal?.addEventListener("abort", abort, { once: true });
            if (signal?.aborted) { finish(reject, abortReason(signal)); return; }
            try {
                Promise.resolve(bridge.rawRpcRequest(id, body)).then(raw => {
                    if (typeof raw !== "string") finish(reject, new TypeError("Invalid native raw RPC response"));
                    else finish(resolve, raw);
                }, error => finish(reject, error));
            } catch (error) { finish(reject, error); }
        });
    } });
}

module.exports = { createArtemisNativeRpcHost };

"use strict";

const assert = require("node:assert/strict");
const { artemisRpcJsonCodec: json } = require("./rpc-json.js");
const { createArtemisSubscriptionSession } = require("./realtime-core.js");

if (!global.gc) throw Error("Use node --expose-gc");
const readers = 4096;
const depth = 256;

function measure() {
    let request, sink;
    const session = createArtemisSubscriptionSession({
        send(raw) { request = json.fromJson(raw); },
        listen(listener) { sink = listener; return () => {}; },
        close() {}
    }, json, { maxLeases: readers, queueCapacity: depth });
    try {
        const leases = Array.from({ length: readers }, () => session.subscribe("rootSubscribe"));
        sink.message(json.toJson({ jsonrpc: "2.0", id: request.id, result: 1n }));
        global.gc();
        const start = process.memoryUsage().heapUsed;
        for (let n = 0; n < depth; n++) {
            sink.message(json.toJson({ jsonrpc: "2.0", method: "rootNotification",
                params: { subscription: 1n, result: BigInt(n) } }));
        }
        global.gc();
        const bytes = process.memoryUsage().heapUsed - start;
        assert.equal(session.stats().leases, leases.length);
        assert.equal(session.stats().notifications, depth);
        assert.ok(session.stats().bufferedChars > 0);
        return bytes;
    } finally {
        session.close();
        assert.equal(session.stats().bufferedChars, 0);
    }
}

measure();
const samples = Array.from({ length: 7 }, measure);
console.log(JSON.stringify({
    node: process.version, readers, depth, heapDeltas: samples,
    medianBytes: [...samples].sort((a, b) => a - b)[3]
}));

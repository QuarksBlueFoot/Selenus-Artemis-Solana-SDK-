const test = require('node:test');
const assert = require('node:assert/strict');
const { createArtemisNativeRpcHost } = require('../raw-rpc.js');

test('injected host preserves raw integer and Unicode text without native imports', async () => {
    const text = '{"jsonrpc":"2.0","id":"λ","params":[18446744073709551615]}';
    const ids = [];
    const bridge = { rawRpcRequest(id, body) { ids.push(id); assert.equal(body, text); return Promise.resolve(text); }, cancelRawRpcRequest() { assert.fail('unexpected cancellation'); } };
    const one = createArtemisNativeRpcHost(bridge), two = createArtemisNativeRpcHost(bridge);
    assert.deepEqual(await Promise.all([one.request(text), two.request(text)]), [text, text]);
    assert.equal(new Set(ids).size, 2);
});

test('pre-abort never dispatches; in-flight abort cancels only its handle and ignores late error', async () => {
    const calls = [], cancels = [], pending = new Map();
    const bridge = { rawRpcRequest(id) { calls.push(id); return new Promise((resolve, reject) => pending.set(id, {resolve, reject})); }, cancelRawRpcRequest(id) { cancels.push(id); return Promise.reject(new Error('late cancel error')); } };
    const host = createArtemisNativeRpcHost(bridge);
    const before = new AbortController(); before.abort();
    await assert.rejects(host.request('{}', before.signal), {name:'AbortError'}); assert.equal(calls.length, 0);
    const controller = new AbortController();
    const first = host.request('{}', controller.signal), other = host.request('{}');
    controller.abort(); await assert.rejects(first, {name:'AbortError'});
    assert.deepEqual(cancels, [calls[0]]);
    pending.get(calls[0]).reject(new Error('late native error'));
    pending.get(calls[1]).resolve('{"result":1}');
    assert.equal(await other, '{"result":1}');
    await new Promise(resolve => setImmediate(resolve));
});

test('successful or failed operations detach abort handlers and never retry', async () => {
    let calls = 0, cancels = 0;
    const controller = new AbortController();
    const host = createArtemisNativeRpcHost({rawRpcRequest() { calls++; if (calls === 1) return '{}'; throw new Error('lost response'); }, cancelRawRpcRequest() { cancels++; }});
    assert.equal(await host.request('{}', controller.signal), '{}');
    await assert.rejects(host.request('{}', controller.signal), /lost response/);
    controller.abort(); assert.equal(calls, 2); assert.equal(cancels, 0);
});

test('missing bridge and non-text responses fail explicitly', async () => {
    assert.throws(() => createArtemisNativeRpcHost({}), /unavailable/);
    let calls = 0;
    const host = createArtemisNativeRpcHost({rawRpcRequest() { calls++; return {result:1}; }, cancelRawRpcRequest() {}});
    await assert.rejects(host.request({}), TypeError); assert.equal(calls, 0);
    await assert.rejects(host.request('{}'), /Invalid native raw RPC response/); assert.equal(calls, 1);
});

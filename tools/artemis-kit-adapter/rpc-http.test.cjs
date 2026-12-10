const test = require('node:test');
const assert = require('node:assert/strict');
const { createArtemisFetchRpcHost, ArtemisRpcHttpError, ArtemisKitRpcProtocolError } = require('./kit-rpc-core.js');
const endpoint = 'https://rpc.example.test/';
const encoder = new TextEncoder();

test('HTTP host preserves exact UTF-8 and does not follow redirects or include ambient credentials', async () => {
    const body = '{"id":"λ","value":18446744073709551615}';
    const bytes = encoder.encode(body);
    let calls = 0;
    const host = createArtemisFetchRpcHost(endpoint, { headers: { 'x-client': 'artemis' }, fetch: async (url, init) => {
        calls++;
        assert.equal(url, endpoint); assert.equal(init.method, 'POST');
        assert.equal(init.redirect, 'error'); assert.equal(init.credentials, 'omit'); assert.equal(init.cache, 'no-store');
        assert.equal(init.headers.get('content-type'), 'application/json'); assert.equal(init.headers.get('x-client'), 'artemis');
        assert.deepEqual(init.body, bytes);
        return new Response(new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(Uint8Array.of(b)); c.close(); } }));
    } });
    assert.equal(await host.request(body), body); assert.equal(calls, 1);
});

test('HTTP host bounds decoded stream bytes, cancels oversized bodies and rejects malformed UTF-8', async () => {
    let calls = 0, cancelled = false;
    const host = createArtemisFetchRpcHost(endpoint, { maxRequestBytes: 4, maxResponseBytes: 4, fetch: async () => {
        calls++; return new Response(new ReadableStream({ start(c) { c.enqueue(encoder.encode('λ')); c.enqueue(encoder.encode('λλ')); }, cancel() { cancelled = true; } }));
    } });
    await assert.rejects(host.request('λλλ'), ArtemisKitRpcProtocolError); assert.equal(calls, 0);
    await assert.rejects(host.request('{}'), ArtemisKitRpcProtocolError); assert.equal(calls, 1); assert.equal(cancelled, true);
    const bad = createArtemisFetchRpcHost(endpoint, { fetch: async () => new Response(Uint8Array.of(0xc3, 0x28)) });
    await assert.rejects(bad.request('{}'), TypeError);
});

test('HTTP host rejects status failures, pre-aborts, and lost responses without application replay', async () => {
    let calls = 0;
    const host = createArtemisFetchRpcHost(endpoint, { fetch: async (_url, init) => {
        calls++; assert.equal(init.redirect, 'error'); return new Response('unavailable', { status: 503 });
    } });
    const controller = new AbortController(); controller.abort();
    await assert.rejects(host.request('{}', controller.signal), { name: 'AbortError' }); assert.equal(calls, 0);
    await assert.rejects(host.request('{}'), error => error instanceof ArtemisRpcHttpError && error.status === 503); assert.equal(calls, 1);
    const lost = createArtemisFetchRpcHost(endpoint, { fetch: async () => { calls++; throw new Error('lost response'); } });
    await assert.rejects(lost.request('{}'), /lost response/); assert.equal(calls, 2);
    for (const url of ['file:///tmp/rpc', 'https://user:pass@rpc.example.test/', endpoint + '#fragment']) assert.throws(() => createArtemisFetchRpcHost(url), TypeError);
});

test('HTTP host passes cancellation to the underlying fetch and discards a late response', async () => {
    const controller = new AbortController(); let cancelled = false;
    const host = createArtemisFetchRpcHost(endpoint, { fetch: async (_url, init) => {
        assert.equal(init.signal, controller.signal); controller.abort();
        return new Response(new ReadableStream({ cancel() { cancelled = true; } }));
    } });
    await assert.rejects(host.request('{}', controller.signal), { name: 'AbortError' }); assert.equal(cancelled, true);
});

test('actual Fetch HTTP exchange and redirect rejection over loopback', async () => {
    const { createServer } = require('node:http');
    let received = 0, redirected = 0;
    const server = createServer(async (req, res) => {
        if (req.url === '/redirect') {
            received++; res.writeHead(307, { location: '/target' }); res.end(); return;
        }
        if (req.url === '/target') { redirected++; res.end('{}'); return; }
        received++;
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString('utf8');
        if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') {
            res.writeHead(400); res.end(); return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(raw);
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    try {
        const url = 'http://127.0.0.1:' + server.address().port;
        const payload = '{"jsonrpc":"2.0","id":"λ","params":[18446744073709551615]}';
        assert.equal(await createArtemisFetchRpcHost(url).request(payload), payload);
        await assert.rejects(createArtemisFetchRpcHost(url + '/redirect').request(payload));
        assert.equal(received, 2);
        assert.equal(redirected, 0);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
});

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

// What a fetch without response streams returns, as React Native's does: no body, and the text on request.
const plain = (text, more = {}) => ({ ok: true, status: 200, url: endpoint, headers: new Headers(), text: async () => text, ...more });

test('a response without a stream is read as the platform\'s text, within the byte budget', async () => {
    const body = '{"id":"λ","value":18446744073709551615}';
    let sent;
    const host = createArtemisFetchRpcHost(endpoint, { fetch: async (url, init) => { sent = { url, init }; return plain(body); } });
    assert.equal(await host.request(body), body);
    assert.equal(sent.url, endpoint); assert.deepEqual(sent.init.body, encoder.encode(body));
    // The budget is in bytes, and the text is measured in bytes: two, three and four byte characters at the edge.
    const limited = text => createArtemisFetchRpcHost(endpoint, { maxResponseBytes: 8, fetch: async () => plain(text) }).request('{}');
    const first = code => String.fromCharCode(code);
    for (const half of [first(0xd800), first(0xdfff)]) {
        assert.equal(await limited(half + '12345'), half + '12345');
        await assert.rejects(limited(half + '123456'), /exceeds byte bound/);
    }
    for (const text of ['', '12345678', 'λλλλ', '€€ab', '😀😀', 'aλ€', '\x7f'.repeat(8), first(0x80).repeat(4), first(0x7ff).repeat(4), first(0x800) + first(0xffff) + 'ab']) {
        assert.equal(await limited(text), text);
    }
    for (const text of ['123456789', 'λλλλa', '€€€', '€€abc', '😀😀a', 'λ😀€', '\x7f'.repeat(9), first(0x80).repeat(4) + 'a', first(0x800).repeat(3), first(0xffff).repeat(3)]) {
        await assert.rejects(limited(text), error => error instanceof ArtemisKitRpcProtocolError && /exceeds byte bound/.test(error.message), text);
    }
    // A declared length over the budget is refused before the text is asked for.
    let asked = 0;
    const declared = length => createArtemisFetchRpcHost(endpoint, { maxResponseBytes: 8, fetch: async () =>
        plain('{}', { headers: new Headers({ 'content-length': String(length) }), text: async () => { asked++; return '{}'; } }) }).request('{}');
    await assert.rejects(declared(9), /exceeds byte bound/); assert.equal(asked, 0);
    assert.equal(await declared(8), '{}'); assert.equal(asked, 1);
    // A body that is not a stream, and a response with no headers, are read the same way.
    for (const more of [{ body: {} }, { body: { getReader: true } }, { headers: undefined }, { headers: {} }]) {
        assert.equal(await createArtemisFetchRpcHost(endpoint, { fetch: async () => plain('{"ok":1}', more) }).request('{}'), '{"ok":1}');
    }
    // A response that offers neither a stream nor text, or text that is not a string, is not a response.
    for (const more of [{ text: undefined }, { text: async () => new Uint8Array(2) }, { text: async () => undefined }]) {
        await assert.rejects(createArtemisFetchRpcHost(endpoint, { fetch: async () => plain('{}', more) }).request('{}'), ArtemisKitRpcProtocolError);
    }
    // Leaving while the platform is still producing the text stops the request with the caller's reason.
    const controller = new AbortController(), reason = new Error('left');
    const slow = createArtemisFetchRpcHost(endpoint, { fetch: async () => plain('{}', { text: async () => { controller.abort(reason); return '{}'; } }) });
    await assert.rejects(slow.request('{}', controller.signal), error => error === reason);
    // A status failure is reported as one whether the body is absent, cannot be cancelled, or fails to cancel.
    let released = 0;
    for (const responseBody of [undefined, null, {}, { cancel() { released++; throw new Error('closed'); } }, { cancel: async () => { released++; throw new Error('closed'); } },
        { cancel() { released++; } }]) {
        const failing = createArtemisFetchRpcHost(endpoint, { fetch: async () => plain('busy', { ok: false, status: 429, body: responseBody }) });
        await assert.rejects(failing.request('{}'), error => error instanceof ArtemisRpcHttpError && error.status === 429);
    }
    assert.equal(released, 3);
});

test('a response from another origin is not used, and the same origin in another spelling is', async () => {
    const ask = async (from, url, more = {}) => {
        let asked = 0;
        const host = createArtemisFetchRpcHost(from, { fetch: async () => plain('{}', { url, text: async () => { asked++; return '{}'; }, ...more }) });
        try { return [await host.request('{}'), asked]; } catch (error) { return [error.name + ': ' + error.message, asked]; }
    };
    const refused = ['ArtemisKitRpcProtocolError: Expected a non-redirected RPC response', 0];
    for (const url of ['https://rpc.example.test/', 'https://rpc.example.test', 'https://rpc.example.test:443/other?x=1', 'HTTPS://RPC.Example.Test/', 'https://rpc.example.test:0443/', '']) {
        assert.deepEqual(await ask('https://RPC.example.test', url), ['{}', 1], url);
    }
    for (const url of ['https://evil.example/', 'http://rpc.example.test/', 'https://rpc.example.test:8443/', 'https://rpc.example.test.evil.example/',
        'https://rpc.example.test@evil.example/', 'https://user@rpc.example.test/', 'https://evil.example/https://rpc.example.test/', 'about:blank', '//rpc.example.test/',
        'https://rpc.example.test:x/', 'http://rpc.example.test:443/', 'view-source:https://rpc.example.test/', 'evil.example/?https://rpc.example.test/']) {
        assert.deepEqual(await ask('https://rpc.example.test/', url), refused, url);
    }
    assert.deepEqual(await ask('http://rpc.example.test:80/', 'http://rpc.example.test/'), ['{}', 1]);
    assert.deepEqual(await ask('http://rpc.example.test/', 'http://rpc.example.test:443/'), refused);
    assert.deepEqual(await ask('http://[::1]:8899', 'http://[::1]:8899/'), ['{}', 1]);
    assert.deepEqual(await ask('http://[::1]:8899', 'http://[::1]:8898/'), refused);
    assert.deepEqual(await ask('http://[::1]:8899', 'http://[::2]:8899/'), refused);
    // A platform that reports the redirect is believed, whatever address it gives, and a refused status is not read.
    assert.deepEqual(await ask(endpoint, endpoint, { redirected: true }), refused);
    assert.deepEqual(await ask(endpoint, 'https://evil.example/', { ok: false, status: 500 }), refused);
    // Its body is released, not left open.
    let released = 0;
    assert.deepEqual(await ask(endpoint, 'https://evil.example/', { body: { cancel: async () => { released++; } } }), refused);
    assert.equal(released, 1);
});

test('the endpoint is checked the same way whatever URL class the platform has', async () => {
    const vm = require('node:vm');
    const source = require('node:fs').readFileSync(require('node:path').join(__dirname, 'kit-rpc-core.js'), 'utf8');
    // React Native's URL class keeps the text it is given and adds a slash to a bare origin.
    class TextUrl {
        constructor(text) { this.text = /^[a-z]+:\/\/[^/?#]+$/i.test(text) ? text + '/' : text; }
        get href() { return this.text; }
    }
    const load = globals => {
        const sandbox = { module: { exports: {} }, Headers, TextEncoder, TextDecoder, ...globals };
        vm.runInNewContext(source, sandbox);
        return sandbox.module.exports.createArtemisFetchRpcHost;
    };
    const platforms = { standard: createArtemisFetchRpcHost, textual: load({ URL: TextUrl }), none: load({}) };
    const accepted = ['https://rpc.example.test/', 'https://rpc.example.test', 'http://[::1]:8899', 'https://rpc.example.test/?api-key=a:b@c',
        'https://rpc.example.test/path@x', 'https://rpc.example.test:8443/a/b?c=d&e=f', 'HTTPS://rpc.example.test/x'];
    const refusedEndpoints = ['file:///tmp/rpc', 'ftp://rpc.example.test/', 'rpc.example.test', 'https://', 'https:///path', 'https://:443/', 'https://?x', 'http://#', 'https:/rpc.example.test/',
        'https://user@rpc.example.test/', 'https://user:pass@rpc.example.test/', 'https://:pass@rpc.example.test/', 'https://rpc.example.test/#fragment',
        'https://rpc.example.test#', ' https://rpc.example.test/', 'https://rpc.example.test/ x', 'https://rpc.example.test/\n', 'https://rpc.example.test/\t',
        'view-source:https://rpc.example.test/', 'https://rpc.example.test:x/', 'https://rpc.example.test:1:2/', 'https://rpc.example.test\\@evil.example/', 'https://rpc.example.test/\\', 'https://rpc.example.test/\x7f', 'https://rpc.example.test/\x00'];
    for (const [name, create] of Object.entries(platforms)) {
        for (const url of accepted) {
            let sent;
            const host = create(url, { fetch: async address => { sent = address; return plain('{}', { url: address }); } });
            assert.equal(await host.request('{}'), '{}', name + ' ' + url);
            // Without a URL class the address is sent as written; with one, as that class spells it.
            assert.equal(sent, name === 'standard' ? new URL(url).href : name === 'textual' ? new TextUrl(url).href : url, name + ' ' + url);
        }
        for (const url of refusedEndpoints) {
            let error;
            try { create(url, { fetch: async () => plain('{}') }); } catch (thrown) { error = thrown; }
            assert.equal(error?.name, 'TypeError', name + ' ' + JSON.stringify(url));
            assert.match(error.message, /without credentials or fragment/);
        }
    }
});

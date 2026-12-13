import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { address, createSolanaRpc, createSolanaRpcFromTransport, isSolanaError, SOLANA_ERROR__JSON_RPC__METHOD_NOT_FOUND, SOLANA_ERROR__RPC__INTEGER_OVERFLOW } from '@solana/kit';
import { createArtemisKitRpcTransport, createArtemisFetchRpcHost, ArtemisKitRpcProtocolError } from '@selenus/artemis-kit-adapter/rpc';
import { artemisRpcJsonCodec as codec } from '@selenus/artemis-kit-adapter/json';
import { createArtemisNativeRpcHost } from './native-raw-rpc.cjs';

const account = address('11111111111111111111111111111111');
const maximum = 18446744073709551615n;
// Kit refuses to send a request integer above Number.MAX_SAFE_INTEGER, so the
// floor a caller asks for stays at that bound. Responses carry larger values.
const floor = 9007199254740991n;
const unsafe = 9007199254740993n;
const balance = { context: { slot: unsafe }, value: maximum };

test('actual Kit transformer parity against its default transport on a common HTTP fixture', async () => {
    const requests = [];
    const server = createServer(async (req, res) => {
        try {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const raw = Buffer.concat(chunks).toString('utf8');
            const request = codec.fromJson(raw);
            requests.push(request);
            const reply = { jsonrpc: '2.0', id: request.id, result: balance };
            res.setHeader('Content-Type', 'application/json');
            res.end(codec.toJson(reply));
        } catch {
            res.writeHead(500); res.end();
        }
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    try {
        const endpoint = 'http://127.0.0.1:' + server.address().port;
        const upstream = createSolanaRpc(endpoint);
        const transport = createArtemisKitRpcTransport(createArtemisFetchRpcHost(endpoint), codec);
        const artemis = createSolanaRpcFromTransport(transport);
        const config = { commitment: 'confirmed', minContextSlot: floor };
        assert.deepEqual(await upstream.getBalance(account, config).send(), balance);
        assert.deepEqual(await artemis.getBalance(account, config).send(), balance);
        assert.equal(requests.length, 2);
        const [first, second] = requests.map(({id, ...rest}) => rest);
        assert.deepEqual(first, second);
        assert.equal(second.params[1].minContextSlot, floor);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
});

test('actual Kit consumes the injected native host contract and retains error semantics', async () => {
    const requests = [];
    let mode = 'success';
    const bridge = {
        async rawRpcRequest(handle, body) {
            const request = codec.fromJson(body);
            requests.push({handle, request});
            if (mode === 'error') return codec.toJson({jsonrpc:'2.0', id:request.id, error:{code:-32601n,message:'Method not found'}});
            if (mode === 'mismatch') return codec.toJson({jsonrpc:'2.0', id:'wrong', result:balance});
            return codec.toJson({jsonrpc:'2.0', id:request.id, result:balance});
        },
        cancelRawRpcRequest() { assert.fail('unexpected cancellation'); }
    };
    const rpc = createSolanaRpcFromTransport(createArtemisKitRpcTransport(createArtemisNativeRpcHost(bridge), codec));
    assert.deepEqual(await rpc.getBalance(account, {minContextSlot:floor}).send(), balance);
    mode = 'error';
    await assert.rejects(rpc.getBalance(account).send(), err => isSolanaError(err, SOLANA_ERROR__JSON_RPC__METHOD_NOT_FOUND));
    mode = 'mismatch';
    await assert.rejects(rpc.getBalance(account).send(), ArtemisKitRpcProtocolError);
    assert.equal(new Set(requests.map(r => r.handle)).size, 3);
});

test('actual Kit rejects an unsafe request integer before either transport is reached', async () => {
    let calls = 0;
    const host = { async request() { calls++; return '{}'; } };
    const rpc = createSolanaRpcFromTransport(createArtemisKitRpcTransport(host, codec));
    await assert.rejects(async () => rpc.getBalance(account, {minContextSlot: unsafe}).send(),
        err => isSolanaError(err, SOLANA_ERROR__RPC__INTEGER_OVERFLOW));
    assert.equal(calls, 0);
});

// Opt-in: needs network access. Compares answers that do not change between two
// requests, so a difference is a transport difference and not cluster progress.
const live = process.env.ARTEMIS_DEVNET_LIVE === '1' || !!process.env.ARTEMIS_DEVNET_RPC;
test('a live validator answers Kit identically through the Artemis transport', { skip: !live }, async () => {
    const endpoint = process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com';
    const upstream = createSolanaRpc(endpoint);
    const artemis = createSolanaRpcFromTransport(createArtemisKitRpcTransport(createArtemisFetchRpcHost(endpoint), codec));
    const rent = address('SysvarRent111111111111111111111111111111111');
    const finalized = { commitment: 'finalized' };

    assert.equal(await artemis.getGenesisHash().send(), await upstream.getGenesisHash().send());
    assert.deepEqual(await artemis.getEpochSchedule().send(), await upstream.getEpochSchedule().send());
    assert.equal(await artemis.getMinimumBalanceForRentExemption(82n, finalized).send(),
        await upstream.getMinimumBalanceForRentExemption(82n, finalized).send());

    const read = rpc => rpc.getAccountInfo(rent, { ...finalized, encoding: 'base64' }).send();
    const [ours, theirs] = [await read(artemis), await read(upstream)];
    assert.deepEqual(ours.value, theirs.value);
    assert.equal(typeof ours.value.lamports, 'bigint');
    assert.equal(typeof ours.context.slot, 'bigint');

    await assert.rejects(artemis.getAccountInfo(rent, { minContextSlot: 9007199254740991n }).send(),
        err => isSolanaError(err) && err.context.__code === -32016);
});

import { getBase16Codec, getBase64Codec, addCodecSizePrefix, getU32Codec } from '@solana/kit';
import { createArtemisTextCodec } from '@selenus/artemis-kit-adapter/text';

test('actual Kit composes the independent text codec and matches canonical input vectors', () => {
    for (const [format, upstream] of [['hex',getBase16Codec()],['base64',getBase64Codec()]]) {
        const independent=createArtemisTextCodec(format);
        const wrapped=addCodecSizePrefix(independent,getU32Codec());
        const reference=addCodecSizePrefix(upstream,getU32Codec());
        let state=0x73d2c48f;
        for(let n=0;n<=256;n++) {
            const bytes=Uint8Array.from({length:n},()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state>>>24;});
            const text=Buffer.from(bytes).toString(format);
            assert.deepEqual(independent.encode(text),Uint8Array.from(upstream.encode(text)));
            assert.equal(independent.decode(bytes),upstream.decode(bytes));
            assert.deepEqual(wrapped.encode(text),Uint8Array.from(reference.encode(text)));
            assert.equal(wrapped.decode(reference.encode(text)),text);
        }
    }
    const odd=createArtemisTextCodec('hex',{oddHex:'low-nibble'});
    assert.deepEqual(odd.encode('abc'),Uint8Array.from(getBase16Codec().encode('abc')));
    assert.throws(()=>createArtemisTextCodec('base64').encode('Zh=='));
    assert.throws(()=>createArtemisTextCodec('hex').encode('abc'));
});

import { getBase58Codec } from '@solana/kit';

test('actual Kit Base58 agrees with the independent codec for keys, signatures and transactions', () => {
    const upstream=getBase58Codec(),independent=createArtemisTextCodec('base58');
    const wrapped=addCodecSizePrefix(independent,getU32Codec()),reference=addCodecSizePrefix(upstream,getU32Codec());
    let state=0x58c0dec5;
    const next=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state>>>24;};
    for(const length of [...Array.from({length:97},(_,i)=>i),128,255,256,1232,4096]) {
        for(let round=0;round<(length>256?2:8);round++) {
            const bytes=Uint8Array.from({length},()=>next()<40?0:next());
            const text=upstream.decode(bytes);
            assert.equal(independent.decode(bytes),text);
            assert.deepEqual(independent.encode(text),Uint8Array.from(upstream.encode(text)));
            assert.deepEqual(wrapped.encode(text),Uint8Array.from(reference.encode(text)));
            assert.equal(wrapped.decode(reference.encode(text)),text);
        }
    }
    assert.equal(independent.decode(independent.encode(account)),account);
    for(const invalid of ['0','O','I','l','3 3']) {
        assert.throws(()=>upstream.encode(invalid));
        assert.throws(()=>independent.encode(invalid));
    }
});

import { createArtemisRpcTransport } from '@selenus/artemis-kit-adapter/rpc';
import { createArtemisV1CapabilityReader } from '@selenus/artemis-kit-adapter/v1';
import { createArtemisSubscriptionSession, createArtemisSubscriptionPool, watchArtemisFinalizedAccount, createArtemisWebSocketHost, openArtemisWebSocketHost } from '@selenus/artemis-kit-adapter/realtime';

// Opt-in. Gate addresses on real clusters can be funded System accounts that
// the Feature program does not own yet; fixtures alone never showed that state.
test('a live cluster yields V1 limits from its finalized feature accounts', { skip: !live }, async () => {
    const endpoint = process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com';
    const genesisHash = await createSolanaRpc(endpoint).getGenesisHash().send();
    const transport = createArtemisRpcTransport(createArtemisFetchRpcHost(endpoint), codec);
    const base64 = createArtemisTextCodec('base64', { maxBytes: 9 });
    const reader = createArtemisV1CapabilityReader(transport, base64.encode, { genesisHash, sourceId: 'live' });
    const snapshot = await reader.refresh();
    assert.equal(typeof snapshot.observedSlot, 'bigint');
    const policy = snapshot.policyAt({ genesisHash, sourceId: 'live', slot: snapshot.observedSlot });
    assert.equal(policy.supported, snapshot.activatedAt.v1 !== null && snapshot.activatedAt.v1 <= snapshot.observedSlot);
    if (policy.supported) {
        assert.equal(policy.limits.maxTransactionSize, 4096);
        assert.ok([64, 96, 128].includes(policy.limits.maxAccounts));
    }
    await assert.rejects(createArtemisV1CapabilityReader(transport, base64.encode,
        { genesisHash: '11111111111111111111111111111111', sourceId: 'live' }).refresh(), RangeError);
});

test('a live cluster streams lossless notifications through one coalesced subscription', { skip: !live }, async () => {
    const endpoint = process.env.ARTEMIS_DEVNET_WS ||
        (process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com').replace(/^http/, 'ws');
    const socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', () => reject(new Error('WebSocket connection failed')), { once: true });
    });
    const session = createArtemisSubscriptionSession(createArtemisWebSocketHost(socket), codec);
    try {
        const [first, second] = [session.subscribe('slotSubscribe'), session.subscribe('slotSubscribe')];
        const clock = session.subscribe('accountSubscribe',
            ['SysvarC1ock11111111111111111111111111111111', { commitment: 'confirmed', encoding: 'base64' }]);
        const [a, b, shared] = [await first.next(), await first.next(), await second.next()];
        assert.equal(typeof a.value.slot, 'bigint');
        assert.ok(b.value.slot > a.value.slot);
        // Both leases read the same decoded notification, not two copies.
        assert.equal(shared.value, a.value);
        assert.ok(Object.isFrozen(a.value));
        const account = (await clock.next()).value;
        assert.equal(typeof account.context.slot, 'bigint');
        assert.equal(typeof account.value.lamports, 'bigint');
        assert.equal(account.value.owner, 'Sysvar1111111111111111111111111111111111111');
        assert.equal(session.stats().requestsSent, 2);
        first.close(); second.close(); clock.close();
        for (let i = 0; i < 100 && session.stats().groups; i++) await new Promise(resolve => setTimeout(resolve, 100));
        assert.deepEqual([session.stats().groups, session.stats().remoteSubscriptions, session.stats().leases], [0, 0, 0]);
        assert.equal(session.stats().requestsSent, 4);
    } finally {
        session.close();
    }
});

import { createSolanaRpcSubscriptions, createSolanaRpcSubscriptionsFromTransport } from '@solana/kit';
import { createArtemisKitSubscriptionsTransport, ArtemisSubscriptionGapError } from '@selenus/artemis-kit-adapter/realtime';

function scriptedHost() {
    let receiver; const sent = [];
    const host = { send(text) { sent.push(codec.fromJson(text)); }, listen(r) { receiver = r; return () => {}; }, close() {} };
    return { sent, host, raw: value => receiver.message(codec.toJson(value)), end: () => receiver.end() };
}
function scriptedSession() {
    const fixture = scriptedHost();
    return { ...fixture, session: createArtemisSubscriptionSession(fixture.host, codec) };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

test('actual Kit subscriptions run on one Artemis session with its own transformers intact', async () => {
    const clock = address('SysvarC1ock11111111111111111111111111111111');
    const a = scriptedSession();
    const subscriptions = createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(a.session));
    const [one, two] = [new AbortController(), new AbortController()];
    // Kit builds two plans with different key orders; the node sees one registration.
    const first = subscriptions.accountNotifications(clock, { commitment: 'confirmed', encoding: 'base64' }).subscribe({ abortSignal: one.signal });
    const second = subscriptions.accountNotifications(clock, { encoding: 'base64', commitment: 'confirmed' }).subscribe({ abortSignal: two.signal });
    await settle();
    assert.equal(a.sent.length, 1);
    assert.deepEqual([a.sent[0].method, a.sent[0].params], ['accountSubscribe', [clock, { commitment: 'confirmed', encoding: 'base64' }]]);
    a.raw({ jsonrpc: '2.0', id: a.sent[0].id, result: unsafe });
    const iterators = [(await first)[Symbol.asyncIterator](), (await second)[Symbol.asyncIterator]()];
    const reads = iterators.map(iterator => iterator.next());
    const value = { lamports: maximum, data: ['AQ==', 'base64'], owner: account, executable: false, rentEpoch: maximum, space: 1n };
    a.raw({ jsonrpc: '2.0', method: 'accountNotification', params: { subscription: unsafe, result: { context: { slot: unsafe }, value } } });
    for (const read of reads) assert.deepEqual((await read).value, { context: { slot: unsafe }, value });
    one.abort(); await settle();
    assert.equal(a.sent.length, 1);
    two.abort(); await settle();
    assert.deepEqual([a.sent[1].method, a.sent[1].params], ['accountUnsubscribe', [unsafe]]);

    const b = scriptedSession();
    const refused = createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(b.session))
        .slotNotifications().subscribe({ abortSignal: new AbortController().signal });
    await settle();
    b.raw({ jsonrpc: '2.0', id: b.sent[0].id, error: { code: -32602, message: 'Invalid params' } });
    await assert.rejects(refused, err => isSolanaError(err) && err.context.__code === -32602);

    const c = scriptedSession();
    const stream = createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(c.session))
        .slotNotifications().subscribe({ abortSignal: new AbortController().signal });
    await settle();
    c.raw({ jsonrpc: '2.0', id: c.sent[0].id, result: 3 });
    const slots = (await stream)[Symbol.asyncIterator]();
    const next = slots.next();
    c.raw({ jsonrpc: '2.0', method: 'slotNotification', params: { subscription: 3, result: { slot: 5, parent: 4, root: 1 } } });
    assert.deepEqual((await next).value, { slot: 5n, parent: 4n, root: 1n });
    // A dropped connection is a thrown gap, never a silent end of iteration.
    const afterDrop = slots.next();
    c.end();
    await assert.rejects(afterDrop, err => err instanceof ArtemisSubscriptionGapError && err.reason === 'disconnected');

    const d = scriptedSession(), early = new AbortController();
    const abandoned = createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(d.session))
        .slotNotifications().subscribe({ abortSignal: early.signal });
    await settle();
    early.abort(new Error('stop'));
    await assert.rejects(abandoned, /stop/);
    d.raw({ jsonrpc: '2.0', id: d.sent[0].id, result: 4 });
    await settle();
    assert.deepEqual(d.sent.map(request => request.method), ['slotSubscribe', 'slotUnsubscribe']);
    assert.equal(d.session.stats().leases, 0);
    for (const { session } of [a, b, c, d]) session.close();
});

test('a live cluster gives Kit the same slot notifications through the Artemis session', { skip: !live }, async () => {
    const endpoint = process.env.ARTEMIS_DEVNET_WS ||
        (process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com').replace(/^http/, 'ws');
    const socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', () => reject(new Error('WebSocket connection failed')), { once: true });
    });
    const session = createArtemisSubscriptionSession(createArtemisWebSocketHost(socket), codec);
    const stop = new AbortController();
    try {
        const ours = createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(session));
        const theirs = createSolanaRpcSubscriptions(endpoint);
        const collect = async rpc => {
            const seen = new Map();
            for await (const event of await rpc.slotNotifications().subscribe({ abortSignal: stop.signal })) {
                seen.set(event.slot, event);
                if (seen.size === 8) break;
            }
            return seen;
        };
        const [a, b] = await Promise.all([collect(ours), collect(theirs)]);
        const common = [...a.keys()].filter(slot => b.has(slot));
        assert.ok(common.length >= 3, 'both connections observed overlapping slots');
        for (const slot of common) {
            assert.equal(typeof slot, 'bigint');
            assert.deepEqual(a.get(slot), b.get(slot));
        }
    } finally {
        stop.abort();
        session.close();
    }
});

import { signature } from '@solana/kit';

test('actual Kit signature confirmation and reactive stores run on the Artemis session', async () => {
    const a = scriptedSession();
    const subscriptions = createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(a.session));
    const stop = new AbortController();
    const pending = subscriptions.signatureNotifications(signature('5'.repeat(88)), { commitment: 'confirmed' })
        .subscribe({ abortSignal: stop.signal });
    await settle();
    assert.equal(a.sent[0].method, 'signatureSubscribe');
    a.raw({ jsonrpc: '2.0', id: a.sent[0].id, result: 77 });
    const confirmations = (await pending)[Symbol.asyncIterator]();
    const confirmed = confirmations.next();
    a.raw({ jsonrpc: '2.0', method: 'signatureNotification', params: { subscription: 77, result: { context: { slot: 9 }, value: { err: null } } } });
    assert.deepEqual((await confirmed).value, { context: { slot: 9n }, value: { err: null } });
    stop.abort(); await settle();
    // The node drops a signature subscription once it has fired; no unsubscribe is owed.
    assert.deepEqual(a.sent.map(request => request.method), ['signatureSubscribe']);
    assert.deepEqual([a.session.stats().groups, a.session.stats().leases], [0, 0]);

    const b = scriptedSession();
    const store = createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(b.session))
        .slotNotifications().reactiveStore();
    let changes = 0;
    store.subscribe(() => { changes++; });
    store.connect();
    await settle();
    assert.equal(store.getState().status, 'loading');
    b.raw({ jsonrpc: '2.0', id: b.sent[0].id, result: 5 }); await settle();
    b.raw({ jsonrpc: '2.0', method: 'slotNotification', params: { subscription: 5, result: { slot: 8, parent: 7, root: 1 } } }); await settle();
    assert.deepEqual([store.getState().status, store.getState().data], ['loaded', { slot: 8n, parent: 7n, root: 1n }]);
    b.end(); await settle();
    assert.equal(store.getState().status, 'error');
    assert.ok(store.getState().error instanceof ArtemisSubscriptionGapError);
    assert.ok(changes >= 2);
    assert.equal(b.session.stats().leases, 0);
    a.session.close(); b.session.close();
});

test('actual Kit plans share pooled registrations and isolate a dropped connection', async t => {
    const hosts = [];
    const pool = createArtemisSubscriptionPool(async () => {
        const fixture = scriptedHost();
        hosts.push(fixture);
        return fixture.host;
    }, codec, { maxGroups: 1, maxConnections: 2, idleTimeoutMs: 0 });
    const subscriptions = createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(pool));
    const [first, second, third] = [new AbortController(), new AbortController(), new AbortController()];
    t.after(() => {
        first.abort();
        second.abort();
        third.abort();
        pool.close();
    });
    const a = subscriptions.slotNotifications().subscribe({ abortSignal: first.signal });
    const b = subscriptions.rootNotifications().subscribe({ abortSignal: second.signal });
    const c = subscriptions.slotNotifications().subscribe({ abortSignal: third.signal });
    await settle();
    assert.equal(hosts.length, 2);
    assert.equal(pool.stats().leases, 3);
    const refused = new AbortController();
    await assert.rejects(
        subscriptions.accountNotifications(account, { encoding: 'base64' }).subscribe({ abortSignal: refused.signal }),
        /pool capacity/
    );
    refused.abort();
    await settle();
    assert.equal(hosts.length, 2);
    for (const peer of hosts) {
        assert.equal(peer.sent.length, 1);
        peer.raw({ jsonrpc: '2.0', id: peer.sent[0].id, result: unsafe });
    }
    const [slots, roots, alsoSlots] = (await Promise.all([a, b, c])).map(stream => stream[Symbol.asyncIterator]());
    const slotHost = hosts.find(peer => peer.sent[0].method === 'slotSubscribe');
    const rootHost = hosts.find(peer => peer.sent[0].method === 'rootSubscribe');
    const reads = [slots.next(), alsoSlots.next()];
    const result = { slot: unsafe, parent: unsafe - 1n, root: 10n };
    slotHost.raw({ jsonrpc: '2.0', method: 'slotNotification', params: { subscription: unsafe, result } });
    for (const read of reads) assert.deepEqual((await read).value, result);
    first.abort();
    await settle();
    assert.equal(slotHost.sent.length, 1);
    const dropped = alsoSlots.next();
    slotHost.end();
    await assert.rejects(dropped, error => error instanceof ArtemisSubscriptionGapError && error.reason === 'disconnected');
    const next = roots.next();
    rootHost.raw({ jsonrpc: '2.0', method: 'rootNotification', params: { subscription: unsafe, result: maximum } });
    assert.equal((await next).value, maximum);
    assert.equal(hosts.length, 2);
    assert.equal(pool.stats().connections, 1);
    second.abort();
    await settle();
    assert.deepEqual(rootHost.sent.map(request => request.method), ['rootSubscribe', 'rootUnsubscribe']);
    rootHost.raw({ jsonrpc: '2.0', id: rootHost.sent[1].id, result: true });
    assert.equal(pool.stats().connections, 0);
});

test('a live pool shares slots and retires two independent WebSockets', { skip: !live }, async () => {
    const endpoint = process.env.ARTEMIS_DEVNET_WS ||
        (process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com').replace(/^http/, 'ws');
    const pool = createArtemisSubscriptionPool(
        signal => openArtemisWebSocketHost(new WebSocket(endpoint), signal),
        codec, { maxConnections: 2, maxGroups: 1, idleTimeoutMs: 0 }
    );
    const signal = AbortSignal.timeout(20000);
    try {
        const slots = pool.subscribe('slotSubscribe', [], { signal });
        const roots = pool.subscribe('rootSubscribe', [], { signal });
        const duplicate = pool.subscribe('slotSubscribe', [], { signal });
        const [a, b, shared] = await Promise.all([slots.next(), roots.next(), duplicate.next()]);
        assert.equal(typeof a.value.slot, 'bigint');
        assert.equal(typeof b.value, 'bigint');
        assert.equal(shared.value, a.value);
        assert.equal(pool.stats().connections, 2);
        assert.equal(pool.stats().requestsSent, 2);
        slots.close();
        duplicate.close();
        roots.close();
        for (let i = 0; i < 100 && pool.stats().connections; i++) await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(pool.stats().connections, 0);
        assert.equal(pool.stats().requestsSent, 4);
    } finally {
        pool.close();
    }
});

test('an idle devnet account subscription receives a correlated heartbeat reply', { skip: !live }, async () => {
    const endpoint = process.env.ARTEMIS_DEVNET_WS ||
        (process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com').replace(/^http/, 'ws');
    const pool = createArtemisSubscriptionPool(
        signal => openArtemisWebSocketHost(new WebSocket(endpoint), signal),
        codec, { heartbeatIntervalMs: 500, requestTimeoutMs: 8000 }
    );
    try {
        const lease = pool.subscribe('accountSubscribe', [
            'SysvarRent111111111111111111111111111111111', { commitment: 'finalized', encoding: 'base64' }
        ]);
        await lease.ready();
        for (let i = 0; i < 100; i++) {
            const stats = pool.stats();
            if (stats.requestsSent >= 2 && stats.pendingRequests === 0) break;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        await lease.ready();
        assert.ok(pool.stats().requestsSent >= 2);
        assert.equal(pool.stats().pendingRequests, 0);
        assert.equal(pool.stats().remoteSubscriptions, 1);
    } finally {
        pool.close();
    }
});

test('a finalized clock watch refreshes its snapshot after a live WebSocket closes', { skip: !live }, async () => {
    const rpc = process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com';
    const endpoint = process.env.ARTEMIS_DEVNET_WS || rpc.replace(/^http/, 'ws');
    const transport = createArtemisRpcTransport(createArtemisFetchRpcHost(rpc), codec);
    const sockets = [];
    const pool = createArtemisSubscriptionPool(signal => {
        const socket = new WebSocket(endpoint);
        sockets.push(socket);
        return openArtemisWebSocketHost(socket, signal);
    }, codec, { maxConnections: 1, idleTimeoutMs: 0 });
    const signal = AbortSignal.timeout(30000);
    const watch = watchArtemisFinalizedAccount(pool, transport, 'SysvarC1ock11111111111111111111111111111111',
        { signal, maxReconnects: 1 });
    try {
        const initial = (await watch.next()).value;
        assert.equal(initial.kind, 'snapshot');
        assert.equal(initial.value.owner, 'Sysvar1111111111111111111111111111111111111');
        const update = (await watch.next()).value;
        assert.equal(update.kind, 'update');
        assert.ok(update.slot > initial.slot);
        const socket = sockets[0];
        const closed = new Promise((resolve, reject) => {
            socket.addEventListener('close', resolve, { once: true });
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
        socket.close();
        await closed;
        const gap = (await watch.next()).value;
        assert.equal(gap.kind, 'gap');
        assert.equal(gap.reason, 'disconnected');
        assert.equal(gap.slot, update.slot);
        const recovered = (await watch.next()).value;
        assert.equal(recovered.kind, 'snapshot');
        assert.ok(recovered.slot >= update.slot);
        assert.equal(recovered.value.owner, initial.value.owner);
        assert.equal(sockets.length, 2);
        assert.equal(pool.stats().leases, 1);
    } finally {
        await watch.return();
        pool.close();
    }
});

test('one Kit publisher serves 64 leases while aborts and admission stay per reader', async t => {
    const peer = scriptedHost();
    const session = createArtemisSubscriptionSession(peer.host, codec, { maxLeases: 64 });
    const transport = createArtemisKitSubscriptionsTransport(session);
    let executions = 0;
    const rpc = createSolanaRpcSubscriptionsFromTransport(config => transport({
        ...config, execute(args) { executions++; return config.execute(args); }
    }));
    const stops = Array.from({ length: 65 }, () => new AbortController());
    t.after(() => {
        for (const stop of stops) stop.abort();
        session.close();
    });
    const subscribe = stop => rpc.slotNotifications().subscribe({ abortSignal: stop.signal });
    const pending = stops.slice(0, 64).map(subscribe);
    assert.equal(session.stats().leases, 64);
    await assert.rejects(subscribe(stops[64]), /lease limit/);
    stops[0].abort(new Error('cancel first'));
    await assert.rejects(pending.shift(), /cancel first/);
    assert.equal(session.stats().leases, 63);
    peer.raw({ jsonrpc: '2.0', id: peer.sent[0].id, result: 9 });
    const readers = (await Promise.all(pending)).map(stream => stream[Symbol.asyncIterator]());
    const send = slot => peer.raw({ jsonrpc: '2.0', method: 'slotNotification',
        params: { subscription: 9, result: { slot, parent: slot - 1n, root: 1n } } });
    const reads = readers.map(reader => reader.next());
    send(unsafe);
    for (const read of reads) assert.equal((await read).value.slot, unsafe);
    const late = (await subscribe(stops[64]))[Symbol.asyncIterator]();
    assert.equal(executions, 1);
    assert.equal(peer.sent.length, 1);
    const next = late.next();
    send(unsafe + 1n);
    assert.equal((await next).value.slot, unsafe + 1n);
    for (const stop of stops.slice(1, 64)) stop.abort();
    assert.equal(session.stats().leases, 1);
    assert.equal(peer.sent.length, 1);
    stops[64].abort();
    assert.equal(session.stats().leases, 0);
    assert.equal(peer.sent[1].method, 'slotUnsubscribe');
    peer.raw({ jsonrpc: '2.0', id: peer.sent[1].id, result: true });
    assert.equal(session.stats().groups, 0);
});

test('failed Kit registrations leave the same transport usable on retry', async t => {
    let attempts = 0;
    const peer = scriptedHost();
    const pool = createArtemisSubscriptionPool(async () => {
        if (++attempts === 1) throw new Error('dial failed');
        return peer.host;
    }, codec, { maxConnections: 1 });
    const rpc = createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(pool));
    const controllers = [new AbortController(), new AbortController()];
    const subscribe = () => controllers.map(stop => rpc.slotNotifications().subscribe({ abortSignal: stop.signal }));
    t.after(() => {
        for (const stop of controllers) stop.abort();
        pool.close();
    });
    await Promise.all(subscribe().map(p => assert.rejects(p, e => e.reason === 'transport')));
    assert.equal(pool.stats().connections, 0);
    const refused = subscribe();
    await settle();
    peer.raw({ jsonrpc: '2.0', id: peer.sent[0].id, error: { code: -32602, message: 'Invalid params' } });
    await Promise.all(refused.map(p => assert.rejects(p, e => isSolanaError(e) && e.context.__code === -32602)));
    assert.equal(pool.stats().leases, 0);
    const retry = subscribe();
    peer.raw({ jsonrpc: '2.0', id: peer.sent[1].id, result: 31 });
    const reads = (await Promise.all(retry)).map(stream => stream[Symbol.asyncIterator]().next());
    peer.end();
    await Promise.all(reads.map(p => assert.rejects(p, e => e.reason === 'disconnected')));
    assert.equal(attempts, 2);
    assert.equal(pool.stats().leases, 0);
});

import { getI256Codec, getU256Codec, getF32Codec, getF64Codec, getStructCodec } from '@solana/kit';
import { asArtemisCodec, compileArtemisLayout } from '@selenus/artemis-kit-adapter/binary';

test('wide integers and floats match Kit at every offset in a mixed record', () => {
    const fields = [['delta', 'i256'], ['rate', 'f32'], ['balance', 'u256'], ['limit', 'f64']];
    const reference = getStructCodec([['delta', getI256Codec()], ['rate', getF32Codec()],
        ['balance', getU256Codec()], ['limit', getF64Codec()]]);
    const ours = compileArtemisLayout({ kind: 'struct', fields });
    const mixed = getStructCodec(fields.map(([name, type]) => [name, asArtemisCodec(compileArtemisLayout(type))]));
    let n = (1n << 256n) - 1n;
    for (let i = 0; i < 256; i++) {
        const value = {
            delta: BigInt.asIntN(256, n ^ (1n << 255n)),
            balance: n, rate: [Math.PI, -0, -Infinity, 1e-42][i % 4],
            limit: [Number.MAX_VALUE, Infinity, Number.MIN_VALUE, -0][i % 4]
        };
        const expected = reference.encode(value);
        assert.deepEqual(ours.encode(value), expected);
        assert.deepEqual(mixed.encode(value), expected);
        const bytes = new Uint8Array(i + expected.length);
        bytes.set(expected, i);
        assert.deepEqual(ours.read(bytes, i), reference.read(bytes, i));
        assert.deepEqual(mixed.read(bytes, i), reference.read(bytes, i));
        n = BigInt.asUintN(256, 6364136223846793005n * n + 1442695040888963407n);
    }
});

import { getTransactionEncoder, getTransactionDecoder, getCompiledTransactionMessageDecoder,
    getCompiledTransactionMessageEncoder } from '@solana/kit';
import { compileArtemisLegacy, inspectArtemisLegacyTransaction } from '@selenus/artemis-kit-adapter/legacy';
import { encodeArtemisAddress } from '@selenus/artemis-kit-adapter/address';

test('legacy and V0 inspection agrees with Kit on exact signed bytes, roles and lookup order', () => {
    const key = n => new Uint8Array(32).fill(n);
    const meta = (n, isSigner, isWritable) => ({ publicKey: key(n), isSigner, isWritable });
    const accounts = [meta(2, true, false), meta(3, false, false), meta(4, false, true),
        meta(5, false, false), meta(6, false, true), meta(7, false, true)];
    const tables = [3, 5].map(n => ({ accountKey: key(n + 40), addresses: [key(1), key(n), key(n + 1)] }));
    for (const version of ['legacy', 0]) {
        const packet = compileArtemisLegacy({
            version, feePayer: key(1), recentBlockhash: key(50), lookupTables: version === 0 ? tables : [],
            instructions: [
                { programId: key(20), accounts, data: new Uint8Array(129).fill(19) },
                { programId: key(21), accounts: [...accounts].reverse(), data: Uint8Array.of(7, 8, 9) }
            ]
        });
        packet.signatureBytes.fill(42, 0, 64);
        const tx = getTransactionDecoder().decode(packet.transactionBytes);
        const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
        const view = inspectArtemisLegacyTransaction(getTransactionEncoder().encode(tx));
        assert.deepEqual(view.getTransactionBytes(), packet.transactionBytes);
        assert.deepEqual(view.getMessageBytes(), getCompiledTransactionMessageEncoder().encode(message));
        assert.equal(view.footprint.version, message.version);
        assert.equal(view.header.numRequiredSignatures, message.header.numSignerAccounts);
        assert.equal(view.header.numReadonlySigned, message.header.numReadonlySignerAccounts);
        assert.equal(view.header.numReadonlyUnsigned, message.header.numReadonlyNonSignerAccounts);
        assert.equal(encodeArtemisAddress(view.getLifetime()), message.lifetimeToken);
        assert.equal(view.footprint.staticAccounts, message.staticAccounts.length);
        message.staticAccounts.forEach((address, i) => {
            assert.equal(encodeArtemisAddress(view.getAccount(i)), address);
            if (view.isSigner(i)) assert.deepEqual(view.hasSignature(i) ? view.getSignature(i) : null, tx.signatures[address]);
        });
        const lookups = message.addressTableLookups ?? [];
        assert.equal(view.footprint.lookupTables, lookups.length);
        lookups.forEach((table, i) => {
            const lookup = view.getLookup(i);
            assert.equal(encodeArtemisAddress(lookup.accountKey), table.lookupTableAddress);
            assert.deepEqual([...lookup.writableIndexes], table.writableIndexes);
            assert.deepEqual([...lookup.readonlyIndexes], table.readonlyIndexes);
        });
        const keys = view.resolveAccounts([...tables].reverse());
        message.instructions.forEach((ix, i) => {
            const read = view.getInstruction(i);
            assert.equal(read.programIdIndex, ix.programAddressIndex);
            assert.deepEqual([...read.accountIndexes], ix.accountIndices);
            assert.deepEqual(read.data, ix.data);
            const expected = i ? [...accounts].reverse() : accounts;
            ix.accountIndices.forEach((index, j) => {
                assert.deepEqual(keys[index], expected[j].publicKey);
                assert.equal(view.isSigner(index), expected[j].isSigner);
                assert.equal(view.isWritable(index), expected[j].isWritable);
            });
        });
    }
});

test('Kit preserves synchronous host failures during subscription setup', async () => {
    for (const mode of ['disconnected', 'transport', 'refused', 'overflow']) {
        let receiver;
        const session = createArtemisSubscriptionSession({
            listen(r) { receiver = r; return () => {}; },
            close() {},
            send(text) {
                const { id, method } = codec.fromJson(text);
                if (method !== 'slotSubscribe') return;
                if (mode === 'disconnected') return receiver.end();
                if (mode === 'transport') throw new Error('send failed');
                const reply = body => receiver.message(codec.toJson({ jsonrpc: '2.0', ...body }));
                if (mode === 'refused') return reply({ id, error: { code: -32602, message: 'Invalid params' } });
                reply({ id, result: 7 });
                for (let slot = 1; slot <= 3; slot++) {
                    reply({ method: 'slotNotification', params: { subscription: 7, result: { slot } } });
                }
            }
        }, codec, { queueCapacity: 1 });
        try {
            const rpc = createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(session));
            const stream = rpc.slotNotifications().subscribe({ abortSignal: new AbortController().signal });
            await assert.rejects(stream, error => mode === 'refused'
                ? isSolanaError(error) && error.context.__code === -32602
                : error instanceof ArtemisSubscriptionGapError && error.reason === mode);
            assert.equal(session.stats().leases, 0);
        } finally {
            session.close();
        }
    }
});

// Generated messages, shared by the transaction mapping tests below.
function transactionGenerator(kit, seed) {
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const int = n => Math.floor(next() * n);
    const pick = list => list[int(list.length)];
    const decoder = kit.getAddressDecoder();
    const address = () => {
        const bytes = Uint8Array.from({ length: 32 }, () => int(256));
        if (next() < 0.05) bytes.fill(0, 0, 1 + int(3));
        return decoder.decode(bytes);
    };
    // Text that differs only by letter case reaches the collation tie-break.
    const variants = text => {
        const out = [];
        for (let attempt = 0; attempt < 40 && out.length < 4; attempt++) {
            let other = '';
            for (const ch of text) {
                const flipped = ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase();
                other += next() < 0.3 && flipped !== ch && !'IOl'.includes(flipped) ? flipped : ch;
            }
            if (other !== text && kit.isAddress(other) && !out.includes(other)) out.push(other);
        }
        return out;
    };
    const pool = [];
    while (pool.length < 60) { const a = address(); pool.push(a, ...variants(a)); }
    const programs = Array.from({ length: 6 }, address);
    const tables = Array.from({ length: 5 }, address);
    tables.push(...variants(tables[0]));
    function message(version, { lookups = false, wide = false } = {}) {
        const local = Array.from({ length: 3 + int(wide ? 50 : 22) }, () => pick(pool));
        const instructions = [];
        for (let i = int(7); i > 0; i--) {
            const accounts = [];
            for (let j = int(9); j > 0; j--) {
                const account = next() < 0.04 ? pick(programs) : pick(local);
                let role = pick([0, 0, 1, 1, 2, 3]);
                if (programs.includes(account) && next() < 0.9) role &= 2;
                accounts.push(version === 0 && lookups && role < 2 && next() < 0.5
                    ? { address: account, addressIndex: int(256), lookupTableAddress: pick(tables), role }
                    : { address: account, role });
            }
            const instruction = { programAddress: next() < 0.02 ? pick(local) : pick(programs) };
            if (next() < 0.9) instruction.accounts = accounts;
            if (next() < 0.85) instruction.data = Uint8Array.from({ length: int(next() < 0.1 ? 300 : 40) }, () => int(256));
            instructions.push(instruction);
        }
        let built = kit.pipe(
            kit.createTransactionMessage({ version }),
            m => kit.setTransactionMessageFeePayer(pick(pool), m),
            m => kit.appendTransactionMessageInstructions(instructions, m)
        );
        const lifetime = int(4);
        if (lifetime === 1 || lifetime === 2) {
            built = kit.setTransactionMessageLifetimeUsingBlockhash({ blockhash: address(), lastValidBlockHeight: BigInt(int(1e9)) }, built);
        } else if (lifetime === 3) {
            built = kit.setTransactionMessageLifetimeUsingDurableNonce(
                { nonce: address(), nonceAccountAddress: pick(local), nonceAuthorityAddress: pick(local) }, built);
        }
        if (version === 1 && next() < 0.8) {
            const config = {};
            if (next() < 0.5) config.priorityFeeLamports = next() < 0.5 ? BigInt(int(1e9)) * 1000000007n : BigInt(int(1000));
            if (next() < 0.6) config.computeUnitLimit = int(1400000);
            if (next() < 0.5) config.loadedAccountsDataSizeLimit = int(67108864);
            if (next() < 0.3) config.heapSize = 32768 + 1024 * int(200);
            built = Object.freeze({ ...built, config: Object.freeze(config) });
        }
        return built;
    }
    return { next, int, pick, address, pool, tables, message };
}
const attempt = fn => { try { return { value: fn() }; } catch (error) { return { error }; } };

test('Kit transaction objects compile, encode, decode and decompile to identical results', async () => {
    const kit = await import('@solana/kit');
    const artemis = await import('@selenus/artemis-kit-adapter/transaction');
    const compare = kit.getAddressComparator();
    const encoder = kit.getTransactionEncoder(), decoder = kit.getTransactionDecoder();
    const messageDecoder = kit.getCompiledTransactionMessageDecoder();
    const counts = { legacy: 0, 0: 0, 1: 0, rejected: 0, loaded: 0 };
    for (const seed of [1, 2, 3]) {
        const random = transactionGenerator(kit, seed);
        const addressesByLookupTableAddress = {};
        for (const table of random.tables) {
            addressesByLookupTableAddress[table] = Array.from({ length: 256 }, (_, i) => random.pool[i % random.pool.length]);
        }
        const config = { addressesByLookupTableAddress, lastValidBlockHeight: 77n };
        for (let round = 0; round < 1500; round++) {
            const version = random.pick(['legacy', 0, 0, 1]);
            const message = random.message(version, { lookups: random.next() < 0.6, wide: random.next() < 0.15 });
            const expected = attempt(() => kit.compileTransaction(message));
            const actual = attempt(() => artemis.compileArtemisKitTransaction(message));
            if (expected.error) {
                // Nothing Kit refuses is accepted here.
                assert.ok(actual.error instanceof RangeError);
                counts.rejected++;
                continue;
            }
            assert.ifError(actual.error);
            assert.deepStrictEqual(actual.value, expected.value);
            assert.deepEqual(Object.keys(actual.value), Object.keys(expected.value));
            assert.deepEqual(Object.keys(actual.value.signatures), Object.keys(expected.value.signatures));
            assert.ok(Object.isFrozen(actual.value) && Object.isFrozen(actual.value.signatures));
            counts[version]++;
            const footprint = artemis.measureArtemisKitTransaction(message);
            assert.equal(footprint.transactionBytes, kit.getTransactionMessageSize(message));
            assert.equal(footprint.messageBytes, expected.value.messageBytes.length);
            if (footprint.lookupTables) counts.loaded++;
            const signatures = {};
            for (const key of Object.keys(expected.value.signatures)) {
                signatures[key] = random.next() < 0.6 ? Uint8Array.from({ length: 64 }, () => 1 + random.int(255)) : null;
            }
            const signed = { ...expected.value, signatures };
            const wire = new Uint8Array(encoder.encode(signed));
            assert.deepStrictEqual(artemis.encodeArtemisKitTransaction(signed), wire);
            const fromKit = decoder.decode(wire), fromArtemis = artemis.decodeArtemisKitTransaction(wire);
            assert.deepStrictEqual(fromArtemis.signatures, fromKit.signatures);
            assert.deepEqual(Object.keys(fromArtemis.signatures), Object.keys(fromKit.signatures));
            assert.deepStrictEqual(fromArtemis.messageBytes, new Uint8Array(fromKit.messageBytes));
            // Kit accepts both results wherever it accepts its own.
            assert.deepStrictEqual(new Uint8Array(encoder.encode(actual.value)), new Uint8Array(encoder.encode(expected.value)));
            assert.deepStrictEqual(
                artemis.decompileArtemisKitTransactionMessage(expected.value.messageBytes, config),
                kit.decompileTransactionMessage(messageDecoder.decode(expected.value.messageBytes), config));
        }
        // The account order is Kit's collation, including its case tie-break.
        const sorted = [...random.pool].sort(compare);
        for (let i = 0; i < sorted.length; i += 30) {
            const slice = sorted.slice(i, i + 30), shuffled = [...slice].sort(() => random.next() - 0.5);
            const message = { version: 'legacy', feePayer: { address: random.address() },
                instructions: [{ programAddress: '1'.repeat(32), accounts: shuffled.map(address => ({ address, role: 0 })) }] };
            assert.deepStrictEqual(artemis.compileArtemisKitTransaction(message), kit.compileTransaction(message));
        }
    }
    assert.ok(counts.legacy > 800 && counts[0] > 1800 && counts[1] > 800 && counts.rejected > 100 && counts.loaded > 700);
});

test('wire-cost lookup compression is never larger than Kit compression and keeps every account', async () => {
    const kit = await import('@solana/kit');
    const artemis = await import('@selenus/artemis-kit-adapter/transaction');
    const messageDecoder = kit.getCompiledTransactionMessageDecoder();
    const flat = m => m.instructions.map(ix => [ix.programAddress, (ix.accounts || []).map(a => a.address + ':' + a.role), ix.data ? Array.from(ix.data) : []]);
    const totals = { rounds: 0, smaller: 0, artemis: 0, kit: 0, plain: 0 };
    for (const seed of [4, 5]) {
        const random = transactionGenerator(kit, seed);
        for (let round = 0; round < 1500; round++) {
            const message = random.message(0, { wide: random.next() < 0.5 });
            if (attempt(() => kit.compileTransaction(message)).error) continue;
            const used = [...new Set(message.instructions.flatMap(ix => (ix.accounts || []).map(a => a.address)))];
            const tables = {};
            for (let t = 1 + random.int(random.next() < 0.2 ? 16 : 5); t > 0; t--) {
                tables[random.address()] = Array.from({ length: 1 + random.int(12) },
                    () => random.next() < 0.8 && used.length ? random.pick(used) : random.pick(random.pool));
            }
            const packed = artemis.compressArtemisKitTransactionMessage(message, tables);
            const compiled = kit.compileTransaction(packed);
            assert.deepStrictEqual(artemis.compileArtemisKitTransaction(packed), compiled);
            const plain = kit.getTransactionMessageSize(message), size = kit.getTransactionMessageSize(packed);
            assert.ok(size <= plain);
            const config = { addressesByLookupTableAddress: tables };
            assert.deepStrictEqual(
                flat(kit.decompileTransactionMessage(messageDecoder.decode(compiled.messageBytes), config)),
                flat(kit.decompileTransactionMessage(messageDecoder.decode(kit.compileTransaction(message).messageBytes), config)));
            const upstream = kit.getTransactionMessageSize(kit.compressTransactionMessageUsingAddressLookupTables(message, tables));
            assert.ok(size <= upstream);
            totals.rounds++;
            totals.artemis += size; totals.kit += upstream; totals.plain += plain;
            if (size < upstream) totals.smaller++;
        }
    }
    assert.ok(totals.rounds > 2500 && totals.smaller > 1000 && totals.artemis < totals.kit && totals.kit < totals.plain);
});

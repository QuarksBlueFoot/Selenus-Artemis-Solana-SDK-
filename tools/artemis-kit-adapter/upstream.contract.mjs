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

// getUtf8Codec is imported with the layout codecs further down; imports are hoisted.
test('actual Kit UTF-8 agrees on well-formed text, and where Kit repairs or drops, the independent codec refuses or keeps', () => {
    const upstream=getUtf8Codec(),codecs=[createArtemisTextCodec('utf8'),createArtemisTextCodec('utf8',{backend:'portable'})];
    let state=0x51ed270b;
    const next=()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return (state>>>0)/4294967296;};
    const alphabet=['\u0061','\u005a','\u0020','\u00e9','\u07ff','\u0800','\u20ac','\uffff','\u{10000}','\u{1f600}','\u{20000}','\u{10ffff}'];
    for(let round=0;round<2000;round++){
        let text='';
        for(const length=Math.floor(next()*90);text.length<length;)text+=alphabet[Math.floor(next()*alphabet.length)];
        const bytes=new Uint8Array(upstream.encode(text));
        assert.equal(upstream.decode(bytes),text);
        for(const codec of codecs){
            assert.deepEqual(codec.encode(text),bytes);
            assert.equal(codec.getSizeFromValue(text),upstream.getSizeFromValue(text));
            assert.equal(codec.decode(bytes),text);
        }
    }
    // Kit's size prefix composes with the independent codec as with its own.
    const prefixed=addCodecSizePrefix(codecs[0],getU32Codec()),kitPrefixed=addCodecSizePrefix(upstream,getU32Codec());
    assert.deepEqual(new Uint8Array(prefixed.encode('SOL')),new Uint8Array(kitPrefixed.encode('SOL')));
    assert.equal(prefixed.decode(kitPrefixed.encode('SOL')),'SOL');
    // Four inputs for which Kit's result is not what it was given. Each is refused or kept here.
    const half='a'+'\ud800',bad=Uint8Array.of(0x61,0xff),nul='a'+'\u0000'+'b',marked='\ufeff'+'a';
    assert.deepEqual(new Uint8Array(upstream.encode(half)),Uint8Array.of(0x61,0xef,0xbf,0xbd));
    assert.equal(upstream.decode(bad),'a'+'\ufffd');
    assert.equal(upstream.decode(upstream.encode(nul)),'ab');
    assert.equal(upstream.decode(upstream.encode(marked)),'a');
    for(const codec of codecs){
        assert.throws(()=>codec.encode(half),RangeError);
        assert.throws(()=>codec.decode(bad),TypeError);
        assert.equal(codec.decode(codec.encode(nul)),nul);
        assert.equal(codec.decode(codec.encode(marked)),marked);
        assert.deepEqual(codec.encode(nul),new Uint8Array(upstream.encode(nul)));
        assert.deepEqual(codec.encode(marked),new Uint8Array(upstream.encode(marked)));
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
import { asArtemisCodec, compileArtemisLayout, offsetArtemisCodec } from '@selenus/artemis-kit-adapter/binary';

test('big-endian scalar layouts agree with Kit in both directions', () => {
    for (const item of ['u16', 'i16', 'u32', 'i32', 'u64', 'i64', 'u128', 'i128', 'u256', 'i256', 'f32', 'f64']) {
        const codec = kitNs['get' + item.toUpperCase() + 'Codec']({ endian: kitNs.Endian.Big });
        const layout = compileArtemisLayout({ kind: 'bigEndian', item });
        const bits = Number(item.slice(1));
        for (let i = 0; i < 64; i++) {
            const data = Uint8Array.from({ length: bits / 8 }, (_, j) => (i * 237 + j * 113) & 255);
            const expected = codec.decode(data);
            assert.deepEqual(layout.decode(data), expected);
            if (!Number.isNaN(expected)) assert.deepEqual(layout.encode(expected), codec.encode(expected));
        }
    }
});

test('bit order, explicit null bytes and cursor rules match Kit on framed records', () => {
    const fixed = asArtemisCodec(compileArtemisLayout('u16'));
    const marker = Uint8Array.of(255, 255);
    const choices = ['u8', 'none'].map(tag => [
        compileArtemisLayout({ kind: 'option', item: 'u16', tag, noneValue: marker }),
        kitNs.getNullableCodec(kitNs.getU16Codec(), { noneValue: marker, ...(tag === 'none' ? { prefix: null } : {}) })
    ]);
    choices.push([compileArtemisLayout({ kind: 'option', tag: 'u16', item: 'u16', noneValue: Uint8Array.of(4) }),
        kitNs.getNullableCodec(kitNs.getU16Codec(), { prefix: kitNs.getU16Codec(), noneValue: Uint8Array.of(4) })]);
    for (const backward of [false, true]) {
        const ours = compileArtemisLayout({ kind: 'bitArray', size: 16, backward });
        const reference = kitNs.getBitArrayCodec(16, { backward });
        for (let i = 0; i < 512; i++) {
            const flags = Array.from({ length: i % 129 }, (_, j) => ((i + 11) * (j + 3) % 31) < 14);
            const data = reference.encode(flags);
            assert.deepEqual(ours.encode(flags), data);
            assert.deepEqual(ours.decode(data), reference.decode(data));
            const value = i % 11 === 0 ? null : i * 97;
            for (const [layout, codec] of choices) {
                const wire = codec.encode(value);
                assert.deepEqual(layout.encode(value), wire);
                assert.deepEqual(layout.read(wire), codec.read(wire, 0));
            }
            const rules = {
                preOffset: ({ wrapBytes, preOffset }) => wrapBytes(preOffset + (backward ? -26 : 8)),
                postOffset: ({ postOffset, bytes, newPreOffset, wrapBytes }) => wrapBytes(postOffset + bytes[newPreOffset])
            };
            const left = offsetArtemisCodec(fixed, rules);
            const right = kitNs.offsetCodec(kitNs.getU16Codec(), rules);
            const a = new Uint8Array(32), b = a.slice(), at = i % 16;
            assert.equal(left.write(i, a, at), right.write(i, b, at));
            assert.deepEqual(a, b);
            assert.deepEqual(left.read(a, at), right.read(b, at));
        }
    }
});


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

import { fixCodecSize, getAddressCodec, getArrayCodec, getBooleanCodec, getBytesCodec, getConstantCodec, getDiscriminatedUnionCodec,
    getI16Codec, getI64Codec, getLiteralUnionCodec, getNullableCodec, getShortU16Codec, getTupleCodec, getU8Codec,
    getU16Codec, getU64Codec, getUnitCodec, getUtf8Codec, padRightCodec } from '@solana/kit';

test('composed layouts match the equivalent Kit codec compositions byte for byte', () => {
    let state = 8600;
    const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
    const int = n => Math.floor(next() * n), pick = list => list[int(list.length)];
    const word = () => BigInt(Math.floor(next() * 4294967296));
    const widths = { u8: getU8Codec, u16: getU16Codec, u32: getU32Codec, u64: getU64Codec, shortU16: getShortU16Codec };
    const prefixes = Object.keys(widths), tags = ['u8', 'u16', 'u32'];
    const random = {
        u8: () => int(256), u16: () => int(65536), u32: () => Number(word()), u64: () => (word() << 32n) | word(),
        i16: () => int(65536) - 32768, i64: () => BigInt.asIntN(64, (word() << 32n) | word()),
        shortU16: () => pick([0, 127, 128, 16383, 16384, 65535, int(65536)]), bool: () => next() < 0.5,
        // Kit writes the text. One key in four starts with zero bytes.
        address: () => {
            const key = bytes(32);
            for (let zero = int(4) ? 0 : 1 + int(3); zero > 0; zero--) key[zero - 1] = 0;
            return getAddressCodec().decode(key);
        }
    };
    const numbers = { ...widths, i16: getI16Codec, i64: getI64Codec, bool: getBooleanCodec, address: getAddressCodec };
    // The first byte is never zero where an all-zero value would mean "absent".
    const bytes = (n, solid) => Uint8Array.from({ length: n }, (_, i) => solid && !i ? 1 + int(255) : int(256));
    const glyphs = ['a', 'Z', '7', ' ', 'é', 'π', '€', '😀'], utf8 = new TextEncoder();
    const text = max => {
        let out = '';
        for (let room = int(max + 1); ;) {
            const glyph = pick(glyphs), cost = utf8.encode(glyph).length;
            if (cost > room) return out;
            out += glyph; room -= cost;
        }
    };
    // Every shape is an Artemis schema, the Kit codec it should equal, a value
    // source, and whether the encoding needs the end of the input to delimit it.
    const scalar = names => { const name = pick(names); return [name, numbers[name](), random[name], false]; };
    function fixed(depth) {
        const roll = int(depth > 1 ? 4 : 8);
        if (roll < 2) return scalar(['u8', 'u16', 'u32', 'u64', 'i16', 'i64', 'bool', 'address']);
        if (roll === 2) { const n = 1 + int(6); return [{ kind: 'bytes', length: n }, fixCodecSize(getBytesCodec(), n), () => bytes(n), false]; }
        if (roll === 3) {
            const variants = ['idle', 'live', 'frozen', 'closed'].slice(0, 2 + int(3)), tag = pick(tags);
            return [{ kind: 'enum', variants, tag }, getLiteralUnionCodec(variants, { size: widths[tag]() }), () => pick(variants), false];
        }
        if (roll === 4) { const n = 4 + int(12); return [{ kind: 'utf8', length: n }, fixCodecSize(getUtf8Codec(), n), () => text(n), false]; }
        const a = fixed(depth + 1), b = fixed(depth + 1);
        if (roll === 5) return [{ kind: 'tuple', items: [a[0], b[0]] }, getTupleCodec([a[1], b[1]]), () => [a[2](), b[2]()], false];
        if (roll === 6) {
            const tag = pick(tags);
            return [{ kind: 'option', item: a[0], tag, fixed: true },
                getNullableCodec(a[1], { prefix: widths[tag](), noneValue: 'zeroes' }), () => next() < 0.4 ? null : a[2](), false];
        }
        const gap = 1 + int(3);
        return [{ kind: 'struct', fields: [['a', a[0]], ['gap', { kind: 'padding', length: gap }], ['b', b[0]]] },
            getStructCodec([['a', a[1]], ['gap', padRightCodec(getUnitCodec(), gap)], ['b', b[1]]]), () => ({ a: a[2](), b: b[2]() }), false];
    }
    function shape(depth, tail) {
        const roll = int(depth > 2 ? 6 : 16), rest = tail && next() < 0.5;
        if (roll < 2) return scalar(Object.keys(numbers));
        if (roll === 2) return fixed(depth);
        if (roll === 3 || roll === 4) {
            const [kind, kit, value] = roll === 3 ? ['bytes', getBytesCodec(), () => bytes(int(41))] : ['utf8', getUtf8Codec(), () => text(40)];
            if (rest) return [{ kind, maxLength: 40, remainder: true }, kit, value, true];
            const prefix = pick(prefixes);
            return [{ kind, maxLength: 40, prefix }, addCodecSizePrefix(kit, widths[prefix]()), value, false];
        }
        if (roll === 5) {
            const n = 2 + int(6);
            if (next() < 0.3) return [{ kind: 'option', item: 'address', tag: 'none' },
                getNullableCodec(getAddressCodec(), { prefix: null, noneValue: 'zeroes' }),
                () => next() < 0.4 ? null : getAddressCodec().decode(bytes(32, true)), false];
            return [{ kind: 'option', item: { kind: 'bytes', length: n }, tag: 'none' },
                getNullableCodec(fixCodecSize(getBytesCodec(), n), { prefix: null, noneValue: 'zeroes' }), () => next() < 0.4 ? null : bytes(n, true), false];
        }
        if (roll === 6 && rest) {
            // A trailing value that is present when bytes remain.
            const a = fixed(depth + 1);
            return [{ kind: 'option', item: a[0], remainder: true }, getNullableCodec(a[1], { prefix: null }), () => next() < 0.4 ? null : a[2](), true];
        }
        if (roll === 6) {
            const a = shape(depth + 1, tail), tag = pick(tags);
            return [{ kind: 'option', item: a[0], tag }, getNullableCodec(a[1], { prefix: widths[tag]() }), () => next() < 0.4 ? null : a[2](), a[3]];
        }
        if (roll === 7) {
            if (rest) {
                const a = fixed(depth + 1);
                return [{ kind: 'array', item: a[0], maxLength: 6, remainder: true }, getArrayCodec(a[1], { size: 'remainder' }),
                    () => Array.from({ length: int(7) }, a[2]), true];
            }
            const a = shape(depth + 1, false), prefix = pick(prefixes);
            return [{ kind: 'array', item: a[0], maxLength: 6, prefix }, getArrayCodec(a[1], { size: widths[prefix]() }),
                () => Array.from({ length: int(7) }, a[2]), false];
        }
        if (roll === 8) {
            const a = shape(depth + 1, false), n = int(4);
            return [{ kind: 'array', item: a[0], length: n }, getArrayCodec(a[1], { size: n }), () => Array.from({ length: n }, a[2]), false];
        }
        if (roll === 9) {
            // Kit writes the position of a variant, so the tags here count from zero.
            const tag = pick(tags), variants = Array.from({ length: 2 + int(3) }, () => shape(depth + 1, tail));
            return [{ kind: 'union', tag, variants: variants.map((v, i) => [i, v[0]]) },
                getDiscriminatedUnionCodec(variants.map((v, i) => [i, getStructCodec([['value', v[1]]])]), { discriminator: 'tag', size: widths[tag]() }),
                () => { const i = int(variants.length); return { tag: i, value: variants[i][2]() }; }, variants.some(v => v[3])];
        }
        if (roll === 10) {
            const a = shape(depth + 1, false), b = shape(depth + 1, tail);
            return [{ kind: 'tuple', items: [a[0], b[0]] }, getTupleCodec([a[1], b[1]]), () => [a[2](), b[2]()], b[3]];
        }
        const magic = bytes(1 + int(8)), count = 1 + int(4);
        const members = Array.from({ length: count }, (_, i) => ['f' + i, shape(depth + 1, tail && i === count - 1)]);
        return [{ kind: 'struct', fields: [['magic', { kind: 'constant', bytes: magic }], ...members.map(([name, m]) => [name, m[0]])] },
            getStructCodec([['magic', getConstantCodec(magic)], ...members.map(([name, m]) => [name, m[1]])]),
            () => Object.fromEntries(members.map(([name, m]) => [name, m[2]()])), members.some(([, m]) => m[3])];
    }
    // Kit returns a key holding undefined for a constant or padding member.
    const clean = value => Array.isArray(value) ? value.map(clean)
        : value && typeof value === 'object' && !(value instanceof Uint8Array)
            ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, clean(v)])) : value;
    let delimited = 0, open = 0;
    for (let round = 0; round < 1200; round++) {
        const [schema, kit, value, needsEnd] = shape(0, true), layout = compileArtemisLayout(schema);
        assert.equal(layout.fixedSize, kit.fixedSize);
        for (let sample = 0; sample < 3; sample++) {
            const input = value(), expected = kit.encode(input);
            assert.deepEqual(layout.encode(input), expected);
            assert.equal(layout.getSizeFromValue(input), expected.length);
            assert.deepEqual(layout.decode(expected), input);
            assert.deepEqual(clean(kit.decode(expected)), input);
            const at = int(6), framed = bytes(at + expected.length);
            framed.set(expected, at);
            const [theirs, end] = kit.read(framed, at);
            assert.deepEqual(layout.read(framed, at), [clean(theirs), end]);
            if (needsEnd) { open++; continue; }
            // A self-delimiting layout is also a drop-in member of a Kit codec.
            const frame = member => getStructCodec([['head', getU8Codec()], ['body', member], ['tail', getU16Codec()]]);
            const record = { head: 7, body: input, tail: 513 }, wrapped = frame(kit).encode(record);
            assert.deepEqual(frame(asArtemisCodec(layout)).encode(record), wrapped);
            assert.deepEqual(frame(asArtemisCodec(layout)).decode(wrapped), record);
            delimited++;
        }
    }
    assert.ok(delimited > 1500 && open > 300);
});

// The token program's Mint and Account records as one schema each, beside the Kit composition they should equal.
function tokenLayouts() {
    const slot = item => ({ kind: 'option', item, tag: 'u32', fixed: true });
    const kitSlot = item => getNullableCodec(item, { prefix: getU32Codec(), noneValue: 'zeroes' });
    const states = ['uninitialized', 'initialized', 'frozen'], key = getAddressCodec;
    return {
        account: compileArtemisLayout({ kind: 'struct', fields: [
            ['mint', 'address'], ['owner', 'address'], ['amount', 'u64'], ['delegate', slot('address')],
            ['state', { kind: 'enum', variants: states }], ['isNative', slot('u64')], ['delegatedAmount', 'u64'],
            ['closeAuthority', slot('address')]] }),
        kitAccount: getStructCodec([['mint', key()], ['owner', key()], ['amount', getU64Codec()], ['delegate', kitSlot(key())],
            ['state', getLiteralUnionCodec(states)], ['isNative', kitSlot(getU64Codec())], ['delegatedAmount', getU64Codec()],
            ['closeAuthority', kitSlot(key())]]),
        mint: compileArtemisLayout({ kind: 'struct', fields: [['mintAuthority', slot('address')], ['supply', 'u64'], ['decimals', 'u8'],
            ['isInitialized', 'bool'], ['freezeAuthority', slot('address')]] }),
        kitMint: getStructCodec([['mintAuthority', kitSlot(key())], ['supply', getU64Codec()], ['decimals', getU8Codec()],
            ['isInitialized', getBooleanCodec()], ['freezeAuthority', kitSlot(key())]])
    };
}

test('token account authority slots agree with Kit, including stale bytes behind a cleared tag', () => {
    const { account: layout, kitAccount: kit, mint, kitMint } = tokenLayouts();
    assert.deepEqual([layout.fixedSize, kit.fixedSize, mint.fixedSize, kitMint.fixedSize], [165, 165, 82, 82]);
    const fill = n => getAddressCodec().decode(new Uint8Array(32).fill(n));
    for (const record of [
        { mint: fill(1), owner: fill(2), amount: 18446744073709551615n, delegate: fill(3), state: 'initialized', isNative: null, delegatedAmount: 9n, closeAuthority: null },
        { mint: fill(4), owner: fill(5), amount: 0n, delegate: null, state: 'frozen', isNative: 2039280n, delegatedAmount: 0n, closeAuthority: fill(6) }
    ]) {
        const bytes = kit.encode(record);
        assert.deepEqual(layout.encode(record), bytes);
        const stale = Uint8Array.from(bytes);
        if (record.delegate === null) stale.fill(0xee, 76, 108);
        if (record.closeAuthority === null) stale.fill(0xee, 133, 165);
        if (record.isNative === null) stale.fill(0xee, 113, 121);
        assert.deepEqual(layout.decode(stale), record);
        assert.deepEqual(kit.decode(stale), record);
        assert.equal(layout.readField(stale, 'amount'), record.amount);
        assert.equal(layout.readField(stale, 'state'), record.state);
        assert.deepEqual(layout.readField(stale, 'closeAuthority'), record.closeAuthority);
    }
});

test('live token accounts found through layout offsets decode to what the node itself reports', { skip: !live }, async () => {
    const endpoint = process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com';
    let id = 0;
    const call = async (method, params) => {
        const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
        const body = JSON.parse(await response.text());
        assert.equal(body.error, undefined, method + ' failed: ' + JSON.stringify(body.error));
        return body.result;
    };
    const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', WRAPPED = 'So11111111111111111111111111111111111111112';
    const STABLE = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
    const { account, kitAccount, mint, kitMint } = tokenLayouts();
    const text = createArtemisTextCodec('base64', { maxBytes: 4096 });
    // Filters are positioned by the layout, so a wrong offset finds the wrong accounts.
    const at = name => account.fieldOffsets[name].offset, present = text.decode(Uint8Array.of(1, 0, 0, 0));
    const find = async filters => (await call('getProgramAccounts', [TOKEN, { encoding: 'base64', dataSlice: { offset: 0, length: 0 },
        filters: [{ dataSize: account.fixedSize }, ...filters] }])).slice(0, 20).map(entry => entry.pubkey);
    const delegated = await find([{ memcmp: { offset: at('mint'), bytes: WRAPPED } },
        { memcmp: { offset: at('delegate'), bytes: present, encoding: 'base64' } },
        { memcmp: { offset: at('closeAuthority'), bytes: present, encoding: 'base64' } }]);
    const frozen = await find([{ memcmp: { offset: at('mint'), bytes: STABLE } },
        { memcmp: { offset: at('state'), bytes: text.decode(Uint8Array.of(2)), encoding: 'base64' } }]);
    assert.ok(delegated.length + frozen.length > 0, 'the cluster has no matching token accounts');
    const keys = [...delegated, ...frozen];
    const both = async list => [await call('getMultipleAccounts', [list, { encoding: 'base64' }]),
        await call('getMultipleAccounts', [list, { encoding: 'jsonParsed' }])];
    // A balance can move between the two reads, so a difference is read again before it counts.
    for (let attempt = 0; ; attempt++) {
        try {
            const [binary, parsed] = await both(keys);
            keys.forEach((key, i) => {
                assert.equal(binary.value[i].owner, TOKEN);
                const data = text.encode(binary.value[i].data[0]), info = parsed.value[i].data.parsed.info;
                const ours = account.decode(data);
                assert.deepEqual(kitAccount.decode(data), ours);
                assert.deepEqual(account.encode(ours).subarray(0, at('delegate')), data.subarray(0, at('delegate')));
                assert.deepEqual([ours.mint, ours.owner, String(ours.amount), ours.state, ours.delegate, ours.closeAuthority, ours.isNative !== null],
                    [info.mint, info.owner, info.tokenAmount.amount, info.state, info.delegate ?? null, info.closeAuthority ?? null, info.isNative]);
                if (info.isNative) assert.equal(String(ours.isNative), info.rentExemptReserve.amount);
                if (info.delegate) assert.equal(String(ours.delegatedAmount), info.delegatedAmount.amount);
                for (const name of ['mint', 'owner', 'amount', 'delegate', 'state', 'isNative', 'closeAuthority']) {
                    assert.deepEqual(account.readField(data, name), ours[name]);
                }
                // Each account is one the filter was meant to find.
                if (i < delegated.length) assert.ok(ours.mint === WRAPPED && ours.delegate !== null && ours.closeAuthority !== null && ours.isNative !== null);
                else assert.ok(ours.mint === STABLE && ours.state === 'frozen');
            });
            const [mintBinary, mintParsed] = await both([WRAPPED, STABLE]);
            [WRAPPED, STABLE].forEach((key, i) => {
                const data = text.encode(mintBinary.value[i].data[0]), info = mintParsed.value[i].data.parsed.info;
                const ours = mint.decode(data);
                assert.deepEqual(kitMint.decode(data), ours);
                assert.deepEqual([ours.mintAuthority, String(ours.supply), ours.decimals, ours.isInitialized, ours.freezeAuthority],
                    [info.mintAuthority, info.supply, info.decimals, info.isInitialized, info.freezeAuthority]);
            });
            break;
        } catch (error) {
            if (attempt === 2 || !(error instanceof assert.AssertionError)) throw error;
        }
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

import { createKeyPairFromBytes, createKeyPairFromPrivateKeyBytes, createKeyPairSignerFromPrivateKeyBytes, getAddressFromPublicKey,
    signBytes, verifySignature, getProgramDerivedAddress, createAddressWithSeed, isOffCurveAddress, getSignatureFromTransaction,
    signTransaction, compileTransaction, signTransactionMessageWithSigners, partiallySignTransactionMessageWithSigners,
    signAndSendTransactionMessageWithSigners } from '@solana/kit';
import { createArtemisKeyPair, verifyArtemisSignature, createArtemisVerifier, isArtemisOnCurve, findArtemisProgramAddress, createArtemisAddressWithSeed,
    encodeArtemisSignature, decodeArtemisSignature } from '@selenus/artemis-kit-adapter/keys';
import { createArtemisKeyPairSigner, createArtemisNoopSigner, signArtemisKitTransaction, partiallySignArtemisKitTransaction,
    getArtemisKitTransactionSignature, verifyArtemisKitTransaction, signArtemisKitTransactionMessage,
    partiallySignArtemisKitTransactionMessage, signAndSendArtemisKitTransactionMessage } from '@selenus/artemis-kit-adapter/signers';
import { decodeArtemisAddress } from '@selenus/artemis-kit-adapter/address';
import { compileArtemisKitTransaction as compileWithoutKit, encodeArtemisKitTransaction as encodeWithoutKit } from '@selenus/artemis-kit-adapter/transaction';

function keyStream(seed) {
    let state = seed >>> 0;
    const next = () => { state = (state + 0x6d2b79f5) >>> 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return (t ^ t >>> 14) >>> 0; };
    return { int: n => next() % n, bytes: n => { const out = new Uint8Array(n); for (let i = 0; i < n; i++) out[i] = next(); return out; } };
}

test('keys, signatures and derived addresses equal what Kit obtains from WebCrypto', async () => {
    const source = keyStream(8601), base58 = getBase58Codec();
    for (let i = 0; i < 120; i++) {
        const seed = source.bytes(32), message = source.bytes(source.int(900));
        const kit = await createKeyPairFromPrivateKeyBytes(seed), pair = createArtemisKeyPair(seed, { extractable: true });
        assert.equal(pair.address, await getAddressFromPublicKey(kit.publicKey));
        const signature = pair.sign(message);
        assert.deepEqual(signature, await signBytes(kit.privateKey, message));
        assert.equal(await verifySignature(kit.publicKey, signature, message), true);
        assert.equal(verifyArtemisSignature(pair.address, signature, message), true);
        // A prepared key answers as Kit's imported key does, for each signature and for a changed one.
        const verifier = createArtemisVerifier(pair.address);
        for (let n = 0; n < (i < 12 ? 8 : 1); n++) {
            const again = source.bytes(source.int(120)), signed = await signBytes(kit.privateKey, again);
            assert.equal(verifier.verify(signed, again), true);
            signed[source.int(64)] ^= 1 << source.int(8);
            assert.equal(verifier.verify(signed, again), await verifySignature(kit.publicKey, signed, again));
        }
        assert.equal(encodeArtemisSignature(signature), base58.decode(signature));
        assert.deepEqual(decodeArtemisSignature(base58.decode(signature)), signature);
        // Kit accepts the 64-byte secret key Artemis exports, and both refuse a mismatched public half.
        const secret = pair.secretKey();
        assert.equal(await getAddressFromPublicKey((await createKeyPairFromBytes(secret)).publicKey), pair.address);
        if (i < 10) {
            secret[40] ^= 1;
            await assert.rejects(createKeyPairFromBytes(secret));
            assert.throws(() => createArtemisKeyPair(secret), RangeError);
        }
    }
    const words = ['vault', 'metadata', 'ü', '訂單', '😀', '', 'a'.repeat(32)];
    for (let i = 0; i < 400; i++) {
        const programAddress = encodeArtemisAddress(source.bytes(32));
        const seeds = Array.from({ length: source.int(i % 40 === 0 ? 16 : 5) }, () =>
            source.int(3) === 0 ? words[source.int(words.length)] : source.bytes(source.int(33)));
        assert.deepEqual([...findArtemisProgramAddress({ programAddress, seeds })], await getProgramDerivedAddress({ programAddress, seeds }));
        const baseAddress = encodeArtemisAddress(source.bytes(32)), seed = source.int(2) ? 'stake:' + i : source.bytes(source.int(33));
        assert.equal(createArtemisAddressWithSeed({ baseAddress, programAddress, seed }), await createAddressWithSeed({ baseAddress, programAddress, seed }));
        assert.equal(isArtemisOnCurve(baseAddress), !isOffCurveAddress(baseAddress));
    }
    // Kit calls a set sign bit on x = 0 off the curve; the validator's library, and Artemis, do not.
    const negativeZero = encodeArtemisAddress(Uint8Array.of(1, ...new Uint8Array(30), 0x80));
    assert.equal(isOffCurveAddress(negativeZero), true);
    assert.equal(isArtemisOnCurve(negativeZero), true);
});

test('transactions signed with and without Kit are byte for byte the same, and signers cross over', async () => {
    const source = keyStream(8602), encoder = getTransactionEncoder(), SYSTEM = '11111111111111111111111111111111';
    for (let round = 0; round < 40; round++) {
        const seeds = [source.bytes(32), source.bytes(32), source.bytes(32)];
        const kitSigners = await Promise.all(seeds.map(seed => createKeyPairSignerFromPrivateKeyBytes(seed)));
        const ownSigners = seeds.map(seed => createArtemisKeyPairSigner(seed));
        assert.deepEqual(ownSigners.map(s => s.address), kitSigners.map(s => s.address));
        const blockhash = encodeArtemisAddress(source.bytes(32)), recipient = encodeArtemisAddress(source.bytes(32)), memo = source.bytes(source.int(40));
        const build = signers => ({
            version: [0, 'legacy', 1][round % 3],
            feePayer: signers[0],
            lifetimeConstraint: { blockhash, lastValidBlockHeight: 1000n },
            instructions: [
                { programAddress: SYSTEM, accounts: [{ address: signers[0].address, role: 3, signer: signers[0] }, { address: signers[1].address, role: 3, signer: signers[1] }], data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) },
                { programAddress: SYSTEM, accounts: [{ address: signers[2].address, role: 2, signer: signers[2] }, { address: recipient, role: 1 }], data: memo }
            ]
        });
        const kitMessage = build(kitSigners), ownMessage = build(ownSigners);
        const reference = encoder.encode(await signTransactionMessageWithSigners(kitMessage));
        // Artemis signing a message that carries Artemis signers, then Kit signers; Kit signing one that carries Artemis signers.
        const own = await signArtemisKitTransactionMessage(ownMessage);
        assert.deepEqual(encodeWithoutKit(own), new Uint8Array(reference));
        assert.deepEqual(encodeWithoutKit(await signArtemisKitTransactionMessage(kitMessage)), new Uint8Array(reference));
        assert.deepEqual(new Uint8Array(encoder.encode(await signTransactionMessageWithSigners(ownMessage))), new Uint8Array(reference));
        assert.equal(getArtemisKitTransactionSignature(own), getSignatureFromTransaction(own));
        assert.deepEqual(verifyArtemisKitTransaction(own).signers.map(s => s.status), ['valid', 'valid', 'valid']);
        // The synchronous path over a transaction either library compiled.
        const pairs = ownSigners.map(s => s.keyPair);
        assert.deepEqual(encodeWithoutKit(signArtemisKitTransaction(pairs, compileTransaction(kitMessage))), new Uint8Array(reference));
        assert.deepEqual(encodeWithoutKit(signArtemisKitTransaction(pairs, compileWithoutKit(ownMessage))), new Uint8Array(reference));
        // Partial signing leaves the same slots empty in both, and a changed byte is caught.
        const partialMessage = { ...ownMessage, instructions: ownMessage.instructions.map((ix, i) => i === 0 ? ix : { ...ix, accounts: ix.accounts.map(({ signer, ...meta }) => meta) }) };
        const partial = await partiallySignArtemisKitTransactionMessage(partialMessage);
        assert.deepEqual(partial.signatures, (await partiallySignTransactionMessageWithSigners(partialMessage)).signatures);
        assert.equal(partial.signatures[ownSigners[2].address], null);
        assert.deepEqual(verifyArtemisKitTransaction(partial).signers.map(s => s.status), ['valid', 'valid', 'missing']);
        await assert.rejects(signArtemisKitTransactionMessage(partialMessage), /missing signatures/);
        await assert.rejects(signTransactionMessageWithSigners(partialMessage));
        const forged = { ...own, signatures: { ...own.signatures } };
        const second = Object.keys(forged.signatures)[1];
        forged.signatures[second] = forged.signatures[second].slice();
        forged.signatures[second][source.int(64)] ^= 1 << source.int(8);
        const verdict = verifyArtemisKitTransaction(forged);
        assert.equal(verdict.valid, false);
        assert.deepEqual(verdict.signers.map(s => s.status), ['valid', 'invalid', 'valid']);
    }
    // A key that is not a signer is refused by both before anything is signed.
    const outsider = createArtemisKeyPair(new Uint8Array(32).fill(9)), insider = createArtemisKeyPairSigner(new Uint8Array(32).fill(8));
    const compiled = compileWithoutKit({ version: 0, feePayer: insider, lifetimeConstraint: { blockhash: SYSTEM, lastValidBlockHeight: 1n }, instructions: [] });
    assert.throws(() => partiallySignArtemisKitTransaction([insider.keyPair, outsider], compiled), /cannot sign this transaction/);
    await assert.rejects(signTransaction([await createKeyPairFromPrivateKeyBytes(new Uint8Array(32).fill(9))], compiled));
    await assert.rejects(insider.signTransactions([{ messageBytes: compiled.messageBytes, signatures: { [outsider.address]: null } }]), /not a signer/);
    // Signing again changes nothing and returns the same object, as Kit does.
    const once = signArtemisKitTransaction([insider.keyPair], compiled);
    assert.equal(partiallySignArtemisKitTransaction([insider.keyPair], once), once);
});

test('modifying, sending and conflicting signers are ordered as Kit orders them', async () => {
    const payer = createArtemisKeyPairSigner(new Uint8Array(32).fill(21)), other = createArtemisKeyPair(new Uint8Array(32).fill(22));
    const wallet = createArtemisKeyPair(new Uint8Array(32).fill(23));
    const run = async (signAndSend, sign) => {
        const log = [];
        // A wallet that rewrites the transaction before signing, and one that signs and submits.
        const modifying = { address: other.address, async modifyAndSignTransactions(transactions) {
            log.push('modify:' + Object.values(transactions[0].signatures).filter(Boolean).length);
            return transactions.map(t => ({ ...t, signatures: { ...t.signatures, [other.address]: other.sign(t.messageBytes) } }));
        } };
        const sending = { address: wallet.address, async signAndSendTransactions(transactions) {
            log.push('send:' + Object.values(transactions[0].signatures).filter(Boolean).length);
            return transactions.map(t => wallet.sign(t.messageBytes));
        } };
        const message = withSender => ({ version: 0, feePayer: payer, lifetimeConstraint: { blockhash: '1'.repeat(32), lastValidBlockHeight: 1n }, instructions: [{
            programAddress: '11111111111111111111111111111111', data: Uint8Array.of(1),
            accounts: [{ address: other.address, role: 2, signer: modifying }, ...(withSender ? [{ address: wallet.address, role: 2, signer: sending }] : [])]
        }] });
        const sent = await signAndSend(message(true));
        const signed = await sign(message(false));
        let conflict = null;
        try {
            await sign({ ...message(false), instructions: [...message(false).instructions, { programAddress: '11111111111111111111111111111111',
                accounts: [{ address: payer.address, role: 2, signer: createArtemisNoopSigner(payer.address) }] }] });
        } catch (error) { conflict = error; }
        let noSender = null;
        try { await signAndSend(message(false)); } catch (error) { noSender = error; }
        return { log, sent: new Uint8Array(sent), signatures: signed.signatures, conflict: conflict !== null, noSender: noSender !== null };
    };
    const kit = await run(signAndSendTransactionMessageWithSigners, signTransactionMessageWithSigners);
    const own = await run(signAndSendArtemisKitTransactionMessage, signArtemisKitTransactionMessage);
    assert.deepEqual(own, kit);
    // The modifying signer ran before the fee payer signed, and the sender saw both signatures.
    assert.deepEqual(own.log, ['modify:0', 'send:2', 'modify:0']);
    assert.equal(own.conflict, true);
    assert.equal(own.noSender, true);
    const aborted = AbortSignal.abort();
    await assert.rejects(signArtemisKitTransactionMessage({ version: 0, feePayer: payer, lifetimeConstraint: { blockhash: '1'.repeat(32), lastValidBlockHeight: 1n }, instructions: [] }, { abortSignal: aborted }));
});

test('a devnet node accepts a transaction signed here and refuses it after one bit changes', { skip: !live }, async t => {
    const endpoint = process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com';
    let id = 0;
    const call = async (method, params) => {
        const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
        return JSON.parse(await response.text());
    };
    // A fresh key that exists only for this run.
    const payer = createArtemisKeyPairSigner(crypto.getRandomValues(new Uint8Array(32)));
    const { result: { value: { blockhash, lastValidBlockHeight } } } = await call('getLatestBlockhash', [{ commitment: 'confirmed' }]);
    const data = new Uint8Array(12);
    data[0] = 2;
    const message = { version: 0, feePayer: payer, lifetimeConstraint: { blockhash, lastValidBlockHeight: BigInt(lastValidBlockHeight) },
        instructions: [{ programAddress: '11111111111111111111111111111111', data,
            accounts: [{ address: payer.address, role: 3, signer: payer }, { address: payer.address, role: 1 }] }] };
    const transaction = await signArtemisKitTransactionMessage(message);
    const wire = encodeWithoutKit(transaction), base64 = bytes => Buffer.from(bytes).toString('base64');
    const simulate = bytes => call('simulateTransaction', [base64(bytes), { encoding: 'base64', sigVerify: true, commitment: 'confirmed' }]);
    // The node checks signatures before it looks at the fee payer: a payer without
    // lamports is the error for a good signature, a signature failure for a changed one.
    const good = await simulate(wire);
    assert.equal(good.error, undefined, JSON.stringify(good.error));
    assert.ok(['AccountNotFound', 'InvalidAccountForFee'].includes(good.result.value.err), JSON.stringify(good.result.value.err));
    const tampered = wire.slice();
    tampered[1 + 17] ^= 4;
    const bad = await simulate(tampered);
    assert.ok(bad.result?.value.err === 'SignatureFailure' || bad.error?.code === -32003, JSON.stringify(bad).slice(0, 300));
    // With an airdrop the same transaction is landed and found by the signature computed here.
    const airdrop = await call('requestAirdrop', [payer.address, 10000000]);
    if (airdrop.error) { t.diagnostic('airdrop refused (' + airdrop.error.message + '); the transaction was simulated only'); return; }
    const funded = async () => (await call('getBalance', [payer.address, { commitment: 'confirmed' }])).result?.value > 0;
    for (let i = 0; i < 40 && !(await funded()); i++) await new Promise(resolve => setTimeout(resolve, 750));
    if (!(await funded())) { t.diagnostic('airdrop did not confirm; the transaction was simulated only'); return; }
    const fresh = (await call('getLatestBlockhash', [{ commitment: 'confirmed' }])).result.value;
    const landed = await signArtemisKitTransactionMessage({ ...message, lifetimeConstraint: { blockhash: fresh.blockhash, lastValidBlockHeight: BigInt(fresh.lastValidBlockHeight) } });
    const sent = await call('sendTransaction', [base64(encodeWithoutKit(landed)), { encoding: 'base64', preflightCommitment: 'confirmed' }]);
    assert.equal(sent.error, undefined, JSON.stringify(sent.error));
    assert.equal(sent.result, getArtemisKitTransactionSignature(landed));
    let status = null;
    for (let i = 0; i < 60 && !status; i++) {
        await new Promise(resolve => setTimeout(resolve, 750));
        status = (await call('getSignatureStatuses', [[sent.result]])).result?.value?.[0] ?? null;
    }
    assert.ok(status, 'the transaction was not seen by the node');
    assert.equal(status.err, null);
    t.diagnostic('landed ' + sent.result + ' at slot ' + status.slot);
});

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { parseJsonWithBigInts, stringifyJsonWithBigInts } from '@solana/rpc-spec-types';
import { fetchEncodedAccount, fetchEncodedAccounts, decodeAccount, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE } from '@solana/kit';
import { createArtemisRpc, ArtemisRpcError, ARTEMIS_RPC_METHODS, ARTEMIS_RPC_NUMBER_PATHS } from '@selenus/artemis-kit-adapter/rpc-api';
import { fetchArtemisAccount, fetchArtemisAccounts, fetchArtemisAccountFields, findArtemisProgramAccounts,
    artemisAccountFilters } from '@selenus/artemis-kit-adapter/accounts';

/** Kit keeps its table of numeric members private; this evaluates the installed source and reads it. */
function kitNumberPaths() {
    const require = createRequire(import.meta.url), module = { exports: {} };
    const source = readFileSync(require.resolve('@solana/rpc-api'), 'utf8');
    new Function('require', 'exports', 'module', source + '\nexports.paths = getAllowedNumericKeypaths();')(require, module.exports, module);
    const wildcard = require('@solana/rpc-transformers').KEYPATH_WILDCARD;
    return Object.fromEntries(Object.entries(module.exports.paths).map(([method, paths]) =>
        [method, paths.map(path => path.map(part => part === wildcard ? '*' : part).join('.')).sort()]));
}

test("the result members kept as numbers are exactly Kit's, method by method", () => {
    const kit = kitNumberPaths();
    assert.ok(Object.keys(kit).length >= 20);
    assert.deepEqual(Object.keys(ARTEMIS_RPC_NUMBER_PATHS).sort(), Object.keys(kit).sort());
    for (const method of Object.keys(kit)) {
        assert.deepEqual([...ARTEMIS_RPC_NUMBER_PATHS[method]].sort(), kit[method], method);
        assert.ok(ARTEMIS_RPC_METHODS.includes(method), method);
    }
});

test('every method sends the parameters Kit sends, default commitment included', async () => {
    const kitSeen = [], artemisSeen = [], bodies = [];
    const kit = createSolanaRpcFromTransport(async ({ payload }) => { kitSeen.push(payload); return { jsonrpc: '2.0', id: payload.id, result: null }; });
    const artemis = createArtemisRpc(async ({ payload }) => { artemisSeen.push(payload); return { jsonrpc: '2.0', id: payload.id, result: null }; }, { coalesce: false });
    const direct = createArtemisRpc({ request: async body => { bodies.push(body); return '{"jsonrpc":"2.0","id":' + JSON.stringify(JSON.parse(body).id) + ',"result":null}'; } }, { coalesce: false });
    const shapes = [
        [], ['x'], ['x', {}], ['x', 'y', {}], [{}], [{ commitment: 'finalized' }], ['x', { commitment: 'finalized' }], ['x', 'y', { commitment: 'finalized' }],
        ['x', { commitment: 'processed', minContextSlot: 9n }], ['x', { commitment: 'finalized', encoding: 'base64' }], ['x', 'y', { commitment: 'confirmed', limit: 5 }],
        ['x', { preflightCommitment: 'finalized' }], ['x', { preflightCommitment: 'processed', skipPreflight: true }], ['x', { commitment: undefined, a: 1 }],
        ['x', undefined, { commitment: 'finalized' }], [['a', 'b'], { searchTransactionHistory: true }], [5n, 7n], ['x', 'text'], ['x', ['list']], [undefined, { a: 1 }]
    ];
    for (const method of ARTEMIS_RPC_METHODS) {
        for (const params of shapes) {
            await kit[method](...params).send();
            await artemis[method](...params).send();
            await direct[method](...params).send();
            const expected = stringifyJsonWithBigInts(kitSeen.at(-1).params), label = method + ' ' + JSON.stringify(params, (_, v) => typeof v === 'bigint' ? Number(v) : v);
            assert.equal(artemisSeen.at(-1).method, method);
            assert.equal(stringifyJsonWithBigInts(artemisSeen.at(-1).params), expected, label);
            // The text an endpoint receives carries the same parameters.
            assert.equal(bodies.at(-1), '{"jsonrpc":"2.0","id":"' + (bodies.length - 1) + '","method":"' + method + '","params":' + expected + '}', label);
        }
    }
    assert.equal(kitSeen.length, ARTEMIS_RPC_METHODS.length * shapes.length);
    // Both refuse an integer a node cannot be trusted to read, before anything is sent.
    assert.throws(() => kit.getBlock(2n ** 53n), error => isSolanaError(error, SOLANA_ERROR__RPC__INTEGER_OVERFLOW));
    assert.throws(() => artemis.getBlock(2n ** 53n), RangeError);
    assert.throws(() => direct.getBalance('x', { minContextSlot: 2n ** 64n }), RangeError);
    assert.equal(kitSeen.length, artemisSeen.length);
});

/** A response for one method: members follow the method's numeric paths most of the time and wander otherwise. */
function generatedResponse(source, paths) {
    const tokens = ['0', '-0', '7', '-3', '255', '65536', '4294967296', '9007199254740993', '18446744073709551615', '1.5', '2.0', '-0.0', '0.25', '1e3', '5e-1', '20e-1', '1E2', '-0.5', '1e21'];
    const words = ['amount', 'lamports', 'slot', 'value', 'other', 'data', 'info', 'decimals', 'commission', 'index', 'version'];
    const leaf = () => source.int(4) === 0 ? ['"text"', 'null', 'true', '"7"'][source.int(4)] : tokens[source.int(tokens.length)];
    const build = (active, depth) => {
        const roll = source.int(10), ends = active.some(path => path.length === 0);
        if (depth > 10 || (ends && roll < 8) || (active.length === 0 && roll < 6)) return leaf();
        const each = active.filter(path => path[0] === '*').map(path => path.slice(1));
        const names = [...new Set(active.filter(path => path.length > 0 && path[0] !== '*').map(path => path[0]))];
        if ((each.length > 0 && roll < 8) || (names.length === 0 && roll < 3)) {
            return '[' + Array.from({ length: source.int(3) + (each.length ? 1 : 0) }, () => build(each, depth + 1)).join(',') + ']';
        }
        const picked = new Set();
        for (const name of names) if (source.int(5) > 0) picked.add(name);
        for (let n = source.int(3); n > 0; n--) picked.add(words[source.int(words.length)]);
        // A member named like an index is not an index.
        if (each.length > 0) picked.add(String(source.int(2)));
        return '{' + [...picked].map(name => JSON.stringify(name) + ':' + build(active.filter(path => path[0] === name).map(path => path.slice(1)), depth + 1)).join(',') + '}';
    };
    return build(paths.map(path => path.split('.')), 0);
}

test('results equal Kit\'s on generated responses, read from text or rewritten from a parsed tree', async () => {
    const source = keyStream(8603);
    let current = 'null';
    const reply = id => '{"jsonrpc":"2.0","result":' + current + ',"id":' + JSON.stringify(id) + '}';
    // Kit's default HTTP transport parses with parseJsonWithBigInts; this is that transport without the socket.
    const parsed = async ({ payload }) => parseJsonWithBigInts(reply(payload.id));
    const kit = createSolanaRpcFromTransport(parsed);
    const direct = createArtemisRpc({ request: async body => reply(JSON.parse(body).id) }, { coalesce: false });
    const rewritten = createArtemisRpc(parsed, { coalesce: false });
    const lossless = createArtemisRpc(createArtemisKitRpcTransport({ request: async body => reply(JSON.parse(body).id) }, codec), { coalesce: false });
    const methods = [...Object.keys(ARTEMIS_RPC_NUMBER_PATHS), 'getSlot', 'getBalance', 'getLatestBlockhash', 'getSignatureStatuses'];
    let numbers = 0, bigints = 0;
    const count = value => {
        if (typeof value === 'number') numbers++;
        else if (typeof value === 'bigint') bigints++;
        else if (value && typeof value === 'object') Object.values(value).forEach(count);
    };
    for (const method of methods) {
        const paths = ARTEMIS_RPC_NUMBER_PATHS[method] ?? [];
        for (let round = 0; round < 120; round++) {
            current = generatedResponse(source, paths);
            const expected = await kit[method]().send();
            assert.deepStrictEqual(await direct[method]().send(), expected, method + ' ' + current);
            assert.deepStrictEqual(await rewritten[method]().send(), expected, method + ' ' + current);
            assert.deepStrictEqual(await lossless[method]().send(), expected, method + ' ' + current);
            count(expected);
        }
    }
    // The generator reached both outcomes many times.
    assert.ok(numbers > 2000 && bigints > 2000, numbers + ' numbers, ' + bigints + ' bigints');
    // An unlisted method goes through request() with the same rule.
    current = '{"total":3,"items":[{"id":"a","supply":18446744073709551615}]}';
    assert.deepStrictEqual(await direct.request('getAssetsByOwner', { ownerAddress: 'x', page: 1 }).send(), await kit.getAssetsByOwner().send());

    // A node's refusal keeps its code; a failed preflight carries the simulation, numbers placed as Kit places them.
    const failure = '{"code":-32002,"message":"Transaction simulation failed: Error processing Instruction 0: custom program error: 0x1","data":{"accounts":[{"lamports":5,"data":{"parsed":{"info":{"decimals":6,"supply":"1"}}}}],' +
        '"err":{"InstructionError":[0,{"Custom":1}]},"innerInstructions":[{"index":0,"instructions":[{"programIdIndex":3,"accounts":[1,2],"data":"x","stackHeight":2}]}],"loadedAccountsDataSize":4096,"logs":["a"],"replacementBlockhash":null,"returnData":null,"unitsConsumed":150}}';
    const fail = id => '{"jsonrpc":"2.0","error":' + failure + ',"id":' + JSON.stringify(id) + '}';
    const kitFailing = createSolanaRpcFromTransport(async ({ payload }) => parseJsonWithBigInts(fail(payload.id)));
    const failing = [createArtemisRpc({ request: async body => fail(JSON.parse(body).id) }), createArtemisRpc(async ({ payload }) => parseJsonWithBigInts(fail(payload.id)))];
    let context;
    await assert.rejects(kitFailing.sendTransaction('AQ==').send(), error => {
        context = error.context;
        return isSolanaError(error, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE);
    });
    for (const rpc of failing) {
        await assert.rejects(rpc.sendTransaction('AQ==').send(), error => {
            assert.ok(error instanceof ArtemisRpcError);
            assert.equal(error.code, -32002);
            const { __code, ...simulation } = context, { err, ...data } = error.data;
            assert.deepStrictEqual(data, simulation);
            assert.deepStrictEqual(err, { InstructionError: [0n, { Custom: 1n }] });
            return true;
        });
    }
});

test('account reads agree with Kit\'s, on either RPC object, and a layout selects and projects on the node', async () => {
    const { account: layout, kitAccount } = tokenLayouts(), source = keyStream(8604);
    const key = () => encodeArtemisAddress(source.bytes(32)), TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
    const mint = key(), owners = [key(), key()], store = new Map(), requests = [];
    for (let i = 0; i < 230; i++) {
        store.set(key(), layout.encode({ mint: i % 7 === 0 ? key() : mint, owner: owners[i % 2], amount: BigInt(i) << 40n, delegate: i % 5 === 0 ? key() : null,
            state: i % 11 === 0 ? 'frozen' : 'initialized', isNative: null, delegatedAmount: 0n, closeAuthority: null }));
    }
    const answer = (bytes, slice) => ({ data: [Buffer.from(slice ? bytes.subarray(slice.offset, slice.offset + slice.length) : bytes).toString('base64'), 'base64'],
        executable: false, lamports: 2039280n, owner: TOKEN, rentEpoch: 18446744073709551615n, space: BigInt(bytes.length) });
    let slot = 400n;
    const host = { async request(body) {
        const { id, method, params } = codec.fromJson(body);
        requests.push({ method, params });
        const config = params[1] ?? {};
        const slice = config.dataSlice && { offset: Number(config.dataSlice.offset), length: Number(config.dataSlice.length) };
        let result;
        if (method === 'getAccountInfo') result = { context: { slot: ++slot }, value: store.has(params[0]) ? answer(store.get(params[0]), slice) : null };
        else if (method === 'getMultipleAccounts') result = { context: { slot: ++slot }, value: params[0].map(k => store.has(k) ? answer(store.get(k), slice) : null) };
        else result = [...store].filter(([, bytes]) => config.filters.every(filter => 'dataSize' in filter ? BigInt(bytes.length) === filter.dataSize
            : Buffer.from(filter.memcmp.bytes, 'base64').every((byte, i) => bytes[Number(filter.memcmp.offset) + i] === byte)))
            .map(([pubkey, bytes]) => ({ pubkey, account: answer(bytes, slice) }));
        return codec.toJson({ jsonrpc: '2.0', id, result });
    } };
    const kit = createSolanaRpcFromTransport(createArtemisKitRpcTransport(host, codec)), artemis = createArtemisRpc(host);
    const held = [...store.keys()], missing = key();
    for (const rpc of [artemis, kit]) {
        assert.deepStrictEqual(await fetchArtemisAccount(rpc, held[3]), await fetchEncodedAccount(kit, address(held[3])));
        assert.deepStrictEqual(await fetchArtemisAccount(rpc, missing), await fetchEncodedAccount(kit, address(missing)));
        assert.deepStrictEqual(await fetchArtemisAccount(rpc, held[3], layout), decodeAccount(await fetchEncodedAccount(kit, address(held[3])), kitAccount));
        const some = [held[0], missing, held[229]];
        assert.deepStrictEqual(await fetchArtemisAccounts(rpc, some), await fetchEncodedAccounts(kit, some.map(k => address(k))));
        // Kit sends one request and a node refuses more than 100 keys; here the list is read in parts, in order.
        const all = await fetchArtemisAccounts(rpc, held, layout);
        assert.deepStrictEqual(all.map(entry => entry.address), held);
        all.forEach((entry, i) => assert.deepStrictEqual(entry.data, kitAccount.decode(store.get(held[i]))));
        const amounts = await fetchArtemisAccountFields(rpc, held, layout, ['amount']);
        assert.deepStrictEqual(amounts.map(entry => entry.data.amount), all.map(entry => entry.data.amount));
        const frozen = await findArtemisProgramAccounts(rpc, TOKEN, layout, { where: { mint, owner: owners[0], state: 'frozen' } });
        const expected = all.filter(entry => entry.data.mint === mint && entry.data.owner === owners[0] && entry.data.state === 'frozen');
        assert.ok(expected.length > 3);
        assert.deepStrictEqual(frozen, expected);
        const delegates = await findArtemisProgramAccounts(rpc, TOKEN, layout, { where: { mint }, fields: ['delegate', 'state'] });
        assert.deepStrictEqual(delegates.map(entry => [entry.address, entry.data]),
            all.filter(entry => entry.data.mint === mint).map(entry => [entry.address, { delegate: entry.data.delegate, state: entry.data.state }]));
    }
    // The filters are plain values for Kit's own getProgramAccounts.
    const filters = artemisAccountFilters(layout, { mint, owner: owners[1] });
    assert.deepStrictEqual(filters.map(filter => filter.dataSize ?? filter.memcmp.offset), [165n, 0n]);
    const viaKit = await kit.getProgramAccounts(address(TOKEN), { encoding: 'base64', filters }).send();
    assert.equal(viaKit.length, [...store.values()].filter(bytes => { const item = layout.decode(bytes); return item.mint === mint && item.owner === owners[1]; }).length);
    assert.deepStrictEqual(requests.filter(request => request.method === 'getMultipleAccounts' && request.params[0].length > 100), []);
});

test('a devnet node answers the same through Kit and through the Artemis RPC API', { skip: !live }, async t => {
    const endpoint = process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com';
    const kit = createSolanaRpc(endpoint), artemis = createArtemisRpc(endpoint);
    const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', STABLE = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', SYSTEM = '11111111111111111111111111111111';
    const absent = encodeArtemisAddress(new Uint8Array(32).fill(0xd7));
    const value = answer => answer && typeof answer === 'object' && 'context' in answer ? answer.value : answer;
    const questions = [
        ['getGenesisHash', rpc => rpc.getGenesisHash()],
        ['getEpochSchedule', rpc => rpc.getEpochSchedule()],
        ['getVersion', rpc => rpc.getVersion()],
        ['getMinimumBalanceForRentExemption', rpc => rpc.getMinimumBalanceForRentExemption(165n)],
        ['getAccountInfo, parsed mint', rpc => rpc.getAccountInfo(address(STABLE), { encoding: 'jsonParsed', commitment: 'finalized' })],
        ['getMultipleAccounts, base64', rpc => rpc.getMultipleAccounts([address(STABLE), address(SYSTEM), address(absent)], { encoding: 'base64', commitment: 'finalized' })],
        ['getProgramAccounts, sliced', rpc => rpc.getProgramAccounts(address(TOKEN), { encoding: 'base64', commitment: 'finalized', dataSlice: { offset: 64, length: 8 },
            filters: artemisAccountFilters(tokenLayouts().account, { mint: STABLE, state: 'frozen' }) })],
        ['getTokenSupply', rpc => rpc.getTokenSupply(address(STABLE), { commitment: 'finalized' })],
        ['getSignaturesForAddress', rpc => rpc.getSignaturesForAddress(address(STABLE), { limit: 3, commitment: 'finalized', until: undefined })]
    ];
    for (const [name, ask] of questions) {
        // The chain moves between two requests, so a difference is asked again before it counts.
        for (let attempt = 0; ; attempt++) {
            const [ours, theirs] = [value(await ask(artemis).send()), value(await ask(kit).send())];
            try {
                assert.deepStrictEqual(ours, theirs, name);
                break;
            } catch (error) {
                if (attempt === 2) throw error;
            }
        }
    }
    const version = await artemis.getVersion().send();
    assert.equal(typeof version['feature-set'], 'number');
    assert.equal(typeof (await artemis.getSlot().send()), 'bigint');
    await assert.rejects(artemis.getBalance('not an address').send(), error => error instanceof ArtemisRpcError && error.code === -32602 && error.method === 'getBalance');

    // Frozen accounts of a stable mint: selected by the layout's filters, one field fetched, then read whole and checked against the node's own parsing.
    const { account: layout } = tokenLayouts();
    const frozen = await findArtemisProgramAccounts(artemis, TOKEN, layout, { where: { mint: STABLE, state: 'frozen' }, fields: ['owner', 'amount'], commitment: 'finalized' });
    assert.ok(frozen.length > 0, 'the cluster has no frozen account of the stable mint');
    const keys = frozen.slice(0, 20).map(entry => entry.address);
    const whole = await fetchArtemisAccounts(artemis, keys, layout, { commitment: 'finalized' });
    const viaKit = await fetchArtemisAccounts(kit, keys, layout, { commitment: 'finalized' });
    const parsed = await kit.getMultipleAccounts(keys.map(k => address(k)), { encoding: 'jsonParsed', commitment: 'finalized' }).send();
    whole.forEach((entry, i) => {
        assert.deepStrictEqual(entry, viaKit[i]);
        const info = parsed.value[i].data.parsed.info;
        assert.deepStrictEqual([entry.programAddress, entry.space, entry.data.mint, entry.data.state, entry.data.owner, String(entry.data.amount)],
            [TOKEN, 165n, STABLE, 'frozen', info.owner, info.tokenAmount.amount]);
        assert.deepStrictEqual(frozen[i].data, { owner: entry.data.owner, amount: entry.data.amount });
        assert.equal(typeof info.tokenAmount.decimals, 'number');
    });
    t.diagnostic(frozen.length + ' frozen accounts selected on the node; ' + keys.length + ' read whole and compared with the parsed view');
});

import * as kitNs from '@solana/kit';
import * as kitSystemClient from '@solana-program/system';
import * as kitTokenClient from '@solana-program/token';
import * as kitComputeBudgetClient from '@solana-program/compute-budget';
import * as kitMemoClient from '@solana-program/memo';
import * as kitLookupTableClient from '@solana-program/address-lookup-table';
import * as kitStakeClient from '@solana-program/stake';
import * as kitRecordClient from '@solana-program/record';
import * as kitToken2022Client from '@solana-program/token-2022';
import { defineArtemisProgram } from '@selenus/artemis-kit-adapter/programs';
import { artemisProgramDefinitionFromCodama, artemisProgramFromCodama } from '@selenus/artemis-kit-adapter/codama';
import { artemisSystemProgram, artemisTokenProgram, artemisAssociatedTokenProgram, artemisComputeBudgetProgram, artemisMemoProgram,
    artemisAddressLookupTableProgram, artemisStakeProgram, artemisToken2022Program, artemisSolanaProgramDefinition } from '@selenus/artemis-kit-adapter/solana-programs';

// The generated clients, by the name each bundled program has here: the package, the prefix of its exports, the client.
const GENERATED_PROGRAMS = {
    system: [kitSystemClient, 'System', artemisSystemProgram],
    token: [kitTokenClient, 'Token', artemisTokenProgram],
    associatedToken: [kitTokenClient, 'AssociatedToken', artemisAssociatedTokenProgram],
    computeBudget: [kitComputeBudgetClient, 'ComputeBudget', artemisComputeBudgetProgram],
    memo: [kitMemoClient, 'Memo', artemisMemoProgram],
    addressLookupTable: [kitLookupTableClient, 'AddressLookupTable', artemisAddressLookupTableProgram],
    stake: [kitStakeClient, 'Stake', artemisStakeProgram],
    token2022: [kitToken2022Client, 'Token2022', artemisToken2022Program]
};

/**
 * Runs one program client against the generated client for the same program:
 * every instruction on generated inputs, every account type, derived address
 * and error message. Returns what was compared.
 */
async function compareWithGeneratedClient(definition, program, client, title, payer, seed) {
    let state = seed >>> 0;
    const next = n => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state % n; };
    const bytes = n => Uint8Array.from({ length: n }, () => next(256));
    const key = () => kitNs.address(encodeArtemisAddress(bytes(32)));
    const pascal = name => name[0].toUpperCase() + name.slice(1);
    const text = n => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789 \u00e9'[next(38)]).join('');
    const hidden = type => type.kind === 'constant' || type.kind === 'padding';
    // A value for a schema, in the shape Kit's generated functions accept: an enum is its position.
    let extensionIndex = 0;
    const readKinds = new Set();
    const structVariant = item => (item.kind === 'sizePrefix' ? item.item : item).kind === 'struct';
    const valueFor = schema => {
        if (typeof schema === 'string') {
            switch (schema) {
                case 'bool': return next(2) === 1;
                case 'address': return key();
                case 'u8': return next(256);
                case 'i8': return next(256) - 128;
                case 'u16': case 'shortU16': return next(65536);
                case 'i16': return next(65536) - 32768;
                case 'u32': return next(2 ** 32);
                case 'i32': return next(2 ** 32) - 2 ** 31;
                case 'u64': return next(3) === 0 ? next(1000) : BigInt(next(2 ** 32)) * BigInt(next(2 ** 32));
                case 'i64': return BigInt(next(2 ** 32)) * BigInt(next(2 ** 31)) * (next(2) ? 1n : -1n);
                case 'u128': return BigInt(next(2 ** 32)) ** 3n;
                case 'f32': return Math.fround(next(1000) / 8);
                case 'f64': return next(100000) / 64;
                default: throw new Error('no generator for ' + schema);
            }
        }
        switch (schema.kind) {
            case 'hiddenPrefix': case 'sizePrefix': return valueFor(schema.item);
            case 'utf8': return text(schema.length !== undefined ? next(schema.length) : next(Math.min(schema.maxLength, 24)));
            case 'bytes': return bytes(schema.length ?? next(Math.min(schema.maxLength, 40)));
            case 'option': return next(3) === 0 ? null : valueFor(schema.item);
            case 'enum': return next(schema.variants.length);
            case 'array': return Array.from({ length: schema.length ?? next(Math.min(schema.maxLength, 4)) }, () => valueFor(schema.item));
            case 'tuple': return schema.items.map(valueFor);
            case 'struct': return Object.fromEntries(schema.fields.filter(([, type]) => !hidden(type)).map(([name, type]) => [name, valueFor(type)]));
            case 'union': {
                // Cycle through every payload. Zero is the end of the extension list.
                const i = schema.tag === 'u16' && schema.names[0] === 'transferFeeConfig'
                    ? extensionIndex++ % schema.variants.length : next(schema.variants.length);
                const item = schema.variants[i][1], inner = valueFor(item), __kind = pascal(schema.names[i]);
                return structVariant(item) ? { __kind, ...inner } : { __kind, fields: inner };
            }
            case 'map': return new Map(Array.from({ length: next(4) }, () => [valueFor(schema.key), valueFor(schema.value)]));
            default: throw new Error('no generator for ' + schema.kind);
        }
    };
    // What Kit's decoders return, in the shape a program client returns.
    const fromKit = (value, schema) => {
        if (typeof schema === 'string') return value;
        switch (schema.kind) {
            case 'hiddenPrefix': case 'sizePrefix': return fromKit(value, schema.item);
            case 'option': return value.__option === 'None' ? null : fromKit(value.value, schema.item);
            case 'enum': return schema.variants[value];
            case 'array': return value.map(item => fromKit(item, schema.item));
            case 'tuple': return value.map((item, i) => fromKit(item, schema.items[i]));
            case 'struct': return Object.fromEntries(schema.fields.filter(([, type]) => !hidden(type)).map(([name, type]) => [name, fromKit(value[name], type)]));
            case 'bytes': return Uint8Array.from(value);
            case 'union': {
                const item = schema.variants[schema.names.findIndex(entry => pascal(entry) === value.__kind)][1];
                return structVariant(item) ? { __kind: value.__kind, ...fromKit(value, item) } : { __kind: value.__kind, fields: fromKit(value.fields, item) };
            }
            default: return value;
        }
    };
    const seen = { instructions: 0, built: 0, refused: 0, accounts: 0, pdas: 0, errors: 0 };
    const kinds = client[title + 'Instruction'], identify = client['identify' + title + 'Instruction'];
    for (const [name, spec] of Object.entries(definition.instructions ?? {})) {
        seen.instructions++;
        let build = client['get' + pascal(name) + 'InstructionAsync'] ?? client['get' + pascal(name) + 'Instruction'];
        let parse = client['parse' + pascal(name) + 'Instruction'];
        if (name === 'batch' && client.getBatchInstructionDataCodec) {
            // The token packages export a hand-written helper under the generated name, so the generated data codec stands in.
            const codec = client.getBatchInstructionDataCodec();
            build = input => ({ data: Uint8Array.from(codec.encode(input)), programAddress: definition.address });
            parse = instruction => ({ programAddress: instruction.programAddress, data: codec.decode(instruction.data) });
        }
        assert.ok(build && parse, title + ' has no generated ' + name);
        const schema = { kind: 'struct', fields: spec.args.map(argument => [argument.name, argument.type]) };
        for (let round = 0; round < 60; round++) {
            const input = {};
            for (const account of spec.accounts) {
                // The generated functions leave identity and payer defaults to their plugin wrapper, so those are always given.
                const leave = (account.optional || account.default) && !account.default?.identity && next(3) === 0;
                if (leave && !account.default?.payer) continue;
                const address = key();
                input[account.name] = account.default?.payer && leave ? payer
                    : account.default?.pda ? [address, next(256)]
                    : account.signer === true || (account.signer === 'either' && next(2)) ? kitNs.createNoopSigner(address) : address;
            }
            for (const argument of spec.args) {
                if ('value' in argument || (argument.default && next(3) === 0)) continue;
                const value = valueFor(argument.type);
                // The generated functions replace a falsy argument with its default; that difference is pinned in its own test.
                if (argument.default && !value) continue;
                input[argument.name] = value;
            }
            for (const group of spec.remainingAccounts ?? []) {
                input[group.arg] = Array.from({ length: next(4) }, () => group.signer ? kitNs.createNoopSigner(key()) : key());
            }
            let expected;
            try { expected = await build(input); } catch (error) {
                // What the generated client refuses, this one refuses.
                assert.throws(() => program.instructions[name](input), undefined, title + '.' + name + ' accepted what the generated client refused: ' + error.message);
                seen.refused++;
                continue;
            }
            assert.deepStrictEqual(program.instructions[name](input), expected, title + '.' + name);
            const theirs = parse(expected), ours = program.instructions[name].parse(expected);
            assert.deepStrictEqual({ ...ours.accounts }, theirs.accounts ?? {}, title + '.' + name + ' accounts');
            assert.deepStrictEqual(ours.data, fromKit(theirs.data, schema), title + '.' + name + ' data');
            assert.equal(ours.programAddress, theirs.programAddress);
            if (kinds && identify) {
                assert.equal(pascal(program.identifyInstruction(expected)), kinds[identify(expected)], title + '.' + name + ' identify');
                assert.equal(program.parseInstruction(expected).name, name);
            }
            seen.built++;
        }
    }
    const which = client['identify' + title + 'Account'];
    for (const [name, spec] of Object.entries(definition.accounts ?? {})) {
        const codec = client['get' + pascal(name) + 'Codec']();
        for (let round = 0; round < 200; round++) {
            const value = valueFor(spec.type);
            for (const field of Object.keys(spec.fixed ?? {})) delete value[field];
            let untouched = true;
            for (const field of Object.keys(spec.defaults ?? {})) if (next(2)) delete value[field]; else untouched = false;
            // The same record goes to both: an enum by position, a safe integer where a 64-bit value is expected.
            const data = program.accounts[name].encode(value);
            const encoded = Uint8Array.from(codec.encode(value));
            const expected = encoded.length === spec.extension?.reservedSize ? Uint8Array.of(...encoded, 0, 0) : encoded;
            assert.deepStrictEqual(data, expected, title + '.' + name + ' encode');
            const decoded = fromKit(codec.decode(data), spec.type);
            assert.deepStrictEqual(program.accounts[name].decode(data), decoded, title + '.' + name + ' decode');
            if (spec.extension) {
                const space = client['get' + pascal(name) + 'Size'](value.extensions);
                assert.equal(program.accounts[name].sizeForExtensions(value.extensions), space);
                assert.equal(data.length, space);
                for (const entry of decoded.extensions ?? []) {
                    assert.deepStrictEqual(program.accounts[name].readExtension(data, entry.__kind), entry);
                    readKinds.add(entry.__kind);
                }
            }
            if (untouched) {
                assert.ok(program.accounts[name].matches(data));
                if (spec.extension && data.length > spec.extension.offset) {
                    assert.equal(program.identifyAccount(data), name);
                    assert.throws(() => which(data));
                } else if (which) assert.equal(pascal(program.identifyAccount(data)), client[title + 'Account'][which(data)]);
            }
            seen.accounts++;
        }
    }
    for (const [name, spec] of Object.entries(definition.pdas ?? {})) {
        const find = client['find' + pascal(name) + 'Pda'];
        for (let round = 0; round < 50; round++) {
            const seeds = Object.fromEntries(spec.seeds.filter(entry => entry.name).map(entry => [entry.name, valueFor(entry.type)]));
            assert.deepStrictEqual([...program.pdas[name](seeds)], [...await find(seeds)], title + '.' + name);
            seen.pdas++;
        }
    }
    if (title === 'Token2022') assert.equal(readKinds.size, 28);
    const message = client['get' + title + 'ErrorMessage'];
    for (const [name, spec] of Object.entries(definition.errors ?? {})) {
        assert.deepStrictEqual(program.getError(spec.code), { code: spec.code, name, message: message(spec.code) }, title + ' error ' + name);
        seen.errors++;
    }
    return seen;
}

test('the bundled program clients build, read and identify what the generated clients do', async () => {
    const payer = kitNs.createNoopSigner(kitNs.address(encodeArtemisAddress(new Uint8Array(32).fill(9))));
    const totals = { instructions: 0, built: 0, refused: 0, accounts: 0, pdas: 0, errors: 0 }, per = {};
    let seed = 0x9e3779b9;
    for (const [name, [client, title, bundled]] of Object.entries(GENERATED_PROGRAMS)) {
        const seen = await compareWithGeneratedClient(artemisSolanaProgramDefinition(name), bundled({ payer }), client, title, payer, seed += 0x1000193);
        for (const part of Object.keys(totals)) totals[part] += seen[part];
        per[name] = seen.instructions;
        assert.equal(bundled().address, client[title.replace('2022', '_2022').replace(/[A-Z]/g, (letter, at) => (at ? '_' : '') + letter).toUpperCase() + '_PROGRAM_ADDRESS']);
    }
    assert.deepStrictEqual(per, { system: 14, token: 28, associatedToken: 3, computeBudget: 5, memo: 1, addressLookupTable: 5, stake: 17, token2022: 100 });
    // Every instruction of every program, sixty inputs each, none skipped.
    assert.deepStrictEqual(totals, { instructions: 173, built: 173 * 60, refused: 0, accounts: 9 * 200, pdas: 2 * 50, errors: 67 });
});

const idlDirectory = process.env.ARTEMIS_IDL_DIR;
test('clients read from the published IDLs match the bundled data and the generated clients, Token-2022 included', { skip: !idlDirectory }, async () => {
    const idl = file => JSON.parse(readFileSync(idlDirectory + '/' + file + '.json', 'utf8'));
    // The bundled definitions are these IDLs, read by the same interpreter.
    for (const [file, program, name] of [['system', undefined, 'system'], ['token', undefined, 'token'], ['token', 'associatedToken', 'associatedToken'],
        ['compute-budget', undefined, 'computeBudget'], ['memo', undefined, 'memo'], ['address-lookup-table', undefined, 'addressLookupTable'], ['stake', undefined, 'stake'],
        ['token-2022', undefined, 'token2022']]) {
        // A group the program does not have is left out of the bundled text.
        const read = Object.fromEntries(Object.entries(artemisProgramDefinitionFromCodama(idl(file), { program })).filter(([, group]) => typeof group === 'string' || Object.keys(group).length > 0));
        assert.deepStrictEqual(read, artemisSolanaProgramDefinition(name), name);
    }
    const payer = kitNs.createNoopSigner(kitNs.address(encodeArtemisAddress(new Uint8Array(32).fill(9))));
    const record = artemisProgramDefinitionFromCodama(idl('record'));
    assert.deepStrictEqual(await compareWithGeneratedClient(record, defineArtemisProgram(record, { payer }), kitRecordClient, 'Record', payer, 0x51ed270b),
        { instructions: 5, built: 300, refused: 0, accounts: 200, pdas: 0, errors: 2 });

    const token2022 = artemisProgramDefinitionFromCodama(idl('token-2022'));
    assert.deepStrictEqual(artemisProgramDefinitionFromCodama(idl('token-2022'), { skipUnsupported: true }).unsupported, []);
    const client = artemisProgramFromCodama(idl('token-2022'), { payer });
    assert.deepStrictEqual(await compareWithGeneratedClient(token2022, client, kitToken2022Client, 'Token2022', payer, 0x2545f491),
        { instructions: 100, built: 6000, refused: 0, accounts: 600, pdas: 0, errors: 20 });
});

test('Kit compiles and signs instructions from the bundled clients to the bytes it produces from generated ones', async () => {
    const seed = new Uint8Array(32).fill(7), mint = kitNs.address(encodeArtemisAddress(new Uint8Array(32).fill(5))), owner = kitNs.address(encodeArtemisAddress(new Uint8Array(32).fill(6)));
    const kitSigner = await createKeyPairSignerFromPrivateKeyBytes(seed), artemisSigner = createArtemisKeyPairSigner(seed);
    assert.equal(artemisSigner.address, kitSigner.address);
    const lifetime = { blockhash: kitNs.blockhash(encodeArtemisAddress(new Uint8Array(32).fill(3))), lastValidBlockHeight: 500n };
    const [ata] = await kitTokenClient.findAssociatedTokenPda({ owner, tokenProgram: kitTokenClient.TOKEN_PROGRAM_ADDRESS, mint });
    const generated = [
        kitComputeBudgetClient.getSetComputeUnitLimitInstruction({ units: 200000 }),
        kitSystemClient.getTransferSolInstruction({ source: kitSigner, destination: owner, amount: 5000n }),
        await kitTokenClient.getCreateAssociatedTokenIdempotentInstructionAsync({ payer: kitSigner, owner, mint }),
        kitTokenClient.getTransferCheckedInstruction({ source: ata, mint, destination: ata, authority: kitSigner, amount: 1n, decimals: 6 }),
        kitMemoClient.getAddMemoInstruction({ memo: 'gm', signers: [kitSigner] })
    ];
    const bundled = signer => [
        artemisComputeBudgetProgram().instructions.setComputeUnitLimit({ units: 200000 }),
        artemisSystemProgram().instructions.transferSol({ source: signer, destination: owner, amount: 5000 }),
        artemisAssociatedTokenProgram().instructions.createAssociatedTokenIdempotent({ payer: signer, owner, mint }),
        artemisTokenProgram().instructions.transferChecked({ source: ata, mint, destination: ata, authority: signer, amount: 1, decimals: 6 }),
        artemisMemoProgram().instructions.addMemo({ memo: 'gm', signers: [signer] })
    ];
    assert.deepStrictEqual(bundled(kitSigner), generated);
    // Kit finds the signers on the account metas and signs; so does the Artemis signer, with no Kit code in the path.
    const viaKit = async (payer, instructions) => kitNs.getBase64EncodedWireTransaction(await signTransactionMessageWithSigners(kitNs.pipe(
        kitNs.createTransactionMessage({ version: 0 }), message => kitNs.setTransactionMessageFeePayerSigner(payer, message),
        message => kitNs.setTransactionMessageLifetimeUsingBlockhash(lifetime, message), message => kitNs.appendTransactionMessageInstructions(instructions, message))));
    const expected = await viaKit(kitSigner, generated);
    assert.equal(await viaKit(kitSigner, bundled(kitSigner)), expected);
    assert.equal(await viaKit(artemisSigner, bundled(artemisSigner)), expected);
    const own = await signArtemisKitTransactionMessage({ version: 0, feePayer: artemisSigner, lifetimeConstraint: lifetime, instructions: bundled(artemisSigner) });
    assert.equal(Buffer.from(encodeWithoutKit(own)).toString('base64'), expected);
});

test('an argument given as zero is kept, where the generated client replaces it with the default', async () => {
    const table = kitNs.address(encodeArtemisAddress(new Uint8Array(32).fill(4))), authority = kitNs.createNoopSigner(kitNs.address(encodeArtemisAddress(new Uint8Array(32).fill(3))));
    const program = artemisAddressLookupTableProgram();
    const given = bump => ({ address: [table, 168], authority, payer: authority, recentSlot: 5n, ...(bump === undefined ? {} : { bump }) });
    const last = instruction => instruction.data[instruction.data.length - 1];
    // Left out, the bump comes from the derived address on both sides; given as 7, both write 7.
    for (const bump of [undefined, 7]) {
        assert.deepStrictEqual(program.instructions.createLookupTable(given(bump)), await kitLookupTableClient.getCreateLookupTableInstructionAsync(given(bump)));
    }
    // Given as 0, the generated code's `if (!args.bump)` discards it. Here the caller's value stands.
    assert.equal(last(await kitLookupTableClient.getCreateLookupTableInstructionAsync(given(0))), 168);
    assert.equal(last(program.instructions.createLookupTable(given(0))), 0);

    // Built for a deployment at another address, both derive the token account under that address.
    const elsewhere = kitNs.address(encodeArtemisAddress(new Uint8Array(32).fill(8))), owner = kitNs.address(encodeArtemisAddress(new Uint8Array(32).fill(6)));
    const mint = kitNs.address(encodeArtemisAddress(new Uint8Array(32).fill(5))), input = { payer: authority, owner, mint };
    const generated = await kitTokenClient.getCreateAssociatedTokenIdempotentInstructionAsync(input, { programAddress: elsewhere });
    const bundled = artemisAssociatedTokenProgram().instructions.createAssociatedTokenIdempotent(input, { programAddress: elsewhere });
    assert.deepStrictEqual(bundled, generated);
    assert.equal(bundled.accounts[1].address, (await kitTokenClient.findAssociatedTokenPda({ owner, tokenProgram: kitTokenClient.TOKEN_PROGRAM_ADDRESS, mint }, { programAddress: elsewhere }))[0]);
    assert.notEqual(bundled.accounts[1].address, artemisAssociatedTokenProgram().instructions.createAssociatedTokenIdempotent(input).accounts[1].address);
});

test('a missing account and another instruction\'s data are refused, where the generated clients build and read them', () => {
    const where = kitNs.address(encodeArtemisAddress(new Uint8Array(32).fill(4))), authority = kitNs.createNoopSigner(kitNs.address(encodeArtemisAddress(new Uint8Array(32).fill(3))));
    const token = artemisTokenProgram(), refuses = (run, reason) => assert.throws(run, error => error.name === 'ArtemisProgramError' && error.reason === reason);
    // Where a missing account is padded, the generated code puts the program itself in the destination's place.
    assert.equal(kitTokenClient.getTransferInstruction({ source: where, authority, amount: 1n }).accounts[1].address, kitTokenClient.TOKEN_PROGRAM_ADDRESS);
    refuses(() => token.instructions.transfer({ source: where, authority, amount: 1n }), 'missing-account');
    // Where it is omitted, the generated code leaves a hole in the account list.
    assert.equal(kitSystemClient.getTransferSolInstruction({ destination: where, amount: 1n }).accounts[0], undefined);
    refuses(() => artemisSystemProgram().instructions.transferSol({ destination: where, amount: 1n }), 'missing-account');
    // A generated parser decodes whatever it is handed: here a mint is read as a transfer.
    const mintTo = kitTokenClient.getMintToInstruction({ mint: where, token: where, mintAuthority: authority, amount: 7n });
    assert.deepStrictEqual(kitTokenClient.parseTransferInstruction(mintTo).data, { discriminator: 7, amount: 7n });
    refuses(() => token.instructions.transfer.parse(mintTo), 'not-this-instruction');
    assert.equal(token.parseInstruction(mintTo).name, 'mintTo');
});

test('a program error is found where Kit finds it, in the errors Kit throws', () => {
    const token = artemisTokenProgram(), system = artemisSystemProgram();
    const message = { instructions: [{ programAddress: system.address }, { programAddress: token.address }, { programAddress: system.address }] };
    const stream = keyStream(0x70726f67);
    let found = 0;
    for (let round = 0; round < 400; round++) {
        const index = stream.int(4), code = stream.int(24), err = { InstructionError: [index, stream.int(8) === 0 ? 'InvalidAccountData' : { Custom: code }] };
        const thrown = kitNs.getSolanaErrorFromTransactionError(err);
        const preflight = kitNs.getSolanaErrorFromJsonRpcError({ code: -32002, message: 'Transaction simulation failed', data: { err, logs: [], accounts: null, unitsConsumed: 0, returnData: null } });
        for (const [program, isError, messageOf] of [[token, kitTokenClient.isTokenError, kitTokenClient.getTokenErrorMessage], [system, kitSystemClient.isSystemError, kitSystemClient.getSystemErrorMessage]]) {
            // Kit answers whether the failed instruction belongs to the program; a code the program does not define has no name here.
            const expected = isError(thrown, message) && program.getError(thrown.context.code) !== undefined
                ? { code: thrown.context.code, name: program.getError(thrown.context.code).name, message: messageOf(thrown.context.code), instructionIndex: index } : undefined;
            for (const source of [err, thrown, preflight, { context: { slot: 1n }, value: { err, logs: [] } }, new Error('wrapped', { cause: thrown })]) {
                assert.deepStrictEqual(program.findError(source, message), expected, JSON.stringify(err));
            }
            if (expected) { found++; assert.ok(isError(thrown, message, expected.code)); }
        }
    }
    assert.ok(found > 100, String(found));
});

test('devnet runs instructions built by the bundled clients and reports a program error by name', { skip: !live }, async t => {
    const rpc = createArtemisRpc(process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com');
    const WRAPPED = 'So11111111111111111111111111111111111111112';
    const system = artemisSystemProgram(), token = artemisTokenProgram(), associated = artemisAssociatedTokenProgram();
    // A validator identity is a funded system account. Nothing is signed or sent: the node simulates without checking signatures.
    const payer = createArtemisNoopSigner(await rpc.getSlotLeader().send());
    const owner = encodeArtemisAddress(crypto.getRandomValues(new Uint8Array(32)));
    const [ata] = associated.pdas.associatedToken({ owner, tokenProgram: token.address, mint: WRAPPED });
    const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const simulate = async instructions => {
        const message = { version: 0, feePayer: payer, lifetimeConstraint: lifetime, instructions };
        const wire = Buffer.from(encodeWithoutKit(compileWithoutKit(message))).toString('base64');
        const { value } = await rpc.simulateTransaction(wire, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed',
            accounts: { encoding: 'base64', addresses: [ata] } }).send();
        return [value, message];
    };
    const setup = [
        artemisComputeBudgetProgram().instructions.setComputeUnitLimit({ units: 400000 }),
        artemisMemoProgram().instructions.addMemo({ memo: 'artemis program clients', signers: [payer] }),
        associated.instructions.createAssociatedTokenIdempotent({ payer, owner, mint: WRAPPED }),
        system.instructions.transferSol({ source: payer, destination: ata, amount: 1000000 }),
        token.instructions.syncNative({ account: ata })
    ];
    const [created] = await simulate(setup);
    assert.equal(created.err, null, JSON.stringify(created.err) + '\n' + (created.logs ?? []).join('\n'));
    // The token program wrote this account in the simulation; the bundled layout reads it.
    const account = token.accounts.token.decode(Buffer.from(created.accounts[0].data[0], 'base64'));
    assert.deepStrictEqual([created.accounts[0].owner, account.mint, account.owner, account.amount, account.state, account.delegate, account.closeAuthority],
        [token.address, WRAPPED, owner, 1000000n, 'initialized', null, null]);
    assert.equal(token.identifyAccount(Buffer.from(created.accounts[0].data[0], 'base64')), 'token');
    assert.ok(created.logs.some(line => line.includes(artemisMemoProgram().address)), 'the memo program did not run');

    // More lamports than the payer holds: the System program's own error, at the instruction that raised it.
    const [failed, message] = await simulate([...setup, system.instructions.transferSol({ source: payer, destination: owner, amount: 2n ** 62n })]);
    // The Artemis RPC keeps these two as the integers Kit keeps them as.
    assert.deepStrictEqual(failed.err, { InstructionError: [5n, { Custom: 1n }] });
    assert.deepStrictEqual(system.findError(failed, message), { code: 1, name: 'resultWithNegativeLamports', message: 'account does not have enough SOL to perform the operation', instructionIndex: 5 });
    // The Token program defines code 1 as well; the message says the instruction was not one of its own.
    assert.equal(token.findError(failed, message), undefined);
    t.diagnostic('simulated ' + setup.length + ' instructions from ' + payer.address + '; token account ' + ata + ' created and read back');
});

test('devnet writes a Token-2022 mint and its associated account with extensions in simulation', { skip: !live }, async t => {
    const rpc = createArtemisRpc(process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com');
    const token = artemisToken2022Program(), associated = artemisAssociatedTokenProgram();
    const payer = createArtemisNoopSigner(await rpc.getSlotLeader().send());
    const mint = createArtemisNoopSigner(encodeArtemisAddress(crypto.getRandomValues(new Uint8Array(32))));
    const owner = payer.address, tokenProgram = token.address;
    const [ata] = associated.pdas.associatedToken({ owner, tokenProgram, mint: mint.address });
    const space = token.accounts.mint.sizeForExtensions([{ __kind: 'NonTransferable' }]);
    const lamports = await rpc.getMinimumBalanceForRentExemption(BigInt(space)).send();
    const { value: lifetimeConstraint } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const instructions = [
        artemisSystemProgram().instructions.createAccount({ payer, newAccount: mint, lamports, space, programAddress: tokenProgram }),
        token.instructions.initializeNonTransferableMint({ mint: mint.address }),
        token.instructions.initializeMint2({ mint: mint.address, decimals: 6, mintAuthority: owner }),
        associated.instructions.createAssociatedTokenIdempotent({ payer, mint: mint.address, owner, tokenProgram })
    ];
    const message = { version: 0, feePayer: payer, lifetimeConstraint, instructions };
    const wire = Buffer.from(encodeWithoutKit(compileWithoutKit(message))).toString('base64');
    const { value } = await rpc.simulateTransaction(wire, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true,
        commitment: 'confirmed', accounts: { encoding: 'base64', addresses: [mint.address, ata] } }).send();
    assert.equal(value.err, null, JSON.stringify(value.err, (_, v) => typeof v === 'bigint' ? String(v) : v) + '\n' + (value.logs ?? []).join('\n'));
    const [mintBytes, tokenBytes] = value.accounts.map(account => {
        assert.equal(account.owner, tokenProgram);
        return Uint8Array.from(Buffer.from(account.data[0], 'base64'));
    });
    for (const [bytes, name] of [[mintBytes, 'mint'], [tokenBytes, 'token']]) {
        assert.equal(token.identifyAccount(bytes), name);
        const type = token.accounts[name];
        assert.deepStrictEqual(type.encode(type.decode(bytes)), bytes);
    }
    const account = token.accounts.token.decode(tokenBytes);
    assert.equal(account.mint, mint.address);
    assert.equal(account.owner, owner);
    assert.deepStrictEqual(token.accounts.mint.readExtension(mintBytes, 'NonTransferable'), { __kind: 'NonTransferable' });
    for (const kind of ['NonTransferableAccount', 'ImmutableOwner']) {
        assert.deepStrictEqual(token.accounts.token.readExtension(tokenBytes, kind), { __kind: kind });
    }
    t.diagnostic('simulated Token-2022 mint and token account: ' + mintBytes.length + ' and ' + tokenBytes.length + ' bytes');
});

import * as artemisPlans from '@selenus/artemis-kit-adapter/plans';
import { createArtemisKitTransactionMeter } from '@selenus/artemis-kit-adapter/transaction';

// Seeded, so a failure names a round that can be run again.
function planRandom(seed) {
    let state = seed;
    return n => { state = (state + 0x6D2B79F5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
}
const planAddress = n => encodeArtemisAddress(Uint8Array.from({ length: 32 }, (_, i) => i === 0 ? n & 255 : i === 1 ? (n >> 8) & 255 : (n * 131 + i * 17) & 255));
const planPool = Array.from({ length: 160 }, (_, i) => planAddress(i + 1));
const planPrograms = Array.from({ length: 6 }, (_, i) => planAddress(1000 + i));
const planPayer = planAddress(5000);
function planInstruction(rnd, span) {
    const count = rnd(10) === 0 ? rnd(30) : rnd(5), accounts = [];
    for (let j = 0; j < count; j++) accounts.push({ address: planPool[rnd(span)], role: rnd(15) === 0 ? 2 + rnd(2) : rnd(2) });
    return { programAddress: planPrograms[rnd(planPrograms.length)], accounts, data: new Uint8Array(rnd(12) === 0 ? rnd(500) : rnd(48)).fill(rnd(256)) };
}
// One tree, described once and built with each side's own constructors.
function planTree(rnd, depth, span) {
    const pick = rnd(depth <= 0 ? 12 : 20);
    if (pick < 10) return { t: 'single', instruction: planInstruction(rnd, span) };
    if (pick < 12) {
        const kind = rnd(3), base = planInstruction(rnd, span);
        if (kind === 0) return { t: 'instructions', instructions: Array.from({ length: 1 + rnd(24) }, () => planInstruction(rnd, span)) };
        if (kind === 1) return { t: 'linear', totalLength: 1 + rnd(4000), getInstruction: (offset, length) => ({ ...base, data: new Uint8Array(base.data.length + length).fill(offset & 255) }) };
        return { t: 'realloc', totalSize: 1 + rnd(50000), getInstruction: size => ({ ...base, data: Uint8Array.of(size & 255, size >> 8, 7) }) };
    }
    const plans = Array.from({ length: rnd(8) === 0 ? 0 : 1 + rnd(7) }, () => planTree(rnd, depth - 1, span));
    return { t: pick < 15 ? 'sequential' : pick < 17 ? 'atomic' : 'parallel', plans };
}
let kitPackerPassedAccountLimit = false;
function watchKitPacker(plan) {
    return Object.freeze({ ...plan, getMessagePacker: () => {
        const packer = plan.getMessagePacker();
        return Object.freeze({ done: packer.done, packMessageToCapacity: (message, config) => {
            try { return packer.packMessageToCapacity(message, config); } catch (error) {
                if (isSolanaError(error, kitNs.SOLANA_ERROR__TRANSACTION__TOO_MANY_ACCOUNT_ADDRESSES) ||
                    isSolanaError(error, kitNs.SOLANA_ERROR__TRANSACTION__TOO_MANY_SIGNER_ADDRESSES)) kitPackerPassedAccountLimit = true;
                throw error;
            }
        } });
    } });
}
function buildKitPlan(node) {
    switch (node.t) {
        case 'single': return kitNs.singleInstructionPlan(node.instruction);
        case 'instructions': return watchKitPacker(kitNs.getMessagePackerInstructionPlanFromInstructions(node.instructions));
        case 'linear': return watchKitPacker(kitNs.getLinearMessagePackerInstructionPlan(node));
        case 'realloc': return watchKitPacker(kitNs.getReallocMessagePackerInstructionPlan(node));
        case 'sequential': return kitNs.sequentialInstructionPlan(node.plans.map(buildKitPlan));
        case 'atomic': return kitNs.nonDivisibleSequentialInstructionPlan(node.plans.map(buildKitPlan));
        default: return kitNs.parallelInstructionPlan(node.plans.map(buildKitPlan));
    }
}
// `kitPackers` keeps Kit's packers inside a tree that is otherwise built here.
function buildArtemisPlan(node, kitPackers) {
    switch (node.t) {
        case 'single': return node.instruction;
        case 'instructions': return kitPackers ? kitNs.getMessagePackerInstructionPlanFromInstructions(node.instructions) : artemisPlans.artemisInstructionsPackerPlan(node.instructions);
        case 'linear': return kitPackers ? kitNs.getLinearMessagePackerInstructionPlan(node) : artemisPlans.artemisLinearPackerPlan(node);
        case 'realloc': return kitPackers ? kitNs.getReallocMessagePackerInstructionPlan(node) : artemisPlans.artemisReallocPackerPlan(node);
        case 'sequential': return artemisPlans.artemisSequentialPlan(node.plans.map(child => buildArtemisPlan(child, kitPackers)));
        case 'atomic': return artemisPlans.artemisAtomicPlan(node.plans.map(child => buildArtemisPlan(child, kitPackers)));
        default: return artemisPlans.artemisParallelPlan(node.plans.map(child => buildArtemisPlan(child, kitPackers)));
    }
}
const withinKitLimit = plan => kitNs.flattenTransactionPlan(plan).every(single =>
    kitNs.getTransactionMessageSize(single.message) <= kitNs.getTransactionMessageSizeLimit(single.message));

test("the running size of a growing message is the size Kit compiles it to", () => {
    const rnd = planRandom(41);
    let compared = 0;
    for (let round = 0; round < 150; round++) {
        const version = ['legacy', 0, 1][rnd(3)], span = [6, 30, 160][rnd(3)];
        let message = kitNs.setTransactionMessageFeePayer(planPayer, kitNs.createTransactionMessage({ version }));
        const meter = createArtemisKitTransactionMeter(message);
        for (let step = 0; step < 25; step++) {
            const instruction = planInstruction(rnd, span);
            if (version === 0 && rnd(3) === 0) {
                instruction.accounts = instruction.accounts.map(meta => meta.role < 2 && rnd(2) ? { ...meta, lookupTableAddress: planPrograms[4 + rnd(2)], addressIndex: rnd(256) } : meta);
            }
            const next = kitNs.appendTransactionMessageInstruction(instruction, message);
            let size;
            try { size = kitNs.getTransactionMessageSize(next); } catch (error) {
                // What Kit cannot compile, the meter leaves out or refuses as well.
                let kept = true;
                try { kept = meter.append(instruction); } catch { kept = false; }
                assert.equal(kept, false, error.message);
                continue;
            }
            const limit = kitNs.getTransactionMessageSizeLimit(next);
            assert.equal(meter.append(instruction, limit), size <= limit);
            if (size > limit) continue;
            assert.equal(meter.transactionBytes, size);
            message = next;
            compared++;
        }
    }
    assert.ok(compared > 1000, 'compared ' + compared);
});

test("transaction plans equal those of Kit's planner, tree for tree", async t => {
    const rnd = planRandom(7);
    const counts = { same: 0, refused: 0, withoutPromise: 0, kitFailedAtAccountLimit: 0, kitSkippedAtAccountLimit: 0, transactions: 0 };
    const marker = { programAddress: planPrograms[0], accounts: [], data: Uint8Array.of(0) };
    for (let round = 0; round < 450; round++) {
        const version = ['legacy', 0, 1][rnd(3)], span = [6, 20, 60, 160][rnd(4)];
        const lead = rnd(3) === 0 ? [planInstruction(rnd, span)] : [];
        const create = () => {
            const message = kitNs.setTransactionMessageFeePayer(planPayer, kitNs.createTransactionMessage({ version }));
            return lead.length ? kitNs.appendTransactionMessageInstructions(lead, message) : message;
        };
        const hookKind = rnd(6), later = rnd(4) === 0, max = rnd(4) === 0 ? 1 + rnd(64) : undefined, kitPackers = rnd(2) === 0;
        const config = { createTransactionMessage: later ? async () => create() : create, maxInstructionsPerTransaction: max };
        // An update hook that rewrites the message: its first instruction records how many others there are.
        if (hookKind === 0) config.onTransactionMessageUpdated = message => message;
        if (hookKind === 1) config.onTransactionMessageUpdated = message => Object.freeze({ ...message, instructions: Object.freeze([
            { ...marker, data: new Uint8Array(1 + message.instructions.length % 5) },
            ...message.instructions.filter(each => each.programAddress !== marker.programAddress || each.accounts.length || each.data.length > 6)]) });
        const tree = planTree(rnd, 1 + rnd(2), span);
        kitPackerPassedAccountLimit = false;
        let expected, expectedError, actual, actualError;
        try { expected = await kitNs.createTransactionPlanner(config)(buildKitPlan(tree)); } catch (error) { expectedError = error; }
        try { actual = await artemisPlans.createArtemisTransactionPlanner(config)(buildArtemisPlan(tree, kitPackers)); } catch (error) { actualError = error; }
        const where = 'round ' + round;
        if (actualError) {
            assert.ok(expectedError, where + ': refused here and planned by Kit: ' + actualError.message);
            counts.refused++;
            continue;
        }
        assert.ok(withinKitLimit(actual), where);
        if (kitPackerPassedAccountLimit && !kitPackers) {
            // Kit's instruction packer throws when a message passes 64 accounts or 12 signers part way
            // through its list. The planner then fails, or abandons a transaction that had room.
            assert.equal(version, 1, where);
            if (expectedError) counts.kitFailedAtAccountLimit++;
            else {
                assert.ok(kitNs.flattenTransactionPlan(actual).length <= kitNs.flattenTransactionPlan(expected).length, where);
                counts.kitSkippedAtAccountLimit++;
            }
            continue;
        }
        assert.equal(expectedError, undefined, where + ': planned here and refused by Kit');
        assert.deepStrictEqual(actual, expected, where);
        counts.same++;
        counts.transactions += kitNs.flattenTransactionPlan(actual).length;
        if (!later) {
            assert.deepStrictEqual(artemisPlans.planArtemisTransactions(buildArtemisPlan(tree, kitPackers), config), expected, where);
            counts.withoutPromise++;
        }
    }
    assert.ok(counts.same > 300 && counts.refused > 5 && counts.transactions > 500, JSON.stringify(counts));
    t.diagnostic(JSON.stringify(counts));
});

test("Kit's instruction packer fails a version 1 plan at the account limit, which is planned here", async () => {
    // Thirty instructions of five accounts each: 64 accounts are reached long before 4,096 bytes.
    const instructions = Array.from({ length: 30 }, (_, i) => ({ programAddress: planPrograms[0],
        accounts: Array.from({ length: 5 }, (_, j) => ({ address: planPool[i * 5 + j], role: 1 })), data: Uint8Array.of(i) }));
    const config = { createTransactionMessage: () => kitNs.setTransactionMessageFeePayer(planPayer, kitNs.createTransactionMessage({ version: 1 })),
        maxInstructionsPerTransaction: 64 };
    await assert.rejects(kitNs.createTransactionPlanner(config)(kitNs.getMessagePackerInstructionPlanFromInstructions(instructions)),
        error => isSolanaError(error, kitNs.SOLANA_ERROR__TRANSACTION__TOO_MANY_ACCOUNT_ADDRESSES));
    const plan = await artemisPlans.createArtemisTransactionPlanner(config)(artemisPlans.artemisInstructionsPackerPlan(instructions));
    const messages = kitNs.flattenTransactionPlan(plan).map(single => single.message);
    assert.deepStrictEqual(messages.map(message => message.instructions.length), [12, 12, 6]);
    assert.deepStrictEqual(messages.flatMap(message => message.instructions), instructions);
    assert.ok(withinKitLimit(plan));
    // As single instructions Kit plans them, and to the same transactions.
    assert.deepStrictEqual(await kitNs.createTransactionPlanner(config)(kitNs.sequentialInstructionPlan(instructions)), plan);
});

test('each side reads and runs the plans and results of the other', async () => {
    const rnd = planRandom(3);
    const instructions = Array.from({ length: 40 }, () => planInstruction(rnd, 160));
    const create = () => kitNs.setTransactionMessageFeePayer(planPayer, kitNs.createTransactionMessage({ version: 0 }));
    const shaped = api => api.sequential([instructions[0], api.parallel(instructions.slice(1, 30)), api.atomic(instructions.slice(30, 33)), ...instructions.slice(33)]);
    const ours = shaped({ sequential: artemisPlans.artemisSequentialPlan, parallel: artemisPlans.artemisParallelPlan, atomic: artemisPlans.artemisAtomicPlan });
    const theirs = shaped({ sequential: kitNs.sequentialInstructionPlan, parallel: kitNs.parallelInstructionPlan, atomic: kitNs.nonDivisibleSequentialInstructionPlan });
    // The plan objects are the same objects, whoever builds them.
    assert.deepStrictEqual(ours, theirs);
    assert.deepStrictEqual(artemisPlans.artemisInstructionPlan([instructions[0], [instructions[1], instructions[2]]]),
        kitNs.parseInstructionPlanInput([instructions[0], [instructions[1], instructions[2]]]));
    assert.deepStrictEqual(artemisPlans.flattenArtemisPlan(ours), kitNs.flattenInstructionPlan(theirs));
    const kitPlanner = kitNs.createTransactionPlanner({ createTransactionMessage: create });
    const planner = artemisPlans.createArtemisTransactionPlanner({ createTransactionMessage: create });
    const plan = await planner(theirs);
    assert.deepStrictEqual(plan, await kitPlanner(ours));
    assert.ok(kitNs.isTransactionPlan(plan) && kitNs.flattenTransactionPlan(plan).length > 3);
    assert.deepStrictEqual(artemisPlans.flattenArtemisPlan(plan), kitNs.flattenTransactionPlan(plan));

    // Executed: same order, same results, and the same outcome when one fails.
    const divisible = await planner(artemisPlans.artemisSequentialPlan([instructions[0], artemisPlans.artemisParallelPlan(instructions.slice(1, 30)), ...instructions.slice(33)]));
    const names = new Map(kitNs.flattenTransactionPlan(divisible).map((single, i) => [single.message, 't' + i]));
    const runner = (log, failing) => async (context, message) => {
        log.push('start ' + names.get(message));
        context.signature = 'sig-' + names.get(message);
        await new Promise(resolve => setTimeout(resolve, 1));
        if (names.get(message) === failing) throw new Error(failing + ' failed');
        log.push('end ' + names.get(message));
        return { signature: context.signature, slot: 9n };
    };
    for (const failing of [undefined, 't0', 't2', 't' + (names.size - 1)]) {
        const kitLog = [], log = [];
        let kitResult, result, kitError, error;
        try { kitResult = await kitNs.createTransactionPlanExecutor({ executeTransactionMessage: runner(kitLog, failing) })(divisible); } catch (thrown) { kitError = thrown; }
        try { result = await artemisPlans.createArtemisTransactionPlanExecutor({ executeTransactionMessage: runner(log, failing) })(divisible); } catch (thrown) { error = thrown; }
        assert.deepStrictEqual(log, kitLog);
        if (failing === undefined) {
            assert.deepStrictEqual(result, kitResult);
            assert.ok(kitNs.isSuccessfulTransactionPlanResult(result));
            assert.equal(artemisPlans.remainingArtemisTransactionPlan(kitResult), null);
        } else {
            assert.ok(isSolanaError(kitError, kitNs.SOLANA_ERROR__INSTRUCTION_PLANS__FAILED_TO_EXECUTE_TRANSACTION_PLAN));
            assert.equal(error.reason, 'failed');
            assert.deepStrictEqual(error.result, kitError.context.transactionPlanResult);
            assert.equal(error.cause.message, kitError.cause.message);
            assert.deepStrictEqual(artemisPlans.summarizeArtemisPlanResult(error.result), kitNs.summarizeTransactionPlanResult(error.result));
            assert.equal(kitNs.getFirstFailedSingleTransactionPlanResult(error.result).error.message, failing + ' failed');
            // What is left is a plan Kit runs to the end.
            const rest = artemisPlans.remainingArtemisTransactionPlan(kitError.context.transactionPlanResult);
            assert.ok(kitNs.isTransactionPlan(rest));
            const finished = await kitNs.createTransactionPlanExecutor({ executeTransactionMessage: runner([], undefined) })(rest);
            assert.equal(kitNs.flattenTransactionPlanResult(finished).length,
                kitNs.summarizeTransactionPlanResult(error.result).failedTransactions.length + kitNs.summarizeTransactionPlanResult(error.result).canceledTransactions.length);
        }
    }
    // A group that must land together: Kit's executor refuses the plan, and here it goes to the function given for it.
    const atomic = await planner(artemisPlans.artemisAtomicPlan(instructions.filter(each => each.accounts.length > 20).slice(0, 3)));
    assert.ok(kitNs.isNonDivisibleSequentialTransactionPlan(atomic), 'the group spans transactions');
    await assert.rejects(kitNs.createTransactionPlanExecutor({ executeTransactionMessage: async () => ({}) })(atomic),
        thrown => isSolanaError(thrown, kitNs.SOLANA_ERROR__INSTRUCTION_PLANS__NON_DIVISIBLE_TRANSACTION_PLANS_NOT_SUPPORTED));
    await assert.rejects(artemisPlans.createArtemisTransactionPlanExecutor({ executeTransactionMessage: async () => ({}) })(atomic),
        thrown => thrown.reason === 'atomic-unsupported');
    const landed = await artemisPlans.createArtemisTransactionPlanExecutor({ executeTransactionMessage: async () => ({}),
        executeTransactionMessagesAtomically: async (contexts, messages) => messages.map((_, i) => ({ bundle: 'b', position: i })) })(atomic);
    assert.ok(kitNs.isNonDivisibleSequentialTransactionPlanResult(landed) && kitNs.isSuccessfulTransactionPlanResult(landed));
});

test("the Kit errors that open the next transaction are the ones Kit's planner treats that way", () => {
    const codes = ['SOLANA_ERROR__INSTRUCTION_PLANS__MESSAGE_CANNOT_ACCOMMODATE_PLAN', 'SOLANA_ERROR__INSTRUCTION_PLANS__MAX_INSTRUCTIONS_PER_TRANSACTION_EXCEEDED',
        'SOLANA_ERROR__INSTRUCTION_PLANS__MESSAGE_REJECTED_BY_PACKER', 'SOLANA_ERROR__TRANSACTION__TOO_MANY_ACCOUNT_ADDRESSES',
        'SOLANA_ERROR__TRANSACTION__TOO_MANY_ACCOUNTS_IN_INSTRUCTION', 'SOLANA_ERROR__TRANSACTION__TOO_MANY_INSTRUCTIONS',
        'SOLANA_ERROR__TRANSACTION__TOO_MANY_SIGNER_ADDRESSES', 'SOLANA_ERROR__INSTRUCTION_PLANS__EMPTY_INSTRUCTION_PLAN',
        'SOLANA_ERROR__TRANSACTION__EXCEEDS_SIZE_LIMIT', 'SOLANA_ERROR__INSTRUCTION_PLANS__MESSAGE_PACKER_ALREADY_COMPLETE'];
    const create = () => kitNs.setTransactionMessageFeePayer(planPayer, kitNs.createTransactionMessage({ version: 0 }));
    const steps = Array.from({ length: 3 }, (_, i) => ({ programAddress: planPrograms[1], accounts: [], data: Uint8Array.of(i) }));
    let opened = 0;
    for (const name of codes) {
        assert.equal(typeof kitNs[name], 'number', name);
        const error = new kitNs.SolanaError(kitNs[name], {});
        // A packer that refuses any message already holding an instruction.
        let index = 0;
        const packer = { kind: 'messagePacker', planType: 'instructionPlan', getMessagePacker: () => ({ done: () => index >= steps.length,
            packMessageToCapacity: message => {
                if (message.instructions.length > 0) throw error;
                return kitNs.appendTransactionMessageInstruction(steps[index++], message);
            } }) };
        const plan = () => artemisPlans.planArtemisTransactions(artemisPlans.artemisSequentialPlan([steps[0], packer]), { createTransactionMessage: create });
        if (kitNs.isMessagePackerErrorThatRequiresNewCandidate(error)) {
            assert.deepStrictEqual(kitNs.flattenTransactionPlan(plan()).map(single => single.message.instructions.length), [1, 1, 1, 1], name);
            opened++;
        } else {
            assert.throws(plan, thrown => thrown === error, name);
        }
    }
    assert.equal(opened, 7);
});

test('devnet runs every transaction of a plan in simulation', { skip: !live }, async t => {
    const rpc = createArtemisRpc(process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com');
    const system = artemisSystemProgram();
    // A validator identity is a funded system account. Nothing is signed or sent: the node simulates without checking signatures.
    const payer = createArtemisNoopSigner(await rpc.getSlotLeader().send());
    const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const recipients = Array.from({ length: 70 }, () => encodeArtemisAddress(crypto.getRandomValues(new Uint8Array(32))));
    const transfers = recipients.map(destination => system.instructions.transferSol({ source: payer, destination, amount: 1000000 }));
    const memo = artemisMemoProgram().instructions.addMemo({ memo: 'artemis plans', signers: [payer] });
    const plan = artemisPlans.planArtemisTransactions(
        artemisPlans.artemisSequentialPlan([memo, artemisPlans.artemisParallelPlan(transfers)]),
        { createTransactionMessage: () => ({ version: 0, feePayer: payer, lifetimeConstraint: lifetime,
            instructions: [artemisComputeBudgetProgram().instructions.setComputeUnitLimit({ units: 60000 })] }),
          maxInstructionsPerTransaction: 64 });
    const messages = artemisPlans.flattenArtemisPlan(plan).map(single => single.message);
    assert.ok(messages.length >= 3, 'planned ' + messages.length + ' transactions');
    assert.equal(messages.reduce((sum, message) => sum + message.instructions.length - 1, 0), 71);
    // The executor simulates where an application would sign, send and confirm.
    const executor = artemisPlans.createArtemisTransactionPlanExecutor({ maxConcurrency: 2, executeTransactionMessage: async (context, message) => {
        const wire = encodeWithoutKit(compileWithoutKit(message));
        context.bytes = wire.length;
        const { value } = await rpc.simulateTransaction(Buffer.from(wire).toString('base64'),
            { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }).send();
        if (value.err !== null) throw new Error(JSON.stringify(value.err, (key, each) => typeof each === 'bigint' ? Number(each) : each) + '\n' + (value.logs ?? []).join('\n'));
        return { bytes: wire.length, unitsConsumed: value.unitsConsumed };
    } });
    const result = await executor(plan);
    const summary = artemisPlans.summarizeArtemisPlanResult(result);
    assert.equal(summary.successful, true);
    assert.equal(summary.successfulTransactions.length, messages.length);
    for (const single of summary.successfulTransactions) assert.ok(single.context.bytes <= 1232);
    t.diagnostic('planned 71 instructions into ' + messages.length + ' transactions of ' +
        summary.successfulTransactions.map(single => single.context.bytes).join(', ') + ' bytes; each simulated without error');
});

import * as artemisConfirmation from '@selenus/artemis-kit-adapter/confirmation';

import { createArtemisResourceEstimator, reserveArtemisResourceLimits, ArtemisResourceError } from '@selenus/artemis-kit-adapter/resources';

test('resource estimates send the same probes as Kit and fill the same limits', async () => {
    const address = n => encodeArtemisAddress(new Uint8Array(32).fill(n));
    const feePayer = { address: address(1) }, config = { commitment: 'confirmed', minContextSlot: 9999n };
    const calls = [];
    let value;
    const rpc = { simulateTransaction(wire, options) {
        return { async send(args) {
            calls.push({ wire, options, args });
            return { context: { slot: 10000n }, value };
        } };
    } };
    const ours = createArtemisResourceEstimator({ rpc });
    const theirs = kitNs.estimateResourceLimitsFactory({ rpc });
    const set = kitNs.estimateAndSetResourceLimitsFactory(theirs);
    let count = 0;
    for (const version of ['legacy', 0, 1]) for (let i = 0; i < 144; i++) {
        const instructions = [];
        let message = { version, feePayer, instructions };
        if (i % 3 === 1) message.lifetimeConstraint = { blockhash: address(7), lastValidBlockHeight: 8n };
        if (i % 3 === 2) {
            message.lifetimeConstraint = { nonce: address(8) };
            instructions.push({ programAddress: '1'.repeat(32), data: Uint8Array.of(4, 0, 0, 0), accounts: [
                { address: address(9), role: 1 }, { address: 'SysvarRecentB1ockHashes11111111111111111111', role: 0 },
                { address: feePayer.address, role: 2 }
            ] });
        }
        const account = { address: address(5), role: i % 2 };
        if (version === 0 && i % 2) Object.assign(account, { lookupTableAddress: address(6), addressIndex: 2 });
        instructions.push({ programAddress: address(2), accounts: [account], data: new Uint8Array(i).fill(i) });
        if (version === 1) message.config = { priorityFeeLamports: BigInt(i), heapSize: 65536 };
        else if (i % 2) message = kitNs.setTransactionMessageComputeUnitPrice(1234n, message);
        const units = [undefined, 0, 1400000, 123456][Math.floor(i / 3) % 4];
        const bytes = [undefined, 0, 67108864, 400000][Math.floor(i / 12) % 4];
        if (units !== undefined) message = kitNs.setTransactionMessageComputeUnitLimit(units, message);
        if (bytes !== undefined) message = kitNs.setTransactionMessageLoadedAccountsDataSizeLimit(bytes, message);
        value = { err: null, logs: [], unitsConsumed: i === 0 ? 0n : BigInt(200 + i * 9) };
        if (version === 1 || i % 2) value.loadedAccountsDataSize = 1024 + i;
        const before = structuredClone(message);
        const planned = reserveArtemisResourceLimits(message);
        assert.deepStrictEqual(planned, kitNs.fillTransactionMessageProvisoryResourceLimits(message));
        const compare = async (local, reference) => {
            calls.length = 0;
            const expected = await reference(message, config);
            const expectedCalls = calls.splice(0);
            assert.deepStrictEqual(await local(message, config), expected);
            assert.deepStrictEqual(calls, expectedCalls);
        };
        await compare(ours, theirs);
        await compare(ours.prepare, set);
        assert.deepStrictEqual(message, before);
        count++;
    }
    assert.equal(count, 432);
});

test('resource estimation keeps the simulation error and logs even when the node omits the counters', async () => {
    const value = { err: { InstructionError: [0, { Custom: 3 }] }, logs: ['failed'] };
    const rpc = { simulateTransaction: () => ({ send: async () => ({ value, context: { slot: 42n } }) }) };
    const message = { version: 1, feePayer: { address: encodeArtemisAddress(new Uint8Array(32).fill(5)) }, instructions: [] };
    const ours = createArtemisResourceEstimator({ rpc });
    await assert.rejects(ours(message), error => error instanceof ArtemisResourceError && error.reason === 'simulation' &&
        error.simulation === value && error.cause === value.err && error.slot === 42n);
    await assert.rejects(kitNs.estimateResourceLimitsFactory({ rpc })(message),
        error => kitNs.isSolanaError(error, kitNs.SOLANA_ERROR__TRANSACTION__FAILED_TO_ESTIMATE_COMPUTE_LIMIT));
});

test('devnet measures resources for an unsigned transfer and accepts the filled budget', { skip: !live }, async t => {
    const endpoint = process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com';
    const rpc = createArtemisRpc(endpoint), kitRpc = kitNs.createSolanaRpc(endpoint);
    const payer = createArtemisNoopSigner(await rpc.getSlotLeader().send());
    const destination = encodeArtemisAddress(crypto.getRandomValues(new Uint8Array(32)));
    const message = { version: 0, feePayer: payer, instructions: [
        artemisSystemProgram().instructions.transferSol({ source: payer, destination, amount: 1000000n })
    ] };
    const estimate = createArtemisResourceEstimator({ rpc });
    const observed = await estimate(message);
    const reference = await kitNs.estimateResourceLimitsFactory({ rpc: kitRpc })(message);
    assert.deepStrictEqual(observed, reference);
    assert.ok(observed.computeUnitLimit > 0);
    const prepared = await estimate.prepare(reserveArtemisResourceLimits(message));
    const wire = Buffer.from(encodeWithoutKit(compileWithoutKit(prepared))).toString('base64');
    const { value } = await rpc.simulateTransaction(wire, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true }).send();
    assert.equal(value.err, null);
    assert.equal(Number(value.unitsConsumed), observed.computeUnitLimit);
    t.diagnostic('unsigned simulation used ' + value.unitsConsumed + ' units and loaded ' + value.loadedAccountsDataSize + ' bytes');
});

// A cluster on a virtual clock, with the HTTP methods and the subscriptions
// Kit's confirmation uses. A slot is 400 ms and every slot has a block;
// `confirmed` trails the tip by two slots and `finalized` by thirty-two.
function createConfirmationWorld() {
    const BASE_SLOT = 1000n, BASE_HEIGHT = 800n, LEVELS = { processed: 0, confirmed: 1, finalized: 2 };
    const text58 = createArtemisTextCodec('base58'), text64 = createArtemisTextCodec('base64');
    let time = 0, serial = 0, tip = BASE_SLOT;
    const timers = new Map(), channels = new Set();
    const clock = {
        now: () => time,
        setTimeout(run, ms) { const id = ++serial; timers.set(id, { at: time + ms, run }); return id; },
        clearTimeout(id) { timers.delete(id); }
    };
    const settle = () => new Promise(resolve => setImmediate(resolve));
    function statusOf(signature) {
        const landing = world.landed.get(signature);
        if (landing === undefined || landing.slot > tip) return null;
        const depth = tip - landing.slot;
        return { slot: landing.slot, confirmations: depth >= 32n ? null : depth, err: landing.err,
            confirmationStatus: depth >= 32n ? 'finalized' : depth >= 2n ? 'confirmed' : 'processed' };
    }
    // A subscription as Kit's client hands it over: a pending read is rejected when the subscriber aborts.
    function open(kind, detail, signal) {
        world.opened.push(kind);
        const refusal = world.fail(kind + 'Subscribe');
        if (refusal) throw refusal;
        const queue = [];
        let waiting = null, ended = false, failure = null;
        const channel = { kind, ...detail,
            push(value) {
                if (ended) return;
                if (waiting) { const { resolve } = waiting; waiting = null; resolve({ done: false, value }); } else queue.push(value);
            },
            fail(error) { failure = error; if (waiting) { const { reject } = waiting; waiting = null; reject(error); } } };
        signal.addEventListener('abort', () => {
            ended = true;
            channels.delete(channel);
            if (waiting) { const { reject } = waiting; waiting = null; reject(signal.reason); }
        }, { once: true });
        channels.add(channel);
        channel.iterable = { [Symbol.asyncIterator]() { return this; },
            next() {
                if (failure) return Promise.reject(failure);
                if (queue.length) return Promise.resolve({ done: false, value: queue.shift() });
                if (ended) return Promise.resolve({ done: true, value: undefined });
                return new Promise((resolve, reject) => { waiting = { resolve, reject }; });
            },
            return() { ended = true; channels.delete(channel); return Promise.resolve({ done: true, value: undefined }); } };
        return channel;
    }
    function notifySignature(channel) {
        if (world.muted.has('signature')) return;
        const status = statusOf(channel.signature);
        if (status === null || LEVELS[status.confirmationStatus] < channel.level) return;
        channels.delete(channel);
        channel.push({ context: { slot: tip }, value: { err: status.err } });
    }
    function nextSlot() {
        tip++;
        for (const channel of Array.from(channels)) {
            if (channel.kind === 'signature') notifySignature(channel);
            else if (channel.kind === 'slot' && !world.muted.has('slot')) channel.push({ parent: tip - 1n, root: tip - 32n, slot: tip });
        }
    }
    function nonceAccountData(nonce) {
        const data = new Uint8Array(80);
        data.set(text58.encode(nonce), 40);
        return data;
    }
    function request(method, params, answer) {
        return { send: async () => {
            world.requests.push({ method, params, at: time });
            const error = world.fail(method, params);
            if (error) throw error;
            return answer();
        } };
    }
    const account = { executable: false, lamports: 1447680n, owner: '11111111111111111111111111111111', space: 80n };
    const world = {
        clock, settle, requests: [], opened: [], landed: new Map(), nonces: new Map(),
        /** Kinds of notification the node stops delivering while its socket stays open. */
        muted: new Set(),
        /** Return an error to fail a request, or the opening of a subscription, with it. */
        fail: () => undefined,
        onSend: () => {},
        tip: () => tip,
        slotAt: commitment => commitment === 'finalized' ? tip - 32n : commitment === 'confirmed' ? tip - 2n : tip,
        heightOf: slot => BASE_HEIGHT + slot - BASE_SLOT,
        /** A height that is passed, at `confirmed`, a little after `ms` from the start. */
        lastValidAfter: ms => BASE_HEIGHT + BigInt(Math.floor(ms / 400)) - 2n,
        land(signature, err) { world.landed.set(signature, { slot: tip, err: err === undefined ? null : err }); },
        setNonce(address, nonce) {
            world.nonces.set(address, nonce);
            for (const channel of channels) {
                if (channel.kind === 'account' && channel.address === address) {
                    channel.push({ context: { slot: tip }, value: { ...account, data: [text64.decode(nonceAccountData(nonce)), 'base64'] } });
                }
            }
        },
        count: method => world.requests.filter(each => each.method === method).length,
        /** Run timers and produce slots, in order, until `ms` have passed. */
        async advance(ms) {
            const end = time + ms;
            for (;;) {
                await settle();
                let next = null;
                for (const [id, timer] of timers) {
                    if (timer.at <= end && (next === null || timer.at < next.timer.at)) next = { id, timer };
                }
                const boundary = (Number(tip - BASE_SLOT) + 1) * 400;
                if (boundary <= end && (next === null || boundary <= next.timer.at)) {
                    time = boundary;
                    nextSlot();
                    continue;
                }
                if (next === null) break;
                timers.delete(next.id);
                if (next.timer.at > time) time = next.timer.at;
                next.timer.run();
            }
            time = end;
            await settle();
        }
    };
    world.rpc = {
        getSignatureStatuses: (signatures, config) => request('getSignatureStatuses', [signatures, config],
            () => ({ context: { slot: tip }, value: signatures.map(statusOf) })),
        getEpochInfo: config => request('getEpochInfo', [config], () => {
            const slot = world.slotAt(config?.commitment ?? 'finalized');
            return { absoluteSlot: slot, blockHeight: world.heightOf(slot), epoch: 1n, slotIndex: 0n, slotsInEpoch: 432000n };
        }),
        getAccountInfo: (address, config) => request('getAccountInfo', [address, config], () => {
            const nonce = world.nonces.get(address);
            return { context: { slot: world.slotAt(config.commitment) }, value: nonce == null ? null : { ...account, data: [nonce, 'base58'] } };
        }),
        getMultipleAccounts: (addresses, config) => request('getMultipleAccounts', [addresses, config], () => ({
            context: { slot: world.slotAt(config.commitment) },
            value: addresses.map(address => {
                const nonce = world.nonces.get(address);
                return nonce == null ? null : { ...account, data: [text64.decode(text58.encode(nonce)), 'base64'] };
            })
        })),
        sendTransaction: (wire, config) => request('sendTransaction', [wire, config], () => {
            world.onSend(wire, config);
            return 'sent';
        })
    };
    world.rpcSubscriptions = {
        signatureNotifications: (signature, config) => ({ subscribe: async ({ abortSignal }) => {
            const channel = open('signature', { signature, level: LEVELS[config.commitment] }, abortSignal);
            notifySignature(channel);
            return channel.iterable;
        } }),
        slotNotifications: () => ({ subscribe: async ({ abortSignal }) => open('slot', {}, abortSignal).iterable }),
        accountNotifications: address => ({ subscribe: async ({ abortSignal }) => open('account', { address }, abortSignal).iterable })
    };
    return world;
}
// Fixed-fill seeds: nothing here is a key anyone holds.
const confirmationPayer = createArtemisKeyPairSigner(new Uint8Array(32).fill(7));
const confirmationNonceAccount = encodeArtemisAddress(new Uint8Array(32).fill(11));
const confirmationNonce = fill => createArtemisTextCodec('base58').decode(new Uint8Array(32).fill(fill));
let confirmationSerial = 0;
function confirmationTransaction(lifetimeConstraint) {
    const data = new Uint8Array(12);
    data[0] = 2;
    new DataView(data.buffer).setBigUint64(4, BigInt(++confirmationSerial), true);
    const instructions = [{ programAddress: '11111111111111111111111111111111', data, accounts: [
        { address: confirmationPayer.address, role: 3, signer: confirmationPayer },
        { address: encodeArtemisAddress(new Uint8Array(32).fill(9)), role: 1 }] }];
    if (lifetimeConstraint.nonce !== undefined) {
        instructions.unshift({ programAddress: '11111111111111111111111111111111', data: Uint8Array.of(4, 0, 0, 0), accounts: [
            { address: confirmationNonceAccount, role: 1 }, { address: 'SysvarRecentB1ockHashes11111111111111111111', role: 0 },
            { address: confirmationPayer.address, role: 2, signer: confirmationPayer }] });
    }
    return signArtemisKitTransactionMessage({ version: 0, feePayer: confirmationPayer, lifetimeConstraint, instructions });
}
const CONFIRMATION_BLOCKHASH = '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi';
/**
 * Run one scripted case three times: through Kit's send-and-confirm, through
 * the tracker over HTTP alone, and through the tracker with Kit's subscriptions.
 */
async function confirmationSides(build, sides = ['kit', 'polling', 'subscribed']) {
    const outcomes = {};
    for (const side of sides) {
        const world = createConfirmationWorld();
        const { transaction, commitment = 'confirmed', before, script, trackerOptions } = await build(world);
        const durable = transaction.lifetimeConstraint.nonce !== undefined;
        // The cluster is scripted before anything is sent: both sides send at once.
        if (before) before(world, getArtemisKitTransactionSignature(transaction));
        let promise, tracker = null;
        if (side === 'kit') {
            const factory = durable ? kitNs.sendAndConfirmDurableNonceTransactionFactory : kitNs.sendAndConfirmTransactionFactory;
            promise = factory({ rpc: world.rpc, rpcSubscriptions: world.rpcSubscriptions })(transaction, { commitment });
        } else {
            tracker = artemisConfirmation.createArtemisConfirmationTracker(world.rpc, { clock: world.clock,
                subscriptions: side === 'subscribed' ? world.rpcSubscriptions : undefined, ...trackerOptions });
            promise = tracker.sendAndConfirm(transaction, { commitment });
        }
        const seen = { state: 'pending' };
        promise.then(value => { seen.state = 'resolved'; seen.value = value; }, error => { seen.state = 'rejected'; seen.error = error; });
        await script(world, seen, getArtemisKitTransactionSignature(transaction));
        outcomes[side] = { ...seen, world, transaction, stats: tracker && tracker.stats() };
        if (tracker) tracker.close();
        await world.settle();
    }
    return outcomes;
}

test("the tracker and Kit's send-and-confirm reach the same verdict on a scripted cluster", async () => {
    // Lands and is confirmed.
    const landed = await confirmationSides(async world => ({
        transaction: await confirmationTransaction({ blockhash: CONFIRMATION_BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(60000) }),
        before: (each, signature) => { each.onSend = () => each.land(signature); },
        script: each => each.advance(4000)
    }));
    assert.equal(landed.kit.state, 'resolved');
    for (const side of ['polling', 'subscribed']) {
        assert.equal(landed[side].state, 'resolved', side);
        assert.equal(landed[side].value.status, 'confirmed');
    }
    // A status names the slot of the transaction, and a notification the slot it was issued for.
    assert.equal(landed.polling.value.slot, 1000n);
    assert.equal(landed.subscribed.value.slot, 1002n);
    assert.equal(landed.subscribed.stats.notifications, 1);
    assert.equal(landed.subscribed.stats.statusRequests, 0);
    // Each sends the bytes Kit encodes for its transaction, with the options Kit sends.
    for (const side of ['kit', 'polling', 'subscribed']) {
        const [wire, config] = landed[side].world.requests.find(each => each.method === 'sendTransaction').params;
        assert.equal(wire, kitNs.getBase64EncodedWireTransaction(landed[side].transaction), side);
        assert.deepEqual(config, { encoding: 'base64', preflightCommitment: 'confirmed' }, side);
    }

    // Lands with an error: the same error, by Kit's own reading of it.
    const err = { InstructionError: [0n, { Custom: 6001n }] };
    const failed = await confirmationSides(async world => ({
        transaction: await confirmationTransaction({ blockhash: CONFIRMATION_BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(60000) }),
        before: (each, signature) => { each.onSend = () => each.land(signature, err); },
        script: each => each.advance(4000)
    }));
    assert.equal(failed.kit.state, 'rejected');
    assert.ok(kitNs.isSolanaError(failed.kit.error, kitNs.SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM));
    for (const side of ['polling', 'subscribed']) {
        assert.equal(failed[side].error.reason, 'failed', side);
        const read = kitNs.getSolanaErrorFromTransactionError(failed[side].error.err);
        assert.deepEqual(read.context, failed.kit.error.context);
    }

    // Never lands: both say the block height was exceeded, for the same last valid height.
    const expired = await confirmationSides(async world => ({
        transaction: await confirmationTransaction({ blockhash: CONFIRMATION_BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(20000) }),
        trackerOptions: { resendIntervalMs: 0 },
        script: each => each.advance(24000)
    }));
    assert.ok(kitNs.isSolanaError(expired.kit.error, kitNs.SOLANA_ERROR__BLOCK_HEIGHT_EXCEEDED));
    for (const side of ['polling', 'subscribed']) {
        assert.equal(expired[side].error.reason, 'expired', side);
        assert.equal(expired[side].error.lastValidBlockHeight, expired.kit.error.context.lastValidBlockHeight);
        assert.ok(expired[side].error.blockHeight > expired[side].error.lastValidBlockHeight);
    }

    // A durable nonce transaction lands, and its own advance of the nonce is not taken for an invalidation.
    const nonceLifetime = { nonce: confirmationNonce(1), nonceAccountAddress: confirmationNonceAccount };
    const durable = await confirmationSides(async world => ({
        transaction: await confirmationTransaction(nonceLifetime),
        before: (each, signature) => {
            each.nonces.set(confirmationNonceAccount, confirmationNonce(1));
            each.onSend = () => { each.land(signature); each.setNonce(confirmationNonceAccount, confirmationNonce(2)); };
        },
        script: each => each.advance(6000)
    }));
    for (const side of ['kit', 'polling', 'subscribed']) assert.equal(durable[side].state, 'resolved', side);

    // Another transaction consumes the nonce: both report the nonce found in its place.
    const consumed = await confirmationSides(async world => ({
        transaction: await confirmationTransaction(nonceLifetime),
        before: each => { each.nonces.set(confirmationNonceAccount, confirmationNonce(1)); },
        script: async each => {
            await each.advance(3000);
            each.setNonce(confirmationNonceAccount, confirmationNonce(3));
            await each.advance(4000);
        }
    }));
    assert.ok(kitNs.isSolanaError(consumed.kit.error, kitNs.SOLANA_ERROR__INVALID_NONCE));
    for (const side of ['polling', 'subscribed']) {
        assert.equal(consumed[side].error.reason, 'nonce-invalid', side);
        assert.equal(consumed[side].error.actualNonce, consumed.kit.error.context.actualNonceValue);
        assert.equal(consumed[side].error.expectedNonce, consumed.kit.error.context.expectedNonceValue);
    }

    // The nonce account does not exist.
    const missing = await confirmationSides(async () => ({
        transaction: await confirmationTransaction(nonceLifetime),
        script: each => each.advance(4000)
    }));
    assert.ok(kitNs.isSolanaError(missing.kit.error, kitNs.SOLANA_ERROR__NONCE_ACCOUNT_NOT_FOUND));
    for (const side of ['polling', 'subscribed']) {
        assert.equal(missing[side].error.reason, 'nonce-invalid', side);
        assert.equal(missing[side].error.actualNonce, null);
        assert.equal(missing[side].error.nonceAccountAddress, missing.kit.error.context.nonceAccountAddress);
    }
});

test('where the tracker and Kit differ: what each reports when the cluster or the connection misbehaves', async t => {
    const blockhashLifetime = world => ({ blockhash: CONFIRMATION_BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(20000) });
    const expiredInKit = outcome => kitNs.isSolanaError(outcome.error, kitNs.SOLANA_ERROR__BLOCK_HEIGHT_EXCEEDED);

    // The first copy never reaches a leader. Kit sends once and reports expiry; the tracker's second copy lands.
    const dropped = await confirmationSides(async world => ({
        transaction: await confirmationTransaction(blockhashLifetime(world)),
        before: (each, signature) => {
            let copies = 0;
            each.onSend = () => { if (++copies === 2) each.land(signature); };
        },
        script: each => each.advance(24000)
    }));
    assert.ok(expiredInKit(dropped.kit));
    assert.equal(dropped.kit.world.count('sendTransaction'), 1);
    for (const side of ['polling', 'subscribed']) {
        assert.equal(dropped[side].value.status, 'confirmed', side);
        assert.equal(dropped[side].world.count('sendTransaction'), 2);
    }

    // The socket stays open and the signature notification never comes. The transaction lands all the
    // same: Kit reports that its block height was exceeded, and the tracker confirms it by asking.
    const silent = await confirmationSides(async world => ({
        transaction: await confirmationTransaction(blockhashLifetime(world)),
        before: each => { each.muted.add('signature'); },
        script: async (each, seen, signature) => {
            await each.advance(1200);
            each.land(signature);
            await each.advance(24000);
        }
    }));
    assert.ok(expiredInKit(silent.kit), 'Kit reports a landed transaction as expired');
    assert.equal(silent.kit.world.landed.size, 1);
    for (const side of ['polling', 'subscribed']) assert.equal(silent[side].value.status, 'confirmed', side);

    // A subscription cannot be opened. Kit fails the confirmation with that error; the tracker polls.
    const refused = new Error('subscriptions are not available');
    const closed = await confirmationSides(async world => ({
        transaction: await confirmationTransaction(blockhashLifetime(world)),
        before: (each, signature) => {
            each.fail = method => method === 'signatureSubscribe' || method === 'slotSubscribe' ? refused : undefined;
            each.onSend = () => each.land(signature);
        },
        script: each => each.advance(4000)
    }));
    assert.equal(closed.kit.error, refused);
    for (const side of ['polling', 'subscribed']) assert.equal(closed[side].value.status, 'confirmed', side);

    // One status request fails. Kit fails the confirmation with it; the tracker asks again.
    const outage = new TypeError('fetch failed');
    const flaky = await confirmationSides(async world => ({
        transaction: await confirmationTransaction(blockhashLifetime(world)),
        before: (each, signature) => {
            let failures = 0;
            each.fail = method => method === 'getSignatureStatuses' && failures++ === 0 ? outage : undefined;
            each.onSend = () => each.land(signature);
        },
        script: each => each.advance(4000)
    }));
    assert.equal(flaky.kit.error, outage);
    for (const side of ['polling', 'subscribed']) assert.equal(flaky[side].value.status, 'confirmed', side);

    // The transaction fails in a block that is then dropped, and succeeds in the block that replaces it.
    // Kit reports the failure it saw at `processed`; the tracker reports what was confirmed.
    const forked = await confirmationSides(async world => ({
        transaction: await confirmationTransaction(blockhashLifetime(world)),
        before: (each, signature) => { each.onSend = () => each.land(signature, { InstructionError: [0n, { Custom: 1n }] }); },
        script: async (each, seen, signature) => {
            await each.advance(400);
            each.landed.delete(signature);
            await each.advance(400);
            each.land(signature);
            await each.advance(4000);
        }
    }));
    assert.ok(kitNs.isSolanaError(forked.kit.error, kitNs.SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM));
    for (const side of ['polling', 'subscribed']) assert.equal(forked[side].value.status, 'confirmed', side);
    t.diagnostic('five scripted faults: Kit reports expiry twice for a transaction that could land or had landed, fails twice on a ' +
        'connection error, and reports one failure from a dropped block; the tracker confirms all five');
});

test("requests for transactions in flight together: one status request for all, against Kit's two requests and two subscriptions each", async t => {
    const counts = {};
    for (const total of [1, 25, 100]) {
        for (const side of ['kit', 'polling']) {
            const world = createConfirmationWorld();
            const transactions = [];
            for (let i = 0; i < total; i++) {
                transactions.push(await confirmationTransaction({ blockhash: CONFIRMATION_BLOCKHASH, lastValidBlockHeight: world.lastValidAfter(60000) }));
            }
            const signatures = new Map(transactions.map(transaction => [Buffer.from(encodeWithoutKit(transaction)).toString('base64'),
                getArtemisKitTransactionSignature(transaction)]));
            world.onSend = wire => world.land(signatures.get(wire));
            const tracker = side === 'kit' ? null : artemisConfirmation.createArtemisConfirmationTracker(world.rpc, { clock: world.clock });
            const send = side === 'kit' ? kitNs.sendAndConfirmTransactionFactory({ rpc: world.rpc, rpcSubscriptions: world.rpcSubscriptions })
                : (transaction, config) => tracker.sendAndConfirm(transaction, config);
            let confirmed = 0;
            const all = Promise.all(transactions.map(transaction => send(transaction, { commitment: 'confirmed' }).then(() => { confirmed++; })));
            await world.advance(2000);
            await all;
            assert.equal(confirmed, total);
            counts[side + ' ' + total] = { sends: world.count('sendTransaction'), statuses: world.count('getSignatureStatuses'),
                heights: world.count('getEpochInfo'), subscriptions: world.opened.length };
        }
        assert.deepEqual(counts['kit ' + total], { sends: total, statuses: total, heights: total, subscriptions: 2 * total });
        assert.deepEqual(counts['polling ' + total], { sends: total, statuses: 2, heights: 0, subscriptions: 0 });
    }
    t.diagnostic('100 transactions landing together, requests after the sends: Kit 200 HTTP requests and 200 subscriptions; the tracker ' +
        counts['polling 100'].statuses + ' HTTP requests and no subscription');
});

test('devnet tells a landed signature, a failed one and one that can no longer land apart', { skip: !live }, async t => {
    const endpoint = process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com';
    const rpc = createArtemisRpc(endpoint);
    const tracker = artemisConfirmation.createArtemisConfirmationTracker(rpc, { pollIntervalMs: 1000, lifetimeCheckDelayMs: 0 });
    t.after(() => tracker.close());
    // Recent signatures of a busy program: some landed without an error and some with one.
    const recent = await rpc.getSignaturesForAddress('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', { limit: 40, commitment: 'confirmed' }).send();
    const good = recent.find(each => each.err === null), bad = recent.find(each => each.err !== null);
    assert.ok(good, 'a recent transaction without an error');
    const confirmed = await tracker.confirm(good.signature, { commitment: 'confirmed' });
    assert.equal(confirmed.slot, good.slot);
    assert.ok(['confirmed', 'finalized'].includes(confirmed.confirmationStatus));
    if (bad) {
        const failure = await tracker.watch(bad.signature, { commitment: 'confirmed' });
        assert.equal(failure.status, 'failed');
        assert.deepEqual(failure.err, bad.err);
        assert.equal(failure.slot, bad.slot);
    }
    // A transaction signed with a key made here and never sent, whose last valid block height has just
    // passed. Nothing is submitted: the node is only asked what it knows.
    const throwaway = createArtemisKeyPairSigner(crypto.getRandomValues(new Uint8Array(32)));
    const [{ value: latest }, height] = await Promise.all([rpc.getLatestBlockhash({ commitment: 'confirmed' }).send(),
        rpc.getBlockHeight({ commitment: 'confirmed' }).send()]);
    const unsent = await signArtemisKitTransactionMessage({ version: 0, feePayer: throwaway,
        lifetimeConstraint: { blockhash: latest.blockhash, lastValidBlockHeight: height - 1n }, instructions: [] });
    const started = Date.now();
    const before = tracker.stats();
    const verdict = await tracker.watch(unsent);
    const elapsed = Date.now() - started, after = tracker.stats();
    assert.equal(verdict.status, 'expired');
    assert.equal(verdict.signature, getArtemisKitTransactionSignature(unsent));
    assert.ok(verdict.blockHeight >= height);
    // One with its lifetime ahead of it is still being waited for when the test stops waiting.
    const open = await signArtemisKitTransactionMessage({ version: 0, feePayer: throwaway, lifetimeConstraint: latest, instructions: [] });
    const controller = new AbortController();
    const waiting = tracker.watch(open, { abortSignal: controller.signal }).then(() => 'settled', () => 'aborted');
    await new Promise(resolve => setTimeout(resolve, 3000));
    controller.abort();
    assert.equal(await waiting, 'aborted');
    const stats = tracker.stats();
    assert.equal(stats.sendRequests + stats.resends, 0, 'nothing was sent');
    // Kit's client reads the same statuses from the same node.
    const viaKit = await createSolanaRpc(endpoint).getSignatureStatuses([good.signature, getArtemisKitTransactionSignature(unsent)]).send();
    assert.equal(viaKit.value[0].slot, good.slot);
    assert.equal(viaKit.value[1], null);
    t.diagnostic('confirmed ' + good.signature.slice(0, 8) + '… at slot ' + good.slot + (bad ? ', read the failure of ' + bad.signature.slice(0, 8) + '…' : '') +
        ', and found an unsent transaction expired in ' + elapsed + ' ms with ' + (after.statusRequests - before.statusRequests) +
        ' status and ' + (after.heightRequests - before.heightRequests) + ' height requests');
});

// A local `solana-test-validator`, named by ARTEMIS_LOCAL_VALIDATOR (its HTTP address). Every key is made here and discarded.
const localValidator = process.env.ARTEMIS_LOCAL_VALIDATOR;
test('a local validator lands a plan through the sender, and reports a failure, a spent nonce and an expiry', { skip: !localValidator, timeout: 240000 }, async t => {
    const rpc = createArtemisRpc(localValidator);
    const tracker = artemisConfirmation.createArtemisConfirmationTracker(rpc);
    t.after(() => tracker.close());
    const system = artemisSystemProgram();
    const fresh = () => createArtemisKeyPairSigner(crypto.getRandomValues(new Uint8Array(32)));
    const payer = fresh();
    await tracker.airdrop({ recipientAddress: payer.address, lamports: 50_000_000_000n });
    assert.equal((await rpc.getBalance(payer.address, { commitment: 'confirmed' }).send()).value, 50_000_000_000n);

    // 240 transfers: planned, given a blockhash, signed, sent and confirmed.
    const recipients = Array.from({ length: 240 }, () => fresh().address);
    const plan = artemisPlans.planArtemisTransactions(
        artemisPlans.artemisParallelPlan(recipients.map(destination => system.instructions.transferSol({ source: payer, destination, amount: 1_000_000n }))),
        { createTransactionMessage: () => ({ version: 0, feePayer: payer, instructions: [] }) });
    const execute = artemisConfirmation.createArtemisTransactionMessageSender({ rpc, tracker, signTransactionMessage: signArtemisKitTransactionMessage });
    const before = tracker.stats();
    const started = Date.now();
    const summary = artemisPlans.summarizeArtemisPlanResult(await artemisPlans.createArtemisTransactionPlanExecutor({ executeTransactionMessage: execute })(plan));
    const elapsed = Date.now() - started, after = tracker.stats();
    assert.equal(summary.successful, true);
    const held = await rpc.getMultipleAccounts(recipients.slice(0, 100), { commitment: 'confirmed' }).send();
    assert.ok(held.value.every(account => account !== null && account.lamports === 1_000_000n));
    const statuses = await rpc.getSignatureStatuses(summary.successfulTransactions.map(single => single.context.signature)).send();
    assert.ok(statuses.value.every((status, i) => status !== null && status.err === null && status.slot === summary.successfulTransactions[i].context.slot));

    // A failure on chain carries the node's error, and preflight refuses the same transfer before it is sent.
    const { value: latest } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const overdraft = amount => signArtemisKitTransactionMessage({ version: 0, feePayer: payer, lifetimeConstraint: latest,
        instructions: [system.instructions.transferSol({ source: payer, destination: recipients[0], amount })] });
    const failure = await tracker.sendAndConfirm(await overdraft(900_000_000_000n), { skipPreflight: true }).catch(error => error);
    assert.equal(failure.reason, 'failed');
    assert.deepEqual(failure.err, { InstructionError: [0n, { Custom: 1n }] });
    assert.equal(system.findError(failure).name, 'resultWithNegativeLamports');
    const refusal = await tracker.sendAndConfirm(await overdraft(900_000_000_001n)).catch(error => error);
    assert.ok(refusal instanceof ArtemisRpcError);
    assert.equal(tracker.stats().pending, 0);

    // Kit's send-and-confirm and the tracker confirm transfers on the same node.
    const transfer = async amount => signArtemisKitTransactionMessage({ version: 0, feePayer: payer,
        lifetimeConstraint: (await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()).value,
        instructions: [system.instructions.transferSol({ source: payer, destination: recipients[1], amount })] });
    const kitSend = kitNs.sendAndConfirmTransactionFactory({ rpc: createSolanaRpc(localValidator),
        rpcSubscriptions: createSolanaRpcSubscriptions(localValidator.replace(/^http/, 'ws').replace(/:(\d+)$/, (all, port) => ':' + (Number(port) + 1))) });
    await kitSend(await transfer(11n), { commitment: 'confirmed' });
    assert.equal((await tracker.sendAndConfirm(await transfer(12n))).status, 'confirmed');
    assert.equal((await rpc.getBalance(recipients[1], { commitment: 'confirmed' }).send()).value, 1_000_023n);

    // A transaction that is signed and never sent. It is watched while the nonce steps below run.
    const unsent = await overdraft(5n);
    const expiryStarted = Date.now();
    const expiry = artemisConfirmation.createArtemisConfirmationTracker(rpc);
    t.after(() => expiry.close());
    const expired = expiry.watch(unsent);

    // A durable nonce is spent by one transaction, and a second one signed on it can no longer land.
    const nonceKey = fresh();
    await execute({}, { version: 0, feePayer: payer, instructions: [
        system.instructions.createAccount({ payer, newAccount: nonceKey, lamports: 1_447_680n, space: 80n, programAddress: '11111111111111111111111111111111' }),
        system.instructions.initializeNonceAccount({ nonceAccount: nonceKey.address, nonceAuthority: payer.address })] });
    const nonceOf = async () => system.accounts.nonce.decode(Buffer.from((await rpc.getAccountInfo(nonceKey.address,
        { commitment: 'confirmed', encoding: 'base64' }).send()).value.data[0], 'base64')).blockhash;
    const nonce = await nonceOf();
    const durable = amount => signArtemisKitTransactionMessage({ version: 0, feePayer: payer,
        lifetimeConstraint: { nonce, nonceAccountAddress: nonceKey.address },
        instructions: [system.instructions.advanceNonceAccount({ nonceAccount: nonceKey.address, nonceAuthority: payer }),
            system.instructions.transferSol({ source: payer, destination: recipients[2], amount })] });
    const spend = await durable(7n), stale = await durable(8n);
    assert.equal((await tracker.sendAndConfirm(spend)).status, 'confirmed');
    const invalid = await tracker.watch(stale);
    assert.equal(invalid.status, 'nonce-invalid');
    assert.equal(invalid.expectedNonce, nonce);
    assert.equal(invalid.actualNonce, await nonceOf());

    const outcome = await expired;
    assert.equal(outcome.status, 'expired');
    assert.equal(outcome.lastValidBlockHeight, latest.lastValidBlockHeight);
    assert.equal((await rpc.getSignatureStatuses([getArtemisKitTransactionSignature(unsent)]).send()).value[0], null);
    t.diagnostic('240 transfers in ' + summary.successfulTransactions.length + ' transactions confirmed in ' + elapsed + ' ms with ' +
        (after.statusRequests - before.statusRequests) + ' status requests; an unsent transaction was reported expired after ' +
        Math.round((Date.now() - expiryStarted) / 1000) + ' s at block height ' + outcome.blockHeight + ', one past its last valid height, with ' +
        expiry.stats().statusRequests + ' status and ' + expiry.stats().heightRequests + ' height requests');
});

import { ArtemisRpcHttpError } from '@selenus/artemis-kit-adapter/rpc';

/**
 * React Native's fetch is the whatwg-fetch package over React Native's XMLHttpRequest, and its AbortController is
 * the abort-controller package. Both packages are the real ones here; the XMLHttpRequest answers from a script.
 */
test('the Fetch host and the RPC API work over the fetch and AbortController packages React Native installs', async () => {
    const require = createRequire(import.meta.url);
    const polyfill = require('whatwg-fetch'), { AbortController: PackageAbortController } = require('abort-controller');
    const sent = [];
    let answer;
    class ScriptedXhr {
        constructor() { this.headers = {}; this.readyState = 0; this.responseURL = ''; this.responseText = ''; sent.push(this); }
        open(method, url) { this.method = method; this.url = url; }
        setRequestHeader(name, value) { this.headers[name.toLowerCase()] = value; }
        getAllResponseHeaders() { return this.responseHeaders; }
        send(body) { this.body = body; if (answer) this.finish(answer(this)); }
        finish({ status = 200, url = this.url, text, headers = 'Content-Type: application/json\r\n' }) {
            Object.assign(this, { status, statusText: '', responseURL: url, responseText: text, responseHeaders: headers, readyState: 4 });
            this.onreadystatechange?.(); this.onload();
        }
        abort() { this.aborted = true; this.readyState = 4; this.onreadystatechange?.(); this.onabort(); }
    }
    const saved = { XMLHttpRequest: globalThis.XMLHttpRequest, Headers: globalThis.Headers };
    // The host builds its headers with the platform's Headers class, which on React Native is the package's.
    Object.assign(globalThis, { XMLHttpRequest: ScriptedXhr, Headers: polyfill.Headers });
    try {
        const response = new polyfill.Response('{}');
        assert.equal(response.body, undefined, 'this fetch has no response stream');
        const host = createArtemisFetchRpcHost('https://rpc.example.test', { fetch: polyfill.fetch, headers: { 'x-client': 'artemis' } });
        const body = '{"jsonrpc":"2.0","id":"1","method":"getSlot","params":["λ"]}';
        answer = () => ({ text: '{"jsonrpc":"2.0","id":"1","result":18446744073709551615}' });
        assert.equal(await host.request(body), '{"jsonrpc":"2.0","id":"1","result":18446744073709551615}');
        const [request] = sent.splice(0);
        assert.equal(request.method, 'POST'); assert.equal(request.url, 'https://rpc.example.test/'); assert.equal(request.withCredentials, false);
        assert.deepEqual(request.headers, { 'content-type': 'application/json', accept: 'application/json', 'x-client': 'artemis' });
        assert.deepEqual(request.body, new TextEncoder().encode(body));

        // The whole RPC API runs on it, with a u64 kept exact.
        const rpc = createArtemisRpc('https://rpc.example.test', { fetch: polyfill.fetch });
        answer = xhr => ({ text: '{"jsonrpc":"2.0","id":' + JSON.stringify(JSON.parse(new TextDecoder().decode(xhr.body)).id) + ',"result":18446744073709551615}' });
        assert.equal(await rpc.getSlot().send(), 18446744073709551615n);
        sent.length = 0;

        // This fetch follows a redirect whatever it is asked. The response says where it came from, and is refused.
        answer = () => ({ url: 'https://elsewhere.example/', text: '{"jsonrpc":"2.0","id":"1","result":1}' });
        await assert.rejects(host.request(body), error => error instanceof ArtemisKitRpcProtocolError && /non-redirected/.test(error.message));
        answer = () => ({ url: 'https://rpc.example.test/moved', text: '{"moved":true}' });
        assert.equal(await host.request(body), '{"moved":true}');
        answer = () => ({ status: 429, text: 'slow down' });
        await assert.rejects(host.request(body), error => error instanceof ArtemisRpcHttpError && error.status === 429);
        answer = () => ({ text: 'x'.repeat(40) });
        await assert.rejects(createArtemisFetchRpcHost('https://rpc.example.test', { fetch: polyfill.fetch, maxResponseBytes: 39 }).request(body), /exceeds byte bound/);
        sent.length = 0;

        // Cancellation with a controller whose signal carries no reason: the request is taken back from the
        // platform, and the caller sees an abort.
        answer = undefined;
        const controller = new PackageAbortController();
        assert.equal('reason' in controller.signal, false);
        const pending = host.request(body, controller.signal);
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(sent.length, 1); assert.equal(sent[0].aborted, undefined);
        controller.abort();
        await assert.rejects(pending, { name: 'AbortError' });
        assert.equal(sent[0].aborted, true);
        await assert.rejects(host.request(body, controller.signal), { name: 'AbortError' });
        assert.equal(sent.length, 1, 'nothing is sent for a signal that had already aborted');
    } finally { Object.assign(globalThis, saved); }
});

test('TypeScript numeric, mixed and string enum members agree with Kit', () => {
    const numeric = { 3: 'Run', 10: 'Stop', Run: 3, Stop: 10 };
    for (const members of [numeric, { ...numeric, Other: 'other' }, { A: 'B', B: 'A' }]) {
        for (const literal of members === numeric ? [true, false] : [false]) {
            const reference = kitNs.getEnumCodec(members, { useValuesAsDiscriminators: literal, size: kitNs.getU16Codec() });
            const layout = compileArtemisLayout({ kind: 'tsEnum', members, tag: 'u16', useValuesAsDiscriminators: literal });
            for (const name of Object.keys(members).filter(x => isNaN(Number(x)))) {
                for (const input of [name, members[name]]) {
                    const bytes = reference.encode(input);
                    assert.deepEqual(layout.encode(input), bytes);
                    assert.deepEqual(layout.decode(bytes), reference.decode(bytes));
                }
            }
        }
    }
});

test('Kit options compose inside Artemis layouts and offset codecs', () => {
    const word = kitNs.getU16Codec();
    const item = { kind: 'option', representation: 'kit', item: 'u16' };
    for (const [extra, config] of [[{}, {}], [{ fixed: true }, { noneValue: 'zeroes' }],
        [{ tag: 'none', noneValue: Uint8Array.of(1, 7) }, { prefix: null, noneValue: Uint8Array.of(1, 7) }]]) {
        const layout = asArtemisCodec(compileArtemisLayout({ ...item, ...extra }));
        const kit = kitNs.getOptionCodec(word, config);
        for (const input of [kitNs.none(), kitNs.some(7), kitNs.some(65535)]) {
            const bytes = kit.encode(input);
            assert.deepEqual(layout.encode(input), bytes);
            assert.deepEqual(layout.read(bytes, 0), kit.read(bytes, 0));
        }
    }
    const nested = compileArtemisLayout({ ...item, item });
    const kit = kitNs.getOptionCodec(kitNs.getOptionCodec(word));
    for (const value of [kitNs.none(), kitNs.some(kitNs.none()), kitNs.some(kitNs.some(3))]) {
        assert.deepEqual(nested.encode(value), kit.encode(value));
        assert.deepEqual(nested.decode(kit.encode(value)), value);
    }
});

test('enum and integer failures expose Kit codes and context', () => {
    const members = { 5: 'Red', 12: 'Blue', Red: 5, Blue: 12 };
    const layout = compileArtemisLayout({ kind: 'tsEnum', members, useValuesAsDiscriminators: true });
    const kit = kitNs.getEnumCodec(members, { useValuesAsDiscriminators: true });
    const word = compileArtemisLayout('u16'), u16 = kitNs.getU16Codec();
    function compare(left, right) {
        let expected;
        assert.throws(right, error => !!(expected = error.context));
        assert.throws(left, error => {
            assert.ok(kitNs.isSolanaError(error, expected.__code));
            assert.deepEqual(error.context, expected);
            return true;
        });
    }
    compare(() => layout.encode('red'), () => kit.encode('red'));
    compare(() => layout.decode(Uint8Array.of(2)), () => kit.decode(Uint8Array.of(2)));
    compare(() => compileArtemisLayout({ kind: 'tsEnum', members: { A: 'a' }, useValuesAsDiscriminators: true }),
        () => kitNs.getEnumCodec({ A: 'a' }, { useValuesAsDiscriminators: true }));
    compare(() => word.encode(65536), () => u16.encode(65536));
    for (const b of [new Uint8Array(), Uint8Array.of(1)]) compare(() => word.decode(b), () => u16.decode(b));
});

import { artemisOffchainMessage, encodeArtemisOffchainMessage, decodeArtemisOffchainMessage, compileArtemisOffchainMessage, encodeArtemisOffchainEnvelope,
    decodeArtemisOffchainEnvelope, signArtemisOffchainEnvelope, signArtemisOffchainMessage, verifyArtemisOffchainEnvelope, ArtemisOffchainError } from '@selenus/artemis-kit-adapter/offchain';

test('off-chain messages are the bytes Kit writes, and each side signs for and verifies the other', async () => {
    const char = String.fromCharCode, plain = value => JSON.parse(JSON.stringify(value));
    const kitMessages = kitNs.getOffchainMessageCodec(), kitEnvelopes = kitNs.getOffchainMessageEnvelopeCodec();
    let state = 77;
    const next = n => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 12) % n;
    const glyphs = ['a', 'Z', ' ', '~', char(0xe9), char(0x20ac), char(0xd83d, 0xde00), char(10)];
    let bothRead = 0, bothRefuse = 0, stricter = 0, kept = 0;
    for (let round = 0; round < 3000; round++) {
        const requiredSignatories = Array.from({ length: 1 + next(4) }, (_, i) => ({ address: encodeArtemisAddress(Uint8Array.from({ length: 32 }, (_, at) => at === 0 ? i : next(256))) }));
        let body = '';
        for (let i = 1 + next(40); i > 0; i--) body += glyphs[next(glyphs.length)];
        const format = /^[ -~]+$/.test(body) ? next(3) : 1 + next(2);
        const message = next(2) ? { version: 1, content: body, requiredSignatories }
            : { version: 0, applicationDomain: requiredSignatories[0].address, content: { format, text: body }, requiredSignatories };
        const bytes = encodeArtemisOffchainMessage(message);
        assert.deepEqual(bytes, new Uint8Array(kitMessages.encode(message)));
        assert.deepEqual(plain(decodeArtemisOffchainMessage(bytes)), plain(kitMessages.decode(bytes)));
        // The same bytes with one bit changed, one byte replaced, the end cut off, or a byte added.
        const damaged = Uint8Array.from(bytes), kind = next(4);
        if (kind === 0) damaged[next(damaged.length)] ^= 1 << next(8);
        else if (kind === 1) damaged[next(damaged.length)] = next(256);
        const input = kind === 2 ? damaged.subarray(0, next(damaged.length)) : kind === 3 ? Uint8Array.from([...damaged, next(256)]) : damaged;
        let ours, theirs, refusal;
        try { ours = decodeArtemisOffchainMessage(input); } catch (error) { assert.ok(error instanceof ArtemisOffchainError, String(error)); refusal = error; }
        try { theirs = kitMessages.decode(input); } catch { /* Kit refuses */ }
        const text = ours && (ours.version === 0 ? ours.content.text : ours.content);
        if (ours && (text.includes(char(0)) || text.startsWith(char(0xfeff)))) {
            // Damage made a NUL or a leading byte order mark. Kit drops it from the text, then refuses a version 0 message for its length.
            const dropped = text.replace(/^\ufeff/, '').split(char(0)).join('');
            if (theirs) assert.deepEqual(plain(theirs), plain(ours.version === 0 ? { ...ours, content: { ...ours.content, text: dropped } } : { ...ours, content: dropped }));
            kept++;
        }
        else if (ours) { assert.ok(theirs, 'Artemis read what Kit refuses'); assert.deepEqual(plain(ours), plain(theirs)); bothRead++; }
        else if (!theirs) bothRefuse++;
        // Kit reads ill-formed text as U+FFFD, and takes a version 0 signatory named twice.
        else {
            const kitText = theirs.version === 0 ? theirs.content.text : theirs.content, named = theirs.requiredSignatories.map(s => s.address);
            if (refusal.reason === 'invalid-signatories') assert.ok(new Set(named).size < named.length, 'refused signatories Kit read as distinct');
            else { assert.equal(refusal.reason, 'malformed'); assert.ok(kitText.includes(char(0xfffd)), 'refused text Kit read without a replacement character: ' + refusal.message); }
            stricter++;
        }
    }
    assert.ok(bothRead > 1000 && bothRefuse > 300 && stricter > 100 && stricter < 600 && kept > 0 && kept < 30, [bothRead, bothRefuse, stricter, kept].join(' '));

    const seeds = [7, 9].map(n => new Uint8Array(32).fill(n));
    const [a, b] = seeds.map(seed => createArtemisKeyPair(seed));
    const kitPairs = await Promise.all(seeds.map(seed => createKeyPairFromPrivateKeyBytes(seed)));
    const kitSigners = await Promise.all(seeds.map(seed => createKeyPairSignerFromPrivateKeyBytes(seed)));
    const text = 'Sign in ' + char(0x2014) + ' h' + char(0xe9) + 'llo';
    for (const message of [artemisOffchainMessage(text, { signatories: [a.address, b.address] }),
        artemisOffchainMessage(text, { signatories: [b.address, a.address], applicationDomain: a.address }),
        artemisOffchainMessage('plain text', { signatories: [b.address, a.address], applicationDomain: b.address })]) {
        const ours = await signArtemisOffchainEnvelope([a, b], compileArtemisOffchainMessage(message));
        const theirs = await kitNs.signOffchainMessageEnvelope(kitPairs, kitNs.compileOffchainMessageEnvelope(message));
        assert.deepEqual(Object.keys(ours.signatures), Object.keys(theirs.signatures));
        assert.deepEqual(encodeArtemisOffchainEnvelope(ours), new Uint8Array(kitEnvelopes.encode(theirs)));
        assert.equal(verifyArtemisOffchainEnvelope(theirs).valid, true);
        await kitNs.verifyOffchainMessageEnvelope(ours);
        const half = await kitNs.partiallySignOffchainMessageEnvelope([kitPairs[0]], kitNs.compileOffchainMessageEnvelope(message));
        assert.deepEqual(verifyArtemisOffchainEnvelope(half).missing, [b.address]);
        const wire = encodeArtemisOffchainEnvelope(half);
        assert.deepEqual(wire, new Uint8Array(kitEnvelopes.encode(half)));
        assert.deepEqual(plain(decodeArtemisOffchainEnvelope(wire)), plain(kitEnvelopes.decode(wire)));
        // Kit's signers sign through Artemis, and Artemis's signers through Kit.
        const signerOf = (list, signatory) => list[signatory.address === a.address ? 0 : 1];
        const withKitSigners = await signArtemisOffchainMessage({ ...message, requiredSignatories: message.requiredSignatories.map(s => signerOf(kitSigners, s)) });
        assert.deepEqual(encodeArtemisOffchainEnvelope(withKitSigners), encodeArtemisOffchainEnvelope(ours));
        const ownSigners = [a, b].map(pair => createArtemisKeyPairSigner(pair));
        const throughKit = await kitNs.signOffchainMessageWithSigners({ ...message, requiredSignatories: message.requiredSignatories.map(s => signerOf(ownSigners, s)) });
        assert.deepEqual(new Uint8Array(kitEnvelopes.encode(throughKit)), encodeArtemisOffchainEnvelope(ours));
        // A changed signature fails on both sides.
        const flipped = Uint8Array.from(ours.signatures[a.address]); flipped[0] ^= 1;
        const forged = { content: ours.content, signatures: { ...ours.signatures, [a.address]: flipped } };
        assert.deepEqual(verifyArtemisOffchainEnvelope(forged).invalid, [a.address]);
        await assert.rejects(kitNs.verifyOffchainMessageEnvelope(forged));
    }

    // Where the two differ, Artemis keeps to the text that was signed and to one signature a signatory.
    const one = [{ address: a.address }], head = encodeArtemisOffchainMessage({ version: 1, content: 'x', requiredSignatories: one }).subarray(0, 50);
    const reason = run => { try { run(); } catch (error) { return error.reason; } return 'read'; };
    for (const hidden of ['a' + char(0) + 'b', char(0xfeff) + 'a']) {
        // Kit writes these characters and drops them when it reads; its own version 0 message then fails its length check.
        const v1 = { version: 1, content: hidden, requiredSignatories: one }, v0 = { version: 0, applicationDomain: b.address, content: { format: 1, text: hidden }, requiredSignatories: one };
        assert.deepEqual(encodeArtemisOffchainMessage(v1), new Uint8Array(kitMessages.encode(v1)));
        assert.equal(decodeArtemisOffchainMessage(encodeArtemisOffchainMessage(v1)).content, hidden);
        assert.equal(kitMessages.decode(kitMessages.encode(v1)).content, hidden.replace(/[^a-z]/g, ''));
        assert.deepEqual(encodeArtemisOffchainMessage(v0), new Uint8Array(kitMessages.encode(v0)));
        assert.equal(decodeArtemisOffchainMessage(encodeArtemisOffchainMessage(v0)).content.text, hidden);
        assert.throws(() => kitMessages.decode(kitMessages.encode(v0)));
    }
    for (const body of [[0x80], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0x61, 0xe2, 0x82]]) {
        const bytes = Uint8Array.from([...head, ...body]);
        assert.ok(kitMessages.decode(bytes).content.includes(char(0xfffd)));
        assert.equal(reason(() => decodeArtemisOffchainMessage(bytes)), 'malformed');
        // Kit's envelope reader looks only at the signatories; Artemis reads the message it carries.
        const envelope = Uint8Array.from([1, ...new Uint8Array(64), ...bytes]);
        assert.deepEqual(Object.keys(kitEnvelopes.decode(envelope).signatures), [a.address]);
        assert.equal(reason(() => decodeArtemisOffchainEnvelope(envelope)), 'malformed');
    }
    const lone = { version: 1, content: 'a' + char(0xd800) + 'b', requiredSignatories: one };
    assert.deepEqual(Array.from(kitMessages.encode(lone).slice(50)), [0x61, 0xef, 0xbf, 0xbd, 0x62]);
    assert.equal(reason(() => encodeArtemisOffchainMessage(lone)), 'invalid-content');
    const twice = { version: 0, applicationDomain: b.address, content: { format: 0, text: 'x' }, requiredSignatories: [one[0], one[0]] };
    assert.equal(kitMessages.decode(kitMessages.encode(twice)).requiredSignatories.length, 2);
    assert.equal(reason(() => encodeArtemisOffchainMessage(twice)), 'invalid-signatories');
    assert.equal(reason(() => decodeArtemisOffchainMessage(new Uint8Array(kitMessages.encode(twice)))), 'invalid-signatories');
    const long = { version: 1, content: 'a'.repeat(65536), requiredSignatories: one };
    assert.equal(kitMessages.encode(long).length, 50 + 65536);
    assert.equal(reason(() => encodeArtemisOffchainMessage(long)), 'too-long');
    assert.deepEqual(encodeArtemisOffchainMessage({ ...long, content: 'a'.repeat(65535) }), new Uint8Array(kitMessages.encode({ ...long, content: 'a'.repeat(65535) })));
});

import { readArtemisTransaction, walkArtemisInstructions, nestArtemisInstructions, parseArtemisInstructions, ArtemisIntrospectionError } from '@selenus/artemis-kit-adapter/introspection';

test('a landed transaction is walked into the instructions Kit walks it into, from every encoding', () => {
    const plain = value => JSON.parse(JSON.stringify(value, (_, v) => typeof v === 'bigint' ? 'n' + v : v instanceof Uint8Array ? 'b' + Array.from(v).join(',') : v));
    const b58 = kitNs.getBase58Decoder(), b64 = kitNs.getBase64Decoder();
    let state = 4242;
    const next = n => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 12) % n;
    const key = () => encodeArtemisAddress(Uint8Array.from({ length: 32 }, () => next(256)));
    const tally = { legacy: 0, 0: 0, 1: 0, json: 0, tables: 0, inner: 0 };
    let sample;
    for (let round = 0; round < 600; round++) {
        const version = ['legacy', 0, 1][next(3)];
        const payer = key(), pool = Array.from({ length: 2 + next(10) }, key), programs = Array.from({ length: 1 + next(3) }, key);
        const instructions = Array.from({ length: next(6) }, () => {
            const accounts = Array.from({ length: next(5) }, () => ({ address: pool[next(pool.length)], role: next(4) }));
            const data = Uint8Array.from({ length: next(40) }, () => next(256));
            return { programAddress: programs[next(programs.length)], ...(accounts.length ? { accounts } : null), ...(data.length ? { data } : null) };
        });
        let message = kitNs.pipe(kitNs.createTransactionMessage({ version }),
            m => kitNs.setTransactionMessageFeePayer(payer, m),
            m => kitNs.setTransactionMessageLifetimeUsingBlockhash({ blockhash: key(), lastValidBlockHeight: 9n }, m),
            m => kitNs.appendTransactionMessageInstructions(instructions, m));
        const tables = {};
        if (version === 0 && next(3)) {
            for (let t = 1 + next(2); t > 0; t--) tables[key()] = [key(), ...pool.filter(() => next(2)), key()];
            message = kitNs.compressTransactionMessageUsingAddressLookupTables(message, tables);
        }
        const transaction = kitNs.compileTransaction(message);
        const wire = new Uint8Array(kitNs.getTransactionEncoder().encode(transaction));
        const compiledMessage = kitNs.getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
        const loadedAddresses = { writable: [], readonly: [] };
        for (const lookup of compiledMessage.addressTableLookups ?? []) {
            for (const i of lookup.writableIndexes) loadedAddresses.writable.push(tables[lookup.lookupTableAddress][i]);
            for (const i of lookup.readonlyIndexes) loadedAddresses.readonly.push(tables[lookup.lookupTableAddress][i]);
        }
        const loadedCount = loadedAddresses.writable.length + loadedAddresses.readonly.length, total = compiledMessage.staticAccounts.length + loadedCount;
        const outerCount = version === 1 ? compiledMessage.numInstructions : compiledMessage.instructions.length;
        const heights = next(2) === 0, innerInstructions = [];
        for (let index = 0; index < outerCount; index++) {
            if (next(2)) continue;
            let height = 1;
            innerInstructions.push({ index, instructions: Array.from({ length: 1 + next(5) }, () => {
                height = 2 + next(Math.min(height, 4));
                return { programIdIndex: next(total), accounts: Array.from({ length: next(4) }, () => next(total)),
                    data: b58.decode(Uint8Array.from({ length: next(12) }, () => next(256))), ...(heights ? { stackHeight: height } : null) };
            }) });
        }
        const meta = { err: null, innerInstructions, ...(version === 'legacy' && next(2) ? null : { loadedAddresses }) };
        const responses = [{ meta, version, transaction: [b64.decode(wire), 'base64'] }, { meta, version, transaction: [b58.decode(wire), 'base58'] }];
        if (version !== 1) {
            responses.push({ meta, version, transaction: { signatures: Object.keys(transaction.signatures).map(() => '1'.repeat(64)), message: {
                accountKeys: compiledMessage.staticAccounts, recentBlockhash: compiledMessage.lifetimeToken,
                header: { numRequiredSignatures: compiledMessage.header.numSignerAccounts, numReadonlySignedAccounts: compiledMessage.header.numReadonlySignerAccounts,
                    numReadonlyUnsignedAccounts: compiledMessage.header.numReadonlyNonSignerAccounts },
                instructions: compiledMessage.instructions.map(ix => ({ programIdIndex: ix.programAddressIndex, accounts: [...(ix.accountIndices ?? [])], data: b58.decode(ix.data ?? new Uint8Array()), stackHeight: 1 })),
                ...(version === 0 ? { addressTableLookups: (compiledMessage.addressTableLookups ?? []).map(l => ({ accountKey: l.lookupTableAddress, writableIndexes: l.writableIndexes, readonlyIndexes: l.readonlyIndexes })) } : null)
            } } });
            tally.json++;
        }
        for (const response of responses) {
            const decoded = kitNs.decodeTransactionFromRpcResponse(response);
            const theirs = kitNs.walkInstructions({ compiledMessage: decoded.compiledMessage, loadedAddresses: decoded.loadedAddresses, meta });
            const reading = readArtemisTransaction(response);
            assert.deepEqual(plain(reading.instructions), plain(theirs));
            assert.deepEqual(plain(reading.accounts), plain(kitNs.getAccountMetasFromCompiledTransactionMessage(decoded.compiledMessage, decoded.loadedAddresses)));
            assert.deepEqual(plain(reading.instructions.filter(each => each.trace.kind === 'outer').map(({ trace, ...rest }) => rest)),
                plain(kitNs.getInstructionsFromCompiledTransactionMessage(decoded.compiledMessage, decoded.loadedAddresses)));
            assert.deepEqual(plain(reading.instructions.filter(each => each.trace.kind === 'inner').sort((a, b) => a.trace.outerIndex - b.trace.outerIndex)),
                plain(kitNs.getInnerInstructionsFromMeta(meta, kitNs.getAccountMetasFromCompiledTransactionMessage(decoded.compiledMessage, decoded.loadedAddresses))));
            assert.deepEqual(plain(walkArtemisInstructions({ compiledMessage: decoded.compiledMessage, loadedAddresses: decoded.loadedAddresses, meta })), plain(theirs));
            assert.equal(reading.feePayer, payer);
            assert.equal(reading.lifetimeToken, compiledMessage.lifetimeToken);
            // The tree holds Kit's own walked instructions, each once, in the order walked.
            const flat = [];
            (function visit(nodes) { for (const node of nodes) { flat.push(node.instruction); visit(node.calls); } })(nestArtemisInstructions(theirs));
            assert.deepEqual(flat, theirs);
            tally.inner += theirs.length - outerCount;
            if (loadedCount && innerInstructions.length) sample = { response, compiledMessage: decoded.compiledMessage, meta, tables, loadedAddresses };
        }
        if (loadedCount) {
            assert.deepEqual(plain(readArtemisTransaction(wire, { meta: { innerInstructions }, addressesByLookupTableAddress: tables }).instructions), plain(readArtemisTransaction(responses[0]).instructions));
            tally.tables++;
        }
        tally[version]++;
    }
    assert.ok(tally.legacy > 150 && tally[0] > 150 && tally[1] > 150 && tally.tables > 30 && tally.inner > 1000, JSON.stringify(tally));

    // Where the two differ. Kit takes a version 0 message without the accounts it loads and fails only if an instruction
    // reaches one; with fewer than the message asks for it gives the wrong account an index. Artemis asks for exactly those accounts.
    const reason = run => { try { run(); } catch (error) { return error instanceof ArtemisIntrospectionError ? error.reason : String(error); } return 'read'; };
    const { response, compiledMessage, meta, tables, loadedAddresses } = sample;
    assert.equal(reason(() => readArtemisTransaction({ ...response, meta: { ...meta, loadedAddresses: undefined } })), 'lookups-unresolved');
    assert.equal(reason(() => walkArtemisInstructions({ compiledMessage, meta: { innerInstructions: [] } })), 'lookups-unresolved');
    assert.equal(kitNs.getAccountMetasFromCompiledTransactionMessage(compiledMessage).length, compiledMessage.staticAccounts.length);
    const short = { writable: loadedAddresses.writable.slice(1), readonly: [...loadedAddresses.readonly, loadedAddresses.readonly[0] ?? loadedAddresses.writable[0]] };
    assert.equal(kitNs.getAccountMetasFromCompiledTransactionMessage(compiledMessage, short).length, compiledMessage.staticAccounts.length + short.writable.length + short.readonly.length);
    assert.equal(reason(() => walkArtemisInstructions({ compiledMessage, loadedAddresses: short, meta: { innerInstructions: [] } })), 'lookups-unresolved');
    assert.equal(walkArtemisInstructions({ compiledMessage, addressesByLookupTableAddress: tables, meta }).length, kitNs.walkInstructions({ compiledMessage, loadedAddresses, meta }).length);
    // Inner instructions recorded for an instruction the message does not have: Kit appends them, Artemis refuses.
    const stray = { loadedAddresses, innerInstructions: [{ index: 200, instructions: [{ programIdIndex: 0, accounts: [], data: '' }] }] };
    assert.equal(kitNs.walkInstructions({ compiledMessage, loadedAddresses, meta: stray }).at(-1).trace.outerIndex, 200);
    assert.equal(reason(() => walkArtemisInstructions({ compiledMessage, loadedAddresses, meta: stray })), 'index-out-of-range');
    // A header that cannot describe the accounts: Kit computes roles from it, Artemis refuses.
    const bent = { ...compiledMessage, header: { ...compiledMessage.header, numReadonlyNonSignerAccounts: compiledMessage.staticAccounts.length + 3 } };
    assert.ok(kitNs.getAccountMetasFromCompiledTransactionMessage(bent, loadedAddresses).some(each => each.address === undefined));
    assert.equal(reason(() => walkArtemisInstructions({ compiledMessage: bent, loadedAddresses })), 'malformed');
    // Both refuse the jsonParsed encoding.
    const parsed = { meta: null, transaction: { signatures: [], message: { accountKeys: [], instructions: [], recentBlockhash: compiledMessage.lifetimeToken } } };
    assert.throws(() => kitNs.decodeTransactionFromRpcResponse(parsed));
    assert.equal(reason(() => readArtemisTransaction(parsed)), 'json-parsed');

    // A transfer compiled by Kit's generated client is named by the Artemis client, as an outer and as an invoked instruction.
    const source = { address: key(), signTransactions: async () => [] }, destination = key();
    const transfer = kitSystemClient.getTransferSolInstruction({ source, destination, amount: 77n });
    const compiled = kitNs.compileTransaction(kitNs.pipe(kitNs.createTransactionMessage({ version: 0 }), m => kitNs.setTransactionMessageFeePayer(source.address, m),
        m => kitNs.setTransactionMessageLifetimeUsingBlockhash({ blockhash: key(), lastValidBlockHeight: 9n }, m), m => kitNs.appendTransactionMessageInstructions([transfer], m)));
    const reading = readArtemisTransaction({ transaction: [b64.decode(kitNs.getTransactionEncoder().encode(compiled)), 'base64'],
        meta: { innerInstructions: [{ index: 0, instructions: [{ programIdIndex: 2, accounts: [0, 1], data: b58.decode(transfer.data), stackHeight: 2 }] }] } });
    const named = parseArtemisInstructions(reading.instructions, [artemisSystemProgram()]);
    assert.deepEqual(named.map(each => [each.instruction.trace.kind, each.program, each.parsed.name, each.parsed.data.amount, each.parsed.accounts.destination.address]),
        [['outer', 'system', 'transferSol', 77n, destination], ['inner', 'system', 'transferSol', 77n, destination]]);
    assert.deepEqual(kitSystemClient.parseTransferSolInstruction(reading.instructions[1]).data.amount, 77n);
});

test('devnet transactions that invoked other programs are read as Kit reads them', { skip: !live }, async t => {
    const rpc = createArtemisRpc(process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com');
    const pause = () => new Promise(resolve => setTimeout(resolve, 1500));
    // The public endpoint limits bursts: wait between requests and ask once more after a refusal.
    const ask = async pending => { await pause(); try { return await pending().send(); } catch { await pause(); await pause(); return pending().send(); } };
    const plain = value => JSON.parse(JSON.stringify(value, (_, v) => typeof v === 'bigint' ? 'n' + v : v instanceof Uint8Array ? 'b' + Array.from(v).join(',') : v));
    const config = { maxSupportedTransactionVersion: 1, commitment: 'confirmed' };
    const recent = await ask(() => rpc.getSignaturesForAddress('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', { limit: 6 }));
    const clients = [artemisSystemProgram(), artemisTokenProgram(), artemisAssociatedTokenProgram(), artemisComputeBudgetProgram()];
    let read = 0, invoked = 0, named = 0;
    const versions = new Set();
    for (const { signature } of recent) {
        if (read === 3) break;
        const inBase64 = await ask(() => rpc.getTransaction(signature, { ...config, encoding: 'base64' }));
        const inJson = await ask(() => rpc.getTransaction(signature, { ...config, encoding: 'json' }));
        if (!inBase64 || !inJson) continue;
        const reading = readArtemisTransaction(inBase64);
        assert.equal(reading.signatures[0], signature);
        const decoded = kitNs.decodeTransactionFromRpcResponse(inBase64);
        assert.deepEqual(plain(reading.instructions), plain(kitNs.walkInstructions({ compiledMessage: decoded.compiledMessage, loadedAddresses: decoded.loadedAddresses, meta: inBase64.meta })));
        // The node's own json of the same transaction gives the same reading.
        const fromJson = readArtemisTransaction(inJson);
        assert.deepEqual(fromJson.instructions, reading.instructions);
        assert.deepEqual(fromJson.accounts, reading.accounts);
        assert.deepEqual(fromJson.signatures, reading.signatures);
        // A current node records a stack height for every invoked instruction, and they form a tree.
        const tree = nestArtemisInstructions(reading.instructions);
        assert.equal(tree.length, reading.instructions.filter(each => each.trace.kind === 'outer').length);
        for (const each of reading.instructions) if (each.trace.kind === 'inner') { invoked++; assert.ok(each.trace.stackHeight >= 2); }
        named += parseArtemisInstructions(reading.instructions, clients).filter(each => each.parsed).length;
        versions.add(reading.version);
        read++;
    }
    assert.ok(read > 0, 'no recent transaction could be fetched');
    t.diagnostic('read ' + read + ' devnet transactions (versions ' + [...versions].join(', ') + ') with ' + invoked + ' invoked instructions; ' + named + ' instructions named by the bundled clients');
});

import * as artemisTables from '@selenus/artemis-kit-adapter/lookup-tables';
import * as artemisTransactions from '@selenus/artemis-kit-adapter/transaction';
import * as artemisReading from '@selenus/artemis-kit-adapter/introspection';

test('lookup tables are fetched into what Kit fetches, and a message decompiles with them as in Kit', async () => {
    const PROGRAM = 'AddressLookupTab1e1111111111111111111111111', NEVER = 0xffffffffffffffffn;
    const plain = value => JSON.parse(JSON.stringify(value, (_, v) => typeof v === 'bigint' ? 'n' + v : v instanceof Uint8Array ? 'b' + Array.from(v).join(',') : v));
    const b64 = createArtemisTextCodec('base64');
    let state = 31337;
    const next = n => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 12) % n;
    const raw = () => Uint8Array.from({ length: 32 }, () => next(256));
    const key = () => encodeArtemisAddress(raw());
    const accountBytes = fields => {
        const bytes = new Uint8Array(56 + 32 * fields.addresses.length), view = new DataView(bytes.buffer);
        view.setUint32(0, 1, true);
        view.setBigUint64(4, fields.deactivationSlot, true);
        view.setBigUint64(12, fields.lastExtendedSlot, true);
        bytes[20] = fields.lastExtendedSlotStartIndex;
        if (fields.authority) { bytes[21] = 1; bytes.set(kitNs.getAddressEncoder().encode(fields.authority), 22); }
        fields.addresses.forEach((each, i) => bytes.set(kitNs.getAddressEncoder().encode(each), 56 + 32 * i));
        return bytes;
    };
    const parsed = fields => ({ executable: false, lamports: 1n, owner: PROGRAM, space: BigInt(56 + 32 * fields.addresses.length), data: { program: 'address-lookup-table', space: BigInt(56 + 32 * fields.addresses.length),
        parsed: { type: 'lookupTable', info: { addresses: fields.addresses, deactivationSlot: String(fields.deactivationSlot), lastExtendedSlot: String(fields.lastExtendedSlot),
            lastExtendedSlotStartIndex: fields.lastExtendedSlotStartIndex, ...(fields.authority ? { authority: fields.authority } : null) } } } });
    const inBytes = fields => ({ executable: false, lamports: 1n, owner: PROGRAM, space: 0n, data: [b64.decode(accountBytes(fields)), 'base64'] });
    const serve = (accounts, slot = 500n) => {
        const calls = [];
        return { calls, rpc: { getMultipleAccounts: (addresses, config) => ({ send: async options => { calls.push({ addresses: [...addresses], config, signal: options?.abortSignal }); return { context: { slot }, value: addresses.map(each => accounts[each] ?? null) }; } }) } };
    };

    // Generated tables: both libraries ask the node the same thing and return the same contents.
    const fields = {}, accounts = {};
    for (let i = 0; i < 40; i++) {
        const count = i % 5 === 0 ? 256 : next(40);
        const table = key();
        fields[table] = { deactivationSlot: next(5) === 0 ? BigInt(next(400)) : NEVER, lastExtendedSlot: BigInt(495 + next(10)), lastExtendedSlotStartIndex: count ? next(count + 1) : 0,
            addresses: Array.from({ length: count }, key), authority: next(2) ? key() : undefined };
        accounts[table] = parsed(fields[table]);
        // The decoder of Kit's generated lookup table client reads the account's bytes into the same fields.
        const bytes = accountBytes(fields[table]), ours = artemisTables.decodeArtemisLookupTable(bytes), theirs = kitLookupTableClient.getAddressLookupTableDecoder().decode(bytes);
        assert.deepEqual([...ours.addresses], theirs.addresses);
        assert.deepEqual([ours.deactivationSlot, ours.lastExtendedSlot, ours.lastExtendedSlotStartIndex, ours.authority], [theirs.deactivationSlot, theirs.lastExtendedSlot, theirs.lastExtendedSlotStartIndex, kitNs.unwrapOption(theirs.authority) ?? undefined]);
    }
    const all = Object.keys(accounts), signal = new AbortController().signal;
    const forKit = serve(accounts), forArtemis = serve(accounts);
    const theirs = await kitNs.fetchAddressesForLookupTables(all, forKit.rpc, { commitment: 'confirmed', minContextSlot: 9n, abortSignal: signal });
    const ours = await artemisTables.fetchArtemisLookupTables(forArtemis.rpc, all, { commitment: 'confirmed', minContextSlot: 9n, abortSignal: signal });
    assert.deepEqual({ ...ours.addressesByLookupTableAddress }, theirs);
    assert.deepEqual(forArtemis.calls, forKit.calls);
    assert.deepEqual(forKit.calls[0].config, { commitment: 'confirmed', minContextSlot: 9n, encoding: 'jsonParsed' });
    // Beside Kit's map: what a transaction built now can load. Kit has no such view.
    let trimmed = 0, left = 0;
    for (const table of all) {
        const f = fields[table], usable = ours.usableAddressesByLookupTableAddress[table];
        if (f.deactivationSlot !== NEVER) { assert.equal(usable, undefined); left++; continue; }
        assert.deepEqual(usable, f.lastExtendedSlot < 500n ? f.addresses : f.addresses.slice(0, f.lastExtendedSlotStartIndex));
        if (usable.length < theirs[table].length) trimmed++;
    }
    assert.ok(trimmed > 3 && left > 3, trimmed + ' ' + left);
    // Both maps are accepted by Kit's compressor, and the usable one keeps Kit from indexing an address that cannot be loaded yet.
    const fresh = all.find(table => fields[table].deactivationSlot === NEVER && fields[table].lastExtendedSlot >= 500n && fields[table].lastExtendedSlotStartIndex < fields[table].addresses.length - 4 && fields[table].lastExtendedSlotStartIndex > 4);
    assert.ok(fresh, 'no generated table was extended in the slot of the answer');
    const start = fields[fresh].lastExtendedSlotStartIndex, payer = key();
    const message = kitNs.pipe(kitNs.createTransactionMessage({ version: 0 }), m => kitNs.setTransactionMessageFeePayer(payer, m),
        m => kitNs.setTransactionMessageLifetimeUsingBlockhash({ blockhash: key(), lastValidBlockHeight: 77n }, m),
        m => kitNs.appendTransactionMessageInstruction({ programAddress: key(), accounts: [0, 1, start, start + 1].map(i => ({ address: fields[fresh].addresses[i], role: 1 })), data: Uint8Array.of(7) }, m));
    const withAll = kitNs.compressTransactionMessageUsingAddressLookupTables(message, theirs), withUsable = kitNs.compressTransactionMessageUsingAddressLookupTables(message, ours.usableAddressesByLookupTableAddress);
    assert.deepEqual(withAll.instructions[0].accounts.map(each => 'lookupTableAddress' in each), [true, true, true, true]);
    assert.deepEqual(withUsable.instructions[0].accounts.map(each => 'lookupTableAddress' in each), [true, true, false, false]);

    // A message that references tables decompiles to the same message from both.
    for (const compressed of [withAll, withUsable, message]) {
        const compiled = kitNs.compileTransactionMessage(compressed), messageBytes = new Uint8Array(kitNs.getCompiledTransactionMessageEncoder().encode(compiled));
        const kitSide = serve(accounts), artemisSide = serve(accounts);
        const fromKit = await kitNs.decompileTransactionMessageFetchingLookupTables(compiled, kitSide.rpc, { commitment: 'processed', lastValidBlockHeight: 77n });
        const fromArtemis = await artemisTables.decompileArtemisKitTransactionMessageFetchingLookupTables(messageBytes, artemisSide.rpc, { commitment: 'processed', lastValidBlockHeight: 77n });
        assert.deepEqual(plain(fromArtemis), plain(fromKit));
        assert.deepEqual(artemisSide.calls, kitSide.calls);
        assert.equal(kitSide.calls.length, compressed === message ? 0 : 1);
        // Kit's compiled message and Kit's transaction name the tables as well as the bytes do.
        const byObject = serve(accounts), byTransaction = serve(accounts);
        await artemisTables.fetchArtemisLookupTables(byObject.rpc, compiled);
        await artemisTables.fetchArtemisLookupTables(byTransaction.rpc, kitNs.compileTransaction(compressed));
        assert.deepEqual(byObject.calls.map(call => call.addresses), kitSide.calls.map(call => call.addresses));
        assert.deepEqual(byTransaction.calls.map(call => call.addresses), kitSide.calls.map(call => call.addresses));
    }

    // Where the two part.
    const reason = name => error => error instanceof artemisTables.ArtemisLookupTableError && error.reason === name;
    const [one, two] = all;
    // A table that does not exist: both refuse, Artemis with the table and the slot.
    await assert.rejects(kitNs.fetchAddressesForLookupTables([one, payer], serve(accounts).rpc), kitNs.isSolanaError);
    await assert.rejects(artemisTables.fetchArtemisLookupTables(serve(accounts).rpc, [one, payer]), error => reason('not-found')(error) && error.address === payer && error.slot === 500n);
    // An account of another program that the node parsed: Kit returns it with no addresses at all.
    const mint = { executable: false, lamports: 1n, owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', space: 82n, data: { program: 'spl-token', space: 82n, parsed: { type: 'mint', info: { decimals: 6, supply: '0', isInitialized: true } } } };
    assert.deepEqual(await kitNs.fetchAddressesForLookupTables([payer], serve({ [payer]: mint }).rpc), { [payer]: undefined });
    await assert.rejects(artemisTables.fetchArtemisLookupTables(serve({ [payer]: mint }).rpc, [payer]), reason('not-a-lookup-table'));
    // A node that answers the bytes instead of parsing them: Kit refuses the account, Artemis reads the bytes.
    const bytesOnly = { [one]: inBytes(fields[one]) };
    await assert.rejects(kitNs.fetchAddressesForLookupTables([one], serve(bytesOnly).rpc), kitNs.isSolanaError);
    assert.deepEqual((await artemisTables.fetchArtemisLookupTables(serve(bytesOnly).rpc, [one])).addressesByLookupTableAddress[one], fields[one].addresses);
    // A table named twice is asked for as it was named by both, and Artemis keeps it once.
    const kitTwice = serve(accounts), artemisTwice = serve(accounts);
    assert.deepEqual(await kitNs.fetchAddressesForLookupTables([one, two, one], kitTwice.rpc), { ...(await artemisTables.fetchArtemisLookupTables(artemisTwice.rpc, [one, two, one])).addressesByLookupTableAddress });
    assert.deepEqual([kitTwice.calls[0].addresses, artemisTwice.calls[0].addresses], [[one, two, one], [one, two, one]]);
    assert.deepEqual((await artemisTables.fetchArtemisLookupTables(serve(accounts).rpc, [one, two, one])).tables.map(entry => entry.address), [one, two]);
    // More than a node answers at once: Kit sends them in one request, Artemis in parts held to one slot.
    const many = Array.from({ length: 150 }, key), manyAccounts = Object.fromEntries(many.map(table => [table, parsed({ deactivationSlot: NEVER, lastExtendedSlot: 1n, lastExtendedSlotStartIndex: 0, addresses: [key()] })]));
    const kitMany = serve(manyAccounts), artemisMany = serve(manyAccounts);
    assert.deepEqual(await kitNs.fetchAddressesForLookupTables(many, kitMany.rpc), { ...(await artemisTables.fetchArtemisLookupTables(artemisMany.rpc, many)).addressesByLookupTableAddress });
    assert.deepEqual(kitMany.calls.map(call => call.addresses.length), [150]);
    assert.deepEqual(artemisMany.calls.map(call => [call.addresses.length, call.config.minContextSlot]), [[100, undefined], [50, 500n]]);
    // An index its table does not hold: both refuse, Artemis before decompiling and with the table's length.
    const compiled = kitNs.compileTransactionMessage(withAll), shortened = { ...accounts, [fresh]: parsed({ ...fields[fresh], addresses: fields[fresh].addresses.slice(0, start) }) };
    await assert.rejects(kitNs.decompileTransactionMessageFetchingLookupTables(compiled, serve(shortened).rpc), kitNs.isSolanaError);
    await assert.rejects(artemisTables.decompileArtemisKitTransactionMessageFetchingLookupTables(new Uint8Array(kitNs.getCompiledTransactionMessageEncoder().encode(compiled)), serve(shortened).rpc),
        error => reason('index-out-of-range')(error) && error.address === fresh && error.length === start);
});

test('devnet lookup tables are fetched as Kit fetches them', { skip: !live }, async t => {
    const url = process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com', PROGRAM = 'AddressLookupTab1e1111111111111111111111111';
    const rpc = createArtemisRpc(url), kitRpc = createSolanaRpc(url), b64 = createArtemisTextCodec('base64');
    const pause = () => new Promise(resolve => setTimeout(resolve, 1500));
    // The public endpoint limits bursts: wait between requests and ask once more after a refusal.
    const retry = async run => { await pause(); try { return await run(); } catch (error) { if (error instanceof artemisTables.ArtemisLookupTableError) throw error; await pause(); await pause(); return run(); } };
    const config = { maxSupportedTransactionVersion: 1, commitment: 'confirmed' };
    // Tables that recent lookup table instructions created or extended. Closing a table is an instruction of the same program, so look far enough back to pass a run of those.
    const recent = await retry(() => rpc.getSignaturesForAddress(PROGRAM, { limit: 40 }).send());
    const candidates = new Set();
    for (const { signature, err } of recent) {
        if (err || candidates.size >= 12) continue;
        const response = await retry(() => rpc.getTransaction(signature, { ...config, encoding: 'base64' }).send());
        if (!response) continue;
        for (const each of artemisReading.readArtemisTransaction(response).instructions) if (each.programAddress === PROGRAM && each.accounts?.length) candidates.add(each.accounts[0].address);
    }
    const inBytes = await retry(() => rpc.getMultipleAccounts([...candidates], { encoding: 'base64', commitment: 'confirmed' }).send());
    const tables = [...candidates].filter((_, i) => inBytes.value[i]?.owner === PROGRAM).slice(0, 4);
    assert.ok(tables.length > 0, 'no recent lookup table still exists');
    const ours = await retry(() => artemisTables.fetchArtemisLookupTables(rpc, tables, { commitment: 'confirmed' }));
    const theirs = await retry(() => kitNs.fetchAddressesForLookupTables(tables, kitRpc, { commitment: 'confirmed' }));
    let addresses = 0;
    for (const entry of ours.tables) {
        // A table only grows, so readings a moment apart agree on what both hold.
        const other = theirs[entry.address], shared = Math.min(other.length, entry.addresses.length);
        assert.deepEqual(entry.addresses.slice(0, shared), other.slice(0, shared));
        const decoded = artemisTables.decodeArtemisLookupTable(b64.encode(inBytes.value[[...candidates].indexOf(entry.address)].data[0]));
        assert.deepEqual(decoded.addresses, entry.addresses.slice(0, decoded.addresses.length));
        assert.equal(decoded.authority, entry.authority);
        assert.equal(entry.active, entry.deactivationSlot === 0xffffffffffffffffn);
        assert.ok(entry.slot >= entry.lastExtendedSlot && entry.usableAddresses.length <= entry.addresses.length);
        addresses += entry.addresses.length;
    }
    // A version 0 transaction that used one of them reads the same from fetched tables as from what the node recorded.
    // Recently created tables are seldom in use yet, so recent transactions of a busy program are searched after theirs.
    let resolved = 'no recent version 0 transaction was found';
    search: for (const source of [...tables.slice(0, 2), 'ComputeBudget111111111111111111111111111111']) {
        const used = await retry(() => rpc.getSignaturesForAddress(source, { limit: tables.includes(source) ? 3 : 15 }).send());
        for (const { signature, err } of used) {
            if (err) continue;
            const response = await retry(() => rpc.getTransaction(signature, { ...config, encoding: 'base64' }).send());
            if (!response || response.version !== 0) continue;
            const landed = artemisReading.readArtemisTransaction(response);
            if (!landed.addressTableLookups.length) continue;
            const wire = b64.encode(response.transaction[0]), transaction = artemisTransactions.decodeArtemisKitTransaction(wire);
            try {
                const fetched = await retry(() => artemisTables.fetchArtemisLookupTables(rpc, transaction, { commitment: 'confirmed' }));
                assert.deepEqual(artemisReading.readArtemisTransaction(wire, { addressesByLookupTableAddress: fetched.addressesByLookupTableAddress }).accounts, landed.accounts);
                const decompiled = await retry(() => artemisTables.decompileArtemisKitTransactionMessageFetchingLookupTables(transaction.messageBytes, rpc, { commitment: 'confirmed' }));
                // Another library may have ordered the accounts, so the instructions are compared and not recompiled bytes.
                const shape = list => list.map(each => [each.programAddress, (each.accounts ?? []).map(account => account.address + ':' + account.role), Array.from(each.data ?? [])]);
                assert.deepEqual(shape(decompiled.instructions), shape(landed.instructions.filter(each => each.trace.kind === 'outer')));
                resolved = 'one version 0 transaction resolved from ' + fetched.tables.length + ' fetched tables to the accounts the node recorded';
            } catch (error) {
                // A table closed since the transaction landed cannot be fetched any more.
                if (!(error instanceof artemisTables.ArtemisLookupTableError) || error.reason !== 'not-found') throw error;
                resolved = 'a version 0 transaction was found, and its table has been closed since';
                continue;
            }
            break search;
        }
    }
    t.diagnostic('fetched ' + ours.tables.length + ' devnet lookup tables holding ' + addresses + ' addresses at slot ' + ours.slot + ', equal to Kit\'s; ' + resolved);
});

import * as artemisAmounts from '@selenus/artemis-kit-adapter/amounts';

test('amounts are Kit\'s fixed points: the same values, refusals, text and bytes', t => {
    const a = artemisAmounts;
    let seed = 12345;
    const next = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 12) % n; };
    const pick = list => list[next(list.length)];
    const modes = ['strict', 'trunc', 'floor', 'ceil', 'round'];
    const kitReasons = new Map([
        [kitNs.SOLANA_ERROR__FIXED_POINTS__INVALID_STRING, 'invalid-text'], [kitNs.SOLANA_ERROR__FIXED_POINTS__VALUE_OUT_OF_RANGE, 'out-of-range'], [kitNs.SOLANA_ERROR__FIXED_POINTS__ARITHMETIC_OVERFLOW, 'overflow'],
        [kitNs.SOLANA_ERROR__FIXED_POINTS__STRICT_MODE_PRECISION_LOSS, 'precision-loss'], [kitNs.SOLANA_ERROR__FIXED_POINTS__DIVISION_BY_ZERO, 'division-by-zero'],
        [kitNs.SOLANA_ERROR__FIXED_POINTS__INVALID_ZERO_DENOMINATOR_RATIO, 'division-by-zero'], [kitNs.SOLANA_ERROR__FIXED_POINTS__SHAPE_MISMATCH, 'mismatch']
    ]);
    const outcome = run => {
        try { return { value: run() }; } catch (error) {
            if (error instanceof a.ArtemisAmountError) return { refusal: error.reason };
            assert.ok(kitNs.isSolanaError(error), String(error));
            return { refusal: kitReasons.get(error.context.__code) ?? 'kit ' + error.context.__code };
        }
    };
    const digits = n => { let out = ''; for (let i = 0; i < n; i++) out += next(10); return out; };
    const tally = { read: 0, readRefused: 0, operations: 0, operationsRefused: 0, text: 0, bytes: 0 };
    const same = (ours, theirs, label) => {
        assert.deepEqual(ours, theirs, label);
        return 'refusal' in ours;
    };
    const kinds = {
        decimal: { parse: kitNs.decimalFixedPoint, raw: kitNs.rawDecimalFixedPoint, ratio: kitNs.ratioDecimalFixedPoint, add: kitNs.addDecimalFixedPoint, subtract: kitNs.subtractDecimalFixedPoint,
            multiply: kitNs.multiplyDecimalFixedPoint, divide: kitNs.divideDecimalFixedPoint, negate: kitNs.negateDecimalFixedPoint, absolute: kitNs.absoluteDecimalFixedPoint, cmp: kitNs.cmpDecimalFixedPoint,
            rescale: kitNs.rescaleDecimalFixedPoint, toSigned: kitNs.toSignedDecimalFixedPoint, toUnsigned: kitNs.toUnsignedDecimalFixedPoint, toString: kitNs.decimalFixedPointToString,
            toNumber: kitNs.decimalFixedPointToNumber, format: kitNs.formatDecimalFixedPoint, codec: kitNs.getDecimalFixedPointCodec, is: kitNs.isDecimalFixedPoint, make: a.artemisDecimalAmounts },
        binary: { parse: kitNs.binaryFixedPoint, raw: kitNs.rawBinaryFixedPoint, ratio: kitNs.ratioBinaryFixedPoint, add: kitNs.addBinaryFixedPoint, subtract: kitNs.subtractBinaryFixedPoint,
            multiply: kitNs.multiplyBinaryFixedPoint, divide: kitNs.divideBinaryFixedPoint, negate: kitNs.negateBinaryFixedPoint, absolute: kitNs.absoluteBinaryFixedPoint, cmp: kitNs.cmpBinaryFixedPoint,
            rescale: kitNs.rescaleBinaryFixedPoint, toSigned: kitNs.toSignedBinaryFixedPoint, toUnsigned: kitNs.toUnsignedBinaryFixedPoint, toString: kitNs.binaryFixedPointToString,
            toNumber: kitNs.binaryFixedPointToNumber, format: kitNs.formatBinaryFixedPoint, codec: kitNs.getBinaryFixedPointCodec, is: kitNs.isBinaryFixedPoint, make: a.artemisBinaryAmounts }
    };
    const oddText = ['', '.', '-', '-.', '1e3', ' 1', '1 ', '+1', '0x10', '1.2.3', '--1', '1,5', 'NaN', 'Infinity', '\u0661', '1_0', '5.', '.5', '-.5', '-0', '-0.0', '007', '00.10'];
    for (let round = 0; round < 12000; round++) {
        const K = next(3) === 0 ? kinds.binary : kinds.decimal, signedness = pick(['signed', 'unsigned']), totalBits = pick([8, 16, 32, 64, 64, 64, 128, 128, 24, 72, 7, 53]);
        const scale = K === kinds.decimal ? pick([0, 2, 6, 9, 9, 18, 15, 16]) : pick([0, 1, 8, 16, 32, 48]);
        const type = K.make(signedness, totalBits, scale), kitParse = K.parse(signedness, totalBits, scale), kitRaw = K.raw(signedness, totalBits, scale), kitRatio = K.ratio(signedness, totalBits, scale);
        // Text sized to the width more often than not, so that most of it is read.
        const room = Math.max(1, Math.floor(totalBits * 0.3) - (K === kinds.decimal ? scale : Math.ceil(scale * 0.3)) - 1);
        const input = next(25) === 0 ? pick(oddText)
            : (signedness === 'signed' && next(3) === 0 || next(40) === 0 ? '-' : '') + (next(6) === 0 ? '' : digits(1 + next(next(8) === 0 ? 24 : room))) + (next(3) === 0 ? '' : '.' + digits(next(next(4) === 0 ? 25 : Math.max(1, Math.min(scale, 12)) + 1)));
        const mode = next(3) === 0 ? undefined : pick(modes), label = JSON.stringify(input) + ' ' + mode + ' ' + signedness + ' ' + totalBits + '/' + scale;
        const ours = outcome(() => type.parse(input, mode));
        tally.read++;
        if (same(ours, outcome(() => kitParse(input, mode)), 'read ' + label)) { tally.readRefused++; continue; }
        const x = ours.value, span = type.max - type.min + 1n;
        const far = type.min + BigInt('0x' + [...Array(1 + next(34))].map(() => next(16).toString(16)).join('')) % span, near = BigInt(next(2000)) - 1000n;
        const yRaw = next(2) === 0 && near >= type.min && near <= type.max ? near : far, y = type.of(yRaw), whole = BigInt(next(41)) - 20n;
        assert.deepEqual(y, kitRaw(yRaw));
        const newBits = pick([8, 32, 64, 128, 40]), newScale = K === kinds.decimal ? pick([0, 3, 9, 12, 20]) : pick([0, 4, 16, 40]);
        for (const [name, mine, kits] of [
            ['add', () => a.addArtemisAmounts(x, y), () => K.add(x, y)], ['subtract', () => a.subtractArtemisAmounts(x, y), () => K.subtract(x, y)],
            ['multiply', () => a.multiplyArtemisAmount(x, y, mode), () => K.multiply(x, y, mode)], ['multiply by a whole number', () => a.multiplyArtemisAmount(x, whole, mode), () => K.multiply(x, whole, mode)],
            ['divide', () => a.divideArtemisAmount(x, y, mode), () => K.divide(x, y, mode)], ['divide by a whole number', () => a.divideArtemisAmount(x, whole, mode), () => K.divide(x, whole, mode)],
            ['negate', () => a.negateArtemisAmount(x), () => K.negate(x)], ['absolute', () => a.absoluteArtemisAmount(x), () => K.absolute(x)], ['compare', () => a.compareArtemisAmounts(x, y), () => K.cmp(x, y)],
            ['to signed', () => a.toSignedArtemisAmount(x), () => K.toSigned(x)], ['to unsigned', () => a.toUnsignedArtemisAmount(x), () => K.toUnsigned(x)],
            ['ratio', () => type.ratio(yRaw, whole, mode), () => kitRatio(yRaw, whole, mode)], ['to number', () => a.artemisAmountToNumber(x), () => K.toNumber(x)],
            ['is', () => type.is(y), () => K.is(y, signedness, totalBits, scale)],
            ['rescale to ' + newBits + '/' + newScale, () => a.rescaleArtemisAmount(x, newBits, newScale, mode), () => K.rescale(x, newBits, newScale, mode)]
        ]) {
            tally.operations++;
            if (same(outcome(mine), outcome(kits), name + ' of ' + label + ' with ' + yRaw + ' or ' + whole)) tally.operationsRefused++;
        }
        const echo = { format: given => given };
        for (const value of [x, y]) {
            const options = pick([undefined, {}, { padTrailingZeros: true }, { decimals: next(12), rounding: mode }, { decimals: next(30), rounding: mode, padTrailingZeros: true }]);
            same(outcome(() => a.artemisAmountToString(value, options)), outcome(() => K.toString(value, options)), 'text of ' + value.raw + ' ' + JSON.stringify(options));
            assert.equal(a.formatArtemisAmount(echo, value), K.format(echo, value));
            // Either library reads what the other writes.
            assert.deepEqual(kitParse(a.artemisAmountToString(value)), value);
            assert.deepEqual(type.parse(K.toString(value)), value);
            tally.text++;
        }
        if (totalBits % 8 === 0) {
            const endian = pick(['le', 'be']), typed = K.make(signedness, totalBits, scale, { endian }), codec = K.codec(signedness, totalBits, scale, { endian });
            for (const value of [x, y]) {
                const bytes = typed.encode(value);
                assert.deepEqual(bytes, new Uint8Array(codec.encode(value)), 'bytes of ' + value.raw + ' ' + endian);
                assert.deepEqual(typed.decode(bytes), codec.decode(bytes));
                tally.bytes++;
            }
        }
    }
    assert.ok(tally.read - tally.readRefused > 6000 && tally.readRefused > 1500 && tally.operationsRefused > 10000 && tally.operations - tally.operationsRefused > 50000 && tally.bytes > 8000, JSON.stringify(tally));

    // SOL as Kit's sol, lamportsToSol and solToLamports have it.
    for (const input of ['1.5', '0.000000001', '18446744073.709551615', '18446744073.709551616', '1.1234567891', '-1', '0', 'one']) {
        for (const mode of [undefined, 'round']) same(outcome(() => a.artemisSol(input, mode)), outcome(() => kitNs.sol(input, mode)), 'sol ' + input);
    }
    assert.deepEqual(a.artemisLamportsToSol(1500000000n), kitNs.lamportsToSol(kitNs.lamports(1500000000n)));
    assert.equal(a.artemisSolToLamports(kitNs.sol('1.5')), kitNs.solToLamports(a.artemisSol('1.5')));
    assert.deepEqual(new Uint8Array(kitNs.getSolCodec().encode(a.artemisSol('1.5'))), a.artemisSolAmounts.encode(kitNs.sol('1.5')));

    // Where they part.
    const usdc = a.artemisTokenAmounts(6), kitUsdc = kitNs.rawDecimalFixedPoint('unsigned', 64, 6), top = usdc.of(18446744073709551610n);
    // A rounding Kit does not know is taken as round; Artemis refuses the name.
    assert.equal(kitNs.divideDecimalFixedPoint(kitUsdc(3n), 2n, 'up').raw, 2n);
    assert.throws(() => a.divideArtemisAmount(usdc.of(3n), 2n, 'up'), TypeError);
    // Kit's encoder writes raw units outside the range as their low bytes; Artemis refuses them.
    const outside = { ...usdc.of(1n), raw: (1n << 64n) + 5n };
    assert.deepEqual(new Uint8Array(kitNs.getDecimalFixedPointCodec('unsigned', 64, 6).encode(outside)), usdc.encode(usdc.of(5n)));
    assert.throws(() => usdc.encode(outside), error => error.reason === 'out-of-range');
    // A share of an amount near the top of its range: Kit's two steps overflow on the product, one step does not.
    assert.throws(() => kitNs.divideDecimalFixedPoint(kitNs.multiplyDecimalFixedPoint(top, 9950n), 10000n, 'floor'), error => kitNs.isSolanaError(error, kitNs.SOLANA_ERROR__FIXED_POINTS__ARITHMETIC_OVERFLOW));
    assert.equal(a.shareOfArtemisAmount(top, 9950n, 10000n, 'floor').raw, 18446744073709551610n * 9950n / 10000n);
    // A sum is checked at its end; adding in order with Kit leaves the range on the way.
    const signed = a.artemisDecimalAmounts('signed', 64, 6), most = signed.of(signed.max), list = [most, most, signed.of(-signed.max)];
    assert.throws(() => list.reduce((total, amount) => kitNs.addDecimalFixedPoint(total, amount)), error => kitNs.isSolanaError(error, kitNs.SOLANA_ERROR__FIXED_POINTS__ARITHMETIC_OVERFLOW));
    assert.deepEqual(a.sumArtemisAmounts(list), most);
    t.diagnostic(JSON.stringify(tally));
});

import { grindArtemisKeyPair as grindKey, grindArtemisKeyPairs as grindKeys } from '@selenus/artemis-kit-adapter/keys';
import { grindArtemisKeyPairSigner as grindSigner } from '@selenus/artemis-kit-adapter/signers';

test('a key found by stepping along the curve signs what Kit verifies, and both searches honour one pattern', async () => {
    const message = new TextEncoder().encode('searched');
    const kitKey = bytes => crypto.subtle.importKey('raw', bytes, 'Ed25519', true, ['verify']);
    // Stop at chosen candidates so every kind of step is covered: plus, minus and the negative of each.
    for (const stop of [1, 2, 3, 4, 1024, 1025, 3000]) {
        let visited = 0;
        const pair = await grindKey({ maxAttempts: stop, matches: () => ++visited === stop });
        const publicKey = await kitKey(pair.publicKey);
        assert.equal(await kitNs.getAddressFromPublicKey(publicKey), pair.address);
        assert.equal(await kitNs.verifySignature(publicKey, pair.sign(message), message), true);
        assert.equal(await kitNs.verifySignature(publicKey, pair.sign(message), new TextEncoder().encode('searches')), false);
        assert.throws(() => pair.secretKey());
        pair.destroy();
    }
    // The same pattern, each library's own search.
    const pattern = /^[A-H]/;
    const [ours, theirs] = await Promise.all([grindKeys({ matches: pattern, amount: 3 }), kitNs.grindKeyPairs({ matches: pattern, amount: 3 })]);
    assert.equal(ours.length, 3);
    assert.equal(theirs.length, 3);
    for (const pair of ours) assert.match(pair.address, pattern);
    for (const pair of theirs) assert.match(await kitNs.getAddressFromPublicKey(pair.publicKey), pattern);
    assert.equal(new Set(ours.map(pair => pair.address)).size, 3);
    // An extractable key is an ordinary seed: Kit builds the same key pair from what it exports.
    const exported = await grindKey({ matches: /^[1-9A-Z]/, extractable: true });
    const kitPair = await kitNs.createKeyPairFromBytes(exported.secretKey());
    assert.equal(await kitNs.getAddressFromPublicKey(kitPair.publicKey), exported.address);
    // A walked signer signs a message Kit's verifier accepts under the signer's address.
    const signer = await grindSigner({ matches: /./ });
    const [signatures] = await signer.signMessages([{ content: message, signatures: {} }]);
    assert.equal(await kitNs.verifySignature(await kitKey(kitNs.getAddressEncoder().encode(signer.address)), signatures[signer.address], message), true);
    for (const pair of [...ours, exported, signer.keyPair]) pair.destroy();
});

import * as reactiveNs from '@selenus/artemis-kit-adapter/reactive';

test('stores, publishers and iterables pass through the states Kit\'s pass through, and part where a listener throws', async () => {
    const r = reactiveNs, tick = () => new Promise(resolve => setTimeout(resolve, 0));
    const describe = value => value instanceof Error ? value.name + '(' + (value.name === 'AbortError' ? '' : value.message) + ')' : typeof value === 'bigint' ? value + 'n' : JSON.stringify(value, (key, item) => typeof item === 'bigint' ? item + 'n' : item);
    const watch = store => { const trace = []; store.subscribe(() => { const { status, data, error } = store.getState(); trace.push(status + ' ' + describe(data) + ' ' + describe(error)); }); return trace; };
    // One publisher of each kind, driven the same way.
    const kitPublisher = () => { const target = new EventTarget(); return { publisher: kitNs.getDataPublisherFromEventEmitter(target), publish: (channel, detail) => target.dispatchEvent(new CustomEvent(channel, { detail })) }; };
    const ourPublisher = () => { const publisher = r.createArtemisDataPublisher(); return { publisher, publish: publisher.publish }; };

    // An action: results, failures, a newer call, a reset, a caller's signal.
    async function action(make) {
        const calls = [], settled = [];
        const store = make((signal, ...args) => new Promise((resolve, reject) => calls.push({ resolve, reject, signal, args })));
        const trace = watch(store), failure = new Error('refused');
        const follow = promise => promise.then(value => settled.push('value ' + describe(value)), error => settled.push('error ' + describe(error)));
        follow(store.dispatchAsync('a', 1)); calls[0].resolve('one'); await tick();
        follow(store.dispatchAsync('b')); calls[1].reject(failure); await tick();
        follow(store.dispatchAsync('c')); follow(store.dispatchAsync('d')); calls[2].resolve('late'); calls[3].resolve('four'); await tick();
        follow(store.dispatchAsync('e')); store.reset(); calls[4].resolve('after reset'); await tick();
        const controller = new AbortController(), reason = new Error('left');
        follow(store.withSignal(controller.signal).dispatchAsync('f')); controller.abort(reason); await tick();
        follow(store.withSignal(controller.signal).dispatchAsync('g')); await tick();
        store.dispatch('h'); calls[6].reject(failure); await tick();
        return { trace, settled, calls: calls.map(call => call.args.join() + ' ' + call.signal.aborted) };
    }
    assert.deepEqual(await action(r.createArtemisActionStore), await action(kitNs.createReactiveActionStore));

    // A stream: values, an error, reconnection, reset, a caller's signal, a factory that fails.
    async function stream(make, makePublisher) {
        const sources = [];
        let refuse = null;
        const store = make({ createDataPublisher: async () => { if (refuse) throw refuse; const source = makePublisher(); sources.push(source); return source.publisher; }, dataChannelName: 'data', errorChannelName: 'error' });
        const trace = watch(store), failure = new Error('dropped');
        store.connect(); await tick();
        sources[0].publish('data', 1); sources[0].publish('data', 1); sources[0].publish('data', 2);
        sources[0].publish('error', failure); sources[0].publish('data', 3); sources[0].publish('error', new Error('again'));
        store.connect(); store.connect(); await tick();
        sources[1].publish('data', 4); sources[2].publish('data', 5);
        store.reset(); sources[2].publish('data', 6);
        const controller = new AbortController();
        store.withSignal(controller.signal).connect(); await tick();
        sources[3].publish('data', 7); controller.abort(new Error('left')); sources[3].publish('data', 8);
        store.withSignal(controller.signal).connect(); await tick();
        refuse = failure;
        store.connect(); await tick();
        return trace;
    }
    assert.deepEqual(await stream(r.createArtemisStreamStore, ourPublisher), await stream(kitNs.createReactiveStoreFromDataPublisherFactory, kitPublisher));
    // Either library's store reads the other's publisher.
    assert.deepEqual(await stream(r.createArtemisStreamStore, kitPublisher), await stream(kitNs.createReactiveStoreFromDataPublisherFactory, ourPublisher));

    // A publisher as an async iterable: two readers, a queue, an error after queued values, and an abort.
    async function iterate(make, makePublisher) {
        const out = [];
        for (const ending of ['error', 'abort']) {
            const source = makePublisher(), controller = new AbortController();
            const iterable = make({ abortSignal: controller.signal, dataChannelName: 'data', dataPublisher: source.publisher, errorChannelName: 'error' });
            const read = async name => { try { for await (const value of iterable) out.push(name + ' ' + value); out.push(name + ' done'); } catch (error) { out.push(name + ' ' + describe(error)); } };
            const first = read(ending + ' first');
            await tick();
            source.publish('data', 1); source.publish('data', 2);
            const second = read(ending + ' second');
            await tick();
            source.publish('data', 3);
            if (ending === 'error') source.publish('error', new Error('closed')); else controller.abort();
            source.publish('data', 4);
            await Promise.all([first, second]);
            await read(ending + ' after');
        }
        return out;
    }
    assert.deepEqual(await iterate(r.iterateArtemisDataPublisher, ourPublisher), await iterate(kitNs.createAsyncIterableFromDataPublisher, kitPublisher));
    assert.deepEqual(await iterate(r.iterateArtemisDataPublisher, kitPublisher), await iterate(kitNs.createAsyncIterableFromDataPublisher, ourPublisher));

    // One channel split into many, subscribed to its source only while it has subscribers.
    function split(make, makePublisher) {
        const source = makePublisher(), out = [];
        let sourceSubscriptions = 0;
        const counted = { on(...args) { sourceSubscriptions++; const end = source.publisher.on(...args); return () => { sourceSubscriptions--; end(); }; } };
        const publisher = make(counted, 'message', message => message.drop ? undefined : ['id:' + message.id, message.value]);
        out.push(sourceSubscriptions);
        const controller = new AbortController();
        const end = publisher.on('id:1', value => out.push('one ' + value));
        publisher.on('id:2', value => out.push('two ' + value), { signal: controller.signal });
        out.push(sourceSubscriptions);
        for (const message of [{ id: 1, value: 'a' }, { id: 2, value: 'b' }, { id: 3, value: 'c' }, { id: 1, value: 'd', drop: true }]) source.publish('message', message);
        end(); end(); out.push(sourceSubscriptions);
        controller.abort(); out.push(sourceSubscriptions);
        source.publish('message', { id: 2, value: 'e' });
        publisher.on('id:2', value => out.push('again ' + value));
        source.publish('message', { id: 2, value: 'f' });
        return out;
    }
    assert.deepEqual(split(r.demultiplexArtemisDataPublisher, ourPublisher), split(kitNs.demultiplexDataPublisher, kitPublisher));
    assert.deepEqual(split(r.demultiplexArtemisDataPublisher, kitPublisher), split(kitNs.demultiplexDataPublisher, ourPublisher));

    // A store as an async iterable, and one request with one subscription tracked by slot.
    async function tracked(lib) {
        const source = lib.publisher(), calls = [];
        const store = lib.tracked({
            initialValueSource: { reactiveStore: () => lib.action(() => new Promise((resolve, reject) => calls.push({ resolve, reject }))) },
            initialValueMapper: value => 'fetched ' + value,
            streamSource: { reactiveStore: () => lib.stream({ createDataPublisher: async () => source.publisher, dataChannelName: 'n', errorChannelName: 'e' }) },
            streamValueMapper: value => 'notified ' + value
        });
        const trace = watch(store), controller = new AbortController(), read = [];
        const reading = (async () => { try { for await (const answer of lib.bridge(store, controller.signal, answer => answer.context.slot !== 13n)) read.push(describe(answer)); read.push('done'); } catch (error) { read.push(describe(error)); } })();
        store.connect(); await tick();
        source.publish('n', { context: { slot: 12n }, value: 'B' }); await tick();
        calls[0].resolve({ context: { slot: 11n }, value: 'A' }); await tick();
        source.publish('n', { context: { slot: 12n }, value: 'B2' }); source.publish('n', { context: { slot: 13n }, value: 'C' }); await tick();
        source.publish('n', { context: { slot: 12n }, value: 'stale' }); source.publish('n', { context: { slot: 14n }, value: 'D' }); source.publish('n', { context: { slot: 15n }, value: 'E' }); await tick();
        source.publish('e', new Error('dropped')); await tick();
        await reading;
        store.connect(); await tick();
        calls[1].resolve({ context: { slot: 12n }, value: 'old' }); await tick();
        source.publish('n', { context: { slot: 16n }, value: 'F' });
        store.reset();
        store.connect(); await tick();
        calls[2].resolve({ context: { slot: 3n }, value: 'fresh' }); await tick();
        calls[3] = null;
        store.connect(); await tick();
        calls[4].reject(new Error('refused')); await tick();
        controller.abort();
        return { trace, read };
    }
    const ours = { publisher: ourPublisher, action: r.createArtemisActionStore, stream: r.createArtemisStreamStore, tracked: r.createArtemisSlotTrackedStore, bridge: r.iterateArtemisStore };
    const kits = { publisher: kitPublisher, action: kitNs.createReactiveActionStore, stream: kitNs.createReactiveStoreFromDataPublisherFactory, tracked: kitNs.createReactiveStoreWithInitialValueAndSlotTracking, bridge: kitNs.bridgeStoreToAsyncIterable };
    const expected = await tracked(kits);
    assert.deepEqual(await tracked(ours), expected);
    assert.ok(expected.trace.length > 8 && expected.read.length > 3, JSON.stringify(expected));
    // Each library's tracker over the other's stores, and each library's reader over the other's tracker.
    assert.deepEqual(await tracked({ ...kits, tracked: r.createArtemisSlotTrackedStore }), expected);
    assert.deepEqual(await tracked({ ...ours, tracked: kitNs.createReactiveStoreWithInitialValueAndSlotTracking }), expected);
    assert.deepEqual(await tracked({ ...kits, bridge: r.iterateArtemisStore }), expected);
    assert.deepEqual(await tracked({ ...ours, bridge: kitNs.bridgeStoreToAsyncIterable }), expected);

    // Where they part: a listener that throws.
    async function thrower(make, options) {
        const store = make(async () => 'paid', options), heard = [];
        store.subscribe(() => { if (store.getState().status === 'success') throw new Error('render failed'); });
        store.subscribe(() => heard.push(store.getState().status));
        const result = await store.dispatchAsync().then(value => 'value ' + value, error => 'error ' + error.message);
        return { result, status: store.getState().status, heard };
    }
    // In Kit the action succeeded and its store says it failed, with the listener's error as the reason.
    assert.deepEqual(await thrower(kitNs.createReactiveActionStore), { result: 'error render failed', status: 'error', heard: ['running', 'error'] });
    const reported = [];
    assert.deepEqual(await thrower(r.createArtemisActionStore, { onListenerError: error => reported.push(error.message) }), { result: 'value paid', status: 'success', heard: ['running', 'success'] });
    assert.deepEqual(reported, ['render failed']);
});

import { ml_dsa44 as otherMlDsa44 } from '@noble/post-quantum/ml-dsa.js';
import * as typedSigners from '@selenus/artemis-kit-adapter/typed-signers';
import { artemisSha256 as typedSha256 } from '@selenus/artemis-kit-adapter/keys';

test('typed signers: an independent ML-DSA-44 makes the same keys and signatures, and Kit derives the same address and compiles the same message', async () => {
    let state = 0x759;
    const byte = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 24;
    const bytes = length => Uint8Array.from({ length }, byte);
    const system = '11111111111111111111111111111111';
    for (let round = 0; round < 16; round++) {
        const xi = bytes(32), message = bytes(byte() * 3), entropy = bytes(32), context = bytes(byte());
        const ours = typedSigners.createArtemisMlDsaKeyPair(xi, { derivation: 'fips-204', extractable: true });
        const theirs = otherMlDsa44.keygen(xi);
        assert.deepEqual(ours.publicKey, theirs.publicKey);
        assert.deepEqual(ours.secretKey(), theirs.secretKey);
        // The same signature byte for byte, with no randomness and with the same 32 random bytes and context.
        const plain = ours.sign(message, { deterministic: true });
        assert.deepEqual(plain, otherMlDsa44.sign(message, theirs.secretKey, { extraEntropy: false }));
        const hedged = ours.sign(message, { random: out => out.set(entropy), context });
        assert.deepEqual(hedged, otherMlDsa44.sign(message, theirs.secretKey, { extraEntropy: entropy, context }));
        const verifier = typedSigners.createArtemisMlDsaVerifier(theirs.publicKey);
        assert.equal(verifier.verify(otherMlDsa44.sign(message, theirs.secretKey), message), true);
        assert.equal(otherMlDsa44.verify(hedged, message, theirs.publicKey, { context }), true);
        // One changed bit is refused by both, wherever it falls: in the challenge, a coefficient or a hint.
        const changed = plain.slice();
        changed[(byte() << 8 | byte()) % 2420] ^= 1 << (byte() & 7);
        assert.equal(verifier.verify(changed, message), false);
        assert.equal(otherMlDsa44.verify(changed, message, theirs.publicKey), false);
        // The address is the one Kit derives from the proposal's seeds under the System Program, with the same bump.
        const derived = await kitNs.getProgramDerivedAddress({ programAddress: system, seeds: ['typed-signer', Uint8Array.of(1), typedSha256(ours.publicKey)] });
        assert.deepEqual([ours.address, ours.bump], [...derived]);
        assert.deepEqual([...typedSigners.findArtemisTypedSignerAddress({ scheme: 1, publicKey: theirs.publicKey })], [...derived]);
        assert.equal(kitNs.isOffCurveAddress(ours.address), true);
    }

    // Messages found by search whose signing meets each bound of the loop exactly: a coefficient at its limit and
    // one short of it, eighty hints and eighty-one. A comparison off by one on either side would part the two
    // libraries here, and they give the same bytes. The last is an attempt refused because c * t0 is too large,
    // which took seventy million signatures to meet.
    const edgeSeed = Uint8Array.from({ length: 32 }, (_, i) => 0xe0 ^ (i * 7));
    const edgeOurs = typedSigners.createArtemisMlDsaKeyPair(edgeSeed, { derivation: 'fips-204' }), edgeTheirs = otherMlDsa44.keygen(edgeSeed);
    for (const [text, digest] of [
        ['edge 70', 'd027cdf3acf34befa235bd280bd289829db0c345735d1228a47f2576935857dd'],
        ['edge 449', '6c2d871a456e9397b88e8c0690ecff3dfd7a2db1e4483e8629351b3636f1a81d'],
        ['edge 75', '70b93d2cf7cc2c222c11ef1129407baa1af9e0a4ad416c8af26b593f1f6f6664'],
        ['edge 48', '64eb3dc5e8773468da6facd9f721823f1e7a7f333ce6bd35c2e3e5971d9fd673'],
        ['edge 36', 'f192ae0035a5964add327cbf49ff70fdfc5788610c3f9a9e483a7fb932492481'],
        ['edge 6', 'beb286134d6f7a1e2ec619693a659a40f1f9f1a08c6a5df02d00203809791b98'],
        ['edge 4/3564770', '3dab360c8927af20dd1d8fadfb3d01ca875dfe33cbf2d66ed4b6e3b6f34db339']
    ]) {
        const body = Uint8Array.from(text, character => character.charCodeAt(0));
        const signature = edgeOurs.sign(body, { deterministic: true });
        assert.deepEqual(signature, otherMlDsa44.sign(body, edgeTheirs.secretKey, { extraEntropy: false }), text);
        assert.equal(Array.from(typedSha256(signature), value => value.toString(16).padStart(2, '0')).join(''), digest, text);
        assert.equal(otherMlDsa44.verify(signature, body, edgeTheirs.publicKey), true, text);
    }

    // A V2 transaction's message is the message Kit compiles for version 1, under the next version byte.
    const payer = typedSigners.createArtemisMlDsaKeyPair(bytes(32)), classic = createArtemisKeyPair(bytes(32));
    const account = encodeArtemisAddress(bytes(32)), program = encodeArtemisAddress(bytes(32)), blockhash = encodeArtemisAddress(bytes(32)), data = bytes(40);
    const config = { priorityFeeLamports: 7n, computeUnitLimit: 9000, loadedAccountsDataSizeLimit: 4096 };
    const kitMessage = { ...kitNs.pipe(kitNs.createTransactionMessage({ version: 1 }),
        m => kitNs.setTransactionMessageFeePayer(payer.address, m),
        m => kitNs.setTransactionMessageLifetimeUsingBlockhash({ blockhash, lastValidBlockHeight: 9n }, m),
        m => kitNs.appendTransactionMessageInstruction({ programAddress: program, data, accounts: [
            { address: payer.address, role: kitNs.AccountRole.WRITABLE_SIGNER }, { address: account, role: kitNs.AccountRole.WRITABLE },
            { address: classic.address, role: kitNs.AccountRole.READONLY_SIGNER }] }, m)), config };
    const expected = new Uint8Array(kitNs.compileTransaction(kitMessage).messageBytes);
    const meta = (address, isSigner, isWritable) => ({ publicKey: decodeArtemisAddress(address), isSigner, isWritable });
    const compiled = typedSigners.compileArtemisV2({ feePayer: decodeArtemisAddress(payer.address), recentBlockhash: decodeArtemisAddress(blockhash), config, typedSigners: [payer],
        instructions: [{ programId: decodeArtemisAddress(program), data, accounts: [meta(payer.address, true, true), meta(account, false, true), meta(classic.address, true, false)] }] });
    assert.equal(expected[0], 129);
    assert.equal(compiled.messageBytes[0], 130);
    assert.deepEqual(compiled.messageBytes.subarray(1), expected.subarray(1));
    const signed = typedSigners.signArtemisV2Transaction(compiled.transactionBytes, [payer, classic], { deterministic: true });
    assert.equal(typedSigners.verifyArtemisV2Transaction(signed).valid, true);
    // The independent implementation and Kit's own Ed25519 accept the signatures the transaction carries.
    const view = typedSigners.inspectArtemisV2Transaction(signed);
    assert.equal(otherMlDsa44.verify(view.getSignature(0), view.getMessageBytes(), view.getSignerPublicKey(0)), true);
    const classicKey = await crypto.subtle.importKey('raw', view.getAccount(1), 'Ed25519', true, ['verify']);
    assert.equal(await kitNs.verifySignature(classicKey, view.getSignature(1), view.getMessageBytes()), true);
});

import * as kitKeys from '@solana/kit';
import { install as installKitEd25519Polyfill } from '@solana/webcrypto-ed25519-polyfill';
import { createArtemisSubtleCrypto, installArtemisWebCrypto, isArtemisCryptoKey } from '@selenus/artemis-kit-adapter/webcrypto';

/** Everything Kit's key, address and signer functions compute from one seed, as text that can be compared. */
async function kitKeyWork(seed) {
    const k = kitKeys, message = Uint8Array.from({ length: 200 }, (_, i) => (i * 7) & 255);
    const privateKey = await k.createPrivateKeyFromBytes(seed, true);
    const publicKey = await k.getPublicKeyFromPrivateKey(privateKey, true);
    const signerAddress = await k.getAddressFromPublicKey(publicKey);
    const signature = await k.signBytes(privateKey, message);
    const fromAddress = await k.getPublicKeyFromAddress(signerAddress);
    const pair = await k.createKeyPairFromBytes(Uint8Array.of(...seed, ...k.getAddressEncoder().encode(signerAddress)));
    const signer = await k.createKeyPairSignerFromPrivateKeyBytes(seed);
    const derived = await k.getProgramDerivedAddress({ programAddress: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
        seeds: [k.getAddressEncoder().encode(signerAddress), k.getAddressEncoder().encode('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), k.getAddressEncoder().encode('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')] });
    const generated = await k.generateKeyPair(), generatedSigner = await k.generateKeyPairSigner();
    const transactionMessage = k.pipe(k.createTransactionMessage({ version: 0 }), m => k.setTransactionMessageFeePayerSigner(signer, m),
        m => k.setTransactionMessageLifetimeUsingBlockhash({ blockhash: '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi', lastValidBlockHeight: 1n }, m),
        m => k.appendTransactionMessageInstruction({ programAddress: '11111111111111111111111111111111', accounts: [{ address: signer.address, role: 3, signer }], data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) }, m));
    const signed = await k.signTransactionMessageWithSigners(transactionMessage);
    return JSON.stringify({
        signerAddress, signature: Array.from(signature), signer: signer.address, derived, pairAddress: await k.getAddressFromPublicKey(pair.publicKey),
        verified: await k.verifySignature(publicKey, signature, message), fromAddress: await k.verifySignature(fromAddress, signature, message),
        changed: await k.verifySignature(publicKey, signature, message.subarray(1)),
        generated: await k.verifySignature(generated.publicKey, await k.signBytes(generated.privateKey, message), message),
        generatedSigner: (await k.getAddressFromPublicKey(generatedSigner.keyPair.publicKey)) === generatedSigner.address,
        wire: k.getBase64EncodedWireTransaction(signed)
    });
}

test("Kit's own key, address and signer functions give the same results over the Artemis SubtleCrypto", async () => {
    const seed = Uint8Array.from({ length: 32 }, (_, i) => (i * 11 + 3) & 255);
    const overHost = await kitKeyWork(seed);
    const whole = Object.getOwnPropertyDescriptor(globalThis, 'crypto'), host = globalThis.crypto;
    // 1. Ed25519 and digest served here, on the host's own SubtleCrypto object.
    let installed = installArtemisWebCrypto({ ed25519: 'artemis', digest: 'artemis' });
    try {
        assert.equal(await kitKeyWork(seed), overHost);
        assert.equal(isArtemisCryptoKey(await kitKeys.createPrivateKeyFromBytes(seed)), true);
    } finally { installed.uninstall(); }
    assert.deepEqual(Reflect.ownKeys(host.subtle), []);
    assert.equal(isArtemisCryptoKey(await kitKeys.createPrivateKeyFromBytes(seed)), false);
    // 2. A runtime with random bytes and no SubtleCrypto, as Hermes is with a random-values package installed.
    Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues: array => host.getRandomValues(array) }, configurable: true, writable: true });
    try {
        await assert.rejects(kitKeys.generateKeyPair());
        installed = installArtemisWebCrypto();
        try {
            assert.deepEqual(await installed.ready(), { ed25519: 'artemis', digest: 'artemis' });
            assert.equal(await kitKeyWork(seed), overHost);
        } finally { installed.uninstall(); }
        assert.equal(globalThis.crypto.subtle, undefined);
    } finally { Object.defineProperty(globalThis, 'crypto', whole); }
    // 3. A runtime with no crypto object at all, given a source of random bytes.
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
    try {
        installed = installArtemisWebCrypto({ random: bytes => host.getRandomValues(bytes) });
        try { assert.equal(await kitKeyWork(seed), overHost); } finally { installed.uninstall(); }
        assert.equal(globalThis.crypto, undefined);
    } finally { Object.defineProperty(globalThis, 'crypto', whole); }
    // 4. Left to choose, a host that has Ed25519 keeps serving it.
    installed = installArtemisWebCrypto();
    try {
        assert.equal(installed.ed25519, 'undecided');
        assert.equal(await kitKeyWork(seed), overHost);
        assert.deepEqual(await installed.ready(), { ed25519: 'host', digest: 'host' });
        assert.equal(isArtemisCryptoKey(await kitKeys.createPrivateKeyFromBytes(seed)), false);
    } finally { installed.uninstall(); }
    assert.equal(await kitKeyWork(seed), overHost);
});

test("where the Artemis SubtleCrypto and Kit's Ed25519 polyfill differ, the host agrees with the first", async () => {
    const host = globalThis.crypto.subtle, native = {};
    for (const method of ['generateKey', 'importKey', 'exportKey', 'sign', 'verify']) native[method] = host[method].bind(host);
    const own = createArtemisSubtleCrypto();
    const seed = Uint8Array.from({ length: 32 }, (_, i) => (i * 5 + 1) & 255), message = Uint8Array.of(1, 2, 3);
    const pkcs8 = Uint8Array.of(0x30, 0x2e, 2, 1, 0, 0x30, 5, 6, 3, 0x2b, 0x65, 0x70, 4, 0x22, 4, 0x20, ...seed);
    const hostKey = await native.importKey('pkcs8', pkcs8, 'Ed25519', true, ['sign']);
    const publicKey = new Uint8Array(await native.exportKey('raw', await kitKeys.getPublicKeyFromPrivateKey(hostKey, true)));
    const signature = new Uint8Array(await native.sign('Ed25519', hostKey, message));
    const hex = bytes => Buffer.from(bytes).toString('hex');
    // Kit's polyfill serves Ed25519 only where the host refuses it, so the host is made to refuse while it is installed.
    const isEd = algorithm => String(typeof algorithm === 'string' ? algorithm : algorithm?.name).toLowerCase() === 'ed25519';
    const refuse = (method, at) => function (...args) {
        return isEd(args[at]) ? Promise.reject(new DOMException('Unrecognized algorithm name', 'NotSupportedError')) : native[method](...args);
    };
    host.generateKey = refuse('generateKey', 0);
    host.importKey = refuse('importKey', 2);
    try {
        installKitEd25519Polyfill();
        const polyfill = {};
        for (const method of ['generateKey', 'importKey', 'exportKey', 'sign', 'verify']) polyfill[method] = host[method].bind(host);
        // Cases 3, 4 and 5 of "Taming the many EdDSAs" (github.com/novifinancial/ed25519-speccheck), as message, key, signature.
        // All three satisfy the equation multiplied by the cofactor; only the first satisfies the one validators check.
        const published = [
        ['9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79', 'cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d',
            '9046a64750444938de19f227bb80485e92b83fdb4b6506c160484c016cc1852f87909e14428a7a1d62e9f22f3d3ad7802db02eb2e688b6c52fcd6648a98bd009'],
        ['e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c', 'cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d',
            '160a1cb0dc9c0258cd0a7d23e94d8fa878bcb1925f2c64246b2dee1796bed5125ec6bc982a269b723e0668e540911a9a6a58921d6925e434ab10aa7940551a09'],
        ['e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c', 'cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d',
            '21122a84e0b5fca4052f5b1235c80a537878b38f3142356b2c2384ebad4668b7e40bc836dac0f71076f9abe3a53f9c03c1ceeeddb658d0030494ace586687405']
        ].map(row => row.map(text => Uint8Array.from(Buffer.from(text, 'hex'))));
        const answers = {}, edges = {};
        for (const [name, subtle] of [['host', native], ['artemis', own], ['polyfill', polyfill]]) {
            edges[name] = '';
            for (const [text, key, signed] of published) {
                edges[name] += await subtle.verify('Ed25519', await subtle.importKey('raw', key, 'Ed25519', true, ['verify']), signed, text) ? 'V' : 'X';
            }
            const privateKey = await subtle.importKey('pkcs8', pkcs8, 'Ed25519', false, ['sign']);
            const answer = answers[name] = {};
            // Honest keys, messages and signatures: all three agree.
            answer.signature = hex(await subtle.sign('Ed25519', privateKey, message));
            answer.verified = await subtle.verify('Ed25519', await subtle.importKey('raw', publicKey, 'Ed25519', true, ['verify']), signature, message);
            // A view that is not a Uint8Array and does not start where its buffer starts.
            const buffer = Uint8Array.from({ length: 64 }, (_, i) => i).buffer;
            answer.viewSignature = hex(await subtle.sign('Ed25519', privateKey, new Float64Array(buffer, 8, 3)));
            answer.sameAsItsBytes = answer.viewSignature === hex(await subtle.sign('Ed25519', privateKey, new Uint8Array(buffer.slice(8, 32))));
            // The caller clears the array it imported a key from, then the bytes it exported.
            const given = publicKey.slice();
            const imported = await subtle.importKey('raw', given, 'Ed25519', true, ['verify']);
            given.fill(0);
            answer.afterClearingImported = await subtle.verify('Ed25519', imported, signature, message);
            const second = await subtle.importKey('raw', publicKey.slice(), 'Ed25519', true, ['verify']);
            new Uint8Array(await subtle.exportKey('raw', second)).fill(0);
            answer.afterClearingExported = await subtle.verify('Ed25519', second, signature, message);
            // Data that is not bytes, a private key with nothing it may do, and the SubjectPublicKeyInfo form.
            answer.signsText = await subtle.sign('Ed25519', privateKey, 'abc').then(() => 'signs', error => error.constructor.name);
            answer.idlePrivateKey = await subtle.importKey('pkcs8', pkcs8, 'Ed25519', false, []).then(() => 'imports', error => error.name);
            answer.spki = await subtle.exportKey('spki', second).then(bytes => hex(bytes).slice(0, 24), error => error.constructor.name);
        }
        assert.deepEqual(answers.artemis, answers.host);
        assert.deepEqual(answers.host, { signature: hex(signature), verified: true, viewSignature: answers.host.viewSignature, sameAsItsBytes: true,
            afterClearingImported: true, afterClearingExported: true, signsText: 'TypeError', idlePrivateKey: 'SyntaxError', spki: '302a300506032b6570032100' });
        // Kit's polyfill at the pinned version: right on honest input, and different in each of the other rows.
        assert.deepEqual({ signature: answers.polyfill.signature, verified: answers.polyfill.verified }, { signature: hex(signature), verified: true });
        assert.deepEqual({ ...answers.polyfill, signature: '', verified: true, viewSignature: '' }, { signature: '', verified: true, viewSignature: '', sameAsItsBytes: false,
            afterClearingImported: false, afterClearingExported: false, signsText: 'signs', idlePrivateKey: 'imports', spki: 'Error' });
        assert.notEqual(answers.polyfill.viewSignature, answers.host.viewSignature);
        // A validator refuses the second and third published signatures. So does this code; Kit's polyfill accepts them.
        // Hosts are not of one mind here (Node 22 and Node 26 answer differently), so the host is not part of this comparison.
        assert.deepEqual([edges.artemis, edges.polyfill], ['VXX', 'VVV']);
    } finally {
        for (const method of ['generateKey', 'importKey', 'exportKey', 'sign', 'verify']) delete host[method];
    }
    assert.deepEqual(Reflect.ownKeys(host), []);
});

test("with random bytes and no SubtleCrypto, Kit's polyfill cannot sign or derive an address, for want of a digest", async () => {
    const whole = Object.getOwnPropertyDescriptor(globalThis, 'crypto'), host = globalThis.crypto;
    const seed = Uint8Array.from({ length: 32 }, (_, i) => (i * 3 + 2) & 255);
    Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues: array => host.getRandomValues(array) }, configurable: true, writable: true });
    try {
        installKitEd25519Polyfill();
        assert.deepEqual(Object.keys(globalThis.crypto.subtle).sort(), ['exportKey', 'generateKey', 'importKey', 'sign', 'verify']);
        // A key can be imported, and nothing can be done with it.
        const privateKey = await kitKeys.createPrivateKeyFromBytes(seed, true);
        await assert.rejects(kitKeys.signBytes(privateKey, new Uint8Array(3)), /digest/);
        await assert.rejects(kitKeys.getPublicKeyFromPrivateKey(privateKey, true), /digest/);
        await assert.rejects(kitKeys.createKeyPairFromPrivateKeyBytes(seed), /digest/);
        await assert.rejects(kitKeys.generateKeyPairSigner(), /digest/);
        await assert.rejects(kitKeys.getProgramDerivedAddress({ programAddress: '11111111111111111111111111111111', seeds: ['a'] }), /digest/);
    } finally { Object.defineProperty(globalThis, 'crypto', whole); }
    // The same runtime with this module in the polyfill's place is the second case of the first test above.
});

import * as kitGaps from '@solana/kit';
import * as errorsNs from '@selenus/artemis-kit-adapter/errors';
import * as clientNs from '@selenus/artemis-kit-adapter/client';
import { iterateArtemisSlotTracked } from '@selenus/artemis-kit-adapter/reactive';
import { writeArtemisKeyFile, readArtemisKeyFile } from '@selenus/artemis-kit-adapter/key-files';
import { createArtemisRpc as createCodedRpc } from '@selenus/artemis-kit-adapter/rpc-api';
import { execFileSync as runDecoder } from 'node:child_process';
import { createServer as serveErrors } from 'node:http';
import { fileURLToPath as pathOfUrl } from 'node:url';
import { mkdtempSync as makeScratch, rmSync as removeScratch, readFileSync as readScratch, statSync as statScratch, readdirSync as listScratch } from 'node:fs';
import { tmpdir as scratchRoot } from 'node:os';
import { join as joinPath } from 'node:path';

test("coded errors carry Kit's numbers and contexts, each side reads the other's, and a provider's own code is no longer a TypeError", async () => {
    const k = kitGaps, e = errorsNs, CODES = e.ARTEMIS_SOLANA_ERROR_CODES;
    // The whole table, both ways: every code Kit exports is here under the same number, and nothing else is.
    const theirs = Object.fromEntries(Object.entries(k).filter(([name, value]) => name.startsWith('SOLANA_ERROR__') && typeof value === 'number')
        .map(([name, value]) => [name.slice('SOLANA_ERROR__'.length), value]));
    assert.equal(Object.keys(theirs).length, 340);
    assert.deepEqual({ ...CODES }, theirs);

    const shape = error => error === undefined ? undefined : { name: error.name, context: { ...error.context }, cause: shape(error.cause) };
    const attempt = make => { try { return shape(make()); } catch (thrown) { return 'throws ' + thrown.name; } };
    const pascal = name => name.split('_').map(word => word[0] + word.slice(1).toLowerCase()).join('');
    const under = prefix => Object.keys(CODES).filter(name => name.startsWith(prefix)).map(name => pascal(name.slice(prefix.length)));
    const text = value => JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item + 'n' : item);
    /** Compare one conversion. Where Kit throws, this package has to answer; how often that is, is counted. */
    let same = 0, kitThrew = 0;
    const compare = (kit, artemis, label) => {
        const expected = attempt(kit), actual = attempt(artemis);
        if (typeof expected === 'string') {
            kitThrew++;
            assert.equal(typeof actual, 'object', label + ': ' + actual);
            return null;
        }
        assert.deepEqual(actual, expected, label);
        same++;
        return actual;
    };

    // What a node reports for a transaction, by every name either side knows and some neither does.
    const details = [null, 3, 3n, 'words', { account_index: 2 }, { account_index: 2n }, [1, 2], { a: { b: 1 } }];
    const variants = name => [name, ...details.map(detail => ({ [name]: detail }))];
    for (const name of [...under('TRANSACTION_ERROR__'), 'SomethingNew', 'toString', '']) {
        for (const reported of variants(name)) {
            compare(() => k.getSolanaErrorFromTransactionError(reported), () => e.artemisErrorFromTransactionError(reported), text(reported));
        }
    }
    const transactionCounts = [same, kitThrew];
    for (const name of [...under('INSTRUCTION_ERROR__'), 'SomethingNew', 'constructor']) {
        for (const reported of variants(name)) {
            for (const index of [0, 5, 7n]) {
                const label = index + ' ' + text(reported);
                compare(() => k.getSolanaErrorFromInstructionError(index, reported), () => e.artemisErrorFromInstructionError(index, reported), label);
                compare(() => k.getSolanaErrorFromTransactionError({ InstructionError: [index, reported] }),
                    () => e.artemisErrorFromTransactionError({ InstructionError: [index, reported] }), 'in a transaction: ' + label);
            }
        }
    }
    // Kit reads `account_index` of whatever came with two of the names, and throws for the bare name and for null: four of 360.
    assert.deepEqual({ transactions: transactionCounts, all: [same, kitThrew] }, { transactions: [356, 4], all: [3434, 4] });

    // JSON-RPC answers: every listed code, with and without data, and a failed preflight in its forms.
    same = 0; kitThrew = 0;
    const rpcCodes = Object.keys(CODES).filter(name => name.startsWith('JSON_RPC__')).map(name => CODES[name]);
    assert.equal(rpcCodes.length, 26);
    const PREFLIGHT = CODES.JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE;
    const simulation = { accounts: null, err: { InstructionError: [1, { Custom: 6001 }] }, logs: ['Program log: no'], unitsConsumed: 5000n };
    for (const code of rpcCodes) {
        const datas = code === PREFLIGHT ? [simulation, { ...simulation, err: 'BlockhashNotFound' }, { ...simulation, err: null }, { logs: [] }, {}]
            : [undefined, null, { numSlotsBehind: 42 }, { contextSlot: 9n }, [1], 'words', 5, {}];
        for (const data of datas) {
            for (const rawCode of [code, BigInt(code)]) {
                const response = data === undefined ? { code: rawCode, message: 'What the node said' } : { code: rawCode, message: 'What the node said', data };
                compare(() => k.getSolanaErrorFromJsonRpcError(response), () => e.artemisErrorFromJsonRpcError(response), code + ' ' + text(data));
            }
        }
    }
    assert.deepEqual([same, kitThrew], [410, 0]);
    // A code from another part of the table arriving as an RPC error is carried the same way.
    compare(() => k.getSolanaErrorFromJsonRpcError({ code: 7050008, message: 'm', data: { a: 1 } }), () => e.artemisErrorFromJsonRpcError({ code: 7050008, message: 'm', data: { a: 1 } }), 'another code');
    // What is not a JSON-RPC error at all.
    for (const value of [undefined, null, 'oops', 5, [], {}, { code: -32004 }, { message: 'only words' }, { code: '-32004', message: 'm' }, { code: -32004, message: 5 }]) {
        assert.notEqual(compare(() => k.getSolanaErrorFromJsonRpcError(value), () => e.artemisErrorFromJsonRpcError(value), 'malformed ' + text(value)), null);
    }

    // Where the two part. A failed preflight that came with no data: Kit throws a TypeError from inside the conversion.
    assert.equal(attempt(() => k.getSolanaErrorFromJsonRpcError({ code: PREFLIGHT, message: 'm' })), 'throws TypeError');
    assert.deepEqual(attempt(() => e.artemisErrorFromJsonRpcError({ code: PREFLIGHT, message: 'm' })), { name: 'SolanaError', context: { __code: PREFLIGHT }, cause: undefined });
    // A code Kit has no entry for, as a provider's rate limit: Kit throws a TypeError while writing the message; here the code and the words are kept.
    for (const code of [-32099, -32429, 429, 0, -1]) {
        const response = { code, message: 'rate limited', data: { retryAfterMs: 500 } };
        assert.equal(attempt(() => k.getSolanaErrorFromJsonRpcError(response)), 'throws TypeError');
        assert.deepEqual(attempt(() => e.artemisErrorFromJsonRpcError(response)),
            { name: 'SolanaError', context: { __code: code, retryAfterMs: 500, __serverMessage: 'rate limited' }, cause: undefined });
    }
    // The same through each RPC client: a caller of Kit's sees the TypeError in place of the node's answer.
    const answering = error => ({ jsonrpc: '2.0', error });
    const kitRpc = k.createSolanaRpcFromTransport(async ({ payload }) => ({ ...answering({ code: -32429, message: 'rate limited' }), id: payload.id }));
    const kitFailure = await kitRpc.getSlot().send().then(() => null, error => error);
    assert.ok(kitFailure instanceof TypeError);
    assert.match(kitFailure.message, /Cannot read properties of undefined/);
    const ourRpc = createCodedRpc({ request: async body => JSON.stringify({ ...answering({ code: -32429, message: 'rate limited' }), id: JSON.parse(body).id }) });
    const ourFailure = e.toArtemisSolanaError(await ourRpc.getSlot().send().then(() => null, error => error));
    assert.deepEqual(shape(ourFailure), { name: 'SolanaError', context: { __code: -32429, __serverMessage: 'rate limited' }, cause: undefined });
    assert.equal(ourFailure.message, 'Solana error: rate limited [#-32429]');
    // Over HTTP, each client with its own transport: for the codes Kit lists, the error this one gives once it has its code is
    // Kit's, down to which numbers in the data are bigints.
    const answers = [
        { code: -32005, message: 'Node is behind by 42 slots', data: { numSlotsBehind: 42 } },
        { code: -32016, message: 'Minimum context slot has not been reached', data: { contextSlot: 123456789 } },
        { code: -32004, message: 'Block not available for slot 5' },
        { code: -32002, message: 'Transaction simulation failed', data: { accounts: null, err: { InstructionError: [1, { Custom: 6001 }] }, innerInstructions: null,
            loadedAccountsDataSize: 99, logs: ['Program log: no'], replacementBlockhash: null, returnData: null, unitsConsumed: 5000 } },
        { code: -32002, message: 'Transaction simulation failed', data: { err: { InsufficientFundsForRent: { account_index: 2 } }, logs: [], unitsConsumed: 0 } },
        { code: -32002, message: 'Transaction simulation failed', data: { err: { DuplicateInstruction: 3 }, logs: [], unitsConsumed: 0 } },
        { code: -32002, message: 'Transaction simulation failed', data: { err: 'BlockhashNotFound', logs: [], unitsConsumed: 0 } }
    ];
    let answer = 0;
    const server = serveErrors(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(Buffer.concat(chunks).toString('utf8')).id, error: answers[answer] }));
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    try {
        const endpoint = 'http://127.0.0.1:' + server.address().port;
        for (answer = 0; answer < answers.length; answer++) {
            const kitError = await k.createSolanaRpc(endpoint).getSlot().send().then(() => null, error => error);
            const ourError = e.toArtemisSolanaError(await createCodedRpc(endpoint).getSlot().send().then(() => null, error => error));
            assert.equal(k.isSolanaError(kitError, answers[answer].code), true);
            assert.deepEqual(shape(ourError), shape(kitError), text(answers[answer]));
            assert.deepEqual(shape(e.unwrapArtemisSimulationError(ourError)), shape(k.unwrapSimulationError(kitError)));
        }
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }

    // Each side reads the other's errors.
    const ours = e.artemisErrorFromJsonRpcError({ code: PREFLIGHT, message: 'm', data: simulation });
    const kits = k.getSolanaErrorFromJsonRpcError({ code: PREFLIGHT, message: 'm', data: simulation });
    assert.equal(k.isSolanaError(ours), true);
    assert.equal(k.isSolanaError(ours, k.SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE), true);
    assert.equal(k.isSolanaError(ours, k.SOLANA_ERROR__BLOCK_HEIGHT_EXCEEDED), false);
    assert.equal(k.isSolanaError(ours.cause, k.SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM), true);
    assert.equal(k.unwrapSimulationError(ours), ours.cause);
    assert.equal(e.isArtemisSolanaError(kits, PREFLIGHT), true);
    assert.equal(e.isArtemisSolanaError(kits, CODES.BLOCK_HEIGHT_EXCEEDED), false);
    assert.equal(e.isArtemisSolanaError(kits.cause, CODES.INSTRUCTION_ERROR__CUSTOM), true);
    assert.equal(e.unwrapArtemisSimulationError(kits), kits.cause);
    assert.equal(e.toArtemisSolanaError(kits), kits);
    // Kit's check for a program's own error reads one made here.
    assert.equal(k.isProgramError(ours.cause, { instructions: [{}, { programAddress: account }] }, account, 6001), true);
    assert.equal(k.isProgramError(ours.cause, { instructions: [{}, { programAddress: account }] }, account, 6002), false);
    // It is not an instance of Kit's class, which is why the check is by shape.
    assert.equal(ours instanceof k.SolanaError, false);
    assert.equal(ours instanceof Error, true);
    // An error that has only the name: Kit's check throws when asked for a code, this one answers.
    const named = Object.assign(new Error('x'), { name: 'SolanaError' });
    assert.throws(() => k.isSolanaError(named, 1), TypeError);
    assert.equal(e.isArtemisSolanaError(named, 1), false);

    // A production build of Kit writes a number and a command. The context in it is written here byte for byte,
    // and its message is read back here into the code, the name and words.
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
        const contexts = [
            [CODES.TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT, { accountIndex: 2 }],
            [CODES.ADDRESSES__INVALID_BYTE_LENGTH, { actualLength: 31, list: [1, 'a b', 2n, [3, 4]], big: 7n, obj: { a: 1 }, nul: null, und: undefined, s: 'a&b=c d%', bare: Object.create(null) }],
            [CODES.JSON_RPC__INVALID_PARAMS, { __serverMessage: 'Invalid param: café 中文 😀 + / = #' }],
            [CODES.INSTRUCTION_ERROR__CUSTOM, { code: 6001, index: 1 }],
            [CODES.BLOCK_HEIGHT_EXCEEDED, { currentBlockHeight: 10n, lastValidBlockHeight: 9n }],
            [CODES.TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND, undefined]
        ];
        for (const [code, context] of contexts) {
            const message = new k.SolanaError(code, context).message;
            assert.match(message, /^Solana error #-?\d+; Decode this error by running `npx @solana\/errors decode -- /);
            const encoded = /'([^']*)'`$/.exec(message)?.[1];
            if (context === undefined) assert.equal(encoded, undefined);
            else assert.equal(e.encodeArtemisSolanaErrorContext({ __code: code, ...context }), encoded);
            const read = e.decodeArtemisSolanaErrorMessage('E/ReactNativeJS: ' + message + '\n    at anonymous');
            assert.equal(read.code, code);
            assert.equal(read.name, e.artemisSolanaErrorName(code));
            assert.equal(k['SOLANA_ERROR__' + read.name], code);
            assert.deepEqual(Object.keys(read.context), ['__code', ...Object.keys(context ?? {})]);
            assert.equal(read.context.__code, code);
        }
        assert.equal(e.decodeArtemisSolanaErrorMessage(new k.SolanaError(CODES.INSTRUCTION_ERROR__CUSTOM, { code: 6001, index: 1 }).message).message,
            'Instruction error: custom (code: 6001, index: 1) [#4615026]');
        // Text holding half of a surrogate pair: Kit cannot make the error at all in a production build.
        assert.throws(() => new k.SolanaError(CODES.CODECS__INVALID_STRING_FOR_BASE, { alphabet: 'abc', base: 3, value: 'bad\ud83d' }), URIError);
        assert.equal(typeof e.encodeArtemisSolanaErrorContext({ alphabet: 'abc', base: 3, value: 'bad\ud83d' }), 'string');
    } finally {
        if (before === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = before;
    }
    // Kit's own decoder, the command its production message names, reads a context written here.
    const cli = pathOfUrl(new URL('./node_modules/@solana/errors/bin/cli.mjs', import.meta.url));
    const rent = CODES.TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT;
    const decoded = runDecoder(process.execPath, [cli, 'decode', '--', String(rent), e.encodeArtemisSolanaErrorContext({ __code: rent, accountIndex: 2 })],
        { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } });
    assert.ok(decoded.includes(new k.SolanaError(rent, { accountIndex: 2 }).message), decoded);
    assert.ok(decoded.includes('"accountIndex": "2"'), decoded);
});

test("clients take each other's plugins; a sibling's cleanup and a half-built client are where they differ from Kit's", async () => {
    const k = kitGaps, c = clientNs;
    const libraries = { kit: { create: k.createClient, extend: k.extendClient, cleanup: k.withCleanup }, artemis: { create: c.createArtemisClient, extend: c.extendArtemisClient, cleanup: c.withArtemisCleanup } };
    // The same three plugins, written with either library's helpers, through either library's client.
    const described = [];
    for (const [host, { create }] of Object.entries(libraries)) {
        for (const [helper, { extend }] of Object.entries(libraries)) {
            const tag = Symbol.for('tag');
            const client = await create({ start: 0 })
                .use(value => extend(value, { rpc: 'r', [tag]: 't' }))
                .use(async value => extend(value, { payer: 'p' }))
                .use(value => extend(value, { get both() { return value.rpc + value.payer; }, rpc: 'r2' }));
            described.push(JSON.stringify({ keys: Object.keys(client), values: [client.start, client.rpc, client.payer, client.both, client[tag]], frozen: Object.isFrozen(client),
                getter: typeof Object.getOwnPropertyDescriptor(client, 'both').get, use: Object.getOwnPropertyDescriptor(client, 'use').enumerable }));
            assert.equal(typeof client.use, 'function', host + '/' + helper);
        }
    }
    assert.equal(new Set(described).size, 1, described.join('\n'));
    assert.equal(described[0], '{"keys":["start","rpc","payer","both","use"],"values":[0,"r2","p","rp","t"],"frozen":true,"getter":"function","use":true}');

    // Cleanups registered through both libraries in one client run newest first, each once, whichever client holds them.
    for (const [host, { create }] of Object.entries(libraries)) {
        const log = [];
        const client = create()
            .use(value => k.withCleanup(value, () => log.push('kit 1')))
            .use(value => c.withArtemisCleanup(value, () => log.push('artemis 2')))
            .use(value => k.withCleanup(value, () => log.push('kit 3')))
            .use(value => k.withCleanup(value, () => log.push('kit 4')))
            .use(value => c.withArtemisCleanup(value, () => log.push('artemis 5')));
        client[Symbol.dispose]();
        assert.deepEqual(log, ['artemis 5', 'kit 4', 'kit 3', 'artemis 2', 'kit 1'], host);
        client[Symbol.dispose]();
        c.disposeArtemisClient(client);
        assert.equal(log.length, 5, host);
    }

    // Two clients grown from one base. Kit keeps one list for all three, so disposing one runs the other's cleanup.
    const branches = ({ create, cleanup }) => {
        const log = [];
        const base = create().use(value => cleanup(value, () => log.push('base')));
        const left = base.use(value => cleanup(value, () => log.push('left'))), right = base.use(value => cleanup(value, () => log.push('right')));
        left[Symbol.dispose]();
        const afterLeft = log.slice();
        right[Symbol.dispose]();
        return { afterLeft, afterBoth: log };
    };
    assert.deepEqual(branches(libraries.kit), { afterLeft: ['right', 'left', 'base'], afterBoth: ['right', 'left', 'base'] });
    assert.deepEqual(branches(libraries.artemis), { afterLeft: ['left', 'base'], afterBoth: ['left', 'base', 'right'] });

    // A plugin fails after two others opened something. No client is returned, so with a chain of use nothing is closed;
    // the list form closes both. Kit's plugins are closed the same way when they are the ones in the list.
    const failure = new Error('no payer');
    for (const { create, cleanup } of Object.values(libraries)) {
        const log = [];
        assert.throws(() => create().use(value => cleanup(value, () => log.push('a'))).use(value => cleanup(value, () => log.push('b'))).use(() => { throw failure; }), error => error === failure);
        assert.deepEqual(log, []);
        const pendingLog = [];
        const pending = create().use(value => cleanup(value, () => pendingLog.push('a'))).use(async value => cleanup(value, () => pendingLog.push('b'))).use(() => { throw failure; });
        assert.equal(await Promise.resolve(pending).then(() => null, error => error), failure);
        assert.deepEqual(pendingLog, []);
        const listed = [];
        assert.throws(() => c.buildArtemisClient([value => cleanup(value, () => listed.push('a')), value => cleanup(value, () => listed.push('b')), () => { throw failure; }]), error => error === failure);
        assert.deepEqual(listed, ['b', 'a']);
        const awaited = [];
        assert.equal(await c.buildArtemisClient([value => cleanup(value, () => awaited.push('a')), async value => cleanup(value, () => awaited.push('b')), async () => { throw failure; }]).then(() => null, error => error), failure);
        assert.deepEqual(awaited, ['b', 'a']);
    }

    // The two things a program client asks for, over one RPC of Kit's whose node prices by the rule and answers at most 100 accounts.
    const requests = [];
    const held = { data: ['AQID', 'base64'], executable: false, lamports: 5, owner: '11111111111111111111111111111111', rentEpoch: 0, space: 3 };
    const absent = '1111111111111111111111111111111A';
    const rpc = k.createSolanaRpcFromTransport(async ({ payload }) => {
        const { method, params, id } = payload;
        requests.push(method);
        if (method === 'getMinimumBalanceForRentExemption') return { jsonrpc: '2.0', id, result: 6960 * (128 + Number(params[0])) };
        if (method === 'getAccountInfo') return { jsonrpc: '2.0', id, result: { context: { slot: 9 }, value: params[0] === absent ? null : held } };
        if (method === 'getMultipleAccounts') {
            if (params[0].length > 100) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Too many inputs provided; max 100' } };
            return { jsonrpc: '2.0', id, result: { context: { slot: 9 }, value: params[0].map(each => each === absent ? null : held) } };
        }
        throw new Error('Unexpected ' + method);
    });
    const count = async work => { const from = requests.length; const result = await work(); return [result, requests.length - from]; };
    const kitClient = k.createClientWithInterfacesFromRpc(rpc), ourClient = c.createArtemisRpcInterfaces(rpc);
    const sizes = [165, 82, 0, 200, 165, 3762, 1, 82, 10485760, 44, 165, 2000];
    const [kitBalances, kitAsked] = await count(async () => { const out = []; for (const size of sizes) out.push(await kitClient.getMinimumBalance(size)); return out; });
    const [ourBalances, ourAsked] = await count(async () => { const out = []; for (const size of sizes) out.push(await ourClient.getMinimumBalance(size)); return out; });
    assert.deepEqual(ourBalances, kitBalances);
    // Kit asks the node every time; here two answers fix the price and the rest are worked out.
    assert.deepEqual([kitAsked, ourAsked], [12, 2]);
    const [kitBytes, kitBytesAsked] = await count(() => Promise.all([0, 1, 165, 5000].map(size => kitClient.getMinimumBalance(size, { withoutHeader: true }))));
    const [ourBytes, ourBytesAsked] = await count(() => Promise.all([0, 1, 165, 5000].map(size => ourClient.getMinimumBalance(size, { withoutHeader: true }))));
    assert.deepEqual(ourBytes, kitBytes);
    assert.deepEqual([kitBytesAsked, ourBytesAsked], [4, 0]);
    // With remembering off the requests are Kit's, one for one.
    const plain = c.createArtemisMinimumBalance(rpc, { maxAgeMs: 0 });
    assert.equal((await count(async () => { for (const size of sizes) await plain.getMinimumBalance(size); }))[1], 12);

    const some = ['11111111111111111111111111111112', absent, '11111111111111111111111111111113'].map(k.address);
    for (const addresses of [[], [some[0]], [some[1]], some]) {
        assert.deepEqual(await ourClient.fetchAccounts(addresses), await kitClient.fetchAccounts(addresses));
    }
    // More than a node answers at once: Kit asks for all of them in one request and is refused.
    const many = Array.from({ length: 250 }, (_, i) => some[i % 3]);
    const refusedMany = await kitClient.fetchAccounts(many).then(() => null, error => error);
    assert.equal(k.isSolanaError(refusedMany, k.SOLANA_ERROR__JSON_RPC__INVALID_PARAMS), true);
    const [fetched, fetchRequests] = await count(() => ourClient.fetchAccounts(many));
    assert.equal(fetchRequests, 3);
    assert.deepEqual(fetched.map(each => each.exists), many.map(each => each !== absent));
    assert.deepEqual(fetched[0], (await kitClient.fetchAccounts([some[0]]))[0]);
    // As plugins of Kit's client, with Kit's own helper.
    const full = k.createClient({ rpc }).use(value => k.extendClient(value, c.createArtemisRpcInterfaces(value.rpc)));
    assert.equal(await full.getMinimumBalance(165), 2039280n);
    assert.equal((await full.fetchAccounts([some[0]]))[0].exists, true);
});

test('devnet prices accounts by the rule the client learns', { skip: !live }, async () => {
    const endpoint = process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com';
    const rpc = kitGaps.createSolanaRpc(endpoint);
    let asked = 0;
    const counted = { getMinimumBalanceForRentExemption: space => ({ send: () => { asked++; return rpc.getMinimumBalanceForRentExemption(space).send(); } }) };
    const learned = clientNs.createArtemisMinimumBalance(counted);
    const sizes = [165, 82, 0, 200, 3762, 1, 44, 10485760];
    const worked = [];
    for (const size of sizes) worked.push(await learned.getMinimumBalance(size));
    assert.equal(asked, 2);
    // Each size is then asked of the node itself, one at a time, and has to be what was worked out.
    for (let i = 0; i < sizes.length; i++) {
        assert.equal(worked[i], await rpc.getMinimumBalanceForRentExemption(BigInt(sizes[i])).send(), String(sizes[i]));
    }
    assert.equal(await learned.getMinimumBalance(1000, { withoutHeader: true }), worked[2] / 128n * 1000n);
});

test("key files are the ones Kit writes, and each side loads the other's", async t => {
    const k = kitGaps;
    const directory = makeScratch(joinPath(scratchRoot(), 'artemis-kit-key-files-'));
    t.after(() => removeScratch(directory, { recursive: true, force: true }));
    const seed = Uint8Array.from({ length: 32 }, (_, i) => (i * 13 + 5) & 255);
    const signer = await k.createKeyPairSignerFromPrivateKeyBytes(seed, true);
    const bytes = Uint8Array.of(...seed, ...k.getAddressEncoder().encode(signer.address));
    // The same key written by each is the same file, byte for byte.
    const kitFile = joinPath(directory, 'kit', 'id.json'), ourFile = joinPath(directory, 'artemis', 'id.json');
    await k.writeKeyPair(signer.keyPair, kitFile);
    const written = await writeArtemisKeyFile(ourFile, bytes);
    assert.equal(written.address, signer.address);
    assert.deepEqual(readScratch(ourFile), readScratch(kitFile));
    // Kit's CryptoKey pair and Kit's signer are written as they are.
    for (const [name, key] of [['pair.json', signer.keyPair], ['signer.json', signer]]) {
        assert.equal((await writeArtemisKeyFile(joinPath(directory, name), key)).address, signer.address);
        assert.deepEqual(readScratch(joinPath(directory, name)), readScratch(kitFile));
    }
    // Each reads the other's: Kit has no reader, so its own recipe is the JSON parsed and handed to createKeyPairFromBytes.
    const read = await readArtemisKeyFile(kitFile, { extractable: true });
    assert.equal(read.address, signer.address);
    assert.deepEqual(read.keyPair.secretKey(), bytes);
    const loaded = await k.createKeyPairFromBytes(Uint8Array.from(JSON.parse(readScratch(ourFile, 'utf8'))));
    assert.equal(await k.getAddressFromPublicKey(loaded.publicKey), signer.address);
    const message = Uint8Array.of(1, 2, 3);
    assert.deepEqual(read.keyPair.sign(message), new Uint8Array(await k.signBytes(loaded.privateKey, message)));
    // Neither replaces a file that is there, and each replaces it when told to.
    const other = await k.createKeyPairSignerFromPrivateKeyBytes(seed.map(byte => byte ^ 1), true);
    assert.equal((await k.writeKeyPair(other.keyPair, ourFile).then(() => null, error => error)).code, 'EEXIST');
    assert.equal((await writeArtemisKeyFile(kitFile, other).then(() => null, error => error)).code, 'EEXIST');
    assert.equal((await readArtemisKeyFile(kitFile)).address, signer.address);
    await writeArtemisKeyFile(kitFile, other, { replaceExisting: true });
    await k.writeKeyPair(signer.keyPair, ourFile, { unsafelyOverwriteExistingKeyPair: true });
    assert.equal((await readArtemisKeyFile(kitFile)).address, other.address);
    assert.equal((await readArtemisKeyFile(ourFile)).address, signer.address);
    assert.deepEqual(listScratch(joinPath(directory, 'kit')), ['id.json']);
    // Where a file system has modes: both write the file for its owner alone; the directory Kit makes is open to others to list.
    if (process.platform !== 'win32') {
        await k.writeKeyPair(signer.keyPair, joinPath(directory, 'made-by-kit', 'id.json'));
        await writeArtemisKeyFile(joinPath(directory, 'made-here', 'id.json'), bytes);
        const mode = file => statScratch(joinPath(directory, file)).mode & 0o777;
        assert.deepEqual([mode('made-by-kit/id.json'), mode('made-here/id.json')], [0o600, 0o600]);
        assert.equal(mode('made-here'), 0o700);
        assert.equal(mode('made-by-kit'), 0o777 & ~process.umask());
    }
});

test("a request and a subscription as one iterable: Kit's order, and the values before a failure are kept", async () => {
    const k = kitGaps, tick = () => new Promise(resolve => setTimeout(resolve, 0));
    const makers = {
        kit: input => k.createAsyncGeneratorWithInitialValueAndSlotTracking(input),
        artemis: input => iterateArtemisSlotTracked(input)
    };
    /** A request and a subscription fed by hand; the subscription ends when its signal aborts, as Kit's do. */
    function sources() {
        const waiting = [], items = [];
        let ended = false, failure = null, answer, refuse;
        const request = new Promise((resolve, reject) => { answer = resolve; refuse = reject; });
        request.catch(() => {});
        const finish = () => { ended = true; while (waiting.length) waiting.shift().resolve({ done: true, value: undefined }); };
        const iterator = {
            next() {
                if (items.length) return Promise.resolve({ done: false, value: items.shift() });
                if (failure) return Promise.reject(failure.error);
                if (ended) return Promise.resolve({ done: true, value: undefined });
                return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
            },
            return() { finish(); return Promise.resolve({ done: true, value: undefined }); },
            [Symbol.asyncIterator]() { return this; }
        };
        return {
            answer: (slot, value) => answer({ context: { slot }, value }), refuse,
            notify(slot, value) { const item = { context: { slot }, value }; if (waiting.length) waiting.shift().resolve({ done: false, value: item }); else items.push(item); },
            end: finish,
            fail(error) { failure = { error }; while (waiting.length) waiting.shift().reject(error); },
            input: abortSignal => ({
                abortSignal,
                rpcRequest: { send: ({ abortSignal: signal }) => { signal.addEventListener('abort', () => refuse(signal.reason)); return request; } },
                rpcValueMapper: value => 'read:' + value,
                rpcSubscriptionRequest: { subscribe: async ({ abortSignal: signal }) => { signal.addEventListener('abort', finish); return iterator; } },
                rpcSubscriptionValueMapper: value => 'told:' + value
            })
        };
    }
    const show = step => step.then(({ done, value }) => done ? 'done' : value.context.slot + ' ' + value.value, error => 'error ' + error.message);
    const runs = {};
    for (const [name, make] of Object.entries(makers)) {
        const log = runs[name] = {};
        // Order: a late request with an older slot is dropped, an equal slot is taken, and both sources done is the end.
        {
            const source = sources(), values = make(source.input(new AbortController().signal));
            const first = show(values.next());
            await tick();
            source.notify(7n, 'a');
            const out = [await first];
            source.answer(5n, 'old');
            source.notify(7n, 'b'); source.notify(6n, 'stale'); source.notify(9n, 'c');
            await tick();
            out.push(await show(values.next()), await show(values.next()));
            const last = show(values.next());
            source.end();
            out.push(await last, await show(values.next()));
            log.order = out;
        }
        // The request first.
        {
            const source = sources(), values = make(source.input(new AbortController().signal));
            const first = show(values.next());
            await tick();
            source.answer(5n, 'now');
            const out = [await first];
            source.notify(4n, 'before'); source.notify(5n, 'same');
            await tick();
            out.push(await show(values.next()));
            const last = show(values.next());
            source.end();
            out.push(await last);
            log.requestFirst = out;
        }
        // Aborting with a value unread, and before the first read.
        {
            const source = sources(), controller = new AbortController(), values = make(source.input(controller.signal));
            const first = show(values.next());
            await tick();
            source.notify(1n, 'a'); source.notify(2n, 'b');
            const out = [await first];
            await tick();
            controller.abort(new Error('left'));
            out.push(await show(values.next()), await show(values.next()), await show(values.next()));
            log.abort = out;
            const gone = new AbortController();
            gone.abort();
            log.aborted = [await show(make(sources().input(gone.signal)).next())];
        }
        // The request fails while a read waits.
        {
            const source = sources(), values = make(source.input(new AbortController().signal));
            const first = show(values.next());
            await tick();
            source.refuse(new Error('429'));
            log.requestFails = [await first, await show(values.next())];
        }
        // The subscription fails with two values unread.
        {
            const source = sources(), values = make(source.input(new AbortController().signal));
            const first = show(values.next());
            await tick();
            source.notify(1n, 'a');
            const out = [await first];
            source.notify(2n, 'b'); source.notify(3n, 'c');
            await tick();
            source.fail(new Error('socket closed'));
            await tick();
            out.push(await show(values.next()), await show(values.next()), await show(values.next()), await show(values.next()));
            log.failure = out;
        }
    }
    for (const part of ['order', 'requestFirst', 'abort', 'aborted', 'requestFails']) assert.deepEqual(runs.artemis[part], runs.kit[part], part);
    assert.deepEqual(runs.kit.order, ['7 told:a', '7 told:b', '9 told:c', 'done', 'done']);
    assert.deepEqual(runs.kit.requestFirst, ['5 read:now', '5 told:same', 'done']);
    assert.deepEqual(runs.kit.abort, ['1 told:a', '2 told:b', 'done', 'done']);
    assert.deepEqual(runs.kit.aborted, ['done']);
    assert.deepEqual(runs.kit.requestFails, ['error 429', 'done']);
    // Kit throws the failure at once and the two values that arrived before it are never read; here they are read first.
    assert.deepEqual(runs.kit.failure, ['1 told:a', 'error socket closed', 'done', 'done', 'done']);
    assert.deepEqual(runs.artemis.failure, ['1 told:a', '2 told:b', '3 told:c', 'error socket closed', 'done']);
});

// ---- Sysvars, promises, pipe and the rest of @solana/accounts, against Kit's own packages.
import * as kitSysvars from '@solana/sysvars';
import * as artemisSysvarsNs from '@selenus/artemis-kit-adapter/sysvars';
import * as artemisPromisesNs from '@selenus/artemis-kit-adapter/promises';
import { artemisPipe } from '@selenus/artemis-kit-adapter/functional';
import * as artemisAccountsNs from '@selenus/artemis-kit-adapter/accounts';
import { getEventListeners as abortListeners } from 'node:events';

const SYSVAR_NAMES = ['clock', 'epochRewards', 'epochSchedule', 'lastRestartSlot', 'recentBlockhashes', 'rent', 'slotHashes', 'slotHistory', 'stakeHistory'];
const SYSVAR_ENTRY_SIZES = { recentBlockhashes: 40, slotHashes: 40, stakeHistory: 32 };
const SYSVAR_DOUBLES = [1, 2, 0.5, -0, 5e-324, 4.94065646e-316, Infinity, -Infinity, 1.7976931348623157e308, -1];
const sysvarPart = name => name[0].toUpperCase() + name.slice(1);
const kitSysvarCodec = name => kitSysvars['getSysvar' + sysvarPart(name) + 'Codec']();
const attemptLater = async fn => { try { return { value: await fn() }; } catch (error) { return { error }; } };

/**
 * The same answer from both: equal values, or errors Kit's isSolanaError takes
 * for the same code, with equal contexts; an uncoded error is the same kind of
 * error. codeOf maps a Kit code to the one Artemis uses where they differ.
 */
function sameAsKit(label, kit, artemis, codeOf = code => code) {
    if ('value' in kit) {
        assert.ok('value' in artemis, label + ': Kit answered and Artemis threw ' + artemis.error?.message);
        assert.deepStrictEqual(artemis.value, kit.value, label);
        return;
    }
    assert.ok('error' in artemis, label + ': Kit threw ' + kit.error?.message + ' and Artemis answered');
    if (!isSolanaError(kit.error)) {
        assert.equal(artemis.error?.constructor?.name, kit.error?.constructor?.name, label + ': ' + kit.error + ' / ' + artemis.error);
        return;
    }
    const { __code: kitCode, ...kitContext } = kit.error.context, { __code: artemisCode, ...artemisContext } = artemis.error?.context ?? {};
    assert.equal(artemisCode, codeOf(kitCode), label + ': ' + artemis.error?.message);
    assert.ok(isSolanaError(artemis.error, artemisCode), label + ': Kit does not take the error for its own');
    assert.deepStrictEqual(artemisContext, kitContext, label);
}

/** Bytes a sysvar account could hold: every field random, lists of any length with bytes after them, slot history in its frame. */
function sysvarAccountBytes(name, source, count) {
    const entry = SYSVAR_ENTRY_SIZES[name];
    if (entry !== undefined) {
        const entries = count ?? (source.int(3) === 0 ? source.int(3) : source.int(name === 'recentBlockhashes' ? 151 : 513));
        const bytes = source.bytes(8 + entries * entry + (count === undefined ? source.int(9) : 0));
        new DataView(bytes.buffer).setBigUint64(0, BigInt(entries), true);
        return bytes;
    }
    if (name === 'slotHistory') {
        const bytes = source.bytes(131097), view = new DataView(bytes.buffer);
        bytes[0] = 1;
        view.setBigUint64(1, 16384n, true);
        view.setBigUint64(131081, 1048576n, true);
        return bytes;
    }
    const bytes = source.bytes(kitSysvarCodec(name).fixedSize), view = new DataView(bytes.buffer);
    if (name === 'rent') {
        // A threshold that is not a number has no one encoding; every other double is kept.
        if (source.int(2) === 0) view.setFloat64(8, SYSVAR_DOUBLES[source.int(SYSVAR_DOUBLES.length)], true);
        else if (Number.isNaN(view.getFloat64(8, true))) bytes[14] = 0;
    }
    if (name === 'epochRewards' && source.int(2) === 0) bytes[80] = source.int(2);
    return bytes;
}

test("sysvar codecs are Kit's: addresses, sizes, records and bytes, from whatever an account could hold", () => {
    for (const name of [...SYSVAR_NAMES, 'instructions']) {
        const constant = 'SYSVAR_' + name.replace(/[A-Z]/g, letter => '_' + letter).toUpperCase() + '_ADDRESS';
        assert.equal(artemisSysvarsNs.ARTEMIS_SYSVAR_ADDRESSES[name], kitSysvars[constant], constant);
    }
    assert.equal(Object.keys(artemisSysvarsNs.ARTEMIS_SYSVAR_ADDRESSES).length, Object.keys(kitSysvars).filter(key => key.endsWith('_ADDRESS')).length);
    const source = keyStream(8606);
    for (const name of SYSVAR_NAMES) {
        const kit = kitSysvarCodec(name), artemis = artemisSysvarsNs.artemisSysvarCodec(name);
        assert.equal(artemis.fixedSize, kit.fixedSize, name);
        assert.equal(artemis.maxSize, kit.maxSize, name);
        for (let round = 0; round < (name === 'slotHistory' ? 3 : 80); round++) {
            const bytes = sysvarAccountBytes(name, source), record = kit.decode(bytes);
            assert.deepStrictEqual(artemis.decode(bytes), record, name);
            // Read from inside a larger array, with the offset after the record.
            const at = 1 + source.int(6), framed = new Uint8Array(at + bytes.length + source.int(4));
            framed.set(bytes, at);
            sameAsKit(name + ' read at ' + at, attempt(() => kit.read(framed, at)), attempt(() => artemis.read(framed, at)));
            // Written back: the same bytes and size, and the same offset after a write.
            const written = kit.encode(record);
            assert.deepStrictEqual(artemis.encode(record), written, name);
            if (kit.fixedSize === undefined) assert.equal(artemis.getSizeFromValue(record), kit.getSizeFromValue(record), name);
            const kitRoom = new Uint8Array(written.length + 5), artemisRoom = new Uint8Array(written.length + 5);
            assert.equal(artemis.write(record, artemisRoom, 3), kit.write(record, kitRoom, 3), name);
            assert.deepStrictEqual(artemisRoom, kitRoom, name);
        }
    }
});

test("sysvar refusals are Kit's: at every length a record can be cut to, for each frame slot history checks, for each field an encoder refuses", () => {
    const source = keyStream(8607);
    for (const name of SYSVAR_NAMES) {
        const kit = kitSysvarCodec(name), artemis = artemisSysvarsNs.artemisSysvarCodec(name);
        // Three entries, so that each field of an entry is cut somewhere.
        const bytes = sysvarAccountBytes(name, source, 3);
        const lengths = name === 'slotHistory' ? [0, 1, 8, 9, 4096, 131080, 131081, 131088, 131096, 131098, 131200] : Array.from({ length: bytes.length + 2 }, (_, i) => i);
        for (const length of lengths) {
            const cut = new Uint8Array(length);
            cut.set(bytes.subarray(0, Math.min(length, bytes.length)));
            sameAsKit(name + ' cut to ' + length, attempt(() => kit.decode(cut)), attempt(() => artemis.decode(cut)));
            if (length > 0) sameAsKit(name + ' cut to ' + length + ' and read from 1', attempt(() => kit.read(cut, 1)), attempt(() => artemis.read(cut, 1)));
        }
    }
    const history = kitSysvarCodec('slotHistory'), artemisHistory = artemisSysvarsNs.artemisSysvarCodec('slotHistory');
    const frame = history.encode({ bits: Array.from({ length: 16384 }, (_, i) => BigInt(i) * 0x9e3779b97f4a7c15n % 2n ** 64n), nextSlot: 77n });
    const changed = (at, value) => {
        const copy = frame.slice(), view = new DataView(copy.buffer);
        if (typeof value === 'bigint') view.setBigUint64(at, value, true); else view.setUint8(at, value);
        return copy;
    };
    for (const [label, bytes] of [['tag 0', changed(0, 0)], ['tag 2', changed(0, 2)], ['16,383 words', changed(1, 16383n)], ['16,385 words', changed(1, 16385n)],
        ['no bits', changed(131081, 0n)], ['one bit more', changed(131081, 1048577n)], ['the next slot at the top', changed(131089, 2n ** 64n - 1n)], ['the next slot at 0', changed(131089, 0n)]]) {
        sameAsKit('slot history with ' + label, attempt(() => history.decode(bytes)), attempt(() => artemisHistory.decode(bytes)));
    }

    const hash = '7yCfKTaamnrmkAfefSgsonQ6rtwCfVaxQJircWb9K4Qj';
    const values = {
        clock: { slot: 1n, epochStartTimestamp: -2n, epoch: 3n, leaderScheduleEpoch: 4n, unixTimestamp: 5n },
        epochRewards: { distributionStartingBlockHeight: 1n, numPartitions: 2n, parentBlockhash: hash, totalPoints: 3n, totalRewards: 4n, distributedRewards: 5n, active: true },
        epochSchedule: { slotsPerEpoch: 432000n, leaderScheduleSlotOffset: 432000n, warmup: false, firstNormalEpoch: 0n, firstNormalSlot: 0n },
        rent: { lamportsPerByteYear: 3480n, exemptionThreshold: 2, burnPercent: 50 }
    };
    // What one side takes the other takes, and what one refuses the other refuses with the same code and context.
    const tried = [
        ['clock', { ...values.clock, slot: -1n }], ['clock', { ...values.clock, slot: 2n ** 64n }], ['clock', { ...values.clock, unixTimestamp: 2n ** 63n }],
        ['clock', { ...values.clock, unixTimestamp: -(2n ** 63n) - 1n }], ['clock', { ...values.clock, slot: 1.5 }], ['clock', { ...values.clock, slot: '5' }],
        ['clock', { ...values.clock, slot: undefined }], ['clock', { epoch: 1n }], ['clock', { ...values.clock, slot: NaN }], ['clock', { ...values.clock, slot: Infinity }],
        ['clock', { ...values.clock, slot: 2 ** 64 }], ['clock', { ...values.clock, slot: -0 }], ['clock', { ...values.clock, slot: 5 }],
        ['rent', { ...values.rent, burnPercent: 256 }], ['rent', { ...values.rent, burnPercent: -1 }], ['rent', { ...values.rent, burnPercent: 1.5 }], ['rent', { ...values.rent, burnPercent: 101 }],
        ['rent', { ...values.rent, lamportsPerByteYear: 5 }], ['rent', { ...values.rent, lamportsPerByteYear: -1n }], ['rent', { ...values.rent, exemptionThreshold: '2' }],
        ['rent', { ...values.rent, exemptionThreshold: 2n }], ['rent', { ...values.rent, exemptionThreshold: -0 }],
        ['epochRewards', { ...values.epochRewards, totalPoints: 2n ** 128n }], ['epochRewards', { ...values.epochRewards, totalPoints: -1n }],
        ['epochRewards', { ...values.epochRewards, active: 1 }], ['epochRewards', { ...values.epochRewards, active: 'yes' }], ['epochRewards', { ...values.epochRewards, totalRewards: 4 }],
        ['epochSchedule', { ...values.epochSchedule, warmup: 1 }], ['epochSchedule', { ...values.epochSchedule, warmup: undefined }],
        ['lastRestartSlot', { lastRestartSlot: -5n }], ['lastRestartSlot', {}], ['lastRestartSlot', null],
        ['slotHashes', [{ slot: -1n, hash }]], ['slotHashes', [null]], ['slotHashes', 'not a list'], ['slotHashes', []],
        ['recentBlockhashes', [{ blockhash: hash, feeCalculator: { lamportsPerSignature: 5 } }]],
        ['stakeHistory', [{ epoch: 1n, stakeHistory: { effective: 1, activating: 2n, deactivating: 3n } }]],
        ['slotHistory', { bits: [0n, 0n], nextSlot: 1n }], ['slotHistory', { bits: new Array(16385).fill(0n), nextSlot: 1n }], ['slotHistory', { bits: new Array(16384).fill(-1n), nextSlot: 1n }]
    ];
    for (const [name, value] of tried) {
        const label = name + ' given ' + JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v + 'n' : v)?.slice(0, 100);
        sameAsKit(label, attempt(() => kitSysvarCodec(name).encode(value)), attempt(() => artemisSysvarsNs.artemisSysvarCodec(name).encode(value)));
    }
    // A blockhash Kit 8.6.0 cannot encode is refused with the address codes, although Kit names 4 and 5 as
    // the blockhash codes, and has used them since. Artemis uses those; the rest of the context is the same.
    assert.equal(kitGaps.SOLANA_ERROR__BLOCKHASH_STRING_LENGTH_OUT_OF_RANGE, 4);
    assert.equal(kitGaps.SOLANA_ERROR__INVALID_BLOCKHASH_BYTE_LENGTH, 5);
    const blockhashCodes = new Map([[kitGaps.SOLANA_ERROR__ADDRESSES__STRING_LENGTH_OUT_OF_RANGE, 4], [kitGaps.SOLANA_ERROR__ADDRESSES__INVALID_BYTE_LENGTH, 5]]);
    let renumbered = 0;
    const blockhashes = ['', 'notbase58!', 'z'.repeat(44), '0'.repeat(32), '1'.repeat(45), '1'.repeat(31), hash.slice(1), hash + '1'];
    const encodings = [
        [hashText => kitSysvarCodec('epochRewards').encode({ ...values.epochRewards, parentBlockhash: hashText }), hashText => artemisSysvarsNs.artemisSysvarCodec('epochRewards').encode({ ...values.epochRewards, parentBlockhash: hashText })],
        [hashText => kitSysvarCodec('slotHashes').encode([{ slot: 1n, hash: hashText }]), hashText => artemisSysvarsNs.artemisSysvarCodec('slotHashes').encode([{ slot: 1n, hash: hashText }])],
        [hashText => kitSysvarCodec('recentBlockhashes').encode([{ blockhash: hashText, feeCalculator: { lamportsPerSignature: 0n } }]), hashText => artemisSysvarsNs.artemisSysvarCodec('recentBlockhashes').encode([{ blockhash: hashText, feeCalculator: { lamportsPerSignature: 0n } }])]
    ];
    for (const [kitEncode, artemisEncode] of encodings) {
        for (const hashText of blockhashes) {
            const kit = attempt(() => kitEncode(hashText));
            if (blockhashCodes.has(kit.error?.context?.__code)) renumbered++;
            sameAsKit('a blockhash of ' + JSON.stringify(hashText), kit, attempt(() => artemisEncode(hashText)), code => blockhashCodes.get(code) ?? code);
        }
    }
    // Six of the eight texts in each of the three places: an invalid character is a base58 refusal on both sides,
    // and a hash one digit short still holds 32 bytes.
    assert.equal(renumbered, 18);
});

test("the sysvar fetchers send what Kit's send and answer what Kit's answer, and the readers find what Kit's lists hold", async () => {
    const source = keyStream(8608), slot = 534355293n, SYSVAR_OWNER = 'Sysvar1111111111111111111111111111111111111';
    const word = () => new DataView(source.bytes(8).buffer).getBigUint64(0, true);
    const hashOf = () => encodeArtemisAddress(source.bytes(32));
    // A cluster's sysvars as the runtime keeps them: the lists newest first, slot hashes with slots skipped.
    const slotHashes = [], skipped = [];
    for (let at = slot - 1n; slotHashes.length < 512; at--) {
        if (source.int(10) === 0) skipped.push(at);
        else slotHashes.push({ slot: at, hash: hashOf() });
    }
    const records = {
        clock: { slot, epochStartTimestamp: 1765900000n, epoch: 1236n, leaderScheduleEpoch: 1237n, unixTimestamp: 1766070000n },
        epochRewards: kitSysvarCodec('epochRewards').decode(sysvarAccountBytes('epochRewards', source)),
        epochSchedule: { slotsPerEpoch: 432000n, leaderScheduleSlotOffset: 432000n, warmup: false, firstNormalEpoch: 0n, firstNormalSlot: 0n },
        lastRestartSlot: { lastRestartSlot: slot - 900000n },
        recentBlockhashes: Array.from({ length: 150 }, () => ({ blockhash: hashOf(), feeCalculator: { lamportsPerSignature: 5000n } })),
        rent: { lamportsPerByteYear: 2575n, exemptionThreshold: 1, burnPercent: 50 },
        slotHashes,
        slotHistory: { bits: Array.from({ length: 16384 }, word), nextSlot: slot + 1n },
        stakeHistory: Array.from({ length: 512 }, (_, i) => ({ epoch: 1235n - BigInt(i), stakeHistory: { effective: word() >> 4n, activating: word() >> 20n, deactivating: word() >> 20n } }))
    };
    const store = new Map(SYSVAR_NAMES.map(name => [artemisSysvarsNs.ARTEMIS_SYSVAR_ADDRESSES[name], kitSysvarCodec(name).encode(records[name])]));
    const nameAt = new Map(SYSVAR_NAMES.map(name => [artemisSysvarsNs.ARTEMIS_SYSVAR_ADDRESSES[name], name]));
    // What a node parses a sysvar into (Agave's SysvarAccountType): a list for slot hashes, stake history and recent
    // blockhashes, with fees as text, and a record for the others.
    const parsedInfo = {
        slotHashes: () => records.slotHashes.map(({ slot, hash }) => ({ slot, hash })),
        stakeHistory: () => records.stakeHistory.map(({ epoch, stakeHistory }) => ({ epoch, stakeHistory: { ...stakeHistory } })),
        recentBlockhashes: () => records.recentBlockhashes.map(({ blockhash, feeCalculator }) => ({ blockhash, feeCalculator: { lamportsPerSignature: String(feeCalculator.lamportsPerSignature) } })),
        rent: () => ({ lamportsPerByte: '2575' })
    };
    const requests = [];
    const answer = (key, encoding) => {
        const bytes = store.get(key), name = nameAt.get(key);
        const parsed = name in parsedInfo ? { info: parsedInfo[name](), type: name } : { info: { size: bytes.length }, type: 'sysvar' };
        return {
            data: encoding === 'jsonParsed' ? { parsed, program: 'sysvar', space: BigInt(bytes.length) } : [Buffer.from(bytes).toString('base64'), 'base64'],
            executable: false, lamports: 1009200n, owner: SYSVAR_OWNER, rentEpoch: 18446744073709551615n, space: BigInt(bytes.length)
        };
    };
    const host = { async request(body) {
        const { id, method, params } = codec.fromJson(body);
        requests.push({ method, params });
        const encoding = params[1]?.encoding;
        let value;
        if (method === 'getAccountInfo') value = store.has(params[0]) ? answer(params[0], encoding) : null;
        else if (method === 'getMultipleAccounts') value = params[0].map(key => store.has(key) ? answer(key, encoding) : null);
        else throw new Error('Unexpected ' + method);
        return codec.toJson({ jsonrpc: '2.0', id, result: { context: { slot }, value } });
    } };
    const kitRpc = createSolanaRpcFromTransport(createArtemisKitRpcTransport(host, codec)), artemisRpc = createArtemisRpc(host);
    const config = { commitment: 'confirmed', minContextSlot: 5n, note: 1 };
    for (const name of SYSVAR_NAMES) {
        const expected = await kitSysvars['fetchSysvar' + sysvarPart(name)](kitRpc, config), sent = requests.at(-1);
        assert.deepStrictEqual(expected, records[name], name);
        for (const rpc of [artemisRpc, kitRpc]) {
            assert.deepStrictEqual(await artemisSysvarsNs.fetchArtemisSysvar(rpc, name, config), expected, name);
            assert.deepStrictEqual(requests.at(-1), sent, name);
        }
    }

    // A missing sysvar, and one that does not decode.
    const clockAddress = kitSysvars.SYSVAR_CLOCK_ADDRESS, clockBytes = store.get(clockAddress);
    store.delete(clockAddress);
    const missing = await attemptLater(() => kitSysvars.fetchSysvarClock(kitRpc));
    for (const rpc of [artemisRpc, kitRpc]) sameAsKit('a missing clock', missing, await attemptLater(() => artemisSysvarsNs.fetchArtemisSysvar(rpc, 'clock')));
    store.set(clockAddress, clockBytes.subarray(0, 12));
    const short = await attemptLater(() => kitSysvars.fetchSysvarClock(kitRpc));
    for (const rpc of [artemisRpc, kitRpc]) {
        const artemisShort = await attemptLater(() => artemisSysvarsNs.fetchArtemisSysvar(rpc, 'clock'));
        sameAsKit('a clock cut short', short, artemisShort);
        // Kit 8.6.0 drops the decoder's error; here it is kept as the cause, and it is the error Kit's decoder throws.
        assert.equal(short.error.cause, undefined);
        sameAsKit('why the clock did not decode', attempt(() => kitSysvars.getSysvarClockDecoder().decode(clockBytes.subarray(0, 12))), { error: artemisShort.error.cause });
    }
    store.set(clockAddress, clockBytes);

    // Sysvar accounts as they are, in bytes or parsed by the node; the lists stay lists.
    for (const name of ['rent', 'clock', 'slotHashes', 'stakeHistory', 'recentBlockhashes']) {
        const where = artemisSysvarsNs.ARTEMIS_SYSVAR_ADDRESSES[name];
        const encoded = await kitSysvars.fetchEncodedSysvarAccount(kitRpc, where, config), parsed = await kitSysvars.fetchJsonParsedSysvarAccount(kitRpc, where, config);
        assert.equal(Array.isArray(parsed.data), Array.isArray(parsedInfo[name]?.()), name);
        for (const rpc of [artemisRpc, kitRpc]) {
            assert.deepStrictEqual(await artemisAccountsNs.fetchArtemisAccount(rpc, where, null, config), encoded, name);
            assert.deepStrictEqual(await artemisAccountsNs.fetchArtemisParsedAccount(rpc, where, config), parsed, name);
        }
    }

    // All nine in one request, of one slot.
    const all = await artemisSysvarsNs.fetchArtemisSysvars(artemisRpc, SYSVAR_NAMES, { commitment: 'finalized' });
    assert.equal(all.slot, slot);
    for (const name of SYSVAR_NAMES) assert.deepStrictEqual(all[name], records[name], name);
    assert.equal(requests.at(-1).method, 'getMultipleAccounts');
    assert.deepStrictEqual(requests.at(-1).params[0], SYSVAR_NAMES.map(name => artemisSysvarsNs.ARTEMIS_SYSVAR_ADDRESSES[name]));
    assert.equal(requests.at(-1).params[1].encoding, 'base64');

    // Read in place: each entry where Kit's list has it, and nothing where it has none.
    const readers = await artemisSysvarsNs.fetchArtemisSysvars(kitRpc, ['slotHashes', 'slotHistory', 'stakeHistory'], { inPlace: true });
    assert.equal(readers.slotHashes.length, records.slotHashes.length);
    records.slotHashes.forEach((entry, i) => {
        assert.equal(readers.slotHashes.slotAt(i), entry.slot);
        assert.equal(readers.slotHashes.hashAt(i), entry.hash);
        assert.equal(readers.slotHashes.find(entry.slot), entry.hash);
        assert.equal(readers.slotHashes.indexOf(entry.slot), i);
    });
    assert.ok(skipped.length > 30);
    for (const gap of [...skipped, slot, slot + 1n, records.slotHashes.at(-1).slot - 1n, 0n]) {
        assert.equal(readers.slotHashes.find(gap), null, String(gap));
        assert.equal(readers.slotHashes.indexOf(gap), -1, String(gap));
    }
    assert.equal(readers.stakeHistory.length, records.stakeHistory.length);
    records.stakeHistory.forEach((entry, i) => {
        assert.equal(readers.stakeHistory.epochAt(i), entry.epoch);
        assert.deepStrictEqual(readers.stakeHistory.entryAt(i), { epoch: entry.epoch, ...entry.stakeHistory });
        assert.deepStrictEqual(readers.stakeHistory.find(entry.epoch), { epoch: entry.epoch, ...entry.stakeHistory });
    });
    for (const epoch of [1236n, 1235n - 512n, 0n]) assert.equal(readers.stakeHistory.find(epoch), null, String(epoch));
    const { bits, nextSlot } = records.slotHistory, newest = nextSlot - 1n, oldest = nextSlot - 1048576n;
    const bitOf = at => (bits[Number((at % 1048576n) >> 6n)] >> (at % 64n)) & 1n;
    assert.equal(readers.slotHistory.nextSlot, nextSlot);
    assert.equal(readers.slotHistory.newest, newest);
    assert.equal(readers.slotHistory.oldest, oldest);
    for (let i = 0; i < 4000; i++) {
        const at = oldest - 8n + BigInt(source.int(1048592));
        const expected = at > newest ? 'future' : at < oldest ? 'tooOld' : bitOf(at) === 1n ? 'found' : 'notFound';
        assert.equal(readers.slotHistory.check(at), expected, String(at));
        assert.equal(readers.slotHistory.has(at), expected === 'found', String(at));
    }
});

test("a stake account's delegation is read where Kit's stake client reads it", () => {
    const source = keyStream(8609), encoder = kitStakeClient.getStakeStateV2Encoder(), decoder = kitStakeClient.getStakeStateV2Decoder();
    const word = () => new DataView(source.bytes(8).buffer).getBigUint64(0, true);
    const key = () => encodeArtemisAddress(source.bytes(32));
    const history = kitSysvarCodec('stakeHistory').decode(kitSysvarCodec('stakeHistory').encode(Array.from({ length: 80 }, (_, i) => ({
        epoch: 559n - BigInt(i), stakeHistory: { effective: 400000000000000000n + word() % 10n ** 15n, activating: word() % 10n ** 15n, deactivating: word() % 10n ** 15n }
    }))));
    const meta = () => ({ rentExemptReserve: 2282880n, authorized: { staker: key(), withdrawer: key() }, lockup: { unixTimestamp: 0n, epoch: 0n, custodian: key() } });
    const epochOf = () => [0n, 2n ** 64n - 1n, 470n + BigInt(source.int(100))][source.int(3)];
    let delegated = 0;
    for (let round = 0; round < 400; round++) {
        const activationEpoch = epochOf(), deactivationEpoch = source.int(2) === 0 ? 2n ** 64n - 1n : epochOf();
        const delegation = { voterPubkey: key(), stake: word() % 10n ** 14n, activationEpoch, deactivationEpoch, reserved: Array.from(source.bytes(8)) };
        const bytes = new Uint8Array(200);
        bytes.set(encoder.encode({ __kind: 'Stake', fields: [meta(), { delegation, creditsObserved: word() }, { bits: source.int(4) }] }));
        const read = decoder.decode(bytes).fields[1].delegation;
        const options = { epoch: 470n + BigInt(source.int(100)), history };
        const status = artemisSysvarsNs.artemisStakeActivation(bytes, options);
        // Kit's decoded delegation is taken as it is, and gives the same figures as the account's bytes.
        assert.deepStrictEqual(artemisSysvarsNs.artemisStakeActivation(read, options), status);
        assert.deepStrictEqual(artemisSysvarsNs.artemisStakeActivation(delegation, options), status);
        if (status.effective + status.activating + status.deactivating > 0n) delegated++;
    }
    assert.ok(delegated > 150, String(delegated));
    // An initialized account has delegated nothing.
    const initialized = new Uint8Array(200);
    initialized.set(encoder.encode({ __kind: 'Initialized', fields: [meta()] }));
    assert.deepStrictEqual(artemisSysvarsNs.artemisStakeActivation(initialized, { epoch: 500n, history }), { effective: 0n, activating: 0n, deactivating: 0n });
});

test("promises settle as Kit's do; an abortable promise lets go of its signal, where Kit's keeps a listener for every call", async () => {
    const outcomeOf = promise => Promise.resolve(promise).then(value => ({ value }), error => ({ error }));
    const within = (promise, ms = 25) => Promise.race([outcomeOf(promise), new Promise(resolve => setTimeout(() => resolve('pending'), ms))]);
    const never = () => new Promise(() => {});
    const reason = new Error('mine');
    const shape = result => result === 'pending' || 'value' in result ? result
        : { error: result.error === reason || typeof result.error === 'string' ? result.error : result.error.constructor.name + ' ' + result.error.name };
    const races = [
        () => [Promise.resolve(1), Promise.resolve(2)], () => [never(), Promise.resolve(2)], () => [Promise.reject(new RangeError('first')), Promise.resolve(2)],
        () => [3, Promise.resolve(2)], () => [null, never()], () => [{ then(resolve) { resolve('thenable'); } }, Promise.resolve(2)],
        () => [new Promise(resolve => setTimeout(() => resolve('slow'), 15)), new Promise(resolve => setTimeout(() => resolve('fast'), 1))],
        () => new Set([never(), Promise.resolve('from a set')]), () => (function* () { yield never(); yield Promise.resolve('from a generator'); })(),
        () => [], () => [never()], () => 5, () => null, () => undefined, () => ({ length: 2 }), () => 'ab'
    ];
    for (const [i, make] of races.entries()) {
        const kit = await within(kitGaps.safeRace(make())), artemis = await within(artemisPromisesNs.artemisSafeRace(make()));
        assert.deepStrictEqual(shape(artemis), shape(kit), 'race ' + i);
    }
    const abortable = [
        ['no signal', get => get(Promise.resolve(5))],
        ['a signal that does not abort', get => get(Promise.resolve(5), new AbortController().signal)],
        ['a signal aborted before', get => { const control = new AbortController(); control.abort(); return get(Promise.resolve(5), control.signal); }],
        ['a signal aborted before with a reason', get => { const control = new AbortController(); control.abort(reason); return get(Promise.resolve(5), control.signal); }],
        ['an abort while waiting', get => { const control = new AbortController(), pending = get(never(), control.signal); control.abort('text'); return pending; }],
        ['an abort without a reason while waiting', get => { const control = new AbortController(), pending = get(never(), control.signal); control.abort(); return pending; }],
        ['a failure, then an abort', get => { const control = new AbortController(), pending = get(Promise.reject(reason), control.signal); control.abort(); return pending; }],
        ['a value, then an abort', async get => { const control = new AbortController(), value = await get(new Promise(resolve => setTimeout(() => resolve(9), 2)), control.signal); control.abort(); return value; }],
        ['a promise that never settles', get => get(never(), new AbortController().signal)]
    ];
    for (const [label, run] of abortable) {
        const kit = await within(run(kitGaps.getAbortablePromise)), artemis = await within(run(artemisPromisesNs.getArtemisAbortablePromise));
        assert.deepStrictEqual(shape(artemis), shape(kit), label);
    }
    // A thousand calls on one signal: Kit 8.6.0 leaves a listener for each, Artemis none.
    const kitControl = new AbortController(), artemisControl = new AbortController();
    await Promise.all(Array.from({ length: 1000 }, (_, i) => kitGaps.getAbortablePromise(Promise.resolve(i), kitControl.signal)));
    await Promise.all(Array.from({ length: 1000 }, (_, i) => artemisPromisesNs.getArtemisAbortablePromise(Promise.resolve(i), artemisControl.signal)));
    await new Promise(resolve => setTimeout(resolve, 1));
    assert.equal(abortListeners(kitControl.signal, 'abort').length, 1000);
    assert.equal(abortListeners(artemisControl.signal, 'abort').length, 0);
    // One still waiting holds one listener, and an abort takes it off.
    const waiting = artemisPromisesNs.getArtemisAbortablePromise(never(), artemisControl.signal);
    assert.equal(abortListeners(artemisControl.signal, 'abort').length, 1);
    artemisControl.abort();
    await outcomeOf(waiting);
    assert.equal(abortListeners(artemisControl.signal, 'abort').length, 0);
    // A promise the caller drops reports its rejection on both sides, from a failure or from an abort. A signal with
    // only addEventListener, as a small stand-in has, gives its value on both and leaves no rejection behind.
    const unhandledDuring = async run => {
        const saved = process.listeners('unhandledRejection'), heard = [], hear = reason => heard.push(reason);
        process.removeAllListeners('unhandledRejection');
        process.on('unhandledRejection', hear);
        try {
            await run();
            for (let i = 0; i < 3; i++) await new Promise(resolve => setTimeout(resolve, 2));
        } finally {
            process.removeListener('unhandledRejection', hear);
            for (const listener of saved) process.on('unhandledRejection', listener);
        }
        return heard.map(error => error.message);
    };
    for (const [label, run, expected] of [
        ['a failure, dropped', get => { get(Promise.reject(new Error('operation failed')), new AbortController().signal); }, ['operation failed']],
        ['an abort, dropped', get => { const control = new AbortController(); get(never(), control.signal); control.abort(new Error('cancelled')); }, ['cancelled']],
        ['a signal aborted before, dropped', get => { const control = new AbortController(); control.abort(new Error('before')); get(never(), control.signal); }, ['before']],
        ['a failure, handled', async get => { await outcomeOf(get(Promise.reject(new Error('handled')), new AbortController().signal)); }, []],
        ['a signal with only addEventListener', async get => { assert.equal(await get(Promise.resolve(42), { aborted: false, addEventListener() {} }), 42); }, []],
        ['a signal that fails to remove a listener', async get => {
            assert.equal(await get(Promise.resolve(42), { aborted: false, addEventListener() {}, removeEventListener() { throw new Error('refused'); } }), 42);
        }, []]
    ]) {
        assert.deepStrictEqual(await unhandledDuring(() => run(kitGaps.getAbortablePromise)), expected, 'Kit: ' + label);
        assert.deepStrictEqual(await unhandledDuring(() => run(artemisPromisesNs.getArtemisAbortablePromise)), expected, label);
    }
    const aborted = new AbortController();
    aborted.abort();
    for (const value of [aborted.signal.reason, Object.assign(new Error('x'), { name: 'AbortError' }), new Error('AbortError'), null, undefined, 'AbortError',
        { name: 'AbortError' }, new DOMException('x', 'TimeoutError'), new DOMException('x', 'AbortError'), new TypeError('x')]) {
        assert.equal(artemisPromisesNs.isArtemisAbortError(value), kitGaps.isAbortError(value), String(value));
    }
});

// verify.sh runs this file with --expose-gc. Promise.race is measured too, so a heap that could not show a leak fails the test.
test("neither Kit's race nor Artemis's keeps the races that are over, where Promise.race keeps each", { skip: typeof gc !== 'function' }, async () => {
    const settle = async () => {
        for (let i = 0; i < 2; i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
            gc();
        }
    };
    const bytesPerRace = async (race, count) => {
        const shared = new Promise(() => {});
        for (let i = 0; i < 500; i++) await race([shared, Promise.resolve(i)]);
        await settle();
        const before = process.memoryUsage().heapUsed;
        for (let i = 0; i < count; i++) assert.equal(await race([shared, Promise.resolve(i)]), i);
        await settle();
        const after = process.memoryUsage().heapUsed;
        // The contender that never settles is still in use when the heap is read.
        assert.equal(typeof shared.then, 'function');
        return (after - before) / count;
    };
    const leaking = await bytesPerRace(list => Promise.race(list), 20000);
    assert.ok(leaking > 100, 'Promise.race keeps ' + leaking.toFixed(1) + ' bytes a race, too few for this heap to show a leak');
    for (const [label, race] of [['Kit', kitGaps.safeRace], ['Artemis', artemisPromisesNs.artemisSafeRace]]) {
        const kept = await bytesPerRace(race, 20000);
        assert.ok(kept < 50, label + "'s race keeps " + kept.toFixed(1) + ' bytes a race');
    }
});

test("pipe is Kit's pipe: the same values, the same order and receivers, the same failures", () => {
    for (let count = 0; count <= 12; count++) {
        const seen = { kit: [], artemis: [] };
        const steps = side => Array.from({ length: count }, (_, i) => function (value) { seen[side].push([i, this]); return value * 3 + i; });
        assert.equal(artemisPipe(1, ...steps('artemis')), kitGaps.pipe(1, ...steps('kit')), String(count));
        assert.deepStrictEqual(seen.artemis, seen.kit, String(count));
    }
    const failure = new Error('stop'), after = { kit: 0, artemis: 0 };
    assert.throws(() => kitGaps.pipe(1, () => { throw failure; }, () => after.kit++), error => error === failure);
    assert.throws(() => artemisPipe(1, () => { throw failure; }, () => after.artemis++), error => error === failure);
    assert.deepStrictEqual(after, { kit: 0, artemis: 0 });
    sameAsKit('a step that is not a function', attempt(() => kitGaps.pipe(1, x => x, 5)), attempt(() => artemisPipe(1, x => x, 5)));
});

test("account helpers are Kit's: parsed and base58 records, decoding, the four checks, and parsed reads", async () => {
    assert.equal(artemisAccountsNs.ARTEMIS_BASE_ACCOUNT_SIZE, kitGaps.BASE_ACCOUNT_SIZE);
    const where = '11111111111111111111111111111111', TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
    const parsedAnswers = [
        null,
        { data: { parsed: { info: { decimals: 6, supply: '1000' }, type: 'mint' }, program: 'spl-token', space: 82n }, executable: false, lamports: 1461600n, owner: TOKEN, rentEpoch: 0n, space: 82n },
        { data: { parsed: { info: { a: 1 } }, program: '', space: 1n }, executable: true, lamports: 0n, owner: where, rentEpoch: 0n, space: 1n },
        { data: { parsed: { type: 'none' }, program: 'p', space: 0n }, executable: false, lamports: 1n, owner: where, rentEpoch: 0n, space: 0n },
        { data: { parsed: { info: { parsedAccountMeta: 'own' }, type: 't' }, program: 'p', space: 0n }, executable: false, lamports: 1n, owner: where, rentEpoch: 0n, space: 0n },
        { data: { parsed: { info: { parsedAccountMeta: 'own' } }, program: '', space: 0n }, executable: false, lamports: 1n, owner: where, rentEpoch: 0n, space: 0n },
        { data: { parsed: { info: null, type: 't' }, program: 'p', space: 0n }, executable: false, lamports: 1n, owner: where },
        // The lists a node sends for slot hashes and stake history, one with entries and one without.
        { data: { parsed: { info: [{ slot: 7n, hash: '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi' }, { slot: 5n, hash: '11111111111111111111111111111111' }], type: 'slotHashes' }, program: 'sysvar', space: 20488n },
            executable: false, lamports: 143487360n, owner: 'Sysvar1111111111111111111111111111111111111', rentEpoch: 0n, space: 20488n },
        { data: { parsed: { info: [], type: 'stakeHistory' }, program: 'sysvar', space: 16392n }, executable: false, lamports: 1n, owner: where, rentEpoch: 0n, space: 16392n }
    ];
    for (const [i, answer] of parsedAnswers.entries()) {
        const kitInput = structuredClone(answer), artemisInput = structuredClone(answer);
        const kit = kitGaps.parseJsonRpcAccount(where, kitInput), artemis = artemisAccountsNs.parseArtemisParsedAccount(where, artemisInput);
        assert.deepStrictEqual(artemis, kit, 'parsed ' + i);
        assert.deepStrictEqual(Object.keys(artemis), Object.keys(kit));
        if (kit.exists) assert.equal(Array.isArray(artemis.data), Array.isArray(kit.data), 'parsed ' + i);
        assert.equal(Object.isFrozen(artemis), Object.isFrozen(kit));
        // Kit writes parsedAccountMeta into the node's answer; here the answer is left as it was.
        assert.deepStrictEqual(artemisInput, answer, 'parsed ' + i);
    }
    const base58Answers = [
        null, { data: ['3yZe7d', 'base58'], executable: false, lamports: 5n, owner: where, space: 4n }, { data: '2VfUX', executable: true, lamports: 0n, owner: where, space: 4n },
        { data: ['', 'base58'], executable: false, lamports: 1n, owner: where, space: 0n }, { data: ['1112', 'base58'], executable: false, lamports: 1n, owner: where, space: 4n },
        { data: ['0OIl', 'base58'], executable: false, lamports: 1n, owner: where, space: 0n }, { data: '3yZ+7d', executable: false, lamports: 1n, owner: where, space: 0n }
    ];
    for (const [i, answer] of base58Answers.entries()) {
        sameAsKit('base58 ' + i, attempt(() => kitGaps.parseBase58RpcAccount(where, answer)), attempt(() => artemisAccountsNs.parseArtemisBase58Account(where, answer)));
    }

    const clockCodec = kitSysvars.getSysvarClockCodec(), clockBytes = clockCodec.encode({ slot: 1n, epochStartTimestamp: 2n, epoch: 3n, leaderScheduleEpoch: 4n, unixTimestamp: 5n });
    const encoded = Object.freeze({ executable: false, lamports: 1n, programAddress: where, space: 40n, address: where, data: clockBytes, exists: true });
    const missing = Object.freeze({ address: 'missing', exists: false }), short = { ...encoded, address: 'short', data: clockBytes.subarray(0, 12) }, bare = { address: 'bare', data: clockBytes };
    for (const [label, account] of [['an account', encoded], ['a missing account', missing], ['a short account', short], ['an account without exists', bare]]) {
        for (const decoder of [clockCodec, artemisSysvarsNs.artemisSysvarCodec('clock')]) {
            const kit = attempt(() => kitGaps.decodeAccount(account, decoder)), artemis = attempt(() => artemisAccountsNs.decodeArtemisAccount(account, decoder));
            sameAsKit('decoding ' + label, kit, artemis);
            if ('value' in kit) assert.equal(Object.isFrozen(artemis.value), Object.isFrozen(kit.value), label);
        }
    }
    const decoded = kitGaps.decodeAccount(encoded, clockCodec);
    for (const [i, account] of [encoded, missing, decoded, bare, short, { ...encoded, exists: 1 }, { ...encoded, exists: 0 }].entries()) {
        sameAsKit('assertAccountExists ' + i, attempt(() => kitGaps.assertAccountExists(account)), attempt(() => artemisAccountsNs.assertArtemisAccountExists(account)));
        sameAsKit('assertAccountDecoded ' + i, attempt(() => kitGaps.assertAccountDecoded(account)), attempt(() => artemisAccountsNs.assertArtemisAccountDecoded(account)));
    }
    for (const [i, list] of [[], [encoded], [missing], [encoded, missing, decoded, { ...missing, address: 'other' }], [decoded, bare, missing, short]].entries()) {
        sameAsKit('assertAccountsExist ' + i, attempt(() => kitGaps.assertAccountsExist(list)), attempt(() => artemisAccountsNs.assertArtemisAccountsExist(list)));
        sameAsKit('assertAccountsDecoded ' + i, attempt(() => kitGaps.assertAccountsDecoded(list)), attempt(() => artemisAccountsNs.assertArtemisAccountsDecoded(list)));
    }

    // Parsed reads: one request each as Kit sends it, and the same records, parsed or in bytes.
    const keys = Array.from({ length: 60 }, (_, i) => planAddress(7000 + i));
    const answerFor = key => {
        const i = keys.indexOf(key);
        return i % 3 === 0 ? null : i % 3 === 1 ? parsedAnswers[1 + (i % 2)] : { data: [Buffer.from([i]).toString('base64'), 'base64'], executable: false, lamports: 1n, owner: where, rentEpoch: 0n, space: 1n };
    };
    const asked = [];
    const parsedHost = { async request(body) {
        const { id, method, params } = codec.fromJson(body);
        asked.push({ method, params });
        const value = method === 'getAccountInfo' ? answerFor(params[0]) : params[0].map(answerFor);
        return codec.toJson({ jsonrpc: '2.0', id, result: { context: { slot: 9n }, value } });
    } };
    const kitParsedRpc = createSolanaRpcFromTransport(createArtemisKitRpcTransport(parsedHost, codec)), artemisParsedRpc = createArtemisRpc(parsedHost);
    for (const [i, key] of keys.slice(0, 6).entries()) {
        const expected = await kitGaps.fetchJsonParsedAccount(kitParsedRpc, key, { commitment: 'confirmed' }), sent = asked.at(-1);
        for (const rpc of [artemisParsedRpc, kitParsedRpc]) {
            assert.deepStrictEqual(await artemisAccountsNs.fetchArtemisParsedAccount(rpc, key, { commitment: 'confirmed' }), expected, 'parsed read ' + i);
            assert.deepStrictEqual(asked.at(-1), sent, 'parsed read ' + i);
        }
    }
    const expected = await kitGaps.fetchJsonParsedAccounts(kitParsedRpc, keys, { commitment: 'confirmed' }), sent = asked.at(-1);
    for (const rpc of [artemisParsedRpc, kitParsedRpc]) {
        const list = await artemisAccountsNs.fetchArtemisParsedAccounts(rpc, keys, { commitment: 'confirmed' });
        assert.deepStrictEqual(list, expected);
        // An ordinary array, as Kit's, of records frozen as Kit's are.
        assert.equal(Object.isFrozen(list), Object.isFrozen(expected));
        assert.deepStrictEqual(list.map(Object.isFrozen), expected.map(Object.isFrozen));
        assert.deepStrictEqual(asked.at(-1), sent);
    }
    // Past 100 accounts Kit still sends one request, which a node refuses; here they go in requests of 100 and come back in order.
    const many = Array.from({ length: 250 }, (_, i) => keys[(i * 7) % keys.length]), before = asked.length;
    const kitMany = await kitGaps.fetchJsonParsedAccounts(kitParsedRpc, many);
    assert.equal(asked.length - before, 1);
    assert.deepStrictEqual(await artemisAccountsNs.fetchArtemisParsedAccounts(artemisParsedRpc, many), kitMany);
    assert.deepStrictEqual(asked.slice(before + 1).map(request => request.params[0].length), [100, 100, 50]);
});

test('devnet sysvars are of one slot and read alike here and by Kit; the rent minimum and the epoch arithmetic are the node\'s', { skip: !live }, async () => {
    const endpoint = process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com';
    const kit = createSolanaRpc(endpoint), artemis = createArtemisRpc(endpoint);
    const all = await artemisSysvarsNs.fetchArtemisSysvars(artemis, ['clock', 'epochRewards', 'epochSchedule', 'lastRestartSlot', 'rent', 'slotHashes', 'stakeHistory'], { commitment: 'finalized' });
    // The clock is of the slot the node read at, slot hashes begin with its parent, and stake history ends with the epoch before.
    assert.equal(all.clock.slot, all.slot);
    assert.ok(all.slotHashes[0].slot < all.slot);
    assert.equal(all.stakeHistory[0].epoch, all.clock.epoch - 1n);
    // What does not change from slot to slot is what Kit reads.
    for (const name of ['rent', 'epochSchedule', 'lastRestartSlot']) {
        assert.deepStrictEqual(await kitSysvars['fetchSysvar' + sysvarPart(name)](kit, { commitment: 'finalized' }), all[name], name);
    }
    // The rent-exempt minimum worked out here is the node's answer, without asking it.
    for (const space of [0, 1, 128, 165, 200, 3000, 10485760]) {
        assert.equal(artemisSysvarsNs.artemisRentExemptMinimum(all.rent, space), await kit.getMinimumBalanceForRentExemption(BigInt(space)).send(), 'space ' + space);
    }
    // The cluster's schedule from getEpochSchedule, not the sysvar's, puts the clock in its epoch.
    const schedule = artemisSysvarsNs.artemisEpochSchedule(await kit.getEpochSchedule().send());
    assert.equal(schedule.getEpoch(all.clock.slot), all.clock.epoch);
    const info = await kit.getEpochInfo({ commitment: 'finalized' }).send();
    assert.deepStrictEqual(schedule.getEpochAndSlotIndex(info.absoluteSlot), [info.epoch, info.slotIndex]);
    assert.equal(schedule.getSlotsInEpoch(info.epoch), info.slotsInEpoch);
    // Slot history holds the bank's own slot and its parent, and none of the slots skipped between them.
    const readers = await artemisSysvarsNs.fetchArtemisSysvars(artemis, ['slotHistory', 'slotHashes'], { commitment: 'finalized', inPlace: true });
    const parent = readers.slotHashes.slotAt(0);
    assert.equal(readers.slotHistory.check(readers.slot), 'found');
    assert.equal(readers.slotHistory.check(parent), 'found');
    for (let skipped = parent + 1n; skipped < readers.slot; skipped++) assert.equal(readers.slotHistory.check(skipped), 'notFound', String(skipped));
    assert.equal(readers.slotHistory.check(readers.slot + 1n), 'future');
    assert.equal(readers.slotHistory.check(readers.slotHistory.oldest - 1n), 'tooOld');
});

test('devnet stake accounts delegated to a validator add up, to the lamport, to the stake getVoteAccounts reports for it', { skip: !live, timeout: 300000 }, async t => {
    const endpoint = process.env.ARTEMIS_DEVNET_RPC || 'https://api.devnet.solana.com';
    const kit = createSolanaRpc(endpoint), artemis = createArtemisRpc(endpoint);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const { epoch } = await kit.getEpochInfo({ commitment: 'finalized' }).send();
    const { current } = await kit.getVoteAccounts({ commitment: 'finalized' }).send();
    // The public node answers getProgramAccounts on the stake program for validators with few delegations,
    // spaced out; it refuses larger ones, and calls close together, with 429.
    const ranked = current.filter(vote => vote.activatedStake > 0n).sort((a, b) => (a.activatedStake < b.activatedStake ? -1 : a.activatedStake > b.activatedStake ? 1 : 0));
    // What the node's limits refuse, or an account closed between the scan and the read, says nothing of the sums:
    // that validator is passed over. Anything else is a failure.
    const refused = error => error?.status === 429 || error?.context?.statusCode === 429 || error?.context?.__code === -32429 ||
        /\b429\b|too many requests|rate limit/i.test(String(error?.message));
    const closed = error => error?.context?.__code === errorsNs.ARTEMIS_SOLANA_ERROR_CODES.ACCOUNTS__ONE_OR_MORE_ACCOUNTS_NOT_FOUND;
    // Two validators at least, and eight stake accounts among them, with no attempt begun past the last 70 seconds.
    const started = Date.now(), lastStart = 230000;
    let matched = 0, accounts = 0, asked = 0, passedOver = 0;
    for (const vote of ranked.slice(0, 8)) {
        if (matched >= 2 && accounts >= 8) break;
        if (asked++ > 0) await pause(25000);
        if (Date.now() - started > lastStart) break;
        let delegated, activations;
        try {
            delegated = await kit.getProgramAccounts(address('Stake11111111111111111111111111111111111111'), {
                commitment: 'finalized', encoding: 'base64', dataSlice: { offset: 0, length: 0 },
                filters: [{ dataSize: 200n }, { memcmp: { offset: 124n, bytes: vote.votePubkey, encoding: 'base58' } }]
            }).send();
            activations = await artemisSysvarsNs.fetchArtemisStakeActivations(artemis, delegated.map(entry => entry.pubkey), { commitment: 'finalized' });
        } catch (error) {
            if (!refused(error) && !closed(error)) throw error;
            t.diagnostic(vote.votePubkey + ': ' + error.message);
            passedOver++;
            continue;
        }
        if (activations.epoch !== epoch) {
            t.skip('an epoch began during the check');
            return;
        }
        const effective = activations.activations.reduce((sum, entry) => sum + entry.effective, 0n);
        assert.equal(effective, vote.activatedStake, vote.votePubkey);
        matched++;
        accounts += delegated.length;
    }
    t.diagnostic(matched + ' validators, ' + accounts + ' stake accounts, ' + passedOver + ' passed over');
    if (matched < 2 && (passedOver > 0 || Date.now() - started > lastStart)) {
        t.skip('the node refused too many requests to check two validators: ' + matched);
        return;
    }
    assert.ok(matched >= 2, 'too few validators could be read: ' + matched);
});

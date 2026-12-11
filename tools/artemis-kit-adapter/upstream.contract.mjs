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

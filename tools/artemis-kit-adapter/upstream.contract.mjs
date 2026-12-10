import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { address, createSolanaRpc, createSolanaRpcFromTransport, isSolanaError, SOLANA_ERROR__JSON_RPC__METHOD_NOT_FOUND } from '@solana/kit';
import { createArtemisKitRpcTransport, createArtemisFetchRpcHost, ArtemisKitRpcProtocolError } from '@selenus/artemis-kit-adapter/rpc';
import { artemisRpcJsonCodec as codec } from '@selenus/artemis-kit-adapter/json';
import { createArtemisNativeRpcHost } from './native-raw-rpc.cjs';

const account = address('11111111111111111111111111111111');
const maximum = 18446744073709551615n;
const floor = 9007199254740993n;
const balance = { context: { slot: floor }, value: maximum };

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

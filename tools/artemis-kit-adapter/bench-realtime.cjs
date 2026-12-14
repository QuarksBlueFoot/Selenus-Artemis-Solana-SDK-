'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { performance } = require('node:perf_hooks');
const { createArtemisSubscriptionPool, createArtemisKitSubscriptionsTransport, openArtemisWebSocketHost } = require('./realtime-core.js');
const { artemisRpcJsonCodec } = require('./rpc-json.js');

if (process.argv[2] !== '--kit' || !process.argv[3]) throw new Error('Expected --kit <installed fixture directory>');
const load = createRequire(resolve(process.argv[3], 'package.json'));
const kit = load('@solana/kit');
const { WebSocketServer } = load('ws');
const frames = 1024;
const batch = 32;
const rounds = 9;
const address = kit.address('11111111111111111111111111111111');
const accountOptions = { encoding: 'base64', commitment: 'confirmed' };
const fixtures = [
    {
        name: 'slot', params: [],
        subscribe: rpc => rpc.slotNotifications(),
        result: slot => ({ slot, parent: slot - 1, root: 1 }),
        validate: (value, slot) => assert.equal(value.slot, slot)
    },
    {
        name: 'account', params: [address, accountOptions],
        subscribe: rpc => rpc.accountNotifications(address, accountOptions),
        result: slot => ({
            context: { slot },
            value: { lamports: slot, data: ['AQID'.repeat(128), 'base64'], owner: address,
                executable: false, rentEpoch: 1, space: 384 }
        }),
        validate(value, slot) {
            assert.equal(value.context.slot, slot);
            assert.equal(value.value.lamports, slot);
            assert.equal(value.value.data[0].length, 512);
        }
    }
];

async function openClient(mode, consumers, fixture, messages) {
    const method = fixture.name + 'Subscribe';
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
    await once(server, 'listening');
    const url = 'ws://127.0.0.1:' + server.address().port;
    let peer;
    let registrations = 0;
    server.on('connection', socket => {
        socket.on('message', data => {
            const request = JSON.parse(data);
            if (request.method === method) {
                peer = socket;
                registrations++;
            }
            if (request.id !== undefined) {
                const result = request.method === method ? 7 : true;
                socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }));
            }
        });
    });

    const controllers = Array.from({ length: consumers }, () => new AbortController());
    const pool = createArtemisSubscriptionPool(
        signal => openArtemisWebSocketHost(new WebSocket(url), signal), artemisRpcJsonCodec
    );
    async function close() {
        for (const controller of controllers) controller.abort();
        await new Promise(resolve => setImmediate(resolve));
        pool.close();
        for (const socket of server.clients) socket.terminate();
        server.close();
    }
    try {
        const rpc = mode === 'kit' ? kit.createSolanaRpcSubscriptions(url) :
            kit.createSolanaRpcSubscriptionsFromTransport(createArtemisKitSubscriptionsTransport(pool));
        const readers = await Promise.all(controllers.map(async ({ signal }) => {
            if (mode === 'core' || mode === 'batch') {
                const lease = pool.subscribe(method, fixture.params, { signal });
                await lease.ready();
                return lease;
            }
            const iterable = await fixture.subscribe(rpc).subscribe({ abortSignal: signal });
            return iterable[Symbol.asyncIterator]();
        }));
        assert.equal(registrations, 1);
        async function measure() {
            const start = performance.now();
            for (let offset = 0; offset < frames; offset += batch) {
                const reads = readers.map(async reader => {
                    if (mode === 'batch') {
                        let i = offset;
                        while (i < offset + batch) {
                            const values = await reader.readMany(offset + batch - i);
                            assert.ok(values.length > 0);
                            for (const value of values) fixture.validate(value, BigInt(i++ + 2));
                        }
                        return;
                    }
                    for (let i = offset; i < offset + batch; i++) {
                        const step = await reader.next();
                        fixture.validate(step.value, BigInt(i + 2));
                    }
                });
                for (let i = offset; i < offset + batch; i++) peer.send(messages[i]);
                await Promise.all(reads);
            }
            return performance.now() - start;
        }
        return { mode, measure, close };
    } catch (error) {
        await close();
        throw error;
    }
}

async function benchmark(consumers, fixture) {
    const messages = Array.from({ length: frames }, (_, i) => JSON.stringify({
        jsonrpc: '2.0', method: fixture.name + 'Notification',
        params: { subscription: 7, result: fixture.result(i + 2) }
    }));
    const clients = [];
    const samples = new Map();
    try {
        for (const mode of ['kit', 'core', 'adapter', 'batch']) {
            clients.push(await openClient(mode, consumers, fixture, messages));
            samples.set(mode, []);
        }
        for (let round = 0; round < rounds + 3; round++) {
            for (let i = 0; i < clients.length; i++) {
                const client = clients[(round + i) % clients.length];
                const elapsed = await client.measure();
                if (round >= 3) samples.get(client.mode).push(elapsed);
            }
        }
        const measurements = Array.from(samples, ([mode, samplesMs]) => ({
            mode, medianMs: [...samplesMs].sort((a, b) => a - b)[Math.floor(rounds / 2)], samplesMs
        }));
        return { fixture: fixture.name, consumers, deliveries: consumers * frames, measurements };
    } finally {
        await Promise.all(clients.map(client => client.close()));
    }
}

async function main() {
    const results = [];
    for (const fixture of fixtures) {
        for (const consumers of [1, 16, 64, 256]) results.push(await benchmark(consumers, fixture));
    }
    console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
        frames, batch, rounds, results }, null, 2));
}

const deadline = setTimeout(() => { throw new Error('Loopback benchmark timed out'); }, 300000);
main().finally(() => clearTimeout(deadline));

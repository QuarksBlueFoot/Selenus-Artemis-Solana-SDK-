'use strict';
// Keys, signatures and derived addresses against Kit 8.6.0, which reaches
// Ed25519 and SHA-256 through the platform's WebCrypto. Kit's calls are
// asynchronous and are awaited one at a time; Artemis calls return at once.
// Prints samples; it is not a CI gate.
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { cpus, platform, arch } = require('node:os');
const keys = require('./keys-core.js');
const signers = require('./signers-core.js');
const wire = require('./kit-transaction-core.js');
const { decodeArtemisAddress, encodeArtemisAddress } = require('./address-core.js');

let kit = null;
for (let i = 2; i < process.argv.length; i += 2) {
    const path = process.argv[i + 1];
    if (process.argv[i] !== '--kit' || !path) throw new Error('Expected --kit <installed fixture directory>');
    kit = createRequire(resolve(path, 'package.json'))('@solana/kit');
}

let state = 0x5eed01;
const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
const bytes = n => Uint8Array.from({ length: n }, next);
const rounds = 15;
const median = samples => [...samples].sort((a, b) => a - b)[samples.length >> 1];
function time(fn, iterations) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) fn();
    return (performance.now() - start) * 1000 / iterations;
}
async function timeAsync(fn, iterations) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) await fn();
    return (performance.now() - start) * 1000 / iterations;
}

async function main() {
    const seed = bytes(32), pair = keys.createArtemisKeyPair(seed, { extractable: true }), secret = pair.secretKey();
    const short = bytes(200), long = bytes(1200), shortSignature = pair.sign(short);
    const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', ASSOCIATED = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
    const mints = Array.from({ length: 64 }, () => bytes(32)), seeds = [decodeArtemisAddress(pair.address), decodeArtemisAddress(TOKEN), mints[0]];
    let turn = 0;
    const nextSeeds = () => { seeds[2] = mints[turn++ & 63]; return seeds; };
    const signer = signers.createArtemisKeyPairSigner(pair);
    const message = payer => ({ version: 0, feePayer: payer, lifetimeConstraint: { blockhash: encodeArtemisAddress(bytes(32)), lastValidBlockHeight: 1000n },
        instructions: [{ programAddress: '11111111111111111111111111111111', data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0),
            accounts: [{ address: payer.address, role: 3, signer: payer }, { address: encodeArtemisAddress(mints[1]), role: 1 }] }] });
    const ownMessage = message(signer);
    // A verifier used past the point where its table is completed.
    const verifier = keys.createArtemisVerifier(pair.address);
    for (let i = 0; i < 8; i++) assert.equal(verifier.verify(shortSignature, short), true);

    const list = [
        ['key pair from a 32-byte seed', [['artemis', () => keys.createArtemisKeyPair(seed)]]],
        ['signer from a 64-byte secret key', [['artemis', () => signers.createArtemisKeyPairSigner(secret)]]],
        ['sign 200 bytes', [['artemis', () => pair.sign(short)]]],
        ['sign 1200 bytes', [['artemis', () => pair.sign(long)]]],
        ['verify 200 bytes', [['artemis', () => keys.verifyArtemisSignature(pair.address, shortSignature, short)]]],
        ['find an associated token address', [['artemis', () => keys.findArtemisProgramAddress({ programAddress: ASSOCIATED, seeds: nextSeeds() })]]],
        ['compile and sign a transfer message', [['artemis', () => signers.signArtemisKitTransaction([pair], wire.compileArtemisKitTransaction(ownMessage))],
            ['artemis-signers', () => signers.signArtemisKitTransactionMessage(ownMessage), true]]],
        // Kit verifies with an imported key, so its side of the first row below is the call of
        // 'verify 200 bytes' again; the other two start from the address on both sides.
        ['verify 200 bytes, key prepared', [['artemis', () => verifier.verify(shortSignature, short)]]],
        ['verify 200 bytes once, from an address', [['artemis', () => keys.verifyArtemisSignature(pair.address, shortSignature, short)],
            ['artemis-verifier', () => keys.createArtemisVerifier(pair.address).verify(shortSignature, short)]]],
        ['verify 20 signatures of one key, from its address', [['artemis', () => {
            const fresh = keys.createArtemisVerifier(pair.address);
            let all = true;
            for (let i = 0; i < 20; i++) all = fresh.verify(shortSignature, short) && all;
            return all;
        }]]]
    ];
    if (kit) {
        const kitPair = await kit.createKeyPairFromPrivateKeyBytes(seed), kitSigner = await kit.createKeyPairSignerFromPrivateKeyBytes(seed);
        const kitMessage = { ...ownMessage, feePayer: kitSigner, instructions: [{ ...ownMessage.instructions[0],
            accounts: [{ ...ownMessage.instructions[0].accounts[0], signer: kitSigner }, ownMessage.instructions[0].accounts[1]] }] };
        // Both sides must produce the same results before anything is timed.
        assert.equal(await kit.getAddressFromPublicKey(kitPair.publicKey), pair.address);
        assert.deepEqual(await kit.signBytes(kitPair.privateKey, long), pair.sign(long));
        assert.equal(await kit.verifySignature(kitPair.publicKey, shortSignature, short), true);
        assert.deepEqual(await kit.getProgramDerivedAddress({ programAddress: ASSOCIATED, seeds }), [...keys.findArtemisProgramAddress({ programAddress: ASSOCIATED, seeds })]);
        const encoder = kit.getTransactionEncoder();
        assert.deepEqual(new Uint8Array(encoder.encode(await kit.signTransactionMessageWithSigners(kitMessage))),
            wire.encodeArtemisKitTransaction(await signers.signArtemisKitTransactionMessage(ownMessage)));
        list[0][1].push(['kit', () => kit.createKeyPairFromPrivateKeyBytes(seed), true]);
        list[1][1].push(['kit', () => kit.createKeyPairSignerFromBytes(secret), true]);
        list[2][1].push(['kit', () => kit.signBytes(kitPair.privateKey, short), true]);
        list[3][1].push(['kit', () => kit.signBytes(kitPair.privateKey, long), true]);
        list[4][1].push(['kit', () => kit.verifySignature(kitPair.publicKey, shortSignature, short), true]);
        list[5][1].push(['kit', () => kit.getProgramDerivedAddress({ programAddress: ASSOCIATED, seeds: nextSeeds() }), true]);
        list[6][1].push(['kit', () => kit.signTransactionMessageWithSigners(kitMessage), true]);
        list[7][1].push(['kit', () => kit.verifySignature(kitPair.publicKey, shortSignature, short), true]);
        assert.equal(await kit.verifySignature(await kit.getPublicKeyFromAddress(pair.address), shortSignature, short), true);
        list[8][1].push(['kit', async () => kit.verifySignature(await kit.getPublicKeyFromAddress(pair.address), shortSignature, short), true]);
        list[9][1].push(['kit', async () => {
            const imported = await kit.getPublicKeyFromAddress(pair.address);
            let all = true;
            for (let i = 0; i < 20; i++) all = await kit.verifySignature(imported, shortSignature, short) && all;
            return all;
        }, true]);
    }

    const results = [];
    for (const [operation, entries] of list) {
        const tasks = entries.map(([name, fn, awaited]) => ({ name, fn, awaited: awaited === true }));
        const run = (task, iterations) => task.awaited ? timeAsync(task.fn, iterations) : time(task.fn, iterations);
        for (const task of tasks) {
            // Size each sample to about 25 ms, whatever one call costs.
            await run(task, 500);
            task.iterations = Math.max(50, Math.min(100000, Math.round(25000 / await run(task, 500))));
            task.samples = [];
            await run(task, task.iterations);
        }
        for (let round = 0; round < rounds; round++) {
            for (const task of round % 2 === 0 ? tasks : [...tasks].reverse()) task.samples.push(await run(task, task.iterations));
        }
        results.push({ operation, measurements: tasks.map(task => ({ name: task.name, awaited: task.awaited, medianUs: median(task.samples),
            iterations: task.iterations, samplesUs: task.samples })) });
    }
    console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, platform: platform(), arch: arch(),
        cpu: cpus()[0]?.model, rounds, results }, null, 2));
}
main().catch(error => { console.error(error); process.exit(1); });

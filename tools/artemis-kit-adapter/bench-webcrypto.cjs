'use strict';
// Solana Kit's own key functions over three providers of SubtleCrypto: the
// host's, Kit's Ed25519 polyfill (@solana/webcrypto-ed25519-polyfill, which
// builds on @noble/ed25519), and Artemis. The functions timed are Kit's in
// every column; only what answers crypto.subtle changes. The host is made to
// refuse Ed25519 while the polyfill is installed, which is the only state in
// which the polyfill serves it. Prints samples; it is not a CI gate.
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { cpus, platform, arch } = require('node:os');
const { installArtemisWebCrypto } = require('./webcrypto-core.js');
const { createArtemisKeyPair } = require('./keys-core.js');

let kit = null, polyfill = null;
for (let i = 2; i < process.argv.length; i += 2) {
    const path = process.argv[i + 1];
    if (process.argv[i] !== '--kit' || !path) throw new Error('Expected --kit <installed fixture directory>');
    const load = createRequire(resolve(path, 'package.json'));
    kit = load('@solana/kit');
    try { polyfill = load('@solana/webcrypto-ed25519-polyfill'); } catch { polyfill = null; }
}
if (!kit) throw new Error('Expected --kit <installed fixture directory>');

let state = 0x5eed07;
const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
const bytes = n => Uint8Array.from({ length: n }, next);
const rounds = 11;
const median = samples => [...samples].sort((a, b) => a - b)[samples.length >> 1];
async function time(fn, iterations) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) await fn();
    return (performance.now() - start) * 1000 / iterations;
}

// ---- Providers -------------------------------------------------------------
const subtle = globalThis.crypto.subtle;
const METHODS = ['generateKey', 'importKey', 'exportKey', 'sign', 'verify', 'digest'];
const providers = [{ name: 'host', enter() {}, leave() {} }];
if (polyfill) {
    // Install the polyfill once over a host that refuses Ed25519, keep the functions it put in place, and restore the host.
    const isEd = algorithm => String(typeof algorithm === 'string' ? algorithm : algorithm?.name).toLowerCase() === 'ed25519';
    const refuse = (method, at) => function (...args) {
        if (isEd(args[at])) return Promise.reject(new DOMException('Unrecognized algorithm name', 'NotSupportedError'));
        return Reflect.apply(Object.getPrototypeOf(subtle)[method], subtle, args);
    };
    subtle.generateKey = refuse('generateKey', 0);
    subtle.importKey = refuse('importKey', 2);
    polyfill.install();
    const installed = Object.fromEntries(METHODS.filter(method => Object.prototype.hasOwnProperty.call(subtle, method)).map(method => [method, subtle[method]]));
    for (const method of METHODS) delete subtle[method];
    providers.push({
        name: 'kit-polyfill',
        enter() { for (const [method, fn] of Object.entries(installed)) subtle[method] = fn; },
        leave() { for (const method of METHODS) delete subtle[method]; }
    });
}
{
    let installed;
    providers.push({
        name: 'artemis',
        enter() { installed = installArtemisWebCrypto({ ed25519: 'artemis', digest: 'artemis' }); },
        leave() { installed.uninstall(); }
    });
}
async function under(provider, fn) {
    provider.enter();
    try { return await fn(); } finally { provider.leave(); }
}

async function main() {
    const seed = bytes(32), short = bytes(200);
    const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', ASSOCIATED = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
    const addresses = kit.getAddressEncoder();
    const mints = Array.from({ length: 64 }, () => bytes(32));
    // Addresses and signatures are plain data, the same under every provider. There are more of them than any provider could keep prepared.
    const strangers = Array.from({ length: 512 }, () => {
        const seed = bytes(32), pair = createArtemisKeyPair(seed);
        return [pair.address, pair.sign(short), Uint8Array.of(...seed, ...pair.publicKey)];
    });
    const operations = ['key pair from 32 private key bytes', 'key pair from a 64-byte secret key, checked, a different key each time', 'generate a key pair', 'generate a key pair signer, which needs its address', 'sign 200 bytes',
        'verify 200 bytes with a key object held', 'verify 200 bytes from an address, a different one each time', 'verify 200 bytes from one address, again and again',
        'address of a public key', 'find an associated token address',
        'sign a transfer message with its signers'];
    const tasks = operations.map(operation => ({ operation, entries: [] }));
    const answers = [];
    for (const provider of providers) {
        await under(provider, async () => {
            // Keys belong to the provider that made them, so each column makes its own.
            const pair = await kit.createKeyPairFromPrivateKeyBytes(seed, true);
            const address = await kit.getAddressFromPublicKey(pair.publicKey);
            const secret = Uint8Array.of(...seed, ...addresses.encode(address));
            const signature = await kit.signBytes(pair.privateKey, short);
            const signer = await kit.createKeyPairSignerFromPrivateKeyBytes(seed);
            const seeds = [addresses.encode(address), addresses.encode(TOKEN), mints[0]];
            let turn = 0, visit = 0, load = 0;
            const nextSeeds = () => { seeds[2] = mints[turn++ & 63]; return seeds; };
            const message = kit.pipe(kit.createTransactionMessage({ version: 0 }), m => kit.setTransactionMessageFeePayerSigner(signer, m),
                m => kit.setTransactionMessageLifetimeUsingBlockhash({ blockhash: '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi', lastValidBlockHeight: 1000n }, m),
                m => kit.appendTransactionMessageInstruction({ programAddress: '11111111111111111111111111111111', data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0),
                    accounts: [{ address: signer.address, role: 3, signer }, { address: kit.getAddressDecoder().decode(mints[1]), role: 1 }] }, m));
            answers.push(JSON.stringify([address, await kit.getAddressFromPublicKey((await kit.createKeyPairFromBytes(secret)).publicKey), Array.from(signature), await kit.verifySignature(pair.publicKey, signature, short),
                await kit.verifySignature(await kit.getPublicKeyFromAddress(address), signature, short.subarray(1)),
                await kit.verifySignature(await kit.getPublicKeyFromAddress(strangers[0][0]), strangers[0][1], short),
                await kit.verifySignature(await kit.getPublicKeyFromAddress(strangers[1][0]), strangers[0][1], short),
                await kit.getProgramDerivedAddress({ programAddress: ASSOCIATED, seeds }),
                kit.getBase64EncodedWireTransaction(await kit.signTransactionMessageWithSigners(message))]));
            const fns = [
                () => kit.createKeyPairFromPrivateKeyBytes(seed),
                () => kit.createKeyPairFromBytes(strangers[load++ & 511][2]),
                () => kit.generateKeyPair(),
                () => kit.generateKeyPairSigner(),
                () => kit.signBytes(pair.privateKey, short),
                () => kit.verifySignature(pair.publicKey, signature, short),
                async () => { const [other, signed] = strangers[visit++ & 511]; return kit.verifySignature(await kit.getPublicKeyFromAddress(other), signed, short); },
                async () => kit.verifySignature(await kit.getPublicKeyFromAddress(address), signature, short),
                () => kit.getAddressFromPublicKey(pair.publicKey),
                () => kit.getProgramDerivedAddress({ programAddress: ASSOCIATED, seeds: nextSeeds() }),
                () => kit.signTransactionMessageWithSigners(message)
            ];
            fns.forEach((fn, index) => tasks[index].entries.push({ name: provider.name, provider, fn }));
        });
    }
    // Every provider must have produced the same address, signature, answers and signed transaction.
    for (const answer of answers) assert.equal(answer, answers[0]);

    const results = [];
    for (const { operation, entries } of tasks) {
        for (const entry of entries) {
            await under(entry.provider, async () => {
                // Size each sample to about 25 ms, whatever one call costs.
                await time(entry.fn, 200);
                entry.iterations = Math.max(30, Math.min(50000, Math.round(25000 / await time(entry.fn, 200))));
                entry.samples = [];
            });
        }
        for (let round = 0; round < rounds; round++) {
            for (const entry of round % 2 === 0 ? entries : [...entries].reverse()) {
                entry.samples.push(await under(entry.provider, () => time(entry.fn, entry.iterations)));
            }
        }
        results.push({ operation, measurements: entries.map(entry => ({ name: entry.name, medianUs: median(entry.samples), iterations: entry.iterations, samplesUs: entry.samples })) });
    }
    console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, platform: platform(), arch: arch(), cpu: cpus()[0]?.model, rounds,
        unit: 'microseconds per call of a Kit function', providers: providers.map(provider => provider.name), results }, null, 2));
}
main().catch(error => { console.error(error); process.exit(1); });

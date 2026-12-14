'use strict';
// Base58 text conversion at the sizes Solana uses: a key, a signature and
// full legacy and V1 transactions. Prints samples; it is not a CI gate.
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { cpus, platform, arch } = require('node:os');
const { createArtemisTextCodec } = require('./text-core.js');

const implementations = [{name:'artemis', codec:createArtemisTextCodec('base58')}];
for (let i=2; i<process.argv.length; i+=2) {
    const path = process.argv[i+1];
    if (process.argv[i] !== '--kit' || !path) throw new Error('Expected --kit <installed fixture directory>');
    implementations.push({name:'kit', codec:createRequire(resolve(path,'package.json'))('@solana/kit').getBase58Codec()});
}
let state = 0x0b5e58;
const next = () => { state = (Math.imul(state,1664525)+1013904223)>>>0; return state>>>24; };
const fixtures = [['key',32],['signature',64],['legacy-transaction',1232],['v1-transaction',4096]];
const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const measure = (fn,iterations) => { const start=performance.now(); for(let i=0;i<iterations;i++)fn(); return (performance.now()-start)*1000/iterations; };
const results = [];
for (const [name,size] of fixtures) {
    const bytes = Uint8Array.from({length:size},()=>next()|1);
    const text = implementations[0].codec.decode(bytes);
    for (const {name:impl,codec} of implementations) {
        assert.equal(codec.decode(bytes),text,impl+' text parity');
        assert.deepEqual(Uint8Array.from(codec.encode(text)),bytes,impl+' byte parity');
    }
    for (const operation of ['bytesToText','textToBytes']) {
        const tasks = implementations.map(({name:impl,codec})=>({name:impl,samples:[],
            fn:operation==='bytesToText'?()=>codec.decode(bytes):()=>codec.encode(text)}));
        // One call sizes a sample to about 25 ms. Where a single call takes over a second, as a radix
        // conversion through bigint does on an engine that interprets, three samples of one call are taken.
        let rounds=7;
        for (const task of tasks) {
            const cold=measure(task.fn,1);
            if(cold>1e6){rounds=3;task.iterations=1;continue;}
            const warm=measure(task.fn,Math.max(2,Math.min(200,Math.round(5000/cold))));
            task.iterations=Math.max(1,Math.min(20000,Math.round(25000/warm)));
            measure(task.fn,task.iterations);
        }
        for (let round=0;round<rounds;round++) {
            for (const task of round%2===0?tasks:[...tasks].reverse()) task.samples.push(measure(task.fn,task.iterations));
        }
        results.push({fixture:name,bytes:size,operation,rounds,
            measurements:tasks.map(task=>({name:task.name,medianUs:median(task.samples),iterations:task.iterations,samplesUs:task.samples}))});
    }
}
console.log(JSON.stringify({node:process.version,v8:process.versions.v8,platform:platform(),arch:arch(),cpu:cpus()[0]?.model,results},null,2));

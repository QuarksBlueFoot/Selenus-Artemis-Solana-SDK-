'use strict';
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { cpus, platform, arch } = require('node:os');
const { parseArtemisRpcJson, stringifyArtemisRpcJson } = require('./rpc-json.js');

const implementations = [{name:'artemis', parse:parseArtemisRpcJson, encode:stringifyArtemisRpcJson}];
for (let i=2; i<process.argv.length; i+=2) {
    const path = process.argv[i+1];
    if (!path) throw new Error('Expected --baseline <codec file> or --kit <installed fixture directory>');
    if (process.argv[i] === '--baseline') {
        const baseline = require(resolve(path));
        implementations.push({name:'baseline',parse:baseline.parseArtemisRpcJson,encode:baseline.stringifyArtemisRpcJson});
    } else if (process.argv[i] === '--kit') {
        const load = createRequire(resolve(path,'package.json'));
        const kit = load('@solana/rpc-spec-types');
        implementations.push({name:'kit',parse:kit.parseJsonWithBigInts,encode:kit.stringifyJsonWithBigInts});
    } else throw new Error('Unknown argument: '+process.argv[i]);
}
const key = '11111111111111111111111111111111';
const account = i => ({data:['AQIDBA=='.repeat(24),'base64'],executable:false,lamports:9007199254740993n+BigInt(i),owner:key,rentEpoch:18446744073709551615n,space:144n});
const response = value => ({jsonrpc:'2.0',id:'42',result:{context:{slot:9007199254740993n,apiVersion:'4.4.2'},value}});
const { encodeArtemisAddress } = require('./address-core.js');
const distinctAccounts = Array.from({length:128}, (_, i) => {
    const owner = encodeArtemisAddress(new Uint8Array(32).fill(i));
    const {data, executable, lamports, rentEpoch, space} = account(i);
    data[0] = Buffer.alloc(144, i).toString('base64');
    return i % 2 ? {owner, data, lamports, executable, rentEpoch, space} : {data, executable, lamports, owner, rentEpoch, space};
});
const fixtures = [
    {name:'distinct-accounts-128',data:response(distinctAccounts),iterations:100},
    {name:'balance',data:response(18446744073709551615n),iterations:12000},
    {name:'accounts-32',data:response(Array.from({length:32},(_,i)=>account(i))),iterations:300},
    {name:'token-balances-128',data:response(Array.from({length:128},(_,i)=>({accountIndex:BigInt(i),mint:key,owner:key,uiTokenAmount:{amount:'18446744073709551615',decimals:9n,uiAmount:1.25,uiAmountString:'1.25'}}))),iterations:100},
];
const rounds=7;
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const measure=(fn,iterations)=>{const start=performance.now();for(let i=0;i<iterations;i++)fn();return (performance.now()-start)*1000/iterations;};
const results=[];
for(const {name,data,iterations} of fixtures){
    const wire=stringifyArtemisRpcJson(data);
    for(const impl of implementations){assert.deepEqual(impl.parse(wire),data,impl.name+' parse parity');assert.deepEqual(parseArtemisRpcJson(impl.encode(data)),data,impl.name+' encode parity');}
    for(const operation of ['parse','encode']){
        const tasks=implementations.map(impl=>({name:impl.name,fn:operation==='parse'?()=>impl.parse(wire):()=>impl.encode(data).charCodeAt(1),samples:[]}));
        for(const task of tasks)measure(task.fn,iterations);
        for(let round=0;round<rounds;round++){
            const order=round%2===0?tasks:[...tasks].reverse();
            for(const task of order)task.samples.push(measure(task.fn,iterations));
        }
        results.push({fixture:name,wireBytes:Buffer.byteLength(wire),operation,iterations,measurements:tasks.map(task=>({name:task.name,medianUs:median(task.samples),samplesUs:task.samples}))});
    }
}
console.log(JSON.stringify({node:process.version,v8:process.versions.v8,platform:platform(),arch:arch(),cpu:cpus()[0]?.model,rounds,results},null,2));

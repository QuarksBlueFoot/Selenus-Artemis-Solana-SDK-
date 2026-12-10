"use strict";
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { cpus, platform, arch } = require("node:os");
const { compileArtemisV1, measureArtemisV1, prepareArtemisV1 } = require("./v1-core.js");

const key = n => new Uint8Array(32).fill(n);
const meta = (publicKey,isSigner=false,isWritable=false) => ({publicKey,isSigner,isWritable});
const payer = key(1), keys = Array.from({length:32},(_,i)=>key(i+2)), program = key(100);
const cases = [
    {name:"transfer",instructions:[{programId:program,accounts:[meta(payer,true,true),meta(keys[0],false,true)],data:Uint8Array.of(2,0,0,0,1,0,0,0,0,0,0,0)}]},
    {name:"shared-24",instructions:Array.from({length:24},(_,i)=>({programId:program,accounts:[meta(payer,true,true),meta(keys[i%16],false,true),meta(keys[(i+3)%16]),meta(keys[20])],data:new Uint8Array(24).fill(i)}))}
];
const config = {computeUnitLimit:400000,loadedAccountsDataSizeLimit:67108864,priorityFeeLamports:1000n};
const lifetime = Array.from({length:64},(_,i)=>key(i+1));
const median = a => [...a].sort((a,b)=>a-b)[Math.floor(a.length/2)];
const iterations = 5000, rounds = 7;
const results = [];
for (const {name,instructions} of cases) {
    const topology = {feePayer:payer,instructions};
    const plan = prepareArtemisV1(topology);
    for (const block of lifetime) {
        const input = {...topology,recentBlockhash:block,config};
        assert.deepEqual(plan.materialize(block,config).transactionBytes,compileArtemisV1(input).transactionBytes);
        assert.deepEqual(plan.measure(config),measureArtemisV1(input));
    }
    const jobs = [
        ["prepare",()=>prepareArtemisV1(topology)],
        ["direct-measure",i=>measureArtemisV1({...topology,recentBlockhash:lifetime[i%64],config})],
        ["prepared-measure",()=>plan.measure(config)],
        ["direct-compile",i=>compileArtemisV1({...topology,recentBlockhash:lifetime[i%64],config})],
        ["prepared-materialize",i=>plan.materialize(lifetime[i%64],config)]
    ].map(([name,fn])=>({name,fn,samples:[]}));
    let sink;
    const run = job => {const start=performance.now();for(let i=0;i<iterations;i++)sink=job.fn(i);return (performance.now()-start)*1000/iterations;};
    for(const j of jobs)run(j);
    for(let r=0;r<rounds;r++)for(const j of (r%2?[...jobs].reverse():jobs))j.samples.push(run(j));
    assert.ok(sink);
    results.push({fixture:name,footprint:plan.measure(config),iterations,measurements:jobs.map(j=>({operation:j.name,medianUs:median(j.samples),samplesUs:j.samples}))});
}
console.log(JSON.stringify({node:process.version,v8:process.versions.v8,cpu:cpus()[0]?.model,platform:platform(),arch:arch(),rounds,results},null,2));

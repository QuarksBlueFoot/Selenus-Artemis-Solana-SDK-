"use strict";
const assert = require("node:assert/strict");
const {performance} = require("node:perf_hooks");
const {cpus,arch,platform} = require("node:os");
const {compileArtemisLayout:compile} = require("./binary-core.js");
const fields=Array.from({length:32},(_,i)=>["key"+i,{kind:"bytes",length:32}]);
fields.splice(16,0,["amount","u64"]);
const layout=compile({kind:"struct",fields});
const value=Object.fromEntries(fields.map(([name])=>[name,name==="amount"?18446744073709551615n:new Uint8Array(32).fill(7)]));
const raw=layout.encode(value),view=new DataView(raw.buffer,raw.byteOffset,raw.byteLength);
const jobs=[
    ["full-decode-then-field",()=>layout.decode(raw).amount],
    ["projected-field",()=>layout.readField(raw,"amount")],
    ["direct-dataview",()=>view.getBigUint64(512,true)]
].map(([name,fn])=>({name,fn,samples:[]}));
for(const j of jobs)assert.equal(j.fn(),value.amount);
const iterations=50000,rounds=7;
let sink;
const run=j=>{const start=performance.now();for(let i=0;i<iterations;i++)sink=j.fn();return (performance.now()-start)*1000/iterations;};
for(const j of jobs)run(j);
for(let i=0;i<rounds;i++)for(const j of (i%2?[...jobs].reverse():jobs))j.samples.push(run(j));
assert.equal(sink,value.amount);
const median=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];
console.log(JSON.stringify({node:process.version,v8:process.versions.v8,cpu:cpus()[0]?.model,platform:platform(),arch:arch(),fixtureBytes:raw.length,iterations,rounds,measurements:jobs.map(j=>({name:j.name,medianUs:median(j.samples),samplesUs:j.samples}))},null,2));

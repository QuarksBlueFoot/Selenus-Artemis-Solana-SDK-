"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./v1-core.js");

function inspectContracts(api){
    const {inspectArtemisV1Transaction:inspect,compileArtemisV1:compile,prepareArtemisV1:prepare,CURRENT_V1_LIMITS:limits}=api;
    const check=(v,m)=>{if(!v)throw Error(m)};
    const same=(a,b,m)=>check(a.length===b.length&&a.every((x,i)=>x===b[i]),m);
    const rejects=(fn,m)=>{let e;try{fn()}catch(x){e=x}check(e instanceof RangeError,m)};
    const key=n=>new Uint8Array(32).fill(n);
    const meta=(n,isSigner=false,isWritable=false)=>({publicKey:key(n),isSigner,isWritable});
    const config={computeUnitLimit:450,loadedAccountsDataSizeLimit:4096,priorityFeeLamports:0xffffffffffffffffn,heapSize:32768};
    const input={feePayer:key(1),recentBlockhash:key(7),config,instructions:[
        {programId:key(9),accounts:[meta(4),meta(2,true),meta(5,false,true),meta(3,true,true)],data:Uint8Array.of(7)},
        {programId:key(8),accounts:[meta(4,false,true),meta(2,true)],data:Uint8Array.of(8,9)}
    ]};
    const c=compile(input);c.signatureBytes[0]=7;c.signatureBytes[128+63]=99;
    const expected=c.transactionBytes.slice(),v=inspect(c.transactionBytes);
    check(JSON.stringify(v.footprint)===JSON.stringify(c.footprint),"Exact footprint");
    check(v.config.priorityFeeLamports===config.priorityFeeLamports,"Full u64 fee");
    check(v.config.computeUnitLimit===450&&v.config.loadedAccountsDataSizeLimit===4096&&v.config.heapSize===32768,"All resource fields");
    check(v.header.numRequiredSignatures===3&&v.header.numReadonlySigned===1&&v.header.numReadonlyUnsigned===2,"Header");
    for(let i=0;i<7;i++){same(v.getAccount(i),key([1,3,2,4,5,9,8][i]),"Account order");check(v.isSigner(i)===(i<3),"Signer role");check(v.isWritable(i)===(i<2||(i>=3&&i<5)),"Writable role");}
    same(v.getLifetime(),key(7),"Lifetime");
    check(v.getInstruction(0).programIdIndex===5,"Program index");
    same(v.getInstruction(0).accountIndexes,Uint8Array.of(3,2,4,1),"Index order");
    same(v.getInstruction(1).data,Uint8Array.of(8,9),"Instruction data");
    check(v.hasSignature(0)&&!v.hasSignature(1)&&v.hasSignature(2),"Slot presence, not validity");
    same(v.getMessageBytes(),c.messageBytes,"Exact message");
    v.validateResourceConfig();
    c.transactionBytes.fill(0);v.getTransactionBytes().fill(0);v.getAccount(0).fill(0);v.getInstruction(0).data.fill(0);v.getSignature(0).fill(0);
    same(v.getTransactionBytes(),expected,"Private snapshot");
    for(let i=0;i<expected.length;i++)rejects(()=>inspect(expected.subarray(0,i)),"Truncation "+i);
    rejects(()=>inspect(Uint8Array.of(...expected,0)),"Trailing data");
    function mutate(at,value){const x=expected.slice();x[at]=value;return x;}
    for(const [at,value] of [[0,128],[1,0],[1,13],[2,3],[3,7],[4,1],[4,2],[4,32],[7,128],[40,65],[41,65]])rejects(()=>inspect(mutate(at,value)),"Invalid header "+at);
    const duplicate=expected.slice();duplicate.set(duplicate.subarray(42,74),74);rejects(()=>inspect(duplicate),"Duplicate keys");
    const h=42+7*32+20;
    rejects(()=>inspect(mutate(h,0)),"Payer program");
    rejects(()=>inspect(mutate(h,7)),"Program out of range");
    rejects(()=>inspect(mutate(h+8,7)),"Account out of range");
    rejects(()=>inspect(mutate(h+2,255)),"Truncated payload");
    for(const fn of [()=>v.getAccount(-1),()=>v.getAccount(7),()=>v.getInstruction(2),()=>v.getSignature(3),()=>v.isSigner(1.5)])rejects(fn,"Accessor bounds");
    const badConfig=expected.slice();new DataView(badConfig.buffer).setUint32(42+7*32+8,0,true);
    const historical=inspect(badConfig);check(historical.config.computeUnitLimit===0,"Inspect failed execution config");rejects(()=>historical.validateResourceConfig(),"Reject invalid execution config explicitly");
    for(let mask=0;mask<16;mask++){
        const cfg={};if(mask&1)cfg.priorityFeeLamports=0n;if(mask&2)cfg.computeUnitLimit=0;if(mask&4)cfg.loadedAccountsDataSizeLimit=0;if(mask&8)cfg.heapSize=32768;
        const x=compile({feePayer:key(1),recentBlockhash:key(7),instructions:[],config:cfg});
        const parsed=inspect(x.transactionBytes);
        for(const name of ["priorityFeeLamports","computeUnitLimit","loadedAccountsDataSizeLimit","heapSize"])check(parsed.config[name]===cfg[name],"Absent vs zero");
        parsed.validateResourceConfig();
    }
    const many=n=>({feePayer:key(1),recentBlockhash:key(7),config,instructions:[{programId:key(200),accounts:Array.from({length:n-2},(_,i)=>meta(i+2)),data:new Uint8Array()}]});
    const p96={...limits,maxAccounts:96},p128={...limits,maxAccounts:128,maxTransactionSize:8192};
    const x96=compile({...many(96),limits:p96});
    rejects(()=>inspect(x96.transactionBytes),"96 not active by default");
    check(inspect(x96.transactionBytes,p96).footprint.accounts===96,"Explicit 96 policy");
    rejects(()=>compile({...many(97),limits:p96}),"97 exceeds explicit policy");
    const x128=compile({...many(128),limits:p128});
    rejects(()=>inspect(x128.transactionBytes,{...p128,maxTransactionSize:4096}),"Account expansion does not expand packet limit");
    rejects(()=>inspect(x128.transactionBytes,{...p128,maxAccounts:96}),"Packet expansion does not expand account limit");
    check(inspect(x128.transactionBytes,p128).footprint.accounts===128,"Explicit future policy");
    const large=compile({feePayer:key(1),recentBlockhash:key(7),config,instructions:[{programId:key(9),accounts:[],data:new Uint8Array(7998)}],limits:p128});
    check(large.transactionBytes.length===8192,"Exact proposed packet boundary");
    rejects(()=>inspect(large.transactionBytes),"Default packet limit");
    check(inspect(large.transactionBytes,p128).footprint.transactionBytes===8192,"Explicit packet policy");
    let state=0x8a31c5b7;const next=n=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return (state>>>8)%n;};
    for(let j=0;j<5000;j++){
        const instructions=Array.from({length:1+next(8)},()=>({programId:key(40+next(4)),accounts:Array.from({length:next(12)},()=>meta(2+next(12),false,!!next(2))),data:Uint8Array.from({length:next(32)},()=>next(256))}));
        const lifetime=key(next(256)),cfg={computeUnitLimit:1+next(1400000),loadedAccountsDataSizeLimit:1+next(67108864),priorityFeeLamports:BigInt(next(0x1000000))<<40n};
        const compiled=prepare({feePayer:key(1),instructions}).materialize(lifetime,cfg);
        const parsed=inspect(compiled.transactionBytes);
        check(parsed.footprint.messageBytes===compiled.messageBytes.length,"Random footprint");
        same(parsed.getLifetime(),lifetime,"Random lifetime");
        check(parsed.config.priorityFeeLamports===cfg.priorityFeeLamports,"Random fee");
        for(let i=0;i<instructions.length;i++){
            const ix=parsed.getInstruction(i),source=instructions[i];
            same(parsed.getAccount(ix.programIdIndex),source.programId,"Random program");
            check(ix.accountIndexes.length===source.accounts.length,"Random count");
            for(let k=0;k<ix.accountIndexes.length;k++)same(parsed.getAccount(ix.accountIndexes[k]),source.accounts[k].publicKey,"Random resolved key");
            same(ix.data,source.data,"Random data");
        }
        same(parsed.getTransactionBytes(),compiled.transactionBytes,"Random exact wire");
    }
    return {randomized:5000,configMasks:16,explicit96:true,explicit128:true,exact8192:true,snapshot:true,malformed:true};
}

test("V1 indexed wire inspection, exact framing, future policy and snapshot ownership",()=>{
    assert.deepEqual(inspectContracts(api),{randomized:5000,configMasks:16,explicit96:true,explicit128:true,exact8192:true,snapshot:true,malformed:true});
});

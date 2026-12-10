"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./v1-core.js");

function preparedContracts(api, reference=api){
    const {prepareArtemisV1:prepare,compileArtemisV1:compile,measureArtemisV1:measure,CURRENT_V1_LIMITS:limits}=api;
    const check=(x,m)=>{if(!x)throw Error(m)};
    const equal=(a,b,m)=>check(a===b,m);
    const eqBytes=(a,b,m)=>check(a.length===b.length&&a.every((v,i)=>v===b[i]),m);
    const eqFoot=(a,b,m)=>equal(JSON.stringify(a),JSON.stringify(b),m);
    const throws=(f,m)=>{let error;try{f()}catch(e){error=e}check(error instanceof RangeError,m)};
    const key=n=>new Uint8Array(32).fill(n);
    const meta=(publicKey,isSigner=false,isWritable=false)=>({publicKey,isSigner,isWritable});
    const config={computeUnitLimit:450,loadedAccountsDataSizeLimit:4096,priorityFeeLamports:1000n};
    const payer=key(1),account=key(2),program=key(9),payload=Uint8Array.of(17,34,51);
    const policy={...limits};
    const instructions=[{programId:program,accounts:[meta(account,false,true),meta(payer,true,true)],data:payload}];
    const stable={feePayer:payer,instructions,limits:policy};
    const plan=prepare(stable);
    check(Object.isFrozen(plan),"Plan API is frozen");
    const block=key(7);
    const expected=reference.compileArtemisV1({...stable,recentBlockhash:block,config});
    const a=plan.materialize(block,config);
    eqBytes(a.transactionBytes,expected.transactionBytes,"Exact initial prepared bytes");
    eqFoot(a.footprint,plan.measure(config),"Prepared measurement");
    a.messageBytes.fill(255);a.signatureBytes.fill(42);a.signerKeys[0].fill(33);
    payer.fill(99);account.fill(98);program.fill(97);payload.fill(96);instructions.length=0;policy.maxTransactionSize=106;
    const b=plan.materialize(block,config);
    eqBytes(b.transactionBytes,expected.transactionBytes,"Input and output mutation cannot change private segments");
    eqBytes(b.signerKeys[0],key(1),"Copied signer identity");
    check(b.signatureBytes.every(x=>x===0),"Fresh signature slots");
    check(a.transactionBytes.buffer!==b.transactionBytes.buffer,"No shared output allocation");
    block.fill(8);
    const c=plan.materialize(block,{...config,priorityFeeLamports:0xffffffffffffffffn,heapSize:65536});
    eqBytes(c.messageBytes.subarray(8,40),key(8),"Fresh lifetime");
    equal(new DataView(c.messageBytes.buffer).getUint32(4,true),31,"Variable config mask");
    equal(new DataView(c.messageBytes.buffer).getBigUint64(42+3*32,true),0xffffffffffffffffn,"Full u64 fee");
    check(c.signatureBytes.every(x=>x===0),"Fresh slots after fee and lifetime change");
    block.fill(10);
    eqBytes(c.messageBytes.subarray(8,40),key(8),"Lifetime is copied into output");
    throws(()=>plan.measure({}),"Missing resource limits");
    throws(()=>plan.measure(null),"Explicit null config");
    throws(()=>plan.materialize(new Uint8Array(31),config),"Malformed blockhash");
    const edge=prepare({feePayer:key(1),instructions:[{programId:key(9),accounts:[],data:new Uint8Array(3914)}]});
    equal(edge.measure({computeUnitLimit:1,loadedAccountsDataSizeLimit:1}).transactionBytes,4096,"Minimum config exactly fills packet");
    throws(()=>edge.measure(config),"Larger config cannot exceed policy");
    throws(()=>edge.materialize(key(7),config),"Materialization repeats policy check");
    throws(()=>prepare({feePayer:key(1),instructions:[{programId:key(9),accounts:[],data:new Uint8Array(3915)}]}),"Impossible minimum footprint rejected at preparation");
    const empty={feePayer:key(1),instructions:[]};
    const emptyPlan=prepare(empty);
    for(let mask=0;mask<16;mask++){
        const cfg={};
        if(mask&1)cfg.priorityFeeLamports=0n;
        if(mask&2)cfg.computeUnitLimit=0;
        if(mask&4)cfg.loadedAccountsDataSizeLimit=0;
        if(mask&8)cfg.heapSize=32768;
        eqBytes(emptyPlan.materialize(key(7),cfg).transactionBytes,reference.compileArtemisV1({...empty,recentBlockhash:key(7),config:cfg}).transactionBytes,"All empty-message config layouts");
    }
    let state=0x159c2ae5;
    const next=n=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return (state>>>8)%n;};
    let count=0;
    for(let i=0;i<5000;i++){
        const keys=Array.from({length:16},(_,k)=>Uint8Array.from({length:32},(_,j)=>j===0?k:next(256)));
        const topology={feePayer:keys[0],instructions:Array.from({length:1+next(8)},()=>({
            programId:keys[12+next(4)],
            accounts:Array.from({length:next(7)},()=>meta(keys[next(12)],next(5)===0,next(2)===1)),
            data:Uint8Array.from({length:next(32)},()=>next(256))
        }))};
        const plan=prepare(topology);
        for(let variant=0;variant<2;variant++){
            const lifetime=Uint8Array.from({length:32},()=>next(256));
            const cfg={computeUnitLimit:1+next(1400000),loadedAccountsDataSizeLimit:1+next(67108864)};
            if(variant) {cfg.priorityFeeLamports=(BigInt(next(0x1000000))<<40n)|BigInt(next(0x1000000));cfg.heapSize=(32+next(225))*1024;}
            const input={...topology,recentBlockhash:lifetime,config:cfg};
            const direct=compile(input),prior=reference.compileArtemisV1(input),out=plan.materialize(lifetime,cfg);
            eqBytes(direct.transactionBytes,prior.transactionBytes,"One-shot byte parity");
            eqBytes(out.transactionBytes,prior.transactionBytes,"Prepared byte parity");
            eqFoot(plan.measure(cfg),prior.footprint,"Prepared footprint parity");
            eqFoot(measure(input),prior.footprint,"Allocation-light measurement parity");
            check(out.signatureBytes.every(x=>x===0),"Fresh randomized signature slots");
            count++;
        }
    }
    return {materializations:count,allMasks:16,mutationIsolation:true,exactPacketBoundary:true};
}

test("prepared wire parity, all config masks, snapshot isolation and fresh signatures", () => {
    assert.deepEqual(preparedContracts(api), {materializations:10000,allMasks:16,mutationIsolation:true,exactPacketBoundary:true});
});

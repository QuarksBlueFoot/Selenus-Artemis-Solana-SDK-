"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./v1-core.js");

function budgetContracts(api){
    const {prepareArtemisV1WithBudget:migrate,prepareArtemisV1:prepare,compileArtemisV1:compile}=api;
    const check=(ok,msg)=>{if(!ok)throw Error(msg)};
    const eq=(a,b,msg)=>check(a===b,msg+" got "+a+" expected "+b);
    const same=(a,b,msg)=>check(a.length===b.length&&a.every((v,i)=>v===b[i]),msg);
    const rejects=(fn,msg)=>{let e;try{fn()}catch(x){e=x}check(e instanceof RangeError,msg)};
    const key=n=>new Uint8Array(32).fill(n);
    const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let programNumber=0n;for(const c of "ComputeBudget111111111111111111111111111111")programNumber=programNumber*58n+BigInt(alphabet.indexOf(c));
    const budgetKey=Uint8Array.from(programNumber.toString(16).padStart(64,"0").match(/../g),x=>parseInt(x,16));
    const ix=(kind,value)=>{
        const data=new Uint8Array(kind===3?9:5),view=new DataView(data.buffer);
        data[0]=kind;if(kind===3)view.setBigUint64(1,value,true);else view.setUint32(1,value,true);
        return {programId:budgetKey.slice(),accounts:[],data};
    };
    const app={programId:key(9),accounts:[{publicKey:key(2),isSigner:false,isWritable:true}],data:Uint8Array.of(7,8,9)};
    const payer=key(1),lifetime=key(7);
    const base={feePayer:payer,instructions:[app]};
    const input={...base,instructions:[ix(1,65536),app,ix(3,5000n),ix(2,300000),ix(4,100000)]};
    const plan=migrate(input);
    eq(plan.source.removedInstructions,4,"Removed budget count");
    eq(plan.resolveConfig().priorityFeeLamports,1500n,"Legacy price conversion");
    eq(plan.resolveConfig().computeUnitLimit,300000,"Lifted CU");
    eq(plan.resolveConfig().loadedAccountsDataSizeLimit,100000,"Lifted loaded limit");
    eq(plan.resolveConfig().heapSize,65536,"Lifted heap");
    same(plan.materialize(lifetime).transactionBytes,compile({...base,recentBlockhash:lifetime,config:{priorityFeeLamports:1500n,computeUnitLimit:300000,loadedAccountsDataSizeLimit:100000,heapSize:65536}}).transactionBytes,"Kotlin example byte parity");
    eq(plan.resolveConfig({computeUnitLimit:300001}).priorityFeeLamports,1501n,"Price recalculates on rebound CU limit");
    eq(plan.resolveConfig({priorityFeeLamports:0n}).priorityFeeLamports,0n,"Explicit total overrides inherited price");
    eq(plan.resolveConfig({computeUnitPriceMicroLamports:0n}).priorityFeeLamports,0n,"Zero price preserved");
    rejects(()=>plan.resolveConfig({priorityFeeLamports:1n,computeUnitPriceMicroLamports:1n}),"Conflicting explicit fee forms");
    rejects(()=>plan.resolveConfig({computeUnitLimit:null}),"Null CU rejected");
    rejects(()=>plan.resolveConfig({computeUnitPriceMicroLamports:1}),"Rounded numeric price rejected");
    rejects(()=>plan.resolveConfig({computeUnitLimit:1400000,computeUnitPriceMicroLamports:0xffffffffffffffffn}),"Resulting fee overflow");
    eq(plan.resolveConfig({computeUnitLimit:1,computeUnitPriceMicroLamports:0xffffffffffffffffn}).priorityFeeLamports,18446744073710n,"Full-width price with small CU");
    const noBudget=migrate(base);
    rejects(()=>noBudget.measure(),"Missing limits strict by default");
    const defaults=migrate({...base,fillDefaultLimits:true});
    eq(defaults.resolveConfig().computeUnitLimit,200000,"Opt-in default CU");
    eq(defaults.resolveConfig().loadedAccountsDataSizeLimit,67108864,"Opt-in default loaded");
    eq(migrate({...base,instructions:Array(8).fill(app),fillDefaultLimits:true}).resolveConfig().computeUnitLimit,1400000,"Default CU capped");
    rejects(()=>migrate({...base,instructions:[ix(2,1),ix(2,2),app]}),"Duplicate");
    rejects(()=>migrate({...base,instructions:[ix(2,0),app]}),"Invalid source CU");
    rejects(()=>migrate({...base,instructions:[ix(4,0),app]}),"Invalid source loaded");
    rejects(()=>migrate({...base,instructions:[ix(1,32769),app]}),"Invalid source heap");
    rejects(()=>migrate({...base,instructions:[ix(2,1400001),app]}),"Oversize source CU");
    rejects(()=>migrate({...base,instructions:[ix(4,67108865),app]}),"Oversize source loaded");
    rejects(()=>migrate({...base,instructions:[{...ix(2,1),data:Uint8Array.of(2,1)},app]}),"Wrong budget length");
    rejects(()=>migrate({...base,instructions:[{...ix(2,1),data:Uint8Array.of(0)},app]}),"Deprecated discriminator");
    rejects(()=>migrate({...base,instructions:[{...ix(2,1),accounts:app.accounts},app]}),"Unexpected budget accounts");
    rejects(()=>migrate({...base,instructions:[ix(2,1)]}),"Budget-only migration");
    rejects(()=>prepare(input),"Existing strict API continues to reject inline budget");
    const first=plan.materialize(lifetime);
    const before=first.transactionBytes.slice();
    input.instructions[0].data.fill(0);app.data.fill(255);payer.fill(123);
    first.signatureBytes.fill(99);
    same(plan.materialize(lifetime).transactionBytes,before,"Source and result mutation isolation");
    check(plan.materialize(lifetime).signatureBytes.every(x=>x===0),"Fresh unsigned output");
    let s=0x23c4f82d;
    const next=n=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return (s>>>8)%n;};
    let comparisons=0;
    for(let i=0;i<10000;i++){
        const cu=1+next(1400000),loaded=1+next(67108864),heap=(32+next(225))*1024;
        const price=(BigInt(next(0x1000000))<<24n)|BigInt(next(0x1000000));
        const body={feePayer:key(1),instructions:[{programId:key(8),accounts:[],data:Uint8Array.from({length:next(24)},()=>next(256))}]};
        const a=migrate({...body,instructions:[ix(2,cu),ix(3,price),body.instructions[0],ix(4,loaded),ix(1,heap)]});
        const newLimit=1+next(1400000);
        // Independent ceiling oracle, division and remainder instead of adding 999999.
        const product=price*BigInt(newLimit);
        const fee=product/1000000n+(product%1000000n===0n?0n:1n);
        const expected=compile({...body,recentBlockhash:lifetime,config:{computeUnitLimit:newLimit,loadedAccountsDataSizeLimit:loaded,heapSize:heap,priorityFeeLamports:fee}});
        const actual=a.materialize(lifetime,{computeUnitLimit:newLimit});
        same(actual.transactionBytes,expected.transactionBytes,"Random normalized wire equivalence");
        eq(a.measure({computeUnitLimit:newLimit}).transactionBytes,expected.footprint.transactionBytes,"Random footprint equivalence");
        comparisons++;
    }
    return {comparisons,strictRejection:true,mutationIsolation:true,referenceVector:true};
}

test("strict budget normalization, exact fee rebinding and 10,000 byte comparisons", () => {
    assert.deepEqual(budgetContracts(api), {comparisons:10000,strictRejection:true,mutationIsolation:true,referenceVector:true});
});

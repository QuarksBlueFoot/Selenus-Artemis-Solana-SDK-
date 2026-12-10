"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./legacy-core.js");

function legacyContracts(api){
    const {prepareArtemisLegacy:prepare,compileArtemisLegacy:compile,LEGACY_WIRE_LIMITS:limits}=api;
    const check=(v,m)=>{if(!v)throw Error(m)};
    const eq=(a,b,m)=>check(a===b,m+" "+a+" vs "+b);
    const same=(a,b,m)=>check(a.length===b.length&&a.every((v,i)=>v===b[i]),m);
    const reject=(fn,m)=>{let e;try{fn()}catch(x){e=x}check(e instanceof RangeError,m)};
    const key=n=>new Uint8Array(32).fill(n);
    const hex=s=>Uint8Array.from(s.match(/../g)||[],x=>parseInt(x,16));
    const meta=(publicKey,isSigner=false,isWritable=false)=>({publicKey,isSigner,isWritable});
    const payer=key(1),dest=key(2),program=key(0),life=key(7);
    const transfer={programId:program,accounts:[meta(payer,true,true),meta(dest,false,true)],data:Uint8Array.of(2,0,0,0,1,0,0,0,0,0,0,0)};
    const input={version:"legacy",feePayer:payer,instructions:[transfer],recentBlockhash:life};
    const expected=Uint8Array.from([1,0,1,3,...payer,...dest,...program,...life,1,2,2,0,1,12,...transfer.data]);
    const initial=compile(input);
    same(initial.messageBytes,expected,"Exact manual legacy transfer");
    eq(initial.footprint.transactionBytes,expected.length+65,"Signed length");
    eq(initial.transactionBytes[0],1,"Signature count");
    check(initial.signatureBytes.every(x=>x===0),"Unsigned slots");
    eq(initial.signatureBytes.length,64,"Signature slot size");
    eq(initial.messageBytes.buffer,initial.transactionBytes.buffer,"Shared output");
    const v0=compile({...input,version:0});
    same(v0.messageBytes,Uint8Array.from([128,...expected,0]),"V0 without lookup table");
    const fixturePayer=hex("79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664");
    const fixture=compile({version:"legacy",feePayer:fixturePayer,recentBlockhash:key(0),instructions:[{programId:key(4),accounts:[meta(key(3),false,true),meta(key(2),false,true)],data:Uint8Array.of(9,8,7)}]});
    const legacyHex="0100010479b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664"+"02".repeat(32)+"03".repeat(32)+"04".repeat(32)+"00".repeat(32)+"010302020103090807";
    same(fixture.messageBytes,hex(legacyHex),"Pinned Web3JsTransactionParityTest 1.98.4 fixture");
    const sig=hex("2d6f3e0ef7a807a1341f12dfb22fa672b6b8e7c7d626c8f18597e134567d6c37d86552e18df6eddde85f6a60af555afafc4962a593127c6fd46309a46e07c305");
    eq(sig.length,64,"Fixture signature width");
    fixture.signatureBytes.set(sig);
    same(fixture.transactionBytes,hex("01"+Array.from(sig,x=>x.toString(16).padStart(2,"0")).join("")+legacyHex),"Signed native fixture bytes");
    const a=key(3),b=key(4),c=key(5),d=key(6),t1=key(10),t2=key(11),t3=key(12);
    const topology={version:0,feePayer:payer,instructions:[{programId:program,accounts:[meta(a,false,true),meta(b),meta(c,false,true),meta(d),meta(payer,true,true)],data:Uint8Array.of(33)}],lookupTables:[{accountKey:t1,addresses:[a,b,payer,program]},{accountKey:t2,addresses:[b,c,d,a]},{accountKey:t3,addresses:[d]}]};
    const plan=prepare(topology),r=plan.materialize(life);
    eq(r.footprint.lookupTables,1,"Largest lookup covers all eligible accounts");
    eq(r.footprint.staticAccounts,2,"Static payer/program");
    eq(r.footprint.loadedWritable,2,"Writable loaded");
    eq(r.footprint.loadedReadonly,2,"Readonly loaded");
    const v0Expected=Uint8Array.from([128,1,0,1,2,...payer,...program,...life,1,1,5,3,4,2,5,0,1,33,1,...t2,2,1,3,2,0,2]);
    same(r.messageBytes,v0Expected,"Exact manual V0 lookup layout");
    eq(r.footprint.lookupBytesSaved,90,"Four loaded keys save 90 bytes");
    const multi=prepare({...topology,lookupTables:[{accountKey:t1,addresses:[a,b]},{accountKey:t2,addresses:[c,d]}]}).materialize(life);
    same(multi.messageBytes,Uint8Array.from([128,1,0,1,2,...payer,...program,...life,1,1,5,2,4,3,5,0,1,33,2,...t1,1,0,1,1,...t2,1,0,1,1]),"Across tables writable indexes precede all readonly indexes");
    const one=compile({...input,version:0,lookupTables:[{accountKey:t1,addresses:[dest]}]});
    eq(one.footprint.lookupTables,0,"Single-key table costs three extra bytes and is skipped");
    // A covering six keys looks attractive to greedy; B+C cover ten with one
    // fewer table descriptor, saving 34 bytes over greedy.
    const keys=Array.from({length:10},(_,i)=>key(i+20));
    const hard={version:0,feePayer:payer,instructions:[{programId:program,accounts:keys.map(k=>meta(k)),data:Uint8Array.of(1)}],lookupTables:[
        {accountKey:key(80),addresses:keys.slice(0,6)},
        {accountKey:key(81),addresses:[...keys.slice(0,3),keys[6],keys[7]]},
        {accountKey:key(82),addresses:[...keys.slice(3,6),keys[8],keys[9]]}
    ]};
    const exact=prepare(hard).measure(),greedy=prepare({...hard,lookupStrategy:"greedy"}).measure();
    eq(exact.lookupBytesSaved,242,"Exact optimum");
    eq(greedy.lookupBytesSaved,208,"Greedy counterexample");
    eq(greedy.transactionBytes-exact.transactionBytes,34,"Exact improves wire size");
    const oldWire=r.transactionBytes.slice();r.messageBytes.fill(99);r.signatureBytes.fill(99);r.signerKeys[0].fill(99);
    topology.lookupTables[1].addresses[0].fill(98);topology.instructions[0].data.fill(97);
    same(plan.materialize(life).transactionBytes,oldWire,"Prepared snapshot isolation");
    const changed=plan.materialize(key(88));
    same(changed.messageBytes.subarray(69,101),key(88),"Fresh V0 lifetime");
    check(changed.signatureBytes.every(v=>v===0),"No signature reuse");
    reject(()=>prepare({...input,lookupTables:[{accountKey:t1,addresses:[dest]}]}),"Legacy ALT prohibited");
    reject(()=>prepare({...input,instructions:[{...transfer,accounts:[meta(program,false,true)]}]}),"Writable invoked program");
    reject(()=>prepare({...input,instructions:[{...transfer,programId:payer}]}),"Invoked payer");
    reject(()=>prepare({...input,version:0,lookupTables:[{accountKey:t1,addresses:[]},{accountKey:t1,addresses:[]}]}),"Duplicate table");
    reject(()=>prepare({...input,version:0,lookupTables:[{accountKey:t1,addresses:Array(257).fill(dest)}]}),"Table width");
    const atLimit=compile({version:"legacy",feePayer:key(1),recentBlockhash:life,instructions:[{programId:key(0),accounts:[],data:new Uint8Array(1062)}]});
    eq(atLimit.transactionBytes.length,1232,"Exact packet boundary");
    reject(()=>compile({version:"legacy",feePayer:key(1),recentBlockhash:life,instructions:[{programId:key(0),accounts:[],data:new Uint8Array(1063)}]}),"Packet overflow");
    reject(()=>plan.materialize(new Uint8Array(31)),"Lifetime width");
    // Independent decoder and exhaustive subset reference over randomized
    // small topologies. Check actual resolved key indices, not just size.
    function inspect(bytes,version,tables){
        let pos=0;
        const take=n=>{check(pos+n<=bytes.length,"Wire truncation");const s=bytes.slice(pos,pos+n);pos+=n;return s;};
        const u8=()=>take(1)[0];
        function len(){let n=0;for(let i=0;i<3;i++){const b=u8();n|=(b&127)<<(7*i);if(!(b&128)){check(i===0||b!==0,"Noncanonical shortvec");return n;}}throw Error("Overlong vector");}
        if(version===0)eq(u8(),128,"V0 prefix");
        const signers=u8(),rs=u8(),ru=u8(),statics=Array.from({length:len()},()=>take(32));
        const block=take(32),ix=Array.from({length:len()},()=>({program:u8(),accounts:Array.from({length:len()},u8),data:take(len())}));
        const writable=[],readonly=[],used=[];
        if(version===0)for(let j=0,n=len();j<n;j++){
            const address=take(32);
            const table=tables.find(t=>t.accountKey.every((v,i)=>v===address[i]));check(table,"Resolved table");
            used.push(table);
            for(let i=0,n=len();i<n;i++)writable.push(table.addresses[u8()]);
            for(let i=0,n=len();i<n;i++)readonly.push(table.addresses[u8()]);
        }
        eq(pos,bytes.length,"Exact wire consumption");
        return {signers,rs,ru,statics,block,ix,keys:[...statics,...writable,...readonly],used};
    }
    let seed=0x5f7c0a49;
    const next=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed>>>8)%n;};
    let cases=0;
    for(let j=0;j<2000;j++){
        const keys=Array.from({length:12},(_,i)=>key(20+i));
        const metas=keys.map(k=>meta(k,next(8)===0,next(2)===0));
        const ins=[{programId:key(0),accounts:metas,data:Uint8Array.from({length:next(16)},()=>next(256))}];
        const tables=Array.from({length:1+next(8)},(_,i)=>({accountKey:key(100+i),addresses:keys.filter(()=>next(3)===0)}));
        const topology={version:0,feePayer:key(1),instructions:ins,lookupTables:tables};
        const out=compile({...topology,recentBlockhash:life});
        let max=0;
        const eligible=new Set(metas.filter(m=>!m.isSigner).map(m=>m.publicKey[0]));
        for(let mask=0;mask<(1<<tables.length);mask++){
            const union=new Set();let used=0;
            for(let t=0;t<tables.length;t++)if(mask&(1<<t)){
                used++;for(const k of tables[t].addresses)if(eligible.has(k[0]))union.add(k[0]);
            }
            max=Math.max(max,31*union.size-34*used);
        }
        eq(out.footprint.lookupBytesSaved,max,"Exhaustive size oracle");
        const noLookups=compile({...topology,lookupStrategy:"none",recentBlockhash:life});
        eq(noLookups.transactionBytes.length-out.transactionBytes.length,max,"Actual serialized saving");
        const parsed=inspect(out.messageBytes,0,tables);
        eq(parsed.signers,1+metas.filter(m=>m.isSigner).length,"Header signers");
        eq(parsed.keys.length,14,"Total account count");
        eq(new Set(parsed.keys.map(k=>k[0])).size,14,"No duplicate resolved keys");
        same(parsed.block,life,"Lifetime");
        eq(parsed.keys[parsed.ix[0].program][0],0,"Program key static");
        for(let i=0;i<metas.length;i++)same(parsed.keys[parsed.ix[0].accounts[i]],metas[i].publicKey,"Compiled account mapping");
        same(parsed.ix[0].data,ins[0].data,"Instruction data");
        same(prepare(topology).materialize(life).transactionBytes,out.transactionBytes,"Prepared bytes");
        cases++;
    }
    // Exercise the upper half of the two-word account mask and the bounded
    // greedy fallback with many candidate tables, without overflowing 1232.
    const largeKeys=Array.from({length:48},(_,i)=>key(i+20));
    const many={version:0,feePayer:key(1),instructions:[{programId:key(0),accounts:largeKeys.map(k=>meta(k)),data:new Uint8Array()}],
        lookupTables:[{accountKey:key(99),addresses:largeKeys},...Array.from({length:12},(_,i)=>({accountKey:key(100+i),addresses:largeKeys.slice(i*3,i*3+3)}))]};
    const large=prepare(many).measure();
    eq(large.lookupSelection,"greedy","Bounded fallback");
    eq(large.loadedReadonly,48,"Upper mask word");
    eq(large.lookupBytesSaved,31*48-34,"Upper word saving");
    return {randomized:cases,referenceVector:true,exactVsGreedy:true,mutationIsolation:true,boundary:true};
}

test("legacy/V0 wire fixtures, exact lookup cost oracle and snapshot safety", () => {
    assert.deepEqual(legacyContracts(api), {randomized:2000,referenceVector:true,exactVsGreedy:true,mutationIsolation:true,boundary:true});
});

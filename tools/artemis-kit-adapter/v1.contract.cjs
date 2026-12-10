"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./v1-core.js");

function v1Contracts(api) {
    const {compileArtemisV1:compile,measureArtemisV1:measure,CURRENT_V1_LIMITS:limits}=api;
    const check=(v,m)=>{if(!v)throw Error(m)};
    const equal=(a,b,m)=>check(a===b,m+" ("+a+" vs "+b+")");
    const throws=(f,m)=>{let caught=false;try{f()}catch(e){caught=e instanceof RangeError}check(caught,m)};
    const fromHex=h=>Uint8Array.from(h.match(/../g)||[],b=>parseInt(b,16));
    const toHex=b=>Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");
    const key=n=>new Uint8Array(32).fill(n);
    const meta=(publicKey,isSigner=false,isWritable=false)=>({publicKey,isSigner,isWritable});
    const config={computeUnitLimit:450,loadedAccountsDataSizeLimit:4096,priorityFeeLamports:1000n};
    const feePayer=fromHex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
    const recipient=fromHex("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c");
    const input={feePayer,recentBlockhash:key(7),config,instructions:[{programId:key(0),accounts:[meta(feePayer,true,true),meta(recipient,false,true)],data:fromHex("0200000040420f0000000000")}]};
    const expected="810100010f000000"+"07".repeat(32)+"0103"+toHex(feePayer)+toHex(recipient)+"00".repeat(32)+"e803000000000000c20100000010000002020c0000010200000040420f0000000000";
    let c=compile(input);
    equal(toHex(c.messageBytes),expected,"Pinned native Kotlin transfer vector");
    equal(c.transactionBytes.length,236,"Signed footprint");
    equal(c.messageBytes.length,172,"Message size");
    equal(c.signatureBytes.length,64,"Signature slot size");
    check(c.signatureBytes.every(x=>x===0),"Unsigned slots zeroed");
    equal(c.messageBytes.buffer,c.transactionBytes.buffer,"Shared backing allocation");
    equal(c.signatureBytes.buffer,c.transactionBytes.buffer,"Shared signature allocation");
    equal(JSON.stringify(measure(input)),JSON.stringify(c.footprint),"Measure and compile agree");
    const signature=fromHex("4731af5d75795bc49cbabd496e4b7dc362ef39ba6b26a13236a7fe119a0622aaf15858b31b0b49591ee77180f48a5bbddf97162d4a495add05b288b19d77a907");
    c.signatureBytes.set(signature);
    equal(toHex(c.transactionBytes),expected+toHex(signature),"Native signed transfer wire fixture");
    const q={feePayer:key(1),recentBlockhash:key(7),config,instructions:[
        {programId:key(9),accounts:[meta(key(4)),meta(key(2),true),meta(key(5),false,true),meta(key(3),true,true)],data:Uint8Array.of(7)},
        {programId:key(8),accounts:[meta(key(4),false,true),meta(key(2),true)],data:Uint8Array.of(8,9)}]};
    c=compile(q);
    equal(toHex(c.messageBytes.subarray(1,4)),"030102","Account header");
    equal(toHex(c.messageBytes.subarray(42,42+7*32)),[1,3,2,4,5,9,8].map(n=>toHex(key(n))).join(""),"First-seen role union");
    equal(toHex(c.messageBytes.subarray(42+7*32+16,42+7*32+16+8)),"0504010006020200","Separate instruction headers");
    equal(toHex(c.messageBytes.subarray(42+7*32+16+8)),"030204010703020809","Instruction index and data payloads");
    const base={feePayer:key(1),recentBlockhash:key(7),config,instructions:[]};
    const one=(dataLength=0)=>({...base,instructions:[{programId:key(9),accounts:[],data:new Uint8Array(dataLength)}]});
    equal(measure(one(3906)).transactionBytes,4096,"Exact 4096 byte boundary");
    throws(()=>compile(one(3907)),"Oversize packet");
    throws(()=>compile({...one(),config:{}}),"Missing budget");
    throws(()=>compile({...one(),config:{...config,priorityFeeLamports:1}}),"Unsafe fee representation");
    throws(()=>compile({...one(),config:{...config,priorityFeeLamports:1n<<64n}}),"u64 overflow");
    throws(()=>compile({...one(),config:{...config,heapSize:32769}}),"Invalid heap alignment");
    throws(()=>compile({...one(),recentBlockhash:new Uint8Array(31)}),"Malformed lifetime");
    throws(()=>compile({...one(),instructions:[{programId:key(1),accounts:[],data:new Uint8Array()}]}),"Payer invoked");
    throws(()=>compile({...one(),instructions:[{programId:fromHex("0306466fe5211732ffecadba72c39be7bc8ce5bbc5f7126b2c439b3a40000000"),accounts:[],data:new Uint8Array()}]}),"Inline budget rejected");
    const many={...base,instructions:[{programId:key(200),accounts:Array.from({length:63},(_,i)=>meta(key(i+2))),data:new Uint8Array()}]};
    throws(()=>measure(many),"64-account policy");
    equal(measure({...many,limits:{...limits,maxAccounts:65}}).accounts,65,"Explicit custom account policy");
    const sign={...base,instructions:[{programId:key(200),accounts:Array.from({length:12},(_,i)=>meta(key(i+2),true)),data:new Uint8Array()}]};
    throws(()=>measure(sign),"12-signature policy");
    throws(()=>measure({...base,instructions:Array.from({length:65},()=>one().instructions[0])}),"64-instruction policy");
    // Differential structural oracle: inspect emitted wire against independently ordered roles.
    let seed=0x63bba491;
    const next=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
    let cases=0;
    for(let j=0;j<10000;j++){
        const payer=key(1), ix=Array.from({length:1+next(8)},()=>({
            programId:key(40+next(4)),
            accounts:Array.from({length:next(8)},()=>meta(key(2+next(12)),Boolean(next(5)===0),Boolean(next(7)>3))),
            data:Uint8Array.from({length:next(16)},()=>next(256))
        }));
        const opts={feePayer:payer,recentBlockhash:key(7),config:{computeUnitLimit:200000,loadedAccountsDataSizeLimit:100000,priorityFeeLamports:BigInt(next(100000))},instructions:ix};
        const roles=new Map([[1,3]]);
        for(const ins of ix)for(const m of ins.accounts){const k=m.publicKey[0];roles.set(k,(roles.get(k)||0)|(m.isSigner?1:0)|(m.isWritable?2:0));}
        for(const ins of ix)if(!roles.has(ins.programId[0]))roles.set(ins.programId[0],0);
        const order=[...roles.keys()].sort((a,b)=>{const group=r=>[3,1,2,0].indexOf(r);return group(roles.get(a))-group(roles.get(b))});
        const signerCount=[...roles.values()].filter(r=>r&1).length;
        if(signerCount>limits.maxSignatures)continue;
        const result=compile(opts),f=measure(opts),message=result.messageBytes,view=new DataView(message.buffer,message.byteOffset,message.byteLength);
        equal(f.transactionBytes,message.length+64*signerCount,"Oracle signed size");
        equal(message[1],signerCount,"Oracle signer count");
        equal(message[2],[...roles.values()].filter(r=>r===1).length,"Oracle readonly signers");
        equal(message[3],[...roles.values()].filter(r=>r===0).length,"Oracle readonly unsigned");
        equal(message[41],order.length,"Oracle account count");
        for(let k=0;k<order.length;k++)equal(toHex(message.subarray(42+k*32,74+k*32)),toHex(key(order[k])),"Oracle account order");
        const head=42+32*order.length+16;
        let at=head+4*ix.length;
        for(let k=0;k<ix.length;k++){
            const ins=ix[k],i=head+4*k;
            equal(message[i],order.indexOf(ins.programId[0]),"Oracle program index");
            equal(message[i+1],ins.accounts.length,"Oracle account length");
            equal(view.getUint16(i+2,true),ins.data.length,"Oracle data length");
            for(const m of ins.accounts)equal(message[at++],order.indexOf(m.publicKey[0]),"Oracle instruction account index");
            equal(toHex(message.subarray(at,at+ins.data.length)),toHex(ins.data),"Oracle data");
            at+=ins.data.length;
        }
        equal(at,message.length,"Oracle exact message size");cases++;
    }
    return {nativeVector:true,boundaries:true,randomizedCases:cases};
}

test("native wire vector, protocol boundaries and 10,000 structural comparisons", () => {
    assert.deepEqual(v1Contracts(api), {nativeVector:true,boundaries:true,randomizedCases:10000});
});

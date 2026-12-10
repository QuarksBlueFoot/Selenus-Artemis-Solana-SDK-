"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./address-core.js");

function addressContracts(api) {
    const {decodeArtemisAddress:decode,encodeArtemisAddress:encode}=api;
    const alpha="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    const check=(v,m)=>{if(!v)throw Error(m)};
    const same=(a,b,m)=>check(a.length===b.length&&a.every((v,i)=>v===b[i]),m);
    const rejects=(fn,m)=>{let e;try{fn()}catch(x){e=x}check(e instanceof RangeError,m)};
    // Independent bigint reference for a fixed-width address, not the chunk arithmetic.
    function reference(bytes){
        let n=0n;for(const b of bytes)n=n*256n+BigInt(b);
        let s="";while(n){s=alpha[Number(n%58n)]+s;n/=58n;}
        let zeros=0;while(zeros<bytes.length&&bytes[zeros]===0)zeros++;
        return "1".repeat(zeros)+s;
    }
    const allZero=new Uint8Array(32);
    check(encode(allZero)==="1".repeat(32),"System address");
    same(decode("1".repeat(32)),allZero,"System decode");
    const max=new Uint8Array(32).fill(255);
    check(encode(max)===reference(max),"Maximum address");
    same(decode(reference(max)),max,"Maximum decode");
    const budget="ComputeBudget111111111111111111111111111111";
    const expected=Uint8Array.from("0306466fe5211732ffecadba72c39be7bc8ce5bbc5f7126b2c439b3a40000000".match(/../g),x=>parseInt(x,16));
    same(decode(budget),expected,"ComputeBudget program vector");
    check(encode(expected)===budget,"ComputeBudget encode");
    for(let z=0;z<32;z++){
        for(const b of [1,57,58,255]){
            const x=new Uint8Array(32);x[z]=b;
            check(encode(x)===reference(x),"Leading zero encoding");
            same(decode(reference(x)),x,"Leading zero decoding");
        }
    }
    for(const s of ["","1".repeat(31),"1".repeat(33),"1".repeat(32)+"2","1".repeat(31)+"0","1".repeat(31)+"O","1".repeat(31)+"I","1".repeat(31)+"l","1".repeat(31)+"é","1".repeat(31)+"\n","z".repeat(44),"z".repeat(45), " "+budget,budget+" "])rejects(()=>decode(s),"Reject "+JSON.stringify(s));
    rejects(()=>decode(null),"Null");
    rejects(()=>encode(new Uint8Array(31)),"Short input");
    rejects(()=>encode(new Uint8Array(33)),"Long input");
    rejects(()=>encode(new Uint16Array(32)),"Non-byte input");
    let s=0xb6da20c4;
    const next=()=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return s>>>24;};
    for(let i=0;i<20000;i++){
        const x=Uint8Array.from({length:32},()=>next());
        if(i%4===0)x.fill(0,0,i%32);
        const snapshot=x.slice(),encoded=encode(x);
        check(encoded===reference(snapshot),"Random reference encode "+i);
        same(decode(encoded),snapshot,"Random decode "+i);
        same(x,snapshot,"Input unchanged "+i);
    }
    const a=decode(budget),b=decode(budget);a.fill(0);same(b,expected,"Independent decode storage");
    return {randomized:20000,leadingZeroCases:128,canonicalRejection:true,ownedBytes:true};
}

test("canonical fixed-width address codecs against an independent bigint oracle", () => {
    assert.deepEqual(addressContracts(api), {randomized:20000,leadingZeroCases:128,canonicalRejection:true,ownedBytes:true});
});

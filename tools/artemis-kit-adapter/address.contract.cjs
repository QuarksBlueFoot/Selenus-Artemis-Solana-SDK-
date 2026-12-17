"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./address-core.js");

function addressContracts(api) {
    const {decodeArtemisAddress:strict,encodeArtemisAddress:encode,tryDecodeArtemisAddress:attempt}=api;
    // Every decode in this file is asked of both forms: the one that throws and the one that answers
    // null. They must agree, the second must never throw, and neither may hand out the other's array.
    const decode=text=>{
        let bytes=null,error=null,tried;
        try{bytes=strict(text)}catch(e){error=e}
        try{tried=attempt(text)}catch(e){throw Error("The form that answers null threw "+e)}
        if(error!==null){if(tried!==null)throw Error("Refused by one form and read by the other");throw error;}
        if(!(tried instanceof Uint8Array)||tried===bytes||tried.length!==32||tried.some((v,i)=>v!==bytes[i]))throw Error("The two forms read different bytes");
        return bytes;
    };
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
    // Characters outside ASCII, among them ones whose code ends in the code of a digit, and half of a pair.
    for(const odd of ["\u0100","\u0131","\u0141","\u2131","\ud83d","\udc31","\u00ff","\u0080","\u0000"]){
        for(const at of [0,15,31]){const s="2".repeat(at)+odd+"2".repeat(31-at);rejects(()=>decode(s),"Character "+odd.charCodeAt(0)+" at "+at);let m="";try{decode(s)}catch(e){m=e.message}check(m==="Invalid Base58 character","Why character "+odd.charCodeAt(0)+" at "+at+" is refused");}
    }
    rejects(()=>decode("2".repeat(30)+"\ud83d\ude00"),"A pair of surrogates");
    rejects(()=>decode("2".repeat(42)+"\ud83d\ude00"),"A pair of surrogates at full length");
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
    // What a string of Base58 digits must give, worked out with bigint: 32 bytes, or a refusal when the
    // value does not fit or the count of leading '1' digits is not the count of leading zero bytes.
    function truth(text){
        let n=0n;for(const c of text)n=n*58n+BigInt(alpha.indexOf(c));
        if(n>=1n<<256n)return null;
        const bytes=new Uint8Array(32);for(let i=31;i>=0;i--){bytes[i]=Number(n&255n);n>>=8n;}
        let ones=0,zeros=0;while(ones<text.length&&text[ones]==="1")ones++;while(zeros<32&&bytes[zeros]===0)zeros++;
        return ones===zeros?bytes:null;
    }
    const settle=(text,m)=>{const want=truth(text);if(want===null)rejects(()=>decode(text),m+" refused "+text);else{same(decode(text),want,m+" "+text);check(encode(want)===text,m+" back "+text);}};
    // Each sum of products is split at 2^32. These addresses put one sum each just above a multiple of 2^32,
    // where a divisor that is off by one gives another quotient; random addresses do that once in about 100,000.
    for(const text of ["2ZL9ThgbF6aG1HbxiskJrXKYckz7ex2rcQ3si3GPSoyq","6tF9XheTnvRuqRGP5KUdih8bK68rULt6chVrRzirXtMi","7YJUL6KhaEsLSjShvK4sPaWA1Hy39xGYV9nKq2RAbUi","FpcpdAWZFe3MWzcehskNJXMSMgq9u8bYEZ7qp8c895aX","ES8MPygjmNwjbAHLUvPk7QhiLSWncKWd2BgeHxvvD3oW","9BVJYBL7fUK247wfkEedZWA7H2csZJz33tg1ci8W8agW","6WpcTH5MfNMuQ94vKHnkBdvUxgRXAMo9gVAfRrWoCpH3","775VY7WXbVyKHuNEc2U6hMqpQoTpANEZLKHsMiAT9hj2","FxB61PcEsJkvLWwaezZ7L8sCZaSUuab5GrpxLkA8mKPy","7hhvGDEnMtEDMN6zep69niqzMrytjfyiXj4eoPGE4Ygj","CTHZAD6FzNj8c2JkmYG68vMckSYUj5RnKhhqNekvvftk","9Qbm16syLAvFcoUztQ848sVyBCcZ69rx97kF4ESSkmdW","BUT3GMWccnLS7ddYmWJZ9Tsh64EBXWuy9nsTkrgP49mZ","GmxTvjRTaHwPxhqzx4G7cVAaYDSmU39npujTfvbMF6rk","14tXYALMv1SYf5Hghu5sA1nNqZLDC6ruGjNuVcXHzFMn","13zWujU3QjyWyXunqThpFD24AYGqXsgzbZT1UFDXCm9X","2jNPKiqWHkdn9ZsPE7DMivU4Ruyaf8McYg1j6tNxw1SP","4NBPKmHDgpcbLP7BPxMhDygBEEHZc2DswvTx7ifoNXH1"])settle(text,"Sum at a multiple of 2^32");
    // Strings of digits around the largest value: the first that does not fit, ones far past it, and ones a
    // digit away from an address, most of which are no address at all.
    const top=reference(max),tops=top.split("");
    settle(top,"Largest");
    for(let at=0;at<44;at++){
        for(const c of ["1","2","z",alpha[(alpha.indexOf(tops[at])+1)%58],alpha[(alpha.indexOf(tops[at])+57)%58]]){const t=tops.slice();t[at]=c;settle(t.join(""),"Near the largest");}
    }
    for(const text of ["JEKNVnkbo3jma5nREBBJCLoXFVeKjFH2GroXiJ5DUvFg","VEeoknzQjMKRkbx27W8dTqfbFpW99zf11qY5GFHiGpA9","JEKNVnkbo3jma5nREBBJCLoXFVeKjFH2GroXiJ5DUvFh","zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz","z1111111111111111111111111111111111111111111","K111111111111111111111111111111111111111111","1"+budget,budget.slice(0,-1),"1".repeat(31)+"2","1".repeat(32)+"2","1".repeat(33),"2".repeat(32),"2".repeat(43)])settle(text,"Digits");
    for(let i=0;i<4000;i++){
        let text="";const length=32+next()%13;
        for(let k=0;k<length;k++)text+=alpha[k<(i%7)?0:next()%58];
        settle(text,"Random digits "+i);
    }
    // Scratch space left by one call is not read by the next: a '1' where the earlier address was longer.
    same(decode("2".repeat(32)+"1".repeat(12)),truth("2".repeat(32)+"1".repeat(12)),"A long address first");
    same(decode("1".repeat(32)),allZero,"Then the shortest");
    // The length is refused before any digit is read.
    const said=fn=>{try{fn()}catch(e){return e.message}return ""};
    for(const text of ["","2".repeat(31),"2".repeat(45),"2".repeat(46),"1".repeat(45),"z".repeat(50),7,null,undefined,["1".repeat(32)]])check(said(()=>decode(text))==="Expected a canonical 32-byte Solana Base58 address","Length of "+String(text).slice(0,8));
    check(said(()=>decode("0".repeat(32)))==="Invalid Base58 character","A character that is no digit");
    check(said(()=>decode("z".repeat(44)))==="Base58 address exceeds 32 bytes","A value that does not fit");
    // The first values past 32 bytes. Their low 32 bytes alone would read as an address with zero bytes in front.
    const digits=n=>{let s="";while(n){s=alpha[Number(n%58n)]+s;n/=58n;}return s;};
    for(const past of [0n,1n,255n,1n<<239n,(1n<<240n)-1n,1n<<240n,1n<<255n])check(said(()=>decode(digits((1n<<256n)+past)))==="Base58 address exceeds 32 bytes","Past 32 bytes by "+past);
    check(digits((1n<<256n)-1n)===top,"The largest, from the same digits");
    check(said(()=>decode("1".repeat(33)))==="Noncanonical 32-byte Base58 address","Too many leading digits");
    // What is not text is not an address, and a refusal leaves nothing behind for the next call to report.
    for(const value of [undefined,null,0,7,true,{},[],["1".repeat(32)],new Uint8Array(32),Symbol("a"),()=>budget,{length:32,toString:()=>budget},new String(budget)]){
        check(attempt(value)===null,"Not text");
        let error;try{strict(value)}catch(e){error=e}
        check(error instanceof RangeError&&error.message==="Expected a canonical 32-byte Solana Base58 address","Not text, thrown");
    }
    for(const [bad,why] of [["0".repeat(32),"Invalid Base58 character"],["z".repeat(44),"Base58 address exceeds 32 bytes"],["1".repeat(33),"Noncanonical 32-byte Base58 address"]]){
        check(attempt(bad)===null,"Refused "+bad);
        check(said(()=>strict("")) === "Expected a canonical 32-byte Solana Base58 address","A short text after "+why);
        check(attempt(bad)===null&&said(()=>strict(bad))===why,"The reason for "+bad);
        same(attempt(budget),expected,"An address after "+why);
    }
    const a=decode(budget),b=decode(budget);a.fill(0);same(b,expected,"Independent decode storage");
    const c=attempt(budget),d=attempt(budget);c.fill(0);same(d,expected,"Independent storage from the form that answers null");
    return {randomized:20000,leadingZeroCases:128,canonicalRejection:true,ownedBytes:true};
}

test("canonical fixed-width address codecs against an independent bigint oracle", () => {
    assert.deepEqual(addressContracts(api), {randomized:20000,leadingZeroCases:128,canonicalRejection:true,ownedBytes:true});
});

// The module reads an address through TextEncoder where there is one that works, and character by character
// where there is not. Node has one, so the other way is loaded here with it hidden, and with one that miscounts.
test("the same answers without TextEncoder and beside one that does not work", { skip: typeof require.cache !== "object" || typeof require.resolve !== "function" }, () => {
    const path = require.resolve("./address-core.js"), real = globalThis.TextEncoder, kept = require.cache[path];
    const broken = [undefined, class { encodeInto() { return { read: 3, written: 2 }; } }, class { encodeInto() { throw new Error("no"); } },
        class { encodeInto(text, into) { into.fill(49, 0, text.length); return { read: text.length, written: text.length }; } }, class { constructor() { throw new Error("no"); } }];
    try {
        for (const stand of broken) {
            globalThis.TextEncoder = stand;
            delete require.cache[path];
            const other = require("./address-core.js");
            assert.notEqual(other, api);
            assert.deepEqual(addressContracts(other), {randomized:20000,leadingZeroCases:128,canonicalRejection:true,ownedBytes:true});
        }
    } finally {
        globalThis.TextEncoder = real;
        require.cache[path] = kept;
    }
});

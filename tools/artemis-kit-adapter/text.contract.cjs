"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./text-core.js");

function contracts(api){
    const {createArtemisTextCodec:create}=api;
    const eq=(a,b,m)=>{if(a!==b)throw Error(m+" "+a+" != "+b)};
    const same=(a,b,m)=>{eq(a.length,b.length,m+" length");for(let i=0;i<a.length;i++)eq(a[i],b[i],m+" byte "+i);};
    const rejects=(fn,m)=>{let caught=false;try{fn()}catch(e){caught=e instanceof RangeError||e instanceof TypeError}if(!caught)throw Error(m)};
    const hex=create("hex",{backend:"portable"}),base=create("base64",{backend:"portable"}),url=create("base64url",{backend:"portable"});
    // Independent bitstream oracle; not the implementation's 24-bit groups.
    function oracle(bytes,alphabet,pad){
        let bits="";for(const b of bytes)bits+=b.toString(2).padStart(8,"0");
        let out="";for(let i=0;i<bits.length;i+=6)out+=alphabet[parseInt(bits.slice(i,i+6).padEnd(6,"0"),2)];
        return pad?out.padEnd(Math.ceil(out.length/4)*4,"="):out;
    }
    const normal="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/",safe=normal.slice(0,-2)+"-_";
    for(const [s,expected] of [["",""],["f","Zg=="],["fo","Zm8="],["foo","Zm9v"],["foob","Zm9vYg=="],["fooba","Zm9vYmE="],["foobar","Zm9vYmFy"]]){
        const bytes=Uint8Array.from(s,c=>c.charCodeAt(0));
        eq(base.decode(bytes),expected,"RFC4648");same(base.encode(expected),bytes,"RFC4648 decode");
    }
    for(let i=0;i<65536;i++){
        const b=Uint8Array.of(i>>>8,i);
        const h=i.toString(16).padStart(4,"0");
        eq(hex.decode(b),h,"Hex pair");
        same(hex.encode(h.toUpperCase()),b,"Upper hex");
        const encoded=oracle(b,normal,true);
        eq(base.decode(b),encoded,"Base64 pair");
        same(base.encode(encoded),b,"Base64 pair decode");
        const safeText=oracle(b,safe,false);
        eq(url.decode(b),safeText,"Base64url pair");same(url.encode(safeText),b,"Base64url pair decode");
    }
    for(const invalid of ["A","Zg","Zh==","Zm9=","Zg===","Zg=A","=Zg=","Zg==\n"," Zg==","éAAA","Zg--","====","A==="])rejects(()=>base.encode(invalid),"Base64 accepted "+invalid);
    for(const invalid of ["A","Zg==","Zh","Zm9","Z+","Z/","Zm8=","éA","AA\n"])rejects(()=>url.encode(invalid),"Base64url accepted "+invalid);
    for(const invalid of ["a","abc","0x12"," 1","g1","１２"])rejects(()=>hex.encode(invalid),"Hex accepted "+invalid);
    const odd=create("hex",{oddHex:"low-nibble",backend:"portable"});
    same(odd.encode("abc"),Uint8Array.of(0xab,0x0c),"Odd hex compatibility");
    eq(odd.decode(odd.encode("F")),"0f","Odd nibble");
    const unpadded=create("base64",{padding:"omitted",backend:"portable"}),paddedUrl=create("base64url",{padding:"required",backend:"portable"});
    eq(unpadded.decode(Uint8Array.of(255)),"/w","Unpadded standard");
    eq(paddedUrl.decode(Uint8Array.of(255)),"_w==","Padded URL");
    same(paddedUrl.encode("_w=="),Uint8Array.of(255),"Padded URL decode");
    const destination=new Uint8Array(8).fill(93);
    rejects(()=>base.write("Zm9=",destination,2),"Noncanonical write");
    rejects(()=>base.write("Zm9v",destination,7),"Oversized write");
    rejects(()=>hex.write("abg0",destination,2),"Invalid hex write");
    if(!destination.every(x=>x===93))throw Error("Invalid input mutated destination");
    eq(base.write("Zm9v",destination,2),5,"Write offset");
    same(destination,Uint8Array.of(93,93,102,111,111,93,93,93),"Only target range changed");
    eq(base.readRange(destination,2,5),"Zm9v","Bounded read");
    eq(base.read(destination,5)[1],8,"Read offset");
    eq(base.decode(destination,8),"","Empty tail");
    for(const [a,b] of [[-1,0],[3,2],[0,9],[0.5,2],[0,1.2]])rejects(()=>base.readRange(destination,a,b),"Invalid read range");
    const zero=create("base64",{maxBytes:0});eq(zero.encode("").length,0,"Empty bound");rejects(()=>zero.encode("Zg=="),"Zero bound");
    const small=create("hex",{maxBytes:2});rejects(()=>small.encode("010203"),"Input limit");rejects(()=>small.decode(new Uint8Array(3)),"Read limit");
    rejects(()=>create("base64",{oddHex:"reject"}),"Irrelevant option");
    rejects(()=>create("hex",{padding:"required"}),"Irrelevant option");
    let state=0xa1c09a1e;
    const next=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state>>>24;};
    for(let i=0;i<10000;i++){
        const bytes=Uint8Array.from({length:next()},()=>next());
        for(const [codec,alphabet,pad] of [[base,normal,true],[url,safe,false]]){
            const expected=oracle(bytes,alphabet,pad);
            eq(codec.decode(bytes),expected,"Random bitstream oracle");same(codec.encode(expected),bytes,"Random round trip");
            eq(codec.getSizeFromValue(expected),bytes.length,"Measured size");
            const out=new Uint8Array(bytes.length+2).fill(17);
            eq(codec.write(expected,out,1),bytes.length+1,"Random write offset");same(out.subarray(1,-1),bytes,"Random write");
            eq(out[0],17,"Prefix untouched");eq(out[out.length-1],17,"Suffix untouched");
        }
        const expectedHex=Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
        eq(hex.decode(bytes),expectedHex,"Random hex");same(hex.encode(expectedHex),bytes,"Random hex decode");
    }
    // Cross chunk boundaries and subarray byte offsets.
    const large=Uint8Array.from({length:12301},()=>next()),window=large.subarray(3,-2);
    eq(base.decode(window),oracle(window,normal,true),"Chunk boundary");
    same(base.encode(base.decode(window)),window,"Chunk decode");
    for(const format of ["hex","base64","base64url"]){
        const auto=create(format),portable=create(format,{backend:"portable"});
        const bytes=Uint8Array.of(0,255,128,1,2);
        eq(auto.decode(bytes),portable.decode(bytes),"Auto backend output");
        same(auto.encode(portable.decode(bytes)),bytes,"Auto backend input");
    }
    return {exhaustivePairs:65536,randomized:10000,canonicalRejection:true,rangeIsolation:true};
}

test("canonical text codecs, exhaustive byte pairs, randomized oracles and atomic invalid writes",()=>{
    assert.deepEqual(contracts(api),{exhaustivePairs:65536,randomized:10000,canonicalRejection:true,rangeIsolation:true});
});

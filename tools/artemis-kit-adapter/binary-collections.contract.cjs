"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./binary-core.js");

function collectionsContracts(api){
    const compile=api.compileArtemisLayout;
    const check=(ok,msg)=>{if(!ok)throw Error(msg)};
    const same=(a,b,msg)=>check(a.length===b.length&&a.every((v,i)=>v===b[i]),msg);
    const rejects=(fn,msg)=>{let e;try{fn()}catch(x){e=x}check(e instanceof RangeError,msg)};
    const struct=fields=>({kind:"struct",fields});
    const map=(key,value,maxLength=64)=>({kind:"map",key,value,maxLength});
    const set=(item,maxLength=64)=>({kind:"set",item,maxLength});
    const sent=(item,marker,maxLength=64)=>({kind:"sentinelArray",item,sentinel:Uint8Array.from(marker),maxLength});
    const u16map=compile(map("u16","u8")),input=new Map([[256,8],[1,9],[2,7]]);
    const expected=Uint8Array.of(3,0,0,0,1,0,9,2,0,7,0,1,8);
    same(u16map.encode(input),expected,"Numeric order, not little-endian byte order");
    check([...u16map.decode(expected).keys()].join(",")==="1,2,256","Decoded order");
    check([...input.keys()].join(",")==="256,1,2","Caller map order preserved");
    same(u16map.encode(new Map([...input].reverse())),expected,"Insertion order independence");
    rejects(()=>u16map.decode(Uint8Array.of(2,0,0,0,2,0,7,1,0,9)),"Unsorted decode");
    rejects(()=>u16map.decode(Uint8Array.of(2,0,0,0,1,0,7,1,0,9)),"Duplicate decode");
    const signed=compile(set("i64"));
    const signedWire=new Uint8Array(28);new DataView(signedWire.buffer).setUint32(0,3,true);
    [-2n,0n,2n].forEach((v,i)=>new DataView(signedWire.buffer).setBigInt64(4+8*i,v,true));
    same(signed.encode(new Set([2n,0n,-2n])),signedWire,"Signed numeric order");
    const bytes=compile(set({kind:"bytes",length:2}));
    const one=Uint8Array.of(1,2),two=Uint8Array.of(2,1);
    same(bytes.encode(new Set([two,one])),Uint8Array.of(2,0,0,0,1,2,2,1),"Byte lexical order");
    rejects(()=>bytes.encode(new Set([one,one.slice()])),"Content duplicate");
    const raw=Uint8Array.of(2,0,0,0,1,2,2,1);
    const owned=[...bytes.decode(raw,{borrowBytes:true})][0];raw[4]=99;check(owned[0]===1,"Canonical key ownership");
    const output=new Uint8Array(80).fill(99);
    rejects(()=>bytes.write(new Set([one,one.slice()]),output,3),"Invalid map write preflight");
    check(output.every(x=>x===99),"No partial writes");
    rejects(()=>bytes.write(new Set([output.subarray(0,2)]),output,3),"Aliasing key");
    const nested=compile(map("u8",map("u8","u16")));
    const nest=new Map([[2,new Map([[3,4],[1,5]])],[1,new Map([[2,6]])]]);
    const nestedWire=Uint8Array.of(2,0,0,0,1,1,0,0,0,2,6,0,2,2,0,0,0,1,5,0,3,4,0);
    same(nested.encode(nest),nestedWire,"Nested sorted schedules");
    same(nested.encode(nested.decode(nestedWire)),nestedWire,"Nested decode");
    const opt=compile(struct([["v",{kind:"option",item:map("u8","u8")}],["u",{kind:"union",variants:[[1,set("u8")],[2,"u64"]]}]]));
    const ov={v:new Map([[2,1],[1,2]]),u:{tag:1,value:new Set([8,7])}};
    same(opt.encode(opt.decode(opt.encode(ov))),opt.encode(ov),"Nested option and union schedule");
    rejects(()=>compile(map(struct([]),"u8")),"Unsupported struct key");
    rejects(()=>compile(map("u8","u8",1)).encode(input),"Collection limit");
    rejects(()=>compile(map("u8",struct([])),{maxItems:2}).decode(Uint8Array.of(3,0,0,0,1,2,3)),"Aggregate item bound");
    const repeated=compile(set({kind:"bytes",length:0}));rejects(()=>repeated.decode(Uint8Array.of(2,0,0,0)),"Zero-width duplicate");
    const marker=Uint8Array.of(255,0);
    const schema={kind:"sentinelArray",item:{kind:"bytes",length:4},sentinel:marker,maxLength:3},s=compile(schema);
    marker.fill(9);
    const items=[Uint8Array.of(1,255,0,2),Uint8Array.of(3,4,5,6)];
    const wire=Uint8Array.of(1,255,0,2,3,4,5,6,255,0);
    same(s.encode(items),wire,"Interior marker allowed, marker snapshotted");
    same(s.encode(s.decode(wire)),wire,"Sentinel round trip");
    same(s.encode([]),Uint8Array.of(255,0),"Empty sentinel");
    check(s.getSizeFromValue(items)===wire.length,"Sentinel structural size");
    rejects(()=>s.encode([Uint8Array.of(255,0,1,2)]),"Sentinel prefix collision");
    rejects(()=>s.write([Uint8Array.of(255,0,1,2)],output,5),"Atomic colliding write");
    check(output.every(x=>x===99),"Staged destination unchanged");
    for(let i=0;i<wire.length;i++)rejects(()=>s.decode(wire.subarray(0,i)),"Missing/truncated marker "+i);
    rejects(()=>s.decode(Uint8Array.of(...wire,0)),"Trailing sentinel data");
    rejects(()=>compile(sent(struct([]),[0])),"Zero-width item");
    rejects(()=>compile(sent("u8",[0,0])),"Marker spans item boundary");
    rejects(()=>compile(sent("u8",[])),"Empty marker");
    rejects(()=>compile(sent("u8",[0],1)).decode(Uint8Array.of(1,2,0)),"Sentinel count cap");
    rejects(()=>compile(sent("u8",[0]),{maxItems:1}).decode(Uint8Array.of(1,2,0)),"Sentinel item budget");
    const surrounding=compile(struct([["prefix","u8"],["items",sent("u8",[0])],["tail","u16"]]));
    const sv={prefix:9,items:[1,2],tail:500};same(surrounding.encode(sv),Uint8Array.of(9,1,2,0,244,1),"Trailing fields");
    rejects(()=>surrounding.write({...sv,items:[1,0]},output,3),"Nested collision");
    check(output.every(x=>x===99),"Whole record remains untouched");
    check(surrounding.write(sv,output,3)===9,"Staged offset");
    same(output.subarray(3,9),surrounding.encode(sv),"Staged range");
    const mixed=compile(map("u8",sent(map("u8","u8"),[0,0,0,0])));
    const mv=new Map([[2,[new Map([[3,4]])]],[1,[new Map([[1,5],[2,6]])]]]);
    same(mixed.encode(mixed.decode(mixed.encode(mv))),mixed.encode(mv),"Nested canonical collection and sentinel");
    const unchanged=new Uint8Array(80).fill(88);
    rejects(()=>mixed.write(new Map([[1,[new Map()]]]),unchanged),"Nested map empty-prefix collision");
    check(unchanged.every(x=>x===88),"Nested map collision atomic");
    const vset=compile(set("u16",64)),sarray=compile(sent("u16",[255,255],64));
    let state=0xe88a31bd;const next=()=>state=(Math.imul(state,1664525)+1013904223)>>>0;
    for(let i=0;i<10000;i++){
        const vals=[...new Set(Array.from({length:next()%32},()=>next()%65535))];
        const sorted=vals.slice().sort((a,b)=>a-b);
        const expect=new Uint8Array(4+sorted.length*2),dv=new DataView(expect.buffer);dv.setUint32(0,sorted.length,true);
        sorted.forEach((v,j)=>dv.setUint16(4+2*j,v,true));
        same(vset.encode(new Set(vals)),expect,"Set reference");
        check([...vset.decode(expect)].every((v,j)=>v===sorted[j]),"Set decode");
        const m=new Map(vals.map((v,j)=>[v,j])),mw=new Uint8Array(4+sorted.length*3),md=new DataView(mw.buffer);md.setUint32(0,sorted.length,true);
        sorted.forEach((v,j)=>{md.setUint16(4+3*j,v,true);mw[6+3*j]=m.get(v);});
        same(u16map.encode(m),mw,"Map reference");
        check([...u16map.decode(mw)].every(([k,v])=>m.get(k)===v),"Map decode");
        const sw=new Uint8Array(2+vals.length*2),sd=new DataView(sw.buffer);
        vals.forEach((v,j)=>sd.setUint16(2*j,v,true));sd.setUint16(sw.length-2,65535,true);
        same(sarray.encode(vals),sw,"Sentinel reference");
        check(sarray.decode(sw).every((v,j)=>v===vals[j]),"Sentinel decode");
    }
    return {mapVectors:10000,setVectors:10000,sentinelVectors:10000,negativeCases:true};
}

test("canonical collections, required sentinel arrays and independent wire references",()=>{
    assert.deepEqual(collectionsContracts(api),{mapVectors:10000,setVectors:10000,sentinelVectors:10000,negativeCases:true});
});

test("Unicode map keys follow UTF-8 lexical order instead of UTF-16 code units",()=>{
    const c=api.compileArtemisLayout({kind:"map",key:{kind:"utf8",maxLength:64},value:"u8",maxLength:8});
    const keys=["😀","\ue000","é","aa","a","\ufeff"];
    const sorted=keys.slice().sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)));
    const value=new Map(keys.map((k,i)=>[k,i]));
    const chunks=[Buffer.from([keys.length,0,0,0])];
    for(const k of sorted){const data=Buffer.from(k);const count=Buffer.alloc(4);count.writeUInt32LE(data.length);chunks.push(count,data,Buffer.from([value.get(k)]));}
    const expected=Uint8Array.from(Buffer.concat(chunks));
    assert.deepEqual(c.encode(value),expected);
    assert.deepEqual([...c.decode(expected).keys()],sorted);
});

function allocationContract(make){
    const allocations=[];
    class TrackedBytes extends Uint8Array{
        constructor(...args){super(...args);if(typeof args[0]==="number")allocations.push(args[0]);}
    }
    const {compileArtemisLayout:compile}=make(TrackedBytes);
    const marker=TrackedBytes.of(255),schema={kind:"union",variants:[[0,"u64"],[1,{kind:"sentinelArray",item:"u8",sentinel:marker,maxLength:8}],[2,{kind:"map",key:"u8",value:"u8",maxLength:8}]]};
    const layout=compile(schema),dest=new TrackedBytes(32).fill(99);
    allocations.length=0;
    const check=(ok,msg)=>{if(!ok)throw Error(msg)};
    check(layout.write({tag:0,value:9n},dest,1)===10,"Direct scalar offset");
    check(allocations.length===0,"Unselected sentinel variant allocated staging");
    check(layout.write({tag:2,value:new Map([[2,3],[1,4]])},dest,1)===10,"Map offset");
    check(allocations.length===0,"Map-only variant allocated staging");
    check(layout.write({tag:1,value:[1,2]},dest,1)===5,"Sentinel offset");
    check(allocations.length===1&&allocations[0]===4,"Exactly one staging region");
    allocations.length=0;
    const encoded=layout.encode({tag:1,value:[1,2]});
    check(encoded.length===4&&allocations.length===1&&allocations[0]===4,"Owned encoding uses one output");
    const optional=compile({kind:"option",item:{kind:"sentinelArray",item:"u8",sentinel:marker,maxLength:8}});
    allocations.length=0;
    optional.write(null,dest);
    check(allocations.length===0,"Absent option allocated staging");
    const before=dest.slice();
    let failed=false;try{layout.write({tag:1,value:[255]},dest,1)}catch{failed=true;}
    check(failed&&dest.every((v,i)=>v===before[i]),"Invalid selected variant left destination unchanged");
    return {inactiveStagingAllocations:0,activeStagingAllocations:1,ownedEncodingAllocations:1};
}

test("staging is allocated only for visited sentinel layouts",()=>{
    const vm=require("node:vm"),fs=require("node:fs");
    const source=fs.readFileSync(require.resolve("./binary-core.js"),"utf8");
    const result=allocationContract(Bytes=>{
        // The layout engine builds on the address surface and on nothing else.
        const sibling=name=>{assert.equal(name,"./address-core.js");return require(name);};
        const sandbox={module:{exports:{}},require:sibling,Uint8Array:Bytes,DataView,Map,Set,ArrayBuffer};
        vm.runInNewContext(source,sandbox);return sandbox.module.exports;
    });
    assert.deepEqual(result,{inactiveStagingAllocations:0,activeStagingAllocations:1,ownedEncodingAllocations:1});
});

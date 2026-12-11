"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./binary-core.js");

function contracts(api,previous=api){
    const compile=api.compileArtemisLayout;
    const check=(v,m)=>{if(!v)throw Error(m)};
    const same=(a,b,m)=>check(a.length===b.length&&a.every((v,i)=>v===b[i]),m);
    const rejects=(fn,m)=>{let e;try{fn()}catch(x){e=x}check(e instanceof RangeError,m)};
    const struct=fields=>({kind:"struct",fields});
    const shape=struct([["count","shortU16"],["values",{kind:"array",item:"u64",countFrom:"count",maxLength:1024}],["length","u16"],["data",{kind:"bytes",countFrom:"length",maxLength:256}],["tail","u8"]]);
    const layout=compile(shape,{maxItems:1100,maxBytes:10000});
    const value={count:2,values:[1n,0xffffffffffffffffn],length:3,data:Uint8Array.of(2,4,6),tail:9};
    const gold=Uint8Array.of(2,1,0,0,0,0,0,0,0,255,255,255,255,255,255,255,255,3,0,2,4,6,9);
    same(layout.encode(value),gold,"No duplicate prefixes");check(layout.getSizeFromValue(value)===gold.length,"Exact size");
    check(layout.decode(gold).values[1]===value.values[1],"Decoded u64");same(layout.decode(gold).data,value.data,"Decoded data");
    const out=new Uint8Array(gold.length+7).fill(77);check(layout.write(value,out,3)===3+gold.length,"Offset write");same(out.subarray(3,-4),gold,"Offset content");
    check(layout.read(out,3,out.length-4)[1]===3+gold.length,"Read offset");
    const dest=new Uint8Array(64).fill(88);
    rejects(()=>layout.write({...value,count:3},dest),"Mismatched count");rejects(()=>layout.write({...value,length:2},dest),"Mismatched bytes");
    check(dest.every(x=>x===88),"No writes after invalid preflight");
    for(let i=0;i<gold.length;i++)rejects(()=>layout.decode(gold.subarray(0,i)),"Truncated "+i);
    rejects(()=>layout.decode(Uint8Array.of(...gold,0)),"Trailing data");rejects(()=>layout.decode(Uint8Array.of(255,255,3)),"Oversize count");
    const borrowed=layout.decode(out.subarray(3,-4),{borrowBytes:true}).data;borrowed[0]=99;check(out[22]===99,"Explicit borrow");
    for(const s of [
        {kind:"array",item:"u8",countFrom:"n",maxLength:3},
        struct([["values",{kind:"array",item:"u8",countFrom:"n",maxLength:3}],["n","u8"]]),
        struct([["n","i8"],["values",{kind:"array",item:"u8",countFrom:"n",maxLength:3}]]),
        struct([["n","u8"],["values",{kind:"array",item:"u8",countFrom:"n",maxLength:3,length:3}]]),
        struct([["n","u64"],["data",{kind:"bytes",countFrom:"n",maxLength:3}]]),
        struct([["n","u8"],["nested",struct([["data",{kind:"bytes",countFrom:"n",maxLength:3}]])]])
    ])rejects(()=>compile(s),"Invalid count link");
    const proto=compile(struct([["__proto__","u8"],["data",{kind:"bytes",countFrom:"__proto__",maxLength:4}]]));
    const protoValue=proto.decode(Uint8Array.of(2,8,9));check(Object.getPrototypeOf(protoValue)===Object.prototype&&protoValue.__proto__===2,"Own count property");same(protoValue.data,Uint8Array.of(8,9),"Own dependent field");
    const zero=compile(struct([["n","u32"],["values",{kind:"array",item:struct([]),countFrom:"n",maxLength:1000}]]),{maxItems:8});
    rejects(()=>zero.decode(Uint8Array.of(7,0,0,0)),"Aggregate zero-width budget");rejects(()=>zero.encode({n:7,values:Array(7).fill({})}),"Aggregate encode budget");
    const union=compile({kind:"union",variants:[[0,struct([])],[2,"u64"],[9,struct([["n","u8"],["data",{kind:"bytes",countFrom:"n",maxLength:64}]])]]});
    same(union.encode({tag:0,value:{}}),Uint8Array.of(0),"Unit variant");same(union.encode({tag:2,value:1n}),Uint8Array.of(2,1,0,0,0,0,0,0,0),"Ordinal u64");same(union.encode({tag:9,value:{n:2,data:Uint8Array.of(7,8)}}),Uint8Array.of(9,2,7,8),"Dependent variant");
    check(union.fixedSize===undefined,"Unequal widths");
    const fixed=compile({kind:"union",variants:[[0,"u16"],[255,"i16"]]});
    check(fixed.fixedSize===3,"Equal-width union fixed size");check(fixed.decode(Uint8Array.of(255,255,255)).value===-1,"Signed variant");
    const record=compile(struct([["choice",{kind:"union",variants:[[0,"u16"],[1,"u16"]]}],["end","u8"]]));
    check(record.fieldOffsets.end.offset===3&&record.readField(Uint8Array.of(0,7,0,9),"end")===9,"Projection after fixed union");
    rejects(()=>union.decode(Uint8Array.of(1)),"Unknown tag");rejects(()=>union.decode(Uint8Array.of(9,3,1,2)),"Truncated variant");rejects(()=>union.write({tag:2,value:1},dest),"Invalid variant");
    check(dest.every(x=>x===88),"Variant write preflight");
    rejects(()=>compile({kind:"union",variants:[[0,"u8"],[0,"u8"]]}),"Duplicate tag");rejects(()=>compile({kind:"union",variants:[[256,"u8"]]}),"Out of range tag");rejects(()=>compile({kind:"union",variants:[]}),"Empty union");
    let state=0x913c4ea7;const next=()=>state=(Math.imul(state,1664525)+1013904223)>>>0;
    const baselineShape=struct([["tag","u8"],["amount","u64"],["key",{kind:"bytes",length:32}]]);
    const direct=previous.compileArtemisLayout(baselineShape),updated=compile(baselineShape);
    for(let i=0;i<10000;i++){
        const count=next()%24,length=next()%64,values=Array.from({length:count},()=>BigInt(next())<<32n|BigInt(next())),data=Uint8Array.from({length},()=>next()>>>24),tail=next()&255;
        const v={count,values,length,data,tail},wire=new Uint8Array(1+8*count+2+length+1),view=new DataView(wire.buffer);wire[0]=count;
        for(let j=0;j<count;j++)view.setBigUint64(1+j*8,values[j],true);
        view.setUint16(1+8*count,length,true);wire.set(data,3+8*count);wire[wire.length-1]=tail;
        same(layout.encode(v),wire,"Independent DataView wire");
        const decoded=layout.decode(wire);check(decoded.count===count&&decoded.length===length&&decoded.tail===tail&&decoded.values.every((x,j)=>x===values[j]),"Dependent oracle");same(decoded.data,data,"Data oracle");
        const tag=i%2===0?0:255,num=tag===0?next()%65536:(next()%65536)-32768;
        const variantWire=new Uint8Array(3),dv=new DataView(variantWire.buffer);variantWire[0]=tag;if(tag===0)dv.setUint16(1,num,true);else dv.setInt16(1,num,true);
        same(fixed.encode({tag,value:num}),variantWire,"Variant oracle");check(fixed.decode(variantWire).value===num,"Variant decode");
        const oldValue={tag:tail,amount:BigInt(next())<<32n|BigInt(next()),key:Uint8Array.from({length:32},()=>next()>>>24)};
        same(direct.encode(oldValue),updated.encode(oldValue),"Existing layout parity");
    }
    return {dependentVectors:10000,unionVectors:10000,baselineVectors:10000,negativeCases:true};
}

test("dependent field links, discriminated unions and independent wire vectors",()=>{
    assert.deepEqual(contracts(api),{dependentVectors:10000,unionVectors:10000,baselineVectors:10000,negativeCases:true});
});

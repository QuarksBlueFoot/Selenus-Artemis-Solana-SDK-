"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {compileArtemisLayout:compile} = require("./binary-core.js");
const struct=fields=>({kind:"struct",fields});
const fixed=length=>({kind:"bytes",length});
const vector=(item,maxLength)=>({kind:"array",item,maxLength});
const option=item=>({kind:"option",item});

test("all integer widths, signed edges, little-endian and canonical compact-u16",()=>{
    for(const bits of [8,16,32,64,128,256])for(const signed of [false,true]){
        const c=compile((signed?"i":"u")+bits),b=1n<<BigInt(bits-(signed?1:0));
        const min=signed?-b:0n,max=b-1n,as=n=>bits>=64?n:Number(n);
        for(const value of [min,max,0n,1n]){
            const bytes=c.encode(as(value));assert.equal(c.fixedSize,bits/8);
            const expected=BigInt.asUintN(bits,value);
            assert.deepEqual(bytes,Uint8Array.from({length:bits/8},(_,i)=>Number((expected>>BigInt(i*8))&255n)));
            assert.equal(c.decode(bytes),as(value));
        }
        for(const value of [min-1n,max+1n])assert.throws(()=>c.encode(as(value)),RangeError);
    }
    const short=compile("shortU16");
    for(let n=0;n<=65535;n++){const encoded=short.encode(n);assert.equal(short.decode(encoded),n);assert.equal(short.getSizeFromValue(n),encoded.length);}
    for(const x of [[128],[128,0],[129,128,0],[255,255,4],[128,128,128],[0,0]])assert.throws(()=>short.decode(Uint8Array.from(x)));
    const bool=compile("bool");assert.equal(bool.decode(Uint8Array.of(0)),false);assert.equal(bool.decode(Uint8Array.of(1)),true);assert.throws(()=>bool.decode(Uint8Array.of(2)));
});

test("fixed layout projected fields and mutation/offset ownership",()=>{
    const shape=struct([["owner",fixed(32)],["balance","u64"],["ready","bool"],["flags",{kind:"array",item:"u16",length:3}]]);
    const c=compile(shape);assert.equal(c.fixedSize,47);assert.equal(c.fieldOffsets.balance.offset,32);
    const value={owner:new Uint8Array(32).fill(7),balance:18446744073709551615n,ready:true,flags:[1,2,65535]};
    const encoded=c.encode(value);shape.fields[1][1]="u8";assert.deepEqual(c.decode(encoded),value);
    const dest=new Uint8Array(60).fill(99);assert.equal(c.write(value,dest,5),52);
    assert.deepEqual(dest.subarray(5,52),encoded);assert.equal(dest[4],99);assert.equal(dest[52],99);
    assert.deepEqual(c.read(dest,5,52),[value,52]);assert.equal(c.readField(dest,"balance",5,52),value.balance);
    assert.throws(()=>c.read(dest,5,51));assert.throws(()=>c.readField(dest,"balance",5,44));
    const borrowed=c.readField(dest,"owner",5,52,{borrowBytes:true});const owned=c.readField(dest,"owner",5,52);
    borrowed[0]=22;assert.equal(dest[5],22);assert.equal(owned[0],7);
    const malformed=encoded.slice();malformed[40]=2;assert.equal(c.readField(malformed,"balance"),value.balance);assert.throws(()=>c.decode(malformed));
    const untouched=new Uint8Array(60).fill(99);assert.throws(()=>c.write({...value,ready:5},untouched,5));assert.ok(untouched.every(x=>x===99));
    assert.throws(()=>c.write({...value,owner:dest.subarray(0,32)},dest));
    const evil=compile(struct([["__proto__","u8"],["constructor","u16"]]));const decoded=evil.decode(Uint8Array.of(1,2,0));
    assert.equal(Object.getPrototypeOf(decoded),Object.prototype);assert.equal(decoded.__proto__,1);assert.equal(decoded.constructor,2);
    assert.throws(()=>compile(struct([["x","u8"],["x","u16"]])));
});

test("Borsh-shaped Unicode, byte/count prefixes, options and bounded cursors",()=>{
    const c=compile(struct([["seq","u32"],["name",{kind:"utf8",maxLength:64}],["amounts",vector("u64",8)],["memo",option({kind:"bytes",maxLength:32})]]),{maxBytes:256,maxItems:8});
    const value={seq:7,name:"é🛰",amounts:[1n,18446744073709551615n],memo:Uint8Array.of(1,2,3)};
    const expected=Uint8Array.from([7,0,0,0,6,0,0,0,0xc3,0xa9,0xf0,0x9f,0x9b,0xb0,2,0,0,0,1,0,0,0,0,0,0,0,...Array(8).fill(255),1,3,0,0,0,1,2,3]);
    assert.deepEqual(c.encode(value),expected);assert.deepEqual(c.decode(expected),value);assert.equal(c.getSizeFromValue(value),expected.length);
    assert.deepEqual(c.decode(c.encode({...value,memo:null})),{...value,memo:null});
    for(let i=0;i<expected.length;i++)assert.throws(()=>c.decode(expected.subarray(0,i)),undefined,"truncated "+i);
    assert.throws(()=>c.decode(Uint8Array.from([...expected,0])));assert.throws(()=>c.readField(expected,"amounts"));
    for(const name of ["\ud800","\udc00","🛰".repeat(17)])assert.throws(()=>c.encode({...value,name}));
    const string=compile({kind:"utf8",maxLength:16});assert.equal(string.decode(string.encode("\ufeffhi")),"\ufeffhi");
    assert.throws(()=>string.decode(Uint8Array.of(2,0,0,0,0xc3,0x28)));
    const nested=compile(vector(vector(struct([]),1000),1000),{maxItems:10,maxBytes:100});
    assert.throws(()=>nested.decode(Uint8Array.of(2,0,0,0,5,0,0,0,5,0,0,0)),/item budget/);
    assert.throws(()=>nested.encode([Array(5).fill({}),Array(5).fill({})]),/item budget/);
    const zeros=compile(vector(struct([]),1000),{maxItems:2});assert.deepEqual(zeros.decode(Uint8Array.of(2,0,0,0)),[{},{}]);assert.throws(()=>zeros.decode(Uint8Array.of(3,0,0,0)));
    assert.throws(()=>compile(vector("u64",1000)).decode(Uint8Array.of(255,255,255,255)));
    assert.throws(()=>compile(vector("u64",1000)).decode(new Uint8Array(0)));
    assert.throws(()=>compile(option("u8")).decode(Uint8Array.of(2)));
    assert.throws(()=>compile("u64",{maxBytes:7}));
    const explosive=compile(vector(struct(Array.from({length:100},(_,i)=>[String(i),struct([])])),1000),{maxItems:1000});
    assert.throws(()=>explosive.decode(Uint8Array.of(100,0,0,0)),/item budget/);
    assert.throws(()=>compile(struct([])).encode(null));
    const cyclic={kind:"option"};cyclic.item=cyclic;assert.throws(()=>compile(cyclic));
});

test("20,000 independent DataView golden layouts and projected reads",()=>{
    const c=compile(struct([["slot","u64"],["count","u32"],["delta","i64"],["active","bool"],["id",fixed(32)]]));
    let state=0x2a4de3b1;const next=()=>state=(Math.imul(state,1664525)+1013904223)>>>0;
    for(let i=0;i<20000;i++){
        const slot=(BigInt(next())<<32n)|BigInt(next()),count=next(),delta=BigInt.asIntN(64,(BigInt(next())<<32n)|BigInt(next()));
        const active=Boolean(next()&1),id=Uint8Array.from({length:32},()=>next()>>>24),value={slot,count,delta,active,id};
        const raw=new Uint8Array(53),v=new DataView(raw.buffer);v.setBigUint64(0,slot,true);v.setUint32(8,count,true);v.setBigInt64(12,delta,true);v.setUint8(20,active?1:0);raw.set(id,21);
        assert.deepEqual(c.encode(value),raw);assert.deepEqual(c.decode(raw),value);assert.equal(c.readField(raw,"delta"),delta);
    }
});


test("composable facade distinguishes fixed and variable offsets without weakening exact decode",()=>{
    const {asArtemisCodec}=require("./binary-core.js");
    const fixedLayout=compile("u64"),variableLayout=compile({kind:"utf8",maxLength:32});
    const fixedCodec=asArtemisCodec(fixedLayout),variableCodec=asArtemisCodec(variableLayout);
    assert.equal(fixedCodec.fixedSize,8);assert.equal("fixedSize" in variableCodec,false);
    assert.equal(variableCodec.getSizeFromValue("é"),6);
    const out=new Uint8Array(20).fill(99);
    const at=fixedCodec.write(18446744073709551615n,out,2);
    const end=variableCodec.write("é",out,at);
    assert.equal(end,16);assert.equal(out[1],99);assert.equal(out[end],99);
    assert.deepEqual(fixedCodec.read(out,2),[18446744073709551615n,10]);
    assert.deepEqual(variableCodec.read(out,at),["é",16]);
    assert.equal(fixedCodec.decode(out,2),18446744073709551615n);
    assert.equal(variableCodec.decode(out,at),"é");
    assert.throws(()=>fixedLayout.decode(out));assert.throws(()=>variableLayout.decode(out.subarray(at)));
    assert.deepEqual(fixedCodec.read(out.subarray(1),1),[18446744073709551615n,9]);
    assert.throws(()=>fixedCodec.read(out,13));
    const empty=asArtemisCodec(compile({kind:"struct",fields:[]}));assert.equal(empty.fixedSize,0);
});

test("wide integers and IEEE floats project from unaligned windows", () => {
    const shape = struct([["tag", "u8"], ["delta", "i256"], ["total", "u256"], ["rate", "f32"], ["limit", "f64"]]);
    const layout = compile(shape);
    const value = { tag: 4, delta: -(1n << 240n) + 19n, total: (1n << 255n) + 22n, rate: -0, limit: Number.MIN_VALUE };
    const target = new Uint8Array(89).fill(92).subarray(3);
    assert.equal(layout.write(value, target, 1), 78);
    assert.deepEqual(layout.read(target, 1, 78), [value, 78]);
    for (const name of Object.keys(value)) assert.equal(layout.readField(target, name, 1, 78), value[name]);
    assert.equal(target[0], 92);
    assert.equal(target[78], 92);
    const before = target.slice();
    for (const patch of [{ delta: 1n << 255n }, { total: -1n }, { limit: 7n }, { rate: "1.1" }]) {
        assert.throws(() => layout.write({ ...value, ...patch }, target, 1), RangeError);
        assert.deepEqual(target, before);
    }
    for (const scalar of ["f32", "f64"]) {
        const codec = compile(scalar);
        for (const v of [Math.PI, -0, NaN, Infinity, -Infinity, Number.MIN_VALUE]) {
            assert.equal(codec.decode(codec.encode(v)), scalar === "f32" ? Math.fround(v) : v);
        }
        assert.throws(() => compile({ kind: "set", item: scalar, maxLength: 1 }), RangeError);
        assert.throws(() => compile({ kind: "map", key: scalar, value: "bool", maxLength: 1 }), RangeError);
    }
});

test("a byte count bounds only its payload, including nested remainders and write schedules", () => {
    const wrap = (item, maxLength = 64) => ({ kind: "sizePrefix", prefix: "u16", maxLength, item });
    const hidden = { kind: "hiddenPrefix", bytes: Uint8Array.of(9), item: wrap({ kind: "bytes", maxLength: 3, remainder: true }) };
    const codec = compile(struct([["body", wrap(struct([["value", hidden], ["flag", "bool"]]))], ["next", "u8"]]));
    const input = { body: { value: Uint8Array.of(6, 7), flag: true }, next: 8 };
    const bytes = Uint8Array.of(6, 0, 9, 2, 0, 6, 7, 1, 8);
    assert.equal(codec.getSizeFromValue(input), bytes.length);
    assert.deepEqual(codec.encode(input), bytes);
    assert.deepEqual(codec.decode(bytes), input);
    const frame = new Uint8Array(bytes.length + 5).fill(13);
    assert.equal(codec.write(input, frame, 2), 2 + bytes.length);
    assert.deepEqual(codec.read(frame, 2), [input, 2 + bytes.length]);
    for (const [at, n] of [[0, 5], [0, 7], [2, 10], [3, 1], [3, 3]]) {
        const bad = bytes.slice();
        bad[at] = n;
        assert.throws(() => codec.decode(bad), RangeError);
    }
    const fixed = compile(wrap("u16", 2));
    assert.equal(fixed.fixedSize, 4);
    assert.deepEqual(fixed.encode(513), Uint8Array.of(2, 0, 1, 2));
    assert.throws(() => compile(wrap("u32", 3)), RangeError);
    const short = compile(wrap({ kind: "utf8", maxLength: 8, remainder: true }, 2));
    assert.throws(() => short.encode("\u20ac"), RangeError);
    assert.throws(() => short.decode(Uint8Array.of(3, 0, 65, 66, 67)), RangeError);
});

test("insertion-ordered maps preserve text key order and reject repeated wire keys", () => {
    const schema = { kind: "map", order: "insertion", maxLength: 4, prefix: "u8", key: { kind: "utf8", maxLength: 8, prefix: "u8" }, value: "u8" };
    const codec = compile(schema);
    const pairs = [["z", 1], ["a", 2]];
    const wire = Uint8Array.of(2, 1, 122, 1, 1, 97, 2);
    assert.deepEqual(codec.encode(new Map(pairs)), wire);
    assert.deepEqual([...codec.decode(wire)], pairs);
    assert.throws(() => codec.decode(Uint8Array.of(2, 1, 97, 1, 1, 97, 2)), /duplicate/);
    assert.throws(() => compile({ ...schema, key: fixed(1) }), RangeError);
    const array = { kind: "array", zeroTerminated: true, remainder: true, maxLength: 1 };
    assert.throws(() => compile({ ...array, item: "u16" }), RangeError);
    assert.throws(() => compile({ ...array, item: { kind: "union", tag: "u16", variants: [[0, "u8"]] } }), RangeError);
});

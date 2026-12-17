"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("./text-core.js"), "utf8");
const { createArtemisTextCodec: create } = require("./text-core.js");
// The module run from its source asks for the one module it uses, the 32-byte address conversion.
const needs = name => { assert.equal(name, "./address-core.js"); return require("./address-core.js"); };

function referenceCases(factory) {
    let seed = 0x93a576b2;
    const next = () => { seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed>>>24; };
    const codecs = ["hex","base64","base64url"].map(format=>[format,factory(format)]);
    for(let i=0;i<10000;i++) {
        const parent=Uint8Array.from({length:i%1000+5},next),bytes=parent.subarray(2,-3);
        for(const [format,codec] of codecs) {
            const expected=Buffer.from(bytes).toString(format);
            assert.equal(codec.decode(bytes),expected);
            assert.deepEqual(codec.encode(expected),bytes);
            const dest=new Uint8Array(bytes.length+4).fill(91);
            assert.equal(codec.write(expected,dest,2),bytes.length+2);
            assert.deepEqual(dest.subarray(2,-2),bytes);
            assert.equal(dest[0],91);assert.equal(dest.at(-1),91);
        }
    }
}

test("portable text operations match Node reference with nonzero array offsets",()=>{
    referenceCases(format=>create(format,{backend:"portable"}));
});

test("native capability dispatch is validated first and direct writes do not allocate via native decode",()=>{
    const calls=[];
    class NativeBytes extends Uint8Array {
        static fromHex(text){calls.push(["fromHex",text]);return NativeBytes.from(Buffer.from(text,"hex"));}
        static fromBase64(text,opts){calls.push(["fromBase64",opts.alphabet,opts.lastChunkHandling]);return NativeBytes.from(Buffer.from(text,opts.alphabet));}
        toHex(){calls.push(["toHex"]);return Buffer.from(this).toString("hex");}
        toBase64(opts){calls.push(["toBase64",opts.alphabet,opts.omitPadding]);const b=Buffer.from(this).toString(opts.alphabet);return opts.omitPadding?b.replace(/=+$/,""):b.padEnd(Math.ceil(b.length/4)*4,"=");}
    }
    const sandbox={module:{exports:{}},require:needs,Uint8Array:NativeBytes,Int8Array};
    vm.runInNewContext(source,sandbox);
    const make=sandbox.module.exports.createArtemisTextCodec;
    const b64=make("base64"),url=make("base64url"),hex=make("hex"),odd=make("hex",{oddHex:"low-nibble"});
    assert.equal(b64.decode(NativeBytes.of(255)),"/w==");
    assert.equal(url.decode(NativeBytes.of(255)),"_w");
    assert.equal(hex.decode(NativeBytes.of(255)),"ff");
    assert.equal(b64.encode("/w==")[0],255);assert.equal(url.encode("_w")[0],255);assert.equal(hex.encode("ff")[0],255);
    assert.equal(calls.length,6);
    assert.deepEqual(calls[3],["fromBase64","base64","strict"]);
    assert.deepEqual(calls[4],["fromBase64","base64url","loose"]);
    assert.throws(()=>b64.encode("/x=="));assert.throws(()=>hex.encode("zz"));
    assert.equal(odd.encode("f")[0],15);
    const out=new NativeBytes(1);b64.write("/w==",out);assert.equal(out[0],255);
    make("base64",{backend:"portable"}).encode("/w==");
    assert.equal(calls.length,6);
});

const nativeAvailable=[Uint8Array.fromHex,Uint8Array.fromBase64,Uint8Array.prototype.toHex,Uint8Array.prototype.toBase64].every(fn=>typeof fn==="function");
test("required native runtime exposes the complete typed-array conversion surface", {skip:process.env.ARTEMIS_REQUIRE_NATIVE_TEXT!=="1"},()=>{
    assert.ok(nativeAvailable,"Native text capability required for this qualification job");
});
test("actual native typed-array backend matches the portable reference",{skip:!nativeAvailable},()=>{
    referenceCases(format=>create(format));
});

test("UTF-8 asks the platform only where the platform is faster and strict, and needs neither encoder nor decoder",()=>{
    const calls=[];
    const load=globals=>{
        const sandbox={module:{exports:{}},require:needs,Uint8Array,Uint16Array,Int8Array,...globals};
        vm.runInNewContext(source,sandbox);
        return sandbox.module.exports.createArtemisTextCodec;
    };
    class Encoder{
        encode(text){calls.push("encode");return new TextEncoder().encode(text);}
        encodeInto(text,out){calls.push("encodeInto");return new TextEncoder().encodeInto(text,out);}
    }
    class Decoder{
        constructor(label,options){this.inner=new TextDecoder(label,options);}
        decode(bytes){calls.push("decode");return this.inner.decode(bytes);}
    }
    const outcome=fn=>{try{return fn();}catch(error){return error.name;}};
    const short="é".repeat(32),long="é".repeat(32)+"a";
    const make=load({TextEncoder:Encoder,TextDecoder:Decoder});
    const codec=make("utf8");
    // Creating a codec tries the decoder on a byte order mark and on a surrogate half, and nothing else.
    assert.deepEqual(calls.splice(0),["decode","decode"]);
    // Sixty-four bytes are written in place; sixty-five go to the platform.
    assert.equal(codec.encode(short).length,64);
    const out=new Uint8Array(80);
    assert.equal(codec.write(short,out,3),67);
    assert.deepEqual(calls.splice(0),[]);
    assert.deepEqual(Array.from(codec.encode(long)),Array.from(new TextEncoder().encode(long)));
    assert.equal(codec.write(long,out,3),68);
    assert.deepEqual(Array.from(out.subarray(3,68)),Array.from(new TextEncoder().encode(long)));
    assert.deepEqual(calls.splice(0),["encode","encodeInto"]);
    // The platform's encoder is never shown a string it would repair.
    assert.equal(outcome(()=>codec.encode(long+"\ud800")),"RangeError");
    assert.equal(outcome(()=>codec.write(long+"\ud800",new Uint8Array(200),0)),"RangeError");
    assert.deepEqual(calls.splice(0),[]);
    // A strict decoder reads every length, and a range is checked before it is asked.
    assert.equal(codec.decode(Uint8Array.of(0x6f,0x6b)),"ok");
    assert.equal(outcome(()=>codec.decode(Uint8Array.of(0xff))),"TypeError");
    assert.deepEqual(calls.splice(0),["decode","decode"]);
    assert.equal(outcome(()=>codec.readRange(Uint8Array.of(0x6f,0x6b),1,3)),"RangeError");
    assert.deepEqual(calls.splice(0),[]);
    // The portable backend asks for nothing.
    const portable=make("utf8",{backend:"portable"});
    assert.equal(portable.decode(portable.encode(long)),long);
    portable.write(long,out,0);
    assert.deepEqual(calls.splice(0),[]);
    // An encoder with no encodeInto, as some older engines have, still writes in place.
    const plain=load({TextEncoder:class{encode(text){calls.push("encode");return new TextEncoder().encode(text);}}})("utf8");
    assert.equal(plain.write(long,out,1),66);
    assert.deepEqual(Array.from(out.subarray(1,66)),Array.from(new TextEncoder().encode(long)));
    assert.deepEqual(calls.splice(0),[]);
    // A platform whose encoder answers with the wrong number of bytes is not believed: the text is written here.
    const expected=Array.from(new TextEncoder().encode(long));
    const wrong=load({TextEncoder:class{encode(){return new Uint8Array(3);}encodeInto(){return {read:0,written:3};}}})("utf8");
    assert.deepEqual(Array.from(wrong.encode(long)),expected);
    out.fill(0);
    assert.equal(wrong.write(long,out,2),67);
    assert.deepEqual(Array.from(out.subarray(2,67)),expected);
    assert.equal(wrong.encode("ok").length,2);
    // Nor is one that answers with something other than a byte array, even of the right length.
    const loose=load({TextEncoder:class{encode(text){return Array.from(new TextEncoder().encode(text));}}})("utf8");
    assert.ok(loose.encode(long) instanceof Uint8Array);
    assert.deepEqual(Array.from(loose.encode(long)),expected);
    // V8 14.6 stops before a last character between U+0400 and U+07FF when the destination is exactly as long as
    // the text. This encoder does the same, and leaves the bytes it skipped as they were.
    const cyrillic="\u0436".repeat(40);
    const stopping=load({TextEncoder:class{
        encode(text){return new TextEncoder().encode(text);}
        encodeInto(text,into){calls.push("encodeInto");return new TextEncoder().encodeInto(text.slice(0,-1),into);}
    }})("utf8");
    const whole=new Uint8Array(84).fill(9);
    assert.equal(stopping.write(cyrillic,whole,2),82);
    assert.deepEqual(Array.from(whole.subarray(2,82)),Array.from(new TextEncoder().encode(cyrillic)));
    assert.deepEqual([whole[0],whole[1],whole[82],whole[83]],[9,9,9,9]);
    assert.deepEqual(calls.splice(0),["encodeInto"]);
    // One that writes past what it was asked for is shown only the bytes the string was measured to need.
    const greedy=load({TextEncoder:class{encode(){return new Uint8Array(3);}encodeInto(text,into){into.fill(1);return {read:text.length,written:into.length};}}})("utf8");
    const guarded=new Uint8Array(80).fill(9);
    assert.equal(greedy.write(long,guarded,5),70);
    assert.ok(guarded.subarray(0,5).every(byte=>byte===9)&&guarded.subarray(5,70).every(byte=>byte===1)&&guarded.subarray(70).every(byte=>byte===9));
    // With neither global, as on an engine that has no text encoding at all, and with decoders that are not strict.
    const lenient=class{decode(bytes){return new TextDecoder("utf-8",{ignoreBOM:true}).decode(bytes);}};
    const stripping=class{decode(bytes){return new TextDecoder("utf-8",{fatal:true}).decode(bytes);}};
    const refusing=class{constructor(){throw new RangeError("No options");}};
    const text="π 😀 "+long,bytes=new TextEncoder().encode(text);
    for(const globals of [{},{TextDecoder:lenient},{TextDecoder:stripping},{TextDecoder:refusing}]){
        const bare=load(globals)("utf8");
        assert.deepEqual(Array.from(bare.encode(text)),Array.from(bytes));
        assert.equal(bare.decode(bytes),text);
        assert.equal(bare.decode(Uint8Array.of(0xef,0xbb,0xbf,0x41)),"\ufeffA");
        for(const bad of [[0x41,0xff],[0xed,0xa0,0x80],[...bytes,0xc3]])assert.equal(outcome(()=>bare.decode(Uint8Array.from(bad))),"TypeError");
    }
});

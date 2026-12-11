"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("./text-core.js"), "utf8");
const { createArtemisTextCodec: create } = require("./text-core.js");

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
    const sandbox={module:{exports:{}},Uint8Array:NativeBytes,Int8Array};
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

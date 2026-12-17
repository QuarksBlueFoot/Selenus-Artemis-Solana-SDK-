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

test("Base58 of any bounded length matches a bigint reference and leaves a destination untouched on failure",()=>{
    const {createArtemisTextCodec:create}=api;
    const codec=create("base58");
    // Written out separately from the implementation's alphabet constant.
    const digits="123456789"+"ABCDEFGH"+"JKLMN"+"PQRSTUVWXYZ"+"abcdefghijk"+"mnopqrstuvwxyz";
    assert.equal(digits.length,58);
    function reference(bytes){
        let zeros=0;while(zeros<bytes.length&&bytes[zeros]===0)zeros++;
        let n=0n;for(const b of bytes)n=n*256n+BigInt(b);
        let out="";while(n>0n){out=digits[Number(n%58n)]+out;n/=58n;}
        return "1".repeat(zeros)+out;
    }
    for(const [text,expected] of [["Hello World!","2NEpo7TZRRrLZSi2U"],["","" ],["\0\0a","112g"]])
        assert.equal(codec.decode(Uint8Array.from(text,c=>c.charCodeAt(0))),expected);
    assert.equal(codec.decode(new Uint8Array(32)),"1".repeat(32));
    assert.equal(codec.decode(new Uint8Array(64).fill(255)).length,88);
    let state=0x5eed58;
    const next=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state>>>24;};
    // Every length through 300 covers each partial digit group and limb parity.
    for(let i=0;i<20000;i++){
        const length=i<=300?i:next()%130;
        const bytes=Uint8Array.from({length},()=>next()<48?0:next());
        const text=reference(bytes);
        assert.equal(codec.decode(bytes),text);
        assert.deepEqual(codec.encode(text),bytes);
        if(i%16===0){
            assert.equal(codec.getSizeFromValue(text),length);
            const out=new Uint8Array(length+2).fill(17);
            assert.equal(codec.write(text,out,1),length+1);
            assert.deepEqual(out.subarray(1,-1),bytes);
            assert.equal(out[0]+out[length+1],34);
        }
    }
    for(const fill of [0,1,255]){
        const full=new Uint8Array(4096).fill(fill);
        assert.equal(codec.decode(full),reference(full));
        assert.deepEqual(codec.encode(reference(full)),full);
    }
    const window=Uint8Array.of(9,0,0,7,200,9);
    assert.equal(codec.readRange(window,1,5),reference(window.subarray(1,5)));
    for(const invalid of ["0","O","I","l","3 3","3\n","\u00e91","+","1".repeat(4097),reference(new Uint8Array(4097).fill(1))])
        assert.throws(()=>codec.encode(invalid),RangeError);
    assert.throws(()=>codec.encode(7),RangeError);
    const signature=create("base58",{maxBytes:64});
    assert.equal(signature.encode(reference(new Uint8Array(64).fill(255))).length,64);
    assert.throws(()=>signature.encode(reference(new Uint8Array(65).fill(255))),RangeError);
    assert.throws(()=>signature.encode("1".repeat(65)),RangeError);
    assert.throws(()=>signature.decode(new Uint8Array(65)),RangeError);
    const destination=new Uint8Array(8).fill(93);
    assert.throws(()=>codec.write("2NEpo7TZRRrLZSi2U",destination,0),RangeError);
    assert.throws(()=>codec.write("2NEp0",destination,0),RangeError);
    assert.ok(destination.every(x=>x===93));
    assert.throws(()=>create("base58",{maxBytes:4097}),RangeError);
    assert.throws(()=>create("base58",{padding:"omitted"}),RangeError);
    assert.throws(()=>create("base58",{oddHex:"reject"}),RangeError);
});

// Thirty-two bytes take the conversion written for addresses. Text of 32 to 44 digits is tried
// there first, and whatever it refuses is read by the general conversion, which decides.
test("Base58 of 32 bytes and of text as long as an address agrees with the bigint reference",()=>{
    const {createArtemisTextCodec:create}=api;
    const codec=create("base58"),digits="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    const reference=bytes=>{
        let zeros=0;while(zeros<bytes.length&&bytes[zeros]===0)zeros++;
        let n=0n;for(const b of bytes)n=n*256n+BigInt(b);
        let out="";while(n>0n){out=digits[Number(n%58n)]+out;n/=58n;}
        return "1".repeat(zeros)+out;
    };
    // What a string of digits stands for, by bigint: its leading '1' digits are zero bytes.
    const bytesOf=text=>{
        let ones=0;while(ones<text.length&&text[ones]==="1")ones++;
        let n=0n;for(const c of text)n=n*58n+BigInt(digits.indexOf(c));
        const out=[];while(n>0n){out.unshift(Number(n&255n));n>>=8n;}
        return Uint8Array.from([...new Array(ones).fill(0),...out]);
    };
    let state=0x32b58;
    const next=()=>{state^=state<<13;state^=state>>>17;state^=state<<5;state>>>=0;return state>>>8;};
    for(let i=0;i<6000;i++){
        // Whole keys, keys with zero bytes in front, and keys of a few distinct bytes.
        const bytes=Uint8Array.from({length:32},()=>i%5===4?(next()&1?255:0):next()&255);
        if(i%3===1)bytes.fill(0,0,next()%33);
        const text=reference(bytes),copy=bytes.slice();
        assert.equal(codec.decode(bytes),text);
        assert.deepEqual(codec.encode(text),bytes);
        assert.deepEqual(bytes,copy);
        if(i%8===0){
            // The same 32 bytes inside a longer array, by offset and by range, and as a Buffer.
            const wide=new Uint8Array(41).fill(i&255);wide.set(bytes,5);
            assert.equal(codec.readRange(wide,5,37),text);
            assert.equal(codec.decode(wide.subarray(5,37)),text);
            assert.equal(codec.decode(wide,9),reference(wide.subarray(9)));
            assert.equal(codec.decode(Buffer.from(bytes)),text);
            assert.equal(codec.getSizeFromValue(text),32);
            const out=new Uint8Array(36).fill(17);
            assert.equal(codec.write(text,out,2),34);
            assert.deepEqual(out.subarray(2,34),bytes);
            assert.deepEqual([out[0],out[1],out[34],out[35]],[17,17,17,17]);
        }
    }
    // What decoding returns is the caller's own, apart from anything decoded later.
    const one=codec.encode(reference(new Uint8Array(32).fill(7))),two=codec.encode(reference(new Uint8Array(32).fill(7)));
    one.fill(0);
    assert.deepEqual(two,new Uint8Array(32).fill(7));
    // Text of 32 to 44 digits that is not 32 bytes: shorter values, longer ones, and digits in any order.
    for(let i=0;i<6000;i++){
        let text="";const length=30+next()%17;
        for(let k=0;k<length;k++)text+=digits[k<i%9?0:next()%58];
        const bytes=bytesOf(text);
        assert.equal(reference(bytes),text);
        assert.deepEqual(codec.encode(text),bytes,text);
        assert.equal(codec.getSizeFromValue(text),bytes.length);
        assert.equal(codec.decode(bytes),text);
    }
    for(const length of [22,23,24,25,30,31,33,34]){
        const bytes=Uint8Array.from({length},(_, i)=>251-i),text=reference(bytes);
        assert.deepEqual(codec.encode(text),bytes);
        assert.equal(codec.decode(bytes),text);
    }
    const past=reference(Uint8Array.of(1,...new Uint8Array(32)));
    assert.equal(past.length,44);
    assert.deepEqual(codec.encode(past),Uint8Array.of(1,...new Uint8Array(32)));
    assert.deepEqual(codec.encode("1".repeat(33)),new Uint8Array(33));
    assert.deepEqual(codec.encode("1".repeat(31)+"2"),Uint8Array.of(...new Uint8Array(31),1));
    assert.deepEqual(codec.encode("1".repeat(44)),new Uint8Array(44));
    // A codec bounded below 32 bytes refuses an address, and one bounded at 32 takes nothing longer.
    const key=reference(new Uint8Array(32).fill(200)),short=reference(new Uint8Array(31).fill(200));
    assert.throws(()=>create("base58",{maxBytes:31}).encode(key),/Base58 exceeds byte bound/);
    assert.throws(()=>create("base58",{maxBytes:31}).encode("1".repeat(32)),/Base58 exceeds byte bound/);
    assert.deepEqual(create("base58",{maxBytes:31}).encode(short),new Uint8Array(31).fill(200));
    assert.throws(()=>create("base58",{maxBytes:31}).decode(new Uint8Array(32)),RangeError);
    const exact=create("base58",{maxBytes:32});
    assert.deepEqual(exact.encode(key),new Uint8Array(32).fill(200));
    assert.equal(exact.decode(new Uint8Array(32).fill(200)),key);
    assert.throws(()=>exact.encode(past),/Base58 exceeds byte bound/);
    assert.throws(()=>exact.encode("1".repeat(33)),/Base58 exceeds byte bound/);
    // What is not Base58 is refused in this codec's own words at any length.
    for(const at of [0,16,31,43]){
        for(const bad of ["0","O","I","l"," ","\u00e9","\u0131","\ud83d"]){
            const chars="2".repeat(44).split("");chars[at]=bad;
            assert.throws(()=>codec.encode(chars.join("")),error=>error instanceof RangeError&&error.message==="Invalid Base58 digit");
            assert.throws(()=>codec.encode(chars.slice(0,32).join("")+(at>31?bad:"")),error=>error instanceof RangeError&&error.message==="Invalid Base58 digit");
        }
    }
});

test("UTF-8 is strict in both directions and the same on the portable and platform paths",()=>{
    const {createArtemisTextCodec:create}=api;
    const codecs=[create("utf8"),create("utf8",{backend:"portable"})];
    // The language's own URI functions are a second strict UTF-8 implementation on every engine.
    const pairs=Array.from({length:256},(_,i)=>"%"+(i<16?"0":"")+i.toString(16));
    const oracleDecode=bytes=>{let escaped="";for(const b of bytes)escaped+=pairs[b];return decodeURIComponent(escaped);};
    const oracleEncode=text=>{
        const escaped=encodeURIComponent(text),out=[];
        for(let i=0;i<escaped.length;i++){
            if(escaped[i]==="%"){out.push(parseInt(escaped.slice(i+1,i+3),16));i+=2;}else out.push(escaped.charCodeAt(i));
        }
        return Uint8Array.from(out);
    };
    const outcome=fn=>{try{return {value:fn()};}catch(error){return {error:error.name};}};
    let state=0x7f4a7c15;
    const next=()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return (state>>>0)/4294967296;};
    // Each width at both of its ends, a byte order mark, NUL, and characters either side of the surrogates.
    const alphabet=["a","Z","~","\u0000","\u007f","\u0080","\u00e9","\u07ff","\u0800","\u20ac","\ufeff","\ud7ff","\ue000","\uffff","\u{10000}","\u{1f600}",
        // Each of the five high bits of a code point past U+FFFF, alone and together.
        "\u{20000}","\u{3ffff}","\u{40000}","\u{80000}","\u{efffd}","\u{100000}","\u{10ffff}"];
    const sizes=[0,1,2,3,7,21,63,64,65,66,200,4094,4095,4096,4097,4098,9000];
    for(const size of sizes)for(let round=0;round<(size<300?40:3);round++){
        let text="";
        while(text.length<size)text+=alphabet[Math.floor(next()*alphabet.length)];
        const expected=oracleEncode(text);
        for(const codec of codecs){
            assert.equal(codec.getSizeFromValue(text),expected.length);
            assert.deepEqual(codec.encode(text),expected);
            const out=new Uint8Array(expected.length+3).fill(17);
            assert.equal(codec.write(text,out,2),expected.length+2);
            assert.deepEqual(out.subarray(2,-1),expected);
            assert.equal(out[0]+out[1]+out[out.length-1],51);
            assert.equal(codec.decode(expected),text);
            assert.equal(codec.readRange(out,2,out.length-1),text);
            assert.deepEqual(codec.read(out.subarray(2,-1),0),[text,expected.length]);
        }
    }
    // Half of a surrogate pair has no encoding: nothing is written and nothing is measured.
    for(const text of ["\ud800","\udbff","\udc00","\udfff","\u0061\ud83d","\ude00\u0061","\ud83d\u0061","\udc00\ud800","\ud83d\ud83d\ude00","x".repeat(70)+"\ud800",
        // Two second halves are not a pair, whichever they are.
        "\udc00\udc00","\udfff\udfff","\udc00\udfff","\ude00\ude00\u0061"]){
        const out=new Uint8Array(96).fill(9);
        for(const codec of codecs){
            assert.throws(()=>codec.encode(text),RangeError);
            assert.throws(()=>codec.getSizeFromValue(text),RangeError);
            assert.throws(()=>codec.write(text,out,0),RangeError);
        }
        assert.ok(out.every(byte=>byte===9));
        assert.throws(()=>encodeURIComponent(text),URIError);
    }
    // Each way bytes fail to be UTF-8, and the edges that are valid.
    const refused=[[0x80],[0xbf],[0xc0,0x80],[0xc1,0xbf],[0xc2],[0xc2,0x41],[0xe0,0x80,0x80],[0xe0,0x9f,0xbf],[0xe2,0x82],[0xe2,0x28,0xa1],
        [0xed,0xa0,0x80],[0xed,0xbf,0xbf],[0xf0,0x80,0x80,0x80],[0xf0,0x8f,0xbf,0xbf],[0xf0,0x9f,0x98],[0xf4,0x90,0x80,0x80],[0xf5,0x80,0x80,0x80],
        [0xf8,0x88,0x80,0x80,0x80],[0xf9,0x80,0x80,0x80],[0xfb,0xbf,0xbf,0xbf],[0xfc,0x84,0x80,0x80,0x80,0x80],[0xfe],[0xff],[0x41,0xe2,0x82],[0xf0,0x9f,0x98,0x41]];
    for(const bytes of refused){
        assert.throws(()=>oracleDecode(bytes),URIError,bytes.join(" "));
        for(const codec of codecs)assert.throws(()=>codec.decode(Uint8Array.from(bytes)),TypeError,bytes.join(" "));
        // The same bytes after seventy valid ones, where the platform's decoder would be the one reading.
        const long=Uint8Array.from([...new Array(70).fill(0x61),...bytes]);
        for(const codec of codecs)assert.throws(()=>codec.decode(long),TypeError,bytes.join(" "));
    }
    for(const bytes of [[0xc2,0x80],[0xdf,0xbf],[0xe0,0xa0,0x80],[0xed,0x9f,0xbf],[0xee,0x80,0x80],[0xef,0xbf,0xbf],[0xf0,0x90,0x80,0x80],[0xf4,0x8f,0xbf,0xbf],[0xef,0xbb,0xbf,0x41]]){
        const text=oracleDecode(bytes);
        for(const codec of codecs){
            assert.equal(codec.decode(Uint8Array.from(bytes)),text);
            assert.deepEqual(codec.encode(text),Uint8Array.from(bytes));
        }
    }
    // Arbitrary bytes, weighted toward lead and continuation bytes: the oracle's text or a refusal where it refuses.
    let accepted=0,rejected=0;
    for(let round=0;round<20000;round++){
        const bytes=new Uint8Array(Math.floor(next()*12));
        for(let i=0;i<bytes.length;i++){
            const roll=next();
            bytes[i]=roll<0.3?Math.floor(next()*128):roll<0.6?0x80+Math.floor(next()*64):roll<0.9?0xc0+Math.floor(next()*64):Math.floor(next()*256);
        }
        const expected=outcome(()=>oracleDecode(bytes));
        if(expected.error){expected.error="TypeError";rejected++;}else accepted++;
        for(const codec of codecs)assert.deepEqual(outcome(()=>codec.decode(bytes)),expected,Array.from(bytes).join(" "));
    }
    assert.ok(accepted>1000&&rejected>1000,accepted+" "+rejected);
    // A window is read alone: a character cut by its end is not completed from the bytes after it.
    const window=Uint8Array.of(0x61,0xc3,0xa9,0x62,0xe2,0x82,0xac);
    for(const codec of codecs){
        assert.equal(codec.readRange(window,1,3),"é");
        assert.equal(codec.readRange(window,3,4),"b");
        assert.equal(codec.readRange(window,4,4),"");
        assert.equal(codec.decode(window,4),"€");
        for(const [start,end] of [[0,2],[1,2],[4,6],[4,5],[2,4],[5,7]])assert.throws(()=>codec.readRange(window,start,end),TypeError,start+" "+end);
        for(const [start,end] of [[-1,2],[3,2],[0,8],[0.5,2]])assert.throws(()=>codec.readRange(window,start,end),RangeError);
        assert.throws(()=>codec.decode([0x61]),TypeError);
    }
    // The byte limit counts bytes, not characters, in both directions.
    for(const backend of ["auto","portable"]){
        const small=create("utf8",{maxBytes:4,backend});
        assert.equal(small.maxSize,4);
        assert.deepEqual(small.encode("€a"),Uint8Array.of(0xe2,0x82,0xac,0x61));
        assert.equal(small.decode(Uint8Array.of(0xf0,0x9f,0x98,0x80)),"😀");
        for(const text of ["abcde","€€","😀a",7,null,undefined])assert.throws(()=>small.encode(text),RangeError);
        assert.throws(()=>small.decode(new Uint8Array(5)),RangeError);
        const out=new Uint8Array(5).fill(3);
        for(const offset of [2,-1,0.5,6])assert.throws(()=>small.write("€a",out,offset),RangeError);
        assert.throws(()=>small.write("a",[0],0),RangeError);
        assert.ok(out.every(byte=>byte===3));
        assert.equal(small.write("€a",out,1),5);
    }
    assert.equal(create("utf8",{maxBytes:0}).encode("").length,0);
    assert.throws(()=>create("utf8",{maxBytes:0}).encode("a"),RangeError);
    assert.throws(()=>create("utf8",{padding:"omitted"}),RangeError);
    assert.throws(()=>create("utf8",{oddHex:"reject"}),RangeError);
    assert.throws(()=>create("utf8",{maxBytes:16*1024*1024+1}),RangeError);
});

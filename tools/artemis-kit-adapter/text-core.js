"use strict";

const { encodeArtemisAddress, tryDecodeArtemisAddress } = require("./address-core.js");

const HEX = "0123456789abcdef";
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MAX_BYTES = 16 * 1024 * 1024;
// Radix conversion is quadratic, so Base58 has its own ceiling: one maximum
// V1 transaction. Signatures, keys and wire transactions all fit.
const MAX_BASE58_BYTES = 4096;
// Six digits per step and 16-bit limbs keep every intermediate below 2^53:
// 65535 * 58^6 + 58^6 is about 2.5e15.
const B58_STEP = 6, B58_RADIX = 58 ** B58_STEP, B58_INVERSE = 1 / B58_RADIX;
// Up to this many bytes, writing UTF-8 in place costs less than a call into
// the platform's encoder.
const NATIVE_UTF8 = 64;
const hexPairs = Array.from({length:256},(_,i)=>HEX[i>>>4]+HEX[i&15]);

// Base58 digits for each byte: log(256)/log(58).
const B58_PER_BYTE = 1.3656582373097596;

function digitTable(alphabet) {
    const table = new Int8Array(128).fill(-1);
    for(let i=0;i<alphabet.length;i++)table[alphabet.charCodeAt(i)]=i;
    return table;
}
const hexDigits=digitTable(HEX);
for(let i=0;i<6;i++)hexDigits[65+i]=10+i;
const base64Digits=digitTable(BASE64),urlDigits=digitTable(BASE64URL),base58Digits=digitTable(BASE58);
function digit(table,code){return code>=0&&code<128?table[code]:-1;}
function fail(message){throw new RangeError(message);}
function range(bytes,start,end,maxBytes){
    if(!(bytes instanceof Uint8Array))throw new TypeError("Expected a byte array");
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>bytes.length||end-start>maxBytes)
        fail("Invalid text codec byte range");
}

function inspectHex(value,maxBytes,odd){
    if(typeof value!=="string"||value.length>2*maxBytes)fail("Invalid hexadecimal length");
    if(value.length%2&&!odd)fail("Hexadecimal requires complete byte pairs");
    for(let i=0;i<value.length;i++)if(digit(hexDigits,value.charCodeAt(i))<0)fail("Invalid hexadecimal digit");
    return Math.ceil(value.length/2);
}
function inspectBase64(value,maxBytes,table,padded){
    if(typeof value!=="string"||value.length>4*Math.ceil(maxBytes/3))fail("Invalid Base64 length");
    let digits=value.length;
    if(value.charCodeAt(digits-1)===61)digits--;
    if(value.charCodeAt(digits-1)===61)digits--;
    const remainder=digits%4,pad=value.length-digits;
    if(remainder===1||(padded?pad!==(4-remainder)%4:pad!==0))fail("Invalid Base64 padding");
    const size=Math.floor(digits*6/8);
    if(size>maxBytes)fail("Base64 exceeds byte bound");
    let last=0;
    for(let i=0;i<digits;i++){
        last=digit(table,value.charCodeAt(i));
        if(last<0)fail("Invalid Base64 digit");
    }
    if((remainder===2&&(last&15)!==0)||(remainder===3&&(last&3)!==0))fail("Noncanonical Base64 tail bits");
    return size;
}
// The input was fully validated before any destination mutation.
function writeHex(value,out,at){
    let i=0;
    for(;i+1<value.length;i+=2)out[at++]=(hexDigits[value.charCodeAt(i)]<<4)|hexDigits[value.charCodeAt(i+1)];
    if(i<value.length)out[at++]=hexDigits[value.charCodeAt(i)];
    return at;
}
function writeBase64(value,out,at,table){
    let i=0;
    const end=value.endsWith("==")?value.length-2:value.endsWith("=")?value.length-1:value.length;
    const groups=end-end%4;
    for(;i<groups;i+=4){
        const n=(table[value.charCodeAt(i)]<<18)|(table[value.charCodeAt(i+1)]<<12)|(table[value.charCodeAt(i+2)]<<6)|table[value.charCodeAt(i+3)];
        out[at++]=n>>>16;out[at++]=n>>>8;out[at++]=n;
    }
    if(end-i===2)out[at++]=(table[value.charCodeAt(i)]<<2)|(table[value.charCodeAt(i+1)]>>>4);
    else if(end-i===3){
        const n=(table[value.charCodeAt(i)]<<10)|(table[value.charCodeAt(i+1)]<<4)|(table[value.charCodeAt(i+2)]>>>2);
        out[at++]=n>>>8;out[at++]=n;
    }
    return at;
}
// Every string over the alphabet names exactly one byte array: leading '1'
// digits are zero bytes and the rest is one big-endian integer. Nothing
// is written to a caller's array here; the result is private and exact.
function fromBase58(value,maxBytes){
    // ceil(n * log(256)/log(58)) digits is the longest text n bytes produce.
    if(typeof value!=="string"||value.length>Math.ceil(maxBytes*1.3658)+1)fail("Invalid Base58 length");
    const length=value.length;
    let zeros=0;
    while(zeros<length&&value.charCodeAt(zeros)===49)zeros++;
    // Most Base58 text is an address, a blockhash or another 32-byte value, and those have a
    // conversion with every step written out. It answers null for whatever is not exactly 32
    // canonical bytes, and the general conversion below then says what the text is. Nothing is
    // thrown on the way, and it is not asked at all unless the count of digits is one that 32
    // bytes can have: after z leading '1' digits, a value of 32-z bytes has more than
    // (31-z)*log58(256) digits and fewer than (32-z)*log58(256)+1. Instruction data is often
    // 32 to 44 digits of some other length, and this tells nearly all of it apart at once.
    if(length>=32&&length<=44&&maxBytes>=32){
        const digits=length-zeros,bytes=32-zeros;
        if(digits>(bytes-1)*B58_PER_BYTE&&digits<bytes*B58_PER_BYTE+1){
            const key=tryDecodeArtemisAddress(value);
            if(key!==null)return key;
        }
    }
    if(zeros>maxBytes)fail("Base58 exceeds byte bound");
    // Little-endian 16-bit limbs; only the limbs in use are visited.
    const limbs=new Uint16Array(Math.ceil((length-zeros)*0.3662)+2);
    let used=0,at=zeros,group=(length-zeros)%B58_STEP||B58_STEP;
    while(at<length){
        let carry=0;
        for(let j=0;j<group;j++){
            const n=digit(base58Digits,value.charCodeAt(at++));
            if(n<0)fail("Invalid Base58 digit");
            carry=carry*58+n;
        }
        const factor=group===B58_STEP?B58_RADIX:58**group;
        for(let i=0;i<used;i++){
            // Dividing by a power of two is exact, so no modulo is needed.
            const total=limbs[i]*factor+carry,high=Math.floor(total/65536);
            limbs[i]=total-high*65536;
            carry=high;
        }
        while(carry>0){const high=Math.floor(carry/65536);limbs[used++]=carry-high*65536;carry=high;}
        group=B58_STEP;
    }
    const magnitude=used?2*used-(limbs[used-1]<256?1:0):0;
    const size=zeros+magnitude;
    if(size>maxBytes)fail("Base58 exceeds byte bound");
    const out=new Uint8Array(size);
    for(let i=0,to=size-1;to>=zeros;i++){
        out[to--]=limbs[i]&255;
        if(to>=zeros)out[to--]=limbs[i]>>>8;
    }
    return out;
}
function toBase58(bytes,start,end){
    if(end-start===32)return encodeArtemisAddress(start===0&&bytes.length===32?bytes:bytes.subarray(start,end));
    let zeros=start;
    while(zeros<end&&bytes[zeros]===0)zeros++;
    const count=end-zeros;
    // Big-endian 16-bit limbs of the magnitude, divided in place.
    const limbs=new Uint16Array((count+1)>>>1);
    let from=zeros;
    if(count&1)limbs[0]=bytes[from++];
    for(let i=count&1;i<limbs.length;i++,from+=2)limbs[i]=(bytes[from]<<8)|bytes[from+1];
    const chunks=[];
    let first=0;
    while(first<limbs.length){
        let remainder=0;
        for(let i=first;i<limbs.length;i++){
            // Estimate the quotient with one multiplication, then correct it:
            // the estimate is never off by more than one.
            const total=remainder*65536+limbs[i];
            let quotient=Math.floor(total*B58_INVERSE);
            remainder=total-quotient*B58_RADIX;
            if(remainder<0){quotient--;remainder+=B58_RADIX;}
            else if(remainder>=B58_RADIX){quotient++;remainder-=B58_RADIX;}
            limbs[i]=quotient;
        }
        while(first<limbs.length&&limbs[first]===0)first++;
        let part="";
        // The most significant group carries no leading zero digits.
        const last=first===limbs.length;
        for(let i=0;i<B58_STEP&&!(last&&remainder===0);i++){
            part=BASE58[remainder%58]+part;
            remainder=Math.floor(remainder/58);
        }
        chunks.push(part);
    }
    return "1".repeat(zeros-start)+chunks.reverse().join("");
}
function readHex(bytes,start,end){
    const chunks=[];
    for(let at=start;at<end;){
        const limit=Math.min(at+4096,end);
        let part="";
        for(;at<limit;at++)part+=hexPairs[bytes[at]];
        chunks.push(part);
    }
    return chunks.join("");
}
function readBase64(bytes,start,end,alphabet,padded){
    const chunks=[];
    let at=start;
    const whole=end-(end-start)%3;
    while(at<whole){
        const limit=Math.min(at+3*2048,whole);
        let part="";
        for(;at<limit;at+=3){
            const n=(bytes[at]<<16)|(bytes[at+1]<<8)|bytes[at+2];
            part+=alphabet[n>>>18]+alphabet[(n>>>12)&63]+alphabet[(n>>>6)&63]+alphabet[n&63];
        }
        chunks.push(part);
    }
    if(end-at===1){
        const b=bytes[at];
        chunks.push(alphabet[b>>>2]+alphabet[(b&3)<<4]+(padded?"==":""));
    }else if(end-at===2){
        const n=(bytes[at]<<8)|bytes[at+1];
        chunks.push(alphabet[n>>>10]+alphabet[(n>>>4)&63]+alphabet[(n&15)<<2]+(padded?"=":""));
    }
    return chunks.join("");
}

// Base58 has no native typed-array method and its decoded size is only known
// after conversion, so it converts once into private storage. A failed
// write therefore still leaves the caller's range untouched.
function base58Codec(maxBytes){
    const encode=value=>fromBase58(value,maxBytes);
    function write(value,bytes,offset=0){
        const out=fromBase58(value,maxBytes);
        if(!Number.isSafeInteger(offset)||offset<0||!(bytes instanceof Uint8Array)||offset>bytes.length-out.length)
            fail("Text codec destination is too small");
        bytes.set(out,offset);
        return offset+out.length;
    }
    function readRange(bytes,offset=0,end=bytes.length){
        range(bytes,offset,end,maxBytes);
        return toBase58(bytes,offset,end);
    }
    return Object.freeze({maxSize:maxBytes,getSizeFromValue:value=>fromBase58(value,maxBytes).length,encode,write,
        read(bytes,offset=0){return [readRange(bytes,offset),bytes.length];},
        decode(bytes,offset=0){return readRange(bytes,offset);},readRange});
}

// UTF-8 leaves nothing to choose: a string holding half of a surrogate pair has
// no encoding, and bytes that are not well formed have no text. The platform's
// TextEncoder would write U+FFFD for the first, and a lenient decoder would read
// U+FFFD for the second; both are refused here instead.
function inspectUtf8(value,maxBytes){
    if(typeof value!=="string"||value.length>maxBytes)fail("Invalid UTF-8 length");
    let size=0;
    for(let i=0;i<value.length;i++){
        const c=value.charCodeAt(i);
        if(c<0x80)size++;
        else if(c<0x800)size+=2;
        else if(c<0xd800||c>0xdfff)size+=3;
        else{
            const next=c<0xdc00?value.charCodeAt(++i):0;
            if(!(next>=0xdc00&&next<=0xdfff))fail("Unpaired UTF-16 surrogate");
            size+=4;
        }
    }
    if(size>maxBytes)fail("Invalid UTF-8 length");
    return size;
}
function writeUtf8(value,out,at){
    for(let i=0;i<value.length;i++){
        let c=value.charCodeAt(i);
        if(c<0x80)out[at++]=c;
        else if(c<0x800){out[at++]=0xc0|c>>6;out[at++]=0x80|c&0x3f;}
        else if(c<0xd800||c>0xdfff){out[at++]=0xe0|c>>12;out[at++]=0x80|c>>6&0x3f;out[at++]=0x80|c&0x3f;}
        else{
            c=0x10000+((c&0x3ff)<<10|value.charCodeAt(++i)&0x3ff);
            out[at++]=0xf0|c>>18;out[at++]=0x80|c>>12&0x3f;out[at++]=0x80|c>>6&0x3f;out[at++]=0x80|c&0x3f;
        }
    }
    return at;
}
let utf16Units;
// Reads what `new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })` reads
// and refuses what it refuses.
function readUtf8(bytes,start,end){
    const invalid=()=>{throw new TypeError("The encoded data was not valid for encoding utf-8");};
    const units=utf16Units??=new Uint16Array(4096);
    let text="",n=0;
    for(let i=start;i<end;){
        let point=bytes[i++];
        if(point>=0x80){
            let more=0,least=0;
            if(point>=0xc0&&point<=0xdf){more=1;least=0x80;point&=0x1f;}
            else if(point>=0xe0&&point<=0xef){more=2;least=0x800;point&=0x0f;}
            else if(point>=0xf0&&point<=0xf7){more=3;least=0x10000;point&=0x07;}
            else invalid();
            if(more>end-i)invalid();
            while(more-->0){
                const next=bytes[i++];
                if((next&0xc0)!==0x80)invalid();
                point=point<<6|next&0x3f;
            }
            // Longer than it needs to be, half of a surrogate pair, or past the last code point.
            if(point<least||point>0x10ffff||(point>=0xd800&&point<=0xdfff))invalid();
        }
        if(point<0x10000)units[n++]=point;
        else{point-=0x10000;units[n++]=0xd800|point>>10;units[n++]=0xdc00|point&0x3ff;}
        // Room is kept for a surrogate pair, which takes four bytes of input.
        if(n>=units.length-1){text+=String.fromCharCode.apply(null,units.subarray(0,n));n=0;}
    }
    return n===0?text:text+String.fromCharCode.apply(null,units.subarray(0,n));
}
// The platform's decoder is used only where it is shown to refuse malformed
// bytes and to keep a byte order mark. Hermes has no TextDecoder, and the
// polyfill React Native applications install for one ignores `fatal`.
function strictUtf8Decoder(){
    // Where there is no TextDecoder at all, naming it throws like any other failure to make one.
    try{
        const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
        if(decoder.decode(Uint8Array.of(0xef,0xbb,0xbf,0x41))!=="\ufeffA")return null;
        try{decoder.decode(Uint8Array.of(0xed,0xa0,0x80));}catch{return decoder;}
    }catch{}
    return null;
}
function utf8Codec(maxBytes,portable){
    const encoder=!portable&&typeof TextEncoder==="function"?new TextEncoder():null;
    const decoder=portable?null:strictUtf8Decoder();
    const inspect=value=>inspectUtf8(value,maxBytes);
    function encode(value){
        const size=inspect(value);
        if(encoder&&size>NATIVE_UTF8){
            const out=encoder.encode(value);
            if(out instanceof Uint8Array&&out.length===size)return out;
        }
        // Short text, no platform encoder, or one whose answer is not the measured size.
        const out=new Uint8Array(size);
        writeUtf8(value,out,0);
        return out;
    }
    function write(value,bytes,offset=0){
        const size=inspect(value);
        if(!Number.isSafeInteger(offset)||offset<0||!(bytes instanceof Uint8Array)||offset>bytes.length-size)
            fail("Text codec destination is too small");
        // The platform is shown only the bytes the text was measured to need. Where it stops short of them, as
        // V8 14.6 does before a last character between U+0400 and U+07FF, the text is written here instead.
        if(encoder&&size>NATIVE_UTF8&&typeof encoder.encodeInto==="function"&&
            encoder.encodeInto(value,bytes.subarray(offset,offset+size)).written===size)return offset+size;
        return writeUtf8(value,bytes,offset);
    }
    function readRange(bytes,offset=0,end=bytes.length){
        range(bytes,offset,end,maxBytes);
        return decoder?decoder.decode(bytes.subarray(offset,end)):readUtf8(bytes,offset,end);
    }
    return Object.freeze({maxSize:maxBytes,getSizeFromValue:inspect,encode,write,
        read(bytes,offset=0){return [readRange(bytes,offset),bytes.length];},
        decode(bytes,offset=0){return readRange(bytes,offset);},readRange});
}

/**
 * Canonical byte/text conversion with identical validation across engines.
 * String-to-byte writes validate first and fill the caller's range directly.
 * Native methods are optional per operation; they never define input policy.
 */
function createArtemisTextCodec(format,options={}){
    if(!["hex","base64","base64url","base58","utf8"].includes(format))fail("Unsupported text codec");
    const ceiling=format==="base58"?MAX_BASE58_BYTES:MAX_BYTES;
    const {maxBytes=ceiling,backend="auto",padding=format==="base64"?"required":"omitted",oddHex="reject"}=options;
    if(!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>ceiling)fail("Invalid text codec byte limit");
    if(!["auto","portable"].includes(backend)||!["required","omitted"].includes(padding)||!["reject","low-nibble"].includes(oddHex))fail("Invalid text codec policy");
    if((format==="hex"&&options.padding!==undefined)||(format!=="hex"&&options.oddHex!==undefined)||
        ((format==="base58"||format==="utf8")&&options.padding!==undefined))fail("Text codec option does not apply to format");
    if(format==="base58")return base58Codec(maxBytes);
    if(format==="utf8")return utf8Codec(maxBytes,backend==="portable");
    const hex=format==="hex",url=format==="base64url",padded=padding==="required";
    const table=url?urlDigits:base64Digits,alphabet=url?BASE64URL:BASE64;
    const inspect=hex?value=>inspectHex(value,maxBytes,oddHex==="low-nibble"):value=>inspectBase64(value,maxBytes,table,padded);
    const writeValidated=hex?writeHex:(value,out,at)=>writeBase64(value,out,at,table);
    const fromNative=backend==="auto"?(hex?Uint8Array.fromHex:Uint8Array.fromBase64):undefined;
    const toNative=backend==="auto"?(hex?Uint8Array.prototype.toHex:Uint8Array.prototype.toBase64):undefined;
    function encode(value){
        const size=inspect(value);
        // The optional odd-hex compatibility form cannot use native fromHex.
        if(typeof fromNative==="function"&&(!hex||value.length%2===0)){
            const out=hex?fromNative.call(Uint8Array,value):fromNative.call(Uint8Array,value,{
                alphabet:format,lastChunkHandling:padded?"strict":"loose"
            });
            if(!(out instanceof Uint8Array)||out.length!==size)throw new Error("Native text codec size mismatch");
            return out;
        }
        const out=new Uint8Array(size);
        if(writeValidated(value,out,0)!==size)throw new Error("Text codec write size mismatch");
        return out;
    }
    function write(value,bytes,offset=0){
        const size=inspect(value);
        if(!Number.isSafeInteger(offset)||offset<0||!(bytes instanceof Uint8Array)||offset>bytes.length-size)
            fail("Text codec destination is too small");
        return writeValidated(value,bytes,offset);
    }
    function readRange(bytes,offset=0,end=bytes.length){
        range(bytes,offset,end,maxBytes);
        if(typeof toNative==="function"){
            const view=bytes.subarray(offset,end);
            return hex?toNative.call(view):toNative.call(view,{alphabet:format,omitPadding:!padded});
        }
        return hex?readHex(bytes,offset,end):readBase64(bytes,offset,end,alphabet,padded);
    }
    function read(bytes,offset=0){return [readRange(bytes,offset),bytes.length];}
    function decode(bytes,offset=0){return readRange(bytes,offset);}
    return Object.freeze({maxSize:maxBytes,getSizeFromValue:inspect,encode,write,read,decode,readRange});
}

module.exports = { createArtemisTextCodec };

"use strict";

const HEX = "0123456789abcdef";
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const MAX_BYTES = 16 * 1024 * 1024;
const hexPairs = Array.from({length:256},(_,i)=>HEX[i>>>4]+HEX[i&15]);

function digitTable(alphabet) {
    const table = new Int8Array(128).fill(-1);
    for(let i=0;i<alphabet.length;i++)table[alphabet.charCodeAt(i)]=i;
    return table;
}
const hexDigits=digitTable(HEX);
for(let i=0;i<6;i++)hexDigits[65+i]=10+i;
const base64Digits=digitTable(BASE64),urlDigits=digitTable(BASE64URL);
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

/**
 * Canonical byte/text conversion with identical validation across engines.
 * String-to-byte writes validate first and fill the caller's range directly.
 * Native methods are optional per operation; they never define input policy.
 */
function createArtemisTextCodec(format,options={}){
    if(!["hex","base64","base64url"].includes(format))fail("Unsupported text codec");
    const {maxBytes=MAX_BYTES,backend="auto",padding=format==="base64"?"required":"omitted",oddHex="reject"}=options;
    if(!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>MAX_BYTES)fail("Invalid text codec byte limit");
    if(!["auto","portable"].includes(backend)||!["required","omitted"].includes(padding)||!["reject","low-nibble"].includes(oddHex))fail("Invalid text codec policy");
    if((format==="hex"&&options.padding!==undefined)||(format!=="hex"&&options.oddHex!==undefined))fail("Text codec option does not apply to format");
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

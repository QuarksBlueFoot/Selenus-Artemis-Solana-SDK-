"use strict";

const { decodeArtemisAddress, encodeArtemisAddress } = require("./address-core.js");
const { createArtemisTextCodec } = require("./text-core.js");
const HARD_BYTES = 16_777_216;
const HARD_ITEMS = 1_000_000;
const STAGED_BYTES = 4096;
const fail = message => { throw new RangeError(message); };
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
function integer(value, min, max, name) {
    if (!Number.isSafeInteger(value) || value < min || value > max) fail("Invalid " + name);
    return value;
}
function byteArray(value) {
    if (!(value instanceof Uint8Array)) fail("Expected Uint8Array");
    return value;
}
function take(cursor, size) {
    if (size > cursor.end - cursor.at) fail("Binary layout exceeds read/write window");
    const at = cursor.at;
    cursor.at += size;
    return at;
}
function charge(budget, count) {
    if (count > budget.items) fail("Binary layout item budget exceeded");
    budget.items -= count;
}
function sum(a, b, cap) {
    if (b > cap - a) fail("Binary layout byte budget exceeded");
    return a + b;
}
function utf8Size(value, limit) {
    if (typeof value !== "string" || value.length > limit) fail("Invalid UTF-8 string size");
    let size = 0;
    for (let i = 0; i < value.length; i++) {
        const c = value.charCodeAt(i);
        if (c < 0x80) size++;
        else if (c < 0x800) size += 2;
        else if (c >= 0xd800 && c <= 0xdbff) {
            const next = value.charCodeAt(++i);
            if (!(next >= 0xdc00 && next <= 0xdfff)) fail("Unpaired UTF-16 surrogate");
            size += 4;
        } else if (c >= 0xdc00 && c <= 0xdfff) fail("Unpaired UTF-16 surrogate");
        else size += 3;
        if (size > limit) fail("UTF-8 byte bound exceeded");
    }
    return size;
}

// Length prefixes and tags share one set of unsigned encodings.
function writeShort(v, c) {
    while (v >= 128) { c.bytes[take(c, 1)] = (v & 127) | 128; v >>>= 7; }
    c.bytes[take(c, 1)] = v;
}
function readShort(c) {
    let n = 0;
    for (let i = 0; i < 3; i++) {
        const v = c.bytes[take(c, 1)];
        if (i === 2 && v > 3) fail("compact-u16 overflow");
        n |= (v & 127) << (7 * i);
        if (!(v & 128)) { if (i && v === 0) fail("Noncanonical compact-u16"); return n; }
    }
    fail("Overlong compact-u16");
}
const counters = {
    u8: { max: 255, min: 1, width: () => 1,
        write(n, c) { c.bytes[take(c, 1)] = n; }, read(c) { return c.bytes[take(c, 1)]; } },
    u16: { max: 65535, min: 2, width: () => 2,
        write(n, c) { c.view.setUint16(take(c, 2), n, true); }, read(c) { return c.view.getUint16(take(c, 2), true); } },
    u32: { max: 4294967295, min: 4, width: () => 4,
        write(n, c) { c.view.setUint32(take(c, 4), n, true); }, read(c) { return c.view.getUint32(take(c, 4), true); } },
    u64: { max: Number.MAX_SAFE_INTEGER, min: 8, width: () => 8,
        write(n, c) { c.view.setBigUint64(take(c, 8), BigInt(n), true); },
        read(c) {
            const n = c.view.getBigUint64(take(c, 8), true);
            if (n > 9007199254740991n) fail("Length prefix exceeds the safe integer range");
            return Number(n);
        } },
    shortU16: { max: 65535, min: 1, width: n => n < 128 ? 1 : n < 16384 ? 2 : 3, write: writeShort, read: readShort }
};
const LENGTHS = ["u8", "u16", "u32", "u64", "shortU16"], TAGS = ["u8", "u16", "u32"];
function counter(name, allowed, what) {
    if (typeof name !== "string" || !allowed.includes(name)) fail("Unknown " + what);
    return counters[name];
}

// Numeric TypeScript members also create reverse properties. Only a reciprocal
// pair can remove a key from the declaration order.
function reflectedEnum(members, tag = "u8", literal = false) {
    if (!members || typeof members !== "object" || Array.isArray(members)) fail("Expected an enum object");
    const head = counter(tag, TAGS, "enum tag");
    const keys = Object.keys(members);
    integer(keys.length, 1, 8192, "enum property count");
    const table = new Map();
    for (const key of keys) {
        const entry = Object.getOwnPropertyDescriptor(members, key);
        if (!entry || !own(entry, "value")) fail("Accessor enum member");
        const value = entry.value;
        if (typeof value !== "string" && !Number.isSafeInteger(value)) fail("Invalid enum member");
        table.set(key, value);
    }
    const names = [], values = [];
    for (const [key, value] of table) {
        const reverse = table.get(value);
        if (typeof reverse === "number" && String(reverse) === key) continue;
        names.push(key);
        values.push(value);
    }
    integer(names.length, 1, 4096, "enum member count");
    if (literal && values.some(v => typeof v === "string")) {
        codecError(8078022, "String enum values cannot be discriminators", {
            stringValues: values.filter(v => typeof v === "string")
        });
    }
    const codes = literal ? values : values.map((_, i) => i);
    const encode = new Map(), decode = new Map();
    for (let i = 0; i < names.length; i++) {
        if (!encode.has(values[i])) encode.set(values[i], codes[i]);
        decode.set(codes[i], values[i]);
    }
    for (let i = 0; i < names.length; i++) if (!encode.has(names[i])) encode.set(names[i], codes[i]);
    function lookup(variant) {
        const code = encode.get(variant);
        if (code === undefined) {
            const numericalValues = values.filter(v => typeof v === "number").sort();
            codecError(8078010, "Unknown enum variant", {
                variant, numericalValues, formattedNumericalValues: ranges(numericalValues),
                stringValues: names.concat(values.filter(v => typeof v === "string"))
            });
        }
        if (code < 0 || code > head.max) outOfRange(tag, code, 0, head.max);
        return code;
    }
    return {
        fixed: head.min, min: head.min,
        size(value) { lookup(value); return head.min; },
        put(value, c) { head.write(lookup(value), c); },
        write(value, c) { head.write(encode.get(value), c); },
        read(c) {
            if (c.end - c.at < head.min) truncated(tag, c, head.min);
            const discriminator = head.read(c);
            const value = decode.get(discriminator);
            if (value === undefined) {
                const validDiscriminators = Array.from(decode.keys()).sort();
                codecError(8078008, "Unknown enum discriminator", {
                    discriminator, validDiscriminators, formattedValidDiscriminators: ranges(validDiscriminators)
                });
            }
            return value;
        }
    };
}

function ranges(numbers) {
    const spans = [];
    for (let i = 0; i < numbers.length; i++) {
        const start = numbers[i];
        while (numbers[i + 1] === numbers[i] + 1) i++;
        spans.push(start === numbers[i] ? String(start) : start + "-" + numbers[i]);
    }
    return spans.join(", ");
}

function codecError(code, message, fields) {
    const error = new RangeError(message);
    error.name = "SolanaError";
    error.context = Object.freeze({ __code: code, ...fields });
    throw error;
}
function outOfRange(codecDescription, value, min, max) {
    codecError(8078011, "Invalid " + codecDescription, { codecDescription, value, min, max });
}
function truncated(codecDescription, c, expected) {
    const bytesLength = c.end - c.at;
    codecError(bytesLength ? 8078001 : 8078000, "Binary layout exceeds read/write window",
        bytesLength ? { bytesLength, codecDescription, expected } : { codecDescription });
}

// Semantic ordering for the supported canonical key subset. Comparing the
// little-endian serialization would give the wrong order for integers.
function keyComparator(shape) {
    if (shape === "f32" || shape === "f64") fail("Unsupported canonical collection key");
    // Canonical Base58 orders like the bytes it stands for: more leading zero
    // bytes first, then fewer digits, then the digits themselves, whose
    // alphabet is already in character order.
    if (shape === "address") return (a, b) => {
        let i = 0, j = 0;
        while (a.charCodeAt(i) === 49) i++;
        while (b.charCodeAt(j) === 49) j++;
        return i !== j ? j - i : a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0;
    };
    if(typeof shape==="string")return (a,b)=>a<b?-1:a>b?1:0;
    if(!shape||shape.countFrom!==undefined)fail("Unsupported canonical collection key");
    if(shape.kind==="bytes")return (a,b)=>{
        const n=Math.min(a.length,b.length);
        for(let i=0;i<n;i++)if(a[i]!==b[i])return a[i]-b[i];
        return a.length-b.length;
    };
    if(shape.kind==="utf8")return (a,b)=>{
        // Valid Unicode scalar order is UTF-8 lexicographic order. No
        // temporary UTF-8 byte arrays are needed just to sort keys.
        let i=0,j=0;
        while(i<a.length&&j<b.length){
            const x=a.codePointAt(i),y=b.codePointAt(j);
            if(x!==y)return x-y;
            i+=x>0xffff?2:1;j+=y>0xffff?2:1;
        }
        return a.length-i-(b.length-j);
    };
    fail("Unsupported canonical collection key");
}
const mapCount=Object.getOwnPropertyDescriptor(Map.prototype,"size").get;
const setCount=Object.getOwnPropertyDescriptor(Set.prototype,"size").get;

// Nodes share one bounded cursor and item budget, including nested arrays.
// A compiled node never retains the caller's schema or invokes user codecs.
function compileArtemisLayout(schema, options = {}) {
    const maxBytes = integer(options.maxBytes ?? HARD_BYTES, 0, HARD_BYTES, "maxBytes");
    const maxItems = integer(options.maxItems ?? 65_536, 0, HARD_ITEMS, "maxItems");
    let nodes = 0, text;
    // Strict and whole on every engine: the text codec reads and writes the bytes itself where the platform
    // would not refuse bad ones, has no encoder, or stops short of the end.
    const textFor = () => text ??= createArtemisTextCodec("utf8");
    const cap = size => integer(size, 0, maxBytes, "layout size");
    const fieldValue = (value, key) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) fail("Expected struct record");
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !own(descriptor, "value")) fail("Missing or accessor struct field: " + key);
        return descriptor.value;
    };
    function countLink(s, prior) {
        if(s.countFrom===undefined)return undefined;
        if(typeof s.countFrom!=="string"||!prior?.has(s.countFrom)||
            !["u8","u16","u32","shortU16"].includes(prior.get(s.countFrom)))
            fail("Dependent length must reference a preceding unsigned count field");
        if(s.length!==undefined)fail("Dependent length cannot also be fixed");
        return s.countFrom;
    }
    // Checking a value and writing it are two walks when the bytes go to the caller, so a refused value
    // leaves the destination as it was. Into bytes nobody else holds yet, `put` does both in one walk. Only a
    // layout of one width is composed that way, so the forms whose width varies keep the two steps, and no
    // `put` is handed a count from another field.
    function node(s, depth, prior, tail) {
        const made = build(s, depth, prior, tail);
        made.put ??= (v, c) => { made.size(v, c); made.write(v, c); };
        return made;
    }
    function option(s, depth, tail, missing) {
        if (s.noneValue !== undefined) {
            if (s.remainder !== undefined || s.fixed !== undefined) fail("A custom none value supplies its own extent");
            const width = integer(byteArray(s.noneValue).length, 1, maxBytes, "none value width");
            const marker = new Uint8Array(s.noneValue);
            const tag = s.tag === "none" ? null : counter(s.tag ?? "u8", TAGS, "option tag");
            const head = tag ? tag.min : 0;
            const item = node(s.item, depth + 1, undefined, tail);
            if (!tag && !tail && item.min < width) fail("A none value could overlap the following field");
            const matches = (c, at, end) => {
                if (end - at < width) return false;
                for (let i = 0; i < width; i++) if (c.bytes[at + i] !== marker[i]) return false;
                return true;
            };
            function place(v, c, method) {
                if (tag) tag.write(v === missing ? 0 : 1, c);
                if (v === missing) {
                    c.bytes.set(marker, take(c, width));
                } else {
                    const start = c.at;
                    item[method](v, c);
                    if (!tag && matches(c, start, c.at)) fail("Option value starts with its none value");
                }
            }
            return { fixed: item.fixed === width ? head + width : undefined, min: head + Math.min(item.min, width),
                size(v, b) {
                    if (v !== missing && !tag) b.staged = true;
                    return sum(head, v === missing ? width : item.size(v, b), maxBytes);
                },
                write(v, c) { place(v, c, "write"); },
                put(v, c) { place(v, c, "put"); },
                read(c) {
                    if (tag) {
                        const present = tag.read(c);
                        if (present === 1) return item.read(c);
                        if (present !== 0) fail("Invalid option tag");
                        if (!matches(c, c.at, c.end)) fail("Invalid option none value");
                    } else if (!matches(c, c.at, c.end)) return item.read(c);
                    take(c, width);
                    return missing;
                }
            };
        }
        // Four forms: a tag followed by the item when present (the default),
        // a tag followed by a fixed-width slot that is zero-filled when
        // absent, no tag at all, where a zero-filled slot means absent, and
        // a trailing value that is present when any bytes remain.
        if(s.remainder===true){
            if(s.tag!==undefined||s.fixed!==undefined)fail("A remainder option takes no tag");
            const item=node(s.item,depth+1,undefined,true);
            // A present value must leave at least one byte to be seen.
            if(!item.min)fail("A remainder option needs an item at least one byte wide");
            return {min:0,
                size(v,b){return v === missing?0:item.size(v,b);},
                write(v,c){if(v !== missing)item.write(v,c);},
                read(c){return c.at<c.end?item.read(c):missing;}};
        }
        const zeroable=s.tag==="none";
        if(s.fixed!==undefined&&s.fixed!==true)fail("Invalid option form");
        const slot=zeroable||s.fixed===true;
        const item=node(s.item,depth+1,undefined,tail&&!slot);
        const tag=zeroable?null:counter(s.tag??"u8",TAGS,"option tag"),head=tag?tag.min:0;
        // Around a zero-width item the encoding is the tag alone.
        if(!slot)return {fixed:item.fixed===0?head:undefined,min:head,
            size(v,b){return v === missing?head:sum(head,item.size(v,b),maxBytes);},
            write(v,c){tag.write(v === missing?0:1,c);if(v !== missing)item.write(v,c);},
            read(c){const t=tag.read(c);if(t>1)fail("Invalid option tag");return t?item.read(c):missing;}};
        const width=item.fixed;
        if(width===undefined||(zeroable&&width===0))fail("A fixed option needs a fixed-width item");
        const total=sum(head,width,maxBytes);
        const blank=(c,at)=>{for(let i=0;i<width;i++)if(c.bytes[at+i]!==0)return false;return true;};
        return {fixed:total,min:total,
            size(v,b){
                if(v !== missing){
                    item.size(v,b);
                    // Whether a value collides with the empty slot is only
                    // known from its bytes, so write it privately first.
                    if(zeroable)b.staged=true;
                }
                return total;
            },
            write(v,c){
                if(tag)tag.write(v === missing?0:1,c);
                if(v === missing){const at=take(c,width);c.bytes.fill(0,at,at+width);return;}
                const at=c.at;item.write(v,c);
                if(zeroable&&blank(c,at))fail("Option value encodes as the empty slot");
            },
            put(v,c){
                if(tag)tag.write(v === missing?0:1,c);
                // The bytes a put composes into start as zeros.
                if(v === missing){take(c,width);return;}
                const at=c.at;item.put(v,c);
                if(zeroable&&blank(c,at))fail("Option value encodes as the empty slot");
            },
            read(c){
                if(tag){
                    const t=tag.read(c);
                    if(t>1)fail("Invalid option tag");
                    // An absent slot is skipped, not checked: programs
                    // clear the tag and leave the old bytes in place.
                    if(!t){take(c,width);return missing;}
                    return item.read(c);
                }
                if(width>c.end-c.at)fail("Binary layout exceeds read/write window");
                if(blank(c,c.at)){take(c,width);return missing;}
                return item.read(c);
            }};
    }
    function build(s, depth, prior, tail) {
        if (++nodes > 4096 || depth > 32) fail("Binary schema complexity exceeded");
        const little = s?.kind !== "bigEndian";
        if (!little) {
            if (typeof s.item !== "string" || !/^(?:[iu](?:8|16|32|64|128|256)|f32|f64)$/.test(s.item)) fail("Expected a fixed-width number");
            s = s.item;
        }
        if (typeof s === "string") {
            if (s === "bool") return { fixed:1, min:1,
                size(v){ if (typeof v !== "boolean") fail("Expected boolean"); return 1; },
                write(v,c){ c.bytes[take(c,1)] = v ? 1 : 0; },
                put(v,c){ if (typeof v !== "boolean") fail("Expected boolean"); c.bytes[take(c,1)] = v ? 1 : 0; },
                read(c){ const v=c.bytes[take(c,1)]; if(v>1)fail("Invalid boolean tag"); return v===1; } };
            if (s === "shortU16") return { min:1,
                size(v){ integer(v,0,65535,"compact-u16"); return v<128?1:v<16384?2:3; },
                write(v,c){ while(v>=128){c.bytes[take(c,1)]=(v&127)|128;v>>>=7;}c.bytes[take(c,1)]=v; },
                read(c){ let n=0;for(let i=0;i<3;i++){const v=c.bytes[take(c,1)];if(i===2&&v>3)fail("compact-u16 overflow");n|=(v&127)<<(7*i);if(!(v&128)){if(i&&v===0)fail("Noncanonical compact-u16");return n;}}fail("Overlong compact-u16"); } };
            if (s === "address") return { fixed:32, min:32,
                // The text is converted once, while sizing; the write places those bytes.
                size(v,b){ const key=decodeArtemisAddress(v); if(b.retainPlans)(b.plans??=[]).push(key); return 32; },
                write(v,c){ c.bytes.set(c.plans[c.planAt++],take(c,32)); },
                put(v,c){ c.bytes.set(decodeArtemisAddress(v),take(c,32)); },
                read(c){ const at=take(c,32); return encodeArtemisAddress(c.bytes.subarray(at,at+32)); } };
            if (s === "f32" || s === "f64") {
                const width = s === "f32" ? 4 : 8;
                const get = width === 4 ? DataView.prototype.getFloat32 : DataView.prototype.getFloat64;
                const set = width === 4 ? DataView.prototype.setFloat32 : DataView.prototype.setFloat64;
                return { fixed: width, min: width,
                    size(v) { if (typeof v !== "number") fail("Invalid " + s); return width; },
                    write(v, c) { set.call(c.view, take(c, width), v, little); },
                    put(v, c) { if (typeof v !== "number") fail("Invalid " + s); set.call(c.view, take(c, width), v, little); },
                    read(c) { return get.call(c.view, take(c, width), little); }
                };
            }
            const match = /^([ui])(8|16|32|64|128|256)$/.exec(s);
            if (!match) fail("Unknown binary scalar");
            const signed = match[1] === "i", bits = Number(match[2]), width = bits / 8;
            const bound = 1n << BigInt(bits - (signed ? 1 : 0));
            const min = signed ? -bound : 0n, max = bound - 1n;
            function size(v) {
                if (typeof v !== "bigint" || v < min || v > max) outOfRange(s, v, min, max);
                return width;
            }
            if (bits > 64) {
                return { fixed: width, min: width, size,
                    write(v, c) {
                        const start = take(c, width);
                        for (let i = 0; i < width; i += 8) {
                            c.view.setBigUint64(start + (little ? i : width - i - 8), v, little);
                            v >>= 64n;
                        }
                    },
                    read(c) {
                        const start = take(c, width);
                        let at = little ? start + width - 8 : start;
                        let value = signed ? c.view.getBigInt64(at, little) : c.view.getBigUint64(at, little);
                        for (let i = 8; i < width; i += 8) {
                            at += little ? -8 : 8;
                            value = (value << 64n) | c.view.getBigUint64(at, little);
                        }
                        return value;
                    }
                };
            }
            const method = (bits === 64 ? "Big" : "") + (signed ? "Int" : "Uint") + bits;
            const get = DataView.prototype["get" + method], set = DataView.prototype["set" + method];
            const low = Number(min), high = Number(max);
            function check(v) {
                if (!Number.isSafeInteger(v) || v < low || v > high) outOfRange(s, v, low, high);
                return width;
            }
            return { fixed: width, min: width,
                size: bits === 64 ? size : check,
                write(v, c) { set.call(c.view, take(c, width), v, little); },
                put: bits === 64
                    ? (v, c) => { size(v); set.call(c.view, take(c, width), v, little); }
                    : (v, c) => { check(v); set.call(c.view, take(c, width), v, little); },
                read(c) {
                    if (c.end - c.at < width) truncated(s, c, width);
                    return get.call(c.view, take(c, width), little);
                }
            };
        }
        if (!s || typeof s !== "object") fail("Invalid binary schema");
        if(s.countFrom!==undefined&&s.kind!=="bytes"&&s.kind!=="array")fail("Unsupported dependent length field");
        if (s.remainder !== undefined) {
            // A field that takes the rest of the window must be the last thing in it.
            if (s.remainder !== true || (s.kind !== "bytes" && s.kind !== "utf8" && s.kind !== "array" && s.kind !== "option")) fail("Invalid remainder field");
            if (!tail) fail("A remainder field must come last");
            if (s.length !== undefined || s.countFrom !== undefined || s.prefix !== undefined) fail("A remainder field takes no length");
        }
        if (s.kind === "sizePrefix") {
            const prefix = counter(s.prefix, LENGTHS, "byte length prefix");
            const item = node(s.item, depth + 1, undefined, true);
            const limit = integer(s.maxLength, 0, Math.min(prefix.max, HARD_BYTES), "payload length");
            if (item.min > limit) fail("Payload cannot fit its length prefix");
            const width = n => sum(prefix.width(n), n, maxBytes);
            const fixed = item.fixed === undefined ? undefined : width(item.fixed);
            return { fixed, min: width(item.min),
                size(v, b) {
                    // Reserve the length before the child's own write schedule.
                    const plans = b.retainPlans && item.fixed === undefined ? (b.plans ??= []) : null;
                    const slot = plans ? plans.push(0) - 1 : 0;
                    const n = item.size(v, b);
                    if (n > limit) fail("Payload exceeds its byte length limit");
                    if (plans) plans[slot] = n;
                    return width(n);
                },
                write(v, c) {
                    const n = item.fixed ?? c.plans[c.planAt++];
                    prefix.write(n, c);
                    const start = c.at;
                    item.write(v, c);
                    if (c.at !== start + n) fail("Payload size changed during write");
                },
                read(c) {
                    const n = prefix.read(c);
                    if (n > limit || n > c.end - c.at) fail("Invalid payload byte length");
                    const end = c.end;
                    c.end = c.at + n;
                    const value = item.read(c);
                    if (c.at !== c.end) fail("Unconsumed payload bytes");
                    c.end = end;
                    return value;
                }
            };
        }
        if (s.kind === "hiddenPrefix") {
            const prefix = node({ kind: "constant", bytes: s.bytes }, depth + 1);
            const item = node(s.item, depth + 1, undefined, tail);
            const width = n => sum(prefix.fixed, n, maxBytes);
            return { fixed: item.fixed === undefined ? undefined : width(item.fixed), min: width(item.min),
                size(v, b) { return width(item.size(v, b)); },
                write(v, c) { prefix.write(undefined, c); item.write(v, c); },
                put(v, c) { prefix.write(undefined, c); item.put(v, c); },
                read(c) { prefix.read(c); return item.read(c); }
            };
        }
        if (s.kind === "bytes" || s.kind === "utf8") {
            const string=s.kind==="utf8", fixed=s.length!==undefined, rest=s.remainder===true;
            const countFrom=countLink(s,prior),dependent=countFrom!==undefined;
            if(fixed&&s.maxLength!==undefined)fail("Choose fixed or prefixed bytes");
            if((fixed||dependent)&&s.prefix!==undefined)fail("A length prefix needs a variable length");
            const limit=cap(fixed?s.length:s.maxLength);
            const prefix=fixed||dependent||rest?null:counter(s.prefix??"u32",LENGTHS,"length prefix");
            if(prefix&&limit>prefix.max)fail("maxLength exceeds its length prefix");
            // A fixed string is padded with NUL bytes, so it cannot contain one.
            const padded=string&&fixed;
            const expected=count=>dependent?integer(count,0,limit,"dependent byte count"):limit;
            const length=v=>string?utf8Size(v,limit):byteArray(v).length;
            function check(v,b,count){
                const n=length(v);
                if(padded){if(v.indexOf("\0")>=0)fail("Fixed UTF-8 cannot contain NUL");return n;}
                if(n>limit||((fixed||dependent)&&n!==expected(count)))fail("Binary byte length exceeded");
                if(!string&&b.target&&v.buffer===b.target)fail("Byte input aliases write destination");
                return n;
            }
            function place(v,c,n){
                if(prefix)prefix.write(n,c);
                const at=take(c,padded?limit:n);
                if(string){
                    if(textFor().write(v,c.bytes,at)!==at+n)fail("UTF-8 encoding size mismatch");
                    if(padded)c.bytes.fill(0,at+n,at+limit);
                }else c.bytes.set(v,at);
            }
            return {countFrom,fixed:fixed?limit:undefined,min:fixed?limit:prefix?prefix.min:0,
                size(v,b,count){
                    const n=check(v,b,count);
                    return padded?limit:sum(prefix?prefix.width(n):0,n,maxBytes);
                },
                write(v,c,count){
                    const n=length(v);
                    if(dependent&&n!==expected(count))fail("Dependent byte count mismatch");
                    place(v,c,n);
                },
                put:fixed?(v,c)=>{place(v,c,check(v,c));}:undefined,
                read(c,count){
                    const n=fixed?limit:dependent?expected(count):rest?c.end-c.at:prefix.read(c);
                    if(n>limit)fail("Binary byte length exceeded");
                    const at=take(c,n);
                    if(padded){
                        let stop=at;
                        while(stop<at+n&&c.bytes[stop]!==0)stop++;
                        for(let i=stop+1;i<at+n;i++)if(c.bytes[i]!==0)fail("Fixed UTF-8 has bytes after its terminator");
                        return textFor().readRange(c.bytes,at,stop);
                    }
                    if(string)return textFor().readRange(c.bytes,at,at+n);
                    const v=c.bytes.subarray(at,at+n);
                    return c.borrow?v:Uint8Array.from(v);
                } };
        }
        if (s.kind === "bitArray") {
            const width = cap(s.size);
            const count = integer(width * 8, 0, maxItems, "bit count");
            if (s.backward !== undefined && typeof s.backward !== "boolean") fail("Invalid bit order");
            const backward = s.backward === true;
            // A backward view numbers bits from the low end of the whole integer.
            const origin = backward ? count - 1 : 0, step = backward ? -1 : 1;
            function pack(v, budget, dest, at) {
                if (!Array.isArray(v) || v.length > count) fail("Invalid bit array length");
                charge(budget, count);
                if (dest) dest.fill(0, at, at + width);
                for (let i = 0, bit = origin; i < v.length; i++, bit += step) {
                    const flag = v[i];
                    if (typeof flag !== "boolean") fail("Expected boolean bit");
                    if (dest && flag) dest[at + (bit >>> 3)] |= 128 >>> (bit & 7);
                }
                return width;
            }
            return { fixed: width, min: width,
                size(v, b) { b.staged = true; return pack(v, b); },
                write(v, c) { pack(v, c, c.bytes, take(c, width)); },
                put(v, c) { pack(v, c, c.bytes, take(c, width)); },
                read(c) {
                    charge(c, count);
                    const at = take(c, width), flags = new Array(count);
                    for (let i = 0, bit = origin; i < count; i++, bit += step) {
                        flags[i] = !!(c.bytes[at + (bit >>> 3)] & (128 >>> (bit & 7)));
                    }
                    return flags;
                }
            };
        }
        if (s.kind === "option" && s.representation !== undefined) {
            if (s.representation !== "kit") fail("Unknown option representation");
            // A private marker keeps Some(null) distinct from None, even in nested layouts.
            const missing = Symbol();
            const inner = option(s, depth, tail, missing);
            const unwrap = value => {
                if (value === null) return missing;
                if (typeof value !== "object" || !own(value, "__option")) return value;
                const tag = fieldValue(value, "__option");
                if (tag === "Some") return fieldValue(value, "value");
                if (tag === "None") return missing;
                fail("Invalid option variant");
            };
            return {
                fixed: inner.fixed, min: inner.min,
                size(v, b) { return inner.size(unwrap(v), b); },
                write(v, c) { inner.write(unwrap(v), c); },
                put: inner.put && ((v, c) => inner.put(unwrap(v), c)),
                read(c) {
                    const value = inner.read(c);
                    return value === missing ? { __option: "None" } : { __option: "Some", value };
                }
            };
        }
        if (s.kind === "option") return option(s, depth, tail, null);
        if (s.kind === "array") {
            const fixed=s.length!==undefined,rest=s.remainder===true,countFrom=countLink(s,prior),dependent=countFrom!==undefined;
            if(fixed&&s.maxLength!==undefined)fail("Choose fixed or prefixed array");
            if((fixed||dependent)&&s.prefix!==undefined)fail("A length prefix needs a variable length");
            const limit=integer(fixed?s.length:s.maxLength,0,HARD_ITEMS,"array count"),item=node(s.item,depth+1);
            if(rest&&!item.min)fail("Remainder array items need a minimum width");
            const zeroEnd = s.zeroTerminated === true;
            if (zeroEnd && (!rest || s.item?.kind !== "union" || s.item.tag !== "u16" || s.item.variants.some(([tag]) => tag === 0))) {
                fail("A zero terminator needs a remainder array of nonzero u16 variants");
            }
            const prefix=fixed||dependent||rest?null:counter(s.prefix??"u32",LENGTHS,"length prefix");
            if(prefix&&limit>prefix.max)fail("maxLength exceeds its length prefix");
            // An array that never holds an item is zero bytes wide whatever its item is.
            const width=!fixed?undefined:limit===0?0:item.fixed!==undefined?cap(limit*item.fixed):undefined;
            const expected=count=>dependent?integer(count,0,limit,"dependent array count"):limit;
            return {countFrom,fixed:width,min:fixed?cap(limit*item.min):prefix?prefix.min:0,
                size(v,b,count){if(!Array.isArray(v)||v.length>limit||((fixed||dependent)&&v.length!==expected(count)))fail("Invalid array count");charge(b,v.length);let n=prefix?prefix.width(v.length):0;for(let i=0;i<v.length;i++)n=sum(n,item.size(v[i],b),maxBytes);return n;},
                write(v,c,count){if(dependent&&v.length!==expected(count))fail("Dependent array count mismatch");if(prefix)prefix.write(v.length,c);for(let i=0;i<v.length;i++)item.write(v[i],c);},
                put:fixed?(v,c)=>{if(!Array.isArray(v)||v.length!==limit)fail("Invalid array count");charge(c,limit);for(let i=0;i<limit;i++)item.put(v[i],c);}:undefined,
                read(c,count){
                    if(rest){
                        // Every item is at least one byte wide, so this loop always advances.
                        const out=[];
                        while(c.at<c.end){
                            if (zeroEnd && c.bytes[c.at] === 0 && (c.at + 1 === c.end || c.bytes[c.at + 1] === 0)) {
                                c.at = c.end;
                                break;
                            }
                            if(out.length>=limit)fail("Remainder array count exceeded");
                            if(item.min>c.end-c.at)fail("Truncated remainder item");
                            charge(c,1);out.push(item.read(c));
                        }
                        return out;
                    }
                    const n=fixed?limit:dependent?expected(count):prefix.read(c);
                    if(n>limit||n*item.min>c.end-c.at)fail("Invalid array count or truncated items");charge(c,n);const out=new Array(n);for(let i=0;i<n;i++)out[i]=item.read(c);return out;
                } };
        }
        if(s.kind==="map"||s.kind==="set"){
            const map=s.kind==="map";
            const limit=integer(s.maxLength,0,HARD_ITEMS,"collection count");
            const prefix=counter(s.prefix??"u32",LENGTHS,"length prefix");
            if(limit>prefix.max)fail("maxLength exceeds its length prefix");
            const ordered = map && s.order === "insertion";
            if (s.order !== undefined && (!ordered || s.key?.kind === "bytes")) fail("Invalid collection order");
            const shape=map?s.key:s.item,compare=keyComparator(shape);
            // Keys are sized in the caller's order and written in sorted order,
            // so an address key is converted at each step instead of scheduled.
            const key=shape==="address"?{fixed:32,min:32,
                size(v){decodeArtemisAddress(v);return 32;},
                write(v,c){c.bytes.set(decodeArtemisAddress(v),take(c,32));},
                read:node(shape,depth+1).read}:node(shape,depth+1);
            const value=map?node(s.value,depth+1):null;
            const itemMin=sum(key.min,value?.min??0,maxBytes);
            function sorted(v,b){
                if(!(v instanceof (map?Map:Set)))fail("Expected "+(map?"Map":"Set"));
                const n=(map?mapCount:setCount).call(v);
                if(n>limit)fail("Collection count exceeded");
                charge(b,n);
                const entries=map?[...Map.prototype.entries.call(v)]:[...Set.prototype.values.call(v)];
                let bytes=prefix.width(n);
                for(const entry of entries)bytes=sum(bytes,key.size(map?entry[0]:entry,b),maxBytes);
                if (!ordered) {
                    entries.sort(map?(a,b)=>compare(a[0],b[0]):compare);
                    for(let i=1;i<entries.length;i++)if(compare(map?entries[i-1][0]:entries[i-1],map?entries[i][0]:entries[i])===0)
                        fail("Duplicate canonical collection key");
                }
                // Store the sorted schedule before descending into map values.
                // Nested collection schedules are consumed in the same order.
                if(b.retainPlans)(b.plans??=[]).push(entries);
                if(map)for(const entry of entries)bytes=sum(bytes,value.size(entry[1],b),maxBytes);
                return bytes;
            }
            return {min:prefix.min,
                size:sorted,
                write(v,c){
                    const entries=c.plans[c.planAt++];
                    prefix.write(entries.length,c);
                    if(map)for(const [k,val] of entries){key.write(k,c);value.write(val,c);}
                    else for(const k of entries)key.write(k,c);
                },
                read(c){
                    const n=prefix.read(c);
                    if(n>limit||n*itemMin>c.end-c.at)fail("Invalid collection count or truncated items");
                    charge(c,n);
                    const out=map?new Map():new Set();let previous;
                    for(let i=0;i<n;i++){
                        // Keys are owned even when ordinary byte fields are borrowed.
                        const borrow=c.borrow;c.borrow=false;
                        let k;try{k=key.read(c);}finally{c.borrow=borrow;}
                        if (ordered ? out.has(k) : i && compare(previous,k) >= 0) fail("Noncanonical collection order or duplicate key");
                        previous=k;
                        if(map)out.set(k,value.read(c));else out.add(k);
                    }
                    return out;
                } };
        }
        if(s.kind==="sentinelArray"){
            const limit=integer(s.maxLength,0,HARD_ITEMS,"sentinel item count");
            const marker=Uint8Array.from(byteArray(s.sentinel)),item=node(s.item,depth+1);
            if(!marker.length||marker.length>item.min||marker.length>maxBytes)
                fail("Sentinel must fit within the minimum encoded item width");
            function matches(c,at){
                if(c.end-at<marker.length)return false;
                for(let i=0;i<marker.length;i++)if(c.bytes[at+i]!==marker[i])return false;
                return true;
            }
            return {min:marker.length,
                size(v,b){
                    b.staged=true;
                    if(!Array.isArray(v)||v.length>limit)fail("Invalid sentinel item count");
                    charge(b,v.length);let n=marker.length;
                    for(const entry of v)n=sum(n,item.size(entry,b),maxBytes);
                    return n;
                },
                write(v,c){
                    for(const entry of v){
                        const start=c.at;item.write(entry,c);
                        if(c.at-start<marker.length||matches(c,start))fail("Sentinel collides with item prefix");
                    }
                    c.bytes.set(marker,take(c,marker.length));
                },
                read(c){
                    const out=[];
                    while(true){
                        if(matches(c,c.at)){take(c,marker.length);return out;}
                        if(c.end-c.at<marker.length)fail("Missing required sentinel");
                        if(out.length>=limit)fail("Sentinel item count exceeded");
                        if(item.min>c.end-c.at)fail("Truncated sentinel item");
                        charge(c,1);const start=c.at;
                        const entry=item.read(c);
                        if(c.at-start<marker.length)fail("Sentinel item made insufficient progress");
                        out.push(entry);
                    }
                } };
        }
        if(s.kind==="union"){
            if(!Array.isArray(s.variants)||s.variants.length<1||s.variants.length>256)fail("Invalid union variants");
            const head=counter(s.tag??"u8",TAGS,"union tag");
            const variants=new Map();let min=Infinity,fixed;
            for(const pair of s.variants){
                if(!Array.isArray(pair)||pair.length!==2)fail("Invalid union variant");
                const tag=integer(pair[0],0,head.max,"union tag");
                if(variants.has(tag))fail("Duplicate union tag");
                const item=node(pair[1],depth+1,undefined,tail);
                fixed=variants.size===0?item.fixed:fixed===item.fixed?fixed:undefined;
                min=Math.min(min,item.min);variants.set(tag,item);
            }
            if(fixed!==undefined)fixed=sum(head.min,fixed,maxBytes);
            function select(tag){integer(tag,0,head.max,"union tag");const item=variants.get(tag);if(!item)fail("Unknown union tag");return item;}
            return {fixed,min:sum(head.min,min,maxBytes),
                size(v,b){const item=select(fieldValue(v,"tag"));return sum(head.min,item.size(fieldValue(v,"value"),b),maxBytes);},
                write(v,c){const tag=v.tag,item=select(tag);head.write(tag,c);item.write(v.value,c);},
                put(v,c){const tag=fieldValue(v,"tag"),item=select(tag);head.write(tag,c);item.put(fieldValue(v,"value"),c);},
                read(c){const tag=head.read(c),item=select(tag);return {tag,value:item.read(c)};} };
        }
        if (s.kind === "tsEnum") return reflectedEnum(s.members, s.tag, s.useValuesAsDiscriminators);
        if (s.kind === "enum") {
            // A named variant is written as its position in the list.
            if(!Array.isArray(s.variants)||s.variants.length<1||s.variants.length>256)fail("Invalid enum variants");
            const head=counter(s.tag??"u8",TAGS,"enum tag"),names=[],index=new Map();
            for(const name of s.variants){
                if(typeof name!=="string"||!name.length||index.has(name))fail("Invalid or duplicate enum variant");
                index.set(name,names.length);names.push(name);
            }
            return {fixed:head.min,min:head.min,
                size(v){if(typeof v!=="string"||!index.has(v))fail("Unknown enum variant");return head.min;},
                write(v,c){head.write(index.get(v),c);},
                put(v,c){const at=index.get(v);if(at===undefined)fail("Unknown enum variant");head.write(at,c);},
                read(c){const at=head.read(c);if(at>=names.length)fail("Unknown enum tag");return names[at];} };
        }
        if (s.kind === "tuple") {
            if(!Array.isArray(s.items)||s.items.length>256)fail("Invalid tuple items");
            const items=s.items.map((shape,i)=>node(shape,depth+1,undefined,tail&&i===s.items.length-1));
            let fixed=0,min=0;
            for(const item of items){fixed=fixed===undefined||item.fixed===undefined?undefined:sum(fixed,item.fixed,maxBytes);min=sum(min,item.min,maxBytes);}
            return {fixed,min,
                size(v,b){if(!Array.isArray(v)||v.length!==items.length)fail("Invalid tuple");charge(b,items.length);let n=0;for(let i=0;i<items.length;i++)n=sum(n,items[i].size(v[i],b),maxBytes);return n;},
                write(v,c){for(let i=0;i<items.length;i++)items[i].write(v[i],c);},
                put(v,c){if(!Array.isArray(v)||v.length!==items.length)fail("Invalid tuple");charge(c,items.length);for(let i=0;i<items.length;i++)items[i].put(v[i],c);},
                read(c){charge(c,items.length);const out=new Array(items.length);for(let i=0;i<items.length;i++)out[i]=items[i].read(c);return out;} };
        }
        if (s.kind === "constant") {
            // Fixed bytes such as an account discriminator. They carry no
            // value: written as given, and anything else is refused on read.
            const marker=Uint8Array.from(byteArray(s.bytes)),width=cap(marker.length);
            if(!width)fail("A constant needs at least one byte");
            return {hidden:true,constant:marker,fixed:width,min:width,
                size(v){if(v!==undefined)fail("A constant takes no value");return width;},
                write(v,c){c.bytes.set(marker,take(c,width));},
                put(v,c){if(v!==undefined)fail("A constant takes no value");c.bytes.set(marker,take(c,width));},
                read(c){const at=take(c,width);for(let i=0;i<width;i++)if(c.bytes[at+i]!==marker[i])fail("Constant bytes do not match");return undefined;} };
        }
        if (s.kind === "padding") {
            // Written as zero bytes and skipped on read without inspection.
            const width=cap(integer(s.length,1,maxBytes,"padding length"));
            return {hidden:true,fixed:width,min:width,
                size(v){if(v!==undefined)fail("Padding takes no value");return width;},
                write(v,c){const at=take(c,width);c.bytes.fill(0,at,at+width);},
                put(v,c){if(v!==undefined)fail("Padding takes no value");take(c,width);},
                read(c){take(c,width);return undefined;} };
        }
        if (s.kind === "struct") {
            if(!Array.isArray(s.fields)||s.fields.length>4096)fail("Invalid struct fields");
            const names=new Map(),fields=[];let fixed=0,min=0;
            for(const pair of s.fields){if(!Array.isArray(pair)||pair.length!==2||typeof pair[0]!=="string"||names.has(pair[0]))fail("Invalid or duplicate field name");const [key,shape]=pair;const item=node(shape,depth+1,names,tail&&pair===s.fields[s.fields.length-1]);names.set(key,typeof shape==="string"?shape:null);fields.push({key,item,offset:fixed,countFrom:item.countFrom,hidden:item.hidden===true});fixed=fixed===undefined||item.fixed===undefined?undefined:sum(fixed,item.fixed,maxBytes);min=sum(min,item.min,maxBytes);}
            const offsets=Object.create(null),constants=[];
            for(const f of fields)if(f.offset!==undefined&&f.item.fixed!==undefined){
                offsets[f.key]=Object.freeze({offset:f.offset,size:f.item.fixed});
                if(f.item.constant)constants.push({offset:f.offset,bytes:f.item.constant});
            }
            const metadata={fixed,min,fields,offsets:Object.freeze(offsets),constants};
            function put(out,key,value){if(key in out)Object.defineProperty(out,key,{value,enumerable:true,writable:true,configurable:true});else out[key]=value;}
            // Constants and padding have no entry in a record: nothing is
            // read from the caller for them and nothing is returned.
            const given=(v,f)=>f.hidden?undefined:fieldValue(v,f.key);
            // Only visible fields were checked by size. Hidden names may even be getters.
            // Keep ordinary structs on a dependency-free traversal. Only layouts
            // with an actual count link pay the extra record lookup.
            if(!fields.some(f=>f.countFrom!==undefined))return {...metadata,
                size(v,b){if(!v||typeof v!=="object"||Array.isArray(v))fail("Expected struct record");charge(b,fields.length);let n=0;for(const f of fields)n=sum(n,f.item.size(given(v,f),b),maxBytes);return n;},
                write(v,c){for(const f of fields)f.item.write(f.hidden?undefined:v[f.key],c);},
                put(v,c){if(!v||typeof v!=="object"||Array.isArray(v))fail("Expected struct record");charge(c,fields.length);for(const f of fields)f.item.put(given(v,f),c);},
                read(c){charge(c,fields.length);const out={};for(const f of fields){const value=f.item.read(c);if(!f.hidden)put(out,f.key,value);}return out;} };
            const countFor=(v,f)=>f.countFrom===undefined?undefined:fieldValue(v,f.countFrom);
            return {...metadata,
                size(v,b){if(!v||typeof v!=="object"||Array.isArray(v))fail("Expected struct record");charge(b,fields.length);let n=0;for(const f of fields)n=sum(n,f.item.size(given(v,f),b,countFor(v,f)),maxBytes);return n;},
                write(v,c){for(const f of fields)f.item.write(f.hidden?undefined:v[f.key],c,f.countFrom===undefined?undefined:v[f.countFrom]);},
                read(c){charge(c,fields.length);const out={};for(const f of fields){const value=f.item.read(c,countFor(out,f));if(!f.hidden)put(out,f.key,value);}return out;} };
        }
        fail("Unknown binary schema kind");
    }
    const root=node(schema,0,undefined,true);
    if(root.min>maxBytes)fail("Minimum layout exceeds byte budget");
    function cursor(bytes,offset,end,borrow) {
        byteArray(bytes);integer(offset,0,bytes.length,"offset");integer(end,offset,bytes.length,"end");
        return {bytes,view:new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),at:offset,end:Math.min(end,offset+maxBytes),items:maxItems,borrow};
    }
    function size(value){return cap(root.size(value,{items:maxItems}));}
    function emit(value,bytes,offset,n,plans){
        const c=cursor(bytes,offset,offset+n,false);
        if(plans){c.plans=plans;c.planAt=0;}
        root.write(value,c);
        if(c.at!==offset+n||(plans&&c.planAt!==plans.length))fail("Binary write size mismatch");
        return c.at;
    }
    // A layout of one width is checked and written in a single walk, into zero bytes nobody else holds.
    function area(){
        const c=cursor(new Uint8Array(root.fixed),0,root.fixed,false);
        c.retainPlans=true;c.planAt=0;
        return c;
    }
    function compose(value,c){
        root.put(value,c);
        if(c.at!==root.fixed||(c.plans&&c.planAt!==c.plans.length))fail("Binary write size mismatch");
    }
    // For a caller's buffer a small layout of one width keeps one staging area: the record is composed there
    // and copied across whole. The area is cleared after every call, and a call that begins while another is
    // running does not share it.
    let stage=null,staging=false;
    function write(value,bytes,offset=0){
        byteArray(bytes);integer(offset,0,bytes.length,"offset");
        if(root.fixed!==undefined&&root.fixed<=STAGED_BYTES&&!staging){
            const c=stage??=area();
            staging=true;
            try{
                c.target=bytes.buffer;
                compose(value,c);
                if(root.fixed>bytes.length-offset)fail("Insufficient destination bytes");
                bytes.set(c.bytes,offset);
            }finally{
                c.bytes.fill(0);c.at=0;c.items=maxItems;c.plans=undefined;c.planAt=0;c.target=undefined;
                staging=false;
            }
            return offset+root.fixed;
        }
        // Unselected variants and absent options need no write schedule or staging.
        const budget={items:maxItems,target:bytes.buffer,retainPlans:true};
        const n=cap(root.size(value,budget));
        if(n>bytes.length-offset)fail("Insufficient destination bytes");
        if(budget.staged){
            // Sentinel collisions depend on actual encoded prefixes. Validate
            // into one private exact-size region before exposing any writes.
            const scratch=new Uint8Array(n);emit(value,scratch,0,n,budget.plans);
            bytes.set(scratch,offset);return offset+n;
        }
        return emit(value,bytes,offset,n,budget.plans);
    }
    function read(bytes,offset=0,end=bytes.length,readOptions={}){
        const c=cursor(bytes,offset,end,readOptions.borrowBytes===true);const value=root.read(c);return [value,c.at];
    }
    const fieldsByName=new Map((root.fields||[]).filter(f=>own(root.offsets,f.key)).map(f=>[f.key,f]));
    const constants=root.constants||[];
    return Object.freeze({fixedSize:root.fixed,maxSize:root.fixed??maxBytes,fieldOffsets:root.offsets||Object.freeze(Object.create(null)),getSizeFromValue:size,write,read,
        encode(value){if(root.fixed!==undefined){const c=area();compose(value,c);return c.bytes;}const budget={items:maxItems,retainPlans:true};const n=cap(root.size(value,budget));const bytes=new Uint8Array(n);emit(value,bytes,0,n,budget.plans);return bytes;},
        decode(bytes,readOptions={}){byteArray(bytes);if(bytes.length>maxBytes)fail("Binary layout byte budget exceeded");const [value,end]=read(bytes,0,bytes.length,readOptions);if(end!==bytes.length)fail("Trailing binary data");return value;},
        readField(bytes,name,offset=0,end=bytes.length,readOptions={}){const f=fieldsByName.get(name);if(!f)fail("Field has no static byte range");const c=cursor(bytes,offset,end,readOptions.borrowBytes===true);take(c,f.offset);const stop=c.at+f.item.fixed;if(stop>c.end)fail("Truncated field");c.end=stop;return f.item.read(c);},
        encodeField(name,value){
            const f=fieldsByName.get(name);if(!f)fail("Field has no static byte range");
            const budget={items:maxItems,retainPlans:true};const n=cap(f.item.size(value,budget));
            if(n!==f.item.fixed)fail("Binary write size mismatch");
            const bytes=new Uint8Array(n);const c=cursor(bytes,0,n,false);
            if(budget.plans){c.plans=budget.plans;c.planAt=0;}
            f.item.write(value,c);
            if(c.at!==n||(budget.plans&&c.planAt!==budget.plans.length))fail("Binary write size mismatch");
            return bytes;
        },
        getConstants(){return constants.map(({offset,bytes})=>({offset,bytes:bytes.slice()}));},
        matchesConstants(bytes,offset=0,end=bytes.length){
            byteArray(bytes);integer(offset,0,bytes.length,"offset");integer(end,offset,bytes.length,"end");
            for(const {offset:at,bytes:marker} of constants){
                const start=offset+at;
                if(marker.length>end-start)return false;
                for(let i=0;i<marker.length;i++)if(bytes[start+i]!==marker[i])return false;
            }
            return true;
        } });
}

/** Structural codec for consumers that compose offset-based encoders/decoders.
 * Keep exact-consumption decoding on the original layout; this facade reads
 * one value at the supplied offset. Variable codecs must omit fixedSize.
 */
function asArtemisCodec(layout) {
    const common = {
        encode: value => layout.encode(value),
        write: (value, bytes, offset) => layout.write(value, bytes, offset),
        read: (bytes, offset) => layout.read(bytes, offset),
        decode: (bytes, offset = 0) => layout.read(bytes, offset)[0]
    };
    return Object.freeze(layout.fixedSize === undefined
        ? { ...common, maxSize: layout.maxSize, getSizeFromValue: value => layout.getSizeFromValue(value) }
        : { ...common, fixedSize: layout.fixedSize });
}

// A post-offset may inspect the encoded bytes or reject the cursor. Compose
// that case in a private window and commit only after validating both offsets.
function offsetArtemisCodec(codec, { preOffset, postOffset } = {}) {
    if (!codec || typeof codec.read !== "function" || typeof codec.write !== "function") fail("Expected a codec");
    for (const rule of [preOffset, postOffset]) {
        if (rule !== undefined && typeof rule !== "function") fail("Invalid offset rule");
    }
    const check = (i, bytes) => integer(i, 0, bytes.length, "codec offset");
    function position(bytes, offset) {
        check(offset, byteArray(bytes));
        const length = bytes.length;
        function wrapBytes(n) {
            if (!Number.isSafeInteger(n)) fail("Invalid wrapped offset");
            if (!length) return 0;
            const rest = n % length;
            return rest < 0 ? length + rest : rest || 0;
        }
        const scope = { bytes, preOffset: offset, wrapBytes };
        const start = preOffset ? check(preOffset(scope), bytes) : offset;
        return { ...scope, newPreOffset: start };
    }
    function advance(scope, end) {
        check(end, scope.bytes);
        return postOffset ? check(postOffset({ ...scope, postOffset: end }), scope.bytes) : end;
    }
    function read(bytes, offset = 0) {
        const scope = position(bytes, offset);
        const [value, next] = codec.read(bytes, scope.newPreOffset);
        return [value, advance(scope, next)];
    }
    function write(value, bytes, offset = 0) {
        const scope = position(bytes, offset), start = scope.newPreOffset;
        if (!postOffset) return check(codec.write(value, bytes, start), bytes);
        const window = new Uint8Array(bytes);
        const end = codec.write(value, window, start);
        const next = advance({ ...scope, bytes: window }, end);
        bytes.set(window);
        return next;
    }
    const size = codec.fixedSize === undefined ? value => codec.getSizeFromValue(value) : () => codec.fixedSize;
    function encode(value) {
        const bytes = new Uint8Array(integer(size(value), 0, HARD_BYTES, "codec size"));
        write(value, bytes, 0);
        return bytes;
    }
    const spec = codec.fixedSize === undefined ? { maxSize: codec.maxSize, getSizeFromValue: size } : { fixedSize: codec.fixedSize };
    return Object.freeze({ ...spec, read, write, encode, decode: (bytes, offset) => read(bytes, offset)[0] });
}

module.exports = { compileArtemisLayout, asArtemisCodec, offsetArtemisCodec };

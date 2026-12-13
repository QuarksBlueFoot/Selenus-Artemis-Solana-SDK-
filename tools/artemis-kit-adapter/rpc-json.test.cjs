const test = require('node:test');
const assert = require('node:assert/strict');
const {parseArtemisRpcJson:parse,stringifyArtemisRpcJson:encode,artemisRpcJsonCodec} = require('./rpc-json.js');
const {createArtemisKitRpcTransport} = require('./kit-rpc-core.js');

test('all u64 boundary values and marker objects survive exactly',()=>{
    const input={id:'1',params:[9007199254740992n,9007199254740993n,18446744073709551615n,-9223372036854775808n,{'$n':'42'},'18446744073709551615',1.25]};
    const raw=encode(input);assert.ok(raw.includes('9007199254740992,9007199254740993,18446744073709551615,-9223372036854775808'));
    assert.deepEqual(parse(raw),input);assert.deepEqual(parse('{"__proto__":{"polluted":true}}'),JSON.parse('{"__proto__":{"polluted":true}}'));assert.equal({}.polluted,undefined);
    assert.deepEqual(parse('[1e3,2E+2,1.5,1e-2,-0]'),[1000n,200n,1.5,.01,0n]);
});
test('ignores application bigint hooks and rejects already-rounded numbers',()=>{
    const old=Object.getOwnPropertyDescriptor(BigInt.prototype,'toJSON');
    Object.defineProperty(BigInt.prototype,'toJSON',{configurable:true,value(){return 'wrong';}});
    try {assert.equal(encode({value:18446744073709551615n}),'{"value":18446744073709551615}');}finally{if(old)Object.defineProperty(BigInt.prototype,'toJSON',old);else delete BigInt.prototype.toJSON;}
    assert.throws(()=>encode(9007199254740992),RangeError);assert.throws(()=>encode(Infinity),RangeError);
});
test('malformed, ambiguous and unbounded data fail closed',()=>{
    for(const raw of ['01','[1,]','{"x":1,"x":2}','{"x":1,"\\u0078":2}','1e9999','1.0e9999','1e+','"\\q"','true false','['.repeat(130)+'0'+']'.repeat(130)])assert.throws(()=>parse(raw));
    const loop={};loop.self=loop;assert.throws(()=>encode(loop));assert.throws(()=>encode({get x(){throw new Error('accessed');}}),/accessors/);assert.throws(()=>encode(new Date()));assert.throws(()=>encode(Array(2)));
});
test('50,000 deterministic signed 64-bit integer and escape round trips',()=>{
    let state=0x3afebf1234567890n;
    for(let i=0;i<50000;i++){state=BigInt.asUintN(64,state*6364136223846793005n+1442695040888963407n);const input=[state,BigInt.asIntN(64,state),'"\\\n$ n '+i,{'$n':String(state)}];assert.deepEqual(parse(encode(input)),input);}
});
test('real codec integration preserves raw request values and structured errors',async()=>{
    const payload={jsonrpc:'2.0',id:'17',method:'getBalance',params:[18446744073709551615n]};
    const transport=createArtemisKitRpcTransport({request:async raw=>{assert.equal(raw,'{"jsonrpc":"2.0","id":"17","method":"getBalance","params":[18446744073709551615]}');return '{"jsonrpc":"2.0","id":"17","error":{"code":-32002,"message":"simulation failed","data":{"unitsConsumed":9007199254740993}}}';}},artemisRpcJsonCodec);
    const result=await transport({payload});assert.equal(result.error.code,-32002n);assert.equal(result.error.data.unitsConsumed,9007199254740993n);
});

test('repeated RPC rows preserve omissions, ordering and escaping across chunks', () => {
    const escaped = ['\u0000', '"', '\\', '\r\n', '\ud800', '\udfff', '\ud83d\udcc8', '\u2028', '\t'];
    const shared = { address: 'x'.repeat(44), amount: 1.5 };
    const rows = Array.from({ length: 1500 }, (_, i) => {
        const name = escaped[i % escaped.length] + 'owner';
        const value = 'x'.repeat(42) + escaped[(i * 5) % escaped.length];
        return i % 3 === 0
            ? { optional: undefined, [name]: value, data: [undefined, -0, shared] }
            : { data: [shared, null], [name]: value, optional: i % 2 ? i : undefined };
    });
    const body = { rows, other: rows.slice().reverse(), tail: [Object.create(null), shared] };
    assert.equal(encode(body), JSON.stringify(body));
    assert.equal(encode({ rows: [{ a: 1 }, { b: 2 }, { a: undefined, b: 3 }] }), '{"rows":[{"a":1},{"b":2},{"b":3}]}');
    const late = Object.defineProperty({}, 'address', { enumerable: true, get() { throw new Error('read'); } });
    assert.throws(() => encode([shared, late]), /accessors/);
    const array = Object.defineProperty([], 0, { get() { throw new Error('read'); } });
    assert.throws(() => encode(array), /accessor/);
    const cycle = [shared, { children: [] }];
    cycle[1].children.push(cycle);
    assert.throws(() => encode(cycle), /Cyclic/);
});

test('RPC output limits include escaped text, punctuation, and previously emitted chunks', () => {
    const chunk = 'a'.repeat(65533);
    const rows = Array(256).fill(chunk);
    assert.throws(() => encode(rows), /text exceeds/);
    rows[255] = chunk.slice(1);
    assert.equal(encode(rows).length, 16777216);
    rows[255] = chunk.slice(2) + '\n';
    assert.throws(() => encode(rows), /text exceeds/);
    const edge = 10n ** 999n;
    assert.equal(encode(-edge), '-' + edge);
    assert.throws(() => encode(-10n * edge), /digit bound/);
});

test('field cache collisions agree with JSON.stringify on irregular records', () => {
    let state = 0xe7f3;
    const draw = n => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return (state >>> 8) % n;
    };
    const keys = ['aa', 'bb', 'c\n', 'd"', 'ee', 'x'.repeat(130), 'x'.repeat(18), '__proto__', 'constructor'];
    const values = [null, true, false, undefined, -0, 1.25, 1e-7, 'x'.repeat(42), 'y'.repeat(42)];
    const row = () => {
        const obj = Object.create(null);
        for (let n = draw(12); n > 0; n--) obj[keys[draw(keys.length)]] = values[draw(values.length)];
        return obj;
    };
    for (let i = 0; i < 100; i++) {
        const input = { data: Array.from({ length: 64 }, () => ({ ...row(), zz: row(), xx: row() })) };
        assert.equal(encode(input), JSON.stringify(input));
    }
});

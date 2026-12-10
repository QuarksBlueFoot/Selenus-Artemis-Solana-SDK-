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

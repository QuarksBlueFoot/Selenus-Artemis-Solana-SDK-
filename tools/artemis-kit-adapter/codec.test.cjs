const test = require('node:test');
const assert = require('node:assert/strict');
const {parseArtemisRpcJson:parse,stringifyArtemisRpcJson:encode} = require('./rpc-json.js');

test('ordinary strings, escaped strings, control rejection and integer token grammar', () => {
    for (const s of ['', 'rpc', 'λ🛰', '\ud800', '\u2028\u2029', '\u0000\n\r\t', 'quote"slash\\', '\\u0022']) {
        assert.equal(parse(JSON.stringify(s)), s);
    }
    for (let i=0;i<32;i++) assert.throws(()=>parse('"'+String.fromCharCode(i)+'"'), SyntaxError);
    for (const s of ['"\\q"','"\\u12xz"','"abc\\','"abc','"\\\n"','01','1.','-','1e','1e+','truex','[1,]','{"a":1,}']) assert.throws(()=>parse(s),SyntaxError);
    assert.deepEqual(parse('[0,-0,1e0,1E+0,1e3,-1e3,1e-0,1.0,1e-2,1.0e2]'), [0n,0n,1n,1n,1000n,-1000n,1,1,.01,100]);
    assert.equal(parse('1e999'),10n**999n);
    assert.throws(()=>parse('1e1000'),SyntaxError);
    assert.throws(()=>parse('1'.repeat(1001)),SyntaxError);
    assert.equal(parse('1'.repeat(1000)),BigInt('1'.repeat(1000)));
});

test('object fast path never invokes inherited setters and detects decoded duplicate keys', () => {
    let called = 0;
    Object.defineProperty(Object.prototype, 'artemisInheritedTest', {configurable:true,set(){called++;}});
    try {
        const actual = parse('{"artemisInheritedTest":9,"__proto__":{"polluted":true},"constructor":3,"toString":"ok"}');
        assert.equal(called,0);
        assert.equal(actual.artemisInheritedTest,9n);
        assert.equal(actual.constructor,3n);
        assert.equal(actual.toString,'ok');
        assert.deepEqual(actual.__proto__,{polluted:true});
        assert.equal(Object.getPrototypeOf(actual),Object.prototype);
        for (const key of ['artemisInheritedTest','__proto__','constructor','toString']) {
            assert.throws(()=>parse('{"'+key+'":1,"'+key+'":2}'),/Duplicate/);
        }
        assert.throws(()=>parse('{"x":1,"\\u0078":2}'),/Duplicate/);
    } finally { delete Object.prototype.artemisInheritedTest; }
});

test('50,000 deterministic signed and unsigned integer / string / marker round trips', () => {
    let state=0x3afebf1234567890n;
    for(let i=0;i<50000;i++) {
        state=BigInt.asUintN(64,state*6364136223846793005n+1442695040888963407n);
        const data={id:String(i),value:[state,BigInt.asIntN(64,state),1.25,true,false,null,'"\\\nλ '+i,{'$n':String(state)}]};
        assert.deepEqual(parse(encode(data)),data);
    }
});

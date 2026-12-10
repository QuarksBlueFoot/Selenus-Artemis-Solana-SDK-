const test = require('node:test');
const assert = require('node:assert/strict');
const { createArtemisKitRpcTransport, ArtemisKitRpcProtocolError } = require('./kit-rpc-core.js');
const payload = { jsonrpc:'2.0', id:'42', method:'getBalance', params:[] };
const codec = { toJson: JSON.stringify, fromJson: raw => JSON.parse(raw) };

test('raw text is dispatched exactly once and codec controls integer representation', async () => {
    let calls=0;
    const transport=createArtemisKitRpcTransport({request:async body=>{calls++;assert.equal(body,JSON.stringify(payload));return '{"jsonrpc":"2.0","id":"42","result":18446744073709551615}';}}, {toJson:JSON.stringify,fromJson:(raw, original)=>{assert.equal(original,payload);assert.ok(raw.includes('18446744073709551615'));return {jsonrpc:'2.0',id:'42',result:18446744073709551615n};}});
    assert.equal((await transport({payload})).result,18446744073709551615n);assert.equal(calls,1);
});
test('strict response correlation and error envelope', async()=>{
    for(const reply of [{jsonrpc:'1.0',id:'42',result:1},{jsonrpc:'2.0',id:42,result:1},{jsonrpc:'2.0',id:null,error:{code:-32603,message:'unknown'}},{jsonrpc:'2.0',id:'42',result:null,error:null},{jsonrpc:'2.0',id:'42'},{jsonrpc:'2.0',id:'42',error:{code:'-1',message:'bad'}}]){
        const transport=createArtemisKitRpcTransport({request:async()=>JSON.stringify(reply)},codec);await assert.rejects(transport({payload}),ArtemisKitRpcProtocolError);
    }
    const response={jsonrpc:'2.0',id:'42',error:{code:-32601,message:'missing'}};
    assert.deepEqual(await createArtemisKitRpcTransport({request:async()=>JSON.stringify(response)},codec)({payload}),response);
});
test('cancel before dispatch, while pending, and late host error',async()=>{
    let calls=0, rejectHost, observed;
    const transport=createArtemisKitRpcTransport({request:(_,signal)=>{calls++;observed=signal;return new Promise((_,reject)=>{rejectHost=reject;});}},codec);
    const before=new AbortController();before.abort();await assert.rejects(transport({payload,signal:before.signal}));assert.equal(calls,0);
    const during=new AbortController();const pending=transport({payload,signal:during.signal});await Promise.resolve();assert.equal(calls,1);assert.equal(observed,during.signal);during.abort();await assert.rejects(pending);rejectHost(new Error('late'));await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);
});
test('writes are not replayed and bounds fail closed',async()=>{
    let calls=0;const write={...payload,method:'sendTransaction'};
    const t=createArtemisKitRpcTransport({request:async()=>{calls++;throw new Error('lost response');}},codec);await assert.rejects(t({payload:write}));assert.equal(calls,1);
    const bounded=createArtemisKitRpcTransport({request:async()=>{calls++;return 'x'.repeat(101);}},codec,{maxResponseChars:100});await assert.rejects(bounded({payload}),ArtemisKitRpcProtocolError);assert.equal(calls,2);
    const small=createArtemisKitRpcTransport({request:async()=>{calls++;}},codec,{maxRequestChars:5});await assert.rejects(small({payload}),ArtemisKitRpcProtocolError);assert.equal(calls,2);
});

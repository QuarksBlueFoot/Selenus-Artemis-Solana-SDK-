"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const api=require("./realtime-core.js");
const json=require("./rpc-json.js").artemisRpcJsonCodec;

async function realtimeContracts(api,json){
    const {createArtemisSubscriptionSession:create,createArtemisWebSocketHost:wrap,ArtemisSubscriptionGapError:Gap,ArtemisSubscriptionRpcError:Rpc}=api;
    const check=(v,m)=>{if(!v)throw Error(m)};
    async function rejection(p,reason){
        let error;try{await p}catch(e){error=e}
        check(error instanceof Gap&&error.reason===reason,"Expected "+reason+", got "+error?.reason+" "+error?.message);
    }
    function throws(fn){let caught=false;try{fn()}catch{caught=true}check(caught,"Expected synchronous refusal");}
    const sessions=[];
    function fixture(options={}){
        let receiver,closed=0,detached=0;
        const requests=[];
        const host={send(raw){requests.push(json.fromJson(raw));},
            listen(r){receiver=r;return ()=>{detached++;};},
            close(){closed++;}};
        const session=create(host,json,options);
        sessions.push(session);
        function raw(value){receiver.message(json.toJson(value));}
        function ack(i,result){raw({jsonrpc:"2.0",id:requests[i].id,result});}
        function notify(id,method,result){raw({jsonrpc:"2.0",method,params:{subscription:id,result}});}
        return {session,requests,raw,ack,notify,end:()=>receiver.end(),counts:()=>[closed,detached]};
    }
    let cases=0;
    try{
        const a=fixture();
        const fast=a.session.subscribe("accountSubscribe",["key",{encoding:"base64",commitment:"finalized"}]);
        const slow=a.session.subscribe("accountSubscribe",["key",{commitment:"finalized",encoding:"base64"}],{queueCapacity:1});
        check(a.requests.length===1,"Canonical coalescing");
        const id=9007199254740993n;
        a.ack(0,id);
        const first=fast.next();
        a.notify(id,"accountNotification",{context:{slot:9007199254740995n},value:{lamports:18446744073709551615n}});
        const event=(await first).value;
        check(event.context.slot===9007199254740995n&&event.value.lamports===18446744073709551615n,"Exact integer values");
        check(Object.isFrozen(event)&&Object.isFrozen(event.value)&&Object.isFrozen(event.context),"Shared immutable values");
        const second=fast.next();
        a.notify(id,"accountNotification",{context:{slot:5n},value:{lamports:9n}});
        check((await second).value.value.lamports===9n,"Healthy lease survives overflow");
        await rejection(slow.next(),"overflow");
        check(a.session.stats().leases===1&&a.session.stats().bufferedChars===0,"Overflow releases queue");
        fast.close();check(a.requests.length===2&&a.requests[1].method==="accountUnsubscribe"&&a.requests[1].params[0]===id,"Last lease unsubscribes exact ID");
        throws(()=>a.session.subscribe("accountSubscribe",["key",{encoding:"base64",commitment:"finalized"}]));
        a.ack(1,true);a.notify(id,"accountNotification",{});check(!a.session.stats().closed,"Retired late event ignored");
        const reused=a.session.subscribe("slotSubscribe");a.ack(2,id);await rejection(reused.next(),"protocol");check(a.counts().join(",")==="1,1","Terminal transport cleanup");
        cases++;
        const b=fixture();
        const abandoned=b.session.subscribe("rootSubscribe");
        const pending=abandoned.next();abandoned.close();check((await pending).done,"Local cancellation while pending");
        check(b.requests.length===1,"No unsubscribe before ack");
        const revived=b.session.subscribe("rootSubscribe");
        check(b.requests.length===1,"Pending group can be rejoined");
        revived.close();b.ack(0,0n);check(b.requests[1].method==="rootUnsubscribe","Late acknowledgement is retired");b.ack(1,true);
        check(b.session.stats().groups===0,"Pending cleanup");
        cases++;
        const c=fixture();
        const sig=c.session.subscribe("signatureSubscribe",["sig",{enableReceivedNotification:true}]);
        c.ack(0,5n);
        c.notify(5n,"signatureNotification",{context:{slot:1n},value:"receivedSignature"});
        c.notify(5n,"signatureNotification",{context:{slot:2n},value:{err:{InstructionError:[0n,"Failure"]}}});
        check((await sig.next()).value.value==="receivedSignature","Interim signature");
        check((await sig.next()).value.value.err.InstructionError[0]===0n,"Terminal failed transaction is a status");
        check((await sig.next()).done&&c.requests.length===1&&c.session.stats().groups===0&&c.session.stats().leases===0,"Server auto retirement drains terminal event");
        cases++;
        const d=fixture();
        throws(()=>d.session.subscribe("blockSubscribe",["all"]));
        const block=d.session.subscribe("blockSubscribe",["all",{maxSupportedTransactionVersion:1}]);
        const root=d.session.subscribe("rootSubscribe");
        d.ack(0,10n);d.ack(1,11n);
        const waiting=block.next();
        d.notify(10n,"blockNotification",{context:{slot:3n},value:{slot:3n,block:null,err:{UnsupportedTransactionVersion:1n}}});
        await rejection(waiting,"block-gap");
        check(d.requests[2].method==="blockUnsubscribe","Block failure retires group");
        d.ack(2,true);const good=root.next();d.notify(11n,"rootNotification",3n);check((await good).value===3n,"Other subscriptions unaffected");
        const disconnected=root.next();d.end();await rejection(disconnected,"disconnected");cases++;
        const e=fixture({maxBufferedChars:1});
        const bounded=e.session.subscribe("rootSubscribe");e.ack(0,1n);e.notify(1n,"rootNotification",1n);
        await rejection(bounded.next(),"overflow");check(e.requests.length===2,"Global buffering cap");e.ack(1,true);cases++;
        const g=fixture({maxGroups:1,maxLeases:2,maxSeenIds:1});
        const l=g.session.subscribe("slotSubscribe"),m=g.session.subscribe("slotSubscribe");
        throws(()=>g.session.subscribe("slotSubscribe"));throws(()=>g.session.subscribe("rootSubscribe"));
        g.ack(0,7n);const pendingRead=l.next();
        let duplicate=false;try{await l.next()}catch(x){duplicate=x instanceof TypeError}
        check(duplicate,"One pending read");
        l.close();check((await pendingRead).done,"Close resolves pending");check(g.requests.length===1,"Independent cancellation");
        m.close();g.ack(1,true);throws(()=>g.session.subscribe("rootSubscribe"));cases++;
        const h=fixture();
        const denied=h.session.subscribe("logsSubscribe",["all"]);
        h.raw({jsonrpc:"2.0",id:h.requests[0].id,error:{code:-32602n,message:"Invalid params"}});
        let error;try{await denied.next()}catch(x){error=x}
        check(error instanceof Rpc&&error.code===-32602&&!h.session.stats().closed,"RPC subscription rejection local");
        const malformed=h.session.subscribe("slotSubscribe");h.ack(1,3n);h.notify(3n,"rootNotification",1n);await rejection(malformed.next(),"protocol");cases++;
        const j=fixture();const beforeAck=j.session.subscribe("rootSubscribe");j.notify(55n,"rootNotification",4n);await rejection(beforeAck.next(),"protocol");cases++;
        const k=fixture();const unsub=k.session.subscribe("rootSubscribe");k.ack(0,4n);unsub.close();k.ack(1,false);check(k.session.stats().closed,"Uncertain remote retirement closes socket");cases++;
        // A small AbortSignal-shaped fixture also runs on runtimes without DOM globals.
        const listeners=new Set(),signal={aborted:false,reason:undefined,addEventListener(_,fn){listeners.add(fn)},removeEventListener(_,fn){listeners.delete(fn)}};
        const z=fixture();const aborting=z.session.subscribe("rootSubscribe",[],{signal}),survivor=z.session.subscribe("rootSubscribe");z.ack(0,9n);
        const aborted=aborting.next();signal.aborted=true;for(const fn of listeners)fn();
        await rejection(aborted,"aborted");check(listeners.size===0&&z.requests.length===1,"Abort listener and group isolation");
        const n=survivor.next();z.notify(9n,"rootNotification",8n);check((await n).value===8n,"Survivor");
        throws(()=>z.session.subscribe("rootSubscribe",[],{signal}));cases++;
        // Model checks: many shared leases, shuffled release order, and
        // exact remote counts. Each iteration exercises a complete lifecycle.
        let state=0x6b7241a9;
        const rand=n=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return (state>>>8)%n;};
        for(let i=0;i<500;i++){
            const x=fixture({maxLeases:32,queueCapacity:4});
            const count=1+rand(16),list=Array.from({length:count},()=>x.session.subscribe("rootSubscribe"));
            check(x.requests.length===1,"Model single subscribe");x.ack(0,BigInt(i));
            const firstReads=list.map(l=>l.next());x.notify(BigInt(i),"rootNotification",BigInt(i+1));
            const results=await Promise.all(firstReads);check(results.every(r=>r.value===BigInt(i+1)),"Model fanout");
            const remaining=list.slice();
            while(remaining.length){const at=rand(remaining.length),l=remaining.splice(at,1)[0];await l.return();check(x.requests.length===(remaining.length?1:2),"Model reference ownership");}
            x.ack(1,true);check(x.session.stats().leases===0&&x.session.stats().pendingRequests===0&&x.session.stats().bufferedChars===0&&x.session.stats().groups===0,"Model no retained state");
            x.session.close();
        }
        // Standard WebSocket adapter: no dependency, no actual network.
        const events=new Map(),sent=[];
        const socket={readyState:1,bufferedAmount:0,send(t){sent.push(t);},addEventListener(k,fn){events.set(k,fn);},removeEventListener(k,fn){if(events.get(k)===fn)events.delete(k);},close(){this.readyState=3;}};
        const ws=create(wrap(socket,{maxBufferedBytes:4096}),json);sessions.push(ws);
        const stream=ws.subscribe("rootSubscribe"),req=json.fromJson(sent[0]);
        events.get("message")({data:json.toJson({jsonrpc:"2.0",id:req.id,result:1n})});
        const item=stream.next();events.get("message")({data:json.toJson({jsonrpc:"2.0",method:"rootNotification",params:{subscription:1n,result:12n}})});
        check((await item).value===12n,"Standard socket host");
        const end=stream.next();events.get("close")();await rejection(end,"disconnected");
        check(events.size===0&&socket.readyState===3,"WebSocket detach");
        cases++;
        return {lifecycleGroups:500,edgeCases:cases,exactIntegers:true,coalescing:true,queueIsolation:true};
    }finally{for(const session of sessions)session.close();}
}

test("subscription ownership, lossless fanout and 500 complete lifecycle models",async()=>{
    assert.deepEqual(await realtimeContracts(api,json),{lifecycleGroups:500,edgeCases:11,exactIntegers:true,coalescing:true,queueIsolation:true});
});

test("unacknowledged subscription requests fail instead of leaking a pending group",async()=>{
    let closed=0;
    const host={send(){},listen(){return ()=>{};},close(){closed++;}};
    const session=api.createArtemisSubscriptionSession(host,json,{requestTimeoutMs:10});
    const lease=session.subscribe("slotSubscribe");
    await assert.rejects(lease.next(),e=>e instanceof api.ArtemisSubscriptionGapError&&e.reason==="timeout");
    assert.equal(session.stats().pendingRequests,0);assert.equal(session.stats().leases,0);assert.equal(closed,1);
});

async function sharedFrameContracts(api,json){
    const {createArtemisSubscriptionSession:create,ArtemisSubscriptionGapError:Gap}=api;
    const check=(x,m)=>{if(!x)throw Error(m)};
    const sessions=[];
    function fixture(options={}){
        let receiver;
        const requests=[];
        const session=create({send(raw){requests.push(json.fromJson(raw))},listen(r){receiver=r;return ()=>{}},close(){}},json,options);
        sessions.push(session);
        return {session,requests,ack(i,result){receiver.message(json.toJson({jsonrpc:"2.0",id:requests[i].id,result}));},
            raw(value){receiver.message(value);},end(){receiver.end();}};
    }
    const event=(subscription,method,result)=>json.toJson({jsonrpc:"2.0",method,params:{subscription,result}});
    async function reject(p,reason){let e;try{await p}catch(x){e=x}check(e instanceof Gap&&e.reason===reason,"Expected "+reason);}
    try{
        const raw=event(1n,"rootNotification",9007199254740993n);
        const x=fixture({maxBufferedChars:raw.length,maxLeases:128,queueCapacity:2});
        const leases=Array.from({length:128},()=>x.session.subscribe("rootSubscribe"));
        x.ack(0,1n);x.raw(raw);
        check(x.session.stats().bufferedChars===raw.length&&x.session.stats().leases===128,"One shared frame charged once");
        for(let i=0;i<64;i++)check((await leases[i].next()).value===9007199254740993n,"Exact shared result");
        check(x.session.stats().bufferedChars===raw.length,"Retained by remaining leases");
        for(let i=64;i<127;i++)leases[i].close();
        check(x.session.stats().bufferedChars===raw.length,"Last reference retained");
        check((await leases[127].next()).value===9007199254740993n,"Final queue read");
        check(x.session.stats().bufferedChars===0,"Shared frame released");
        for(const l of leases)l.close();
        check(x.requests.length===2,"One remote unsubscribe");
        x.ack(1,true);check(x.session.stats().groups===0,"Retirement complete");
        const y=fixture({maxBufferedChars:raw.length,queueCapacity:2});
        const active=y.session.subscribe("rootSubscribe"),slow=y.session.subscribe("rootSubscribe");
        y.ack(0,1n);y.raw(raw);await active.next();
        const waiting=active.next();
        y.raw(raw);
        check((await waiting).value===9007199254740993n,"Pending healthy read unaffected");
        await reject(slow.next(),"overflow");
        check(y.session.stats().bufferedChars===0,"Overflow releases old frame");
        await slow.return();check((await slow.next()).done,"Failed lease can be explicitly closed");
        const z=fixture();
        const sig=z.session.subscribe("signatureSubscribe",["sig",{enableReceivedNotification:true}]);
        z.ack(0,5n);z.raw(event(5n,"signatureNotification",{context:{slot:1n},value:"receivedSignature"}));
        z.raw(event(5n,"signatureNotification",{context:{slot:2n},value:{err:null}}));
        z.end();
        check(z.session.stats().closed&&z.session.stats().leases===1,"Completed lease survives socket end");
        check((await sig.next()).value.value==="receivedSignature","Buffered interim event");
        check((await sig.next()).value.value.err===null,"Buffered terminal event");
        check((await sig.next()).done&&z.session.stats().leases===0&&z.session.stats().bufferedChars===0,"Terminal queue drained");
        const w=fixture();
        const complete=w.session.subscribe("signatureSubscribe",["sig"]);w.ack(0,6n);
        w.raw(event(6n,"signatureNotification",{context:{slot:2n},value:{err:null}}));
        w.end();w.session.close();
        check((await complete.next()).done&&w.session.stats().bufferedChars===0,"Explicit close discards completed queue");
        // The remaining references in a shared frame are released on fatal
        // session teardown even when no local consumer has read the frame.
        const q=fixture();
        const one=q.session.subscribe("slotSubscribe"),two=q.session.subscribe("slotSubscribe");
        q.ack(0,8n);q.raw(event(8n,"slotNotification",{slot:3n,parent:2n,root:1n}));q.end();
        await reject(one.next(),"disconnected");await reject(two.next(),"disconnected");
        check(q.session.stats().bufferedChars===0&&q.session.stats().leases===0,"Fatal cleanup releases shared payload");
        return {sharedConsumers:128,chargedCopies:1,completedSignatureDrain:true,failedReturn:true,globalCapIsolation:true};
    }finally{for(const session of sessions)session.close();}
}

test("shared frame accounting and completed signature drain after disconnect",async()=>{
    assert.deepEqual(await sharedFrameContracts(api,json),{sharedConsumers:128,chargedCopies:1,completedSignatureDrain:true,failedReturn:true,globalCapIsolation:true});
});

// A Kit-shaped plan without Kit: send the subscribe message, and only then
// listen for its acknowledgement, exactly as Kit's executor orders them.
test("a Kit-shaped plan is served by one lease with held delivery, readiness and release",async()=>{
    const {createArtemisSubscriptionSession:create,createArtemisKitSubscriptionsTransport:kit,ArtemisSubscriptionGapError:Gap,ArtemisSubscriptionRpcError:Rpc}=api;
    const tick=()=>new Promise(resolve=>setTimeout(resolve,2));
    function fixture(options){
        let receiver;const requests=[];
        const session=create({send(raw){requests.push(json.fromJson(raw));},listen(r){receiver=r;return ()=>{};},close(){}},json,options);
        const raw=value=>receiver.message(json.toJson(value));
        return {session,requests,raw,ack:(i,result)=>raw({jsonrpc:"2.0",id:requests[i].id,result}),
            notify:(id,result)=>raw({jsonrpc:"2.0",method:"slotNotification",params:{subscription:id,result}}),end:()=>receiver.end()};
    }
    // Returns the channel after the acknowledgement, with nothing listening for notifications yet.
    async function plan({channel,signal}){
        const errors=[];channel.on("error",error=>errors.push(error),{signal});
        await channel.send({jsonrpc:"2.0",id:"7",method:"slotSubscribe",params:[]});
        const reply=await new Promise(resolve=>{const stop=channel.on("message",message=>{if(message.id==="7"){stop();resolve(message);}});});
        return {channel,reply,errors};
    }
    const a=fixture();
    const lease=a.session.subscribe("slotSubscribe");
    let announced=false;const readiness=lease.ready().then(()=>{announced=true;});
    await tick();assert.equal(announced,false);
    const transport=kit(a.session),abort=new AbortController();
    const pending=transport({execute:plan,signal:abort.signal});
    await tick();assert.equal(a.requests.length,1);
    a.ack(0,41n);await readiness;assert.equal(announced,true);await lease.ready();
    const {channel,reply}=await pending;
    assert.deepEqual(reply,{jsonrpc:"2.0",id:"7",result:1});
    await assert.rejects(channel.send({jsonrpc:"2.0",id:"8",method:"slotSubscribe",params:[]}),RangeError);
    // Nothing listens yet: values wait in order and the lease is not drained past one held message.
    for(let slot=1n;slot<=3n;slot++)a.notify(41n,{slot,parent:slot-1n,root:0n});
    await tick();
    const seen=[];channel.on("message",message=>seen.push(message));
    await tick();
    assert.deepEqual(seen.map(m=>[m.method,m.params.subscription,m.params.result.slot]),
        [["slotNotification",1,1n],["slotNotification",1,2n],["slotNotification",1,3n]]);
    assert.equal(seen[0].params.result,(await lease.next()).value);
    await channel.send({jsonrpc:"2.0",id:"9",method:"slotUnsubscribe",params:[1]});
    lease.close();await tick();
    assert.equal(a.requests[1].method,"slotUnsubscribe");assert.deepEqual(a.requests[1].params,[41n]);

    // Unread values stay bounded by the lease; the gap reaches a listener that registers later.
    const b=fixture({queueCapacity:2});
    const slow=kit(b.session)({execute:plan,signal:new AbortController().signal});
    await tick();b.ack(0,5n);const held=await slow;
    for(let slot=1n;slot<=6n;slot++)b.notify(5n,{slot,parent:0n,root:0n});
    await tick();
    // The value read before the overflow is delivered first, then the gap.
    const late=[],order=[];
    held.channel.on("error",error=>{late.push(error);order.push("gap");});
    held.channel.on("message",message=>order.push(message.params.result.slot));await tick();
    assert.ok(late[0] instanceof Gap&&late[0].reason==="overflow");
    assert.deepEqual(order,[1n,"gap"]);
    assert.equal(b.session.stats().leases,0);

    const c=fixture();
    const refused=kit(c.session)({execute:plan,signal:new AbortController().signal});
    await tick();c.raw({jsonrpc:"2.0",id:c.requests[0].id,error:{code:-32602,message:"Invalid params"}});
    assert.deepEqual((await refused).reply,{jsonrpc:"2.0",id:"7",error:{code:-32602,message:"Invalid params"}});
    const direct=c.session.subscribe("rootSubscribe");const failed=direct.ready();
    await tick();c.raw({jsonrpc:"2.0",id:c.requests[1].id,error:{code:-32601,message:"Method not found"}});
    await assert.rejects(failed,error=>error instanceof Rpc&&error.code===-32601);

    // Aborted before the acknowledgement: no plan-level unsubscribe exists, so the transport releases the lease.
    const d=fixture(),early=new AbortController();
    const abandoned=kit(d.session)({signal:early.signal,execute:async({channel,signal})=>{
        await channel.send({jsonrpc:"2.0",id:"1",method:"slotSubscribe",params:[]});
        await new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(signal.reason)));
    }});
    await tick();early.abort(new Error("stop"));
    await assert.rejects(abandoned,/stop/);
    assert.equal(d.session.stats().leases,0);
    d.ack(0,9n);await tick();
    assert.deepEqual(d.requests.map(r=>r.method),["slotSubscribe","slotUnsubscribe"]);

    const e=fixture();
    const live=kit(e.session)({execute:plan,signal:new AbortController().signal});
    await tick();e.ack(0,2n);const open=await live;e.end();await tick();
    assert.ok(open.errors[0] instanceof Gap&&open.errors[0].reason==="disconnected");
    assert.throws(()=>kit(null),TypeError);
    await assert.rejects(kit(e.session)({}),TypeError);
    for(const f of [a,b,c,d,e])f.session.close();
});

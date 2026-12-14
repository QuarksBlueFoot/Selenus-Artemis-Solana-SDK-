"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const api=require("./realtime-core.js");
const json=require("./rpc-json.js").artemisRpcJsonCodec;
const { withLegacyAbort } = require("./legacy-abort.cjs");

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

function poolHost() {
    let receiver;
    const sent = [];
    const counts = { closed: 0, detached: 0 };
    const host = {
        listen(listener) { receiver = listener; return () => { counts.detached++; }; },
        send(raw) { sent.push(json.fromJson(raw)); },
        close() { counts.closed++; }
    };
    function receive(message) {
        receiver.message(json.toJson({ jsonrpc: "2.0", ...message }));
    }
    return {
        host, sent, counts,
        ack(index, result) { receive({ id: sent[index].id, result }); },
        refuse(index, code = -32602) { receive({ id: sent[index].id, error: { code, message: "Request refused" } }); },
        notify(subscription, method, result) { receive({ method, params: { subscription, result } }); },
        end() { receiver.end(); }
    };
}

function pooledFixture(t, options) {
    const hosts = [];
    const pool = api.createArtemisSubscriptionPool(() => {
        const fixture = poolHost();
        hosts.push(fixture);
        return fixture.host;
    }, json, options);
    t.after(() => pool.close());
    return { pool, hosts };
}

test("pool packs unique groups and shares canonical registrations before and after connection", async t => {
    const { pool, hosts } = pooledFixture(t, { maxConnections: 2, maxGroups: 2, maxLeases: 130 });
    assert.equal(hosts.length, 0);
    assert.throws(() => pool.subscribe("blockSubscribe", ["all"]), RangeError);
    assert.throws(() => pool.subscribe("slotSubscribe", [], { signal: {} }), TypeError);
    assert.equal(hosts.length, 0);
    const config = { commitment: "confirmed", encoding: "base64" };
    const first = pool.subscribe("accountSubscribe", ["clock", config]);
    config.commitment = "finalized";
    const slots = pool.subscribe("slotSubscribe");
    const roots = pool.subscribe("rootSubscribe");
    const equivalent = () => pool.subscribe("accountSubscribe", ["clock", { encoding: "base64", commitment: "confirmed" }]);
    const consumers = [first, ...Array.from({ length: 126 }, equivalent)];
    assert.equal(pool.stats().connecting, 2);
    assert.equal(pool.stats().groups, 3);
    await Promise.resolve();
    const [a, b] = hosts;
    assert.deepEqual(a.sent.map(r => r.method), ["accountSubscribe", "slotSubscribe"]);
    assert.equal(a.sent[0].params[1].commitment, "confirmed");
    assert.deepEqual(b.sent.map(r => r.method), ["rootSubscribe"]);
    const id = 18446744073709551615n;
    a.ack(0, id);
    a.ack(1, 2n);
    b.ack(0, id);
    consumers.push(equivalent());
    await Promise.all(consumers.map(lease => lease.ready()));
    assert.equal(pool.stats().leases, 130);
    assert.equal(pool.stats().remoteSubscriptions, 3);
    const event = { context: { slot: id }, value: { lamports: id } };
    a.notify(id, "accountNotification", event);
    const values = await Promise.all(consumers.map(lease => lease.next()));
    assert.deepEqual(values[0].value, event);
    assert.ok(values.every(v => v.value === values[0].value));
    assert.ok(Object.isFrozen(values[0]));
    assert.ok(values.every(v => v === values[0]));
    assert.equal(pool.stats().bufferedChars, 0);
    assert.equal(pool.stats().notifications, 1);
    const batch = first.readMany();
    await assert.rejects(first.next(), TypeError);
    assert.throws(() => first.readMany(0), RangeError);
    for (let n = 0; n < 3; n++) a.notify(id, "accountNotification", { n: BigInt(n) });
    assert.deepEqual(await batch, [{ n: 0n }]);
    assert.deepEqual(await first.readMany(1), [{ n: 1n }]);
    assert.deepEqual((await first.next()).value, { n: 2n });
    assert.deepEqual(await consumers[1].readMany(), [{ n: 0n }, { n: 1n }, { n: 2n }]);
    assert.ok(pool.stats().bufferedChars > 0);
    const closed = first.readMany();
    for (const lease of consumers) lease.close();
    assert.deepEqual(await closed, []);
    assert.deepEqual(await first.readMany(), []);
    assert.equal(pool.stats().bufferedChars, 0);
    assert.equal(a.sent.length, 3);
    assert.deepEqual(a.sent[2].params, [id]);
    assert.throws(equivalent, /retirement/);
    a.ack(2, true);
    const replacement = equivalent();
    a.ack(3, 4n);
    await replacement.ready();
    assert.equal(hosts.length, 2);
    const dropped = slots.next();
    a.end();
    await assert.rejects(dropped, { reason: "disconnected" });
    await assert.rejects(replacement.next(), { reason: "disconnected" });
    assert.equal(pool.stats().connections, 1);
    assert.equal(b.sent.length, 1);
    b.notify(id, "rootNotification", id);
    assert.equal((await roots.next()).value, id);
    const explicit = pool.subscribe("slotSubscribe");
    b.ack(1, 9n);
    await explicit.ready();
    pool.close();
    pool.close();
    assert.deepEqual(a.counts, { closed: 1, detached: 1 });
    assert.deepEqual(b.counts, { closed: 1, detached: 1 });
    assert.deepEqual(pool.stats(), { closed: true, connections: 0, connecting: 0, groups: 0,
        remoteSubscriptions: 0, pendingRequests: 0, leases: 0, bufferedChars: 0, requestsSent: 6, notifications: 5 });
    assert.throws(() => pool.subscribe("rootSubscribe"), { reason: "closed" });
});

test("pool reserves pending ID capacity and never spills a duplicate across sockets", async t => {
    const { pool, hosts } = pooledFixture(t, { maxConnections: 2, maxSeenIds: 1, maxLeases: 2 });
    const one = pool.subscribe("slotSubscribe");
    const two = pool.subscribe("slotSubscribe");
    assert.throws(() => pool.subscribe("slotSubscribe"), /lease limit/);
    assert.equal(hosts.length, 1);
    two.close();
    const other = pool.subscribe("rootSubscribe");
    assert.throws(() => pool.subscribe("voteSubscribe"), /capacity/);
    assert.equal(hosts.length, 2);
    await Promise.resolve();
    hosts[0].ack(0, 1n);
    hosts[1].refuse(0);
    await assert.rejects(other.ready(), { code: -32602 });
    const retry = pool.subscribe("rootSubscribe");
    hosts[1].ack(1, 1n);
    await retry.ready();
    one.close();
    assert.throws(() => pool.subscribe("slotSubscribe"), /retirement/);
    hosts[0].ack(1, true);
    assert.equal(hosts[0].counts.closed, 1);
    const next = pool.subscribe("slotSubscribe");
    await Promise.resolve();
    hosts[2].ack(0, 1n);
    await next.ready();
    assert.equal(pool.stats().remoteSubscriptions, 2);
});

test("pending connections discard abandoned groups and close late results after cancellation", async t => {
    const attempts = [];
    const pool = api.createArtemisSubscriptionPool(signal => new Promise(resolve => {
        attempts.push({ signal, resolve });
    }), json, { maxConnections: 1 });
    t.after(() => pool.close());
    const controller = new AbortController();
    const gone = pool.subscribe("slotSubscribe", [], { signal: controller.signal });
    const keep = pool.subscribe("rootSubscribe");
    const pending = gone.ready();
    controller.abort(new Error("left"));
    await assert.rejects(pending, /left/);
    assert.equal(attempts[0].signal.aborted, false);
    keep.close();
    assert.equal(attempts[0].signal.aborted, true);
    assert.equal(pool.stats().connections, 0);
    const replacement = pool.subscribe("slotSubscribe");
    pool.subscribe("voteSubscribe").close();
    const late = poolHost(), current = poolHost();
    attempts[0].resolve(late.host);
    attempts[1].resolve(current.host);
    await Promise.resolve();
    assert.deepEqual(late.counts, { closed: 1, detached: 0 });
    assert.equal(late.sent.length, 0);
    assert.deepEqual(current.sent.map(r => r.method), ["slotSubscribe"]);
    current.ack(0, 0n);
    await replacement.ready();
    current.end();
    const last = pool.subscribe("rootSubscribe");
    pool.close();
    await assert.rejects(last.ready(), { reason: "closed" });
    assert.equal(attempts[2].signal.aborted, true);
    const afterClose = poolHost();
    attempts[2].resolve(afterClose.host);
    await Promise.resolve();
    assert.equal(afterClose.counts.closed, 1);
    assert.equal(afterClose.sent.length, 0);
});

test("pool releases failed and timed out dials and bounds idle hosts", async t => {
    let attempt = 0, timedOut;
    const live = poolHost();
    const pool = api.createArtemisSubscriptionPool(signal => {
        attempt++;
        if (attempt === 1) throw new Error("offline");
        if (attempt === 2) return Promise.reject(new Error("offline"));
        if (attempt === 3) {
            timedOut = signal;
            return new Promise(() => {});
        }
        return live.host;
    }, json, { maxConnections: 1, requestTimeoutMs: 15, idleTimeoutMs: 10 });
    t.after(() => pool.close());
    for (const reason of ["transport", "transport", "timeout"]) {
        const lease = pool.subscribe("slotSubscribe");
        await assert.rejects(lease.ready(), { reason });
        assert.equal(pool.stats().connections, 0);
    }
    assert.equal(timedOut.aborted, true);
    const first = pool.subscribe("slotSubscribe");
    await Promise.resolve();
    live.ack(0, 1n);
    first.close();
    live.ack(1, true);
    const next = pool.subscribe("rootSubscribe");
    live.ack(2, 2n);
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(live.counts.closed, 0);
    assert.equal(attempt, 4);
    next.close();
    live.ack(3, true);
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(live.counts.closed, 1);
    assert.equal(pool.stats().connections, 0);
    assert.equal(pool.stats().requestsSent, 4);
});

test("pool bounds completed signature queues through disconnect and releases on drain", async t => {
    const { pool, hosts } = pooledFixture(t, { maxConnections: 1, idleTimeoutMs: 0 });
    const signature = pool.subscribe("signatureSubscribe", ["sig"]);
    await Promise.resolve();
    const [a] = hosts;
    a.ack(0, 3n);
    a.notify(3n, "signatureNotification", { context: { slot: 12n }, value: { err: null } });
    a.end();
    assert.equal(pool.stats().connections, 1);
    assert.ok(pool.stats().bufferedChars > 0);
    assert.throws(() => pool.subscribe("rootSubscribe"), /capacity/);
    assert.equal((await signature.next()).value.context.slot, 12n);
    assert.equal(pool.stats().connections, 0);
    assert.equal(pool.stats().bufferedChars, 0);
    const next = pool.subscribe("rootSubscribe");
    await Promise.resolve();
    hosts[1].ack(0, 3n);
    next.close();
    assert.equal(hosts[1].counts.closed, 0);
    hosts[1].ack(1, true);
    assert.equal(hosts[1].counts.closed, 1);
    assert.equal(pool.stats().connections, 0);
});

test("WebSocket opening transfers ownership and detaches handshake listeners on every exit", async () => {
    function socket(state = 0) {
        const events = new Map();
        return {
            events, readyState: state, bufferedAmount: 0, closes: 0,
            send() {},
            close() { this.closes++; this.readyState = 3; },
            addEventListener(name, listener) { events.set(name, listener); },
            removeEventListener(name, listener) { if (events.get(name) === listener) events.delete(name); }
        };
    }
    for (const state of [0, 1]) {
        const controller = new AbortController();
        const ws = socket(state);
        const pending = api.openArtemisWebSocketHost(ws, controller.signal);
        if (state === 0) {
            ws.readyState = 1;
            ws.events.get("open")();
        }
        const host = await pending;
        controller.abort();
        assert.equal(ws.events.size, 0);
        assert.equal(ws.closes, 0);
        const session = api.createArtemisSubscriptionSession(host, json);
        assert.equal(ws.events.size, 3);
        session.close();
        assert.equal(ws.closes, 1);
        assert.equal(ws.events.size, 0);
    }
    for (const event of ["close", "error", "abort", "pre-abort"]) {
        const controller = new AbortController();
        const ws = socket();
        if (event === "pre-abort") controller.abort();
        const pending = api.openArtemisWebSocketHost(ws, controller.signal);
        if (event === "abort") controller.abort();
        if (ws.events.has(event)) ws.events.get(event)();
        await assert.rejects(pending, event.includes("abort") ? { name: "AbortError" } : { reason: "transport" });
        assert.equal(ws.events.size, 0);
        assert.equal(ws.closes, 1);
    }
    const mobile = socket(1);
    delete mobile.bufferedAmount;
    const host = api.createArtemisWebSocketHost(mobile, { maxBufferedBytes: 9 });
    host.send("ab");
    host.send("c");
    assert.throws(() => host.send("d"), RangeError);
    for (const invalid of [NaN, -1, null, "0", 0.5, 7]) {
        mobile.bufferedAmount = invalid;
        assert.throws(() => host.send("a"), RangeError);
    }
    mobile.bufferedAmount = 0;
    host.send("xy");
    delete mobile.bufferedAmount;
    assert.throws(() => host.send("xy"), RangeError);
    host.close();
    const invalid = socket(1);
    await assert.rejects(api.openArtemisWebSocketHost(invalid, new AbortController().signal, { maxBufferedBytes: 0 }), RangeError);
    assert.equal(invalid.closes, 1);
});

test("a rejected Kit executor releases its pool reservation before the socket opens", async t => {
    let opening;
    const pool = api.createArtemisSubscriptionPool(signal => {
        opening = signal;
        return new Promise(() => {});
    }, json, { maxConnections: 1, maxGroups: 1 });
    t.after(() => pool.close());
    const transport = api.createArtemisKitSubscriptionsTransport(pool);
    await assert.rejects(transport({
        signal: new AbortController().signal,
        async execute({ channel }) {
            await channel.send({ jsonrpc: "2.0", id: "one", method: "slotSubscribe", params: [] });
            throw new Error("plan failed");
        }
    }), /plan failed/);
    assert.equal(pool.stats().leases, 0);
    assert.equal(pool.stats().connections, 0);
    assert.equal(opening.aborted, true);
});

test("one heartbeat covers a quiet socket and yields to normal traffic", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const { pool, hosts } = pooledFixture(t, { heartbeatIntervalMs: 100, requestTimeoutMs: 250 });
    const slots = pool.subscribe("slotSubscribe");
    const second = pool.subscribe("slotSubscribe");
    const roots = pool.subscribe("rootSubscribe");
    await Promise.resolve();
    const [peer] = hosts;
    peer.ack(0, 1n);
    peer.ack(1, 2n);
    for (let i = 1; i <= 8; i++) {
        t.mock.timers.tick(90);
        peer.notify(2n, "rootNotification", i);
        assert.equal((await roots.next()).value, BigInt(i));
    }
    t.mock.timers.tick(99);
    assert.equal(peer.sent.length, 2);
    t.mock.timers.tick(1);
    assert.equal(peer.sent[2].method, "ping");
    t.mock.timers.tick(200);
    assert.equal(peer.sent.length, 3);
    peer.refuse(2, -32601);
    assert.equal(pool.stats().pendingRequests, 0);
    t.mock.timers.tick(100);
    assert.equal(peer.sent[3].method, "ping");
    peer.ack(3, "pong");
    assert.equal(pool.stats().notifications, 8);
    assert.equal(pool.stats().bufferedChars, 0);
    slots.close();
    second.close();
    roots.close();
    peer.ack(4, true);
    peer.ack(5, true);
    t.mock.timers.tick(1000);
    assert.equal(peer.sent.length, 6);
    pool.close();
});

test("a missed heartbeat fails one socket and keeps completed signatures readable", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const { pool, hosts } = pooledFixture(t, { maxGroups: 2, heartbeatIntervalMs: 100, requestTimeoutMs: 50 });
    const quiet = pool.subscribe("rootSubscribe");
    const completed = pool.subscribe("signatureSubscribe", ["sig"]);
    const healthy = pool.subscribe("slotSubscribe");
    await Promise.resolve();
    const [a, b] = hosts;
    a.ack(0, 1n);
    a.ack(1, 2n);
    b.ack(0, 1n);
    a.notify(2n, "signatureNotification", { context: { slot: 44n }, value: { err: null } });
    t.mock.timers.tick(90);
    b.notify(1n, "slotNotification", { slot: 45n });
    t.mock.timers.tick(10);
    assert.equal(a.sent[2].method, "ping");
    const pending = quiet.next();
    t.mock.timers.tick(50);
    await assert.rejects(pending, { reason: "timeout", message: "Subscription heartbeat timed out" });
    assert.equal(a.counts.closed, 1);
    assert.equal((await completed.next()).value.context.slot, 44n);
    assert.equal((await healthy.next()).value.slot, 45n);
    assert.equal(pool.stats().connections, 1);
    assert.equal(pool.stats().pendingRequests, 0);
    pool.close();
    t.mock.timers.tick(1000);
    assert.equal(b.sent.length, 1);
});

test("heartbeats default off and require a well-formed correlated response", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const plain = pooledFixture(t, {});
    plain.pool.subscribe("rootSubscribe");
    await Promise.resolve();
    plain.hosts[0].ack(0, 1n);
    t.mock.timers.tick(60000);
    assert.equal(plain.hosts[0].sent.length, 1);
    plain.pool.close();
    const { pool, hosts } = pooledFixture(t, { heartbeatIntervalMs: 100 });
    const lease = pool.subscribe("slotSubscribe");
    await Promise.resolve();
    hosts[0].ack(0, 1n);
    t.mock.timers.tick(100);
    hosts[0].ack(0, "pong");
    await assert.rejects(lease.next(), { reason: "protocol" });
    assert.equal(pool.stats().connections, 0);
});

const { createArtemisRpcTransport } = require("./kit-rpc-core.js");
const clockAccount = "SysvarC1ock11111111111111111111111111111111";
const flush = () => new Promise(resolve => setImmediate(resolve));

function accountResult(slot, lamports) {
    const value = lamports === null ? null : {
        lamports, executable: false, owner: "Sysvar1111111111111111111111111111111111111", data: ["AQ==", "base64"]
    };
    return { context: { slot }, value };
}

function accountFixture(t, options = {}) {
    const { pool, hosts } = pooledFixture(t, { maxConnections: 1, idleTimeoutMs: 0 });
    const reads = [];
    const transport = createArtemisRpcTransport({
        request(raw, signal) {
            const payload = json.fromJson(raw);
            return new Promise(resolve => {
                const respond = body => resolve(json.toJson({ jsonrpc: "2.0", id: payload.id, ...body }));
                reads.push({ payload, signal, respond });
            });
        }
    }, json);
    const watch = api.watchArtemisFinalizedAccount(pool, transport, clockAccount, { retryDelayMs: 1, ...options });
    t.after(() => watch.return());
    return { pool, hosts, reads, watch };
}

test("finalized account snapshots cover queued slots and replace state after a gap", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { pool, hosts, reads, watch } = accountFixture(t);
    const high = 9007199254740993n;
    const first = watch.next();
    await flush();
    const [a] = hosts;
    assert.equal(reads.length, 0);
    assert.deepEqual(a.sent[0].params, [clockAccount, { commitment: "finalized", encoding: "base64" }]);
    a.ack(0, 1n);
    await flush();
    assert.equal(reads[0].payload.method, "getAccountInfo");
    assert.deepEqual(reads[0].payload.params, [clockAccount, { commitment: "finalized", encoding: "base64", minContextSlot: 0n }]);
    a.notify(1n, "accountNotification", accountResult(high - 1n, 0n));
    a.notify(1n, "accountNotification", accountResult(high, 2n));
    a.notify(1n, "accountNotification", accountResult(high + 1n, high));
    reads[0].respond({ result: accountResult(high, 2n) });
    const initial = (await first).value;
    assert.equal(initial.kind, "snapshot");
    assert.equal(initial.value.lamports, 2n);
    assert.ok(Object.isFrozen(initial.value.data));
    const update = (await watch.next()).value;
    assert.equal(update.kind, "update");
    assert.equal(update.slot, high + 1n);
    assert.equal(update.value.lamports, high);
    a.end();
    assert.deepEqual((await watch.next()).value, { kind: "gap", reason: "disconnected", attempt: 1, slot: high + 1n });
    const recovered = watch.next();
    await flush();
    t.mock.timers.tick(1);
    await flush();
    const b = hosts[1];
    assert.equal(b.sent[0].method, "accountSubscribe");
    b.ack(0, 1n);
    await flush();
    assert.equal(reads[1].payload.params[1].minContextSlot, high + 1n);
    b.notify(1n, "accountNotification", accountResult(high + 3n, 4n));
    reads[1].respond({ result: accountResult(high + 2n, null) });
    assert.deepEqual((await recovered).value, { kind: "snapshot", slot: high + 2n, value: null });
    assert.equal((await watch.next()).value.value.lamports, 4n);
    const waiting = watch.next();
    await assert.rejects(watch.next(), /one pending/i);
    await watch.return();
    assert.equal((await waiting).done, true);
    assert.equal(b.sent[1].method, "accountUnsubscribe");
    b.ack(1, true);
    assert.equal(pool.stats().connections, 0);
});

test("a late HTTP response cannot publish across a disconnect or regress the slot", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { hosts, reads, watch } = accountFixture(t);
    const initial = watch.next();
    await flush();
    hosts[0].ack(0, 1n);
    await flush();
    reads[0].respond({ result: accountResult(42n, 100n) });
    await initial;
    hosts[0].end();
    assert.equal((await watch.next()).value.kind, "gap");
    const again = watch.next();
    await flush();
    t.mock.timers.tick(1);
    await flush();
    hosts[1].ack(0, 1n);
    await flush();
    hosts[1].end();
    reads[1].respond({ result: accountResult(55n, 20n) });
    assert.deepEqual((await again).value, { kind: "gap", reason: "disconnected", attempt: 2, slot: 42n });
    const stale = watch.next();
    await flush();
    t.mock.timers.tick(2);
    await flush();
    hosts[2].ack(0, 1n);
    await flush();
    reads[2].respond({ result: accountResult(41n, 20n) });
    await assert.rejects(stale, { reason: "protocol" });
    assert.equal(hosts[2].sent[1].method, "accountUnsubscribe");
});

test("watch cancellation and snapshot deadlines interrupt outstanding HTTP reads", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const action of ["abort", "return", "timeout"]) {
        const controller = new AbortController();
        const { hosts, reads, watch, pool } = accountFixture(t, { signal: controller.signal, snapshotTimeoutMs: 100 });
        const reading = watch.next();
        await flush();
        hosts[0].ack(0, 1n);
        await flush();
        if (action === "abort") {
            controller.abort(new Error("stopped"));
            await assert.rejects(reading, /stopped/);
        } else if (action === "return") {
            await watch.return();
            assert.equal((await reading).done, true);
        } else {
            t.mock.timers.tick(100);
            await assert.rejects(reading, /snapshot timed out/);
        }
        assert.equal(reads[0].signal.aborted, true);
        assert.equal(Object.keys(Object.getOwnPropertyDescriptors(reads[0].signal)).includes("reason"), false, "the platform's own reason is used");
        assert.equal(pool.stats().leases, 0);
        assert.equal(hosts[0].sent[1].method, "accountUnsubscribe");
        hosts[0].ack(1, true);
        reads[0].respond({ result: accountResult(9n, null) });
        assert.equal((await watch.next()).done, true);
    }
});

test("failed connects consume a bounded retry budget and cancellation stops backoff", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let attempts = 0;
    const pool = api.createArtemisSubscriptionPool(() => { attempts++; throw new Error("offline"); }, json);
    t.after(() => pool.close());
    const watch = () => api.watchArtemisFinalizedAccount(pool, assert.fail, clockAccount, { maxReconnects: 1, retryDelayMs: 50 });
    const first = watch();
    assert.equal((await first.next()).value.reason, "transport");
    const retry = first.next();
    await flush();
    t.mock.timers.tick(50);
    await assert.rejects(retry, { reason: "transport" });
    assert.equal(attempts, 2);
    const second = watch();
    await second.next();
    const waiting = second.next();
    await flush();
    await second.return();
    assert.equal((await waiting).done, true);
    t.mock.timers.tick(100);
    assert.equal(attempts, 3);
});

test("a rejected or overflowing account snapshot terminates without replay", async t => {
    for (const failure of ["overflow", "rpc", "malformed"]) {
        const { hosts, reads, watch, pool } = accountFixture(t, { queueCapacity: 1 });
        const first = watch.next();
        await flush();
        const [peer] = hosts;
        peer.ack(0, 1n);
        await flush();
        if (failure === "overflow") {
            peer.notify(1n, "accountNotification", accountResult(5n, 10n));
            peer.notify(1n, "accountNotification", accountResult(6n, 11n));
            reads[0].respond({ result: accountResult(4n, 9n) });
            await assert.rejects(first, { reason: "overflow" });
        } else if (failure === "rpc") {
            reads[0].respond({ error: { code: -32016, message: "Minimum context slot not reached" } });
            await assert.rejects(first, { code: -32016 });
        } else {
            reads[0].respond({ result: accountResult(2n, -1n) });
            await assert.rejects(first, { reason: "protocol" });
        }
        assert.equal(pool.stats().leases, 0);
        assert.equal(pool.stats().bufferedChars, 0);
        assert.equal(hosts.length, 1);
        assert.equal(peer.sent[1].method, "accountUnsubscribe");
        peer.ack(1, true);
    }
});

test("custom Kit executors can keep distinct publishers on the same wire registration", async t => {
    const { pool, hosts } = pooledFixture(t);
    const transport = api.createArtemisKitSubscriptionsTransport(pool, { sharePublisher: false });
    const controllers = [new AbortController(), new AbortController()];
    const plans = controllers.map(({ signal }, index) => transport({
        signal, request: { methodName: "slotNotifications", params: [] },
        async execute({ channel }) {
            await channel.send({ id: index, method: "slotSubscribe", params: [] });
            return new Promise(resolve => channel.on("message", reply => resolve(reply.id), { signal }));
        }
    }));
    await Promise.resolve();
    assert.equal(hosts[0].sent.length, 1);
    hosts[0].ack(0, 13);
    assert.deepEqual(await Promise.all(plans), [0, 1]);
    for (const controller of controllers) controller.abort();
    assert.equal(pool.stats().leases, 0);
});

test("an AbortController that keeps no reason, as React Native's keeps none, still says why at every cancellation", t => withLegacyAbort(async Controller => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const aborted = { name: "ArtemisSubscriptionGapError", reason: "aborted" };
    // A watch: the caller leaving, the snapshot deadline and a plain return each reach the outstanding HTTP read.
    for (const action of ["abort", "timeout", "return"]) {
        const controller = new Controller();
        const { hosts, reads, watch, pool } = accountFixture(t, { signal: controller.signal, snapshotTimeoutMs: 100 });
        const reading = watch.next();
        await flush();
        hosts[0].ack(0, 1n);
        await flush();
        if (action === "abort") {
            controller.abort(new Error("dropped by the platform"));
            await assert.rejects(reading, aborted);
            assert.equal(reads[0].signal.reason.reason, "aborted");
        } else if (action === "timeout") {
            t.mock.timers.tick(100);
            await assert.rejects(reading, /snapshot timed out/);
            assert.match(reads[0].signal.reason.message, /snapshot timed out/);
        } else {
            await watch.return();
            assert.equal((await reading).done, true);
        }
        assert.equal(reads[0].signal.aborted, true);
        assert.equal(pool.stats().leases, 0);
        hosts[0].ack(1, true);
        assert.equal((await watch.next()).done, true);
    }
    // A watch whose caller had already left reads nothing.
    const left = new Controller();
    left.abort();
    const never = accountFixture(t, { signal: left.signal });
    await assert.rejects(never.watch.next(), aborted);
    assert.equal(never.reads.length, 0);
    // A watch waiting to reconnect is interrupted with a reason too.
    const waiting = new Controller();
    const retry = accountFixture(t, { signal: waiting.signal, retryDelayMs: 50 });
    const first = retry.watch.next();
    await flush();
    retry.hosts[0].ack(0, 1n);
    await flush();
    retry.reads[0].respond({ result: accountResult(42n, 100n) });
    await first;
    retry.hosts[0].end();
    assert.equal((await retry.watch.next()).value.kind, "gap");
    const again = retry.watch.next();
    await flush();
    waiting.abort();
    await assert.rejects(again, aborted);

    // A pool lease, before and after its signal is aborted.
    const attempts = [];
    const pool = api.createArtemisSubscriptionPool(signal => new Promise(resolve => { attempts.push({ signal, resolve }); }), json, { maxConnections: 1 });
    t.after(() => pool.close());
    const controller = new Controller();
    const gone = pool.subscribe("slotSubscribe", [], { signal: controller.signal });
    const keep = pool.subscribe("rootSubscribe");
    const pending = gone.ready();
    controller.abort();
    await assert.rejects(pending, aborted);
    assert.throws(() => pool.subscribe("slotSubscribe", [], { signal: controller.signal }), aborted);
    // The connection being dialled is told why it is no longer wanted, although its controller kept nothing.
    assert.equal(attempts[0].signal.aborted, false);
    keep.close();
    assert.equal(attempts[0].signal.aborted, true);
    assert.ok(attempts[0].signal.reason instanceof api.ArtemisSubscriptionGapError);

    // Opening a socket, cancelled before and during.
    for (const early of [true, false]) {
        const events = new Map();
        const socket = { readyState: 0, bufferedAmount: 0, closes: 0, send() {}, close() { this.closes++; this.readyState = 3; },
            addEventListener(name, listener) { events.set(name, listener); },
            removeEventListener(name, listener) { if (events.get(name) === listener) events.delete(name); } };
        const opening = new Controller();
        if (early) opening.abort();
        const host = api.openArtemisWebSocketHost(socket, opening.signal);
        if (!early) opening.abort();
        await assert.rejects(host, aborted);
        assert.deepEqual([events.size, socket.closes], [0, 1]);
    }

    // A Kit plan: an aborted caller is refused, and a failed shared plan tells its own signal the failure.
    const shared = pooledFixture(t);
    const transport = api.createArtemisKitSubscriptionsTransport(shared.pool);
    const request = { methodName: "slotNotifications", params: [] };
    await assert.rejects(transport({ signal: left.signal, request, execute: async () => assert.fail("An aborted caller's plan ran") }), aborted);
    const failure = new Error("plan failed");
    let given;
    await assert.rejects(transport({ signal: new Controller().signal, request, execute: async ({ signal }) => { given = signal; throw failure; } }), failure);
    assert.equal(given.aborted, true);
    assert.equal(given.reason, failure);
    // A plan that is running when its connection ends is told that, and a second ending does not replace the first.
    let running;
    const live = pooledFixture(t), liveTransport = api.createArtemisKitSubscriptionsTransport(live.pool);
    const errors = [];
    const started = liveTransport({ signal: new Controller().signal, request, execute: async ({ channel, signal }) => {
        running = signal;
        channel.on("error", error => errors.push(error), { signal });
        channel.on("message", () => {}, { signal });
        await channel.send({ jsonrpc: "2.0", id: "1", method: "slotSubscribe", params: [] });
        return channel;
    } });
    await flush();
    live.hosts[0].ack(0, 7n);
    await started;
    assert.equal(running.aborted, false);
    live.hosts[0].end();
    await flush();
    await flush();
    assert.equal(running.aborted, true);
    assert.equal(running.reason, errors[0]);
    assert.equal(running.reason.reason, "disconnected");
    // A plan that fails because its connection ended keeps the connection's reason, not its own later one.
    const late = pooledFixture(t);
    let stopping;
    const failing = api.createArtemisKitSubscriptionsTransport(late.pool)({ signal: new Controller().signal, request, execute: async ({ channel, signal }) => {
        stopping = signal;
        channel.on("message", () => {}, { signal });
        await channel.send({ jsonrpc: "2.0", id: "1", method: "slotSubscribe", params: [] });
        return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("the plan noticed"))));
    } });
    await flush();
    late.hosts[0].ack(0, 7n);
    await flush();
    late.hosts[0].end();
    await assert.rejects(failing, /the plan noticed/);
    await flush();
    assert.equal(stopping.reason.reason, "disconnected");
    // A caller that leaves while the shared plan is still starting gets the abort, not the plan's result.
    const leaving = new Controller();
    const slow = transport({ signal: leaving.signal, request, execute: () => new Promise(() => {}) });
    await Promise.resolve();
    leaving.abort();
    await assert.rejects(slow, aborted);
}));

test("independent cursors can join, drain and overflow at different frames", async () => {
    let sink, request;
    const session = api.createArtemisSubscriptionSession({
        send(raw) { request = json.fromJson(raw); },
        listen(listener) { sink = listener; return () => {}; },
        close() {}
    }, json, { queueCapacity: 256 });
    const join = queueCapacity => session.subscribe("rootSubscribe", [], { queueCapacity });
    const emit = n => {
        const text = json.toJson({ jsonrpc: "2.0", method: "rootNotification",
            params: { subscription: 1n, result: BigInt(n) } });
        sink.message(text);
        return text.length;
    };
    try {
        const anchor = join(256);
        sink.message(json.toJson({ jsonrpc: "2.0", id: request.id, result: 1n }));
        const readers = [];
        for (let n = 1; n <= 150; n++) {
            const reader = join(256);
            const small = join(1);
            readers.push({ reader, small, n });
            emit(n);
            if (n % 3 === 0) assert.equal((await reader.next()).value, BigInt(n));
            if (n % 7 === 0) reader.close();
        }
        anchor.close();
        for (const { reader, small, n } of readers.reverse()) {
            if (n === 150) assert.equal((await small.next()).value, 150n);
            else await assert.rejects(small.next(), e => e.reason === "overflow");
            small.close();
            const expected = [];
            if (n % 7) for (let i = n + Number(n % 3 === 0); i <= 150; i++) expected.push(BigInt(i));
            if (expected.length) assert.deepEqual(await reader.readMany(), expected);
            reader.close();
        }
        assert.equal(session.stats().bufferedChars, 0);
        assert.equal(session.stats().leases, 0);
    } finally { session.close(); }
});

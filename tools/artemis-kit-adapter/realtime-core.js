"use strict";

const methods=Object.freeze({
    accountSubscribe:["accountNotification","accountUnsubscribe"],
    programSubscribe:["programNotification","programUnsubscribe"],
    logsSubscribe:["logsNotification","logsUnsubscribe"],
    signatureSubscribe:["signatureNotification","signatureUnsubscribe"],
    blockSubscribe:["blockNotification","blockUnsubscribe"],
    slotSubscribe:["slotNotification","slotUnsubscribe"],
    slotsUpdatesSubscribe:["slotsUpdatesNotification","slotsUpdatesUnsubscribe"],
    rootSubscribe:["rootNotification","rootUnsubscribe"],
    voteSubscribe:["voteNotification","voteUnsubscribe"]
});
const own=(v,k)=>Object.prototype.hasOwnProperty.call(v,k);
const object=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const bounded=(v,min,max,name)=>{
    if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError("Invalid "+name);
    return v;
};
function remoteId(v){
    if(typeof v==="number"&&Number.isSafeInteger(v))v=BigInt(v);
    if(typeof v!=="bigint"||v<0n||v>0xffffffffffffffffn)throw new RangeError("Invalid subscription identifier");
    return v;
}
function canonical(v,depth=0){
    if(depth>128)throw new RangeError("Subscription parameter depth");
    if(Array.isArray(v))return v.map(x=>canonical(x,depth+1));
    if(!object(v))return v;
    const out=Object.create(null);
    for(const k of Object.keys(v).sort())out[k]=canonical(v[k],depth+1);
    return out;
}
function freezeJson(v,depth=0){
    if(v!==null&&typeof v==="object"){
        if(depth>128)throw new RangeError("Notification depth");
        for(const k of Object.keys(v))freezeJson(v[k],depth+1);
        Object.freeze(v);
    }
    return v;
}

class ArtemisSubscriptionGapError extends Error {
    constructor(reason,message){
        super(message);
        this.name="ArtemisSubscriptionGapError";
        this.reason=reason;
    }
}
class ArtemisSubscriptionRpcError extends Error {
    constructor(code,message){
        super(message);
        this.name="ArtemisSubscriptionRpcError";
        this.code=code;
    }
}

/**
 * One exclusively owned, already connected text transport. Coalesce requests
 * by canonical JSON; decode each notification once and share immutable values.
 * A detected gap is terminal for the affected lease, never a silent replay.
 */
function createArtemisSubscriptionSession(host,codec,options={}){
    if(!host||typeof host.send!=="function"||typeof host.listen!=="function"||typeof host.close!=="function"||
       !codec||typeof codec.toJson!=="function"||typeof codec.fromJson!=="function")
        throw new TypeError("A connected text host and explicit lossless JSON codec are required");
    const maxGroups=bounded(options.maxGroups??64,1,1024,"subscription group limit");
    const maxLeases=bounded(options.maxLeases??256,1,4096,"subscription lease limit");
    const defaultQueue=bounded(options.queueCapacity??32,1,256,"queue capacity");
    const maxFrameChars=bounded(options.maxFrameChars??4_194_304,1,16_777_216,"frame character limit");
    const maxRequestChars=bounded(options.maxRequestChars??65_536,128,1_048_576,"request character limit");
    const maxBufferedChars=bounded(options.maxBufferedChars??8_388_608,1,67_108_864,"buffered character limit");
    const maxSeenIds=bounded(options.maxSeenIds??4096,1,65536,"remote identifier limit");
    const requestTimeoutMs=bounded(options.requestTimeoutMs??15000,1,120000,"request timeout");
    const groups=new Map(),byId=new Map(),pending=new Map(),seen=new Set(),leases=new Set();
    let sequence=0,queuedChars=0,requestsSent=0,notifications=0,terminal=null,detach=()=>{};
    const done=Object.freeze({done:true,value:undefined});
    function gap(reason,message){return new ArtemisSubscriptionGapError(reason,message);}
    // The payload is retained once regardless of the number of queued
    // consumer references. Queue counts still bound reference storage.
    function retain(entry){if(entry.refs++===0)queuedChars+=entry.chars;}
    function release(entry){if(--entry.refs===0)queuedChars-=entry.chars;}
    function clearQueue(lease){
        if(lease.queue){
            while(lease.size){
                const entry=lease.queue[lease.head];
                release(entry);
                lease.queue[lease.head]=undefined;
                lease.head=(lease.head+1)%lease.capacity;lease.size--;
            }
            lease.queue=null;lease.head=0;
        }
    }
    function forgetGroup(group){
        group.phase="dead";
        if(groups.get(group.key)===group)groups.delete(group.key);
        if(group.id!==undefined&&byId.get(group.id)===group)byId.delete(group.id);
    }
    function settle(lease,state,error){
        if(lease.state==="closed")return;
        if(lease.state==="failed"){
            if(state==="closed"){lease.state="closed";lease.error=undefined;}
            return;
        }
        lease.state=state;lease.error=error;
        clearQueue(lease);
        leases.delete(lease);
        if(lease.signal)lease.signal.removeEventListener("abort",lease.abort);
        lease.signal=undefined;lease.abort=undefined;
        const group=lease.group;lease.group=null;
        if(group)group.members.delete(lease);
        announce(lease);
        if(lease.waiter){
            const waiter=lease.waiter;lease.waiter=null;
            if(state==="failed")waiter.reject(error);else waiter.resolve(done);
        }
        if(!terminal&&group&&group.members.size===0&&group.phase==="live")retire(group);
    }
    // Resolve readiness once the node acknowledges the registration, or
    // settle it with the lease. Promises exist only for callers that ask.
    function announce(lease){
        const waiters=lease.ready;
        if(!waiters)return;
        lease.ready=null;
        for(const waiter of waiters){
            if(lease.state==="failed")waiter.reject(lease.error);else waiter.resolve();
        }
    }
    function ready(lease){
        if(lease.state==="failed")return Promise.reject(lease.error);
        if(lease.state!=="active"||lease.group.phase==="live")return Promise.resolve();
        return new Promise((resolve,reject)=>{(lease.ready??=[]).push({resolve,reject});});
    }
    function terminate(reason,message){
        if(terminal)return;
        terminal=gap(reason,message);
        for(const request of pending.values())clearTimeout(request.timer);
        pending.clear();
        for(const group of groups.values())group.phase="dead";
        groups.clear();byId.clear();seen.clear();
        // A signature lease that has already received its terminal event
        // needs no further network data. Preserve its bounded queued result.
        for(const lease of leases){
            if(lease.state==="draining"&&reason!=="closed")continue;
            settle(lease,"failed",terminal);
        }
        try{detach();}catch{}
        try{host.close();}catch{}
    }
    function send(group,kind,method,params){
        if(terminal)return;
        try{
            if(sequence===Number.MAX_SAFE_INTEGER)throw new RangeError("Request sequence exhausted");
            const id="artemis-sub-"+(++sequence);
            const raw=codec.toJson({jsonrpc:"2.0",id,method,params});
            if(typeof raw!=="string"||raw.length>maxRequestChars)throw new RangeError("Subscription request exceeds bound");
            const request={group,kind,timer:null};
            pending.set(id,request);
            request.timer=setTimeout(()=>{
                if(pending.get(id)===request)terminate("timeout","Subscription acknowledgement timed out");
            },requestTimeoutMs);
            requestsSent++;
            host.send(raw);
        }catch{
            terminate("transport","Subscription request could not be sent");
        }
    }
    function retire(group){
        if(group.phase!=="live")return;
        group.phase="retiring";
        // Keep the key reserved until acknowledgement; a new subscription
        // must not race the old unsubscribe on a coalescing RPC server.
        send(group,"unsubscribe",group.unsubscribe,[group.id]);
    }
    function failGroup(group,error){
        for(const lease of group.members)settle(lease,"failed",error);
    }
    function drain(lease){
        if(lease.state!=="active")return;
        lease.state="draining";
        lease.group.members.delete(lease);lease.group=null;
        if(!lease.size)settle(lease,"closed");
    }
    function deliver(lease,entry){
        if(lease.state!=="active")return;
        if(lease.waiter){
            const waiter=lease.waiter;lease.waiter=null;
            waiter.resolve({done:false,value:entry.value});return;
        }
        if(lease.size>=lease.capacity||(entry.refs===0&&entry.chars>maxBufferedChars-queuedChars)){
            settle(lease,"failed",gap("overflow","Subscription consumer exceeded its notification budget"));
            return;
        }
        if(!lease.queue)lease.queue=new Array(lease.capacity);
        lease.queue[(lease.head+lease.size)%lease.capacity]=entry;
        lease.size++;retain(entry);
    }
    function next(lease){
        if(lease.state==="failed")return Promise.reject(lease.error);
        if(lease.size){
            const entry=lease.queue[lease.head];
            lease.queue[lease.head]=undefined;lease.head=(lease.head+1)%lease.capacity;lease.size--;
            release(entry);
            if(!lease.size&&lease.state==="draining")settle(lease,"closed");
            return Promise.resolve({done:false,value:entry.value});
        }
        if(lease.state!=="active")return Promise.resolve(done);
        if(lease.waiter)return Promise.reject(new TypeError("Only one pending read per subscription lease"));
        return new Promise((resolve,reject)=>{lease.waiter={resolve,reject};});
    }
    function reply(envelope){
        if(typeof envelope.id!=="string"||own(envelope,"method")||
            own(envelope,"result")===own(envelope,"error"))throw new RangeError("Invalid subscription response");
        const request=pending.get(envelope.id);
        if(!request)throw new RangeError("Unmatched subscription response");
        pending.delete(envelope.id);clearTimeout(request.timer);
        const {group,kind}=request;
        if(own(envelope,"error")){
            const e=envelope.error;
            if(!object(e)||typeof e.message!=="string")throw new RangeError("Invalid RPC error");
            let code=e.code;
            if(typeof code==="number"&&Number.isSafeInteger(code))code=BigInt(code);
            if(typeof code!=="bigint"||code< -2147483648n||code>2147483647n)throw new RangeError("Invalid RPC error code");
            if(kind==="unsubscribe"){
                terminate("protocol","Unsubscription was not acknowledged");return;
            }
            forgetGroup(group);
            failGroup(group,new ArtemisSubscriptionRpcError(Number(code),e.message));return;
        }
        if(kind==="unsubscribe"){
            if(envelope.result!==true&&!(group.terminalSeen&&envelope.result===false))
                throw new RangeError("Unsubscription was not acknowledged");
            forgetGroup(group);return;
        }
        const id=remoteId(envelope.result);
        if(seen.has(id))throw new RangeError("Remote subscription identifier reused");
        if(seen.size>=maxSeenIds){terminate("session-limit","Rotate subscription session before reusing identifiers");return;}
        seen.add(id);group.id=id;group.phase="live";byId.set(id,group);
        for(const lease of group.members)announce(lease);
        if(!group.members.size)retire(group);
    }
    function notification(envelope,chars){
        if(typeof envelope.method!=="string"||!object(envelope.params)||
           !own(envelope.params,"subscription")||!own(envelope.params,"result")||
           own(envelope,"result")||own(envelope,"error"))throw new RangeError("Invalid subscription notification");
        const id=remoteId(envelope.params.subscription);
        const group=byId.get(id);
        if(!group){
            // Late notifications for previously retired IDs are harmless.
            // A never-seen ID could be a notification before acknowledgement:
            // fail rather than silently discard a potentially missing event.
            if(seen.has(id))return;
            throw new RangeError("Unrecognized subscription identifier");
        }
        if(envelope.method!==group.notification)throw new RangeError("Subscription notification method mismatch");
        const result=envelope.params.result;
        let final=false;
        if(group.method==="signatureSubscribe"){
            if(!object(result)||!own(result,"value"))throw new RangeError("Invalid signature notification");
            if(result.value!=="receivedSignature"){
                if(!object(result.value)||!own(result.value,"err"))throw new RangeError("Invalid terminal signature notification");
                final=true;
            }
        }
        if(group.phase==="retiring"){
            if(final)group.terminalSeen=true;
            return;
        }
        if(group.method==="blockSubscribe"){
            if(!object(result)||!object(result.value)||result.value.err!==null||!object(result.value.block)){
                failGroup(group,gap("block-gap","Block subscription reported missing or erroneous block data"));
                return;
            }
        }
        if(final)forgetGroup(group);
        const entry={value:freezeJson(result),chars,refs:0};
        notifications++;
        for(const lease of group.members)deliver(lease,entry);
        if(final)for(const lease of group.members)drain(lease);
    }
    function receive(raw){
        if(terminal)return;
        try{
            if(typeof raw!=="string"||raw.length>maxFrameChars)throw new RangeError("Invalid notification frame size");
            const envelope=codec.fromJson(raw,undefined);
            if(!object(envelope)||envelope.jsonrpc!=="2.0")throw new RangeError("Invalid JSON-RPC notification envelope");
            if(own(envelope,"id"))reply(envelope);else notification(envelope,raw.length);
        }catch{
            terminate("protocol","Subscription framing, correlation or decoding failed");
        }
    }
    function subscribe(method,params=[],settings={}){
        if(terminal)throw terminal;
        if(!own(methods,method)||!Array.isArray(params))throw new RangeError("Unsupported subscription method or parameters");
        const capacity=bounded(settings.queueCapacity??defaultQueue,1,256,"lease queue capacity");
        const signal=settings.signal;
        if(signal?.aborted)throw signal.reason??gap("aborted","Subscription lease aborted");
        if(leases.size>=maxLeases)throw new RangeError("Subscription lease limit exceeded");
        // Validate and snapshot through the existing lossless codec. Canonical
        // object order is independent of the caller's insertion order.
        const raw=codec.toJson(params);
        if(typeof raw!=="string"||raw.length>maxRequestChars)throw new RangeError("Subscription parameters exceed bound");
        const captured=canonical(codec.fromJson(raw,undefined));
        if(!Array.isArray(captured))throw new RangeError("Expected subscription parameter array");
        if(method==="blockSubscribe"){
            const version=captured[1]?.maxSupportedTransactionVersion;
            if(version!==1n&&version!==1)throw new RangeError("Block subscriptions require explicit maxSupportedTransactionVersion: 1");
        }
        const key=method+"\0"+codec.toJson(captured);
        let group=groups.get(key),fresh=false;
        if(group?.phase==="retiring")throw new RangeError("Subscription retirement is awaiting acknowledgement");
        if(!group){
            if(groups.size>=maxGroups)throw new RangeError("Subscription group limit exceeded");
            if(seen.size>=maxSeenIds)throw gap("session-limit","Rotate subscription session before allocating another identifier");
            group={key,method,notification:methods[method][0],unsubscribe:methods[method][1],phase:"pending",members:new Set()};
            groups.set(key,group);fresh=true;
        }
        const lease={group,capacity,signal,state:"active",queue:null,head:0,size:0,waiter:null,ready:null};
        lease.abort=()=>settle(lease,"failed",signal.reason??gap("aborted","Subscription lease aborted"));
        leases.add(lease);group.members.add(lease);
        if(signal)signal.addEventListener("abort",lease.abort,{once:true});
        if(signal?.aborted)lease.abort();
        const handle=Object.freeze({
            next:()=>next(lease),
            ready:()=>ready(lease),
            return(){settle(lease,"closed");return Promise.resolve(done);},
            close(){settle(lease,"closed");},
            [Symbol.asyncIterator](){return this;}
        });
        if(fresh){
            if(group.members.size)send(group,"subscribe",method,captured);
            else forgetGroup(group);
        }
        return handle;
    }
    const session=Object.freeze({
        subscribe,
        close(){
            if(!terminal)terminate("closed","Subscription session closed");
            else for(const lease of leases)settle(lease,"closed");
        },
        stats(){return Object.freeze({closed:terminal!==null,groups:groups.size,remoteSubscriptions:byId.size,
            pendingRequests:pending.size,leases:leases.size,bufferedChars:queuedChars,requestsSent,notifications});}
    });
    try{
        const stop=host.listen({message:receive,end:()=>terminate("disconnected","Subscription connection ended; resynchronize before reconnecting")});
        if(typeof stop!=="function")throw new TypeError("Subscription host must return a detach function");
        if(terminal)stop();else detach=stop;
    }catch{
        terminate("transport","Subscription transport listener could not be installed");
    }
    return session;
}

/** Own an already-open standard WebSocket without adding a transport package. */
function createArtemisWebSocketHost(socket,options={}){
    if(!socket||socket.readyState!==1||typeof socket.send!=="function"||
        typeof socket.addEventListener!=="function"||typeof socket.removeEventListener!=="function"||
        typeof socket.close!=="function")throw new TypeError("Expected an open WebSocket");
    const maxBufferedBytes=bounded(options.maxBufferedBytes??1_048_576,1,67_108_864,"socket write budget");
    let attached=false,closed=false;
    return Object.freeze({
        send(text){
            // Three bytes per UTF-16 code unit is a conservative UTF-8 bound.
            if(closed||socket.readyState!==1||typeof text!=="string"||
                !Number.isSafeInteger(socket.bufferedAmount)||socket.bufferedAmount<0||
                socket.bufferedAmount+3*text.length>maxBufferedBytes)
                throw new RangeError("WebSocket write budget or state exceeded");
            socket.send(text);
        },
        listen(receiver){
            if(attached||closed||socket.readyState!==1)throw new TypeError("WebSocket host is single-use");
            attached=true;
            const message=event=>receiver.message(event.data);
            const end=()=>receiver.end();
            socket.addEventListener("message",message);
            socket.addEventListener("close",end);
            socket.addEventListener("error",end);
            let detached=false;
            return ()=>{
                if(detached)return;detached=true;
                socket.removeEventListener("message",message);
                socket.removeEventListener("close",end);
                socket.removeEventListener("error",end);
            };
        },
        close(){if(closed)return;closed=true;if(socket.readyState===0||socket.readyState===1)socket.close();}
    });
}

const suffix=(method,ending)=>typeof method==="string"&&method.endsWith(ending)&&method.length>ending.length;

/**
 * Serve Kit's subscription plans from one Artemis session. Kit keeps its
 * own request and notification transformers, so values have Kit's types;
 * the socket, lossless JSON, coalescing and retirement are the session's.
 * Each plan sees a private channel that speaks Kit's JSON-RPC exchange and
 * maps it onto one lease. Nothing here imports Kit.
 */
function createArtemisKitSubscriptionsTransport(session,options={}){
    if(!session||typeof session.subscribe!=="function")throw new TypeError("An Artemis subscription session is required");
    const queueCapacity=options.queueCapacity===undefined?undefined:bounded(options.queueCapacity,1,256,"queue capacity");
    return async function artemisKitSubscriptionsTransport(config){
        if(!config||typeof config.execute!=="function"||!config.signal||typeof config.signal.addEventListener!=="function")
            throw new TypeError("Expected a Kit subscription plan and abort signal");
        const signal=config.signal;
        const listeners={message:new Set(),error:new Set()};
        // Kit installs its listeners after the send it awaits, and its
        // notification listener only once a consumer iterates. Messages wait
        // here until then; while they wait the bounded lease is not read.
        const held=[];
        let lease=null,failure=null,ended=false,flushing=false,resume=null;
        function flush(){
            flushing=false;
            while(held.length&&listeners.message.size){
                const message=held.shift();
                for(const subscriber of [...listeners.message])subscriber(message);
            }
            if(!held.length&&resume){const wake=resume;resume=null;wake();}
        }
        function schedule(){
            if(!flushing&&held.length&&listeners.message.size){flushing=true;queueMicrotask(flush);}
        }
        function publish(message){held.push(message);schedule();}
        function fail(error){
            if(failure||ended)return;
            failure={error};
            if(lease)lease.close();
            for(const subscriber of [...listeners.error])subscriber(error);
        }
        function end(){
            ended=true;
            if(lease)lease.close();
            if(resume){const wake=resume;resume=null;wake();}
        }
        async function pump(method,id){
            try{
                while(!ended&&!failure){
                    if(held.length){await new Promise(resolve=>{resume=resolve;});continue;}
                    const step=await lease.next();
                    if(step.done)return;
                    publish({jsonrpc:"2.0",method,params:{subscription:id,result:step.value}});
                }
            }catch(error){fail(error);}
        }
        const channel=Object.freeze({
            on(type,subscriber,settings){
                const set=listeners[type];
                if(!set||typeof subscriber!=="function"||settings?.signal?.aborted)return ()=>{};
                // Kit may register one function more than once; each
                // registration is delivered and removed on its own.
                const entry=value=>subscriber(value);
                set.add(entry);
                const remove=()=>{set.delete(entry);};
                settings?.signal?.addEventListener("abort",remove,{once:true});
                if(type==="message")schedule();
                // A failure that happened before this listener existed is
                // still delivered, so a consumer never waits on a dead lease.
                else if(failure)queueMicrotask(()=>{if(set.has(entry))entry(failure.error);});
                return remove;
            },
            async send(message){
                if(!message||typeof message!=="object")throw new TypeError("Expected a JSON-RPC subscription message");
                const {id,method,params}=message;
                if(suffix(method,"Unsubscribe")){end();return;}
                if(!suffix(method,"Subscribe")||lease||ended||failure)throw new RangeError("One subscription per Kit plan");
                lease=session.subscribe(method,params,queueCapacity===undefined?{}:{queueCapacity});
                lease.ready().then(()=>{
                    if(ended||failure)return;
                    // The identifier is private to this channel; the node's
                    // own identifier never leaves the session.
                    publish({jsonrpc:"2.0",id,result:1});
                    pump(method.slice(0,-"Subscribe".length)+"Notification",1);
                },error=>{
                    if(ended||failure)return;
                    if(error instanceof ArtemisSubscriptionRpcError){
                        failure={error};
                        publish({jsonrpc:"2.0",id,error:{code:error.code,message:error.message}});
                    }else fail(error);
                });
            }
        });
        // Kit sends no unsubscribe when a plan is aborted before its
        // acknowledgement, so the lease is also released here.
        if(signal.aborted)end();else signal.addEventListener("abort",end,{once:true});
        return await config.execute({channel,signal});
    };
}

module.exports = { createArtemisSubscriptionSession, createArtemisWebSocketHost, createArtemisKitSubscriptionsTransport, ArtemisSubscriptionGapError, ArtemisSubscriptionRpcError };

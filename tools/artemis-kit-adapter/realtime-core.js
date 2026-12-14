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
// React Native's AbortController keeps no reason. A controller made here gives
// its signal one before the listeners run, and a signal that still has none
// was aborted without saying why.
function abortWith(controller, reason) {
    const signal = controller.signal;
    if (!("reason" in signal)) {
        try { Object.defineProperty(signal, "reason", { value: reason, configurable: true }); } catch {}
    }
    controller.abort(reason);
}
const abortReason = (signal, message) => signal.reason ?? new ArtemisSubscriptionGapError("aborted", message);
class ArtemisSubscriptionRpcError extends Error {
    constructor(code,message){
        super(message);
        this.name="ArtemisSubscriptionRpcError";
        this.code=code;
    }
}

function validateHost(host) {
    if (!host || typeof host.send !== "function" || typeof host.listen !== "function" || typeof host.close !== "function") {
        throw new TypeError("A connected text host is required");
    }
}

function subscriptionLimits(codec, options) {
    if (!codec || typeof codec.toJson !== "function" || typeof codec.fromJson !== "function") {
        throw new TypeError("An explicit lossless JSON codec is required");
    }
    const maxGroups=bounded(options.maxGroups??64,1,1024,"subscription group limit");
    const maxLeases=bounded(options.maxLeases??256,1,4096,"subscription lease limit");
    const defaultQueue=bounded(options.queueCapacity??32,1,256,"queue capacity");
    const maxFrameChars=bounded(options.maxFrameChars??4_194_304,1,16_777_216,"frame character limit");
    const maxRequestChars=bounded(options.maxRequestChars??65_536,128,1_048_576,"request character limit");
    const maxBufferedChars=bounded(options.maxBufferedChars??8_388_608,1,67_108_864,"buffered character limit");
    const maxSeenIds=bounded(options.maxSeenIds??4096,1,65536,"remote identifier limit");
    const requestTimeoutMs=bounded(options.requestTimeoutMs??15000,1,120000,"request timeout");
    const heartbeatIntervalMs = bounded(options.heartbeatIntervalMs ?? 0, 0, 3_600_000, "heartbeat interval");
    return { maxGroups, maxLeases, defaultQueue, maxFrameChars, maxRequestChars, maxBufferedChars,
        maxSeenIds, requestTimeoutMs, heartbeatIntervalMs };
}

function prepareSubscription(codec, limits, method, params = [], settings = {}) {
    if (typeof method !== "string" || !own(methods, method) || !Array.isArray(params)) {
        throw new RangeError("Unsupported subscription method or parameters");
    }
    const capacity = bounded(settings.queueCapacity ?? limits.defaultQueue, 1, 256, "lease queue capacity");
    const signal = settings.signal;
    if (signal && (typeof signal.addEventListener !== "function" || typeof signal.removeEventListener !== "function")) {
        throw new TypeError("Expected a subscription abort signal");
    }
    if (signal?.aborted) throw abortReason(signal, "Subscription lease aborted");
    const { maxRequestChars } = limits;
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
    return { method, captured, key, capacity, signal };
}

const sharedSubscriptions = new WeakMap();

function createArtemisSubscriptionSession(host, codec, options = {}) {
    validateHost(host);
    return openSession(host, codec, subscriptionLimits(codec, options)).session;
}

function createArtemisSubscriptionPool(connect, codec, options = {}) {
    if (typeof connect !== "function") throw new TypeError("A subscription host factory is required");
    if (typeof AbortController !== "function") throw new TypeError("Subscription pools require AbortController");
    const limits = subscriptionLimits(codec, options);
    const maxConnections = bounded(options.maxConnections ?? 4, 1, 32, "connection limit");
    const idleTimeoutMs = bounded(options.idleTimeoutMs ?? 30000, 0, 3600000, "idle timeout");
    const sessions = new Set();
    const routes = new Map();
    let closed = false;
    let requestsSent = 0;
    let notifications = 0;

    function release(owner) {
        if (!sessions.delete(owner)) return;
        const stats = owner.session.stats();
        requestsSent += stats.requestsSent;
        notifications += stats.notifications;
    }
    const pool = { connect, idleTimeoutMs, routes, release };

    function subscribe(method, params, settings, publishers) {
        if (closed) throw new ArtemisSubscriptionGapError("closed", "Subscription pool closed");
        const request = prepareSubscription(codec, limits, method, params, settings);
        let owner = routes.get(request.key);
        if (!owner) {
            for (const candidate of sessions) {
                if (candidate.available()) {
                    owner = candidate;
                    break;
                }
            }
        }
        if (!owner) {
            if (sessions.size >= maxConnections) throw new RangeError("Subscription pool capacity exceeded");
            owner = openSession(null, codec, limits, pool);
            sessions.add(owner);
        }
        return owner.admit(request, publishers);
    }
    function stats() {
        const total = { closed, connections: sessions.size, connecting: 0, groups: 0, remoteSubscriptions: 0,
            pendingRequests: 0, leases: 0, bufferedChars: 0, requestsSent, notifications };
        for (const owner of sessions) {
            const current = owner.session.stats();
            if (owner.connecting()) total.connecting++;
            for (const key of Object.keys(current)) {
                if (key !== "closed") total[key] += current[key];
            }
        }
        return Object.freeze(total);
    }
    function close() {
        closed = true;
        for (const owner of sessions) owner.session.close();
    }
    const session = Object.freeze({ subscribe: (method, params, settings) => subscribe(method, params, settings), stats, close });
    sharedSubscriptions.set(session, subscribe);
    return session;
}

function openSession(host, codec, limits, pool) {
    const { maxGroups, maxLeases, maxFrameChars, maxRequestChars, maxBufferedChars,
        maxSeenIds, requestTimeoutMs, heartbeatIntervalMs } = limits;
    let heartbeatTimer = null;
    let lastReceived = 0;
    let dial = null;
    let idleTimer = null;
    const groups=new Map(),byId=new Map(),pending=new Map(),seen=new Set(),leases=new Set();
    let leaseCount = 0;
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
    function checkHeartbeat() {
        heartbeatTimer = null;
        if (terminal || !byId.size || pending.size) return;
        const elapsed = Math.max(0, Date.now() - lastReceived);
        if (elapsed < heartbeatIntervalMs) {
            heartbeatTimer = setTimeout(checkHeartbeat, heartbeatIntervalMs - elapsed);
            return;
        }
        send(null, "heartbeat", "ping", []);
    }
    function recordActivity() {
        if (terminal || !byId.size) {
            clearTimeout(heartbeatTimer);
            heartbeatTimer = null;
            return;
        }
        lastReceived = Date.now();
        if (heartbeatTimer === null && !pending.size) {
            heartbeatTimer = setTimeout(checkHeartbeat, heartbeatIntervalMs);
        }
    }
    function checkIdle() {
        if (!pool || groups.size || leaseCount) return;
        if (terminal) {
            pool.release(owner);
        } else if (!host || seen.size >= maxSeenIds || pool.idleTimeoutMs === 0) {
            terminate("closed", "Subscription session retired");
        } else if (idleTimer === null) {
            idleTimer = setTimeout(() => terminate("closed", "Idle subscription session retired"), pool.idleTimeoutMs);
        }
    }
    function forgetGroup(group){
        group.phase="dead";
        if (groups.get(group.key) === group) {
            groups.delete(group.key);
            pool?.routes.delete(group.key);
        }
        if(group.id!==undefined&&byId.get(group.id)===group)byId.delete(group.id);
        checkIdle();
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
        leaseCount -= lease.readers;
        lease.readers = 0;
        if (lease.publishers) lease.publishers.delete(lease.group);
        if(lease.signal)lease.signal.removeEventListener("abort",lease.abort);
        lease.signal=undefined;lease.abort=undefined;
        const group=lease.group;lease.group=null;
        if(group)group.members.delete(lease);
        announce(lease);
        if(lease.waiter){
            const waiter=lease.waiter;lease.waiter=null;
            if(state==="failed")waiter.reject(error);else waiter.resolve(done);
        }
        if (!terminal && group && !group.members.size) {
            if (group.phase === "live") retire(group);
            else if (group.phase === "connecting") forgetGroup(group);
        }
        checkIdle();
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
        clearTimeout(idleTimer);
        clearTimeout(heartbeatTimer);
        for (const group of groups.values()) {
            group.phase = "dead";
            pool?.routes.delete(group.key);
        }
        groups.clear();byId.clear();seen.clear();
        // A signature lease that has already received its terminal event
        // needs no further network data. Preserve its bounded queued result.
        for(const lease of leases){
            if(lease.state==="draining"&&reason!=="closed")continue;
            settle(lease,"failed",terminal);
        }
        try{detach();}catch{}
        if (dial) {
            clearTimeout(dial.timer);
            abortWith(dial.controller, terminal);
            dial = null;
        }
        try { host?.close(); } catch {}
        checkIdle();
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
                if (pending.get(id) === request) {
                    terminate("timeout", kind === "heartbeat" ? "Subscription heartbeat timed out" : "Subscription acknowledgement timed out");
                }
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
            waiter.resolve(entry.step);return;
        }
        if(lease.size>=lease.capacity||(entry.refs===0&&entry.chars>maxBufferedChars-queuedChars)){
            settle(lease,"failed",gap("overflow","Subscription consumer exceeded its notification budget"));
            return;
        }
        if(!lease.queue)lease.queue=new Array(lease.capacity);
        lease.queue[(lease.head+lease.size)%lease.capacity]=entry;
        lease.size++;retain(entry);
    }
    function readMany(lease, limit) {
        bounded(limit, 1, lease.capacity, "read limit");
        if (lease.state === "failed") return Promise.reject(lease.error);
        if (lease.waiter) return Promise.reject(new TypeError("Only one pending read per subscription lease"));
        if (!lease.size) {
            if (lease.state !== "active") return Promise.resolve([]);
            return new Promise((resolve, reject) => {
                lease.waiter = { reject, resolve: step => resolve(step.done ? [] : [step.value]) };
            });
        }
        const count = Math.min(lease.size, limit);
        const values = new Array(count);
        for (let i = 0; i < count; i++) {
            const entry = lease.queue[lease.head];
            values[i] = entry.step.value;
            lease.queue[lease.head] = undefined;
            lease.head = (lease.head + 1) % lease.capacity;
            release(entry);
        }
        lease.size -= count;
        if (!lease.size && lease.state === "draining") settle(lease, "closed");
        return Promise.resolve(values);
    }
    function next(lease){
        if(lease.state==="failed")return Promise.reject(lease.error);
        if(lease.size){
            const entry=lease.queue[lease.head];
            lease.queue[lease.head]=undefined;lease.head=(lease.head+1)%lease.capacity;lease.size--;
            release(entry);
            if(!lease.size&&lease.state==="draining")settle(lease,"closed");
            return entry.ready ??= Promise.resolve(entry.step);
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
            if (kind === "heartbeat") return;
            if(kind==="unsubscribe"){
                terminate("protocol","Unsubscription was not acknowledged");return;
            }
            forgetGroup(group);
            failGroup(group,new ArtemisSubscriptionRpcError(Number(code),e.message));return;
        }
        if (kind === "heartbeat") return;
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
        // Every reader observes the same immutable step. Queued readers can
        // await a single settled promise while their queue positions stay independent.
        const step = Object.freeze({ done: false, value: freezeJson(result) });
        const entry = { step, ready: null, chars, refs: 0 };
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
            if (heartbeatIntervalMs) recordActivity();
        }catch{
            terminate("protocol","Subscription framing, correlation or decoding failed");
        }
    }
    function subscribe(method, params, settings) {
        if (terminal) throw terminal;
        if (leaseCount >= maxLeases) throw new RangeError("Subscription lease limit exceeded");
        return admit(prepareSubscription(codec, limits, method, params, settings));
    }
    function available() {
        const reservedIds = seen.size + groups.size - byId.size;
        return !terminal && leaseCount < maxLeases && groups.size < maxGroups && reservedIds < maxSeenIds;
    }
    function admit({ method, captured, key, capacity, signal }, publishers) {
        if (terminal) throw terminal;
        if (leaseCount >= maxLeases) throw new RangeError("Subscription lease limit exceeded");
        let group=groups.get(key),fresh=false;
        if(group?.phase==="retiring")throw new RangeError("Subscription retirement is awaiting acknowledgement");
        if(!group){
            if(groups.size>=maxGroups)throw new RangeError("Subscription group limit exceeded");
            if(seen.size>=maxSeenIds)throw gap("session-limit","Rotate subscription session before allocating another identifier");
            group={key,method,notification:methods[method][0],unsubscribe:methods[method][1],phase:"pending",members:new Set()};
            groups.set(key,group);fresh=true;
            pool?.routes.set(key, owner);
            if (!host) {
                group.phase = "connecting";
                group.params = captured;
            }
        }
        if (idleTimer !== null) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
        leaseCount++;
        const shared = publishers?.get(group);
        if (shared) {
            shared.retain();
            return shared;
        }
        const lease={group,capacity,signal,state:"active",queue:null,head:0,size:0,waiter:null,ready:null,readers:1,publishers};
        lease.abort=()=>settle(lease,"failed",signal.reason??gap("aborted","Subscription lease aborted"));
        leases.add(lease);group.members.add(lease);
        if(signal)signal.addEventListener("abort",lease.abort,{once:true});
        if(signal?.aborted)lease.abort();
        const handle=Object.freeze({
            next:()=>next(lease),
            readMany:(limit = capacity)=>readMany(lease, limit),
            ready:()=>ready(lease),
            return(){settle(lease,"closed");return Promise.resolve(done);},
            close(){settle(lease,"closed");},
            [Symbol.asyncIterator](){return this;}
        });
        // Count every reader against admission, but queue each frame only once per publisher.
        let publisher;
        if (publishers) {
            publisher = {
                handle,
                controller: new AbortController(),
                retain() { lease.readers++; },
                release() {
                    if (lease.readers > 1) {
                        lease.readers--;
                        leaseCount--;
                    } else {
                        handle.close();
                        this.controller.abort();
                    }
                }
            };
            publishers.set(group, publisher);
        }
        if (fresh && group.phase !== "dead") {
            if (!group.members.size) forgetGroup(group);
            else if (host) send(group, "subscribe", method, captured);
            else if (!dial) startDial();
        }
        return publisher ?? handle;
    }
    const session=Object.freeze({
        subscribe,
        close(){
            if(!terminal)terminate("closed","Subscription session closed");
            else for(const lease of leases)settle(lease,"closed");
        },
        stats(){return Object.freeze({closed:terminal!==null,groups:groups.size,remoteSubscriptions:byId.size,
            pendingRequests:pending.size,leases:leaseCount,bufferedChars:queuedChars,requestsSent,notifications});}
    });
    function attach() {
        try {
            const stop = host.listen({
                message: receive,
                end: () => terminate("disconnected", "Subscription connection ended; resynchronize before reconnecting")
            });
            if (typeof stop !== "function") throw new TypeError("Subscription host must return a detach function");
            if (terminal) stop();
            else detach = stop;
        } catch {
            terminate("transport", "Subscription transport listener could not be installed");
        }
    }
    async function startDial() {
        const controller = new AbortController();
        const timer = setTimeout(() => terminate("timeout", "Subscription connection timed out"), requestTimeoutMs);
        dial = { controller, timer };
        try {
            const { connect } = pool;
            const connected = await connect(controller.signal);
            if (terminal) {
                connected?.close();
                return;
            }
            clearTimeout(timer);
            dial = null;
            host = connected;
            validateHost(host);
            attach();
            for (const group of groups.values()) {
                if (group.phase !== "connecting") continue;
                group.phase = "pending";
                const params = group.params;
                group.params = undefined;
                send(group, "subscribe", group.method, params);
            }
        } catch {
            terminate("transport", "Subscription connection failed");
        }
    }
    const owner = { session, admit, available, connecting: () => dial !== null };
    sharedSubscriptions.set(session, (method, params, settings, publishers) =>
        admit(prepareSubscription(codec, limits, method, params, settings), publishers));
    if (host) attach();
    return owner;
}

let accountRequestId = 0n;

function accountState(result) {
    const slot = result?.context?.slot;
    const value = result?.value;
    if (typeof slot !== "bigint" || slot < 0n || slot > 0xffffffffffffffffn ||
        (value !== null && (!object(value) || typeof value.owner !== "string" ||
            typeof value.executable !== "boolean" || typeof value.lamports !== "bigint" ||
            value.lamports < 0n || value.lamports > 0xffffffffffffffffn ||
            !Array.isArray(value.data) || value.data.length !== 2 ||
            typeof value.data[0] !== "string" || value.data[1] !== "base64"))) {
        throw new ArtemisSubscriptionGapError("protocol", "Invalid finalized account state");
    }
    return { slot, value };
}

function waitForReconnect(delay, signal) {
    return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", abort);
            resolve();
        }, delay);
        function abort() {
            clearTimeout(timer);
            reject(signal.reason);
        }
        signal.addEventListener("abort", abort, { once: true });
    });
}

function watchArtemisFinalizedAccount(pool, transport, address, options = {}) {
    if (typeof pool?.subscribe !== "function" || typeof transport !== "function" ||
        typeof address !== "string" || !address.length) {
        throw new TypeError("Expected a subscription pool, RPC transport and account address");
    }
    const maxReconnects = bounded(options.maxReconnects ?? 3, 0, 20, "reconnect limit");
    const retryDelayMs = bounded(options.retryDelayMs ?? 250, 1, 30000, "retry delay");
    const snapshotTimeoutMs = bounded(options.snapshotTimeoutMs ?? 15000, 1, 120000, "snapshot timeout");
    const controller = new AbortController();
    const { signal } = controller;
    const caller = options.signal;
    const settings = { signal, queueCapacity: options.queueCapacity };
    const config = { commitment: "finalized", encoding: "base64" };
    // This signal is aborted with a reason, or by `return`, after which nothing it rejects is seen.
    const cancel = () => abortWith(controller, abortReason(caller, "Account watch aborted"));
    let reading = false;
    let closed = false;

    async function snapshot(minContextSlot) {
        const id = "artemis-account-" + (++accountRequestId);
        const payload = { jsonrpc: "2.0", id, method: "getAccountInfo", params: [address, { ...config, minContextSlot }] };
        if (signal.aborted) throw signal.reason;
        const timer = setTimeout(() => abortWith(controller, new Error("Account snapshot timed out")), snapshotTimeoutMs);
        let abort;
        const cancelled = new Promise((_, reject) => {
            abort = () => reject(signal.reason);
            signal.addEventListener("abort", abort, { once: true });
        });
        try {
            const response = await Promise.race([transport({ payload, signal }), cancelled]);
            if (signal.aborted) throw signal.reason;
            if (response?.jsonrpc !== "2.0" || response.id !== id || own(response, "error") === own(response, "result")) {
                throw new ArtemisSubscriptionGapError("protocol", "Invalid account snapshot response");
            }
            if (own(response, "error")) {
                throw new ArtemisSubscriptionRpcError(Number(response.error.code), response.error.message);
            }
            const state = accountState(response.result);
            if (state.slot < minContextSlot) {
                throw new ArtemisSubscriptionGapError("protocol", "Account snapshot predates the last observed slot");
            }
            freezeJson(state.value);
            return state;
        } finally {
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
        }
    }

    async function* events() {
        if (caller?.aborted) cancel();
        else caller?.addEventListener("abort", cancel, { once: true });
        let slot = 0n;
        let reconnects = 0;
        try {
            for (;;) {
                if (signal.aborted) throw signal.reason;
                const lease = pool.subscribe("accountSubscribe", [address, config], settings);
                try {
                    await lease.ready();
                    const state = await snapshot(slot);
                    await lease.ready();
                    slot = state.slot;
                    yield { kind: "snapshot", ...state };
                    for await (const result of lease) {
                        const update = accountState(result);
                        if (update.slot <= slot) continue;
                        slot = update.slot;
                        yield { kind: "update", ...update };
                    }
                    return;
                } catch (error) {
                    if (signal.aborted) throw signal.reason;
                    if (!(error instanceof ArtemisSubscriptionGapError) ||
                        !["disconnected", "transport", "timeout"].includes(error.reason) ||
                        reconnects >= maxReconnects) throw error;
                    reconnects++;
                    yield { kind: "gap", reason: error.reason, attempt: reconnects, slot };
                } finally {
                    lease.close();
                }
                await waitForReconnect(Math.min(30000, retryDelayMs * 2 ** (reconnects - 1)), signal);
            }
        } finally {
            caller?.removeEventListener("abort", cancel);
        }
    }
    const stream = events();
    const done = Object.freeze({ done: true, value: undefined });
    return Object.freeze({
        async next() {
            if (closed) return done;
            if (reading) throw new TypeError("Only one pending account read");
            reading = true;
            try {
                const step = await stream.next();
                return closed ? done : step;
            } catch (error) {
                if (closed) return done;
                throw error;
            } finally {
                reading = false;
            }
        },
        async return() {
            closed = true;
            controller.abort();
            await stream.return();
            return done;
        },
        [Symbol.asyncIterator]() { return this; }
    });
}

function openArtemisWebSocketHost(socket, signal, options) {
    return new Promise((resolve, reject) => {
        function detach() {
            socket.removeEventListener("open", opened);
            socket.removeEventListener("error", failed);
            socket.removeEventListener("close", failed);
            signal.removeEventListener("abort", aborted);
        }
        function refuse(error) {
            detach();
            try {
                if (socket.readyState === 0 || socket.readyState === 1) socket.close();
            } catch {}
            reject(error);
        }
        function failed() {
            refuse(new ArtemisSubscriptionGapError("transport", "WebSocket connection failed"));
        }
        function aborted() {
            refuse(abortReason(signal, "WebSocket connection cancelled"));
        }
        function opened() {
            detach();
            try {
                resolve(createArtemisWebSocketHost(socket, options));
            } catch (error) {
                refuse(error);
            }
        }
        if (signal.aborted) return aborted();
        if (socket.readyState === 1) return opened();
        if (socket.readyState !== 0) return failed();
        socket.addEventListener("open", opened);
        socket.addEventListener("error", failed);
        socket.addEventListener("close", failed);
        signal.addEventListener("abort", aborted, { once: true });
    });
}

/** Own an already-open standard WebSocket without adding a transport package. */
function createArtemisWebSocketHost(socket,options={}){
    if(!socket||socket.readyState!==1||typeof socket.send!=="function"||
        typeof socket.addEventListener!=="function"||typeof socket.removeEventListener!=="function"||
        typeof socket.close!=="function")throw new TypeError("Expected an open WebSocket");
    const maxBufferedBytes=bounded(options.maxBufferedBytes??1_048_576,1,67_108_864,"socket write budget");
    let attached=false,closed=false;
    let reserved = 0;
    return Object.freeze({
        send(text){
            // React Native may omit bufferedAmount. Keep every unobserved
            // write charged until the socket reports its backlog or closes.
            const observed = socket.bufferedAmount;
            const pending = observed === undefined ? reserved : observed;
            if(closed||socket.readyState!==1||typeof text!=="string"||
                !Number.isSafeInteger(pending)||pending<0||
                pending+3*text.length>maxBufferedBytes)
                throw new RangeError("WebSocket write budget or state exceeded");
            reserved = pending + 3 * text.length;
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
 * Serve Kit's subscription plans from an Artemis session or pool. Kit keeps its
 * own request and notification transformers, so values have Kit's types;
 * the socket, lossless JSON, coalescing and retirement are the session's.
 * Equivalent Kit requests can share a publisher within one transport.
 * Custom executors can opt out to keep a private channel per plan.
 */
function createArtemisKitSubscriptionsTransport(session,options={}){
    if(!session||typeof session.subscribe!=="function")throw new TypeError("An Artemis subscription session is required");
    const queueCapacity=options.queueCapacity===undefined?undefined:bounded(options.queueCapacity,1,256,"queue capacity");
    const share = options.sharePublisher === false ? undefined : sharedSubscriptions.get(session);
    const publishers = new WeakMap();
    return async function artemisKitSubscriptionsTransport(config){
        if(!config||typeof config.execute!=="function"||!config.signal||typeof config.signal.addEventListener!=="function")
            throw new TypeError("Expected a Kit subscription plan and abort signal");
        const { signal, request } = config;
        if (signal.aborted) throw abortReason(signal, "Subscription aborted");
        if (!share || !suffix(request?.methodName, "Notifications") || !Array.isArray(request.params)) {
            return execute(config.execute, signal);
        }
        const method = request.methodName.slice(0, -"Notifications".length) + "Subscribe";
        // A signature's final notification belongs only to readers already waiting for it.
        if (!own(methods, method) || method === "signatureSubscribe") return execute(config.execute, signal);
        const shared = share(method, request.params, { queueCapacity }, publishers);
        return new Promise((resolve, reject) => {
            function release() {
                signal.removeEventListener("abort", abort);
                shared.controller.signal.removeEventListener("abort", release);
                shared.release();
            }
            function abort() {
                release();
                reject(abortReason(signal, "Subscription aborted"));
            }
            signal.addEventListener("abort", abort, { once: true });
            shared.controller.signal.addEventListener("abort", release, { once: true });
            if (signal.aborted) return abort();
            shared.result ??= execute(config.execute, shared.controller.signal, shared).catch(error => {
                abortWith(shared.controller, error);
                throw error;
            });
            shared.result.then(resolve, reject);
        });
    };

    async function execute(run, signal, shared) {
        const listeners={message:new Set(),error:new Set()};
        // Kit installs its listeners after the send it awaits, and its
        // notification listener only once a consumer iterates. Messages wait
        // here until then; while they wait the bounded lease is not read.
        const held=[];
        let lease=null,failure=null,ended=false,flushing=false,resume=null;
        function dispatch(message) {
            for (const subscriber of [...listeners.message]) subscriber(message);
        }
        function flush(){
            flushing=false;
            while (held.length && listeners.message.size && !ended) dispatch(held.shift());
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
            if (shared) abortWith(shared.controller, error);
        }
        function end(){
            if (ended) return;
            ended = true;
            held.length = 0;
            signal.removeEventListener?.("abort", end);
            if(lease)lease.close();
            if(resume){const wake=resume;resume=null;wake();}
        }
        async function pump(method,id){
            try{
                while(!ended&&!failure){
                    if(held.length){await new Promise(resolve=>{resume=resolve;});continue;}
                    const step=await lease.next();
                    if (step.done || ended || failure) return;
                    const message = { jsonrpc: "2.0", method, params: { subscription: id, result: step.value } };
                    if (listeners.message.size) dispatch(message);
                    else publish(message);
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
                else if(failure&&!failure.reply)queueMicrotask(()=>{if(set.has(entry))entry(failure.error);});
                return remove;
            },
            async send(message){
                if(!message||typeof message!=="object")throw new TypeError("Expected a JSON-RPC subscription message");
                const {id,method,params}=message;
                if(suffix(method,"Unsubscribe")){end();return;}
                if(!suffix(method,"Subscribe")||lease||ended||failure)throw new RangeError("One subscription per Kit plan");
                try {
                    lease = shared?.handle ?? session.subscribe(method, params, { queueCapacity });
                } catch (error) {
                    fail(error);
                    return;
                }
                lease.ready().then(()=>{
                    if(ended||failure)return;
                    // The identifier is private to this channel; the node's
                    // own identifier never leaves the session.
                    publish({jsonrpc:"2.0",id,result:1});
                    pump(method.slice(0,-"Subscribe".length)+"Notification",1);
                },error=>{
                    if(ended||failure)return;
                    if(error instanceof ArtemisSubscriptionRpcError){
                        // Only the JSON-RPC reply should reach Kit, even if the host replied inside send().
                        failure={error, reply:true};
                        publish({jsonrpc:"2.0",id,error:{code:error.code,message:error.message}});
                    }else fail(error);
                });
            }
        });
        // Kit sends no unsubscribe when a plan is aborted before its
        // acknowledgement, so the lease is also released here.
        signal.addEventListener("abort", end, { once: true });
        try {
            return await run({ channel, signal });
        } catch (error) {
            end();
            throw error;
        }
    }
}

module.exports = { createArtemisSubscriptionSession, createArtemisSubscriptionPool, watchArtemisFinalizedAccount, createArtemisWebSocketHost, openArtemisWebSocketHost, createArtemisKitSubscriptionsTransport, ArtemisSubscriptionGapError, ArtemisSubscriptionRpcError };

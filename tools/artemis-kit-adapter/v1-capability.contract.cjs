"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const api=require("./v1-core.js");
const textCodec=require("./text-core.js").createArtemisTextCodec("base64",{maxBytes:9});
const rpc=require("./kit-rpc-core.js");
const json=require("./rpc-json.js").artemisRpcJsonCodec;

async function capabilityContracts(api,textCodec,rpc,json){
    const {createArtemisV1CapabilityReader:create,ARTEMIS_V1_FEATURES:features,compileArtemisV1:compile,inspectArtemisV1Transaction:inspect}=api;
    const check=(ok,m)=>{if(!ok)throw Error(m)};
    const same=(a,b,m)=>check(a===b,m);
    const rejects=async(fn,m)=>{let e;try{await fn()}catch(x){e=x}check(e instanceof RangeError,m)};
    check(features.accounts96==="28mfE1G1NQXsPZCEFSUe2YdX35v3ZVSKvqZBKQfq7HFp","Final Agave gate, not RC");
    check(features.accounts128==="u1288hz6VPRfZtyvENv3Y6vt9pZFVViPMkoouSB5Hkm","128-account gate identity");
    const owner="Feature111111111111111111111111111111111111";
    const genesis="test-genesis",sourceId="fixture-route";
    const scope={genesisHash:genesis,sourceId,maxSlotAge:5n};
    const target=slot=>({genesisHash:genesis,sourceId,slot});
    const feature=(activation)=>{const bytes=new Uint8Array(9);if(activation!==null){bytes[0]=1;new DataView(bytes.buffer).setBigUint64(1,activation,true);}return {owner,executable:false,data:[textCodec.decode(bytes),"base64"]}};
    let bank=100n,accounts=[feature(10n),null,null],hash=genesis,requests=[],badEnvelope=false;
    const host={async request(body){const request=json.fromJson(body);requests.push(request);let result;
        if(request.method==="getGenesisHash")result=hash;
        else if(request.method==="getMultipleAccounts"){
            const [addresses,options]=request.params;
            check(addresses.join(",")===Object.values(features).join(","),"Exact recognized gate IDs");
            check(options.commitment==="finalized"&&options.encoding==="base64"&&options.dataSlice.offset===0n&&options.dataSlice.length===9n,"One finalized sliced batch");
            result={context:{slot:bank},value:accounts};
        }else throw Error("Unexpected RPC method");
        return json.toJson({jsonrpc:"2.0",id:badEnvelope?"wrong":request.id,result});
    }};
    const transport=rpc.createArtemisRpcTransport(host,json);
    const reader=create(transport,textCodec.encode,scope);
    const first=await reader.refresh({minContextSlot:99n});
    same(requests.length,2,"Two RPC calls");same(requests[1].params[1].minContextSlot,99n,"Exact context floor");
    same(first.policyAt(target(105n)).limits.maxAccounts,64,"Baseline policy");
    same(first.policyAt(target(105n)).limits.maxTransactionSize,4096,"Baseline byte policy");
    await rejects(()=>first.policyAt(target(106n)),"Stale snapshot");
    await rejects(()=>first.policyAt(target(99n)),"Earlier bank");
    await rejects(()=>first.policyAt({...target(100n),sourceId:"other"}),"Cross-route snapshot");
    await rejects(()=>first.policyAt({...target(100n),genesisHash:"other"}),"Cross-cluster snapshot");
    bank=101n;accounts=[feature(10n),feature(101n),null];
    const second=await reader.refresh();
    same(second.policyAt(target(101n)).limits.maxAccounts,96,"Activated final release gate");
    await rejects(()=>first.policyAt(target(101n)),"Superseded snapshot");
    same(second.activatedAt.accounts96,101n,"Activation slot");
    const key=n=>new Uint8Array(32).fill(n);
    const input={feePayer:key(1),recentBlockhash:key(7),config:{computeUnitLimit:400,loadedAccountsDataSizeLimit:4096},
        instructions:[{programId:key(250),accounts:Array.from({length:94},(_,i)=>({publicKey:key(i+2),isSigner:false,isWritable:false})),data:new Uint8Array()}]};
    await rejects(()=>compile(input),"Active compiler default unchanged");
    const selected=second.policyAt(target(101n)).limits,compiled=compile({...input,limits:selected});
    same(inspect(compiled.transactionBytes,selected).footprint.accounts,96,"Use resolved limits in compiler/inspector");
    bank=102n;accounts=[feature(10n),feature(101n),feature(103n)];
    same((await reader.refresh()).policyAt(target(102n)).limits.maxAccounts,96,"Future activation does not authorize");
    // No inference from future target slots; wait for a fresh finalized bank.
    same((await reader.refresh()).policyAt(target(105n)).limits.maxAccounts,96,"Future target does not expand evidence");
    bank=103n;const expanded=await reader.refresh();
    same(expanded.policyAt(target(103n)).limits.maxAccounts,128,"Second gate active");
    same(expanded.policyAt(target(103n)).limits.maxTransactionSize,4096,"Packet limit independent");
    const replacement=await reader.refresh();
    await rejects(()=>expanded.policyAt(target(103n)),"Same-slot refresh revokes previous snapshot");
    same(replacement.policyAt(target(103n)).limits.maxAccounts,128,"Replacement at same slot");
    bank=104n;accounts=[feature(10n),null,feature(103n)];
    await rejects(()=>reader.refresh(),"128 without 96");
    await rejects(()=>replacement.policyAt(target(104n)),"Failed refresh revokes previous evidence");
    accounts=[feature(10n),feature(104n),feature(103n)];await rejects(()=>reader.refresh(),"Wrong activation order");
    accounts=[null,null,null];const inactive=await reader.refresh();same(inactive.policyAt(target(104n)).supported,false,"Missing base gate");same(inactive.policyAt(target(104n)).limits,null,"No limits on unsupported network");
    accounts=[feature(null),null,null];same((await reader.refresh()).policyAt(target(104n)).supported,false,"Pending gate");
    accounts=[feature(105n),null,null];same((await reader.refresh()).policyAt(target(104n)).supported,false,"Future base activation");
    // Observed on devnet, testnet and mainnet: the 96-account gate address is funded but still an empty System account.
    const funded={owner:"11111111111111111111111111111111",executable:false,lamports:352775n,space:0n,data:["","base64"]};
    accounts=[feature(10n),funded,null];same((await reader.refresh()).policyAt(target(104n)).limits.maxAccounts,64,"Funded unassigned gate is inactive");
    accounts=[{...feature(10n),owner:"11111111111111111111111111111111"},null,null];same((await reader.refresh()).policyAt(target(104n)).supported,false,"Only the Feature program's account is a gate");
    accounts=[{...feature(10n),owner:7},null,null];await rejects(()=>reader.refresh(),"Malformed owner");
    accounts=["feature",null,null];await rejects(()=>reader.refresh(),"Malformed account");
    accounts=[{...feature(10n),executable:true},null,null];await rejects(()=>reader.refresh(),"Executable account");
    accounts=[{...feature(10n),data:["AgAAAAAAAAAA","base64"]},null,null];await rejects(()=>reader.refresh(),"Malformed tag");
    accounts=[{...feature(10n),data:["AA==","base64"]},null,null];await rejects(()=>reader.refresh(),"Short feature data");
    accounts=[feature(10n),null];await rejects(()=>reader.refresh(),"Truncated batch");
    accounts=[feature(10n),null,null];hash="wrong-genesis";await rejects(()=>reader.refresh(),"Wrong genesis");hash=genesis;
    bank=103n;await rejects(()=>reader.refresh(),"Regressing context");
    bank=104n;await rejects(()=>reader.refresh({minContextSlot:105n}),"Below explicit floor");
    await rejects(()=>reader.refresh({minContextSlot:9007199254740992n}),"Unsafe request integer");
    bank=9007199254740993n;accounts=[feature(10n),feature(bank),null];
    const large=await reader.refresh();same(large.observedSlot,bank,"Exact u64 context");same(large.policyAt(target(bank)).limits.maxAccounts,96,"Exact high activation slot");
    check(Object.isFrozen(large)&&Object.isFrozen(large.activatedAt)&&Object.isFrozen(large.policyAt(target(bank)).limits),"Immutable evidence");
    // Independent oracle covers all combinations of missing, pending, future,
    // and active gates and exact slot-age boundaries.
    let state=0x76b8dce1;const next=n=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return (state>>>8)%n;};
    const simple=create(transport,textCodec.encode,scope);
    let checked=0,rejected=0;
    for(let i=0;i<2000;i++){
        bank=1000n+BigInt(i);
        const slots=Array.from({length:3},(_,j)=>{const n=next(4);return n===0?null:n===1?bank+1n:bank-BigInt(1+j+next(8));});
        accounts=slots.map(x=>x===null?(next(2)?null:feature(null)):feature(x));
        const active=slots.map(x=>x!==null&&x<=bank);
        const invalid=(active[1]&&!active[0])||(active[2]&&(!active[1]||slots[2]<=slots[1]));
        if(invalid){await rejects(()=>simple.refresh(),"Random inconsistent gates");rejected++;}
        else{
            const s=await simple.refresh(),decision=s.policyAt(target(bank));
            same(decision.supported,active[0],"Random support");
            same(decision.limits?.maxAccounts,active[0]?(active[2]?128:active[1]?96:64):undefined,"Random account policy");
            if(active[0])same(decision.limits.maxTransactionSize,4096,"Random byte cap");
            checked++;
        }
    }
    // Force an older getMultipleAccounts result to arrive after a new one.
    // The old observation must not publish a snapshot even at the same slot.
    let unblock,enter;
    const blocked=new Promise(resolve=>{unblock=resolve;});
    const entered=new Promise(resolve=>{enter=resolve;});
    let hold=true;
    const race=create(async config=>{
        const response=await transport(config);
        if(config.payload.method==="getMultipleAccounts"&&hold){
            hold=false;enter();await blocked;
        }
        return response;
    },textCodec.encode,scope);
    bank=5000n;accounts=[feature(10n),feature(100n),null];
    const late=race.refresh();
    const lateResult=late.then(()=>null,e=>e);
    await entered;
    accounts=[feature(10n),null,null];
    const current=await race.refresh();
    unblock();
    check((await lateResult) instanceof RangeError,"Superseded response cannot publish");
    same(current.policyAt(target(bank)).limits.maxAccounts,64,"Current observation retained");
    badEnvelope=true;let failure;try{await simple.refresh()}catch(e){failure=e}check(!!failure,"Response correlation");
    return {randomized:checked+rejected,accepted:checked,rejected,exactSlot:true,compilerIntegration:true,refreshRace:true};
}

test("finalized feature evidence, route binding, exact slots and policy negotiation",async()=>{
    const result=await capabilityContracts(api,textCodec,rpc,json);
    assert.equal(result.randomized,2000);assert.equal(result.exactSlot,true);assert.equal(result.compilerIntegration,true);
});

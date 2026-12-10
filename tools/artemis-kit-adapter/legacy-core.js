"use strict";

const LEGACY_WIRE_LIMITS = Object.freeze({maxTransactionSize:1232,maxAccounts:64,maxSignatures:12,maxInstructions:64});
const hex = Array.from({length:256},(_,i)=>i.toString(16).padStart(2,"0"));
function fail(message){throw new RangeError(message);}
function raw(value,length,name){
    if(!(value instanceof Uint8Array)||value.length!==length)fail("Invalid "+name);
    return value;
}
function identity(key){
    raw(key,32,"account key");
    let id="";
    for(let i=0;i<32;i++)id+=hex[key[i]];
    return id;
}
function bounded(value,min,max,name){
    if(!Number.isSafeInteger(value)||value<min||value>max)fail("Invalid "+name);
    return value;
}
function compactSize(n){
    bounded(n,0,65535,"compact-u16");
    return n<128?1:n<16384?2:3;
}
function writeCompact(out,at,n){
    while(n>=128){out[at++]=(n&127)|128;n>>>=7;}
    out[at++]=n;return at;
}
function compareBytes(a,b){
    for(let i=0;i<32;i++){if(a[i]!==b[i])return a[i]-b[i];}
    return 0;
}
function popcount(n){
    n=n-((n>>>1)&0x55555555);
    n=(n&0x33333333)+((n>>>2)&0x33333333);
    return Math.imul((n+(n>>>4))&0x0f0f0f0f,0x01010101)>>>24;
}
function count(lo,hi){return popcount(lo)+popcount(hi);}
function saving(n,tables){return 31*n-34*tables;}

// At most 64 accounts and candidate tables: every static and lookup
// vector count is one byte. A selected table costs 34 + n bytes and
// replaces 32*n static bytes. Optimize the actual signed wire length.
function selectTables(candidates,strategy){
    const relevant=candidates.filter(t=>count(t.lo,t.hi)>=2);
    if(strategy==="none"||!relevant.length)return {tables:[],mode:"none",saved:0};
    if(strategy==="auto"&&relevant.length<=12){
        let bestMask=0,bestSaving=0,bestCount=0;
        function visit(i,lo,hi,mask,used){
            if(i===relevant.length){
                const score=saving(count(lo,hi),used);
                if(score>bestSaving||(score===bestSaving&&used<bestCount)){
                    bestSaving=score;bestMask=mask;bestCount=used;
                }
                return;
            }
            visit(i+1,lo,hi,mask,used);
            const t=relevant[i];
            visit(i+1,lo|t.lo,hi|t.hi,mask|(1<<i),used+1);
        }
        visit(0,0,0,0,0);
        return {tables:relevant.filter((_,i)=>bestMask&(1<<i)),mode:"exact",saved:bestSaving};
    }
    let lo=0,hi=0;
    const tables=[],used=new Set();
    while(true){
        let best=null,bestCount=1;
        for(const t of relevant){
            if(used.has(t))continue;
            const n=count(t.lo&~lo,t.hi&~hi);
            if(n>bestCount){best=t;bestCount=n;}
        }
        if(!best)break;
        used.add(best);tables.push(best);lo|=best.lo;hi|=best.hi;
    }
    return {tables,mode:"greedy",saved:saving(count(lo,hi),tables.length)};
}

/**
 * Prepare the complete legacy or V0 message except its lifetime.
 * Lookup tables are resolved snapshots supplied by the caller. Selection
 * optimizes bytes, not merely coverage; signers and invoked programs stay static.
 */
function prepareArtemisLegacy(input){
    const {version,feePayer,instructions,lookupTables=[],limits=LEGACY_WIRE_LIMITS,accountOrder="bytewise",lookupStrategy="auto"}=input;
    if(version!=="legacy"&&version!==0)fail("Expected legacy or V0 version");
    if(accountOrder!=="bytewise"&&accountOrder!=="first-seen")fail("Invalid account order");
    if(!["auto","greedy","none"].includes(lookupStrategy))fail("Invalid lookup strategy");
    const packetLimit=bounded(limits.maxTransactionSize,134,1232,"packet limit");
    const accountLimit=bounded(limits.maxAccounts,1,64,"account limit");
    const signerLimit=bounded(limits.maxSignatures,1,12,"signature limit");
    const instructionLimit=bounded(limits.maxInstructions,0,64,"instruction limit");
    if(!Array.isArray(instructions)||instructions.length>instructionLimit)fail("Invalid instruction count");
    if(!Array.isArray(lookupTables)||lookupTables.length>64||(version==="legacy"&&lookupTables.length))fail("Invalid lookup tables");
    const payerId=identity(feePayer);
    const accounts=new Map(),records=[];
    function add(key,role,invoked=false){
        const id=identity(key);
        let entry=accounts.get(id);
        if(!entry){
            if(accounts.size>=accountLimit)fail("Account limit exceeded");
            entry={id,key,role,invoked,index:-1,ordinal:accounts.size,loaded:false};
            accounts.set(id,entry);
        }else{
            entry.role|=role;entry.invoked||=invoked;
        }
        return entry;
    }
    add(feePayer,3);
    let instructionBytes=compactSize(instructions.length);
    for(const ix of instructions){
        const program=add(ix.programId,0,true);
        if(program.id===payerId)fail("Fee payer cannot be an invoked program");
        if(!Array.isArray(ix.accounts)||ix.accounts.length>255)fail("Invalid instruction account count");
        if(!(ix.data instanceof Uint8Array)||ix.data.length>packetLimit)fail("Invalid instruction data");
        const entries=[];
        for(const meta of ix.accounts){
            if(typeof meta.isSigner!=="boolean"||typeof meta.isWritable!=="boolean")fail("Invalid account privileges");
            entries.push(add(meta.publicKey,(meta.isSigner?1:0)|(meta.isWritable?2:0)));
        }
        instructionBytes+=1+compactSize(entries.length)+entries.length+compactSize(ix.data.length)+ix.data.length;
        if(instructionBytes>packetLimit)fail("Instruction bytes exceed packet limit");
        records.push({program,entries,data:ix.data});
    }
    for(const entry of accounts.values()){
        if(entry.invoked&&(entry.role&2))fail("Invoked program cannot be writable");
    }
    const tableIds=new Set(),candidates=[];
    // Scan each table once; retain only eligible, first-occurrence indexes.
    for(const table of lookupTables){
        const id=identity(table.accountKey);
        if(tableIds.has(id))fail("Duplicate lookup table");
        tableIds.add(id);
        if(!Array.isArray(table.addresses)||table.addresses.length>256)fail("Invalid resolved lookup table");
        const hits=[],seen=new Set();
        let lo=0,hi=0;
        for(let i=0;i<table.addresses.length;i++){
            const entry=accounts.get(identity(table.addresses[i]));
            if(!entry||entry.invoked||(entry.role&1)||seen.has(entry.id))continue;
            seen.add(entry.id);
            hits.push({entry,tableIndex:i});
            if(entry.ordinal<32)lo|=1<<entry.ordinal;
            else hi|=1<<(entry.ordinal-32);
        }
        candidates.push({key:table.accountKey,hits,lo,hi});
    }
    const selection=selectTables(candidates,lookupStrategy);
    const selected=[];
    let staticCount=accounts.size;
    for(const table of selection.tables){
        const writable=[],readonly=[];
        for(const hit of table.hits){
            if(hit.entry.loaded)continue;
            hit.entry.loaded=true;staticCount--;
            (hit.entry.role&2?writable:readonly).push(hit);
        }
        if(writable.length+readonly.length)selected.push({key:table.key,writable,readonly});
    }
    if(saving(accounts.size-staticCount,selected.length)!==selection.saved)throw new Error("Lookup byte accounting mismatch");
    const staticKeys=[];
    for(const role of [3,1,2,0]){
        const group=[...accounts.values()].filter(e=>!e.loaded&&e.role===role&&e.id!==payerId);
        if(accountOrder==="bytewise")group.sort((a,b)=>compareBytes(a.key,b.key));
        if(role===3)staticKeys.push(accounts.get(payerId));
        staticKeys.push(...group);
    }
    const signers=staticKeys.filter(e=>e.role&1).length;
    if(signers>signerLimit)fail("Signature limit exceeded");
    const readonlySigned=staticKeys.filter(e=>e.role===1).length;
    const readonlyUnsigned=staticKeys.filter(e=>e.role===0).length;
    let index=0;
    for(const entry of staticKeys)entry.index=index++;
    for(const t of selected)for(const h of t.writable)h.entry.index=index++;
    for(const t of selected)for(const h of t.readonly)h.entry.index=index++;
    if(index!==accounts.size||staticKeys.length!==staticCount)throw new Error("Account index accounting mismatch");
    const loadedWritable=selected.reduce((n,t)=>n+t.writable.length,0);
    const loadedReadonly=selected.reduce((n,t)=>n+t.readonly.length,0);
    const lookupBytes=version===0?compactSize(selected.length)+selected.reduce((n,t)=>n+32+compactSize(t.writable.length)+t.writable.length+compactSize(t.readonly.length)+t.readonly.length,0):0;
    const messageBytes=(version===0?1:0)+3+compactSize(staticCount)+32*staticCount+32+instructionBytes+lookupBytes;
    const signaturePrefix=compactSize(signers),transactionBytes=signaturePrefix+64*signers+messageBytes;
    if(transactionBytes>packetLimit)fail("Transaction byte limit exceeded");
    const footprint=Object.freeze({version,messageBytes,transactionBytes,accounts:accounts.size,staticAccounts:staticCount,signatures:signers,instructions:records.length,lookupTables:selected.length,loadedWritable,loadedReadonly,lookupBytesSaved:selection.saved,lookupSelection:selection.mode});
    const template=new Uint8Array(messageBytes);
    let at=0;
    if(version===0)template[at++]=0x80;
    template[at++]=signers;template[at++]=readonlySigned;template[at++]=readonlyUnsigned;
    at=writeCompact(template,at,staticCount);
    const signerOffset=at;
    for(const e of staticKeys){template.set(e.key,at);at+=32;}
    const lifetimeOffset=at;at+=32;
    at=writeCompact(template,at,records.length);
    for(const ix of records){
        template[at++]=ix.program.index;
        at=writeCompact(template,at,ix.entries.length);
        for(const e of ix.entries)template[at++]=e.index;
        at=writeCompact(template,at,ix.data.length);
        template.set(ix.data,at);at+=ix.data.length;
    }
    if(version===0){
        at=writeCompact(template,at,selected.length);
        for(const t of selected){
            template.set(t.key,at);at+=32;
            at=writeCompact(template,at,t.writable.length);
            for(const h of t.writable)template[at++]=h.tableIndex;
            at=writeCompact(template,at,t.readonly.length);
            for(const h of t.readonly)template[at++]=h.tableIndex;
        }
    }
    if(at!==messageBytes)throw new Error("Legacy/V0 wire accounting mismatch");
    return bindPrepared(template,footprint,signerOffset,lifetimeOffset,signaturePrefix);
}
function bindPrepared(template,footprint,signerOffset,lifetimeOffset,signaturePrefix){
    // Only owned template bytes and scalar metadata survive preparation.
    return Object.freeze({
        measure(){return footprint;},
        materialize(recentBlockhash){
            const lifetime=raw(recentBlockhash,32,"lifetime specifier");
            const wire=new Uint8Array(footprint.transactionBytes);
            writeCompact(wire,0,footprint.signatures);
            const messageOffset=signaturePrefix+64*footprint.signatures;
            const messageBytes=wire.subarray(messageOffset);
            messageBytes.set(template);
            messageBytes.set(lifetime,lifetimeOffset);
            const signerKeys=[];
            for(let i=0;i<footprint.signatures;i++)signerKeys.push(template.slice(signerOffset+32*i,signerOffset+32*(i+1)));
            return {footprint,transactionBytes:wire,messageBytes,signatureBytes:wire.subarray(signaturePrefix,messageOffset),signerKeys};
        }
    });
}
function compileArtemisLegacy(input){
    const lifetime=raw(input.recentBlockhash,32,"lifetime specifier");
    return prepareArtemisLegacy(input).materialize(lifetime);
}

module.exports = { LEGACY_WIRE_LIMITS, prepareArtemisLegacy, compileArtemisLegacy };

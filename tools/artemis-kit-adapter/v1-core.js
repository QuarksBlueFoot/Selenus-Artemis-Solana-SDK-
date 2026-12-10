"use strict";

const { CURRENT_V1_LIMITS, measureArtemisV1, compileArtemisV1 } = (function createV1Compiler() {
    const CURRENT_V1_LIMITS = Object.freeze({maxTransactionSize:4096,maxSignatures:12,maxAccounts:64,maxInstructions:64});
    const hex = Array.from({length:256},(_,i)=>i.toString(16).padStart(2,"0"));
    const budgetProgram = "0306466fe5211732ffecadba72c39be7bc8ce5bbc5f7126b2c439b3a40000000";
    const fail = message => { throw new RangeError(message); };
    function uint(value, min, max, name) {
        if (!Number.isSafeInteger(value) || value < min || value > max) fail("Invalid "+name);
        return value;
    }
    function bytes(value, max, name, exact=false) {
        if (!(value instanceof Uint8Array) || (exact ? value.length !== max : value.length > max)) fail("Invalid "+name);
        return value;
    }
    function identity(value) {
        bytes(value,32,"account key",true);
        let id="";
        for(let i=0;i<32;i++) id+=hex[value[i]];
        return id;
    }
    function budget(config, count) {
        if (!config || typeof config !== "object" || Array.isArray(config)) fail("Expected V1 resource config");
        const {priorityFeeLamports:fee,computeUnitLimit:cu,loadedAccountsDataSizeLimit:loaded,heapSize:heap}=config;
        if(fee!==undefined&&(typeof fee!=="bigint"||fee<0n||fee>0xffffffffffffffffn)) fail("Priority fee must be a u64 bigint");
        if(cu!==undefined) uint(cu,0,1400000,"compute unit limit");
        if(loaded!==undefined) uint(loaded,0,67108864,"loaded accounts limit");
        if(heap!==undefined){uint(heap,32768,262144,"heap size");if(heap%1024!==0)fail("Heap size must be a multiple of 1024");}
        if(count>0&&(!cu||!loaded))fail("Explicit nonzero V1 compute and loaded accounts limits are required");
        const mask=(fee!==undefined?3:0)|(cu!==undefined?4:0)|(loaded!==undefined?8:0)|(heap!==undefined?16:0);
        const size=(fee!==undefined?8:0)+(cu!==undefined?4:0)+(loaded!==undefined?4:0)+(heap!==undefined?4:0);
        return {fee,cu,loaded,heap,mask,size};
    }
    function analyze(input) {
        const {feePayer,recentBlockhash,instructions,config={},limits=CURRENT_V1_LIMITS}=input;
        const payer=identity(feePayer);
        bytes(recentBlockhash,32,"lifetime specifier",true);
        if(!Array.isArray(instructions))fail("Expected instruction array");
        const sizeLimit=uint(limits.maxTransactionSize,106,65535,"transaction limit");
        const accountLimit=uint(limits.maxAccounts,1,255,"account limit");
        const signerLimit=uint(limits.maxSignatures,1,255,"signer limit");
        const instructionLimit=uint(limits.maxInstructions,0,255,"instruction limit");
        if(instructions.length>instructionLimit)fail("V1 instruction limit exceeded");
        const settings=budget(config,instructions.length);
        const accounts=new Map();
        const programKeys=new Map();
        const records=[];
        let payloadSize=0, signers=0, readonlySigners=0, readonlyUnsigned=0;
        function add(id,key,role) {
            const entry=accounts.get(id);
            if(entry) entry.role|=role;
            else {
                if(accounts.size>=accountLimit)fail("V1 account limit exceeded");
                accounts.set(id,{key,role,index:-1});
            }
        }
        add(payer,feePayer,3);
        for(const ix of instructions){
            const program=identity(ix.programId);
            if(program===payer)fail("Fee payer cannot be an invoked program");
            if(program===budgetProgram)fail("Normalize ComputeBudget instructions into explicit V1 config first");
            if(!Array.isArray(ix.accounts)||ix.accounts.length>255)fail("Invalid instruction account count");
            const data=bytes(ix.data,65535,"instruction data");
            payloadSize+=4+ix.accounts.length+data.length;
            if(42+payloadSize+settings.size+64>sizeLimit)fail("V1 transaction byte limit exceeded");
            const ids=[];
            for(const meta of ix.accounts){
                if(typeof meta.isSigner!=="boolean"||typeof meta.isWritable!=="boolean")fail("Invalid account privileges");
                const id=identity(meta.publicKey);
                add(id,meta.publicKey,(meta.isSigner?1:0)|(meta.isWritable?2:0));
                ids.push(id);
            }
            if(!programKeys.has(program))programKeys.set(program,ix.programId);
            records.push({program,ids,data});
        }
        for(const [id,key] of programKeys)if(!accounts.has(id))add(id,key,0);
        for(const {role} of accounts.values()){
            if(role&1)signers++;
            if(role===1)readonlySigners++;
            if(role===0)readonlyUnsigned++;
        }
        if(signers>signerLimit)fail("V1 signature limit exceeded");
        const messageBytes=42+32*accounts.size+settings.size+payloadSize;
        const transactionBytes=messageBytes+64*signers;
        if(transactionBytes>sizeLimit)fail("V1 transaction byte limit exceeded");
        const footprint=Object.freeze({version:1,messageBytes,transactionBytes,accounts:accounts.size,signatures:signers,instructions:records.length});
        return {accounts,records,settings,recentBlockhash,signers,readonlySigners,readonlyUnsigned,footprint};
    }
    /** Measure exact signed size without ordering keys or allocating a wire buffer. */
    function measureArtemisV1(input) {return analyze(input).footprint;}
    /** Compile normalized instructions into the native V1 message and zeroed signature slots. */
    function compileArtemisV1(input) {
        const a=analyze(input);
        const wire=new Uint8Array(a.footprint.transactionBytes);
        const view=new DataView(wire.buffer);
        wire.set([0x81,a.signers,a.readonlySigners,a.readonlyUnsigned],0);
        view.setUint32(4,a.settings.mask,true);
        wire.set(a.recentBlockhash,8);
        wire[40]=a.records.length;
        wire[41]=a.accounts.size;
        const signerKeys=[];
        let at=42,index=0;
        for(const role of [3,1,2,0]){
            for(const entry of a.accounts.values()){
                if(entry.role!==role)continue;
                entry.index=index++;
                wire.set(entry.key,at);at+=32;
                if(role&1)signerKeys.push(Uint8Array.from(entry.key));
            }
        }
        const {fee,cu,loaded,heap}=a.settings;
        if(fee!==undefined){view.setBigUint64(at,fee,true);at+=8;}
        for(const v of [cu,loaded,heap])if(v!==undefined){view.setUint32(at,v,true);at+=4;}
        let dataAt=at+4*a.records.length;
        for(const record of a.records){
            wire[at]=a.accounts.get(record.program).index;
            wire[at+1]=record.ids.length;
            view.setUint16(at+2,record.data.length,true);at+=4;
            for(const id of record.ids)wire[dataAt++]=a.accounts.get(id).index;
            wire.set(record.data,dataAt);dataAt+=record.data.length;
        }
        if(dataAt!==a.footprint.messageBytes)throw new Error("V1 wire accounting mismatch");
        // Message and slots are disjoint views of one owned allocation.
        return {footprint:a.footprint,transactionBytes:wire,messageBytes:wire.subarray(0,dataAt),signatureBytes:wire.subarray(dataAt),signerKeys};
    }
    return {CURRENT_V1_LIMITS,measureArtemisV1,compileArtemisV1};
})();

module.exports = { CURRENT_V1_LIMITS, measureArtemisV1, compileArtemisV1 };

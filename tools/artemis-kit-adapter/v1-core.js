"use strict";

const { CURRENT_V1_LIMITS, measureArtemisV1, compileArtemisV1, prepareArtemisV1, prepareArtemisV1WithBudget, inspectArtemisV1Transaction, ARTEMIS_V1_FEATURES, createArtemisV1CapabilityReader } = (function createV1Compiler() {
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
    // The measurement path retains only account roles and counts, never instruction index lists.
    function scan(input, capture) {
        const {feePayer,instructions,limits=CURRENT_V1_LIMITS}=input;
        const payer=identity(feePayer);
        if(!Array.isArray(instructions))fail("Expected instruction array");
        const sizeLimit=uint(limits.maxTransactionSize,106,65535,"transaction limit");
        const accountLimit=uint(limits.maxAccounts,1,255,"account limit");
        const signerLimit=uint(limits.maxSignatures,1,255,"signer limit");
        const instructionLimit=uint(limits.maxInstructions,0,255,"instruction limit");
        const instructionCount=instructions.length;
        if(instructionCount>instructionLimit)fail("V1 instruction limit exceeded");
        const accounts=new Map(), programKeys=new Map();
        const records=capture?[]:null;
        let payloadSize=0, signers=0, readonlySigners=0, readonlyUnsigned=0;
        const minimumConfigSize=instructionCount?8:0;
        function add(id,key,role) {
            const entry=accounts.get(id);
            if(entry) entry.role|=role;
            else {
                if(accounts.size>=accountLimit)fail("V1 account limit exceeded");
                accounts.set(id,{key:capture?key:null,role,index:-1});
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
            if(42+32+payloadSize+minimumConfigSize+64>sizeLimit)fail("V1 transaction byte limit exceeded");
            const ids=capture?[]:null;
            for(const meta of ix.accounts){
                if(typeof meta.isSigner!=="boolean"||typeof meta.isWritable!=="boolean")fail("Invalid account privileges");
                const id=identity(meta.publicKey);
                add(id,meta.publicKey,(meta.isSigner?1:0)|(meta.isWritable?2:0));
                if(capture)ids.push(id);
            }
            if(!programKeys.has(program))programKeys.set(program,capture?ix.programId:null);
            if(capture)records.push({program,ids,data});
        }
        for(const [id,key] of programKeys)if(!accounts.has(id))add(id,key,0);
        for(const {role} of accounts.values()){
            if(role&1)signers++;
            if(role===1)readonlySigners++;
            if(role===0)readonlyUnsigned++;
        }
        if(signers>signerLimit)fail("V1 signature limit exceeded");
        const summary=Object.freeze({
            accountCount:accounts.size,instructionCount,signers,readonlySigners,readonlyUnsigned,
            baseMessageBytes:42+32*accounts.size+payloadSize,sizeLimit
        });
        // Even the smallest valid resource config must fit the requested policy.
        footprint(summary,{size:minimumConfigSize});
        return {accounts,records,summary};
    }
    function footprint(summary,settings) {
        const messageBytes=summary.baseMessageBytes+settings.size;
        const transactionBytes=messageBytes+64*summary.signers;
        if(transactionBytes>summary.sizeLimit)fail("V1 transaction byte limit exceeded");
        return Object.freeze({version:1,messageBytes,transactionBytes,accounts:summary.accountCount,
            signatures:summary.signers,instructions:summary.instructionCount});
    }
    function writeHeader(summary,wire,view,lifetime,settings) {
        wire[0]=0x81;
        wire[1]=summary.signers;
        wire[2]=summary.readonlySigners;
        wire[3]=summary.readonlyUnsigned;
        view.setUint32(4,settings.mask,true);
        wire.set(lifetime,8);
        wire[40]=summary.instructionCount;
        wire[41]=summary.accountCount;
    }
    function writeAccounts(scan,wire,at) {
        let index=0;
        for(const role of [3,1,2,0]){
            for(const entry of scan.accounts.values()){
                if(entry.role!==role)continue;
                entry.index=index++;
                wire.set(entry.key,at);at+=32;
            }
        }
        return at;
    }
    function writeConfig(settings,view,at) {
        const {fee,cu,loaded,heap}=settings;
        if(fee!==undefined){view.setBigUint64(at,fee,true);at+=8;}
        for(const v of [cu,loaded,heap])if(v!==undefined){view.setUint32(at,v,true);at+=4;}
        return at;
    }
    function writeInstructions(scan,wire,view,at) {
        let dataAt=at+4*scan.records.length;
        for(const record of scan.records){
            wire[at]=scan.accounts.get(record.program).index;
            wire[at+1]=record.ids.length;
            view.setUint16(at+2,record.data.length,true);at+=4;
            for(const id of record.ids)wire[dataAt++]=scan.accounts.get(id).index;
            wire.set(record.data,dataAt);dataAt+=record.data.length;
        }
        return dataAt;
    }
    function compiledResult(wire,fp) {
        const signerKeys=[];
        for(let i=0;i<fp.signatures;i++){
            signerKeys.push(wire.slice(42+32*i,74+32*i));
        }
        return {footprint:fp,transactionBytes:wire,messageBytes:wire.subarray(0,fp.messageBytes),
            signatureBytes:wire.subarray(fp.messageBytes),signerKeys};
    }
    /** Measure exact signed size without ordering keys or allocating a wire buffer or index lists. */
    function measureArtemisV1(input) {
        bytes(input.recentBlockhash,32,"lifetime specifier",true);
        const {summary}=scan(input,false);
        return footprint(summary,budget(input.config===undefined?{}:input.config,summary.instructionCount));
    }
    /** Compile normalized instructions into the native V1 message and zeroed signature slots. */
    function compileArtemisV1(input) {
        const lifetime=bytes(input.recentBlockhash,32,"lifetime specifier",true);
        const layout=scan(input,true);
        const settings=budget(input.config===undefined?{}:input.config,layout.summary.instructionCount);
        const fp=footprint(layout.summary,settings);
        const wire=new Uint8Array(fp.transactionBytes),view=new DataView(wire.buffer);
        writeHeader(layout.summary,wire,view,lifetime,settings);
        const at=writeConfig(settings,view,writeAccounts(layout,wire,42));
        if(writeInstructions(layout,wire,view,at)!==fp.messageBytes)throw new Error("V1 wire accounting mismatch");
        return compiledResult(wire,fp);
    }
    function prepared(summary,accountBytes,instructionBytes) {
        // Only the private immutable-by-ownership segments and scalar summary
        // survive preparation. No input instruction graph or signed bytes are retained.
        return Object.freeze({
            measure(config={}) {
                return footprint(summary,budget(config,summary.instructionCount));
            },
            materialize(recentBlockhash,config={}) {
                const lifetime=bytes(recentBlockhash,32,"lifetime specifier",true);
                const settings=budget(config,summary.instructionCount);
                const fp=footprint(summary,settings);
                const wire=new Uint8Array(fp.transactionBytes),view=new DataView(wire.buffer);
                writeHeader(summary,wire,view,lifetime,settings);
                wire.set(accountBytes,42);
                const at=writeConfig(settings,view,42+accountBytes.length);
                wire.set(instructionBytes,at);
                if(at+instructionBytes.length!==fp.messageBytes)throw new Error("V1 wire accounting mismatch");
                return compiledResult(wire,fp);
            }
        });
    }
    /** Snapshot stable account ordering and instruction bytes once. Every materialization is unsigned. */
    function prepareArtemisV1(input) {
        const layout=scan(input,true);
        const summary=layout.summary;
        const staticBytes=new Uint8Array(summary.baseMessageBytes-42);
        const end=writeAccounts(layout,staticBytes,0);
        if(writeInstructions(layout,staticBytes,new DataView(staticBytes.buffer),end)!==staticBytes.length)
            throw new Error("V1 prepared wire accounting mismatch");
        return prepared(summary,staticBytes.subarray(0,end),staticBytes.subarray(end));
    }
    /**
     * Normalize legacy budget intent once. Unlike the strict byte compiler,
     * this explicit migration boundary rejects ambiguous legacy requests.
     * Materialization can vary fee/limits without scanning instructions again.
     */
    function prepareArtemisV1WithBudget(input) {
        const {feePayer,instructions,limits=CURRENT_V1_LIMITS,fillDefaultLimits=false}=input;
        if(typeof fillDefaultLimits!=="boolean")fail("Invalid default-limit policy");
        if(!Array.isArray(instructions)||instructions.length>259)fail("Invalid migration instruction count");
        const lifted=Object.create(null), body=[];
        for(const ix of instructions){
            if(identity(ix.programId)!==budgetProgram){body.push(ix);continue;}
            if(!Array.isArray(ix.accounts)||ix.accounts.length!==0)fail("ComputeBudget instruction must have no accounts");
            const data=bytes(ix.data,9,"ComputeBudget data");
            const kind=data[0];
            if(kind!==1&&kind!==2&&kind!==3&&kind!==4)fail("Unsupported ComputeBudget instruction");
            if(data.length!==(kind===3?9:5))fail("Malformed ComputeBudget instruction");
            if(Object.prototype.hasOwnProperty.call(lifted,kind))fail("Duplicate ComputeBudget instruction");
            const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
            lifted[kind]=kind===3?view.getBigUint64(1,true):view.getUint32(1,true);
        }
        if(body.length===0&&Object.keys(lifted).length)fail("Budget-only migration requires an application instruction");
        // Validate explicit legacy values even when a caller overrides them.
        // Do not silently repair an invalid source request.
        if(lifted[1]!==undefined){
            uint(lifted[1],32768,262144,"legacy heap size");
            if(lifted[1]%1024!==0)fail("Legacy heap size must be a multiple of 1024");
        }
        if(lifted[2]!==undefined)uint(lifted[2],1,1400000,"legacy compute unit limit");
        if(lifted[4]!==undefined)uint(lifted[4],1,67108864,"legacy loaded accounts limit");
        const count=body.length;
        const plan=prepareArtemisV1({feePayer,instructions:body,limits});
        const legacyHeap=lifted[1],legacyLimit=lifted[2],legacyPrice=lifted[3],legacyLoaded=lifted[4];
        const source=Object.freeze({
            removedInstructions:instructions.length-count,
            computeUnitLimit:legacyLimit,
            computeUnitPriceMicroLamports:legacyPrice,
            loadedAccountsDataSizeLimit:legacyLoaded,
            heapSize:legacyHeap
        });
        function resolveConfig(overrides={}) {
            if(!overrides||typeof overrides!=="object"||Array.isArray(overrides))fail("Expected V1 budget overrides");
            const {priorityFeeLamports,computeUnitPriceMicroLamports,computeUnitLimit,loadedAccountsDataSizeLimit,heapSize}=overrides;
            if(priorityFeeLamports!==undefined&&computeUnitPriceMicroLamports!==undefined)
                fail("Specify total priority fee or unit price, not both");
            if(computeUnitPriceMicroLamports!==undefined&&(typeof computeUnitPriceMicroLamports!=="bigint"||
                computeUnitPriceMicroLamports<0n||computeUnitPriceMicroLamports>0xffffffffffffffffn))
                fail("Compute unit price must be a u64 bigint");
            const cu=computeUnitLimit===undefined?(legacyLimit===undefined&&fillDefaultLimits&&count>0?
                Math.min(1400000,200000*count):legacyLimit):computeUnitLimit;
            const loaded=loadedAccountsDataSizeLimit===undefined?(legacyLoaded===undefined&&fillDefaultLimits&&count>0?
                67108864:legacyLoaded):loadedAccountsDataSizeLimit;
            const heap=heapSize===undefined?legacyHeap:heapSize;
            // Validate before conversion to bigint, including missing/zero execution limits.
            budget({computeUnitLimit:cu,loadedAccountsDataSizeLimit:loaded,heapSize:heap,priorityFeeLamports},count);
            const price=computeUnitPriceMicroLamports===undefined?legacyPrice:computeUnitPriceMicroLamports;
            let fee=priorityFeeLamports;
            if(fee===undefined&&price!==undefined){
                if(cu===undefined)fail("Compute unit limit required to convert unit price");
                // Exact ceil(price * CU / 1e6); validate the result, not an intermediate signed product.
                fee=(price*BigInt(cu)+999999n)/1000000n;
            }
            const config={};
            if(fee!==undefined)config.priorityFeeLamports=fee;
            if(cu!==undefined)config.computeUnitLimit=cu;
            if(loaded!==undefined)config.loadedAccountsDataSizeLimit=loaded;
            if(heap!==undefined)config.heapSize=heap;
            budget(config,count);
            return Object.freeze(config);
        }
        return Object.freeze({
            source,resolveConfig,
            measure(overrides={}){return plan.measure(resolveConfig(overrides));},
            materialize(recentBlockhash,overrides={}){return plan.materialize(recentBlockhash,resolveConfig(overrides));}
        });
    }
    /**
     * Inspect a complete V1 wire transaction without reconstructing its message.
     * Keep one private snapshot and index the split instruction header/payload
     * layout. Byte accessors copy only the requested region.
     */
    function inspectArtemisV1Transaction(input,limits=CURRENT_V1_LIMITS) {
        const sizeLimit=uint(limits.maxTransactionSize,106,65535,"transaction limit");
        const accountLimit=uint(limits.maxAccounts,1,255,"account limit");
        const signerLimit=uint(limits.maxSignatures,1,255,"signer limit");
        const instructionLimit=uint(limits.maxInstructions,0,255,"instruction limit");
        bytes(input,sizeLimit,"V1 transaction");
        if(input.length<42)fail("Truncated V1 header");
        const wire=new Uint8Array(input),view=new DataView(wire.buffer);
        if(wire[0]!==0x81)fail("Expected V1 transaction");
        const signers=wire[1],readonlySigners=wire[2],readonlyUnsigned=wire[3];
        const instructionCount=wire[40],accountCount=wire[41];
        if(signers<1||signers>signerLimit||readonlySigners>=signers||
            signers+readonlyUnsigned>accountCount||accountCount>accountLimit)
            fail("Invalid V1 account header or policy");
        if(instructionCount>instructionLimit)fail("V1 instruction limit exceeded");
        const mask=view.getUint32(4,true);
        if((mask&~31)!==0||((mask&3)!==0&&(mask&3)!==3))fail("Invalid V1 config mask");
        // Signatures occupy the tail; never interpret their bytes as message data.
        const messageEnd=wire.length-64*signers;
        let at=42;
        function take(n){
            if(n>messageEnd-at)fail("Truncated V1 message");
            const start=at;at+=n;return start;
        }
        const accountStart=take(32*accountCount);
        const seen=new Set();
        for(let i=0;i<accountCount;i++){
            const key=identity(wire.subarray(accountStart+32*i,accountStart+32*(i+1)));
            if(seen.has(key))fail("Duplicate V1 account");
            seen.add(key);
        }
        const config={};
        if(mask&3)config.priorityFeeLamports=view.getBigUint64(take(8),true);
        if(mask&4)config.computeUnitLimit=view.getUint32(take(4),true);
        if(mask&8)config.loadedAccountsDataSizeLimit=view.getUint32(take(4),true);
        if(mask&16)config.heapSize=view.getUint32(take(4),true);
        Object.freeze(config);
        const headerStart=take(4*instructionCount);
        // One compact offset index; instruction payload arrays are not decoded
        // or retained until a consumer explicitly requests them.
        const offsets=new Uint32Array(instructionCount);
        for(let i=0;i<instructionCount;i++){
            const h=headerStart+4*i,program=wire[h],count=wire[h+1],length=view.getUint16(h+2,true);
            if(program===0||program>=accountCount)fail("Invalid V1 program index");
            const start=take(count+length);offsets[i]=start;
            for(let j=0;j<count;j++)if(wire[start+j]>=accountCount)fail("Invalid V1 account index");
        }
        if(at!==messageEnd)fail("Unexpected V1 message or signature length");
        const footprint=Object.freeze({version:1,messageBytes:messageEnd,transactionBytes:wire.length,
            accounts:accountCount,signatures:signers,instructions:instructionCount});
        const header=Object.freeze({numRequiredSignatures:signers,numReadonlySigned:readonlySigners,numReadonlyUnsigned:readonlyUnsigned});
        function accountIndex(index){return uint(index,0,accountCount-1,"account index");}
        function signatureOffset(index){return messageEnd+64*uint(index,0,signers-1,"signature index");}
        return Object.freeze({
            footprint,header,config,
            getLifetime(){return wire.slice(8,40);},
            getAccount(index){const start=accountStart+32*accountIndex(index);return wire.slice(start,start+32);},
            isSigner(index){return accountIndex(index)<signers;},
            isWritable(index){const i=accountIndex(index);return i<signers?i<signers-readonlySigners:i<accountCount-readonlyUnsigned;},
            getInstruction(index){
                const i=uint(index,0,instructionCount-1,"instruction index"),h=headerStart+4*i,start=offsets[i],count=wire[h+1];
                return {programIdIndex:wire[h],accountIndexes:wire.slice(start,start+count),
                    data:wire.slice(start+count,start+count+view.getUint16(h+2,true))};
            },
            getSignature(index){const start=signatureOffset(index);return wire.slice(start,start+64);},
            hasSignature(index){const start=signatureOffset(index);for(let i=start;i<start+64;i++)if(wire[i]!==0)return true;return false;},
            getMessageBytes(){return wire.slice(0,messageEnd);},
            getTransactionBytes(){return wire.slice();},
            // Structurally readable failed transactions may have invalid or
            // absent execution limits. Explicitly validate before using a
            // resource policy for a new submission; this is not simulation.
            validateResourceConfig(){budget(config,instructionCount);}
        });
    }
    // Pin the released Agave 4.5.0 identity, not the replaced RC gate.
    // The 128-account gate is separately recognized in the current source.
    const ARTEMIS_V1_FEATURES = Object.freeze({
        v1:"txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL",
        accounts96:"28mfE1G1NQXsPZCEFSUe2YdX35v3ZVSKvqZBKQfq7HFp",
        accounts128:"u1288hz6VPRfZtyvENv3Y6vt9pZFVViPMkoouSB5Hkm"
    });
    const featureOwner="Feature111111111111111111111111111111111111";
    const featureNames=Object.freeze(Object.keys(ARTEMIS_V1_FEATURES));
    const featureAddresses=Object.freeze(featureNames.map(name=>ARTEMIS_V1_FEATURES[name]));
    function slot(value,name) {
        if(typeof value==="number"&&Number.isSafeInteger(value)&&value>=0)value=BigInt(value);
        if(typeof value!=="bigint"||value<0n||value>0xffffffffffffffffn)fail("Invalid "+name);
        return value;
    }
    function scopeText(value,name){
        if(typeof value!=="string"||!value.length||value.length>256||value.trim()!==value)
            fail("Invalid "+name);
        return value;
    }
    function activation(account,decodeBase64){
        if(account===null)return null;
        if(!account||typeof account!=="object"||typeof account.owner!=="string")fail("Invalid feature account response");
        // The runtime reads a gate only from an account the Feature program
        // owns. Gate addresses are routinely funded before that assignment and
        // sit as empty System accounts; that is an inactive gate, not an error.
        if(account.owner!==featureOwner)return null;
        if(account.executable!==false||
            !Array.isArray(account.data)||account.data.length!==2||account.data[1]!=="base64"||
            typeof account.data[0]!=="string"||account.data[0].length!==12)
            fail("Invalid feature account response");
        // A nine-byte data slice is enough for both None and Some(u64).
        const raw=bytes(decodeBase64(account.data[0]),9,"feature account data",true);
        if(raw[0]===0)return null;
        if(raw[0]!==1)fail("Invalid feature activation tag");
        return new DataView(raw.buffer,raw.byteOffset,raw.byteLength).getBigUint64(1,true);
    }
    /**
     * Read feature evidence from one caller-trusted RPC route. Each refresh
     * obtains the recognized gates from one finalized bank, not three
     * independently timed account reads. No dates or feature-set numbers
     * can enable a feature. The caller supplies the current target slot
     * from the same route when resolving an immutable snapshot.
     */
    function createArtemisV1CapabilityReader(transport,decodeBase64,options){
        if(typeof transport!=="function"||typeof decodeBase64!=="function")
            throw new TypeError("RPC transport and bounded Base64 decoder required");
        const genesisHash=scopeText(options.genesisHash,"expected genesis hash");
        const sourceId=scopeText(options.sourceId,"RPC source identity");
        const maxSlotAge=slot(options.maxSlotAge??512n,"maximum slot age");
        if(maxSlotAge>100000n)fail("Maximum slot age exceeds policy bound");
        let sequence=0,latestSlot=-1n,revision=0;
        async function call(method,params,signal){
            if(signal?.aborted)throw signal.reason??new Error("Capability read aborted");
            if(sequence===Number.MAX_SAFE_INTEGER)fail("Capability request sequence exhausted");
            const id="artemis-v1-capability-"+(++sequence);
            const result=await transport({payload:{jsonrpc:"2.0",id,method,params},signal});
            if(signal?.aborted)throw signal.reason??new Error("Capability read aborted");
            if(!result||result.jsonrpc!=="2.0"||result.id!==id||
                !Object.prototype.hasOwnProperty.call(result,"result")||
                Object.prototype.hasOwnProperty.call(result,"error"))fail("Capability RPC failed or returned an invalid envelope");
            return result.result;
        }
        return Object.freeze({
            async refresh({minContextSlot=0n,signal}={}){
                const floor=slot(minContextSlot,"minimum context slot");
                // RPC integers must stay exact even when the consumer uses a
                // number-only upstream request transformer.
                if(floor>BigInt(Number.MAX_SAFE_INTEGER))fail("Minimum context slot exceeds exact RPC request range");
                // Starting a valid refresh revokes previous evidence. A late
                // response from an older request cannot restore authorization.
                if(revision===Number.MAX_SAFE_INTEGER)fail("Capability revision exhausted");
                const observedRevision=++revision;
                if(await call("getGenesisHash",[],signal)!==genesisHash)fail("Unexpected RPC genesis hash");
                if(observedRevision!==revision)fail("Capability refresh superseded");
                const response=await call("getMultipleAccounts",[featureAddresses,{
                    commitment:"finalized",encoding:"base64",dataSlice:{offset:0,length:9},
                    minContextSlot:Number(floor)
                }],signal);
                if(observedRevision!==revision)fail("Capability refresh superseded");
                if(!response||!response.context||!Array.isArray(response.value)||response.value.length!==featureAddresses.length)
                    fail("Invalid feature account batch");
                const observedSlot=slot(response.context.slot,"feature context slot");
                if(observedSlot<floor||observedSlot<latestSlot)fail("Feature snapshot regressed below required slot");
                const activatedAt={};
                for(let i=0;i<featureNames.length;i++)activatedAt[featureNames[i]]=activation(response.value[i],decodeBase64);
                Object.freeze(activatedAt);
                const active=name=>activatedAt[name]!==null&&activatedAt[name]<=observedSlot;
                const base=active("v1"),a96=active("accounts96"),a128=active("accounts128");
                if((a96&&!base)||(a128&&(!a96||activatedAt.accounts128<=activatedAt.accounts96)))
                    fail("Inconsistent V1 feature activation order");
                // The draft 8192-byte upgrade has no recognized gate yet.
                // Never infer it from the number of active account locks.
                const limits=base?Object.freeze({...CURRENT_V1_LIMITS,maxAccounts:a128?128:a96?96:64}):null;
                latestSlot=observedSlot;
                return Object.freeze({
                    sourceId,genesisHash,observedSlot,activatedAt,
                    policyAt(target){
                        if(!target||target.sourceId!==sourceId||target.genesisHash!==genesisHash)
                            fail("Capability target does not match observed RPC route");
                        const targetSlot=slot(target.slot,"target slot");
                        if(targetSlot<observedSlot||targetSlot-observedSlot>maxSlotAge||
                            observedRevision!==revision||observedSlot<latestSlot)fail("Capability snapshot is stale, superseded or ahead of target");
                        return Object.freeze({supported:base,limits,observedSlot,targetSlot});
                    }
                });
            }
        });
    }
    return {CURRENT_V1_LIMITS,measureArtemisV1,compileArtemisV1,prepareArtemisV1,prepareArtemisV1WithBudget,inspectArtemisV1Transaction,ARTEMIS_V1_FEATURES,createArtemisV1CapabilityReader};
})();

module.exports = { CURRENT_V1_LIMITS, measureArtemisV1, compileArtemisV1, prepareArtemisV1, prepareArtemisV1WithBudget, inspectArtemisV1Transaction, ARTEMIS_V1_FEATURES, createArtemisV1CapabilityReader };

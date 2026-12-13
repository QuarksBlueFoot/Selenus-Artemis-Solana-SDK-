"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./legacy-core.js");

function legacyContracts(api){
    const {prepareArtemisLegacy:prepare,compileArtemisLegacy:compile,LEGACY_WIRE_LIMITS:limits}=api;
    const check=(v,m)=>{if(!v)throw Error(m)};
    const eq=(a,b,m)=>check(a===b,m+" "+a+" vs "+b);
    const same=(a,b,m)=>check(a.length===b.length&&a.every((v,i)=>v===b[i]),m);
    const reject=(fn,m)=>{let e;try{fn()}catch(x){e=x}check(e instanceof RangeError,m)};
    const key=n=>new Uint8Array(32).fill(n);
    const hex=s=>Uint8Array.from(s.match(/../g)||[],x=>parseInt(x,16));
    const meta=(publicKey,isSigner=false,isWritable=false)=>({publicKey,isSigner,isWritable});
    const payer=key(1),dest=key(2),program=key(0),life=key(7);
    const transfer={programId:program,accounts:[meta(payer,true,true),meta(dest,false,true)],data:Uint8Array.of(2,0,0,0,1,0,0,0,0,0,0,0)};
    const input={version:"legacy",feePayer:payer,instructions:[transfer],recentBlockhash:life};
    const expected=Uint8Array.from([1,0,1,3,...payer,...dest,...program,...life,1,2,2,0,1,12,...transfer.data]);
    const initial=compile(input);
    same(initial.messageBytes,expected,"Exact manual legacy transfer");
    eq(initial.footprint.transactionBytes,expected.length+65,"Signed length");
    eq(initial.transactionBytes[0],1,"Signature count");
    check(initial.signatureBytes.every(x=>x===0),"Unsigned slots");
    eq(initial.signatureBytes.length,64,"Signature slot size");
    eq(initial.messageBytes.buffer,initial.transactionBytes.buffer,"Shared output");
    const v0=compile({...input,version:0});
    same(v0.messageBytes,Uint8Array.from([128,...expected,0]),"V0 without lookup table");
    const fixturePayer=hex("79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664");
    const fixture=compile({version:"legacy",feePayer:fixturePayer,recentBlockhash:key(0),instructions:[{programId:key(4),accounts:[meta(key(3),false,true),meta(key(2),false,true)],data:Uint8Array.of(9,8,7)}]});
    const legacyHex="0100010479b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664"+"02".repeat(32)+"03".repeat(32)+"04".repeat(32)+"00".repeat(32)+"010302020103090807";
    same(fixture.messageBytes,hex(legacyHex),"Pinned Web3JsTransactionParityTest 1.98.4 fixture");
    const sig=hex("2d6f3e0ef7a807a1341f12dfb22fa672b6b8e7c7d626c8f18597e134567d6c37d86552e18df6eddde85f6a60af555afafc4962a593127c6fd46309a46e07c305");
    eq(sig.length,64,"Fixture signature width");
    fixture.signatureBytes.set(sig);
    same(fixture.transactionBytes,hex("01"+Array.from(sig,x=>x.toString(16).padStart(2,"0")).join("")+legacyHex),"Signed native fixture bytes");
    const a=key(3),b=key(4),c=key(5),d=key(6),t1=key(10),t2=key(11),t3=key(12);
    const topology={version:0,feePayer:payer,instructions:[{programId:program,accounts:[meta(a,false,true),meta(b),meta(c,false,true),meta(d),meta(payer,true,true)],data:Uint8Array.of(33)}],lookupTables:[{accountKey:t1,addresses:[a,b,payer,program]},{accountKey:t2,addresses:[b,c,d,a]},{accountKey:t3,addresses:[d]}]};
    const plan=prepare(topology),r=plan.materialize(life);
    eq(r.footprint.lookupTables,1,"Largest lookup covers all eligible accounts");
    eq(r.footprint.staticAccounts,2,"Static payer/program");
    eq(r.footprint.loadedWritable,2,"Writable loaded");
    eq(r.footprint.loadedReadonly,2,"Readonly loaded");
    const v0Expected=Uint8Array.from([128,1,0,1,2,...payer,...program,...life,1,1,5,3,4,2,5,0,1,33,1,...t2,2,1,3,2,0,2]);
    same(r.messageBytes,v0Expected,"Exact manual V0 lookup layout");
    eq(r.footprint.lookupBytesSaved,90,"Four loaded keys save 90 bytes");
    const multi=prepare({...topology,lookupTables:[{accountKey:t1,addresses:[a,b]},{accountKey:t2,addresses:[c,d]}]}).materialize(life);
    same(multi.messageBytes,Uint8Array.from([128,1,0,1,2,...payer,...program,...life,1,1,5,2,4,3,5,0,1,33,2,...t1,1,0,1,1,...t2,1,0,1,1]),"Across tables writable indexes precede all readonly indexes");
    const one=compile({...input,version:0,lookupTables:[{accountKey:t1,addresses:[dest]}]});
    eq(one.footprint.lookupTables,0,"Single-key table costs three extra bytes and is skipped");
    // A covers six keys and greedy takes it first. B+C then cover it
    // completely, so greedy drops it and reaches the optimum as well.
    const keys=Array.from({length:10},(_,i)=>key(i+20));
    const hard={version:0,feePayer:payer,instructions:[{programId:program,accounts:keys.map(k=>meta(k)),data:Uint8Array.of(1)}],lookupTables:[
        {accountKey:key(80),addresses:keys.slice(0,6)},
        {accountKey:key(81),addresses:[...keys.slice(0,3),keys[6],keys[7]]},
        {accountKey:key(82),addresses:[...keys.slice(3,6),keys[8],keys[9]]}
    ]};
    const exact=prepare(hard).measure(),greedy=prepare({...hard,lookupStrategy:"greedy"}).measure();
    eq(exact.lookupBytesSaved,242,"Exact optimum");
    eq(greedy.lookupBytesSaved,242,"Covered first pick is dropped");
    eq(greedy.lookupTables,2,"Two tables remain");
    // Here A is never covered: after it, B and C each add one key, which is
    // not worth a table. Greedy keeps A alone; B+C load two more keys.
    const harder={...hard,lookupTables:[
        {accountKey:key(80),addresses:keys.slice(0,6)},
        {accountKey:key(81),addresses:[...keys.slice(0,3),keys[6]]},
        {accountKey:key(82),addresses:[...keys.slice(3,6),keys[7]]}
    ]};
    const best=prepare(harder).measure(),near=prepare({...harder,lookupStrategy:"greedy"}).measure();
    eq(best.lookupBytesSaved,180,"Exact optimum beyond greedy");
    eq(near.lookupBytesSaved,152,"Greedy counterexample");
    eq(near.transactionBytes-best.transactionBytes,28,"Exact improves wire size");
    const oldWire=r.transactionBytes.slice();r.messageBytes.fill(99);r.signatureBytes.fill(99);r.signerKeys[0].fill(99);
    topology.lookupTables[1].addresses[0].fill(98);topology.instructions[0].data.fill(97);
    same(plan.materialize(life).transactionBytes,oldWire,"Prepared snapshot isolation");
    const changed=plan.materialize(key(88));
    same(changed.messageBytes.subarray(69,101),key(88),"Fresh V0 lifetime");
    check(changed.signatureBytes.every(v=>v===0),"No signature reuse");
    reject(()=>prepare({...input,lookupTables:[{accountKey:t1,addresses:[dest]}]}),"Legacy ALT prohibited");
    reject(()=>prepare({...input,instructions:[{...transfer,accounts:[meta(program,false,true)]}]}),"Writable invoked program");
    reject(()=>prepare({...input,instructions:[{...transfer,programId:payer}]}),"Invoked payer");
    reject(()=>prepare({...input,version:0,lookupTables:[{accountKey:t1,addresses:[]},{accountKey:t1,addresses:[]}]}),"Duplicate table");
    reject(()=>prepare({...input,version:0,lookupTables:[{accountKey:t1,addresses:Array(257).fill(dest)}]}),"Table width");
    const atLimit=compile({version:"legacy",feePayer:key(1),recentBlockhash:life,instructions:[{programId:key(0),accounts:[],data:new Uint8Array(1062)}]});
    eq(atLimit.transactionBytes.length,1232,"Exact packet boundary");
    reject(()=>compile({version:"legacy",feePayer:key(1),recentBlockhash:life,instructions:[{programId:key(0),accounts:[],data:new Uint8Array(1063)}]}),"Packet overflow");
    reject(()=>plan.materialize(new Uint8Array(31)),"Lifetime width");
    // Independent decoder and exhaustive subset reference over randomized
    // small topologies. Check actual resolved key indices, not just size.
    function inspect(bytes,version,tables){
        let pos=0;
        const take=n=>{check(pos+n<=bytes.length,"Wire truncation");const s=bytes.slice(pos,pos+n);pos+=n;return s;};
        const u8=()=>take(1)[0];
        function len(){let n=0;for(let i=0;i<3;i++){const b=u8();n|=(b&127)<<(7*i);if(!(b&128)){check(i===0||b!==0,"Noncanonical shortvec");return n;}}throw Error("Overlong vector");}
        if(version===0)eq(u8(),128,"V0 prefix");
        const signers=u8(),rs=u8(),ru=u8(),statics=Array.from({length:len()},()=>take(32));
        const block=take(32),ix=Array.from({length:len()},()=>({program:u8(),accounts:Array.from({length:len()},u8),data:take(len())}));
        const writable=[],readonly=[],used=[];
        if(version===0)for(let j=0,n=len();j<n;j++){
            const address=take(32);
            const table=tables.find(t=>t.accountKey.every((v,i)=>v===address[i]));check(table,"Resolved table");
            used.push(table);
            for(let i=0,n=len();i<n;i++)writable.push(table.addresses[u8()]);
            for(let i=0,n=len();i<n;i++)readonly.push(table.addresses[u8()]);
        }
        eq(pos,bytes.length,"Exact wire consumption");
        return {signers,rs,ru,statics,block,ix,keys:[...statics,...writable,...readonly],used};
    }
    let seed=0x5f7c0a49;
    const next=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed>>>8)%n;};
    let cases=0;
    for(let j=0;j<2000;j++){
        const keys=Array.from({length:12},(_,i)=>key(20+i));
        const metas=keys.map(k=>meta(k,next(8)===0,next(2)===0));
        const ins=[{programId:key(0),accounts:metas,data:Uint8Array.from({length:next(16)},()=>next(256))}];
        const tables=Array.from({length:1+next(8)},(_,i)=>({accountKey:key(100+i),addresses:keys.filter(()=>next(3)===0)}));
        const topology={version:0,feePayer:key(1),instructions:ins,lookupTables:tables};
        const out=compile({...topology,recentBlockhash:life});
        let max=0;
        const eligible=new Set(metas.filter(m=>!m.isSigner).map(m=>m.publicKey[0]));
        for(let mask=0;mask<(1<<tables.length);mask++){
            const union=new Set();let used=0;
            for(let t=0;t<tables.length;t++)if(mask&(1<<t)){
                used++;for(const k of tables[t].addresses)if(eligible.has(k[0]))union.add(k[0]);
            }
            max=Math.max(max,31*union.size-34*used);
        }
        eq(out.footprint.lookupBytesSaved,max,"Exhaustive size oracle");
        const noLookups=compile({...topology,lookupStrategy:"none",recentBlockhash:life});
        eq(noLookups.transactionBytes.length-out.transactionBytes.length,max,"Actual serialized saving");
        const parsed=inspect(out.messageBytes,0,tables);
        const view = api.inspectArtemisLegacyTransaction(out.transactionBytes);
        const resolved = view.resolveAccounts(tables);
        eq(resolved.length,parsed.keys.length,"Resolved account count");
        for(let i=0;i<resolved.length;i++)same(resolved[i],parsed.keys[i],"Resolved key order");
        same(view.getInstruction(0).accountIndexes,parsed.ix[0].accounts,"Indexed accounts");
        same(view.getInstruction(0).data,ins[0].data,"Indexed data");
        eq(parsed.signers,1+metas.filter(m=>m.isSigner).length,"Header signers");
        eq(parsed.keys.length,14,"Total account count");
        eq(new Set(parsed.keys.map(k=>k[0])).size,14,"No duplicate resolved keys");
        same(parsed.block,life,"Lifetime");
        eq(parsed.keys[parsed.ix[0].program][0],0,"Program key static");
        for(let i=0;i<metas.length;i++)same(parsed.keys[parsed.ix[0].accounts[i]],metas[i].publicKey,"Compiled account mapping");
        same(parsed.ix[0].data,ins[0].data,"Instruction data");
        same(prepare(topology).materialize(life).transactionBytes,out.transactionBytes,"Prepared bytes");
        cases++;
    }
    // The covering table dominates all twelve subsets, including high ordinals.
    const largeKeys=Array.from({length:48},(_,i)=>key(i+20));
    const many={version:0,feePayer:key(1),instructions:[{programId:key(0),accounts:largeKeys.map(k=>meta(k)),data:new Uint8Array()}],
        lookupTables:[{accountKey:key(99),addresses:largeKeys},...Array.from({length:12},(_,i)=>({accountKey:key(100+i),addresses:largeKeys.slice(i*3,i*3+3)}))]};
    const large=prepare(many).measure();
    eq(large.lookupSelection,"exact","Dominated subsets");
    eq(large.loadedReadonly,48,"Upper mask word");
    eq(large.lookupBytesSaved,31*48-34,"Upper word saving");
    return {randomized:cases,referenceVector:true,exactVsGreedy:true,mutationIsolation:true,boundary:true};
}

test("legacy/V0 wire fixtures, exact lookup cost oracle and snapshot safety", () => {
    assert.deepEqual(legacyContracts(api), {randomized:2000,referenceVector:true,exactVsGreedy:true,mutationIsolation:true,boundary:true});
});

test("V0 optimizes independent lookup components across both mask words", () => {
    const key = i => new Uint8Array(32).fill(i);
    const keys = Array.from({ length: 50 }, (_, i) => key(i + 2));
    const lookupTables = [];
    for (let i = 0; i < keys.length; i += 10) {
        const part = keys.slice(i, i + 10);
        // Greedy takes the six-key table and stops: each smaller one adds a single key.
        for (const indexes of [[0,1,2,3,4,5], [0,1,2,6], [3,4,5,7]]) {
            lookupTables.push({ accountKey: key(80 + lookupTables.length), addresses: indexes.map(j => part[j]) });
        }
    }
    const input = {
        version: 0, feePayer: key(0), recentBlockhash: key(9), lookupTables,
        instructions: [{ programId: key(1), data: new Uint8Array(300),
            accounts: keys.map(publicKey => ({ publicKey, isSigner: false, isWritable: true })) }]
    };
    const exact = api.compileArtemisLegacy(input);
    assert.equal(exact.footprint.lookupSelection, "exact");
    assert.equal(exact.footprint.lookupBytesSaved, 5 * 180);
    assert.equal(exact.footprint.lookupTables, 10);
    const small = { ...input, instructions: [{ ...input.instructions[0], data: new Uint8Array() }] };
    const greedy = api.prepareArtemisLegacy({ ...small, lookupStrategy: "greedy" }).measure();
    assert.equal(greedy.transactionBytes - api.prepareArtemisLegacy(small).measure().transactionBytes, 140);
    assert.throws(() => api.compileArtemisLegacy({ ...input, lookupStrategy: "greedy" }), /byte limit/);
    const connected = Array.from({ length: 13 }, (_, i) => ({
        accountKey: key(100 + i), addresses: [keys[i], keys[(i + 1) % 13]]
    }));
    const ix = { ...input.instructions[0], data: new Uint8Array(), accounts: input.instructions[0].accounts.slice(0, 13) };
    const bounded = api.prepareArtemisLegacy({ ...input, instructions: [ix], lookupTables: connected });
    assert.equal(bounded.measure().lookupSelection, "greedy");
});

test("legacy and V0 inspection owns its packet and rejects invalid framing", () => {
    const key = n => new Uint8Array(32).fill(n);
    const inspect = api.inspectArtemisLegacyTransaction;
    const accounts = [2, 3].map(i => ({ publicKey: key(i), isSigner: false, isWritable: i === 2 }));
    const tables = [{ accountKey: key(90), addresses: [key(1), key(2), key(3)] }];
    for (const version of ["legacy", 0]) {
        const compiled = api.compileArtemisLegacy({
            version, feePayer: key(1), recentBlockhash: key(5), lookupTables: version === 0 ? tables : [],
            instructions: [
                { programId: key(4), accounts: [], data: new Uint8Array() },
                { programId: key(4), accounts: Array(128).fill(accounts[0]).concat(accounts[1]), data: new Uint8Array(128).fill(37) }
            ]
        });
        compiled.signatureBytes.fill(14);
        const wire = compiled.transactionBytes;
        const window = Buffer.alloc(wire.length + 4).subarray(2, -2);
        window.set(wire);
        const view = inspect(window);
        window.fill(0);
        assert.deepEqual(view.getTransactionBytes(), wire);
        assert.equal(view.hasSignature(0), true);
        assert.equal(view.isSigner(0), true);
        assert.equal(view.isWritable(0), true);
        assert.deepEqual(view.getInstruction(0).data, new Uint8Array());
        assert.equal(view.getInstruction(1).accountIndexes.length, 129);
        assert.deepEqual(view.getInstruction(1).data, new Uint8Array(128).fill(37));
        const keys = view.resolveAccounts(tables);
        keys[0].fill(99);
        assert.deepEqual(view.getAccount(0), key(1));
        view.getLifetime().fill(9);
        view.getMessageBytes().fill(9);
        view.getSignature(0).fill(9);
        view.getInstruction(1).data.fill(9);
        assert.deepEqual(view.getTransactionBytes(), wire);
        for (const index of [-1, 0.5, 9]) {
            for (const fn of [view.getAccount, view.getLookup, view.getSignature, view.getInstruction, view.isSigner, view.isWritable]) {
                assert.throws(() => fn(index), RangeError);
            }
        }
        if (version === 0) {
            assert.throws(() => view.getAccount(2), RangeError);
            assert.throws(() => view.resolveAccounts(), /Missing/);
            assert.throws(() => view.resolveAccounts([{ ...tables[0], addresses: [key(0)] }]), /address/);
            assert.throws(() => view.resolveAccounts([{ ...tables[0], addresses: [key(0), key(1), key(2)] }]), /Duplicate/);
            view.getLookup(0).writableIndexes.fill(0);
            assert.deepEqual(view.getLookup(0).writableIndexes, Uint8Array.of(1));
            assert.deepEqual(view.getLookup(0).readonlyIndexes, Uint8Array.of(2));
            keys[2].fill(77);
            assert.deepEqual(tables[0].addresses[1], key(2));
        }
        for (let i = 0; i < wire.length; i++) assert.throws(() => inspect(wire.subarray(0, i)), RangeError);
        assert.throws(() => inspect(Uint8Array.of(...wire, 0)), /Trailing/);
        assert.throws(() => inspect(Uint8Array.of(129, 0, ...wire.slice(1))), /compact/);
        assert.throws(() => inspect(wire, { ...api.LEGACY_WIRE_LIMITS, maxAccounts: 3 }), RangeError);
        assert.throws(() => inspect(wire, { ...api.LEGACY_WIRE_LIMITS, maxInstructions: 1 }), RangeError);
        const header = 65 + (version === 0 ? 1 : 0);
        const first = header + 4 + 32 * view.footprint.staticAccounts + 32 + 1;
        for (const [i, value] of [[65, 129], [header, 2], [header + 1, 1], [first, 0], [first + 6, 4]]) {
            const copy = wire.slice();
            copy[i] = value;
            assert.throws(() => inspect(copy), RangeError);
        }
    }
});

test("greedy lookup selection keeps only tables that load two accounts of their own", () => {
    const { selectArtemisLookupCoverage: select, prepareArtemisLegacy: prepare, inspectArtemisLegacyTransaction: inspect } = api;
    const pop = n => { let c = 0; for (n >>>= 0; n; n &= n - 1) c++; return c; };
    function audit(candidates, strategy) {
        const result = select(candidates, strategy);
        let lo = 0, hi = 0;
        for (const table of result.tables) {
            let otherLo = 0, otherHi = 0;
            for (const other of result.tables) if (other !== table) { otherLo |= other.lo; otherHi |= other.hi; }
            assert.ok(pop(table.lo & ~otherLo) + pop(table.hi & ~otherHi) >= 2);
            assert.ok(candidates.includes(table));
            lo |= table.lo; hi |= table.hi;
        }
        assert.equal(result.saved, 31 * (pop(lo) + pop(hi)) - 34 * result.tables.length);
        return result;
    }
    // Twenty-one overlapping tables. Greedy first picks a table that later
    // picks cover completely; it used to stay selected and load nothing.
    const masks = [[0,160],[1342177280,34],[6,37748736],[0,328],[5,20971520],[-2021654528,0],[21757952,0],
        [-1451229184,0],[0,31719424],[0,529408],[0,384],[25165824,0],[0,161024],[589824,0],[805306368,7],[0,65],
        [0,16448],[0,72],[0,2368],[1207959552,24],[1811939328,6]].map(([lo, hi]) => ({ lo, hi }));
    const pinned = audit(masks, "auto");
    assert.equal(pinned.mode, "greedy");
    assert.ok(pinned.saved >= 779);
    assert.deepEqual(select(masks, "none"), { tables: [], mode: "none", saved: 0 });
    assert.throws(() => select([{ lo: 1.5, hi: 0 }]), RangeError);
    assert.throws(() => select(masks, "best"), RangeError);

    let seed = 99;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const key = n => { const k = new Uint8Array(32); k[0] = n >> 8; k[1] = n & 255; k[31] = 9; return k; };
    for (let round = 0; round < 400; round++) {
        const accounts = 12 + Math.floor(random() * 50), candidates = [], lookupTables = [];
        for (let t = 13 + Math.floor(random() * 12); t > 0; t--) {
            const base = Math.floor(random() * accounts), addresses = [];
            let lo = 0, hi = 0;
            for (let j = 2 + Math.floor(random() * 7); j > 0; j--) {
                const o = (base + Math.floor(random() * 10)) % accounts;
                addresses.push(key(100 + o));
                if (o < 32) lo |= 1 << o; else hi |= 1 << (o - 32);
            }
            candidates.push({ lo, hi });
            lookupTables.push({ accountKey: key(5000 + t), addresses });
        }
        audit(candidates, "auto");
        audit(candidates, "greedy");
        // The compiler agrees with the selection it was given, or reports only a size limit.
        const metas = Array.from({ length: accounts }, (_, i) => ({ publicKey: key(100 + i), isSigner: false, isWritable: i % 2 === 0 }));
        const input = { version: 0, feePayer: key(1), lookupTables, instructions: [{ programId: key(2), accounts: metas, data: new Uint8Array(1) }] };
        let plan;
        try { plan = prepare(input); } catch (error) { assert.match(error.message, /byte limit/); continue; }
        const packet = plan.materialize(key(3));
        const view = inspect(packet.transactionBytes);
        assert.equal(view.footprint.lookupTables, packet.footprint.lookupTables);
        assert.equal(view.resolveAccounts(lookupTables).length, accounts + 2);
    }
});

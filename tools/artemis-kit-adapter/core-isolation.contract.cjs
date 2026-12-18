"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { stage, stageCore } = require("./stage.cjs");

test("core has no peers or upstream declarations and shares the adapter's exact source", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),"artemis-core-"));
    try {
        const dest = path.join(dir,"core"), adapter = path.join(dir,"adapter");
        const manifest = stageCore(dest);
        stage(adapter);
        assert.equal(manifest.name,"@selenus/artemis-core");
        assert.equal(manifest.private,true);
        for(const field of ["dependencies","optionalDependencies","peerDependencies","peerDependenciesMeta"]) assert.deepEqual(manifest[field]||{},{});
        for(const name of ["address","legacy","v1","rpc","json","binary","text","realtime","transaction","resources","offchain","introspection","lookup-tables","amounts","reactive","typed-signers","webcrypto","errors","client","accounts","sysvars","promises","functional"]){
            for(const ext of [".cjs",".mjs",".d.cts",".d.mts"]){
                const core = fs.readFileSync(path.join(dest,name+ext),"utf8");
                assert.equal(core,fs.readFileSync(path.join(adapter,name+ext),"utf8"));
                assert.doesNotMatch(core,/(?:from\s*|require\s*\(\s*|import\s*\(\s*)["']@solana\//);
            }
            const cjs = require(path.join(dest,name+".cjs"));
            const esm = await import(pathToFileURL(path.join(dest,name+".mjs")).href);
            assert.deepEqual(Object.keys(cjs).sort(),Object.keys(esm).sort());
        }
        for(const ext of [".cjs",".mjs"]){
            const core = ext===".cjs"?require(path.join(dest,"index"+ext)):await import(pathToFileURL(path.join(dest,"index"+ext)).href);
            assert.equal(typeof core.createArtemisSubscriptionSession,"function");
            assert.equal(typeof core.createArtemisSubscriptionPool,"function");
            assert.equal(typeof core.watchArtemisFinalizedAccount,"function");
            const text=core.createArtemisTextCodec("base64url");
            assert.equal(text.decode(text.encode("_w")),"_w");
            const field=core.compileArtemisLayout("u64");
            assert.equal(field.decode(field.encode(18446744073709551615n)),18446744073709551615n);
            const key=core.decodeArtemisAddress("1".repeat(32));
            assert.equal(core.encodeArtemisAddress(key),"1".repeat(32));
            const payer=new Uint8Array(32).fill(1);
            const plan=core.prepareArtemisLegacy({version:"legacy",feePayer:payer,instructions:[]});
            assert.equal(plan.materialize(key).transactionBytes.length,134);
            const v1=core.prepareArtemisV1({feePayer:payer,instructions:[]});
            assert.equal(v1.materialize(key).transactionBytes.length,138);
            // A surface built on sibling surfaces loads them from the same package.
            const message={version:0,feePayer:{address:"1".repeat(32)},instructions:[]};
            assert.equal(core.compileArtemisKitTransaction(message).messageBytes.length,core.measureArtemisKitTransaction(message).messageBytes);
            assert.equal(typeof core.selectArtemisLookupCoverage,"function");
            assert.equal(core.createArtemisRpcTransport,core.createArtemisKitRpcTransport);
            const transport=core.createArtemisRpcTransport({request:async()=> '{"jsonrpc":"2.0","id":"x","result":18446744073709551615}'},core.artemisRpcJsonCodec);
            assert.equal((await transport({payload:{jsonrpc:"2.0",id:"x",method:"getSlot",params:[]}})).result,18446744073709551615n);
        }
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

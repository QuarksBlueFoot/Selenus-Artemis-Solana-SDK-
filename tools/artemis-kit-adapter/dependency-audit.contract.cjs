"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { audit, reachable } = require("./dependency-audit.cjs");

test("pinned declared dependency closure and root-only replacement scenario",()=>{
    const x=audit();
    assert.equal(x.root.direct,27);
    assert.equal(x.root.reachable.solanaPackages,43);
    assert.deepEqual(x.root.reachable.externalBoundary,["chalk","commander","undici-types","ws"]);
    assert.equal(x.root.workspaceEdges,229);
    assert.equal(x.rootOnlyWhatIf.reachable.solanaPackages,41);
    assert.equal(x.rootOnlyWhatIf.reachable.artemisPackages,1);
    assert.deepEqual(x.rootOnlyWhatIf.noLongerReachable,["@solana/codecs","@solana/options"]);
    assert.equal(x.rootOnlyWhatIf.stillReachable.length,5);
    assert.equal(new Set(x.families.flatMap(f=>f.targets)).size,42);
    assert.throws(()=>reachable(["@solana/missing"],{}),/Missing manifest/);
});

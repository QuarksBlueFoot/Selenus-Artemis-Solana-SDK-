"use strict";

const fs = require("node:fs");
const path = require("node:path");
const snapshot = require("./kit-8.6.0-graph.json");
const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
const kit = name => "@solana/" + name;
const replacement = "@selenus/artemis-core";

function reachable(roots, graph) {
    const seen = new Set(), queue = [...roots];
    while(queue.length) {
        const name = queue.pop();
        if(seen.has(name)) continue;
        seen.add(name);
        if(name.startsWith("@solana/")&&!own(graph,name)) throw new Error("Missing manifest: "+name);
        for(const child of graph[name]||[]) queue.push(child);
    }
    return [...seen].sort();
}
function counts(names) {
    return {
        solanaPackages: names.filter(n=>n.startsWith("@solana/")).length,
        artemisPackages: names.filter(n=>n.startsWith("@selenus/")).length,
        externalBoundary: names.filter(n=>!n.startsWith("@solana/")&&!n.startsWith("@selenus/"))
    };
}
function describe(name,graph) {
    const reach = reachable([name],graph);
    return {name,direct:graph[name].length,reachable:counts(reach)};
}
function verifyCheckout(root) {
    const changed = [];
    for(const [name,deps] of Object.entries(snapshot.packages)){
        const manifest=JSON.parse(fs.readFileSync(path.join(root,"packages",name.slice(8),"package.json"),"utf8"));
        const actual=Object.keys(manifest.dependencies||{}).sort();
        if(manifest.name!==name||manifest.version!==snapshot.version||JSON.stringify(actual)!==JSON.stringify(deps)) changed.push(name);
    }
    if(changed.length) throw new Error("Manifest drift: "+changed.join(", "));
}
function audit(graph=snapshot.packages) {
    const root = snapshot.root, baseline = reachable([root],graph);
    const direct = ["addresses","codecs","transactions","transaction-messages","rpc-spec-types","rpc"].map(kit);
    // A what-if analysis of root entrypoint imports only. No implementation
    // or public API compatibility is asserted for the hypothetical rewrite.
    const rootRewrite = {...graph,[root]:graph[root].filter(n=>!direct.includes(n)).concat(replacement),[replacement]:[]};
    const rootReach = reachable([root],rootRewrite);
    const families = [
        {name:"Address and wire",targets:["addresses","transaction-messages","transactions"]},
        {name:"Codec family",targets:["codecs","codecs-core","codecs-data-structures","codecs-numbers","codecs-strings","fixed-points","options"]},
        {name:"RPC family",targets:["rpc","rpc-spec","rpc-spec-types","rpc-api","rpc-types","rpc-parsed-types","rpc-transformers","rpc-transport-http","fast-stable-stringify"]},
        {name:"Realtime and confirmation",targets:["rpc-subscriptions","rpc-subscriptions-spec","rpc-subscriptions-api","rpc-subscriptions-channel-websocket","subscribable","transaction-confirmation"]},
        {name:"Signing and planning",targets:["keys","signers","offchain-messages","instruction-plans"]},
        {name:"Shared compatibility and client services",targets:["accounts","assertions","errors","functional","instructions","nominal-types","programs","promises","sysvars","transaction-introspection","plugin-core","plugin-interfaces","program-client-core"]}
    ];
    const targetsCovered=new Set(families.flatMap(f=>f.targets.map(kit)));
    for(const n of baseline.filter(n=>n.startsWith("@solana/")&&n!==root)){
        if(!targetsCovered.has(n)) throw new Error("Unclassified upstream surface: "+n);
    }
    return {
        upstream:snapshot.upstream,version:snapshot.version,commit:snapshot.commit,scope:snapshot.scope,
        root:{name:root,direct:graph[root].length,reachable:counts(baseline),workspaceEdges:Object.values(graph).reduce((n,a)=>n+a.length,0)},
        surfaces:["addresses","codecs","transaction-messages","transactions","rpc-spec-types","rpc-transport-http","rpc","rpc-subscriptions","signers"].map(n=>describe(kit(n),graph)),
        rootOnlyWhatIf:{targets:direct,reachable:counts(rootReach),stillReachable:direct.filter(n=>rootReach.includes(n)),noLongerReachable:baseline.filter(n=>!rootReach.includes(n))},
        families:families.map(f=>({...f,targets:f.targets.map(kit)}))
    };
}
if(require.main===module) {
    if(process.argv[2]==="--kit-root"){
        if(!process.argv[3])throw new Error("Expected a local Kit source checkout");
        verifyCheckout(process.argv[3]);
    }else if(process.argv.length>2)throw new Error("Expected --kit-root <checkout>");
    console.log(JSON.stringify(audit(),null,2));
}
module.exports={audit,reachable,verifyCheckout};

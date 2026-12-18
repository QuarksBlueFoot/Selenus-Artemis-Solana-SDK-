#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mode="${1:-full}"
if [[ "$mode" != full && "$mode" != --offline ]]; then
  echo "Usage: $0 [--offline]" >&2
  exit 2
fi
# Each test file runs in its own process, with a collector to call, so that a
# test can read on the heap what a call keeps. A machine short of memory can
# lower how many run at once with ARTEMIS_TEST_CONCURRENCY.
node --expose-gc --test ${ARTEMIS_TEST_CONCURRENCY:+--test-concurrency="$ARTEMIS_TEST_CONCURRENCY"} \
  advanced/artemis-react-native/tests/kit.contract.cjs \
  advanced/artemis-react-native/tests/sending.contract.cjs \
  advanced/artemis-react-native/tests/kit-isolation.contract.cjs \
  advanced/artemis-react-native/tests/raw-rpc.contract.cjs \
  tools/artemis-kit-adapter/rpc.test.cjs \
  tools/artemis-kit-adapter/rpc-json.test.cjs \
  tools/artemis-kit-adapter/codec.test.cjs \
  tools/artemis-kit-adapter/rpc-http.test.cjs \
  tools/artemis-kit-adapter/rpc-api.contract.cjs \
  tools/artemis-kit-adapter/accounts.contract.cjs \
  tools/artemis-kit-adapter/sysvars.contract.cjs \
  tools/artemis-kit-adapter/promises.contract.cjs \
  tools/artemis-kit-adapter/programs.contract.cjs \
  tools/artemis-kit-adapter/codama.contract.cjs \
  tools/artemis-kit-adapter/solana-programs.contract.cjs \
  tools/artemis-kit-adapter/plans.contract.cjs \
  tools/artemis-kit-adapter/resources.contract.cjs \
  tools/artemis-kit-adapter/offchain.contract.cjs \
  tools/artemis-kit-adapter/introspection.contract.cjs \
  tools/artemis-kit-adapter/lookup-tables.contract.cjs \
  tools/artemis-kit-adapter/amounts.contract.cjs \
  tools/artemis-kit-adapter/reactive.contract.cjs \
  tools/artemis-kit-adapter/typed-signers.contract.cjs \
  tools/artemis-kit-adapter/typed-signers-host.contract.cjs \
  tools/artemis-kit-adapter/confirmation.contract.cjs \
  tools/artemis-kit-adapter/v1.contract.cjs \
  tools/artemis-kit-adapter/v1-prepared.contract.cjs \
  tools/artemis-kit-adapter/v1-budget.contract.cjs \
  tools/artemis-kit-adapter/v1-inspect.contract.cjs \
  tools/artemis-kit-adapter/v1-capability.contract.cjs \
  tools/artemis-kit-adapter/address.contract.cjs \
  tools/artemis-kit-adapter/key-pool.contract.cjs \
  tools/artemis-kit-adapter/keys.contract.cjs \
  tools/artemis-kit-adapter/keys-engine.contract.cjs \
  tools/artemis-kit-adapter/webcrypto.contract.cjs \
  tools/artemis-kit-adapter/webcrypto-host.contract.cjs \
  tools/artemis-kit-adapter/errors.contract.cjs \
  tools/artemis-kit-adapter/client.contract.cjs \
  tools/artemis-kit-adapter/key-files.contract.cjs \
  tools/artemis-kit-adapter/signers.contract.cjs \
  tools/artemis-kit-adapter/legacy.contract.cjs \
  tools/artemis-kit-adapter/kit-transaction.contract.cjs \
  tools/artemis-kit-adapter/core-isolation.contract.cjs \
  tools/artemis-kit-adapter/dependency-audit.contract.cjs \
  tools/artemis-kit-adapter/binary.contract.cjs \
  tools/artemis-kit-adapter/text.contract.cjs \
  tools/artemis-kit-adapter/text-runtime.contract.cjs \
  tools/artemis-kit-adapter/binary-dependent.contract.cjs \
  tools/artemis-kit-adapter/binary-collections.contract.cjs \
  tools/artemis-kit-adapter/binary-bits.contract.cjs \
  tools/artemis-kit-adapter/binary-forms.contract.cjs \
  tools/artemis-kit-adapter/realtime.contract.cjs

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
node tools/artemis-kit-adapter/stage.cjs "$work/adapter"
npm pack --dry-run "$work/adapter"
tarball="$(npm pack --silent --pack-destination "$work" "$work/adapter")"
mkdir -p "$work/consumer"
printf '{"name":"artemis-local-consumer","version":"1.0.0","private":true}\n' > "$work/consumer/package.json"
(
  cd "$work/consumer"
  npm install --offline --ignore-scripts --no-audit --no-fund "$work/$tarball"
  node -e 'const fs=require("node:fs");const assert=require("node:assert/strict");assert.deepEqual(fs.readdirSync("node_modules").filter(x=>!x.startsWith(".")),["@selenus"]);assert.equal(typeof require("@selenus/artemis-kit-adapter").createArtemisKitPartialSigner,"function")'
  node --input-type=module -e 'import { createArtemisKitSendingSigner } from "@selenus/artemis-kit-adapter";import { createArtemisKitRpcTransport, createArtemisFetchRpcHost } from "@selenus/artemis-kit-adapter/rpc";if(typeof createArtemisKitSendingSigner!=="function"||typeof createArtemisKitRpcTransport!=="function"||typeof createArtemisFetchRpcHost!=="function")process.exit(1)'
  node -e 'if(typeof require("@selenus/artemis-kit-adapter/rpc").createArtemisKitRpcTransport!=="function"||typeof require("@selenus/artemis-kit-adapter/rpc").createArtemisFetchRpcHost!=="function")process.exit(1);if(require("@selenus/artemis-kit-adapter/json").parseArtemisRpcJson("18446744073709551615")!==18446744073709551615n)process.exit(1)'
  node -e 'const a=require("@selenus/artemis-kit-adapter/address");if(a.encodeArtemisAddress(new Uint8Array(32))!=="1".repeat(32))process.exit(1)'
  node --input-type=module -e 'import { decodeArtemisAddress } from "@selenus/artemis-kit-adapter/address";if(decodeArtemisAddress("1".repeat(32)).length!==32)process.exit(1)'
  node -e 'const v=require("@selenus/artemis-kit-adapter/legacy");if(typeof v.prepareArtemisLegacy!=="function")process.exit(1)'
  node --input-type=module -e 'import { compileArtemisLegacy } from "@selenus/artemis-kit-adapter/legacy";if(typeof compileArtemisLegacy!=="function")process.exit(1)'
  node -e 'const t=require("@selenus/artemis-kit-adapter/transaction");const m={version:"legacy",feePayer:{address:"1".repeat(32)},instructions:[]};if(t.encodeArtemisKitTransaction(t.compileArtemisKitTransaction(m)).length!==134)process.exit(1)'
  node --input-type=module -e 'import { compileArtemisKitTransaction, measureArtemisKitTransaction } from "@selenus/artemis-kit-adapter/transaction";const m={version:1,feePayer:{address:"1".repeat(32)},instructions:[]};if(compileArtemisKitTransaction(m).messageBytes.length!==measureArtemisKitTransaction(m).messageBytes)process.exit(1)'
  node -e 'const v=require("@selenus/artemis-kit-adapter/v1");if(typeof v.compileArtemisV1!=="function"||typeof v.prepareArtemisV1!=="function"||typeof v.prepareArtemisV1WithBudget!=="function")process.exit(1)'
  node --input-type=module -e 'import { measureArtemisV1, prepareArtemisV1, prepareArtemisV1WithBudget } from "@selenus/artemis-kit-adapter/v1";if(typeof measureArtemisV1!=="function"||typeof prepareArtemisV1!=="function"||typeof prepareArtemisV1WithBudget!=="function")process.exit(1)'
  node -e 'const k=require("@selenus/artemis-kit-adapter/keys");if(k.createArtemisKeyPair(new Uint8Array(32)).address!=="4zvwRjXUKGfvwnParsHAS3HuSVzV5cA4McphgmoCtajS")process.exit(1)'
  node -e 'const { createArtemisSubtleCrypto }=require("@selenus/artemis-kit-adapter/webcrypto");const s=createArtemisSubtleCrypto();(async()=>{const d=new Uint8Array(48);d.set([48,46,2,1,0,48,5,6,3,43,101,112,4,34,4,32]);const k=await s.importKey("pkcs8",d,"Ed25519",true,["sign"]);const j=await s.exportKey("jwk",k);if(j.x!=="O2onvM62pC1io6jQKm8Nc2UyFXcd4kOmOsBIoYtZ2ik"||(await s.sign("Ed25519",k,new Uint8Array(1))).byteLength!==64)process.exit(1)})()'
  node -e 'const e=require("@selenus/artemis-kit-adapter/errors");const failed=e.artemisErrorFromJsonRpcError({code:-32002,message:"Transaction simulation failed",data:{err:{InstructionError:[1,{Custom:6001}]},logs:[]}});const cause=e.unwrapArtemisSimulationError(failed);if(!e.isArtemisSolanaError(cause,e.ARTEMIS_SOLANA_ERROR_CODES.INSTRUCTION_ERROR__CUSTOM)||cause.context.code!==6001||cause.message!=="Instruction error: custom (code: 6001 (0x1771), index: 1) [#4615026]"||e.artemisErrorFromJsonRpcError({code:-32429,message:"rate limited"}).context.__serverMessage!=="rate limited")process.exit(1)'
  node --input-type=module -e 'import { createArtemisClient, extendArtemisClient, withArtemisCleanup, buildArtemisClient, createArtemisRpcInterfaces } from "@selenus/artemis-kit-adapter/client";let asked=0;const rpc={getMinimumBalanceForRentExemption:s=>({send:async()=>{asked++;return 6960n*(128n+s)}}),getMultipleAccounts:a=>({send:async()=>({context:{slot:1n},value:a.map(()=>null)})})};const log=[];const client=createArtemisClient({rpc}).use(v=>withArtemisCleanup(extendArtemisClient(v,createArtemisRpcInterfaces(v.rpc)),()=>log.push("closed")));for(const n of [165,82,200,0,3762])if(await client.getMinimumBalance(n)!==6960n*BigInt(128+n))process.exit(1);client[Symbol.dispose]();try{buildArtemisClient([v=>withArtemisCleanup(v,()=>log.push("undone")),()=>{throw new Error("no")}])}catch{}if(asked!==2||log.join()!=="closed,undone"||(await client.fetchAccounts(["1".repeat(32)]))[0].exists!==false)process.exit(1)'
  node -e 'const fs=require("node:fs"),os=require("node:os"),path=require("node:path");const { writeArtemisKeyFile, readArtemisKeyFile }=require("@selenus/artemis-kit-adapter/key-files");const { createArtemisKeyPair }=require("@selenus/artemis-kit-adapter/keys");const dir=fs.mkdtempSync(path.join(os.tmpdir(),"artemis-key-file-"));const pair=createArtemisKeyPair(new Uint8Array(32).fill(1),{extractable:true});const file=path.join(dir,"id.json");(async()=>{const written=await writeArtemisKeyFile(file,pair);const again=await writeArtemisKeyFile(file,pair).then(()=>null,e=>e.code);const read=await readArtemisKeyFile(file);if(written.address!==pair.address||again!=="EEXIST"||read.address!==pair.address||fs.readFileSync(file,"utf8")!==JSON.stringify(Array.from(pair.secretKey())))process.exitCode=1})().catch(()=>{process.exitCode=1}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}))'
  node --input-type=module -e 'import { createArtemisKeyPairSigner, signArtemisKitTransactionMessage, verifyArtemisKitTransaction } from "@selenus/artemis-kit-adapter/signers";const payer=createArtemisKeyPairSigner(new Uint8Array(32));const signed=await signArtemisKitTransactionMessage({version:0,feePayer:payer,instructions:[]});if(!verifyArtemisKitTransaction(signed).valid)process.exit(1)'
  node -e 'const { createArtemisRpc }=require("@selenus/artemis-kit-adapter/rpc-api");const rpc=createArtemisRpc({request:async body=>JSON.stringify({jsonrpc:"2.0",id:JSON.parse(body).id,result:{context:{slot:5},value:18446744073709551615n.toString()}}).replace(/"(\d{20})"/,"$1")});rpc.getBalance("1".repeat(32)).send().then(r=>{if(r.value!==18446744073709551615n||r.context.slot!==5n)process.exit(1)})'
  node --input-type=module -e 'import { artemisAccountFilters } from "@selenus/artemis-kit-adapter/accounts";import { compileArtemisLayout } from "@selenus/artemis-kit-adapter/binary";const filters=artemisAccountFilters(compileArtemisLayout({kind:"struct",fields:[["owner","address"],["amount","u64"]]}),{amount:1n});if(filters.length!==2||filters[0].dataSize!==40n||filters[1].memcmp.offset!==32n||filters[1].memcmp.bytes!=="AQAAAAAAAAA=")process.exit(1)'
  node --input-type=module -e 'import { stringifyArtemisRpcJson } from "@selenus/artemis-kit-adapter/json";if(stringifyArtemisRpcJson(18446744073709551615n)!=="18446744073709551615")process.exit(1)'
  node -e 'const { planArtemisTransactions, flattenArtemisPlan }=require("@selenus/artemis-kit-adapter/plans");const step=i=>({programAddress:"1".repeat(32),accounts:[],data:new Uint8Array(400).fill(i)});const plan=planArtemisTransactions([step(1),step(2),step(3),step(4)],{createTransactionMessage:()=>({version:"legacy",feePayer:{address:"1".repeat(31)+"2"},instructions:[]})});if(plan.kind!=="sequential"||flattenArtemisPlan(plan).map(p=>p.message.instructions.length).join()!=="2,2")process.exit(1)'
  node --input-type=module -e 'import { createArtemisTransactionPlanner, createArtemisTransactionPlanExecutor, artemisParallelPlan } from "@selenus/artemis-kit-adapter/plans";import { createArtemisKitTransactionMeter } from "@selenus/artemis-kit-adapter/transaction";const head={version:0,feePayer:{address:"1".repeat(31)+"2"},instructions:[]};const step=i=>({programAddress:"1".repeat(32),accounts:[],data:new Uint8Array(400).fill(i)});const plan=await createArtemisTransactionPlanner({createTransactionMessage:()=>head})(artemisParallelPlan([step(1),step(2),step(3)]));const sent=[];const result=await createArtemisTransactionPlanExecutor({maxConcurrency:1,executeTransactionMessage:async(c,m)=>{sent.push(m.instructions.length);return{signature:"s"+sent.length}}})(plan);const meter=createArtemisKitTransactionMeter(head);if(result.kind!=="parallel"||sent.join()!=="2,1"||result.plans[1].context.signature!=="s2"||!meter.append(step(1),1232)||!meter.append(step(2),1232)||meter.append(step(3),1232)||meter.refusal!=="bytes")process.exit(1)'
  node -e 'const { readArtemisTransaction, nestArtemisInstructions, parseArtemisInstructions }=require("@selenus/artemis-kit-adapter/introspection");const { artemisSystemProgram }=require("@selenus/artemis-kit-adapter/solana-programs");const { compileArtemisKitTransaction, encodeArtemisKitTransaction }=require("@selenus/artemis-kit-adapter/transaction");const payer={address:"1".repeat(31)+"2",signTransactions:async()=>[]};const system=artemisSystemProgram();const wire=encodeArtemisKitTransaction(compileArtemisKitTransaction({version:0,feePayer:payer,lifetimeConstraint:{blockhash:"1".repeat(31)+"4",lastValidBlockHeight:9n},instructions:[system.instructions.transferSol({source:payer,destination:"1".repeat(31)+"3",amount:5})]}));const reading=readArtemisTransaction(wire,{meta:{innerInstructions:[{index:0,instructions:[{programIdIndex:2,accounts:[0,1],data:"3Bxs422ZxaDKgeiB",stackHeight:2}]}]}});const named=parseArtemisInstructions(reading.instructions,[system]);const tree=nestArtemisInstructions(reading.instructions);if(reading.instructions.length!==2||named[0].parsed.data.amount!==5n||named[1].parsed.name!=="transferSol"||tree.length!==1||tree[0].calls[0].depth!==2)process.exit(1)'
  node -e 'const { fetchArtemisLookupTables, decodeArtemisLookupTable, decompileArtemisKitTransactionMessageFetchingLookupTables }=require("@selenus/artemis-kit-adapter/lookup-tables");const { compileArtemisKitTransaction, compressArtemisKitTransactionMessage }=require("@selenus/artemis-kit-adapter/transaction");const a=n=>"1".repeat(31)+n;const table=a("7"),held=[a("A"),a("B"),a("C"),a("D")];const rpc={getMultipleAccounts:addresses=>({send:async()=>({context:{slot:9n},value:addresses.map(()=>({owner:"AddressLookupTab1e1111111111111111111111111",data:{parsed:{type:"lookupTable",info:{addresses:held,deactivationSlot:"18446744073709551615",lastExtendedSlot:"9",lastExtendedSlotStartIndex:3}}}}))})})};(async()=>{const fetched=await fetchArtemisLookupTables(rpc,[table]);if(fetched.usableAddressesByLookupTableAddress[table].length!==3||fetched.addressesByLookupTableAddress[table].length!==4)process.exit(1);const message=compressArtemisKitTransactionMessage({version:0,feePayer:{address:a("2")},lifetimeConstraint:{blockhash:a("4"),lastValidBlockHeight:9n},instructions:[{programAddress:a("5"),accounts:held.map(address=>({address,role:1})),data:Uint8Array.of(1)}]},fetched.addressesByLookupTableAddress);const { messageBytes }=compileArtemisKitTransaction(message);const back=await decompileArtemisKitTransactionMessageFetchingLookupTables(messageBytes,rpc);if(back.instructions[0].accounts[3].lookupTableAddress!==table)process.exit(1);if(decodeArtemisLookupTable(Uint8Array.from({length:56},(_,i)=>i===0?1:0)).addresses.length!==0)process.exit(1)})().catch(error=>{console.error(error);process.exit(1)})'
  node -e 'const { artemisSol, artemisTokenAmounts, shareOfArtemisAmount, splitArtemisAmount, artemisAmountToString }=require("@selenus/artemis-kit-adapter/amounts");const usdc=artemisTokenAmounts(6);if(artemisSol("1.5").raw!==1500000000n||artemisAmountToString(shareOfArtemisAmount(usdc.parse("100"),9950n,10000n))!=="99.5"||splitArtemisAmount(artemisSol("1"),3)[0].raw!==333333334n)process.exit(1)'
  node -e 'const { createArtemisActionStore, selectArtemisStore }=require("@selenus/artemis-kit-adapter/reactive");const store=createArtemisActionStore(async(signal,n)=>n*2);const status=selectArtemisStore(store,s=>s.status);store.dispatchAsync(21).then(v=>{if(v!==42||status.getState()!=="success")process.exit(1)})'
  node -e 'const t=require("@selenus/artemis-kit-adapter/typed-signers");const { decodeArtemisAddress }=require("@selenus/artemis-kit-adapter/address");const payer=t.createArtemisMlDsaKeyPair(new Uint8Array(32).fill(1));const compiled=t.compileArtemisV2({feePayer:decodeArtemisAddress(payer.address),recentBlockhash:new Uint8Array(32).fill(7),instructions:[],typedSigners:[payer]});const signed=t.signArtemisV2Transaction(compiled.transactionBytes,[payer],{deterministic:true});if(signed[0]!==130||signed.length!==compiled.footprint.messageBytes+3734||!t.verifyArtemisV2Transaction(signed).valid)process.exit(1)'
  node -e 'const o=require("@selenus/artemis-kit-adapter/offchain");const { createArtemisKeyPair }=require("@selenus/artemis-kit-adapter/keys");const key=createArtemisKeyPair(new Uint8Array(32).fill(1));o.signArtemisOffchainMessage(o.artemisOffchainMessage("hello",{signatories:[key]})).then(envelope=>{const wire=o.encodeArtemisOffchainEnvelope(envelope);if(wire.length!==120||wire[65]!==255||!o.verifyArtemisOffchainEnvelope(o.decodeArtemisOffchainEnvelope(wire)).valid)process.exit(1)},()=>process.exit(1))'
  node -e 'const { createArtemisConfirmationTracker }=require("@selenus/artemis-kit-adapter/confirmation");const rpc={getSignatureStatuses:s=>({send:async()=>({context:{slot:9n},value:s.map(()=>({slot:7n,confirmations:null,err:null,confirmationStatus:"finalized"}))})})};createArtemisConfirmationTracker(rpc).confirm("signature").then(r=>{if(r.status!=="confirmed"||r.slot!==7n||r.confirmationStatus!=="finalized")process.exit(1)},()=>process.exit(1))'
  node --input-type=module -e 'import { createArtemisConfirmationTracker, createArtemisTransactionMessageSender, ArtemisConfirmationError } from "@selenus/artemis-kit-adapter/confirmation";import { createArtemisKeyPairSigner, signArtemisKitTransactionMessage } from "@selenus/artemis-kit-adapter/signers";import { createArtemisTransactionPlanExecutor } from "@selenus/artemis-kit-adapter/plans";const payer=createArtemisKeyPairSigner(new Uint8Array(32).fill(1));const sent=[];const rpc={getLatestBlockhash:()=>({send:async()=>({value:{blockhash:"1".repeat(32),lastValidBlockHeight:9n}})}),sendTransaction:w=>({send:async()=>{sent.push(w);return"s"}}),getSignatureStatuses:s=>({send:async()=>({context:{slot:9n},value:s.map(each=>sent.length&&each!=="unknown"?{slot:7n,confirmations:1n,err:null,confirmationStatus:"confirmed"}:null)})}),getEpochInfo:()=>({send:async()=>({absoluteSlot:9n,blockHeight:5n})})};const tracker=createArtemisConfirmationTracker(rpc,{pollIntervalMs:1});const execute=createArtemisTransactionMessageSender({rpc,tracker,signTransactionMessage:signArtemisKitTransactionMessage});const result=await createArtemisTransactionPlanExecutor({executeTransactionMessage:execute})({version:0,feePayer:payer,instructions:[]});if(result.status!=="successful"||result.context.slot!==7n||sent.length!==1||typeof result.context.signature!=="string")process.exit(1);const gone=await tracker.confirm("unknown",{timeoutMs:5}).catch(e=>e);if(!(gone instanceof ArtemisConfirmationError)||gone.reason!=="timeout")process.exit(1)'
  node -e 'const { artemisSystemProgram, artemisAssociatedTokenProgram }=require("@selenus/artemis-kit-adapter/solana-programs");const payer={address:"1".repeat(32),signTransactions:async()=>[]};const i=artemisSystemProgram().instructions.transferSol({source:payer,destination:"1".repeat(32),amount:5});if(i.data.length!==12||i.data[0]!==2||i.accounts[0].role!==3||artemisSystemProgram().parseInstruction(i).data.amount!==5n)process.exit(1);if(artemisAssociatedTokenProgram().pdas.associatedToken({owner:"1".repeat(32),tokenProgram:"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",mint:"So11111111111111111111111111111111111111112"})[0]!==artemisAssociatedTokenProgram().instructions.createAssociatedTokenIdempotent({payer,owner:"1".repeat(32),mint:"So11111111111111111111111111111111111111112"}).accounts[1].address)process.exit(1)'
  node --input-type=module -e 'import { defineArtemisProgram } from "@selenus/artemis-kit-adapter/programs";import { artemisProgramFromCodama } from "@selenus/artemis-kit-adapter/codama";const idl={kind:"rootNode",standard:"codama",version:"1.0.0",program:{kind:"programNode",name:"ping",publicKey:"1".repeat(32),instructions:[{kind:"instructionNode",name:"ping",accounts:[],arguments:[{kind:"instructionArgumentNode",name:"discriminator",type:{kind:"numberTypeNode",format:"u8",endian:"le"},defaultValue:{kind:"numberValueNode",number:9},defaultValueStrategy:"omitted"}],discriminators:[{kind:"fieldDiscriminatorNode",name:"discriminator",offset:0}]}]}};const read=artemisProgramFromCodama(idl),own=defineArtemisProgram({address:"1".repeat(32),instructions:{ping:{args:[{name:"discriminator",type:"u8",value:9}]}}});if(read.instructions.ping().data[0]!==9||own.identifyInstruction(read.instructions.ping())!=="ping")process.exit(1)'
  node -e 'const s=require("@selenus/artemis-kit-adapter/sysvars");const live=new Uint8Array([15,10,0,0,0,0,0,0,0,0,0,0,0,0,240,63,50]);const rent=s.artemisSysvarCodec("rent").decode(live);if(rent.lamportsPerByteYear!==2575n||s.artemisRentExemptMinimum(live,165)!==754475n||s.artemisEpochSchedule({slotsPerEpoch:432000,leaderScheduleSlotOffset:432000,warmup:false,firstNormalEpoch:0,firstNormalSlot:0}).getEpoch(534355293)!==1236n||s.artemisStakeActivation({stake:100n,activationEpoch:5n,deactivationEpoch:18446744073709551615n},{epoch:9n,history:[9n,8n,7n,6n,5n].map(epoch=>({epoch,stakeHistory:{effective:1000n,activating:1000n,deactivating:0n}}))}).effective!==30n)process.exit(1)'
  node --input-type=module -e 'import { artemisSafeRace, getArtemisAbortablePromise } from "@selenus/artemis-kit-adapter/promises";import { artemisPipe } from "@selenus/artemis-kit-adapter/functional";const c=new AbortController();const p=getArtemisAbortablePromise(new Promise(()=>{}),c.signal);c.abort("stop");if(await p.catch(e=>e)!=="stop"||await artemisSafeRace([Promise.resolve(1)])!==1||artemisPipe(2,n=>n*3,String)!=="6")process.exit(1)'
)
# The upstream-neutral core is installed into a separate, empty consumer.
node tools/artemis-kit-adapter/stage.cjs --core "$work/core"
core_tarball="$(npm pack --silent --pack-destination "$work" "$work/core")"
mkdir -p "$work/core-consumer"
printf '{"name":"artemis-core-consumer","version":"1.0.0","private":true}\n' > "$work/core-consumer/package.json"
cp tools/artemis-kit-adapter/core-consumer.ts "$work/core-consumer/consumer.mts"
cp tools/artemis-kit-adapter/core-consumer.ts "$work/core-consumer/consumer.cts"
(
  cd "$work/core-consumer"
  npm install --offline --ignore-scripts --no-audit --no-fund "$work/$core_tarball"
  node -e 'const fs=require("node:fs");const assert=require("node:assert/strict");assert.deepEqual(fs.readdirSync("node_modules").filter(x=>!x.startsWith(".")),["@selenus"]);assert.deepEqual(fs.readdirSync("node_modules/@selenus"),["artemis-core"]);const core=require("@selenus/artemis-core");assert.equal(core.encodeArtemisAddress(new Uint8Array(32)),"1".repeat(32))'
  node --input-type=module -e 'import { prepareArtemisLegacy } from "@selenus/artemis-core/legacy";import { createArtemisRpcTransport } from "@selenus/artemis-core/rpc";if(typeof prepareArtemisLegacy!=="function"||typeof createArtemisRpcTransport!=="function")process.exit(1)'
  node --input-type=module -e 'import { artemisTokenProgram, artemisComputeBudgetProgram } from "@selenus/artemis-core/solana-programs";import { artemisProgramDefinitionFromCodama } from "@selenus/artemis-core/codama";import { defineArtemisProgram } from "@selenus/artemis-core";const limit=artemisComputeBudgetProgram().instructions.setComputeUnitLimit({units:200000});if(limit.data.length!==5||"accounts" in limit||artemisTokenProgram().identifyAccount(new Uint8Array(82))!=="mint"||typeof artemisProgramDefinitionFromCodama!=="function"||typeof defineArtemisProgram!=="function")process.exit(1)'
  node --input-type=module -e 'import { planArtemisTransactions, artemisAtomicPlan, flattenArtemisPlan } from "@selenus/artemis-core/plans";import { artemisSystemProgram } from "@selenus/artemis-core";const payer={address:"1".repeat(31)+"2",signTransactions:async()=>[]};const transfer=n=>artemisSystemProgram().instructions.transferSol({source:payer,destination:"1".repeat(31)+"3",amount:n});const plan=planArtemisTransactions(artemisAtomicPlan([transfer(1),transfer(2)]),{createTransactionMessage:()=>({version:0,feePayer:payer,instructions:[]})});if(plan.kind!=="single"||flattenArtemisPlan(plan)[0].message.instructions.length!==2)process.exit(1)'
  node --input-type=module -e 'import { readArtemisTransaction, ArtemisIntrospectionError } from "@selenus/artemis-core/introspection";import { compileArtemisKitTransaction, encodeArtemisKitTransaction } from "@selenus/artemis-core";const wire=encodeArtemisKitTransaction(compileArtemisKitTransaction({version:1,feePayer:{address:"1".repeat(31)+"2"},lifetimeConstraint:{blockhash:"1".repeat(31)+"4",lastValidBlockHeight:9n},config:{computeUnitLimit:9000},instructions:[{programAddress:"1".repeat(31)+"5",data:Uint8Array.of(7)}]}));const reading=readArtemisTransaction(wire);let reason;try{readArtemisTransaction(wire.subarray(0,50))}catch(error){reason=error instanceof ArtemisIntrospectionError&&error.reason}if(reading.version!==1||reading.config.computeUnitLimit!==9000||reading.instructions[0].data[0]!==7||reading.instructions[0].trace.kind!=="outer"||reason!=="malformed")process.exit(1)'
  node --input-type=module -e 'import { fetchArtemisLookupTables, ArtemisLookupTableError } from "@selenus/artemis-core/lookup-tables";const table="1".repeat(31)+"7";const rpc={getMultipleAccounts:()=>({send:async()=>({context:{slot:9n},value:[null]})})};try{await fetchArtemisLookupTables(rpc,[table]);process.exit(1)}catch(error){if(!(error instanceof ArtemisLookupTableError)||error.reason!=="not-found"||error.address!==table||error.slot!==9n)process.exit(1)}'
  node --input-type=module -e 'import { artemisSolAmounts, artemisSol, ArtemisAmountError } from "@selenus/artemis-core/amounts";if(artemisSolAmounts.decode(artemisSolAmounts.encode(artemisSol("2"))).raw!==2000000000n)process.exit(1);try{artemisSol("1.0000000001");process.exit(1)}catch(error){if(!(error instanceof ArtemisAmountError)||error.reason!=="precision-loss")process.exit(1)}'
  node --input-type=module -e 'import { createArtemisDataPublisher, createArtemisStreamStore, ArtemisReactiveError } from "@selenus/artemis-core/reactive";const p=createArtemisDataPublisher();const s=createArtemisStreamStore({createDataPublisher:()=>p,dataChannelName:"d",errorChannelName:"e"});s.connect();await null;await null;p.publish("d",7);if(s.getState().data!==7||typeof ArtemisReactiveError!=="function")process.exit(1)'
  node --input-type=module -e 'import { createArtemisMlDsaKeyPair, createArtemisMlDsaVerifier, findArtemisTypedSignerAddress, artemisShake256 } from "@selenus/artemis-core/typed-signers";const pair=createArtemisMlDsaKeyPair(new Uint8Array(32).fill(2));const message=artemisShake256(new Uint8Array(3),40);const verifier=createArtemisMlDsaVerifier(pair.publicKey);const [address,bump]=findArtemisTypedSignerAddress({scheme:1,publicKey:pair.publicKey});if(!verifier.verify(pair.sign(message,{deterministic:true}),message)||verifier.address!==address||pair.bump!==bump||pair.publicKey.length!==1312)process.exit(1)'
  node --input-type=module -e 'import { installArtemisWebCrypto, isArtemisCryptoKey } from "@selenus/artemis-core/webcrypto";const target={};const installed=installArtemisWebCrypto({target,random:bytes=>bytes.fill(7)});const subtle=target.crypto.subtle;const pair=await subtle.generateKey("Ed25519",false,["sign","verify"]);const data=new Uint8Array(3);if(!isArtemisCryptoKey(pair.privateKey)||!(await subtle.verify("Ed25519",pair.publicKey,await subtle.sign("Ed25519",pair.privateKey,data),data))||(await subtle.digest("SHA-256",data)).byteLength!==32)process.exit(1);installed.uninstall();if("crypto" in target)process.exit(1)'
  node --input-type=module -e 'import { ARTEMIS_SOLANA_ERROR_CODES, artemisErrorFromTransactionError, decodeArtemisSolanaErrorMessage, toArtemisSolanaError } from "@selenus/artemis-core/errors";import { createArtemisRpc } from "@selenus/artemis-core/rpc-api";const rpc=createArtemisRpc({request:async body=>JSON.stringify({jsonrpc:"2.0",id:JSON.parse(body).id,error:{code:-32005,message:"Node is behind",data:{numSlotsBehind:42}}})});const coded=toArtemisSolanaError(await rpc.getSlot().send().catch(error=>error));const read=decodeArtemisSolanaErrorMessage("Solana error #7050008; Decode this error by running `npx @solana/errors decode -- 7050008`");if(coded.name!=="SolanaError"||coded.context.__code!==ARTEMIS_SOLANA_ERROR_CODES.JSON_RPC__SERVER_ERROR_NODE_UNHEALTHY||coded.context.numSlotsBehind!==42n||read.name!=="TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND"||artemisErrorFromTransactionError("BlockhashNotFound").context.__code!==7050008)process.exit(1)'
  node --input-type=module -e 'import { createArtemisClient, extendArtemisClient, withArtemisCleanup, disposeArtemisClient } from "@selenus/artemis-core/client";import { writeArtemisKeyFile, readArtemisKeyFile } from "@selenus/artemis-core/key-files";import { encodeArtemisKeyFile, decodeArtemisKeyFile, createArtemisKeyPair, iterateArtemisSlotTracked } from "@selenus/artemis-core";const log=[];const base=createArtemisClient().use(v=>withArtemisCleanup(extendArtemisClient(v,{rpc:1}),()=>log.push("base")));const left=base.use(v=>withArtemisCleanup(v,()=>log.push("left")));base.use(v=>withArtemisCleanup(v,()=>log.push("right")));disposeArtemisClient(left);const pair=createArtemisKeyPair(new Uint8Array(32).fill(2),{extractable:true});const values=iterateArtemisSlotTracked({abortSignal:new AbortController().signal,rpcRequest:{send:async()=>({context:{slot:5n},value:1})},rpcValueMapper:v=>v,rpcSubscriptionRequest:{subscribe:async()=>(async function*(){yield {context:{slot:4n},value:0};yield {context:{slot:6n},value:2}})()},rpcSubscriptionValueMapper:v=>v});const seen=[];for await(const item of values)seen.push(item.value);if(log.join()!=="left,base"||typeof writeArtemisKeyFile!=="function"||typeof readArtemisKeyFile!=="function"||decodeArtemisKeyFile(encodeArtemisKeyFile(pair)).join()!==pair.secretKey().join()||seen.join()!=="1,2")process.exit(1)'
  node --input-type=module -e 'import { artemisOffchainMessage, compileArtemisOffchainMessage, partiallySignArtemisOffchainEnvelope, verifyArtemisOffchainEnvelope } from "@selenus/artemis-core/offchain";import { createArtemisKeyPair, createArtemisKeyPairSigner } from "@selenus/artemis-core";const [a,b]=[1,2].map(n=>createArtemisKeyPair(new Uint8Array(32).fill(n)));const message=artemisOffchainMessage("hello",{signatories:[a.address,b.address],applicationDomain:a.address});const half=await partiallySignArtemisOffchainEnvelope([createArtemisKeyPairSigner(b)],compileArtemisOffchainMessage(message));const report=verifyArtemisOffchainEnvelope(half);if(message.content.format!==0||report.valid||report.missing.join()!==a.address||report.invalid.length!==0)process.exit(1)'
  node --input-type=module -e 'import { fetchArtemisSysvars, ARTEMIS_SYSVAR_ADDRESSES } from "@selenus/artemis-core/sysvars";import { createArtemisTextCodec } from "@selenus/artemis-core/text";const b64=createArtemisTextCodec("base64");const clock=new Uint8Array(40);clock[16]=7;const data={[ARTEMIS_SYSVAR_ADDRESSES.clock]:clock,[ARTEMIS_SYSVAR_ADDRESSES.rent]:b64.encode("DwoAAAAAAAAAAAAAAADwPzI=")};const rpc={getMultipleAccounts:a=>({send:async()=>({context:{slot:9n},value:a.map(x=>({data:[b64.decode(data[x]),"base64"],owner:"Sysvar1111111111111111111111111111111111111",lamports:1n,executable:false,space:0n}))})})};const r=await fetchArtemisSysvars(rpc,["clock","rent"]);if(r.slot!==9n||r.clock.epoch!==7n||r.rent.burnPercent!==50)process.exit(1)'
  node --input-type=module -e 'import { createArtemisConfirmationTracker } from "@selenus/artemis-core/confirmation";import { createArtemisKeyPairSigner, signArtemisKitTransactionMessage, getArtemisKitTransactionSignature } from "@selenus/artemis-core";const payer=createArtemisKeyPairSigner(new Uint8Array(32).fill(1));const transaction=await signArtemisKitTransactionMessage({version:"legacy",feePayer:payer,lifetimeConstraint:{blockhash:"1".repeat(32),lastValidBlockHeight:4n},instructions:[]});let copies=0;const rpc={sendTransaction:()=>({send:async()=>{copies++;return"s"}}),getSignatureStatuses:s=>({send:async()=>({context:{slot:9n},value:s.map(()=>null)})}),getEpochInfo:()=>({send:async()=>({absoluteSlot:8n,blockHeight:5n})})};const outcome=await createArtemisConfirmationTracker(rpc,{pollIntervalMs:1,lifetimeCheckDelayMs:0}).sendAndWatch(transaction);if(outcome.status!=="expired"||outcome.blockHeight!==5n||outcome.signature!==getArtemisKitTransactionSignature(transaction)||copies!==1)process.exit(1)'
)
# The core consumer is type-checked with ES2022 and DOM alone. --typeRoots names a folder that does not exist, so
# that a type package installed somewhere above the work folder, such as @types/node, cannot join the check.
# The offline gate never contacts a registry or needs Kit declarations. Each check runs a second time with
# --exactOptionalPropertyTypes, as a project on the strictest settings compiles them.
if [[ "$mode" == --offline ]]; then
  tsc_bin="$(command -v tsc || true)"
  if [[ -z "$tsc_bin" ]]; then
    echo "Offline package/runtime checks completed; a local tsc is required for the declaration gate." >&2
    exit 1
  fi
  (
    cd "$work/core-consumer"
    "$tsc_bin" --noEmit --strict --target ES2022 --module NodeNext --moduleResolution NodeNext --lib ES2022,DOM,DOM.Iterable --typeRoots ./no-types consumer.mts consumer.cts
    "$tsc_bin" --noEmit --strict --exactOptionalPropertyTypes --target ES2022 --module NodeNext --moduleResolution NodeNext --lib ES2022,DOM,DOM.Iterable --typeRoots ./no-types consumer.mts consumer.cts
  )
  exit 0
fi
# Upstream packages are used only in this disposable type-checking fixture. They
# are named in one command: a later install without saving removes the earlier ones.
# The program clients are the ones generated from the IDLs the bundled programs are read from.
# whatwg-fetch and abort-controller are what React Native installs as fetch and AbortController.
# @noble/post-quantum is the ML-DSA-44 the typed signers are compared with.
# @solana/webcrypto-ed25519-polyfill is Kit's own stand-in for Ed25519 in SubtleCrypto, compared with /webcrypto.
# @solana/sysvars is not re-exported by @solana/kit; it is named so that /sysvars is compared with it.
npm install --prefix "$work/adapter" --no-save --package-lock=false --ignore-scripts --no-audit --no-fund \
  @solana/kit@8.6.0 @solana/rpc-spec-types@8.6.0 @solana/sysvars@8.6.0 typescript@5.9.3 @types/node@22.15.3 \
  @solana-program/system@0.16.0 @solana-program/token@0.18.0 @solana-program/compute-budget@0.20.0 \
  @solana-program/memo@0.16.0 @solana-program/address-lookup-table@0.16.0 @solana-program/stake@0.11.0 \
  @solana-program/record@0.6.0 @solana-program/token-2022@0.20.2 \
  whatwg-fetch@3.6.20 abort-controller@3.0.0 @noble/post-quantum@0.8.0 \
  @solana/webcrypto-ed25519-polyfill@8.6.0
# The IDLs are fetched at fixed commits and checked against recorded hashes; the
# bundled programs must be exactly what the reader makes of them.
node tools/artemis-kit-adapter/build-solana-programs.cjs --fetch "$work/idl"
node tools/artemis-kit-adapter/build-solana-programs.cjs --check "$work/idl"
cp tools/artemis-kit-adapter/consumer.ts "$work/adapter/consumer.mts"
cp tools/artemis-kit-adapter/consumer.ts "$work/adapter/consumer.cts"
cp tools/artemis-kit-adapter/upstream.contract.mjs "$work/adapter/upstream.contract.mjs"
cp advanced/artemis-react-native/raw-rpc.js "$work/adapter/native-raw-rpc.cjs"
cp advanced/artemis-react-native/raw-rpc.d.ts "$work/adapter/native-raw-rpc.d.cts"
(
  cd "$work/adapter"
  ./node_modules/.bin/tsc --noEmit --strict --target ES2022 --module NodeNext --moduleResolution NodeNext \
    consumer.mts consumer.cts
  ./node_modules/.bin/tsc --noEmit --strict --exactOptionalPropertyTypes --target ES2022 --module NodeNext --moduleResolution NodeNext \
    consumer.mts consumer.cts
  ARTEMIS_IDL_DIR="$work/idl" node --expose-gc --test upstream.contract.mjs
)
(
  cd "$work/core-consumer"
  "$work/adapter/node_modules/.bin/tsc" --noEmit --strict --target ES2022 --module NodeNext --moduleResolution NodeNext --lib ES2022,DOM,DOM.Iterable --typeRoots ./no-types consumer.mts consumer.cts
  "$work/adapter/node_modules/.bin/tsc" --noEmit --strict --exactOptionalPropertyTypes --target ES2022 --module NodeNext --moduleResolution NodeNext --lib ES2022,DOM,DOM.Iterable --typeRoots ./no-types consumer.mts consumer.cts
)

# Performance comparisons are evidence, not wall-clock CI gates.
if [[ "${ARTEMIS_BENCHMARK:-0}" == 1 ]]; then
  node tools/artemis-kit-adapter/bench-rpc-json.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-text.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-realtime.cjs --kit "$work/adapter"
  node --expose-gc tools/artemis-kit-adapter/bench-transaction.cjs --kit "$work/adapter"
  node --expose-gc tools/artemis-kit-adapter/bench-layout.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-keys.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-webcrypto.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-errors.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-rpc-api.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-programs.cjs --kit "$work/adapter" --idl "$work/idl"
  node tools/artemis-kit-adapter/bench-plans.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-resources.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-introspection.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-lookup-tables.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-amounts.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-reactive.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-typed-signers.cjs --kit "$work/adapter"
  node tools/artemis-kit-adapter/bench-sysvars.cjs --kit "$work/adapter"
  node --expose-gc tools/artemis-kit-adapter/bench-promises.cjs --kit "$work/adapter"
fi

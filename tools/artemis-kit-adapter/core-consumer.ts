import { decodeArtemisAddress, encodeArtemisAddress } from "@selenus/artemis-core/address";
import { prepareArtemisLegacy, inspectArtemisLegacyTransaction } from "@selenus/artemis-core/legacy";
import { prepareArtemisV1WithBudget } from "@selenus/artemis-core/v1";
import { createArtemisRpcTransport, type ArtemisRpcTransport } from "@selenus/artemis-core/rpc";
import { artemisRpcJsonCodec } from "@selenus/artemis-core/json";
import { prepareArtemisV1, type ArtemisV1Input } from "@selenus/artemis-core";

const key: Uint8Array = decodeArtemisAddress("11111111111111111111111111111111");
const address: string = encodeArtemisAddress(key);
const legacy = prepareArtemisLegacy({version:0,feePayer:key,instructions:[]});
const inspectedLegacy = inspectArtemisLegacyTransaction(legacy.materialize(key).transactionBytes);
const keys: readonly Uint8Array[] = inspectedLegacy.resolveAccounts([]);
void [keys, inspectedLegacy.getAccount(0), inspectedLegacy.hasSignature(0)];
const plan = prepareArtemisV1WithBudget({feePayer:key,instructions:[]});
const input: ArtemisV1Input = {feePayer:key,recentBlockhash:key,instructions:[]};
const transport: ArtemisRpcTransport = createArtemisRpcTransport({request:async body=>body},artemisRpcJsonCodec);
void [address,legacy.materialize(key),plan.materialize(key),prepareArtemisV1(input),transport];
// @ts-expect-error priority fees require bigint
plan.measure({priorityFeeLamports:1});
// @ts-expect-error unsupported version
prepareArtemisLegacy({version:1,feePayer:key,instructions:[]});

import {compileArtemisLayout} from "@selenus/artemis-core/binary";
const wide = compileArtemisLayout({kind:"struct",fields:[["amount","u256"],["price","f64"]]});
const quote: { amount: bigint; price: number } = wide.decode(wide.encode({amount:1n << 224n,price:0.125}));
void quote;
// @ts-expect-error floating-point keys have no canonical ordering
compileArtemisLayout({kind:"set",item:"f64",maxLength:2});
const layout=compileArtemisLayout({kind:"struct",fields:[["amount","u64"],["name",{kind:"utf8",maxLength:16}],["keys",{kind:"array",item:{kind:"bytes",length:32},maxLength:4}]]});
const raw=layout.encode({amount:4n,name:"hello",keys:[new Uint8Array(32)]});
const projected:bigint=layout.readField(raw,"amount");
const decodedName:string=layout.decode(raw).name;
void [projected,decodedName];
// @ts-expect-error u64 requires bigint
layout.encode({amount:4,name:"hello",keys:[]});
// @ts-expect-error unknown field
layout.readField(raw,"missing");

import {asArtemisCodec, type ArtemisComposableCodec} from "@selenus/artemis-core/binary";
const composable:ArtemisComposableCodec<bigint>=asArtemisCodec(compileArtemisLayout("u64"));
const readonlyBytes:Omit<Uint8Array,"copyWithin"|"fill"|"reverse"|"set"|"sort">=new Uint8Array(8);
const decodedAmount:bigint=composable.read(readonlyBytes,0)[0];
void decodedAmount;

import { createArtemisTextCodec } from "@selenus/artemis-core/text";
const textCodec = createArtemisTextCodec("base64url", { maxBytes: 32 });
const textBytes: Uint8Array = textCodec.encode("AA");
void [textCodec.read(textBytes, 0), textCodec.readRange(textBytes, 0, 1)];

const dependentLayout=compileArtemisLayout({kind:"struct",fields:[["n","u8"],["data",{kind:"bytes",maxLength:32,countFrom:"n"}]]});
const depBytes=dependentLayout.encode({n:2,data:Uint8Array.of(1,2)});
const variantLayout=compileArtemisLayout({kind:"union",variants:[[0,"u8"],[1,"u64"]]});
const variant=variantLayout.decode(variantLayout.encode({tag:1,value:5n}));
if(variant.tag===1){const amount:bigint=variant.value;void amount;}
// @ts-expect-error the u64 variant requires bigint
variantLayout.encode({tag:1,value:5});
void depBytes;

const canonicalMap=compileArtemisLayout({kind:"map",key:"u16",value:"u64",maxLength:16});
const canonicalBytes=canonicalMap.encode(new Map([[1,2n],[256,3n]]));
const canonicalAmount:bigint|undefined=canonicalMap.decode(canonicalBytes).get(1);
const canonicalSet=compileArtemisLayout({kind:"set",item:"u8",maxLength:16});
const sentinelItems=compileArtemisLayout({kind:"sentinelArray",item:"u16",sentinel:Uint8Array.of(255,255),maxLength:16});
void [canonicalAmount,canonicalSet.encode(new Set([1,2])),sentinelItems.encode([1,2])];
// @ts-expect-error numeric key has a bigint payload
canonicalMap.encode(new Map([[1,2]]));

import { inspectArtemisV1Transaction } from "@selenus/artemis-core/v1";
const inspectedV1 = inspectArtemisV1Transaction(prepareArtemisV1(input).materialize(key).transactionBytes);
const inspectedFee: bigint | undefined = inspectedV1.config.priorityFeeLamports;
void [inspectedFee,inspectedV1.getAccount(0),inspectedV1.getSignature(0),inspectedV1.hasSignature(0)];

import { createArtemisV1CapabilityReader, ARTEMIS_V1_FEATURES } from "@selenus/artemis-core/v1";
const capabilityReader=createArtemisV1CapabilityReader(transport,createArtemisTextCodec("base64",{maxBytes:9}).encode,{genesisHash:"configured-genesis",sourceId:"trusted-route"});
async function capabilityTypeFixture() {
    const snapshot=await capabilityReader.refresh({minContextSlot:1n});
    const decision=snapshot.policyAt({genesisHash:"configured-genesis",sourceId:"trusted-route",slot:snapshot.observedSlot});
    if(decision.supported) { const count:number=decision.limits.maxAccounts;void count; }
    else { const unavailable:null=decision.limits;void unavailable; }
}
void [capabilityTypeFixture,ARTEMIS_V1_FEATURES];

import { createArtemisSubscriptionSession, createArtemisSubscriptionPool, watchArtemisFinalizedAccount, openArtemisWebSocketHost, type ArtemisSubscriptionHost, type ArtemisSubscriptionValue } from "@selenus/artemis-core/realtime";
declare const realtimeHost: ArtemisSubscriptionHost;
async function realtimeConsumerFixture() {
    const session=createArtemisSubscriptionSession(realtimeHost,artemisRpcJsonCodec);
    const lease=session.subscribe("blockSubscribe",["all",{maxSupportedTransactionVersion:1}]);
    try { for await(const event of lease){const value:ArtemisSubscriptionValue=event;void value;break;} }
    finally { lease.close();session.close(); }
    // @ts-expect-error HTTP-only methods are not subscription methods
    session.subscribe("getBalance",[]);
}
void realtimeConsumerFixture;

async function pooledConsumerFixture(endpoint: string) {
    const pool = createArtemisSubscriptionPool(
        signal => openArtemisWebSocketHost(new WebSocket(endpoint), signal),
        artemisRpcJsonCodec, { maxConnections: 2, maxGroups: 8, idleTimeoutMs: 0, heartbeatIntervalMs: 15000 }
    );
    const lease = pool.subscribe("slotSubscribe");
    const opening: number = pool.stats().connecting;
    lease.close();
    const watch = watchArtemisFinalizedAccount(pool, transport, address, { maxReconnects: 2 });
    for await (const event of watch) {
        if (event.kind === "gap") continue;
        const balance: bigint | undefined = event.value?.lamports;
        void balance;
        break;
    }
    pool.close();
    return opening;
}
void pooledConsumerFixture;

import {
    compileArtemisKitTransaction, compressArtemisKitTransactionMessage, decodeArtemisKitTransaction,
    decompileArtemisKitTransactionMessage, encodeArtemisKitTransaction, measureArtemisKitTransaction,
    type ArtemisKitTransactionMessage
} from "@selenus/artemis-core/transaction";
import { selectArtemisLookupCoverage } from "@selenus/artemis-core/legacy";
declare const structuralMessage: ArtemisKitTransactionMessage;
const structuralTransaction = compileArtemisKitTransaction(structuralMessage);
const structuralWire: Uint8Array = encodeArtemisKitTransaction(structuralTransaction);
const structuralSigner: Uint8Array | null | undefined = decodeArtemisKitTransaction(structuralWire).signatures["payer"];
const structuralSize: number = measureArtemisKitTransaction(structuralMessage).transactionBytes;
const structuralPacked: ArtemisKitTransactionMessage = compressArtemisKitTransactionMessage(structuralMessage, { table: ["address"] });
const structuralVersion: "legacy" | 0 | 1 = decompileArtemisKitTransactionMessage(structuralTransaction.messageBytes).version;
const coverage = selectArtemisLookupCoverage([{ lo: 3, hi: 0, name: "a" }]);
const coverageName: string | undefined = coverage.tables[0]?.name;
void [structuralSigner, structuralSize, structuralPacked, structuralVersion, coverageName];
// @ts-expect-error a transaction message requires its fee payer
compileArtemisKitTransaction({ version: 0, instructions: [] });

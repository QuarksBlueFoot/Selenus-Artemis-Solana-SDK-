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

import {asArtemisCodec, offsetArtemisCodec, type ArtemisComposableCodec} from "@selenus/artemis-core/binary";
const packed = compileArtemisLayout({kind:"bitArray",size:2,backward:true});
const flags: readonly boolean[] = packed.decode(packed.encode([true, false]));
void offsetArtemisCodec(asArtemisCodec(packed), { preOffset: ({ wrapBytes }) => wrapBytes(-2) }).encode(flags);
const composable:ArtemisComposableCodec<bigint>=asArtemisCodec(compileArtemisLayout("u64"));
const readonlyBytes:Omit<Uint8Array,"copyWithin"|"fill"|"reverse"|"set"|"sort">=new Uint8Array(8);
const decodedAmount:bigint=composable.read(readonlyBytes,0)[0];
void decodedAmount;

import { createArtemisTextCodec } from "@selenus/artemis-core/text";
const textCodec = createArtemisTextCodec("base64url", { maxBytes: 32 });
const utf8Text: string = createArtemisTextCodec("utf8", { backend: "portable" }).decode(createArtemisTextCodec("utf8").encode("SOL"));
void utf8Text;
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

const vaultLayout=compileArtemisLayout({kind:"struct",fields:[
    ["discriminator",{kind:"constant",bytes:Uint8Array.of(1,2,3,4,5,6,7,8)}],
    ["owner",{kind:"bytes",length:32}],
    ["delegate",{kind:"option",item:{kind:"bytes",length:32},tag:"u32",fixed:true}],
    ["closeAuthority",{kind:"option",item:{kind:"bytes",length:32},tag:"none"}],
    ["state",{kind:"enum",variants:["uninitialized","initialized","frozen"]}],
    ["reserved",{kind:"padding",length:7}],
    ["range",{kind:"tuple",items:["u8","u64"]}],
    ["label",{kind:"utf8",length:16}],
    ["memo",{kind:"utf8",maxLength:64,prefix:"shortU16"}],
    ["action",{kind:"union",tag:"u32",variants:[[2,"u64"],[8,"bool"]]}],
    ["rest",{kind:"bytes",maxLength:128,remainder:true}]]});
const vaultBytes=vaultLayout.encode({owner:new Uint8Array(32),delegate:null,closeAuthority:null,state:"frozen",
    range:[1,2n],label:"main",memo:"",action:{tag:8,value:true},rest:new Uint8Array(0)});
const vaultState:"uninitialized"|"initialized"|"frozen"=vaultLayout.readField(vaultBytes,"state");
const vaultRange:readonly [number,bigint]=vaultLayout.decode(vaultBytes).range;
const vaultDelegate:Uint8Array|null=vaultLayout.readField(vaultBytes,"delegate");
const vaultMatches:boolean=vaultLayout.matchesConstants(vaultBytes);
const ownerOffset:number|undefined=vaultLayout.fieldOffsets.owner?.offset;
void [vaultState,vaultRange,vaultDelegate,vaultMatches,ownerOffset];
const holders=compileArtemisLayout({kind:"struct",fields:[["mint","address"],["authority",{kind:"option",item:"address",tag:"none"}],
    ["balances",{kind:"map",key:"address",value:"u64",maxLength:32}]]});
const holderBytes=holders.encode({mint:"1".repeat(32),authority:null,balances:new Map([["1".repeat(32),5n]])});
const holderMint:string=holders.readField(holderBytes,"mint");
const holderAuthority:string|null=holders.decode(holderBytes).authority;
void [holderMint,holderAuthority];
// @ts-expect-error an address is Base58 text, not bytes
holders.encode({mint:new Uint8Array(32),authority:null,balances:new Map()});
// @ts-expect-error a constant is written by the layout and has no place in the record
vaultLayout.encode({discriminator:new Uint8Array(8),owner:new Uint8Array(32),delegate:null,closeAuthority:null,state:"frozen",range:[1,2n],label:"main",memo:"",action:{tag:8,value:true},rest:new Uint8Array(0)});
// @ts-expect-error "closed" is not one of the named variants
vaultLayout.encode({owner:new Uint8Array(32),delegate:null,closeAuthority:null,state:"closed",range:[1,2n],label:"main",memo:"",action:{tag:8,value:true},rest:new Uint8Array(0)});
// @ts-expect-error the second tuple item is a u64
vaultLayout.encode({owner:new Uint8Array(32),delegate:null,closeAuthority:null,state:"frozen",range:[1,2],label:"main",memo:"",action:{tag:8,value:true},rest:new Uint8Array(0)});
// @ts-expect-error padding has no value to project
vaultLayout.readField(vaultBytes,"reserved");
// @ts-expect-error a fixed length has no prefix
compileArtemisLayout({kind:"bytes",length:4,prefix:"u8"});
// @ts-expect-error a remainder takes no prefix
compileArtemisLayout({kind:"array",item:"u8",maxLength:4,remainder:true,prefix:"u8"});
// @ts-expect-error tags are at most four bytes wide
compileArtemisLayout({kind:"enum",variants:["a","b"],tag:"u64"});
const transferArgs=compileArtemisLayout({kind:"struct",fields:[["amount","u64"],["memo",{kind:"option",item:{kind:"utf8",maxLength:32,prefix:"u8"},remainder:true}]]});
const transferMemo:string|null=transferArgs.decode(transferArgs.encode({amount:1n,memo:null})).memo;
void transferMemo;
// @ts-expect-error a trailing option has no tag
compileArtemisLayout({kind:"option",item:"u8",remainder:true,tag:"u8"});
// @ts-expect-error only a tagged union selects by number
compileArtemisLayout({kind:"union",tag:"none",variants:[[0,"u8"]]});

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
    const pending: Promise<ArtemisSubscriptionValue[]> = lease.readMany(4);
    await pending;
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

import {
    artemisSha256, artemisSha512, createArtemisAddressWithSeed, createArtemisKeyPair, createArtemisProgramAddress, decodeArtemisSignature,
    encodeArtemisSignature, findArtemisProgramAddress, generateArtemisKeyPair, grindArtemisKeyPair, grindArtemisKeyPairs, isArtemisOnCurve, verifyArtemisSignature,
    createArtemisVerifier, type ArtemisKeyPair, type ArtemisProgramAddress, type ArtemisVerifier
} from "@selenus/artemis-core/keys";
import {
    createArtemisKeyPairSigner, createArtemisNoopSigner, generateArtemisKeyPairSigner, grindArtemisKeyPairSigner, grindArtemisKeyPairSigners, getArtemisKitTransactionSignature,
    isArtemisKitTransactionFullySigned, partiallySignArtemisKitTransaction, partiallySignArtemisKitTransactionMessage,
    signAndSendArtemisKitTransactionMessage, signArtemisKitTransaction, signArtemisKitTransactionMessage, verifyArtemisKitTransaction,
    type ArtemisKeyPairSigner, type ArtemisSigningKey, type ArtemisTransactionVerification
} from "@selenus/artemis-core/signers";
const structuralKey: ArtemisKeyPair = createArtemisKeyPair(new Uint8Array(64), { extractable: false });
const structuralSignature: Uint8Array = structuralKey.sign(new Uint8Array(0));
const structuralDerived: ArtemisProgramAddress = findArtemisProgramAddress({ programAddress: "program", seeds: ["vault", new Uint8Array(32)] });
const structuralBump: number = structuralDerived[1];
const structuralDigest: Uint8Array = artemisSha512(artemisSha256(new Uint8Array(0)));
const structuralText: string = encodeArtemisSignature(decodeArtemisSignature("text"));
const structuralRandom: ArtemisKeyPair = generateArtemisKeyPair({ random: bytes => { bytes.fill(1); }, extractable: true });
const structuralVerifier: ArtemisVerifier = createArtemisVerifier(structuralKey.publicKey);
const structuralChecked: boolean = structuralVerifier.verify(structuralSignature, new Uint8Array(0)) && structuralVerifier.address === structuralKey.address;
void [structuralSignature, structuralBump, structuralDigest, structuralText, structuralRandom.secretKey(), isArtemisOnCurve(structuralKey.publicKey), structuralChecked, structuralVerifier.publicKey.length,
    verifyArtemisSignature("address", structuralSignature, new Uint8Array(0)), createArtemisProgramAddress({ programAddress: "program", seeds: [] }),
    createArtemisAddressWithSeed({ baseAddress: "base", programAddress: "program", seed: new Uint8Array(4) })];
// A key held elsewhere signs through the same functions.
const heldKey: ArtemisSigningKey = { address: "held", sign: () => new Uint8Array(64) };
const structuralPayer: ArtemisKeyPairSigner = createArtemisKeyPairSigner(heldKey);
const structuralSigned = signArtemisKitTransaction([structuralKey, heldKey, new Uint8Array(32)], partiallySignArtemisKitTransaction([heldKey], structuralTransaction));
const structuralVerdict: ArtemisTransactionVerification = verifyArtemisKitTransaction(structuralSigned);
async function structuralSignerFixture(): Promise<Uint8Array> {
    const message = { ...structuralMessage, feePayer: structuralPayer, instructions: [{ programAddress: "program",
        accounts: [{ address: "held", role: 3, signer: structuralPayer }, { address: "other", role: 2, signer: createArtemisNoopSigner("other") }] }] };
    const signed = await signArtemisKitTransactionMessage(message);
    const partial = await partiallySignArtemisKitTransactionMessage(message, { abortSignal: new AbortController().signal });
    void [getArtemisKitTransactionSignature(signed), isArtemisKitTransactionFullySigned(partial), generateArtemisKeyPairSigner().address];
    return signAndSendArtemisKitTransactionMessage(message);
}
void [structuralVerdict.valid, structuralSignerFixture];
// @ts-expect-error a seed is text or bytes
findArtemisProgramAddress({ programAddress: "program", seeds: [1n] });
// @ts-expect-error verification takes signature bytes
verifyArtemisSignature("address", "signature", new Uint8Array(0));
// @ts-expect-error a prepared key checks signature bytes too
structuralVerifier.verify("signature", new Uint8Array(0));
// @ts-expect-error a verifier is made from an address or key bytes
createArtemisVerifier(structuralKey);
// @ts-expect-error an account's signer must be a signer
signArtemisKitTransactionMessage({ ...structuralMessage, instructions: [{ programAddress: "program", accounts: [{ address: "a", role: 2, signer: { address: "a" } }] }] });
import { createArtemisRpc, ArtemisRpcError, ARTEMIS_RPC_METHODS, type ArtemisRpc, type ArtemisRpcContext, type ArtemisTokenAmount } from "@selenus/artemis-core/rpc-api";
import {
    artemisAccountFilters, fetchArtemisAccount, fetchArtemisAccountFields, fetchArtemisAccounts, findArtemisProgramAccounts, parseArtemisAccount,
    type ArtemisAccount, type ArtemisAccountFilterValue
} from "@selenus/artemis-core/accounts";
const structuralRpc: ArtemisRpc = createArtemisRpc({ request: async () => "{}" }, { defaultCommitment: "finalized", coalesce: false });
const balanceLayout = compileArtemisLayout({ kind: "struct", fields: [["tag", { kind: "constant", bytes: Uint8Array.of(1) }], ["owner", "address"], ["amount", "u64"], ["memo", { kind: "utf8", maxLength: 32 }]] });
const structuralFilters: readonly ArtemisAccountFilterValue[] = artemisAccountFilters(balanceLayout, { owner: "owner", amount: 5n });
async function structuralRpcFixture(): Promise<bigint> {
    const balance: ArtemisRpcContext<bigint> = await structuralRpc.getBalance("address", { commitment: "processed", minContextSlot: 5n }).send();
    const amount: ArtemisTokenAmount = (await structuralRpc.getTokenAccountBalance("address").send()).value;
    const whole = await fetchArtemisAccount(structuralRpc, "address", balanceLayout);
    const memo: string | undefined = whole.exists ? whole.data.memo : undefined;
    const raw = await fetchArtemisAccounts(structuralRpc, ["a", "b"]);
    const partial = await fetchArtemisAccountFields(structuralRpc, ["a"], balanceLayout, ["amount"]);
    const found: readonly ArtemisAccount<{ readonly owner: string }>[] = await findArtemisProgramAccounts(structuralRpc, "program", balanceLayout, { where: { amount: 0n }, fields: ["owner"] });
    const parsed = parseArtemisAccount("address", null, balanceLayout);
    const listed = await structuralRpc.getProgramAccounts("program", { encoding: "base64", filters: structuralFilters }).send();
    const custom = await structuralRpc.request<{ items: readonly string[] }>("getAssetsByOwner", { ownerAddress: "address" }).send();
    void [amount.decimals satisfies number, memo, raw.length, found.length, parsed.exists, listed[0]?.account.data[1] satisfies "base64" | undefined, custom.items, ARTEMIS_RPC_METHODS.length];
    return partial[0]?.exists ? partial[0].data.amount + balance.value : 0n;
}
void [structuralRpcFixture, ArtemisRpcError];
// @ts-expect-error a commitment is one of three names
structuralRpc.getBalance("address", { commitment: "recent" });
// @ts-expect-error a field without a fixed position cannot be filtered on
artemisAccountFilters(balanceLayout, { missing: 1 });
// @ts-expect-error a slot is a bigint
structuralRpc.getBlockTime(5);

// Program clients need no upstream package: a definition types its own instructions, accounts, derived addresses and errors.
import { defineArtemisProgram, ArtemisProgramError, type ArtemisProgram, type ArtemisProgramInstruction, type ArtemisProgramDefinition } from "@selenus/artemis-core/programs";
import { artemisProgramFromCodama, artemisProgramDefinitionFromCodama, ArtemisCodamaError } from "@selenus/artemis-core/codama";
import { artemisSystemProgram, artemisTokenProgram, artemisAssociatedTokenProgram, artemisComputeBudgetProgram, artemisMemoProgram, artemisStakeProgram, artemisToken2022Program, artemisSolanaProgramDefinition } from "@selenus/artemis-core/solana-programs";
const coreSigner = { address: "11111111111111111111111111111111", signTransactions: async () => [] };
const coreSystem = artemisSystemProgram({ payer: coreSigner }), coreToken = artemisTokenProgram();
const coreTransfer: ArtemisProgramInstruction = coreSystem.instructions.transferSol({ source: coreSigner, destination: "destination", amount: 5 });
const coreRole: 0 | 1 | 2 | 3 | undefined = coreTransfer.accounts?.[0]?.role;
const coreCreate = coreSystem.instructions.createAccount({ newAccount: coreSigner, lamports: 1n, space: 165, programAddress: coreToken.address });
const coreDelta: number | undefined = coreCreate.byteDelta;
const coreParsed = coreSystem.parseInstruction(coreTransfer);
if (coreParsed.name === "transferSol") void (coreParsed.data.amount satisfies bigint);
const coreAta: readonly [string, number] = artemisAssociatedTokenProgram().pdas.associatedToken({ owner: "owner", tokenProgram: coreToken.address, mint: "mint" });
const coreMemo = artemisMemoProgram().instructions.addMemo({ memo: "gm", signers: [coreSigner] });
const coreUnits = artemisComputeBudgetProgram().instructions.setComputeUnitPrice({ microLamports: 5000 });
async function coreProgramFixture(): Promise<bigint> {
    const account = await coreToken.accounts.token.fetch(structuralRpc, "account", { commitment: "confirmed" });
    const owned = await coreToken.accounts.token.find(structuralRpc, { where: { owner: "owner" }, fields: ["mint", "amount"] });
    const mint: string | undefined = owned[0]?.data.mint;
    const state = artemisStakeProgram().accounts.stakeStateAccount.decode(new Uint8Array(200)).state;
    void [mint, state.__kind satisfies "Uninitialized" | "Initialized" | "Stake" | "RewardsPool"];
    return account.data.amount;
}
const coreVault = defineArtemisProgram({
    address: "11111111111111111111111111111111",
    instructions: { close: { accounts: [{ name: "vault", writable: true }, { name: "receiver", writable: true, optional: true }], args: [{ name: "discriminator", type: "u8", value: 2 }, { name: "mode", type: { kind: "enum", variants: ["keep", "sweep"] } }] } },
    errors: { vaultFrozen: { code: 6000 } }
});
const coreClose = coreVault.instructions.close({ vault: "vault", mode: "sweep" });
const coreReceiver: string | undefined = coreVault.instructions.close.parse(coreClose).accounts.receiver?.address;
const coreLoose: ArtemisProgram = artemisProgramFromCodama({}, { skipUnsupported: true });
const coreDefinition: ArtemisProgramDefinition = artemisSolanaProgramDefinition("token");
const coreSkipped = artemisProgramDefinitionFromCodama({}, { maxLength: 1232 }).unsupported;
void [coreRole, coreDelta, coreAta, coreMemo, coreUnits, coreProgramFixture, coreReceiver, coreLoose, coreDefinition, coreSkipped, coreVault.errors.vaultFrozen.code, ArtemisProgramError, ArtemisCodamaError];
// @ts-expect-error an account that must sign takes a signer
coreSystem.instructions.transferSol({ source: "address", destination: "destination", amount: 1n });
// @ts-expect-error a mode is one of the definition's names or its position
coreVault.instructions.close({ vault: "vault", mode: "burn" });
// @ts-expect-error the vault account is required
coreVault.instructions.close({ mode: "keep" });
// @ts-expect-error only bundled programs have a bundled definition
artemisSolanaProgramDefinition("unknown");
const coreMint2022 = artemisToken2022Program().accounts.mint;
const mintSpace: number = coreMint2022.sizeForExtensions([{ __kind: "NonTransferable" }]);
void mintSpace;
// @ts-expect-error the zero tag ends the list and cannot be written as a payload
coreMint2022.sizeForExtensions([{ __kind: "Uninitialized" }]);
const coreExtendedMint = coreMint2022.decode(coreMint2022.encode({
    supply: 1n, decimals: 6, isInitialized: true,
    extensions: [{ __kind: "NonTransferable" }, { __kind: "PermanentDelegate", delegate: "address" }]
}));
for (const extension of coreExtendedMint.extensions ?? []) {
    if (extension.__kind === "PermanentDelegate") {
        const delegate: string | null = extension.delegate;
        void delegate;
        // @ts-expect-error withheldAmount belongs to TransferFeeAmount
        void extension.withheldAmount;
    }
}
const fee2022 = artemisToken2022Program().accounts.token.readExtension(new Uint8Array(165), "TransferFeeAmount");
const withheld2022: bigint | undefined = fee2022?.withheldAmount;
void withheld2022;
// @ts-expect-error an extension kind must be declared by the client
coreMint2022.readExtension(new Uint8Array(82), "Unknown");
// @ts-expect-error the original Token program has no extensions
coreToken.accounts.mint.readExtension(new Uint8Array(82), "MetadataPointer");

import {
    planArtemisTransactions, createArtemisTransactionPlanner, createArtemisTransactionPlanExecutor, artemisInstructionPlan,
    artemisSequentialPlan, artemisParallelPlan, artemisAtomicPlan, artemisInstructionsPackerPlan, artemisReallocPackerPlan,
    flattenArtemisPlan, summarizeArtemisPlanResult, remainingArtemisTransactionPlan, ArtemisPlanError,
    type ArtemisTransactionPlan, type ArtemisInstructionPlan
} from "@selenus/artemis-core/plans";
import { createArtemisKitTransactionMeter } from "@selenus/artemis-core/transaction";

const corePlanPayer = { address: "payer", signTransactions: async () => [] };
const corePlanStep = artemisSystemProgram().instructions.transferSol({ source: corePlanPayer, destination: "to", amount: 1 });
const corePlanTree: ArtemisInstructionPlan = artemisSequentialPlan([corePlanStep, artemisParallelPlan([corePlanStep, artemisAtomicPlan([corePlanStep, corePlanStep])]),
    artemisInstructionsPackerPlan([corePlanStep]), artemisReallocPackerPlan({ getInstruction: () => corePlanStep, totalSize: 20000 })]);
void artemisInstructionPlan([corePlanStep, [corePlanStep]]);
const corePlanHead = (): ArtemisKitTransactionMessage => ({ version: 0, feePayer: corePlanPayer, instructions: [] });
const corePlanned: ArtemisTransactionPlan = planArtemisTransactions(corePlanTree, { createTransactionMessage: corePlanHead, maxInstructionsPerTransaction: 32 });
const corePlanBytes: number[] = flattenArtemisPlan(corePlanned).map(single => createArtemisKitTransactionMeter(single.message).transactionBytes);
void corePlanBytes;
void createArtemisTransactionPlanner({ createTransactionMessage: async () => corePlanHead() })(corePlanStep, { abortSignal: new AbortController().signal });
const coreExecutor = createArtemisTransactionPlanExecutor({ executeTransactionMessage: async (context: { signature?: string }, message: ArtemisKitTransactionMessage) => {
    context.signature = "pending";
    return { signature: String(message.instructions.length) };
} });
void coreExecutor(corePlanned).then(result => {
    for (const single of flattenArtemisPlan(result)) {
        if (single.status === "failed") { const failure: Error = single.error; void failure; }
        // @ts-expect-error only a failed transaction carries an error
        if (single.status === "canceled") void single.error;
    }
    const next: ArtemisTransactionPlan | null = remainingArtemisTransactionPlan(result);
    return [next, summarizeArtemisPlanResult(result).successful];
}).catch((error: unknown) => {
    if (error instanceof ArtemisPlanError) { const reason: string = error.reason; void reason; }
});
// @ts-expect-error packing is by whole numbers of instructions
planArtemisTransactions(corePlanTree, { createTransactionMessage: corePlanHead, maxInstructionsPerTransaction: "many" });
// @ts-expect-error an estimate is a number
planArtemisTransactions(corePlanTree, { createTransactionMessage: corePlanHead, computeUnits: { estimate: () => "heavy" } });

import {
    createArtemisConfirmationTracker, createArtemisTransactionMessageSender, ArtemisConfirmationError,
    type ArtemisConfirmationTracker, type ArtemisConfirmationOutcome, type ArtemisConfirmationClock
} from "@selenus/artemis-core/confirmation";

const coreTracker: ArtemisConfirmationTracker = createArtemisConfirmationTracker(structuralRpc, { commitment: "confirmed", unreachableAfterMs: 30000 });
const coreClock: ArtemisConfirmationClock = { now: () => 0, setTimeout: () => 0, clearTimeout: () => {} };
async function coreConfirmationFixture(session: ReturnType<typeof createArtemisSubscriptionSession>): Promise<bigint> {
    const fast = createArtemisConfirmationTracker(structuralRpc, { subscriptions: session, clock: coreClock, lifetimeCheckDelayMs: 0 });
    const signed = await signArtemisKitTransactionMessage({ ...corePlanHead(), feePayer: structuralPayer,
        lifetimeConstraint: { blockhash: "hash", lastValidBlockHeight: 9n } });
    const confirmed = await fast.sendAndConfirm(signed, { skipPreflight: true });
    const outcome: ArtemisConfirmationOutcome = await coreTracker.watch(confirmed.signature,
        { nonce: { nonce: "nonce", nonceAccountAddress: "account" }, timeoutMs: 1000 });
    if (outcome.status === "nonce-invalid") { const actual: string | null = outcome.actualNonce; void actual; }
    // @ts-expect-error a timeout carries no slot
    if (outcome.status === "timeout") void outcome.slot;
    const airdropped: string = await coreTracker.airdrop({ recipientAddress: "to", lamports: 1n });
    void [airdropped, coreTracker.stats().resends, await coreTracker.send(signed)];
    fast.close();
    return confirmed.slot;
}
void coreConfirmationFixture;

import { createArtemisResourceEstimator, reserveArtemisResourceLimits } from "@selenus/artemis-core/resources";
const coreEstimate = createArtemisResourceEstimator({ rpc: structuralRpc, computeMarginBps: 1000 });
const resourceHead = reserveArtemisResourceLimits({ ...corePlanHead(), version: 1 as const });
void coreEstimate(resourceHead, { minContextSlot: 1n }).then(result => {
    const bytes: number = result.loadedAccountsDataSizeLimit;
    return bytes;
});
void createArtemisTransactionMessageSender({ rpc: structuralRpc, tracker: coreTracker,
    prepareTransactionMessage: coreEstimate.prepare, signTransactionMessage: signArtemisKitTransactionMessage });
// @ts-expect-error slots are bigint
void coreEstimate(resourceHead, { minContextSlot: 1 });
// A plan runs end to end: the sender gives each message a blockhash, signs it, sends it and confirms it.
const coreSender = createArtemisTransactionMessageSender({ rpc: structuralRpc, tracker: coreTracker,
    signTransactionMessage: signArtemisKitTransactionMessage, skipPreflight: true });
void createArtemisTransactionPlanExecutor({ executeTransactionMessage: coreSender, maxConcurrency: 16 })(corePlanned).then(result => {
    const signatures: string[] = summarizeArtemisPlanResult(result).successfulTransactions.map(single => single.context.signature);
    return signatures;
}).catch((error: unknown) => {
    if (error instanceof ArtemisConfirmationError && error.reason === "failed") { const err: unknown = error.err; void err; }
});
void createArtemisTransactionMessageSender({ rpc: structuralRpc, signAndSendTransactionMessage: async () => new Uint8Array(64) });
// @ts-expect-error a sender needs an RPC object
createArtemisTransactionMessageSender({ signTransactionMessage: signArtemisKitTransactionMessage });
// @ts-expect-error an interval is a number of milliseconds
createArtemisConfirmationTracker(structuralRpc, { pollIntervalMs: "fast" });

enum Stage { New = "new", Sent = "sent" }
const state = compileArtemisLayout({ kind: "option", representation: "kit", item: { kind: "tsEnum", members: Stage } });
const present = state.decode(state.encode({ __option: "Some", value: Stage.New }));
if (present.__option === "Some") { const stage: Stage = present.value; void stage; }

import { artemisOffchainMessage, artemisOffchainMessagesEqual, compileArtemisOffchainMessage, decodeArtemisOffchainEnvelope, encodeArtemisOffchainEnvelope,
    partiallySignArtemisOffchainEnvelope, signArtemisOffchainMessage, verifyArtemisOffchainEnvelope, ARTEMIS_OFFCHAIN_FORMATS,
    type ArtemisOffchainEnvelope, type ArtemisOffchainMessageV0 } from "@selenus/artemis-core/offchain";
const offchainPair = createArtemisKeyPair(new Uint8Array(32).fill(1)), offchainSigner = createArtemisKeyPairSigner(new Uint8Array(32).fill(2));
// A key pair and a message signer both sign; a wallet is a message signer.
const offchainMessage: ArtemisOffchainMessageV0 = artemisOffchainMessage("Sign in to example.org", { signatories: [offchainPair, offchainSigner], applicationDomain: offchainPair.address });
const offchainAscii: boolean = offchainMessage.content.format === ARTEMIS_OFFCHAIN_FORMATS.restrictedAscii;
void signArtemisOffchainMessage(offchainMessage).then(envelope => {
    const report = verifyArtemisOffchainEnvelope(decodeArtemisOffchainEnvelope(encodeArtemisOffchainEnvelope(envelope)));
    const valid: boolean = report.valid && artemisOffchainMessagesEqual(report.message, offchainMessage);
    return valid;
});
const offchainEmpty: ArtemisOffchainEnvelope = compileArtemisOffchainMessage(offchainMessage);
const offchainPlace: Uint8Array | null | undefined = offchainEmpty.signatures[offchainPair.address];
void partiallySignArtemisOffchainEnvelope([offchainPair], offchainEmpty).then(half => partiallySignArtemisOffchainEnvelope([offchainSigner], half));
void [offchainAscii, offchainPlace];
// @ts-expect-error the report is returned, not awaited
void verifyArtemisOffchainEnvelope(offchainEmpty).then;
// @ts-expect-error a format is 0, 1 or 2
const offchainBad: ArtemisOffchainMessageV0 = { ...offchainMessage, content: { format: 3, text: "x" } };
void offchainBad;

import { readArtemisTransaction, nestArtemisInstructions, parseArtemisInstructions, ArtemisIntrospectionError,
    type ArtemisInstructionCall, type ArtemisTracedInstruction } from "@selenus/artemis-core/introspection";
// A getTransaction response in base64 or json, or wire bytes with what the node reported beside them.
const landed = readArtemisTransaction({ transaction: ["AQ==", "base64"], meta: { innerInstructions: [], loadedAddresses: { writable: [], readonly: [] } }, version: 0 });
const landedFromBytes = readArtemisTransaction(new Uint8Array(200), { addressesByLookupTableAddress: { table: ["address"] } });
const landedPayer: string = landed.feePayer;
const landedRole: 0 | 1 | 2 | 3 = landed.accounts[0].role;
const landedSignature: string | null | undefined = landed.signatures?.[0];
const landedFee: bigint | undefined = landed.config?.priorityFeeLamports;
const landedCalls: readonly ArtemisInstructionCall[] = nestArtemisInstructions(landed.instructions);
const landedInner: ArtemisTracedInstruction | undefined = landedCalls[0]?.calls[0]?.instruction;
for (const each of landed.instructions) {
    if (each.trace.kind === "inner") { const outer: number = each.trace.outerIndex; const height: number | undefined = each.trace.stackHeight; void [outer, height]; }
    else { const index: number = each.trace.index; void index; }
}
// Program clients name what was sent to them; the name narrows the arguments.
for (const named of parseArtemisInstructions(landedFromBytes.instructions, [artemisSystemProgram(), artemisTokenProgram()])) {
    if (named.parsed?.name === "transferSol") { const lamports: bigint = named.parsed.data.amount; void lamports; }
    if (named.parsed?.name === "transferChecked") { const decimals: number = named.parsed.data.decimals; void decimals; }
    const trace = named.instruction.trace.kind;
    void [trace, named.program, named.problem];
}
try { readArtemisTransaction({ transaction: { message: {} } }); } catch (error) {
    if (error instanceof ArtemisIntrospectionError && error.reason === "lookups-unresolved") { const table: string | undefined = error.lookupTableAddress; void table; }
}
void [landedPayer, landedRole, landedSignature, landedFee, landedInner];
// @ts-expect-error a reading is not awaited
void landed.then;
// @ts-expect-error a trace has an index only when it is an outer instruction
void landed.instructions[0].trace.index;
// @ts-expect-error program clients are given as a list
parseArtemisInstructions(landed.instructions, artemisSystemProgram());

import { fetchArtemisLookupTables, decodeArtemisLookupTable, artemisLookupTableAddressesAt, decompileArtemisKitTransactionMessageFetchingLookupTables,
    ArtemisLookupTableError, type ArtemisLookupTable, type ArtemisLookupTables } from "@selenus/artemis-core/lookup-tables";
// Tables by address, or the ones a message or a transaction references, over the typed RPC API.
const tablesAsked: Promise<ArtemisLookupTables> = fetchArtemisLookupTables(structuralRpc, ["table"], { commitment: "confirmed", minContextSlot: 5n, abortSignal: new AbortController().signal });
tablesAsked.then(fetched => {
    const first: ArtemisLookupTable | undefined = fetched.tables[0];
    const loadable: readonly string[] = first?.usableAddresses ?? [];
    const answeredAt: bigint | undefined = fetched.slot;
    const frozenTable: boolean = first?.authority === undefined;
    // The usable view is what the compressor takes; the whole one is what decompiling takes.
    const forSending = compressArtemisKitTransactionMessage({ version: 0 as const, feePayer: { address: "payer" }, instructions: [] }, fetched.usableAddressesByLookupTableAddress);
    const forReading = decompileArtemisKitTransactionMessage(new Uint8Array(80), { addressesByLookupTableAddress: fetched.addressesByLookupTableAddress });
    void [loadable, answeredAt, frozenTable, forSending, forReading];
});
void fetchArtemisLookupTables(structuralRpc, new Uint8Array(80));
void fetchArtemisLookupTables(structuralRpc, { messageBytes: new Uint8Array(80) });
void fetchArtemisLookupTables(structuralRpc, { version: 0, staticAccounts: ["payer"], addressTableLookups: [{ lookupTableAddress: "table", writableIndexes: [0], readonlyIndexes: [] }] });
const rawTable = decodeArtemisLookupTable(new Uint8Array(56));
const laterAddresses: readonly string[] = artemisLookupTableAddressesAt(rawTable, 9n);
const deactivation: bigint = rawTable.deactivationSlot;
const decompiledWithTables: Promise<{ readonly version: "legacy" | 0 | 1 }> = decompileArtemisKitTransactionMessageFetchingLookupTables(new Uint8Array(80), structuralRpc, { lastValidBlockHeight: 9n });
decompiledWithTables.catch(error => {
    if (error instanceof ArtemisLookupTableError && error.reason === "index-out-of-range") { const held: number | undefined = error.length; void [held, error.address, error.slot, error.index]; }
});
void [laterAddresses, deactivation];
// @ts-expect-error a slot is a bigint
artemisLookupTableAddressesAt(rawTable, 9);
// @ts-expect-error tables are fetched from an RPC object, not from a URL
fetchArtemisLookupTables("https://api.devnet.solana.com", ["table"]);
// @ts-expect-error a fetched table is read, not written
rawTable.addresses = [];

import { artemisSol, artemisSolAmounts, artemisTokenAmounts, artemisBinaryAmounts, artemisDecimalAmounts, sumArtemisAmounts, multiplyArtemisAmount, shareOfArtemisAmount, splitArtemisAmount,
    compareArtemisAmounts, rescaleArtemisAmount, toSignedArtemisAmount, artemisAmountToString, formatArtemisAmount, artemisAmountToNumber, artemisLamportsToSol, artemisSolToLamports, ArtemisAmountError,
    type ArtemisSolAmount, type ArtemisDecimalAmount, type ArtemisBinaryAmount, type ArtemisAmounts } from "@selenus/artemis-core/amounts";
// SOL, a token and a binary price, each of a kind described once.
const amountSol: ArtemisSolAmount = artemisSol("1.5", "round");
const amountLamports: bigint = artemisSolToLamports(artemisLamportsToSol(5000n));
const amountUsdcKind = artemisTokenAmounts(6);
const amountUsdc: ArtemisDecimalAmount<"unsigned", 64, 6> = amountUsdcKind.parse("2.5");
const amountPrice: ArtemisBinaryAmount<"unsigned", 64, 32> = artemisBinaryAmounts("unsigned", 64, 32).ratio(1n, 3n, "floor");
const amountAfterSlippage = shareOfArtemisAmount(amountUsdc, 9950n, 10000n, "floor");
const amountParts: readonly ArtemisDecimalAmount<"unsigned", 64, 6>[] = splitArtemisAmount(amountAfterSlippage, [70n, 30n]);
const amountOrder: -1 | 0 | 1 = compareArtemisAmounts(sumArtemisAmounts(amountParts), amountAfterSlippage);
const amountAtNine: ArtemisDecimalAmount<"unsigned", 64, 9> = rescaleArtemisAmount(amountUsdc, 64, 9);
const amountSigned: ArtemisDecimalAmount<"signed", 64, 6> = toSignedArtemisAmount(amountUsdc);
const amountBytes: Uint8Array = amountUsdcKind.encode(amountUsdc);
const amountAfterBytes: number = amountUsdcKind.write(amountUsdc, new Uint8Array(16), 8);
const amountText: string = artemisAmountToString(amountSol, { decimals: 2, rounding: "round", padTrailingZeros: true }) + formatArtemisAmount(new Intl.NumberFormat("en-US"), amountPrice);
const amountNearest: number = artemisAmountToNumber(amountPrice);
const amountKind: ArtemisAmounts<ArtemisSolAmount> = artemisSolAmounts;
const amountWide = artemisDecimalAmounts("signed", 128, 18, { endian: "be" });
const amountWideSize: number | undefined = amountWide.size;
try { multiplyArtemisAmount(amountSol, 2n); } catch (error) {
    if (error instanceof ArtemisAmountError && error.reason === "overflow") { const amountLimit: bigint | undefined = error.max; void [amountLimit, error.result, error.operation]; }
}
declare const amountUnknown: unknown;
if (amountUsdcKind.is(amountUnknown)) { const amountNarrowed: bigint = amountUnknown.raw; void amountNarrowed; }
void [amountLamports, amountOrder, amountAtNine, amountSigned, amountBytes, amountAfterBytes, amountText, amountNearest, amountKind, amountWideSize];
// @ts-expect-error raw units are a bigint
amountUsdcKind.of(5);
// @ts-expect-error a rounding is one of five names
artemisSol("1.5", "up");
// @ts-expect-error an amount is read, not written
amountSol.raw = 1n;
// @ts-expect-error a share is a whole numerator over a whole denominator
shareOfArtemisAmount(amountUsdc, 0.995);

async function searchKeys(signal: AbortSignal) {
    const options = { matches: /^A/, maxAttempts: 512, abortSignal: signal };
    const pair: ArtemisKeyPair = await grindArtemisKeyPair(options);
    const pairs: ArtemisKeyPair[] = await grindArtemisKeyPairs({ ...options, amount: 2 });
    const signer = await grindArtemisKeyPairSigner(options);
    const signers = await grindArtemisKeyPairSigners({ matches: address => address.endsWith("A") });
    for (const key of [pair, ...pairs, signer.keyPair, ...signers.map(s => s.keyPair)]) key.destroy();
}

import { createArtemisKeySearchPool } from "@selenus/artemis-core/key-pool";
async function workerSearch(signal: AbortSignal) {
    const pool = createArtemisKeySearchPool({ workers: 2 });
    try {
        const key: ArtemisKeyPair = await pool.search({ matches: /^Ab/, abortSignal: signal });
        key.destroy();
    } finally {
        await pool.close();
    }
}

import { createArtemisActionStore, createArtemisStreamStore, createArtemisSlotTrackedStore, createArtemisDataPublisher, artemisDataPublisherFromEventTarget, demultiplexArtemisDataPublisher,
    iterateArtemisDataPublisher, iterateArtemisStore, selectArtemisStore, ArtemisReactiveError, type ArtemisActionState, type ArtemisStreamState, type ArtemisStore, type ArtemisSlotted } from "@selenus/artemis-core/reactive";
// A request, a subscription, and one store that follows both by slot.
const storeBalance = createArtemisActionStore(async (signal: AbortSignal, address: string): Promise<ArtemisSlotted<bigint>> => ({ context: { slot: 1 }, value: BigInt(address.length) }));
const storeBalanceState: ArtemisActionState<ArtemisSlotted<bigint>> = storeBalance.getState();
const storeBalancePromise: Promise<ArtemisSlotted<bigint>> = storeBalance.withSignal(new AbortController().signal).dispatchAsync("address");
// @ts-expect-error the action takes an address
storeBalance.dispatch(5);
const storeSocket = createArtemisDataPublisher({ onListenerError: error => console.error(error) });
const storeBySubscription = demultiplexArtemisDataPublisher(storeSocket, "message", (message: { subscription: number; result: unknown }) => ["subscription:" + message.subscription, message.result]);
const storeEndSubscription: () => void = storeBySubscription.on("subscription:7", () => {});
const storeNotifications = createArtemisStreamStore<ArtemisSlotted<{ lamports: bigint }>>({ createDataPublisher: () => storeBySubscription, dataChannelName: "subscription:7", errorChannelName: "error" });
const storeNotificationState: ArtemisStreamState<ArtemisSlotted<{ lamports: bigint }>> = storeNotifications.getState();
const storeFromIterable = createArtemisStreamStore<number>({ iterate: signal => iterateArtemisDataPublisher<number>({ abortSignal: signal, dataChannelName: "slot", dataPublisher: storeSocket, errorChannelName: "error" }) });
const storeAccount = createArtemisSlotTrackedStore({
    initialValueSource: () => createArtemisActionStore(async (): Promise<ArtemisSlotted<bigint>> => ({ context: { slot: 2n }, value: 5n })),
    initialValueMapper: lamports => lamports,
    streamSource: { reactiveStore: () => storeNotifications },
    streamValueMapper: account => account.lamports
});
const storeLamports: ArtemisStore<bigint | undefined> = selectArtemisStore(storeAccount, state => state.data?.value);
const storeUnsubscribe: () => void = storeLamports.subscribe(() => {});
const storeValues: AsyncIterable<ArtemisSlotted<bigint>> = iterateArtemisStore(storeAccount, new AbortController().signal, answer => answer.value > 0n);
const storeEvents = artemisDataPublisherFromEventTarget(new EventTarget());
// @ts-expect-error a stream source opens a publisher or an iterable, not both
createArtemisStreamStore<number>({ iterate: () => storeValues, dataChannelName: "slot" });
const storeErrorReason: "closed-without-error" | "backlog" | "busy" = new ArtemisReactiveError().reason;
void [storeBalanceState, storeBalancePromise, storeEndSubscription, storeNotificationState, storeFromIterable, storeUnsubscribe, storeEvents, storeErrorReason];

// Typed signers: an ML-DSA-44 key, the address it signs for, and a V2 transaction it pays for.
import { ARTEMIS_SIGNATURE_SCHEMES, ARTEMIS_TYPED_SIGNER_PROPOSAL, PROPOSED_V2_LIMITS, artemisShake256, createArtemisMlDsaKeyPair, generateArtemisMlDsaKeyPair,
    createArtemisMlDsaVerifier, verifyArtemisMlDsaSignature, findArtemisTypedSignerAddress, createArtemisTypedSignerAddress, measureArtemisV2, compileArtemisV2,
    inspectArtemisV2Transaction, signArtemisV2Transaction, createArtemisV2Verifier, verifyArtemisV2Transaction,
    type ArtemisMlDsaKeyPair, type ArtemisMlDsaVerifier, type ArtemisTypedSignerAddress, type ArtemisV2Compiled, type ArtemisV2Footprint,
    type ArtemisV2Inspection, type ArtemisV2Verification, type ArtemisV2SignerStatus } from "@selenus/artemis-core/typed-signers";
const typedSeed = new Uint8Array(32).fill(9);
const typedPair: ArtemisMlDsaKeyPair = createArtemisMlDsaKeyPair(typedSeed, { extractable: true });
const typedFresh: ArtemisMlDsaKeyPair = generateArtemisMlDsaKeyPair({ random: out => out.fill(3), derivation: "fips-204" });
// The same seed is an Ed25519 key as well, at another address.
const typedClassic = createArtemisKeyPair(typedSeed);
const typedSignature: Uint8Array = typedPair.sign(artemisShake256(typedSeed, 64), { deterministic: true, context: new Uint8Array(0) });
const typedVerifier: ArtemisMlDsaVerifier = createArtemisMlDsaVerifier(typedPair.publicKey);
const typedAccepted: boolean = typedVerifier.verify(typedSignature, typedSeed) || verifyArtemisMlDsaSignature(typedPair.publicKey, typedSignature, typedSeed);
const typedWhere: ArtemisTypedSignerAddress = findArtemisTypedSignerAddress({ scheme: ARTEMIS_SIGNATURE_SCHEMES.mlDsa44.id, publicKey: typedPair.publicKey });
const typedSame: boolean = createArtemisTypedSignerAddress({ scheme: 1, publicKey: typedPair.publicKey, bump: typedWhere[1] }) === typedPair.address;
const typedInput = { feePayer: decodeArtemisAddress(typedPair.address), recentBlockhash: new Uint8Array(32), instructions: [], typedSigners: [typedPair] };
const typedSize: ArtemisV2Footprint = measureArtemisV2(typedInput);
const typedCompiled: ArtemisV2Compiled = compileArtemisV2({ ...typedInput, limits: PROPOSED_V2_LIMITS });
const typedSigned: Uint8Array = signArtemisV2Transaction(typedCompiled.transactionBytes, [typedPair, typedClassic], { deterministic: true });
const typedView: ArtemisV2Inspection = inspectArtemisV2Transaction(typedSigned);
const typedKey: Uint8Array | undefined = typedView.getSignerPublicKey(0);
const typedReport: ArtemisV2Verification = verifyArtemisV2Transaction(typedSigned);
const typedStatus: ArtemisV2SignerStatus = createArtemisV2Verifier({ keys: 64 })(typedSigned).signers[0].status;
const typedVersion: 130 = ARTEMIS_TYPED_SIGNER_PROPOSAL.versionByte;
// @ts-expect-error a key pair is made from bytes, not from an address
createArtemisMlDsaKeyPair(typedPair.address);
// @ts-expect-error there is no such derivation
createArtemisMlDsaKeyPair(typedSeed, { derivation: "bip-32" });
// @ts-expect-error a signer status is one of four
const typedWrong: ArtemisV2SignerStatus = "expired";
void [typedFresh, typedAccepted, typedSame, typedSize, typedKey, typedReport, typedStatus, typedVersion, typedWrong];

import {
    createArtemisSubtleCrypto, installArtemisWebCrypto, isArtemisCryptoKey,
    type ArtemisCryptoKey, type ArtemisCryptoKeyPair, type ArtemisJsonWebKey, type ArtemisSubtleCrypto, type ArtemisWebCryptoInstallation
} from "@selenus/artemis-core/webcrypto";
const subtleOwn: ArtemisSubtleCrypto = createArtemisSubtleCrypto({ random: bytes => { bytes.fill(1); } });
const subtleInstalled: ArtemisWebCryptoInstallation = installArtemisWebCrypto({ target: {}, ed25519: "auto", digest: "artemis", random: bytes => { bytes.fill(1); } });
const subtleServer: "artemis" | "host" | "undecided" = subtleInstalled.ed25519;
async function subtleRound(): Promise<boolean> {
    const pair: ArtemisCryptoKeyPair = await subtleOwn.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    // The key has the shape the platform's declarations give a CryptoKey.
    const platformKey: CryptoKey = pair.privateKey;
    const jwk: ArtemisJsonWebKey = await subtleOwn.exportKey("jwk", pair.privateKey);
    const again: ArtemisCryptoKey = await subtleOwn.importKey("jwk", jwk, "Ed25519", false, ["sign"]);
    const pkcs8: ArrayBuffer = await subtleOwn.exportKey("pkcs8", pair.privateKey);
    const signature: ArrayBuffer = await subtleOwn.sign("Ed25519", again, new DataView(new ArrayBuffer(4)));
    const digest: ArrayBuffer = await subtleOwn.digest("SHA-512", new Uint16Array(2));
    void [platformKey, pkcs8, digest, isArtemisCryptoKey(again)];
    return subtleOwn.verify("Ed25519", pair.publicKey, signature, new ArrayBuffer(4));
}
void [subtleServer, subtleRound, subtleInstalled.ready(), subtleInstalled.uninstall];
// @ts-expect-error raw key data is bytes, not text
subtleOwn.importKey("raw", "key", "Ed25519", true, ["verify"]);
// @ts-expect-error a usage is one SubtleCrypto names
subtleOwn.generateKey("Ed25519", true, ["seal"]);

import {
    ARTEMIS_SOLANA_ERROR_CODES, ArtemisSolanaError, isArtemisSolanaError, artemisSolanaErrorName, artemisErrorFromJsonRpcError, artemisErrorFromTransactionError,
    artemisErrorFromInstructionError, unwrapArtemisSimulationError, toArtemisSolanaError, encodeArtemisSolanaErrorContext, decodeArtemisSolanaErrorContext,
    decodeArtemisSolanaErrorMessage, type ArtemisSolanaErrorCode, type ArtemisSolanaErrorContext, type ArtemisSolanaErrorName, type ArtemisInstructionErrorCode
} from "@selenus/artemis-core/errors";
// A code is its literal number, and a check with a code tells the compiler what the context holds.
const codedBlockhash: 7050008 = ARTEMIS_SOLANA_ERROR_CODES.TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND;
const codedAny: ArtemisSolanaErrorCode = ARTEMIS_SOLANA_ERROR_CODES.JSON_RPC__PARSE_ERROR;
const codedMade: ArtemisSolanaError<1> = new ArtemisSolanaError(ARTEMIS_SOLANA_ERROR_CODES.BLOCK_HEIGHT_EXCEEDED, { currentBlockHeight: 2n, lastValidBlockHeight: 1n, cause: new Error("why") });
const codedHeight: bigint = codedMade.context.currentBlockHeight;
const codedNamed: "SolanaError" = codedMade.name;
function codedRead(error: unknown): string {
    if (isArtemisSolanaError(error, ARTEMIS_SOLANA_ERROR_CODES.INSTRUCTION_ERROR__CUSTOM)) return "program error " + error.context.code.toString(16) + " in instruction " + error.context.index;
    if (isArtemisSolanaError(error, ARTEMIS_SOLANA_ERROR_CODES.TRANSACTION_ERROR__DUPLICATE_INSTRUCTION)) return "instruction " + error.context.index.toFixed(0);
    if (isArtemisSolanaError(error, ARTEMIS_SOLANA_ERROR_CODES.INVALID_NONCE)) return error.context.actualNonceValue;
    if (isArtemisSolanaError(error)) return artemisSolanaErrorName(error.context.__code) ?? String(error.context.__code);
    return "not coded";
}
const codedFromNode: ArtemisSolanaError = artemisErrorFromJsonRpcError({ code: -32002, message: "Transaction simulation failed", data: { err: "BlockhashNotFound", logs: [] } });
const codedCause: unknown = unwrapArtemisSimulationError(codedFromNode);
const codedInstruction: ArtemisSolanaError<ArtemisInstructionErrorCode> = artemisErrorFromInstructionError(0, { Custom: 1 });
const codedContext: ArtemisSolanaErrorContext<4615026> = { __code: 4615026, code: 1, index: 0 };
const codedText: string = encodeArtemisSolanaErrorContext(artemisErrorFromTransactionError({ DuplicateInstruction: 3 }).context);
const codedBack: { [key: string]: string } | null = decodeArtemisSolanaErrorContext(codedText);
const codedMessage = decodeArtemisSolanaErrorMessage("Solana error #7050008");
const codedMessageName: ArtemisSolanaErrorName | undefined = codedMessage?.name;
const codedOther: Error | ArtemisSolanaError = toArtemisSolanaError(new Error("x"));
void [codedBlockhash, codedAny, codedHeight, codedNamed, codedRead, codedCause, codedInstruction, codedContext, codedBack, codedMessageName, codedOther];
// @ts-expect-error the context of this code has no such member
codedMade.context.slot;
// @ts-expect-error a context is frozen
codedMade.context.currentBlockHeight = 3n;
// @ts-expect-error the literal is this code's number and no other
const codedWrong: 7050009 = ARTEMIS_SOLANA_ERROR_CODES.TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND;
void codedWrong;

import {
    createArtemisClient, extendArtemisClient, withArtemisCleanup, disposeArtemisClient, buildArtemisClient, createArtemisRpcInterfaces, createArtemisMinimumBalance,
    type ArtemisClient, type ArtemisClientAccount, type ArtemisClientPlugin, type ArtemisDisposable
} from "@selenus/artemis-core/client";
import { createArtemisRpc as createClientRpc } from "@selenus/artemis-core/rpc-api";
const clientRpc = createClientRpc("http://127.0.0.1:8899");
const withRpc: ArtemisClientPlugin<{}, { readonly rpc: typeof clientRpc }> = value => extendArtemisClient(value, { rpc: clientRpc });
const clientBuilt = createArtemisClient().use(withRpc).use(value => extendArtemisClient(value, createArtemisRpcInterfaces(value.rpc, { maxAgeMs: 60000 })))
    .use(value => withArtemisCleanup(value, () => {}));
const clientHeld: ArtemisClient<{ readonly rpc: typeof clientRpc }> = createArtemisClient().use(withRpc);
// Lamports and addresses are an ordinary bigint and string to code that does not use Kit.
const clientBalance: Promise<bigint> = clientBuilt.getMinimumBalance(165);
const clientAccounts: Promise<ArtemisClientAccount[]> = clientBuilt.fetchAccounts(["11111111111111111111111111111111"]);
async function clientOwner(): Promise<string | undefined> {
    const [first] = await clientBuilt.fetchAccounts(["11111111111111111111111111111111"]);
    return first !== undefined && first.exists ? first.programAddress + first.data.length + first.lamports : first?.address;
}
// Checked with a library that has no Disposable: the declarations must not need one.
const clientDisposable: ArtemisDisposable = clientBuilt;
const clientPending: PromiseLike<ArtemisClient<{ readonly late: number }>> = createArtemisClient().use(async value => extendArtemisClient(value, { late: 1 }));
const clientListed = buildArtemisClient([withRpc, (value: { readonly rpc: typeof clientRpc }) => extendArtemisClient(value, createArtemisMinimumBalance(value.rpc))]);
const clientListedBalance: Promise<bigint> = clientListed.getMinimumBalance(0, { withoutHeader: true });
disposeArtemisClient(clientBuilt);
void [clientHeld, clientBalance, clientAccounts, clientOwner, clientDisposable, clientPending, clientListedBalance];
// @ts-expect-error the space is a number of bytes
clientBuilt.getMinimumBalance("165");
// @ts-expect-error a cleanup is a function
withArtemisCleanup(clientBuilt, "close");

import { encodeArtemisKeyFile, decodeArtemisKeyFile, createArtemisKeyPair as createFileKeyPair } from "@selenus/artemis-core/keys";
import { writeArtemisKeyFile, readArtemisKeyFile, type ArtemisKeyFileRead, type ArtemisKeyFileWritten } from "@selenus/artemis-core/key-files";
import { iterateArtemisSlotTracked, type ArtemisSlotted as SlotTrackedItem } from "@selenus/artemis-core/reactive";
const fileBytes: Uint8Array = encodeArtemisKeyFile(createFileKeyPair(new Uint8Array(32), { extractable: true }));
const fileSecret: Uint8Array = decodeArtemisKeyFile(fileBytes);
async function fileRound(): Promise<string> {
    const written: ArtemisKeyFileWritten = await writeArtemisKeyFile("id.json", fileSecret, { replaceExisting: false });
    const read: ArtemisKeyFileRead = await readArtemisKeyFile(written.path);
    return read.keyPair.address + String(read.ownerOnly) + String(written.ownerOnly);
}
async function slotTrackedRound(signal: AbortSignal): Promise<SlotTrackedItem<string>[]> {
    const seen: SlotTrackedItem<string>[] = [];
    for await (const item of iterateArtemisSlotTracked({
        abortSignal: signal,
        rpcRequest: clientRpc.getBalance("11111111111111111111111111111111"),
        rpcValueMapper: (lamports: bigint) => lamports.toString(),
        rpcSubscriptionRequest: { subscribe: async () => (async function* () { yield { context: { slot: 1n }, value: 5 }; })() },
        rpcSubscriptionValueMapper: (lamports: number) => lamports.toFixed(0)
    })) seen.push(item);
    return seen;
}
void [fileRound, slotTrackedRound];
// @ts-expect-error a key file is bytes or text
decodeArtemisKeyFile(5);
// @ts-expect-error both mappers give the same kind of value
iterateArtemisSlotTracked({ abortSignal: new AbortController().signal, rpcRequest: clientRpc.getBalance("x"), rpcValueMapper: (v: bigint) => v, rpcSubscriptionRequest: { subscribe: async () => (async function* () { yield { context: { slot: 1n }, value: 5 }; })() }, rpcSubscriptionValueMapper: (v: number) => String(v) }).next().then((step: IteratorResult<SlotTrackedItem<bigint>>) => step);

// Sysvars, promises, pipe and the rest of Kit's accounts package, through the index and the subpaths.
import * as sysvarIndex from "@selenus/artemis-core";
import {
    ARTEMIS_SYSVAR_ADDRESSES, artemisSysvarCodec, artemisEpochSchedule, artemisRentExemptMinimum, artemisStakeActivation,
    readArtemisSlotHistory, readArtemisSlotHashes, readArtemisStakeHistory, fetchArtemisSysvar, fetchArtemisSysvars, fetchArtemisStakeActivations,
    type ArtemisSysvarName, type ArtemisSysvarRecords, type ArtemisSlotHistoryCheck, type ArtemisStakeStatus, type ArtemisStakeActivations
} from "@selenus/artemis-core/sysvars";
import { artemisSafeRace, getArtemisAbortablePromise, isArtemisAbortError } from "@selenus/artemis-core/promises";
import { artemisPipe } from "@selenus/artemis-core/functional";
import {
    ARTEMIS_BASE_ACCOUNT_SIZE, decodeArtemisAccount, assertArtemisAccountExists, assertArtemisAccountsExist, assertArtemisAccountDecoded, assertArtemisAccountsDecoded,
    fetchArtemisParsedAccount, fetchArtemisParsedAccounts, parseArtemisParsedAccount, parseArtemisBase58Account, type ArtemisJsonParsedData
} from "@selenus/artemis-core/accounts";
const sysvarCodecViaIndex: typeof artemisSysvarCodec = sysvarIndex.artemisSysvarCodec;
const sysvarPipeViaIndex: typeof artemisPipe = sysvarIndex.artemisPipe;
const sysvarRaceViaIndex: typeof artemisSafeRace = sysvarIndex.artemisSafeRace;
const sysvarParsedViaIndex: typeof fetchArtemisParsedAccount = sysvarIndex.fetchArtemisParsedAccount;
const sysvarNames: ArtemisSysvarName[] = ["clock", "epochRewards", "epochSchedule", "lastRestartSlot", "recentBlockhashes", "rent", "slotHashes", "slotHistory", "stakeHistory"];
const sysvarAddress: string = ARTEMIS_SYSVAR_ADDRESSES.slotHashes;
const sysvarRent: ArtemisSysvarRecords["rent"] = artemisSysvarCodec("rent").decode(new Uint8Array(17));
const sysvarRentBytes: Uint8Array = artemisSysvarCodec("rent").encode({ lamportsPerByteYear: 3480n, exemptionThreshold: 2, burnPercent: 50 });
const sysvarMinimum: bigint = artemisRentExemptMinimum({ lamportsPerByte: "2575" }, 0);
const sysvarCheck: ArtemisSlotHistoryCheck = readArtemisSlotHistory(new Uint8Array(131097)).check(5);
const sysvarHashSlot: bigint = readArtemisSlotHashes(new Uint8Array(8)).slotAt(0);
const sysvarStakeHistory = readArtemisStakeHistory(new Uint8Array(8));
const sysvarSchedule = artemisEpochSchedule({ slotsPerEpoch: 432000, leaderScheduleSlotOffset: 432000, warmup: false, firstNormalEpoch: 0, firstNormalSlot: 0 });
const sysvarEpochAndIndex: [bigint, bigint] = sysvarSchedule.getEpochAndSlotIndex(534355293);
const sysvarStatus: ArtemisStakeStatus = artemisStakeActivation({ stake: "5", activationEpoch: 0, deactivationEpoch: 18446744073709551615n }, { epoch: 1n, history: sysvarStakeHistory, newRateEpoch: null });
const sysvarPiped: string = artemisPipe(1, n => n + 1, n => String(n));
void [sysvarCodecViaIndex, sysvarPipeViaIndex, sysvarRaceViaIndex, sysvarParsedViaIndex, sysvarNames, sysvarAddress, sysvarRent, sysvarRentBytes, sysvarMinimum, sysvarCheck, sysvarHashSlot, sysvarEpochAndIndex, sysvarStatus, sysvarPiped, ARTEMIS_BASE_ACCOUNT_SIZE satisfies 128];
async function sysvarFetching(signal: AbortSignal): Promise<unknown[]> {
    const clock = await fetchArtemisSysvar(structuralRpc, "clock", { abortSignal: signal, commitment: "confirmed" });
    const readers = await fetchArtemisSysvars(structuralRpc, ["rent", "slotHistory"], { inPlace: true, minContextSlot: clock.slot });
    const present: boolean = readers.slotHistory.has(clock.slot);
    const records = await fetchArtemisSysvars(structuralRpc, ["clock", "stakeHistory"]);
    const newestEpoch: bigint | undefined = records.stakeHistory[0]?.epoch;
    const activations: ArtemisStakeActivations<"a" | "b"> = await fetchArtemisStakeActivations(structuralRpc, ["a", "b"] as const, { maxConcurrentRequests: 2 });
    const given = await fetchArtemisStakeActivations({ getMultipleAccounts: (addresses: readonly string[], config: object) => structuralRpc.getMultipleAccounts(addresses, config) }, ["c"], { epochSchedule: sysvarSchedule });
    const abortable: number = await getArtemisAbortablePromise(Promise.resolve(1), signal);
    const raced: string | number = await artemisSafeRace([Promise.resolve("a"), Promise.resolve(2)]);
    const raw = await fetchArtemisAccount(structuralRpc, ARTEMIS_SYSVAR_ADDRESSES.clock);
    const decoded = decodeArtemisAccount(raw, artemisSysvarCodec("clock"));
    const decodedSlot: bigint | undefined = decoded.exists ? decoded.data.slot : undefined;
    const parsed = await fetchArtemisParsedAccount<{ readonly lamportsPerByte: string }>(structuralRpc, ARTEMIS_SYSVAR_ADDRESSES.rent);
    const price: string | undefined = parsed.exists && !(parsed.data instanceof Uint8Array) ? parsed.data.lamportsPerByte : undefined;
    const many = await fetchArtemisParsedAccounts(structuralRpc, ["a", "b"], { maxConcurrentRequests: 2 });
    assertArtemisAccountsExist(many);
    assertArtemisAccountsDecoded(many);
    const one = parseArtemisParsedAccount("a", null);
    assertArtemisAccountExists(one);
    assertArtemisAccountDecoded(one);
    const shaped: ArtemisJsonParsedData = one.data;
    const base58 = parseArtemisBase58Account("a", null);
    return [present, newestEpoch, activations.activations[0]?.state, given.epoch, abortable, raced, decodedSlot, price, shaped.parsedAccountMeta, base58.exists, isArtemisAbortError(null)];
}
void sysvarFetching;
// @ts-expect-error a schedule needs warmup
artemisEpochSchedule({ slotsPerEpoch: 1, leaderScheduleSlotOffset: 1, firstNormalEpoch: 0, firstNormalSlot: 0 });
// @ts-expect-error a list sysvar has no fixed size
void artemisSysvarCodec("slotHashes").fixedSize;
// @ts-expect-error without a schedule the RPC must answer getEpochSchedule
fetchArtemisStakeActivations({ getMultipleAccounts: structuralRpc.getMultipleAccounts }, []);
// @ts-expect-error space is a number of bytes
artemisRentExemptMinimum({ lamportsPerByte: 2575 }, "165");

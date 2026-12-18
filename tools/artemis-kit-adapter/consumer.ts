import { address, type TransactionPartialSigner, type TransactionSendingSigner } from "@solana/kit";
import {
    createArtemisKitPartialSigner, createArtemisKitSendingSigner,
    type ArtemisCompiledSubmissionBridge
} from "@selenus/artemis-kit-adapter";

declare const bridge: ArtemisCompiledSubmissionBridge;
const account = address("11111111111111111111111111111111");
const partial: TransactionPartialSigner<"11111111111111111111111111111111"> =
    createArtemisKitPartialSigner(account, bridge);
const sending: TransactionSendingSigner = createArtemisKitSendingSigner(account, bridge);
void [partial, sending];
// @ts-expect-error the independent package cannot discover an implicit native host
createArtemisKitPartialSigner(account);
// @ts-expect-error a sending signer requires the submitCompiledMessages capability
createArtemisKitSendingSigner(account, { signCompiledMessages: bridge.signCompiledMessages });

import { createSolanaRpcFromTransport, type RpcTransport } from "@solana/kit";
import { createArtemisKitRpcTransport, type ArtemisRawRpcHost, type ArtemisRpcTextCodec } from "@selenus/artemis-kit-adapter/rpc";
declare const host: ArtemisRawRpcHost;
declare const codec: ArtemisRpcTextCodec;
const transport: RpcTransport = createArtemisKitRpcTransport(host, codec);
const rpc = createSolanaRpcFromTransport(transport);
void rpc;
// @ts-expect-error lossless codec and transport host must be explicit
createArtemisKitRpcTransport(host);

import { artemisRpcJsonCodec } from "@selenus/artemis-kit-adapter/json";
const nativeJsonTransport: RpcTransport = createArtemisKitRpcTransport(host, artemisRpcJsonCodec);
void createSolanaRpcFromTransport(nativeJsonTransport);

import { createArtemisFetchRpcHost } from "@selenus/artemis-kit-adapter/rpc";
const httpHost: ArtemisRawRpcHost = createArtemisFetchRpcHost("https://rpc.example.test");
const httpTransport: RpcTransport = createArtemisKitRpcTransport(httpHost, artemisRpcJsonCodec);
void createSolanaRpcFromTransport(httpTransport);

import { createArtemisNativeRpcHost, type ArtemisNativeRawRpcBridge } from "./native-raw-rpc.cjs";
declare const nativeBridge: ArtemisNativeRawRpcBridge;
const nativeHost: ArtemisRawRpcHost = createArtemisNativeRpcHost(nativeBridge);
const nativeTransport: RpcTransport = createArtemisKitRpcTransport(nativeHost, artemisRpcJsonCodec);
void createSolanaRpcFromTransport(nativeTransport);

import { compileArtemisV1, measureArtemisV1, type ArtemisV1Input } from "@selenus/artemis-kit-adapter/v1";
declare const v1Input: ArtemisV1Input;
const v1Compiled = compileArtemisV1(v1Input);
const v1Footprint = measureArtemisV1(v1Input);
void [v1Compiled.messageBytes, v1Footprint.transactionBytes];

import { prepareArtemisV1 } from "@selenus/artemis-kit-adapter/v1";
const preparedV1 = prepareArtemisV1(v1Input);
const rematerializedV1 = preparedV1.materialize(v1Input.recentBlockhash, v1Input.config);
void [preparedV1.measure(v1Input.config), rematerializedV1.signatureBytes];

import { prepareArtemisV1WithBudget } from "@selenus/artemis-kit-adapter/v1";
const normalizedV1 = prepareArtemisV1WithBudget(v1Input);
void [normalizedV1.resolveConfig(v1Input.config),normalizedV1.materialize(v1Input.recentBlockhash,v1Input.config)];

import { decodeArtemisAddress, encodeArtemisAddress } from "@selenus/artemis-kit-adapter/address";
const addressBytes: Uint8Array = decodeArtemisAddress(account);
const encodedAddress: string = encodeArtemisAddress(addressBytes);
void encodedAddress;

import { prepareArtemisLegacy, compileArtemisLegacy, inspectArtemisLegacyTransaction, type ArtemisLegacyInput } from "@selenus/artemis-kit-adapter/legacy";
declare const legacyInput: ArtemisLegacyInput;
const inspected = inspectArtemisLegacyTransaction(compileArtemisLegacy(legacyInput).transactionBytes);
void inspected.resolveAccounts(legacyInput.lookupTables);
const legacyPrepared = prepareArtemisLegacy(legacyInput);
void [legacyPrepared.measure(), compileArtemisLegacy(legacyInput), legacyPrepared.materialize(legacyInput.recentBlockhash)];

import { type Codec, getStructCodec, getU8Codec } from "@solana/kit";
import { compileArtemisLayout, asArtemisCodec, offsetArtemisCodec } from "@selenus/artemis-kit-adapter/binary";
const optionalWord: Codec<number | null> = offsetArtemisCodec(asArtemisCodec(compileArtemisLayout({
    kind: "option", tag: "none", item: "u16", noneValue: Uint8Array.of(255, 255)
})), { postOffset: ({ preOffset }) => preOffset });
void optionalWord;
const artemisI256: Codec<bigint> = asArtemisCodec(compileArtemisLayout("i256"));
const artemisF32: Codec<number> = asArtemisCodec(compileArtemisLayout("f32"));
void [artemisI256, artemisF32];
const artemisU64: Codec<bigint> = asArtemisCodec(compileArtemisLayout("u64"));
const artemisString: Codec<string> = asArtemisCodec(compileArtemisLayout({kind:"utf8",maxLength:64}));
const mixedRecord = getStructCodec([["tag",getU8Codec()],["amount",artemisU64],["name",artemisString]]);
const mixedBytes = mixedRecord.encode({tag:1,amount:18446744073709551615n,name:"Artemis"});
const mixedDecoded:bigint = mixedRecord.decode(mixedBytes).amount;
void mixedDecoded;
// A token-program style record with fixed authority slots, used as a member of a Kit codec.
const artemisMint = asArtemisCodec(compileArtemisLayout({kind:"struct",fields:[
    ["mintAuthority",{kind:"option",item:{kind:"bytes",length:32},tag:"u32",fixed:true}],
    ["supply","u64"],["decimals","u8"],["isInitialized","bool"],
    ["freezeAuthority",{kind:"option",item:{kind:"bytes",length:32},tag:"u32",fixed:true}]]}));
const mintCodec: Codec<{ mintAuthority: Uint8Array | null; supply: bigint; decimals: number; isInitialized: boolean; freezeAuthority: Uint8Array | null }> = artemisMint;
const wrappedMint = getStructCodec([["version",getU8Codec()],["mint",artemisMint]]);
const wrappedSupply:bigint = wrappedMint.decode(wrappedMint.encode({version:1,mint:{mintAuthority:null,supply:1n,decimals:9,isInitialized:true,freezeAuthority:null}})).mint.supply;
const artemisState: Codec<"uninitialized"|"initialized"|"frozen"> = asArtemisCodec(compileArtemisLayout({kind:"enum",variants:["uninitialized","initialized","frozen"]}));
const artemisOwner: Codec<string> = asArtemisCodec(compileArtemisLayout("address"));
void [mintCodec, wrappedSupply, artemisState, artemisOwner];

import { type VariableSizeCodec, addCodecSizePrefix, getU32Codec } from "@solana/kit";
import { createArtemisTextCodec } from "@selenus/artemis-kit-adapter/text";
const textPrimitive: VariableSizeCodec<string> = createArtemisTextCodec("base64");
const prefixedText = addCodecSizePrefix(textPrimitive, getU32Codec());
const prefixedTextValue: string = prefixedText.decode(prefixedText.encode("Zm9v"));
void prefixedTextValue;

import { createSolanaRpcSubscriptionsFromTransport, type RpcSubscriptionsTransport } from "@solana/kit";
import { createArtemisKitSubscriptionsTransport, type ArtemisSubscriptionSession, type ArtemisSubscriptionPool } from "@selenus/artemis-kit-adapter/realtime";
declare const subscriptionSession: ArtemisSubscriptionSession;
declare const subscriptionPool: ArtemisSubscriptionPool;
const pooledTransport: RpcSubscriptionsTransport = createArtemisKitSubscriptionsTransport(subscriptionPool);
void pooledTransport;
const subscriptionsTransport: RpcSubscriptionsTransport = createArtemisKitSubscriptionsTransport(subscriptionSession, { queueCapacity: 64 });
const kitSubscriptions = createSolanaRpcSubscriptionsFromTransport(subscriptionsTransport);
async function subscriptionConsumerFixture(abortSignal: AbortSignal) {
    for await (const event of await kitSubscriptions.slotNotifications().subscribe({ abortSignal })) {
        const slot: bigint = event.slot;
        void slot;
        break;
    }
}
void subscriptionConsumerFixture;

import {
    AccountRole, appendTransactionMessageInstruction, compileTransaction, createTransactionMessage, getTransactionEncoder,
    pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Blockhash, type Transaction
} from "@solana/kit";
import {
    compileArtemisKitTransaction, compressArtemisKitTransactionMessage, decodeArtemisKitTransaction,
    decompileArtemisKitTransactionMessage, encodeArtemisKitTransaction, measureArtemisKitTransaction
} from "@selenus/artemis-kit-adapter/transaction";
declare const recentBlockhash: Blockhash;
const kitMessage = pipe(
    createTransactionMessage({ version: 0 }),
    m => setTransactionMessageFeePayer(account, m),
    m => setTransactionMessageLifetimeUsingBlockhash({ blockhash: recentBlockhash, lastValidBlockHeight: 1n }, m),
    m => appendTransactionMessageInstruction({ programAddress: account, accounts: [{ address: account, role: AccountRole.READONLY }], data: new Uint8Array(1) }, m)
);
// A Kit message compiles without a cast; naming Kit's type carries its brands onward.
const kitTransaction = compileArtemisKitTransaction<Transaction>(kitMessage);
const kitEncoded = getTransactionEncoder().encode(kitTransaction);
const artemisEncoded: Uint8Array = encodeArtemisKitTransaction(compileTransaction(kitMessage));
const kitDecoded: Transaction = decodeArtemisKitTransaction<Transaction>(kitEncoded);
const kitMessageSize: number = measureArtemisKitTransaction(kitMessage).transactionBytes;
const kitCompressed: typeof kitMessage = compressArtemisKitTransactionMessage(kitMessage, { [account]: [account] });
const kitRebuilt = decompileArtemisKitTransactionMessage(kitTransaction.messageBytes, { lastValidBlockHeight: 1n });
void [artemisEncoded, kitDecoded, kitMessageSize, compileTransaction(kitCompressed), kitRebuilt.feePayer.address];
// @ts-expect-error a message needs a fee payer before it can be compiled
compileArtemisKitTransaction(createTransactionMessage({ version: 0 }));

import {
    createKeyPairSignerFromPrivateKeyBytes, setTransactionMessageFeePayerSigner, signTransactionMessageWithSigners,
    type Address, type MessagePartialSigner, type ProgramDerivedAddress, type Signature, type SignatureBytes
} from "@solana/kit";
import {
    createArtemisAddressWithSeed, createArtemisKeyPair, createArtemisProgramAddress, decodeArtemisSignature, encodeArtemisSignature,
    findArtemisProgramAddress, generateArtemisKeyPair, isArtemisOnCurve, verifyArtemisSignature, createArtemisVerifier, artemisSha256, type ArtemisKeyPair, type ArtemisVerifier
} from "@selenus/artemis-kit-adapter/keys";
import {
    createArtemisKeyPairSigner, createArtemisNoopSigner, getArtemisKitTransactionSignature, partiallySignArtemisKitTransaction,
    signAndSendArtemisKitTransactionMessage, signArtemisKitTransaction, signArtemisKitTransactionMessage, verifyArtemisKitTransaction
} from "@selenus/artemis-kit-adapter/signers";
const ownKey: ArtemisKeyPair = createArtemisKeyPair(new Uint8Array(32), { extractable: true });
const ownSignature: Uint8Array = ownKey.sign(new Uint8Array(1));
const ownVerifier: ArtemisVerifier = createArtemisVerifier(ownKey.address);
const ownVerified: boolean = verifyArtemisSignature(ownKey.address, ownSignature, new Uint8Array(1)) && ownVerifier.verify(ownSignature, new Uint8Array(1));
const [derivedAddress, derivedBump]: readonly [string, number] = findArtemisProgramAddress({ programAddress: account, seeds: ["vault", ownKey.publicKey] });
const derivedForKit: ProgramDerivedAddress = [derivedAddress as Address, derivedBump as ProgramDerivedAddress[1]];
const seeded: string = createArtemisAddressWithSeed({ baseAddress: account, programAddress: account, seed: "stake" });
const created: string = createArtemisProgramAddress({ programAddress: account, seeds: [new Uint8Array(1)] });
const signatureText: string = encodeArtemisSignature(decodeArtemisSignature(encodeArtemisSignature(ownSignature)));
void [ownVerified, derivedForKit, seeded, created, signatureText, isArtemisOnCurve(account), artemisSha256(ownSignature), generateArtemisKeyPair().address];
// An Artemis signer is a Kit partial signer once Kit's address and signature brands are named.
const ownSigner = createArtemisKeyPairSigner<Address, SignatureBytes>(ownKey);
const asKitSigner: MessagePartialSigner & TransactionPartialSigner = ownSigner;
const withOwnSigner = setTransactionMessageFeePayerSigner(asKitSigner, kitMessage);
const signedByKit: Promise<Transaction> = signTransactionMessageWithSigners(withOwnSigner);
// A Kit message carrying Kit signers is signed here without a cast, and the result is Kit's transaction type.
async function signerFixture(): Promise<Signature> {
    const kitSigner = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32));
    const withKitSigner = setTransactionMessageFeePayerSigner(kitSigner, kitMessage);
    const signed = await signArtemisKitTransactionMessage<Transaction>(withKitSigner);
    const resigned: Transaction = signArtemisKitTransaction([ownKey, new Uint8Array(32)], partiallySignArtemisKitTransaction([ownKey], signed));
    const sent: Uint8Array = await signAndSendArtemisKitTransactionMessage(withKitSigner);
    const verdict: "valid" | "invalid" | "missing" | undefined = verifyArtemisKitTransaction(resigned).signers[0]?.status;
    void [sent, verdict, createArtemisNoopSigner<Address, SignatureBytes>(kitSigner.address)];
    return getArtemisKitTransactionSignature<Signature>(signed);
}
void [signedByKit, signerFixture];
// @ts-expect-error a seed is text or bytes
findArtemisProgramAddress({ programAddress: account, seeds: [7] });
// @ts-expect-error a key pair signs bytes, not text
ownKey.sign("message");
// @ts-expect-error a signer comes from key bytes or a key pair
createArtemisKeyPairSigner("seed");
import { type Rpc, type SolanaRpcApi, type Base64EncodedWireTransaction, type TransactionMessageBytesBase64 } from "@solana/kit";
import { createArtemisRpc, ArtemisRpcError, ARTEMIS_RPC_NUMBER_PATHS, type ArtemisRpc } from "@selenus/artemis-kit-adapter/rpc-api";
import {
    artemisAccountFilters, fetchArtemisAccount, fetchArtemisAccountFields, fetchArtemisAccounts, findArtemisProgramAccounts,
    type ArtemisMaybeAccount
} from "@selenus/artemis-kit-adapter/accounts";
declare const kitRpc: Rpc<SolanaRpcApi>;
const artemisMintLayout = compileArtemisLayout({ kind: "struct", fields: [["mintAuthority", { kind: "option", item: "address", tag: "u32", fixed: true }],
    ["supply", "u64"], ["decimals", "u8"], ["isInitialized", "bool"], ["freezeAuthority", { kind: "option", item: "address", tag: "u32", fixed: true }]] });
const ownRpc: ArtemisRpc = createArtemisRpc("https://rpc.invalid", { defaultCommitment: "confirmed", coalesce: true });
// Kit's own transport and a raw-text host are both sources.
void [createArtemisRpc(transport), createArtemisRpc(host, { maxResponseChars: 1024 }), ARTEMIS_RPC_NUMBER_PATHS.getVersion];
// What Kit answers is assignable to what Artemis declares for the same call: these types describe Kit's values without its brands.
async function rpcFixture(wire: Base64EncodedWireTransaction, messageBytes: TransactionMessageBytesBase64, signature: Signature) {
    const balance = await ownRpc.getBalance(account).send();
    const lamports: bigint = balance.value;
    const kitBalance: typeof balance = await kitRpc.getBalance(account).send();
    const blockhash = await ownRpc.getLatestBlockhash({ commitment: "finalized" }).send();
    const kitBlockhash: typeof blockhash = await kitRpc.getLatestBlockhash().send();
    const slot: bigint = await ownRpc.getSlot().send();
    const kitSlot: bigint = await kitRpc.getSlot().send();
    const epoch = await ownRpc.getEpochInfo().send();
    const kitEpoch: typeof epoch = await kitRpc.getEpochInfo().send();
    const schedule = await ownRpc.getEpochSchedule().send();
    const kitSchedule: typeof schedule = await kitRpc.getEpochSchedule().send();
    const rent: bigint = await ownRpc.getMinimumBalanceForRentExemption(165n).send();
    const encoded = await ownRpc.getAccountInfo(account, { encoding: "base64" }).send();
    const kitEncoded: typeof encoded = await kitRpc.getAccountInfo(account, { encoding: "base64" }).send();
    const base64Text: string | undefined = encoded.value?.data[0];
    const parsed = await ownRpc.getAccountInfo(account, { encoding: "jsonParsed" }).send();
    const kitParsed: typeof parsed = await kitRpc.getAccountInfo(account, { encoding: "jsonParsed" }).send();
    const plain = await ownRpc.getAccountInfo(account).send();
    const kitPlain: typeof plain = await kitRpc.getAccountInfo(account).send();
    const many = await ownRpc.getMultipleAccounts([account], { encoding: "base64", dataSlice: { offset: 0, length: 8 } }).send();
    const kitMany: typeof many = await kitRpc.getMultipleAccounts([account], { encoding: "base64" }).send();
    const program = await ownRpc.getProgramAccounts(account, { encoding: "base64", filters: artemisAccountFilters(artemisMintLayout, { decimals: 6 }) }).send();
    const kitProgram: typeof program = await kitRpc.getProgramAccounts(account, { encoding: "base64", filters: artemisAccountFilters(artemisMintLayout, { decimals: 6 }) }).send();
    const firstKey: string | undefined = program[0]?.pubkey;
    const wrapped = await ownRpc.getProgramAccounts(account, { encoding: "base64", withContext: true }).send();
    const kitWrapped: typeof wrapped = await kitRpc.getProgramAccounts(account, { encoding: "base64", withContext: true }).send();
    const statuses = await ownRpc.getSignatureStatuses([signature]).send();
    const kitStatuses: typeof statuses = await kitRpc.getSignatureStatuses([signature]).send();
    const history = await ownRpc.getSignaturesForAddress(account, { limit: 5 }).send();
    const kitHistory: typeof history = await kitRpc.getSignaturesForAddress(account, { limit: 5 }).send();
    const landed = await ownRpc.getTransaction(signature, { encoding: "base64", maxSupportedTransactionVersion: 0 }).send();
    const kitLanded: typeof landed = await kitRpc.getTransaction(signature, { encoding: "base64", maxSupportedTransactionVersion: 0 }).send();
    const sentText: string = await ownRpc.sendTransaction(wire, { encoding: "base64", skipPreflight: true, maxRetries: 0n }).send();
    const kitSent: string = await kitRpc.sendTransaction(wire, { encoding: "base64" }).send();
    const simulated = await ownRpc.simulateTransaction(wire, { encoding: "base64", sigVerify: true }).send();
    const kitSimulated: typeof simulated = await kitRpc.simulateTransaction(wire, { encoding: "base64", sigVerify: true }).send();
    const units: bigint | undefined = simulated.value.unitsConsumed;
    const tokenBalance = await ownRpc.getTokenAccountBalance(account).send();
    const kitTokenBalance: typeof tokenBalance = await kitRpc.getTokenAccountBalance(account).send();
    const decimals: number = tokenBalance.value.decimals;
    const supply = await ownRpc.getTokenSupply(account).send();
    const kitSupply: typeof supply = await kitRpc.getTokenSupply(account).send();
    const largest = await ownRpc.getTokenLargestAccounts(account).send();
    const kitLargest: typeof largest = await kitRpc.getTokenLargestAccounts(account).send();
    const owned = await ownRpc.getTokenAccountsByOwner(account, { mint: account }, { encoding: "base64" }).send();
    const kitOwned: typeof owned = await kitRpc.getTokenAccountsByOwner(account, { mint: account }, { encoding: "base64" }).send();
    const fees = await ownRpc.getRecentPrioritizationFees([account]).send();
    const kitFees: typeof fees = await kitRpc.getRecentPrioritizationFees([account]).send();
    const fee = await ownRpc.getFeeForMessage(messageBytes).send();
    const kitFee: typeof fee = await kitRpc.getFeeForMessage(messageBytes).send();
    const valid = await ownRpc.isBlockhashValid(recentBlockhash).send();
    const kitValid: typeof valid = await kitRpc.isBlockhashValid(recentBlockhash).send();
    const version = await ownRpc.getVersion().send();
    const kitVersion: typeof version = await kitRpc.getVersion().send();
    const featureSet: number = version["feature-set"];
    const health: "ok" = await kitRpc.getHealth().send();
    const genesis: string = await kitRpc.getGenesisHash().send();
    const identity = await ownRpc.getIdentity().send();
    const kitIdentity: typeof identity = await kitRpc.getIdentity().send();
    const circulating = await ownRpc.getSupply({ excludeNonCirculatingAccountsList: true }).send();
    const kitCirculating: typeof circulating = await kitRpc.getSupply({ excludeNonCirculatingAccountsList: true }).send();
    const inflation = await ownRpc.getInflationRate().send();
    const kitInflation: typeof inflation = await kitRpc.getInflationRate().send();
    const samples = await ownRpc.getRecentPerformanceSamples(2).send();
    const kitSamples: typeof samples = await kitRpc.getRecentPerformanceSamples(2).send();
    const blocks = await ownRpc.getBlocks(1n, 5n).send();
    const kitBlocks: typeof blocks = await kitRpc.getBlocks(1n, 5n).send();
    const leaders = await ownRpc.getSlotLeaders(1n, 4).send();
    const kitLeaders: typeof leaders = await kitRpc.getSlotLeaders(1n, 4).send();
    const richest = await ownRpc.getLargestAccounts().send();
    const kitRichest: typeof richest = await kitRpc.getLargestAccounts().send();
    const stake = await ownRpc.getStakeMinimumDelegation().send();
    const kitStake: typeof stake = await kitRpc.getStakeMinimumDelegation().send();
    const governor = await ownRpc.getInflationGovernor().send();
    const kitGovernor: typeof governor = await kitRpc.getInflationGovernor().send();
    const asset: { id: string } = await ownRpc.request<{ id: string }>("getAsset", { id: "asset" }).send({ abortSignal: new AbortController().signal });
    // Account reads take either RPC object and keep the address type they were given.
    const viaOwn: ArtemisMaybeAccount<{ mintAuthority: string | null; supply: bigint; decimals: number; isInitialized: boolean; freezeAuthority: string | null }, Address> =
        await fetchArtemisAccount(ownRpc, account, artemisMintLayout);
    const viaKit = await fetchArtemisAccount(kitRpc, account, artemisMintLayout, { commitment: "finalized" });
    const rawBytes = await fetchArtemisAccounts(kitRpc, [account], null, { maxConcurrentRequests: 2 });
    const rawData: Uint8Array | undefined = rawBytes[0]?.exists ? rawBytes[0].data : undefined;
    const projected = await fetchArtemisAccountFields(kitRpc, [account], artemisMintLayout, ["supply", "decimals"]);
    const projectedSupply: bigint | undefined = projected[0]?.exists ? projected[0].data.supply : undefined;
    const found = await findArtemisProgramAccounts(kitRpc, account, artemisMintLayout, { where: { decimals: 9, isInitialized: true }, fields: ["supply"] });
    const foundSupply: bigint | undefined = found[0]?.data.supply;
    const foundWhole = await findArtemisProgramAccounts(ownRpc, account, artemisMintLayout, { where: { freezeAuthority: null } });
    const wholeDecimals: number | undefined = foundWhole[0]?.data.decimals;
    // @ts-expect-error a field that was not requested is not in the projected record
    void projected[0]?.exists && projected[0].data.mintAuthority;
    // @ts-expect-error a filter value has the field's type
    artemisAccountFilters(artemisMintLayout, { decimals: "six" });
    // @ts-expect-error a field name must belong to the layout
    void fetchArtemisAccountFields(kitRpc, [account], artemisMintLayout, ["owner"]);
    // @ts-expect-error a balance is a bigint
    const wrong: number = balance.value;
    // @ts-expect-error base64 data is a pair, not text
    const wrongData: string | undefined = encoded.value?.data;
    try { await ownRpc.getSlot().send(); } catch (error) { if (error instanceof ArtemisRpcError) void [error.code satisfies number, error.method, error.data]; }
    void [lamports, kitBalance, kitBlockhash, slot, kitSlot, kitEpoch, kitSchedule, rent, kitEncoded, base64Text, kitParsed, kitPlain, kitMany, kitProgram, firstKey, kitWrapped, kitStatuses,
        kitHistory, kitLanded, sentText, kitSent, kitSimulated, units, kitTokenBalance, decimals, kitSupply, kitLargest, kitOwned, kitFees, kitFee, kitValid, kitVersion, featureSet,
        health, genesis, kitIdentity, kitCirculating, kitInflation, kitSamples, kitBlocks, kitLeaders, kitRichest, kitStake, kitGovernor, asset, viaOwn, viaKit, rawData,
        projectedSupply, foundSupply, wholeDecimals, wrong, wrongData];
}
void rpcFixture;

// Program clients from definitions: instructions are Kit instructions, and every name is typed from the definition.
import { defineArtemisProgram, ArtemisProgramError, type ArtemisProgram, type ArtemisProgramInstruction } from "@selenus/artemis-kit-adapter/programs";
import { artemisProgramFromCodama, artemisProgramDefinitionFromCodama, ArtemisCodamaError } from "@selenus/artemis-kit-adapter/codama";
import {
    artemisSystemProgram, artemisTokenProgram, artemisAssociatedTokenProgram, artemisComputeBudgetProgram, artemisStakeProgram, artemisAddressLookupTableProgram
} from "@selenus/artemis-kit-adapter/solana-programs";
import { createArtemisRpc as createProgramRpc } from "@selenus/artemis-kit-adapter/rpc-api";
import {
    address as kitProgramAddress, appendTransactionMessageInstruction as appendKitInstruction, createNoopSigner as createKitNoopSigner,
    createTransactionMessage as createKitMessage, type Address as KitProgramAddress, type Instruction as KitProgramInstruction
} from "@solana/kit";

const programSystem = artemisSystemProgram(), programToken = artemisTokenProgram(), programAta = artemisAssociatedTokenProgram();
const programSigner = createKitNoopSigner(kitProgramAddress("11111111111111111111111111111111"));
const programTransfer = programSystem.instructions.transferSol({ source: programSigner, destination: "destination", amount: 5 });
// An instruction is a Kit instruction, with no cast.
const programAsKit: KitProgramInstruction = programTransfer;
const programMessage = appendKitInstruction(programTransfer, createKitMessage({ version: 0 }));
const programBudget: KitProgramInstruction = artemisComputeBudgetProgram().instructions.setComputeUnitLimit({ units: 200_000 });
const programParsed = programSystem.instructions.transferSol.parse(programTransfer);
const programAmount: bigint = programParsed.data.amount;
const programSource: KitProgramAddress = programParsed.accounts.source.address;
const programWhich: "transferSol" | "createAccount" | undefined = programSystem.identifyInstruction(programTransfer) as "transferSol" | "createAccount" | undefined;
const programAny = programSystem.parseInstruction(programTransfer);
if (programAny.name === "createAccount") void (programAny.data.space satisfies bigint);
if (programAny.name === "createAccountAllowPrefund") void (programAny.accounts.payer satisfies { readonly address: string } | undefined);
// @ts-expect-error an account that must sign takes a signer, not an address
programSystem.instructions.transferSol({ source: "address", destination: "destination", amount: 1n });
// @ts-expect-error the amount is required
programSystem.instructions.transferSol({ source: programSigner, destination: "destination" });
// @ts-expect-error the instruction is not part of the program
programSystem.instructions.transferTokens;
// @ts-expect-error an instruction with required inputs cannot be called bare
programSystem.instructions.transferSol();
// @ts-expect-error a discriminator is written by the client, not passed
programSystem.instructions.transferSol({ source: programSigner, destination: "destination", amount: 1n, discriminator: 2 });

// Defaults make an input optional: the rent sysvar, the freeze authority, the derived token account.
const programMint = programToken.instructions.initializeMint({ mint: "mint", decimals: 6, mintAuthority: "authority" });
const programCreate = programAta.instructions.createAssociatedTokenIdempotent({ payer: programSigner, owner: "owner", mint: "mint" });
const programPda: readonly [KitProgramAddress, number] = programAta.pdas.associatedToken({ owner: programSigner, tokenProgram: programToken.address, mint: "mint" });
// @ts-expect-error a seed is named by the definition
programAta.pdas.associatedToken({ owner: "owner", mint: "mint" });
const programMulti = programToken.instructions.transfer({ source: "a", destination: "b", authority: "multisig", amount: 1n, multiSigners: [programSigner] });
// @ts-expect-error the signers of a multisig are signers
programToken.instructions.transfer({ source: "a", destination: "b", authority: "multisig", amount: 1n, multiSigners: ["address"] });
// An enum is its name, or its position as Kit's generated enums are.
programToken.instructions.setAuthority({ owned: "mint", owner: programSigner, authorityType: "mintTokens", newAuthority: null });
programToken.instructions.setAuthority({ owned: "mint", owner: programSigner, authorityType: 0 });
// @ts-expect-error not an authority type
programToken.instructions.setAuthority({ owned: "mint", owner: programSigner, authorityType: "mint" });

const programRpc = createProgramRpc("https://rpc.invalid");
async function programAccountFixture(): Promise<bigint> {
    const mint = await programToken.accounts.mint.fetch(programRpc, "mint");
    const authority: string | null = mint.data.mintAuthority;
    const maybe = await programToken.accounts.token.fetchMaybe(programRpc, "account");
    const state: "uninitialized" | "initialized" | "frozen" | undefined = maybe.exists ? maybe.data.state : undefined;
    const frozen = await programToken.accounts.token.find(programRpc, { where: { mint: "mint", state: "frozen" }, fields: ["owner", "amount"] });
    const owner: string | undefined = frozen[0]?.data.owner;
    // @ts-expect-error a projected read holds the named fields only
    void frozen[0]?.data.delegate;
    const stake = artemisStakeProgram().accounts.stakeStateAccount.decode(new Uint8Array(200));
    // A data enum reads as Kit's generated clients read it.
    const staked: bigint = stake.state.__kind === "Stake" ? stake.state.fields[1].delegation.stake : 0n;
    const encoded: Uint8Array = programToken.accounts.mint.encode({ mintAuthority: null, supply: 5, decimals: 6, isInitialized: true, freezeAuthority: null });
    void [authority, state, owner, encoded, programToken.identifyAccount(encoded) satisfies "mint" | "token" | "multisig" | undefined];
    return mint.data.supply + staked;
}
const programFailure = programSystem.findError({ InstructionError: [0, { Custom: 1 }] }, programMessage);
const programFailureName: "accountAlreadyInUse" | "resultWithNegativeLamports" | undefined = programFailure?.name as "accountAlreadyInUse" | "resultWithNegativeLamports" | undefined;
const programErrorCode: number = programSystem.errors.accountAlreadyInUse.code;
// @ts-expect-error the program has no such error
programSystem.errors.notAnError;

// A definition written inline is typed the same way.
const programVault = defineArtemisProgram({
    name: "vault",
    address: "11111111111111111111111111111111",
    instructions: {
        deposit: {
            accounts: [
                { name: "owner", signer: true, writable: true },
                { name: "vault", writable: true, default: { pda: "vault", seeds: { owner: { account: "owner" } } } },
                { name: "systemProgram", default: { address: "11111111111111111111111111111111" } }
            ],
            args: [{ name: "discriminator", type: { kind: "bytes", length: 8 }, value: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) }, { name: "amount", type: "u64" }, { name: "memo", type: { kind: "option", item: { kind: "utf8", maxLength: 32 } } }]
        }
    },
    accounts: { vault: { type: { kind: "struct", fields: [["owner", "address"], ["total", "u64"], ["bump", "u8"]] }, size: 41 } },
    pdas: { vault: { seeds: [{ type: { kind: "utf8", maxLength: 32, remainder: true }, value: "vault" }, { name: "owner", type: "address" }] } },
    errors: { vaultFrozen: { code: 6000, message: "The vault is frozen" } }
});
const programDeposit: ArtemisProgramInstruction = programVault.instructions.deposit({ owner: programSigner, amount: 5n });
const programVaultTotal: bigint = programVault.accounts.vault.decode(new Uint8Array(41)).total;
const programVaultAddress: string = programVault.pdas.vault({ owner: "owner" })[0];
// @ts-expect-error the amount is a number or a bigint
programVault.instructions.deposit({ owner: programSigner, amount: "5" });
void (programVault.errors.vaultFrozen.code satisfies number);

// A client read from an IDL at run time is looked up by name.
const programLoose: ArtemisProgram = artemisProgramFromCodama({}, { program: "token", skipUnsupported: true, maxLength: 1232 });
const programLooseInstruction: KitProgramInstruction | undefined = programLoose.instructions.anything?.({ source: "a", amount: 1n });
const programLooseData: unknown = programLoose.parseInstruction(programTransfer).data.amount;
const programLooseSkipped: string | undefined = artemisProgramDefinitionFromCodama({}).unsupported?.[0]?.reason;
const programLookup: KitProgramInstruction = artemisAddressLookupTableProgram({ identity: programSigner }).instructions.extendLookupTable({ address: "table", payer: programSigner, addresses: ["a"] });
void [programAsKit, programBudget, programAmount, programSource, programWhich, programMint, programCreate, programPda, programMulti, programAccountFixture, programFailureName, programErrorCode,
    programDeposit, programVaultTotal, programVaultAddress, programLooseInstruction, programLooseData, programLooseSkipped, programLookup, ArtemisProgramError, ArtemisCodamaError];

import {
    type Instruction, type InstructionPlan, type TransactionPlan, type TransactionPlanResult,
    sequentialInstructionPlan, createTransactionPlanner,
    createTransactionPlanExecutor, flattenTransactionPlan, getLinearMessagePackerInstructionPlan, summarizeTransactionPlanResult
} from "@solana/kit";
import {
    createArtemisTransactionPlanner, planArtemisTransactions, createArtemisTransactionPlanExecutor, artemisSequentialPlan,
    artemisParallelPlan, artemisAtomicPlan, artemisLinearPackerPlan, remainingArtemisTransactionPlan, summarizeArtemisPlanResult,
    ArtemisPlanError
} from "@selenus/artemis-kit-adapter/plans";
import { createArtemisKitTransactionMeter } from "@selenus/artemis-kit-adapter/transaction";

declare const kitInstruction: Instruction;
declare const kitInstructionPlan: InstructionPlan;
const newPlanMessage = () => setTransactionMessageFeePayer(address("11111111111111111111111111111111"), createTransactionMessage({ version: 0 }));
// Kit's instruction plans, packers and instructions are taken as they are.
const kitShapedPlanner = createArtemisTransactionPlanner({ createTransactionMessage: newPlanMessage, maxInstructionsPerTransaction: 20 });
void kitShapedPlanner(kitInstructionPlan, { maxInstructionsPerTransaction: 8 });
void kitShapedPlanner([kitInstruction, sequentialInstructionPlan([kitInstruction])]);
void kitShapedPlanner(getLinearMessagePackerInstructionPlan({ getInstruction: () => kitInstruction, totalLength: 9 }));
// A plan built here is an instruction plan to Kit.
const builtHere = artemisSequentialPlan([kitInstruction, artemisParallelPlan([kitInstruction]), artemisAtomicPlan([kitInstruction]),
    artemisLinearPackerPlan({ getInstruction: () => kitInstruction, totalLength: 9 })]);
const builtForKit: InstructionPlan = builtHere;
void createTransactionPlanner({ createTransactionMessage: newPlanMessage })(builtForKit);
// What the planner returns is a transaction plan to Kit, and its executor's result is one too.
const plannedNow = planArtemisTransactions(kitInstructionPlan, { createTransactionMessage: newPlanMessage,
    computeUnits: { estimate: instruction => instruction.data ? instruction.data.length : 0 },
    addressesByLookupTableAddress: { table: ["a"] } });
const plannedForKit: TransactionPlan = plannedNow;
flattenTransactionPlan(plannedNow);
void createTransactionPlanExecutor({ executeTransactionMessage: async () => ({ signature: "s" }) })(plannedNow);
const planExecutor = createArtemisTransactionPlanExecutor({
    maxConcurrency: 4,
    executeTransactionMessage: async (context: { signature?: string }, message: ReturnType<typeof newPlanMessage>) => {
        context.signature = String(message.instructions.length);
        return { signature: "s" };
    },
    executeTransactionMessagesAtomically: async (contexts, messages) => messages.map(() => ({ signature: "bundle" }))
});
void planExecutor(plannedNow).then(result => {
    const forKit: TransactionPlanResult<{ signature: string }> = result;
    summarizeTransactionPlanResult(forKit);
    const landed: string[] = summarizeArtemisPlanResult(result).successfulTransactions.map(single => single.context.signature);
    const rest = remainingArtemisTransactionPlan(result);
    if (rest) void planExecutor(rest);
    return landed;
}, (error: unknown) => {
    if (error instanceof ArtemisPlanError && error.reason === "failed" && error.result) summarizeArtemisPlanResult(error.result);
});
// Kit's executor result is read here as well.
declare const kitPlanResult: TransactionPlanResult;
void remainingArtemisTransactionPlan(kitPlanResult);
const planMeter = createArtemisKitTransactionMeter(newPlanMessage());
const meterKept: boolean = planMeter.append(kitInstruction, 1232, 16);
const meterBytes: number = planMeter.sizeWith([kitInstruction]);
void [plannedForKit, meterKept, meterBytes];
// @ts-expect-error a planner needs the message every transaction starts from
createArtemisTransactionPlanner({});
// @ts-expect-error an executor needs the function that runs a message
createArtemisTransactionPlanExecutor({ maxConcurrency: 2 });
// @ts-expect-error a plan result is not a transaction plan
void planExecutor(kitPlanResult);

import { type RpcSubscriptions, type SolanaRpcSubscriptionsApi, type SolanaRpcApiMainnet } from "@solana/kit";
import {
    createArtemisConfirmationTracker, createArtemisTransactionMessageSender, ArtemisConfirmationError,
    type ArtemisConfirmationOutcome, type ArtemisConfirmationTracker
} from "@selenus/artemis-kit-adapter/confirmation";

declare const kitRpcForConfirmation: Rpc<SolanaRpcApi>;
declare const kitMainnetRpc: Rpc<SolanaRpcApiMainnet>;
declare const kitRpcSubscriptions: RpcSubscriptions<SolanaRpcSubscriptionsApi>;
// Kit's RPC and subscriptions are taken as they are, and so are the Artemis ones.
const overKit: ArtemisConfirmationTracker = createArtemisConfirmationTracker(kitRpcForConfirmation, { subscriptions: kitRpcSubscriptions, commitment: "confirmed" });
void [createArtemisConfirmationTracker(kitMainnetRpc), createArtemisConfirmationTracker(ownRpc, { subscriptions: subscriptionSession }),
    createArtemisConfirmationTracker(ownRpc, { subscriptions: subscriptionPool, pollIntervalMs: 500, resendIntervalMs: 0 })];
async function confirmationFixture(abortSignal: AbortSignal): Promise<Signature> {
    // A transaction signed by Kit is sent as it is, and the signature keeps Kit's brand when it is named.
    const signedForKit: Transaction = await signedByKit;
    const confirmed = await overKit.sendAndConfirm<Signature>(signedForKit, { abortSignal, commitment: "confirmed", skipPreflight: true, maxRetries: 0n });
    const slot: bigint = confirmed.slot;
    const outcome: ArtemisConfirmationOutcome = await overKit.watch(confirmed.signature, { lastValidBlockHeight: 10n });
    if (outcome.status === "expired") { const height: bigint = outcome.blockHeight; void height; }
    if (outcome.status === "failed") { const err: unknown = outcome.err; void err; }
    // @ts-expect-error only a failed transaction carries the node's error
    if (outcome.status === "confirmed") void outcome.err;
    void [slot, await overKit.send<Signature>(signedForKit), overKit.stats().statusRequests];
    return confirmed.signature;
}
void confirmationFixture;
// The sender is the function a plan executor runs, for a plan of Kit's messages.
const planSender = createArtemisTransactionMessageSender({ rpc: kitRpcForConfirmation, tracker: overKit,
    signTransactionMessage: signArtemisKitTransactionMessage, blockhashMaxAgeMs: 2000 });
void createArtemisTransactionPlanExecutor({ executeTransactionMessage: planSender, maxConcurrency: 8 })(plannedNow).then(result => {
    const slots: bigint[] = summarizeArtemisPlanResult(result).successfulTransactions.map(single => single.context.slot);
    return slots;
});
// A wallet that sends what it signs returns the signature, and the sender follows it.
void createArtemisTransactionMessageSender({ rpc: ownRpc, commitment: "finalized", timeoutMs: 90000,
    signAndSendTransactionMessage: (message: typeof withOwnSigner) => signAndSendArtemisKitTransactionMessage(message) });
function confirmationFailure(error: unknown): string | undefined {
    if (!(error instanceof ArtemisConfirmationError)) return undefined;
    return error.reason === "expired" ? String(error.lastValidBlockHeight) : error.signature;
}
void confirmationFailure;
// @ts-expect-error a tracker needs an RPC object
createArtemisConfirmationTracker();
// @ts-expect-error a commitment is one of the three
createArtemisConfirmationTracker(ownRpc, { commitment: "recent" });
// @ts-expect-error a block height is a bigint
void overKit.confirm("signature", { lastValidBlockHeight: 10 });
// @ts-expect-error a subscription source is not an RPC object
createArtemisConfirmationTracker(kitRpcSubscriptions);

import { createArtemisResourceEstimator, reserveArtemisResourceLimits } from "@selenus/artemis-kit-adapter/resources";
const kitEstimate = createArtemisResourceEstimator({ rpc: kitRpcForConfirmation });
const kitReserved: typeof kitMessage = reserveArtemisResourceLimits(kitMessage);
const kitPrepared: Promise<typeof kitMessage> = kitEstimate.prepare(kitReserved, { commitment: "confirmed" });
void kitPrepared;
void createArtemisResourceEstimator({ rpc: ownRpc })(kitMessage).then(result => {
    const size: number | undefined = result.loadedAccountsDataSizeLimit;
    // @ts-expect-error a V0 response may omit the loaded data size
    const required: number = result.loadedAccountsDataSizeLimit;
    return [size, required];
});
// @ts-expect-error the estimator requires a simulation RPC
createArtemisResourceEstimator({ rpc: kitRpcSubscriptions });

import { type Option, some, none } from "@solana/kit";
enum Movement { Idle = 3, Sent = 8 }
const movement: Codec<Option<Movement>> = asArtemisCodec(compileArtemisLayout({
    kind: "option", representation: "kit", item: { kind: "tsEnum", members: Movement }
}));
void movement.encode(some(Movement.Idle));
void movement.encode(none());

import { artemisOffchainMessage, decodeArtemisOffchainMessage, encodeArtemisOffchainEnvelope, signArtemisOffchainEnvelope, signArtemisOffchainMessage,
    verifyArtemisOffchainEnvelope, ArtemisOffchainError, type ArtemisOffchainMessage } from "@selenus/artemis-kit-adapter/offchain";
import type { MessagePartialSigner as KitOffchainSigner, OffchainMessage, OffchainMessageEnvelope } from "@solana/kit";
declare const kitOffchainMessage: OffchainMessage;
declare const kitOffchainEnvelope: OffchainMessageEnvelope;
declare const kitOffchainSigner: KitOffchainSigner;
// Kit's messages, envelopes and message signers are taken as they are.
const offchainFromKit: ArtemisOffchainMessage = kitOffchainMessage;
const offchainMissing: readonly string[] = verifyArtemisOffchainEnvelope(kitOffchainEnvelope).missing;
const offchainWire: Uint8Array = encodeArtemisOffchainEnvelope(kitOffchainEnvelope);
void signArtemisOffchainEnvelope([kitOffchainSigner], kitOffchainEnvelope, { abortSignal: new AbortController().signal });
const offchainOne = artemisOffchainMessage("Sign in", { signatories: [kitOffchainSigner] });
const offchainOneVersion: 1 = offchainOne.version;
const offchainZero = artemisOffchainMessage("Sign in", { signatories: [kitOffchainSigner.address], applicationDomain: kitOffchainSigner.address });
const offchainFormat: 0 | 1 | 2 = offchainZero.content.format;
void signArtemisOffchainMessage(offchainZero).catch((error: unknown) => {
    if (error instanceof ArtemisOffchainError && error.reason === "not-signed") { const missing: readonly string[] | undefined = error.missing; void missing; }
});
const offchainRead = decodeArtemisOffchainMessage(offchainWire);
const offchainText: string = offchainRead.version === 0 ? offchainRead.content.text : offchainRead.content;
void [offchainFromKit, offchainMissing, offchainOneVersion, offchainFormat, offchainText];
// @ts-expect-error a version 1 message has no application domain
artemisOffchainMessage("Sign in", { signatories: [kitOffchainSigner], applicationDomain: kitOffchainSigner.address, version: 1 });
// @ts-expect-error the signatories are required
artemisOffchainMessage("Sign in", {});
// @ts-expect-error a version 1 message's content is its text, not a format and text
void offchainOne.content.text;
// @ts-expect-error an address alone cannot sign
void signArtemisOffchainEnvelope([kitOffchainSigner.address], kitOffchainEnvelope);

import { readArtemisTransaction, walkArtemisInstructions, nestArtemisInstructions } from "@selenus/artemis-kit-adapter/introspection";
import { walkInstructions, decodeTransactionFromRpcResponse, type Instruction as KitWalkedInstruction, type AccountMeta as KitWalkedAccount, type CompiledTransactionMessage as KitCompiledForWalk } from "@solana/kit";
declare const kitCompiledForWalk: KitCompiledForWalk;
declare const kitRpcTransaction: Parameters<typeof decodeTransactionFromRpcResponse>[0];
// Kit's compiled message goes in, and what comes out is usable as Kit's instructions.
const walkedHere = walkArtemisInstructions({ compiledMessage: kitCompiledForWalk, loadedAddresses: { writable: [], readonly: [] }, meta: { innerInstructions: [] } });
const walkedAsKit: readonly KitWalkedInstruction<string, readonly KitWalkedAccount[]>[] = walkedHere;
const readFromKitResponse = readArtemisTransaction(kitRpcTransaction);
const readBytes: ReturnType<typeof readArtemisTransaction> = readArtemisTransaction(kitTransaction.messageBytes);
// Kit's own walked instructions nest as they are, and stay Kit's type.
const kitWalked = walkInstructions({ compiledMessage: kitCompiledForWalk });
const kitNested: (typeof kitWalked)[number] | undefined = nestArtemisInstructions(kitWalked)[0]?.calls[0]?.instruction;
void [walkedAsKit, readFromKitResponse, readBytes, kitNested];
// @ts-expect-error a compiled message is required
walkArtemisInstructions({ loadedAddresses: { writable: [], readonly: [] } });

import { fetchArtemisLookupTables, decompileArtemisKitTransactionMessageFetchingLookupTables } from "@selenus/artemis-kit-adapter/lookup-tables";
import { compressTransactionMessageUsingAddressLookupTables, decompileTransactionMessage, type AddressesByLookupTableAddress, type Address as KitTableAddress,
    type TransactionMessage as KitMessageToCompress } from "@solana/kit";
declare const kitMessageToCompress: KitMessageToCompress & { version: 0 };
declare const kitCompiledToDecompile: Parameters<typeof decompileTransactionMessage>[0];
// Kit's RPC object fetches, and both maps are what Kit's own functions take.
fetchArtemisLookupTables(kitRpc, ["AddressLookupTab1e1111111111111111111111111"], { commitment: "confirmed", minContextSlot: 1n }).then(fetchedTables => {
    const everything: AddressesByLookupTableAddress = fetchedTables.addressesByLookupTableAddress;
    const loadable: AddressesByLookupTableAddress = fetchedTables.usableAddressesByLookupTableAddress;
    void compressTransactionMessageUsingAddressLookupTables(kitMessageToCompress, loadable);
    void decompileTransactionMessage(kitCompiledToDecompile, { addressesByLookupTableAddress: everything });
    const tableAddress: KitTableAddress | undefined = fetchedTables.tables[0]?.address;
    const contextSlot: bigint | undefined = fetchedTables.slot;
    void [tableAddress, contextSlot];
});
// Kit's compiled message and Kit's transaction say which tables they reference.
void fetchArtemisLookupTables(kitRpc, kitCompiledForWalk);
void fetchArtemisLookupTables(kitRpc, kitTransaction);
void decompileArtemisKitTransactionMessageFetchingLookupTables(kitTransaction.messageBytes, kitRpc, { lastValidBlockHeight: 9n });
// @ts-expect-error the RPC object comes first, unlike in Kit's fetchAddressesForLookupTables
fetchArtemisLookupTables(["AddressLookupTab1e1111111111111111111111111"], kitRpc);

import { artemisSol, artemisSolAmounts, artemisTokenAmounts, artemisSolToLamports, addArtemisAmounts, shareOfArtemisAmount, artemisAmountToString, type ArtemisSolAmount } from "@selenus/artemis-kit-adapter/amounts";
import { sol as kitSol, solToLamports as kitSolToLamports, addDecimalFixedPoint as kitAddDecimalFixedPoint, decimalFixedPoint as kitDecimalFixedPoint, type Sol as KitSol,
    type DecimalFixedPoint as KitDecimalFixedPoint, type Lamports as KitLamports } from "@solana/kit";
// An amount from either library is an amount in the other.
const amountForKit: KitSol = artemisSol("1.5");
const amountFromKit: ArtemisSolAmount = kitSol("1.5");
const amountKitLamports: KitLamports = kitSolToLamports(artemisSol("1.5"));
const amountLamportsForKit: KitLamports = artemisSolToLamports<KitLamports>(kitSol("1.5"));
const amountAddedByKit: KitSol = kitAddDecimalFixedPoint(kitSol("1"), artemisSol("2"));
const amountAddedByArtemis: KitSol = addArtemisAmounts(artemisSol("1"), kitSol("2"));
const amountTokenForKit: KitDecimalFixedPoint<"unsigned", 64, 6> = artemisTokenAmounts(6).parse("2.5");
const amountKitToken = kitDecimalFixedPoint("unsigned", 64, 6)("1");
const amountTokenText: string = artemisAmountToString(shareOfArtemisAmount(amountKitToken, 9950n, 10000n, "floor"));
artemisSolAmounts.assert(kitSol("1"));
void [amountForKit, amountFromKit, amountKitLamports, amountLamportsForKit, amountAddedByKit, amountAddedByArtemis, amountTokenForKit, amountTokenText];
// @ts-expect-error SOL and a six-decimal token are not added
addArtemisAmounts(artemisSol("1"), artemisTokenAmounts(6).parse("1"));

import { createArtemisActionStore, createArtemisStreamStore, createArtemisSlotTrackedStore, createArtemisDataPublisher, demultiplexArtemisDataPublisher, iterateArtemisDataPublisher,
    iterateArtemisStore, selectArtemisStore, type ArtemisStreamStore, type ArtemisSlotted } from "@selenus/artemis-kit-adapter/reactive";
import { bridgeStoreToAsyncIterable as kitBridgeStore, createAsyncIterableFromDataPublisher as kitIterablePublisher, createReactiveActionStore as kitActionStore,
    createReactiveStoreFromDataPublisherFactory as kitStreamStore, demultiplexDataPublisher as kitDemultiplex, type DataPublisher as KitDataPublisher,
    type ReactiveStreamStore as KitReactiveStreamStore, type ReactiveActionStore as KitReactiveActionStore } from "@solana/kit";
// A publisher and a store from either library serve the other's helpers.
const reactivePublisher = createArtemisDataPublisher();
const reactiveForKit: KitDataPublisher = reactivePublisher;
const reactiveKitSplit = kitDemultiplex(reactivePublisher, "message", message => { const { id, value } = message as { id: number; value: string }; return ["subscription:" + id, value]; });
const reactiveSplit = demultiplexArtemisDataPublisher(reactiveKitSplit, "subscription:1", (value: string) => ["upper", value.toUpperCase()]);
const reactiveSignal = new AbortController().signal;
const reactiveKitIterable: AsyncIterable<string> = kitIterablePublisher<string>({ abortSignal: reactiveSignal, dataChannelName: "upper", dataPublisher: reactiveSplit, errorChannelName: "error" });
const reactiveIterable: AsyncIterable<string> = iterateArtemisDataPublisher<string>({ abortSignal: reactiveSignal, dataChannelName: "upper", dataPublisher: reactiveKitSplit, errorChannelName: "error", maxBacklog: 64 });
const reactiveStream: ArtemisStreamStore<number> = createArtemisStreamStore<number>({ createDataPublisher: async () => reactiveForKit, dataChannelName: "slot", errorChannelName: "error" });
const reactiveAsKit: KitReactiveStreamStore<number> = reactiveStream;
const reactiveBridged: AsyncIterable<number> = kitBridgeStore<number>(reactiveStream, reactiveSignal);
const reactiveKitStream = kitStreamStore<number>({ createDataPublisher: async () => reactivePublisher, dataChannelName: "slot", errorChannelName: "error" });
const reactiveFromKit: AsyncIterable<number> = iterateArtemisStore(reactiveKitStream, reactiveSignal, slot => slot > 0);
const reactiveAction = createArtemisActionStore(async (signal: AbortSignal, address: string) => ({ context: { slot: 1n }, value: address.length }));
const reactiveActionAsKit: KitReactiveActionStore<[string], ArtemisSlotted<number>> = reactiveAction;
// One read and one subscription from Kit's stores, tracked by slot here.
const reactiveTracked = createArtemisSlotTrackedStore({
    initialValueSource: () => kitActionStore(async () => ({ context: { slot: 5n }, value: 10 })),
    initialValueMapper: (lamports: number) => BigInt(lamports),
    streamSource: () => kitStreamStore<ArtemisSlotted<{ lamports: bigint }>>({ createDataPublisher: async () => reactivePublisher, dataChannelName: "account", errorChannelName: "error" }),
    streamValueMapper: (account: { lamports: bigint }) => account.lamports
});
const reactiveLamports: bigint | undefined = selectArtemisStore(reactiveTracked, state => state.data?.value).getState();
void [reactiveKitIterable, reactiveIterable, reactiveAsKit, reactiveBridged, reactiveFromKit, reactiveActionAsKit, reactiveLamports];

// Typed signers beside Kit: the address is an Address like any other, and the message is the one Kit compiles for version 1.
import { createArtemisMlDsaKeyPair as typedKeyPair, compileArtemisV2 as typedCompile, signArtemisV2Transaction as typedSign,
    verifyArtemisV2Transaction as typedVerify, type ArtemisMlDsaKeyPair as TypedKeyPair } from "@selenus/artemis-kit-adapter/typed-signers";
import { decodeArtemisAddress as typedAddressBytes } from "@selenus/artemis-kit-adapter/address";
import { address as typedKitAddress, isOffCurveAddress as typedKitOffCurve, type Address as TypedKitAddress } from "@solana/kit";
const typedPayer: TypedKeyPair = typedKeyPair(new Uint8Array(32).fill(9));
const typedPayerAddress: TypedKitAddress = typedKitAddress(typedPayer.address);
const typedPayerOffCurve: boolean = typedKitOffCurve(typedPayerAddress);
const typedTransaction = typedSign(typedCompile({ feePayer: typedAddressBytes(typedPayerAddress), recentBlockhash: new Uint8Array(32), instructions: [], typedSigners: [typedPayer] }).transactionBytes, [typedPayer]);
const typedValid: boolean = typedVerify(typedTransaction).valid;
void [typedPayerOffCurve, typedValid];

import { getAddressFromPublicKey as webAddress, signBytes as webSignBytes, verifySignature as webVerifySignature } from "@solana/kit";
import {
    createArtemisSubtleCrypto as webSubtle, installArtemisWebCrypto as webInstall, isArtemisCryptoKey as webIsKey,
    type ArtemisCryptoKey as WebKey, type ArtemisSubtleCrypto as WebSubtle, type ArtemisWebCryptoInstallation as WebInstallation
} from "@selenus/artemis-kit-adapter/webcrypto";
// A key from the Artemis SubtleCrypto is passed to Kit where Kit asks for a CryptoKey, without a cast.
const webCrypto: WebSubtle = webSubtle({ random: bytes => { bytes.fill(1); }, fallback: globalThis.crypto.subtle });
const webInstalled: WebInstallation = webInstall({ ed25519: "artemis", digest: "auto" });
const webServers: Promise<{ ed25519: "artemis" | "host"; digest: "artemis" | "host" }> = webInstalled.ready();
async function webWithKit(): Promise<boolean> {
    const pair = await webCrypto.generateKey("Ed25519", false, ["sign", "verify"]);
    const held: CryptoKey = pair.privateKey;
    const own: WebKey = await webCrypto.importKey("raw", new Uint8Array(32), { name: "Ed25519" }, true, ["verify"]);
    const raw: ArrayBuffer = await webCrypto.exportKey("raw", own);
    const jwk: string | undefined = (await webCrypto.exportKey("jwk", own)).x;
    const signature: SignatureBytes = await webSignBytes(held, new Uint8Array(1));
    const address: Address = await webAddress(pair.publicKey);
    void [raw, jwk, address, webIsKey(held), (await webCrypto.digest("SHA-256", new Uint8Array(1))).byteLength];
    return webVerifySignature(pair.publicKey, signature, new Uint8Array(1));
}
void [webServers, webWithKit, webInstalled.uninstall];
// @ts-expect-error Ed25519 is served by the host or here, not by a third party
webInstall({ ed25519: "host" });
// @ts-expect-error a JSON Web Key is exported as an object, not as bytes
webCrypto.exportKey("jwk", {} as WebKey).then((bytes: ArrayBuffer) => bytes);

// Coded errors beside Kit's. The two tables are the same names with the same numbers, checked here for all of them at once:
// each is assignable to the other only if no name is missing on either side and every number is the same literal.
import * as gapKit from "@solana/kit";
import {
    ARTEMIS_SOLANA_ERROR_CODES as gapCodes, ArtemisSolanaError as GapError, isArtemisSolanaError as gapIsError, artemisSolanaErrorName as gapNameOf,
    artemisErrorFromJsonRpcError as gapFromRpc, artemisErrorFromTransactionError as gapFromTransaction, artemisErrorFromInstructionError as gapFromInstruction,
    unwrapArtemisSimulationError as gapUnwrap, toArtemisSolanaError as gapToCoded, decodeArtemisSolanaErrorMessage as gapDecode,
    encodeArtemisSolanaErrorContext as gapEncode, type ArtemisSolanaErrorName as GapName, type ArtemisSolanaErrorCode as GapCode
} from "@selenus/artemis-kit-adapter/errors";
type GapKitCodes = { [K in keyof typeof gapKit as K extends `SOLANA_ERROR__${infer TRest}` ? TRest : never]: (typeof gapKit)[K] };
const gapEveryKitCode: GapKitCodes = gapCodes;
const gapEveryCodeHere: typeof gapCodes = null! as GapKitCodes;
const gapKitCode: gapKit.SolanaErrorCode = null! as GapCode;
const gapCoded: GapError = gapFromRpc({ code: -32005, message: "Node is behind by 42 slots", data: { numSlotsBehind: 42 } });
// Kit's check reads an error made here, by a code from either table, and this one reads Kit's.
const gapKitReads: boolean = gapKit.isSolanaError(gapCoded, gapCodes.JSON_RPC__SERVER_ERROR_NODE_UNHEALTHY) && gapKit.isSolanaError(gapCoded, gapKit.SOLANA_ERROR__BLOCK_HEIGHT_EXCEEDED);
const gapKitMade = new gapKit.SolanaError(gapKit.SOLANA_ERROR__BLOCK_HEIGHT_EXCEEDED, { currentBlockHeight: 2n, lastValidBlockHeight: 1n });
const gapReadsKit: boolean = gapIsError(gapKitMade, gapKit.SOLANA_ERROR__BLOCK_HEIGHT_EXCEEDED);
function gapContexts(error: unknown): bigint | number | string | undefined {
    if (gapIsError(error, gapCodes.BLOCK_HEIGHT_EXCEEDED)) return error.context.lastValidBlockHeight - error.context.currentBlockHeight;
    if (gapIsError(error, gapCodes.INSTRUCTION_ERROR__CUSTOM)) return error.context.code + error.context.index;
    if (gapIsError(error, gapCodes.INSTRUCTION_ERROR__INVALID_ACCOUNT_DATA)) return error.context.index;
    if (gapIsError(error, gapCodes.JSON_RPC__SERVER_ERROR_BLOCK_NOT_AVAILABLE)) return error.context.__serverMessage;
    if (gapIsError(error, gapCodes.TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT)) return error.context.accountIndex;
    if (gapIsError(error)) return error.context.__code;
    return undefined;
}
const gapFailed: GapError = gapFromTransaction({ InstructionError: [1, { Custom: 6001 }] });
const gapStep = gapFromInstruction(1n, "InvalidAccountData");
const gapStepIndex: number = gapStep.context.index;
const gapUnwrapped: unknown = gapKit.unwrapSimulationError(gapUnwrap(gapCoded));
const gapThrown: unknown = gapToCoded(new Error("x"));
const gapRead = gapDecode("Solana error #1; Decode this error by running `npx @solana/errors decode -- 1`");
const gapReadName: GapName | undefined = gapRead?.name ?? gapNameOf(1);
const gapWritten: string = gapEncode({ accountIndex: 2 });
void [gapEveryKitCode, gapEveryCodeHere, gapKitCode, gapKitReads, gapReadsKit, gapContexts, gapFailed, gapStepIndex, gapUnwrapped, gapThrown, gapReadName, gapWritten];
// @ts-expect-error there is no such code
gapCodes.NOT_A_CODE;
// @ts-expect-error a code is a number, not its name
new GapError("BLOCK_HEIGHT_EXCEEDED");
// @ts-expect-error a custom program error's own code is a number
gapFromInstruction(0, { Custom: 1 }).context.index.toUpperCase();

// Clients: Kit's helpers inside this client and these inside Kit's, and what the RPC interfaces return is what Kit's interfaces declare.
import {
    createArtemisClient as gapClient, extendArtemisClient as gapExtend, withArtemisCleanup as gapCleanup, disposeArtemisClient as gapDispose, buildArtemisClient as gapBuild,
    createArtemisRpcInterfaces as gapInterfaces, createArtemisMinimumBalance as gapMinimumBalance, createArtemisAccountFetching as gapFetching
} from "@selenus/artemis-kit-adapter/client";
const gapRpc = gapKit.createSolanaRpc("http://127.0.0.1:8899");
const gapAsKit: gapKit.ClientWithGetMinimumBalance & gapKit.ClientWithFetchAccounts = gapInterfaces(gapRpc);
const gapBalanceOnly: gapKit.ClientWithGetMinimumBalance = gapMinimumBalance(gapRpc, { maxAgeMs: 60000 });
const gapFetchOnly: gapKit.ClientWithFetchAccounts = gapFetching(gapRpc);
const gapMixed = gapClient({ cluster: "devnet" as const })
    .use(value => gapKit.extendClient(value, { rpc: gapRpc }))
    .use(value => gapExtend(value, gapInterfaces(value.rpc)))
    .use(value => gapCleanup(value, () => {}));
const gapMixedCluster: "devnet" = gapMixed.cluster;
const gapMixedBalance: Promise<gapKit.Lamports> = gapMixed.getMinimumBalance(165, { withoutHeader: true });
const gapMixedAccounts: Promise<gapKit.MaybeEncodedAccount[]> = gapMixed.fetchAccounts([gapKit.address("11111111111111111111111111111111")]);
const gapInKit = gapKit.createClient({ rpc: gapRpc }).use(value => gapExtend(value, gapInterfaces(value.rpc))).use(value => gapCleanup(value, () => {}));
const gapInKitBalance: Promise<gapKit.Lamports> = gapInKit.getMinimumBalance(82);
const gapLater = gapClient().use(async value => gapExtend(value, { payer: "p" })).use(value => gapExtend(value, { late: 1 }));
const gapLaterPayer: PromiseLike<string> = gapLater.then(client => client.payer + client.late);
const gapListed = gapBuild([(value: {}) => gapExtend(value, { rpc: gapRpc }), (value: { rpc: typeof gapRpc }) => gapExtend(value, gapInterfaces(value.rpc))]);
const gapListedBalance: Promise<bigint> = gapListed.getMinimumBalance(0);
const gapListedLater: Promise<{ readonly n: number }> = gapBuild([async (value: {}) => gapExtend(value, { n: 1 })]);
gapDispose(gapMixed);
// With a library that has Disposable, a client with a cleanup is one, as Kit's is, and `using` takes it.
const gapDisposable: Disposable = gapMixed;
const gapDisposableInKit: Disposable = gapInKit;
gapMixed[Symbol.dispose]();
void [gapDisposable, gapDisposableInKit];
void [gapAsKit, gapBalanceOnly, gapFetchOnly, gapMixedCluster, gapMixedBalance, gapMixedAccounts, gapInKitBalance, gapLaterPayer, gapListedBalance, gapListedLater];
// @ts-expect-error a plugin is a function
gapClient().use({ rpc: gapRpc });
// @ts-expect-error what an earlier plugin did not add is not there
gapClient().use(value => gapExtend(value, { a: 1 })).b;

// Key files and the slot-tracked iterable take Kit's own objects as they are.
import { writeArtemisKeyFile as gapWriteKey, readArtemisKeyFile as gapReadKey } from "@selenus/artemis-kit-adapter/key-files";
import { encodeArtemisKeyFile as gapKeyText, decodeArtemisKeyFile as gapKeyBytes } from "@selenus/artemis-kit-adapter/keys";
import { iterateArtemisSlotTracked as gapSlotTracked } from "@selenus/artemis-kit-adapter/reactive";
async function gapFiles(signer: gapKit.KeyPairSigner, pair: CryptoKeyPair): Promise<gapKit.Address> {
    const written = await gapWriteKey("id.json", signer);
    await gapWriteKey("pair.json", pair, { replaceExisting: true, subtle: globalThis.crypto.subtle });
    const read = await gapReadKey(written.path, { extractable: true, requireOwnerOnly: true });
    const ownerOnly: boolean | null = read.ownerOnly;
    const loaded: CryptoKeyPair = await gapKit.createKeyPairFromBytes(gapKeyBytes(gapKeyText(read.keyPair)));
    void [ownerOnly, loaded];
    return gapKit.address(read.address);
}
async function gapWatch(rpcSubscriptions: gapKit.RpcSubscriptions<gapKit.SolanaRpcSubscriptionsApi>, signal: AbortSignal): Promise<bigint> {
    const watched = gapKit.address("11111111111111111111111111111111");
    let lamports = 0n;
    for await (const update of gapSlotTracked({
        abortSignal: signal,
        rpcRequest: gapRpc.getBalance(watched),
        rpcValueMapper: (balance: gapKit.Lamports) => BigInt(balance),
        rpcSubscriptionRequest: rpcSubscriptions.accountNotifications(watched),
        rpcSubscriptionValueMapper: account => BigInt(account.lamports),
        maxBacklog: 64
    })) lamports = update.value + BigInt(update.context.slot);
    return lamports;
}
void [gapFiles, gapWatch];
// @ts-expect-error a key file is written from a key, not from an address
gapWriteKey("id.json", "11111111111111111111111111111111");

// Sysvars: Kit's records are Artemis records and the other way round, Artemis codecs stand in for Kit's, and the
// fetchers take Kit's RPC. @solana/kit does not re-export @solana/sysvars, so its types are named from there.
import type {
    SysvarClock as KitSysvarClock, SysvarEpochRewards as KitSysvarEpochRewards, SysvarEpochSchedule as KitSysvarEpochSchedule,
    SysvarLastRestartSlot as KitSysvarLastRestartSlot, SysvarRecentBlockhashes as KitSysvarRecentBlockhashes, SysvarRent as KitSysvarRent,
    SysvarSlotHashes as KitSysvarSlotHashes, SysvarSlotHistory as KitSysvarSlotHistory, SysvarStakeHistory as KitSysvarStakeHistory
} from "@solana/sysvars";
import {
    SYSVAR_CLOCK_ADDRESS as kitClockAddress, SYSVAR_INSTRUCTIONS_ADDRESS as kitInstructionsAddress, getSysvarClockCodec as kitClockCodec,
    getSysvarSlotHashesCodec as kitSlotHashesCodec, getSysvarSlotHistoryCodec as kitSlotHistoryCodec, getSysvarRentEncoder as kitRentEncoder
} from "@solana/sysvars";
import {
    ARTEMIS_SYSVAR_ADDRESSES, artemisSysvarCodec, fetchArtemisSysvar, fetchArtemisSysvars, fetchArtemisStakeActivations,
    artemisEpochSchedule, artemisRentExemptMinimum, artemisStakeActivation, readArtemisStakeHistory,
    type ArtemisSysvarClock, type ArtemisSysvarEpochRewards, type ArtemisSysvarEpochSchedule, type ArtemisSysvarLastRestartSlot,
    type ArtemisSysvarRecentBlockhashes, type ArtemisSysvarRent, type ArtemisSysvarSlotHashes, type ArtemisSysvarSlotHistory,
    type ArtemisSysvarStakeHistory, type ArtemisStakeActivationState, type ArtemisSysvarName, type ArtemisSlotHashesReader
} from "@selenus/artemis-kit-adapter/sysvars";
function sysvarSame<A, B>(toB: (a: A) => B, toA: (b: B) => A) { void [toB, toA]; }
sysvarSame((a: KitSysvarClock): ArtemisSysvarClock => a, (b: ArtemisSysvarClock): KitSysvarClock => b);
sysvarSame((a: KitSysvarEpochRewards): ArtemisSysvarEpochRewards => a, (b: ArtemisSysvarEpochRewards): KitSysvarEpochRewards => b);
sysvarSame((a: KitSysvarEpochSchedule): ArtemisSysvarEpochSchedule => a, (b: ArtemisSysvarEpochSchedule): KitSysvarEpochSchedule => b);
sysvarSame((a: KitSysvarLastRestartSlot): ArtemisSysvarLastRestartSlot => a, (b: ArtemisSysvarLastRestartSlot): KitSysvarLastRestartSlot => b);
sysvarSame((a: KitSysvarRecentBlockhashes): ArtemisSysvarRecentBlockhashes => a, (b: ArtemisSysvarRecentBlockhashes): KitSysvarRecentBlockhashes => b);
sysvarSame((a: KitSysvarRent): ArtemisSysvarRent => a, (b: ArtemisSysvarRent): KitSysvarRent => b);
sysvarSame((a: KitSysvarSlotHashes): ArtemisSysvarSlotHashes => a, (b: ArtemisSysvarSlotHashes): KitSysvarSlotHashes => b);
sysvarSame((a: KitSysvarSlotHistory): ArtemisSysvarSlotHistory => a, (b: ArtemisSysvarSlotHistory): KitSysvarSlotHistory => b);
sysvarSame((a: KitSysvarStakeHistory): ArtemisSysvarStakeHistory => a, (b: ArtemisSysvarStakeHistory): KitSysvarStakeHistory => b);
const sysvarClockAddress: typeof kitClockAddress = ARTEMIS_SYSVAR_ADDRESSES.clock;
const sysvarInstructionsAddress: typeof kitInstructionsAddress = ARTEMIS_SYSVAR_ADDRESSES.instructions;
// @ts-expect-error another sysvar's address
const sysvarWrongAddress: typeof kitClockAddress = ARTEMIS_SYSVAR_ADDRESSES.rent;
const sysvarClockCodec: gapKit.FixedSizeCodec<KitSysvarClock, KitSysvarClock, 40> = artemisSysvarCodec("clock");
const sysvarHashesCodec: gapKit.VariableSizeCodec<KitSysvarSlotHashes> = artemisSysvarCodec("slotHashes");
const sysvarHistoryDecoder: gapKit.FixedSizeDecoder<KitSysvarSlotHistory, number> = artemisSysvarCodec("slotHistory");
const sysvarKitClock = kitClockCodec().decode(new Uint8Array(40));
const sysvarBack: KitSysvarClock = kitClockCodec().decode(artemisSysvarCodec("clock").encode(sysvarKitClock));
const sysvarViaKit: gapKit.ReadonlyUint8Array = kitSlotHashesCodec().encode(artemisSysvarCodec("slotHashes").decode(new Uint8Array(8)));
const sysvarHistory: KitSysvarSlotHistory = artemisSysvarCodec("slotHistory").decode(kitSlotHistoryCodec().encode({ bits: new Array(16384).fill(0n), nextSlot: 1n }));
const sysvarPlainRent: Uint8Array = artemisSysvarCodec("rent").encode({ lamportsPerByteYear: 2575n, exemptionThreshold: 1, burnPercent: 50 });
const sysvarKitRent = kitRentEncoder().encode({ lamportsPerByteYear: gapKit.lamports(2575n), exemptionThreshold: 1, burnPercent: 50 });
void [sysvarClockAddress, sysvarInstructionsAddress, sysvarWrongAddress, sysvarClockCodec, sysvarHashesCodec, sysvarHistoryDecoder, sysvarBack, sysvarViaKit, sysvarHistory, sysvarPlainRent, sysvarKitRent];
// @ts-expect-error a u64 field takes a bigint, as Kit's type has it
artemisSysvarCodec("clock").encode({ ...sysvarKitClock, slot: 1 });
// @ts-expect-error the instructions sysvar has no record
artemisSysvarCodec("instructions");
async function sysvarsFromKit(rpc: gapKit.Rpc<gapKit.SolanaRpcApi>): Promise<void> {
    const account = await gapKit.fetchEncodedAccount(rpc, ARTEMIS_SYSVAR_ADDRESSES.rent);
    if (account.exists) {
        const rent: KitSysvarRent = gapKit.decodeAccount(account, artemisSysvarCodec("rent")).data;
        const minimum: gapKit.Lamports = artemisRentExemptMinimum(rent, 165);
        const fromBytes: bigint = artemisRentExemptMinimum(account.data, 165n);
        void [minimum, fromBytes];
    }
    const clock: KitSysvarClock = await fetchArtemisSysvar(rpc, "clock", { commitment: "confirmed" });
    const now: gapKit.UnixTimestamp = clock.unixTimestamp;
    const several = await fetchArtemisSysvars(rpc, ["clock", "rent", "stakeHistory"]);
    const sameSlot: [bigint, KitSysvarClock, KitSysvarRent, KitSysvarStakeHistory] = [several.slot, several.clock, several.rent, several.stakeHistory];
    // @ts-expect-error not asked for
    void several.slotHashes;
    const readers = await fetchArtemisSysvars(rpc, ["stakeHistory", "slotHashes", "slotHistory", "epochRewards"], { inPlace: true });
    const found: gapKit.Blockhash | null = readers.slotHashes.find(readers.slot - 2n);
    const present: boolean = readers.slotHistory.has(readers.slot);
    const effective: bigint | undefined = readers.stakeHistory.find(0n)?.effective;
    const rewards: KitSysvarEpochRewards = readers.epochRewards;
    const schedule = artemisEpochSchedule(await rpc.getEpochSchedule().send());
    const [epoch, index]: [bigint, bigint] = schedule.getEpochAndSlotIndex(several.slot);
    const status = artemisStakeActivation({ stake: 5n, activationEpoch: 1n, deactivationEpoch: 18446744073709551615n }, { epoch, history: several.stakeHistory });
    const inPlace = artemisStakeActivation(new Uint8Array(200), { epoch: 3, history: readArtemisStakeHistory(new Uint8Array(0)), newRateEpoch: null });
    const activations = await fetchArtemisStakeActivations(rpc, [gapKit.address("Stake11111111111111111111111111111111111111")]);
    const first: gapKit.Address | undefined = activations.activations[0]?.address;
    const state: ArtemisStakeActivationState | undefined = activations.activations[0]?.state;
    const given = await fetchArtemisStakeActivations({ getMultipleAccounts: rpc.getMultipleAccounts }, [], { epochSchedule: schedule });
    // @ts-expect-error without a schedule the RPC must answer getEpochSchedule
    await fetchArtemisStakeActivations({ getMultipleAccounts: rpc.getMultipleAccounts }, []);
    void [now, sameSlot, found, present, effective, rewards, index, status, inPlace, first, state, given];
}
void sysvarsFromKit;
// Names known only when the code runs may be any of them, so each record may be absent; `inPlace` known only then
// gives records or readers; an empty list is refused.
async function sysvarsNamedLater(rpc: gapKit.Rpc<gapKit.SolanaRpcApi>, names: ArtemisSysvarName[], some: ("clock" | "rent")[], flag: boolean): Promise<void> {
    const wide = await fetchArtemisSysvars(rpc, names);
    const maybeRent: KitSysvarRent | undefined = wide.rent;
    // @ts-expect-error the rent may not have been asked for
    void wide.rent.lamportsPerByteYear;
    const narrow = await fetchArtemisSysvars(rpc, some, { commitment: "confirmed" });
    const maybeClock: KitSysvarClock | undefined = narrow.clock;
    // @ts-expect-error not among the names
    void narrow.slotHashes;
    const either = await fetchArtemisSysvars(rpc, ["clock", "slotHashes"], { inPlace: flag });
    const clock: KitSysvarClock = either.clock;
    const hashes: KitSysvarSlotHashes | ArtemisSlotHashesReader = either.slotHashes;
    const readers = await fetchArtemisSysvars(rpc, names, { inPlace: true });
    const reader: ArtemisSlotHashesReader | undefined = readers.slotHashes;
    const none = await fetchArtemisSysvars(rpc, []);
    // @ts-expect-error an empty list is refused, so there is no answer to read
    void none.slot;
    const slot: bigint = wide.slot;
    void [maybeRent, maybeClock, clock, hashes, reader, slot];
}
void sysvarsNamedLater;

// Promises, pipe and the rest of @solana/accounts, with Kit's signatures.
import { artemisSafeRace, getArtemisAbortablePromise, isArtemisAbortError } from "@selenus/artemis-kit-adapter/promises";
import { artemisPipe } from "@selenus/artemis-kit-adapter/functional";
import {
    ARTEMIS_BASE_ACCOUNT_SIZE, parseArtemisParsedAccount, parseArtemisBase58Account, fetchArtemisParsedAccount, fetchArtemisParsedAccounts,
    decodeArtemisAccount, assertArtemisAccountExists, assertArtemisAccountsExist, assertArtemisAccountDecoded, assertArtemisAccountsDecoded
} from "@selenus/artemis-kit-adapter/accounts";
const sameRace: typeof gapKit.safeRace = artemisSafeRace;
const sameAbortable: typeof gapKit.getAbortablePromise = getArtemisAbortablePromise;
const sameAbortCheck: typeof gapKit.isAbortError = isArtemisAbortError;
const samePipe: typeof gapKit.pipe = artemisPipe;
const kitRaceAsArtemis: typeof artemisSafeRace = gapKit.safeRace;
const kitAbortableAsArtemis: typeof getArtemisAbortablePromise = gapKit.getAbortablePromise;
const kitAbortCheckAsArtemis: typeof isArtemisAbortError = gapKit.isAbortError;
const kitPipeAsArtemis: typeof artemisPipe = gapKit.pipe;
const sameBaseSize: typeof gapKit.BASE_ACCOUNT_SIZE = ARTEMIS_BASE_ACCOUNT_SIZE;
const piped: string = artemisPipe(1, n => n + 1, n => n * 2, String);
const raced: Promise<number | string> = artemisSafeRace([Promise.resolve(1), Promise.resolve("a")]);
void [sameRace, sameAbortable, sameAbortCheck, samePipe, kitRaceAsArtemis, kitAbortableAsArtemis, kitAbortCheckAsArtemis, kitPipeAsArtemis, sameBaseSize, piped, raced];
async function accountsFromKit(rpc: gapKit.Rpc<gapKit.SolanaRpcApi>, where: gapKit.Address): Promise<void> {
    const encoded = await gapKit.fetchEncodedAccount(rpc, where);
    const decoded = decodeArtemisAccount(encoded, artemisSysvarCodec("clock"));
    if (decoded.exists) { const slot: bigint = decoded.data.slot; void slot; }
    assertArtemisAccountExists(encoded);
    const data: Uint8Array = encoded.data;
    const parsed = await fetchArtemisParsedAccount<{ lamportsPerByte: string }>(rpc, ARTEMIS_SYSVAR_ADDRESSES.rent);
    if (parsed.exists && !(parsed.data instanceof Uint8Array)) { const price: string = parsed.data.lamportsPerByte; void price; }
    const many = await fetchArtemisParsedAccounts(rpc, [where, where], { maxConcurrentRequests: 2 });
    assertArtemisAccountsExist(many);
    assertArtemisAccountsDecoded(many);
    const one = parseArtemisParsedAccount(where, null);
    assertArtemisAccountDecoded(one);
    const raw = parseArtemisBase58Account(where, null);
    void [data, raw];
}
void accountsFromKit;
// Kit's Account and EncodedAccount say nothing of `exists`, and EncodedAccount's bytes are read-only: the helpers
// take them as Kit's do. The other way, the records and lists the fetchers give go into Kit's own helpers.
async function accountTypesBothWays(rpc: gapKit.Rpc<gapKit.SolanaRpcApi>, where: gapKit.Address, plain: gapKit.Account<Uint8Array>,
    encoded: gapKit.EncodedAccount, present: gapKit.EncodedAccount & { readonly exists: true }, mixed: gapKit.Account<{ n: bigint } | Uint8Array>,
    list: gapKit.Account<{ n: bigint } | Uint8Array>[], readonlyList: gapKit.Account<gapKit.ReadonlyUint8Array | { n: bigint }>[]): Promise<void> {
    const box = { decode: (bytes: Uint8Array) => ({ n: BigInt(bytes.length) }) };
    const fromPlain: bigint = decodeArtemisAccount(plain, box).data.n;
    const fromEncoded: bigint = decodeArtemisAccount(encoded, gapKit.getU64Decoder()).data;
    const fromPresent: bigint = decodeArtemisAccount(present, box).data.n;
    assertArtemisAccountDecoded(mixed);
    const one: bigint = mixed.data.n;
    assertArtemisAccountsDecoded(list);
    const first: bigint = list[0].data.n;
    assertArtemisAccountsDecoded(readonlyList);
    const second: bigint = readonlyList[0].data.n;
    const fetched = await fetchArtemisParsedAccounts(rpc, [where, where]);
    fetched.sort(() => 0);
    gapKit.assertAccountsExist(fetched);
    const bytesList = await fetchArtemisAccounts(rpc, [where], null);
    const kitDecoded = gapKit.decodeAccount(bytesList[0], gapKit.getStructDecoder([["n", gapKit.getU64Decoder()]]));
    const kitList: gapKit.MaybeEncodedAccount[] = bytesList;
    const hashes = await fetchArtemisParsedAccount<{ slot: bigint; hash: string }[]>(rpc, ARTEMIS_SYSVAR_ADDRESSES.slotHashes);
    if (hashes.exists && !(hashes.data instanceof Uint8Array)) { const slots: bigint[] = hashes.data.map(entry => entry.slot); void slots; }
    void [fromPlain, fromEncoded, fromPresent, one, first, second, kitDecoded, kitList];
}
void accountTypesBothWays;

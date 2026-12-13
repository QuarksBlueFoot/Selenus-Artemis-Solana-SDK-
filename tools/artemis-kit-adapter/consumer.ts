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
import { compileArtemisLayout, asArtemisCodec } from "@selenus/artemis-kit-adapter/binary";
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
    findArtemisProgramAddress, generateArtemisKeyPair, isArtemisOnCurve, verifyArtemisSignature, artemisSha256, type ArtemisKeyPair
} from "@selenus/artemis-kit-adapter/keys";
import {
    createArtemisKeyPairSigner, createArtemisNoopSigner, getArtemisKitTransactionSignature, partiallySignArtemisKitTransaction,
    signAndSendArtemisKitTransactionMessage, signArtemisKitTransaction, signArtemisKitTransactionMessage, verifyArtemisKitTransaction
} from "@selenus/artemis-kit-adapter/signers";
const ownKey: ArtemisKeyPair = createArtemisKeyPair(new Uint8Array(32), { extractable: true });
const ownSignature: Uint8Array = ownKey.sign(new Uint8Array(1));
const ownVerified: boolean = verifyArtemisSignature(ownKey.address, ownSignature, new Uint8Array(1));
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

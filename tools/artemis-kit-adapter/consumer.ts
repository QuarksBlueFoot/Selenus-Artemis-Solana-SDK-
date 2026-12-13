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

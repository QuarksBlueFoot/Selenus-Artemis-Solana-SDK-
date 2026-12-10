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

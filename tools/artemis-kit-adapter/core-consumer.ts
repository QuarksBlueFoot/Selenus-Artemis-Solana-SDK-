import { decodeArtemisAddress, encodeArtemisAddress } from "@selenus/artemis-core/address";
import { prepareArtemisLegacy } from "@selenus/artemis-core/legacy";
import { prepareArtemisV1WithBudget } from "@selenus/artemis-core/v1";
import { createArtemisRpcTransport, type ArtemisRpcTransport } from "@selenus/artemis-core/rpc";
import { artemisRpcJsonCodec } from "@selenus/artemis-core/json";
import { prepareArtemisV1, type ArtemisV1Input } from "@selenus/artemis-core";

const key: Uint8Array = decodeArtemisAddress("11111111111111111111111111111111");
const address: string = encodeArtemisAddress(key);
const legacy = prepareArtemisLegacy({version:0,feePayer:key,instructions:[]});
const plan = prepareArtemisV1WithBudget({feePayer:key,instructions:[]});
const input: ArtemisV1Input = {feePayer:key,recentBlockhash:key,instructions:[]};
const transport: ArtemisRpcTransport = createArtemisRpcTransport({request:async body=>body},artemisRpcJsonCodec);
void [address,legacy.materialize(key),plan.materialize(key),prepareArtemisV1(input),transport];
// @ts-expect-error priority fees require bigint
plan.measure({priorityFeeLamports:1});
// @ts-expect-error unsupported version
prepareArtemisLegacy({version:1,feePayer:key,instructions:[]});

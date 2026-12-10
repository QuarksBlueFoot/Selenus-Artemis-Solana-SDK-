import type { ArtemisRpcTextCodec } from "./rpc.cjs";

export function parseArtemisRpcJson(text: string): unknown;
export function stringifyArtemisRpcJson(input: unknown): string;
export const artemisRpcJsonCodec: Readonly<ArtemisRpcTextCodec>;

import type { RpcTransport } from "@solana/kit";

/** One raw JSON-RPC exchange. The host owns endpoint policy and actual cancellation. */
export interface ArtemisRawRpcHost {
    request(body: string, signal?: AbortSignal): Promise<string>;
}

/** Use an appropriate lossless integer codec for Solana RPC, not plain JSON.parse. */
export interface ArtemisRpcTextCodec {
    toJson(payload: unknown): string;
    fromJson(response: string, request: unknown): unknown;
}

export interface ArtemisRpcTransportOptions {
    maxRequestChars?: number;
    maxResponseChars?: number;
}

export class ArtemisKitRpcProtocolError extends Error {}

/** Single request, exact ID correlation, no implicit transport replay. */
export function createArtemisKitRpcTransport(
    host: ArtemisRawRpcHost,
    codec: ArtemisRpcTextCodec,
    options?: ArtemisRpcTransportOptions
): RpcTransport;

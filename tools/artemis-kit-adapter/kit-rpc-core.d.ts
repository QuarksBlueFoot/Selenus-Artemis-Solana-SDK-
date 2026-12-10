/** Structural single-request contract; no upstream SDK type dependency. */
export type ArtemisRpcTransport = <TResponse = unknown>(config: Readonly<{
    payload: unknown;
    signal?: AbortSignal;
}>) => Promise<TResponse>;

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
): ArtemisRpcTransport;
/** Neutral spelling of the same host-independent transport. */
export const createArtemisRpcTransport: typeof createArtemisKitRpcTransport;

/** Optional HTTP host for environments with standard streaming Fetch APIs. */
export interface ArtemisFetchRpcHostOptions {
    fetch?: typeof fetch;
    headers?: HeadersInit;
    maxRequestBytes?: number;
    maxResponseBytes?: number;
}
export class ArtemisRpcHttpError extends Error {
    readonly status: number;
}
export function createArtemisFetchRpcHost(endpoint: string | URL, options?: ArtemisFetchRpcHostOptions): ArtemisRawRpcHost;

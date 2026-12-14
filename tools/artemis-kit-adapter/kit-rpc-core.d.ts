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

/** Optional HTTP host over the platform's Fetch API. */
export interface ArtemisFetchRpcHostOptions {
    fetch?: typeof fetch;
    headers?: HeadersInit;
    maxRequestBytes?: number;
    /**
     * Where a response has a stream, reading stops once this many bytes have arrived. Where it has none, as under
     * React Native, the platform has downloaded and decoded the response already: one whose declared or actual
     * size exceeds the limit is refused, but its download is not prevented.
     */
    maxResponseBytes?: number;
}
export class ArtemisRpcHttpError extends Error {
    readonly status: number;
}
/**
 * The endpoint must be an http or https address with no user name, password or fragment; that is checked without
 * the platform's URL class. A redirect is refused: by the platform where it honours `redirect: "error"`, and
 * otherwise, as under React Native, when the response reports another origin than the endpoint's.
 */
export function createArtemisFetchRpcHost(endpoint: string | URL, options?: ArtemisFetchRpcHostOptions): ArtemisRawRpcHost;

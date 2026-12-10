/** Native Android bridge methods; handle is distinct from the RPC request ID. */
export interface ArtemisNativeRawRpcBridge {
    rawRpcRequest(handle: string, body: string): Promise<string>;
    cancelRawRpcRequest(handle: string): void | Promise<void>;
}

/** Structurally compatible with the standalone adapter's ArtemisRawRpcHost. */
export interface ArtemisNativeRawRpcHost {
    request(body: string, signal?: AbortSignal): Promise<string>;
}

/** Uses the configured native RPC endpoint. No wallet authorization required. */
export function createArtemisNativeRpcHost(bridge?: ArtemisNativeRawRpcBridge): ArtemisNativeRawRpcHost;

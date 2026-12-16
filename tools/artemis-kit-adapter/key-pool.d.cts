import type { ArtemisKeyPair, ArtemisGrindOptions } from "./keys.cjs";

export interface ArtemisKeySearchPool {
    /** One search at a time. Candidates arrive in worker completion order. */
    search(options: Pick<ArtemisGrindOptions, "matches" | "abortSignal" | "maxAttempts" | "extractable">): Promise<ArtemisKeyPair>;
    close(): Promise<void>;
}

export function createArtemisKeySearchPool(options?: {
    readonly workers?: number;
    readonly batchSize?: number;
}): ArtemisKeySearchPool;

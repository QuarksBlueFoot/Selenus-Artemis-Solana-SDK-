/**
 * Promise.race without its leak: a contender raced many times that never
 * settles keeps no reference to the races that are over. Kit's safeRace.
 */
export function artemisSafeRace<T extends readonly unknown[] | []>(contenders: T): Promise<Awaited<T[number]>>;

/**
 * The promise itself without a signal; with one, a promise that rejects with
 * the signal's reason when it aborts, even when the promise has already
 * settled. The listener leaves the signal as soon as either happens. A signal
 * with no `reason` rejects with an AbortError. Kit's getAbortablePromise.
 */
export function getArtemisAbortablePromise<T>(promise: Promise<T>, abortSignal?: AbortSignal): Promise<T>;

/** Whether a value is an Error named AbortError. Kit's isAbortError. */
export function isArtemisAbortError(error: unknown): error is Error;

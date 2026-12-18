"use strict";

// Kit's @solana/promises: a race that does not leak, a promise that an abort
// signal can end, and the test for the error an abort makes. Two things differ.
// The abortable promise takes its listener off the signal when it settles,
// where Kit's stays on, after an abort as well: one listener for every call
// that ever used the signal, for as long as the signal is kept. A signal with no `reason`, as React Native's
// AbortController has, ends the promise with an AbortError, where Kit's ends
// it with undefined.

const isObject = value => value !== null && (typeof value === "object" || typeof value === "function");

// For each contender, the races waiting on it. A contender is subscribed to
// once, however many races include it, and a race leaves every contender's
// set when it settles, so a promise that never settles holds no finished race.
const contenders = new WeakMap();
function enter(contender) {
    const record = { waiting: new Set(), settled: false };
    Promise.resolve(contender).then(value => {
        record.settled = true;
        for (const race of record.waiting) race.resolve(value);
        record.waiting.clear();
    }, error => {
        record.settled = true;
        for (const race of record.waiting) race.reject(error);
        record.waiting.clear();
    });
    contenders.set(contender, record);
    return record;
}

/**
 * Promise.race without its leak: a contender that is raced many times and
 * never settles keeps no reference to the races that are over.
 */
function artemisSafeRace(entrants) {
    // Kit's race is an async function, so what cannot be iterated is a rejection, not a throw.
    let list;
    try {
        list = [...entrants];
    } catch (error) {
        return Promise.reject(error);
    }
    let race;
    const result = new Promise((resolve, reject) => {
        race = { resolve, reject };
        for (let i = 0; i < list.length; i++) {
            const contender = list[i];
            if (!isObject(contender)) {
                Promise.resolve(contender).then(resolve, reject);
                continue;
            }
            const record = contenders.get(contender) ?? enter(contender);
            if (record.settled) Promise.resolve(contender).then(resolve, reject);
            else record.waiting.add(race);
        }
    });
    const leave = () => {
        for (let i = 0; i < list.length; i++) {
            if (isObject(list[i])) contenders.get(list[i])?.waiting.delete(race);
        }
    };
    return result.then(value => {
        leave();
        return value;
    }, error => {
        leave();
        throw error;
    });
}

/** What an abort ends a promise with: the signal's reason, or an AbortError when it has none. */
function reasonOf(signal) {
    if (signal.reason !== undefined) return signal.reason;
    if (typeof DOMException === "function") return new DOMException("This operation was aborted", "AbortError");
    const error = new Error("This operation was aborted");
    error.name = "AbortError";
    return error;
}

/**
 * The promise, or with a signal, a promise that rejects with the signal's
 * reason when it aborts, even when the promise has already settled. The
 * listener leaves the signal as soon as either happens.
 */
function getArtemisAbortablePromise(promise, abortSignal) {
    if (!abortSignal) return promise;
    let listener;
    const aborted = new Promise((_, reject) => {
        if (abortSignal.aborted) reject(reasonOf(abortSignal));
        else {
            listener = () => reject(reasonOf(abortSignal));
            abortSignal.addEventListener("abort", listener);
        }
    });
    const race = artemisSafeRace([aborted, promise]);
    if (listener === undefined) return race;
    // The listener leaves when the race settles. What is returned is the promise
    // after that step, not the race, so a caller that drops it still hears of a
    // rejection, as from Kit's. A signal that has no way to remove a listener,
    // as a small stand-in may not, or one that fails to, keeps it, as Kit's
    // always does, and the race's outcome is what the caller gets.
    const release = () => {
        try {
            if (typeof abortSignal.removeEventListener === "function") abortSignal.removeEventListener("abort", listener);
        } catch {}
    };
    return race.then(value => {
        release();
        return value;
    }, error => {
        release();
        throw error;
    });
}

/** Whether a value is an error whose name is AbortError, as Kit decides it. */
function isArtemisAbortError(error) {
    return error instanceof Error && error.name === "AbortError";
}

module.exports = { artemisSafeRace, getArtemisAbortablePromise, isArtemisAbortError };

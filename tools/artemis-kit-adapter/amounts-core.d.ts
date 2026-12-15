export type ArtemisAmountSignedness = "signed" | "unsigned";
/**
 * What to do with a result that is not exact. `strict`, the default, refuses it.
 * `trunc` goes toward zero, `floor` down, `ceil` up, and `round` to the nearest
 * with a half going away from zero.
 */
export type ArtemisAmountRounding = "strict" | "trunc" | "floor" | "ceil" | "round";

/** An amount in decimal fractions. The shape is Kit's `DecimalFixedPoint`. */
export interface ArtemisDecimalAmount<TSignedness extends ArtemisAmountSignedness = ArtemisAmountSignedness, TTotalBits extends number = number, TDecimals extends number = number> {
    readonly kind: "decimalFixedPoint";
    readonly signedness: TSignedness;
    readonly totalBits: TTotalBits;
    readonly decimals: TDecimals;
    /** The amount in its smallest unit. */
    readonly raw: bigint;
}
/** An amount in binary fractions. The shape is Kit's `BinaryFixedPoint`. */
export interface ArtemisBinaryAmount<TSignedness extends ArtemisAmountSignedness = ArtemisAmountSignedness, TTotalBits extends number = number, TFractionalBits extends number = number> {
    readonly kind: "binaryFixedPoint";
    readonly signedness: TSignedness;
    readonly totalBits: TTotalBits;
    readonly fractionalBits: TFractionalBits;
    readonly raw: bigint;
}
export type ArtemisAmount = ArtemisDecimalAmount | ArtemisBinaryAmount;
/** SOL counted in lamports. Kit's `Sol`. */
export type ArtemisSolAmount = ArtemisDecimalAmount<"unsigned", 64, 9>;

export type ArtemisAmountErrorReason = "invalid-text" | "out-of-range" | "overflow" | "precision-loss" | "division-by-zero" | "mismatch" | "not-an-amount" | "truncated";
export class ArtemisAmountError extends Error {
    readonly reason: ArtemisAmountErrorReason;
    /** The operation that was refused, for a result that overflowed, was not exact, or had mismatched operands. */
    readonly operation?: string;
    /** The raw units that did not fit, and the range they had to fit. */
    readonly raw?: bigint;
    readonly result?: bigint;
    readonly min?: bigint;
    readonly max?: bigint;
    /** For bytes that ran out. */
    readonly offset?: number;
    readonly size?: number;
}

/** One kind of amount: its range worked out once, and everything that makes or checks a value of it. */
export interface ArtemisAmounts<TAmount extends ArtemisAmount> {
    readonly kind: TAmount["kind"];
    readonly signedness: TAmount["signedness"];
    readonly totalBits: TAmount["totalBits"];
    /** The least and greatest raw units a value holds. */
    readonly min: bigint;
    readonly max: bigint;
    /** Bytes a value takes, or undefined when the width is not a whole number of bytes. */
    readonly size: number | undefined;
    readonly zero: TAmount;
    /** The amount a decimal text such as `"1.5"` spells. More digits than the amount keeps are refused unless a rounding is given. */
    parse(text: string, rounding?: ArtemisAmountRounding): TAmount;
    /** The amount of this many raw units. */
    of(raw: bigint): TAmount;
    /** numerator / denominator as an amount. */
    ratio(numerator: bigint, denominator: bigint, rounding?: ArtemisAmountRounding): TAmount;
    /** Whether a value is an amount of this kind with its raw units in range. */
    is(value: unknown): value is TAmount;
    assert(value: unknown): asserts value is TAmount;
    encode(value: TAmount): Uint8Array;
    /** Write a value at an offset and return the offset after it. */
    write(value: TAmount, bytes: Uint8Array, offset?: number): number;
    /** The value in the bytes at an offset. Bytes after it are left alone. */
    decode(bytes: Uint8Array, offset?: number): TAmount;
}
export interface ArtemisDecimalAmounts<TSignedness extends ArtemisAmountSignedness, TTotalBits extends number, TDecimals extends number>
    extends ArtemisAmounts<ArtemisDecimalAmount<TSignedness, TTotalBits, TDecimals>> {
    readonly decimals: TDecimals;
}
export interface ArtemisBinaryAmounts<TSignedness extends ArtemisAmountSignedness, TTotalBits extends number, TFractionalBits extends number>
    extends ArtemisAmounts<ArtemisBinaryAmount<TSignedness, TTotalBits, TFractionalBits>> {
    readonly fractionalBits: TFractionalBits;
}
/** Bytes are little-endian unless `endian` is `"be"`. */
export interface ArtemisAmountsConfig { readonly endian?: "le" | "be" }

/** Amounts with `decimals` digits after the point. Does the work of Kit's `decimalFixedPoint`, `rawDecimalFixedPoint`, `ratioDecimalFixedPoint`, the codec and the guards. */
export function artemisDecimalAmounts<TSignedness extends ArtemisAmountSignedness, TTotalBits extends number, TDecimals extends number>(
    signedness: TSignedness, totalBits: TTotalBits, decimals: TDecimals, config?: ArtemisAmountsConfig
): ArtemisDecimalAmounts<TSignedness, TTotalBits, TDecimals>;
/** Amounts with `fractionalBits` bits after the point, such as Q32.32 prices. */
export function artemisBinaryAmounts<TSignedness extends ArtemisAmountSignedness, TTotalBits extends number, TFractionalBits extends number>(
    signedness: TSignedness, totalBits: TTotalBits, fractionalBits: TFractionalBits, config?: ArtemisAmountsConfig
): ArtemisBinaryAmounts<TSignedness, TTotalBits, TFractionalBits>;
/** Amounts of a token with this many decimals, as its accounts hold them: unsigned, 64 bits. The same object for the same decimals. */
export function artemisTokenAmounts<TDecimals extends number>(decimals: TDecimals): ArtemisDecimalAmounts<"unsigned", 64, TDecimals>;
/** SOL: unsigned, 64 bits, nine decimals. One raw unit is a lamport. */
export const artemisSolAmounts: ArtemisDecimalAmounts<"unsigned", 64, 9>;
/** Kit's `sol`: `artemisSol("1.5").raw` is 1,500,000,000 lamports. */
export function artemisSol(text: string, rounding?: ArtemisAmountRounding): ArtemisSolAmount;
export function artemisLamportsToSol(lamports: bigint): ArtemisSolAmount;
export function artemisSolToLamports<TLamports extends bigint = bigint>(sol: ArtemisSolAmount): TLamports;

/** The amounts must be of one kind, width, signedness and scale. A result outside the range is refused. */
export function addArtemisAmounts<T extends ArtemisAmount>(a: T, b: T): T;
export function subtractArtemisAmounts<T extends ArtemisAmount>(a: T, b: T): T;
/** The sum of a list, checked against the range once at the end. */
export function sumArtemisAmounts<T extends ArtemisAmount>(amounts: readonly T[]): T;
/** a × b, where b is a whole number or an amount of the same kind and signedness. The result is of a's kind. */
export function multiplyArtemisAmount<T extends ArtemisAmount>(a: T, b: bigint | ArtemisAmount, rounding?: ArtemisAmountRounding): T;
export function divideArtemisAmount<T extends ArtemisAmount>(a: T, b: bigint | ArtemisAmount, rounding?: ArtemisAmountRounding): T;
/**
 * numerator / denominator of an amount: 9,950 of 10,000 for a half percent of
 * slippage. Rounded once and checked against the range once, so the product on
 * the way may be larger than the amount's width holds.
 */
export function shareOfArtemisAmount<T extends ArtemisAmount>(amount: T, numerator: bigint, denominator: bigint, rounding?: ArtemisAmountRounding): T;
/**
 * An amount divided among parts that add up to it exactly: a count, for equal
 * parts, or a list of weights. What does not divide evenly goes one raw unit at
 * a time to the parts that were cut the most, the earlier first.
 */
export function splitArtemisAmount<T extends ArtemisAmount>(amount: T, parts: number | readonly bigint[]): readonly T[];
export function negateArtemisAmount<T extends ArtemisAmount>(amount: T): T;
export function absoluteArtemisAmount<T extends ArtemisAmount>(amount: T): T;
/** -1, 0 or 1. The amounts must count in the same fractions; their widths and signedness may differ. */
export function compareArtemisAmounts(a: ArtemisAmount, b: ArtemisAmount): -1 | 0 | 1;
/** The same quantity at another width, or with other decimals or fractional bits. */
export function rescaleArtemisAmount<TTotalBits extends number, TDecimals extends number, TSignedness extends ArtemisAmountSignedness>(
    amount: ArtemisDecimalAmount<TSignedness>, totalBits: TTotalBits, decimals: TDecimals, rounding?: ArtemisAmountRounding
): ArtemisDecimalAmount<TSignedness, TTotalBits, TDecimals>;
export function rescaleArtemisAmount<TTotalBits extends number, TFractionalBits extends number, TSignedness extends ArtemisAmountSignedness>(
    amount: ArtemisBinaryAmount<TSignedness>, totalBits: TTotalBits, fractionalBits: TFractionalBits, rounding?: ArtemisAmountRounding
): ArtemisBinaryAmount<TSignedness, TTotalBits, TFractionalBits>;
export function toSignedArtemisAmount<TTotalBits extends number, TDecimals extends number>(amount: ArtemisDecimalAmount<ArtemisAmountSignedness, TTotalBits, TDecimals>): ArtemisDecimalAmount<"signed", TTotalBits, TDecimals>;
export function toSignedArtemisAmount<TTotalBits extends number, TFractionalBits extends number>(amount: ArtemisBinaryAmount<ArtemisAmountSignedness, TTotalBits, TFractionalBits>): ArtemisBinaryAmount<"signed", TTotalBits, TFractionalBits>;
export function toUnsignedArtemisAmount<TTotalBits extends number, TDecimals extends number>(amount: ArtemisDecimalAmount<ArtemisAmountSignedness, TTotalBits, TDecimals>): ArtemisDecimalAmount<"unsigned", TTotalBits, TDecimals>;
export function toUnsignedArtemisAmount<TTotalBits extends number, TFractionalBits extends number>(amount: ArtemisBinaryAmount<ArtemisAmountSignedness, TTotalBits, TFractionalBits>): ArtemisBinaryAmount<"unsigned", TTotalBits, TFractionalBits>;

export interface ArtemisAmountTextOptions {
    /** Digits after the point. Fewer than the amount holds need a rounding. */
    readonly decimals?: number;
    readonly rounding?: ArtemisAmountRounding;
    /** Keep trailing zeros. They are dropped otherwise. */
    readonly padTrailingZeros?: boolean;
}
/** The amount as decimal text, exact. */
export function artemisAmountToString(amount: ArtemisAmount, options?: ArtemisAmountTextOptions): string;
/** The amount through an `Intl.NumberFormat`, which is given every digit as text. */
export function formatArtemisAmount(formatter: { format(value: any): string }, amount: ArtemisAmount): string;
/** The nearest double, for charts and estimates. */
export function artemisAmountToNumber(amount: ArtemisAmount): number;

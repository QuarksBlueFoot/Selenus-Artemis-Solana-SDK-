export type ArtemisWireScalar = "bool" | "shortU16" | "u8" | "i8" | "u16" | "i16" | "u32" | "i32" | "u64" | "i64" | "u128" | "i128";
export type ArtemisWireSchema = ArtemisWireScalar
    | { readonly kind: "bytes"; readonly length: number; readonly maxLength?: never }
    | { readonly kind: "bytes"; readonly maxLength: number; readonly length?: never; readonly countFrom?: string }
    | { readonly kind: "utf8"; readonly maxLength: number; readonly length?: never }
    | { readonly kind: "option"; readonly item: ArtemisWireSchema }
    | { readonly kind: "array"; readonly item: ArtemisWireSchema; readonly length: number; readonly maxLength?: never }
    | { readonly kind: "array"; readonly item: ArtemisWireSchema; readonly maxLength: number; readonly length?: never; readonly countFrom?: string }
    | { readonly kind: "union"; readonly variants: readonly (readonly [number, ArtemisWireSchema])[] }
    | { readonly kind: "struct"; readonly fields: readonly (readonly [string, ArtemisWireSchema])[] };
export type ArtemisWireValue<S extends ArtemisWireSchema> =
    S extends "bool" ? boolean :
    S extends "u64" | "i64" | "u128" | "i128" ? bigint :
    S extends ArtemisWireScalar ? number :
    S extends { kind: "bytes" } ? Uint8Array :
    S extends { kind: "utf8" } ? string :
    S extends { kind: "option"; item: infer I extends ArtemisWireSchema } ? ArtemisWireValue<I> | null :
    S extends { kind: "array"; item: infer I extends ArtemisWireSchema } ? readonly ArtemisWireValue<I>[] :
    S extends { kind: "union"; variants: infer V extends readonly (readonly [number, ArtemisWireSchema])[] } ?
        { [P in V[number] as P[0]]: { tag: P[0]; value: ArtemisWireValue<P[1]> } }[V[number][0]] :
    S extends { kind: "struct"; fields: infer F extends readonly (readonly [string, ArtemisWireSchema])[] } ?
        { [P in F[number] as P[0]]: ArtemisWireValue<P[1]> } : never;
export interface ArtemisLayoutOptions {
    /** Per-value byte limit, at most 16 MiB. */
    readonly maxBytes?: number;
    /** Aggregate array elements and struct fields, at most 1,000,000. */
    readonly maxItems?: number;
}
export interface ArtemisLayoutReadOptions {
    /** Opt in to byte views that alias the caller's storage. Default is owned copies. */
    readonly borrowBytes?: boolean;
}
export interface ArtemisFieldRange { readonly offset: number; readonly size: number }
export interface ArtemisBinaryLayout<T> {
    readonly fixedSize: number | undefined;
    readonly maxSize: number;
    readonly fieldOffsets: Readonly<Record<string, ArtemisFieldRange | undefined>>;
    getSizeFromValue(value: T): number;
    encode(value: T): Uint8Array<ArrayBuffer>;
    /** Validate size before writing; byte fields must not share the destination backing store. */
    write(value: T, bytes: Uint8Array, offset?: number): number;
    read(bytes: Uint8Array, offset?: number, end?: number, options?: ArtemisLayoutReadOptions): [T, number];
    /** Require exact input consumption. */
    decode(bytes: Uint8Array, options?: ArtemisLayoutReadOptions): T;
    /** Project a statically positioned fixed-width field; does not validate unrelated fields. */
    readField<K extends keyof T & string>(bytes: Uint8Array, name: K, offset?: number, end?: number, options?: ArtemisLayoutReadOptions): T[K];
}
/** Compile a trusted schema once. No runtime imports, code generation or user codec callbacks. */
export function compileArtemisLayout<const S extends ArtemisWireSchema>(schema: S, options?: ArtemisLayoutOptions): ArtemisBinaryLayout<ArtemisWireValue<S>>;

/** Readonly typed-array view accepted by structural offset codecs. */
export type ArtemisReadonlyBytes = Omit<Uint8Array, "copyWithin" | "fill" | "reverse" | "set" | "sort"> & { readonly [n: number]: number };
export interface ArtemisOffsetCodec<T> {
    readonly encode: (value: T) => Uint8Array<ArrayBuffer>;
    readonly write: (value: T, bytes: Uint8Array, offset: number) => number;
    readonly read: (bytes: ArtemisReadonlyBytes | Uint8Array, offset: number) => [T, number];
    /** Decode one value at offset; unlike layout.decode, permits following bytes. */
    readonly decode: (bytes: ArtemisReadonlyBytes | Uint8Array, offset?: number) => T;
}
export type ArtemisComposableCodec<T> = ArtemisOffsetCodec<T> & (
    { readonly fixedSize: number } | { readonly maxSize: number; readonly getSizeFromValue: (value: T) => number }
);
/** Adapt a trusted compiled layout to the structural fixed/variable codec contract. */
export function asArtemisCodec<T>(layout: ArtemisBinaryLayout<T>): ArtemisComposableCodec<T>;

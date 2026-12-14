/** "address" is 32 bytes on the wire and canonical Base58 text in the value. */
export type ArtemisWireScalar = "bool" | "shortU16" | "address" | "u8" | "i8" | "u16" | "i16" | "u32" | "i32" | "u64" | "i64" | "u128" | "i128" | "u256" | "i256" | "f32" | "f64";
/** Width of a length or count prefix. The default is "u32". A "u64" count must stay within the safe integer range. */
export type ArtemisWireLengthPrefix = "u8" | "u16" | "u32" | "u64" | "shortU16";
/** Width of an option, union or enum tag. The default is "u8". */
export type ArtemisWireTag = "u8" | "u16" | "u32";
/** How a byte string, text or array finds its length: fixed, behind a prefix, or the rest of the window. */
export type ArtemisWireExtent =
    | { readonly length: number; readonly maxLength?: never; readonly prefix?: never; readonly countFrom?: never; readonly remainder?: never }
    | { readonly maxLength: number; readonly length?: never; readonly prefix?: ArtemisWireLengthPrefix; readonly countFrom?: never; readonly remainder?: never }
    /** No length on the wire. Only valid as the last thing in the layout. */
    | { readonly maxLength: number; readonly length?: never; readonly remainder: true; readonly prefix?: never; readonly countFrom?: never };
/** A length taken from an earlier unsigned count field of the same struct. */
export type ArtemisWireCounted = { readonly maxLength: number; readonly countFrom: string; readonly length?: never; readonly prefix?: never; readonly remainder?: never };
export type ArtemisWireKeySchema = Exclude<ArtemisWireScalar, "f32" | "f64">
    | { readonly kind: "bytes"; readonly length: number; readonly maxLength?: never }
    | { readonly kind: "bytes"; readonly maxLength: number; readonly length?: never; readonly prefix?: ArtemisWireLengthPrefix; readonly countFrom?: never }
    | { readonly kind: "utf8"; readonly maxLength: number; readonly length?: never; readonly prefix?: ArtemisWireLengthPrefix };
export type ArtemisWireSchema = ArtemisWireScalar
    | { readonly kind: "bigEndian"; readonly item: Exclude<ArtemisWireScalar, "bool" | "address" | "shortU16"> }
    | ({ readonly kind: "bytes" } & (ArtemisWireExtent | ArtemisWireCounted))
    /** A fixed byte width. Short flag lists are padded with false. */
    | { readonly kind: "bitArray"; readonly size: number; readonly backward?: boolean }
    /** A fixed-length string is NUL padded and cannot contain NUL. */
    | ({ readonly kind: "utf8" } & ArtemisWireExtent)
    /**
     * Default: a tag, then the item when present. `fixed`: a tag, then a slot of the
     * item's width that is zero-filled when absent and not inspected on read.
     * `tag: "none"`: no tag, and a zero-filled slot means absent.
     */
    | { readonly kind: "option"; readonly representation?: "kit"; readonly item: ArtemisWireSchema; readonly tag?: ArtemisWireTag | "none"; readonly fixed?: true; readonly remainder?: never }
    /** A nonempty byte marker in place of the omitted item. With no tag its prefix is reserved. */
    | { readonly kind: "option"; readonly representation?: "kit"; readonly item: ArtemisWireSchema; readonly noneValue: Uint8Array; readonly tag?: ArtemisWireTag | "none"; readonly fixed?: never; readonly remainder?: never }
    /** No tag: present when bytes remain. Only valid as the last thing in the layout. */
    | { readonly kind: "option"; readonly representation?: "kit"; readonly item: ArtemisWireSchema; readonly remainder: true; readonly tag?: never; readonly fixed?: never }
    /** The prefix counts payload bytes. The child must consume exactly that window. */
    | { readonly kind: "sizePrefix"; readonly prefix: ArtemisWireLengthPrefix; readonly maxLength: number; readonly item: ArtemisWireSchema }
    | { readonly kind: "hiddenPrefix"; readonly bytes: Uint8Array; readonly item: ArtemisWireSchema }
    | ({ readonly kind: "array"; readonly item: ArtemisWireSchema } & (ArtemisWireExtent | ArtemisWireCounted))
    /** A zero u16 tag marks unused space in a trailing extension list. */
    | { readonly kind: "array"; readonly item: ArtemisWireSchema; readonly remainder: true; readonly zeroTerminated: true; readonly maxLength: number }
    | { readonly kind: "map"; readonly key: ArtemisWireKeySchema; readonly value: ArtemisWireSchema; readonly maxLength: number; readonly prefix?: ArtemisWireLengthPrefix }
    /** Keep entry order for maps with primitive keys. Byte keys require canonical comparison. */
    | { readonly kind: "map"; readonly order: "insertion"; readonly key: Exclude<ArtemisWireKeySchema, { kind: "bytes" }>; readonly value: ArtemisWireSchema; readonly maxLength: number; readonly prefix?: ArtemisWireLengthPrefix }
    | { readonly kind: "set"; readonly item: ArtemisWireKeySchema; readonly maxLength: number; readonly prefix?: ArtemisWireLengthPrefix }
    | { readonly kind: "sentinelArray"; readonly item: ArtemisWireSchema; readonly sentinel: Uint8Array; readonly maxLength: number }
    /** `names`, one per variant in order, are not used by the layout: a program client reads and writes a named union as { __kind: "Name", ... }. */
    | { readonly kind: "union"; readonly variants: readonly (readonly [number, ArtemisWireSchema])[]; readonly tag?: ArtemisWireTag; readonly names?: readonly string[] }
    | { readonly kind: "tsEnum"; readonly members: Readonly<Record<string, string | number>>; readonly tag?: ArtemisWireTag; readonly useValuesAsDiscriminators?: boolean }
    /** Named variants, written as their position in the list. */
    | { readonly kind: "enum"; readonly variants: readonly string[]; readonly tag?: ArtemisWireTag }
    | { readonly kind: "tuple"; readonly items: readonly ArtemisWireSchema[] }
    /** Fixed bytes such as a discriminator. Written by the layout, verified on read, absent from records. */
    | { readonly kind: "constant"; readonly bytes: Uint8Array }
    /** Zero bytes on write, skipped without inspection on read, absent from records. */
    | { readonly kind: "padding"; readonly length: number }
    | { readonly kind: "struct"; readonly fields: readonly (readonly [string, ArtemisWireSchema])[] };
export type ArtemisOption<T> = { readonly __option: "Some"; readonly value: T } | { readonly __option: "None" };
export type ArtemisWireValue<S extends ArtemisWireSchema> =
    S extends "bool" ? boolean :
    S extends "address" ? string :
    S extends "u64" | "i64" | "u128" | "i128" | "u256" | "i256" ? bigint :
    S extends ArtemisWireScalar ? number :
    S extends { kind: "bytes" } ? Uint8Array :
    S extends { kind: "bitArray" } ? readonly boolean[] :
    S extends { kind: "utf8" } ? string :
    S extends { kind: "bigEndian" | "sizePrefix" | "hiddenPrefix"; item: infer I extends ArtemisWireSchema } ? ArtemisWireValue<I> :
    S extends { kind: "tsEnum"; members: infer M } ? M[keyof M] :
    S extends { kind: "option"; representation: "kit"; item: infer I extends ArtemisWireSchema } ? ArtemisOption<ArtemisWireValue<I>> :
    S extends { kind: "option"; item: infer I extends ArtemisWireSchema } ? ArtemisWireValue<I> | null :
    S extends { kind: "array" | "sentinelArray"; item: infer I extends ArtemisWireSchema } ? readonly ArtemisWireValue<I>[] :
    S extends { kind: "map"; key: infer K extends ArtemisWireKeySchema; value: infer V extends ArtemisWireSchema } ? ReadonlyMap<ArtemisWireValue<K>, ArtemisWireValue<V>> :
    S extends { kind: "set"; item: infer I extends ArtemisWireKeySchema } ? ReadonlySet<ArtemisWireValue<I>> :
    S extends { kind: "union"; variants: infer V extends readonly (readonly [number, ArtemisWireSchema])[] } ?
        { [P in V[number] as P[0]]: { tag: P[0]; value: ArtemisWireValue<P[1]> } }[V[number][0]] :
    S extends { kind: "enum"; variants: infer V extends readonly string[] } ? V[number] :
    S extends { kind: "tuple"; items: infer I extends readonly ArtemisWireSchema[] } ?
        { readonly [K in keyof I]: I[K] extends ArtemisWireSchema ? ArtemisWireValue<I[K]> : never } :
    S extends { kind: "constant" | "padding" } ? undefined :
    S extends { kind: "struct"; fields: infer F extends readonly (readonly [string, ArtemisWireSchema])[] } ?
        { [P in F[number] as P[1] extends { kind: "constant" | "padding" } ? never : P[0]]: ArtemisWireValue<P[1]> } : never;
export interface ArtemisLayoutOptions {
    /** Per-value byte limit, at most 16 MiB. */
    readonly maxBytes?: number;
    /** Aggregate array elements, collection entries, tuple items and struct fields, at most 1,000,000. */
    readonly maxItems?: number;
}
export interface ArtemisLayoutReadOptions {
    /** Opt in to byte views that alias the caller's storage. Collection keys remain owned. */
    readonly borrowBytes?: boolean;
}
export interface ArtemisFieldRange { readonly offset: number; readonly size: number }
export interface ArtemisBinaryLayout<T> {
    readonly fixedSize: number | undefined;
    readonly maxSize: number;
    readonly fieldOffsets: Readonly<Record<string, ArtemisFieldRange | undefined>>;
    /** Structural size; sentinel prefix collisions and untagged option values that encode as the empty slot are checked during actual encoding. */
    getSizeFromValue(value: T): number;
    /** A layout of one width is checked and written in a single walk; one whose width varies is sized first. */
    encode(value: T): Uint8Array<ArrayBuffer>;
    /** A refused value leaves the destination unchanged; byte fields must not share the destination backing store. A layout of one width up to 4,096 bytes is composed in a private region and copied across whole, as are sentinel layouts and untagged options. */
    write(value: T, bytes: Uint8Array, offset?: number): number;
    read(bytes: Uint8Array, offset?: number, end?: number, options?: ArtemisLayoutReadOptions): [T, number];
    /** Require exact input consumption. */
    decode(bytes: Uint8Array, options?: ArtemisLayoutReadOptions): T;
    /** Project a statically positioned fixed-width field; does not validate unrelated fields. */
    readField<K extends keyof T & string>(bytes: Uint8Array, name: K, offset?: number, end?: number, options?: ArtemisLayoutReadOptions): T[K];
    /** The bytes of one statically positioned fixed-width field holding `value`, as a filter on stored accounts compares them. */
    encodeField<K extends keyof T & string>(name: K, value: T[K]): Uint8Array<ArrayBuffer>;
    /** The statically positioned constant fields of a root struct, such as a discriminator, with their offsets. Fresh copies. */
    getConstants(): { offset: number; bytes: Uint8Array<ArrayBuffer> }[];
    /**
     * Compare the statically positioned constant fields of a root struct, such as an
     * account discriminator, without decoding or throwing on a mismatch. True when
     * the layout has none.
     */
    matchesConstants(bytes: Uint8Array, offset?: number, end?: number): boolean;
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

export interface ArtemisOffsetScope {
    readonly preOffset: number;
    readonly bytes: ArtemisReadonlyBytes;
    readonly wrapBytes: (offset: number) => number;
}
export interface ArtemisOffsetRules {
    readonly preOffset?: (scope: ArtemisOffsetScope) => number;
    readonly postOffset?: (scope: ArtemisOffsetScope & { readonly newPreOffset: number; readonly postOffset: number }) => number;
}
/** Reposition one operation without changing its encoded size. Offset rules must be pure. */
export function offsetArtemisCodec<T>(codec: ArtemisComposableCodec<T>, rules?: ArtemisOffsetRules): ArtemisComposableCodec<T>;

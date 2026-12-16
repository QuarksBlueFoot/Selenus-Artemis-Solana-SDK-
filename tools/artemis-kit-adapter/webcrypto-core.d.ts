/** A key usage, as SubtleCrypto names them. */
export type ArtemisKeyUsage = "encrypt" | "decrypt" | "sign" | "verify" | "deriveKey" | "deriveBits" | "wrapKey" | "unwrapKey";
/** A key format: raw and spki for a public key, pkcs8 for a private key, jwk for either. */
export type ArtemisKeyFormat = "raw" | "pkcs8" | "spki" | "jwk";
/** Bytes as SubtleCrypto takes them: an ArrayBuffer, or any view of one. A view gives the bytes it covers. */
export type ArtemisBufferSource = ArrayBuffer | ArrayBufferView;
/** An algorithm by name or as an object with a name. Names match without regard to case. */
export type ArtemisAlgorithm = string | { readonly name: string };

/**
 * An Ed25519 key with the properties of a CryptoKey. Its material is held
 * inside the module and cannot be reached through the object.
 */
export interface ArtemisCryptoKey {
    readonly type: "private" | "public";
    readonly extractable: boolean;
    readonly algorithm: { name: "Ed25519" };
    readonly usages: ArtemisKeyUsage[];
}
export interface ArtemisCryptoKeyPair {
    readonly privateKey: ArtemisCryptoKey;
    readonly publicKey: ArtemisCryptoKey;
}
/** An Ed25519 JSON Web Key (RFC 8037): x is the public key, d the private key, both Base64url without padding. */
export interface ArtemisJsonWebKey {
    kty?: string;
    crv?: string;
    x?: string;
    d?: string;
    alg?: string;
    use?: string;
    key_ops?: string[];
    ext?: boolean;
}

/** The six methods of SubtleCrypto that Solana code calls. Each returns a promise and rejects where SubtleCrypto does. */
export interface ArtemisSubtleCrypto {
    /** A new Ed25519 key pair. The public key is always extractable. */
    generateKey(algorithm: ArtemisAlgorithm, extractable: boolean, keyUsages: readonly ArtemisKeyUsage[]): Promise<ArtemisCryptoKeyPair>;
    importKey(format: "jwk", keyData: ArtemisJsonWebKey, algorithm: ArtemisAlgorithm, extractable: boolean, keyUsages: readonly ArtemisKeyUsage[]): Promise<ArtemisCryptoKey>;
    importKey(format: "raw" | "pkcs8" | "spki", keyData: ArtemisBufferSource, algorithm: ArtemisAlgorithm, extractable: boolean, keyUsages: readonly ArtemisKeyUsage[]): Promise<ArtemisCryptoKey>;
    exportKey(format: "jwk", key: ArtemisCryptoKey): Promise<ArtemisJsonWebKey>;
    exportKey(format: "raw" | "pkcs8" | "spki", key: ArtemisCryptoKey): Promise<ArrayBuffer>;
    /** The 64-byte signature, the same bytes any Ed25519 signer gives. */
    sign(algorithm: ArtemisAlgorithm, key: ArtemisCryptoKey, data: ArtemisBufferSource): Promise<ArrayBuffer>;
    /**
     * The validator's strict rule. A public key that is checked a second time, through this key object or another made
     * from the same bytes, is given a table and verifies faster from then on.
     */
    verify(algorithm: ArtemisAlgorithm, key: ArtemisCryptoKey, signature: ArtemisBufferSource, data: ArtemisBufferSource): Promise<boolean>;
    /** SHA-256 or SHA-512. */
    digest(algorithm: ArtemisAlgorithm, data: ArtemisBufferSource): Promise<ArrayBuffer>;
}

export interface ArtemisSubtleCryptoOptions {
    /** Fills the seed of a generated key. Defaults to the host's crypto.getRandomValues; there is no weaker fallback. */
    readonly random?: (bytes: Uint8Array) => void;
    /** A SubtleCrypto that receives every call for another algorithm or with a key this module did not make. */
    readonly fallback?: object;
}
/** A SubtleCrypto for Ed25519 and SHA-256/512 that calls no host cryptography. */
export function createArtemisSubtleCrypto(options?: ArtemisSubtleCryptoOptions): ArtemisSubtleCrypto;

export interface ArtemisWebCryptoOptions {
    /** The global object to change. Defaults to globalThis. */
    readonly target?: object;
    /** "auto" leaves Ed25519 to a host that has it; "artemis" serves it here whatever the host has. */
    readonly ed25519?: "auto" | "artemis";
    /** "auto" leaves SHA-256 and SHA-512 to a host that has digest; "artemis" serves them here. */
    readonly digest?: "auto" | "artemis";
    /** Fills the seed of a generated key. Defaults to the host's crypto.getRandomValues. */
    readonly random?: (bytes: Uint8Array) => void;
}
export interface ArtemisWebCryptoInstallation {
    /** Who serves Ed25519. "undecided" until the host has been asked, which the first Ed25519 call or ready() does. */
    readonly ed25519: "artemis" | "host" | "undecided";
    /** Who serves SHA-256 and SHA-512. */
    readonly digest: "artemis" | "host";
    /** Asks the host whether it has Ed25519, if that is not yet known, and resolves with who serves what. */
    ready(): Promise<{ ed25519: "artemis" | "host"; digest: "artemis" | "host" }>;
    /** Puts back what was there before. Keys already made keep working through a SubtleCrypto from this module. */
    uninstall(): void;
}
/**
 * Give a runtime the SubtleCrypto calls Solana code makes: Ed25519 keys and
 * signatures, and SHA-256/512. It takes the place of an Ed25519 polyfill.
 */
export function installArtemisWebCrypto(options?: ArtemisWebCryptoOptions): ArtemisWebCryptoInstallation;

/** True for a key object this module made. */
export function isArtemisCryptoKey(value: unknown): value is ArtemisCryptoKey;

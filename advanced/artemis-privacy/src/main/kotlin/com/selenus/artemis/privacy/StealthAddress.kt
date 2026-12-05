package com.selenus.artemis.privacy

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.Base58
import org.bouncycastle.crypto.generators.Ed25519KeyPairGenerator
import org.bouncycastle.crypto.params.Ed25519KeyGenerationParameters
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import java.math.BigInteger
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Stealth Address Protocol for Solana.
 *
 * Lets a receiver publish one meta-address and receive each payment at a fresh one-time Solana
 * address that only the receiver can link to them and only the receiver can spend from.
 *
 * How it works:
 * 1. The receiver publishes a meta-address: an X25519 scan public key and an Ed25519 spend public
 *    key S = s*B, where s is the RFC 8032 scalar of the spend seed.
 * 2. The sender makes an ephemeral X25519 key pair, computes the shared secret
 *    X25519(ephemeral, scan) and from it the tweak h = SHA-512(domain || shared || ephemeral || S)
 *    mod L.
 * 3. The payment goes to P = S + h*B, and the sender publishes the ephemeral public key with it.
 * 4. The receiver recomputes the shared secret with the scan private key, gets h and checks P.
 * 5. The receiver spends from P with the scalar s + h mod L ([deriveStealthPrivateKey]).
 *
 * The sender knows h but not s, so it cannot spend; an observer without the scan key cannot link
 * P to the meta-address. Because s + h is a scalar that no 32-byte seed hashes to, the spending key
 * is an [ExpandedKeySigner], not a seed-based Keypair. Its signatures are standard Ed25519 and
 * verify against P like any other Solana signature.
 *
 * The scan and spend roles are separate: a wallet can hand the scan private key to a service that
 * detects payments without giving it the ability to spend.
 *
 * The point arithmetic runs on BigInteger and is not constant time (see [Edwards25519]).
 */
object StealthAddress {

  private val secureRandom = SecureRandom()

  private const val TWEAK_DOMAIN = "artemis:stealth:v2:tweak"
  private const val VIEW_TAG_DOMAIN = "artemis:stealth:v2:view-tag"
  private const val PREFIX_DOMAIN = "artemis:stealth:v2:prefix"

  // ═══════════════════════════════════════════════════════════════════════════
  // DATA TYPES
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * A stealth meta-address containing the keys needed to derive stealth addresses.
   *
   * @property scanPubkey X25519 public key used for scanning (detecting incoming payments)
   * @property spendPubkey Ed25519 public key the one-time addresses are derived from
   */
  data class StealthMetaAddress(
    val scanPubkey: ByteArray,
    val spendPubkey: ByteArray
  ) {
    init {
      require(scanPubkey.size == 32) { "Scan pubkey must be 32 bytes" }
      require(spendPubkey.size == 32) { "Spend pubkey must be 32 bytes" }
    }

    /**
     * Serialize to compact format for QR/NFC.
     * Format: "st:" + base58(scan_pubkey || spend_pubkey)
     */
    fun toCompact(): String {
      return "st:" + Base58.encode(scanPubkey + spendPubkey)
    }

    companion object {
      /**
       * Parse from compact format.
       */
      fun fromCompact(compact: String): StealthMetaAddress {
        require(compact.startsWith("st:")) { "Invalid stealth address prefix" }
        val data = Base58.decode(compact.removePrefix("st:"))
        require(data.size == 64) { "Invalid stealth address length" }
        return StealthMetaAddress(
          scanPubkey = data.copyOfRange(0, 32),
          spendPubkey = data.copyOfRange(32, 64)
        )
      }
    }

    override fun equals(other: Any?): Boolean {
      if (this === other) return true
      if (other !is StealthMetaAddress) return false
      return scanPubkey.contentEquals(other.scanPubkey) &&
             spendPubkey.contentEquals(other.spendPubkey)
    }

    override fun hashCode(): Int {
      var result = scanPubkey.contentHashCode()
      result = 31 * result + spendPubkey.contentHashCode()
      return result
    }
  }

  /**
   * Full stealth keys including private keys for a receiver.
   *
   * @property scanPrivkey X25519 private key
   * @property scanPubkey X25519 public key
   * @property spendPrivkey 32-byte Ed25519 seed
   * @property spendPubkey Ed25519 public key of [spendPrivkey]
   */
  data class StealthKeys(
    val scanPrivkey: ByteArray,
    val scanPubkey: ByteArray,
    val spendPrivkey: ByteArray,
    val spendPubkey: ByteArray
  ) {
    /** Get the public meta-address for publishing */
    val metaAddress: StealthMetaAddress
      get() = StealthMetaAddress(scanPubkey, spendPubkey)

    override fun equals(other: Any?): Boolean {
      if (this === other) return true
      if (other !is StealthKeys) return false
      return scanPrivkey.contentEquals(other.scanPrivkey) &&
             scanPubkey.contentEquals(other.scanPubkey) &&
             spendPrivkey.contentEquals(other.spendPrivkey) &&
             spendPubkey.contentEquals(other.spendPubkey)
    }

    override fun hashCode(): Int {
      var result = scanPrivkey.contentHashCode()
      result = 31 * result + scanPubkey.contentHashCode()
      result = 31 * result + spendPrivkey.contentHashCode()
      result = 31 * result + spendPubkey.contentHashCode()
      return result
    }
  }

  /**
   * Result of deriving a stealth address for sending.
   */
  data class StealthAddressResult(
    /** The stealth address (one-time Solana pubkey) */
    val address: Pubkey,
    /** Ephemeral X25519 public key that must be published with the transaction */
    val ephemeralPubkey: ByteArray,
    /** View tag for fast scanning: first byte of a hash of the shared secret */
    val viewTag: Byte
  ) {
    override fun equals(other: Any?): Boolean {
      if (this === other) return true
      if (other !is StealthAddressResult) return false
      return address == other.address &&
             ephemeralPubkey.contentEquals(other.ephemeralPubkey) &&
             viewTag == other.viewTag
    }

    override fun hashCode(): Int {
      var result = address.hashCode()
      result = 31 * result + ephemeralPubkey.contentHashCode()
      result = 31 * result + viewTag
      return result
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // KEY GENERATION
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Generate new stealth keys for a receiver.
   * Uses X25519 for key exchange (scan) and Ed25519 for signing (spend).
   */
  fun generateKeys(): StealthKeys {
    val scanKeypair = X25519Exchange.generateKeypair()

    val kpg = Ed25519KeyPairGenerator()
    kpg.init(Ed25519KeyGenerationParameters(secureRandom))
    val spendKp = kpg.generateKeyPair()
    val spendPriv = (spendKp.private as Ed25519PrivateKeyParameters).encoded
    val spendPub = (spendKp.public as Ed25519PublicKeyParameters).encoded

    return StealthKeys(scanKeypair.privateKey, scanKeypair.publicKey, spendPriv, spendPub)
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // SENDER OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Derive a one-time stealth address for paying the owner of [metaAddress].
   *
   * @param metaAddress Receiver's public stealth meta-address
   * @return Stealth address result with ephemeral pubkey for publishing
   * @throws IllegalArgumentException if the spend key is not a valid Ed25519 point or the scan key
   *   is a low-order X25519 point
   */
  fun deriveStealthAddress(metaAddress: StealthMetaAddress): StealthAddressResult {
    val spendPoint = requireNotNull(Edwards25519.decode(metaAddress.spendPubkey)) {
      "Spend pubkey is not a valid Ed25519 point"
    }
    val ephKeypair = X25519Exchange.generateKeypair()
    val shared = try {
      X25519Exchange.computeSharedSecret(ephKeypair.privateKey, metaAddress.scanPubkey)
    } catch (e: IllegalStateException) {
      throw IllegalArgumentException("Scan pubkey is a low-order X25519 point", e)
    } finally {
      SecureCrypto.wipe(ephKeypair.privateKey)
    }

    try {
      val tweak = tweak(shared, ephKeypair.publicKey, metaAddress.spendPubkey)
      val stealthPubkey = (spendPoint + Edwards25519.BASE * tweak).encode()
      return StealthAddressResult(
        address = Pubkey(stealthPubkey),
        ephemeralPubkey = ephKeypair.publicKey,
        viewTag = viewTag(shared)
      )
    } finally {
      SecureCrypto.wipe(shared)
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // RECEIVER OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Compute the view tag for efficient scanning.
   *
   * Receivers can skip a payment whose published view tag differs before doing the point
   * arithmetic of [checkStealthAddress]. One byte matches by chance 1 time in 256.
   */
  fun computeViewTag(keys: StealthKeys, ephemeralPubkey: ByteArray): Byte {
    val shared = X25519Exchange.computeSharedSecret(keys.scanPrivkey, ephemeralPubkey)
    try {
      return viewTag(shared)
    } finally {
      SecureCrypto.wipe(shared)
    }
  }

  /**
   * Check if a stealth address belongs to these keys.
   *
   * @param keys Receiver's stealth keys
   * @param ephemeralPubkey Ephemeral pubkey from the transaction
   * @param stealthAddress The stealth address to check
   * @return true if this stealth address belongs to these keys
   */
  fun checkStealthAddress(
    keys: StealthKeys,
    ephemeralPubkey: ByteArray,
    stealthAddress: Pubkey
  ): Boolean {
    val spendPoint = Edwards25519.decode(keys.spendPubkey) ?: return false
    val shared = sharedSecretOrNull(keys.scanPrivkey, ephemeralPubkey) ?: return false
    try {
      val tweak = tweak(shared, ephemeralPubkey, keys.spendPubkey)
      val expected = (spendPoint + Edwards25519.BASE * tweak).encode()
      return SecureCrypto.constantTimeEquals(expected, stealthAddress.bytes)
    } finally {
      SecureCrypto.wipe(shared)
    }
  }

  /**
   * Derive the signer that spends from a detected stealth address.
   *
   * The signer holds the scalar s + h mod L, where s is the spend seed's RFC 8032 scalar and h the
   * payment's tweak; its public key is the stealth address. Its nonce prefix is derived from the
   * spend seed's own secret prefix and h, so it is secret and distinct per payment.
   *
   * @param keys Receiver's stealth keys
   * @param ephemeralPubkey Ephemeral pubkey from the transaction
   * @return A signer whose standard Ed25519 signatures verify against the stealth address
   */
  fun deriveStealthPrivateKey(
    keys: StealthKeys,
    ephemeralPubkey: ByteArray
  ): ExpandedKeySigner {
    val shared = X25519Exchange.computeSharedSecret(keys.scanPrivkey, ephemeralPubkey)
    val expanded = Edwards25519.expandSeed(keys.spendPrivkey)
    try {
      val tweak = tweak(shared, ephemeralPubkey, keys.spendPubkey)
      val childScalar = expanded.scalar.add(tweak).mod(Edwards25519.L)
      val tweakBytes = Edwards25519.toLittleEndian(tweak)
      val childPrefix = sha512(
        PREFIX_DOMAIN.toByteArray(Charsets.US_ASCII),
        expanded.prefix,
        tweakBytes
      ).copyOf(32)
      val scalarBytes = Edwards25519.toLittleEndian(childScalar)
      try {
        return ExpandedKeySigner(scalarBytes, childPrefix)
      } finally {
        SecureCrypto.wipe(scalarBytes)
        SecureCrypto.wipe(childPrefix)
        SecureCrypto.wipe(tweakBytes)
      }
    } finally {
      SecureCrypto.wipe(shared)
      SecureCrypto.wipe(expanded.prefix)
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // INTERNAL HELPERS
  // ═══════════════════════════════════════════════════════════════════════════

  private fun sharedSecretOrNull(privkey: ByteArray, pubkey: ByteArray): ByteArray? {
    return try {
      X25519Exchange.computeSharedSecret(privkey, pubkey)
    } catch (e: IllegalArgumentException) {
      null
    } catch (e: IllegalStateException) {
      null
    }
  }

  /** h = SHA-512(domain || shared || ephemeral || spend) mod L. */
  private fun tweak(shared: ByteArray, ephemeralPubkey: ByteArray, spendPubkey: ByteArray): BigInteger =
    Edwards25519.hashToScalar(
      TWEAK_DOMAIN.toByteArray(Charsets.US_ASCII),
      shared,
      ephemeralPubkey,
      spendPubkey
    )

  private fun viewTag(shared: ByteArray): Byte {
    val digest = MessageDigest.getInstance("SHA-256")
    digest.update(VIEW_TAG_DOMAIN.toByteArray(Charsets.US_ASCII))
    digest.update(shared)
    return digest.digest()[0]
  }

  private fun sha512(vararg parts: ByteArray): ByteArray = Edwards25519.sha512(*parts)
}

package com.selenus.artemis.privacy

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.security.MessageDigest
import java.time.Instant

/**
 * Encrypted Memo System for private on-chain messaging.
 * 
 * Allows sending encrypted messages via Solana memo instructions that only
 * the intended recipient can decrypt.
 * 
 * Features:
 * - End-to-end encrypted memos
 * - Forward secrecy (unique key per message)
 * - Compact format for on-chain storage
 * - Optional message expiration
 * 
 * Usage:
 * 1. Sender encrypts memo with recipient's public key
 * 2. Sender includes encrypted memo in transaction memo field
 * 3. Recipient decrypts using their private key
 *
 * Keys: [encrypt] and [decrypt] take the recipient's Solana (Ed25519) public key and 32-byte seed
 * and convert them to X25519 (see [X25519Exchange.ed25519PublicKeyToX25519] and
 * [X25519Exchange.ed25519PrivateKeyToX25519]). [encryptForX25519Key] and [decryptWithX25519Key]
 * take X25519 keys directly. Both pairs produce the same memo format.
 *
 * Encryption: ephemeral X25519 ECDH with the recipient's key, key = SHA-256(shared secret ||
 * "artemis-memo-enc-key"), AES-256-GCM. The ciphertext does not authenticate the sender.
 */
object EncryptedMemo {
  
  private val json = Json { ignoreUnknownKeys = true }
  
  /** Maximum plaintext memo size (keep on-chain storage reasonable) */
  const val MAX_MEMO_SIZE = 500
  
  /** Prefix to identify Artemis encrypted memos */
  const val MEMO_PREFIX = "art-enc-v1:"
  
  // ═══════════════════════════════════════════════════════════════════════════
  // DATA TYPES
  // ═══════════════════════════════════════════════════════════════════════════
  
  @Serializable
  data class EncryptedMemoPayload(
    /** Ephemeral public key for key agreement */
    val eph: String,
    /** Encrypted content (base64) */
    val ct: String,
    /** Nonce (base64) */
    val n: String,
    /** Optional: Unix timestamp when memo expires */
    val exp: Long? = null,
    /** Optional: Memo type for client-side routing */
    val t: String? = null
  )
  
  /**
   * Memo types for client-side handling.
   */
  object MemoType {
    const val MESSAGE = "msg"
    const val PAYMENT_NOTE = "pay"
    const val INVOICE = "inv"
    const val ACKNOWLEDGMENT = "ack"
    const val CUSTOM = "cust"
  }
  
  // ═══════════════════════════════════════════════════════════════════════════
  // ENCRYPTION
  // ═══════════════════════════════════════════════════════════════════════════
  
  /**
   * Encrypt a memo for a recipient.
   *
   * @param plaintext Memo content (max 500 bytes)
   * @param recipientPubkey Recipient's Ed25519 public key (32 bytes), e.g. their Solana address
   * @param memoType Optional type hint for client handling
   * @param expirationSeconds Optional expiration in seconds from now
   * @return Encrypted memo string suitable for on-chain storage
   * @throws IllegalArgumentException if [recipientPubkey] is not a valid Ed25519 point
   */
  fun encrypt(
    plaintext: String,
    recipientPubkey: ByteArray,
    memoType: String? = null,
    expirationSeconds: Long? = null
  ): String {
    require(recipientPubkey.size == 32) { "Recipient pubkey must be 32 bytes" }
    requireNotNull(Edwards25519.decode(recipientPubkey)) { "Recipient pubkey is not a valid Ed25519 point" }
    val recipientX25519 = X25519Exchange.ed25519PublicKeyToX25519(recipientPubkey)
    return encryptForX25519Key(plaintext, recipientX25519, memoType, expirationSeconds)
  }

  /**
   * Encrypt a memo for a recipient's X25519 public key.
   *
   * @param recipientX25519Pubkey Recipient's X25519 public key (32 bytes)
   * @throws IllegalArgumentException if the key is a low-order point (the shared secret would be zero)
   */
  fun encryptForX25519Key(
    plaintext: String,
    recipientX25519Pubkey: ByteArray,
    memoType: String? = null,
    expirationSeconds: Long? = null
  ): String {
    val plaintextBytes = plaintext.toByteArray(Charsets.UTF_8)
    require(plaintextBytes.size <= MAX_MEMO_SIZE) { "Memo exceeds $MAX_MEMO_SIZE bytes" }
    require(recipientX25519Pubkey.size == 32) { "Recipient pubkey must be 32 bytes" }

    // Generate ephemeral X25519 keypair
    val ephKeypair = X25519Exchange.generateKeypair()

    // Derive shared secret via X25519 key agreement
    val sharedSecret = try {
      X25519Exchange.computeSharedSecret(ephKeypair.privateKey, recipientX25519Pubkey)
    } catch (e: IllegalStateException) {
      ephKeypair.wipe()
      throw IllegalArgumentException("Recipient pubkey is a low-order X25519 point", e)
    }

    // Derive encryption key from shared secret
    val encKey = deriveEncryptionKey(sharedSecret)
    
    // Encrypt
    val encrypted = SecureCrypto.encrypt(plaintextBytes, encKey)
    
    // Extract nonce (first 12 bytes of encrypted output)
    val nonce = encrypted.copyOfRange(0, SecureCrypto.NONCE_SIZE)
    val ciphertext = encrypted.copyOfRange(SecureCrypto.NONCE_SIZE, encrypted.size)
    
    // Build payload
    val expiration = expirationSeconds?.let { Instant.now().epochSecond + it }
    
    val payload = EncryptedMemoPayload(
      eph = java.util.Base64.getEncoder().encodeToString(ephKeypair.publicKey),
      ct = java.util.Base64.getEncoder().encodeToString(ciphertext),
      n = java.util.Base64.getEncoder().encodeToString(nonce),
      exp = expiration,
      t = memoType
    )
    
    // Wipe sensitive data
    ephKeypair.wipe()
    SecureCrypto.wipe(sharedSecret)
    SecureCrypto.wipe(encKey)
    
    return MEMO_PREFIX + json.encodeToString(EncryptedMemoPayload.serializer(), payload)
  }
  
  /**
   * Decrypt a memo using recipient's private key.
   *
   * @param encryptedMemo Encrypted memo string from transaction
   * @param recipientPrivkey Recipient's Ed25519 private key (32-byte seed)
   * @return Decrypted plaintext, or null if decryption fails or memo expired
   */
  fun decrypt(encryptedMemo: String, recipientPrivkey: ByteArray): DecryptResult? {
    require(recipientPrivkey.size == 32) { "Recipient privkey must be 32 bytes" }
    val x25519Privkey = X25519Exchange.ed25519PrivateKeyToX25519(recipientPrivkey)
    try {
      return decryptWithX25519Key(encryptedMemo, x25519Privkey)
    } finally {
      SecureCrypto.wipe(x25519Privkey)
    }
  }

  /**
   * Decrypt a memo using recipient's X25519 private key.
   *
   * @param x25519Privkey Recipient's X25519 private key (32 bytes)
   * @return Decrypted plaintext, or null if decryption fails or memo expired
   */
  fun decryptWithX25519Key(encryptedMemo: String, x25519Privkey: ByteArray): DecryptResult? {
    require(x25519Privkey.size == 32) { "Recipient privkey must be 32 bytes" }

    if (!encryptedMemo.startsWith(MEMO_PREFIX)) return null
    
    return try {
      val payloadJson = encryptedMemo.removePrefix(MEMO_PREFIX)
      val payload = json.decodeFromString(EncryptedMemoPayload.serializer(), payloadJson)
      
      // Check expiration
      if (payload.exp != null && Instant.now().epochSecond > payload.exp) {
        return null // Expired
      }
      
      // Parse components
      val ephPubkey = java.util.Base64.getDecoder().decode(payload.eph)
      val ciphertext = java.util.Base64.getDecoder().decode(payload.ct)
      val nonce = java.util.Base64.getDecoder().decode(payload.n)
      
      // Derive shared secret via X25519 key agreement (reversed)
      val sharedSecret = X25519Exchange.computeSharedSecret(x25519Privkey, ephPubkey)
      val encKey = deriveEncryptionKey(sharedSecret)
      
      // Reconstruct encrypted data (nonce + ciphertext)
      val encrypted = nonce + ciphertext
      
      // Decrypt
      val plaintext = SecureCrypto.decrypt(encrypted, encKey)
      
      // Wipe sensitive data
      SecureCrypto.wipe(sharedSecret)
      SecureCrypto.wipe(encKey)
      
      DecryptResult(
        plaintext = String(plaintext, Charsets.UTF_8),
        memoType = payload.t,
        expiration = payload.exp
      )
    } catch (e: Exception) {
      null
    }
  }
  
  /**
   * Result of successful memo decryption.
   */
  data class DecryptResult(
    val plaintext: String,
    val memoType: String?,
    val expiration: Long?
  )
  
  /**
   * Check if a memo string is an Artemis encrypted memo.
   */
  fun isEncryptedMemo(memo: String): Boolean {
    return memo.startsWith(MEMO_PREFIX)
  }
  
  // ═══════════════════════════════════════════════════════════════════════════
  // INTERNAL HELPERS
  // ═══════════════════════════════════════════════════════════════════════════
  
  private fun deriveEncryptionKey(sharedSecret: ByteArray): ByteArray {
    val digest = MessageDigest.getInstance("SHA-256")
    digest.update(sharedSecret)
    digest.update("artemis-memo-enc-key".toByteArray())
    return digest.digest()
  }
}

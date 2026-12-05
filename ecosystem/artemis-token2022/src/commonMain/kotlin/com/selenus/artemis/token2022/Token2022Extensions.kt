package com.selenus.artemis.token2022

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction

/**
 * Token-2022 extension-related instruction builders and TLV decoding.
 *
 * Builders here:
 * - TransferFeeConfig: set transfer fee
 * - MemoTransfer: require memos on incoming transfers
 *
 * Mint-setup builders for the other extensions are in [AdvancedToken2022Extensions].
 */
object Token2022Extensions {

  /**
   * Set the transfer fee (TransferFeeConfig extension). The new fee takes effect two
   * epochs after the instruction runs; until then the current fee still applies.
   *
   * Layout: [26, 5] (TransferFeeExtension, SetTransferFee) + transferFeeBasisPoints(u16 LE) + maximumFee(u64 LE)
   * Accounts: mint (writable), transfer fee config authority (signer)
   */
  fun setTransferFee(
    mint: Pubkey,
    transferFeeConfigAuthority: Pubkey,
    basisPoints: Int,
    maximumFee: Long
  ): Instruction {
    require(basisPoints in 0..MAX_FEE_BASIS_POINTS) { "transfer fee basis points must be in 0..$MAX_FEE_BASIS_POINTS" }
    val data = ByteArray(2 + 2 + 8)
    data[0] = TRANSFER_FEE_EXTENSION
    data[1] = SET_TRANSFER_FEE
    putU16LE(data, 2, basisPoints)
    putU64LE(data, 2 + 2, maximumFee)

    return Instruction(
      programId = Token2022Program.PROGRAM_ID,
      accounts = listOf(
        AccountMeta(mint, isSigner = false, isWritable = true),
        AccountMeta(transferFeeConfigAuthority, isSigner = true, isWritable = false),
      ),
      data = data
    )
  }

  /**
   * Enable/disable memo requirement on incoming transfers (MemoTransfer extension).
   * Enabling adds the MemoTransfer extension if the account has room for it and does not have it yet.
   *
   * Layout: [30, 0] (MemoTransferExtension, Enable) or [30, 1] (MemoTransferExtension, Disable)
   * Accounts: token account (writable), owner (signer)
   */
  fun setMemoTransferRequired(
    tokenAccount: Pubkey,
    owner: Pubkey,
    enabled: Boolean
  ): Instruction {
    val data = byteArrayOf(
      MEMO_TRANSFER_EXTENSION,
      if (enabled) MEMO_TRANSFER_ENABLE else MEMO_TRANSFER_DISABLE
    )
    return Instruction(
      programId = Token2022Program.PROGRAM_ID,
      accounts = listOf(
        AccountMeta(tokenAccount, isSigner = false, isWritable = true),
        AccountMeta(owner, isSigner = true, isWritable = false),
      ),
      data = data
    )
  }

  private const val TRANSFER_FEE_EXTENSION: Byte = 26
  private const val SET_TRANSFER_FEE: Byte = 5
  private const val MEMO_TRANSFER_EXTENSION: Byte = 30
  private const val MEMO_TRANSFER_ENABLE: Byte = 0
  private const val MEMO_TRANSFER_DISABLE: Byte = 1
  private const val MAX_FEE_BASIS_POINTS = 10_000

  private fun putU64LE(dst: ByteArray, off: Int, v: Long) {
    var x = v
    for (i in 0 until 8) {
      dst[off + i] = (x and 0xff).toByte()
      x = x ushr 8
    }
  }

  private fun putU16LE(dst: ByteArray, off: Int, v: Int) {
    dst[off] = (v and 0xff).toByte()
    dst[off + 1] = ((v ushr 8) and 0xff).toByte()
  }

  /**
   * Decoded TLV result from raw account data.
   */
  data class Decoded(
    val accountType: Token2022StateLayout.AccountType,
    val entries: List<Token2022Tlv.TlvEntry>
  )

  data class DecodedView(
    val accountType: Token2022StateLayout.AccountType,
    val entries: List<Token2022Tlv.TlvEntryView>
  )

  /**
   * Decode TLV extensions from raw Token-2022 account data.
   *
   * @param accountData Full raw account data bytes
   * @param baseLen 82 for mint accounts, 165 for token accounts
   * @return Decoded extensions or null if no extensions present
   */
  fun decode(accountData: ByteArray, baseLen: Int): Decoded? {
    val decoded = decodeView(accountData, baseLen) ?: return null
    return Decoded(decoded.accountType, decoded.entries.map { it.toOwnedEntry() })
  }

  fun decodeView(accountData: ByteArray, baseLen: Int): DecodedView? {
    val ext = Token2022StateLayout.extractExtensionsView(accountData, baseLen) ?: return null
    val entries = ext.decodeTlvViews()
    return DecodedView(ext.accountType, entries)
  }
}

package com.selenus.artemis.token2022

import com.selenus.artemis.runtime.WireView

/**
 * Token2022Tlv - TLV decoder for SPL Token-2022 extensions.
 * 
 * SPL Token-2022 stores extension data in TLV (Type-Length-Value) format.
 * This decoder parses the raw account data to extract extension information.
 * 
 * Usage:
 * ```kotlin
 * import com.selenus.artemis.token2022.Token2022Tlv
 * 
 * val accountData = rpc.getAccountInfoBase64(mintAddress)
 * val entries = Token2022Tlv.decode(accountData)
 * 
 * entries.forEach { entry ->
 *     when (entry.type.toInt()) {
 *         1 -> println("Transfer Fee Config")
 *         2 -> println("Transfer Fee Amount")
 *         3 -> println("Mint Close Authority")
 *         // etc.
 *     }
 * }
 * ```
 */
object Token2022Tlv {
    private const val HEADER_LEN = 4
    
    /**
     * TLV entry parsed from account data.
     */
    data class TlvEntry(
        val type: UShort,
        val length: Int,
        val value: ByteArray,
        val offset: Int
    ) {
        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is TlvEntry) return false
            return type == other.type && offset == other.offset
        }
        
        override fun hashCode(): Int = type.hashCode() + offset
    }

    /** Zero-copy TLV entry view backed by the original account buffer. */
    class TlvEntryView internal constructor(
        val type: UShort,
        val length: Int,
        private val source: ByteArray,
        val valueOffset: Int,
        val offset: Int
    ) {
        fun valueAt(index: Int): Byte {
            require(index in 0 until length) { "value index out of range: $index" }
            return source[valueOffset + index]
        }

        /** Borrow the value for typed reads without copying it. */
        fun valueView(): WireView = WireView.borrow(source, valueOffset, length)

        fun copyValue(): ByteArray = valueView().copyBytes()

        fun copyValueInto(destination: ByteArray, destinationOffset: Int = 0) {
            valueView().copyInto(destination, destinationOffset)
        }

        fun toOwnedEntry(): TlvEntry = TlvEntry(
            type = type,
            length = length,
            value = copyValue(),
            offset = offset
        )

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is TlvEntryView) return false
            return type == other.type && offset == other.offset
        }

        override fun hashCode(): Int = type.hashCode() + offset
    }
    
    /**
     * Extension type numbers, as the Token-2022 program's `ExtensionType`
     * enum assigns them.
     */
    object ExtensionType {
        const val UNINITIALIZED: Int = 0
        const val TRANSFER_FEE_CONFIG: Int = 1
        const val TRANSFER_FEE_AMOUNT: Int = 2
        const val MINT_CLOSE_AUTHORITY: Int = 3
        const val CONFIDENTIAL_TRANSFER_MINT: Int = 4
        const val CONFIDENTIAL_TRANSFER_ACCOUNT: Int = 5
        const val DEFAULT_ACCOUNT_STATE: Int = 6
        const val IMMUTABLE_OWNER: Int = 7
        const val MEMO_TRANSFER: Int = 8
        const val NON_TRANSFERABLE: Int = 9
        const val INTEREST_BEARING_CONFIG: Int = 10
        const val CPI_GUARD: Int = 11
        const val PERMANENT_DELEGATE: Int = 12
        const val NON_TRANSFERABLE_ACCOUNT: Int = 13
        const val TRANSFER_HOOK: Int = 14
        const val TRANSFER_HOOK_ACCOUNT: Int = 15
        const val CONFIDENTIAL_TRANSFER_FEE_CONFIG: Int = 16
        const val CONFIDENTIAL_TRANSFER_FEE_AMOUNT: Int = 17
        const val METADATA_POINTER: Int = 18
        const val TOKEN_METADATA: Int = 19
        const val GROUP_POINTER: Int = 20
        const val TOKEN_GROUP: Int = 21
        const val GROUP_MEMBER_POINTER: Int = 22
        const val TOKEN_GROUP_MEMBER: Int = 23
        const val CONFIDENTIAL_MINT_BURN: Int = 24
        const val SCALED_UI_AMOUNT: Int = 25
        const val PAUSABLE: Int = 26
        const val PAUSABLE_ACCOUNT: Int = 27
    }
    
    /**
     * Decode TLV entries from raw account data.
     * 
     * @param tlvData Raw bytes from after the base mint/account structure
     * @return List of TLV entries found
     */
    fun decode(tlvData: ByteArray): List<TlvEntry> = decodeViews(tlvData).map { it.toOwnedEntry() }

    /** Decode TLV entries without copying each value payload. */
    fun decodeViews(tlvData: ByteArray): List<TlvEntryView> = decodeViews(tlvData, 0, tlvData.size)

    fun decodeViews(source: ByteArray, startOffset: Int, length: Int): List<TlvEntryView> {
        require(startOffset >= 0 && length >= 0 && startOffset <= source.size - length) {
            "TLV range out of bounds"
        }
        val out = ArrayList<TlvEntryView>(8)
        var i = startOffset
        val endOffset = startOffset + length
        
        while (i < endOffset) {
            // Stop when there are not enough bytes for the next type tag
            if (endOffset - i < 2) break
            val type = readU16LE(source, i)
            if (type == 0) break // ExtensionType.Uninitialized
            if (endOffset - i < HEADER_LEN) {
                throw IllegalArgumentException("Malformed TLV: truncated header at offset=${i - startOffset}")
            }

            val len = readU16LE(source, i + 2)
            val valueStart = i + HEADER_LEN

            if (len > endOffset - valueStart) {
                throw IllegalArgumentException(
                    "Malformed TLV: value overruns buffer at offset=${i - startOffset} (len=$len, size=$length)"
                )
            }
            
            out += TlvEntryView(
                type = type.toUShort(),
                length = len,
                source = source,
                valueOffset = valueStart,
                offset = i - startOffset
            )
            i = valueStart + len
        }
        return out
    }
    
    /**
     * Find the first requested extension without materializing an entry list.
     * Only the prefix through the requested entry is validated. Use
     * decodeViews to validate the entire initialized TLV sequence.
     */
    fun findValue(view: WireView, extensionType: Int): WireView? {
        require(extensionType in 1..65535) { "Invalid extension type" }
        var offset = 0
        while (view.size - offset >= 2) {
            val type = view.u16(offset)
            if (type == 0) return null
            require(view.size - offset >= HEADER_LEN) { "Malformed TLV header" }
            val length = view.u16(offset + 2)
            val start = offset + HEADER_LEN
            require(length <= view.size - start) { "Malformed TLV value length" }
            if (type == extensionType) return view.slice(start, length)
            offset = start + length
        }
        return null
    }

    /**
     * Find entries of a specific type.
     */
    fun findByType(entries: List<TlvEntry>, extensionType: Int): List<TlvEntry> {
        return entries.filter { it.type.toInt() == extensionType }
    }

    fun findViewByType(entries: List<TlvEntryView>, extensionType: Int): List<TlvEntryView> {
        return entries.filter { it.type.toInt() == extensionType }
    }
    
    /**
     * Check if a specific extension is present.
     */
    fun hasExtension(entries: List<TlvEntry>, extensionType: Int): Boolean {
        return entries.any { it.type.toInt() == extensionType }
    }
    
    /**
     * Get extension type name for debugging.
     */
    fun getTypeName(type: Int): String {
        return when (type) {
            ExtensionType.UNINITIALIZED -> "Uninitialized"
            ExtensionType.TRANSFER_FEE_CONFIG -> "TransferFeeConfig"
            ExtensionType.TRANSFER_FEE_AMOUNT -> "TransferFeeAmount"
            ExtensionType.MINT_CLOSE_AUTHORITY -> "MintCloseAuthority"
            ExtensionType.CONFIDENTIAL_TRANSFER_MINT -> "ConfidentialTransferMint"
            ExtensionType.CONFIDENTIAL_TRANSFER_ACCOUNT -> "ConfidentialTransferAccount"
            ExtensionType.DEFAULT_ACCOUNT_STATE -> "DefaultAccountState"
            ExtensionType.IMMUTABLE_OWNER -> "ImmutableOwner"
            ExtensionType.MEMO_TRANSFER -> "MemoTransfer"
            ExtensionType.NON_TRANSFERABLE -> "NonTransferable"
            ExtensionType.INTEREST_BEARING_CONFIG -> "InterestBearingConfig"
            ExtensionType.CPI_GUARD -> "CpiGuard"
            ExtensionType.PERMANENT_DELEGATE -> "PermanentDelegate"
            ExtensionType.NON_TRANSFERABLE_ACCOUNT -> "NonTransferableAccount"
            ExtensionType.TRANSFER_HOOK -> "TransferHook"
            ExtensionType.TRANSFER_HOOK_ACCOUNT -> "TransferHookAccount"
            ExtensionType.CONFIDENTIAL_TRANSFER_FEE_CONFIG -> "ConfidentialTransferFeeConfig"
            ExtensionType.CONFIDENTIAL_TRANSFER_FEE_AMOUNT -> "ConfidentialTransferFeeAmount"
            ExtensionType.METADATA_POINTER -> "MetadataPointer"
            ExtensionType.TOKEN_METADATA -> "TokenMetadata"
            ExtensionType.GROUP_POINTER -> "GroupPointer"
            ExtensionType.TOKEN_GROUP -> "TokenGroup"
            ExtensionType.GROUP_MEMBER_POINTER -> "GroupMemberPointer"
            ExtensionType.TOKEN_GROUP_MEMBER -> "TokenGroupMember"
            ExtensionType.CONFIDENTIAL_MINT_BURN -> "ConfidentialMintBurn"
            ExtensionType.SCALED_UI_AMOUNT -> "ScaledUiAmount"
            ExtensionType.PAUSABLE -> "Pausable"
            ExtensionType.PAUSABLE_ACCOUNT -> "PausableAccount"
            else -> "Unknown($type)"
        }
    }
    
    private fun readU16LE(b: ByteArray, off: Int): Int {
        return (b[off].toInt() and 0xFF) or ((b[off + 1].toInt() and 0xFF) shl 8)
    }
}

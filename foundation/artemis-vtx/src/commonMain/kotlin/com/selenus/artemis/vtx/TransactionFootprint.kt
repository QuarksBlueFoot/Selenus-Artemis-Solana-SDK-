package com.selenus.artemis.vtx

import com.selenus.artemis.tx.Message
import com.selenus.artemis.tx.TransactionVersion

/** Structural resource footprint of a compiled transaction, including signature slots. */
data class TransactionFootprint(
    val version: TransactionVersion,
    val serializedBytes: Int,
    val accounts: Int,
    val signatures: Int,
    val instructions: Int
)

/** A candidate owns a compiled layout; only the selected layout is encoded. */
internal sealed class CompiledCandidate {
    abstract val footprint: TransactionFootprint
    abstract fun materialize(): WireTransaction

    class Legacy(private val message: Message) : CompiledCandidate() {
        override val footprint = TransactionFootprint(
            TransactionVersion.LEGACY, 1 + 64 * message.header.numRequiredSignatures + message.serializedSize,
            message.accountKeys.size, message.header.numRequiredSignatures, message.instructions.size
        )
        override fun materialize(): WireTransaction = WireTransaction.unsigned(message)
    }

    class V0(private val message: MessageV0) : CompiledCandidate() {
        override val footprint = TransactionFootprint(
            TransactionVersion.V0, 1 + 64 * message.header.numRequiredSignatures + message.serializedSize,
            message.staticAccountKeys.size + message.addressTableLookups.sumOf { it.writableIndexes.size + it.readonlyIndexes.size },
            message.header.numRequiredSignatures, message.instructions.size
        )
        override fun materialize(): WireTransaction = WireTransaction.unsigned(message)
    }

    class V1(private val message: MessageV1) : CompiledCandidate() {
        override val footprint = TransactionFootprint(
            TransactionVersion.V1, message.transactionSize,
            message.accountKeys.size, message.header.numRequiredSignatures, message.instructions.size
        )
        override fun materialize(): WireTransaction = WireTransaction.unsigned(message)
    }
}

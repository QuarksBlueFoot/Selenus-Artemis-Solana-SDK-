package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.CompiledInstruction
import com.selenus.artemis.tx.MessageHeader

/** Address lists in the order recorded by the historical transaction receipt. */
data class HistoricalLoadedAddresses(val writable: List<Pubkey>, val readonly: List<Pubkey>)

/** An address-table slot at the time of execution, not a current table read. */
data class HistoricalLookupSource(val table: Pubkey, val tableIndex: Int)

/** Writable is the privilege declared by the message, not a runtime lock attestation. */
data class HistoricalAccount(
    val index: Int,
    val address: Pubkey,
    val isSigner: Boolean,
    val declaredWritable: Boolean,
    val lookup: HistoricalLookupSource? = null
)

/** A top-level instruction for inspection. Rebuilding it can change the signed layout. */
data class HistoricalInstruction(
    val program: HistoricalAccount,
    val accounts: List<HistoricalAccount>,
    val data: ByteArray
)

internal object HistoricalAccountLayout {
    /** Null means lookup resolution is unavailable; malformed layouts throw. */
    fun resolve(
        header: MessageHeader,
        staticKeys: List<Pubkey>,
        lookups: List<AddressTableLookup>,
        instructions: List<CompiledInstruction>,
        loaded: HistoricalLoadedAddresses?
    ): List<HistoricalAccount>? {
        val staticCount = staticKeys.size
        val signers = header.numRequiredSignatures
        require(staticCount in 1..256 && signers in 1..staticCount) { "Invalid historical signer count" }
        require(header.numReadonlySigned in 0 until signers) { "Invalid historical fee payer" }
        require(header.numReadonlyUnsigned in 0..(staticCount - signers)) { "Invalid historical readonly count" }
        val writableCount = lookups.sumOf { it.writableIndexes.size.toLong() }
        val readonlyCount = lookups.sumOf { it.readonlyIndexes.size.toLong() }
        val total = staticCount.toLong() + writableCount + readonlyCount
        require(total <= 256) { "Historical message exceeds addressable account count" }
        for (lookup in lookups) {
            require(lookup.writableIndexes.isNotEmpty() || lookup.readonlyIndexes.isNotEmpty()) { "Empty historical lookup" }
        }
        for (ix in instructions) {
            require(ix.programIdIndex in 1 until staticCount) { "Invalid historical program index" }
            require(ix.accountIndexes.all { (it.toInt() and 255) < total }) { "Invalid historical account index" }
        }
        if (loaded == null && total != staticCount.toLong()) return null
        require((loaded?.writable?.size?.toLong() ?: 0L) == writableCount &&
            (loaded?.readonly?.size?.toLong() ?: 0L) == readonlyCount) { "Historical loaded-address count mismatch" }
        val accounts = ArrayList<HistoricalAccount>(total.toInt())
        for ((index, key) in staticKeys.withIndex()) {
            val signer = index < signers
            val writable = if (signer) index < signers - header.numReadonlySigned
                else index < staticCount - header.numReadonlyUnsigned
            accounts.add(HistoricalAccount(index, key, signer, writable))
        }
        if (loaded != null) {
            // The runtime groups all writable lookup slots across all tables,
            // then all readonly slots. Never interleave by table.
            fun append(writable: Boolean, addresses: List<Pubkey>) {
                var cursor = 0
                for (lookup in lookups) {
                    val indexes = if (writable) lookup.writableIndexes else lookup.readonlyIndexes
                    for (index in indexes) {
                        accounts.add(HistoricalAccount(accounts.size, addresses[cursor++], false, writable,
                            HistoricalLookupSource(lookup.accountKey, index.toInt() and 255)))
                    }
                }
            }
            append(true, loaded.writable)
            append(false, loaded.readonly)
        }
        return accounts
    }

    fun inspect(accounts: List<HistoricalAccount>, instructions: List<CompiledInstruction>): List<HistoricalInstruction> =
        instructions.map { ix ->
            HistoricalInstruction(accounts[ix.programIdIndex],
                ix.accountIndexes.map { accounts[it.toInt() and 255] }, ix.data.copyOf())
        }
}

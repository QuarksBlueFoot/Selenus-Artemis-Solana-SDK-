package com.selenus.artemis.vtx

import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.tx.CompiledInstruction
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.tx.MessageHeader

/**
 * Convert a compiled V0 message to V1 without reconstructing the instruction
 * graph. All original static and resolved account roles, including unused
 * signers, are retained. Only the wire layout and compute-budget mechanism
 * change. The caller must resolve the tables for the source's intended slot,
 * choose a valid lifetime, simulate the result and collect fresh signatures.
 */
object V0Migration {
    fun toV1(
        source: MessageV0,
        lookupTables: Map<Pubkey, AddressLookupTableAccount>,
        lifetime: String,
        config: V1TransactionConfig = V1TransactionConfig.NONE,
        limits: V1Limits = V1Limits.CURRENT
    ): MessageV1 {
        require(Base58.decode(lifetime).size == 32) { "Lifetime must decode to 32 bytes" }
        val header = source.header
        val staticCount = source.staticAccountKeys.size
        val signers = header.numRequiredSignatures
        require(signers in 1..minOf(127, staticCount)) { "Invalid source signer count" }
        require(header.numReadonlySigned in 0 until signers) { "Source fee payer must be writable" }
        require(header.numReadonlyUnsigned in 0..(staticCount - signers)) { "Invalid source readonly count" }

        for (lookup in source.addressTableLookups) {
            require(lookup.writableIndexes.isNotEmpty() || lookup.readonlyIndexes.isNotEmpty()) {
                "Empty source lookup descriptor"
            }
        }
        val resolved = source.resolveAccountKeys(lookupTables)
        require(resolved.size <= minOf(255, limits.maxAccounts)) { "Resolved accounts exceed V1 limit" }
        require(resolved.toSet().size == resolved.size) { "Source resolves duplicate account addresses" }

        val loadedWritable = source.addressTableLookups.sumOf { it.writableIndexes.size }
        val staticWritableEnd = staticCount - header.numReadonlyUnsigned
        val loadedWritableEnd = staticCount + loadedWritable
        val oldToNew = IntArray(resolved.size)
        val keys = ArrayList<Pubkey>(resolved.size)

        fun append(from: Int, until: Int) {
            for (i in from until until) {
                oldToNew[i] = keys.size
                keys.add(Pubkey(resolved[i].bytes.copyOf()))
            }
        }

        // V0 has static keys, loaded writable keys, loaded readonly keys.
        // V1 interleaves the loaded keys into the unsigned privilege groups.
        append(0, staticWritableEnd)
        append(staticCount, loadedWritableEnd)
        append(staticWritableEnd, staticCount)
        append(loadedWritableEnd, resolved.size)

        val budget = ArrayList<Instruction>(4)
        val body = ArrayList<CompiledInstruction>(source.instructions.size)
        for (ix in source.instructions) {
            require(ix.programIdIndex in 1 until staticCount) { "Invalid source program index" }
            require(ix.accountIndexes.all { (it.toInt() and 255) < resolved.size }) {
                "Invalid source instruction account index"
            }
            if (resolved[ix.programIdIndex] == ComputeBudgetSettings.COMPUTE_BUDGET_PROGRAM_ID) {
                require(ix.accountIndexes.isEmpty()) { "ComputeBudget instruction has unexpected accounts" }
                budget.add(Instruction(ComputeBudgetSettings.COMPUTE_BUDGET_PROGRAM_ID, emptyList(), ix.data))
            } else {
                body.add(CompiledInstruction(
                    oldToNew[ix.programIdIndex],
                    ByteArray(ix.accountIndexes.size) { i -> oldToNew[ix.accountIndexes[i].toInt() and 255].toByte() },
                    ix.data.copyOf()
                ))
            }
        }

        val extraction = ComputeBudgetSettings.extract(budget)
        require(extraction.instructions.isEmpty()) { "Source contains unsupported, malformed or duplicate ComputeBudget instructions" }
        val settings = extraction.settings
        val limit = config.computeUnitLimit ?: settings.computeUnitLimit
        // Implicit V0 compute limits depend on runtime classification of
        // programs. Do not guess a limit when moving a signed intent to V1.
        require(body.isEmpty() || limit != null) { "Supply an explicit V1 compute unit limit for this source" }
        val price = settings.computeUnitPrice
        require(config.priorityFeeLamports != null || price == null || limit != null) {
            "Supply an explicit compute unit limit or total priority fee"
        }
        val fee = config.priorityFeeLamports ?: price?.let {
            V1TransactionConfig.priorityFeeFromPrice(it, requireNotNull(limit))
        }
        val resolvedConfig = V1TransactionConfig(
            priorityFeeLamports = fee,
            computeUnitLimit = limit,
            loadedAccountsDataSizeLimit = config.loadedAccountsDataSizeLimit
                ?: settings.loadedAccountsDataSizeLimit ?: V1TransactionConfig.MAX_LOADED_ACCOUNTS_DATA_SIZE,
            heapSize = config.heapSize ?: settings.heapSize
        )

        return MessageV1(
            header = MessageHeader(signers, header.numReadonlySigned,
                header.numReadonlyUnsigned + resolved.size - loadedWritableEnd),
            config = resolvedConfig,
            recentBlockhash = lifetime,
            accountKeys = keys,
            instructions = body
        ).also { it.validate(limits) }
    }
}

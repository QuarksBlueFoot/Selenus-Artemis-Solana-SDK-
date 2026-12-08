package org.sol4k

import com.selenus.artemis.runtime.Base58 as WireBase58
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.PlatformBase64
import com.selenus.artemis.runtime.Signer
import com.selenus.artemis.tx.Transaction as ArtemisTransaction
import com.selenus.artemis.tx.TransactionVersion
import com.selenus.artemis.vtx.AddressLookupTableAccount as NativeLookupTable
import com.selenus.artemis.vtx.V0MessageCompiler
import com.selenus.artemis.vtx.V1MessageCompiler
import com.selenus.artemis.vtx.V1TransactionConfig
import com.selenus.artemis.vtx.WireTransaction

/**
 * Immutable compiled message snapshot. Decoding and serialization preserve
 * the original account order, unused accounts, signer slots and wire format.
 * Editable instruction projections are separate from the signed layout.
 */
class TransactionMessage private constructor(
    private val compiled: WireTransaction,
    private val tables: List<AddressLookupTableAccount>
) {
    init {
        requireLayout(compiled)
    }

    internal constructor(
        feePayer: PublicKey,
        recentBlockhash: String,
        instructions: List<Instruction>,
        addressLookupTableAccounts: List<AddressLookupTableAccount>
    ) : this(compile(feePayer, recentBlockhash, instructions, addressLookupTableAccounts,
        if (addressLookupTableAccounts.isEmpty()) TransactionVersion.LEGACY else TransactionVersion.V0),
        snapshotTables(addressLookupTableAccounts))

    val version: TransactionVersion get() = compiled.version
    val feePayer: PublicKey get() = PublicKey(compiled.feePayer.bytes.copyOf())
    val recentBlockhash: String get() = compiled.recentBlockhash
    val addressLookupTableAccounts: List<AddressLookupTableAccount> get() = snapshotTables(tables)

    /** Decoded V0 loaded addresses require the corresponding lookup table contents. */
    val instructions: List<Instruction> get() {
        val keys = resolvedKeys()
        val header = compiled.header
        val staticCount = compiled.staticAccountKeys.size
        val loadedWritable = compiled.addressTableLookups.sumOf { it.writableIndexes.size }
        return compiled.instructions.map { ix ->
            BaseInstruction(
                programId = PublicKey(keys[ix.programIdIndex].bytes.copyOf()),
                keys = ix.accountIndexes.map { encoded ->
                    val i = encoded.toInt() and 255
                    val writable = when {
                        i < header.numRequiredSignatures -> i < header.numRequiredSignatures - header.numReadonlySigned
                        i < staticCount -> i < staticCount - header.numReadonlyUnsigned
                        else -> i < staticCount + loadedWritable
                    }
                    AccountMeta(PublicKey(keys[i].bytes.copyOf()), i < header.numRequiredSignatures, writable)
                },
                data = ix.data.copyOf()
            )
        }
    }

    private fun resolvedKeys(): List<Pubkey> = if (compiled is WireTransaction.V0) {
        compiled.message.resolveAccountKeys(tables.associate {
            it.address.toArtemis() to NativeLookupTable(it.address.toArtemis(), it.addresses.map { address -> address.toArtemis() })
        })
    } else compiled.staticAccountKeys

    /** Supply lookup contents for V0 inspection or explicit rebuilding. The message bytes do not change. */
    fun withResolvedLookupTables(addressLookupTableAccounts: List<AddressLookupTableAccount>): TransactionMessage {
        require(version == TransactionVersion.V0) { "Lookup tables apply only to V0" }
        return TransactionMessage(compiled, snapshotTables(addressLookupTableAccounts)).also {
            val keys = it.resolvedKeys()
            require(keys.toSet().size == keys.size) { "Duplicate resolved account" }
        }
    }

    /** Change only the lifetime field. Old signatures cannot be reused. */
    fun withNewBlockhash(newBlockhash: String): TransactionMessage {
        val next = when (compiled) {
            is WireTransaction.Legacy -> compiled.message.copy(recentBlockhash = newBlockhash).serialize()
            is WireTransaction.V0 -> compiled.message.copy(recentBlockhash = newBlockhash).serialize()
            is WireTransaction.V1 -> compiled.message.copy(recentBlockhash = newBlockhash).serialize()
        }
        return TransactionMessage(WireTransaction.fromMessage(next), tables)
    }

    /** Recompile an edited instruction list; unused slots and old signatures are not retained. */
    fun toBuilder(): Builder {
        require(version != TransactionVersion.V1) { "For V1 edits use newV1Message with an explicit resource configuration" }
        return Builder().setVersion(version).setFeePayer(feePayer).setRecentBlockhash(recentBlockhash)
            .apply { instructions.forEach { addInstruction(it) } }
            .apply { addressLookupTableAccounts.forEach { addAddressLookupTableAccount(it) } }
    }

    fun serialize(): ByteArray = compiled.messageBytes.copyOf()

    /** An independent native unsigned wire snapshot, including unresolved lookup descriptors. */
    fun asArtemisWire(): WireTransaction = WireTransaction.fromMessage(compiled.messageBytes)

    internal val signerCount: Int get() = compiled.header.numRequiredSignatures

    internal fun signSlot(keypair: Keypair): Pair<Int, String> {
        val index = compiled.signerKeys.indexOf(keypair.publicKey.toArtemis())
        require(index >= 0) { "Keypair is not a required signer" }
        val sig = keypair.sign(serialize())
        require(sig.size == WireTransaction.SIGNATURE_LENGTH &&
            compiled.signerKeys[index].verify(sig, compiled.messageBytes)) { "Invalid signature" }
        return index to WireBase58.encode(sig)
    }

    internal fun matchSlot(signature: String): Int {
        val raw = WireBase58.decode(signature)
        require(raw.size == WireTransaction.SIGNATURE_LENGTH) { "Signature must be 64 bytes" }
        val index = compiled.signerKeys.indexOfFirst { it.verify(raw, compiled.messageBytes) }
        require(index >= 0) { "Signature does not match any required signer" }
        return index
    }

    internal fun assemble(signatures: List<String?>): ByteArray {
        require(signatures.size == signerCount) { "Signature slots must match the compiled message" }
        return compiled.withSignatureSlots(signatures.map { it?.let(WireBase58::decode) }).serialize()
    }

    class Builder {
        private var feePayer: PublicKey? = null
        private var recentBlockhash: String? = null
        private var version: TransactionVersion = TransactionVersion.V0
        private val instructions = mutableListOf<Instruction>()
        private val tables = mutableListOf<AddressLookupTableAccount>()

        fun setFeePayer(feePayer: PublicKey): Builder = apply { this.feePayer = feePayer }
        fun setRecentBlockhash(blockhash: String): Builder = apply { recentBlockhash = blockhash }
        fun setVersion(version: TransactionVersion): Builder = apply {
            require(version != TransactionVersion.V1) { "Use newV1Message for explicit V1 resources" }
            this.version = version
        }
        fun addInstruction(instruction: Instruction): Builder = apply { instructions.add(instruction) }
        fun addAddressLookupTableAccount(account: AddressLookupTableAccount): Builder = apply { tables.add(account) }

        fun build(): TransactionMessage = TransactionMessage(
            compile(requireNotNull(feePayer), requireNotNull(recentBlockhash), instructions, tables, version),
            snapshotTables(tables)
        )
    }

    companion object {
        @JvmStatic
        @JvmOverloads
        fun newMessage(feePayer: PublicKey, recentBlockhash: String, instruction: Instruction,
            addressLookupTableAccounts: List<AddressLookupTableAccount> = emptyList()): TransactionMessage =
            newMessage(feePayer, recentBlockhash, listOf(instruction), addressLookupTableAccounts)

        /** Match sol4k's V0 message factory even when no lookup tables are needed. */
        @JvmStatic
        @JvmOverloads
        fun newMessage(feePayer: PublicKey, recentBlockhash: String, instructions: List<Instruction>,
            addressLookupTableAccounts: List<AddressLookupTableAccount> = emptyList()): TransactionMessage =
            TransactionMessage(compile(feePayer, recentBlockhash, instructions, addressLookupTableAccounts,
                TransactionVersion.V0), snapshotTables(addressLookupTableAccounts))

        /** Native V1 extension to the compatibility API. */
        @JvmStatic
        @JvmOverloads
        fun newV1Message(feePayer: PublicKey, recentBlockhash: String, instructions: List<Instruction>,
            config: V1TransactionConfig = V1TransactionConfig.NONE): TransactionMessage {
            val message = V1MessageCompiler.compile(feePayer.toArtemis(), recentBlockhash,
                instructions.map { it.toArtemis() }, config)
            return deserialize(message.serialize())
        }

        @JvmStatic
        fun deserialize(serialized: ByteArray): TransactionMessage =
            TransactionMessage(WireTransaction.fromMessage(serialized), emptyList())

        internal fun fromWire(wire: WireTransaction): TransactionMessage = TransactionMessage(wire, emptyList())

        private fun compile(feePayer: PublicKey, blockhash: String, instructions: List<Instruction>,
            tables: List<AddressLookupTableAccount>, version: TransactionVersion): WireTransaction {
            val payer = feePayer.toArtemis()
            val native = instructions.map { it.toArtemis() }
            val bytes = when (version) {
                TransactionVersion.LEGACY -> {
                    require(tables.isEmpty()) { "Legacy transactions cannot use lookup tables" }
                    ArtemisTransaction(payer, blockhash, native).compileMessage().serialize()
                }
                TransactionVersion.V0 -> {
                    val keyOnly = object : Signer {
                        override val publicKey = payer
                        override fun sign(message: ByteArray): ByteArray = error("Compilation does not sign")
                    }
                    V0MessageCompiler.compile(keyOnly, blockhash, native, tables.map {
                        NativeLookupTable(it.address.toArtemis(), it.addresses.map { address -> address.toArtemis() })
                    }).message.serialize()
                }
                TransactionVersion.V1 -> error("Use newV1Message")
            }
            return WireTransaction.fromMessage(bytes)
        }

        private fun snapshotTables(tables: List<AddressLookupTableAccount>): List<AddressLookupTableAccount> =
            tables.map { AddressLookupTableAccount(PublicKey(it.address.bytes.copyOf()),
                it.addresses.map { key -> PublicKey(key.bytes.copyOf()) }) }

        private fun requireLayout(wire: WireTransaction) {
            val header = wire.header
            val static = wire.staticAccountKeys
            val maxSigners = if (wire.version.signaturesFirst) 127 else 255
            require(header.numRequiredSignatures in 1..minOf(maxSigners, static.size)) { "Invalid signer count" }
            require(header.numReadonlySigned in 0 until header.numRequiredSignatures) { "Fee payer must be writable" }
            require(header.numReadonlyUnsigned in 0..(static.size - header.numRequiredSignatures)) { "Invalid readonly count" }
            require(static.toSet().size == static.size) { "Duplicate static account" }
            val count = static.size + wire.addressTableLookups.sumOf { it.writableIndexes.size + it.readonlyIndexes.size }
            for (ix in wire.instructions) {
                require(ix.programIdIndex in 1 until static.size) { "Invalid program index" }
                require(ix.accountIndexes.all { (it.toInt() and 255) < count }) { "Invalid instruction account index" }
            }
        }
    }
}

private val EMPTY_SIGNATURE = WireBase58.encode(ByteArray(WireTransaction.SIGNATURE_LENGTH))

/** Legacy transaction with exact signer-slot ordering. */
class Transaction private constructor(
    val message: TransactionMessage,
    internal val _signatures: MutableList<String>
) {
    init {
        require(message.version == TransactionVersion.LEGACY) {
            "Legacy Transaction cannot represent version ${message.version.rpcValue}; use VersionedTransaction"
        }
    }

    constructor(recentBlockhash: String, instructions: List<Instruction>, feePayer: PublicKey) :
        this(TransactionMessage(feePayer, recentBlockhash, instructions, emptyList()))

    constructor(recentBlockhash: String, instruction: Instruction, feePayer: PublicKey) :
        this(recentBlockhash, listOf(instruction), feePayer)

    constructor(message: TransactionMessage) : this(message, MutableList(message.signerCount) { EMPTY_SIGNATURE })

    val signatures: MutableList<String> get() = _signatures

    fun sign(keypair: Keypair) {
        val (index, signature) = message.signSlot(keypair)
        _signatures[index] = signature
    }

    fun addSignature(signature: String) { _signatures[message.matchSlot(signature)] = signature }

    fun serialize(): ByteArray = message.assemble(_signatures)

    companion object {
        @JvmStatic
        fun from(encodedTransaction: String): Transaction {
            val bytes = PlatformBase64.decode(encodedTransaction)
            val version = TransactionVersion.detect(bytes)
            require(version == TransactionVersion.LEGACY) {
                "Legacy Transaction cannot represent version ${version.rpcValue}; use VersionedTransaction"
            }
            val wire = WireTransaction.decode(bytes)
            return Transaction(TransactionMessage.fromWire(wire),
                wire.signatures.map(WireBase58::encode).toMutableList())
        }
    }
}

/** Versioned envelope backed by the native legacy, V0 and V1 wire engine. */
class VersionedTransaction private constructor(
    val message: TransactionMessage,
    internal val _signatures: MutableList<String?>
) {
    constructor(message: TransactionMessage) : this(message, MutableList(message.signerCount) { null })

    val signatures: MutableList<String?> get() = _signatures

    fun sign(keypair: Keypair) {
        val (index, signature) = message.signSlot(keypair)
        _signatures[index] = signature
    }

    fun addSignature(signature: String) { _signatures[message.matchSlot(signature)] = signature }

    fun serialize(): ByteArray = message.assemble(_signatures)

    /** Approximate base signature fee in lamports, excluding priority fees. */
    fun calculateFee(lamportsPerSignature: Int): java.math.BigDecimal =
        java.math.BigDecimal.valueOf(message.signerCount.toLong() * lamportsPerSignature.toLong())

    companion object {
        @JvmStatic
        fun from(encodedTransaction: String): VersionedTransaction {
            val wire = WireTransaction.decodeBase64(encodedTransaction)
            return VersionedTransaction(TransactionMessage.fromWire(wire),
                wire.signatures.map { raw ->
                    if (raw.all { it == 0.toByte() }) null else WireBase58.encode(raw)
                }.toMutableList())
        }
    }
}

data class AddressLookupTableAccount(val address: PublicKey, val addresses: List<PublicKey>)

package com.selenus.artemis.metaplex

import com.selenus.artemis.runtime.Crypto
import com.selenus.artemis.runtime.Keypair
import com.selenus.artemis.runtime.Pda
import com.selenus.artemis.runtime.Pubkey
import com.selenus.artemis.runtime.currentTimeMillis
import com.selenus.artemis.tx.AccountMeta
import com.selenus.artemis.tx.Instruction
import com.selenus.artemis.vtx.InstructionPlan

/**
 * Artemis Advanced NFT Operations
 * 
 * Provides advanced NFT operations not commonly found in other SDKs:
 * - Batch minting and updates
 * - Dynamic metadata
 * - Collection management
 * - Royalty enforcement helpers
 * - Off-chain metadata caching
 * 
 * Designed for mobile-first NFT applications.
 */
object AdvancedNftOperations {
    
    private val SYSTEM_PROGRAM = Pubkey.fromBase58("11111111111111111111111111111111")
    private val TOKEN_PROGRAM = Pubkey.fromBase58("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
    private val ASSOCIATED_TOKEN_PROGRAM = Pubkey.fromBase58("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL")
    private val METAPLEX_PROGRAM = Pubkey.fromBase58("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s")
    
    // ========================================================================
    // Batch Operations
    // ========================================================================
    
    /**
     * Rent-exempt balance of an 82-byte SPL Token mint on mainnet as of
     * December 2026 (5,080 lamports per byte). Devnet charges less, and rent
     * can change; pass `rpc.getRentSchedule().minimumBalance(82)` as
     * `mintRentLamports` to pay exactly what the cluster asks.
     */
    const val MINT_RENT_EXEMPT_LAMPORTS: Long = 1_066_800L

    private const val MINT_SIZE = 82L

    /**
     * Batch NFT mint configuration.
     *
     * @property mintsPerTransaction Mints grouped into each [BatchMintResult]
     *   by [prepareBatchMint]. One always fits a v0 transaction; more may not.
     *   [planBatchMint] sizes the transactions itself and ignores this.
     * @property sizedCollection Whether [collection] is a sized collection,
     *   as [createCollection] makes. Sized and unsized collections take
     *   different verify instructions.
     */
    data class BatchMintConfig(
        val mints: List<MintConfig>,
        val collection: Pubkey?,
        val payer: Pubkey,
        val updateAuthority: Pubkey,
        val verifyCollection: Boolean = true,
        val mintsPerTransaction: Int = 1,
        val mintRentLamports: Long = MINT_RENT_EXEMPT_LAMPORTS,
        val sizedCollection: Boolean = true
    ) {
        init {
            require(mintsPerTransaction >= 1) { "mintsPerTransaction must be at least 1" }
        }

        /**
         * One NFT. [mint] is the new mint account; a fresh keypair is made
         * when it is null. Either way it has to sign the transaction that
         * creates it, so it is returned in the result's signers.
         */
        data class MintConfig(
            val name: String,
            val symbol: String,
            val uri: String,
            val sellerFeeBasisPoints: Int,
            val creators: List<TokenMetadataInstructions.Creator>?,
            val recipient: Pubkey,
            val mint: Keypair? = null
        )
    }

    /**
     * Instructions for one group of mints.
     *
     * Sign with the payer, the update authority and every keypair in
     * [mintSigners]: a new mint account has to sign its own creation.
     */
    data class BatchMintResult(
        val mints: List<Pubkey>,
        val metadatas: List<Pubkey>,
        val instructions: List<Instruction>,
        val mintSigners: List<Keypair>
    )

    /**
     * All mints of a batch as an [InstructionPlan]: each NFT's instructions
     * stay together in one transaction, and NFTs are independent of each
     * other. Give [plan] to a planner and it packs as many NFTs into each
     * transaction as fit:
     *
     * ```kotlin
     * val batch = AdvancedNftOperations.planBatchMint(config)
     * val transactions = engine.planner(payer.publicKey).plan(batch.plan)
     * engine.execute(transactions, listOf(payer, authority) + batch.mintSigners)
     * ```
     */
    data class BatchMintPlan(
        val plan: InstructionPlan,
        val mints: List<Pubkey>,
        val metadatas: List<Pubkey>,
        val mintSigners: List<Keypair>
    )

    /**
     * Instructions for minting [BatchMintConfig.mints], in groups of
     * [BatchMintConfig.mintsPerTransaction]. Each NFT gets a mint account,
     * an initialized mint with zero decimals, the recipient's associated
     * token account, a metadata account, one token, and a collection
     * verification when [BatchMintConfig.collection] is set.
     */
    fun prepareBatchMint(config: BatchMintConfig): List<BatchMintResult> =
        mintsOf(config).chunked(config.mintsPerTransaction).map { group ->
            BatchMintResult(
                mints = group.map { it.mint.publicKey },
                metadatas = group.map { it.metadata },
                instructions = group.flatMap { it.instructions },
                mintSigners = group.map { it.mint }
            )
        }

    /** [prepareBatchMint] as a plan whose transactions are sized when it is planned. */
    fun planBatchMint(config: BatchMintConfig): BatchMintPlan {
        val mints = mintsOf(config)
        return BatchMintPlan(
            plan = InstructionPlan.Parallel(mints.map { InstructionPlan.atomic(it.instructions) }),
            mints = mints.map { it.mint.publicKey },
            metadatas = mints.map { it.metadata },
            mintSigners = mints.map { it.mint }
        )
    }

    private class PreparedMint(val mint: Keypair, val metadata: Pubkey, val instructions: List<Instruction>)

    private fun mintsOf(config: BatchMintConfig): List<PreparedMint> = config.mints.map { mintConfig ->
        val mintKeypair = mintConfig.mint ?: Keypair.generate()
        val mint = mintKeypair.publicKey
        val metadataPda = MetadataPdas.metadataPda(mint)
        val ata = deriveAta(mintConfig.recipient, mint)

        // The mint has to exist and be initialized before a token account or
        // metadata can refer to it.
        val instructions = mutableListOf(
            createMintAccountInstruction(mint = mint, payer = config.payer, lamports = config.mintRentLamports),
            initializeMintInstruction(mint = mint, mintAuthority = config.updateAuthority),
            createAtaInstruction(ata = ata, owner = mintConfig.recipient, mint = mint, payer = config.payer),
            TokenMetadataInstructions.createMetadataAccountV3(
                metadata = metadataPda,
                mint = mint,
                mintAuthority = config.updateAuthority,
                payer = config.payer,
                updateAuthority = config.updateAuthority,
                data = TokenMetadataInstructions.DataV2(
                    name = mintConfig.name,
                    symbol = mintConfig.symbol,
                    uri = mintConfig.uri,
                    sellerFeeBasisPoints = mintConfig.sellerFeeBasisPoints,
                    creators = mintConfig.creators,
                    collection = config.collection?.let { TokenMetadataInstructions.Collection(false, it) }
                )
            ),
            mintToInstruction(mint = mint, destination = ata, authority = config.updateAuthority, amount = 1)
        )
        if (config.collection != null && config.verifyCollection) {
            instructions.add(
                verifyCollectionInstruction(
                    metadata = metadataPda,
                    collectionAuthority = config.updateAuthority,
                    payer = config.payer,
                    collectionMint = config.collection,
                    collection = MetadataPdas.metadataPda(config.collection),
                    collectionMasterEdition = MetadataPdas.masterEditionPda(config.collection),
                    sized = config.sizedCollection
                )
            )
        }
        PreparedMint(mintKeypair, metadataPda, instructions)
    }

    // ========================================================================
    // Dynamic Metadata
    // ========================================================================
    
    /**
     * Dynamic metadata that can change based on on-chain state.
     */
    data class DynamicMetadata(
        val baseUri: String,
        val stateHash: ByteArray,
        val traits: Map<String, DynamicTrait>
    ) {
        /**
         * A trait that can change dynamically.
         */
        data class DynamicTrait(
            val name: String,
            val value: String,
            val valueHash: ByteArray,
            val lastUpdated: Long
        )
        
        /**
         * Compute the current URI including state hash.
         */
        fun currentUri(): String {
            val stateHex = stateHash.toHexString().take(16)
            return "$baseUri?state=$stateHex"
        }
        
        /**
         * Update a trait value.
         */
        fun updateTrait(name: String, newValue: String): DynamicMetadata {
            val valueHash = sha256(newValue.encodeToByteArray())
            val newTraits = traits.toMutableMap()
            newTraits[name] = DynamicTrait(
                name = name,
                value = newValue,
                valueHash = valueHash,
                lastUpdated = currentTimeMillis()
            )
            
            // Recompute state hash
            val newStateHash = computeStateHash(newTraits)
            
            return copy(traits = newTraits, stateHash = newStateHash)
        }
        
        private fun computeStateHash(traits: Map<String, DynamicTrait>): ByteArray {
            val sorted = traits.entries.sortedBy { it.key }
            val combined = sorted.flatMap { 
                it.value.valueHash.toList() 
            }.toByteArray()
            return sha256(combined)
        }
    }
    
    /**
     * Point the metadata URI at [dynamicMetadata]'s current state.
     *
     * The update replaces the whole data record, so [current] has to be the
     * record as it is on chain now: everything but the URI is written back
     * unchanged, keeping the name, symbol, royalties and creators.
     */
    fun updateDynamicMetadata(
        metadata: Pubkey,
        updateAuthority: Pubkey,
        current: TokenMetadataInstructions.DataV2,
        dynamicMetadata: DynamicMetadata
    ): Instruction {
        return TokenMetadataInstructions.updateMetadataAccountV2(
            metadata = metadata,
            updateAuthority = updateAuthority,
            data = current.copy(uri = dynamicMetadata.currentUri())
        )
    }
    
    // ========================================================================
    // Collection Management
    // ========================================================================
    
    /**
     * Collection configuration.
     */
    data class CollectionConfig(
        val name: String,
        val symbol: String,
        val uri: String,
        val sellerFeeBasisPoints: Int,
        val maxSupply: Long?,
        val creators: List<TokenMetadataInstructions.Creator>
    )
    
    /**
     * Collection statistics.
     */
    data class CollectionStats(
        val mint: Pubkey,
        val totalMinted: Long,
        val maxSupply: Long?,
        val floorPrice: Long?,
        val uniqueHolders: Int,
        val verifiedCount: Long
    )
    
    /**
     * Creates a sized collection NFT. [collectionMint] is a new account and
     * has to sign the transaction.
     */
    fun createCollection(
        config: CollectionConfig,
        payer: Pubkey,
        updateAuthority: Pubkey,
        collectionMint: Pubkey,
        mintRentLamports: Long = MINT_RENT_EXEMPT_LAMPORTS
    ): List<Instruction> {
        val instructions = mutableListOf<Instruction>()
        
        val metadataPda = MetadataPdas.metadataPda(collectionMint)
        val masterEditionPda = MetadataPdas.masterEditionPda(collectionMint)
        val ata = deriveAta(updateAuthority, collectionMint)
        
        // Create and initialize the mint before anything refers to it
        instructions.add(createMintAccountInstruction(
            mint = collectionMint,
            payer = payer,
            lamports = mintRentLamports
        ))
        instructions.add(initializeMintInstruction(
            mint = collectionMint,
            mintAuthority = updateAuthority
        ))
        
        // Create ATA
        instructions.add(createAtaInstruction(
            ata = ata,
            owner = updateAuthority,
            mint = collectionMint,
            payer = payer
        ))
        
        // Create metadata
        instructions.add(TokenMetadataInstructions.createMetadataAccountV3(
            metadata = metadataPda,
            mint = collectionMint,
            mintAuthority = updateAuthority,
            payer = payer,
            updateAuthority = updateAuthority,
            data = TokenMetadataInstructions.DataV2(
                name = config.name,
                symbol = config.symbol,
                uri = config.uri,
                sellerFeeBasisPoints = config.sellerFeeBasisPoints,
                creators = config.creators,
                collection = null,
                uses = null
            ),
            // Marks this mint as a sized collection NFT (CollectionDetails::V1
            // with a starting size of 0; the size is incremented on-chain as
            // members are verified).
            collectionDetails = TokenMetadataInstructions.CollectionDetails.V1(size = 0)
        ))
        
        // Mint collection NFT to authority
        instructions.add(mintToInstruction(
            mint = collectionMint,
            destination = ata,
            authority = updateAuthority,
            amount = 1
        ))
        
        // Create master edition (makes it non-fungible)
        instructions.add(createMasterEditionInstruction(
            masterEdition = masterEditionPda,
            mint = collectionMint,
            updateAuthority = updateAuthority,
            mintAuthority = updateAuthority,
            payer = payer,
            metadata = metadataPda,
            maxSupply = config.maxSupply
        ))
        
        return instructions
    }
    
    /**
     * Sets and verifies collection for an NFT.
     */
    fun setAndVerifyCollection(
        metadata: Pubkey,
        collectionAuthority: Pubkey,
        payer: Pubkey,
        updateAuthority: Pubkey,
        collectionMint: Pubkey
    ): Instruction {
        val collectionMetadata = MetadataPdas.metadataPda(collectionMint)
        val collectionMasterEdition = MetadataPdas.masterEditionPda(collectionMint)
        
        val body = byteArrayOf(25) // SetAndVerifyCollection instruction
        
        return Instruction(
            programId = METAPLEX_PROGRAM,
            accounts = listOf(
                AccountMeta(metadata, isSigner = false, isWritable = true),
                AccountMeta(collectionAuthority, isSigner = true, isWritable = false),
                AccountMeta(payer, isSigner = true, isWritable = true),
                AccountMeta(updateAuthority, isSigner = false, isWritable = false),
                AccountMeta(collectionMint, isSigner = false, isWritable = false),
                AccountMeta(collectionMetadata, isSigner = false, isWritable = false),
                AccountMeta(collectionMasterEdition, isSigner = false, isWritable = false)
            ),
            data = body
        )
    }
    
    /**
     * Unverifies collection from an NFT.
     */
    fun unverifyCollection(
        metadata: Pubkey,
        collectionAuthority: Pubkey,
        collectionMint: Pubkey
    ): Instruction {
        val collectionMetadata = MetadataPdas.metadataPda(collectionMint)
        
        val body = byteArrayOf(22) // UnverifyCollection instruction
        
        return Instruction(
            programId = METAPLEX_PROGRAM,
            accounts = listOf(
                AccountMeta(metadata, isSigner = false, isWritable = true),
                AccountMeta(collectionAuthority, isSigner = true, isWritable = false),
                AccountMeta(collectionMint, isSigner = false, isWritable = false),
                AccountMeta(collectionMetadata, isSigner = false, isWritable = false)
            ),
            data = body
        )
    }
    
    // ========================================================================
    // Royalty Enforcement
    // ========================================================================
    
    /**
     * Royalty configuration.
     */
    data class RoyaltyConfig(
        val sellerFeeBasisPoints: Int, // 0-10000 (0-100%)
        val creators: List<TokenMetadataInstructions.Creator>
    ) {
        init {
            require(sellerFeeBasisPoints in 0..10000) {
                "Seller fee must be 0-10000 basis points"
            }
            require(creators.sumOf { it.share } == 100) {
                "Creator shares must sum to 100"
            }
        }
        
        /**
         * Calculate royalty amount for a sale.
         */
        fun calculateRoyalty(salePrice: Long): Long {
            return salePrice * sellerFeeBasisPoints / 10000
        }
        
        /**
         * Calculate each creator's share of royalties.
         */
        fun calculateCreatorShares(salePrice: Long): Map<Pubkey, Long> {
            val totalRoyalty = calculateRoyalty(salePrice)
            return creators.associate { creator ->
                creator.address to (totalRoyalty * creator.share / 100)
            }
        }
    }
    
    /**
     * Prepares royalty payment instructions.
     */
    fun prepareRoyaltyPayment(
        royaltyConfig: RoyaltyConfig,
        salePrice: Long,
        payer: Pubkey
    ): List<Instruction> {
        val shares = royaltyConfig.calculateCreatorShares(salePrice)
        
        return shares.filter { it.value > 0 }.map { (creator, amount) ->
            transferSolInstruction(
                from = payer,
                to = creator,
                lamports = amount
            )
        }
    }
    
    // ========================================================================
    // Metadata Caching
    // ========================================================================
    
    /**
     * Cached metadata entry.
     */
    data class CachedMetadata(
        val mint: Pubkey,
        val metadata: MetadataData,
        val offchainData: OffchainMetadata?,
        val fetchedAt: Long,
        val expiresAt: Long
    ) {
        fun isExpired(): Boolean = currentTimeMillis() > expiresAt
    }
    
    /**
     * Off-chain metadata from URI.
     */
    data class OffchainMetadata(
        val name: String,
        val description: String?,
        val image: String?,
        val animationUrl: String?,
        val externalUrl: String?,
        val attributes: List<Attribute>
    ) {
        data class Attribute(
            val traitType: String,
            val value: String,
            val displayType: String?
        )
    }
    
    /**
     * Simple in-memory metadata cache.
     */
    class MetadataCache(
        private val maxSize: Int = 1000,
        private val ttlMs: Long = 5 * 60 * 1000 // 5 minutes
    ) {
        private val cache = LinkedHashMap<Pubkey, CachedMetadata>(
            maxSize + 1, 0.75f, true
        )
        
        fun get(mint: Pubkey): CachedMetadata? {
            val cached = cache[mint] ?: return null
            return if (cached.isExpired()) {
                cache.remove(mint)
                null
            } else {
                cached
            }
        }
        
        fun put(mint: Pubkey, metadata: MetadataData, offchain: OffchainMetadata? = null) {
            val now = currentTimeMillis()
            cache[mint] = CachedMetadata(
                mint = mint,
                metadata = metadata,
                offchainData = offchain,
                fetchedAt = now,
                expiresAt = now + ttlMs
            )
            
            // Evict oldest if over capacity
            while (cache.size > maxSize) {
                val oldest = cache.entries.first()
                cache.remove(oldest.key)
            }
        }
        
        fun invalidate(mint: Pubkey) {
            cache.remove(mint)
        }
        
        fun clear() {
            cache.clear()
        }
    }
    
    // ========================================================================
    // Internal Helpers
    // ========================================================================
    
    /** The associated token account of [owner] for [mint] under the SPL Token program. */
    internal fun deriveAta(owner: Pubkey, mint: Pubkey): Pubkey =
        Pda.findProgramAddress(listOf(owner.bytes, TOKEN_PROGRAM.bytes, mint.bytes), ASSOCIATED_TOKEN_PROGRAM).address
    
    private fun createMintAccountInstruction(mint: Pubkey, payer: Pubkey, lamports: Long): Instruction {
        val data = ByteArray(52)
        // System Program CreateAccount: lamports, space, owner
        writeU32LE(data, 0, 0)
        writeU64LE(data, 4, lamports)
        writeU64LE(data, 12, MINT_SIZE)
        TOKEN_PROGRAM.bytes.copyInto(data, 20)
        
        return Instruction(
            programId = SYSTEM_PROGRAM,
            accounts = listOf(
                AccountMeta(payer, isSigner = true, isWritable = true),
                AccountMeta(mint, isSigner = true, isWritable = true)
            ),
            data = data
        )
    }
    
    private fun createAtaInstruction(
        ata: Pubkey,
        owner: Pubkey,
        mint: Pubkey,
        payer: Pubkey
    ): Instruction {
        return Instruction(
            programId = ASSOCIATED_TOKEN_PROGRAM,
            accounts = listOf(
                AccountMeta(payer, isSigner = true, isWritable = true),
                AccountMeta(ata, isSigner = false, isWritable = true),
                AccountMeta(owner, isSigner = false, isWritable = false),
                AccountMeta(mint, isSigner = false, isWritable = false),
                AccountMeta(SYSTEM_PROGRAM, isSigner = false, isWritable = false),
                AccountMeta(TOKEN_PROGRAM, isSigner = false, isWritable = false)
            ),
            data = ByteArray(0)
        )
    }
    
    /**
     * InitializeMint with zero decimals. The freeze authority is the mint
     * authority: Token Metadata refuses to make a master edition for a mint
     * without one, and moves both authorities to the edition when it does.
     */
    private fun initializeMintInstruction(mint: Pubkey, mintAuthority: Pubkey): Instruction {
        val data = ByteArray(67)
        data[0] = 0 // InitializeMint
        data[1] = 0 // Decimals = 0 for NFT
        mintAuthority.bytes.copyInto(data, 2)
        data[34] = 1 // Some(freeze authority)
        mintAuthority.bytes.copyInto(data, 35)
        
        return Instruction(
            programId = TOKEN_PROGRAM,
            accounts = listOf(
                AccountMeta(mint, isSigner = false, isWritable = true),
                AccountMeta(Pubkey.fromBase58("SysvarRent111111111111111111111111111111111"), 
                           isSigner = false, isWritable = false)
            ),
            data = data
        )
    }
    
    private fun mintToInstruction(
        mint: Pubkey,
        destination: Pubkey,
        authority: Pubkey,
        amount: Long
    ): Instruction {
        val data = ByteArray(9)
        data[0] = 7 // MintTo
        writeU64LE(data, 1, amount)
        
        return Instruction(
            programId = TOKEN_PROGRAM,
            accounts = listOf(
                AccountMeta(mint, isSigner = false, isWritable = true),
                AccountMeta(destination, isSigner = false, isWritable = true),
                AccountMeta(authority, isSigner = true, isWritable = false)
            ),
            data = data
        )
    }
    
    /**
     * VerifySizedCollectionItem (30) for a sized collection, which also
     * writes the collection's size, or VerifyCollection (18) for an
     * unsized one. The program refuses the other combination.
     */
    private fun verifyCollectionInstruction(
        metadata: Pubkey,
        collectionAuthority: Pubkey,
        payer: Pubkey,
        collectionMint: Pubkey,
        collection: Pubkey,
        collectionMasterEdition: Pubkey,
        sized: Boolean
    ): Instruction {
        val body = byteArrayOf(if (sized) 30 else 18)
        
        return Instruction(
            programId = METAPLEX_PROGRAM,
            accounts = listOf(
                AccountMeta(metadata, isSigner = false, isWritable = true),
                AccountMeta(collectionAuthority, isSigner = true, isWritable = false),
                AccountMeta(payer, isSigner = true, isWritable = true),
                AccountMeta(collectionMint, isSigner = false, isWritable = false),
                AccountMeta(collection, isSigner = false, isWritable = sized),
                AccountMeta(collectionMasterEdition, isSigner = false, isWritable = false)
            ),
            data = body
        )
    }
    
    private fun createMasterEditionInstruction(
        masterEdition: Pubkey,
        mint: Pubkey,
        updateAuthority: Pubkey,
        mintAuthority: Pubkey,
        payer: Pubkey,
        metadata: Pubkey,
        maxSupply: Long?
    ): Instruction {
        val body: ByteArray
        if (maxSupply != null) {
            body = ByteArray(10)
            body[0] = 17 // CreateMasterEditionV3
            body[1] = 1  // Some(maxSupply)
            writeU64LE(body, 2, maxSupply)
        } else {
            body = byteArrayOf(17, 0) // CreateMasterEditionV3, None
        }
        
        return Instruction(
            programId = METAPLEX_PROGRAM,
            accounts = listOf(
                AccountMeta(masterEdition, isSigner = false, isWritable = true),
                AccountMeta(mint, isSigner = false, isWritable = true),
                AccountMeta(updateAuthority, isSigner = true, isWritable = false),
                AccountMeta(mintAuthority, isSigner = true, isWritable = false),
                AccountMeta(payer, isSigner = true, isWritable = true),
                AccountMeta(metadata, isSigner = false, isWritable = false),
                AccountMeta(TOKEN_PROGRAM, isSigner = false, isWritable = false),
                AccountMeta(SYSTEM_PROGRAM, isSigner = false, isWritable = false),
                AccountMeta(Pubkey.fromBase58("SysvarRent111111111111111111111111111111111"), 
                           isSigner = false, isWritable = false)
            ),
            data = body
        )
    }
    
    private fun transferSolInstruction(from: Pubkey, to: Pubkey, lamports: Long): Instruction {
        val data = ByteArray(12)
        writeU32LE(data, 0, 2) // Transfer instruction
        writeU64LE(data, 4, lamports)
        
        return Instruction(
            programId = SYSTEM_PROGRAM,
            accounts = listOf(
                AccountMeta(from, isSigner = true, isWritable = true),
                AccountMeta(to, isSigner = false, isWritable = true)
            ),
            data = data
        )
    }
    
    private fun sha256(data: ByteArray): ByteArray {
        return Crypto.sha256(data)
    }
    
    private fun writeU32LE(buffer: ByteArray, offset: Int, value: Int) {
        buffer[offset] = (value and 0xFF).toByte()
        buffer[offset + 1] = ((value shr 8) and 0xFF).toByte()
        buffer[offset + 2] = ((value shr 16) and 0xFF).toByte()
        buffer[offset + 3] = ((value shr 24) and 0xFF).toByte()
    }
    
    private fun writeU64LE(buffer: ByteArray, offset: Int, value: Long) {
        for (i in 0 until 8) {
            buffer[offset + i] = ((value shr (i * 8)) and 0xFF).toByte()
        }
    }
    
    private fun List<Byte>.toByteArray(): ByteArray {
        return ByteArray(this.size) { this[it] }
    }
    
    private fun ByteArray.toHexString(): String {
        return joinToString("") { "%02x".format(it) }
    }
}

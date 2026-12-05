package xyz.selenus.artemis.devnet

import com.selenus.artemis.rpc.JsonRpcClient
import com.selenus.artemis.rpc.RpcApi
import com.selenus.artemis.rpc.RpcClientConfig
import com.selenus.artemis.runtime.Base58
import com.selenus.artemis.runtime.Keypair
import kotlinx.coroutines.delay
import java.io.File

/**
 * Fee payer for the tests that send real transactions to devnet.
 *
 * Configure one of:
 *
 * - `ARTEMIS_DEVNET_KEYPAIR`: path to a keypair file in the `solana-keygen`
 *   format (a JSON array of 64 bytes). If the file does not exist a new
 *   keypair is written there, so the first run sets itself up. Keep the
 *   file outside the repository.
 * - `DEVNET_WALLET_SEED`: a base58 secret key, 32 or 64 bytes.
 *
 * With neither set the tests are skipped. The wallet only ever needs devnet
 * SOL; do not point these at a key that holds anything of value.
 */
object DevnetWallet {

    /** Endpoint under test. `ARTEMIS_DEVNET_RPC` overrides the public one. */
    val endpoint: String =
        System.getenv("ARTEMIS_DEVNET_RPC")?.takeIf { it.isNotBlank() } ?: "https://api.devnet.solana.com"

    /**
     * The public endpoint rate limits by the 10-second window, so a run of
     * tests backs off for longer than an app would before giving up.
     */
    fun rpc(): RpcApi = RpcApi(
        JsonRpcClient(endpoint, config = RpcClientConfig(maxAttempts = 6, baseBackoffMs = 1_000, maxBackoffMs = 10_000))
    )

    fun load(): Keypair? {
        val path = System.getenv("ARTEMIS_DEVNET_KEYPAIR")?.takeIf { it.isNotBlank() }
        if (path != null) return loadOrCreate(File(path))

        val seed = System.getenv("DEVNET_WALLET_SEED")?.takeIf { it.isNotBlank() } ?: return null
        val bytes = Base58.decode(seed.trim())
        return when (bytes.size) {
            32 -> Keypair.fromSeed(bytes)
            64 -> Keypair.fromSecretKey(bytes)
            else -> throw IllegalArgumentException("DEVNET_WALLET_SEED must decode to 32 or 64 bytes")
        }
    }

    private fun loadOrCreate(file: File): Keypair {
        if (file.exists()) {
            val bytes = file.readText().trim().removePrefix("[").removeSuffix("]")
                .split(',').map { it.trim().toInt().toByte() }.toByteArray()
            return if (bytes.size == 32) Keypair.fromSeed(bytes) else Keypair.fromSecretKey(bytes)
        }
        val keypair = Keypair.generate()
        val secret = keypair.secretKeyBytes() + keypair.publicKey.bytes
        file.absoluteFile.parentFile?.mkdirs()
        file.writeText(secret.joinToString(",", "[", "]") { (it.toInt() and 0xFF).toString() })
        return keypair
    }

    /**
     * Make sure [wallet] holds at least [minLamports], asking the faucet when
     * it does not. Returns the balance found. The public faucet is rate
     * limited, so a refusal is reported through the returned balance and
     * not thrown.
     */
    suspend fun ensureFunded(rpc: RpcApi, wallet: Keypair, minLamports: Long): Long {
        val address = wallet.publicKey.toBase58()
        var balance = rpc.getBalance(address).lamports
        if (balance >= minLamports) return balance

        try {
            rpc.requestAirdrop(address, 1_000_000_000L)
        } catch (e: Exception) {
            println("Airdrop refused for $address: ${e.message}")
            return balance
        }
        repeat(40) {
            delay(500)
            balance = rpc.getBalance(address).lamports
            if (balance >= minLamports) return balance
        }
        return balance
    }
}

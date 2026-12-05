package xyz.selenus.artemis.devnet

import com.selenus.artemis.rpc.OkHttpTransport
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestInstance
import xyz.selenus.artemis.compute.jito.BundleStatus
import xyz.selenus.artemis.compute.jito.JitoBundleClient
import xyz.selenus.artemis.compute.jito.JitoConfig
import xyz.selenus.artemis.compute.jito.JitoException
import xyz.selenus.artemis.compute.jito.JitoTips

/**
 * Read-only calls against the mainnet Jito block engine: nothing is sent and
 * nothing is spent. Runs when ARTEMIS_JITO_LIVE=1. The public limit is one
 * request per second, so the calls are spaced out and a rate-limited reply
 * skips the check instead of failing it.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class JitoBlockEngineTests {

    private val jito = JitoBundleClient(OkHttpTransport(), JitoConfig.MAINNET)

    @BeforeAll
    fun gate() {
        assumeTrue(System.getenv("ARTEMIS_JITO_LIVE") == "1", "Set ARTEMIS_JITO_LIVE=1 to call the Jito block engine")
    }

    @Test
    fun `the block engine lists the known tip accounts`() = live {
        val accounts = jito.getTipAccounts(refresh = true)
        assertEquals(JitoTips.MAINNET_ACCOUNTS.toSet(), accounts.toSet())
    }

    @Test
    fun `an unknown bundle reads as invalid and not landed`() = live {
        val id = "0".repeat(64)
        val inflight = jito.getInflightBundleStatuses(listOf(id))
        assertTrue(inflight.all { it.status == BundleStatus.INVALID }, "$inflight")
        Thread.sleep(1_100)
        assertNull(jito.getBundleStatuses(listOf(id)).single())
    }

    private fun live(block: suspend () -> Unit) = runBlocking {
        Thread.sleep(1_100)
        try {
            block()
        } catch (e: JitoException) {
            assumeTrue(!e.isRateLimited, "Rate limited by the block engine")
            throw e
        }
    }
}

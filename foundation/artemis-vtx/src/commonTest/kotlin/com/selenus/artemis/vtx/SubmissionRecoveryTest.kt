package com.selenus.artemis.vtx

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class SubmissionRecoveryTest {
    @Test
    fun allThreeAttemptFailureHistoriesPreservePossibleDelivery() {
        val values = listOf(false, true)
        val choices = values.flatMap { rejected -> values.map { retryable -> rejected to retryable } }
        var histories = 0
        for (first in choices) for (second in choices) for (third in choices) {
            var uncertain = false
            val attempts = listOf(first, second, third)
            for ((index, pair) in attempts.withIndex()) {
                val (rejected, retryable) = pair
                val action = submissionFailureAction(uncertain, rejected, retryable, index < attempts.lastIndex)
                assertEquals(rejected && !uncertain, action == SubmissionFailureAction.REJECTED)
                if (action == SubmissionFailureAction.RETRY_IDENTICAL) {
                    assertTrue(!rejected && retryable && index < attempts.lastIndex)
                    uncertain = true
                } else break
            }
            histories++
        }
        assertEquals(64, histories)
    }
}

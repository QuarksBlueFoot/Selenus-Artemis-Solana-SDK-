package com.selenus.artemis.vtx

internal enum class SubmissionFailureAction { REJECTED, RETRY_IDENTICAL, RECONCILE }

/** A later rejection cannot erase evidence of an earlier possible delivery. */
internal fun submissionFailureAction(
    previouslyUncertain: Boolean,
    definitePreflightRejection: Boolean,
    retryable: Boolean,
    attemptsRemaining: Boolean
): SubmissionFailureAction = when {
    definitePreflightRejection -> if (previouslyUncertain) SubmissionFailureAction.RECONCILE
        else SubmissionFailureAction.REJECTED
    retryable && attemptsRemaining -> SubmissionFailureAction.RETRY_IDENTICAL
    else -> SubmissionFailureAction.RECONCILE
}

package com.jarvis.phone

internal enum class NavigationWaitDecision {
    WAIT,
    SUCCEEDED,
    CANCELLED,
    TIMED_OUT,
}

/** Pure decision gate so an accepted global navigation action cannot be confused
 * with a verified UI transition, and STOP always wins a concurrent completion.
 * [frontChanged]: another app or window is in front now, which proves the move even on a
 * screen that never goes quiet. [arrived]: what the action opens may be what's in front; a
 * change in a page it should have covered proves nothing. */
internal fun navigationWaitDecision(
    expectedEpoch: Int,
    currentEpoch: Int,
    startedAtMs: Long,
    nowMs: Long,
    lastEventAtMs: Long,
    beforeState: String,
    afterState: String,
    frontChanged: Boolean,
    arrived: Boolean,
    quietMs: Long,
    timeoutMs: Long,
): NavigationWaitDecision {
    if (expectedEpoch != currentEpoch) return NavigationWaitDecision.CANCELLED
    if (arrived && beforeState != afterState && nowMs - lastEventAtMs >= quietMs) {
        return NavigationWaitDecision.SUCCEEDED
    }
    if (nowMs - startedAtMs >= timeoutMs) {
        return if (arrived && frontChanged) NavigationWaitDecision.SUCCEEDED else NavigationWaitDecision.TIMED_OUT
    }
    return NavigationWaitDecision.WAIT
}

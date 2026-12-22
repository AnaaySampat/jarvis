package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class NavigationWaitGateTest {
    @Test
    fun acceptanceWithoutStateChangeTimesOutFailClosed() {
        assertEquals(
            NavigationWaitDecision.TIMED_OUT,
            decide(nowMs = 1_800, before = "same", after = "same"),
        )
    }

    @Test
    fun changedAndQuietStateSucceeds() {
        assertEquals(
            NavigationWaitDecision.SUCCEEDED,
            decide(nowMs = 500, lastEventAtMs = 200, before = "before", after = "after"),
        )
    }

    @Test
    fun stopWinsEvenAfterAChangedQuietState() {
        assertEquals(
            NavigationWaitDecision.CANCELLED,
            decide(
                nowMs = 500,
                lastEventAtMs = 200,
                before = "before",
                after = "after",
                currentEpoch = 2,
            ),
        )
    }

    @Test
    fun changedButStillAnimatingKeepsWaiting() {
        assertEquals(
            NavigationWaitDecision.WAIT,
            decide(nowMs = 500, lastEventAtMs = 400, before = "before", after = "after"),
        )
    }

    /** Quick settings never goes quiet: its tiles and clock keep moving (lab, 2026-12-21). */
    @Test
    fun anotherWindowInFrontSucceedsAtTheTimeoutEvenIfItNeverSettles() {
        fun at(nowMs: Long) = decide(nowMs = nowMs, lastEventAtMs = nowMs - 10, before = "app", after = "shade", frontChanged = true)
        assertEquals(NavigationWaitDecision.WAIT, at(500))
        assertEquals(NavigationWaitDecision.SUCCEEDED, at(1_800))
    }

    /** A timer ticking on the same screen is not proof that Back did anything. */
    @Test
    fun aMovingScreenInTheSameWindowStillTimesOut() {
        assertEquals(
            NavigationWaitDecision.TIMED_OUT,
            decide(nowMs = 1_800, lastEventAtMs = 1_790, before = "0:01", after = "0:02"),
        )
    }

    /** JARVIS's own page changes by itself while it works. Quick settings "opened" that way
     *  with JARVIS still in front, and "Bluetooth on" passed on it (lab, 2026-12-21). */
    @Test
    fun aChangeInTheAppBehindIsNotTheShadeOpening() {
        fun at(nowMs: Long) = decide(nowMs = nowMs, lastEventAtMs = 0, before = "chat", after = "chat, one line more", arrived = false)
        assertEquals(NavigationWaitDecision.WAIT, at(500))
        assertEquals(NavigationWaitDecision.TIMED_OUT, at(1_800))
        assertEquals(
            NavigationWaitDecision.TIMED_OUT,
            decide(nowMs = 1_800, before = "chat", after = "a dialog", frontChanged = true, arrived = false),
        )
    }

    private fun decide(
        nowMs: Long,
        lastEventAtMs: Long = 0,
        before: String,
        after: String,
        currentEpoch: Int = 1,
        frontChanged: Boolean = false,
        arrived: Boolean = true,
    ) = navigationWaitDecision(
        expectedEpoch = 1,
        currentEpoch = currentEpoch,
        startedAtMs = 0,
        nowMs = nowMs,
        lastEventAtMs = lastEventAtMs,
        beforeState = before,
        afterState = after,
        frontChanged = frontChanged,
        arrived = arrived,
        quietMs = 220,
        timeoutMs = 1_800,
    )
}

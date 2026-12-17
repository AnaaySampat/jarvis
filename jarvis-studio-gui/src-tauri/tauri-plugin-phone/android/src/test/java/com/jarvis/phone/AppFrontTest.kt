package com.jarvis.phone

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppFrontTest {
    @Test fun theStopFloatsOnlyOverOtherApps() {
        assertTrue(AppFront.shows(wanted = true, inFront = false))
        // Over JARVIS's own home the bar's Stop is there already (device run 2026-12-17).
        assertFalse(AppFront.shows(wanted = true, inFront = true))
        assertFalse(AppFront.shows(wanted = false, inFront = false))
    }
}

package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class PhonePluginTest {
    @Test fun clockAcceptingARequestDoesNotProveTheTimerStarted() {
        assertEquals("Asked Clock to set a timer for 3 minutes. Check Clock to confirm it started.", timerRequest("3 minutes"))
    }
}

package com.jarvis.phone

import android.app.NotificationManager
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DndRuleTest {
    private val off = NotificationManager.INTERRUPTION_FILTER_ALL
    private val on = NotificationManager.INTERRUPTION_FILTER_PRIORITY

    @Test
    fun theRuleEndsOnlyWhileDoNotDisturbIsOff() {
        assertTrue(DndRule.canEnd(36, true, off))
        assertFalse(DndRule.canEnd(36, true, on)) // JARVIS just turned it on, or another rule has it
        assertFalse(DndRule.canEnd(36, true, NotificationManager.INTERRUPTION_FILTER_UNKNOWN))
        assertFalse(DndRule.canEnd(36, false, off))
        assertFalse(DndRule.canEnd(34, true, off)) // the phone's own switch there
    }
}

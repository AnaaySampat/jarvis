package com.jarvis.phone

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AssistInboxTest {
    @Test
    fun aPressIsTakenOnce() {
        AssistInbox.press(1_000)
        assertTrue(AssistInbox.consume(2_000))
        assertFalse(AssistInbox.consume(2_000))
    }

    @Test
    fun aStalePressNeverOpensTheMic() {
        AssistInbox.press(1_000)
        assertFalse(AssistInbox.consume(31_000))
    }

    @Test
    fun aWakeOpensTheSheetOnceAndOnlyRightAway() {
        AssistInbox.markWake(1_000)
        assertTrue(AssistInbox.takeWake(2_000))
        assertFalse(AssistInbox.takeWake(2_000))
        AssistInbox.markWake(1_000)
        assertFalse(AssistInbox.takeWake(9_000))
    }

    @Test
    fun aTileTapIsAPressThatOpensTheSheet() {
        AssistInbox.pressFromTile(1_000)
        assertTrue(AssistInbox.takeWake(2_000))
        assertTrue(AssistInbox.consume(2_000))
    }

    @Test
    fun aRefusedTileTapLeavesNothingWaiting() {
        AssistInbox.pressFromTile(1_000)
        AssistInbox.clearPress()
        assertFalse(AssistInbox.takeWake(1_500))
        assertFalse(AssistInbox.consume(1_500))
    }
}

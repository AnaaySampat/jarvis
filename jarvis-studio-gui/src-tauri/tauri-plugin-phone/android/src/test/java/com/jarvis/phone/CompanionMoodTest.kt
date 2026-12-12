package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CompanionMoodTest {
    private fun after(vararg steps: Pair<String, Boolean>): CompanionState =
        steps.fold(CompanionState()) { s, (kind, ok) -> CompanionMood.afterStep(s, kind, ok) }

    @Test
    fun `starts working and follows the steps the loop reports`() {
        assertEquals(CompanionFace.WORKING, CompanionMood.shown(CompanionState()))
        assertEquals(CompanionFace.LOOKING, CompanionMood.shown(after(StepKind.LOOK to true)))
        assertEquals(CompanionFace.WAITING, CompanionMood.shown(after(StepKind.WAIT to true)))
        assertEquals(CompanionFace.WORKING, CompanionMood.shown(after(StepKind.WAIT to true, StepKind.PLAN to true)))
    }

    @Test
    fun `a failed or refused step looks stuck until a later one works`() {
        assertEquals(CompanionFace.STUCK, CompanionMood.shown(after(StepKind.INFO to false)))
        assertEquals(CompanionFace.STUCK, CompanionMood.shown(after(StepKind.WARN to false)))
        // A workflow replay reports its action names as the kind.
        assertEquals(CompanionFace.STUCK, CompanionMood.shown(after("tap" to false)))
        assertEquals(CompanionFace.WORKING, CompanionMood.shown(after("tap" to false, "tap" to true)))
        // Nothing here celebrates: a passing check is still just work.
        assertEquals(CompanionFace.WORKING, CompanionMood.shown(after(StepKind.CHECK to true)))
    }

    @Test
    fun `a password on screen shields its eyes, and STOP wins over everything`() {
        val guarded = CompanionMood.afterScreen(after(StepKind.INFO to false), passwordOnScreen = true)
        assertEquals(CompanionFace.GUARDED, CompanionMood.shown(guarded))
        assertEquals(CompanionFace.STUCK, CompanionMood.shown(CompanionMood.afterScreen(guarded, false)))
        val stopped = CompanionMood.afterStop(guarded)
        assertEquals(CompanionFace.STOPPING, CompanionMood.shown(stopped))
        assertEquals(CompanionFace.STOPPING, CompanionMood.shown(CompanionMood.afterStep(stopped, StepKind.INFO, true)))
    }

    @Test
    fun `every face is described for TalkBack, and the password one says what is true`() {
        CompanionFace.values().forEach { assertTrue(CompanionMood.describe(it).startsWith("Blip")) }
        assertTrue(CompanionMood.describe(CompanionFace.GUARDED).contains("won't type"))
    }

    @Test
    fun `colours match the home's stylesheet and bad input falls back`() {
        assertEquals(0xFF6E9BF0.toInt(), CompanionMood.shellColors("cobalt").first)
        assertEquals(CompanionMood.shellColors("pearl"), CompanionMood.shellColors("no such shell"))
        assertEquals(0xFFFFB020.toInt(), CompanionMood.parseColor("#ffb020"))
        assertEquals(0xFF00E5FF.toInt(), CompanionMood.parseColor("red"))
        assertEquals(0xFF00E5FF.toInt(), CompanionMood.parseColor("#12345"))
    }
}

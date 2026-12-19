package com.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

/**
 * The overnight self-test's pure half. The last two cases call the real Rust core when a
 * host build of the JNI library is on `java.library.path` (as RustCoreTest does), and
 * check the fallback otherwise; `-Djarvis.core.required=true` makes the library a must.
 */
class SelfTestNightCoreTest {
    private val ist = TimeZone.getTimeZone("Asia/Kolkata")
    private val required = System.getProperty("jarvis.core.required") == "true"

    private fun at(y: Int, mo: Int, d: Int, h: Int, mi: Int, tz: TimeZone = ist): Long =
        Calendar.getInstance(tz).apply {
            clear()
            set(y, mo - 1, d, h, mi, 0)
        }.timeInMillis

    @Test fun theWindowIsOneToFiveLocal() {
        assertNull(SelfTestNightCore.nightOf(at(2026, 12, 16, 0, 59), ist))
        assertEquals("2026-12-16", SelfTestNightCore.nightOf(at(2026, 12, 16, 1, 0), ist))
        assertEquals("2026-12-16", SelfTestNightCore.nightOf(at(2026, 12, 16, 4, 59), ist))
        assertNull(SelfTestNightCore.nightOf(at(2026, 12, 16, 5, 0), ist))
        assertNull(SelfTestNightCore.nightOf(at(2026, 12, 16, 23, 0), ist))
    }

    @Test fun onceANightAndAnInterruptedNightIsNeverRunAgain() {
        val now = at(2026, 12, 16, 2, 30)
        assertEquals("2026-12-16", SelfTestNightCore.toRun(now, ist, ""))
        assertEquals("2026-12-16", SelfTestNightCore.toRun(now, ist, "2026-12-15"))
        assertNull(SelfTestNightCore.toRun(now, ist, "2026-12-16"))
        assertNull(SelfTestNightCore.interrupted("", ""))
        assertNull(SelfTestNightCore.interrupted("2026-12-16", "2026-12-16"))
        assertEquals("2026-12-16", SelfTestNightCore.interrupted("2026-12-16", "2026-12-15"))
        assertEquals("2026-12-16", SelfTestNightCore.interrupted("2026-12-16", ""))
    }

    @Test fun theNextWakeIsTonightsWindowOrTheNext() {
        // Evening: tomorrow 01:00. Just after midnight: today 01:00.
        assertEquals(at(2026, 12, 17, 1, 0), SelfTestNightCore.nextStart(at(2026, 12, 16, 22, 0), ist, "2026-12-16"))
        assertEquals(at(2026, 12, 16, 1, 0), SelfTestNightCore.nextStart(at(2026, 12, 16, 0, 30), ist, "2026-12-15"))
        // Inside the window, not run yet: now. Already run: tomorrow.
        val two = at(2026, 12, 16, 2, 0)
        assertEquals(two, SelfTestNightCore.nextStart(two, ist, "2026-12-15"))
        assertEquals(at(2026, 12, 17, 1, 0), SelfTestNightCore.nextStart(two, ist, "2026-12-16"))
        // Morning, after a missed window: tomorrow, never late today.
        assertEquals(at(2026, 12, 17, 1, 0), SelfTestNightCore.nextStart(at(2026, 12, 16, 6, 0), ist, "2026-12-15"))
    }

    @Test fun aDstNightStillLandsInsideItsWindow() {
        // London skips 01:00 on 2026-03-29: the wake is the first moment of that night.
        val london = TimeZone.getTimeZone("Europe/London")
        val next = SelfTestNightCore.nextStart(at(2026, 3, 28, 22, 0, london), london, "2026-03-28")
        assertEquals("2026-03-29", SelfTestNightCore.nightOf(next, london))
        // And on the night the clocks go back, the window opens once at 01:00 local.
        val back = SelfTestNightCore.nextStart(at(2026, 10, 24, 22, 0, london), london, "2026-10-24")
        assertEquals("2026-10-25", SelfTestNightCore.nightOf(back, london))
    }

    @Test fun theMorningNoticeWaitsForEight() {
        assertEquals(at(2026, 12, 16, 8, 0), SelfTestNightCore.noticeAt("2026-12-16", ist))
        assertNull(SelfTestNightCore.noticeAt("last night", ist))
        // Tonight's run: this morning at 08:00.
        assertEquals(at(2026, 12, 16, 8, 0), SelfTestNightCore.noticeTime("2026-12-16", at(2026, 12, 16, 2, 10), ist))
        // An older night recorded in the small hours still waits for 08:00, never posts at night.
        assertEquals(at(2026, 12, 16, 8, 0), SelfTestNightCore.noticeTime("2026-12-15", at(2026, 12, 16, 1, 5), ist))
        // Recorded in the day: at once.
        val noon = at(2026, 12, 16, 12, 0)
        assertEquals(noon, SelfTestNightCore.noticeTime("2026-12-15", noon, ist))
        assertEquals(noon, SelfTestNightCore.noticeTime("garbled", noon, ist))
    }

    @Test fun aWakeThatFoundTheScreenOnWaitsBeforeTryingAgain() {
        // SelfTestNight.rearm asks from now + DEFER_MS: later in the window, or the next one.
        val two = at(2026, 12, 16, 2, 0)
        assertEquals(two + SelfTestNightCore.DEFER_MS, SelfTestNightCore.nextStart(two + SelfTestNightCore.DEFER_MS, ist, "2026-12-15"))
        val late = at(2026, 12, 16, 4, 50)
        assertEquals(at(2026, 12, 17, 1, 0), SelfTestNightCore.nextStart(late + SelfTestNightCore.DEFER_MS, ist, "2026-12-15"))
    }

    @Test fun theVolumeStepsDownNeverToOrFromZero() {
        assertEquals(6, SelfTestNightCore.volumeTarget(7, 0, 15))
        assertEquals(14, SelfTestNightCore.volumeTarget(15, 0, 15))
        assertEquals(2, SelfTestNightCore.volumeTarget(1, 0, 15)) // up from the bottom
        assertNull(SelfTestNightCore.volumeTarget(0, 0, 15)) // off: turning it on could be heard
        assertNull(SelfTestNightCore.volumeTarget(1, 0, 1))
        assertEquals(2, SelfTestNightCore.volumeTarget(3, 2, 15)) // never below the stream's own minimum
        assertEquals(3, SelfTestNightCore.volumeTarget(2, 2, 15))
        assertNull(SelfTestNightCore.volumeTarget(16, 0, 15))
    }

    @Test fun everyStepHasAPercentageQuietVolumeLandsOn() {
        for (max in 1..100) {
            for (target in 1..max) {
                val level = SelfTestNightCore.levelFor(target, max)
                assertNotNull("max $max target $target", level)
                // DirectActions.quietVolume's own rounding.
                assertEquals(target, (level!!.coerceIn(0, 100) * max / 100.0).toInt().coerceIn(0, max))
            }
        }
        assertNull(SelfTestNightCore.levelFor(3, 0))
    }

    @Test fun aChangeLeftBehindIsPutBackOnlyWhileItIsStillOurs() {
        val p = SelfTestNightCore.Pending("2026-12-16", before = 7, target = 6, at = 1_000_000L)
        val soon = p.at + 60_000L
        assertEquals(SelfTestNightCore.Restore.PUT_BACK, SelfTestNightCore.restore(p, 6, soon))
        assertEquals(SelfTestNightCore.Restore.ALREADY_BACK, SelfTestNightCore.restore(p, 7, soon))
        // Someone moved it since: theirs now.
        assertEquals(SelfTestNightCore.Restore.LEAVE, SelfTestNightCore.restore(p, 10, soon))
        // Too long ago, or a clock that went backwards: left alone.
        assertEquals(SelfTestNightCore.Restore.LEAVE, SelfTestNightCore.restore(p, 6, p.at + SelfTestNightCore.RESTORE_WITHIN_MS + 1))
        assertEquals(SelfTestNightCore.Restore.LEAVE, SelfTestNightCore.restore(p, 6, p.at - 1))
        assertEquals(p, SelfTestNightCore.Pending.fromJson(p.toJson()))
        assertNull(SelfTestNightCore.Pending.fromJson("{\"night\":\"x\"}"))
        assertNull(SelfTestNightCore.Pending.fromJson(null))
    }

    @Test fun sevenNightsAreKept() {
        val nights = (1..9).map { SelfTestNightCore.fileName("2026-12-%02d".format(it)) }
        val names = nights.shuffled() + listOf(".probe", "night-2026-12-10.json.tmp", "notes.txt")
        assertEquals(nights.reversed().take(7), SelfTestNightCore.kept(names))
        assertEquals(listOf("night-2026-12-02.json", "night-2026-12-01.json"), SelfTestNightCore.pruned(names))
    }

    @Test fun onlyAWellFormedAnswerIsTaken() {
        assertEquals("dumb", SelfTestNightCore.answer("""{"ok":"dumb"}"""))
        assertEquals("", SelfTestNightCore.answer("""{"err":"unknown operation"}"""))
        assertEquals("", SelfTestNightCore.answer(null))
        assertEquals("", SelfTestNightCore.answer("not json"))
        assertNull(SelfTestNightCore.outcome(null))
        assertNull(SelfTestNightCore.outcome("""{"err":"bad arguments"}"""))
        assertNull(SelfTestNightCore.outcome("""{"ok":{"file":{"self_test":{"kind":"other","results":[]}}}}"""))
        val ok = SelfTestNightCore.outcome(
            """{"ok":{"file":{"self_test":{"kind":"self_test","results":[]}},"notice":{"title":"T","text":"X"}}}""",
        )
        assertEquals("T", ok?.noticeTitle)
        assertTrue(ok!!.notice)
        assertFalse(SelfTestNightCore.outcome("""{"ok":{"file":{"self_test":{"kind":"self_test","results":[]}},"notice":null}}""")!!.notice)
        // The bridge's own shape (key order differs between Android's org.json and the JVM's).
        val req = JSONObject(SelfTestNightCore.request("policy.task_model_class", "hi"))
        assertEquals("policy.task_model_class", req.getString("op"))
        assertEquals("""["hi"]""", req.getJSONArray("args").toString())
        assertEquals("1970-01-01T00:00:00.000Z", SelfTestNightCore.isoInstant(0))
        assertEquals("2026-12-16T02:10:05.120Z", SelfTestNightCore.isoInstant(1_797_387_005_120L))
    }

    @Test fun withoutTheCoreTheNightFailsAndNeverPasses() {
        val out = SelfTestNightCore.fallback("JARVIS 3.1.0 (Android API 36)", "2026-12-16T02:10:00.000Z", "2026-12-16")
        val t = out.file.getJSONObject("self_test")
        assertEquals(0, t.getInt("passed"))
        assertEquals(1, t.getInt("failed"))
        assertEquals("overnight", t.getString("trigger"))
        assertEquals("2026-12-16", t.getString("night"))
        val rows = t.getJSONArray("results")
        for (i in 0 until rows.length()) assertFalse(rows.getJSONObject(i).getString("status") == "passed")
        for (key in listOf("runs", "stops", "devices", "battery")) assertEquals(0, out.file.getJSONArray(key).length())
        assertEquals(0, out.file.getJSONObject("checks").length())
        assertTrue(out.notice)
    }

    /** A night's probes as SelfTestNight.run sends them, from what a phone could report. */
    private fun probes(healthy: Boolean): JSONObject {
        val answers = SelfTestNightCore.CORE_QUESTIONS.map { (op, arg) ->
            SelfTestNightCore.answer(RustCore.bridge(SelfTestNightCore.request(op, arg)))
        }
        val readers = JSONArray(SelfTestNightCore.READER_PLANS.map { (plan, ok) ->
            JSONObject().put("plan", JSONObject(plan)).put("expect_ok", ok)
                .put("read", SelfTestNightCore.verdictJson(PlanCore.check(plan)))
        })
        val volume = JSONObject().put("before", 7).put("target", 6).put("set_ok", true).put("read", 6).put("after", 7)
        return JSONObject()
            .put("core_answers", JSONArray(answers))
            .put("storage", healthy)
            .put("readers", readers)
            .put("accessibility", healthy).put("microphone", true)
            .put("battery_exempt", true).put("background_restricted", false)
            .put("wake_word_on", true).put("wake_listening", healthy)
            .put("routes", 2).put("usable_routes", if (healthy) 2 else 0)
            .put("volume", if (healthy) volume else JSONObject.NULL).put("volume_skip", if (healthy) "" else "playing")
            .put("interrupted", false).put("restore", "")
            .put("ms", JSONObject().put("core", 1))
    }

    @Test fun theCoreAnswersTheButtonsQuestionsAndReadsTheKnownPlans() {
        if (!RustCore.available()) {
            assertFalse("the Rust core library didn't load", required)
            return
        }
        val answers = SelfTestNightCore.CORE_QUESTIONS.map { (op, arg) ->
            SelfTestNightCore.answer(RustCore.bridge(SelfTestNightCore.request(op, arg)))
        }
        assertEquals(listOf("dumb", "very-smart"), answers)
        for ((plan, ok) in SelfTestNightCore.READER_PLANS) assertEquals(plan, ok, PlanCore.check(plan).ok)
        // No answer reaches the core as none, never as a refusal it might have expected.
        assertEquals(JSONObject.NULL, SelfTestNightCore.verdictJson(PlanCore.verdict(null)))
    }

    @Test fun theCoreJudgesTheNightOverJni() {
        val build = "JARVIS 3.1.0 (Android API 36)"
        val at = "2026-12-16T02:10:00.000Z"
        if (!RustCore.available()) {
            assertFalse("the Rust core library didn't load", required)
            assertNull(SelfTestNightCore.outcome(RustCore.bridge(SelfTestNightCore.overnightRequest(probes(true), build, at, "2026-12-16"))))
            return
        }
        val good = SelfTestNightCore.outcome(
            RustCore.bridge(SelfTestNightCore.overnightRequest(probes(true), build, at, "2026-12-16")),
        )!!
        val t = good.file.getJSONObject("self_test")
        assertEquals(build, good.file.getString("build_id"))
        assertEquals("overnight", t.getString("trigger"))
        assertEquals(15, t.getJSONArray("results").length())
        assertEquals(listOf(9, 0, 6), listOf(t.getInt("passed"), t.getInt("failed"), t.getInt("skipped")))
        assertFalse(good.notice)

        val bad = SelfTestNightCore.outcome(
            RustCore.bridge(SelfTestNightCore.overnightRequest(probes(false), build, at, "2026-12-16")),
        )!!
        val b = bad.file.getJSONObject("self_test")
        assertEquals(4, b.getInt("failed")) // storage, app control, wake word, keys
        assertTrue(bad.notice)
        assertEquals("Overnight self-test: 4 checks failed", bad.noticeTitle)

        val stopped = JSONObject().put("interrupted", true).put("restore", "failed")
        val s = SelfTestNightCore.outcome(
            RustCore.bridge(SelfTestNightCore.overnightRequest(stopped, build, at, "2026-12-16")),
        )!!.file.getJSONObject("self_test")
        assertEquals(listOf(0, 1, 14), listOf(s.getInt("passed"), s.getInt("failed"), s.getInt("skipped")))
    }
}

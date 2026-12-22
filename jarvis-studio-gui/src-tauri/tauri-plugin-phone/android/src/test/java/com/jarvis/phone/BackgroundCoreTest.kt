package com.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

/**
 * The background turn's pure half (BackgroundCore.kt). The core round trip at the end
 * runs only where the Rust core loads (`-Djava.library.path=<dir of a host build of
 * core_jni.rs> -Djarvis.core.required=true`, as RustCoreTest): it sends the core exactly
 * the JSON BackgroundTurn.kt builds.
 */
class BackgroundCoreTest {
    private val required = System.getProperty("jarvis.core.required") == "true"
    private val utc = TimeZone.getTimeZone("UTC")

    private fun at(y: Int, mo: Int, d: Int, h: Int, mi: Int): Long = Calendar.getInstance(utc).run {
        clear()
        set(y, mo - 1, d, h, mi, 0)
        timeInMillis
    }

    private fun turn(vararg steps: JSONObject) = JSONObject()
        .put("version", 1).put("source", "whatsapp").put("steps", JSONArray(steps.toList()))

    @Test fun requestsAndAnswersHaveTheBridgeShape() {
        val req = JSONObject(BackgroundCore.request("direct", "set a timer for 10 minutes", "whatsapp"))
        assertEquals("background.direct", req.getString("op"))
        assertEquals("set a timer for 10 minutes", req.getJSONArray("args").getString(0))
        // An object goes as JSON, not text.
        val facts = BackgroundCore.claimFacts("telegram", true, "always", false, 9_000, 60_000, true)
        val claim = JSONObject(BackgroundCore.request("claim", facts)).getJSONArray("args").getJSONObject(0)
        assertEquals("telegram", claim.getString("source"))
        assertTrue(claim.getBoolean("answerClosed"))
        assertEquals(9_000L, claim.getLong("sincePollMs"))
        // Negative times (a clock moved back) never reach the core.
        assertEquals(0L, BackgroundCore.claimFacts("pc", false, "off", false, -5, -5, false).getLong("ageMs"))
        assertEquals("answer", BackgroundCore.claimAction("""{"ok":{"action":"answer","why":"asleep"}}"""))
        assertNull(BackgroundCore.claimAction("""{"err":"unknown op"}"""))
        assertNull(BackgroundCore.claimAction(null))
        assertTrue(BackgroundCore.passed("""{"ok":{"ok":true,"reason":"","steps":1}}"""))
        assertFalse(BackgroundCore.passed("""{"ok":{"ok":false,"reason":"bad_step","steps":0}}"""))
        assertFalse(BackgroundCore.passed("not json"))
        assertEquals("It's 2:05 PM." to "done", BackgroundCore.replyOf("""{"ok":{"text":"It's 2:05 PM.","done":true,"code":"done"}}"""))
        assertNull(BackgroundCore.replyOf("""{"ok":{"text":"  ","done":true,"code":"done"}}"""))
    }

    /** A turn that throws goes to the app, which runs the request from the start: once a
     *  step has run, that would do it twice. */
    @Test fun aStepThatBreaksIsAFailedStepNotAFailedTurn() {
        val torch = BackgroundCore.Step.Device("torch_on", "Turning on the torch")
        val alarm = BackgroundCore.Step.Alarm(7, 0, "Setting an alarm")
        val time = BackgroundCore.Step.Time("Telling the time")
        val acts = { s: BackgroundCore.Step -> s !is BackgroundCore.Step.Time }
        val ran = mutableListOf<BackgroundCore.Step>()
        val broke = BackgroundCore.runSteps(
            listOf(torch, alarm, torch, time), acts,
            { s -> ran += s; if (s === alarm) throw IllegalStateException("clock") else BackgroundCore.result("ok") },
            { _, _, _ -> true },
        )
        assertEquals(listOf("ok", "failed", "skipped", "ok"), (0 until 4).map { broke.getJSONObject(it).getString("status") })
        assertEquals(listOf(torch, alarm, time), ran)
        // What the alarm did before it broke isn't known, so its answer doesn't say nothing happened.
        assertEquals("it stopped partway, so check before asking again", broke.getJSONObject(1).getString("detail"))
        assertFalse(broke.toString().contains("clock"))

        // The journal breaking stops what's left, and keeps what was done.
        val unkept = BackgroundCore.runSteps(
            listOf(torch, alarm), acts, { BackgroundCore.result("ok") }, { _, _, _ -> throw IllegalStateException("disk full") },
        )
        assertEquals(listOf("ok", "skipped"), (0 until 2).map { unkept.getJSONObject(it).getString("status") })
    }

    @Test fun stepsAreReadWholeOrNotAtAll() {
        val steps = BackgroundCore.steps(
            turn(
                JSONObject().put("kind", "device").put("action", "dnd_on").put("says", "Turning on Do Not Disturb"),
                JSONObject().put("kind", "timer").put("seconds", 600).put("says", "Setting a timer"),
                JSONObject().put("kind", "reminder").put("text", "call the bank").put("in_minutes", 30).put("says", "Reminding you"),
                JSONObject().put("kind", "answer").put("text", "Sure.").put("says", "Answering"),
            ),
        )
        assertNotNull(steps)
        assertEquals(listOf("device", "timer", "reminder", "answer"), steps!!.map { BackgroundCore.kindOf(it) })
        assertEquals(30, (steps[2] as BackgroundCore.Step.Reminder).inMinutes)
        assertNull(BackgroundCore.steps(turn(JSONObject().put("kind", "call").put("says", "Calling Mom"))))
        assertNull(BackgroundCore.steps(turn(JSONObject().put("kind", "volume").put("level", 400).put("says", "x"))))
        assertNull(BackgroundCore.steps(turn()))
        assertNull(BackgroundCore.steps(null))
    }

    @Test fun aReminderRingsAtItsMomentAndNeverInThePast() {
        val now = at(2026, 12, 17, 14, 0)
        val inHalf = BackgroundCore.Step.Reminder("tea", 30, 0, 0, 0, "")
        assertEquals(now + 30 * 60_000L, BackgroundCore.reminderAt(inHalf, now, utc))
        val tomorrowNine = BackgroundCore.Step.Reminder("bank", null, 1, 9, 0, "")
        assertEquals(at(2026, 12, 18, 9, 0), BackgroundCore.reminderAt(tomorrowNine, now, utc))
        val thisMorning = BackgroundCore.Step.Reminder("late", null, 0, 9, 0, "")
        assertNull(BackgroundCore.reminderAt(thisMorning, now, utc))
        val at = at(2026, 12, 18, 9, 0)
        assertEquals("$at|bank", BackgroundCore.reminderId(at, "bank"))
        assertEquals("2026-12-18" to "09:00", BackgroundCore.agendaDate(at, utc))
    }

    @Test fun theNowLineAndTheDateAreWords() {
        val now = at(2026, 12, 17, 14, 5)
        assertEquals("Thursday 17 December 2026, 2:05 PM", BackgroundCore.nowWords(now, utc, false))
        assertEquals("Thursday 17 December 2026, 14:05", BackgroundCore.nowWords(now, utc, true))
        assertEquals("Thursday, 17 December 2026", BackgroundCore.dayWords(now, utc))
    }

    @Test fun theJournalKeepsKindsNeverWords() {
        val id = BackgroundCore.taskId("whatsapp", "key-1")
        assertEquals(id, BackgroundCore.taskId("whatsapp", "key-1"))
        assertNotEquals(id, BackgroundCore.taskId("telegram", "key-1"))
        assertTrue(id.startsWith("bg-") && id.length == 35)
        val steps = listOf(BackgroundCore.Step.Answer("my secret plans", "Answering"))
        val plan = BackgroundCore.plan("whatsapp", steps)
        assertFalse(plan.contains("secret"))
        val o = JSONObject(plan)
        assertEquals(1, o.getInt("version"))
        assertEquals("answer", o.getJSONArray("steps").getString(0))
        assertEquals("background", JSONObject(BackgroundCore.plan("elsewhere", steps)).getString("source"))
        assertTrue(BackgroundCore.receipt(id, "done").endsWith(":done"))
        assertEquals(64, BackgroundCore.sha256("x").length)
    }

    @Test fun whatJsTakesIsBounded() {
        val r = BackgroundCore.record("whatsapp", "Dad", "x".repeat(5_000), "y".repeat(5_000), "done", 1L, listOf(Triple("2026-12-18", "09:00", "bank")))
        assertEquals(1_000, r.getString("request").length)
        assertEquals(1_500, r.getString("reply").length)
        assertEquals("bank", r.getJSONArray("reminders").getJSONObject(0).getString("text"))
        assertEquals("failed", BackgroundCore.result("failed", "z".repeat(900)).getString("status"))
        assertEquals(300, BackgroundCore.result("failed", "z".repeat(900)).getString("detail").length)
    }

    @Test fun aTurnRoundTripsThroughTheRustCore() {
        if (!RustCore.available()) {
            assertFalse("the Rust core library didn't load", required)
            return
        }
        fun ask(op: String, vararg args: Any?) = RustCore.bridge(BackgroundCore.request(op, *args))
        // The switch is off by default: nothing is answered natively.
        val off = BackgroundCore.claimFacts("whatsapp", false, "always", false, 60_000, 1_000, true)
        assertEquals("notice", BackgroundCore.claimAction(ask("claim", off)))
        val on = BackgroundCore.claimFacts("whatsapp", true, "always", false, 60_000, 1_000, true)
        assertEquals("answer", BackgroundCore.claimAction(ask("claim", on)))
        // A plain command plans without a model, passes the check, and its reply is honest.
        val direct = BackgroundCore.answerObject(ask("direct", "set a timer for 10 minutes", "whatsapp"))
        assertNotNull(direct)
        assertTrue(BackgroundCore.passed(ask("check", direct)))
        val steps = BackgroundCore.steps(direct)!!
        assertEquals("timer", BackgroundCore.kindOf(steps[0]))
        val (sent, code) = BackgroundCore.replyOf(ask("reply", direct, JSONArray().put(BackgroundCore.result("sent"))))!!
        assertTrue(sent.contains("Clock app"))
        assertEquals("done", code)
        val (failed, _) = BackgroundCore.replyOf(ask("reply", direct, JSONArray()))!!
        assertTrue(failed.startsWith("Couldn't"))
        // The planner's prompt and a model's answer that tries to call someone.
        val prompt = BackgroundCore.answerObject(ask("prompt", "whatsapp", "what's the weather", BackgroundCore.facts("Thursday", "Dad")))
        assertTrue(prompt!!.getString("system").isNotEmpty())
        val read = BackgroundCore.answerObject(ask("read", """{"version":1,"source":"whatsapp","steps":[{"kind":"call","says":"Calling"}]}""", "whatsapp"))
        assertNull(read!!.optJSONObject("turn"))
        assertEquals("not_allowed", read.getString("code"))
    }
}

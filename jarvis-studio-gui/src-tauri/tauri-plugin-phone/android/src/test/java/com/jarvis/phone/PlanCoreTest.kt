package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlanCoreTest {
    private fun plan(steps: String) =
        """{"version":2,"strategy":"plan-runner","source":"routine","steps":$steps}"""

    private val bedtime = plan(
        """[{"kind":"device","action":"dnd_on","says":"turn Do Not Disturb on"},""" +
            """{"kind":"volume","level":10,"says":"set the volume to 10%"},""" +
            """{"kind":"call","to":"Mum","app":"phone","says":"call Mum"}]""",
    )

    @Test fun aCompiledPlanIsReadBack() {
        val v = PlanCore.check(bedtime)
        assertTrue(v.ok)
        assertEquals(3, v.steps)
        val steps = PlanCore.steps(bedtime)!!
        assertEquals(PlanCore.Step.Device("dnd_on", "turn Do Not Disturb on"), steps[0])
        assertEquals(PlanCore.Step.Volume(10, "set the volume to 10%"), steps[1])
        assertEquals(PlanCore.Step.Call("Mum", "phone", "call Mum"), steps[2])
    }

    /** The same table as plan.rs `the_reader_refuses_anything_it_does_not_know`, over JNI. */
    @Test fun theCoresReaderRefusesWhatItDoesNotKnow() {
        val cases = listOf(
            "[]" to "bad_steps",
            "\"x\"" to "bad_steps",
            """[{"kind":"device","action":"lock_screen","says":"lock"}]""" to "action_not_allowed",
            """[{"kind":"device","action":"dnd_on","says":"x","extra":1}]""" to "bad_step",
            """[{"kind":"volume","level":101,"says":"loud"}]""" to "bad_level",
            """[{"kind":"volume","level":-1,"says":"x"}]""" to "bad_level",
            """[{"kind":"volume","level":10.5,"says":"x"}]""" to "bad_level",
            """[{"kind":"app","name":"x","says":"x"}]""" to "unknown_kind",
            """[{"kind":"device","action":"dnd_on","says":""}]""" to "bad_says",
            """[{"kind":"device","action":"dnd_on","says":" padded"}]""" to "bad_says",
            """[{"kind":"call","to":"Mum","app":"phone","says":"call Mum"},{"kind":"device","action":"dnd_on","says":"dnd"}]""" to "call_not_last",
            """[{"kind":"call","to":"Mum","app":"telegram","says":"c"}]""" to "bad_app",
            """[{"kind":"call","to":"","app":"phone","says":"c"}]""" to "bad_contact",
            """[{"kind":"call","to":"a\nb","app":"phone","says":"c"}]""" to "bad_contact",
        )
        for ((steps, reason) in cases) assertEquals(steps, reason, PlanCore.check(plan(steps)).reason)
        val seven = (1..7).joinToString(",", "[", "]") { """{"kind":"volume","level":1,"says":"v"}""" }
        assertEquals("bad_steps", PlanCore.check(plan(seven)).reason)
        assertEquals("not_object", PlanCore.check("[]").reason)
        assertEquals("not_object", PlanCore.check("not json").reason)
        val one = """[{"kind":"device","action":"dnd_on","says":"d"}]"""
        assertEquals("bad_version", PlanCore.check(plan(one).replace("\"version\":2", "\"version\":1")).reason)
        assertEquals("bad_version", PlanCore.check(plan(one).replace("\"version\":2", "\"version\":\"2\"")).reason)
        assertEquals("bad_strategy", PlanCore.check(plan(one).replace("plan-runner", "observe-plan-act-verify")).reason)
        assertEquals("bad_keys", PlanCore.check(plan(one).replace("{\"version\"", "{\"note\":\"hi\",\"version\"")).reason)
        assertNull(PlanCore.steps(plan("[]")))
    }

    @Test fun anythingButAVerdictIsARefusal() {
        assertEquals(PlanCore.Verdict(true, "", 3), PlanCore.verdict(org.json.JSONObject("""{"ok":true,"reason":"","steps":3}""")))
        assertEquals(PlanCore.Verdict(false, "bad_keys", 0), PlanCore.verdict(org.json.JSONObject("""{"ok":false,"reason":"bad_keys","steps":0}""")))
        for (answer in listOf(null, org.json.JSONObject.NULL, "yes", true, org.json.JSONObject(), org.json.JSONObject("""{"ok":"true"}"""))) {
            assertEquals(PlanCore.Verdict(false, PlanCore.NO_CORE, 0), PlanCore.verdict(answer))
        }
    }

    @Test fun theJournalGetsCodesNeverWords() {
        val step = org.json.JSONObject(PlanCore.stepCheckpoint(0, true, "ok"))
        assertEquals(5, step.length())
        assertTrue(listOf("version", "kind", "index", "ok", "code").all { step.has(it) })
        assertEquals("plan.step", step.getString("kind"))
        assertEquals("ok", step.getString("code"))
        assertEquals("other", PlanCore.safeCode("Do Not Disturb is on."))
        assertTrue(PlanCore.waitCheckpoint(2, "6f1c2a7e-0000-4000-8000-000000000000").contains("\"kind\":\"plan.wait\""))
        assertTrue(PlanCore.checkCheckpoint().contains("\"core\":\"rust\""))
    }

    @Test fun oneTaskPerRoutinePerDayAndAReceiptTheStoreAccepts() {
        val id = PlanCore.taskId("Bedtime", "2026-12-13")
        assertEquals(id, PlanCore.taskId("Bedtime", "2026-12-13"))
        assertTrue(id != PlanCore.taskId("Bedtime", "2026-12-14"))
        assertTrue(Regex("^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$").matches(id))
        assertTrue(Regex("^aura\\.verify\\.v1:(model|deterministic):[a-f0-9]{64}$").matches(PlanCore.receipt(id, listOf("ok", "ok"))))
    }

    @Test fun aCallThePhoneCouldNotConfirmIsNotToldAsOneThatFailed() {
        val asked = "I asked the phone to call Mum, but couldn't confirm the call started. Check the phone's screen."
        assertEquals(PlanCore.CallEnd("ok", "Bedtime ran", "Called Mum."), PlanCore.callEnd("done", "Bedtime", "Mum", "Calling Mum."))
        assertEquals(PlanCore.CallEnd("unverified", "Bedtime ran, but check the call", asked), PlanCore.callEnd("unverified", "Bedtime", "Mum", asked))
        assertEquals("I couldn't confirm the call to Mum.", PlanCore.callEnd("unverified", "Bedtime", "Mum", "").says)
        assertEquals(
            PlanCore.CallEnd("action_failed", "Bedtime stopped", "The call to Mum didn't go through: No signal."),
            PlanCore.callEnd("failed", "Bedtime", "Mum", "No signal."),
        )
    }

    @Test fun wordsAndTiming() {
        assertEquals("Do Not Disturb is on. Media volume is 10%.", PlanCore.summary(listOf("Do Not Disturb is on.", "Media volume is 10%."), null))
        assertEquals("Do Not Disturb is on. Stopped: no access.", PlanCore.summary(listOf("Do Not Disturb is on."), "Stopped: no access."))
        assertEquals("Nothing ran.", PlanCore.summary(emptyList(), null))
        assertTrue(PlanCore.onTime(0, 1_000))
        assertTrue(PlanCore.onTime(1_000, 1_000))
        assertFalse(PlanCore.onTime(1_001, 1_000))
        assertFalse(PlanCore.onTime(-5, 1_000))
    }
}

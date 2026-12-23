package com.jarvis.phone

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkflowCoreTest {

    private val pkg = "com.google.android.deskclock"
    private fun id(name: String) = "$pkg:id/$name"

    /** A tiny Clock: list → (tap +) picker → (tap OK) label editor. */
    private inner class FakeClock(private val okDuplicated: Boolean = false, var inert: Boolean = false) : OperatorDevice {
        var screen = "home"
        var label = ""
        val actions = mutableListOf<String>()
        /** Looks at the picker so far: a STOP can land in the middle of a wait. */
        var pickerLooks = 0
        /** Times the screen moves on by itself between a look and the tap it leads to, each
         *  running [onMove]; Android then refuses the tap before pressing anything. */
        var moves = 0
        var onMove: () -> Unit = {}
        var refused = 0
        /** What a tap that did reach Android answers, when that isn't "ok". */
        var tapAnswer: OpResult? = null
        /** The picker draws something more once it has settled. */
        var pickerSettled = false
        var okTwice = okDuplicated
        var fabLabel = "Add alarm"
        /** A label beside the text field with the same id, once something is typed (Samsung Clock). */
        var fieldLabel = false
        private var gen = 0L

        override suspend fun observe(): OpObservation {
            gen++
            if (screen == "picker") pickerLooks++
            val nodes = when (screen) {
                "jarvis" -> emptyList()
                "list" -> listOf(OpNode(0, id = id("fab"), description = fabLabel), OpNode(1, id = id("tab_alarm"), description = "Alarm"))
                "picker" -> listOf(OpNode(0, id = id("ok"))) + (if (okTwice) listOf(OpNode(1, id = id("ok"))) else emptyList()) +
                    if (pickerSettled) listOf(OpNode(2, id = id("hours"))) else emptyList()
                "editor" -> listOf(OpNode(0, id = id("edit_label"), description = "Alarm label", editable = true, text = label)) +
                    if (fieldLabel) listOf(OpNode(1, id = id("edit_label"), text = "Alarm name")) else emptyList()
                else -> emptyList()
            }
            return OpObservation(if (screen == "jarvis") "com.jarvis.app" else pkg, nodes, generation = gen)
        }
        override suspend fun screenshot(): String? = null
        override suspend fun openApp(name: String): OpResult { actions += "open:$name"; screen = "list"; return OpResult(true, "opened") }
        override suspend fun tap(target: OpTarget): OpResult {
            if (moves > 0) {
                moves--
                gen++
                onMove()
            }
            if (target.generation != gen) {
                refused++
                return OpResult(false, "The screen changed before the action.", "stale_observation")
            }
            actions += "tap:${target.index}"
            tapAnswer?.let { return it }
            if (!inert) screen = when (screen) { "list" -> "picker"; "picker" -> "editor"; else -> screen }
            return OpResult(true, "tapped")
        }
        override suspend fun longPress(target: OpTarget) = OpResult(true, "")
        override suspend fun doubleTap(target: OpTarget) = OpResult(true, "")
        override suspend fun setText(target: OpTarget, text: String): OpResult { actions += "set:$text"; label = text; return OpResult(true, "") }
        override suspend fun typeText(target: OpTarget, text: String) = OpResult(true, "")
        override suspend fun pressEnter(target: OpTarget) = OpResult(true, "")
        override suspend fun tapXY(x: Int, y: Int, generation: Long, expectedApp: String) = OpResult(true, "")
        override suspend fun drag(fromX: Int, fromY: Int, toX: Int, toY: Int, generation: Long, expectedApp: String) = OpResult(true, "")
        override suspend fun scroll(direction: String) = OpResult(true, "")
        override suspend fun back() = OpResult(true, "")
        override suspend fun home() = OpResult(true, "")
    }

    /** What demonstration.rs compiles from recording this task. */
    private fun workflowJson() = JSONObject(
        """
        {"workflowId":"wf_1","revision":2,
         "app":{"packageName":"$pkg","minVersionCode":1},
         "parameters":[{"name":"alarm_label","type":"text","required":true}],
         "preconditions":[{"kind":"app_foreground","packageName":"$pkg"}],
         "procedure":[
          {"stepId":"s0","action":"open_app","packageName":"$pkg","postconditions":[
            {"kind":"app_foreground","packageName":"$pkg"},
            {"kind":"element_present","selector":{"packageName":"$pkg","resourceId":"${id("fab")}","contentDescription":"Add alarm"}}]},
          {"stepId":"s1","action":"tap","selector":{"packageName":"$pkg","resourceId":"${id("fab")}","contentDescription":"Add alarm"},
           "postconditions":[{"kind":"element_present","selector":{"packageName":"$pkg","resourceId":"${id("ok")}"}}]},
          {"stepId":"s2","action":"tap","selector":{"packageName":"$pkg","resourceId":"${id("ok")}"},
           "postconditions":[{"kind":"structure_changed","scope":"active_window"}]},
          {"stepId":"s3","action":"set_text","selector":{"packageName":"$pkg","resourceId":"${id("edit_label")}"},
           "value":{"parameter":"alarm_label"},
           "postconditions":[{"kind":"element_value","selector":{"packageName":"$pkg","resourceId":"${id("edit_label")}"},"value":{"parameter":"alarm_label"}}]}
         ]}
        """,
    )

    private fun run(
        device: OperatorDevice,
        params: Map<String, String> = mapOf("alarm_label" to "Gym"),
        stop: () -> Boolean = { false },
    ) = runBlocking {
        var clock = 0L
        WorkflowRun(
            device, Workflow.parse(workflowJson()), params, "run_1", 3010001L, "3.1",
            shouldStop = stop, pollMs = 1, resolveTimeoutMs = 20, postTimeoutMs = 20,
            now = { clock++ },
        ).run()
    }

    @Test
    fun aFullReplayProducesAReceiptCountingEveryPostcondition() {
        val clock = FakeClock()
        clock.screen = "jarvis"
        val out = run(clock)
        assertTrue(out.summary, out.ok)
        assertEquals(listOf("open:$pkg", "tap:0", "tap:0", "set:Gym"), clock.actions)
        val r = assertNotNullReceipt(out)
        assertEquals(5, r.getInt("checkedPostconditions"))
        assertEquals(2, r.getInt("workflowRevision"))
        assertEquals("native_accessibility", r.getString("verifier"))
        assertTrue(r.getString("executorId") != r.getString("verifierId"))
        assertTrue(r.getString("proofDigest").matches(Regex("^[a-f0-9]{64}$")))
    }

    @Test
    fun aTapLeftToTheUserIsNeverPressedAndTheResultSaysSo() = runBlocking {
        val json = workflowJson().put("handoff", JSONObject().put("label", "Send"))
        val wf = Workflow.parse(json)
        assertEquals("Send", wf.handoffLabel)
        val clock = FakeClock()
        clock.screen = "jarvis"
        var t = 0L
        val out = WorkflowRun(
            clock, wf, mapOf("alarm_label" to "Gym"), "run_1", 3010001L, "3.1",
            pollMs = 1, resolveTimeoutMs = 20, postTimeoutMs = 20, now = { t++ },
        ).run()
        assertTrue(out.summary, out.ok)
        // Exactly the recorded steps: nothing after the last one.
        assertEquals(listOf("open:$pkg", "tap:0", "tap:0", "set:Gym"), clock.actions)
        assertTrue(out.summary, out.summary.contains("“Send” is left for you to press; nothing was sent."))
        assertEquals("", Workflow.parse(workflowJson()).handoffLabel)
    }

    private fun assertNotNullReceipt(out: WfOutcome): JSONObject {
        assertNotNull(out.receipt)
        return out.receipt!!
    }

    @Test
    fun anAmbiguousSelectorIsDriftAndNothingIsTapped() {
        val clock = FakeClock(okDuplicated = true)
        val out = run(clock)
        assertFalse(out.ok)
        assertEquals("drift", out.kind)
        assertEquals("selector_ambiguous", out.driftReason)
        assertNull(out.receipt)
        assertEquals(listOf("open:$pkg", "tap:0"), clock.actions) // the OK tap never happened
    }

    /** Live 2026-12-23: Samsung Clock's alarm name has a label with the field's own id. */
    @Test
    fun aLabelSharingTheFieldsIdDoesNotMakeTypingAmbiguous() {
        val clock = FakeClock()
        clock.fieldLabel = true
        val out = run(clock)
        assertTrue(out.summary, out.ok)
        assertEquals("set:Gym", clock.actions.last())
    }

    @Test
    fun anActionWithoutItsResultFailsThePostcondition() {
        val out = run(FakeClock(inert = true))
        assertEquals("postcondition_failed", out.kind)
        assertTrue(out.summary, out.summary.contains("never appeared"))
        assertNull(out.receipt)
    }

    @Test
    fun aMissingParameterFailsBeforeTouchingTheApp() {
        val clock = FakeClock()
        val out = run(clock, params = emptyMap())
        assertEquals("execution_failed", out.kind)
        assertTrue(clock.actions.isEmpty())
    }

    @Test
    fun stopEndsTheRunAsCancelled() {
        val out = run(FakeClock(), stop = { true })
        assertEquals("cancelled", out.kind)
    }

    /** A STOP recorded as drift or a failed step would switch the playbook off. */
    @Test
    fun stopDuringAWaitIsNotTheAppsFault() {
        val unclear = FakeClock(okDuplicated = true)
        // The first look checks the step before, the second starts this one: the third is the wait.
        val looking = run(unclear, stop = { unclear.pickerLooks >= 3 })
        assertEquals("cancelled", looking.kind)
        assertEquals("", looking.driftReason)
        assertEquals(listOf("open:$pkg", "tap:0"), unclear.actions)

        val stuck = FakeClock(inert = true)
        assertEquals("cancelled", run(stuck, stop = { "tap:0" in stuck.actions }).kind)
    }

    /** A cloud run: STOP landed while a tap was under way, and the run was kept as a failure. */
    @Test
    fun stopDuringATapIsNotAFailedStep() {
        val clock = FakeClock().apply { tapAnswer = OpResult(false, "Action cancelled by STOP.", "cancelled") }
        val out = run(clock, stop = { "tap:0" in clock.actions })
        assertEquals("cancelled", out.kind)
        assertEquals(listOf("open:$pkg", "tap:0"), clock.actions)
    }

    /** A cloud run: the app was still drawing itself when the replay went to tap Search, and
     *  one refusal ended the whole playbook. */
    @Test
    fun aTapRefusedBecauseTheScreenMovedLooksAgainAndPressesOnce() {
        val clock = FakeClock().apply { moves = 2 }
        val out = run(clock)
        assertTrue(out.summary, out.ok)
        assertEquals(2, clock.refused)
        assertEquals(listOf("open:$pkg", "tap:0", "tap:0", "set:Gym"), clock.actions)
        assertNotNullReceipt(out)
    }

    @Test
    fun aScreenThatNeverSettlesEndsTheTries() {
        val clock = FakeClock().apply { moves = 50 }
        val out = run(clock)
        assertEquals("execution_failed", out.kind)
        assertTrue(out.summary, out.summary.contains("The screen changed before the action"))
        assertEquals(1 + OperatorLoop.STALE_RETRIES, clock.refused)
        assertEquals(listOf("open:$pkg"), clock.actions)
    }

    @Test
    fun onlyARefusalFromBeforeThePressIsTriedAgain() {
        for (code in listOf("native_timeout", "cancelled", "gesture_timeout", "action_failed", "device_locked", "something_new")) {
            val clock = FakeClock().apply { tapAnswer = OpResult(false, "No answer.", code) }
            assertEquals(code, "execution_failed", run(clock).kind)
            assertEquals(code, listOf("open:$pkg", "tap:0"), clock.actions)
        }
    }

    @Test
    fun theSecondLookAsksEverythingAgain() {
        // Two controls answer to the name once the screen has settled: neither is pressed.
        val twice = FakeClock()
        twice.onMove = { twice.okTwice = true }
        val unclear = run(twice, stop = { if (twice.screen == "picker" && twice.refused == 0) twice.moves = 1; false })
        assertEquals("selector_ambiguous", unclear.driftReason)
        assertEquals(listOf("open:$pkg", "tap:0"), twice.actions)

        // A renamed button, found by its id, that says something else by the second look.
        val pays = FakeClock().apply { fabLabel = "New alarm"; moves = 1 }
        pays.onMove = { pays.fabLabel = "Pay now" }
        val refused = run(pays)
        assertTrue(refused.summary, refused.summary.contains("could send, pay or change something"))
        assertEquals(listOf("open:$pkg"), pays.actions)

        val stopped = FakeClock().apply { moves = 1 }
        assertEquals("cancelled", run(stopped, stop = { stopped.refused > 0 }).kind)
        assertEquals(listOf("open:$pkg"), stopped.actions)
    }

    /** The screen finishing its own drawing isn't what the tap did. */
    @Test
    fun aTapIsJudgedFromTheScreenItWasPressedOn() {
        val clock = FakeClock()
        clock.onMove = { clock.pickerSettled = true }
        val out = run(clock, stop = {
            if (clock.screen == "picker" && clock.refused == 0) {
                clock.moves = 1
                clock.inert = true
            }
            false
        })
        assertEquals(1, clock.refused)
        assertEquals(out.summary, "postcondition_failed", out.kind)
        assertTrue(out.summary, out.summary.contains("the screen didn't change"))
    }

    @Test
    fun parseRefusesWhatItCannotRun() {
        val bad = workflowJson()
        bad.getJSONArray("procedure").getJSONObject(1).put("action", "read_element")
        assertTrue(runCatching { Workflow.parse(bad) }.isFailure)
        val other = workflowJson()
        other.getJSONArray("procedure").getJSONObject(1).getJSONObject("selector").put("packageName", "evil.app")
        assertTrue(runCatching { Workflow.parse(other) }.isFailure)
        val noPost = workflowJson()
        noPost.getJSONArray("procedure").getJSONObject(1).remove("postconditions")
        assertTrue(runCatching { Workflow.parse(noPost) }.isFailure)
    }

    @Test
    fun structureIgnoresTextButSeesState() {
        val a = OpObservation(pkg, listOf(OpNode(0, id = "x", text = "7:00", checked = false)))
        val b = OpObservation(pkg, listOf(OpNode(0, id = "x", text = "7:01", checked = false)))
        val c = OpObservation(pkg, listOf(OpNode(0, id = "x", text = "7:00", checked = true)))
        assertEquals(WorkflowRun.structureDigest(a), WorkflowRun.structureDigest(b))
        assertTrue(WorkflowRun.structureDigest(a) != WorkflowRun.structureDigest(c))
    }
}

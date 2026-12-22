package com.jarvis.phone

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** F6: the forward operator trace (OperatorTrace.kt) and the text-row selector a trace
 *  compiles to, replayed by WorkflowCore.kt. */
class OperatorTraceTest {

    private val app = "com.example.chat"
    private fun id(name: String) = "$app:id/$name"

    /** A chat app: inbox (search box) → results (rows named by the contact) → a thread. */
    private class FakeChat(val pkg: String) : OperatorDevice {
        var screen = "inbox"
        var query = ""
        var gen = 0L
        val actions = mutableListOf<String>()
        var rows = listOf("Mom", "Dad")
        var failTaps = false

        override suspend fun observe(): OpObservation {
            gen++
            val nodes = when (screen) {
                "inbox" -> listOf(
                    OpNode(0, id = "$pkg:id/search_box", description = "Search", editable = true, text = query, windowId = 3),
                    OpNode(1, id = "$pkg:id/preview", description = "Mom: see you at 7 tonight", windowId = 3),
                    OpNode(2, id = "$pkg:id/pin", description = "PIN", password = true, editable = true, windowId = 3),
                    OpNode(3, id = "com.android.systemui:id/clock", description = "Clock", windowId = 9),
                )
                "results" -> rows.mapIndexed { i, name ->
                    OpNode(i, text = name, id = "$pkg:id/contact_name", clickable = true, windowId = 3)
                } + OpNode(rows.size, id = "$pkg:id/search_box", description = "Search", editable = true, text = query, windowId = 3)
                "thread" -> listOf(OpNode(0, id = "$pkg:id/composer", description = "Message", editable = true, windowId = 3))
                else -> emptyList()
            }
            return OpObservation(pkg, nodes, generation = gen, windowId = 3)
        }
        override suspend fun screenshot(): String? = null
        override suspend fun openApp(name: String): OpResult { actions += "open:$name"; screen = "inbox"; return OpResult(true, "") }
        override suspend fun tap(target: OpTarget): OpResult {
            if (failTaps) return OpResult(false, "no", "stale_target")
            actions += "tap:${target.index}"
            if (screen == "results") screen = "thread"
            return OpResult(true, "")
        }
        override suspend fun longPress(target: OpTarget) = OpResult(true, "")
        override suspend fun doubleTap(target: OpTarget) = OpResult(true, "")
        override suspend fun setText(target: OpTarget, text: String): OpResult {
            actions += "set:$text"; query = text; return OpResult(true, "")
        }
        override suspend fun typeText(target: OpTarget, text: String): OpResult {
            actions += "type:$text"; query += text; return OpResult(true, "")
        }
        override suspend fun pressEnter(target: OpTarget): OpResult {
            actions += "enter:${target.index}"; if (screen == "inbox") screen = "results"; return OpResult(true, "")
        }
        override suspend fun tapXY(x: Int, y: Int, generation: Long, expectedApp: String) = OpResult(true, "")
        override suspend fun drag(fromX: Int, fromY: Int, toX: Int, toY: Int, generation: Long, expectedApp: String) =
            OpResult(true, "")
        override suspend fun scroll(direction: String) = OpResult(true, "")
        override suspend fun back(): OpResult { actions += "back"; return OpResult(true, "") }
        override suspend fun home() = OpResult(true, "")
    }

    private fun target(obs: OpObservation, index: Int) =
        OpTarget(index, obs.generation, 3, obs.app, obs.nodes.first { it.index == index }.selector)

    /** What the operator does for "open my chat with Mom": search, Enter, tap the row. */
    private fun traceMomChat(goal: String = "open my chat with Mom", typed: String = "Mom"): Pair<JSONObject?, FakeChat> = runBlocking {
        val chat = FakeChat(app)
        val trace = OperatorTrace(goal, "com.jarvis.app")
        val dev = TracingDevice(chat, trace)
        trace.risk = "R0"
        dev.openApp("Chat")
        var obs = dev.observe()
        trace.risk = "R1"
        dev.setText(target(obs, 0), typed)
        obs = dev.observe()
        dev.pressEnter(target(obs, 0))
        obs = dev.observe()
        dev.tap(target(obs, obs.nodes.first { it.text == "Mom" }.index))
        dev.observe()
        trace.finish() to chat
    }

    @Test
    fun aTraceKeepsControlsAndNeverWhatWasTypedOrShown() {
        val (rec, _) = traceMomChat()
        assertNotNull(rec)
        rec!!
        assertEquals("trace", rec.getString("source"))
        assertEquals(app, rec.getString("package"))
        val events = rec.getJSONArray("events")
        assertEquals(listOf("open_app", "set_text", "press_enter", "tap"), (0 until events.length()).map { events.getJSONObject(it).getString("kind") })
        assertEquals(app, events.getJSONObject(0).getString("package"))
        assertEquals("R0", events.getJSONObject(0).getString("risk"))
        assertEquals("R1", events.getJSONObject(1).getString("risk"))
        val text = rec.toString()
        // Never the typed text, a message preview, the status bar or the password field's anchor.
        assertFalse(text, text.contains("see you"))
        assertFalse(text, text.contains("systemui"))
        assertFalse(text, text.contains("PIN"))
        assertFalse(text, text.contains("\"Mom\""))
        assertTrue(text, text.contains(id("search_box")))
    }

    @Test
    fun aTappedRowThatSaysWhatTheTaskTypedIsATypedReference() {
        val (rec, _) = traceMomChat()
        val tap = rec!!.getJSONArray("events").getJSONObject(3)
        val ref = tap.getJSONObject("textRef")
        assertEquals("typed", ref.getString("source"))
        assertEquals(1, ref.getInt("event")) // the set_text step
        assertEquals(id("contact_name"), ref.getString("resourceId"))
        assertEquals(1, ref.getInt("count"))
    }

    @Test
    fun aRowThatSaysAPhraseOfTheGoalIsAGoalReference() = runBlocking {
        val chat = FakeChat(app).apply { screen = "results"; rows = listOf("Anaya Rao", "Mom") }
        val trace = OperatorTrace("call Anaya Rao", "com.jarvis.app")
        val dev = TracingDevice(chat, trace)
        val obs = dev.observe()
        dev.tap(target(obs, 0))
        val ref = trace.finish()!!.getJSONArray("events").getJSONObject(0).getJSONObject("textRef")
        assertEquals("goal", ref.getString("source"))
        assertFalse(ref.has("event"))
        assertEquals(1, ref.getInt("count"))
    }

    @Test
    fun goalSlotsSayWhereEachValueSitsInTheGoalAndNeverItsWords() {
        val (rec, _) = traceMomChat(goal = "Open my chat with Mom please")
        val slots = rec!!.getJSONArray("goalSlots")
        assertEquals(1, slots.length())
        val s = slots.getJSONObject(0)
        assertEquals("typed", s.getString("source"))
        assertEquals(1, s.getInt("event"))
        assertEquals(4, s.getInt("from"))
        assertEquals(5, s.getInt("to"))
        assertFalse(slots.toString().contains("Mom", ignoreCase = true))
        // A value said twice in the goal can't be placed, so it has no slot.
        val (twice, _) = traceMomChat(goal = "mom said open my chat with mom")
        assertEquals(0, twice!!.getJSONArray("goalSlots").length())
    }

    @Test
    fun aGoalPhraseARowMatchedHasASlotToo() = runBlocking {
        val chat = FakeChat(app).apply { screen = "results"; rows = listOf("Anaya Rao", "Mom") }
        val trace = OperatorTrace("call Anaya Rao now", "com.jarvis.app")
        val dev = TracingDevice(chat, trace)
        val obs = dev.observe()
        dev.tap(target(obs, 0))
        val s = trace.finish()!!.getJSONArray("goalSlots").getJSONObject(0)
        assertEquals("goal", s.getString("source"))
        assertEquals(0, s.getInt("event"))
        assertEquals(1, s.getInt("from"))
        assertEquals(3, s.getInt("to"))
    }

    @Test
    fun aRowWhoseWordsAreNeitherTypedNorInTheGoalHasNoReference() = runBlocking {
        val chat = FakeChat(app).apply { screen = "results" }
        val trace = OperatorTrace("open the first chat", "com.jarvis.app")
        val dev = TracingDevice(chat, trace)
        val obs = dev.observe()
        dev.tap(target(obs, 1)) // "Dad"
        assertFalse(trace.finish()!!.getJSONArray("events").getJSONObject(0).has("textRef"))
    }

    @Test
    fun typingIntoAFieldThatHadTextIsTypeMore() = runBlocking {
        val chat = FakeChat(app).apply { query = "Mo" }
        val trace = OperatorTrace("find Mom", "com.jarvis.app")
        val dev = TracingDevice(chat, trace)
        val obs = dev.observe()
        dev.typeText(target(obs, 0), "m")
        assertEquals("type_more", trace.finish()!!.getJSONArray("events").getJSONObject(0).getString("kind"))
    }

    @Test
    fun aRefusedActionIsNotRecorded() = runBlocking {
        val chat = FakeChat(app).apply { screen = "results"; failTaps = true }
        val trace = OperatorTrace("call Mom", "com.jarvis.app")
        val dev = TracingDevice(chat, trace)
        val obs = dev.observe()
        dev.tap(target(obs, 0))
        assertEquals(0, trace.size)
        assertNull(trace.finish())
    }

    @Test
    fun jarvisItselfIsNeverTraced() = runBlocking {
        val trace = OperatorTrace("anything", app) // the traced app is JARVIS's own package here
        val dev = TracingDevice(FakeChat(app).apply { screen = "results" }, trace)
        val obs = dev.observe()
        dev.tap(target(obs, 0))
        dev.back()
        assertEquals(0, trace.size)
        assertNull(trace.finish())
    }

    @Test
    fun aDescriptionIsKeptOnlyWhenItReadsLikeAControlsName() {
        val obs = OpObservation(
            app,
            listOf(
                OpNode(0, description = "Search", windowId = 3),
                OpNode(1, description = "Missed call from Priya at 9 pm", windowId = 3),
                OpNode(2, description = "Order 4471", windowId = 3),
                OpNode(3, id = "com.other.app:id/thing", windowId = 3),
                OpNode(4, id = id("send"), password = true, windowId = 3),
            ),
            generation = 1, windowId = 3,
        )
        val trace = OperatorTrace("x")
        trace.seen(obs)
        trace.global("back")
        val before = trace.finish()!!.getJSONArray("events").getJSONObject(0).getJSONArray("before")
        assertEquals(1, before.length())
        assertEquals("Search", before.getJSONObject(0).getString("contentDescription"))
    }

    @Test
    fun aTraceStopsGrowingAtItsLimit() = runBlocking {
        val trace = OperatorTrace("scroll a lot")
        val dev = TracingDevice(FakeChat(app), trace)
        dev.observe()
        repeat(OperatorTrace.MAX_EVENTS + 5) { dev.back() }
        val rec = trace.finish()!!
        assertEquals(OperatorTrace.MAX_EVENTS, rec.getJSONArray("events").length())
        assertTrue(rec.getBoolean("truncated"))
    }

    @Test
    fun wordsAreComparedTheWayAPersonReadsThem() {
        assertEquals("mom", wordsKey("  MOM! "))
        assertEquals("अनाया राव", wordsKey("अनाया  राव"))
        assertTrue(textMatches(OpNode(0, text = "Mom."), "mom"))
        assertFalse(textMatches(OpNode(0, text = "Mom", editable = true), "mom"))
        assertFalse(textMatches(OpNode(0, text = "Mom"), ""))
    }

    // ── Replaying what a trace compiles to ──

    /** What demonstration.rs compiles from [traceMomChat]. */
    private fun workflow(enterOn: String = "search_box", textOnCondition: Boolean = false) = JSONObject(
        """
        {"workflowId":"wf_t","revision":1,
         "app":{"packageName":"$app","minVersionCode":1},
         "parameters":[{"name":"contact","type":"text","required":true}],
         "preconditions":[{"kind":"app_foreground","packageName":"$app"}],
         "procedure":[
          {"stepId":"s0","action":"set_text","selector":{"packageName":"$app","resourceId":"${id("search_box")}"},
           "value":{"parameter":"contact"},
           "postconditions":[{"kind":"element_value","selector":{"packageName":"$app","resourceId":"${id("search_box")}"},"value":{"parameter":"contact"}}]},
          {"stepId":"s1","action":"press_enter","selector":{"packageName":"$app","resourceId":"${id(enterOn)}"},
           "postconditions":[{"kind":"element_present","selector":{"packageName":"$app","resourceId":"${id("contact_name")}"
             ${if (textOnCondition) ""","textEquals":{"parameter":"contact"}""" else ""}}}]},
          {"stepId":"s2","action":"tap","selector":{"packageName":"$app","resourceId":"${id("contact_name")}","textEquals":{"parameter":"contact"}},
           "postconditions":[{"kind":"element_present","selector":{"packageName":"$app","resourceId":"${id("composer")}"}}]}
         ]}
        """,
    )

    private fun replay(chat: FakeChat, contact: String) = runBlocking {
        var clock = 0L
        WorkflowRun(
            chat, Workflow.parse(workflow()), mapOf("contact" to contact), "run_t", 1L, "1",
            shouldStop = { false }, pollMs = 1, resolveTimeoutMs = 20, postTimeoutMs = 20,
            now = { clock++ },
        ).run()
    }

    @Test
    fun aReplayTapsTheRowThatSaysTheParameter() {
        val chat = FakeChat(app).apply { rows = listOf("Dad", "Mom") }
        val out = replay(chat, "Dad")
        assertTrue(out.summary, out.ok)
        assertEquals(listOf("set:Dad", "enter:0", "tap:0"), chat.actions)
    }

    @Test
    fun aReplayWithADifferentValueTapsADifferentRow() {
        val chat = FakeChat(app).apply { rows = listOf("Dad", "Mom") }
        val out = replay(chat, "mom")
        assertTrue(out.summary, out.ok)
        assertEquals("tap:1", chat.actions.last())
    }

    @Test
    fun noRowSayingTheValueIsNotFoundAndTwoAreDriftAndNothingIsTapped() {
        val missing = FakeChat(app).apply { rows = listOf("Dad") }
        val out = replay(missing, "Mom")
        assertEquals("not_found", out.kind)
        assertFalse(missing.actions.any { it.startsWith("tap") })

        val twice = FakeChat(app).apply { rows = listOf("Mom", "Mom") }
        val out2 = replay(twice, "Mom")
        assertEquals("drift", out2.kind)
        assertEquals("selector_ambiguous", out2.driftReason)
        assertFalse(twice.actions.any { it.startsWith("tap") })
    }

    @Test
    fun aRowWhoseWordsCouldSendOrPayIsRefused() {
        val chat = FakeChat(app).apply { rows = listOf("Delete account", "Mom") }
        val out = replay(chat, "Delete account")
        assertEquals("execution_failed", out.kind)
        assertTrue(out.summary, out.summary.contains("won't touch"))
        assertFalse(chat.actions.any { it.startsWith("tap") })
    }

    @Test
    fun enterIsOnlyLearnableInASearchField() {
        Workflow.parse(workflow())
        val refused = runCatching { Workflow.parse(workflow(enterOn = "composer")) }
        assertTrue(refused.isFailure)
    }

    @Test
    fun aTextSelectorOnlyNamesARowToActOn() {
        val refused = runCatching { Workflow.parse(workflow(textOnCondition = true)) }
        assertTrue(refused.isFailure)
        val noId = JSONObject(workflow().toString().replace(""""resourceId":"${id("contact_name")}","textEquals"""", """"textEquals""""))
        assertTrue(runCatching { Workflow.parse(noId) }.isFailure)
    }
}

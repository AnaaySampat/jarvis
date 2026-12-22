package com.jarvis.phone

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** App Atlas on the phone: the step JARVIS asks about first (brink), and repairs. */
class WorkflowAtlasTest {
    private val pkg = "com.example.chat"
    private fun id(name: String) = "$pkg:id/$name"

    /** A chat: type into the box, press Send, a bubble appears. */
    private inner class FakeChat(
        var sendId: String = id("send"),
        var sendDesc: String = "Send",
        val inert: Boolean = false,
        /** Open on a list of chats first; tapping one names it in the chat's header. */
        val withList: Boolean = false,
        /** The list shows only the names that hold what's in its search box. */
        val searchable: Boolean = false,
        val rowId: String = id("row"),
    ) : OperatorDevice {
        var screen = "jarvis"
        var typed = ""
        var header = ""
        /** A name inside a message, below the header: a reply that quotes someone. */
        var quoted = ""
        val actions = mutableListOf<String>()
        /** What the next presses of Send answer instead of pressing; [onRefusal] runs with each. */
        val refusals = ArrayDeque<OpResult>()
        var onRefusal: () -> Unit = {}
        private var gen = 0L

        override suspend fun observe(): OpObservation {
            gen++
            val nodes = when (screen) {
                "chat" -> listOf(
                    OpNode(0, id = id("entry"), description = "Message", editable = true, text = typed),
                    OpNode(1, id = sendId, description = sendDesc),
                ) + listOf(
                    OpNode(3, id = id("quoted_title"), text = quoted, bounds = OpBounds(0, 900, 200, 40)),
                    OpNode(2, id = id("header"), text = header, bounds = OpBounds(0, 40, 200, 40)),
                ).filter { it.text.isNotEmpty() }
                "list" -> listOf(OpNode(2, id = id("search_input"), editable = true, text = typed)) + listOf(
                    OpNode(0, id = rowId, text = "Dad", clickable = true),
                    OpNode(1, id = rowId, text = "Mom", clickable = true),
                ).filter { !searchable || it.text.contains(typed, ignoreCase = true) }
                "sent" -> listOf(OpNode(0, id = id("bubble"), description = "Sent message"))
                else -> emptyList()
            }
            return OpObservation(if (screen == "jarvis") "com.jarvis.app" else pkg, nodes, generation = gen)
        }
        override suspend fun screenshot(): String? = null
        override suspend fun openApp(name: String): OpResult {
            actions += "open"
            screen = if (withList) "list" else "chat"
            return OpResult(true, "opened")
        }
        override suspend fun tap(target: OpTarget): OpResult {
            if (screen == "list") {
                header = listOf("Dad", "Mom")[target.index]
                actions += "row:$header"
                screen = "chat"
                return OpResult(true, "tapped")
            }
            refusals.removeFirstOrNull()?.let {
                actions += "refused:${it.code}"
                onRefusal()
                return it
            }
            actions += "tap:${target.index}"
            if (screen == "chat" && target.index == 1 && !inert) screen = "sent"
            return OpResult(true, "tapped")
        }
        override suspend fun longPress(target: OpTarget) = OpResult(true, "")
        override suspend fun doubleTap(target: OpTarget) = OpResult(true, "")
        override suspend fun setText(target: OpTarget, text: String): OpResult { actions += "set:$text"; typed = text; return OpResult(true, "") }
        override suspend fun typeText(target: OpTarget, text: String) = OpResult(true, "")
        override suspend fun pressEnter(target: OpTarget) = OpResult(true, "")
        override suspend fun tapXY(x: Int, y: Int, generation: Long, expectedApp: String) = OpResult(true, "")
        override suspend fun drag(fromX: Int, fromY: Int, toX: Int, toY: Int, generation: Long, expectedApp: String) = OpResult(true, "")
        override suspend fun scroll(direction: String) = OpResult(true, "")
        override suspend fun back() = OpResult(true, "")
        override suspend fun home() = OpResult(true, "")
    }

    private fun json(app: String = pkg, sendId: String = id("send"), sendDesc: String = "Send") = JSONObject(
        """
        {"workflowId":"wf_chat","revision":1,
         "app":{"packageName":"$app","minVersionCode":1},
         "parameters":[{"name":"message","type":"text","required":true}],
         "preconditions":[],
         "procedure":[
          {"stepId":"s0","action":"open_app","packageName":"$app","postconditions":[{"kind":"app_foreground","packageName":"$app"}]},
          {"stepId":"s1","action":"set_text","selector":{"packageName":"$app","resourceId":"${id("entry")}","contentDescription":"Message"},
           "value":{"parameter":"message"},
           "postconditions":[{"kind":"element_value","selector":{"packageName":"$app","resourceId":"${id("entry")}"},"value":{"parameter":"message"}}]}
         ],
         "brink":{"label":"Send","selector":{"packageName":"$app","resourceId":"$sendId","contentDescription":"$sendDesc"},
          "postconditions":[{"kind":"element_present","selector":{"packageName":"$app","resourceId":"${id("bubble")}"}}]}}
        """,
    )

    private fun run(
        device: OperatorDevice,
        wf: Workflow = Workflow.parse(json()),
        approve: (suspend (String) -> OperatorAnswer)? = null,
        repair: (suspend (WfStep, String) -> WfSelector?)? = null,
        params: Map<String, String> = mapOf("message" to "running late"),
        stop: () -> Boolean = { false },
    ) = runBlocking {
        var t = 0L
        WorkflowRun(
            device, wf, params, "run_1", 1L, "1", shouldStop = stop,
            pollMs = 1, resolveTimeoutMs = 20, postTimeoutMs = 20, now = { t++ },
            approve = approve, repair = repair, appLabel = "Chat",
        ).run()
    }

    @Test
    fun sendIsPressedOnlyAfterYourYesAndTheResultIsReadBack() {
        val chat = FakeChat()
        var asked = ""
        val out = run(chat, approve = { asked = it; OperatorAnswer.Picked("yes") })
        assertTrue(out.summary, out.ok)
        assertEquals("pressed", out.brink)
        assertEquals("press “Send” in Chat: “running late”", asked)
        assertEquals(listOf("open", "set:running late", "tap:1"), chat.actions)
    }

    @Test
    fun noOrNoAnswerLeavesTheScreenAsItIs() {
        for ((answer, kind) in listOf(OperatorAnswer.Declined to "declined", OperatorAnswer.NoAnswer to "no_answer")) {
            val chat = FakeChat()
            val out = run(chat, approve = { answer })
            assertEquals(kind, out.brink)
            assertTrue(out.summary, out.summary.contains("nothing was sent"))
            assertEquals(listOf("open", "set:running late"), chat.actions)
        }
    }

    @Test
    fun anotherChatAfterTheOkIsNeverSentTo() {
        val chat = FakeChat()
        // While the user unlocked and said yes, the phone landed in another chat: its box is empty.
        val out = run(chat, approve = { chat.typed = ""; OperatorAnswer.Picked("yes") })
        assertEquals("changed", out.brink)
        assertFalse(chat.actions.contains("tap:1"))
        assertTrue(out.summary, out.summary.contains("Nothing was sent"))
    }

    @Test
    fun aPressWhoseResultIsNotSeenIsNotASuccess() {
        val chat = FakeChat(inert = true)
        val out = run(chat, approve = { OperatorAnswer.Picked("yes") })
        assertTrue(chat.actions.contains("tap:1"))
        assertFalse(out.ok)
        assertEquals("brink_unverified", out.kind)
        assertNull(out.receipt)
    }

    private val stale = OpResult(false, "The screen changed before the action.", "stale_observation")
    private val yes: suspend (String) -> OperatorAnswer = { OperatorAnswer.Picked("yes") }

    @Test
    fun aScreenStillSettlingAfterYourYesIsLookedAtAgainAndSendIsPressedOnce() {
        val chat = FakeChat().apply { refusals += listOf(stale, stale) }
        val out = run(chat, approve = yes)
        assertEquals(out.summary, "pressed", out.brink)
        assertEquals(
            listOf("open", "set:running late", "refused:stale_observation", "refused:stale_observation", "tap:1"),
            chat.actions,
        )
    }

    @Test
    fun anotherChatOrDraftWhileTheScreenSettlesIsNeverSentTo() {
        val params = mapOf("contact" to "Dad", "message" to "running late")
        for (change in listOf("recipient", "draft", "app")) {
            val chat = FakeChat(withList = true).apply {
                refusals += stale
                onRefusal = {
                    when (change) {
                        "recipient" -> header = "Mom"
                        "draft" -> typed = "other words"
                        else -> screen = "jarvis"
                    }
                }
            }
            val out = run(chat, Workflow.parse(contactJson()), approve = yes, params = params)
            assertTrue("$change: ${out.brink}", out.brink == if (change == "app") "gone" else "changed")
            assertFalse(change, chat.actions.contains("tap:1"))
        }
    }

    @Test
    fun aScreenThatNeverSettlesEndsTheTriesAndSaysNothingWasSent() {
        val chat = FakeChat().apply { repeat(50) { refusals += stale } }
        val out = run(chat, approve = yes)
        assertEquals("brink_failed", out.kind)
        assertEquals(4, chat.actions.count { it.startsWith("refused") })
        assertTrue(out.summary, out.summary.endsWith("I couldn't press “Send”: The screen changed before the action. Nothing was sent."))
    }

    @Test
    fun stopWhileTheScreenSettlesPressesNothing() {
        val chat = FakeChat().apply { refusals += stale }
        val out = run(chat, approve = yes, stop = { chat.actions.lastOrNull() == "refused:stale_observation" })
        assertEquals("cancelled", out.kind)
        assertFalse(chat.actions.contains("tap:1"))
    }

    @Test
    fun onlyAStaleScreenIsTriedAgain() {
        for (code in listOf("action_failed", "device_locked", "target_disabled", "service_off")) {
            val chat = FakeChat().apply { refusals += OpResult(false, "No.", code) }
            val out = run(chat, approve = yes)
            assertEquals(code, "brink_failed", out.kind)
            assertEquals(listOf("open", "set:running late", "refused:$code"), chat.actions)
        }
    }

    @Test
    fun aPressThatMayHaveLandedIsNeverRepeatedNorCalledUnsent() {
        // STOP right after Android took the click, or no word back about the gesture.
        for (code in listOf("cancelled", "gesture_timeout", "native_timeout", "something_new")) {
            val chat = FakeChat().apply { refusals += OpResult(false, "Action cancelled by STOP.", code) }
            val out = run(chat, approve = yes)
            assertEquals(code, "brink_unverified", out.kind)
            assertFalse(out.summary, out.summary.contains("Nothing was sent"))
            assertEquals(listOf("open", "set:running late", "refused:$code"), chat.actions)
        }
    }

    @Test
    fun nobodyToAskMeansSendIsNeverPressed() {
        val chat = FakeChat()
        val out = run(chat)
        assertEquals("not_asked", out.brink)
        assertFalse(chat.actions.contains("tap:1"))
    }

    @Test
    fun aSendThatChangedIntoPayIsRefused() {
        val chat = FakeChat(sendDesc = "Pay")
        val out = run(chat, wf = Workflow.parse(json()), approve = { OperatorAnswer.Picked("yes") })
        // The stored selector still says Send, so on this screen it's gone, and nothing is tapped.
        assertTrue(out.brink in setOf("gone", "refused"))
        assertFalse(chat.actions.contains("tap:1"))
    }

    /** The chat skill, choosing the chat by name first: "the row whose text equals {contact}". */
    private fun contactJson(typing: Boolean = true): JSONObject {
        val wf = JSONObject(json().toString())
        val steps = wf.getJSONArray("procedure")
        val pick = JSONObject(
            """
            {"stepId":"s0b","action":"tap","selector":{"packageName":"$pkg","resourceId":"${id("row")}","textEquals":{"parameter":"contact"}},
             "postconditions":[{"kind":"element_present","selector":{"packageName":"$pkg","resourceId":"${id("send")}"}}]}
            """,
        )
        val procedure = org.json.JSONArray().put(steps.get(0)).put(pick)
        if (typing) procedure.put(steps.get(1))
        val params = org.json.JSONArray().put(JSONObject("""{"name":"contact","type":"text","required":true}"""))
        if (typing) params.put(wf.getJSONArray("parameters").get(0))
        return wf.put("procedure", procedure).put("parameters", params)
    }

    /** Asking for someone who isn't in the list says nothing about the app: the playbook
     *  must not be switched off for it (lab, missing-row). */
    @Test
    fun aNameThatIsntInTheListIsNotTheAppsFault() {
        val params = mapOf("contact" to "Lin Sparrow", "message" to "running late")
        val listed = FakeChat(withList = true)
        val out = run(listed, Workflow.parse(contactJson()), approve = yes, params = params)
        assertEquals(out.summary, "not_found", out.kind)
        assertEquals("“Lin Sparrow” isn't on screen in Chat, so I picked nothing.", out.summary)
        assertEquals("", out.driftReason)
        assertEquals(listOf("open"), listed.actions)

        // A search that found nobody: the step before waits for "a row", and there is none.
        val searched = FakeChat(withList = true, searchable = true)
        val none = run(searched, searchingWorkflow(), approve = yes, params = params)
        assertEquals(none.summary, "not_found", none.kind)
        assertEquals(listOf("open", "set:Lin Sparrow"), searched.actions)
        // The same skill still finds Dad.
        val dad = FakeChat(withList = true, searchable = true)
        assertEquals("pressed", run(dad, searchingWorkflow(), approve = yes, params = params + ("contact" to "Dad")).brink)
    }

    @Test
    fun aNameThatIsThereUnderAnotherIdIsStillTheAppChanging() {
        val params = mapOf("contact" to "Dad", "message" to "running late")
        val listed = run(FakeChat(withList = true, rowId = id("row_v2")), Workflow.parse(contactJson()), approve = yes, params = params)
        assertEquals("drift", listed.kind)
        val searched = run(FakeChat(withList = true, rowId = id("row_v2")), searchingWorkflow(), approve = yes, params = params)
        assertEquals("postcondition_failed", searched.kind)
    }

    /** Type the name into the search box, press Enter, pick the row that says it. */
    private fun searchingWorkflow(): Workflow {
        val original = Workflow.parse(contactJson())
        val search = WfSelector(pkg, id("search_input"))
        val row = WfCondition.Present(WfSelector(pkg, id("row")))
        return original.copy(steps = original.steps.toMutableList().apply {
            add(1, WfStep("query", "set_text", selector = search, parameter = "contact",
                postconditions = listOf(WfCondition.Value(search, "contact"))))
            add(2, WfStep("go", "press_enter", selector = search, postconditions = listOf(row)))
        })
    }

    @Test
    fun aSearchIsCheckedByTheChosenNameAndTheDraftByItsOwnBox() {
        val original = Workflow.parse(contactJson())
        val search = WfSelector(pkg, id("search_input"))
        val step = WfStep("query", "set_text", selector = search, parameter = "contact",
            postconditions = listOf(WfCondition.Value(search, "contact")))
        val wf = original.copy(steps = original.steps.toMutableList().apply { add(1, step) })
        val params = mapOf("contact" to "Dad", "message" to "running late")
        for (change in listOf("none", "recipient", "draft")) {
            val chat = FakeChat(withList = true)
            var reason = ""
            val out = run(chat, wf, approve = {
                reason = it
                if (change == "recipient") chat.header = "Mom"
                if (change == "draft") chat.typed = "other words"
                OperatorAnswer.Picked("yes")
            }, params = params)
            assertEquals("press “Send” in Chat for Dad: “running late”", reason)
            assertEquals(change == "none", chat.actions.contains("tap:1"))
            if (change != "none") assertFalse(out.summary.contains("All "))
        }
    }

    @Test
    fun theSameDraftInAnotherChatIsNeverSentTo() {
        val params = mapOf("contact" to "Dad", "message" to "running late")
        val same = FakeChat(withList = true)
        val ok = run(same, Workflow.parse(contactJson()), approve = { OperatorAnswer.Picked("yes") }, params = params)
        assertEquals("pressed", ok.brink)
        assertEquals(listOf("open", "row:Dad", "set:running late", "tap:1"), same.actions)

        // While the user said yes, the phone landed in Mom's chat holding the same draft.
        val chat = FakeChat(withList = true)
        val out = run(chat, Workflow.parse(contactJson()), approve = { chat.header = "Mom"; OperatorAnswer.Picked("yes") }, params = params)
        assertEquals("changed", out.brink)
        assertFalse(chat.actions.contains("tap:1"))
        assertTrue(out.summary, out.summary.contains("Nothing was sent"))
    }

    @Test
    fun aNameQuotedInTheChatNeitherHidesItsHeaderNorStandsInForIt() {
        val params = mapOf("contact" to "Dad", "message" to "running late")
        val chat = FakeChat(withList = true).apply { quoted = "Dad" }
        val ok = run(chat, Workflow.parse(contactJson()), approve = { OperatorAnswer.Picked("yes") }, params = params)
        assertEquals(ok.summary, "pressed", ok.brink)

        // Mom's chat, holding the same draft and a message that quotes Dad.
        val other = FakeChat(withList = true).apply { quoted = "Dad" }
        val out = run(other, Workflow.parse(contactJson()), approve = { other.header = "Mom"; OperatorAnswer.Picked("yes") }, params = params)
        assertEquals("changed", out.brink)
        assertFalse(other.actions.contains("tap:1"))
    }

    @Test
    fun stopWhileJarvisWaitsForTheOkEndsTheRunUncounted() {
        val chat = FakeChat()
        var stopped = false
        val out = run(chat, approve = { stopped = true; OperatorAnswer.NoAnswer }, stop = { stopped })
        assertEquals("cancelled", out.kind)
        assertNull(out.receipt)
        assertFalse(chat.actions.contains("tap:1"))
    }

    @Test
    fun stopAfterSendWasPressedStillSaysItWasPressed() {
        val chat = FakeChat(inert = true)
        val out = run(chat, approve = { OperatorAnswer.Picked("yes") }, stop = { "tap:1" in chat.actions })
        assertEquals("brink_unverified", out.kind)
        assertTrue(out.summary, out.summary.contains("I pressed “Send”"))
    }

    @Test
    fun aSendWithNothingToTieItToOneChatIsNeverAskedOrPressed() {
        val chat = FakeChat()
        var asked = false
        val wf = Workflow.parse(
            JSONObject(json().toString()).apply {
                put("parameters", org.json.JSONArray())
                put("procedure", org.json.JSONArray().put(getJSONArray("procedure").get(0)))
            },
        )
        val out = run(chat, wf, approve = { asked = true; OperatorAnswer.Picked("yes") }, params = emptyMap())
        assertEquals("unanchored", out.brink)
        assertFalse(asked)
        assertFalse(chat.actions.contains("tap:1"))
    }

    @Test
    fun parseRefusesABrinkThatPaysOrSitsInAPaymentApp() {
        assertTrue(runCatching { Workflow.parse(json(sendId = "$pkg:id/pay", sendDesc = "Pay")) }.isFailure)
        assertTrue(runCatching { Workflow.parse(json(sendId = "$pkg:id/submit", sendDesc = "Submit")) }.isFailure)
        val upi = "com.phonepe.app"
        assertTrue(runCatching { Workflow.parse(json(app = upi, sendId = "$upi:id/btn_send")) }.isFailure)
        assertTrue(ControlWords.moneyApp("net.one97.paytm"))
        assertFalse(ControlWords.moneyApp("com.whatsapp"))
    }

    @Test
    fun theCoreJudgesAControlsWordsAndNoAnswerRefusesEverything() {
        assertEquals(ControlWords(brinkable = true, consequential = true, searchField = false), ControlWords.of("$pkg:id/send Send"))
        assertEquals(ControlWords(brinkable = false, consequential = true, searchField = false), ControlWords.of("$pkg:id/pay Pay"))
        assertEquals(ControlWords(brinkable = false, consequential = false, searchField = true), ControlWords.of("$pkg:id/search_box"))
        val refused = ControlWords(brinkable = false, consequential = true, searchField = false)
        for (answer in listOf(null, JSONObject.NULL, "yes", JSONObject(), JSONObject("""{"brinkable":"true"}"""))) {
            assertEquals(refused, ControlWords.read(answer))
        }
    }

    @Test
    fun aRenamedButtonIsFoundByWhatStayedAndTheRunGivesNoReceipt() {
        // Send's id changed in an update; its label stayed.
        val chat = FakeChat(sendId = id("send_v2"))
        val out = run(chat, approve = { OperatorAnswer.Picked("yes") })
        assertTrue(out.summary, out.ok)
        assertEquals("repaired", out.kind)
        assertNull(out.receipt)
        assertEquals("pressed", out.brink)
        assertEquals(1, out.repairs.length())
    }

    @Test
    fun anOperatorRepairNeverLandsOnAConsequentialControl() {
        val wf = Workflow.parse(
            json().apply {
                getJSONArray("procedure").put(
                    JSONObject(
                        """{"stepId":"s2","action":"tap","selector":{"packageName":"$pkg","resourceId":"${id("emoji")}","contentDescription":"Emoji"},
                        "postconditions":[{"kind":"structure_changed","scope":"active_window"}]}""",
                    ),
                )
            },
        )
        val chat = FakeChat()
        val out = run(chat, wf = wf, approve = { OperatorAnswer.Picked("yes") }, repair = { _, _ ->
            WfSelector(packageName = pkg, resourceId = id("send"), contentDescription = "Send")
        })
        assertFalse(out.ok)
        assertFalse(chat.actions.contains("tap:1"))
    }
}

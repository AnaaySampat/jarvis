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
    ) : OperatorDevice {
        var screen = "jarvis"
        var typed = ""
        val actions = mutableListOf<String>()
        private var gen = 0L

        override suspend fun observe(): OpObservation {
            gen++
            val nodes = when (screen) {
                "chat" -> listOf(
                    OpNode(0, id = id("entry"), description = "Message", editable = true, text = typed),
                    OpNode(1, id = sendId, description = sendDesc),
                )
                "sent" -> listOf(OpNode(0, id = id("bubble"), description = "Sent message"))
                else -> emptyList()
            }
            return OpObservation(if (screen == "jarvis") "com.jarvis.app" else pkg, nodes, generation = gen)
        }
        override suspend fun screenshot(): String? = null
        override suspend fun openApp(name: String): OpResult { actions += "open"; screen = "chat"; return OpResult(true, "opened") }
        override suspend fun tap(target: OpTarget): OpResult {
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
    ) = runBlocking {
        var t = 0L
        WorkflowRun(
            device, wf, mapOf("message" to "running late"), "run_1", 1L, "1",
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

    @Test
    fun parseRefusesABrinkThatPaysOrSitsInAPaymentApp() {
        assertTrue(runCatching { Workflow.parse(json(sendId = "$pkg:id/pay", sendDesc = "Pay")) }.isFailure)
        assertTrue(runCatching { Workflow.parse(json(sendId = "$pkg:id/submit", sendDesc = "Submit")) }.isFailure)
        val upi = "com.phonepe.app"
        assertTrue(runCatching { Workflow.parse(json(app = upi, sendId = "$upi:id/btn_send")) }.isFailure)
        assertTrue(Workflow.moneyApp("net.one97.paytm"))
        assertFalse(Workflow.moneyApp("com.whatsapp"))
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

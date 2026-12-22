package com.jarvis.phone

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A Send that didn't work: refused before the press, or pressed and never confirmed. */
class OperatorSendTest {

    /** An open chat with Papa. A press of Send answers the next of [codes] ("" = it worked);
     *  the message goes out when it worked, and also under a code in [landed]. */
    private inner class Chat(
        vararg codes: String,
        private val sendLabel: String = "Send",
        /** False: the app hides its Send from accessibility; only a tap on its spot finds it. */
        private val sendListed: Boolean = true,
        private val landed: Set<String> = emptySet(),
        /** A photo waits to be sent: nothing in the box, nothing readable once it's sent. */
        private val photo: Boolean = false,
        /** What pressing the "OK" button does: nothing, "refused", or "Mum" (her chat opens). */
        private val okDoes: String = "",
        private val okLabel: String = "OK",
    ) : OperatorDevice {
        private var chat = "Papa"
        private val codes = ArrayDeque(codes.toList())
        var draft = ""
        val bubbles = mutableListOf<String>()
        val actions = mutableListOf<String>()
        private var looks = 0L

        override suspend fun observe() = OpObservation(
            "com.whatsapp",
            listOfNotNull(
                OpNode(0, chat, id = "com.whatsapp:id/contact_name", bounds = OpBounds(0, 0, 200, 40)),
                OpNode(1, draft, id = "com.whatsapp:id/entry", editable = true, focused = true, selector = "entry", bounds = OpBounds(0, 900, 200, 40)),
                OpNode(2, sendLabel, clickable = true, selector = "send", bounds = SEND).takeIf { sendListed },
                OpNode(3, okLabel, clickable = true, selector = "ok", bounds = OpBounds(300, 400, 40, 40)),
                OpNode(4, "Search", id = "com.whatsapp:id/search", editable = true, selector = "search", bounds = OpBounds(0, 60, 200, 40)),
            ) + bubbles.mapIndexed { i, b -> OpNode(10 + i, b, bounds = OpBounds(0, 100 + 40 * i, 200, 40)) },
            generation = 1, windowId = 1, screenW = 1000, screenH = 1000,
        ).also { looks++ }

        private fun send(how: String): OpResult {
            val code = codes.removeFirstOrNull().orEmpty()
            actions += how + if (code.isEmpty()) "" else ":$code"
            if (code == "action_crashed") throw IllegalStateException("binder died")
            if (code.isEmpty() || code in landed) {
                bubbles += if (photo) "Photo" else draft
                draft = ""
            }
            return if (code.isEmpty()) OpResult(true, "sent") else OpResult(false, "No answer.", code)
        }

        override suspend fun screenshot(): String? = null
        override suspend fun openApp(name: String) = OpResult(true, "")
        override suspend fun tap(target: OpTarget): OpResult {
            if (target.index == 2) return send("send")
            actions += "tap:${target.index}"
            if (okDoes == "refused") return OpResult(false, "Android refused the tap.", "action_failed")
            if (okDoes == "Mum") { chat = "Mum"; draft = ""; bubbles += "blue kite" }
            return OpResult(true, "")
        }
        override suspend fun longPress(target: OpTarget) = OpResult(true, "")
        override suspend fun doubleTap(target: OpTarget) = OpResult(true, "")
        override suspend fun setText(target: OpTarget, text: String): OpResult { draft = text; return OpResult(true, "") }
        override suspend fun typeText(target: OpTarget, text: String) = setText(target, text)
        override suspend fun pressEnter(target: OpTarget) =
            if (target.selector == "search") OpResult(true, "").also { actions += "search" } else send("enter")
        override suspend fun tapXY(x: Int, y: Int, generation: Long, expectedApp: String) =
            if (SEND.contains(x, y)) send("spot") else OpResult(true, "").also { actions += "tapXY" }
        override suspend fun drag(fromX: Int, fromY: Int, toX: Int, toY: Int, generation: Long, expectedApp: String) = OpResult(true, "")
        override suspend fun scroll(direction: String) = OpResult(true, "").also { actions += "scroll" }
        override suspend fun back() = OpResult(true, "").also { actions += "back" }
        override suspend fun home() = OpResult(true, "")
        val pressed get() = actions.count { it.startsWith("send") || it.startsWith("spot") || it.startsWith("enter") }
    }

    private class Script(private val replies: List<String>, private val last: String? = null) : OperatorModelClient {
        override val wantsImages = false
        val prompts = mutableListOf<String>()
        override suspend fun next(system: String, user: String, images: List<String>, timeoutMs: Long): String {
            prompts += user
            return replies.getOrNull(prompts.size - 1) ?: last ?: throw ModelException("script exhausted")
        }
    }

    private object Journal : OperatorJournal {
        override suspend fun checkpoint(state: String, step: Int, receipt: String, verifiedCheckpoint: String) = true
        override suspend fun isStopped() = false
    }

    private val type = """{"do":"set_text","target":1,"text":"blue kite"}"""
    private val send = """{"do":"tap","target":2}"""
    private val ok = """{"do":"tap","target":3}"""
    private val done = """{"do":"done","summary":"Sent blue kite"}"""
    private val fail = """{"do":"fail","summary":"I couldn't do it."}"""
    private val goal = "send blue kite to Papa"

    private fun run(
        chat: Chat,
        vararg replies: String,
        goal: String = this.goal,
        verdict: String = """{"verdict":"pass","summary":"The message is sent."}""",
        upFront: Boolean = true,
        maxSteps: Int = 20,
        checker: Script = Script(emptyList(), verdict),
        approve: (suspend (String, String) -> OperatorAnswer)? = null,
    ) = runBlocking {
        OperatorLoop(
            chat, Script(replies.toList()), Journal,
            OperatorOptions(taskId = "t", goal = goal, preAuthorizedR2 = upFront, plan = false, maxSteps = maxSteps, sleep = {}, approve = approve),
            checker,
        ).also { loop = it }.run()
    }

    private var loop: OperatorLoop? = null

    // ── Refused before the press ──

    @Test fun aSendThatWasRefusedNeverEndsAsDoneHoweverTheTaskEnds() {
        val ends = mapOf(
            "fail" to listOf(type, send, fail),
            "done then fail" to listOf(type, send, done, fail),
            "done twice" to listOf(type, send, done, done),
            "OK then done" to listOf(type, send, ok, done, done),
            "OK then fail" to listOf(type, send, ok, fail),
            "OK the model calls a send" to listOf(type, send, """{"do":"tap","target":3,"commits":true}""", done, done),
            "a search in between" to listOf(type, send, """{"do":"enter","target":4}""", done, fail),
            "circles" to listOf(type, send) + List(9) { ok },
        )
        for ((how, replies) in ends) for (code in listOf("action_failed", "device_locked", "target_disabled", "policy_blocked")) {
            val chat = Chat(code)
            val out = run(chat, *replies.toTypedArray())
            assertFalse("$how: ${out.summary}", out.ok)
            assertEquals(how, "", out.verificationReceipt)
            assertTrue(how, chat.bubbles.isEmpty())
        }
        // The same words in someone else's chat are not this message.
        for (last in listOf(done, fail)) assertFalse(run(Chat("action_failed", okDoes = "Mum"), type, send, ok, last, done).ok)
        val limit = run(Chat("action_failed"), type, send, maxSteps = 2)
        assertFalse(limit.summary, limit.ok)
        assertTrue(run(Chat("action_failed"), type, send, done, done).summary.contains("nothing was sent"))
    }

    @Test fun aDraftIsStillADraftWhenItsSendWasRefused() {
        val draft = "prepare a draft of blue kite for Papa"
        fun end(last: String, said: String) = run(Chat("action_failed"), type, send, last, goal = draft,
            verdict = """{"verdict":"pass","summary":"$said"}""")
        assertFalse(end(fail, "Sent blue kite to Papa.").ok)
        for (said in listOf("The draft is ready.", "The draft is ready and was not sent.", "Nothing has been sent to Papa yet.")) {
            assertTrue(said, end(fail, said).ok)
            assertTrue(said, end("""{"do":"done","summary":"$said"}""", said).ok)
        }
        // The checker's own "sent" is never passed on.
        val out = end("""{"do":"done","summary":"The draft is ready."}""", "Sent blue kite to Papa.")
        assertEquals("The draft is ready.", out.summary)
    }

    /** "Not sent" about a message that went out makes a person send it twice. */
    @Test fun aSendThatWorksAfterARefusedOneCountsWhateverItIsCalled() {
        val spot = """{"do":"tap_xy","x":310,"y":910,"label":"%s"}"""
        val cases = mapOf(
            "the same button" to (Chat("action_failed") to send),
            "its spot" to (Chat("action_failed") to spot.format("the arrow")),
            "a spot nothing is listed at" to (Chat("action_failed", sendListed = false) to spot.format("Send")),
            "the same, called something else" to (Chat("action_failed", sendListed = false) to spot.format("the arrow")),
            "another language" to (Chat("action_failed", sendLabel = "भेजें") to """{"do":"tap","target":2,"commits":true}"""),
            "a button with no name" to (Chat("action_failed", sendLabel = "") to send),
        )
        for ((how, case) in cases) {
            val (chat, press) = case
            // The keyboard's Enter isn't there (Android's action_failed), so Send is pressed.
            val out = run(chat, type, """{"do":"enter","target":1}""", press, done, done)
            assertEquals(how, listOf("blue kite"), chat.bubbles)
            assertTrue("$how: ${out.summary}", out.ok)
        }
        // The button that opens the chat was refused; the send itself says nothing about itself.
        val opened = run(Chat(sendLabel = "↗", okLabel = "Message", okDoes = "refused"), ok, type, send, done, done)
        assertTrue(opened.summary, opened.ok)
        // A photo leaves no words to look for: the control has to say it.
        assertTrue(run(Chat("action_failed", photo = true), send, send, done, done).summary, run(Chat("action_failed", photo = true), send, send, done).ok)
    }

    // ── Pressed, and never confirmed ──

    private val unconfirmed = listOf("gesture_timeout", "native_timeout", "cancelled", "action_crashed", "something_new")

    @Test fun aSendThePhoneNeverConfirmedIsNeverCalledUnsent() {
        for (code in unconfirmed) for (last in listOf(listOf(done, done), listOf(fail), listOf(done, fail), listOf(ok, done, done))) {
            val chat = Chat(code)
            val out = run(chat, *(listOf(type, send) + last).toTypedArray())
            assertFalse("$code ${out.summary}", out.ok)
            assertEquals("$code ${out.summary}", "unverified", out.error)
            assertTrue(out.summary, out.summary.contains("may already have gone out"))
            assertFalse(out.summary, out.summary.contains("nothing was sent", ignoreCase = true))
            assertFalse("${out.steps}", out.steps.any { it.contains("do the missing part now") || it.contains("nothing was sent") })
            // What keeps the brain from starting the task again (NativeOperator's "acted").
            assertTrue(loop!!.mayHaveSent)
            assertEquals(1, chat.pressed)
        }
    }

    @Test fun anUnconfirmedSendIsDoneOnceTheMessageIsSeenThere() {
        for (code in unconfirmed - "action_crashed") {
            val out = run(Chat(code, landed = setOf(code)), type, send, done)
            assertTrue("$code ${out.summary}", out.ok)
        }
        // Nothing but that Send was done: the task still may have done something.
        assertFalse(run(Chat("native_timeout", photo = true), send, fail).summary.contains("didn't actually manage"))
        assertTrue(loop!!.mayHaveSent)
        // The same words from yesterday are not this message.
        val old = Chat("native_timeout").apply { bubbles += "blue kite" }
        assertFalse(run(old, type, send, done, done).ok)
        // With no words to look for, the checker is told what to look at.
        val checker = Script(emptyList(), """{"verdict":"fail","reason":"no photo in the chat"}""")
        assertEquals("unverified", run(Chat("native_timeout", photo = true), send, done, done, checker = checker).error)
        assertTrue(checker.prompts.first(), checker.prompts.first().contains("never confirmed"))
    }

    @Test fun aSecondSendNeedsANewOkWhateverWasAgreedBefore() {
        val again = """{"do":"tap","target":2}"""
        val spot = """{"do":"tap_xy","x":310,"y":910,"label":"the arrow"}"""
        val short = """{"do":"set_text","target":1,"text":"ok"}"""
        for (press in listOf(again, spot, """{"do":"enter","target":1}""")) for (first in listOf(type, short, null)) {
            val start = listOfNotNull(first, send, press).toTypedArray()
            fun chat() = Chat("native_timeout", photo = first == null)
            // Nobody to ask, and a no: pressed once.
            val alone = chat()
            val left = run(alone, *start)
            assertEquals(1, alone.pressed)
            assertEquals("unverified", left.error)
            assertFalse(left.needsApproval)
            for (answer in listOf(OperatorAnswer.Declined, OperatorAnswer.NoAnswer)) {
                val chat = chat()
                val out = run(chat, *start, approve = { _, _ -> answer })
                assertEquals(1, chat.pressed)
                assertEquals("unverified", out.error)
                assertFalse(out.needsApproval)
                assertTrue(out.summary, out.summary.contains("may already have gone out"))
            }
            val asked = mutableListOf<String>()
            val yes = chat()
            run(yes, *start, done, approve = { _, why -> asked += why; OperatorAnswer.Picked("allow") })
            assertEquals(2, yes.pressed)
            assertEquals(1, asked.size)
            assertTrue(asked.single(), asked.single().contains("may already have gone out"))
        }
    }

    @Test fun anotherMessageGoingOutSaysNothingAboutTheFirst() {
        val other = """{"do":"set_text","target":1,"text":"red boat"}"""
        val yes: suspend (String, String) -> OperatorAnswer = { _, _ -> OperatorAnswer.Picked("allow") }
        val chat = Chat("native_timeout")
        val out = run(chat, type, send, other, send, done, done, approve = yes)
        assertEquals(listOf("red boat"), chat.bubbles)
        assertEquals("unverified", out.error)
        assertTrue(out.summary, out.summary.contains("may already have gone out"))
        // Refused, then sent in other words: that one was sent.
        assertTrue(run(Chat("action_failed"), type, send, other, send, done).ok)
    }

    /** The first press needed "commits" to be asked about; the second must not slip by without it. */
    @Test fun aSecondPressOfTheSameControlIsASecondSend() {
        val chat = Chat("gesture_timeout", sendLabel = "भेजें")
        val out = run(chat, type, """{"do":"tap","target":2,"commits":true}""", send)
        assertEquals(1, chat.pressed)
        assertEquals("unverified", out.error)
    }

    private companion object {
        val SEND = OpBounds(300, 900, 40, 40)
    }
}

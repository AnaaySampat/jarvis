package com.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DecisionCoreTest {

    private val now = 1_000_000L
    private fun payload(action: String = "message", text: String = "on my way") =
        JSONObject().put("action", action).put("name", "Priya Shah").put("number", "+911234").put("app", "whatsapp").put("text", text)

    private fun opened() = DecisionCore.open("d1", "message", "Send to Priya Shah?", "on my way", payload(), now)!!

    @Test
    fun opensOnlyTheActionItNames() {
        val d = opened()
        assertEquals("open", d.state)
        assertEquals(now + DecisionCore.PARK_MS, d.expiresAtMs)
        // A card for a message whose payload calls, or a message with no words, is refused.
        assertNull(DecisionCore.open("d2", "message", "Send?", "", payload(action = "call"), now))
        assertNull(DecisionCore.open("d3", "message", "Send?", "", payload(text = " "), now))
        assertNull(DecisionCore.open("d4", "pay", "Pay?", "", payload(action = "pay"), now))
        assertNotNull(DecisionCore.open("d5", "call", "Call Priya?", "Voice call", payload(action = "call", text = ""), now))
    }

    @Test
    fun firstAnswerWinsAndLateOnesAreRefused() {
        val d = opened()
        assertEquals("approved" to null, DecisionCore.answerState(d, "send", now + 1))
        assertEquals("declined" to null, DecisionCore.answerState(d, "cancel", now + 1))
        assertEquals(null to "already_done", DecisionCore.answerState(d.copy(state = "done"), "send", now + 1))
        assertEquals(null to "already_expired", DecisionCore.answerState(d, "send", d.expiresAtMs))
        assertEquals(null to "not_found", DecisionCore.answerState(null, "send", now))
        assertEquals(null to "unknown answer", DecisionCore.answerState(d, "yes", now))
    }

    /** An Edit on the notification keeps the id: a Send pressed under the old words must not
     *  send the new ones (review, 2026-12-23). */
    @Test
    fun aYesStandsOnlyForTheWordsThatWereShown() {
        val d = opened()
        val read = DecisionCore.toJson(d, now).getString("shown")
        assertEquals("approved" to null, DecisionCore.answerState(d, "send", now + 1, read))
        val (body, payload) = DecisionCore.edited(d, "running late", now + 1).first!!
        val edited = d.copy(body = body, payloadJson = payload)
        assertEquals(null to "changed", DecisionCore.answerState(edited, "send", now + 2, read))
        // Read again, it goes; and a no needs no second look.
        val again = DecisionCore.toJson(edited, now + 2).getString("shown")
        assertEquals("approved" to null, DecisionCore.answerState(edited, "send", now + 3, again))
        assertEquals("declined" to null, DecisionCore.answerState(edited, "cancel", now + 3, read))
        // The notification's buttons and the card don't say what they showed.
        assertEquals("approved" to null, DecisionCore.answerState(edited, "send", now + 3))
        // First answer still wins, and a late one is told so, not that it changed.
        assertEquals(null to "already_done", DecisionCore.answerState(edited.copy(state = "done"), "send", now + 3, read))
        assertEquals(null to "already_expired", DecisionCore.answerState(edited, "send", d.expiresAtMs, read))
    }

    /** Words past what the card's body holds (2,000) are in the payload alone. */
    @Test
    fun whatIsShownCoversThePayloadAndNotOnlyTheBody() {
        val d = opened()
        assertEquals(DecisionCore.shownAs(d), DecisionCore.shownAs(d.copy(state = "approved", answeredBy = "list")))
        for (other in listOf(d.copy(title = "Send to Dad?"), d.copy(body = "x"), d.copy(payloadJson = payload(text = "x").toString())))
            assertTrue(DecisionCore.shownAs(d) != DecisionCore.shownAs(other))
    }

    @Test
    fun anAnswerThatDidNotLandSaysWhy() {
        val d = opened()
        // The compare-and-set lost to an Edit that landed after the row was read.
        val (error, summary) = DecisionCore.refusal(null, d, now + 1)
        assertEquals("changed", error)
        assertEquals("This was changed after you opened it, so nothing went. Read it again, then tap Send.", summary)
        assertEquals("changed", DecisionCore.refusal("changed", d, now + 1).first)
        // Lost to another answer, or to its time.
        assertEquals("already_answered" to "That was already answered.", DecisionCore.refusal(null, d.copy(state = "approved"), now + 1))
        assertEquals("already_answered", DecisionCore.refusal(null, d, d.expiresAtMs).first)
        assertEquals("already_done" to "That was already answered.", DecisionCore.refusal("already_done", d.copy(state = "done"), now + 1))
        assertEquals("not_found", DecisionCore.refusal("not_found", null, now).first)
    }

    @Test
    fun aParkedDecisionReadsExpiredAfterTwoHours() {
        val d = opened()
        assertEquals("open", DecisionCore.toJson(d, now + DecisionCore.PARK_MS - 1).getString("state"))
        assertEquals("expired", DecisionCore.toJson(d, now + DecisionCore.PARK_MS).getString("state"))
        assertEquals(2L * 60 * 60 * 1000, DecisionCore.PARK_MS)
    }

    @Test
    fun theLockScreenNeverShowsThePersonOrTheWords() {
        assertEquals("JARVIS needs your OK to send a message", DecisionCore.lockedText("message"))
        assertEquals("JARVIS needs your OK to place a call", DecisionCore.lockedText("call"))
    }

    @Test
    fun aFileWithoutWordsIsAMessageAndReadsAsAttachedNotSent() {
        val file = payload(text = "").put("file", "/cache/artifacts/outbox/x/Jet.html").put("fileName", "Jet.html")
        assertNotNull(DecisionCore.open("f1", "message", "Send Jet.html to Dad?", "File: Jet.html", file, now))
        assertEquals(true, DecisionCore.attachesFile(file))
        assertEquals(false, DecisionCore.attachesFile(payload()))
        assertEquals("/cache/artifacts/outbox/x/Jet.html", DecisionCore.commArgs(file).file)
        // The user taps WhatsApp's Send: a notification never says "sent" for a file.
        assertEquals("Jet.html", DecisionCore.attachedLabel(file))
        assertEquals("", DecisionCore.attachedLabel(payload()))
        assertEquals("JARVIS attached Jet.html: tap Send in WhatsApp", DecisionCore.resultTitle("message", "Jet.html", "done"))
        assertEquals("JARVIS couldn't attach Jet.html", DecisionCore.resultTitle("message", "Jet.html", "failed"))
        assertEquals("JARVIS sent it", DecisionCore.resultTitle("message", "", "done"))
        assertEquals("JARVIS placed the call", DecisionCore.resultTitle("call", "", "done"))
        // A row from before fileName was kept still says what it is.
        assertEquals("the file", DecisionCore.attachedLabel(payload(text = "").put("file", "/x/a.html")))
    }

    @Test
    fun photosPickedAreOneMessageThatAttachesTheirFolder() {
        val photos = payload(text = "").put("file", "/cache/artifacts/outbox/7f3a").put("fileName", "3 photos")
        assertNotNull(DecisionCore.open("p1", "message", "Send 3 photos to Dad?", "3 photos (4.2 MB)", photos, now))
        assertEquals("/cache/artifacts/outbox/7f3a", DecisionCore.commArgs(photos).file)
        assertEquals("JARVIS attached 3 photos: tap Send in WhatsApp", DecisionCore.resultTitle("message", DecisionCore.attachedLabel(photos), "done"))
    }

    /** DirectActions' "unverified": the call or message may have gone, so a "couldn't" would
     *  have the user do it twice. */
    @Test
    fun anUnconfirmedCallOrSendIsNeverToldAsFailed() {
        assertEquals("done", DecisionCore.endState(true, "ok"))
        assertEquals("unverified", DecisionCore.endState(false, "unverified"))
        for (code in listOf("", "action_failed", "not_sent", "typed_not_sent")) assertEquals(code, "failed", DecisionCore.endState(false, code))
        assertEquals("JARVIS couldn't confirm the call", DecisionCore.resultTitle("call", "", "unverified"))
        assertEquals("JARVIS couldn't confirm it was sent", DecisionCore.resultTitle("message", "", "unverified"))
        assertEquals("JARVIS couldn't confirm it attached Jet.html", DecisionCore.resultTitle("message", "Jet.html", "unverified"))
        assertEquals("JARVIS couldn't place the call", DecisionCore.resultTitle("call", "", "failed"))
        assertEquals("JARVIS couldn't send it", DecisionCore.resultTitle("message", "", "failed"))
        // It's an end like the others: never answered again, and handed to JS once.
        assertTrue("unverified" in DecisionCore.TERMINAL)
        for (state in DecisionCore.TERMINAL - "answered") assertTrue(state, DecisionCore.ENDED_SQL.contains("'$state'"))
    }

    @Test
    fun theApprovedActionIsExactlyThePayload() {
        val a = DecisionCore.commArgs(payload())
        assertEquals("message", a.action)
        assertEquals("+911234", a.number)
        assertEquals("on my way", a.text)
    }

    private fun ask(vararg names: String, then: JSONObject? = null) = JSONObject()
        .put("action", "question").put("query", "Priya")
        .put("options", org.json.JSONArray(names.toList()))
        .apply { then?.let { put("then", it) } }

    private val whatsappThen = JSONObject().put("action", "message").put("app", "whatsapp").put("text", "on my way")

    @Test
    fun aQuestionOffersTwoToFiveDifferentPeople() {
        val q = DecisionCore.open("q1", "question", "Which Priya?", "Priya Shah or Priya Mehta", ask("Priya Shah", "Priya Mehta"), now)!!
        assertEquals("question", q.kind)
        assertEquals("open", q.state)
        assertNull(DecisionCore.open("q2", "question", "Which Priya?", "", ask("Priya Shah"), now))
        assertNull(DecisionCore.open("q3", "question", "Which Priya?", "", ask("Priya Shah", "Priya Shah"), now))
        assertNull(DecisionCore.open("q4", "question", "Which?", "", ask("A", "B", "C", "D", "E", "F"), now))
        // A question's payload must be a question: it can't smuggle a send in.
        assertNull(DecisionCore.open("q5", "question", "Which?", "", payload(), now))
    }

    @Test
    fun aPickNamesSomeoneOfferedAndTheFirstAnswerWins() {
        val q = DecisionCore.open("q1", "question", "Which Priya?", "", ask("Priya Shah", "Priya Mehta"), now)!!
        assertEquals("answered" to null, DecisionCore.answerState(q, "pick:1", now + 1))
        assertEquals("Priya Mehta", DecisionCore.picked(q, "pick:1"))
        assertEquals("declined" to null, DecisionCore.answerState(q, "cancel", now + 1))
        assertEquals(null to "unknown answer", DecisionCore.answerState(q, "pick:2", now + 1))
        assertEquals(null to "unknown answer", DecisionCore.answerState(q, "send", now + 1))
        assertEquals(null to "already_answered", DecisionCore.answerState(q.copy(state = "answered"), "pick:0", now + 1))
        assertEquals(null to "already_expired", DecisionCore.answerState(q, "pick:0", q.expiresAtMs))
        // A send decision never takes a pick.
        assertEquals(null to "unknown answer", DecisionCore.answerState(opened(), "pick:0", now + 1))
        val answered = q.copy(state = "answered", resultSummary = "Priya Mehta")
        assertEquals("Priya Mehta", DecisionCore.toJson(answered, now).getString("choice"))
        assertEquals("", DecisionCore.toJson(q, now).getString("choice"))
        assertEquals(true, DecisionCore.isAnswer("pick:0"))
        assertEquals(false, DecisionCore.isAnswer("pick:x"))
    }

    @Test
    fun theNotificationHasAButtonPerPersonOnlyWhenTheyFit() {
        assertEquals(
            listOf("A" to "pick:0", "B" to "pick:1", "Cancel" to "cancel"),
            DecisionCore.questionButtons(listOf("A", "B")),
        )
        assertEquals(listOf("A" to "pick:0", "B" to "pick:1", "C" to "pick:2"), DecisionCore.questionButtons(listOf("A", "B", "C")))
        assertEquals(emptyList<Pair<String, String>>(), DecisionCore.questionButtons(listOf("A", "B", "C", "D")))
        assertEquals("JARVIS has a question for you", DecisionCore.LOCKED_QUESTION)
    }

    @Test
    fun aLatePickCarriesOnOnlyAJobNativeCanFinishExactly() {
        assertEquals(true, DecisionCore.chainable(whatsappThen))
        assertEquals(true, DecisionCore.chainable(JSONObject().put("action", "call").put("app", "phone")))
        assertEquals(false, DecisionCore.chainable(JSONObject(whatsappThen.toString()).put("app", "sms")))
        assertEquals(false, DecisionCore.chainable(JSONObject(whatsappThen.toString()).put("file", "/x.html")))
        assertEquals(false, DecisionCore.chainable(JSONObject(whatsappThen.toString()).put("text", " ")))
        // A job it can't finish is dropped when the question opens: a pick then only names someone.
        val smsJob = JSONObject(whatsappThen.toString()).put("app", "sms")
        val q = DecisionCore.open("q1", "question", "Which Priya?", "", ask("Priya Shah", "Priya Mehta", then = smsJob), now)!!
        assertEquals(false, JSONObject(q.payloadJson).has("then"))

        val who = JSONObject().put("name", "Priya Mehta").put("number", "+91 98").put("route", "chat").put("app", "whatsapp")
        val card = DecisionCore.chained(whatsappThen, who, "Priya")!!
        assertEquals("message", card[0])
        assertEquals("Send to Priya Mehta (+91 98) on WhatsApp?", card[1])
        assertEquals("on my way", card[2])
        val p = card[3] as JSONObject
        assertEquals("Priya Mehta", p.getString("name"))
        assertEquals("+91 98", p.getString("number"))
        // The card it opens is one the router takes, so it still needs its own Send.
        assertNotNull(DecisionCore.open("d9", card[0] as String, card[1] as String, card[2] as String, p, now))

        val phone = JSONObject().put("name", "Priya Mehta").put("number", "+91 98").put("route", "call").put("app", "phone")
        val call = DecisionCore.chained(JSONObject().put("action", "call").put("app", "phone"), phone, "Priya")!!
        assertEquals("Call Priya Mehta (+91 98)?", call[1])
        assertEquals("Voice call", call[2])
    }

    @Test
    fun attachmentsHaveNoEditActionAndRejectLateEdits() {
        for (path in listOf("/outbox/Jet.html", "/outbox/photos")) {
            val file = payload(text = "").put("file", path)
            val d = DecisionCore.open("file", "message", "Send?", "File", file, now)!!
            assertNull(DecisionCore.editablePayload(d))
            assertEquals(null to "not_editable", DecisionCore.edited(d, "caption", now + 1))
        }
        assertNotNull(DecisionCore.editablePayload(opened()))
    }

    @Test
    fun editChangesAnOpenMessagesWordsOnly() {
        val d = opened()
        val (row, why) = DecisionCore.edited(d, "  running 10 min late ", now + 1)
        assertNull(why)
        assertEquals("running 10 min late", row!!.first)
        assertEquals("running 10 min late", JSONObject(row.second).getString("text"))
        // The rest of the payload is the same action to the same person.
        assertEquals("Priya Shah", JSONObject(row.second).getString("name"))
        assertEquals(null to "empty", DecisionCore.edited(d, "  ", now + 1))
        assertEquals(null to "too_long", DecisionCore.edited(d, "x".repeat(DecisionCore.MAX_EDIT + 1), now + 1))
        assertEquals(null to "already_done", DecisionCore.edited(d.copy(state = "done"), "hi", now + 1))
        assertEquals(null to "already_expired", DecisionCore.edited(d, "hi", d.expiresAtMs))
        assertEquals(null to "not_found", DecisionCore.edited(null, "hi", now))
        val call = DecisionCore.open("c1", "call", "Call Priya?", "Voice call", payload(action = "call", text = ""), now)
        assertEquals(null to "not_editable", DecisionCore.edited(call, "hi", now + 1))
    }

    @Test
    fun aTaskStepNeedsWordsAndWaitsOnlyAsLongAsAsked() {
        val step = JSONObject().put("action", "step")
        assertNull(DecisionCore.open("s1", "step", "Allow this step?", " ", step, now))
        val d = DecisionCore.open("s2", "step", "Allow this step?", "Tap Pay in GPay", step, now, DecisionCore.TASK_WAIT_MS)!!
        assertEquals(now + DecisionCore.TASK_WAIT_MS, d.expiresAtMs)
        // The lock screen says a step waits, never which.
        assertEquals(false, DecisionCore.lockedText("step").contains("GPay"))
        assertEquals("Allow", DecisionCore.approveLabel("step"))
        assertEquals("approved" to null, DecisionCore.answerState(d, "send", now + 1))
    }

    @Test
    fun aDeviceActIsShortLivedAndNamesItsTarget() {
        val ok = JSONObject().put("action", "device").put("target", "pc").put("act", "handoff_url")
        val d = DecisionCore.open("dv", "device", "Open this on your PC?", "https://example.com", ok, now)!!
        // Nothing runs natively later, so it is answerable only while the app's turn waits.
        assertEquals(now + DecisionCore.DEVICE_MS, d.expiresAtMs)
        assertEquals("approved" to null, DecisionCore.answerState(d, "send", now + 1))
        assertEquals("JARVIS needs your OK to act on another device", DecisionCore.lockedText("device"))
        assertEquals("Allow", DecisionCore.approveLabel("device"))
        assertNull(DecisionCore.open("dv2", "device", "?", "", JSONObject().put("action", "device").put("target", "fridge").put("act", "x"), now))
        assertNull(DecisionCore.open("dv3", "device", "?", "", JSONObject().put("action", "device").put("target", "pc"), now))
        assertNull(DecisionCore.open("dv4", "device", "?", "", JSONObject().put("action", "message").put("target", "pc").put("act", "x"), now))
    }

    @Test
    fun theWaitingListLeavesOutWhatItCannotCarryOut() {
        // The app's Waiting list answers these itself; a device act only its own turn can do.
        listOf("message", "call", "question").forEach { assertEquals(true, DecisionCore.listable(it)) }
        assertEquals(false, DecisionCore.listable("device"))
        assertEquals(false, DecisionCore.listable("pay"))
        // A step is pressed in the app the task drives: an OK from inside JARVIS puts JARVIS
        // in front, so the press could never happen. Its notification asks over that app.
        assertEquals(false, DecisionCore.listable("step"))
    }

    @Test
    fun anAnswerFromTheWaitingListIsHandedToTheApp() {
        // decision_take leaves out "app" (the card's own turn reports those), so the list's
        // answers need their own name, and nothing else may claim another.
        assertEquals("list", DecisionCore.answeredFrom("list"))
        listOf(null, "", "app", "notification", "List").forEach { assertEquals("app", DecisionCore.answeredFrom(it)) }
    }
}

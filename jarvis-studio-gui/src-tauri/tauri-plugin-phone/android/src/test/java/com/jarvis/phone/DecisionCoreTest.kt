package com.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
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
        assertEquals("JARVIS attached the file: tap Send in WhatsApp", DecisionCore.resultTitle("message", true, true))
        assertEquals("JARVIS couldn't attach the file", DecisionCore.resultTitle("message", true, false))
        assertEquals("JARVIS sent it", DecisionCore.resultTitle("message", false, true))
        assertEquals("JARVIS placed the call", DecisionCore.resultTitle("call", false, true))
    }

    @Test
    fun theApprovedActionIsExactlyThePayload() {
        val a = DecisionCore.commArgs(payload())
        assertEquals("message", a.action)
        assertEquals("+911234", a.number)
        assertEquals("on my way", a.text)
    }
}


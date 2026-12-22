package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EventLogPolicyTest {

    private fun posted(
        messages: List<EventLogPolicy.Msg> = emptyList(),
        conversation: String = "",
        title: String = "Mum",
        group: Boolean = false,
        text: String = "",
        pkg: String = "com.whatsapp",
        ongoing: Boolean = false,
        summary: Boolean = false,
        own: Boolean = false,
    ) = EventLogPolicy.Posted(pkg, "WhatsApp", title, conversation, group, messages, text, 1_000L, ongoing, summary, own)

    @Test
    fun oneEntryPerMessageBoundToAppAndChat() {
        val rows = EventLogPolicy.entries(
            posted(listOf(EventLogPolicy.Msg("", "Call me", 900L), EventLogPolicy.Msg("", "  ", 950L))),
        )
        assertEquals(1, rows.size)
        val r = rows[0]
        assertEquals("com.whatsapp", r.pkg)
        assertEquals("Mum", r.conversation)
        // A one-to-one chat's sender is the chat.
        assertEquals("Mum", r.sender)
        assertEquals(900L, r.atMs)
        assertFalse(r.verified)
        assertEquals("notification", r.source)
    }

    @Test
    fun aRepostedMessageHasTheSameKey() {
        val m = EventLogPolicy.Msg("Priya", "See you at 6", 900L)
        val a = EventLogPolicy.entries(posted(listOf(m), conversation = "Class group", group = true))
        val b = EventLogPolicy.entries(
            posted(listOf(m, EventLogPolicy.Msg("Raj", "ok", 990L)), conversation = "Class group", group = true),
        )
        assertEquals(a[0].dedupeKey, b[0].dedupeKey)
        assertTrue(a[0].dedupeKey != b[1].dedupeKey)
        // The same words in another app are another event.
        val other = EventLogPolicy.entries(posted(listOf(m), conversation = "Class group", group = true, pkg = "org.telegram.messenger"))
        assertTrue(a[0].dedupeKey != other[0].dedupeKey)
    }

    @Test
    fun ongoingSummaryOwnAndEmptyAreNotEvents() {
        assertTrue(EventLogPolicy.entries(posted(text = "50%", ongoing = true)).isEmpty())
        assertTrue(EventLogPolicy.entries(posted(text = "2 new", summary = true)).isEmpty())
        assertTrue(EventLogPolicy.entries(posted(text = "hi", own = true)).isEmpty())
        assertTrue(EventLogPolicy.entries(posted(title = "", text = "")).isEmpty())
        val alert = EventLogPolicy.entries(posted(title = "Battery low", text = "15% left"))
        assertEquals("alert", alert.single().kind)
    }

    @Test
    fun longTextIsCut() {
        val rows = EventLogPolicy.entries(posted(title = "Mail", text = "x".repeat(5_000)))
        assertEquals(EventLogPolicy.MAX_TEXT, rows.single().text.length)
    }

    @Test
    fun aQueryMatchesTheAppAndThePersonExactly() {
        val r = EventLogPolicy.entries(posted(listOf(EventLogPolicy.Msg("", "hi", 1L)))).single()
        assertTrue(EventLogPolicy.matches(r, "", ""))
        assertTrue(EventLogPolicy.matches(r, "whatsapp", "mum"))
        assertTrue(EventLogPolicy.matches(r, "com.whatsapp", ""))
        assertFalse(EventLogPolicy.matches(r, "Telegram", ""))
        // A clone, or a phone in another language, names the same app otherwise.
        val renamed = r.copy(app = "Work chat")
        assertTrue(EventLogPolicy.matches(renamed, "WhatsApp", "Mum"))
        assertFalse(EventLogPolicy.matches(renamed, "Telegram", ""))
        assertFalse(EventLogPolicy.matches(renamed.copy(pkg = "com.example.chat"), "WhatsApp", ""))
        // "Mumbai Office" is not Mum.
        assertFalse(EventLogPolicy.matches(r.copy(conversation = "Mumbai Office", sender = "Mumbai Office"), "", "Mum"))
    }

    private fun call(category: String, title: String = "Mum", ongoing: Boolean = false, whenMs: Long = 0) =
        EventLogPolicy.Posted(
            "com.google.android.dialer", "Phone", title, "", false, emptyList(), "", 1_000L, ongoing, false, false,
            category = category, whenMs = whenMs,
        )

    @Test
    fun callsAreKeptOnlyWithTheirOwnSwitch() {
        val missed = EventLogPolicy.entries(call("missed_call"), notifications = true, calls = true).single()
        assertEquals("call", missed.source)
        assertEquals("missed_call", missed.kind)
        assertEquals("Mum", missed.conversation)
        // Off, a ringing call is not kept at all; a missed call is an ordinary alert as before.
        assertTrue(EventLogPolicy.entries(call("call", ongoing = true), notifications = true, calls = false).isEmpty())
        assertEquals("alert", EventLogPolicy.entries(call("missed_call"), notifications = true, calls = false).single().kind)
        // Only calls on: a message is not kept.
        assertTrue(EventLogPolicy.entries(posted(text = "hi"), notifications = false, calls = true).isEmpty())
    }

    @Test
    fun aRingingCallReRepostedIsOneCallPerTenMinutes() {
        val a = EventLogPolicy.callEntry(call("call", ongoing = true, whenMs = 60_000))!!
        val b = EventLogPolicy.callEntry(call("call", ongoing = true, whenMs = 61_000))!!
        val later = EventLogPolicy.callEntry(call("call", ongoing = true, whenMs = 60_000 + EventLogPolicy.CALL_BUCKET_MS))!!
        assertEquals(a.dedupeKey, b.dedupeKey)
        assertFalse(a.dedupeKey == later.dedupeKey)
        assertNull(EventLogPolicy.callEntry(call("call", title = " ")))
    }

    @Test
    fun calendarArrivalAndScreenEntries() {
        val ev = EventLogPolicy.calendarEntry(7, "Physics test", "Room 4", 5_000, allDay = false)!!
        assertEquals("calendar", ev.source)
        assertEquals("Room 4", ev.text)
        assertEquals(ev.dedupeKey, EventLogPolicy.calendarEntry(7, "Physics test", "Room 4", 5_000, false)!!.dedupeKey)
        assertNull(EventLogPolicy.calendarEntry(8, "  ", "", 5_000, false))
        assertEquals("all day", EventLogPolicy.calendarEntry(9, "Holiday", "", 5_000, true)!!.text)
        assertEquals("arrival", EventLogPolicy.arrivalEntry(120_000).source)
        val seen = EventLogPolicy.screenEntry("com.android.chrome", "Chrome", "x".repeat(900), 1L)!!
        assertEquals(EventLogPolicy.MAX_TEXT, seen.text.length)
        assertNull(EventLogPolicy.screenEntry("com.android.chrome", "Chrome", "  ", 1L))
    }

    @Test
    fun aQueryCanBeNarrowedToSources() {
        assertEquals(setOf("call", "calendar"), EventLogPolicy.sources("calls, calendar"))
        assertEquals(setOf("call"), EventLogPolicy.sources("call"))
        assertTrue(EventLogPolicy.sources("nonsense,").isEmpty())
        val missed = EventLogPolicy.entries(call("missed_call"), calls = true).single()
        assertTrue(EventLogPolicy.matches(missed, "", "Mum", setOf("call")))
        assertFalse(EventLogPolicy.matches(missed, "", "Mum", setOf("notification")))
        assertTrue(EventLogPolicy.matches(missed, "", "", emptySet()))
    }

    @Test
    fun forgetNeedsSomethingNamedAndCoversItsSpanOnly() {
        val now = 10L * 3_600_000
        assertNull(EventLogPolicy.forget("", "", "", "", 0, false, now))
        assertNotNull(EventLogPolicy.forget("", "", "", "", 0, true, now))
        val f = EventLogPolicy.forget("", "Mum", "", "", 2, false, now)!!
        val msg = EventLogPolicy.entries(posted(listOf(EventLogPolicy.Msg("", "hi", now - 3_600_000)))).single()
        assertTrue(EventLogPolicy.forgotten(f, msg))
        // Older than the span, or someone else: kept.
        assertFalse(EventLogPolicy.forgotten(f, msg.copy(atMs = now - 3 * 3_600_000)))
        assertFalse(EventLogPolicy.forgotten(f, msg.copy(conversation = "Priya", sender = "Priya")))
        // A source names the switch's source; words match the text or title.
        val calls = EventLogPolicy.forget("", "", "", "calls", 0, false, now)!!
        assertEquals("call", calls.source)
        assertFalse(EventLogPolicy.forgotten(calls, msg))
        val about = EventLogPolicy.forget("", "", "HI", "", 0, false, now)!!
        assertTrue(EventLogPolicy.forgotten(about, msg))
        // A tombstone outlives everything it covers, then goes.
        assertFalse(EventLogPolicy.forgetExpired(f, now + EventLogPolicy.KEEP_MS))
        assertTrue(EventLogPolicy.forgetExpired(f, now + EventLogPolicy.KEEP_MS + 1))
    }
}

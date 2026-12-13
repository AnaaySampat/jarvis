package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
        // "Mumbai Office" is not Mum.
        assertFalse(EventLogPolicy.matches(r.copy(conversation = "Mumbai Office", sender = "Mumbai Office"), "", "Mum"))
    }
}

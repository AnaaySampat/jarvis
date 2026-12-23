package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DemoMatchingTest {
    private val app = "com.whatsapp"
    private fun id(name: String) = "$app:id/$name"
    private fun node(id: String, text: String = "", desc: String = "", editable: Boolean = false) =
        DemoNode(id, desc, text, editable, password = false)

    /** WhatsApp's search results for "dad": the box still says it, one chat row says it. */
    private val results = listOf(
        node(id("search_input"), text = "dad", editable = true),
        node(id("contact_row_container")),
        node(id("conversations_row_contact_name"), text = "Dad"),
        node(id("single_msg_tv"), text = "See you at dinner"),
        node(id("contact_row_container")),
        node(id("conversations_row_contact_name"), text = "Dadi Ma"),
        node(id("contact_row_container")),
        node(id("conversations_row_contact_name"), text = "Daddy Cool"),
    )

    @Test
    fun aTappedRowIsNamedByTheValueTypedBeforeIt() {
        val ref = DemoMatching.textRef(
            clicked = listOf("Dad", "See you at dinner", "10:42"),
            typed = listOf("dad" to 1),
            screens = listOf(results),
            app = app,
        )!!
        assertEquals("typed", ref.getString("source"))
        assertEquals(1, ref.getInt("event"))
        assertEquals(id("conversations_row_contact_name"), ref.getString("resourceId"))
        assertEquals(1, ref.getInt("count"))
        // Only which value matched: never the words.
        assertEquals(setOf("source", "event", "resourceId", "count"), ref.keys().asSequence().toSet())
    }

    @Test
    fun aRowThatDoesntSayTheTypedValueIsNotGuessed() {
        // Typed part of a name: no row says it whole.
        assertNull(DemoMatching.textRef(listOf("Dad"), listOf("da" to 1), listOf(results), app))
        // The tapped row says something else.
        assertNull(DemoMatching.textRef(listOf("Dadi Ma"), listOf("dad" to 1), listOf(results), app))
    }

    @Test
    fun typingCountsOnlyTextFieldsWhereThereIsOne() {
        val field = DemoNode(id("alarm_name"), "", "", editable = true, password = false)
        val label = DemoNode(id("alarm_name"), "", "Alarm name", editable = false, password = false)
        assertEquals(1, DemoMatching.count(listOf(field, label), id("alarm_name"), "", typing = true))
        assertEquals(2, DemoMatching.count(listOf(field, label), id("alarm_name"), "")) // a tap could mean either
        assertEquals(2, DemoMatching.count(listOf(field, field), id("alarm_name"), "", typing = true))
        assertEquals(1, DemoMatching.count(listOf(label), id("alarm_name"), "", typing = true))
    }

    @Test
    fun withoutTheClicksWordsOnlyOneMatchingViewCounts() {
        assertEquals(
            id("conversations_row_contact_name"),
            DemoMatching.textRef(emptyList(), listOf("dad" to 1), listOf(results), app)!!.getString("resourceId"),
        )
        val twice = results + node(id("conversations_row_contact_name"), text = "Dad")
        assertNull(DemoMatching.textRef(emptyList(), listOf("dad" to 1), listOf(twice), app))
        // With the click's words, two rows saying it are reported as two (the compiler refuses).
        assertEquals(2, DemoMatching.textRef(listOf("Dad"), listOf("dad" to 1), listOf(twice), app)!!.getInt("count"))
    }

    @Test
    fun aLaterScreenIsTriedWhenTheSettledOneMissedTheRow() {
        val early = listOf(node(id("search_input"), text = "da", editable = true))
        val ref = DemoMatching.textRef(listOf("Dad"), listOf("dad" to 1), listOf(early, results), app)
        assertEquals(id("conversations_row_contact_name"), ref!!.getString("resourceId"))
    }

    @Test
    fun aGoneButtonIsNamedByItsClickDescription() {
        val chat = listOf(node(id("entry"), editable = true), node(id("send"), desc = "Send"))
        assertEquals(id("send") to "Send", DemoMatching.anchorFromEvent("Send", chat, emptySet()))
        // Not on the screen the user saw: the description alone.
        assertEquals("" to "Send", DemoMatching.anchorFromEvent("Send", emptyList(), emptySet()))
        // Two controls with that description and different ids: no id.
        val two = chat + node(id("send_media"), desc = "Send")
        assertEquals("" to "Send", DemoMatching.anchorFromEvent("Send", two, emptySet()))
        assertNull(DemoMatching.anchorFromEvent("", chat, emptySet()))
    }

    @Test
    fun descriptionsThatCarryContentAreNotKept() {
        assertEquals("Send", DemoMatching.keptDescription(" Send ", emptySet()))
        assertEquals("", DemoMatching.keptDescription("Dad", setOf("dad")))
        assertEquals("", DemoMatching.keptDescription("Voice message 0:12", emptySet()))
        assertEquals("", DemoMatching.keptDescription("Tap here to open the chat with your contact", emptySet()))
    }

    @Test
    fun aScrollAfterTheFieldTookTheFocusIsNotTheUsers() {
        // Tap "Add alarm" (0), focus the name, the page moves (1), then the typing arrives.
        assertTrue(DemoMatching.scrolledByTyping("scroll", 1, fieldFocusedAt = 1))
        // Scrolled to the field first, then focused it: the replay needs that scroll.
        assertFalse(DemoMatching.scrolledByTyping("scroll", 1, fieldFocusedAt = 2))
        assertFalse(DemoMatching.scrolledByTyping("tap", 1, fieldFocusedAt = 1))
        assertFalse(DemoMatching.scrolledByTyping("scroll", 0, fieldFocusedAt = -1))
        assertFalse(DemoMatching.scrolledByTyping(null, -1, fieldFocusedAt = 0))
    }
}

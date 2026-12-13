package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StandingIntentsTest {

    private val day = 86_400_000L
    private val home = StandingIntents.Watch("h", "home", "", "the prescription", 0, 10 * day, day, 3)
    private val mum = StandingIntents.Watch("m", "message", "Mum", "ask about Sunday", 0, 10 * day, day, 1)

    @Test
    fun readsJsListAndDropsWhatItCannotUse() {
        val json = StandingIntents.toJson(listOf(home, mum))
        assertEquals(listOf(home, mum), StandingIntents.parse(json))
        val odd = """[{"id":"x","on":"mention"},{"on":"home"},"nope",{"id":"h2","on":"home","left":1}]"""
        assertEquals(listOf("h2"), StandingIntents.parse(odd).map { it.id })
        assertEquals(emptyList<StandingIntents.Watch>(), StandingIntents.parse("not json"))
    }

    @Test
    fun anEventFiresOnlyItsOwnArmedIntents() {
        val list = listOf(home, mum)
        assertEquals(listOf("h"), StandingIntents.due(list, "home", day).map { it.id })
        assertEquals(listOf("m"), StandingIntents.due(list, "message", day, listOf("Mum (2 messages)")).map { it.id })
        // Exactly the person: "Mumbai Office" is not Mum.
        assertTrue(StandingIntents.due(list, "message", day, listOf("Mumbai Office")).isEmpty())
        // Expired, or not yet past its cooldown.
        assertTrue(StandingIntents.due(list, "home", 10 * day).isEmpty())
        assertTrue(StandingIntents.due(listOf(home.copy(notBefore = 2 * day)), "home", day).isEmpty())
    }

    @Test
    fun firingWaitsOutTheCooldownAndUsesUpFires() {
        val after = StandingIntents.afterFiring(listOf(home, mum), listOf(home, mum), day)
        // Mum had one fire left: gone. Home has two more, not before tomorrow.
        assertEquals(listOf(home.copy(notBefore = 2 * day, left = 2)), after)
        assertTrue(StandingIntents.due(after, "home", day + 1).isEmpty())
        assertEquals(1, StandingIntents.due(after, "home", 2 * day).size)
    }

    @Test
    fun onlyAMessagingAppCanStandForSomeoneMessaging() {
        assertEquals("WhatsApp", StandingIntents.messageApp("com.whatsapp"))
        assertEquals("Messages", StandingIntents.messageApp("com.google.android.apps.messaging"))
        assertEquals("Gmail", StandingIntents.messageApp("com.google.android.gm"))
        // Any other app can post a notification titled "Mum": it isn't a message.
        assertNull(StandingIntents.messageApp("com.example.anything"))
        assertNull(StandingIntents.messageApp("com.jarvis.app"))
        assertNull(StandingIntents.messageApp(""))
    }
}

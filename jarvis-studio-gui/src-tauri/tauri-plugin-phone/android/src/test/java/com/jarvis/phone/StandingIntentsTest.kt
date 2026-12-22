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
    fun aMessageThatCameWhileTheListenerWasAwayStillFires() {
        // Swiped from Recents, JARVIS's process ends; Android binds the listener again a
        // second or more later and never replays what was posted in between.
        val asked = mum.copy(created = day)
        val came = StandingIntents.Heard("Mum", day + 7_000)
        assertEquals(listOf("m"), StandingIntents.missed(listOf(home, asked), listOf(came)).map { it.id })
        // Someone else's isn't Mum's.
        assertTrue(StandingIntents.missed(listOf(asked), listOf(came.copy(who = "Mumbai Office"))).isEmpty())
        // Already showing when the user asked: not the message being waited for.
        assertTrue(StandingIntents.missed(listOf(asked), listOf(came.copy(at = day - 1))).isEmpty())
        // In a group the names go with their own times: Mum's was the old one.
        val group = listOf(StandingIntents.Heard("Mum", day - 1), StandingIntents.Heard("Priya", day + 7_000))
        assertTrue(StandingIntents.missed(listOf(asked), group).isEmpty())
    }

    @Test
    fun aMessageThatAlreadyFiredDoesNotFireAgainWhenTheListenerComesBack() {
        val often = mum.copy(created = day, left = 3)
        val came = listOf(StandingIntents.Heard("Mum", day + 7_000))
        val fired = StandingIntents.due(listOf(often), "message", day + 7_500, listOf("Mum"))
        val after = StandingIntents.afterFiring(listOf(often), fired, day + 7_500)
        assertEquals(1, after.size)
        assertTrue(StandingIntents.missed(after, came).isEmpty())
        // Nor once its cooldown is over: the message came before that.
        assertTrue(StandingIntents.missed(after, came + StandingIntents.Heard("Mum", day + 8_000)).isEmpty())
        // The next one after the cooldown does.
        assertEquals(1, StandingIntents.missed(after, listOf(StandingIntents.Heard("Mum", 2 * day + 8_000))).size)
    }

    @Test
    fun whenItWasAskedSurvivesTheStoredList() {
        val asked = mum.copy(created = day)
        assertEquals(listOf(asked), StandingIntents.parse(StandingIntents.toJson(listOf(asked))))
        // A list stored before this field was sent.
        assertEquals(0L, StandingIntents.parse("""[{"id":"h2","on":"home","left":1}]""").single().created)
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

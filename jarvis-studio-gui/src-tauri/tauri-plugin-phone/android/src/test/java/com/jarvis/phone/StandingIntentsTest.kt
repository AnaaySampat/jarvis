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

    private val me = WhatsAppInbox.Who(null, "You")
    private val fromMum = WhatsAppInbox.Who("mum-key", "Mum")

    @Test
    fun theUsersOwnMessageIsNotTheOtherPersonMessaging() {
        val now = day + 60_000
        val hers = StandingIntents.Shown(fromMum, day)
        // Replied from the shade: the newest is the user's, with no person or as themselves.
        for (own in listOf(null, me)) {
            val chat = listOf(hers, StandingIntents.Shown(own, day + 5_000))
            assertEquals(listOf(StandingIntents.Heard("Mum", day)), StandingIntents.heardIn("Mum", false, me, chat, now))
        }
        assertTrue(StandingIntents.heardIn("Mum", false, me, listOf(StandingIntents.Shown(null, day)), now).isEmpty())
        // In a group too, by the account's key when the app gives one.
        val self = WhatsAppInbox.Who("my-key", "Mum") // the user, on Mum's phone
        val group = listOf(StandingIntents.Shown(WhatsAppInbox.Who("my-key", "Me"), day), StandingIntents.Shown(WhatsAppInbox.Who("p", "Priya"), day))
        assertEquals(listOf("Priya"), StandingIntents.heardIn("Family", true, self, group, now).map { it.who })
        // Someone else's still counts, and an old one doesn't.
        assertEquals(1, StandingIntents.heardIn("Mum", false, me, listOf(hers), now).size)
        assertTrue(StandingIntents.heardIn("Mum", false, me, listOf(hers), now + 10 * 60_000).isEmpty())
    }

    @Test
    fun aMessageShownAgainIsNotSomeoneMessagingAgain() {
        val looked = StandingIntents.Looked(cap = 2)
        val first = StandingIntents.Heard("Mum", day)
        assertEquals(listOf(first), looked.unseen("a", listOf(first)))
        // The user replied, or another chat had news: the app posts Mum's again.
        assertTrue(looked.unseen("a", listOf(first)).isEmpty())
        val next = StandingIntents.Heard("Mum", day + 1)
        assertEquals(listOf(next), looked.unseen("a", listOf(first, next)))
        assertTrue(looked.unseen("a", emptyList()).isEmpty())
        assertTrue(looked.unseen("a", listOf(next)).isEmpty())
        // Each notification by itself, and only so many kept.
        assertEquals(1, looked.unseen("b", listOf(first)).size)
        assertEquals(1, looked.unseen("c", listOf(first)).size)
        assertEquals(1, looked.unseen("a", listOf(next)).size)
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

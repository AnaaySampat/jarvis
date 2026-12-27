package com.jarvis.phone

import com.jarvis.phone.NoticesCore.Event
import com.jarvis.phone.NoticesCore.Seen
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.TimeZone

/** The rules are tested in `core/src/notice/tests.rs`; here the facts go across over JNI, the
 *  answer comes back whole, and the state between looks is kept. */
class NoticesCoreTest {
    private val india = TimeZone.getTimeZone("Asia/Kolkata")
    private val day = 24 * 60L
    private val mon = 20_850 * day // 2027-02-01, a Monday
    private val tue = mon + day

    private fun seen(
        now: Long, alarm: Long? = null, canRing: Boolean = true, calendar: List<Event> = emptyList(),
    ) = Seen(now, canRing, alarm, alarmChanged = false, h24 = false, calendar = calendar)

    /** Vectors at 7:30 on Tuesday. */
    private fun state() = NoticesCore.read(null).put(
        "facts",
        JSONObject(
            """{"agenda":{"tuesday":[{"time":"07:30","end":"09:00","task":"Vectors","date":"2027-02-02",
               "source":"timetable","kind":"lecture"}]},"days":[{"date":"2027-02-08","classes":[]}],"askAt":null}""",
        ),
    )

    private fun look(s: JSONObject, seen: Seen) = NoticesCore.look(s, NoticesCore.facts(s, seen, null))!!

    @Test fun theClockOnTheWallGoesThereAndBack() {
        val ms = 1_801_440_000_000L + 90_000L // 2027-02-01 00:01:30 UTC is 05:31 in India
        val local = NoticesCore.localMinute(ms, india)
        assertEquals(mon + 5 * 60 + 31, local)
        assertEquals(ms - 30_000L, NoticesCore.epoch(local, india))
        assertEquals(5 to 31, NoticesCore.hour(local) to NoticesCore.minute(local))
        // 02:30 on the night the clocks go forward doesn't exist: still a moment that night.
        val berlin = TimeZone.getTimeZone("Europe/Berlin")
        val gap = NoticesCore.localMinute(1_806_199_200_000L, berlin) / day * day + 2 * 60 + 30
        assertTrue(NoticesCore.localMinute(NoticesCore.epoch(gap, berlin), berlin) - gap in 0..60)
    }

    @Test fun aClassBeforeTheAlarmRingsAndIsKeptAsSaid() {
        val s = state()
        val l = look(s, seen(mon + 21 * 60, alarm = tue + 8 * 60))
        val n = l.ring!!
        assertEquals("Vectors starts at 7:30 AM tomorrow, but your first alarm is 8:00 AM.", n.getString("text"))
        assertEquals("Add 6:30 AM alarm", n.getString("button"))
        assertEquals(tue + 6 * 60 + 30, n.getJSONObject("act").getLong("at"))
        assertEquals(1, l.card.length())
        assertTrue(NoticesCore.isUp(s, n.getString("key")))
        // Read back from storage it isn't said twice, and an alarm set since takes it down.
        val later = NoticesCore.read(s.toString())
        assertNull(look(later, seen(mon + 21 * 60 + 40, alarm = tue + 8 * 60)).ring)
        // A restart took it off the screen: the same one goes back up.
        val back = look(NoticesCore.read(s.toString()), seen(mon + 21 * 60 + 40, alarm = tue + 8 * 60).copy(restarted = true))
        assertNull(back.ring)
        assertEquals(listOf(n.getString("key")), back.update.map { it.getString("key") })
        val down = look(later, seen(mon + 21 * 60 + 41, alarm = tue + 6 * 60 + 30))
        assertEquals(listOf(n.getString("key")), down.down)
        assertFalse(NoticesCore.isUp(later, n.getString("key")))
        val counts = NoticesCore.counts(later).getJSONObject(0)
        assertEquals("alarm" to 1, counts.getString("kind") to counts.getInt("acted"))
    }

    @Test fun theCalendarAndTheLeadTimeGoAcross() {
        val s = NoticesCore.read(null).put("lead", 90)
        val kite = Event(4, "Kite practice", tue + 7 * 60, tue + 8 * 60, allDay = false, declined = false)
        val at = seen(mon + 21 * 60, alarm = tue + 7 * 60 + 15, calendar = listOf(kite))
        assertEquals("Add 5:30 AM alarm", look(s, at).ring!!.getString("button"))
        val declined = at.copy(calendar = listOf(kite.copy(declined = true)))
        assertNull(look(NoticesCore.read(null), declined).ring)
    }

    @Test fun aKindIsSwitchedOffAndOnAgainAsNew() {
        val s = NoticesCore.switch(state(), "alarm", false, 0)
        assertEquals(0, look(s, seen(mon + 22 * 60 + 30)).card.length())
        NoticesCore.switch(s, "alarm", true, mon)
        assertEquals(mon, s.getJSONObject("history").getJSONObject("since").getLong("alarm"))
        assertNotNull(look(s, seen(mon + 22 * 60 + 30)).ring)
        NoticesCore.switch(s, "no such kind", false, mon)
        assertEquals(emptySet<String>(), NoticesCore.kinds(s, "off"))
    }

    @Test fun aKindThatWentQuietIsSwitchedOffAndSaidOnce() {
        val s = state()
        val no = """{"key":"k","kind":"alarm","parts":["p"],"at":$mon,"end":"no"}"""
        s.put("history", JSONObject("""{"told":[$no,$no,$no,$no]}"""))
        assertNull(look(s, seen(mon + 22 * 60 + 30)).ring)
        assertEquals(setOf("alarm"), NoticesCore.kinds(s, "off"))
        assertEquals(setOf("alarm"), NoticesCore.kinds(s, "quieted"))
        s.put("quieted", JSONArray())
        look(s, seen(mon + 22 * 60 + 40))
        assertEquals(emptySet<String>(), NoticesCore.kinds(s, "quieted"))
    }

    @Test fun aYesIsKeptUntilTheAppHasIt() {
        val s = state()
        val n = JSONObject("""{"key":"k","kind":"revise","parts":["p"],"title":"t","text":"x","act":{"do":"revise","blocks":[]}}""")
        NoticesCore.keepYes(s, n)
        NoticesCore.keepYes(s, n)
        assertEquals(1, s.getJSONArray("yes").length())
        assertFalse(s.getJSONArray("yes").getJSONObject(0).has("text"))
        assertTrue(NoticesCore.heard(s, n, "yes", mon))
        look(s, seen(mon + 60)) // the core reads a kept yes
        NoticesCore.drop(s, setOf("other"))
        assertEquals(1, s.getJSONArray("yes").length())
        // About the same test, but for another topic: both stay, and go one by one.
        val other = JSONObject(n.toString()).put(
            "act",
            JSONObject("""{"do":"revise","blocks":[{"date":"2027-02-02","start":"17:00","end":"17:40","topic":"Optics","why":""}]}"""),
        )
        NoticesCore.keepYes(s, other)
        assertEquals(2, s.getJSONArray("yes").length())
        NoticesCore.drop(s, setOf(s.getJSONArray("yes").getJSONObject(0).getString("id")))
        assertTrue(s.getJSONArray("yes").getJSONObject(0).get("act").toString().contains("Optics"))
        NoticesCore.drop(s, setOf(s.getJSONArray("yes").getJSONObject(0).getString("id")))
        assertEquals(0, s.getJSONArray("yes").length())
    }

    @Test fun aNoticeThatIsUpIsWrittenAgainWhenItChanges() {
        val s = state()
        assertEquals("alarm", look(s, seen(mon + 21 * 60, alarm = tue + 7 * 60 + 15)).ring!!.getString("kind"))
        s.put("lead", 90)
        val now = look(s, seen(mon + 21 * 60 + 1, alarm = tue + 7 * 60 + 15))
        assertNull(now.ring)
        assertEquals("Add 6:00 AM alarm", now.update.single().getString("button"))
    }

    @Test fun aQuestionJustAskedKeepsItQuiet() {
        val at = mon + 21 * 60
        val s = state()
        val look = NoticesCore.look(s, NoticesCore.facts(s, seen(at, alarm = tue + 435).copy(asked = at - 5), null))!!
        assertNull(look.ring)
        assertEquals(at + 25, look.next)
    }

    @Test fun answersGivenWithJarvisClosedCount() {
        val s = state()
        assertNull(NoticesCore.withPending(s, emptyList()))
        val shaky = StudyEveningCore.Answer("2027-02-01|heat", "Heat", "2027-02-01", "shaky", 5)
        assertEquals("shaky", NoticesCore.withPending(s, listOf(shaky))!!.getJSONObject(0).getString("answer"))
    }

    @Test fun noAnswerFromTheCoreChangesNothing() {
        val s = state()
        val before = s.toString()
        for (answer in listOf(null, JSONObject.NULL, "x", JSONObject(), JSONObject("""{"history":{}}"""))) {
            assertNull(NoticesCore.kept(s, answer))
        }
        assertFalse(NoticesCore.heard(s, JSONObject("""{"key":"k","kind":"nonsense"}"""), "no", mon))
        assertEquals(before, s.toString())
    }

    @Test fun aDamagedStateStartsAgain() {
        for (json in listOf("", "[]", "{", """{"lead":7,"off":3}""")) {
            val s = NoticesCore.read(json)
            assertEquals(NoticesCore.LEAD, s.getInt("lead"))
            look(s, seen(mon))
        }
    }

    @Test fun nothingOfItIsInTheTag() {
        val tag = NoticesCore.tag("revise|2027-02-04|heat")
        assertTrue(tag.matches(Regex("notice:[0-9a-f]{32}")))
        assertTrue(NoticesCore.link("a", "yes") != NoticesCore.link("a", "no"))
    }
}

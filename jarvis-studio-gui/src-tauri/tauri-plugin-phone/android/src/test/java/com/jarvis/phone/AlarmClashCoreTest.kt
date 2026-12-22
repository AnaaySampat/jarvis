package com.jarvis.phone

import com.jarvis.phone.AlarmClashCore.Event
import com.jarvis.phone.AlarmClashCore.Facts
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

/** The cases of `core/src/schedule/alarm_clash.rs`'s tests, asked over JNI: the facts go
 *  across and the answer comes back whole. */
class AlarmClashCoreTest {
    private val day = 1_797_465_600_000L // 2026-12-17 00:00 UTC
    private val h = 3_600_000L
    private val m = 60_000L

    private fun facts(alarmAt: Long, vararg events: Event) =
        Facts(day - 3 * h, alarmAt, day, day + 24 * h, events.toList())

    @Test fun onlyTheOfferedAlarmRetiresTheButton() {
        val offered = day + 6 * h + 15 * m
        assertEquals(false, AlarmClashCore.offerTaken(0L, 0L))
        assertEquals(false, AlarmClashCore.offerTaken(offered, offered + h))
        assertEquals(true, AlarmClashCore.offerTaken(offered, offered))
    }

    @Test fun theMasterplanExample() {
        val c = AlarmClashCore.clash(facts(day + 7 * h + 15 * m, Event(" Mock test ", day + 7 * h)))!!
        assertEquals("Mock test", c.title)
        assertEquals(day + 7 * h, c.eventAt)
        assertEquals(day + 6 * h + 15 * m, c.suggestAt)
        assertEquals("${day + 7 * h}|${day + 7 * h + 15 * m}", c.key)
    }

    @Test fun roundsDownToFiveMinutes() {
        val c = AlarmClashCore.clash(facts(day + 8 * h, Event("x", day + 7 * h + 7 * m)))!!
        assertEquals(day + 6 * h + 20 * m, c.suggestAt)
    }

    @Test fun earliestClashWinsAndATieAtTheAlarmCounts() {
        assertEquals("a", AlarmClashCore.clash(facts(day + 7 * h, Event("b", day + 7 * h), Event("a", day + 6 * h + 30 * m)))!!.title)
        assertEquals("b", AlarmClashCore.clash(facts(day + 7 * h, Event("b", day + 7 * h)))!!.title)
    }

    @Test fun nothingToSay() {
        val at = day + 7 * h
        for (e in listOf(
            Event("after", at + m),
            Event("all day", day + 6 * h, allDay = true),
            Event("declined", day + 6 * h, declined = true),
            Event("late night", day + 1 * h),
            Event("yesterday", day - h),
            Event("day after", day + 30 * h),
        )) assertNull(e.title, AlarmClashCore.clash(facts(at, e)))
        val e = Event("x", day + 6 * h)
        for (alarm in listOf(0L, -1L, day + 31 * h, day - 2 * h)) assertNull(AlarmClashCore.clash(facts(alarm, e)))
        assertNull(AlarmClashCore.clash(facts(at, e).copy(now = day + 5 * h + 30 * m)))
    }

    @Test fun anythingButAClashIsNoOffer() {
        for (answer in listOf(null, JSONObject.NULL, "x", JSONObject(), JSONObject("""{"title":"x","eventAt":1.0,"alarmAt":2.0}"""))) {
            assertNull(AlarmClashCore.fromCore(answer))
        }
    }

    @Test fun theFactsCarryEveryField() {
        val a = AlarmClashCore.facts(facts(day + 7 * h, Event("x", day + 6 * h, declined = true)))
        assertEquals(day + 7 * h, a.getLong("alarmAt"))
        assertEquals(day, a.getLong("dayStart"))
        assertEquals(true, a.getJSONArray("events").getJSONObject(0).getBoolean("declined"))
    }

    @Test fun theNextMorningIsTomorrowExceptInTheSmallHours() {
        val ist = TimeZone.getTimeZone("Asia/Kolkata")
        fun at(d: Int, hour: Int) = Calendar.getInstance(ist).apply { clear(); set(2026, 11, d, hour, 0, 0) }.timeInMillis
        assertEquals(at(17, 0) to at(18, 0), AlarmClashCore.nextMorning(at(16, 21), ist))
        assertEquals(at(16, 0) to at(17, 0), AlarmClashCore.nextMorning(at(16, 1), ist))
        assertEquals(at(17, 0) to at(18, 0), AlarmClashCore.nextMorning(at(16, 4), ist))
    }
}

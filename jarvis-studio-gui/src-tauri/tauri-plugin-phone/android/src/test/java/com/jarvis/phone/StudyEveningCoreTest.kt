package com.jarvis.phone

import com.jarvis.phone.StudyEveningCore.Ack
import com.jarvis.phone.StudyEveningCore.Answer
import com.jarvis.phone.StudyEveningCore.Day
import com.jarvis.phone.StudyEveningCore.State
import com.jarvis.phone.StudyEveningCore.Topic
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

/** What is asked is the core's own test (`core/src/study`); these hold that the facts go
 *  across, the answer comes back, and what the phone keeps of it. */
class StudyEveningCoreTest {
    private val ist = TimeZone.getTimeZone("Asia/Kolkata")
    private val berlin = TimeZone.getTimeZone("Europe/Berlin")

    private fun at(tz: TimeZone, month: Int, day: Int, hour: Int, minute: Int = 0) =
        Calendar.getInstance(tz).apply { clear(); set(2026, month - 1, day, hour, minute, 0) }.timeInMillis

    private val limits = Topic("2026-12-14|limits", "Limits")
    private val optics = Topic("2026-12-14|ray-optics", "Ray Optics")
    private val waves = Topic("2026-12-16|waves", "Waves")
    private val week = State(
        on = true, askAt = 20 * 60 + 30,
        days = listOf(Day("2026-12-14", listOf(limits, optics)), Day("2026-12-16", listOf(waves))),
    )

    private fun answer(id: String, at: Long, answer: String = "good") = Answer(id, "Limits", "2026-12-14", answer, at)

    // ── The core, over JNI ──

    @Test fun theCoreAsksEachTopicOnceItIsTime() {
        val early = StudyEveningCore.plan(week, at(ist, 12, 14, 20, 29), ist)!!
        assertEquals(emptyList<Any>(), early.ask)
        assertEquals("2026-12-14", early.next)

        val due = StudyEveningCore.plan(week, at(ist, 12, 14, 20, 30), ist)!!
        assertEquals(listOf(limits.id, optics.id), due.ask.map { it.id })
        assertEquals(listOf("Limits", "Ray Optics"), due.ask.map { it.topic })
        assertEquals(setOf("2026-12-14"), due.ask.map { it.date }.toSet())
        assertTrue(due.ask.all { it.title.isNotBlank() && it.text.isNotBlank() })
        assertEquals("2026-12-16", due.next)
    }

    @Test fun whatIsDoneIsNotAskedAgain() {
        val now = at(ist, 12, 14, 21)
        val one = StudyEveningCore.markDone(week, listOf(limits.id), "2026-12-14")
        assertEquals(listOf(optics.id), StudyEveningCore.plan(one, now, ist)!!.ask.map { it.id })
        val all = StudyEveningCore.markDone(week, listOf(limits.id, optics.id, waves.id), "2026-12-14")
        assertEquals(StudyEveningCore.Plan(emptyList(), null), StudyEveningCore.plan(all, now, ist))
    }

    @Test fun anythingButAPlanAsksNothing() {
        for (answer in listOf(null, JSONObject.NULL, "x", JSONObject(), JSONObject("""{"next":"2026-12-14"}"""))) {
            assertNull(StudyEveningCore.fromCore(answer))
        }
        val odd = StudyEveningCore.fromCore(JSONObject("""{"ask":[{"id":"","title":"x"},{"id":"a"},7],"next":"soon"}"""))
        assertEquals(StudyEveningCore.Plan(emptyList(), null), odd)
    }

    @Test fun theFactsAreInThePhonesOwnTime() {
        // 20:00 UTC on the 14th is already the 15th in India.
        val utc = TimeZone.getTimeZone("UTC")
        val f = StudyEveningCore.facts(week.copy(done = mapOf("a" to "2026-12-13")), at(utc, 12, 14, 20), ist)
        assertEquals("2026-12-15", f.getString("today"))
        assertEquals(90, f.getInt("minutes"))
        assertEquals(1230, f.getInt("askAt"))
        assertEquals("a", f.getJSONArray("done").getString(0))
        val day = f.getJSONArray("days").getJSONObject(0)
        assertEquals("2026-12-14", day.getString("date"))
        assertEquals("Ray Optics", day.getJSONArray("topics").getJSONObject(1).getString("topic"))
    }

    // ── The alarm ──

    @Test fun theAlarmKeepsItsWallClockTimeOverAClockChange() {
        // Berlin goes to summer time on 29 March 2026 and back on 25 October.
        val h = 3_600_000L
        val before = StudyEveningCore.alarmAt("2026-03-28", 1230, berlin)
        assertEquals(at(berlin, 3, 28, 20, 30), before)
        assertEquals(23 * h, StudyEveningCore.alarmAt("2026-03-29", 1230, berlin) - before)
        assertEquals(25 * h, StudyEveningCore.alarmAt("2026-10-25", 1230, berlin) - StudyEveningCore.alarmAt("2026-10-24", 1230, berlin))
        // 02:30 doesn't exist that night: it rings within the hour, not a day off.
        assertEquals(at(berlin, 3, 29, 3, 30), StudyEveningCore.alarmAt("2026-03-29", 150, berlin))
    }

    @Test fun aNewTimeZoneMovesTheAlarmToItsOwnEvening() {
        val offset = (5.5 * 3_600_000).toLong()
        assertEquals(offset, StudyEveningCore.alarmAt("2026-12-14", 1230, TimeZone.getTimeZone("UTC")) - StudyEveningCore.alarmAt("2026-12-14", 1230, ist))
    }

    @Test fun aBadDateOrTimeSetsNoAlarm() {
        for (d in listOf("", "null", "14-12-2026", "2026-13-01", "2026-12-14T20:30")) assertEquals(d, 0L, StudyEveningCore.alarmAt(d, 1230, ist))
        for (m in listOf(-1, 1440)) {
            assertEquals(0L, StudyEveningCore.alarmAt("2026-12-14", m, ist))
            assertFalse(StudyEveningCore.validTime(m))
        }
        assertTrue(StudyEveningCore.validTime(0) && StudyEveningCore.validTime(1439))
    }

    // ── Telling questions apart ──

    @Test fun everyButtonOfEveryQuestionIsItsOwn() {
        // "Aa" and "BB" have the same hashCode, so these ids do too.
        val ids = listOf("2026-12-14|Aa", "2026-12-14|BB", "2026-12-15|Aa", limits.id, optics.id)
        assertEquals(ids[0].hashCode(), ids[1].hashCode())
        assertEquals(ids.size, ids.map { StudyEveningCore.key(it) }.toSet().size)
        val links = ids.flatMap { id -> StudyEveningCore.ANSWERS.map { StudyEveningCore.answerLink(id, it) } }
        assertEquals(ids.size * 3, links.toSet().size)
        assertEquals(StudyEveningCore.key(limits.id), StudyEveningCore.key(limits.id))
    }

    @Test fun whatAndroidMayLogDoesntNameTheTopic() {
        assertTrue(Regex("[0-9a-f]{32}").matches(StudyEveningCore.key(limits.id)))
        assertFalse(StudyEveningCore.answerLink(limits.id, "lost").contains("limits"))
    }

    // ── Asked and answered ──

    @Test fun anAnswerIsKeptUntilExactlyItIsAcknowledged() {
        val s = StudyEveningCore.record(week, answer(limits.id, 100), "2026-12-14")
        assertEquals("2026-12-14", s.done[limits.id])
        for (other in listOf(Ack(limits.id, 99), Ack(limits.id, 101), Ack(optics.id, 100))) {
            assertEquals(s, StudyEveningCore.acknowledge(s, listOf(other)))
        }
        val gone = StudyEveningCore.acknowledge(s, listOf(Ack(limits.id, 100)))
        assertEquals(emptyList<Answer>(), gone.answers)
        assertEquals("the question stays asked", s.done, gone.done)
    }

    @Test fun anAckForTheOldAnswerLeavesTheNewerOne() {
        val first = StudyEveningCore.record(week, answer(limits.id, 100), "2026-12-14")
        // The clock may even have gone back in between, or not moved.
        for (now in listOf(200L, 100L, 40L)) {
            val second = StudyEveningCore.record(first, answer(limits.id, now, "lost"), "2026-12-14")
            val left = StudyEveningCore.acknowledge(second, listOf(Ack(limits.id, 100))).answers
            assertEquals(listOf("lost"), left.map { it.answer })
            assertTrue(left[0].at > 100)
        }
    }

    @Test fun whatWasAskedIsForgottenAfterAWeek() {
        val s = StudyEveningCore.markDone(week, listOf(limits.id, waves.id, "app-only"), "2026-12-20")
        assertEquals(mapOf(limits.id to "2026-12-14", waves.id to "2026-12-16", "app-only" to "2026-12-20"), s.done)
        assertEquals(s to emptySet<String>(), StudyEveningCore.forgetOld(s, "2026-12-21")) // seven days
        val (left, old) = StudyEveningCore.forgetOld(s, "2026-12-22")
        assertEquals(setOf(limits.id), old)
        assertEquals(setOf(waves.id, "app-only"), left.done.keys)
        // Over a month's and a year's end.
        val january = StudyEveningCore.forgetOld(State(done = mapOf("a" to "2026-12-27", "b" to "2026-12-26")), "2027-01-03")
        assertEquals(setOf("b"), january.second)
    }

    // ── The store and what the app sends ──

    @Test fun theStoreComesBackWhole() {
        val s = StudyEveningCore.record(week.copy(nextAt = 1_797_465_600_000L), answer(limits.id, 1_797_465_600_123L, "shaky"), "2026-12-14")
        assertEquals(s, StudyEveningCore.fromJson(StudyEveningCore.toJson(s)))
        for (bad in listOf(null, "", "not json", "[]")) assertEquals(State(), StudyEveningCore.fromJson(bad))
    }

    @Test fun whatTheAppSendsIsReadCarefully() {
        val days = StudyEveningCore.days(
            JSONArray(
                """[{"date":"2026-12-14","topics":[{"id":"a","topic":"Limits"},{"id":"","topic":"x"},{"id":"b"},3]},
                    {"date":"tomorrow","topics":[{"id":"c","topic":"y"}]},{"date":"2026-12-15"},null]""",
            ),
        )
        assertEquals(listOf(Day("2026-12-14", listOf(Topic("a", "Limits"))), Day("2026-12-15", emptyList())), days)
        assertEquals(emptyList<Day>(), StudyEveningCore.days(null))
        assertEquals(listOf(Ack("a", 5), Ack("b", -1)), StudyEveningCore.acks(JSONArray("""[{"id":"a","at":5},{"id":"b"},"c"]""")))
        assertEquals(listOf("a"), StudyEveningCore.ids(JSONArray("""["a",""]""")))
    }
}

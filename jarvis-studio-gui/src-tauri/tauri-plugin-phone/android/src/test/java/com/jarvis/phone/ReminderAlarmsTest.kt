package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ReminderAlarmsTest {
    private fun e(id: String, at: Long, text: String = "x") = ReminderAlarms.Entry(id, text, at)

    @Test fun roundTripsThroughJson() {
        val list = listOf(e("1|pay rent", 1_000L, "pay rent"), e("2|gym", 2_000L, "gym"))
        assertEquals(list, ReminderAlarms.fromJson(ReminderAlarms.toJson(list)))
    }

    @Test fun dropsRowsMissingAnIdTextOrTime() {
        val json = """[{"id":"","text":"a","at":5},{"id":"b","text":" ","at":5},""" +
            """{"id":"c","text":"c"},{"id":"d","text":"d","at":7}]"""
        assertEquals(listOf(e("d", 7, "d")), ReminderAlarms.fromJson(json))
        assertTrue(ReminderAlarms.fromJson("not json").isEmpty())
    }

    @Test fun settingTheSameReminderTwiceKeepsOne() {
        val list = ReminderAlarms.upsert(listOf(e("a", 5), e("b", 6)), e("a", 9))
        assertEquals(listOf(e("b", 6), e("a", 9)), list)
    }

    @Test fun splitsDueFromWaitingOldestFirst() {
        val (due, waiting) = ReminderAlarms.due(listOf(e("late", 50), e("now", 100), e("old", 10), e("later", 101)), 100)
        assertEquals(listOf("old", "late", "now"), due.map { it.id })
        assertEquals(listOf("later"), waiting.map { it.id })
    }
}

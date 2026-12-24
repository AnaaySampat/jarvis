package com.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Calendar
import java.util.TimeZone

/**
 * The half of the evening question without Android in it (StudyEvening.kt keeps the alarm
 * and the notifications). What to ask and which evening is next is the Rust core's,
 * `study.evening` (`core/src/study/revise.rs`), asked over JNI; this side shapes the facts,
 * reads the answer, and keeps what was asked and answered.
 */
object StudyEveningCore {
    val ANSWERS = setOf("good", "shaky", "lost")

    /** What was asked is remembered this many days; the core only ever asks about today. */
    const val KEEP_DAYS = 7
    private const val DAY_MIN = 24 * 60
    private val DATE = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$")

    data class Topic(val id: String, val topic: String)
    data class Day(val date: String, val topics: List<Topic>)
    data class Answer(val id: String, val topic: String, val date: String, val answer: String, val at: Long)
    data class Ack(val id: String, val at: Long)
    data class Question(val id: String, val date: String, val topic: String, val title: String, val text: String)
    data class Plan(val ask: List<Question>, val next: String?)

    /** [done]: ids asked or answered, with the date each was about. [nextAt]: when the
     *  alarm is set for, 0 when none is. */
    data class State(
        val on: Boolean = false,
        val askAt: Int = 0,
        val days: List<Day> = emptyList(),
        val done: Map<String, String> = emptyMap(),
        val answers: List<Answer> = emptyList(),
        val nextAt: Long = 0L,
    )

    // ── The store ──

    fun toJson(s: State): String = JSONObject()
        .put("on", s.on).put("askAt", s.askAt).put("nextAt", s.nextAt)
        .put("days", daysJson(s.days)).put("answers", answersJson(s.answers))
        .put("done", JSONObject().apply { s.done.forEach { (id, date) -> put(id, date) } })
        .toString()

    fun fromJson(json: String?): State {
        val o = runCatching { JSONObject(json ?: return State()) }.getOrNull() ?: return State()
        val done = o.optJSONObject("done") ?: JSONObject()
        return State(
            o.optBoolean("on", false), o.optInt("askAt", 0), days(o.optJSONArray("days")),
            done.keys().asSequence().associateWith { done.optString(it) },
            rows(o.optJSONArray("answers")) {
                Answer(it.optString("id"), it.optString("topic"), it.optString("date"), it.optString("answer"), it.optLong("at"))
            }.filter { it.id.isNotEmpty() && it.answer in ANSWERS },
            o.optLong("nextAt", 0L),
        )
    }

    /** What the app says may be asked. A day without a real date, or a topic without an id
     *  or words, is left out. */
    fun days(a: JSONArray?): List<Day> = rows(a) { d ->
        Day(
            d.optString("date"),
            rows(d.optJSONArray("topics")) { Topic(it.optString("id"), it.optString("topic")) }
                .filter { it.id.isNotBlank() && it.topic.isNotBlank() },
        )
    }.filter { ymd(it.date) != null }

    fun acks(a: JSONArray?): List<Ack> = rows(a) { Ack(it.optString("id"), it.optLong("at", -1L)) }

    fun ids(a: JSONArray?): List<String> =
        (0 until (a?.length() ?: 0)).map { a!!.optString(it) }.filter { it.isNotBlank() }

    fun answersJson(list: List<Answer>) = JSONArray(
        list.map {
            JSONObject().put("id", it.id).put("topic", it.topic).put("date", it.date)
                .put("answer", it.answer).put("at", it.at)
        },
    )

    private fun daysJson(days: List<Day>) = JSONArray(
        days.map { d ->
            JSONObject().put("date", d.date)
                .put("topics", JSONArray(d.topics.map { JSONObject().put("id", it.id).put("topic", it.topic) }))
        },
    )

    private fun <T> rows(a: JSONArray?, read: (JSONObject) -> T): List<T> =
        (0 until (a?.length() ?: 0)).mapNotNull { i -> a!!.optJSONObject(i)?.let(read) }

    // ── The question ──

    /** What the core says about now; null when it gave no answer, and nothing is asked. */
    fun plan(s: State, now: Long, tz: TimeZone): Plan? = fromCore(RustCore.ask("study.evening", facts(s, now, tz)))

    /** The facts as the core reads them. */
    internal fun facts(s: State, now: Long, tz: TimeZone): JSONObject {
        val c = Calendar.getInstance(tz).apply { timeInMillis = now }
        return JSONObject()
            .put("today", RoutineAlarms.isoDate(now, tz))
            .put("minutes", c.get(Calendar.HOUR_OF_DAY) * 60 + c.get(Calendar.MINUTE))
            .put("askAt", s.askAt)
            .put("days", daysJson(s.days))
            .put("done", JSONArray(s.done.keys.toList()))
    }

    internal fun fromCore(answer: Any?): Plan? {
        val v = answer as? JSONObject ?: return null
        val ask = v.optJSONArray("ask") ?: return null
        return Plan(
            rows(ask) {
                Question(it.optString("id"), it.optString("date"), it.optString("topic"), it.optString("title"), it.optString("text"))
            }.filter { it.id.isNotBlank() && it.title.isNotBlank() },
            v.optString("next").takeIf { ymd(it) != null },
        )
    }

    /** [askAt] (minutes since midnight) on [date], as this phone's clock shows it: set on the
     *  day itself, so a clock change in between keeps the wall-clock time. 0 for a bad date. */
    fun alarmAt(date: String, askAt: Int, tz: TimeZone): Long {
        val (y, m, d) = ymd(date) ?: return 0L
        if (!validTime(askAt)) return 0L
        return Calendar.getInstance(tz).apply {
            clear()
            set(y, m - 1, d, askAt / 60, askAt % 60, 0)
        }.timeInMillis
    }

    fun validTime(askAt: Int) = askAt in 0 until DAY_MIN

    /** A name for question [id] that no other question has and that says nothing about the
     *  topic: Android writes notification tags to its log. */
    fun key(id: String): String =
        DeviceLinkCore.hex(MessageDigest.getInstance("SHA-256").digest(id.toByteArray())).take(32)

    /** Tells one button's PendingIntent from every other's. Android compares this link, never
     *  the extras, and a hashed request code could be two topics' at once. */
    fun answerLink(id: String, answer: String) = "jarvis-study:${key(id)}/$answer"

    // ── What was asked and answered ──

    /** [s] with [ids] asked or answered. The date comes from what may be asked; an id not in
     *  there is remembered as of [today]. */
    fun markDone(s: State, ids: Collection<String>, today: String): State {
        val dates = s.days.flatMap { d -> d.topics.map { it.id to d.date } }.toMap()
        return s.copy(done = s.done + ids.associateWith { s.done[it] ?: dates[it] ?: today })
    }

    /** [s] without the ids over [KEEP_DAYS] days old, and those ids. */
    fun forgetOld(s: State, today: String): Pair<State, Set<String>> {
        val oldest = daysBefore(today, KEEP_DAYS) ?: return s to emptySet()
        val (keep, old) = s.done.entries.partition { it.value >= oldest }
        return s.copy(done = keep.associate { it.key to it.value }) to old.map { it.key }.toSet()
    }

    /** [s] with this answer in place of an earlier one to the same question. Its time is
     *  always later than the one it replaces, whatever the clock did, so an ack for the
     *  earlier one can't match it. */
    fun record(s: State, a: Answer, today: String): State {
        val before = s.answers.find { it.id == a.id }
        val at = if (before == null) a.at else maxOf(a.at, before.at + 1)
        return markDone(s, listOf(a.id), a.date.ifEmpty { today })
            .copy(answers = s.answers.filter { it.id != a.id } + a.copy(at = at))
    }

    /** [s] without the answers the app has: exactly those, never a newer one to the same id. */
    fun acknowledge(s: State, acks: List<Ack>): State {
        val had = acks.toSet()
        return s.copy(answers = s.answers.filter { Ack(it.id, it.at) !in had })
    }

    private fun daysBefore(date: String, days: Int): String? {
        val (y, m, d) = ymd(date) ?: return null
        val utc = TimeZone.getTimeZone("UTC")
        val c = Calendar.getInstance(utc).apply {
            clear()
            set(y, m - 1, d)
            add(Calendar.DAY_OF_MONTH, -days)
        }
        return RoutineAlarms.isoDate(c.timeInMillis, utc)
    }

    private fun ymd(date: String): Triple<Int, Int, Int>? {
        val (y, m, d) = DATE.find(date)?.destructured ?: return null
        val month = m.toInt()
        val day = d.toInt()
        return if (month in 1..12 && day in 1..31) Triple(y.toInt(), month, day) else null
    }
}

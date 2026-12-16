package com.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.TimeZone

/**
 * The pure half of the chief of staff's alarm rule (MASTERPLAN idea 8, first step;
 * AlarmClash.kt does the reading and the notification). The rule itself belongs to the
 * Rust core, `schedule.alarm_clash` (`core/src/schedule/alarm_clash.rs`), asked over JNI
 * (RustCore.kt). [clash] is the Kotlin copy used when the core library can't load; the
 * two are held to the same cases by `alarm_clash.rs`'s tests and AlarmClashCoreTest.
 *
 * GUESS values (a first version, not measured) are the core's: 45 minutes of lead, no
 * events before 04:00, suggestions rounded down to 5 minutes.
 */
object AlarmClashCore {
    private const val MINUTE = 60_000L
    const val LEAD_MIN = 45L
    const val EARLIEST_MIN = 4 * 60L
    const val ROUND_MIN = 5L

    /** GUESS: before this local hour, "the next morning" is today's, not tomorrow's
     *  (an alarm set at 1 am is for the same night). */
    const val MORNING_ROLLOVER_HOUR = 4

    data class Event(val title: String, val begin: Long, val allDay: Boolean = false, val declined: Boolean = false)

    data class Facts(val now: Long, val alarmAt: Long, val dayStart: Long, val dayEnd: Long, val events: List<Event>)

    data class Clash(val title: String, val eventAt: Long, val alarmAt: Long, val suggestAt: Long, val key: String)

    /** The local midnights around the next morning: tomorrow's, or today's before
     *  [MORNING_ROLLOVER_HOUR]. A DST day is 23 or 25 hours long, as Calendar says. */
    fun nextMorning(now: Long, tz: TimeZone): Pair<Long, Long> {
        val c = Calendar.getInstance(tz).apply { timeInMillis = now }
        if (c.get(Calendar.HOUR_OF_DAY) >= MORNING_ROLLOVER_HOUR) c.add(Calendar.DAY_OF_MONTH, 1)
        c.set(Calendar.HOUR_OF_DAY, 0)
        c.set(Calendar.MINUTE, 0)
        c.set(Calendar.SECOND, 0)
        c.set(Calendar.MILLISECOND, 0)
        val start = c.timeInMillis
        c.add(Calendar.DAY_OF_MONTH, 1)
        return start to c.timeInMillis
    }

    /** The Kotlin copy of `alarm_clash::clash`. */
    fun clash(f: Facts): Clash? {
        if (f.alarmAt <= 0 || f.dayEnd <= f.dayStart) return null
        if (f.alarmAt < f.dayStart || f.alarmAt >= f.dayEnd) return null
        val from = f.dayStart + EARLIEST_MIN * MINUTE
        val first = f.events
            .filter { !it.allDay && !it.declined }
            .filter { it.begin >= from && it.begin < f.dayEnd && it.begin <= f.alarmAt }
            .minByOrNull { it.begin } ?: return null
        val step = ROUND_MIN * MINUTE
        val suggestAt = Math.floorDiv(first.begin - LEAD_MIN * MINUTE, step) * step
        if (suggestAt <= f.now) return null
        return Clash(first.title.trim(), first.begin, f.alarmAt, suggestAt, "${first.begin}|${f.alarmAt}")
    }

    /** `{"op":"schedule.alarm_clash","args":[facts]}`. */
    fun request(f: Facts): String {
        val events = JSONArray()
        f.events.forEach {
            events.put(
                JSONObject().put("title", it.title).put("begin", it.begin)
                    .put("allDay", it.allDay).put("declined", it.declined),
            )
        }
        val facts = JSONObject().put("now", f.now).put("alarmAt", f.alarmAt)
            .put("dayStart", f.dayStart).put("dayEnd", f.dayEnd).put("events", events)
        return JSONObject().put("op", "schedule.alarm_clash").put("args", JSONArray().put(facts)).toString()
    }

    /** What the core answered: null when it didn't answer at all (fall back to [clash]),
     *  [Answer.None] for "nothing clashes", or the clash. */
    sealed class Answer {
        object None : Answer()
        data class Found(val clash: Clash) : Answer()
    }

    fun fromCore(reply: String?): Answer? {
        if (reply.isNullOrBlank()) return null
        val o = runCatching { JSONObject(reply) }.getOrNull() ?: return null
        if (!o.has("ok")) return null
        val v = o.optJSONObject("ok") ?: return if (o.isNull("ok")) Answer.None else null
        val eventAt = v.optDouble("eventAt", Double.NaN)
        val alarmAt = v.optDouble("alarmAt", Double.NaN)
        val suggestAt = v.optDouble("suggestAt", Double.NaN)
        if (eventAt.isNaN() || alarmAt.isNaN() || suggestAt.isNaN()) return null
        return Answer.Found(
            Clash(v.optString("title"), eventAt.toLong(), alarmAt.toLong(), suggestAt.toLong(), v.optString("key")),
        )
    }

    /** The core's answer when it gave one, else the Kotlin copy's. */
    fun decide(f: Facts, coreReply: String?): Clash? = when (val a = fromCore(coreReply)) {
        null -> clash(f)
        Answer.None -> null
        is Answer.Found -> a.clash
    }
}

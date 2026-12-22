package com.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.TimeZone

/**
 * The half of the chief of staff's alarm rule without Android in it (MASTERPLAN idea 8,
 * first step; AlarmClash.kt does the reading and the notification). The rule is the Rust
 * core's, `schedule.alarm_clash` (`core/src/schedule/alarm_clash.rs`), asked over JNI
 * (RustCore.kt); this side only finds the next morning and shapes the facts.
 */
object AlarmClashCore {
    /** GUESS: before this local hour, "the next morning" is today's, not tomorrow's
     *  (an alarm set at 1 am is for the same night). */
    const val MORNING_ROLLOVER_HOUR = 4

    fun offerTaken(offeredAt: Long, nextAlarmAt: Long) = offeredAt > 0 && nextAlarmAt == offeredAt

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

    /** What to offer, or null: nothing clashes, or the core gave no answer. */
    fun clash(f: Facts): Clash? = fromCore(RustCore.ask("schedule.alarm_clash", facts(f)))

    /** The facts as the core reads them. */
    internal fun facts(f: Facts): JSONObject {
        val events = JSONArray()
        f.events.forEach {
            events.put(
                JSONObject().put("title", it.title).put("begin", it.begin)
                    .put("allDay", it.allDay).put("declined", it.declined),
            )
        }
        return JSONObject().put("now", f.now).put("alarmAt", f.alarmAt)
            .put("dayStart", f.dayStart).put("dayEnd", f.dayEnd).put("events", events)
    }

    /** The core's answer as a clash; null for "nothing clashes" and for anything else. */
    internal fun fromCore(answer: Any?): Clash? {
        val v = answer as? JSONObject ?: return null
        val eventAt = v.optDouble("eventAt", Double.NaN)
        val alarmAt = v.optDouble("alarmAt", Double.NaN)
        val suggestAt = v.optDouble("suggestAt", Double.NaN)
        if (eventAt.isNaN() || alarmAt.isNaN() || suggestAt.isNaN()) return null
        return Clash(v.optString("title"), eventAt.toLong(), alarmAt.toLong(), suggestAt.toLong(), v.optString("key"))
    }
}

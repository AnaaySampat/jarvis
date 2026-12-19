package com.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone

/**
 * Missions' pure half (MASTERPLAN idea 4; the Android half is Missions.kt). No Android
 * here, so it runs in a plain JVM test.
 *
 * Every decision about a mission is the Rust core's (`core/src/schedule/mission.rs`),
 * asked over JNI (RustCore): whether a saved mission is well formed, whether a check is
 * due, the prompt, what the model's answer means, the log entry and the notification's
 * words. This file only builds those requests, reads their answers, and keeps the store's
 * JSON and the task journal's typed shapes. There is no Kotlin copy of a decision: when
 * the core can't load, a mission isn't saved and a check doesn't run.
 */
object MissionCore {
    const val STRATEGY = "mission-check"
    const val SOURCE = "mission"
    /** How many logged events a check reads at most (EventLogPolicy.MAX_QUERY). */
    const val MAX_READ = 200
    /** A mission id, as the facade makes it and the core checks it. */
    private val ID = Regex("^ms-[a-z0-9-]{4,40}$")
    private val DAYS = arrayOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")
    private val MONTHS = arrayOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
    private val UTC: TimeZone = TimeZone.getTimeZone("UTC")

    fun validId(id: String): Boolean = ID.matches(id)

    // ── Bridge requests and answers ──

    /** `{"op":"schedule.<op>","args":[…]}`. A JSON string argument goes in as text; an
     *  object or array as JSON. */
    fun request(op: String, vararg args: Any?): String =
        JSONObject().put("op", "schedule.$op").put("args", JSONArray().apply { args.forEach { put(it ?: JSONObject.NULL) } }).toString()

    /** The core's `{"ok":…}` answer; null for `{"err":…}`, no answer, or not JSON. */
    fun answer(reply: String?): Any? {
        if (reply.isNullOrBlank()) return null
        val o = runCatching { JSONObject(reply) }.getOrNull() ?: return null
        return if (o.has("ok")) o.get("ok") else null
    }

    fun answerObject(reply: String?): JSONObject? = answer(reply) as? JSONObject

    /** `mission_valid`'s verdict: (ok, reason); null when the core didn't answer. */
    fun verdict(reply: String?): Pair<Boolean, String>? {
        val v = answerObject(reply) ?: return null
        if (!v.has("ok")) return null
        return v.optBoolean("ok") to v.optString("reason")
    }

    // ── The store (one JSON array of missions, as the core writes them) ──

    fun parseList(json: String?): JSONArray =
        runCatching { JSONArray(json ?: "[]") }.getOrDefault(JSONArray())

    fun find(list: JSONArray, id: String): JSONObject? =
        (0 until list.length()).asSequence().mapNotNull { list.optJSONObject(it) }.firstOrNull { it.optString("id") == id }

    /** The list with [mission] in place of the one with its id (or added). */
    fun put(list: JSONArray, mission: JSONObject): JSONArray {
        val id = mission.optString("id")
        val out = JSONArray()
        var replaced = false
        for (i in 0 until list.length()) {
            val m = list.optJSONObject(i) ?: continue
            if (m.optString("id") == id) {
                out.put(mission)
                replaced = true
            } else out.put(m)
        }
        if (!replaced) out.put(mission)
        return out
    }

    fun remove(list: JSONArray, id: String): JSONArray {
        val out = JSONArray()
        for (i in 0 until list.length()) list.optJSONObject(i)?.takeIf { it.optString("id") != id }?.let { out.put(it) }
        return out
    }

    fun active(list: JSONArray): List<JSONObject> =
        (0 until list.length()).mapNotNull { list.optJSONObject(it) }.filter { it.optString("state") == "active" }

    /** The mission stopped or ended now ([state] "stopped" or "expired"); its log is kept. */
    fun ended(mission: JSONObject, state: String, now: Long): JSONObject =
        JSONObject(mission.toString()).put("state", state).put("ended", now)

    /** A mission's daily time as (hour, minute); null when it isn't `HH:MM`. */
    fun hourMinute(mission: JSONObject): Pair<Int, Int>? {
        val m = Regex("^(\\d{2}):(\\d{2})$").find(mission.optString("time")) ?: return null
        val h = m.groupValues[1].toInt()
        val min = m.groupValues[2].toInt()
        return if (h in 0..23 && min in 0..59) h to min else null
    }

    /** Its days as getDay() numbers (0 = Sunday). */
    fun days(mission: JSONObject): Set<Int> {
        val a = mission.optJSONArray("days") ?: return emptySet()
        return (0 until a.length()).map { a.optInt(it, -1) }.filter { it in 0..6 }.toSet()
    }

    /** The messages source, if it has one: (app, from). */
    fun messagesSource(mission: JSONObject): Pair<String, String>? {
        val s = mission.optJSONArray("sources") ?: return null
        for (i in 0 until s.length()) {
            val o = s.optJSONObject(i) ?: continue
            if (o.optString("kind") == "messages") return o.optString("app") to o.optString("from")
        }
        return null
    }

    fun readsCalendar(mission: JSONObject): Boolean {
        val s = mission.optJSONArray("sources") ?: return false
        return (0 until s.length()).any { s.optJSONObject(it)?.optString("kind") == "calendar" }
    }

    // ── A check's facts, in the shapes the core reads ──

    fun isoDate(ms: Long, tz: TimeZone): String {
        val c = Calendar.getInstance(tz).apply { timeInMillis = ms }
        return String.format(
            Locale.US, "%04d-%02d-%02d",
            c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH),
        )
    }

    fun getDay(ms: Long, tz: TimeZone): Int =
        Calendar.getInstance(tz).apply { timeInMillis = ms }.get(Calendar.DAY_OF_WEEK) - 1

    /** [now]: the read window runs back to the last check that judged (0 = by days). */
    fun tickFacts(today: String, getDay: Int, lateMs: Long, manual: Boolean, now: Long = 0): JSONObject =
        JSONObject().put("today", today).put("getDay", getDay).put("lateMs", lateMs.coerceAtLeast(0))
            .put("manual", manual).put("now", now.coerceAtLeast(0))

    fun clock(ms: Long, tz: TimeZone, h24: Boolean): String {
        val c = Calendar.getInstance(tz).apply { timeInMillis = ms }
        val h = c.get(Calendar.HOUR_OF_DAY)
        val m = c.get(Calendar.MINUTE)
        return if (h24) String.format(Locale.US, "%02d:%02d", h, m)
        else String.format(Locale.US, "%d:%02d %s", if (h % 12 == 0) 12 else h % 12, m, if (h < 12) "AM" else "PM")
    }

    /** "Tue 18:30": when a message came or an event starts. */
    fun at(ms: Long, tz: TimeZone, h24: Boolean): String {
        val c = Calendar.getInstance(tz).apply { timeInMillis = ms }
        return "${DAYS[c.get(Calendar.DAY_OF_WEEK) - 1]} ${clock(ms, tz, h24)}"
    }

    /** "Tue 16 Dec, 20:00": the check's now. */
    fun now(ms: Long, tz: TimeZone, h24: Boolean): String {
        val c = Calendar.getInstance(tz).apply { timeInMillis = ms }
        return "${DAYS[c.get(Calendar.DAY_OF_WEEK) - 1]} ${c.get(Calendar.DAY_OF_MONTH)} " +
            "${MONTHS[c.get(Calendar.MONTH)]}, ${clock(ms, tz, h24)}"
    }

    /** The messages as read: `ok` with the logged events (EventLogPolicy.toJson) and when
     *  each came, or why not (`log_off`, `error`). */
    fun messagesRead(state: String, access: Boolean, items: JSONArray?, tz: TimeZone, h24: Boolean): JSONObject {
        val out = JSONArray()
        if (items != null) {
            for (i in 0 until items.length()) {
                val e = items.optJSONObject(i) ?: continue
                val atMs = e.optLong("at")
                out.put(
                    JSONObject()
                        .put("source", e.optString("source")).put("kind", e.optString("kind"))
                        .put("app", e.optString("app")).put("conversation", e.optString("conversation"))
                        .put("sender", e.optString("sender")).put("text", e.optString("text"))
                        .put("at", atMs).put("when", at(atMs, tz, h24)),
                )
            }
        }
        return JSONObject().put("state", state).put("access", access).put("items", out)
    }

    /** One calendar event as read. */
    data class Event(val title: String, val begin: Long, val allDay: Boolean)

    /** The calendar as read: `ok` with today's and tomorrow's events still to come, or why
     *  not (`no_permission`, `error`). [events] null when not `ok`. */
    fun calendarRead(state: String, events: List<Event>?, tz: TimeZone, h24: Boolean): JSONObject {
        val out = JSONArray()
        events.orEmpty().sortedWith(compareBy({ it.begin }, { !it.allDay })).forEach { e ->
            // An all-day event begins at midnight UTC (CalendarContract), so its day is
            // read in UTC: west of Greenwich the local day would be the one before.
            val c = Calendar.getInstance(if (e.allDay) UTC else tz).apply { timeInMillis = e.begin }
            val day = DAYS[c.get(Calendar.DAY_OF_WEEK) - 1]
            out.put(JSONObject().put("title", e.title).put("when", if (e.allDay) "$day, all day" else at(e.begin, tz, h24)))
        }
        return JSONObject().put("state", state).put("items", out)
    }

    fun gathered(nowLabel: String, hours: Int, messages: JSONObject?, calendar: JSONObject?): JSONObject =
        JSONObject().put("now", nowLabel).put("hours", hours)
            .apply { messages?.let { put("messages", it) } }
            .apply { calendar?.let { put("calendar", it) } }

    /** A log entry for [date] from the core's update (`{status,note,report,code}`). */
    fun entry(date: String, at: Long, update: JSONObject): JSONObject =
        JSONObject().put("date", date).put("at", at)
            .put("status", update.optString("status")).put("note", update.optString("note"))
            .put("report", update.optString("report")).put("code", update.optString("code"))

    /** The claim a check writes before it reads anything: it holds the day, and if the
     *  process dies it stays behind and reads "Interrupted", never run again. */
    fun started(date: String, at: Long): JSONObject =
        JSONObject().put("date", date).put("at", at).put("status", "started")
            .put("note", "").put("report", "").put("code", "")

    /** One of JARVIS's notifications in the shade: whose, and whether it was an alert. */
    data class Shown(val tag: String?, val id: Int, val alert: Boolean)

    /** Whether a notice for [tag] and [id] may be posted. They're the same for every check of a
     *  mission, so posting replaces: an alert may replace anything, but a quiet notice never
     *  an alert the user hasn't dismissed. (Every check is in the log either way.) */
    fun mayPost(tag: String, id: Int, alert: Boolean, shade: List<Shown>): Boolean =
        alert || shade.none { it.alert && it.tag == tag && it.id == id }

    /** A check that reached the model and got an answer it could read. */
    fun judged(status: String): Boolean = status in setOf("on_track", "needs_attention", "done")

    // ── The task journal (typed only: never what was read or said) ──

    fun sha256(text: String): String =
        MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }

    /** One task per mission per day: a second alarm, a reboot or a "Check now" after the
     *  day's check finds the same task and checks nothing twice. */
    fun taskId(id: String, date: String): String = "mission-" + sha256("mission:$id:$date").take(32)

    /** The check's typed plan: read the named sources, one model call, one report. */
    fun plan(mission: JSONObject): String {
        val reads = JSONArray()
        if (messagesSource(mission) != null) reads.put("messages")
        if (readsCalendar(mission)) reads.put("calendar")
        return JSONObject().put("version", 1).put("strategy", STRATEGY).put("source", SOURCE)
            .put(
                "steps",
                JSONArray()
                    .put(JSONObject().put("kind", "read").put("sources", reads))
                    .put(JSONObject().put("kind", "model").put("calls", 1))
                    .put(JSONObject().put("kind", "report")),
            ).toString()
    }

    /** The check passed its policy: the core (over JNI) decides, and it only reads. */
    fun checkCheckpoint(): String =
        JSONObject().put("version", 1).put("kind", "mission.check").put("core", "rust").put("reads", "only").toString()

    fun readCheckpoint(messages: String?, calendar: String?, items: Int): String =
        JSONObject().put("version", 1).put("kind", "mission.read")
            .put("messages", PlanCore.safeCode(messages ?: "none"))
            .put("calendar", PlanCore.safeCode(calendar ?: "none"))
            .put("items", items).toString()

    fun answerCheckpoint(status: String, code: String): String =
        JSONObject().put("version", 1).put("kind", "mission.answer")
            .put("status", PlanCore.safeCode(status)).put("code", PlanCore.safeCode(code.ifEmpty { "ok" })).toString()

    /** The deterministic verifier's receipt: the task and the typed status it ended on. */
    fun receipt(taskId: String, status: String): String =
        "aura.verify.v1:deterministic:" + sha256("$taskId|${PlanCore.safeCode(status)}")
}

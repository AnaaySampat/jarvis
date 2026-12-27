package com.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Calendar
import java.util.TimeZone

/**
 * The half of "JARVIS that notices" without Android in it (Notices.kt keeps the alarm and the
 * notifications). What is true, what may ring and when to look next are the Rust core's,
 * `notice.*` (`core/src/notice.rs`), asked over JNI. This side turns the phone's times into
 * the core's, shapes the facts and keeps the state between looks, as JSON the core wrote.
 *
 * The state: `facts` (what the app handed over), `lead`, `off` and `quieted` (kinds), `yes`
 * (buttons pressed that the app doesn't have yet) and `history`.
 */
object NoticesCore {
    /** Alarms before the first class, minutes. The user's own choice was an hour. */
    const val LEAD = 60
    val LEADS = setOf(45, 60, 90, 120)
    val KINDS = setOf("alarm", "revise", "overlap", "timetable")
    private const val MINUTE = 60_000L
    private const val DAY_MIN = 24 * 60L

    // ── Times: the core counts local minutes since 1970 ──

    fun localMinute(ms: Long, tz: TimeZone): Long = Math.floorDiv(ms + tz.getOffset(ms), MINUTE)

    /** The moment the clock on the wall shows [local]. */
    fun epoch(local: Long, tz: TimeZone): Long {
        val utc = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply { timeInMillis = local * MINUTE }
        return Calendar.getInstance(tz).apply {
            clear()
            set(
                utc.get(Calendar.YEAR), utc.get(Calendar.MONTH), utc.get(Calendar.DAY_OF_MONTH),
                utc.get(Calendar.HOUR_OF_DAY), utc.get(Calendar.MINUTE), 0,
            )
        }.timeInMillis
    }

    fun hour(local: Long): Int = (Math.floorMod(local, DAY_MIN) / 60).toInt()
    fun minute(local: Long): Int = (Math.floorMod(local, DAY_MIN) % 60).toInt()

    // ── The state ──

    fun read(json: String?): JSONObject {
        val s = runCatching { JSONObject(json ?: "{}") }.getOrNull() ?: JSONObject()
        if (s.optJSONObject("facts") == null) s.put("facts", JSONObject())
        if (s.optInt("lead") !in LEADS) s.put("lead", LEAD)
        for (key in listOf("off", "quieted", "yes")) if (s.optJSONArray(key) == null) s.put(key, JSONArray())
        if (s.optJSONObject("history") == null) s.put("history", JSONObject())
        return s
    }

    fun kinds(s: JSONObject, key: String): Set<String> =
        s.getJSONArray(key).let { a -> (0 until a.length()).map { a.optString(it) }.filter { it in KINDS }.toSet() }

    /** A kind switched on or off by the user. On again is a fresh start for it. */
    fun switch(s: JSONObject, kind: String, on: Boolean, now: Long): JSONObject {
        if (kind !in KINDS) return s
        val off = kinds(s, "off")
        s.put("off", JSONArray(if (on) off - kind else off + kind))
        s.put("quieted", JSONArray(kinds(s, "quieted") - kind))
        if (on) {
            val h = s.getJSONObject("history")
            h.put("since", (h.optJSONObject("since") ?: JSONObject()).put(kind, now))
        }
        return s
    }

    /** One calendar instance, in the core's minutes. */
    data class Event(val id: Long, val title: String, val start: Long, val end: Long, val allDay: Boolean, val declined: Boolean)

    /** What the phone sees by itself at a look. [alarm] null: no alarm is set. */
    data class Seen(
        val now: Long, val canRing: Boolean, val alarm: Long?, val alarmChanged: Boolean,
        val h24: Boolean, val calendar: List<Event>, val asked: Long? = null, val restarted: Boolean = false,
        val inFront: Boolean = false,
    )

    fun events(calendar: List<Event>) = JSONArray(
        calendar.map {
            JSONObject().put("id", it.id).put("title", it.title).put("start", it.start)
                .put("end", it.end).put("allDay", it.allDay).put("declined", it.declined)
        },
    )

    /** The facts as the core reads them. [answers]: the app's, with those it doesn't have yet. */
    fun facts(s: JSONObject, seen: Seen, answers: JSONArray?): JSONObject {
        val app = s.getJSONObject("facts")
        val f = JSONObject()
            .put("now", seen.now).put("canRing", seen.canRing).put("alarmChanged", seen.alarmChanged)
            .put("restarted", seen.restarted).put("inFront", seen.inFront)
            .put("h24", seen.h24).put("lead", s.getInt("lead")).put("off", s.getJSONArray("off"))
            .put("yes", s.getJSONArray("yes"))
            .put("days", app.optJSONArray("days") ?: JSONArray())
            .put("agenda", app.optJSONObject("agenda") ?: JSONObject())
            .put("answers", answers ?: app.optJSONArray("answers") ?: JSONArray())
            .put("calendar", events(seen.calendar))
        seen.alarm?.let { f.put("alarm", it) }
        seen.asked?.let { f.put("asked", it) }
        if (app.has("askAt") && !app.isNull("askAt")) f.put("askAt", app.getInt("askAt"))
        return f
    }

    // ── The core ──

    /** The app's answers with the ones given on notifications since; null when there are none. */
    fun withPending(s: JSONObject, pending: List<StudyEveningCore.Answer>): JSONArray? {
        if (pending.isEmpty()) return null
        val app = s.getJSONObject("facts").optJSONArray("answers") ?: JSONArray()
        return RustCore.ask("study.keep_answers", app, StudyEveningCore.answersJson(pending)) as? JSONArray
    }

    data class Look(
        val ring: JSONObject?, val card: JSONArray, val update: List<JSONObject>, val down: List<String>, val next: Long,
    )

    /** Looks once and keeps what the core says of it in [s]. Null when it gave no answer: then
     *  nothing is said and nothing changes. */
    fun look(s: JSONObject, facts: JSONObject): Look? = kept(s, RustCore.ask("notice.look", facts, s.getJSONObject("history")))

    internal fun kept(s: JSONObject, answer: Any?): Look? {
        val v = answer as? JSONObject ?: return null
        val history = v.optJSONObject("history") ?: return null
        val next = v.optLong("next", -1L)
        if (next < 0) return null
        s.put("history", history)
        val quiet = v.optJSONArray("quieted").let { a -> (0 until (a?.length() ?: 0)).map { a!!.optString(it) } }
        if (quiet.isNotEmpty()) {
            s.put("off", JSONArray(kinds(s, "off") + quiet))
            s.put("quieted", JSONArray(kinds(s, "quieted") + quiet))
        }
        return Look(
            v.optJSONObject("ring"), v.optJSONArray("card") ?: JSONArray(),
            v.optJSONArray("update").let { a -> (0 until (a?.length() ?: 0)).mapNotNull { a!!.optJSONObject(it) } },
            v.optJSONArray("down").let { a -> (0 until (a?.length() ?: 0)).map { a!!.optString(it) } }, next,
        )
    }

    /** What became of a notice. False when the core didn't take it: nothing changed. */
    fun heard(s: JSONObject, notice: JSONObject, what: String, now: Long): Boolean {
        val about = JSONObject().put("key", notice.optString("key")).put("kind", notice.optString("kind"))
            .put("parts", notice.optJSONArray("parts") ?: JSONArray())
        val h = RustCore.ask("notice.heard", s.getJSONObject("history"), about, what, now) as? JSONObject ?: return false
        s.put("history", h)
        return true
    }

    /** A notification with this key was posted and nothing was heard of it yet. */
    fun isUp(s: JSONObject, key: String): Boolean {
        val told = s.getJSONObject("history").optJSONArray("told") ?: return false
        return (0 until told.length()).mapNotNull { told.optJSONObject(it) }
            .any { it.optString("key") == key && it.optBoolean("rang") && it.optString("end").isEmpty() }
    }

    fun counts(s: JSONObject): JSONArray =
        RustCore.ask("notice.counts", s.getJSONObject("history")) as? JSONArray ?: JSONArray()

    // ── What was said yes to ──

    /** Kept until the app says it has it, by an id of its own: two notices about one test, one
     *  after the other, are two of them. The same press twice is one. */
    fun keepYes(s: JSONObject, notice: JSONObject) {
        val id = tag("${notice.optString("key")} ${notice.opt("act")}")
        val yes = JSONObject().put("id", id)
        for (k in listOf("key", "kind", "parts", "title", "act")) if (notice.has(k)) yes.put(k, notice.get(k))
        s.put("yes", JSONArray(others(s, setOf(id)) + yes))
    }

    /** The app has these. */
    fun drop(s: JSONObject, ids: Set<String>) {
        s.put("yes", JSONArray(others(s, ids)))
    }

    private fun others(s: JSONObject, ids: Set<String>): List<JSONObject> {
        val a = s.getJSONArray("yes")
        return (0 until a.length()).mapNotNull { a.optJSONObject(it) }.filter { it.optString("id") !in ids }
    }

    /** A name for a notice that says nothing about it: Android writes tags to its log. */
    fun tag(key: String): String = "notice:" +
        DeviceLinkCore.hex(MessageDigest.getInstance("SHA-256").digest(key.toByteArray())).take(32)

    /** Tells one button's PendingIntent from every other's: Android compares this, not extras. */
    fun link(key: String, what: String) = "jarvis-notice:${tag(key).substringAfter(':')}/$what"
}

package com.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * The pure half of the overnight self-test (MASTERPLAN idea 11; SelfTestNight.kt is the
 * Android half). JVM-tested; no Android imports.
 *
 * This side decides only when a night runs, which volume step to try and whether a change
 * an interrupted run left behind may be put back. What passed is never decided here: the
 * probes go to the Rust core's `setup.overnight_test` over JNI (RustCore.kt), the same
 * verdicts and file the Settings button gets from `setup.self_test`. When the core can't
 * answer, [fallback] records a failure; nothing on this side ever writes "passed".
 */
object SelfTestNightCore {
    /** The window, in local hours: from 01:00 until 05:00. */
    const val START_HOUR = 1
    const val END_HOUR = 5
    /** Nights kept on the phone. */
    const val KEEP_NIGHTS = 7
    /** The morning notice (only when something failed) waits until this local hour. */
    const val NOTICE_HOUR = 8
    /** A volume change left by a run that died is put back only within this long. */
    const val RESTORE_WITHIN_MS = 6 * 60 * 60_000L
    /** A wake that found the screen on (a screensaver while charging counts as idle to
     *  Android) waits this long before trying again, so it never spins. */
    const val DEFER_MS = 15 * 60_000L

    /** The button's two known questions (selfTest.ts), asked of the core over JNI. */
    val CORE_QUESTIONS = listOf(
        "policy.task_model_class" to "hi",
        "policy.model_class_for" to "gemini-2.5-pro",
    )

    /** Two known plans for the plan reader: one it must accept, one it must refuse. */
    val READER_PLANS = listOf(
        """{"version":2,"strategy":"plan-runner","source":"routine","steps":[""" +
            """{"kind":"device","action":"dnd_on","says":"turn Do Not Disturb on"},""" +
            """{"kind":"volume","level":20,"says":"set the volume to 20%"}]}""" to true,
        """{"version":2,"strategy":"plan-runner","source":"routine","steps":[""" +
            """{"kind":"device","action":"lock_screen","says":"lock the screen"}]}""" to false,
    )

    fun isoDate(ms: Long, tz: TimeZone): String {
        val c = Calendar.getInstance(tz).apply { timeInMillis = ms }
        return String.format(
            Locale.US, "%04d-%02d-%02d",
            c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH),
        )
    }

    /** [ms] the way JavaScript's `toISOString` writes it, as the button's file has it. */
    fun isoInstant(ms: Long): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
            .apply { timeZone = TimeZone.getTimeZone("UTC") }
            .format(Date(ms))

    // ── When ──

    /** The night [now] falls in (its local date) when it's inside the window, else null. */
    fun nightOf(now: Long, tz: TimeZone): String? {
        val hour = Calendar.getInstance(tz).apply { timeInMillis = now }.get(Calendar.HOUR_OF_DAY)
        return if (hour in START_HOUR until END_HOUR) isoDate(now, tz) else null
    }

    /** The night to run at [now]: inside the window, and not the one last [started].
     *  Once a night, and an interrupted night is never run again. */
    fun toRun(now: Long, tz: TimeZone, started: String): String? =
        nightOf(now, tz)?.takeIf { it != started }

    /** A night that was started and never finished, to record as interrupted; else null. */
    fun interrupted(started: String, finished: String): String? =
        started.takeIf { it.isNotEmpty() && it != finished }

    /** When the job should next wake: [now] when a night is there to run, else the next
     *  window's start (each day set afresh, so a DST change keeps the wall-clock hour). */
    fun nextStart(now: Long, tz: TimeZone, started: String): Long {
        if (toRun(now, tz, started) != null) return now
        val today = Calendar.getInstance(tz).apply { timeInMillis = now }
        for (i in 0..2) {
            val c = (today.clone() as Calendar).apply {
                add(Calendar.DAY_OF_MONTH, i)
                set(Calendar.HOUR_OF_DAY, START_HOUR)
                set(Calendar.MINUTE, 0)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }
            if (c.timeInMillis > now && isoDate(c.timeInMillis, tz) != started) return c.timeInMillis
        }
        return now + 24 * 60 * 60_000L
    }

    /** 08:00 local on [day] (a local date), or null for anything else. */
    fun noticeAt(day: String, tz: TimeZone): Long? {
        val m = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$").find(day) ?: return null
        val (y, mo, d) = m.destructured
        return Calendar.getInstance(tz).apply {
            clear()
            set(y.toInt(), mo.toInt() - 1, d.toInt(), NOTICE_HOUR, 0, 0)
        }.timeInMillis
    }

    /** When [night]'s notice may be posted, judged at [now]: its own morning at 08:00; a
     *  night recorded later waits for this morning's 08:00 if it's still before then, so
     *  nothing is posted in the small hours, and otherwise goes now. */
    fun noticeTime(night: String, now: Long, tz: TimeZone): Long {
        val own = noticeAt(night, tz) ?: now
        if (now < own) return own
        val today = noticeAt(isoDate(now, tz), tz) ?: now
        return if (now < today) today else now
    }

    // ── The volume read-back ──

    /** The step to try from [index]: one down, or one up when that would reach the bottom.
     *  Never to or from 0, which mutes the stream on some phones; null when there's
     *  nowhere safe to go. Down first: a lower step can't trip a loud-volume warning. */
    fun volumeTarget(index: Int, min: Int, max: Int): Int? {
        val floor = maxOf(min, 1)
        return when {
            index < floor || index > max -> null
            index - 1 >= floor -> index - 1
            index + 1 <= max -> index + 1
            else -> null
        }
    }

    /** The percentage `DirectActions.quietVolume` turns into exactly [target] (its own
     *  rounding), so the check runs a routine's own volume path; null if none does. */
    fun levelFor(target: Int, max: Int): Int? =
        if (max <= 0) null else (0..100).firstOrNull { (it * max / 100.0).toInt().coerceIn(0, max) == target }

    /** A volume change a run kept before making it, so a process death can't lose it. */
    data class Pending(val night: String, val before: Int, val target: Int, val at: Long) {
        fun toJson(): String = JSONObject().put("night", night).put("before", before)
            .put("target", target).put("at", at).toString()

        companion object {
            fun fromJson(raw: String?): Pending? = runCatching {
                val o = JSONObject(raw ?: return null)
                Pending(o.getString("night"), o.getInt("before"), o.getInt("target"), o.getLong("at"))
            }.getOrNull()
        }
    }

    enum class Restore { PUT_BACK, ALREADY_BACK, LEAVE }

    /** What to do about [pending] when the volume reads [current] at [now]: put it back
     *  only while it still shows what the run set, and soon after; once anyone else has
     *  moved it, it's theirs. */
    fun restore(pending: Pending, current: Int, now: Long): Restore = when {
        current == pending.before -> Restore.ALREADY_BACK
        now < pending.at || now - pending.at > RESTORE_WITHIN_MS -> Restore.LEAVE
        current == pending.target -> Restore.PUT_BACK
        else -> Restore.LEAVE
    }

    // ── The file and the core ──

    fun fileName(night: String) = "night-$night.json"

    private val NIGHT_FILE = Regex("^night-\\d{4}-\\d{2}-\\d{2}\\.json$")

    /** The night files to show, newest first: at most [KEEP_NIGHTS]. */
    fun kept(names: List<String>): List<String> =
        names.filter { NIGHT_FILE.matches(it) }.sortedDescending().take(KEEP_NIGHTS)

    /** The night files to delete: all but the newest [KEEP_NIGHTS]. */
    fun pruned(names: List<String>): List<String> =
        names.filter { NIGHT_FILE.matches(it) }.sortedDescending().drop(KEEP_NIGHTS)

    /** A bridge request: `{"op":…,"args":[…]}`, the door `coreCall` uses. */
    fun request(op: String, vararg args: Any): String =
        JSONObject().put("op", op).put("args", JSONArray().apply { args.forEach { put(it) } }).toString()

    /** The core's answer to a string question (`{"ok":"dumb"}`), or "" when it isn't one. */
    fun answer(reply: String?): String =
        runCatching { JSONObject(reply ?: return "").optString("ok", "") }.getOrDefault("")

    /** What the plan runner was told, as the core reads it back; null when it got no answer. */
    fun verdictJson(v: PlanCore.Verdict): Any =
        if (v.reason == PlanCore.NO_CORE) JSONObject.NULL
        else JSONObject().put("ok", v.ok).put("reason", v.reason).put("steps", v.steps)

    fun overnightRequest(probes: JSONObject, buildId: String, at: String, night: String): String =
        request("setup.overnight_test", probes, buildId, at, night)

    data class Outcome(val file: JSONObject, val noticeTitle: String, val noticeText: String) {
        val notice get() = noticeTitle.isNotBlank()
    }

    /** The core's answer to `setup.overnight_test`: the file and the notice, or null when
     *  it isn't a well-formed answer (then [fallback] stands in). */
    fun outcome(reply: String?): Outcome? {
        val o = runCatching { JSONObject(reply ?: return null) }.getOrNull()?.optJSONObject("ok") ?: return null
        val file = o.optJSONObject("file") ?: return null
        val t = file.optJSONObject("self_test") ?: return null
        if (t.optString("kind") != "self_test" || t.optJSONArray("results") == null) return null
        val n = o.optJSONObject("notice")
        return Outcome(file, n?.optString("title").orEmpty(), n?.optString("text").orEmpty())
    }

    /** The night's file when the core couldn't be asked: the button's shape, one failed
     *  row, no pass, and a notice. */
    fun fallback(buildId: String, at: String, night: String): Outcome {
        val row = JSONObject().put("id", "core").put("title", "Decision core").put("status", "failed")
            .put("detail", "The Rust core didn't answer with JARVIS closed, so nothing was judged.").put("ms", 0)
        val test = JSONObject().put("kind", "self_test").put("trigger", "overnight").put("night", night)
            .put("at", at).put("passed", 0).put("failed", 1).put("skipped", 0)
            .put("note", "Scripted on-device checks, run overnight with JARVIS closed. Not live runs: the foundation gate doesn't count them.")
            .put("results", JSONArray().put(row))
        val file = JSONObject().put("build_id", buildId).put("runs", JSONArray()).put("checks", JSONObject())
            .put("stops", JSONArray()).put("devices", JSONArray()).put("battery", JSONArray())
            .put("self_test", test)
        return Outcome(
            file,
            "Overnight self-test: 1 check failed",
            "Decision core failed. Open Settings ▸ Advanced ▸ Self-test to see why.",
        )
    }
}

package com.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.CancellationException

/**
 * The background turn's pure half (MASTERPLAN idea 1; the Android half is
 * BackgroundTurn.kt). No Android here, so it runs in a plain JVM test.
 *
 * Every decision is the Rust core's (`core/src/background.rs`), asked over JNI (RustCore):
 * whether to answer a message natively, the plan without a model, the planner's prompt,
 * what the model's answer means, the strict check of a plan and the reply's words. This
 * file builds those requests, reads their answers, turns a reminder step into a moment,
 * and keeps the shapes the task journal and JS take. There is no Kotlin copy of a
 * decision: when the core can't load, nothing is answered natively and the usual
 * "tap and JARVIS answers it" notice stays.
 */
object BackgroundCore {
    const val STRATEGY = "background-turn"
    const val SOURCE = "background"
    private val SOURCES = setOf("whatsapp", "telegram", "pc", "routine")
    private val DAYS = arrayOf("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")
    private val MONTHS = arrayOf(
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    )

    // ── Bridge requests and answers ──

    /** `{"op":"background.<op>","args":[…]}`: a String goes as text, a JSONObject/Array as JSON. */
    fun request(op: String, vararg args: Any?): String =
        JSONObject().put("op", "background.$op")
            .put("args", JSONArray().apply { args.forEach { put(it ?: JSONObject.NULL) } }).toString()

    /** The core's `{"ok":…}` answer; null for `{"err":…}`, no answer, or not JSON. */
    fun answer(reply: String?): Any? = MissionCore.answer(reply)

    fun answerObject(reply: String?): JSONObject? = answer(reply) as? JSONObject

    // ── 1. Whether to answer ──

    fun claimFacts(
        source: String,
        answerClosed: Boolean,
        mode: String,
        pcOnline: Boolean,
        sincePollMs: Long,
        ageMs: Long,
        ready: Boolean,
    ): JSONObject = JSONObject()
        .put("source", source).put("answerClosed", answerClosed).put("mode", mode).put("pcOnline", pcOnline)
        .put("sincePollMs", sincePollMs.coerceAtLeast(0)).put("ageMs", ageMs.coerceAtLeast(0)).put("ready", ready)

    /** `claim`'s action ("js", "answer", "notice", "leave", "stale"); null = no core answer. */
    fun claimAction(reply: String?): String? = answerObject(reply)?.optString("action")?.ifEmpty { null }

    // ── 2–4. The plan ──

    /** The facts the planner is told, in words. */
    fun facts(nowWords: String, sender: String): JSONObject =
        JSONObject().put("now", nowWords).put("sender", sender.take(60))

    /** "Thursday 17 December 2026, 2:05 PM". */
    fun nowWords(ms: Long, tz: TimeZone, h24: Boolean): String {
        val c = Calendar.getInstance(tz).apply { timeInMillis = ms }
        return "${DAYS[c.get(Calendar.DAY_OF_WEEK) - 1]} ${c.get(Calendar.DAY_OF_MONTH)} " +
            "${MONTHS[c.get(Calendar.MONTH)]} ${c.get(Calendar.YEAR)}, ${MissionCore.clock(ms, tz, h24)}"
    }

    /** "Thursday, 17 December 2026": what a `day` step says. */
    fun dayWords(ms: Long, tz: TimeZone): String {
        val c = Calendar.getInstance(tz).apply { timeInMillis = ms }
        return "${DAYS[c.get(Calendar.DAY_OF_WEEK) - 1]}, ${c.get(Calendar.DAY_OF_MONTH)} " +
            "${MONTHS[c.get(Calendar.MONTH)]} ${c.get(Calendar.YEAR)}"
    }

    /** One step of a checked plan, as the phone runs it. */
    sealed class Step(val says: String) {
        class Device(val action: String, says: String) : Step(says)
        class Volume(val level: Int, says: String) : Step(says)
        class Timer(val seconds: Int, says: String) : Step(says)
        class Alarm(val hour: Int, val minute: Int, says: String) : Step(says)
        class Reminder(val text: String, val inMinutes: Int?, val day: Int, val hour: Int, val minute: Int, says: String) : Step(says)
        class Time(says: String) : Step(says)
        class Day(says: String) : Step(says)
        class Weather(says: String) : Step(says)
        class Answer(val text: String, says: String) : Step(says)
        class PhoneTask(val goal: String, says: String) : Step(says)
    }

    /** The steps of a plan the core passed (`check`); null when any step isn't one this
     *  knows, so a plan is run whole or not at all. */
    fun steps(turn: JSONObject?): List<Step>? {
        val arr = turn?.optJSONArray("steps") ?: return null
        if (arr.length() == 0) return null
        val out = mutableListOf<Step>()
        for (i in 0 until arr.length()) {
            val s = arr.optJSONObject(i) ?: return null
            val says = s.optString("says")
            out += when (s.optString("kind")) {
                "device" -> Step.Device(s.optString("action"), says)
                "volume" -> Step.Volume(s.optInt("level", -1).takeIf { it in 0..100 } ?: return null, says)
                "timer" -> Step.Timer(s.optInt("seconds", 0).takeIf { it > 0 } ?: return null, says)
                "alarm" -> Step.Alarm(s.optInt("hour", -1), s.optInt("minute", -1), says)
                "reminder" -> Step.Reminder(
                    s.optString("text"),
                    if (s.has("in_minutes")) s.optInt("in_minutes") else null,
                    s.optInt("day", 0), s.optInt("hour", 0), s.optInt("minute", 0), says,
                )
                "time" -> Step.Time(says)
                "day" -> Step.Day(says)
                "weather" -> Step.Weather(says)
                "answer" -> Step.Answer(s.optString("text"), says)
                "phone_task" -> Step.PhoneTask(s.optString("goal"), says)
                else -> return null
            }
        }
        return out
    }

    /** `check`'s verdict on a plan: true only when the core read it and passed it. */
    fun passed(reply: String?): Boolean = answerObject(reply)?.optBoolean("ok") == true

    /** When a reminder step rings: [now] plus its minutes, or a day (0 today … 6) at a
     *  clock time, in [tz]. Null when that moment has already passed. */
    fun reminderAt(step: Step.Reminder, now: Long, tz: TimeZone): Long? {
        val at = step.inMinutes?.let { now + it * 60_000L } ?: Calendar.getInstance(tz).run {
            timeInMillis = now
            add(Calendar.DAY_OF_MONTH, step.day)
            set(Calendar.HOUR_OF_DAY, step.hour)
            set(Calendar.MINUTE, step.minute)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
            timeInMillis
        }
        return at.takeIf { it > now }
    }

    /** The native id of a reminder: the same `<at>|<text>` the app's agenda uses
     *  (`schedule.ts` reminderId), so the app finds it again. */
    fun reminderId(at: Long, text: String): String = "$at|$text"

    /** "2026-12-18" and "09:00" in [tz], for the agenda row JS adds for a reminder. */
    fun agendaDate(at: Long, tz: TimeZone): Pair<String, String> {
        val c = Calendar.getInstance(tz).apply { timeInMillis = at }
        return String.format(Locale.US, "%04d-%02d-%02d", c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH)) to
            String.format(Locale.US, "%02d:%02d", c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE))
    }

    // ── 5. Results and the reply ──

    /** The answer when a turn did something and there are no words for how it went. */
    const val NO_WORDS = "I tried that, but I can't say how it went. Check on the phone before you ask again."
    const val BROKE_OFF = "it stopped partway, so check before asking again"

    /**
     * Run [steps] in turn: each one's result. After one that changes something fails, the
     * rest of those don't run. A turn that throws is left for the app, which runs the
     * request from the start; from the first step on that would do things twice, so a step
     * that breaks is a failed step, and a journal that breaks only stops what's left.
     */
    inline fun runSteps(
        steps: List<Step>,
        acts: (Step) -> Boolean,
        perform: (Step) -> JSONObject,
        journal: (Int, Step, String) -> Boolean,
    ): JSONArray {
        val results = JSONArray()
        var stopped = false
        for ((i, step) in steps.withIndex()) {
            val r = try {
                if (stopped && acts(step)) result("skipped") else perform(step)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                result("failed", BROKE_OFF)
            }
            results.put(r)
            val status = r.optString("status")
            if (status == "failed" && acts(step)) stopped = true
            val kept = try {
                journal(i, step, status)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                false
            }
            if (!kept) stopped = true
        }
        return results
    }

    /** One step's result for `reply`: "ok", "sent", "notify", "waiting", "failed", "skipped". */
    fun result(status: String, detail: String = ""): JSONObject =
        JSONObject().put("status", status).put("detail", detail.take(300))

    /** What `reply` answered: (text, code); null when the core didn't answer. */
    fun replyOf(reply: String?): Pair<String, String>? {
        val o = answerObject(reply) ?: return null
        val text = o.optString("text")
        if (text.isBlank()) return null
        return text to o.optString("code", "failed")
    }

    // ── The task journal ──

    fun sha256(text: String): String =
        MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }

    /** One task per message (or per routine and day): a second look never runs it twice. */
    fun taskId(source: String, key: String): String = "bg-" + sha256("background:$source:$key").take(32)

    /** The journal's typed plan: kinds only, never the request's or a step's words. */
    fun plan(source: String, steps: List<Step>): String = JSONObject()
        .put("version", 1).put("strategy", STRATEGY).put("source", if (source in SOURCES) source else SOURCE)
        .put("steps", JSONArray(steps.map { kindOf(it) }))
        .toString()

    fun kindOf(s: Step): String = when (s) {
        is Step.Device -> "device"
        is Step.Volume -> "volume"
        is Step.Timer -> "timer"
        is Step.Alarm -> "alarm"
        is Step.Reminder -> "reminder"
        is Step.Time -> "time"
        is Step.Day -> "day"
        is Step.Weather -> "weather"
        is Step.Answer -> "answer"
        is Step.PhoneTask -> "phone_task"
    }

    fun receipt(taskId: String, code: String): String =
        "background:$taskId:" + code.filter { it.isLetterOrDigit() || it == '_' }.take(24)

    // ── What JS takes (`background_take`) ──

    /** One handled turn, for the chat and the agenda. [reminders]: (date, time, text). */
    fun record(
        source: String,
        sender: String,
        request: String,
        reply: String,
        code: String,
        at: Long,
        reminders: List<Triple<String, String, String>>,
    ): JSONObject = JSONObject()
        .put("source", source).put("sender", sender.take(80)).put("request", request.take(1_000))
        .put("reply", reply.take(1_500)).put("code", code).put("at", at)
        .put("reminders", JSONArray(reminders.map { (d, t, x) -> JSONObject().put("date", d).put("time", t).put("text", x) }))
}

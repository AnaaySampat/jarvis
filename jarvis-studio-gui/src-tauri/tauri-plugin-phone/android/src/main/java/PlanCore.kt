package com.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/**
 * The pure half of the native plan runner (MASTERPLAN F2; PlanRunner.kt is the Android
 * half). JVM-tested; no Android imports.
 *
 * A plan is what `core/src/schedule/plan.rs` compiles a routine's words into when every
 * part is a one-step phone command: `{"version":2,"strategy":"plan-runner","source":
 * "routine","steps":[…]}`, each step a device switch, a media volume, or (last only) a
 * call that waits for the user's approval. [check] is this side's strict reader, kept
 * reason-for-reason the same as the Rust core's `check_plan`, so the runner can compare
 * the two verdicts (the JNI spike, RustCore.kt): only a plan both accept runs.
 */
object PlanCore {
    const val VERSION = 2
    const val STRATEGY = "plan-runner"
    const val SOURCE = "routine"
    const val MAX_STEPS = 6
    private const val MAX_NAME = 60
    private const val MAX_SAYS = 80

    /** plan.rs PLAN_SWITCHES: one system-service call each, no screen, nobody reached. */
    val SWITCHES = setOf(
        "flashlight_on", "flashlight_off",
        "dnd_on", "dnd_off",
        "ringer_normal", "ringer_vibrate", "ringer_silent",
        "volume_up", "volume_down",
        "auto_rotate_on", "auto_rotate_off",
    )
    val CALL_APPS = setOf("phone", "whatsapp")

    sealed class Step {
        abstract val says: String
        data class Device(val action: String, override val says: String) : Step()
        data class Volume(val level: Int, override val says: String) : Step()
        data class Call(val to: String, val app: String, override val says: String) : Step()
    }

    data class Verdict(val ok: Boolean, val reason: String, val steps: Int)

    private fun refuse(reason: String) = Verdict(false, reason, 0)

    private fun keysAre(o: JSONObject, vararg want: String): Boolean =
        o.length() == want.size && want.all { o.has(it) }

    /** A whole number (not 2.0, not "2"), or null. */
    private fun whole(v: Any?): Long? = when (v) {
        is Int -> v.toLong()
        is Long -> v
        else -> null
    }

    private fun cleanText(v: Any?, max: Int): Boolean {
        if (v !is String) return false
        val n = v.codePointCount(0, v.length)
        return n in 1..max && v.trim() == v && v.codePoints().noneMatch { Character.isISOControl(it) }
    }

    /** Read a plan strictly: plan.rs `check_plan`, the same reasons in the same order. */
    fun check(raw: String): Verdict {
        val o = try {
            JSONObject(raw)
        } catch (_: Exception) {
            return refuse("not_object")
        }
        if (!keysAre(o, "version", "strategy", "source", "steps")) return refuse("bad_keys")
        if (whole(o.opt("version")) != VERSION.toLong()) return refuse("bad_version")
        if (o.opt("strategy") != STRATEGY || o.opt("source") != SOURCE) return refuse("bad_strategy")
        val steps = o.opt("steps") as? JSONArray ?: return refuse("bad_steps")
        if (steps.length() !in 1..MAX_STEPS) return refuse("bad_steps")
        for (i in 0 until steps.length()) {
            val s = steps.opt(i) as? JSONObject ?: return refuse("bad_step")
            if (!cleanText(s.opt("says"), MAX_SAYS)) return refuse("bad_says")
            when (s.opt("kind")) {
                "device" -> {
                    if (!keysAre(s, "kind", "action", "says")) return refuse("bad_step")
                    if (s.opt("action") !in SWITCHES) return refuse("action_not_allowed")
                }
                "volume" -> {
                    if (!keysAre(s, "kind", "level", "says")) return refuse("bad_step")
                    val level = whole(s.opt("level"))
                    if (level == null || level !in 0L..100L) return refuse("bad_level")
                }
                "call" -> {
                    if (!keysAre(s, "kind", "to", "app", "says")) return refuse("bad_step")
                    if (!cleanText(s.opt("to"), MAX_NAME)) return refuse("bad_contact")
                    if (s.opt("app") !in CALL_APPS) return refuse("bad_app")
                    if (i + 1 != steps.length()) return refuse("call_not_last")
                }
                else -> return refuse("unknown_kind")
            }
        }
        return Verdict(true, "", steps.length())
    }

    /** The steps of a plan [check] accepted; null for any other. */
    fun steps(raw: String): List<Step>? {
        if (!check(raw).ok) return null
        val arr = JSONObject(raw).getJSONArray("steps")
        return (0 until arr.length()).map { i ->
            val s = arr.getJSONObject(i)
            val says = s.getString("says")
            when (s.getString("kind")) {
                "device" -> Step.Device(s.getString("action"), says)
                "volume" -> Step.Volume(s.getInt("level"), says)
                else -> Step.Call(s.getString("to"), s.getString("app"), says)
            }
        }
    }

    /**
     * Whether the two readers agree: Kotlin's verdict and, when the Rust core answered
     * over JNI, its verdict. Null [rust] means the core isn't loadable in this process,
     * and Kotlin decides alone. Any disagreement refuses: a plan runs only when every
     * reader present accepts it for the same reason.
     */
    fun agreed(kotlin: Verdict, rust: Verdict?): Boolean =
        kotlin.ok && (rust == null || (rust.ok && rust.reason == kotlin.reason && rust.steps == kotlin.steps))

    /** The Rust core's answer to `schedule.check_plan`, as the bridge returns it
     *  (`{"ok":{verdict}}` or `{"err":msg}`); null when it isn't a verdict. */
    fun rustVerdict(reply: String?): Verdict? {
        if (reply.isNullOrBlank()) return null
        val o = runCatching { JSONObject(reply) }.getOrNull() ?: return null
        val v = o.optJSONObject("ok") ?: return null
        if (!v.has("ok") || !v.has("reason")) return null
        return Verdict(v.optBoolean("ok"), v.optString("reason"), v.optInt("steps", 0))
    }

    /** The bridge request for [plan]: `{"op":"schedule.check_plan","args":[plan]}`. */
    fun checkRequest(plan: String): String? = runCatching {
        JSONObject().put("op", "schedule.check_plan").put("args", JSONArray().put(JSONObject(plan))).toString()
    }.getOrNull()

    // ── Journal shapes (typed only: never what a step said or touched) ──

    fun checkCheckpoint(core: String): String =
        JSONObject().put("version", 1).put("kind", "plan.check").put("core", core).toString()

    fun stepCheckpoint(index: Int, ok: Boolean, code: String): String =
        JSONObject().put("version", 1).put("kind", "plan.step").put("index", index)
            .put("ok", ok).put("code", safeCode(code)).toString()

    fun waitCheckpoint(index: Int, decision: String): String =
        JSONObject().put("version", 1).put("kind", "plan.wait").put("index", index)
            .put("decision", safeCode(decision)).toString()

    /** A result code fit for the journal: `[a-z0-9_-]`, bounded; anything else "other". */
    fun safeCode(code: String): String =
        if (Regex("^[A-Za-z0-9_-]{1,64}$").matches(code)) code else "other"

    // ── Identity and proof ──

    fun sha256(text: String): String =
        MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }

    /** One task per routine per day: the alarm firing twice (a reboot, a time change)
     *  finds the same task and runs nothing again. */
    fun taskId(name: String, date: String): String = "plan-" + sha256("routine:$name:$date").take(32)

    /** The deterministic verifier's receipt over what each step reported (codes only). */
    fun receipt(taskId: String, codes: List<String>): String =
        "aura.verify.v1:deterministic:" + sha256("$taskId|" + codes.joinToString(","))

    // ── Words ──

    /** The result notification's text: what each finished step reported, in order,
     *  then what stopped it, if anything. */
    fun summary(done: List<String>, stopped: String?): String = buildString {
        append(done.joinToString(" ").trim())
        if (!stopped.isNullOrBlank()) {
            if (isNotEmpty()) append(' ')
            append(stopped.trim())
        }
    }.ifBlank { "Nothing ran." }.take(600)

    /** Whether a run that starts [lateMs] after its time should still go ahead by itself. */
    fun onTime(lateMs: Long, limitMs: Long): Boolean = lateMs in 0..limitMs
}

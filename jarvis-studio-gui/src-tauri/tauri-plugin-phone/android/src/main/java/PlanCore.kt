package com.jarvis.phone

import org.json.JSONObject
import java.security.MessageDigest

/**
 * The half of the native plan runner without Android in it (MASTERPLAN F2; PlanRunner.kt
 * is the other). JVM-tested.
 *
 * A plan is what `core/src/schedule/plan.rs` compiles a routine's words into when every
 * part is a one-step phone command: `{"version":2,"strategy":"plan-runner","source":
 * "routine","steps":[…]}`, each step a device switch, a media volume, or (last only) a
 * call that waits for the user's approval. [check] asks the Rust core's strict reader,
 * `check_plan`, over JNI (RustCore.kt); there is no second reader here. A plan it refuses,
 * or can't be asked about ([NO_CORE]), never runs.
 */
object PlanCore {
    /** [check]'s reason when the core gave no answer. */
    const val NO_CORE = "no_core"

    sealed class Step {
        abstract val says: String
        data class Device(val action: String, override val says: String) : Step()
        data class Volume(val level: Int, override val says: String) : Step()
        data class Call(val to: String, val app: String, override val says: String) : Step()
    }

    data class Verdict(val ok: Boolean, val reason: String, val steps: Int)

    private fun refuse(reason: String) = Verdict(false, reason, 0)

    /** The Rust core's verdict on [raw]. It judges the plan as parsed here, so what it
     *  accepts is exactly what [steps] hands the runner. */
    fun check(raw: String): Verdict {
        val plan = try {
            JSONObject(raw)
        } catch (_: Exception) {
            return refuse("not_object")
        }
        return verdict(RustCore.ask("schedule.check_plan", plan))
    }

    /** The core's answer as a verdict; a refusal when it isn't one. */
    internal fun verdict(answer: Any?): Verdict {
        val v = answer as? JSONObject ?: return refuse(NO_CORE)
        val ok = v.opt("ok") as? Boolean ?: return refuse(NO_CORE)
        return Verdict(ok, v.optString("reason"), v.optInt("steps"))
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

    // ── Journal shapes (typed only: never what a step said or touched) ──

    fun checkCheckpoint(): String =
        JSONObject().put("version", 1).put("kind", "plan.check").put("core", "rust").toString()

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

    /** How a routine's approved call ended: its code for the journal, the notice's title and
     *  its words. */
    data class CallEnd(val code: String, val title: String, val says: String)

    /** From the decision's end state. "unverified": the phone was asked to call and never
     *  showed one, which is not a call that failed (it may be ringing). */
    fun callEnd(state: String, name: String, who: String, summary: String): CallEnd = when (state) {
        "done" -> CallEnd("ok", "$name ran", "Called $who.")
        "unverified" -> CallEnd("unverified", "$name ran, but check the call", summary.ifBlank { "I couldn't confirm the call to $who." })
        else -> CallEnd("action_failed", "$name stopped", "The call to $who didn't go through: $summary")
    }

    /** Whether a run that starts [lateMs] after its time should still go ahead by itself. */
    fun onTime(lateMs: Long, limitMs: Long): Boolean = lateMs in 0..limitMs
}

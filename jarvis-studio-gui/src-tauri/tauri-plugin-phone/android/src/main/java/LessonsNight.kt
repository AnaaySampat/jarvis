package com.jarvis.phone

import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject
import java.util.TimeZone
import java.util.concurrent.TimeUnit

/**
 * The nightly look at what failed. Settings ▸ Diagnostics has a switch beside the overnight
 * self-test's (off by default); when it's on, once a night between 01:00 and 05:00, while the
 * phone charges unused and is online, one model call reads the failures JS handed over and
 * may propose up to three lessons. JS takes them the next time JARVIS is open, and none does
 * anything until the user turns it on (Settings ▸ Advanced ▸ Self-test ▸ Learn from what failed).
 *
 * This side only runs the call. The Rust core writes the prompt (`proof.lessons_prompt`) and
 * reads the answer (`proof.lessons_read`), which can only pick from what the failures already
 * say: no words of the model's are kept. The failures are codes and names (app, tool, model),
 * never screen text or messages. No core, no key, no answer or a bad one: nothing is proposed.
 *
 * Same night and same rules as SelfTestNight: a night is taken before anything is asked, so
 * one that was stopped partway isn't asked again.
 */
object LessonsNight {
    private const val TAG = "LessonsNight"
    private const val PREFS = "jarvis_lessons_night"
    private const val ENABLED = "enabled"
    private const val STARTED = "started"
    private const val FAILURES = "failures"
    private const val ACTIVE = "active"
    private const val PROPOSED = "proposed"
    private const val WORK = "jarvis-lessons-night"

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun enabled(ctx: Context) = prefs(ctx).getBoolean(ENABLED, false)

    /** One `lessons_nightly` call. Answers the proposals, for "take" alone. Off keeps nothing:
     *  not the failures, nor a proposal nobody saw. */
    @Synchronized
    fun command(ctx: Context, action: String, failures: String, active: String): JSONArray {
        val p = prefs(ctx)
        when (action) {
            "on" -> {
                p.edit().putBoolean(ENABLED, true).commit()
                arm(ctx, ExistingWorkPolicy.REPLACE)
            }
            "off" -> {
                p.edit().putBoolean(ENABLED, false).remove(FAILURES).remove(ACTIVE).remove(PROPOSED).commit()
                WorkManager.getInstance(ctx).cancelUniqueWork(WORK)
            }
            "sync" -> if (enabled(ctx)) {
                p.edit().putString(FAILURES, LessonsNightCore.list(failures).toString())
                    .putString(ACTIVE, LessonsNightCore.list(active).toString()).commit()
            }
            "take" -> {
                val found = LessonsNightCore.list(p.getString(PROPOSED, null))
                if (found.length() > 0) p.edit().remove(PROPOSED).commit()
                return found
            }
            // Re-armed only if WorkManager lost the job.
            else -> if (enabled(ctx)) arm(ctx, ExistingWorkPolicy.KEEP)
        }
        return JSONArray()
    }

    /** One wake, at the next window, or now if tonight's is open and not taken. */
    private fun arm(ctx: Context, policy: ExistingWorkPolicy) {
        val now = System.currentTimeMillis()
        val at = SelfTestNightCore.nextStart(now, TimeZone.getDefault(), prefs(ctx).getString(STARTED, "").orEmpty())
        val request = OneTimeWorkRequestBuilder<LessonsNightWorker>()
            .setInitialDelay((at - now).coerceAtLeast(0L), TimeUnit.MILLISECONDS)
            .setConstraints(
                Constraints.Builder()
                    .setRequiresCharging(true)
                    .setRequiresDeviceIdle(true)
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build(),
            )
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork(WORK, policy, request)
    }

    /** From inside the finished job, so appended: the next one starts after it ends. */
    internal fun rearm(ctx: Context) {
        if (enabled(ctx)) arm(ctx, ExistingWorkPolicy.APPEND_OR_REPLACE)
    }

    /** The job woke (charging, idle, online): tonight's one call, if it's due. */
    internal suspend fun onWake(ctx: Context) {
        val p = prefs(ctx)
        if (!enabled(ctx)) return
        val now = System.currentTimeMillis()
        val night = SelfTestNightCore.toRun(now, TimeZone.getDefault(), p.getString(STARTED, "").orEmpty()) ?: return
        // Before anything is asked: this night is taken, whatever happens next.
        if (!p.edit().putString(STARTED, night).commit()) return
        val failures = LessonsNightCore.list(p.getString(FAILURES, null))
        // With what an earlier night proposed and JARVIS hasn't been opened to take since:
        // the core doesn't ask about a lesson that is already there.
        val active = LessonsNightCore.merged(
            LessonsNightCore.list(p.getString(ACTIVE, null)),
            LessonsNightCore.list(p.getString(PROPOSED, null)),
        )
        val prompt = LessonsNightCore.prompt(failures, active, now)
        if (prompt == null) {
            Log.i(TAG, "night $night: nothing to ask")
            return
        }
        val reply = ModelPlan.complete(ctx, prompt.first, prompt.second)
        val found = LessonsNightCore.read(reply, failures, active, now)
        Log.i(TAG, "night $night: ${found.length()} proposed from ${failures.length()} failures")
        if (found.length() > 0) keep(ctx, found)
    }

    @Synchronized
    private fun keep(ctx: Context, found: JSONArray) {
        // Switched off while the call was out: nobody asked for these any more.
        if (!enabled(ctx)) return
        val p = prefs(ctx)
        val all = LessonsNightCore.merged(LessonsNightCore.list(p.getString(PROPOSED, null)), found)
        p.edit().putString(PROPOSED, all.toString()).commit()
    }
}

/** The part with no Android in it (JVM-tested). */
internal object LessonsNightCore {
    /** A stored or handed-over JSON array; anything else is an empty one. */
    fun list(raw: String?): JSONArray = runCatching { JSONArray(raw ?: "[]") }.getOrDefault(JSONArray())

    /** (system, user) for the night's call, or null when the core finds nothing worth asking,
     *  or gives no answer. */
    fun prompt(failures: JSONArray, active: JSONArray, now: Long): Pair<String, String>? {
        val p = RustCore.ask("proof.lessons_prompt", failures, active, now) as? JSONObject ?: return null
        val system = p.optString("system")
        val user = p.optString("user")
        return if (system.isBlank() || user.isBlank()) null else system to user
    }

    /** The whole of a "```json" block, for a reply that is that and nothing else. Models wrap
     *  JSON in one however they're asked; with a word outside it the core refuses the reply. */
    fun unfenced(reply: String): String =
        Regex("^```(?:json)?([^`]*)```$").find(reply.trim())?.groupValues?.get(1)?.trim() ?: reply.trim()

    /** The lessons the core reads out of [reply]: none for a bad reply, or no core. */
    fun read(reply: String, failures: JSONArray, active: JSONArray, now: Long): JSONArray =
        RustCore.ask("proof.lessons_read", unfenced(reply), failures, active, now) as? JSONArray ?: JSONArray()

    /** [old] and then what [found] adds, by id: a night nobody has opened JARVIS since keeps
     *  what the one before it proposed. */
    fun merged(old: JSONArray, found: JSONArray): JSONArray {
        val seen = mutableSetOf<String>()
        val out = JSONArray()
        for (rows in listOf(old, found)) {
            for (i in 0 until rows.length()) {
                val row = rows.optJSONObject(i) ?: continue
                if (seen.add(row.optString("id"))) out.put(row)
            }
        }
        return out
    }
}

/** One wake. A failure is logged and not retried: the next night is armed anyway. */
class LessonsNightWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        try {
            LessonsNight.onWake(applicationContext)
        } catch (e: CancellationException) {
            throw e // Unplugged or picked up. WorkManager wakes it again, and finds the night taken.
        } catch (e: Exception) {
            Log.w("LessonsNight", "nothing proposed: ${e.message}")
        }
        LessonsNight.rearm(applicationContext)
        return Result.success()
    }
}

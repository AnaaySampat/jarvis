package com.jarvis.phone

import android.content.Context
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ListenableWorker
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * The nightly memory digest, run while the phone charges (src/brain/memory/overnight.ts).
 *
 * A hidden WebView is paused about a minute after JARVIS leaves the foreground, so the
 * app can't make the call at night. Each time JARVIS steps back, JS hands this side the
 * call it would make — the prompt and the night's window — and this arms ONE
 * WorkManager job: no earlier than the window's start, only while charging and online.
 * It makes the call on the native model ladder, from the keyless plan JS synced
 * (ModelPlan.complete, MASTERPLAN F1), and keeps the reply; JS takes it the next time
 * JARVIS opens (`digest_take`, polled, §5) and applies it there. Nothing is decided or
 * remembered here.
 *
 * Since F1 the job survives Android restarting the app: no keys travel with it (the
 * routes are resolved from the plan and the Keystore when the job runs), and the job
 * itself is kept encrypted under its own non-exportable Keystore key (the prompt is the
 * user's own words), deleted as soon as the night is over or cancelled. A night that
 * never charged still falls back to the in-app digest.
 */
object OvernightDigest {
    private const val TAG = "OvernightDigest"
    private const val PREFS = "jarvis_digest"
    private const val WORK = "jarvis-overnight-digest"
    /** A failed call is tried again this long after, while the window is open. */
    private const val RETRY_MINUTES = 20L
    /** …at most this many times in a night. */
    private const val MAX_ATTEMPTS = 4

    /** The job's own Keystore key and file (see above). */
    private const val JOB_ALIAS = "jarvis.digest.job.v1"
    private const val JOB_PREFS = "jarvis_digest_job_v1"
    private const val JOB_NAME = "job"

    class Job(
        val token: String,
        val night: String,
        val start: Long,
        val end: Long,
        val system: String,
        val user: String,
    ) {
        /** Routes benched on the way, across retries — handed to JS with the outcome. */
        val benches: MutableList<JSONObject> = java.util.Collections.synchronizedList(mutableListOf())

        fun toJson(): String = JSONObject()
            .put("token", token).put("night", night).put("start", start).put("end", end)
            .put("system", system).put("user", user).toString()

        companion object {
            fun fromJson(raw: String?): Job? = runCatching {
                val o = JSONObject(raw ?: return null)
                Job(
                    o.getString("token"), o.getString("night"), o.getLong("start"), o.getLong("end"),
                    o.getString("system"), o.getString("user"),
                ).takeIf { it.token.isNotBlank() && it.user.isNotBlank() }
            }.getOrNull()
        }
    }

    /** The armed job, read back from its encrypted file after a restart. */
    @Volatile private var job: Job? = null

    private fun vault(ctx: Context) =
        SecureSecretStore(ctx.applicationContext, JOB_ALIAS, JOB_PREFS, setOf(JOB_NAME))

    private fun keep(ctx: Context, j: Job?) {
        runCatching {
            if (j == null) vault(ctx).delete(JOB_NAME) else vault(ctx).set(JOB_NAME, j.toJson())
        }.onFailure { Log.w(TAG, "digest job not ${if (j == null) "deleted" else "kept"}: ${it.message}") }
    }

    /** The armed job: in memory, else from its file (the app was restarted since arming). */
    private fun current(ctx: Context): Job? =
        job ?: Job.fromJson(runCatching { vault(ctx).get(JOB_NAME) }.getOrNull())?.also { job = it }

    /** Forget [j] once its night is over — but never a newer job armed since. */
    @Synchronized
    private fun drop(ctx: Context, j: Job) {
        val held = current(ctx)
        if (held == null || held.token == j.token) {
            job = null
            keep(ctx, null)
        }
    }

    /** What a run of the job with [token] does at [now]. */
    enum class Step { RUN, EARLY, MISSED, LOST }

    internal fun step(now: Long, job: Job?, token: String): Step = when {
        job == null || job.token != token -> Step.LOST
        now >= job.end -> Step.MISSED
        now < job.start -> Step.EARLY
        else -> Step.RUN
    }

    /** May a call that failed at [now] be tried again tonight? */
    internal fun mayRetry(now: Long, job: Job, attempt: Int): Boolean =
        attempt + 1 < MAX_ATTEMPTS && now + TimeUnit.MINUTES.toMillis(RETRY_MINUTES) < job.end

    /** What JS reads back (DigestOutcome in platform/index.ts). */
    internal fun outcome(
        token: String,
        night: String,
        state: String,
        reply: String,
        error: String,
        at: Long,
        benches: List<JSONObject>,
    ): JSONObject = JSONObject()
        .put("token", token)
        .put("night", night)
        .put("state", state)
        .put("reply", reply)
        .put("error", error)
        .put("at", at)
        .put("benches", JSONArray(benches))

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Arm the night, or cancel with an empty [user]. Null on success, else why not. The
     *  model routes come from ModelPlan, synced by JS just before. */
    fun arm(
        ctx: Context,
        token: String,
        night: String,
        start: Long,
        end: Long,
        system: String,
        user: String,
    ): String? {
        val wm = WorkManager.getInstance(ctx)
        if (user.isBlank()) {
            job = null
            keep(ctx, null)
            wm.cancelUniqueWork(WORK)
            return null
        }
        if (token.isBlank() || ModelPlan.routes(ctx).isEmpty()) return "no model route to use overnight"
        if (end <= start || end <= System.currentTimeMillis()) return "that night has passed"
        val armed = Job(token, night, start, end, system, user)
        job = armed
        keep(ctx, armed)
        val request = OneTimeWorkRequestBuilder<OvernightDigestWorker>()
            .setInitialDelay((start - System.currentTimeMillis()).coerceAtLeast(0L), TimeUnit.MILLISECONDS)
            .setConstraints(
                Constraints.Builder()
                    .setRequiresCharging(true)
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build(),
            )
            .setBackoffCriteria(BackoffPolicy.LINEAR, RETRY_MINUTES, TimeUnit.MINUTES)
            .setInputData(workDataOf("token" to token))
            .build()
        // REPLACE: the newest prompt wins; an older job never runs.
        wm.enqueueUniqueWork(WORK, ExistingWorkPolicy.REPLACE, request)
        Log.i(TAG, "armed for $night")
        return null
    }

    /** The armed job's token ("" = none) and a finished night's outcome, handed over once. */
    fun take(ctx: Context): Pair<String, JSONObject?> {
        val p = prefs(ctx)
        val raw = p.getString("outcome", null)
        if (raw != null) p.edit().remove("outcome").apply()
        return (current(ctx)?.token ?: "") to raw?.let { runCatching { JSONObject(it) }.getOrNull() }
    }

    private fun record(ctx: Context, out: JSONObject) {
        prefs(ctx).edit().putString("outcome", out.toString()).apply()
        Log.i(TAG, "night ${out.optString("night")}: ${out.optString("state")}")
    }

    internal suspend fun run(ctx: Context, token: String, attempt: Int): ListenableWorker.Result {
        val now = System.currentTimeMillis()
        val armed = current(ctx)?.takeIf { it.token == token }
        if (armed == null) {
            record(ctx, outcome(token, "", "lost", "", "the job was replaced or its file could not be read", now, emptyList()))
            return ListenableWorker.Result.success()
        }
        when (step(now, armed, token)) {
            Step.MISSED -> {
                drop(ctx, armed)
                record(ctx, outcome(token, armed.night, "missed", "", "not charging and online in time", now, armed.benches))
                return ListenableWorker.Result.success()
            }
            // Only a clock change gets here: wait a retry's length and look again.
            Step.EARLY -> return ListenableWorker.Result.retry()
            Step.RUN, Step.LOST -> Unit
        }
        return try {
            // report = false: these benches go back to JS with the outcome instead.
            val reply = ModelPlan.complete(ctx, armed.system, armed.user, report = false) { armed.benches.add(it) }
            drop(ctx, armed)
            record(ctx, outcome(token, armed.night, "done", reply, "", System.currentTimeMillis(), armed.benches))
            ListenableWorker.Result.success()
        } catch (e: CancellationException) {
            // Unplugged or offline mid-call: WorkManager runs it again when it can.
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "digest call failed (attempt ${attempt + 1}): ${e.message}")
            if (mayRetry(System.currentTimeMillis(), armed, attempt)) {
                ListenableWorker.Result.retry()
            } else {
                drop(ctx, armed)
                val at = System.currentTimeMillis()
                record(ctx, outcome(token, armed.night, "failed", "", e.message.orEmpty(), at, armed.benches))
                ListenableWorker.Result.success()
            }
        }
    }
}

/** Runs [OvernightDigest]'s one call for the night. */
class OvernightDigestWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result =
        OvernightDigest.run(applicationContext, inputData.getString("token").orEmpty(), runAttemptCount)
}

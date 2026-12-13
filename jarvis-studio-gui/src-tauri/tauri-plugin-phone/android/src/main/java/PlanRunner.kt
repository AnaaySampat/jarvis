package com.jarvis.phone

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * The native plan runner (MASTERPLAN F2). Its first job: compiled routines.
 *
 * A timed routine the user switched to "run with JARVIS closed", whose words compile to
 * a typed plan (core `schedule/plan.rs`; read here by PlanCore), runs at its time with
 * the WebView asleep instead of posting "tap to run". Each step goes through the same
 * Android calls a direct command uses (DirectActions.quiet*), one at a time, and each is
 * checkpointed into the task store's journal (AutonomyTaskStore: the plan in
 * `typedPlanJson`, typed codes only in the journal, never what a step said).
 *
 * What keeps it safe:
 * - Only what the plan readers accept runs: PlanCore.check here, and the Rust core's
 *   check_plan over JNI where it loads (RustCore, the spike). They must agree.
 * - One task per routine per day (its id is the idempotency key): a second alarm, a
 *   reboot or a time change finds the task and runs nothing twice.
 * - A step that fails stops the plan; the rest don't run.
 * - A call is never placed here. It becomes an F4 decision (Decisions.kt): Send / Cancel
 *   on an unlocked phone, parked for two hours. The plan waits in policy_check and is
 *   finished by [onDecision] when the user answers or the decision expires.
 * - Interrupted work is never replayed: if recovery suspended the task, the runner stops
 *   and says how far it got.
 * - Late by more than [LATE_MS], or refused by a reader: the usual tap-to-run notice.
 */
object PlanRunner {
    private const val TAG = "PlanRunner"
    private const val PREFS = "jarvis_plan_runner"
    private const val RUNS = "runs"
    private const val WAITS = "waits"
    private const val NOTIFICATION_ID = 7211
    private const val MAX_RUNS = 20
    /** A routine due longer ago than this (Doze, the phone off) waits for a tap instead
     *  of switching things around long after the user meant it to. */
    const val LATE_MS = 30 * 60_000L
    /** How long the device steps of one plan may take, end to end. */
    private const val RUN_MS = 10 * 60_000L

    private fun dao(ctx: Context) = AutonomyTaskDatabase.get(ctx).tasks()
    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** From RoutineAlarms.onAlarm: run routine [name]'s plan for [date] (due at [at]). */
    fun enqueue(ctx: Context, name: String, date: String, at: Long, plan: String, brief: Boolean) {
        val request = OneTimeWorkRequestBuilder<PlanRunWorker>()
            .setInputData(workDataOf("name" to name, "date" to date, "at" to at, "plan" to plan, "brief" to brief))
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("plan-run:$name:$date", ExistingWorkPolicy.KEEP, request)
    }

    /** What the two readers make of [plan]: whether it may run, and which core read it. */
    private fun read(plan: String): Pair<List<PlanCore.Step>?, String> {
        val kotlin = PlanCore.check(plan)
        val request = PlanCore.checkRequest(plan)
        val rust = request?.let { PlanCore.rustVerdict(RustCore.bridge(it)) }
        val core = if (rust != null) "rust" else "kotlin"
        Log.i(TAG, "plan read: kotlin=${kotlin.reason.ifEmpty { "ok" }} rust=${rust?.reason?.ifEmpty { "ok" } ?: "absent"} (${RustCore.lastMicros} µs)")
        if (!PlanCore.agreed(kotlin, rust)) return null to core
        return PlanCore.steps(plan) to core
    }

    internal suspend fun run(ctx: Context, name: String, date: String, at: Long, plan: String, brief: Boolean) {
        val now = System.currentTimeMillis()
        if (!PlanCore.onTime(now - at, LATE_MS)) {
            Log.i(TAG, "$name: ${(now - at) / 60_000} min late, left for a tap")
            fallback(ctx, name, date, brief, at)
            return
        }
        val (steps, core) = read(plan)
        if (steps == null) {
            Log.w(TAG, "$name: the plan readers didn't both accept it, left for a tap")
            fallback(ctx, name, date, brief, at)
            return
        }
        // The task store's own policy for a typed plan, as for any task JS begins.
        if (TaskJournalPayloadPolicy.typedPlan(plan) == null) {
            Log.w(TAG, "$name: the task store refuses this plan, left for a tap")
            fallback(ctx, name, date, brief, at)
            return
        }
        val dao = dao(ctx)
        val taskId = PlanCore.taskId(name, date)
        val call = steps.any { it is PlanCore.Step.Call }
        val begun = dao.begin(
            AutonomyTaskEntity(
                taskId = taskId,
                goal = "Routine: $name",
                state = "planning",
                risk = if (call) "approval" else "low",
                deadlineAtMs = now + RUN_MS + if (call) DecisionCore.PARK_MS else 0L,
                idempotencyKey = taskId,
                sourceDeviceId = "native-plan-runner",
                typedPlanJson = plan,
                retryBudget = 0,
            ),
        )
        if (!begun.created) {
            Log.i(TAG, "$name: already ran for $date (${begun.task?.state ?: begun.conflict})")
            return
        }
        if (dao.checkpoint(taskId, "policy_check", 0, "read", now, PlanCore.checkCheckpoint(core)) != 1 ||
            dao.checkpoint(taskId, "executing", 0, "start", System.currentTimeMillis()) != 1
        ) {
            stopped(ctx, name, date, taskId, emptyList(), "It was stopped before it started.")
            return
        }
        val done = mutableListOf<String>()
        val codes = mutableListOf<String>()
        for ((i, step) in steps.withIndex()) {
            if (step is PlanCore.Step.Call) {
                park(ctx, name, date, taskId, i, step, done, codes)
                return
            }
            val r = withContext(Dispatchers.IO) {
                when (step) {
                    is PlanCore.Step.Device -> DirectActions.quietDevice(ctx, step.action)
                    is PlanCore.Step.Volume -> DirectActions.quietVolume(ctx, step.level)
                    is PlanCore.Step.Call -> error("unreachable")
                }
            }
            val ok = r.optBoolean("ok")
            val code = PlanCore.safeCode(r.optString("code", if (ok) "ok" else "action_failed"))
            codes += code
            val kept = dao.checkpoint(
                taskId, "executing", i + 1, code, System.currentTimeMillis(), PlanCore.stepCheckpoint(i, ok, code),
            ) == 1
            if (ok) done += r.optString("summary").ifBlank { step.says }
            if (!kept) {
                stopped(ctx, name, date, taskId, done, "It was interrupted, so the rest didn't run.")
                return
            }
            if (!ok) {
                val why = r.optString("summary").ifBlank { "Couldn't ${step.says}." }
                dao.finishWithoutSuccess(taskId, "failed", code, System.currentTimeMillis())
                finish(ctx, name, date, false, PlanCore.summary(done, "$why The rest didn't run."), brief)
                return
            }
        }
        succeed(dao, taskId, codes)
        finish(ctx, name, date, true, PlanCore.summary(done, null), brief)
    }

    private suspend fun succeed(dao: AutonomyTaskDao, taskId: String, codes: List<String>): Boolean {
        val now = System.currentTimeMillis()
        if (dao.checkpoint(taskId, "verifying", codes.size, "verify", now) != 1) return false
        val receipt = PlanCore.receipt(taskId, codes)
        return dao.finishSucceeded(taskId, "done", receipt, PlanCore.sha256(receipt), now) == 1
    }

    /** The call step: who it means, then an F4 decision the user answers; the task waits. */
    private suspend fun park(
        ctx: Context, name: String, date: String, taskId: String, index: Int,
        step: PlanCore.Step.Call, done: List<String>, codes: List<String>,
    ) {
        val dao = dao(ctx)
        val who = withContext(Dispatchers.IO) { DirectActions.quietResolve(ctx, step.to, step.app) }
        if (!who.optBoolean("ok")) {
            val code = PlanCore.safeCode(who.optString("code", "not_found"))
            dao.checkpoint(taskId, "executing", index + 1, code, System.currentTimeMillis(), PlanCore.stepCheckpoint(index, false, code))
            dao.finishWithoutSuccess(taskId, "failed", code, System.currentTimeMillis())
            finish(ctx, name, date, false, PlanCore.summary(done, "${who.optString("summary")} The call wasn't placed."), false)
            return
        }
        val person = who.optString("name")
        val number = who.optString("number")
        val app = who.optString("app")
        // The same card comms.ts opens for a call: who, and where when it isn't the phone.
        val label = if (number.isNotBlank() && number != person) "$person ($number)" else person
        val where = if (app == "whatsapp") " on WhatsApp" else ""
        val payload = JSONObject()
            .put("action", "call").put("to", step.to).put("name", person).put("number", number)
            .put("route", who.optString("route")).put("app", app).put("text", "").put("video", false)
        val (id, err) = Decisions.open(ctx, "call", "Call $label$where?", "Voice call, from your $name routine", payload.toString())
        if (id == null) {
            dao.finishWithoutSuccess(taskId, "failed", "decision_refused", System.currentTimeMillis())
            finish(ctx, name, date, false, PlanCore.summary(done, "I couldn't ask you about the call ($err)."), false)
            return
        }
        dao.checkpoint(taskId, "policy_check", index, "awaiting_approval", System.currentTimeMillis(), PlanCore.waitCheckpoint(index, id))
        val wait = JSONObject().put("task", taskId).put("name", name).put("date", date).put("index", index)
            .put("done", JSONArray(done)).put("codes", JSONArray(codes)).put("who", label)
        synchronized(this) {
            val all = waits(ctx).put(id, wait)
            prefs(ctx).edit().putString(WAITS, all.toString()).apply()
        }
        // A decision only expires when something looks at it; look once it's due to.
        WorkManager.getInstance(ctx).enqueueUniqueWork(
            "plan-expire:$id",
            ExistingWorkPolicy.KEEP,
            OneTimeWorkRequestBuilder<PlanExpireWorker>()
                .setInitialDelay(DecisionCore.PARK_MS + 60_000L, TimeUnit.MILLISECONDS)
                .setInputData(workDataOf("id" to id))
                .build(),
        )
        notify(ctx, name, "$name ran", PlanCore.summary(done, "Waiting for your OK to call $label."))
        record(ctx, name, date, true, PlanCore.summary(done, "Waiting for your OK to call $label."))
    }

    private fun waits(ctx: Context): JSONObject =
        runCatching { JSONObject(prefs(ctx).getString(WAITS, null) ?: "{}") }.getOrDefault(JSONObject())

    /**
     * From Decisions: decision [id] was answered or expired. [state] is the decision's
     * end: done | failed (approved and run) | declined | expired. Only a decision this
     * runner opened has a wait; any other returns at once.
     */
    suspend fun onDecision(ctx: Context, id: String, state: String, ok: Boolean, summary: String) {
        val wait = synchronized(this) {
            val all = waits(ctx)
            val w = all.optJSONObject(id) ?: return
            all.remove(id)
            prefs(ctx).edit().putString(WAITS, all.toString()).apply()
            w
        }
        val dao = dao(ctx)
        val taskId = wait.optString("task")
        val name = wait.optString("name")
        val date = wait.optString("date")
        val index = wait.optInt("index")
        val done = wait.optJSONArray("done")?.let { a -> (0 until a.length()).map { a.optString(it) } } ?: emptyList()
        val codes = wait.optJSONArray("codes")?.let { a -> (0 until a.length()).map { a.optString(it) } } ?: emptyList()
        val who = wait.optString("who")
        val now = System.currentTimeMillis()
        when (state) {
            "done", "failed" -> {
                val code = if (ok) "ok" else "action_failed"
                // From policy_check (or suspended, if the app's recovery ran meanwhile).
                dao.checkpoint(taskId, "policy_check", index, "approved", now)
                dao.checkpoint(taskId, "executing", index + 1, code, now, PlanCore.stepCheckpoint(index, ok, code))
                if (ok) succeed(dao, taskId, codes + code) else dao.finishWithoutSuccess(taskId, "failed", code, now)
                val call = if (ok) "Called $who." else "The call to $who didn't go through: $summary"
                finish(ctx, name, date, ok, PlanCore.summary(done, call), false)
            }
            else -> {
                dao.cancel(taskId, now)
                val why = if (state == "declined") "You cancelled the call to $who." else "The call to $who wasn't approved in time."
                finish(ctx, name, date, true, PlanCore.summary(done, why), false)
            }
        }
    }

    /** Stopped partway by something outside the plan (recovery, a cancel, the deadline). */
    private fun stopped(ctx: Context, name: String, date: String, taskId: String, done: List<String>, why: String) {
        Log.i(TAG, "$name: $taskId stopped partway")
        notify(ctx, name, "$name stopped partway", PlanCore.summary(done, why))
        record(ctx, name, date, false, PlanCore.summary(done, why))
    }

    private suspend fun finish(ctx: Context, name: String, date: String, ok: Boolean, text: String, brief: Boolean) {
        val briefing = if (brief) {
            try {
                RoutineBrief.compose(ctx)
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                null
            }
        } else null
        notify(ctx, name, if (ok) "$name ran" else "$name stopped", text, briefing)
        record(ctx, name, date, ok, text)
    }

    /** Couldn't run by itself: the usual notice, so a tap still runs it in JARVIS. */
    private fun fallback(ctx: Context, name: String, date: String, brief: Boolean, at: Long) {
        RoutineAlarms.post(ctx, name, date, "Time for $name")
        if (brief) RoutineBrief.enqueue(ctx, name, date, at)
    }

    /** What happened, in a notification of its own (not the tap-to-run one: tapping this
     *  only opens JARVIS, and never runs the routine a second time). */
    private fun notify(ctx: Context, name: String, title: String, text: String, briefing: String? = null) {
        val open = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val body = if (briefing.isNullOrBlank()) text else "$text\n\n$briefing"
        val b = NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            // A call's name and a briefing are private: the lock screen says only that it ran.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle(title)
                    .setContentText("Unlock to see what JARVIS did.")
                    .build(),
            )
        if (open != null) {
            b.setContentIntent(
                PendingIntent.getActivity(
                    ctx, "plan:$name".hashCode(), open,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
        }
        try {
            NotificationManagerCompat.from(ctx).notify("plan:$name", NOTIFICATION_ID, b.build())
        } catch (e: SecurityException) {
            Log.w(TAG, "plan notification not permitted: ${e.message}")
        }
    }

    /** A finished (or waiting) run, kept for JS to count as the routine's run that day. */
    private fun record(ctx: Context, name: String, date: String, ok: Boolean, summary: String) = synchronized(this) {
        val list = runCatching { JSONArray(prefs(ctx).getString(RUNS, null) ?: "[]") }.getOrDefault(JSONArray())
        list.put(JSONObject().put("name", name).put("date", date).put("ok", ok).put("summary", summary).put("at", System.currentTimeMillis()))
        while (list.length() > MAX_RUNS) list.remove(0)
        prefs(ctx).edit().putString(RUNS, list.toString()).apply()
    }

    /** plan_take: the runs since the last take, handed over once (polled, ARCHITECTURE §5). */
    fun take(ctx: Context): JSONArray = synchronized(this) {
        val list = runCatching { JSONArray(prefs(ctx).getString(RUNS, null) ?: "[]") }.getOrDefault(JSONArray())
        prefs(ctx).edit().remove(RUNS).apply()
        list
    }
}

/** Runs one plan. A failure is reported by the run itself; it's never retried. */
class PlanRunWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        try {
            PlanRunner.run(
                applicationContext,
                inputData.getString("name").orEmpty(),
                inputData.getString("date").orEmpty(),
                inputData.getLong("at", 0L),
                inputData.getString("plan").orEmpty(),
                inputData.getBoolean("brief", false),
            )
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            Log.w("PlanRunner", "plan run failed: ${e.message}")
        }
        return Result.success()
    }
}

/** Looks at a parked call's decision once it's due to expire, so the plan is closed. */
class PlanExpireWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val id = inputData.getString("id").orEmpty()
        if (id.isNotEmpty()) runCatching { Decisions.status(applicationContext, id) }
        return Result.success()
    }
}

package com.jarvis.phone

import android.app.Activity
import android.app.KeyguardManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.provider.AlarmClock
import android.provider.Settings
import android.text.format.DateFormat
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.TimeZone
import java.util.UUID

/**
 * The background turn (MASTERPLAN idea 1, Background Brain): JARVIS answering with its app
 * closed. A hidden WebView is paused about a minute after JARVIS leaves the screen, so
 * until now a WhatsApp or Telegram command, or a routine whose words need a model, waited
 * on a "tap and JARVIS answers it" notification. With Settings ▸ "Answer with JARVIS
 * closed" on (off by default), the phone answers those itself.
 *
 * Every decision is the Rust core's (`core/src/background.rs`, over JNI, BackgroundCore):
 * whether to answer at all, the plan without a model, the planner's prompt, what the
 * model's plan means, the strict check of the plan and the reply's words. This file only
 * performs the steps, through the same Android calls the rest of JARVIS uses, and
 * checkpoints each into the task store's journal (AutonomyTaskStore).
 *
 * What keeps it safe:
 * - A message may only plan what a message may do in the app (`FROM_WHATSAPP_TOOLS`,
 *   `FROM_TELEGRAM_TOOLS`), minus what needs the web or the app: quiet switches, the
 *   volume, a timer, an alarm, a reminder, the time, the date, the weather and a short
 *   answer. Nothing messages anyone, calls, reads the phone or drives an app.
 * - Only a plan the core's strict reader passes runs, whole or not at all; a step that
 *   fails stops the rest.
 * - A step is reported done only when its Android call said so; a Clock request is
 *   reported as sent, never as set.
 * - A routine (the user's own words) may end on one phone task. It never starts by
 *   itself: a notification asks, its button needs the phone unlocked
 *   ([BackgroundTaskActivity]), and only then does the native operator run it, with its
 *   own stops for anything riskier (R3 always stops for a human).
 * - Without the core, a model route, or when the plan needs the app ("needs_app"), the
 *   message is left for the app as before: the usual notice, and JS answers it once open.
 * - What was answered is handed to JS once (`background_take`) for the chat and the
 *   agenda; nothing of it is kept beyond that.
 */
object BackgroundTurn {
    private const val TAG = "BackgroundTurn"
    private const val PREFS = "jarvis_background"
    private const val ANSWER_CLOSED = "answerClosed"
    private const val WA_MODE = "whatsappMode"
    private const val PC_ONLINE = "pcOnline"
    private const val TURNS = "turns"
    private const val ASKS = "asks"
    private const val MAX_TURNS = 20
    private const val NOTIFICATION_ID = 7250
    /** How long the steps of one turn may take, end to end. */
    private const val RUN_MS = 3 * 60_000L
    /** How long a phone task waits for the OK: as long as an F4 decision is parked. */
    private val ASK_MS = DecisionCore.PARK_MS
    const val EXTRA_ID = "com.jarvis.phone.BACKGROUND_ASK"
    const val ACTION_NOT_NOW = "com.jarvis.phone.BACKGROUND_ASK_NOT_NOW"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun dao(ctx: Context) = AutonomyTaskDatabase.get(ctx).tasks()

    // ── Settings (JS keeps them in step: `background_config`) ──

    fun configure(ctx: Context, answerClosed: Boolean, whatsappMode: String, pcOnline: Boolean) {
        prefs(ctx).edit()
            .putBoolean(ANSWER_CLOSED, answerClosed)
            .putString(WA_MODE, whatsappMode.take(12))
            .putBoolean(PC_ONLINE, pcOnline)
            .apply()
    }

    fun answerClosed(ctx: Context): Boolean = prefs(ctx).getBoolean(ANSWER_CLOSED, false)

    // ── The core ──

    private fun core(op: String, vararg args: Any?): String? = RustCore.bridge(BackgroundCore.request(op, *args))
    private fun coreObject(op: String, vararg args: Any?): JSONObject? = BackgroundCore.answerObject(core(op, *args))

    /**
     * From WhatsAppInbox / TelegramBot when a command arrives: what to do with it. "js":
     * the app is awake and answers it; "answer": answer it here ([answer]); anything else
     * ("notice", "leave", "stale"): the old behaviour. Without the core: "notice".
     */
    fun claim(ctx: Context, source: String, sincePollMs: Long, ageMs: Long): String {
        val p = prefs(ctx)
        val mode = if (source == "whatsapp") p.getString(WA_MODE, "always") ?: "always" else "always"
        if (sincePollMs <= 6_000L) return "js"
        if (!RustCore.available()) return "notice"
        val facts = BackgroundCore.claimFacts(
            source, p.getBoolean(ANSWER_CLOSED, false), mode, p.getBoolean(PC_ONLINE, false),
            sincePollMs, ageMs, ready = true,
        )
        return BackgroundCore.claimAction(core("claim", facts)) ?: "notice"
    }

    /** What one turn came to. [reply] null: not answered here (left for the app). */
    data class Outcome(val reply: String?, val code: String, val reminders: List<Triple<String, String, String>> = emptyList())

    /**
     * Answer one message natively: run the turn, then [send] the reply where the message
     * came from. When the turn can't answer it, [fallback] leaves it for the app.
     */
    fun answer(
        ctx: Context,
        source: String,
        key: String,
        sender: String,
        text: String,
        send: suspend (String) -> Pair<Boolean, String>,
        fallback: () -> Unit,
    ) {
        val app = ctx.applicationContext
        scope.launch {
            val out = try {
                run(app, source, key, sender, text, null)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "$source turn failed: ${e.message}")
                Outcome(null, "crashed")
            }
            val reply = out.reply
            if (reply == null) {
                Log.i(TAG, "$source: left for the app (${out.code})")
                fallback()
                return@launch
            }
            val (sent, said) = withContext(Dispatchers.IO) { send(reply) }
            Log.i(TAG, "$source: answered natively (${out.code}); sent=$sent")
            record(app, BackgroundCore.record(source, sender, text, if (sent) reply else "$reply\n\n($said)", out.code, System.currentTimeMillis(), out.reminders))
        }
    }

    /** From RoutineAlarms: a routine the user lets run with JARVIS closed whose words need
     *  a model (no compiled plan). */
    fun enqueueRoutine(ctx: Context, name: String, date: String, at: Long, prompt: String, brief: Boolean) {
        val request = OneTimeWorkRequestBuilder<BackgroundRoutineWorker>()
            .setInputData(workDataOf("name" to name, "date" to date, "at" to at, "prompt" to prompt.take(2_000), "brief" to brief))
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("background-routine:$name:$date", ExistingWorkPolicy.KEEP, request)
    }

    internal suspend fun runRoutine(ctx: Context, name: String, date: String, at: Long, prompt: String, brief: Boolean) {
        val fallback = {
            RoutineAlarms.post(ctx, name, date, "Time for $name")
            if (brief) RoutineBrief.enqueue(ctx, name, date, at)
        }
        // The routine's own "Run with JARVIS closed" switch is the user's say-so here;
        // "Answer with JARVIS closed" is for messages from other people's apps.
        if (System.currentTimeMillis() - at > PlanRunner.LATE_MS || !RustCore.available()) {
            fallback()
            return
        }
        val out = try {
            run(ctx, "routine", "$name:$date", name, prompt, name)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "routine $name failed: ${e.message}")
            Outcome(null, "crashed")
        }
        val reply = out.reply ?: run {
            Log.i(TAG, "routine $name: left for a tap (${out.code})")
            fallback()
            return
        }
        notifyRoutine(ctx, name, if (out.code == "done") "$name ran" else "$name: ${out.code}", reply)
        record(ctx, BackgroundCore.record("routine", name, prompt, reply, out.code, System.currentTimeMillis(), out.reminders).put("date", date))
    }

    // ── One turn ──

    /**
     * Plan, check and run one request. [routine]: the routine's name when it is one (a
     * phone task then asks for the OK under that name).
     */
    internal suspend fun run(ctx: Context, source: String, key: String, sender: String, text: String, routine: String?): Outcome {
        val now = System.currentTimeMillis()
        val tz = TimeZone.getDefault()
        val h24 = DateFormat.is24HourFormat(ctx)
        var turn = coreObject("direct", text, source)
        if (turn == null) {
            val prompt = coreObject("prompt", source, text, BackgroundCore.facts(BackgroundCore.nowWords(now, tz, h24), sender))
                ?: return Outcome(null, "no_core")
            val raw = try {
                ModelPlan.complete(ctx, prompt.optString("system"), prompt.optString("user"))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "no model answered: ${e.message}")
                return Outcome(null, "no_model")
            }
            val read = coreObject("read", raw, source) ?: return Outcome(null, "no_core")
            turn = read.optJSONObject("turn") ?: return Outcome(null, read.optString("code", "unreadable"))
        }
        if (!BackgroundCore.passed(core("check", turn))) return Outcome(null, "refused")
        val steps = BackgroundCore.steps(turn) ?: return Outcome(null, "refused")

        val dao = dao(ctx)
        val taskId = BackgroundCore.taskId(source, key)
        val plan = BackgroundCore.plan(source, steps)
        if (TaskJournalPayloadPolicy.typedPlan(plan) == null) return Outcome(null, "journal_refused")
        val begun = dao.begin(
            AutonomyTaskEntity(
                taskId = taskId,
                goal = if (routine != null) "Routine: $routine" else "From ${source.replaceFirstChar { it.uppercase() }}",
                state = "planning",
                risk = if (steps.any { it is BackgroundCore.Step.PhoneTask }) "approval" else "low",
                deadlineAtMs = now + RUN_MS,
                idempotencyKey = taskId,
                sourceDeviceId = "native-background-turn",
                typedPlanJson = plan,
                retryBudget = 0,
            ),
        )
        if (!begun.created) return Outcome(null, "duplicate")
        if (dao.checkpoint(taskId, "policy_check", 0, "checked", now) != 1 ||
            dao.checkpoint(taskId, "executing", 0, "start", System.currentTimeMillis()) != 1
        ) {
            dao.finishWithoutSuccess(taskId, "failed", "interrupted", System.currentTimeMillis())
            return Outcome(null, "interrupted")
        }

        // From here on the turn always has a reply: without one the app would run it again.
        val reminders = mutableListOf<Triple<String, String, String>>()
        val results = BackgroundCore.runSteps(
            steps,
            { acts(it) },
            {
                try {
                    perform(ctx, it, now, tz, h24, routine, taskId, reminders)
                } catch (e: Exception) {
                    Log.w(TAG, "a ${BackgroundCore.kindOf(it)} step broke: ${e.javaClass.simpleName}")
                    throw e
                }
            },
            { i, step, status ->
                val what = PlanCore.safeCode(BackgroundCore.kindOf(step) + "_" + status)
                dao.checkpoint(taskId, "executing", i + 1, what, System.currentTimeMillis()) == 1
            },
        )
        val (reply, code) = BackgroundCore.replyOf(core("reply", turn, results)) ?: (BackgroundCore.NO_WORDS to "failed")
        val t = System.currentTimeMillis()
        try {
            if (code == "done") {
                val receipt = BackgroundCore.receipt(taskId, code)
                if (dao.checkpoint(taskId, "verifying", steps.size, "replied", t) != 1 ||
                    dao.finishSucceeded(taskId, "done", receipt, BackgroundCore.sha256(receipt), t) != 1
                ) Log.i(TAG, "$taskId: the journal refused the finish; the reply is still sent")
            } else {
                dao.finishWithoutSuccess(taskId, if (code == "waiting") "suspended" else "failed", PlanCore.safeCode(code), t)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "$taskId: the journal didn't take the finish (${e.javaClass.simpleName}); the reply is still sent")
        }
        return Outcome(reply, code, reminders)
    }

    /** Steps that change something: after a failed one, the rest of these don't run. */
    private fun acts(step: BackgroundCore.Step) = step is BackgroundCore.Step.Device || step is BackgroundCore.Step.Volume ||
        step is BackgroundCore.Step.Timer || step is BackgroundCore.Step.Alarm || step is BackgroundCore.Step.Reminder ||
        step is BackgroundCore.Step.PhoneTask

    private suspend fun perform(
        ctx: Context,
        step: BackgroundCore.Step,
        now: Long,
        tz: TimeZone,
        h24: Boolean,
        routine: String?,
        taskId: String,
        reminders: MutableList<Triple<String, String, String>>,
    ): JSONObject = withContext(Dispatchers.IO) {
        fun of(r: JSONObject): JSONObject =
            if (r.optBoolean("ok")) BackgroundCore.result("ok") else BackgroundCore.result("failed", r.optString("summary"))
        when (step) {
            is BackgroundCore.Step.Device -> of(DirectActions.quietDevice(ctx, step.action))
            is BackgroundCore.Step.Volume -> of(DirectActions.quietVolume(ctx, step.level))
            is BackgroundCore.Step.Timer -> timer(ctx, step.seconds, now)
            is BackgroundCore.Step.Alarm -> alarm(ctx, step.hour, step.minute)
            is BackgroundCore.Step.Reminder -> {
                val at = BackgroundCore.reminderAt(step, now, tz)
                if (at == null) {
                    BackgroundCore.result("failed", "that time has already passed")
                } else {
                    val armed = ReminderAlarms.add(ctx, BackgroundCore.reminderId(at, step.text), step.text, at)
                    if (!armed.notifications) {
                        BackgroundCore.result("failed", "JARVIS's notifications are turned off, so it couldn't show")
                    } else {
                        val (d, t) = BackgroundCore.agendaDate(at, tz)
                        reminders += Triple(d, t, step.text)
                        BackgroundCore.result("ok")
                    }
                }
            }
            is BackgroundCore.Step.Time -> BackgroundCore.result("ok", MissionCore.clock(now, tz, h24))
            is BackgroundCore.Step.Day -> BackgroundCore.result("ok", BackgroundCore.dayWords(now, tz))
            is BackgroundCore.Step.Weather -> RoutineBrief.weatherNow(ctx)?.let { BackgroundCore.result("ok", it) }
                ?: BackgroundCore.result("failed", "JARVIS has no saved place yet, or the weather service didn't answer")
            is BackgroundCore.Step.Answer -> BackgroundCore.result("ok")
            is BackgroundCore.Step.PhoneTask ->
                if (routine != null && Decisions.canAsk(ctx) && ask(ctx, routine, step.goal, taskId)) BackgroundCore.result("waiting")
                else BackgroundCore.result("failed", "JARVIS couldn't ask for your OK on the phone")
        }
    }

    /** Android lets JARVIS start the Clock app from the background only when it may draw
     *  over other apps or its accessibility service is on. */
    private fun mayStartActivities(ctx: Context): Boolean =
        JarvisAccessibilityService.instance != null ||
            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && Settings.canDrawOverlays(ctx))

    private fun clock(ctx: Context, intent: Intent): Boolean = try {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (intent.resolveActivity(ctx.packageManager) == null) false else {
            ctx.startActivity(intent)
            true
        }
    } catch (e: RuntimeException) {
        Log.w(TAG, "Clock request refused: ${e.message}")
        false
    }

    private fun timer(ctx: Context, seconds: Int, now: Long): JSONObject {
        if (mayStartActivities(ctx)) {
            val sent = clock(
                ctx,
                Intent(AlarmClock.ACTION_SET_TIMER)
                    .putExtra(AlarmClock.EXTRA_LENGTH, seconds)
                    .putExtra(AlarmClock.EXTRA_SKIP_UI, true),
            )
            if (sent) return BackgroundCore.result("sent")
        }
        // No Clock: JARVIS's own exact alarm posts a notification when the time is up.
        val at = now + seconds * 1_000L
        val armed = ReminderAlarms.add(ctx, BackgroundCore.reminderId(at, "Timer"), "Your timer is up", at)
        return if (armed.notifications) BackgroundCore.result("notify")
        else BackgroundCore.result("failed", "JARVIS's notifications are turned off, so nothing would ring")
    }

    private fun alarm(ctx: Context, hour: Int, minute: Int): JSONObject {
        if (!mayStartActivities(ctx)) {
            return BackgroundCore.result("failed", "Android only lets JARVIS open the Clock app while it's open, or with its accessibility service on")
        }
        val sent = clock(
            ctx,
            Intent(AlarmClock.ACTION_SET_ALARM)
                .putExtra(AlarmClock.EXTRA_HOUR, hour)
                .putExtra(AlarmClock.EXTRA_MINUTES, minute)
                .putExtra(AlarmClock.EXTRA_SKIP_UI, true),
        )
        return if (sent) BackgroundCore.result("sent") else BackgroundCore.result("failed", "the Clock app didn't take the request")
    }

    // ── A phone task waits for the OK ──

    private fun loadAsks(ctx: Context): JSONObject =
        runCatching { JSONObject(prefs(ctx).getString(ASKS, null) ?: "{}") }.getOrDefault(JSONObject())

    /** Ask on a notification whether to run [goal] now. True when the ask is up. */
    private fun ask(ctx: Context, routine: String, goal: String, parentTaskId: String): Boolean = synchronized(this) {
        val id = UUID.randomUUID().toString()
        val now = System.currentTimeMillis()
        val asks = loadAsks(ctx)
        // Expired asks go; one routine has one ask at a time.
        asks.keys().asSequence().toList().forEach { k ->
            val a = asks.optJSONObject(k)
            if (a == null || a.optLong("expires") <= now || a.optString("routine") == routine) asks.remove(k)
        }
        asks.put(id, JSONObject().put("routine", routine).put("goal", goal).put("parent", parentTaskId).put("expires", now + ASK_MS))
        prefs(ctx).edit().putString(ASKS, asks.toString()).commit()
        postAsk(ctx, id, routine, goal)
    }

    private fun askIntent(ctx: Context, id: String, code: Int): PendingIntent = PendingIntent.getActivity(
        ctx,
        code,
        Intent(ctx, BackgroundTaskActivity::class.java)
            .putExtra(EXTRA_ID, id)
            .setData(android.net.Uri.parse("jarvis-background://$id"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_HISTORY),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun notificationId(id: String) = 0x4B00000 or (id.hashCode() and 0xFFFFF)

    private fun postAsk(ctx: Context, id: String, routine: String, goal: String): Boolean = try {
        val nid = notificationId(id)
        val public = NotificationCompat.Builder(ctx, Decisions.channel(ctx))
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle("JARVIS needs your OK")
            .build()
        val run = NotificationCompat.Action.Builder(0, "Do it", askIntent(ctx, id, nid + 1))
            .setAuthenticationRequired(true)
            .build()
        // A way to say no that runs nothing: the ask goes, as if it had run out.
        val notNow = PendingIntent.getBroadcast(
            ctx, nid + 2,
            Intent(ctx, BackgroundAskReceiver::class.java).setAction(ACTION_NOT_NOW).putExtra(EXTRA_ID, id),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = NotificationCompat.Builder(ctx, Decisions.channel(ctx))
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle("Your $routine routine needs your OK")
            .setContentText(goal)
            .setStyle(NotificationCompat.BigTextStyle().bigText("$goal\n\nJARVIS will do this on your phone. Nothing runs until you tap Do it; Not now skips it."))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(public)
            .setTimeoutAfter(ASK_MS)
            .setAutoCancel(true)
            .addAction(run)
            .addAction(0, "Not now", notNow)
            .build()
        NotificationManagerCompat.from(ctx).notify(nid, n)
        true
    } catch (e: SecurityException) {
        Log.w(TAG, "ask notification not permitted: ${e.message}")
        false
    }

    /** "Not now": the ask is dropped and nothing runs. No unlock needed, since it only
     *  takes something away. */
    fun decline(ctx: Context, id: String) {
        synchronized(this) {
            val asks = loadAsks(ctx)
            asks.remove(id)
            prefs(ctx).edit().putString(ASKS, asks.toString()).commit()
        }
        NotificationManagerCompat.from(ctx).cancel(notificationId(id))
        Log.i(TAG, "ask $id: not now")
    }

    /** "Do it" on an unlocked phone: the phone task runs once, on the native operator,
     *  with the OK as its up-front consent. First tap wins; an expired ask runs nothing. */
    fun approve(act: Activity, id: String) {
        val km = act.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        if (km.isKeyguardLocked) {
            Log.w(TAG, "ask $id: tapped while locked, left open")
            act.finish()
            return
        }
        val ctx = act.applicationContext
        val a = synchronized(this) {
            val asks = loadAsks(ctx)
            val found = asks.optJSONObject(id)
            asks.remove(id)
            prefs(ctx).edit().putString(ASKS, asks.toString()).commit()
            found
        }
        NotificationManagerCompat.from(ctx).cancel(notificationId(id))
        if (a == null || a.optLong("expires") <= System.currentTimeMillis()) {
            Log.i(TAG, "ask $id: gone or expired, nothing runs")
            act.finish()
            return
        }
        // Off the screen first: the operator works on whatever is showing.
        act.finish()
        val goal = a.optString("goal")
        scope.launch { startTask(ctx, a.optString("routine"), goal) }
    }

    private suspend fun startTask(ctx: Context, routine: String, goal: String) {
        val why = when {
            JarvisAccessibilityService.instance == null -> "JARVIS's accessibility service is off"
            NativeOperator.isRunning() || WorkflowRunner.isRunning() || DemoRecorder.active -> "another phone task is running"
            else -> null
        }
        val routes = ModelPlan.routes(ctx).map { it.second }
        val reason = why ?: if (routes.isEmpty()) "no model route has a key" else null
        if (reason != null) {
            notifyRoutine(ctx, routine, "$routine: the phone task didn't start", "Couldn't start it: $reason.")
            return
        }
        val dao = dao(ctx)
        val taskId = "bgop-" + UUID.randomUUID().toString().replace("-", "").take(24)
        val risk = taskRisk(goal, "", java.util.Locale.getDefault().language)
        val begun = dao.begin(
            AutonomyTaskEntity(
                taskId = taskId,
                goal = goal.take(200),
                state = "planning",
                risk = risk,
                deadlineAtMs = System.currentTimeMillis() + 10 * 60_000L,
                idempotencyKey = taskId,
                sourceDeviceId = "native-background-turn",
                retryBudget = 0,
            ),
        )
        if (!begun.created) return
        val error = NativeOperator.start(ctx, dao, taskId, goal, preAuthorizedR2 = risk == "R2", goalRisk = risk, routes = routes)
        if (error != null) {
            dao.finishWithoutSuccess(taskId, "failed", "operator_busy", System.currentTimeMillis())
            notifyRoutine(ctx, routine, "$routine: the phone task didn't start", error)
        }
    }

    // ── What happened ──

    private fun notifyRoutine(ctx: Context, name: String, title: String, text: String) {
        val open = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val b = NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setAutoCancel(true)
            // What a routine did can be private: the lock screen says only that it ran.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle("JARVIS ran a routine")
                    .setContentText("Unlock to see what JARVIS did.")
                    .build(),
            )
        if (open != null) {
            b.setContentIntent(
                PendingIntent.getActivity(ctx, "bg:$name".hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE),
            )
        }
        try {
            NotificationManagerCompat.from(ctx).notify("bg:$name", NOTIFICATION_ID, b.build())
        } catch (e: SecurityException) {
            Log.w(TAG, "routine notification not permitted: ${e.message}")
        }
    }

    private fun record(ctx: Context, entry: JSONObject) = synchronized(this) {
        val list = runCatching { JSONArray(prefs(ctx).getString(TURNS, null) ?: "[]") }.getOrDefault(JSONArray())
        list.put(entry)
        while (list.length() > MAX_TURNS) list.remove(0)
        prefs(ctx).edit().putString(TURNS, list.toString()).apply()
    }

    /** background_take: the turns answered here since the last take, handed over once
     *  (polled, ARCHITECTURE §5), for the chat and the agenda. */
    fun take(ctx: Context): JSONArray = synchronized(this) {
        val list = runCatching { JSONArray(prefs(ctx).getString(TURNS, null) ?: "[]") }.getOrDefault(JSONArray())
        prefs(ctx).edit().remove(TURNS).apply()
        list
    }
}

/** Runs one routine's background turn. A failure leaves the usual notice; never retried. */
class BackgroundRoutineWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        try {
            BackgroundTurn.runRoutine(
                applicationContext,
                inputData.getString("name").orEmpty(),
                inputData.getString("date").orEmpty(),
                inputData.getLong("at", 0L),
                inputData.getString("prompt").orEmpty(),
                inputData.getBoolean("brief", false),
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("BackgroundTurn", "routine worker failed: ${e.message}")
        }
        return Result.success()
    }
}

/**
 * Where a phone task's "Do it" lands: an activity, so Android asks for the unlock first.
 * No UI (translucent); it hands the OK over and finishes once the task has started.
 */
class BackgroundTaskActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent?.getStringExtra(BackgroundTurn.EXTRA_ID).orEmpty()
        if (id.isNotEmpty()) BackgroundTurn.approve(this, id) else finish()
    }
}

/** A routine's phone task "Not now" (BackgroundTurn.kt): drops the ask, runs nothing. */
class BackgroundAskReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != BackgroundTurn.ACTION_NOT_NOW) return
        val id = intent.getStringExtra(BackgroundTurn.EXTRA_ID).orEmpty()
        if (id.isNotEmpty()) BackgroundTurn.decline(context.applicationContext, id)
    }
}

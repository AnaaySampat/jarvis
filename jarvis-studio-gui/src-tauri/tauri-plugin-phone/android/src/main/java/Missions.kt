package com.jarvis.phone

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.CalendarContract
import android.text.format.DateFormat
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.TimeZone

/**
 * Missions (MASTERPLAN idea 4, first slice): a goal the phone checks on once a day, for
 * days, by READING only, with JARVIS closed (schedule/missions.ts is the app's side).
 *
 * The phone owns the missions and their progress logs (SharedPreferences, JSON as the
 * Rust core writes it): a check writes its own outcome while the WebView sleeps. One
 * exact alarm, for the earliest mission, like RoutineAlarms. When it fires, each due
 * mission's check goes to WorkManager (online only) and runs here:
 *
 *   core tick (due? late? past its last day?) → a task-store task, one per mission per
 *   day (its idempotency key) → a "started" claim in the log → read its sources (the
 *   event log's messages, the calendar) → core prompt → ONE model call (ModelPlan) →
 *   core reply → the outcome in the log and the journal → core notice → a notification
 *   hidden on the lock screen.
 *
 * What keeps it safe:
 * - It only reads. Nothing here sends, replies, calls, taps or changes a setting, and the
 *   model's answer is only ever shown (an answer that says it did something is thrown
 *   away by the core).
 * - Every decision is the core's, over JNI (MissionCore builds the requests). When the
 *   core can't load, a mission is never saved and a check never runs: there is no Kotlin
 *   copy to drift.
 * - No model, an unreadable answer, nothing readable: a plain failed entry, never progress.
 * - Interrupted work is never replayed: the claim stays behind and reads "Interrupted",
 *   and the day's task id refuses a second start.
 * - "Looks done" is a nudge; only the user stops a mission.
 */
object Missions {
    private const val TAG = "Missions"
    private const val PREFS = "jarvis_missions"
    private const val LIST = "missions"
    private const val AT = "at"
    private const val NOTIFICATION_ID = 7250
    /** On a notification that was posted as an alert, so a later check can tell. */
    private const val EXTRA_ALERT = "com.jarvis.phone.MISSION_ALERT"
    /** How long one check's journal task may take, end to end. */
    private const val RUN_MS = 10 * 60_000L
    private const val MAX_EVENTS = 12
    private const val NO_CORE = "Missions need JARVIS's core, and it didn't load on this phone."

    private val lock = Any()

    data class Saved(val ok: Boolean, val summary: String, val nextAt: Long = -1, val exact: Boolean = true, val notifications: Boolean = true)

    // ── The core, over JNI ──

    private fun core(op: String, vararg args: Any?): Any? =
        MissionCore.answer(RustCore.bridge(MissionCore.request(op, *args)))

    private fun coreObject(op: String, vararg args: Any?): JSONObject? = core(op, *args) as? JSONObject

    // ── The store ──

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun load(ctx: Context): JSONArray = MissionCore.parseList(prefs(ctx).getString(LIST, null))

    /** Written at once (commit): a check's claim must be on disk before it reads anything. */
    private fun store(ctx: Context, list: JSONArray) {
        prefs(ctx).edit().putString(LIST, list.toString()).commit()
    }

    private fun loadAt(ctx: Context): JSONObject =
        runCatching { JSONObject(prefs(ctx).getString(AT, null) ?: "{}") }.getOrDefault(JSONObject())

    /** mission_list: every mission with its log, as stored. */
    fun list(ctx: Context): JSONArray = synchronized(lock) { load(ctx) }

    /** mission_save: a new mission the app built and the core checked; checked again here
     *  (core `mission_valid`), then stored and armed. */
    fun save(ctx: Context, json: String): Saved {
        if (!RustCore.available()) return Saved(false, NO_CORE)
        val mission = runCatching { JSONObject(json) }.getOrNull() ?: return Saved(false, "That isn't a mission.")
        val id = mission.optString("id")
        synchronized(lock) {
            val list = load(ctx)
            val (ok, reason) = MissionCore.verdict(
                RustCore.bridge(MissionCore.request("mission_valid", mission, MissionCore.active(list).size)),
            ) ?: return Saved(false, NO_CORE)
            if (!ok) return Saved(false, refusal(reason))
            if (MissionCore.find(list, id) != null) return Saved(false, "That mission is already saved.")
            store(ctx, MissionCore.put(list, mission))
        }
        val (ats, exact) = rearm(ctx)
        Log.i(TAG, "saved $id")
        return Saved(true, "Saved.", ats[id] ?: -1, exact, NotificationManagerCompat.from(ctx).areNotificationsEnabled())
    }

    private fun refusal(reason: String): String = when (reason) {
        "too_many" -> "There are already 5 running missions: stop one first."
        "bad_until", "too_long" -> "A mission's last day has to be within 90 days."
        else -> "The phone refused that mission ($reason)."
    }

    /** mission_stop: no more checks; the log is kept. */
    fun stop(ctx: Context, id: String): Pair<Boolean, String> {
        val now = System.currentTimeMillis()
        synchronized(lock) {
            val list = load(ctx)
            val m = MissionCore.find(list, id) ?: return false to "No such mission."
            if (m.optString("state") != "active") return true to "It isn't running."
            store(ctx, MissionCore.put(list, MissionCore.ended(m, "stopped", now)))
        }
        rearm(ctx)
        return true to "Stopped."
    }

    /** mission_delete: the mission and its log, gone. */
    fun delete(ctx: Context, id: String): Pair<Boolean, String> {
        synchronized(lock) {
            val list = load(ctx)
            if (MissionCore.find(list, id) == null) return false to "No such mission."
            store(ctx, MissionCore.remove(list, id))
        }
        rearm(ctx)
        NotificationManagerCompat.from(ctx).cancel(tag(id), NOTIFICATION_ID)
        return true to "Deleted."
    }

    /** mission_run_now: today's check, now, if the core says one is still open today. */
    fun runNow(ctx: Context, id: String): Pair<Boolean, String> {
        if (!RustCore.available()) return false to NO_CORE
        val now = System.currentTimeMillis()
        val tz = TimeZone.getDefault()
        val m = synchronized(lock) { MissionCore.find(load(ctx), id) } ?: return false to "No such mission."
        val date = MissionCore.isoDate(now, tz)
        val tick = coreObject("mission_tick", m, MissionCore.tickFacts(date, MissionCore.getDay(now, tz), 0, true, now))
            ?: return false to NO_CORE
        if (tick.optBoolean("expire")) {
            expire(ctx, id, now)
            return false to "Its last day has passed, so it has stopped."
        }
        if (!tick.optBoolean("run")) {
            return false to when (tick.optString("code")) {
                "already_ran" -> "It already checked today. Its next check is on its next day."
                "not_active" -> "That mission isn't running."
                else -> "It can't check now (${tick.optString("code")})."
            }
        }
        enqueue(ctx, id, date, now, true)
        return true to "Queued."
    }

    // ── The alarm ──

    /** Every running mission's next check time; one alarm for the earliest. */
    private fun rearm(ctx: Context): Pair<Map<String, Long>, Boolean> {
        val now = System.currentTimeMillis()
        val tz = TimeZone.getDefault()
        val ats = synchronized(lock) {
            val out = mutableMapOf<String, Long>()
            for (m in MissionCore.active(load(ctx))) {
                val (h, min) = MissionCore.hourMinute(m) ?: continue
                val at = RoutineAlarms.nextDue(now, h, min, MissionCore.days(m), m.optString("lastRun"), tz)
                if (at > 0) out[m.optString("id")] = at
            }
            prefs(ctx).edit().putString(AT, JSONObject().apply { out.forEach { (k, v) -> put(k, v) } }.toString()).commit()
            out
        }
        return ats to arm(ctx, ats.values.minOrNull())
    }

    /** The alarm, a reboot or an app update: hand each due check to WorkManager, then
     *  re-arm. A check that comes too late is the core's to skip (and log). */
    fun onAlarm(ctx: Context) {
        val now = System.currentTimeMillis()
        val tz = TimeZone.getDefault()
        val due = synchronized(lock) {
            val ats = loadAt(ctx)
            MissionCore.active(load(ctx)).mapNotNull { m ->
                val id = m.optString("id")
                val at = ats.optLong(id, -1)
                if (at in 1..now) id to at else null
            }
        }
        due.forEach { (id, at) -> enqueue(ctx, id, MissionCore.isoDate(at, tz), at, false) }
        rearm(ctx)
    }

    /** The time zone changed: a mission's time is wall-clock, so work each one out again. */
    fun onTimeZoneChanged(ctx: Context) {
        rearm(ctx)
    }

    private fun arm(ctx: Context, at: Long?): Boolean {
        val am = ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val pi = PendingIntent.getBroadcast(
            ctx, 0, Intent(ctx, MissionAlarmReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        if (at == null) {
            am.cancel(pi)
            return true
        }
        val exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
        if (exact) {
            try {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
                return true
            } catch (e: SecurityException) {
                Log.w(TAG, "exact alarm refused: ${e.message}")
            }
        }
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
        return false
    }

    /** One check of mission [id] for [date] (due at [at]), once online. One per day: a
     *  second request for the same day is dropped. */
    private fun enqueue(ctx: Context, id: String, date: String, at: Long, manual: Boolean) {
        val request = OneTimeWorkRequestBuilder<MissionCheckWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setInputData(workDataOf("id" to id, "date" to date, "at" to at, "manual" to manual))
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("mission:$id:$date", ExistingWorkPolicy.KEEP, request)
    }

    // ── A check ──

    /** The mission with [entry] written into its log by the core; null when the mission
     *  is gone or the core didn't answer. Applied to the stored copy, so a stop made
     *  meanwhile stays a stop. */
    private fun record(ctx: Context, id: String, entry: JSONObject): JSONObject? = synchronized(lock) {
        val list = load(ctx)
        val m = MissionCore.find(list, id) ?: return null
        val next = coreObject("mission_record", m, entry) ?: return null
        store(ctx, MissionCore.put(list, next))
        next
    }

    private fun expire(ctx: Context, id: String, now: Long) {
        val m = synchronized(lock) {
            val list = load(ctx)
            val m = MissionCore.find(list, id) ?: return
            if (m.optString("state") != "active") return
            val ended = MissionCore.ended(m, "expired", now)
            store(ctx, MissionCore.put(list, ended))
            ended
        }
        rearm(ctx)
        coreObject("mission_failed", "expired")?.let { notify(ctx, m, it) }
    }

    internal suspend fun check(ctx: Context, id: String, date: String, at: Long, manual: Boolean) {
        if (!RustCore.available()) {
            plain(ctx, id, "A mission check couldn't run: $NO_CORE")
            return
        }
        val now = System.currentTimeMillis()
        val tz = TimeZone.getDefault()
        val m = synchronized(lock) { MissionCore.find(load(ctx), id) } ?: return
        val tick = coreObject(
            "mission_tick", m, MissionCore.tickFacts(date, MissionCore.getDay(at, tz), if (manual) 0 else now - at, manual, now),
        ) ?: return plain(ctx, id, "A mission check couldn't run: $NO_CORE")
        if (tick.optBoolean("expire")) return expire(ctx, id, now)
        if (!tick.optBoolean("run")) {
            // Too late: logged as skipped, said quietly. Anything else: nothing to do.
            val update = tick.optJSONObject("update") ?: return
            record(ctx, id, MissionCore.entry(date, now, update))?.let { notify(ctx, it, update) }
            return
        }
        val hours = tick.optInt("hours", 24)

        val plan = MissionCore.plan(m)
        if (TaskJournalPayloadPolicy.typedPlan(plan) == null) {
            Log.w(TAG, "$id: the task store refuses the check's plan")
            return
        }
        val dao = AutonomyTaskDatabase.get(ctx).tasks()
        val taskId = MissionCore.taskId(id, date)
        val begun = dao.begin(
            AutonomyTaskEntity(
                taskId = taskId,
                goal = "Mission: " + m.optString("objective").take(80),
                state = "planning",
                risk = "low",
                deadlineAtMs = now + RUN_MS,
                idempotencyKey = taskId,
                sourceDeviceId = "native-mission-runner",
                typedPlanJson = plan,
                retryBudget = 0,
            ),
        )
        if (!begun.created) {
            Log.i(TAG, "$id: already checked for $date (${begun.task?.state ?: begun.conflict})")
            return
        }
        // The day is claimed before anything is read: from here a lost process leaves
        // "started" behind, which reads "Interrupted" and is never run again.
        val claimed = record(ctx, id, MissionCore.started(date, now))
        if (claimed == null) {
            dao.cancel(taskId, System.currentTimeMillis())
            return
        }
        if (dao.checkpoint(taskId, "policy_check", 0, "read_only", now, MissionCore.checkCheckpoint()) != 1 ||
            dao.checkpoint(taskId, "executing", 0, "read", System.currentTimeMillis()) != 1
        ) return interrupted(ctx, id, date, taskId, dao)

        val h24 = DateFormat.is24HourFormat(ctx)
        val since = now - hours * 3_600_000L
        val (messages, calendar) = withContext(Dispatchers.IO) {
            val src = MissionCore.messagesSource(m)
            val msgs = src?.let { (app, from) -> readMessages(ctx, since, app, from, tz, h24) }
            val cal = if (MissionCore.readsCalendar(m)) readCalendar(ctx, now, tz, h24) else null
            msgs to cal
        }
        val items = (messages?.optJSONArray("items")?.length() ?: 0) + (calendar?.optJSONArray("items")?.length() ?: 0)
        val prompt = coreObject(
            "mission_prompt", claimed, MissionCore.gathered(MissionCore.now(now, tz, h24), hours, messages, calendar),
        ) ?: return interrupted(ctx, id, date, taskId, dao)
        if (dao.checkpoint(
                taskId, "executing", 1, "read", System.currentTimeMillis(),
                MissionCore.readCheckpoint(messages?.optString("state"), calendar?.optString("state"), items),
            ) != 1
        ) return interrupted(ctx, id, date, taskId, dao)

        val update = if (prompt.optBoolean("call")) {
            try {
                val raw = ModelPlan.complete(ctx, prompt.optString("system"), prompt.optString("user"))
                coreObject("mission_reply", raw, prompt.optJSONArray("missing") ?: JSONArray())
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "$id: no model answered: ${e.message}")
                coreObject("mission_failed", "no_model")
            }
        } else {
            prompt.optJSONObject("update")
        } ?: return interrupted(ctx, id, date, taskId, dao)

        val status = update.optString("status")
        val code = update.optString("code")
        val t = System.currentTimeMillis()
        if (MissionCore.judged(status)) {
            val receipt = MissionCore.receipt(taskId, status)
            val kept = dao.checkpoint(taskId, "verifying", 2, "answer", t, MissionCore.answerCheckpoint(status, code)) == 1 &&
                dao.finishSucceeded(taskId, PlanCore.safeCode(status), receipt, PlanCore.sha256(receipt), t) == 1
            // The answer is real and only shown; a journal that was suspended meanwhile
            // (JARVIS opened and its recovery ran) doesn't make it less so.
            if (!kept) Log.i(TAG, "$id: the journal refused the finish; the answer is still reported")
        } else {
            dao.finishWithoutSuccess(taskId, "failed", PlanCore.safeCode(code.ifEmpty { "failed" }), t)
        }
        // Dated when it began to read, not when the model answered: the next check reads
        // back to here, so nothing that came in during the model call goes unread.
        val done = record(ctx, id, MissionCore.entry(date, now, update)) ?: return
        notify(ctx, done, update)
        Log.i(TAG, "$id: checked for $date: $status ${code.ifEmpty { "" }}".trim())
    }

    /** Stopped before it could judge (the journal refused a step): a plain failed entry,
     *  never run again for this day. */
    private suspend fun interrupted(ctx: Context, id: String, date: String, taskId: String, dao: AutonomyTaskDao) {
        dao.finishWithoutSuccess(taskId, "failed", "interrupted", System.currentTimeMillis())
        val update = coreObject("mission_failed", "interrupted") ?: return
        record(ctx, id, MissionCore.entry(date, System.currentTimeMillis(), update))?.let { notify(ctx, it, update) }
    }

    /** The messages a check may read: the event log's, since the last check. */
    private suspend fun readMessages(ctx: Context, since: Long, app: String, from: String, tz: TimeZone, h24: Boolean): JSONObject {
        val access = JarvisNotificationListener.enabled(ctx)
        if (!EventLog.notificationsOn(ctx)) return MissionCore.messagesRead("log_off", access, null, tz, h24)
        return try {
            MissionCore.messagesRead("ok", access, EventLog.query(ctx, since, app, from, MissionCore.MAX_READ, setOf("notification", "jarvis")), tz, h24)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "event log unreadable: ${e.message}")
            MissionCore.messagesRead("error", access, null, tz, h24)
        }
    }

    /** What's still to come today and tomorrow on visible calendars. */
    private fun readCalendar(ctx: Context, now: Long, tz: TimeZone, h24: Boolean): JSONObject {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CALENDAR) != PackageManager.PERMISSION_GRANTED) {
            return MissionCore.calendarRead("no_permission", null, tz, h24)
        }
        val end = Calendar.getInstance(tz).apply {
            timeInMillis = now
            add(Calendar.DAY_OF_MONTH, 1)
            set(Calendar.HOUR_OF_DAY, 23)
            set(Calendar.MINUTE, 59)
            set(Calendar.SECOND, 59)
        }.timeInMillis
        val projection = arrayOf(
            CalendarContract.Instances.TITLE,
            CalendarContract.Instances.BEGIN,
            CalendarContract.Instances.END,
            CalendarContract.Instances.ALL_DAY,
        )
        return try {
            val out = mutableListOf<MissionCore.Event>()
            CalendarContract.Instances.query(ctx.contentResolver, projection, now, end)?.use { c ->
                while (c.moveToNext()) {
                    if (c.getLong(2) <= now) continue // already over
                    out += MissionCore.Event(c.getString(0).orEmpty(), c.getLong(1), c.getInt(3) == 1)
                }
            }
            MissionCore.calendarRead("ok", out.sortedBy { it.begin }.take(MAX_EVENTS), tz, h24)
        } catch (e: SecurityException) {
            MissionCore.calendarRead("no_permission", null, tz, h24)
        } catch (e: Exception) {
            Log.w(TAG, "calendar unreadable: ${e.message}")
            MissionCore.calendarRead("error", null, tz, h24)
        }
    }

    // ── The notification ──

    private fun tag(id: String) = "mission:$id"

    /** The check's notification, in the core's words: hidden on a locked screen, and
     *  loud only when it needs the user or looks done. */
    private fun notify(ctx: Context, mission: JSONObject, update: JSONObject) {
        val n = coreObject("mission_notice", mission, update) ?: return
        post(ctx, mission.optString("id"), n.optString("title"), n.optString("text"), n.optBoolean("alert"), n.optString("public"))
    }

    /** Without the core there are no words to borrow: a fixed line, no mission text. */
    private fun plain(ctx: Context, id: String, text: String) {
        post(ctx, id, "JARVIS mission", text, false, "JARVIS checked on a mission. Unlock to see it.")
    }

    /** JARVIS's own notifications still in the shade; none when Android won't say. */
    private fun shade(ctx: Context): List<MissionCore.Shown> = try {
        (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).activeNotifications
            .map { MissionCore.Shown(it.tag, it.id, it.notification.extras.getBoolean(EXTRA_ALERT)) }
    } catch (e: Exception) {
        Log.w(TAG, "the shade is unreadable: ${e.message}")
        emptyList()
    }

    private fun post(ctx: Context, id: String, title: String, text: String, alert: Boolean, public: String) {
        if (!MissionCore.mayPost(tag(id), NOTIFICATION_ID, alert, shade(ctx))) {
            Log.i(TAG, "$id: its last alert is still up, so this quiet notice isn't posted")
            return
        }
        val open = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val b = NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setPriority(if (alert) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_LOW)
            .setAutoCancel(true)
            .setSilent(!alert)
            .addExtras(Bundle().apply { putBoolean(EXTRA_ALERT, alert) })
            // Other people's messages went into it: the lock screen says only that it checked.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle("JARVIS")
                    .setContentText(public)
                    .build(),
            )
        if (open != null) {
            b.setContentIntent(
                PendingIntent.getActivity(
                    ctx, tag(id).hashCode(), open,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
        }
        try {
            NotificationManagerCompat.from(ctx).notify(tag(id), NOTIFICATION_ID, b.build())
        } catch (e: SecurityException) {
            Log.w(TAG, "mission notification not permitted: ${e.message}")
        }
    }
}

class MissionAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) =
        if (intent?.action == Intent.ACTION_TIMEZONE_CHANGED) Missions.onTimeZoneChanged(context)
        else Missions.onAlarm(context)
}

/** Runs one mission check. A failure is reported by the check itself; it's never retried. */
class MissionCheckWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        try {
            Missions.check(
                applicationContext,
                inputData.getString("id").orEmpty(),
                inputData.getString("date").orEmpty(),
                inputData.getLong("at", 0L),
                inputData.getBoolean("manual", false),
            )
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            Log.w("Missions", "mission check failed: ${e.message}")
        }
        return Result.success()
    }
}

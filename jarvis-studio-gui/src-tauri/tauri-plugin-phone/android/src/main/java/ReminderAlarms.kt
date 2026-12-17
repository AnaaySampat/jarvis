package com.jarvis.phone

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * Reminders on a later day than the next time their clock time comes round ("tomorrow at
 * 9" said at 8, "Friday at 5pm", "25 December"). The Clock app's alarm intent takes only
 * an hour and minute and rings at the next one, so it can't hold these; set_reminder used
 * to say "Nothing will ring". JARVIS keeps them itself: one exact alarm for the earliest,
 * and when it's due a high-priority notification on the reminders channel (heads-up, with
 * the channel's sound). AutonomyBootReceiver re-arms after a reboot or an app update.
 *
 * Nothing runs when one fires: it only posts. JS files the same reminder on the agenda
 * (where the user sees it) and cancels this one when that agenda row is removed.
 * Times are instants, so a time zone change keeps the moment, not the wall-clock time.
 */
object ReminderAlarms {
    private const val TAG = "ReminderAlarms"
    private const val PREFS = "jarvis_reminder_alarms"
    private const val KEY = "reminders"
    private const val NOTIFICATION_ID = 7211

    /** Due this long ago or more (the phone was off, or Doze held the alarm), the
     *  notification says it's late instead of pretending it's on time. */
    const val LATE_MS = 10 * 60_000L

    /** [id] is JS's (reminderId in schedule.ts): the moment and the text, so the agenda
     *  row alone is enough to cancel it. [at] is epoch ms. */
    data class Entry(val id: String, val text: String, val at: Long)

    data class Armed(val count: Int, val exact: Boolean, val notifications: Boolean)

    // ── Pure (JVM-tested) ──

    /** The stored list. Rows without an id, text or time are dropped. */
    fun fromJson(json: String): List<Entry> {
        val arr = try { JSONArray(json) } catch (_: Exception) { return emptyList() }
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            val id = o.optString("id")
            val text = o.optString("text").trim()
            val at = o.optLong("at", -1)
            if (id.isEmpty() || text.isEmpty() || at <= 0) null else Entry(id, text, at)
        }
    }

    fun toJson(list: List<Entry>): String = JSONArray(list.map { e ->
        JSONObject().put("id", e.id).put("text", e.text).put("at", e.at)
    }).toString()

    /** [list] with [e] in it, replacing any row with the same id (setting the same
     *  reminder twice keeps one). */
    fun upsert(list: List<Entry>, e: Entry): List<Entry> = list.filter { it.id != e.id } + e

    /** At [now]: the reminders due (oldest first) and the ones still waiting. */
    fun due(list: List<Entry>, now: Long): Pair<List<Entry>, List<Entry>> {
        val (due, waiting) = list.partition { it.at <= now }
        return due.sortedBy { it.at } to waiting
    }

    // ── Android ──

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun load(context: Context) = fromJson(prefs(context).getString(KEY, null) ?: "[]")
    private fun store(context: Context, list: List<Entry>) {
        prefs(context).edit().putString(KEY, toJson(list)).apply()
    }

    /** set_reminder for a later day: keep it, re-arm, and report what the phone can
     *  really do, so JS never promises a notification it can't post. */
    @Synchronized
    fun add(context: Context, id: String, text: String, at: Long): Armed {
        val list = upsert(load(context), Entry(id, text.trim(), at))
        store(context, list)
        val exact = arm(context, list)
        return Armed(list.size, exact, NotificationManagerCompat.from(context).areNotificationsEnabled())
    }

    /** The waiting reminders, soonest first (reminder_list): what Settings shows. */
    @Synchronized
    fun list(context: Context): List<Entry> {
        val now = System.currentTimeMillis()
        return load(context).filter { it.at > now }.sortedBy { it.at }
    }

    /** The agenda row went: drop the reminder. True when there was one to drop. */
    @Synchronized
    fun cancel(context: Context, id: String): Boolean {
        val list = load(context)
        val left = list.filter { it.id != id }
        if (left.size == list.size) return false
        store(context, left)
        arm(context, left)
        return true
    }

    /** The alarm, BOOT_COMPLETED (a reboot drops alarms) and an app update: post what's
     *  due, keep the rest, re-arm. */
    @Synchronized
    fun onAlarm(context: Context) {
        val now = System.currentTimeMillis()
        val (due, waiting) = due(load(context), now)
        due.forEach { notice(context, it, now) }
        store(context, waiting)
        arm(context, waiting)
    }

    /** One alarm, for the earliest reminder. True when it's exact; without the exact-alarm
     *  grant Android may hold an inexact one for several minutes. */
    private fun arm(context: Context, list: List<Entry>): Boolean {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        // Its own receiver, so this PendingIntent never replaces RoutineAlarms' one.
        val pi = PendingIntent.getBroadcast(
            context, 0, Intent(context, ReminderAlarmReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val at = list.minOfOrNull { it.at }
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

    private fun notice(context: Context, e: Entry, now: Long) {
        val tag = "reminder:${e.id}"
        val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pi = open?.let {
            PendingIntent.getActivity(
                context, tag.hashCode(), it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }
        val late = now - e.at >= LATE_MS
        val n = NotificationCompat.Builder(context, PhonePlugin.REMINDER_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(e.text)
            .setContentText(if (late) "Reminder. This was due earlier; the phone held it." else "Reminder")
            // The notification's own clock shows when it was due.
            .setWhen(e.at)
            .setShowWhen(true)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .apply { if (pi != null) setContentIntent(pi) }
            .build()
        try {
            NotificationManagerCompat.from(context).notify(tag, NOTIFICATION_ID, n)
        } catch (ex: SecurityException) {
            Log.w(TAG, "reminder notification not permitted: ${ex.message}")
        }
    }
}

class ReminderAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) = ReminderAlarms.onAlarm(context)
}

package com.jarvis.phone

import android.Manifest
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.AlarmClock
import android.provider.CalendarContract
import android.text.format.DateFormat
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import java.util.Calendar
import java.util.Date
import java.util.TimeZone

/**
 * The chief of staff's first rule (MASTERPLAN idea 8, first step): something on the
 * calendar tomorrow starts before tomorrow's first alarm, so JARVIS posts "Mock test is at
 * 7:00 but your first alarm is 7:15" with an "Add 6:15 alarm" button.
 *
 * No model, no WebView: it runs in a receiver. Facts come from the phone itself, the next
 * Clock alarm (`AlarmManager.getNextAlarmClock`, any app's) and tomorrow's instances on
 * visible calendars (agenda items reach those when calendar sync is on). The decision is
 * the core's (`schedule.alarm_clash` over JNI), with AlarmClashCore's Kotlin copy when the
 * library can't load.
 *
 * When it looks: once an evening ([CHECK_HOUR], an inexact alarm re-armed each time and at
 * boot), and whenever the next alarm changes in the evening or the small hours. Each offer
 * (event + alarm) is posted once.
 *
 * What the button does: it hands Clock an ACTION_SET_ALARM for the earlier time, exactly as
 * the set_alarm tool does. It ADDS an alarm; Android gives no way to edit or delete another
 * app's alarm, so the later one stays and the notification says so. Nothing claims the
 * alarm was saved: Clock confirms that itself.
 */
object AlarmClash {
    private const val TAG = "AlarmClash"
    private const val PREFS = "jarvis_alarm_clash"
    private const val KEY_POSTED = "posted"
    private const val KEY_NOT_NEEDED = "not_needed"
    /** The Settings switch (alarm_clash_config). On by default, as it shipped. */
    private const val KEY_ON = "on"
    private const val NOTIFICATION_ID = 7230
    const val ACTION_CHECK = "com.jarvis.phone.ALARM_CLASH_CHECK"
    const val ACTION_NOT_NEEDED = "com.jarvis.phone.ALARM_CLASH_NOT_NEEDED"

    /** GUESS: the evening look, local time. */
    const val CHECK_HOUR = 21

    /** GUESS: an alarm change counts from this hour until AlarmClashCore.MORNING_ROLLOVER_HOUR;
     *  a change in the daytime is usually this morning's alarm ringing and rolling on. */
    const val EVENING_FROM_HOUR = 18

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun enabled(ctx: Context) = prefs(ctx).getBoolean(KEY_ON, true)

    /** "on", "off" or "get" (alarm_clash_config): the switch afterwards. Off takes down a
     *  posted offer too; the evening look still runs and finds nothing to do. */
    fun config(ctx: Context, action: String): Boolean {
        when (action) {
            "on" -> prefs(ctx).edit().putBoolean(KEY_ON, true).commit()
            "off" -> {
                prefs(ctx).edit().putBoolean(KEY_ON, false).commit()
                NotificationManagerCompat.from(ctx).cancel(NOTIFICATION_ID)
            }
        }
        return enabled(ctx)
    }

    /** Keep the evening alarm armed (plugin load, boot, after each look). */
    fun arm(ctx: Context) {
        val am = ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val c = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, CHECK_HOUR)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
            if (timeInMillis <= System.currentTimeMillis()) add(Calendar.DAY_OF_MONTH, 1)
        }
        // Inexact on purpose: a few minutes late costs nothing here.
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, c.timeInMillis, checkIntent(ctx))
    }

    private fun checkIntent(ctx: Context) = PendingIntent.getBroadcast(
        ctx, NOTIFICATION_ID, Intent(ctx, AlarmClashReceiver::class.java).setAction(ACTION_CHECK),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    /** The next alarm changed: look, but only in the evening or the small hours. */
    fun onAlarmChanged(ctx: Context) {
        val hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
        if (hour >= EVENING_FROM_HOUR || hour < AlarmClashCore.MORNING_ROLLOVER_HOUR) check(ctx)
    }

    /** Look once and post the offer if there is a new one. Never throws. */
    fun check(ctx: Context) {
        if (!enabled(ctx)) return
        try {
            val now = System.currentTimeMillis()
            val tz = TimeZone.getDefault()
            val (dayStart, dayEnd) = AlarmClashCore.nextMorning(now, tz)
            val am = ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val alarmAt = am.nextAlarmClock?.triggerTime ?: -1L
            if (alarmAt <= 0) return
            val events = events(ctx, dayStart, dayEnd) ?: return
            val facts = AlarmClashCore.Facts(now, alarmAt, dayStart, dayEnd, events)
            val core = RustCore.bridge(AlarmClashCore.request(facts))
            val fallback = AlarmClashCore.clash(facts)
            val clash = AlarmClashCore.decide(facts, core)
            if (core != null && clash != fallback) Log.w(TAG, "core and Kotlin disagree; using the core")
            if (clash == null) return
            if (prefs(ctx).getString(KEY_POSTED, "") == clash.key) return
            post(ctx, clash)
            prefs(ctx).edit().putString(KEY_POSTED, clash.key).apply()
        } catch (e: Exception) {
            Log.w(TAG, "check failed: ${e.message}")
        }
    }

    /** "Not needed": counted (a later salience layer turns this kind of nudge down) and gone. */
    fun onNotNeeded(ctx: Context) {
        val p = prefs(ctx)
        p.edit().putInt(KEY_NOT_NEEDED, p.getInt(KEY_NOT_NEEDED, 0) + 1).apply()
        NotificationManagerCompat.from(ctx).cancel(NOTIFICATION_ID)
    }

    /** Timed, visible-calendar instances in [start, end); null without READ_CALENDAR. */
    private fun events(ctx: Context, start: Long, end: Long): List<AlarmClashCore.Event>? {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CALENDAR) != PackageManager.PERMISSION_GRANTED) {
            return null
        }
        val projection = arrayOf(
            CalendarContract.Instances.TITLE,
            CalendarContract.Instances.BEGIN,
            CalendarContract.Instances.ALL_DAY,
            CalendarContract.Instances.SELF_ATTENDEE_STATUS,
            CalendarContract.Instances.VISIBLE,
        )
        val out = mutableListOf<AlarmClashCore.Event>()
        CalendarContract.Instances.query(ctx.contentResolver, projection, start, end)?.use { c ->
            while (c.moveToNext()) {
                if (c.getInt(4) != 1) continue
                out += AlarmClashCore.Event(
                    c.getString(0).orEmpty(), c.getLong(1), c.getInt(2) == 1,
                    c.getInt(3) == CalendarContract.Attendees.ATTENDEE_STATUS_DECLINED,
                )
            }
        }
        return out
    }

    private fun post(ctx: Context, clash: AlarmClashCore.Clash) {
        val fmt = DateFormat.getTimeFormat(ctx)
        val event = fmt.format(Date(clash.eventAt))
        val alarm = fmt.format(Date(clash.alarmAt))
        val suggest = fmt.format(Date(clash.suggestAt))
        val what = clash.title.ifBlank { "Something on your calendar" }
        val text = "$what starts at $event tomorrow, but your first alarm is $alarm."
        val c = Calendar.getInstance().apply { timeInMillis = clash.suggestAt }
        val setAlarm = Intent(AlarmClock.ACTION_SET_ALARM).apply {
            putExtra(AlarmClock.EXTRA_HOUR, c.get(Calendar.HOUR_OF_DAY))
            putExtra(AlarmClock.EXTRA_MINUTES, c.get(Calendar.MINUTE))
            putExtra(AlarmClock.EXTRA_MESSAGE, what.take(60))
            putExtra(AlarmClock.EXTRA_SKIP_UI, true)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        if (setAlarm.resolveActivity(ctx.packageManager) == null) {
            Log.w(TAG, "no Clock app takes ACTION_SET_ALARM")
            return
        }
        val add = PendingIntent.getActivity(
            ctx, NOTIFICATION_ID, setAlarm,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notNeeded = PendingIntent.getBroadcast(
            ctx, NOTIFICATION_ID + 1,
            Intent(ctx, AlarmClashReceiver::class.java).setAction(ACTION_NOT_NEEDED),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle("Earlier start tomorrow")
            .setContentText(text)
            .setStyle(
                NotificationCompat.BigTextStyle()
                    .bigText("$text\n\nAdd a $suggest alarm? Your $alarm alarm stays as it is."),
            )
            .addAction(0, "Add $suggest alarm", add)
            .addAction(0, "Not needed", notNeeded)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            // The event's title is the user's calendar: hidden on a locked screen.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                    .setContentTitle("Earlier start tomorrow")
                    .build(),
            )
            // The offer means nothing once the earlier time has passed. The Clock button
            // opens another app, so the notification can't clear itself on that tap.
            .setTimeoutAfter((clash.suggestAt - System.currentTimeMillis()).coerceAtLeast(60_000L))
            .setAutoCancel(true)
            .build()
        try {
            NotificationManagerCompat.from(ctx).notify(NOTIFICATION_ID, n)
        } catch (e: SecurityException) {
            Log.w(TAG, "alarm clash notification not permitted: ${e.message}")
        }
    }
}

class AlarmClashReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        when (intent?.action) {
            AlarmClash.ACTION_NOT_NEEDED -> AlarmClash.onNotNeeded(context)
            AlarmManager.ACTION_NEXT_ALARM_CLOCK_CHANGED -> AlarmClash.onAlarmChanged(context)
            else -> {
                AlarmClash.check(context)
                AlarmClash.arm(context)
            }
        }
    }
}

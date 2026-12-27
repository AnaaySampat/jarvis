package com.jarvis.phone

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.AlarmClock
import android.provider.CalendarContract
import android.text.format.DateFormat
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.TimeZone

/**
 * JARVIS that notices (MASTERPLAN idea 8): it speaks first, rarely, about something the phone
 * can check, with one button that fixes it. No model, no WebView: it all works with JARVIS
 * closed.
 *
 * The app hands over the coming days (`notice_sync`); the next Clock alarm (any app's) and the
 * calendar are read at each look. Every way in (its alarm, a boot, a changed Clock alarm, a
 * new time or time zone, an evening answer, the app) ends in [settle]: ask the core what is
 * true and what may ring, post at most one, take down what is over, arm the next look.
 *
 * What a button does:
 * - "Add 6:30 alarm" hands Clock an ACTION_SET_ALARM, as the set_alarm tool does. It adds one;
 *   Android lets nobody change another app's alarm. Nothing here says it was saved: the
 *   warning goes when Android reports the new alarm.
 * - "Put it in my days" is kept here until the app has put it into the agenda, and the
 *   notification says so. The core checks it again then.
 *
 * No answer from the core, nothing said. What a notice says is the user's own business: none
 * of it is logged.
 */
object Notices {
    private const val TAG = "Notices"
    private const val PREFS = "jarvis_notices"
    private const val KEY = "state"
    private const val NOTIFICATION_ID = 7280
    const val ACTION_LOOK = "com.jarvis.phone.NOTICE_LOOK"
    const val ACTION_HEARD = "com.jarvis.phone.NOTICE_HEARD"
    private const val EXTRA_NOTICE = "com.jarvis.phone.NOTICE"
    private const val EXTRA_WHAT = "com.jarvis.phone.NOTICE_WHAT"
    /** The calendar is read this far ahead: as far as the core looks for two things at once. */
    private const val CALENDAR_MS = 9 * 24 * 60 * 60_000L
    private const val RETRY_MIN = 30L

    // ── The app (PhonePlugin) ──

    /** The coming days, as the app has them now. */
    @Synchronized
    fun sync(ctx: Context, facts: JSONObject): JSONObject {
        val s = load(ctx)
        s.put("facts", facts)
        return settle(ctx, s)
    }

    /** The app has [done] in the agenda; an hour of [taken] was gone. Both are ids of `yes`. The
     *  calendar goes along, so the app can check an hour against it before it writes. */
    @Synchronized
    fun take(ctx: Context, done: Set<String>, taken: Set<String>): JSONObject {
        val s = load(ctx)
        val tz = TimeZone.getDefault()
        fun answer() = status(ctx, s, JSONArray()).put("calendar", NoticesCore.events(calendar(ctx, tz)))
        if (done.isEmpty() && taken.isEmpty()) return answer()
        val yes = s.getJSONArray("yes")
        for (i in 0 until yes.length()) {
            val y = yes.optJSONObject(i) ?: continue
            if (y.optString("id") in taken) NoticesCore.heard(s, y, "taken", now())
        }
        NoticesCore.drop(s, done + taken)
        check(store(ctx, s)) { "not saved" }
        return answer()
    }

    /** What became of notices on the home card: seen, opened, yes or no. */
    @Synchronized
    fun heard(ctx: Context, notices: JSONArray, what: String): JSONObject {
        val s = load(ctx)
        for (i in 0 until notices.length()) {
            val n = notices.optJSONObject(i) ?: continue
            check(NoticesCore.heard(s, n, what, now())) { "no answer from the core" }
        }
        val status = settle(ctx, s) // saved: only now do they go
        if (what != "seen") for (i in 0 until notices.length()) {
            notices.optJSONObject(i)?.let { takeDown(ctx, it.optString("key")) }
        }
        return status
    }

    @Synchronized
    fun config(ctx: Context, action: String, kind: String, lead: Int): JSONObject {
        val s = load(ctx)
        when (action) {
            "on", "off" -> NoticesCore.switch(s, kind, action == "on", now())
            "lead" -> if (lead in NoticesCore.LEADS) s.put("lead", lead)
            // The user has read that a kind went quiet.
            "told" -> s.put("quieted", JSONArray())
        }
        return settle(ctx, s)
    }

    // ── The receiver, a boot and plugin load ──

    /** Looks once. Never throws. [restarted]: the phone was, so what was up is put back. */
    @Synchronized
    fun settle(ctx: Context, alarmChanged: Boolean = false, restarted: Boolean = false) {
        try {
            settle(ctx, load(ctx), alarmChanged, restarted)
        } catch (e: Exception) {
            Log.w(TAG, "a look failed: ${e.javaClass.simpleName}")
        }
    }

    /** A button or a swipe. A yes is kept before its notification goes, so one that couldn't be
     *  kept can be pressed again. */
    @Synchronized
    fun onHeard(ctx: Context, intent: Intent) {
        val n = runCatching { JSONObject(intent.getStringExtra(EXTRA_NOTICE) ?: return) }.getOrNull() ?: return
        val what = intent.getStringExtra(EXTRA_WHAT).orEmpty()
        val s = load(ctx)
        if (what == "yes") NoticesCore.keepYes(s, n)
        if (NoticesCore.heard(s, n, what, now()) && store(ctx, s)) takeDown(ctx, n.optString("key"))
        else Log.w(TAG, "a press couldn't be saved")
        settle(ctx)
    }

    /** JARVIS was opened from a notice (MainActivity, as RoutineAlarms.takeTap). */
    fun takeTap(ctx: Context, intent: Intent?) {
        if (intent?.hasExtra(EXTRA_NOTICE) != true) return
        val copy = Intent(intent)
        intent.removeExtra(EXTRA_NOTICE)
        if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return
        val app = ctx.applicationContext
        Thread({ runCatching { onOpened(app, copy) } }, "notice-tap").start()
    }

    /** Any app can start JARVIS with extras of its own, so only a notice that is up counts, and
     *  only as opened: a yes comes from the receiver, which isn't exported. */
    @Synchronized
    private fun onOpened(ctx: Context, intent: Intent) {
        val n = runCatching { JSONObject(intent.getStringExtra(EXTRA_NOTICE) ?: return) }.getOrNull() ?: return
        if (NoticesCore.isUp(load(ctx), n.optString("key"))) onHeard(ctx, intent.putExtra(EXTRA_WHAT, "opened"))
    }

    // ── Inside ──

    private fun now() = NoticesCore.localMinute(System.currentTimeMillis(), TimeZone.getDefault())

    /** Throws when the core gave no answer or it couldn't be saved: the app must not say that
     *  all is well then. */
    private fun settle(
        ctx: Context, s: JSONObject, alarmChanged: Boolean = false, restarted: Boolean = false,
    ): JSONObject {
        val tz = TimeZone.getDefault()
        val at = NoticesCore.localMinute(System.currentTimeMillis(), tz)
        val am = ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val mayPost = mayPost(ctx)
        val inFront = AppFront.inFront
        val seen = NoticesCore.Seen(
            at, mayPost && !inFront,
            am.nextAlarmClock?.triggerTime?.let { NoticesCore.localMinute(it, tz) },
            alarmChanged, DateFormat.is24HourFormat(ctx), calendar(ctx, tz),
            StudyEvening.askedAt(ctx).takeIf { it > 0 }?.let { NoticesCore.localMinute(it, tz) }, restarted,
            mayPost && inFront,
        )
        val pending = NoticesCore.withPending(s, StudyEvening.answers(ctx, emptyList()).answers)
        val look = NoticesCore.look(s, NoticesCore.facts(s, seen, pending))
        if (look == null) {
            Log.w(TAG, "the core gave no answer: nothing said")
            arm(ctx, am, at + 24 * 60, tz)
            store(ctx, s)
            error("no answer from the core")
        }
        look.down.forEach { takeDown(ctx, it) }
        look.update.forEach { post(ctx, it, tz, quiet = true) }
        var next = look.next
        look.ring?.let { n ->
            // JARVIS may have come forward since the look began: then it is on its home.
            if (AppFront.inFront || !post(ctx, n, tz)) {
                NoticesCore.heard(s, n, "failed", at)
                next = minOf(next, at + RETRY_MIN)
            }
        }
        val saved = store(ctx, s)
        arm(ctx, am, next, tz)
        check(saved) { "not saved" }
        return status(ctx, s, look.card).put("nextAt", NoticesCore.epoch(next, tz)).put("notifications", mayPost)
    }

    private fun status(ctx: Context, s: JSONObject, card: JSONArray): JSONObject = JSONObject()
        .put("card", card).put("yes", s.getJSONArray("yes")).put("off", s.getJSONArray("off"))
        .put("quieted", s.getJSONArray("quieted")).put("lead", s.getInt("lead"))
        .put("counts", NoticesCore.counts(s)).put("notifications", mayPost(ctx))

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun load(ctx: Context): JSONObject {
        val json = prefs(ctx).getString(KEY, null)
        val s = NoticesCore.read(json)
        if (json == null) fromAlarmClash(ctx, s)
        return s
    }

    /** Written before going on: Android may end the process right after a button. */
    private fun store(ctx: Context, s: JSONObject): Boolean =
        prefs(ctx).edit().putString(KEY, s.toString()).commit()

    /** The alarm warning was its own part until 2026-12-26 (AlarmClash.kt): its switch carries
     *  over, its alarm and its notification go. */
    private fun fromAlarmClash(ctx: Context, s: JSONObject) {
        val old = ctx.getSharedPreferences("jarvis_alarm_clash", Context.MODE_PRIVATE)
        if (!old.getBoolean("on", true)) NoticesCore.switch(s, "alarm", false, 0L)
        // WhatsApp's waiting commands have the same number.
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        runCatching {
            nm.activeNotifications.filter { it.id == 7230 && it.tag == null }
                .filter { it.notification.extras.getCharSequence("android.title")?.startsWith("Earlier start") == true }
                .forEach { _ -> nm.cancel(7230) }
        }
        PendingIntent.getBroadcast(
            ctx, 7230,
            Intent("com.jarvis.phone.ALARM_CLASH_CHECK").setClassName(ctx, "com.jarvis.phone.AlarmClashReceiver"),
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
        )?.let { (ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager).cancel(it) }
        if (store(ctx, s)) old.edit().clear().apply()
    }

    /** Timed instances on visible calendars, from now on. None without READ_CALENDAR. */
    private fun calendar(ctx: Context, tz: TimeZone): List<NoticesCore.Event> {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CALENDAR) != PackageManager.PERMISSION_GRANTED) {
            return emptyList()
        }
        val projection = arrayOf(
            CalendarContract.Instances.EVENT_ID, CalendarContract.Instances.TITLE,
            CalendarContract.Instances.BEGIN, CalendarContract.Instances.END,
            CalendarContract.Instances.ALL_DAY, CalendarContract.Instances.SELF_ATTENDEE_STATUS,
            CalendarContract.Instances.VISIBLE,
        )
        val from = System.currentTimeMillis()
        val out = mutableListOf<NoticesCore.Event>()
        try {
            CalendarContract.Instances.query(ctx.contentResolver, projection, from, from + CALENDAR_MS)?.use { c ->
                while (c.moveToNext()) {
                    if (c.getInt(6) != 1) continue
                    out += NoticesCore.Event(
                        c.getLong(0), c.getString(1).orEmpty(),
                        NoticesCore.localMinute(c.getLong(2), tz), NoticesCore.localMinute(c.getLong(3), tz),
                        c.getInt(4) == 1, c.getInt(5) == CalendarContract.Attendees.ATTENDEE_STATUS_DECLINED,
                    )
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "the calendar couldn't be read: ${e.javaClass.simpleName}")
        }
        return out
    }

    /** The one alarm. Exact where Android allows it: half an hour late is past 23:00 for the
     *  "no alarm" warning. */
    private fun arm(ctx: Context, am: AlarmManager, local: Long, tz: TimeZone) {
        val pi = PendingIntent.getBroadcast(
            ctx, NOTIFICATION_ID, Intent(ctx, NoticesReceiver::class.java).setAction(ACTION_LOOK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val at = NoticesCore.epoch(local, tz)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()) {
            try {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
                return
            } catch (e: SecurityException) {
                Log.w(TAG, "exact alarm refused: ${e.message}")
            }
        }
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
    }

    private fun mayPost(ctx: Context): Boolean {
        val nm = NotificationManagerCompat.from(ctx)
        if (!nm.areNotificationsEnabled()) return false
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        val channel = nm.getNotificationChannel(PhonePlugin.REMINDER_CHANNEL_ID)
        return channel != null && channel.importance != NotificationManager.IMPORTANCE_NONE
    }

    private fun takeDown(ctx: Context, key: String) =
        NotificationManagerCompat.from(ctx).cancel(NoticesCore.tag(key), NOTIFICATION_ID)

    private fun said(ctx: Context, n: JSONObject, what: String) = PendingIntent.getBroadcast(
        ctx, NOTIFICATION_ID,
        Intent(ctx, NoticesReceiver::class.java).setAction(ACTION_HEARD)
            .setData(Uri.parse(NoticesCore.link(n.optString("key"), what)))
            .putExtra(EXTRA_NOTICE, n.toString()).putExtra(EXTRA_WHAT, what),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    /** JARVIS itself. [counts]: opening it is what the notice asked for. */
    private fun open(ctx: Context, n: JSONObject, counts: Boolean): PendingIntent? {
        val i = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
        i.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        i.data = Uri.parse(NoticesCore.link(n.optString("key"), "open"))
        if (counts) i.putExtra(EXTRA_NOTICE, n.toString()).putExtra(EXTRA_WHAT, "opened")
        return PendingIntent.getActivity(
            ctx, NOTIFICATION_ID, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /** What the button does, and what to add to the text. Null when this phone can't do it. */
    private fun button(ctx: Context, n: JSONObject): Pair<PendingIntent, String>? {
        val act = n.optJSONObject("act") ?: return null
        return when (act.optString("do")) {
            "alarm" -> {
                val at = act.optLong("at")
                val set = Intent(AlarmClock.ACTION_SET_ALARM)
                    .putExtra(AlarmClock.EXTRA_HOUR, NoticesCore.hour(at))
                    .putExtra(AlarmClock.EXTRA_MINUTES, NoticesCore.minute(at))
                    .putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                if (set.resolveActivity(ctx.packageManager) == null) return null
                PendingIntent.getActivity(
                    ctx, NOTIFICATION_ID, set, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ) to "This adds an alarm. Yours stay as they are."
            }
            "revise" -> said(ctx, n, "yes") to "I’ll put it in when JARVIS next opens."
            "open" -> open(ctx, n, counts = true)?.let { it to "" }
            else -> null
        }
    }

    /** [quiet]: it is up already and only says something else now. */
    private fun post(ctx: Context, n: JSONObject, tz: TimeZone, quiet: Boolean = false): Boolean {
        val (press, note) = button(ctx, n) ?: run {
            Log.w(TAG, "nothing on this phone does what the button says")
            return false
        }
        val text = n.optString("text")
        val opens = n.optJSONObject("act")?.optString("do") == "open"
        val b = NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(n.optString("title"))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(if (note.isEmpty()) text else "$text\n\n$note"))
            .addAction(0, n.optString("button"), press)
            .addAction(0, "Not needed", said(ctx, n, "no"))
            .setDeleteIntent(said(ctx, n, "swiped"))
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            // The user's days, and what they find hard, are not for a locked screen.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle("JARVIS noticed something")
                    .build(),
            )
            .setTimeoutAfter(
                (NoticesCore.epoch(n.optLong("until"), tz) - System.currentTimeMillis()).coerceAtLeast(60_000L),
            )
            .setAutoCancel(opens)
            .setSilent(quiet)
        open(ctx, n, counts = opens)?.let { b.setContentIntent(it) }
        return try {
            NotificationManagerCompat.from(ctx).notify(NoticesCore.tag(n.optString("key")), NOTIFICATION_ID, b.build())
            true
        } catch (e: Exception) {
            Log.w(TAG, "a notice couldn't be posted: ${e.javaClass.simpleName}")
            false
        }
    }
}

/** Its alarm, a button or a swipe, the next Clock alarm changing, and a new time or time zone. */
class NoticesReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action == Notices.ACTION_HEARD) Notices.onHeard(context, intent)
        else Notices.settle(context, alarmChanged = intent?.action == AlarmManager.ACTION_NEXT_ALARM_CLOCK_CHANGED)
    }
}

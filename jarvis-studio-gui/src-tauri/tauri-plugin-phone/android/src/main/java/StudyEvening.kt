package com.jarvis.phone

import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.util.TimeZone

/**
 * The evening question (JEE Missions): one notification for each topic taught today, "How
 * did it go?", answered on its buttons with JARVIS closed. No model, no WebView.
 *
 * The app hands over what may be asked (`study_evening_set`). This keeps it, one alarm for
 * the next evening that has any, and the answers until the app says it has them. Every way
 * in (the alarm, a boot, a new time or time zone, the app) ends in [settle]: ask the core
 * what is due now, post it, and arm the next evening. An alarm the app re-armed over would
 * otherwise take that evening's questions with it.
 *
 * The rule is the core's (StudyEveningCore.plan). No answer from it, nothing asked.
 * The topics are the user's own business: none of them, nor an id made from one, is logged.
 */
object StudyEvening {
    private const val TAG = "StudyEvening"
    private const val PREFS = "jarvis_study_evening"
    private const val KEY = "state"
    private const val NOTIFICATION_ID = 7270
    private const val KEY_ASKED = "asked"
    const val ACTION_ASK = "com.jarvis.phone.STUDY_ASK"
    const val ACTION_ANSWER = "com.jarvis.phone.STUDY_ANSWER"
    private const val EXTRA_ID = "id"
    private const val EXTRA_TOPIC = "topic"
    private const val EXTRA_DATE = "date"
    private const val EXTRA_ANSWER = "answer"
    private val BUTTONS = listOf("good" to "Got it", "shaky" to "Shaky", "lost" to "Lost")

    /** What the phone will really do, so JS never promises a question it can't post. */
    data class Status(val on: Boolean, val askAt: Int, val nextAt: Long, val exact: Boolean, val notifications: Boolean)

    // ── The app (PhonePlugin) ──

    @Synchronized
    fun set(context: Context, on: Boolean, askAt: Int, days: List<StudyEveningCore.Day>): Status {
        val s = load(context).copy(on = on, askAt = askAt, days = days)
        if (!on) s.done.keys.forEach { takeDown(context, it) }
        return settle(context, s)
    }

    /** The answers the app doesn't have yet, after dropping those it says it has. */
    @Synchronized
    fun answers(context: Context, acks: List<StudyEveningCore.Ack>): StudyEveningCore.State {
        val s = load(context)
        val left = StudyEveningCore.acknowledge(s, acks)
        if (left != s) store(context, left)
        return left
    }

    /** Answered in the app: not to be asked, and off the notification shade. */
    @Synchronized
    fun done(context: Context, ids: List<String>): Status {
        val s = StudyEveningCore.markDone(load(context), ids, today())
        ids.forEach { takeDown(context, it) }
        return settle(context, s)
    }

    // ── The receiver, a boot and plugin load ──

    @Synchronized
    fun settle(context: Context) {
        try {
            val s = load(context)
            if (s.on) settle(context, s)
        } catch (e: Exception) {
            Log.w(TAG, "the evening look failed: ${e.javaClass.simpleName}")
        }
    }

    /** A button: keep the answer, then take the question down. In that order, so one that
     *  couldn't be kept can be pressed again. */
    @Synchronized
    fun onAnswer(context: Context, intent: Intent) {
        val id = intent.getStringExtra(EXTRA_ID).orEmpty()
        val answer = intent.getStringExtra(EXTRA_ANSWER).orEmpty()
        if (id.isEmpty() || answer !in StudyEveningCore.ANSWERS) return
        val a = StudyEveningCore.Answer(
            id, intent.getStringExtra(EXTRA_TOPIC).orEmpty(), intent.getStringExtra(EXTRA_DATE).orEmpty(),
            answer, System.currentTimeMillis(),
        )
        if (store(context, StudyEveningCore.record(load(context), a, today()))) takeDown(context, id)
        else Log.w(TAG, "an answer couldn't be saved")
    }

    // ── Inside ──

    private fun settle(context: Context, state: StudyEveningCore.State): Status {
        val notifications = mayPost(context)
        if (!state.on) {
            alarm(context, 0L)
            store(context, state.copy(nextAt = 0L))
            return Status(false, state.askAt, 0L, mayBeExact(context), notifications)
        }
        val now = System.currentTimeMillis()
        val tz = TimeZone.getDefault()
        val today = RoutineAlarms.isoDate(now, tz)
        val (s, old) = StudyEveningCore.forgetOld(state, today)
        old.forEach { takeDown(context, it) }
        val plan = StudyEveningCore.plan(s, now, tz)
        if (plan == null) {
            Log.w(TAG, "the core gave no answer: nothing asked")
            alarm(context, 0L)
            store(context, s.copy(nextAt = 0L))
            return Status(true, s.askAt, 0L, mayBeExact(context), notifications)
        }
        // Only what really went up counts as asked: with notifications off, turning them on
        // the same evening still asks.
        val asked = if (notifications) plan.ask.filterIndexed { i, q -> post(context, q, quiet = i > 0) } else emptyList()
        if (asked.isNotEmpty()) prefs(context).edit().putLong(KEY_ASKED, now).apply()
        val nextAt = plan.next?.let { StudyEveningCore.alarmAt(it, s.askAt, tz) } ?: 0L
        val exact = alarm(context, nextAt)
        store(context, StudyEveningCore.markDone(s, asked.map { it.id }, today).copy(nextAt = nextAt))
        return Status(true, s.askAt, nextAt, exact, notifications)
    }

    /** When questions last went up, epoch ms: Notices keeps its distance. 0 when never. */
    fun askedAt(context: Context): Long = prefs(context).getLong(KEY_ASKED, 0L)

    private fun today() = RoutineAlarms.isoDate(System.currentTimeMillis(), TimeZone.getDefault())

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun load(context: Context) = StudyEveningCore.fromJson(prefs(context).getString(KEY, null))

    /** Written before going on: Android may end the process right after a button. */
    private fun store(context: Context, s: StudyEveningCore.State): Boolean =
        prefs(context).edit().putString(KEY, StudyEveningCore.toJson(s)).commit()

    private fun mayBeExact(context: Context) = Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
        (context.getSystemService(Context.ALARM_SERVICE) as AlarmManager).canScheduleExactAlarms()

    /** The one alarm, moved to [at] or cancelled for 0. True when it's exact; without the
     *  exact-alarm grant Android may hold an inexact one for several minutes. */
    private fun alarm(context: Context, at: Long): Boolean {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val pi = PendingIntent.getBroadcast(
            context, NOTIFICATION_ID, Intent(context, StudyEveningReceiver::class.java).setAction(ACTION_ASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val exact = mayBeExact(context)
        if (at <= 0L) {
            am.cancel(pi)
            return exact
        }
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

    /** Notifications are on for JARVIS, and for the reminders channel too. */
    private fun mayPost(context: Context): Boolean {
        val nm = NotificationManagerCompat.from(context)
        if (!nm.areNotificationsEnabled()) return false
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        val channel = nm.getNotificationChannel(PhonePlugin.REMINDER_CHANNEL_ID)
        return channel != null && channel.importance != NotificationManager.IMPORTANCE_NONE
    }

    private fun tag(id: String) = "study:${StudyEveningCore.key(id)}"

    private fun takeDown(context: Context, id: String) =
        NotificationManagerCompat.from(context).cancel(tag(id), NOTIFICATION_ID)

    private fun button(context: Context, q: StudyEveningCore.Question, answer: String) = PendingIntent.getBroadcast(
        context, NOTIFICATION_ID,
        Intent(context, StudyEveningReceiver::class.java).setAction(ACTION_ANSWER)
            .setData(Uri.parse(StudyEveningCore.answerLink(q.id, answer)))
            .putExtra(EXTRA_ID, q.id).putExtra(EXTRA_TOPIC, q.topic).putExtra(EXTRA_DATE, q.date)
            .putExtra(EXTRA_ANSWER, answer),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    /** One question. [quiet]: another of the same evening has already rung. True when Android
     *  took it. */
    private fun post(context: Context, q: StudyEveningCore.Question, quiet: Boolean): Boolean {
        val b = NotificationCompat.Builder(context, PhonePlugin.REMINDER_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(q.title)
            .setContentText(q.text)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setSilent(quiet)
            // Opening JARVIS isn't an answer, so the tap leaves the question up.
            .setAutoCancel(false)
            // What the user is studying, and how it goes, is not for a locked screen.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(context, PhonePlugin.REMINDER_CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle("How did today go?")
                    .build(),
            )
        BUTTONS.forEach { (answer, label) -> b.addAction(0, label, button(context, q, answer)) }
        context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }?.let {
            b.setContentIntent(
                PendingIntent.getActivity(
                    context, NOTIFICATION_ID, it,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
        }
        return try {
            NotificationManagerCompat.from(context).notify(tag(q.id), NOTIFICATION_ID, b.build())
            true
        } catch (e: Exception) {
            Log.w(TAG, "a question couldn't be posted: ${e.javaClass.simpleName}")
            false
        }
    }
}

/** The evening alarm, a button on a question, and a new time or time zone. */
class StudyEveningReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action == StudyEvening.ACTION_ANSWER) {
            StudyEvening.onAnswer(context, intent)
            Notices.settle(context) // a topic that is shaky now may need time before a test
        } else StudyEvening.settle(context)
    }
}

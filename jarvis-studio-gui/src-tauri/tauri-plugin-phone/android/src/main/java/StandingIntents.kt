package com.jarvis.phone

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * The standing intents that wait for something the phone sees while JARVIS is closed:
 * getting home (ArrivalWatcher) and a message from someone (JarvisNotificationListener),
 * in a messaging or email app (MESSAGE_APPS). "When Mum messages, remind me to ask about
 * Sunday."
 *
 * Nothing is decided here beyond "is it this event, and is it this intent's turn": JS
 * (schedule/intents.ts, the Rust core's `schedule::intents`) owns the list, and hands this
 * side only the armed ones, with when each may next fire and how many fires it has left
 * (`intents_sync`). Firing posts the reminder as a notification and logs it with a `seq`;
 * JS polls the log (`poll_intent_fires`, never the event bridge, ARCHITECTURE §5) and
 * counts the fire in its own list. Until it does, the copy here keeps its own count, so a
 * second arrival within the cooldown posts nothing.
 *
 * Android stops the notification listener with JARVIS's process (swiped from Recents, an
 * update) and never replays what was posted until it's bound again, so the listener hands
 * over what is already showing when it connects ([onConnected]).
 */
object StandingIntents {
    private const val TAG = "StandingIntents"
    private const val PREFS = "jarvis_intents"
    private const val NOTIFICATION_ID = 7310
    private const val KEPT_FIRES = 50
    /** A message older than this when it's noticed (re-posted after a reboot). */
    private const val FRESH_MS = 10 * 60_000L

    data class Watch(
        val id: String,
        val on: String,
        val from: String,
        val text: String,
        val notBefore: Long,
        val expires: Long,
        val cooldownMs: Long,
        val left: Int,
        /** When the user asked for it. */
        val created: Long = 0,
    )

    /** A message showing in the shade: who it's from, and when it was sent. */
    data class Heard(val who: String, val at: Long)

    data class Fire(val seq: Int, val id: String, val at: Long)

    /** The apps whose notifications count as someone messaging you, with the name the
     *  reminder gives each. Any app can post a notification titled "Mum", so a message
     *  trigger only believes a messaging or email app (as WhatsAppInbox only believes
     *  WhatsApp). A fire still only posts a reminder: message content never causes an
     *  effect. */
    val MESSAGE_APPS = mapOf(
        "com.whatsapp" to "WhatsApp",
        "com.whatsapp.w4b" to "WhatsApp Business",
        "com.google.android.apps.messaging" to "Messages",
        "com.samsung.android.messaging" to "Messages",
        "com.android.mms" to "Messages",
        "org.telegram.messenger" to "Telegram",
        "org.telegram.messenger.web" to "Telegram",
        "org.thunderdog.challegram" to "Telegram X",
        "org.thoughtcrime.securesms" to "Signal",
        "com.facebook.orca" to "Messenger",
        "com.instagram.android" to "Instagram",
        "com.snapchat.android" to "Snapchat",
        "com.discord" to "Discord",
        "com.Slack" to "Slack",
        "com.microsoft.teams" to "Teams",
        "com.google.android.apps.dynamite" to "Google Chat",
        "com.google.android.gm" to "Gmail",
        "com.microsoft.office.outlook" to "Outlook",
        "com.samsung.android.email.provider" to "Email",
    )

    // ── Pure (JVM-tested) ──

    /** The name of the messaging app [pkg] is, or null when its notifications can't
     *  stand for a message from someone. */
    fun messageApp(pkg: String): String? = MESSAGE_APPS[pkg]

    /** JS's list (`schedule.intent_watch`); unreadable rows are dropped. */
    fun parse(json: String?): List<Watch> {
        val arr = try { JSONArray(json ?: "[]") } catch (_: Exception) { JSONArray() }
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            val id = o.optString("id")
            val on = o.optString("on")
            if (id.isBlank() || on !in setOf("home", "message")) return@mapNotNull null
            Watch(
                id, on, o.optString("from"), o.optString("text"),
                o.optLong("notBefore"), o.optLong("expires"), o.optLong("cooldownMs"), o.optInt("left"),
                o.optLong("created"),
            )
        }
    }

    fun toJson(list: List<Watch>): String = JSONArray(list.map { w ->
        JSONObject().put("id", w.id).put("on", w.on).put("from", w.from).put("text", w.text)
            .put("notBefore", w.notBefore).put("expires", w.expires)
            .put("cooldownMs", w.cooldownMs).put("left", w.left).put("created", w.created)
    }).toString()

    /** The intents event [on] fires at [now]; for a message, the ones waiting for one of
     *  [senders] (exactly as the contact is named: DirectMatch.titleMatches). */
    fun due(list: List<Watch>, on: String, now: Long, senders: List<String> = emptyList()): List<Watch> =
        list.filter { w ->
            w.on == on && w.left > 0 && now >= w.notBefore && now < w.expires &&
                (on != "message" || senders.any { DirectMatch.titleMatches(it, w.from) })
        }

    /** One message of a chat's notification: [from] null when it's the user's own. */
    data class Shown(val from: WhatsAppInbox.Who?, val at: Long)

    /** The fresh messages in the notification of the chat titled [chat], but the user's own
     *  ([me]). In a one-to-one chat they're all from its title, and the newest stands for
     *  them; in a group each is from its own sender. */
    fun heardIn(chat: String, group: Boolean, me: WhatsAppInbox.Who, messages: List<Shown>, now: Long): List<Heard> {
        val fresh = messages.filter { !WhatsAppInbox.byUser(it.from, me) && now - it.at <= FRESH_MS }
        if (group) return fresh.mapNotNull { m -> m.from?.name?.trim()?.takeIf { it.isNotEmpty() }?.let { Heard(it, m.at) } }
        val newest = fresh.maxOfOrNull { it.at } ?: return emptyList()
        return if (chat.isEmpty()) emptyList() else listOf(Heard(chat, newest))
    }

    /** Per notification, the newest message looked at. An app shows a chat's earlier
     *  messages again with each new one, and when the user replies from the shade: those
     *  aren't someone messaging again. */
    internal class Looked(private val cap: Int = 200) {
        private val upTo = LinkedHashMap<String, Long>()

        /** The [messages] that notification [key] didn't show before. */
        fun unseen(key: String, messages: List<Heard>): List<Heard> {
            val newest = messages.maxOfOrNull { it.at } ?: return emptyList()
            val before = upTo.remove(key)
            upTo[key] = maxOf(before ?: newest, newest)
            while (upTo.size > cap) upTo.remove(upTo.keys.first())
            return if (before == null) messages else messages.filter { it.at > before }
        }
    }

    /** The intents that [messages], already showing when the listener came back, should
     *  have fired. Each is judged at the time it was sent, so one from before the intent
     *  was asked for doesn't count, nor one that already fired it (that began a cooldown
     *  which ends after the message). */
    fun missed(list: List<Watch>, messages: List<Heard>): List<Watch> = list.filter { w ->
        messages.any { it.at >= w.created && due(listOf(w), "message", it.at, listOf(it.who)).isNotEmpty() }
    }

    /** The list after [fired] fired at [now]: each waits out its cooldown, with one fewer
     *  fire; one with none left goes. */
    fun afterFiring(list: List<Watch>, fired: List<Watch>, now: Long): List<Watch> {
        val ids = fired.map { it.id }.toSet()
        return list.mapNotNull { w ->
            if (w.id !in ids) w
            else if (w.left <= 1) null
            else w.copy(notBefore = now + w.cooldownMs, left = w.left - 1)
        }
    }

    // ── State ──

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun list(ctx: Context) = parse(prefs(ctx).getString("watch", "[]"))

    /** `intents_sync`: JS's armed home and message intents. */
    fun sync(ctx: Context, json: String) {
        prefs(ctx).edit().putString("watch", toJson(parse(json))).apply()
        ArrivalWatcher.rearm(ctx)
    }

    fun hasHome(ctx: Context) = list(ctx).any { it.on == "home" }
    fun hasMessage(ctx: Context) = list(ctx).any { it.on == "message" }

    /** The fires after [since] (`poll_intent_fires`), and the newest seq. The seq is kept
     *  across restarts: JS remembers the last one it counted. */
    @Synchronized
    fun poll(ctx: Context, since: Int): Pair<Int, List<Fire>> {
        val p = prefs(ctx)
        val arr = try { JSONArray(p.getString("fires", "[]")) } catch (_: Exception) { JSONArray() }
        val fires = (0 until arr.length()).mapNotNull { i ->
            arr.optJSONObject(i)?.let { Fire(it.optInt("seq"), it.optString("id"), it.optLong("at")) }
        }
        return p.getInt("seq", 0) to fires.filter { it.seq > since }
    }

    // ── Events ──

    /** The listener's thread only. */
    private val looked = Looked()

    /** The phone got home (ArrivalWatcher). */
    fun onArrival(ctx: Context, now: Long = System.currentTimeMillis()) {
        fire(ctx, "home", now, "You're home") { due(it, "home", now) }
    }

    /** A notification was posted: a message from someone an intent waits for? */
    fun onNotification(ctx: Context, sbn: StatusBarNotification) {
        val app = messageApp(sbn.packageName) ?: return
        if (sbn.isOngoing) return
        val now = System.currentTimeMillis()
        // Looked at even with nothing waiting: it isn't new to a reminder made later.
        val senders = looked.unseen(sbn.key, heard(sbn.notification, now)).map { it.who }.distinct()
        if (senders.isEmpty() || !hasMessage(ctx)) return
        fire(ctx, "message", now, "${senders.first()} messaged you on $app") { due(it, "message", now, senders) }
    }

    /** The listener is connected again, with [showing] in the shade: did a message come
     *  while it was away? */
    fun onConnected(ctx: Context, showing: List<StatusBarNotification>) {
        val waiting = hasMessage(ctx)
        val now = System.currentTimeMillis()
        for (sbn in showing) {
            val app = messageApp(sbn.packageName) ?: continue
            if (sbn.isOngoing) continue
            val messages = looked.unseen(sbn.key, heard(sbn.notification, now))
            if (messages.isEmpty() || !waiting) continue
            fire(ctx, "message", now, "${messages.first().who} messaged you on $app", ", already showing") {
                missed(it, messages)
            }
        }
    }

    /** The fresh messages a notification shows, by [heardIn], or the message or email it is
     *  about, from its title. */
    private fun heard(n: Notification, now: Long): List<Heard> {
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return emptyList()
        val title = n.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)
        if (style != null) {
            return heardIn(
                (style.conversationTitle?.toString() ?: title).trim(),
                style.isGroupConversation,
                WhatsAppInbox.who(style.user),
                style.messages.map { m -> Shown(m.person?.let(WhatsAppInbox::who), m.timestamp) },
                now,
            )
        }
        val messageLike = n.category == Notification.CATEGORY_MESSAGE || n.category == Notification.CATEGORY_EMAIL
        return if (messageLike && title.isNotEmpty() && now - n.`when` <= FRESH_MS) listOf(Heard(title, n.`when`)) else emptyList()
    }

    /** Post and log what [pick] takes from the list. [note] only goes in the log line. */
    @Synchronized
    private fun fire(ctx: Context, on: String, now: Long, why: String, note: String = "", pick: (List<Watch>) -> List<Watch>) {
        val all = list(ctx)
        val fired = pick(all)
        if (fired.isEmpty()) return
        val p = prefs(ctx)
        var seq = p.getInt("seq", 0)
        val log = try { JSONArray(p.getString("fires", "[]")) } catch (_: Exception) { JSONArray() }
        val kept = JSONArray()
        val start = maxOf(0, log.length() + fired.size - KEPT_FIRES)
        for (i in start until log.length()) kept.put(log.opt(i))
        for (w in fired) {
            seq += 1
            kept.put(JSONObject().put("seq", seq).put("id", w.id).put("at", now))
        }
        p.edit()
            .putString("watch", toJson(afterFiring(all, fired, now)))
            .putString("fires", kept.toString())
            .putInt("seq", seq)
            .apply()
        Log.i(TAG, "${fired.size} standing reminder(s) on $on$note")
        fired.forEach { post(ctx, it, why) }
    }

    private fun post(ctx: Context, w: Watch, why: String) {
        val open = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        } ?: return
        val pi = PendingIntent.getActivity(
            ctx, ("intent:" + w.id).hashCode(), open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Reminder: ${w.text}".take(120))
            .setContentText("$why — you asked me to remind you.")
            .setStyle(NotificationCompat.BigTextStyle().bigText("${w.text}\n\n$why — you asked me to remind you."))
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        try {
            NotificationManagerCompat.from(ctx).notify("intent:${w.id}", NOTIFICATION_ID, n)
        } catch (ex: SecurityException) {
            Log.w(TAG, "reminder notification not permitted: ${ex.message}")
        }
    }
}

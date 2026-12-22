package com.jarvis.phone

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.SystemClock
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import org.json.JSONArray

/**
 * WhatsApp on the phone, for when the PC isn't there to answer (its own channel is a
 * linked device, desktop whatsapp_channel.py). JARVIS watches WhatsApp's notifications
 * (JarvisNotificationListener) and answers through the notification's own reply button,
 * so nothing opens on screen.
 *
 * Who counts: a person's chat (never a group) whose title is a contact the user listed,
 * by name or number, with a message that starts with JARVIS's name ("Jarvis, set a
 * timer for 10 minutes"). WhatsApp doesn't notify the owner about their own messages,
 * so the "Message yourself" chat can't reach JARVIS this way: the user's own commands
 * come from another number (a second number on WhatsApp Business on this phone works).
 *
 * Nothing is decided here. A command is queued with a `seq`; JS polls it (`poll_whatsapp`,
 * never the event bridge, ARCHITECTURE §5), runs it as an ordinary brain turn and sends
 * the answer back with `whatsapp_reply`. A hidden WebView is paused about a minute after
 * JARVIS leaves the screen, so when JS hasn't polled for a while the phone answers it
 * itself (BackgroundTurn, with Settings ▸ "Answer with JARVIS closed" on; the Rust core
 * decides whether and what), or, when it can't, posts a "tap to run" notification:
 * opening JARVIS runs it. A command the phone is answering is hidden from JS's poll, so
 * it is never answered twice.
 *
 * WhatsAppQueue keeps, on disk, how far each chat's commands were handed over, so none runs
 * twice over a restart. One nothing had taken yet is read again from the notification when
 * the listener is back ([onConnected]), as is one that came while it was away.
 */
object WhatsAppInbox {
    private const val TAG = "WhatsAppInbox"
    private const val PREFS = "jarvis_whatsapp"
    private const val NOTIFICATION_ID = 7230
    /** A message older than this when it's noticed (sent while the phone was off). */
    const val STALE_MS = 10 * 60_000L
    /** JS polls every ~1.5 s while it runs; longer than this and it's paused. */
    private const val JS_ASLEEP_MS = 6_000L
    val PACKAGES = setOf("com.whatsapp", "com.whatsapp.w4b")

    data class Command(
        val seq: Int,
        val key: String,
        val pkg: String,
        val sender: String,
        val text: String,
        val at: Long,
    )

    // ── Pure (JVM-tested) ──

    private val NAME = Regex("""^\W*(?:(?:hey|hi|ok(?:ay)?|yo)\W+)?jarvis\b\W*""", RegexOption.IGNORE_CASE)

    /** The command in a message that starts with JARVIS's name, without the name; null
     *  when it doesn't (not for JARVIS). The desktop's whatsapp_channel.addressed. */
    fun addressed(text: String): String? {
        val m = NAME.find(text) ?: return null
        return text.substring(m.range.last + 1).trim()
    }

    private fun digits(s: String) = s.filter { it.isDigit() }

    /** Is the chat [title] one of the [allowed] contacts? A number matches by its digits
     *  (WhatsApp shows an unsaved sender as "+91 98765 43210"); a name matches exactly
     *  as the contact is saved (DirectMatch.titleMatches: "Al" is not "Alice"). */
    fun senderAllowed(title: String, allowed: List<String>): Boolean = allowed.any { entry ->
        val d = digits(entry)
        if (d.length >= 7) {
            val t = digits(title)
            t.length >= 7 && t == d
        } else {
            entry.isNotBlank() && DirectMatch.titleMatches(title, entry)
        }
    }

    /** The allow list as typed: comma, semicolon or one per line. */
    fun parseAllowed(raw: String): List<String> =
        raw.split(',', ';', '\n').map { it.trim() }.filter { it.isNotEmpty() }.distinct().take(20)

    /** A person in a chat's notification. */
    data class Who(val key: String?, val name: String?)

    /** Is a message [from] the user's own ([me] in the chat's notification; JARVIS's replies
     *  too)? It has no person, or the user as its person. */
    fun byUser(from: Who?, me: Who): Boolean =
        from == null || if (from.key != null) from.key == me.key else from.name == me.name

    fun who(p: Person) = Who(p.key, p.name?.toString())

    // ── State ──

    @Volatile private var enabled: Boolean? = null
    @Volatile private var allowed: List<String> = emptyList()
    /** The commands waiting, under this object's lock; made with the first Context. */
    private var queue: WhatsAppQueue? = null
    val seq: Int get() = synchronized(this) { queue?.seq ?: 0 }
    /** When this process started: `seq` restarts with it (like ShareInbox). */
    val boot: Long = System.currentTimeMillis()
    @Volatile private var lastPoll = 0L

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private class Prefs(private val p: SharedPreferences) : WhatsAppQueue.Disk {
        override val marks get() = p.getString("marks", "").orEmpty()
        // commit, not apply: a command is run on the strength of it being on disk.
        override fun save(marks: String): Boolean = p.edit().putString("marks", marks).commit()
    }

    private fun queueOf(context: Context): WhatsAppQueue =
        queue ?: WhatsAppQueue(Prefs(prefs(context.applicationContext)), System.currentTimeMillis()).also { queue = it }

    private fun load(context: Context) {
        if (enabled != null) return
        val p = prefs(context)
        allowed = parseAllowed(p.getString("allowed", "") ?: "")
        enabled = p.getBoolean("enabled", false)
    }

    /** `whatsapp_config`: JS keeps this in step with Settings ▸ PC & WhatsApp. */
    fun configure(context: Context, on: Boolean, allowedRaw: String) {
        val p = prefs(context)
        val changed = !p.getBoolean("enabled", false) || p.getString("allowed", "") != allowedRaw
        p.edit().putBoolean("enabled", on).putString("allowed", allowedRaw).apply()
        // Sent while it was off, a command was the PC's, or nobody's.
        if (!on) synchronized(this) { queue?.clear() }
        else if (changed) synchronized(this) { queueOf(context).startFrom(System.currentTimeMillis()) }
        allowed = parseAllowed(allowedRaw)
        enabled = on
    }

    /** The next command after [since] (`poll_whatsapp`), given to JS once. Polling is also how
     *  JS says it's awake. */
    fun poll(since: Int): List<Command> {
        lastPoll = SystemClock.elapsedRealtime()
        return synchronized(this) { queue?.poll(since).orEmpty() }
    }

    // ── From the notification listener ──

    fun offer(context: Context, sbn: StatusBarNotification) {
        val chat = chat(context, sbn) ?: return
        route(context, synchronized(this) { queueOf(context).offer(chat, System.currentTimeMillis()) })
    }

    /** The listener is connected, with [showing] in the shade: commands that came while it
     *  was away, or that nothing had taken when JARVIS's process ended. */
    fun onConnected(context: Context, showing: List<StatusBarNotification>) {
        load(context)
        if (enabled != true || allowed.isEmpty()) return
        val chats = showing.mapNotNull { chat(context, it) }
        route(context, synchronized(this) { queueOf(context).connected(chats, System.currentTimeMillis()) })
    }

    /** A listed contact's chat, as [sbn] shows it; null when it's anything else, or this is
     *  off. */
    private fun chat(context: Context, sbn: StatusBarNotification): WhatsAppQueue.Chat? {
        if (sbn.packageName !in PACKAGES) return null
        load(context)
        if (enabled != true || allowed.isEmpty()) return null
        val n = sbn.notification
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return null
        val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n) ?: return null
        if (style.isGroupConversation) return null
        val title = (style.conversationTitle ?: n.extras.getCharSequence(Notification.EXTRA_TITLE))
            ?.toString()?.trim().orEmpty()
        if (!senderAllowed(title, allowed)) return null
        val me = who(style.user)
        return WhatsAppQueue.Chat(sbn.key, sbn.packageName, title, style.messages.map {
            WhatsAppQueue.Message(it.timestamp, it.text?.toString().orEmpty(), byUser(it.person?.let(::who), me))
        })
    }

    /** Commands just queued: JS's while it's awake, else the phone's own or a notice's. */
    private fun route(context: Context, fresh: List<Command>) {
        if (fresh.isEmpty()) return
        for ((title, some) in fresh.groupBy { it.sender }) Log.i(TAG, "${some.size} command(s) from $title")
        if (SystemClock.elapsedRealtime() - lastPoll <= JS_ASLEEP_MS) return
        var noticed: Command? = null
        for (c in fresh) {
            val action = BackgroundTurn.claim(
                context, "whatsapp", SystemClock.elapsedRealtime() - lastPoll, System.currentTimeMillis() - c.at,
            )
            if (action == "answer" && claim(c.seq)) {
                val app = context.applicationContext
                BackgroundTurn.answer(
                    app, "whatsapp", "${c.key}:${c.at}:${c.seq}:$boot", c.sender, c.text,
                    send = { text -> reply(c.seq, text) },
                    fallback = { unclaim(c.seq)?.let { notice(app, it) } },
                )
            } else if (action != "stale") {
                if (action == "leave") synchronized(this) { queue?.leave(c.seq) }
                noticed = c
            }
        }
        noticed?.let { notice(context, it) }
    }

    /** Take [cmdSeq] for a native answer, only while JS is still asleep (checked under the
     *  same lock as its poll's view of the queue), so JS and the phone never both answer. */
    private fun claim(cmdSeq: Int): Boolean = synchronized(this) {
        if (SystemClock.elapsedRealtime() - lastPoll <= JS_ASLEEP_MS) return false
        queue?.claim(cmdSeq) == true
    }

    /** The phone couldn't answer it, and did nothing of it: back to JS. Null when it's gone. */
    private fun unclaim(cmdSeq: Int): Command? = synchronized(this) { queue?.unclaim(cmdSeq) }

    /** JARVIS isn't running its brain right now: say a command is waiting. */
    private fun notice(context: Context, c: Command) {
        val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        } ?: return
        val pi = PendingIntent.getActivity(
            context, NOTIFICATION_ID, open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = NotificationCompat.Builder(context, PhonePlugin.REMINDER_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("WhatsApp for JARVIS from ${c.sender}")
            .setContentText("“${c.text}” — tap and JARVIS answers it.")
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, n)
        } catch (ex: SecurityException) {
            Log.w(TAG, "notification not permitted: ${ex.message}")
        }
    }

    // ── The answer ──

    /** Send [text] back to command [cmdSeq]'s chat through WhatsApp's own notification
     *  (the one it came in, or that person's newest). Blocks up to a few seconds for
     *  WhatsApp to take it (JarvisNotificationListener.reply). A blank [text] drops the
     *  command unanswered: it's the PC's to answer. */
    fun reply(cmdSeq: Int, text: String): Pair<Boolean, String> {
        val c = synchronized(this) { queue?.find(cmdSeq) }
            ?: return false to "That WhatsApp message isn't waiting any more."
        if (text.isBlank()) {
            synchronized(this) { queue?.remove(cmdSeq) }
            return true to "Left for the PC."
        }
        val listener = JarvisNotificationListener.instance
            ?: return false to "Notification access is off, so I can't answer in WhatsApp."
        val sbn = listener.activeNotifications?.firstOrNull { it.key == c.key }
            ?: listener.findReplyable(setOf(c.pkg), "", c.sender)
            ?: return false to "${c.sender}'s WhatsApp notification is gone (it was opened), so I couldn't answer there."
        val sent = listener.reply(sbn, "🤖 ${text.trim()}".take(4_000))
        synchronized(this) { queue?.remove(cmdSeq) }
        return if (sent) true to "Answered ${c.sender} on WhatsApp."
        else false to "WhatsApp didn't take the answer to ${c.sender}."
    }

    fun toJson(list: List<Command>): JSONArray = JSONArray(list.map { c ->
        org.json.JSONObject()
            .put("seq", c.seq).put("sender", c.sender).put("text", c.text).put("at", c.at)
            .put("app", if (c.pkg == "com.whatsapp.w4b") "WhatsApp Business" else "WhatsApp")
    })

}

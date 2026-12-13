package com.jarvis.phone

import android.app.Notification
import android.content.Context
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * People saved only in WhatsApp. WhatsApp can keep a contact to itself ("Sync contact to
 * phone" off) or show a name for a chat that isn't in Android's Contacts, and no other
 * app can read WhatsApp's own list. Its notifications do carry both halves, though: the
 * chat's title is the name as WhatsApp shows it, and the notification's conversation
 * shortcut id is the chat's WhatsApp id, `<country code + number>@s.whatsapp.net`.
 *
 * JarvisNotificationListener hands every WhatsApp notification here; `resolve`
 * (DirectActions) reads the result next to Contacts, so "message Rahul" finds a Rahul who
 * has messaged this phone even when Contacts has no Rahul. Kept on the phone only
 * (app-private prefs, `allowBackup="false"`); never sent anywhere.
 *
 * Only a person's chat is learned, never a group, and never a name a stranger chose:
 * WhatsApp shows an unsaved sender as their number or as "~ Their name", and both are
 * skipped. Contacts and this list are matched together, so the same name in both with
 * two numbers is a question for the user, never a guess.
 */
internal object WhatsAppDirectory {
    private const val PREFS = "jarvis_whatsapp_directory"
    private const val KEY = "people"
    const val KEPT = 500

    data class Entry(val name: String, val number: String, val seen: Long)

    // ── Pure (JVM-tested) ──

    private val PHONE_JID = Regex("""^\+?(\d{7,15})@s\.whatsapp\.net$""")
    private val TEL_URI = Regex("""^tel:(\+[\d\s\-().]{7,24})$""")
    private val STORED_NUMBER = Regex("""^\+\d{7,15}$""")
    private val MESSAGE_COUNT = Regex("""\s*\(\d+ (new )?messages?\)$""")

    /**
     * The international number in a WhatsApp id ("919876543210@s.whatsapp.net" →
     * "+919876543210") or a `tel:` uri that already has its country code. Groups
     * ("…@g.us"), privacy ids ("…@lid") and local numbers are not numbers to message.
     */
    fun numberFromId(id: String?): String? {
        val s = id?.trim().orEmpty()
        PHONE_JID.matchEntire(s)?.let { return "+" + it.groupValues[1] }
        TEL_URI.matchEntire(s)?.let { m ->
            val digits = m.groupValues[1].filter { it.isDigit() }
            if (digits.length in 7..15) return "+$digits"
        }
        return null
    }

    /** The chat title as a name to learn, or null: empty, a number, a stranger's own
     *  "~ name", a group's "Group @ person" or "Group: person", or absurdly long. */
    fun learnableName(title: String?): String? {
        val t = title.orEmpty().replace(MESSAGE_COUNT, "").trim().removeSuffix(":").trim()
        if (t.isEmpty() || t.length > 80) return null
        if (t.contains('~') || t.contains(" @ ") || t.contains(": ")) return null
        if (DirectMatch.looksLikeNumber(t) || t.none { it.isLetter() }) return null
        return t
    }

    private fun digits(s: String) = s.filter { it.isDigit() }

    /**
     * [people] with [name] at [number] seen [now]: a number already known takes the newer
     * name (renamed in WhatsApp), newest first, at most [cap]. Two numbers under one name
     * both stay, so a lookup by that name asks which one.
     */
    fun remember(people: List<Entry>, name: String, number: String, now: Long, cap: Int = KEPT): List<Entry> {
        val d = digits(number)
        return (listOf(Entry(name, number, now)) + people.filter { digits(it.number) != d }).take(cap)
    }

    /** As Contacts rows for DirectMatch: negative ids never collide with a real contact. */
    fun rows(people: List<Entry>): List<DirectMatch.PhoneRow> = people.mapIndexed { i, e ->
        DirectMatch.PhoneRow(contactId = -(i + 1L), name = e.name, number = e.number, superPrimary = false, mobile = true)
    }

    fun toJson(people: List<Entry>): String = JSONArray(people.map {
        JSONObject().put("name", it.name).put("number", it.number).put("seen", it.seen)
    }).toString()

    fun fromJson(raw: String?): List<Entry> = try {
        val a = JSONArray(raw ?: "[]")
        (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val name = o.optString("name")
            val number = o.optString("number")
            if (name.isBlank() || !STORED_NUMBER.matches(number)) null
            else Entry(name, number, o.optLong("seen"))
        }.take(KEPT)
    } catch (_: Exception) {
        emptyList()
    }

    // ── State ──

    @Volatile private var people: List<Entry>? = null

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun all(context: Context): List<Entry> =
        people ?: synchronized(this) {
            people ?: fromJson(prefs(context).getString(KEY, null)).also { people = it }
        }

    // ── From the notification listener ──

    fun learn(context: Context, sbn: StatusBarNotification) {
        if (sbn.packageName !in WhatsAppInbox.PACKAGES) return
        val n = sbn.notification
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n) ?: return
        if (style.isGroupConversation) return
        val name = learnableName(
            (style.conversationTitle ?: n.extras.getCharSequence(Notification.EXTRA_TITLE))?.toString(),
        ) ?: return
        // The conversation shortcut is the chat's id; the sender's own key or uri is a
        // second source on versions that don't set one. The user's own messages are skipped.
        val me = style.user
        val others = style.messages.mapNotNull { it.person }.filter { p ->
            !(p.key != null && p.key == me.key) && p.name?.toString() != me.name?.toString()
        }
        val number = (listOf(NotificationCompat.getShortcutId(n)) + others.flatMap { listOf(it.key, it.uri) })
            .firstNotNullOfOrNull { numberFromId(it) } ?: return
        synchronized(this) {
            val now = System.currentTimeMillis()
            val before = all(context)
            val known = before.firstOrNull { digits(it.number) == digits(number) }
            // Seen within the hour under the same name: nothing to write.
            if (known != null && known.name == name && now - known.seen < 3_600_000L) return
            val after = remember(before, name, number, now)
            people = after
            prefs(context).edit().putString(KEY, toJson(after)).apply()
        }
    }
}

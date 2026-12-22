package com.jarvis.phone

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey
import org.json.JSONObject
import java.security.MessageDigest

/**
 * One native event log (MASTERPLAN F3): what happened, each entry with its source, its
 * time and whether it was verified. Native, not IndexedDB, because the notification
 * listener writes while the WebView sleeps.
 *
 * Its sources, each behind its own switch (off until the user turns it on, MASTERPLAN
 * Risks "opt-in per source"), all capped at [EventLogPolicy.CAP] entries together and
 * expired after [EventLogPolicy.KEEP_MS]:
 * - "notification": the notification listener ("what did I miss", idea 5's first step).
 *   A message is bound to its app's package plus its conversation, never to a name alone,
 *   so "Mum" in another app is not Mum.
 * - "call": calls, read from the phone app's own notifications (a missed call, and a call
 *   ringing or under way), so no call-log permission is needed. Bound to the app too.
 * - "calendar": events on the phone's calendar that started in the window, read from the
 *   calendar when the log is read (EventLog.backfillCalendar).
 * - "arrival": getting home, as ArrivalWatcher sees it (home Wi-Fi after being away).
 * - "screen": what "This" read off the app JARVIS opened over (AssistInbox), when the
 *   user chose to keep it; password fields are already left out of the capture.
 * - "jarvis": the decision router's receipts (Decisions.kt, F4): JARVIS's own sends and
 *   calls, verified only when the action's own return value said it went. Always kept.
 *
 * Everything an app posted is someone else's words: stored with verified = false, and
 * handed to the model only as labelled data (what_did_i_miss). The log is only read;
 * nothing it holds starts an effect. "Forget" deletes entries and leaves a tombstone
 * ([ForgetEntity]) so a re-posted notification or the next calendar read can't bring
 * them back.
 */
@Entity(
    tableName = "life_events",
    indices = [Index(value = ["dedupeKey"], unique = true), Index(value = ["atMs"])],
)
data class LifeEventEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    /** Where it came from: "notification", "call", "calendar", "arrival", "screen" or
     *  "jarvis" (JARVIS's own receipt). */
    val source: String,
    /** "message" (a chat message), "alert" (any other notification), "sent", "call"
     *  (JARVIS's own, or a call notification), "missed_call", "event", "arrived", "screen". */
    val kind: String,
    /** The app's package: with [conversation], who this is. */
    val pkg: String,
    val app: String,
    /** The chat's title (a group's name, or the person in a one-to-one chat); a caller;
     *  a calendar event's title; "Home"; the app "This" read. */
    val conversation: String,
    /** Who wrote it, as the app named them; "" when the app didn't say. */
    val sender: String,
    val text: String,
    val atMs: Long,
    val verified: Boolean,
    /** One entry per message: WhatsApp re-posts the last few messages on every update. */
    @ColumnInfo(defaultValue = "") val dedupeKey: String,
)

/**
 * A "forget": the entries it matched were deleted, and any entry it would match that
 * arrives again (a re-posted message, the next calendar read) is dropped, for as long as
 * such an entry could still be in the log. Matched like a query: app, person, words.
 */
@Entity(tableName = "forgets")
data class ForgetEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    /** "" = any app. */
    val app: String,
    /** "" = anyone. */
    val person: String,
    /** "" = any words; else the entry's words or title contain these. */
    val about: String,
    /** "" = every source; else one of [EventLogPolicy.SOURCE_OF]'s values. */
    val source: String,
    /** The span it covers (entries timed inside it). */
    val fromMs: Long,
    val toMs: Long,
    val createdAtMs: Long,
)

/** The log's rules, pure so the JVM tests can hold them. */
object EventLogPolicy {
    /** "what did I miss" covers a week; nothing is kept longer. */
    const val KEEP_MS = 7L * 24 * 60 * 60 * 1000
    const val CAP = 3_000
    /** Longer messages are cut: a view needs the gist, not a pasted essay. */
    const val MAX_TEXT = 600
    const val MAX_QUERY = 200
    /** A ringing or ongoing call notification is re-posted every second or so: one call
     *  per caller per this long. */
    const val CALL_BUCKET_MS = 10L * 60 * 1000

    /** The switch names the settings use, and the source each one fills. */
    val SOURCE_OF = linkedMapOf(
        "notifications" to "notification",
        "calls" to "call",
        "calendar" to "calendar",
        "arrivals" to "arrival",
        "screen" to "screen",
    )

    /** Android's call categories (Notification.CATEGORY_CALL, CATEGORY_MISSED_CALL). */
    const val CATEGORY_CALL = "call"
    const val CATEGORY_MISSED_CALL = "missed_call"

    /** One notification as the listener saw it, before it's cut into entries. */
    data class Posted(
        val pkg: String,
        val app: String,
        val title: String,
        /** MessagingStyle's conversation title; "" when the app gave none. */
        val conversation: String,
        val group: Boolean,
        val messages: List<Msg>,
        /** The plain text (big text, else text) for a notification without messages. */
        val text: String,
        val postTime: Long,
        val ongoing: Boolean,
        val summary: Boolean,
        val ownApp: Boolean,
        /** Notification.category: "call" and "missed_call" are calls. */
        val category: String = "",
        /** Notification.when: a call's start. 0 when the app didn't set it. */
        val whenMs: Long = 0,
    )

    data class Msg(val sender: String, val text: String, val atMs: Long)

    /**
     * What the log keeps of [p], given which switches are on: a call (with [calls]), else
     * one entry per message or one alert (with [notifications]). JARVIS's own, ongoing
     * (music, downloads) and group-summary notifications are not events; an ongoing call is.
     */
    fun entries(p: Posted, notifications: Boolean = true, calls: Boolean = false): List<LifeEventEntity> {
        if (p.ownApp || p.summary) return emptyList()
        if (isCall(p)) {
            if (calls) return listOfNotNull(callEntry(p))
            // A call is not a notification event either way: off, it's simply not kept.
            if (p.ongoing) return emptyList()
        }
        if (!notifications || p.ongoing) return emptyList()
        if (p.messages.isNotEmpty()) {
            // One-to-one chats have no conversation title: the chat is the title (the person).
            val conversation = p.conversation.ifBlank { p.title }.trim()
            return p.messages.mapNotNull { m ->
                val text = m.text.trim()
                if (text.isEmpty()) return@mapNotNull null
                val sender = m.sender.trim().ifEmpty { if (p.group) "" else conversation }
                val at = if (m.atMs > 0) m.atMs else p.postTime
                LifeEventEntity(
                    source = "notification",
                    kind = "message",
                    pkg = p.pkg,
                    app = p.app,
                    conversation = conversation,
                    sender = sender,
                    text = text.take(MAX_TEXT),
                    atMs = at,
                    verified = false,
                    dedupeKey = digest("${p.pkg}\u001f$conversation\u001f$sender\u001f$at\u001f$text"),
                )
            }
        }
        val title = p.title.trim()
        val text = p.text.trim()
        if (title.isEmpty() && text.isEmpty()) return emptyList()
        return listOf(
            LifeEventEntity(
                source = "notification",
                kind = "alert",
                pkg = p.pkg,
                app = p.app,
                conversation = title,
                sender = "",
                text = text.take(MAX_TEXT),
                atMs = p.postTime,
                verified = false,
                // The same alert re-posted (a download's progress, an edited email preview)
                // is one event: keyed by what it says, not when.
                dedupeKey = digest("${p.pkg}\u001f$title\u001f$text"),
            ),
        )
    }

    fun isCall(p: Posted): Boolean = p.category == CATEGORY_CALL || p.category == CATEGORY_MISSED_CALL

    /**
     * A call as its app's notification shows it: the caller is the title, as the app
     * named them (a contact or a number). A missed call is "missed_call"; one ringing or
     * under way is "call", once per caller per [CALL_BUCKET_MS] however often the app
     * re-posts it. Null when the app named nobody.
     */
    fun callEntry(p: Posted): LifeEventEntity? {
        val who = p.title.trim()
        if (who.isEmpty()) return null
        val missed = p.category == CATEGORY_MISSED_CALL
        val at = if (p.whenMs > 0) p.whenMs else p.postTime
        val kind = if (missed) "missed_call" else "call"
        return LifeEventEntity(
            source = "call",
            kind = kind,
            pkg = p.pkg,
            app = p.app,
            conversation = who,
            sender = who,
            text = p.text.trim().take(MAX_TEXT).ifEmpty { if (missed) "Missed call" else "Call" },
            atMs = at,
            verified = false,
            dedupeKey = digest("${p.pkg}\u001f$kind\u001f$who\u001f${at / CALL_BUCKET_MS}"),
        )
    }

    /** One calendar event that started in the window: its title, when, and where. The
     *  calendar is the user's own (verified = false all the same: a start isn't proof it
     *  happened). Keyed by the event and its start, so each read adds nothing new. */
    fun calendarEntry(eventId: Long, title: String, location: String, begin: Long, allDay: Boolean): LifeEventEntity? {
        val name = title.trim()
        if (name.isEmpty() || begin <= 0) return null
        return LifeEventEntity(
            source = "calendar",
            kind = "event",
            pkg = "",
            app = "Calendar",
            conversation = name.take(MAX_TEXT),
            sender = "",
            text = listOf(location.trim(), if (allDay) "all day" else "").filter { it.isNotEmpty() }
                .joinToString(" · ").take(MAX_TEXT),
            atMs = begin,
            verified = false,
            dedupeKey = "cal:$eventId:$begin",
        )
    }

    /** Getting home (ArrivalWatcher): the home Wi-Fi came up after the phone was away. */
    fun arrivalEntry(now: Long): LifeEventEntity = LifeEventEntity(
        source = "arrival",
        kind = "arrived",
        pkg = "",
        app = "",
        conversation = "Home",
        sender = "",
        text = "Arrived home (home Wi-Fi)",
        atMs = now,
        verified = false,
        dedupeKey = "arrival:${now / 60_000}",
    )

    /** What "This" read off [label]'s screen, cut to [MAX_TEXT]. The same words read twice
     *  are one entry. Null when there were no words. */
    fun screenEntry(pkg: String, label: String, text: String, now: Long): LifeEventEntity? {
        val words = text.trim()
        if (words.isEmpty() || pkg.isBlank()) return null
        return LifeEventEntity(
            source = "screen",
            kind = "screen",
            pkg = pkg,
            app = label.ifBlank { pkg },
            conversation = label.ifBlank { pkg },
            sender = "",
            text = words.take(MAX_TEXT),
            atMs = now,
            verified = false,
            dedupeKey = digest("screen\u001f$pkg\u001f${words.take(MAX_TEXT)}"),
        )
    }

    /** Does [e] answer a query for [app] and [from] ("" = any)? The app by its package, its
     *  label, or the name the package is known by (a clone or another language has its own
     *  label); the person by the chat or the sender, exactly (DirectMatch.titleMatches). */
    fun matches(e: LifeEventEntity, app: String, from: String): Boolean {
        val a = app.trim()
        if (a.isNotEmpty() && !e.pkg.equals(a, ignoreCase = true) &&
            listOfNotNull(e.app, StandingIntents.messageApp(e.pkg)).none { it.contains(a, ignoreCase = true) }
        ) return false
        val f = from.trim()
        if (f.isNotEmpty() && !DirectMatch.titleMatches(e.conversation, f) && !DirectMatch.titleMatches(e.sender, f)) {
            return false
        }
        return true
    }

    /** [matches], narrowed to [sources] (entity source names; empty = every source). */
    fun matches(e: LifeEventEntity, app: String, from: String, sources: Set<String>): Boolean =
        (sources.isEmpty() || e.source in sources) && matches(e, app, from)

    /** The entity sources a comma list of switch or source names names ("calls,calendar",
     *  "call"); unknown names are dropped, so "" or nonsense means every source. */
    fun sources(list: String): Set<String> = list.split(",").map { it.trim().lowercase() }.mapNotNull { n ->
        when {
            n.isEmpty() -> null
            n in SOURCE_OF -> SOURCE_OF[n]
            n in SOURCE_OF.values || n == "jarvis" -> n
            else -> null
        }
    }.toSet()

    /** A forget for [app], [person] and [about] over the last [hours] (0 = everything in
     *  the log), or null when it names nothing at all and [all] wasn't said: "forget" alone
     *  must never wipe the log by accident. */
    fun forget(app: String, person: String, about: String, source: String, hours: Int, all: Boolean, now: Long): ForgetEntity? {
        val a = app.trim()
        val p = person.trim()
        val w = about.trim()
        val s = SOURCE_OF[source.trim().lowercase()] ?: source.trim().lowercase().takeIf { it in SOURCE_OF.values } ?: ""
        if (a.isEmpty() && p.isEmpty() && w.isEmpty() && s.isEmpty() && !all && hours <= 0) return null
        val from = if (hours > 0) now - hours * 3_600_000L else 0L
        return ForgetEntity(app = a, person = p, about = w, source = s, fromMs = from, toMs = now, createdAtMs = now)
    }

    /** Is [e] one [f] forgot? In its span, from its source, app and person, with its words. */
    fun forgotten(f: ForgetEntity, e: LifeEventEntity): Boolean {
        if (e.atMs < f.fromMs || e.atMs > f.toMs) return false
        if (f.source.isNotEmpty() && e.source != f.source) return false
        if (!matches(e, f.app, f.person)) return false
        val w = f.about
        return w.isEmpty() || e.text.contains(w, ignoreCase = true) || e.conversation.contains(w, ignoreCase = true)
    }

    /** A tombstone can go once nothing it covers could still be in the log or come back:
     *  a week after its span ends. */
    fun forgetExpired(f: ForgetEntity, now: Long): Boolean = f.toMs < now - KEEP_MS

    fun toJson(e: LifeEventEntity): JSONObject = JSONObject()
        .put("source", e.source)
        .put("kind", e.kind)
        .put("pkg", e.pkg)
        .put("app", e.app)
        .put("conversation", e.conversation)
        .put("sender", e.sender)
        .put("text", e.text)
        .put("at", e.atMs)
        .put("verified", e.verified)

    internal fun digest(s: String): String =
        MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8))
            .take(16).joinToString("") { "%02x".format(it) }
}

package com.jarvis.phone

import android.app.Notification
import android.content.Context
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/**
 * One native event log (MASTERPLAN F3): what happened, each entry with its source, its
 * time and whether it was verified. Native, not IndexedDB, because the notification
 * listener writes while the WebView sleeps.
 *
 * Its first writer is the notification listener ("what did I miss", idea 5's first step):
 * behind its own switch (off until the user turns it on), capped at [EventLogPolicy.CAP]
 * entries and expired after [EventLogPolicy.KEEP_MS]. A message is bound to its app's
 * package plus its conversation, never to a name alone, so "Mum" in another app is not
 * Mum (MASTERPLAN Risks). Everything an app posted is someone else's words: stored with
 * verified = false, and handed to the model only as labelled data (what_did_i_miss). The
 * log is only read; nothing it holds starts an effect.
 *
 * Its second writer is the decision router (Decisions.kt, F4): JARVIS's own sends and
 * calls, verified only when the action's own return value said it went.
 */
@Entity(
    tableName = "life_events",
    indices = [Index(value = ["dedupeKey"], unique = true), Index(value = ["atMs"])],
)
data class LifeEventEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    /** "notification" (another app posted it) or "jarvis" (JARVIS's own receipt). */
    val source: String,
    /** "message" (a chat message), "alert" (any other notification), "sent", "call". */
    val kind: String,
    /** The app's package: with [conversation], who this is. */
    val pkg: String,
    val app: String,
    /** The chat's title (a group's name, or the person in a one-to-one chat). */
    val conversation: String,
    /** Who wrote it, as the app named them; "" when the app didn't say. */
    val sender: String,
    val text: String,
    val atMs: Long,
    val verified: Boolean,
    /** One entry per message: WhatsApp re-posts the last few messages on every update. */
    @ColumnInfo(defaultValue = "") val dedupeKey: String,
)

@Dao
abstract class LifeEventDao {
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    abstract suspend fun insert(rows: List<LifeEventEntity>): List<Long>

    @Query("SELECT * FROM life_events WHERE atMs >= :since ORDER BY atMs DESC LIMIT :limit")
    abstract suspend fun since(since: Long, limit: Int): List<LifeEventEntity>

    @Query("DELETE FROM life_events WHERE atMs < :before")
    abstract suspend fun expire(before: Long): Int

    @Query("DELETE FROM life_events WHERE id NOT IN (SELECT id FROM life_events ORDER BY atMs DESC LIMIT :keep)")
    abstract suspend fun trim(keep: Int): Int

    @Query("DELETE FROM life_events WHERE source = :source")
    abstract suspend fun clearSource(source: String): Int

    @Query("SELECT COUNT(*) FROM life_events")
    abstract suspend fun count(): Int
}

@Database(entities = [LifeEventEntity::class, DecisionEntity::class], version = 2, exportSchema = false)
abstract class JarvisLogDatabase : RoomDatabase() {
    abstract fun events(): LifeEventDao
    abstract fun decisions(): DecisionDao

    companion object {
        @Volatile private var instance: JarvisLogDatabase? = null

        /** v2 adds the decision router's table (Decisions.kt, F4); the log is kept. */
        val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """CREATE TABLE IF NOT EXISTS `decisions` (
                        `id` TEXT NOT NULL,
                        `kind` TEXT NOT NULL,
                        `title` TEXT NOT NULL,
                        `body` TEXT NOT NULL,
                        `payloadJson` TEXT NOT NULL,
                        `state` TEXT NOT NULL,
                        `answeredBy` TEXT NOT NULL,
                        `createdAtMs` INTEGER NOT NULL,
                        `expiresAtMs` INTEGER NOT NULL,
                        `answeredAtMs` INTEGER NOT NULL,
                        `resultOk` INTEGER NOT NULL,
                        `resultSummary` TEXT NOT NULL,
                        `reported` INTEGER NOT NULL,
                        PRIMARY KEY(`id`)
                    )""",
                )
            }
        }

        fun get(context: Context): JarvisLogDatabase = instance ?: synchronized(this) {
            instance ?: Room.databaseBuilder(
                context.applicationContext,
                JarvisLogDatabase::class.java,
                "jarvis_log.db",
            ).addMigrations(MIGRATION_1_2).build().also { instance = it }
        }
    }
}

/** The log's rules, pure so the JVM tests can hold them. */
object EventLogPolicy {
    /** "what did I miss" covers a week; nothing is kept longer. */
    const val KEEP_MS = 7L * 24 * 60 * 60 * 1000
    const val CAP = 3_000
    /** Longer messages are cut: a view needs the gist, not a pasted essay. */
    const val MAX_TEXT = 600
    const val MAX_QUERY = 200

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
    )

    data class Msg(val sender: String, val text: String, val atMs: Long)

    /** What the log keeps of [p]: one entry per message, or one alert. JARVIS's own,
     *  ongoing (music, downloads) and group-summary notifications are not events. */
    fun entries(p: Posted): List<LifeEventEntity> {
        if (p.ownApp || p.ongoing || p.summary) return emptyList()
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

    /** Does [e] answer a query for [app] and [from] ("" = any)? The app by its label or
     *  package; the person by the chat or the sender, exactly (DirectMatch.titleMatches). */
    fun matches(e: LifeEventEntity, app: String, from: String): Boolean {
        val a = app.trim()
        if (a.isNotEmpty() && !e.app.equals(a, ignoreCase = true) && !e.pkg.equals(a, ignoreCase = true) &&
            !e.app.contains(a, ignoreCase = true)
        ) return false
        val f = from.trim()
        if (f.isNotEmpty() && !DirectMatch.titleMatches(e.conversation, f) && !DirectMatch.titleMatches(e.sender, f)) {
            return false
        }
        return true
    }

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

    private fun digest(s: String): String =
        MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8))
            .take(16).joinToString("") { "%02x".format(it) }
}

/** The log's effects: its switch, the listener's writes, and the bridge's reads. */
object EventLog {
    private const val TAG = "JarvisEventLog"
    private const val PREFS = "jarvis_event_log"
    private const val KEY_ON = "notifications_on"
    /** Expire and trim every this many writes, not on each one. */
    private const val TIDY_EVERY = 50

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var writes = 0

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Is the notification half on? Off until the user turns it on (Settings ▸ Privacy). */
    fun notificationsOn(ctx: Context): Boolean = prefs(ctx).getBoolean(KEY_ON, false)

    /** Turning it off also forgets what it kept: off means nothing is held. */
    suspend fun setNotificationsOn(ctx: Context, on: Boolean) {
        prefs(ctx).edit().putBoolean(KEY_ON, on).apply()
        if (!on) JarvisLogDatabase.get(ctx).events().clearSource("notification")
    }

    suspend fun count(ctx: Context): Int = JarvisLogDatabase.get(ctx).events().count()

    /** From the listener's thread: parse now (the notification may change), write later. */
    fun onPosted(ctx: Context, sbn: StatusBarNotification) {
        if (!notificationsOn(ctx)) return
        val rows = EventLogPolicy.entries(posted(ctx, sbn))
        if (rows.isEmpty()) return
        append(ctx, rows)
    }

    /** JARVIS's own receipt (a send or a call it made), verified only on its own word. */
    fun receipt(ctx: Context, kind: String, pkg: String, app: String, conversation: String, text: String, verified: Boolean) {
        val now = System.currentTimeMillis()
        append(
            ctx,
            listOf(
                LifeEventEntity(
                    source = "jarvis",
                    kind = kind,
                    pkg = pkg,
                    app = app,
                    conversation = conversation,
                    sender = "",
                    text = text.take(EventLogPolicy.MAX_TEXT),
                    atMs = now,
                    verified = verified,
                    dedupeKey = "jarvis:$now:${text.hashCode()}",
                ),
            ),
        )
    }

    private fun append(ctx: Context, rows: List<LifeEventEntity>) {
        val app = ctx.applicationContext
        scope.launch {
            try {
                val dao = JarvisLogDatabase.get(app).events()
                dao.insert(rows)
                if (++writes % TIDY_EVERY == 1) tidy(dao)
            } catch (e: Exception) {
                Log.w(TAG, "couldn't log an event: ${e.message}")
            }
        }
    }

    private suspend fun tidy(dao: LifeEventDao) {
        dao.expire(System.currentTimeMillis() - EventLogPolicy.KEEP_MS)
        dao.trim(EventLogPolicy.CAP)
    }

    /** Entries since [sinceMs], newest first, for [app] and [from] ("" = any). Expired
     *  entries go first, so a read never returns one older than a week. */
    suspend fun query(ctx: Context, sinceMs: Long, app: String, from: String, limit: Int): JSONArray {
        val dao = JarvisLogDatabase.get(ctx).events()
        tidy(dao)
        val floor = maxOf(sinceMs, System.currentTimeMillis() - EventLogPolicy.KEEP_MS)
        val n = limit.coerceIn(1, EventLogPolicy.MAX_QUERY)
        // Filter after reading: the person match is DirectMatch's, not SQL's LIKE.
        val rows = dao.since(floor, EventLogPolicy.CAP).filter { EventLogPolicy.matches(it, app, from) }.take(n)
        return JSONArray(rows.map(EventLogPolicy::toJson))
    }

    private fun posted(ctx: Context, sbn: StatusBarNotification): EventLogPolicy.Posted {
        val n = sbn.notification
        val extras = n.extras
        val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)
        val pm = ctx.packageManager
        val app = try {
            pm.getApplicationLabel(pm.getApplicationInfo(sbn.packageName, 0)).toString()
        } catch (_: Exception) {
            sbn.packageName
        }
        return EventLogPolicy.Posted(
            pkg = sbn.packageName,
            app = app,
            title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty(),
            conversation = style?.conversationTitle?.toString().orEmpty(),
            group = style?.isGroupConversation == true,
            messages = style?.messages?.map { m ->
                EventLogPolicy.Msg(m.person?.name?.toString().orEmpty(), m.text?.toString().orEmpty(), m.timestamp)
            } ?: emptyList(),
            text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
                ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString().orEmpty(),
            postTime = sbn.postTime,
            ongoing = sbn.isOngoing,
            summary = n.flags and Notification.FLAG_GROUP_SUMMARY != 0,
            ownApp = sbn.packageName == ctx.packageName,
        )
    }
}

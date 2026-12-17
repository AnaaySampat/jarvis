package com.jarvis.phone

import android.Manifest
import android.app.Notification
import android.content.Context
import android.content.pm.PackageManager
import android.provider.CalendarContract
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Insert
import androidx.room.OnConflictStrategy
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

// The entries, the tombstones and the pure rules are in EventLogPolicy.kt (JVM-tested).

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

    @Query("SELECT source, COUNT(*) AS n FROM life_events GROUP BY source")
    abstract suspend fun countBySource(): List<SourceCount>

    @Query("DELETE FROM life_events WHERE id IN (:ids)")
    abstract suspend fun deleteIds(ids: List<Long>): Int

    @Insert
    abstract suspend fun insertForget(row: ForgetEntity): Long

    @Query("SELECT * FROM forgets")
    abstract suspend fun forgets(): List<ForgetEntity>

    @Query("DELETE FROM forgets WHERE toMs < :before")
    abstract suspend fun expireForgets(before: Long): Int
}

data class SourceCount(val source: String, val n: Int)

@Database(entities = [LifeEventEntity::class, DecisionEntity::class, ForgetEntity::class], version = 3, exportSchema = false)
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

        /** v3 adds "forget" tombstones (ForgetEntity); the log and the decisions are kept. */
        val MIGRATION_2_3 = object : Migration(2, 3) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """CREATE TABLE IF NOT EXISTS `forgets` (
                        `id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                        `app` TEXT NOT NULL,
                        `person` TEXT NOT NULL,
                        `about` TEXT NOT NULL,
                        `source` TEXT NOT NULL,
                        `fromMs` INTEGER NOT NULL,
                        `toMs` INTEGER NOT NULL,
                        `createdAtMs` INTEGER NOT NULL
                    )""",
                )
            }
        }

        fun get(context: Context): JarvisLogDatabase = instance ?: synchronized(this) {
            instance ?: Room.databaseBuilder(
                context.applicationContext,
                JarvisLogDatabase::class.java,
                "jarvis_log.db",
            ).addMigrations(MIGRATION_1_2, MIGRATION_2_3).build().also { instance = it }
        }
    }
}

/** The log's effects: its switches, the writers, "forget", and the bridge's reads. */
object EventLog {
    private const val TAG = "JarvisEventLog"
    private const val PREFS = "jarvis_event_log"
    /** Expire and trim every this many writes, not on each one. */
    private const val TIDY_EVERY = 50
    /** A calendar read covers at most this many instances. */
    private const val CALENDAR_MAX = 200

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var writes = 0

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** The pref behind a switch: the notification one keeps its first name. */
    private fun key(switch: String) = if (switch == "notifications") "notifications_on" else "${switch}_on"

    /** Is [switch] ("notifications", "calls", "calendar", "arrivals", "screen") on? Every
     *  one is off until the user turns it on (Settings ▸ Devices ▸ What did I miss). */
    fun isOn(ctx: Context, switch: String): Boolean =
        switch in EventLogPolicy.SOURCE_OF && prefs(ctx).getBoolean(key(switch), false)

    /** Turning a switch off also forgets what it kept: off means nothing is held. */
    suspend fun setOn(ctx: Context, switch: String, on: Boolean) {
        val source = EventLogPolicy.SOURCE_OF[switch] ?: return
        prefs(ctx).edit().putBoolean(key(switch), on).apply()
        if (!on) JarvisLogDatabase.get(ctx).events().clearSource(source)
        if (switch == "arrivals") ArrivalWatcher.rearm(ctx)
    }

    fun notificationsOn(ctx: Context): Boolean = isOn(ctx, "notifications")

    suspend fun setNotificationsOn(ctx: Context, on: Boolean) = setOn(ctx, "notifications", on)

    suspend fun count(ctx: Context): Int = JarvisLogDatabase.get(ctx).events().count()

    /** Every switch with how many entries its source holds now, for the settings. */
    suspend fun state(ctx: Context): JSONObject {
        val counts = JarvisLogDatabase.get(ctx).events().countBySource().associate { it.source to it.n }
        val switches = JSONObject()
        for ((switch, source) in EventLogPolicy.SOURCE_OF) {
            switches.put(switch, JSONObject().put("on", isOn(ctx, switch)).put("count", counts[source] ?: 0))
        }
        return JSONObject()
            .put("switches", switches)
            .put("count", counts.values.sum())
            .put("calendarAccess", calendarAccess(ctx))
            .put("homes", ArrivalWatcher.homeCount(ctx))
    }

    private fun calendarAccess(ctx: Context) =
        ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED

    /** From the listener's thread: parse now (the notification may change), write later. */
    fun onPosted(ctx: Context, sbn: StatusBarNotification) {
        val notifications = isOn(ctx, "notifications")
        val calls = isOn(ctx, "calls")
        if (!notifications && !calls) return
        val rows = EventLogPolicy.entries(posted(ctx, sbn), notifications, calls)
        if (rows.isEmpty()) return
        append(ctx, rows)
    }

    /** Getting home (ArrivalWatcher), while the arrivals switch is on. */
    fun onArrival(ctx: Context) {
        if (!isOn(ctx, "arrivals")) return
        append(ctx, listOf(EventLogPolicy.arrivalEntry(System.currentTimeMillis())))
    }

    /** What "This" read (AssistInbox), while the screen switch is on. */
    fun onScreen(ctx: Context, pkg: String, label: String, text: String) {
        if (!isOn(ctx, "screen")) return
        val row = EventLogPolicy.screenEntry(pkg, label, text, System.currentTimeMillis()) ?: return
        append(ctx, listOf(row))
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
                insert(dao, rows)
                if (++writes % TIDY_EVERY == 1) tidy(dao)
            } catch (e: Exception) {
                Log.w(TAG, "couldn't log an event: ${e.message}")
            }
        }
    }

    /** Insert what no "forget" covers: a forgotten message the app re-posts stays gone. */
    private suspend fun insert(dao: LifeEventDao, rows: List<LifeEventEntity>) {
        val forgets = dao.forgets()
        val keep = if (forgets.isEmpty()) rows else rows.filter { e -> forgets.none { EventLogPolicy.forgotten(it, e) } }
        if (keep.isNotEmpty()) dao.insert(keep)
    }

    private suspend fun tidy(dao: LifeEventDao) {
        val now = System.currentTimeMillis()
        dao.expire(now - EventLogPolicy.KEEP_MS)
        dao.trim(EventLogPolicy.CAP)
        dao.expireForgets(now - EventLogPolicy.KEEP_MS)
    }

    /** Entries since [sinceMs], newest first, for [app] and [from] ("" = any), from
     *  [sources] (entity sources; empty = all). Expired entries go first, so a read never
     *  returns one older than a week; the calendar is read in first while its switch is on. */
    suspend fun query(
        ctx: Context,
        sinceMs: Long,
        app: String,
        from: String,
        limit: Int,
        sources: Set<String> = emptySet(),
    ): JSONArray {
        val dao = JarvisLogDatabase.get(ctx).events()
        tidy(dao)
        val now = System.currentTimeMillis()
        val floor = maxOf(sinceMs, now - EventLogPolicy.KEEP_MS)
        if (sources.isEmpty() || "calendar" in sources) backfillCalendar(ctx, dao, floor, now)
        val n = limit.coerceIn(1, EventLogPolicy.MAX_QUERY)
        // Filter after reading: the person match is DirectMatch's, not SQL's LIKE.
        val rows = dao.since(floor, EventLogPolicy.CAP).filter { EventLogPolicy.matches(it, app, from, sources) }.take(n)
        return JSONArray(rows.map(EventLogPolicy::toJson))
    }

    /** The calendar's events that started between [from] and [to], into the log (each
     *  once: keyed by event and start). Nothing without the switch or the permission. */
    private suspend fun backfillCalendar(ctx: Context, dao: LifeEventDao, from: Long, to: Long) {
        if (!isOn(ctx, "calendar") || !calendarAccess(ctx) || to <= from) return
        val rows = mutableListOf<LifeEventEntity>()
        try {
            CalendarContract.Instances.query(
                ctx.contentResolver,
                arrayOf(
                    CalendarContract.Instances.EVENT_ID,
                    CalendarContract.Instances.TITLE,
                    CalendarContract.Instances.EVENT_LOCATION,
                    CalendarContract.Instances.BEGIN,
                    CalendarContract.Instances.ALL_DAY,
                ),
                from,
                to,
            )?.use { c ->
                while (c.moveToNext() && rows.size < CALENDAR_MAX) {
                    val begin = c.getLong(3)
                    if (begin < from || begin > to) continue
                    EventLogPolicy.calendarEntry(
                        c.getLong(0), c.getString(1).orEmpty(), c.getString(2).orEmpty(), begin, c.getInt(4) == 1,
                    )?.let(rows::add)
                }
            }
        } catch (e: SecurityException) {
            return
        } catch (e: Exception) {
            Log.w(TAG, "couldn't read the calendar: ${e.message}")
            return
        }
        if (rows.isNotEmpty()) insert(dao, rows)
    }

    /**
     * "Forget": delete what matches [app], [person] and [about] over the last [hours]
     * (0 = the whole week the log holds), from [source] ("" = every source), and leave a
     * tombstone so it can't come back. Refuses a forget that names nothing unless [all].
     * Returns {ok, removed} or {ok:false, error}.
     */
    suspend fun forget(ctx: Context, app: String, person: String, about: String, source: String, hours: Int, all: Boolean): JSONObject {
        val now = System.currentTimeMillis()
        val f = EventLogPolicy.forget(app, person, about, source, hours, all, now)
            ?: return JSONObject().put("ok", false).put("error", "nothing_named")
        val dao = JarvisLogDatabase.get(ctx).events()
        val gone = dao.since(0, Int.MAX_VALUE).filter { EventLogPolicy.forgotten(f, it) }.map { it.id }
        var removed = 0
        for (chunk in gone.chunked(500)) removed += dao.deleteIds(chunk)
        dao.insertForget(f)
        return JSONObject().put("ok", true).put("removed", removed)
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
            category = n.category.orEmpty(),
            whenMs = n.`when`,
        )
    }
}

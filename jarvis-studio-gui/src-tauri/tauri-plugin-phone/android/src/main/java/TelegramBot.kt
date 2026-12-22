package com.jarvis.phone

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

/**
 * Telegram on the phone: JARVIS answers the user's own Telegram bot (made with
 * @BotFather; its token is in Android Keystore, SecureSecretStore "telegramToken").
 *
 * The bot is read by HTTPS long-polling (getUpdates), here and not in JS: a hidden
 * WebView is paused about a minute after JARVIS leaves the screen and can't hold the
 * connection. Who counts: a private chat with a Telegram account the user allowed, by
 * its numeric user id (a @username can be given up and claimed by someone else). Groups
 * and channels are ignored. Anyone else who writes gets one fixed answer and is listed
 * in Settings, where the user can allow them — that's how the user's own account is
 * paired, without looking an id up.
 *
 * Nothing is decided here. A command is queued with a `seq` (TelegramQueue, on disk with
 * how far the bot's messages are read); JS polls it (`poll_telegram`,
 * never the event bridge, ARCHITECTURE §5), runs it as an ordinary brain turn limited to
 * FROM_TELEGRAM_TOOLS and sends the answer back with `telegram_reply`. When JS hasn't
 * polled for a while, the phone answers it itself (BackgroundTurn, with Settings ▸
 * "Answer with JARVIS closed" on), or else posts a "tap to run" notification, as
 * WhatsApp's do. A command the phone is answering is hidden from JS's poll.
 *
 * Android stops and freezes a backgrounded app; this listens while the process runs
 * (the wake-word service keeps it running), and a periodic worker restarts it and gives
 * it a turn at least every 15 minutes otherwise. A command still waiting when Android
 * killed the process is queued again; one already handed over isn't run twice, its sender
 * is told.
 */
object TelegramBot {
    private const val TAG = "TelegramBot"
    private const val PREFS = "jarvis_telegram"
    private const val WORK = "jarvis-telegram-listen"
    private const val NOTIFICATION_ID = 7240
    private const val SECRET = "telegramToken"
    private const val API = "https://api.telegram.org/bot"
    private const val STRANGERS_KEPT = 5
    /** How long Telegram holds a getUpdates open when nothing is new. */
    private const val LONG_POLL_S = 50
    /** A message older than this posts no "tap to run" (JS still tells its sender). */
    const val STALE_MS = 10 * 60_000L
    /** JS polls every ~1.5 s while it runs; longer than this and it's paused. */
    private const val JS_ASLEEP_MS = 6_000L
    /** How long JS gets to start up and take what a restart left waiting. */
    private const val JS_START_MS = 10_000L
    /** One message of an answer: Telegram's cap is 4096 characters. */
    private const val PART = 4_000
    /** An answer goes out as at most this many messages. */
    private const val MAX_PARTS = 5
    private const val CUT_NOTE = "\n\n(The answer was too long for Telegram, so I stopped here.)"

    const val START_REPLY =
        "JARVIS here. Send me what you'd say to JARVIS: an alarm, a reminder, a question."

    fun strangerReply(name: String) =
        "This is someone's private JARVIS. If it's yours, open JARVIS on your phone, then " +
            "Settings ▸ Devices ▸ Telegram, and allow “$name”."

    fun restartReply(commands: Int) =
        if (commands == 1) "I restarted before I could answer that. Please send it again."
        else "I restarted before I could answer your last $commands messages. Please send them again."

    data class Update(
        val updateId: Long,
        val chatId: Long,
        val private: Boolean,
        val userId: Long,
        val isBot: Boolean,
        val name: String,
        val text: String,
        val at: Long,
    )

    data class Command(
        val seq: Int,
        val chatId: Long,
        val userId: Long,
        val sender: String,
        val text: String,
        val at: Long,
    )

    data class Stranger(val id: Long, val name: String, val at: Long)

    // ── Pure (JVM-tested) ──

    /** The allow list as typed: Telegram user ids, separated any way. */
    fun parseAllowed(raw: String): List<Long> =
        Regex("""\d{3,15}""").findAll(raw).mapNotNull { it.value.toLongOrNull() }
            .filter { it > 0 }.distinct().take(20).toList()

    /** getUpdates' `result`. An update that isn't a message still counts, to advance
     *  the offset past it. */
    fun parseUpdates(body: String): List<Update> = runCatching {
        val arr = JSONObject(body).optJSONArray("result") ?: return emptyList()
        (0 until arr.length()).mapNotNull { i ->
            val u = arr.optJSONObject(i) ?: return@mapNotNull null
            val id = u.optLong("update_id", -1L).takeIf { it >= 0 } ?: return@mapNotNull null
            val m = u.optJSONObject("message")
            val from = m?.optJSONObject("from")
            val chat = m?.optJSONObject("chat")
            if (m == null || from == null || chat == null) {
                return@mapNotNull Update(id, 0L, false, 0L, false, "", "", 0L)
            }
            val name = listOf(from.optString("first_name"), from.optString("last_name"))
                .filter { it.isNotBlank() }.joinToString(" ")
                .ifBlank { from.optString("username").takeIf { it.isNotBlank() }?.let { "@$it" } ?: "Telegram user" }
            Update(
                id,
                chat.optLong("id"),
                chat.optString("type") == "private",
                from.optLong("id"),
                from.optBoolean("is_bot"),
                name.take(80),
                m.optString("text"),
                m.optLong("date") * 1000L,
            )
        }
    }.getOrDefault(emptyList())

    enum class Kind { RUN, START, STRANGER, SKIP }

    /** What one update is to JARVIS. */
    fun sort(u: Update, allowed: List<Long>): Kind = when {
        // Groups, channels, other bots, edits and service messages.
        !u.private || u.isBot || u.userId <= 0L -> Kind.SKIP
        u.userId !in allowed -> Kind.STRANGER
        u.text.isBlank() -> Kind.SKIP
        u.text.trim().equals("/start", ignoreCase = true) -> Kind.START
        else -> Kind.RUN
    }

    /** The listener's word for an HTTP status, as Check my setup reads it. */
    fun stateFor(code: Int): String = when (code) {
        200 -> "ok"
        401, 404 -> "unauthorized"
        409 -> "conflict"
        else -> "offline"
    }

    /** The bot a token belongs to: the digits before its ":". "" when it isn't a token. */
    fun botId(token: String): String = Regex("""^(\d+):""").find(token.trim())?.groupValues?.get(1).orEmpty()

    /** An answer as the messages that carry it, in order, each cut at a line or a space where
     *  it has one. Past [MAX_PARTS] the last one says that it stops short. */
    fun parts(text: String): List<String> {
        val out = mutableListOf<String>()
        var rest = text.trim()
        while (rest.length > PART && out.size < MAX_PARTS - 1) {
            val at = cutAt(rest, PART)
            out += rest.take(at).trimEnd()
            rest = rest.drop(at).trimStart()
        }
        if (rest.length > PART) rest = rest.take(cutAt(rest, PART - CUT_NOTE.length)).trimEnd() + CUT_NOTE
        return if (rest.isEmpty()) out else out + rest
    }

    /** Where to cut [s], at most [max] in: after its last line or word, unless that would
     *  leave a short piece, and never inside a surrogate pair (an emoji). */
    private fun cutAt(s: String, max: Int): Int {
        for (c in charArrayOf('\n', ' ')) s.lastIndexOf(c, max).takeIf { it > max / 2 }?.let { return it }
        return if (s[max - 1].isHighSurrogate()) max - 1 else max
    }

    /** Send [text] to [who] with [post], a message at a time, stopping at the first one
     *  Telegram doesn't take. True only when it took them all. */
    fun deliver(who: String, text: String, post: (String) -> Boolean): Pair<Boolean, String> {
        val parts = parts(text)
        val sent = parts.takeWhile(post).size
        return when (sent) {
            parts.size -> true to "Answered $who on Telegram."
            0 -> false to "Telegram didn't take the answer to $who."
            else -> false to "Telegram took only $sent of the ${parts.size} messages of the answer to $who."
        }
    }

    // ── State ──

    @Volatile private var loaded = false
    @Volatile private var on = false
    @Volatile private var allowed: List<Long> = emptyList()
    /** Memory and Keystore only. */
    @Volatile private var token = ""
    /** "" (off, or no answer yet), ok, unauthorized, conflict, offline, no_token. */
    @Volatile var state = ""
        private set
    /** The bot's @username, once Telegram said it. */
    @Volatile var bot = ""
        private set
    /** The commands waiting, under this object's lock; made with the first Context. */
    private var queue: TelegramQueue? = null
    val seq: Int get() = synchronized(this) { queue?.seq ?: 0 }
    /** When this process started: `seq` restarts with it (like WhatsAppInbox). */
    val boot: Long = System.currentTimeMillis()
    private val strangers = ArrayDeque<Stranger>()
    /** Strangers already told, this process: one answer each. */
    private val told = HashSet<Long>()
    @Volatile private var lastPoll = 0L
    /** Bumped on every restart, so an older listener stops at its next turn. */
    @Volatile private var generation = 0
    @Volatile private var conn: HttpURLConnection? = null
    private var loop: Job? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private class Prefs(private val p: SharedPreferences) : TelegramQueue.Disk {
        override val botId get() = p.getString("botId", "").orEmpty()
        override val offset get() = p.getLong("offset", 0L)
        override val queue get() = p.getString("queue", "").orEmpty()
        // commit, not apply: the caller acts on it being on disk.
        override fun save(botId: String, offset: Long, queue: String): Boolean =
            p.edit().putString("botId", botId).putLong("offset", offset).putString("queue", queue).commit()
    }

    private fun queueOf(ctx: Context): TelegramQueue =
        queue ?: TelegramQueue(Prefs(prefs(ctx.applicationContext))).also { queue = it }

    /** The current bot's commands, held to the allow list as it is now. What a restart left
     *  waiting is there for JS at once, and for the phone if JS doesn't come for it. */
    private fun openLocked(ctx: Context) {
        if (!on) return
        val q = queueOf(ctx)
        q.allow(allowed)
        val back = q.open(botId(token), allowed)
        if (back.isEmpty()) return
        scope.launch {
            delay(JS_START_MS)
            route(ctx, back)
        }
    }

    private fun readToken(ctx: Context): String =
        runCatching { SecureSecretStore(ctx.applicationContext).get(SECRET) }.getOrNull()?.trim().orEmpty()

    /** `telegram_config`: JS keeps this in step with Settings; the token is read from
     *  Keystore here, after JS saved it there. */
    fun configure(ctx: Context, enable: Boolean, allowedRaw: String) {
        val app = ctx.applicationContext
        prefs(app).edit().putBoolean("on", enable).putString("allowed", allowedRaw).apply()
        val tok = readToken(app)
        synchronized(this) {
            val restart = !loaded || tok != token || enable != on || loop?.isActive != true
            on = enable
            allowed = parseAllowed(allowedRaw)
            token = tok
            loaded = true
            if (!enable) {
                queueOf(app).clear()
                strangers.clear()
            }
            openLocked(app)
            strangers.removeAll { it.id in allowed }
            if (restart) restartLocked(app)
        }
        schedule(app)
    }

    /** Start listening if it should be and isn't (app start, the periodic worker). */
    fun ensure(ctx: Context) {
        val app = ctx.applicationContext
        synchronized(this) {
            if (!loaded) {
                val p = prefs(app)
                on = p.getBoolean("on", false)
                allowed = parseAllowed(p.getString("allowed", "").orEmpty())
                token = if (on) readToken(app) else ""
                loaded = true
                openLocked(app)
            }
            if (on && loop?.isActive != true) restartLocked(app)
        }
    }

    private fun restartLocked(ctx: Context) {
        generation += 1
        loop?.cancel()
        loop = null
        conn?.disconnect()
        bot = ""
        when {
            !on -> state = ""
            token.isBlank() -> state = "no_token"
            else -> {
                state = ""
                val gen = generation
                val tok = token
                loop = scope.launch { listen(ctx, tok, gen) }
            }
        }
    }

    /** The periodic worker, while there's a bot to listen to. */
    private fun schedule(ctx: Context) {
        val wm = WorkManager.getInstance(ctx)
        if (!on || token.isBlank()) {
            wm.cancelUniqueWork(WORK)
            return
        }
        wm.enqueueUniquePeriodicWork(
            WORK,
            ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<TelegramWorker>(15, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build(),
        )
    }

    private suspend fun listen(ctx: Context, tok: String, gen: Int) {
        var backoff = 2_000L
        if (bot.isEmpty()) {
            call(tok, "getMe", null, 15_000, gen)?.takeIf { it.first == 200 }?.let { (_, body) ->
                bot = runCatching { JSONObject(body).optJSONObject("result")?.optString("username") }
                    .getOrNull().orEmpty()
            }
        }
        while (gen == generation) {
            tellInterrupted(ctx, tok, gen)
            val offset = synchronized(this) { queueOf(ctx).offset }
            val body = JSONObject()
                .put("timeout", LONG_POLL_S)
                .put("offset", offset)
                .put("allowed_updates", JSONArray().put("message"))
            val res = call(tok, "getUpdates", body, (LONG_POLL_S + 15) * 1_000, gen)
            if (gen != generation) return
            state = stateFor(res?.first ?: 0)
            when (state) {
                "ok" -> {
                    backoff = 2_000L
                    take(ctx, tok, gen, parseUpdates(res?.second.orEmpty()))
                }
                // Nothing changes until the token does (configure restarts it).
                "unauthorized" -> {
                    Log.w(TAG, "Telegram refused the bot token")
                    return
                }
                // Another program reads this bot: wait for it to stop.
                "conflict" -> delay(30_000L)
                else -> {
                    delay(backoff)
                    backoff = (backoff * 2).coerceAtMost(300_000L)
                }
            }
        }
    }

    private fun take(ctx: Context, tok: String, gen: Int, updates: List<Update>) {
        if (updates.isEmpty()) return
        // Past these, so Telegram drops them; a crash before this re-delivers them.
        val fresh = synchronized(this) {
            if (gen != generation) return // the bot was changed meanwhile: these may be the old one's
            queueOf(ctx).add(updates.filter { sort(it, allowed) == Kind.RUN }, updates.maxOf { it.updateId } + 1)
        }
        for (u in updates) {
            when (sort(u, allowed)) {
                Kind.START -> send(tok, u.chatId, START_REPLY)
                Kind.STRANGER -> {
                    synchronized(this) {
                        strangers.removeAll { it.id == u.userId }
                        strangers.addFirst(Stranger(u.userId, u.name, u.at))
                        while (strangers.size > STRANGERS_KEPT) strangers.removeLast()
                    }
                    if (synchronized(this) { told.add(u.userId) }) send(tok, u.chatId, strangerReply(u.name))
                }
                Kind.RUN, Kind.SKIP -> Unit
            }
        }
        if (fresh.isEmpty()) return
        Log.i(TAG, "${fresh.size} command(s)")
        route(ctx, fresh)
    }

    /** Commands just queued: JS's while it's awake, else the phone's own or a notice's. */
    private fun route(ctx: Context, commands: List<Command>) {
        if (SystemClock.elapsedRealtime() - lastPoll <= JS_ASLEEP_MS) return
        var noticed: Command? = null
        for (c in commands) {
            if (synchronized(this) { queue?.waiting(c.seq) } != true) continue
            val age = System.currentTimeMillis() - c.at
            val action = BackgroundTurn.claim(ctx, "telegram", SystemClock.elapsedRealtime() - lastPoll, age)
            if (action == "answer" && claim(c.seq)) {
                val app = ctx.applicationContext
                BackgroundTurn.answer(
                    app, "telegram", "${c.chatId}:${c.at}:${c.seq}:$boot", c.sender, c.text,
                    send = { text -> reply(c.seq, text) },
                    fallback = { unclaim(c.seq)?.takeIf { System.currentTimeMillis() - it.at <= STALE_MS }?.let { notice(app, it) } },
                )
            } else if (action != "stale" && age <= STALE_MS) {
                noticed = c
            }
        }
        noticed?.let { notice(ctx, it) }
    }

    /** Take [cmdSeq] for a native answer, only while JS is still asleep (under the same
     *  lock as its poll's view of the queue), so JS and the phone never both answer. */
    private fun claim(cmdSeq: Int): Boolean = synchronized(this) {
        if (SystemClock.elapsedRealtime() - lastPoll <= JS_ASLEEP_MS) return false
        queue?.claim(cmdSeq) == true
    }

    /** The phone couldn't answer it: back to JS. Null when it's gone. */
    private fun unclaim(cmdSeq: Int): Command? = synchronized(this) { queue?.unclaim(cmdSeq) }

    /** The next command after [since], given to JS once, and who asked to be let in
     *  (`poll_telegram`). Polling is also how JS says it's awake. */
    fun poll(since: Int): Pair<List<Command>, List<Stranger>> {
        lastPoll = SystemClock.elapsedRealtime()
        return synchronized(this) { queue?.poll(since).orEmpty() to strangers.toList() }
    }

    /** JARVIS isn't running its brain right now: say a command is waiting. */
    private fun notice(ctx: Context, c: Command) {
        val open = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        } ?: return
        val pi = PendingIntent.getActivity(
            ctx, NOTIFICATION_ID, open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Telegram for JARVIS from ${c.sender}")
            .setContentText("“${c.text.take(120)}” — tap and JARVIS answers it.")
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        try {
            NotificationManagerCompat.from(ctx).notify(NOTIFICATION_ID, n)
        } catch (ex: SecurityException) {
            Log.w(TAG, "notification not permitted: ${ex.message}")
        }
    }

    // ── The answer ──

    /** Send [text] to command [cmdSeq]'s chat. Blocks on the network: call it off the
     *  main thread. A blank [text] drops the command unanswered. */
    fun reply(cmdSeq: Int, text: String): Pair<Boolean, String> {
        val c = synchronized(this) { queue?.remove(cmdSeq) }
            ?: return false to "That Telegram message isn't waiting any more."
        val tok = token
        val said = when {
            text.isBlank() -> true to "Left unanswered."
            tok.isBlank() -> false to "Telegram has no bot token, so I couldn't answer there."
            else -> deliver(c.sender, text) { send(tok, c.chatId, it) == 200 }
        }
        // Only now: killed in the middle of sending, its sender still hears of the restart.
        synchronized(this) { queue?.settle() }
        return said
    }

    /** Commands handed over before a restart won't be run again: say so, once a chat. */
    private fun tellInterrupted(ctx: Context, tok: String, gen: Int) {
        val chats = synchronized(this) { queueOf(ctx).interrupted }.groupBy { it.chatId }
        for ((chatId, commands) in chats) {
            // Told, or it can't be (the chat is gone, the bot blocked). Else at the next turn.
            if (send(tok, chatId, restartReply(commands.size)) !in setOf(200, 400, 403)) continue
            synchronized(this) { if (gen == generation) queueOf(ctx).told(chatId) }
        }
    }

    /** One message of at most 4096 characters; Telegram's HTTP status, or null offline. */
    private fun send(tok: String, chatId: Long, text: String): Int? =
        call(tok, "sendMessage", JSONObject().put("chat_id", chatId).put("text", text), 20_000, null)?.first

    /** One Bot API call: (status, body), or null when the network failed. [gen] marks a
     *  listener's own call, which a restart cuts off. */
    private fun call(tok: String, method: String, body: JSONObject?, readMs: Int, gen: Int?): Pair<Int, String>? {
        val c = try {
            (URL(LabNet.url("$API$tok/$method")).openConnection() as HttpURLConnection).apply {
                requestMethod = if (body == null) "GET" else "POST"
                connectTimeout = 15_000
                readTimeout = readMs
                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                }
            }
        } catch (e: IOException) {
            return null
        }
        if (gen != null) conn = c
        return try {
            if (body != null) c.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val code = c.responseCode
            val text = (if (code in 200..299) c.inputStream else c.errorStream)
                ?.bufferedReader()?.use { it.readText() }.orEmpty()
            code to text
        } catch (e: IOException) {
            // Never log the URL: it carries the token.
            Log.d(TAG, "$method: network ${e.javaClass.simpleName}")
            null
        } finally {
            c.disconnect()
            if (gen != null && conn === c) conn = null
        }
    }

    fun toJson(list: List<Command>): JSONArray = JSONArray(list.map { c ->
        JSONObject().put("seq", c.seq).put("sender", c.sender).put("userId", c.userId)
            .put("text", c.text).put("at", c.at)
    })

    fun strangersJson(list: List<Stranger>): JSONArray = JSONArray(list.map { s ->
        JSONObject().put("id", s.id).put("name", s.name).put("at", s.at)
    })
}

/** Restarts [TelegramBot]'s listener if Android stopped it, and keeps the app running
 *  long enough for it to collect what's waiting. */
class TelegramWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        TelegramBot.ensure(applicationContext)
        delay(30_000L)
        return Result.success()
    }
}

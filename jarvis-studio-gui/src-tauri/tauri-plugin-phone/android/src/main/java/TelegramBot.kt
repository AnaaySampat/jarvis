package com.jarvis.phone

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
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
 * Nothing is decided here. A command is queued with a `seq`; JS polls it (`poll_telegram`,
 * never the event bridge, ARCHITECTURE §5), runs it as an ordinary brain turn limited to
 * FROM_TELEGRAM_TOOLS and sends the answer back with `telegram_reply`. When JS hasn't
 * polled for a while, the phone answers it itself (BackgroundTurn, with Settings ▸
 * "Answer with JARVIS closed" on), or else posts a "tap to run" notification, as
 * WhatsApp's do. A command the phone is answering is hidden from JS's poll.
 *
 * Android stops and freezes a backgrounded app; this listens while the process runs
 * (the wake-word service keeps it running), and a periodic worker restarts it and gives
 * it a turn at least every 15 minutes otherwise.
 */
object TelegramBot {
    private const val TAG = "TelegramBot"
    private const val PREFS = "jarvis_telegram"
    private const val WORK = "jarvis-telegram-listen"
    private const val NOTIFICATION_ID = 7240
    private const val SECRET = "telegramToken"
    private const val API = "https://api.telegram.org/bot"
    private const val KEPT = 20
    private const val STRANGERS_KEPT = 5
    /** How long Telegram holds a getUpdates open when nothing is new. */
    private const val LONG_POLL_S = 50
    /** A message older than this posts no "tap to run" (JS still tells its sender). */
    const val STALE_MS = 10 * 60_000L
    /** JS polls every ~1.5 s while it runs; longer than this and it's paused. */
    private const val JS_ASLEEP_MS = 6_000L
    /** Telegram's cap is 4096 characters a message. */
    private const val MAX_TEXT = 4_000

    const val START_REPLY =
        "JARVIS here. Send me what you'd say to JARVIS: an alarm, a reminder, a question."

    fun strangerReply(name: String) =
        "This is someone's private JARVIS. If it's yours, open JARVIS on your phone, then " +
            "Settings ▸ Devices ▸ Telegram, and allow “$name”."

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

    fun clip(text: String) = text.trim().take(MAX_TEXT)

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
    @Volatile var seq = 0
        private set
    /** When this process started: `seq` restarts with it (like WhatsAppInbox). */
    val boot: Long = System.currentTimeMillis()
    private val queue = ArrayDeque<Command>()
    /** Commands the phone is answering natively (BackgroundTurn): not for JS's poll. */
    private val claimed = HashSet<Int>()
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
                queue.clear()
                strangers.clear()
            }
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
            val offset = prefs(ctx).getLong("offset", 0L)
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
                    take(ctx, tok, parseUpdates(res?.second.orEmpty()))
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

    private fun take(ctx: Context, tok: String, updates: List<Update>) {
        if (updates.isEmpty()) return
        val fresh = mutableListOf<Command>()
        for (u in updates) {
            when (sort(u, allowed)) {
                Kind.RUN -> synchronized(this) {
                    seq += 1
                    val c = Command(seq, u.chatId, u.userId, u.name, clip(u.text), u.at)
                    queue.addLast(c)
                    while (queue.size > KEPT) claimed.remove(queue.removeFirst().seq)
                    fresh += c
                }
                Kind.START -> send(tok, u.chatId, START_REPLY)
                Kind.STRANGER -> {
                    synchronized(this) {
                        strangers.removeAll { it.id == u.userId }
                        strangers.addFirst(Stranger(u.userId, u.name, u.at))
                        while (strangers.size > STRANGERS_KEPT) strangers.removeLast()
                    }
                    if (synchronized(this) { told.add(u.userId) }) send(tok, u.chatId, strangerReply(u.name))
                }
                Kind.SKIP -> Unit
            }
        }
        // Past these, so Telegram drops them; a crash before this re-delivers them.
        prefs(ctx).edit().putLong("offset", updates.maxOf { it.updateId } + 1).apply()
        if (fresh.isEmpty()) return
        Log.i(TAG, "${fresh.size} command(s)")
        if (SystemClock.elapsedRealtime() - lastPoll <= JS_ASLEEP_MS) return
        var noticed: Command? = null
        for (c in fresh) {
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
        if (queue.none { it.seq == cmdSeq }) return false
        claimed.add(cmdSeq)
    }

    /** The phone couldn't answer it: back to JS, queued again under a new `seq` (JS may
     *  have moved its cursor past the old one meanwhile). Null when it's gone. */
    private fun unclaim(cmdSeq: Int): Command? = synchronized(this) {
        claimed.remove(cmdSeq)
        val c = queue.firstOrNull { it.seq == cmdSeq } ?: return null
        queue.removeAll { it.seq == cmdSeq }
        seq += 1
        c.copy(seq = seq).also { queue.addLast(it) }
    }

    /** Commands after [since], and who asked to be let in (`poll_telegram`). Polling is
     *  also how JS says it's awake. */
    fun poll(since: Int): Pair<List<Command>, List<Stranger>> {
        lastPoll = SystemClock.elapsedRealtime()
        return synchronized(this) { queue.filter { it.seq > since && it.seq !in claimed } to strangers.toList() }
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
        val c = synchronized(this) {
            claimed.remove(cmdSeq)
            queue.firstOrNull { it.seq == cmdSeq }?.also { found -> queue.removeAll { it.seq == found.seq } }
        } ?: return false to "That Telegram message isn't waiting any more."
        if (text.isBlank()) return true to "Left unanswered."
        val tok = token
        if (tok.isBlank()) return false to "Telegram has no bot token, so I couldn't answer there."
        return if (send(tok, c.chatId, text)) true to "Answered ${c.sender} on Telegram."
        else false to "Telegram didn't take the answer to ${c.sender}."
    }

    private fun send(tok: String, chatId: Long, text: String): Boolean {
        val body = JSONObject().put("chat_id", chatId).put("text", clip(text))
        return call(tok, "sendMessage", body, 20_000, null)?.first == 200
    }

    /** One Bot API call: (status, body), or null when the network failed. [gen] marks a
     *  listener's own call, which a restart cuts off. */
    private fun call(tok: String, method: String, body: JSONObject?, readMs: Int, gen: Int?): Pair<Int, String>? {
        val c = try {
            (URL("$API$tok/$method").openConnection() as HttpURLConnection).apply {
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

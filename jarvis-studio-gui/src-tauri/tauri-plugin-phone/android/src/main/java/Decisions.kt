package com.jarvis.phone

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.PrimaryKey
import androidx.room.Query
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/**
 * The native decision object (MASTERPLAN F4, the approval router): one row per pending
 * yes, answered from whichever surface the user is on, first answer wins.
 *
 * Its first use is the message and call approval (idea 6's first step). JS opens a
 * decision with exactly the person, number and text the user is asked about; native
 * posts a Send / Cancel notification beside the in-app card. Both answer the SAME row,
 * by compare-and-set, so the second answer is refused. Approving runs exactly the
 * approved comm action here, natively (DirectActions.comm), and its own return value is
 * the result: nothing is reported sent that the action didn't say went.
 *
 * The notification's buttons open [DecisionActivity], and Android unlocks the phone
 * before it starts an activity from the lock screen (plus setAuthenticationRequired on
 * Android 12+, and a keyguard check here): a send needs the phone in hand (SECURITY M2).
 * The WebView can't press them. Locked, the notification shows only "JARVIS needs your
 * OK", never the person or the words.
 *
 * A "which one?" is a decision too (kind "question"): "message Priya" with a Priya Shah and
 * a Priya Mehta saved asks "Which Priya?" on the in-app card and on a notification with one
 * button per person, first answer wins. A pick only names someone; nothing is sent by it.
 * While the app's turn is still waiting, the turn takes the pick and goes on to the usual
 * Send / Cancel. Once the turn has given up (JS answers "park"), a pick on the notification
 * carries the job on natively: native looks up exactly the person picked and opens the
 * Send / Cancel decision for the same words, so the job is parked, never dropped.
 *
 * An unanswered decision is parked, not denied: when the in-app card gives up (90 s), the
 * turn ends "unanswered" and the notification stays answerable for [DecisionCore.PARK_MS]
 * (2 h, a default set on 13 Dec 2026 that the developer hasn't confirmed yet, so a stale "running late" isn't sent
 * hours later). A late Send runs the send with the WebView asleep, posts its result, and
 * JS takes it on its next look (`decision_take`, polled, §5).
 *
 * A message's words can be changed before the yes (Edit): on the in-app card, or typed
 * into the notification's Edit box (unlock required). The edit is a compare-and-set on the
 * open row, so a Send that already landed sends what it was shown, and an edit only ever
 * changes words; it never sends by itself.
 *
 * A phone task (OperatorCore) asks through here too, since JARVIS's own screen is behind
 * the app it drives: a question with a button per option (kind "question", the task waits
 * up to [DecisionCore.TASK_WAIT_MS]), and the OK for one R2 step it wasn't approved for up
 * front (kind "step", Allow / Cancel). A step's OK runs nothing here: the task runs the
 * step. Unanswered, both are withdrawn when the task stops waiting.
 */
@Entity(tableName = "decisions")
data class DecisionEntity(
    @PrimaryKey val id: String,
    /** "message", "call" or "question" (which contact). */
    val kind: String,
    /** What the card asks: "Send to Priya Shah (+91…) on WhatsApp?". */
    val title: String,
    /** The words to send, or "Voice call" / "Video call". */
    val body: String,
    /** The comm_action arguments the user approves, exactly (CommActionArgs). */
    val payloadJson: String,
    /** open → approved → done | failed | unverified (it ran, and may have worked);
     *  open → declined | expired; a question: open → answered (the name picked is
     *  [resultSummary]) | declined | expired. */
    val state: String,
    /** "app" (the in-app card, via the WebView), "list" (the app's Waiting list) or
     *  "notification" (native, unlocked). */
    val answeredBy: String,
    val createdAtMs: Long,
    val expiresAtMs: Long,
    val answeredAtMs: Long,
    val resultOk: Boolean,
    val resultSummary: String,
    /** A finished decision JS hasn't been handed yet (decision_take). */
    val reported: Boolean,
)

@Dao
abstract class DecisionDao {
    @Insert
    abstract suspend fun insert(row: DecisionEntity)

    @Query("SELECT * FROM decisions WHERE id = :id")
    abstract suspend fun get(id: String): DecisionEntity?

    /** The compare-and-set every answer goes through: only an open, unexpired row moves. */
    @Query(
        "UPDATE decisions SET state = :state, answeredBy = :who, answeredAtMs = :now " +
            "WHERE id = :id AND state = 'open' AND expiresAtMs > :now",
    )
    abstract suspend fun answer(id: String, state: String, who: String, now: Long): Int

    /** [answer]'s yes from a screen that said what it showed: it lands only while the row
     *  still holds exactly what was compared with that ([body] and [payload]), so an Edit in
     *  between leaves the row open. */
    @Query(
        "UPDATE decisions SET state = 'approved', answeredBy = :who, answeredAtMs = :now " +
            "WHERE id = :id AND state = 'open' AND expiresAtMs > :now AND body = :body AND payloadJson = :payload",
    )
    abstract suspend fun approveShown(id: String, body: String, payload: String, who: String, now: Long): Int

    /** A question's compare-and-set: the pick and the name it picked land together. */
    @Query(
        "UPDATE decisions SET state = 'answered', answeredBy = :who, answeredAtMs = :now, resultOk = 1, resultSummary = :choice " +
            "WHERE id = :id AND kind = 'question' AND state = 'open' AND expiresAtMs > :now",
    )
    abstract suspend fun pick(id: String, choice: String, who: String, now: Long): Int

    /** The app's turn gave up on an open question: a later pick carries the job on natively. */
    @Query("UPDATE decisions SET payloadJson = :payload WHERE id = :id AND kind = 'question' AND state = 'open'")
    abstract suspend fun park(id: String, payload: String): Int

    /** Edit's compare-and-set: only an open, unexpired message changes its words. */
    @Query(
        "UPDATE decisions SET body = :body, payloadJson = :payload " +
            "WHERE id = :id AND kind = 'message' AND state = 'open' AND expiresAtMs > :now",
    )
    abstract suspend fun edit(id: String, body: String, payload: String, now: Long): Int

    /** A phone task stopped waiting: an open question or step OK it asked is withdrawn. */
    @Query("UPDATE decisions SET state = 'expired', answeredBy = 'withdrawn', answeredAtMs = :now WHERE id = :id AND state = 'open'")
    abstract suspend fun withdraw(id: String, now: Long): Int

    @Query("UPDATE decisions SET state = :state, resultOk = :ok, resultSummary = :summary WHERE id = :id AND state = 'approved'")
    abstract suspend fun finish(id: String, state: String, ok: Boolean, summary: String): Int

    @Query("UPDATE decisions SET state = 'expired' WHERE state = 'open' AND expiresAtMs <= :now")
    abstract suspend fun expire(now: Long): Int

    /** What still waits for an answer, newest first (decision_list). */
    @Query("SELECT * FROM decisions WHERE state = 'open' AND expiresAtMs > :now ORDER BY createdAtMs DESC")
    abstract suspend fun waiting(now: Long): List<DecisionEntity>

    @Query("SELECT * FROM decisions WHERE state = 'open' AND expiresAtMs <= :now")
    abstract suspend fun expiring(now: Long): List<DecisionEntity>

    @Query("SELECT * FROM decisions WHERE reported = 0 AND state IN (${DecisionCore.ENDED_SQL}) AND answeredBy != 'app'")
    abstract suspend fun unreported(): List<DecisionEntity>

    @Query("UPDATE decisions SET reported = 1 WHERE id IN (:ids)")
    abstract suspend fun markReported(ids: List<String>): Int

    @Query("DELETE FROM decisions WHERE createdAtMs < :before")
    abstract suspend fun prune(before: Long): Int
}

/** The decision's rules, pure so the JVM tests can hold them. */
object DecisionCore {
    /** How long a parked decision stays answerable (a default set 13 Dec 2026, not yet
     *  confirmed by the developer; the lock-screen wording below is the same). */
    const val PARK_MS = 2L * 60 * 60 * 1000
    /** Finished rows are kept this long, for a late look from JS, then deleted. */
    const val KEEP_MS = 7L * 24 * 60 * 60 * 1000
    val KINDS = setOf("message", "call", "question", "step", "device")
    /** How long a phone task waits on a question or a step's OK before it stops there. */
    const val TASK_WAIT_MS = 2L * 60 * 1000
    /** The longest message an Edit may leave. */
    const val MAX_EDIT = 2_000
    /** A cross-device act (devices-v1, MASTERPLAN idea 12): a link or file handed to the PC, a
     *  cast to a TV, an MCP or plan step. Nothing runs natively: the approval is recorded and
     *  the app's own turn, which is waiting on it, carries it out. So it is never parked: it
     *  is answerable only while that turn waits. */
    const val DEVICE_MS = 5L * 60 * 1000
    val DEVICE_TARGETS = setOf("pc", "tv", "phone", "mcp")
    val ANSWERS = mapOf("send" to "approved", "cancel" to "declined")
    val TERMINAL = setOf("done", "failed", "unverified", "declined", "expired", "answered")
    /** The ends JS is handed (`decision_take`): all of [TERMINAL] but a question's pick. */
    const val ENDED_SQL = "'done','failed','unverified','declined','expired'"
    /** The most people one question offers (Rust `contacts::MAX_OPTIONS`). */
    const val MAX_OPTIONS = 5
    /** Android shows at most three buttons on a notification. */
    const val MAX_BUTTONS = 3
    private val PICK = Regex("^pick:(\\d{1,2})$")

    /** A new open row, or null when [kind] or the payload can't be a decision. */
    fun open(id: String, kind: String, title: String, body: String, payload: JSONObject, now: Long, ttlMs: Long = PARK_MS): DecisionEntity? {
        if (kind !in KINDS || title.isBlank()) return null
        if (kind == "question") return question(id, title, body, payload, now)?.copy(expiresAtMs = now + ttlMs)
        // The payload must be exactly the action the card names: a message carries its words,
        // or a file JARVIS made (sent as a WhatsApp attachment, with or without words).
        if (payload.optString("action") != kind) return null
        if (kind == "message" && payload.optString("text").isBlank() && !attachesFile(payload)) return null
        // A phone task's step: what it would do, said in the body; it runs nothing itself.
        if (kind == "step" && body.isBlank()) return null
        if (kind == "device" && (payload.optString("target") !in DEVICE_TARGETS || payload.optString("act").isBlank())) return null
        return DecisionEntity(
            id = id,
            kind = kind,
            title = title.trim().take(300),
            body = body.trim().take(2_000),
            payloadJson = payload.toString(),
            state = "open",
            answeredBy = "",
            createdAtMs = now,
            expiresAtMs = now + if (kind == "device") DEVICE_MS else PARK_MS,
            answeredAtMs = 0,
            resultOk = false,
            resultSummary = "",
            reported = false,
        ).let { if (kind == "step") it.copy(expiresAtMs = now + ttlMs) else it }
    }

    /** A "which one?": 2 to [MAX_OPTIONS] different people, and at most a job it holds. */
    private fun question(id: String, title: String, body: String, payload: JSONObject, now: Long): DecisionEntity? {
        if (payload.optString("action") != "question") return null
        val opts = options(payload)
        if (opts.size < 2 || opts.size > MAX_OPTIONS || opts.toSet().size != opts.size) return null
        // What a late pick carries on: only a job native can finish by itself, exactly.
        payload.optJSONObject("then")?.let { if (!chainable(it)) payload.remove("then") }
        payload.remove("parked")
        return DecisionEntity(
            id = id,
            kind = "question",
            title = title.trim().take(300),
            body = body.trim().take(2_000),
            payloadJson = payload.toString(),
            state = "open",
            answeredBy = "",
            createdAtMs = now,
            expiresAtMs = now + PARK_MS,
            answeredAtMs = 0,
            resultOk = false,
            resultSummary = "",
            reported = false,
        )
    }

    /** A question's people, as saved; blanks dropped. */
    fun options(payload: JSONObject): List<String> {
        val arr = payload.optJSONArray("options") ?: return emptyList()
        return (0 until arr.length()).map { arr.optString(it).trim() }.filter { it.isNotEmpty() }
    }

    /**
     * A job a late pick may carry on with no app to ask: a WhatsApp message with words (no
     * file: a file is written only for a send already approved), or a phone or WhatsApp
     * call. These are what native can look up by itself (DirectActions.quietResolve).
     */
    fun chainable(then: JSONObject): Boolean = when (then.optString("action")) {
        "message" -> then.optString("app") == "whatsapp" && then.optString("text").isNotBlank() && then.optString("file").isBlank()
        "call" -> then.optString("app") in setOf("phone", "whatsapp")
        else -> false
    }

    /** The answer a question takes: "pick:N" names the Nth person (0-based), or "cancel". */
    fun isAnswer(answer: String): Boolean = answer in ANSWERS || PICK.matches(answer)

    /** The person "pick:N" names on [d], or null when it names nobody there. */
    fun picked(d: DecisionEntity, answer: String): String? {
        val n = PICK.matchEntire(answer)?.groupValues?.get(1)?.toIntOrNull() ?: return null
        return options(runCatching { JSONObject(d.payloadJson) }.getOrDefault(JSONObject())).getOrNull(n)
    }

    /** The notification's buttons for a question: one per person when they fit (with
     *  Cancel when there's room), none when they don't (open JARVIS to choose). */
    fun questionButtons(options: List<String>): List<Pair<String, String>> {
        if (options.size > MAX_BUTTONS) return emptyList()
        val picks = options.mapIndexed { i, name -> name to "pick:$i" }
        return if (picks.size < MAX_BUTTONS) picks + ("Cancel" to "cancel") else picks
    }

    /**
     * The Send / Cancel decision a late pick opens: exactly the card comms.ts would have
     * shown for [who] (a found contact: name, number, route, app), or null when [then]
     * isn't a job native carries on. Kind, title, body, payload.
     */
    fun chained(then: JSONObject, who: JSONObject, query: String): List<Any>? {
        if (!chainable(then)) return null
        val name = who.optString("name")
        if (name.isBlank()) return null
        val number = who.optString("number")
        val app = who.optString("app").ifBlank { then.optString("app") }
        val label = if (number.isNotBlank() && number != name) "$name ($number)" else name
        val calling = then.optString("action") == "call"
        val where = if (calling && app == "phone") "" else " on ${if (app == "whatsapp") "WhatsApp" else app}"
        val video = calling && app == "whatsapp" && then.optBoolean("video")
        val text = then.optString("text").trim()
        val payload = JSONObject()
            .put("action", if (calling) "call" else "message")
            .put("to", query)
            .put("name", name)
            .put("number", number)
            .put("route", who.optString("route"))
            .put("app", app)
            .put("text", if (calling) "" else text)
            .put("video", video)
        val title = if (calling) "${if (video) "Video call" else "Call"} $label$where?" else "Send to $label$where?"
        val body = if (calling) (if (video) "Video call" else "Voice call") else text
        return listOf(if (calling) "call" else "message", title, body, payload)
    }

    /** What the lock screen shows for a question: never the names. */
    const val LOCKED_QUESTION = "JARVIS has a question for you"

    /** A message that hands a file to WhatsApp instead of sending words: the user still taps
     *  Send in WhatsApp, so its outcome is "attached", never "sent". */
    fun attachesFile(payload: JSONObject): Boolean =
        payload.optString("action") == "message" && payload.optString("file").isNotBlank()

    /** What a message attaches, as the card named it ("Jet.html", "3 photos"); "" for words. */
    fun attachedLabel(payload: JSONObject): String =
        if (!attachesFile(payload)) "" else payload.optString("fileName").trim().ifEmpty { "the file" }

    /** What the lock screen shows instead of the person and the words. */
    fun lockedText(kind: String): String = when (kind) {
        "call" -> "JARVIS needs your OK to place a call"
        "step" -> "JARVIS needs your OK for a step in a phone task"
        "device" -> "JARVIS needs your OK to act on another device"
        else -> "JARVIS needs your OK to send a message"
    }

    /** The approve button's label. */
    fun approveLabel(kind: String): String = when (kind) {
        "call" -> "Call"
        "step", "device" -> "Allow"
        else -> "Send"
    }

    fun editablePayload(d: DecisionEntity): JSONObject? {
        if (d.kind != "message") return null
        return runCatching { JSONObject(d.payloadJson) }.getOrNull()?.takeUnless(::attachesFile)
    }

    fun edited(d: DecisionEntity?, text: String, now: Long): Pair<Pair<String, String>?, String?> {
        if (d == null) return null to "not_found"
        val payload = editablePayload(d) ?: return null to "not_editable"
        if (d.state != "open") return null to "already_${d.state}"
        if (now >= d.expiresAtMs) return null to "already_expired"
        val words = text.trim()
        if (words.isEmpty()) return null to "empty"
        if (words.length > MAX_EDIT) return null to "too_long"
        payload.put("text", words)
        return (words.take(2_000) to payload.toString()) to null
    }

    /** The state an answer would move [d] to, or why it can't (first answer wins). A
     *  question takes "pick:N" (→ answered) or "cancel"; a send or call, "send" or "cancel".
     *  [shown] is the row's [shownAs] as the user read it: a yes to anything else is "changed".
     *  Null (the notification's own buttons, the card) asks for no such check. */
    fun answerState(d: DecisionEntity?, answer: String, now: Long, shown: String? = null): Pair<String?, String?> {
        val next = when {
            d?.kind == "question" && answer == "cancel" -> "declined"
            d?.kind == "question" -> if (picked(d, answer) != null) "answered" else return null to "unknown answer"
            else -> ANSWERS[answer] ?: return null to "unknown answer"
        }
        if (d == null) return null to "not_found"
        if (d.state != "open") return null to "already_${d.state}"
        if (now >= d.expiresAtMs) return null to "already_expired"
        if (next == "approved" && shown != null && shown != shownAs(d)) return null to "changed"
        return next to null
    }

    /** Stands for what a row asks: what it says and exactly what a yes runs. An Edit keeps
     *  the id and changes this. */
    fun shownAs(d: DecisionEntity): String =
        BackgroundCore.sha256(listOf(d.title, d.body, d.payloadJson).joinToString("\u0000")).take(32)

    /** Why an answer didn't land, and what to say. [why] is [answerState]'s; null when the
     *  compare-and-set lost instead, and then [row], read after it, tells: a yes to what was
     *  shown finds its row still open only when the words were changed under it. */
    fun refusal(why: String?, row: DecisionEntity?, now: Long): Pair<String, String> {
        val error = why ?: if (row != null && row.state == "open" && now < row.expiresAtMs) "changed" else "already_answered"
        if (error != "changed" || row == null) return error to "That was already answered."
        return error to "This was changed after you opened it, so nothing went. Read it again, then tap ${approveLabel(row.kind)}."
    }

    /** The kinds the in-app list shows and answers (Decisions.waiting). Not a step: the task
     *  presses it in the app it drives, and an OK from inside JARVIS puts JARVIS in front of
     *  that app, so the OK was used up and nothing was pressed (review, 2026-12-19). */
    fun listable(kind: String): Boolean = kind in setOf("message", "call", "question")

    /** Who a `decision_answer` from the WebView came from. The card's own turn reports what
     *  it answered ("app", which [DecisionDao.unreported] leaves out); nobody does for the
     *  Waiting list, so its answers ("list") are handed over like the notification's. */
    fun answeredFrom(by: String?): String = if (by == "list") "list" else "app"

    fun toJson(d: DecisionEntity, now: Long): JSONObject = JSONObject()
        .put("id", d.id)
        .put("kind", d.kind)
        .put("title", d.title)
        .put("body", d.body)
        // An open row past its time reads as expired even before the sweep marks it.
        .put("state", if (d.state == "open" && now >= d.expiresAtMs) "expired" else d.state)
        .put("answeredBy", d.answeredBy)
        .put("createdAt", d.createdAtMs)
        .put("expiresAt", d.expiresAtMs)
        .put("answeredAt", d.answeredAtMs)
        .put("ok", d.resultOk)
        .put("summary", d.resultSummary)
        .put("payload", runCatching { JSONObject(d.payloadJson) }.getOrDefault(JSONObject()))
        // A question's pick, by name, once answered.
        .put("choice", if (d.kind == "question" && d.state == "answered") d.resultSummary else "")
        // Handed back with a yes (decision_answer), so it stands only for what was read.
        .put("shown", shownAs(d))

    /** The comm_action arguments a payload names (CommActionArgs). */
    internal fun commArgs(payload: JSONObject): CommActionArgs = CommActionArgs().apply {
        action = payload.optString("action")
        to = payload.optString("to")
        text = payload.optString("text")
        app = payload.optString("app")
        name = payload.optString("name")
        number = payload.optString("number")
        route = payload.optString("route")
        video = payload.optBoolean("video")
        file = payload.optString("file")
    }

    /** How an approved send or call ended, from the action's own result. "unverified" is
     *  DirectActions' word for one the phone was asked to do and never showed: a call while
     *  another is on, a text the radio didn't answer for. */
    fun endState(ok: Boolean, code: String): String = when {
        ok -> "done"
        code == "unverified" -> "unverified"
        else -> "failed"
    }

    /** The result notification's title for an answer given away from the app; [attached] is
     *  [attachedLabel], "" for words, and [state] is [endState]'s. */
    fun resultTitle(kind: String, attached: String, state: String): String = when (state) {
        "done" -> when {
            kind == "call" -> "JARVIS placed the call"
            attached.isNotEmpty() -> "JARVIS attached $attached: tap Send in WhatsApp"
            else -> "JARVIS sent it"
        }
        "unverified" -> when {
            kind == "call" -> "JARVIS couldn't confirm the call"
            attached.isNotEmpty() -> "JARVIS couldn't confirm it attached $attached"
            else -> "JARVIS couldn't confirm it was sent"
        }
        else -> when {
            kind == "call" -> "JARVIS couldn't place the call"
            attached.isNotEmpty() -> "JARVIS couldn't attach $attached"
            else -> "JARVIS couldn't send it"
        }
    }
}

object Decisions {
    private const val TAG = "JarvisDecisions"
    private const val CHANNEL_ID = "jarvis_approvals"
    const val EXTRA_ID = "com.jarvis.phone.DECISION_ID"
    const val EXTRA_ANSWER = "com.jarvis.phone.DECISION_ANSWER"
    const val EDIT_KEY = "com.jarvis.phone.DECISION_EDIT"
    const val ACTION_EDIT = "com.jarvis.phone.DECISION_EDIT_ACTION"
    private const val RESULT_BASE = 43_000

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private fun dao(ctx: Context) = JarvisLogDatabase.get(ctx).decisions()

    private fun notificationId(id: String) = 0x4A00000 or (id.hashCode() and 0xFFFFF)

    /** Open a decision and post its notification. The id, or null with why not. */
    suspend fun open(ctx: Context, kind: String, title: String, body: String, payloadJson: String): Pair<String?, String?> {
        val payload = runCatching { JSONObject(payloadJson) }.getOrNull() ?: return null to "payload is not JSON"
        val now = System.currentTimeMillis()
        val row = DecisionCore.open(UUID.randomUUID().toString(), kind, title, body, payload, now)
            ?: return null to "not a decision this router takes"
        val dao = dao(ctx)
        sweep(ctx, now)
        dao.prune(now - DecisionCore.KEEP_MS)
        dao.insert(row)
        post(ctx, row)
        return row.id to null
    }

    suspend fun status(ctx: Context, id: String): JSONObject? {
        val now = System.currentTimeMillis()
        sweep(ctx, now)
        return dao(ctx).get(id)?.let { DecisionCore.toJson(it, now) }
    }

    /** The open decisions the app can answer itself (decision_list): a send, a call and a
     *  "which one?". Left out: a device hand-off, which only the turn that opened it can
     *  carry out, and a phone task's step, answered over the app the task drives. */
    suspend fun waiting(ctx: Context): JSONArray {
        val now = System.currentTimeMillis()
        sweep(ctx, now)
        val rows = dao(ctx).waiting(now).filter { DecisionCore.listable(it.kind) }
        return JSONArray(rows.map { DecisionCore.toJson(it, now) })
    }

    /** Finished decisions no turn of the app reported (answered on the notification or the
     *  Waiting list, or expired), handed over once. */
    suspend fun take(ctx: Context): JSONArray {
        val now = System.currentTimeMillis()
        sweep(ctx, now)
        val dao = dao(ctx)
        val rows = dao.unreported()
        if (rows.isNotEmpty()) dao.markReported(rows.map { it.id })
        return JSONArray(rows.map { DecisionCore.toJson(it, now) })
    }

    /**
     * Answer [id] with "send" or "cancel" from [by] ("app", "list" or "notification"). The first
     * answer wins; a later one gets the row as it stands. Approving runs the comm action
     * on [act] and answers with its result. [shown] is what the user read
     * ([DecisionCore.shownAs]): a yes to words changed since is refused ("changed") with the row
     * as it stands now, still open. Without it (the notification, the card) a yes is to the row.
     */
    suspend fun answer(ctx: Context, act: Activity, id: String, answer: String, by: String, shown: String? = null): JSONObject {
        val now = System.currentTimeMillis()
        val dao = dao(ctx)
        val current = dao.get(id)
        if (current?.kind == "question") return answerQuestion(ctx, current, answer, by, now)
        val (next, why) = DecisionCore.answerState(current, answer, now, shown)
        val moved = when {
            next == null || current == null -> 0
            next == "approved" && shown != null -> dao.approveShown(id, current.body, current.payloadJson, by, now)
            else -> dao.answer(id, next, by, now)
        }
        if (moved != 1) {
            val row = dao.get(id)
            val (error, summary) = DecisionCore.refusal(why, row, now)
            return JSONObject().put("ok", false).put("error", error)
                .put("summary", summary)
                .put("decision", row?.let { DecisionCore.toJson(it, now) } ?: JSONObject.NULL)
        }
        cancelNotification(ctx, id)
        val row = dao.get(id) ?: return JSONObject().put("ok", false).put("summary", "The decision vanished.")
        // A phone task's step: the task runs it; nothing runs here.
        if (row.kind == "step") {
            if (next == "approved") dao.finish(id, "done", true, "Allowed")
            Log.i(TAG, "step $id $next by $by")
            return JSONObject().put("ok", true).put("summary", if (next == "approved") "Allowed." else "Cancelled.")
                .put("decision", dao.get(id)?.let { DecisionCore.toJson(it, now) } ?: JSONObject.NULL)
        }
        if (next == "declined") {
            Log.i(TAG, "decision $id declined by $by")
            planAnswered(ctx, id, "declined", "")
            return JSONObject().put("ok", true).put("summary", "Cancelled.").put("decision", DecisionCore.toJson(row, now))
        }
        val payload = runCatching { JSONObject(row.payloadJson) }.getOrDefault(JSONObject())
        if (row.kind == "device") {
            // Nothing runs here: the app's turn that opened it carries the act out and reports
            // what the other device answered. Only the yes is recorded (devices-v1).
            dao.finish(id, "done", true, "Approved")
            Log.i(TAG, "device decision $id approved by $by")
            planAnswered(ctx, id, "done", "Approved")
            return JSONObject().put("ok", true).put("summary", "Approved.")
                .put("decision", dao.get(id)?.let { DecisionCore.toJson(it, now) } ?: JSONObject.NULL)
        }
        val result = try {
            withContext(Dispatchers.IO) { DirectActions.comm(act, DecisionCore.commArgs(payload)) }
        } catch (e: Exception) {
            failure("The phone couldn't do that: ${e.message}")
        }
        val ok = result.optBoolean("ok")
        val summary = result.optString("summary")
        val state = DecisionCore.endState(ok, result.optString("code"))
        dao.finish(id, state, ok, summary)
        Log.i(TAG, "decision $id approved by $by: ok=$ok state=$state")
        planAnswered(ctx, id, state, summary)
        // F3's log: JARVIS's own effect, verified only on the action's own word.
        // A file is only attached: the user's tap on WhatsApp's Send is not seen, so it is
        // never logged as verified.
        val attaches = DecisionCore.attachesFile(payload)
        EventLog.receipt(
            ctx,
            if (row.kind == "call") "call" else "sent",
            "",
            payload.optString("app"),
            payload.optString("name"),
            when {
                row.kind == "call" -> row.body
                attaches -> listOf("File: ${payload.optString("fileName")}", payload.optString("text")).filter { it.isNotBlank() }.joinToString("\n")
                else -> payload.optString("text")
            },
            ok && !attaches,
        )
        // The app's card and Waiting list show the result themselves; a notification says so here.
        if (by == "notification") postResult(ctx, row, state, summary)
        return JSONObject(result.toString()).put("decision", dao.get(id)?.let { DecisionCore.toJson(it, now) } ?: JSONObject.NULL)
    }

    /**
     * A "which one?" answered: a pick or a cancel, or "park" from the app's turn giving up
     * (the question stays answerable on its notification, and a pick then carries the job
     * on here). A pick sends nothing; a parked one opens the Send / Cancel for the person.
     */
    private suspend fun answerQuestion(ctx: Context, d: DecisionEntity, answer: String, by: String, now: Long): JSONObject {
        val dao = dao(ctx)
        if (answer == "park") {
            val payload = runCatching { JSONObject(d.payloadJson) }.getOrDefault(JSONObject()).put("parked", true)
            val parked = now < d.expiresAtMs && dao.park(d.id, payload.toString()) == 1
            val row = dao.get(d.id)
            return JSONObject().put("ok", parked).put("summary", if (parked) "Parked." else "That was already answered.")
                .apply { if (!parked) put("error", "already_${row?.state ?: "gone"}") }
                .put("decision", row?.let { DecisionCore.toJson(it, now) } ?: JSONObject.NULL)
        }
        val (next, why) = DecisionCore.answerState(d, answer, now)
        val moved = when (next) {
            "answered" -> dao.pick(d.id, DecisionCore.picked(d, answer)!!, by, now)
            "declined" -> dao.answer(d.id, "declined", by, now)
            else -> 0
        }
        val row = dao.get(d.id)
        if (moved != 1 || row == null) {
            return JSONObject().put("ok", false).put("error", why ?: "already_${row?.state ?: "answered"}")
                .put("summary", "That was already answered.")
                .put("decision", row?.let { DecisionCore.toJson(it, now) } ?: JSONObject.NULL)
        }
        cancelNotification(ctx, d.id)
        Log.i(TAG, "question ${d.id} ${row.state} by $by")
        val payload = runCatching { JSONObject(row.payloadJson) }.getOrDefault(JSONObject())
        if (row.state == "answered" && payload.optBoolean("parked")) carryOn(ctx, row, payload)
        return JSONObject().put("ok", true)
            .put("summary", if (row.state == "answered") row.resultSummary else "Cancelled.")
            .put("decision", DecisionCore.toJson(row, now))
    }

    /**
     * Change an open message's words to [text] (Edit) from [by] ("app" or
     * "notification"). Never sends: the Send still waits. The row as it stands, with ok
     * false and why when it couldn't (already answered, not a message, empty).
     */
    suspend fun edit(ctx: Context, id: String, text: String, by: String): JSONObject {
        val now = System.currentTimeMillis()
        val dao = dao(ctx)
        val (change, why) = DecisionCore.edited(dao.get(id), text, now)
        val moved = change != null && dao.edit(id, change.first, change.second, now) == 1
        val row = dao.get(id)
        if (!moved) {
            return JSONObject().put("ok", false).put("error", why ?: "already_${row?.state ?: "answered"}")
                .put("summary", "That can't be changed now.")
                .put("decision", row?.let { DecisionCore.toJson(it, now) } ?: JSONObject.NULL)
        }
        Log.i(TAG, "decision $id edited by $by")
        // The notification shows the new words, still waiting on Send / Cancel.
        row?.let { post(ctx, it) }
        return JSONObject().put("ok", true).put("summary", "Changed. It still waits for Send.")
            .put("decision", row?.let { DecisionCore.toJson(it, now) } ?: JSONObject.NULL)
    }

    /**
     * A phone task's question, on a notification with a button per option (the task's
     * own screen is behind the app it drives). Waits for the pick, the Cancel, the task
     * stopping ([stopped]) or [DecisionCore.TASK_WAIT_MS]; whatever is still open then is
     * withdrawn. Never reaches JS's hand-over: the task reports its own outcome.
     */
    suspend fun askForTask(ctx: Context, question: String, options: List<String>, stopped: suspend () -> Boolean): OperatorAnswer {
        val payload = JSONObject().put("action", "question").put("options", JSONArray(options)).put("task", true)
        val body = "A phone task is waiting for your answer."
        val row = DecisionCore.open(UUID.randomUUID().toString(), "question", question, body, payload, System.currentTimeMillis(), DecisionCore.TASK_WAIT_MS)
            ?: return OperatorAnswer.NoAnswer
        return waitForTask(ctx, row, stopped)
    }

    /** The OK for one R2 step of a phone task, on an Allow / Cancel notification. As
     *  [askForTask]; "Allow" lets the task run that one step, and nothing runs here. */
    suspend fun approveForTask(ctx: Context, reason: String, stopped: suspend () -> Boolean): OperatorAnswer {
        val payload = JSONObject().put("action", "step")
        val row = DecisionCore.open(
            UUID.randomUUID().toString(), "step", "Allow this step?", "JARVIS wants to $reason.",
            payload, System.currentTimeMillis(), DecisionCore.TASK_WAIT_MS,
        ) ?: return OperatorAnswer.NoAnswer
        return waitForTask(ctx, row, stopped)
    }

    private suspend fun waitForTask(ctx: Context, row: DecisionEntity, stopped: suspend () -> Boolean): OperatorAnswer {
        // No notifications, no way to ask: the task goes on as if nobody answered.
        if (!canAsk(ctx)) return OperatorAnswer.NoAnswer
        val dao = dao(ctx)
        sweep(ctx, System.currentTimeMillis())
        dao.insert(row)
        post(ctx, row)
        try {
            while (System.currentTimeMillis() < row.expiresAtMs && !stopped()) {
                val d = dao.get(row.id) ?: return OperatorAnswer.NoAnswer
                if (d.state != "open") return taskAnswer(d)
                delay(TASK_POLL_MS)
            }
            // Withdraw it; an answer that landed meanwhile still counts (first answer wins).
            dao.withdraw(row.id, System.currentTimeMillis())
            cancelNotification(ctx, row.id)
            return dao.get(row.id)?.let(::taskAnswer) ?: OperatorAnswer.NoAnswer
        } finally {
            // The task reports this itself; JS's hand-over must not report it again.
            withContext(kotlinx.coroutines.NonCancellable) {
                if (dao.get(row.id)?.state == "open") {
                    dao.withdraw(row.id, System.currentTimeMillis())
                    cancelNotification(ctx, row.id)
                }
                dao.markReported(listOf(row.id))
            }
        }
    }

    private fun taskAnswer(d: DecisionEntity): OperatorAnswer = when (d.state) {
        "answered" -> OperatorAnswer.Picked(d.resultSummary)
        "done", "approved" -> OperatorAnswer.Picked("allow")
        "declined" -> OperatorAnswer.Declined
        else -> OperatorAnswer.NoAnswer
    }

    private const val TASK_POLL_MS = 700L

    /** A parked question was answered: open the Send / Cancel for exactly the person picked
     *  (looked up as saved, with nobody asked), or say why not. Never sends by itself. */
    private suspend fun carryOn(ctx: Context, q: DecisionEntity, payload: JSONObject) {
        val then = payload.optJSONObject("then")
        if (then == null) {
            postNote(ctx, q.id, "Got it: ${q.resultSummary}", "Ask JARVIS again and it will use ${q.resultSummary}.")
            return
        }
        val who = withContext(Dispatchers.IO) { DirectActions.quietResolve(ctx, q.resultSummary, then.optString("app")) }
        val card = if (who.optBoolean("ok")) DecisionCore.chained(then, who, payload.optString("query")) else null
        if (card == null) {
            postNote(ctx, q.id, "JARVIS couldn't carry on", "${who.optString("summary").ifBlank { "I couldn't find ${q.resultSummary}." }} Nothing was sent.")
            return
        }
        val (_, err) = open(ctx, card[0] as String, card[1] as String, card[2] as String, (card[3] as JSONObject).toString())
        if (err != null) postNote(ctx, q.id, "JARVIS couldn't carry on", "I couldn't ask you about it ($err). Nothing was sent.")
    }

    /** A routine's plan waiting on this decision (PlanRunner, F2) is told how it ended.
     *  Never lets the plan's bookkeeping change the decision's own answer. */
    private suspend fun planAnswered(ctx: Context, id: String, state: String, summary: String) {
        try {
            PlanRunner.onDecision(ctx, id, state, summary)
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            Log.w(TAG, "plan update for $id failed: ${e.message}")
        }
    }

    private fun failure(summary: String) = JSONObject().put("ok", false).put("summary", summary)

    /** Expire what's past its time and take its notification down. */
    private suspend fun sweep(ctx: Context, now: Long) {
        val dao = dao(ctx)
        val expiring = dao.expiring(now)
        expiring.forEach { cancelNotification(ctx, it.id) }
        dao.expire(now)
        // Only the ones this sweep really expired: an answer may have landed in between.
        expiring.filter { dao.get(it.id)?.state == "expired" }.forEach { planAnswered(ctx, it.id, "expired", "") }
    }

    /** The approvals channel, made first if it isn't there. Android drops a notification
     *  whose channel doesn't exist and says nothing, so this is the only way to name it. */
    fun channel(ctx: Context): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return CHANNEL_ID
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "JARVIS approvals", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "A message or call JARVIS is waiting for your OK to send."
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
                },
            )
        }
        return CHANNEL_ID
    }

    /** Whether an approval would be seen at all: not with JARVIS's notifications off, nor
     *  with this channel switched off in Android's settings. */
    fun canAsk(ctx: Context): Boolean {
        if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return false
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return nm.getNotificationChannel(channel(ctx))?.importance != NotificationManager.IMPORTANCE_NONE
    }

    private fun answerIntent(ctx: Context, id: String, answer: String, code: Int): PendingIntent =
        PendingIntent.getActivity(
            ctx,
            code,
            Intent(ctx, DecisionActivity::class.java)
                .putExtra(EXTRA_ID, id)
                .putExtra(EXTRA_ANSWER, answer)
                // One activity per decision and answer, never a stale extra.
                .setData(android.net.Uri.parse("jarvis-decision://$id/$answer"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_HISTORY),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun post(ctx: Context, row: DecisionEntity) {
        if (row.kind == "question") return postQuestion(ctx, row)
        try {
            val nid = notificationId(row.id)
            val open = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let {
                PendingIntent.getActivity(ctx, nid, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            }
            val locked = DecisionCore.lockedText(row.kind)
            val public = NotificationCompat.Builder(ctx, channel(ctx))
                .setSmallIcon(android.R.drawable.ic_dialog_alert)
                .setContentTitle("JARVIS")
                .setContentText(locked)
                .build()
            val sendLabel = DecisionCore.approveLabel(row.kind)
            val send = NotificationCompat.Action.Builder(0, sendLabel, answerIntent(ctx, row.id, "send", nid + 1))
                .setAuthenticationRequired(true)
                .build()
            val cancel = NotificationCompat.Action.Builder(0, "Cancel", answerIntent(ctx, row.id, "cancel", nid + 2))
                .setAuthenticationRequired(true)
                .build()
            val n = NotificationCompat.Builder(ctx, channel(ctx))
                .setSmallIcon(android.R.drawable.ic_dialog_alert)
                .setContentTitle(row.title)
                .setContentText(row.body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(row.body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(public)
                .setOnlyAlertOnce(true)
                .setAutoCancel(false)
                .setTimeoutAfter(row.expiresAtMs - row.createdAtMs)
                .addAction(send)
                .apply { editAction(ctx, row, nid)?.let(::addAction) }
                .addAction(cancel)
                .apply { open?.let(::setContentIntent) }
                .build()
            NotificationManagerCompat.from(ctx).notify(nid, n)
        } catch (e: SecurityException) {
            Log.w(TAG, "approval notification not permitted: ${e.message}")
        }
    }

    /** Edit on a message's notification: type new words in place (unlock first); they
     *  replace the words, and the notification comes back with Send / Edit / Cancel. */
    private fun editAction(ctx: Context, row: DecisionEntity, nid: Int): NotificationCompat.Action? {
        if (DecisionCore.editablePayload(row) == null) return null
        val input = RemoteInput.Builder(EDIT_KEY).setLabel("New words").build()
        // Mutable so the system can add the typed words; explicit, so only our receiver gets it.
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
        val pi = PendingIntent.getBroadcast(
            ctx,
            nid + 3,
            Intent(ctx, DecisionEditReceiver::class.java)
                .setAction(ACTION_EDIT)
                .putExtra(EXTRA_ID, row.id)
                .setData(android.net.Uri.parse("jarvis-decision://${row.id}/edit")),
            flags,
        )
        return NotificationCompat.Action.Builder(0, "Edit", pi)
            .addRemoteInput(input)
            .setAllowGeneratedReplies(false)
            .setAuthenticationRequired(true)
            .build()
    }

    /** From [DecisionEditReceiver]: the words typed into the notification's Edit box. */
    fun fromEdit(ctx: Context, id: String, text: String, done: () -> Unit) {
        val app = ctx.applicationContext
        scope.launch {
            try {
                val r = edit(app, id, text, "notification")
                // Refused (answered meanwhile, empty): put back the row's own notification,
                // or take it down when it's no longer open.
                if (!r.optBoolean("ok")) {
                    val row = dao(app).get(id)
                    if (row?.state == "open") post(app, row) else cancelNotification(app, id)
                }
            } catch (e: Exception) {
                Log.w(TAG, "edit $id failed: ${e.message}")
            } finally {
                done()
            }
        }
    }

    /** "Which Priya?" with a button per person (when three or fewer fit), each opening
     *  [DecisionActivity] like Send does; locked, only that JARVIS has a question. */
    private fun postQuestion(ctx: Context, row: DecisionEntity) {
        try {
            val nid = notificationId(row.id)
            val open = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let {
                PendingIntent.getActivity(ctx, nid, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            }
            val public = NotificationCompat.Builder(ctx, channel(ctx))
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle("JARVIS")
                .setContentText(DecisionCore.LOCKED_QUESTION)
                .build()
            val options = DecisionCore.options(runCatching { JSONObject(row.payloadJson) }.getOrDefault(JSONObject()))
            val buttons = DecisionCore.questionButtons(options)
            val body = if (buttons.isEmpty()) "${row.body}\nOpen JARVIS to choose." else row.body
            val n = NotificationCompat.Builder(ctx, channel(ctx))
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(row.title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(public)
                .setOnlyAlertOnce(true)
                .setAutoCancel(false)
                .setTimeoutAfter(DecisionCore.PARK_MS)
                .apply {
                    buttons.forEachIndexed { i, (label, answer) ->
                        addAction(
                            NotificationCompat.Action.Builder(0, label, answerIntent(ctx, row.id, answer, nid + 1 + i))
                                .setAuthenticationRequired(true)
                                .build(),
                        )
                    }
                    open?.let(::setContentIntent)
                }
                .build()
            NotificationManagerCompat.from(ctx).notify(nid, n)
        } catch (e: SecurityException) {
            Log.w(TAG, "question notification not permitted: ${e.message}")
        }
    }

    /** A plain note where a parked question's job couldn't go on (nothing was sent). */
    private fun postNote(ctx: Context, id: String, title: String, text: String) {
        try {
            val n = NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setAutoCancel(true)
                .build()
            NotificationManagerCompat.from(ctx).notify(RESULT_BASE + (id.hashCode() and 0xFFF), n)
        } catch (e: SecurityException) {
            Log.w(TAG, "note not permitted: ${e.message}")
        }
    }

    private fun cancelNotification(ctx: Context, id: String) {
        NotificationManagerCompat.from(ctx).cancel(notificationId(id))
    }

    private fun postResult(ctx: Context, row: DecisionEntity, state: String, summary: String) {
        try {
            val payload = runCatching { JSONObject(row.payloadJson) }.getOrDefault(JSONObject())
            val title = DecisionCore.resultTitle(row.kind, DecisionCore.attachedLabel(payload), state)
            val n = NotificationCompat.Builder(ctx, PhonePlugin.REMINDER_CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(summary)
                .setStyle(NotificationCompat.BigTextStyle().bigText(summary))
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setAutoCancel(true)
                .build()
            NotificationManagerCompat.from(ctx).notify(RESULT_BASE + (row.id.hashCode() and 0xFFF), n)
        } catch (e: SecurityException) {
            Log.w(TAG, "result notification not permitted: ${e.message}")
        }
    }

    /** From [DecisionActivity]: the user tapped Send, Cancel or a person on an unlocked phone. */
    fun fromNotification(act: Activity, id: String, answer: String) {
        val km = act.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        // Android unlocks before starting an activity from the lock screen; if it somehow
        // didn't, nothing is answered: the notification stays for a tap on an unlocked phone.
        if (km.isKeyguardLocked) {
            Log.w(TAG, "decision $id: tapped while locked, left open")
            act.finish()
            return
        }
        val app = act.applicationContext
        scope.launch {
            try {
                answer(app, act, id, answer, "notification")
            } catch (e: Exception) {
                Log.w(TAG, "decision $id failed: ${e.message}")
            } finally {
                // Kept open (and in front) while the send starts WhatsApp, so the launch
                // comes from a visible activity; noHistory also ends it once it's covered.
                withContext(Dispatchers.Main) { if (!act.isFinishing) act.finish() }
            }
        }
    }
}

/**
 * Where the notification's Send / Cancel land: an activity, so Android asks for the
 * unlock first. No UI (translucent): it hands the answer over and finishes once that is
 * handled, so the app the send drives (WhatsApp) is the one on screen.
 */
class DecisionActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent?.getStringExtra(Decisions.EXTRA_ID).orEmpty()
        val answer = intent?.getStringExtra(Decisions.EXTRA_ANSWER).orEmpty()
        if (id.isNotEmpty() && DecisionCore.isAnswer(answer)) {
            Decisions.fromNotification(this, id, answer)
        } else {
            finish()
        }
    }
}

/**
 * Where the notification's Edit lands: the words typed into its box. The Edit action
 * requires an unlocked phone (setAuthenticationRequired); a locked keyguard here edits
 * nothing. Not exported: only our own notification's PendingIntent reaches it.
 */
class DecisionEditReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != Decisions.ACTION_EDIT) return
        val id = intent.getStringExtra(Decisions.EXTRA_ID).orEmpty()
        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(Decisions.EDIT_KEY)?.toString()
        val km = context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        if (id.isEmpty() || text == null || km.isKeyguardLocked) return
        val pending = goAsync()
        Decisions.fromEdit(context, id, text) { pending.finish() }
    }
}

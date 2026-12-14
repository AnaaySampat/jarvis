package com.jarvis.phone

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.PrimaryKey
import androidx.room.Query
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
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
 * An unanswered decision is parked, not denied: when the in-app card gives up (90 s), the
 * turn ends "unanswered" and the notification stays answerable for [DecisionCore.PARK_MS]
 * (2 h, a default set on 13 Dec 2026 that the developer hasn't confirmed yet, so a stale "running late" isn't sent
 * hours later). A late Send runs the send with the WebView asleep, posts its result, and
 * JS takes it on its next look (`decision_take`, polled, §5).
 */
@Entity(tableName = "decisions")
data class DecisionEntity(
    @PrimaryKey val id: String,
    /** "message" or "call". */
    val kind: String,
    /** What the card asks: "Send to Priya Shah (+91…) on WhatsApp?". */
    val title: String,
    /** The words to send, or "Voice call" / "Video call". */
    val body: String,
    /** The comm_action arguments the user approves, exactly (CommActionArgs). */
    val payloadJson: String,
    /** open → approved → done | failed; open → declined | expired. */
    val state: String,
    /** "app" (the in-app card, via the WebView) or "notification" (native, unlocked). */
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

    @Query("UPDATE decisions SET state = :state, resultOk = :ok, resultSummary = :summary WHERE id = :id AND state = 'approved'")
    abstract suspend fun finish(id: String, state: String, ok: Boolean, summary: String): Int

    @Query("UPDATE decisions SET state = 'expired' WHERE state = 'open' AND expiresAtMs <= :now")
    abstract suspend fun expire(now: Long): Int

    @Query("SELECT * FROM decisions WHERE state = 'open' AND expiresAtMs <= :now")
    abstract suspend fun expiring(now: Long): List<DecisionEntity>

    @Query("SELECT * FROM decisions WHERE reported = 0 AND state IN ('done','failed','declined','expired') AND answeredBy != 'app'")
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
    val KINDS = setOf("message", "call")
    val ANSWERS = mapOf("send" to "approved", "cancel" to "declined")
    val TERMINAL = setOf("done", "failed", "declined", "expired")

    /** A new open row, or null when [kind] or the payload can't be a decision. */
    fun open(id: String, kind: String, title: String, body: String, payload: JSONObject, now: Long): DecisionEntity? {
        if (kind !in KINDS || title.isBlank()) return null
        // The payload must be exactly the action the card names: a message carries its words,
        // or a file JARVIS made (sent as a WhatsApp attachment, with or without words).
        if (payload.optString("action") != kind) return null
        if (kind == "message" && payload.optString("text").isBlank() && !attachesFile(payload)) return null
        return DecisionEntity(
            id = id,
            kind = kind,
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

    /** A message that hands a file to WhatsApp instead of sending words: the user still taps
     *  Send in WhatsApp, so its outcome is "attached", never "sent". */
    fun attachesFile(payload: JSONObject): Boolean =
        payload.optString("action") == "message" && payload.optString("file").isNotBlank()

    /** What the lock screen shows instead of the person and the words. */
    fun lockedText(kind: String): String =
        if (kind == "call") "JARVIS needs your OK to place a call" else "JARVIS needs your OK to send a message"

    /** The state an answer would move [d] to, or why it can't (first answer wins). */
    fun answerState(d: DecisionEntity?, answer: String, now: Long): Pair<String?, String?> {
        val next = ANSWERS[answer] ?: return null to "unknown answer"
        if (d == null) return null to "not_found"
        if (d.state != "open") return null to "already_${d.state}"
        if (now >= d.expiresAtMs) return null to "already_expired"
        return next to null
    }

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

    /** The result notification's title for an answer given away from the app. */
    fun resultTitle(kind: String, attaches: Boolean, ok: Boolean): String = when {
        ok && kind == "call" -> "JARVIS placed the call"
        ok && attaches -> "JARVIS attached the file: tap Send in WhatsApp"
        ok -> "JARVIS sent it"
        kind == "call" -> "JARVIS couldn't place the call"
        attaches -> "JARVIS couldn't attach the file"
        else -> "JARVIS couldn't send it"
    }
}

object Decisions {
    private const val TAG = "JarvisDecisions"
    const val CHANNEL_ID = "jarvis_approvals"
    const val EXTRA_ID = "com.jarvis.phone.DECISION_ID"
    const val EXTRA_ANSWER = "com.jarvis.phone.DECISION_ANSWER"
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

    /** Finished decisions answered away from the app (or expired), handed over once. */
    suspend fun take(ctx: Context): JSONArray {
        val now = System.currentTimeMillis()
        sweep(ctx, now)
        val dao = dao(ctx)
        val rows = dao.unreported()
        if (rows.isNotEmpty()) dao.markReported(rows.map { it.id })
        return JSONArray(rows.map { DecisionCore.toJson(it, now) })
    }

    /**
     * Answer [id] with "send" or "cancel" from [by] ("app" or "notification"). The first
     * answer wins; a later one gets the row as it stands. Approving runs the comm action
     * on [act] and answers with its result.
     */
    suspend fun answer(ctx: Context, act: Activity, id: String, answer: String, by: String): JSONObject {
        val now = System.currentTimeMillis()
        val dao = dao(ctx)
        val (next, why) = DecisionCore.answerState(dao.get(id), answer, now)
        if (next == null || dao.answer(id, next, by, now) != 1) {
            val row = dao.get(id)
            return JSONObject().put("ok", false).put("error", why ?: "already_answered")
                .put("summary", "That was already answered.")
                .put("decision", row?.let { DecisionCore.toJson(it, now) } ?: JSONObject.NULL)
        }
        cancelNotification(ctx, id)
        val row = dao.get(id) ?: return JSONObject().put("ok", false).put("summary", "The decision vanished.")
        if (next == "declined") {
            Log.i(TAG, "decision $id declined by $by")
            planAnswered(ctx, id, "declined", false, "")
            return JSONObject().put("ok", true).put("summary", "Cancelled.").put("decision", DecisionCore.toJson(row, now))
        }
        val payload = runCatching { JSONObject(row.payloadJson) }.getOrDefault(JSONObject())
        val result = try {
            withContext(Dispatchers.IO) { DirectActions.comm(act, DecisionCore.commArgs(payload)) }
        } catch (e: Exception) {
            failure("The phone couldn't do that: ${e.message}")
        }
        val ok = result.optBoolean("ok")
        val summary = result.optString("summary")
        dao.finish(id, if (ok) "done" else "failed", ok, summary)
        Log.i(TAG, "decision $id approved by $by: ok=$ok")
        planAnswered(ctx, id, if (ok) "done" else "failed", ok, summary)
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
        // The app's turn reports its own answer; one answered elsewhere says so here.
        if (by != "app") postResult(ctx, row, ok, summary)
        return JSONObject(result.toString()).put("decision", dao.get(id)?.let { DecisionCore.toJson(it, now) } ?: JSONObject.NULL)
    }

    /** A routine's plan waiting on this decision (PlanRunner, F2) is told how it ended.
     *  Never lets the plan's bookkeeping change the decision's own answer. */
    private suspend fun planAnswered(ctx: Context, id: String, state: String, ok: Boolean, summary: String) {
        try {
            PlanRunner.onDecision(ctx, id, state, ok, summary)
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
        expiring.filter { dao.get(it.id)?.state == "expired" }.forEach { planAnswered(ctx, it.id, "expired", false, "") }
    }

    fun ensureChannel(ctx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "JARVIS approvals", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "A message or call JARVIS is waiting for your OK to send."
                lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
            },
        )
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
        try {
            ensureChannel(ctx)
            val nid = notificationId(row.id)
            val open = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let {
                PendingIntent.getActivity(ctx, nid, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            }
            val locked = DecisionCore.lockedText(row.kind)
            val public = NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_alert)
                .setContentTitle("JARVIS")
                .setContentText(locked)
                .build()
            val sendLabel = if (row.kind == "call") "Call" else "Send"
            val send = NotificationCompat.Action.Builder(0, sendLabel, answerIntent(ctx, row.id, "send", nid + 1))
                .setAuthenticationRequired(true)
                .build()
            val cancel = NotificationCompat.Action.Builder(0, "Cancel", answerIntent(ctx, row.id, "cancel", nid + 2))
                .setAuthenticationRequired(true)
                .build()
            val n = NotificationCompat.Builder(ctx, CHANNEL_ID)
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
                .setTimeoutAfter(DecisionCore.PARK_MS)
                .addAction(send)
                .addAction(cancel)
                .apply { open?.let(::setContentIntent) }
                .build()
            NotificationManagerCompat.from(ctx).notify(nid, n)
        } catch (e: SecurityException) {
            Log.w(TAG, "approval notification not permitted: ${e.message}")
        }
    }

    private fun cancelNotification(ctx: Context, id: String) {
        NotificationManagerCompat.from(ctx).cancel(notificationId(id))
    }

    private fun postResult(ctx: Context, row: DecisionEntity, ok: Boolean, summary: String) {
        try {
            val payload = runCatching { JSONObject(row.payloadJson) }.getOrDefault(JSONObject())
            val title = DecisionCore.resultTitle(row.kind, DecisionCore.attachesFile(payload), ok)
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

    /** From [DecisionActivity]: the user tapped Send or Cancel on an unlocked phone. */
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
        if (id.isNotEmpty() && answer in DecisionCore.ANSWERS) {
            Decisions.fromNotification(this, id, answer)
        } else {
            finish()
        }
    }
}


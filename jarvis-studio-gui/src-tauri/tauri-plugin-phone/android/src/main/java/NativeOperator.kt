package com.jarvis.phone

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.coroutines.resume
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * Photos, videos and screenshots saved since JARVIS started, counted off the media store's
 * change notifications — a capture's only proof, since a camera's viewfinder looks the same
 * after the shutter. Needs no storage permission: only that a new item appeared is seen,
 * never what it is. Registered once per process, from PhonePlugin.load.
 */
internal object MediaSaves {
    private val ids = ConcurrentHashMap.newKeySet<String>()
    @Volatile private var watching = false

    /** null until [watch] has registered (or when it couldn't). */
    val count: Int? get() = if (watching) ids.size else null

    @Synchronized
    fun watch(context: Context) {
        if (watching) return
        val observer = object : android.database.ContentObserver(null) {
            // API 30+: flags tell an insert from an edit or delete of an older item.
            override fun onChange(selfChange: Boolean, uri: android.net.Uri?, flags: Int) {
                if (flags == 0 || flags and android.content.ContentResolver.NOTIFY_INSERT != 0) add(uri)
            }
            override fun onChange(selfChange: Boolean, uri: android.net.Uri?) = add(uri)
        }
        try {
            for (u in listOf(
                android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                android.provider.MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
            )) context.contentResolver.registerContentObserver(u, true, observer)
            watching = true
        } catch (e: SecurityException) {
            Log.w("JarvisOperator", "can't watch the media store: ${e.message}")
        }
    }

    /** Item uris end in their row id; the collection-level notifications don't. */
    private fun add(uri: android.net.Uri?) {
        val id = uri?.lastPathSegment?.takeIf { s -> s.all(Char::isDigit) } ?: return
        if (ids.add(id) && ids.size == 1) Log.i("JarvisOperator", "media store: first new item seen this run")
    }
}

/**
 * Android glue for the native operator (OperatorCore.kt): the accessibility device,
 * the HTTP model ladder, the Room journal, and a start/status registry the WebView
 * polls. The WebView only STARTS a task and reads its progress — nothing here waits
 * on JavaScript, which is the whole point (a hidden WebView is paused after ~60s).
 */
object NativeOperator {
    private const val TAG = "JarvisOperator"
    private const val RESULT_NOTIFICATION_ID = 42022
    private const val ACTION_TIMEOUT_MS = 15_000L
    private val NOT_IN_NAMES = Regex("[^\\p{L}\\p{M}0-9_.-]+")
    private const val SCREENSHOT_TIMEOUT_MS = 5_000L
    private const val LAUNCH_SETTLE_MS = 4_000L
    private const val LAUNCH_QUIET_MS = 400L
    /** A live app (a running stopwatch) never goes quiet; the loop's own splash re-look
     *  (LAUNCH_SPARSE_RETRIES) covers slow first screens, so don't wait long here. */
    private const val LAUNCH_QUIET_MAX_MS = 1_200L
    private val ACTIVE_STATES = setOf("planning", "policy_check", "executing", "verifying")

    private val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.Default + CoroutineExceptionHandler { _, e ->
            Log.e(TAG, "operator coroutine failed", e)
        },
    )
    private val runs = ConcurrentHashMap<String, Run>()

    fun isRunning(): Boolean = runs.values.any { it.outcome == null }

    private class Run(val taskId: String) {
        val steps = CopyOnWriteArrayList<JSONObject>()
        val benched = CopyOnWriteArrayList<JSONObject>()
        /** The model's latest plan, for the task card. */
        @Volatile var plan: List<String> = emptyList()
        @Volatile var outcome: OperatorOutcome? = null
        /** The last app of the user's the task was in, by its name on the home screen. */
        @Volatile var app = ""
        /** The model that answered most of the task's steps ("provider/model"). */
        @Volatile var route = ""
        /** What went wrong most, as a code. */
        @Volatile var code = ""
        @Volatile var mayHaveSent = false
    }

    /** One model route, fully resolved by the TS brain (which owns endpoints and auth):
     *  native only shapes the request body. Keys live in memory only — never journaled. */
    data class RouteSpec(
        val provider: String,
        val model: String,
        val keyIndex: Int,
        val url: String,
        val headers: Map<String, String>,
        /** "gemini" (generateContent) or "openai" (chat/completions). */
        val format: String,
        /** openai format: the body field that caps output — providers disagree. */
        val maxTokensField: String = "max_completion_tokens",
        /** openai format: a reasoning_effort value, only where the provider takes it. */
        val reasoningEffort: String = "",
    )

    fun parseRoutes(json: String): List<RouteSpec> = runCatching {
        val arr = JSONArray(json)
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.getJSONObject(i)
            val headers = o.optJSONObject("headers")
            val url = o.optString("url")
            val format = o.optString("format")
            if (!url.startsWith("https://") || format !in setOf("gemini", "openai")) return@mapNotNull null
            RouteSpec(
                o.optString("provider"),
                o.optString("model"),
                o.optInt("keyIndex"),
                url,
                headers?.keys()?.asSequence()?.associateWith { headers.optString(it) } ?: emptyMap(),
                format,
                o.optString("maxTokensField").takeIf { it in setOf("max_tokens", "max_completion_tokens") }
                    ?: "max_completion_tokens",
                o.optString("reasoningEffort"),
            )
        }
    }.getOrDefault(emptyList())

    /**
     * One plain model call on [routes] — the overnight memory digest (OvernightDigest.kt)
     * and a routine's background briefing (RoutineBrief.kt), both through ModelPlan.complete:
     * the same ladder, pacing, hedging and failover as a task step, with no task to STOP.
     * [heldMs] keeps a route out for that long first (ModelPlan's quota ledger; index by
     * route, 0 = ready). Routes benched on the way go to [onBench], for the brain's quota
     * table. Throws when no route answers.
     */
    suspend fun complete(
        routes: List<RouteSpec>,
        system: String,
        user: String,
        heldMs: List<Long> = emptyList(),
        onBench: (JSONObject) -> Unit,
    ): String = HttpLadderModel(routes, onBench, onWait = {}, shouldStop = { false }, heldMs = heldMs)
        .next(system, user, emptyList(), OperatorLoop.MODEL_TIMEOUT_MS)

    /**
     * App Atlas self-healing (MASTERPLAN §2): the operator does ONE stored step that no
     * longer matched, from the screen showing now, and the control it used is the repair.
     * It runs at R1 at most: no OK is ever asked or given, so it can't send, pay or change
     * anything, and [WorkflowRun.repairedSelector] refuses anything but exactly one
     * ordinary action of the step's kind on a uniquely named control. Nothing is kept:
     * the trace lives in memory for this one call.
     */
    internal suspend fun repairStep(
        context: Context,
        routes: List<RouteSpec>,
        packageName: String,
        step: WfStep,
        intent: String,
        stopped: () -> Boolean,
        onStep: (String, Boolean, String) -> Unit,
    ): WfSelector? {
        if (routes.isEmpty()) return null
        val app = context.applicationContext
        val trace = OperatorTrace(intent, app.packageName)
        val journal = object : OperatorJournal {
            override suspend fun checkpoint(state: String, step: Int, receipt: String, verifiedCheckpoint: String) = true
            override suspend fun isStopped() = stopped()
        }
        val model = HttpLadderModel(routes, onBench = {}, onWait = {}, shouldStop = { stopped() })
        val loop = OperatorLoop(
            TracingDevice(AccessibilityDevice(app), trace),
            model,
            journal,
            OperatorOptions(
                taskId = "repair_" + UUID.randomUUID().toString(),
                goal = intent,
                // Policy-gated BEFORE each action: the task is R1, nothing is pre-approved,
                // and any step that would need an OK is declined on the spot (never asked),
                // so the repair can't press Send or anything that asks. One action and its
                // finish, at most.
                goalRisk = "R1",
                preAuthorizedR2 = false,
                maxSteps = 3,
                deadlineMs = 45_000L,
                plan = false,
                selfPackage = app.packageName,
                onStep = onStep,
                onPolicy = { risk -> trace.risk = risk },
                ask = null,
                approve = { _, _ -> OperatorAnswer.Declined },
            ),
        )
        val outcome = try {
            loop.run()
        } catch (e: Exception) {
            Log.w(TAG, "repair stopped: ${e.message}")
            return null
        }
        if (!outcome.ok) return null
        val recording = trace.finish() ?: return null
        return WorkflowRun.repairedSelector(step, recording, packageName)
    }

    /** Starts the task; returns null on success or the reason it could not start. */
    fun start(
        context: Context,
        dao: AutonomyTaskDao,
        taskId: String,
        goal: String,
        preAuthorizedR2: Boolean,
        goalRisk: String,
        routes: List<RouteSpec>,
        stayInApp: Boolean = false,
        lessonsJson: String = "",
    ): String? {
        // Checked and claimed under one lock: two operator_start calls close together
        // (IO threads) would otherwise both pass and run two loops on one screen.
        synchronized(this) {
            if (isRunning()) return "Another phone task is already running."
            runs[taskId] = Run(taskId)
        }
        val run = runs.getValue(taskId)
        // Keep the registry small: finished runs only matter until the WebView reads them.
        runs.keys.filter { it != taskId && runs[it]?.outcome != null }.drop(4).forEach(runs::remove)
        val app = context.applicationContext
        // Ids only — never the URL or headers (they carry keys).
        Log.i(TAG, "task $taskId routes: " + routes.joinToString { "${it.provider}/${it.model}#${it.keyIndex}" })
        scope.launch {
            // Native completion hides the previous run's overlay while JS may
            // still consider it visible. Every run must establish its own STOP.
            CompanionOverlay.reset()
            withContext(Dispatchers.Main) {
                JarvisAccessibilityService.instance?.showStopOverlay()
            }
            val journal = DaoJournal(dao, taskId)
            val model = HttpLadderModel(
                routes,
                onBench = { run.benched += it },
                onWait = { line ->
                    run.steps += JSONObject().put("line", line).put("ok", true).put("kind", StepKind.WAIT)
                    CompanionOverlay.step(StepKind.WAIT, true)
                    Log.i(TAG, line)
                },
                shouldStop = { journal.isStopped() },
            )
            // Learn from my phone tasks (MASTERPLAN F6): when the user turned it on, every
            // action that worked is traced as it happens; only a checker-passed run is kept.
            val trace = if (OperatorTraceStore.enabled(app)) OperatorTrace(goal, app.packageName) else null
            val labels = AppLabels(app)
            val phone = AccessibilityDevice(app)
            val seen = object : OperatorDevice by phone {
                override suspend fun observe() = phone.observe().also { o -> labels.of(o.app)?.let { run.app = it } }
            }
            val device: OperatorDevice = trace?.let { TracingDevice(seen, it) } ?: seen
            val lessons = lessonNotes(lessonsJson)
            val loop = OperatorLoop(
                device,
                model,
                journal,
                OperatorOptions(
                    taskId = taskId,
                    goal = goal,
                    preAuthorizedR2 = preAuthorizedR2,
                    goalRisk = goalRisk,
                    selfPackage = app.packageName,
                    onStep = { line, ok, kind ->
                        run.steps += JSONObject().put("line", line).put("ok", ok).put("kind", kind)
                        CompanionOverlay.step(kind, ok)
                        // The step feed is also logcat's only surviving record of a run.
                        if (ok) Log.i(TAG, line) else Log.w(TAG, line)
                    },
                    onPlan = { run.plan = it },
                    onPolicy = { risk -> trace?.risk = risk },
                    // Questions and single-step OKs go to a notification (Decisions.kt, F4):
                    // JARVIS's own screen is behind the app the task drives.
                    ask = { question, options -> Decisions.askForTask(app, question, options) { journal.isStopped() } },
                    approve = { _, reason -> Decisions.approveForTask(app, reason) { journal.isStopped() } },
                    notes = { pkg -> labels.of(pkg)?.let { lessons[it] }.orEmpty() },
                ),
            )
            val outcome = try {
                loop.run()
            } catch (e: Exception) {
                loop.withDoubt(OperatorOutcome(false, "The phone task stopped unexpectedly: ${e.message}", "phone_task_crashed"))
            }
            // A journal write that throws must still end the run: with no outcome,
            // isRunning() stays true and every later phone task is refused.
            val final = try {
                commitTerminal(app, dao, taskId, outcome)
            } catch (e: Exception) {
                OperatorOutcome(false, "The phone task ended, but its result couldn't be saved: ${e.message}", "journal_failed")
            }
            Log.i(TAG, "task $taskId finished ok=${final.ok} error=${final.error}: ${final.summary}")
            // final.ok means the checker's receipt was well-formed AND the journal committed it.
            if (final.ok && trace != null) {
                try {
                    OperatorTraceStore.save(app, trace, goal)
                } catch (e: Exception) {
                    Log.w(TAG, "the task's trace couldn't be kept: ${e.message}")
                }
            }
            // The WebView that would normally hide the STOP overlay may be paused
            // right now; don't leave it floating over the app the task just drove.
            withContext(Dispatchers.Main) {
                JarvisAccessibilityService.instance?.run {
                    hideStopOverlay()
                    dismissShadeIfOpen()
                }
            }
            run.mayHaveSent = loop.mayHaveSent
            run.route = model.mainRoute()
            run.code = loop.failedCodes.maxByOrNull { it.value }?.key.orEmpty()
            // Publish completion only after cleanup so an immediate next run
            // cannot have its STOP hidden by this run's delayed main-thread work.
            run.outcome = final
            notifyResult(app, final)
            // The spoken summary is produced by the (by now paused) WebView, so until the
            // user reopens JARVIS they hear nothing — measured 2026-09-23: the answer came
            // 0.5s after foregrounding, and never before. Bring it back unless the user
            // wanted to end up in the app (media, an open chat) or stopped the task.
            if (final.error != "cancelled" && !(final.ok && stayInApp)) bringToFront(app)
        }
        return null
    }

    private fun launchIntent(context: Context): Intent? =
        context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }

    /** Allowed from the background: a bound AccessibilityService exempts the app from
     *  Android's background-activity-launch limits (the same reason open_app works).
     *  Also used by DirectActions after a WhatsApp send. */
    internal suspend fun bringToFront(context: Context) = withContext(Dispatchers.Main) {
        try {
            launchIntent(context)?.let(context::startActivity)
        } catch (e: RuntimeException) {
            Log.w(TAG, "couldn't bring JARVIS back: ${e.message}")
        }
    }

    fun status(taskId: String, since: Int): JSONObject {
        val run = runs[taskId] ?: return JSONObject().put("ok", false).put("summary", "No such phone task.")
        val steps = run.steps.toList()
        val out = JSONObject()
            .put("ok", true)
            .put("taskId", taskId)
            .put("stepCount", steps.size)
            .put("steps", JSONArray(steps.drop(since.coerceIn(0, steps.size))))
            .put("benched", JSONArray(run.benched.toList()))
            .put("plan", JSONArray(run.plan))
        val o = run.outcome ?: return out.put("done", false)
        return out.put("done", true).put(
            "result",
            JSONObject()
                .put("ok", o.ok)
                .put("summary", o.summary)
                .put("error", o.error ?: JSONObject.NULL)
                .put("needsApproval", o.needsApproval)
                // The step feed, not o.steps: a crash outcome carries no steps but may have acted.
                // An unconfirmed Send counts: with acted false the brain may start the task again.
                .put("acted", run.mayHaveSent || steps.any { isActuationStep(it.optString("kind"), it.optBoolean("ok")) })
                .put("findings", JSONArray(o.findings))
                .put("verificationReceipt", o.verificationReceipt)
                // For the scorecard (brain/proof.ts): codes and names, nothing off the screen.
                .put("app", run.app)
                .put("route", run.route)
                .put("cause", EndedBy.cause(o.endedBy))
                .put("code", run.code.ifEmpty { o.endedBy }),
        )
    }

    /** Home-screen names by package, for the apps that have one: a launcher, the keyboard and
     *  the notification shade don't, and JARVIS itself never counts. */
    private class AppLabels(private val context: Context) {
        private val byPackage by lazy {
            // Letters, digits and spaces: the core keeps no other name ("Disney+" is "Disney").
            LauncherApps.all(context).associate { it.packageName to it.label.replace(NOT_IN_NAMES, " ").trim().take(60) }
        }

        // The app list can take seconds to read, so not while JARVIS's own screen is up: by the
        // next look the operator has read it anyway, to find the app the goal names.
        fun of(pkg: String): String? =
            if (pkg == context.packageName) null else byPackage[pkg]?.takeIf { it.isNotEmpty() }
    }

    /** Port of runPhoneTask's terminal bookkeeping: success must carry a well-formed
     *  receipt AND be accepted by the journal's compare-and-set, or it isn't reported. */
    private suspend fun commitTerminal(
        context: Context,
        dao: AutonomyTaskDao,
        taskId: String,
        outcome: OperatorOutcome,
    ): OperatorOutcome {
        var r = outcome
        if (r.ok && !OperatorLoop.VERIFICATION_RECEIPT_RE.matches(r.verificationReceipt)) {
            r = r.copy(
                ok = false,
                summary = "That looked done, sir, but I couldn't confirm it. Please check the screen.",
                error = "verification_unavailable",
            )
        }
        val state = when {
            r.ok -> "succeeded"
            r.error == "cancelled" -> "cancelled"
            r.needsApproval || r.error == "verification_unavailable" -> "suspended"
            else -> "failed"
        }
        val committed = finishJournalTask(context, dao, taskId, state, r.summary, if (r.ok) r.verificationReceipt else "")
        if (r.ok && !committed) {
            finishJournalTask(context, dao, taskId, "suspended", "Verified outcome could not be committed; re-observation is required.", "")
            return r.copy(
                ok = false,
                summary = "That looked done on screen, sir, but the task was closed before I could record it. Please check it.",
                error = "verification_commit_failed",
            )
        }
        return r
    }

    /** The user is usually in another app when a task ends — tell them there. */
    private fun notifyResult(context: Context, outcome: OperatorOutcome) {
        try {
            val content = launchIntent(context)?.let {
                PendingIntent.getActivity(context, 3, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            }
            val n = NotificationCompat.Builder(context, PhonePlugin.REMINDER_CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(if (outcome.ok) "JARVIS finished" else "JARVIS stopped")
                .setContentText(outcome.summary)
                .setStyle(NotificationCompat.BigTextStyle().bigText(outcome.summary))
                .setAutoCancel(true)
                .setContentIntent(content)
                .build()
            NotificationManagerCompat.from(context).notify(RESULT_NOTIFICATION_ID, n)
        } catch (e: SecurityException) {
            Log.w(TAG, "result notification not permitted: ${e.message}")
        }
    }

    // ── Journal ──

    private class DaoJournal(private val dao: AutonomyTaskDao, private val taskId: String) : OperatorJournal {
        private val stopSeqAtStart = JarvisAccessibilityService.stopTapSeq.get()

        override suspend fun checkpoint(state: String, step: Int, receipt: String, verifiedCheckpoint: String): Boolean {
            val safeReceipt = TaskJournalPayloadPolicy.safeText(receipt, 800) ?: return false
            val safeCheckpoint = TaskJournalPayloadPolicy.verifiedCheckpoint(verifiedCheckpoint) ?: return false
            return dao.checkpoint(taskId, state, step.coerceAtLeast(0), safeReceipt, System.currentTimeMillis(), safeCheckpoint) == 1
        }

        override suspend fun isStopped(): Boolean {
            // The overlay STOP also cancels through the supervisor → journal; the seq is
            // a belt-and-braces check that doesn't depend on that intent being delivered.
            if (JarvisAccessibilityService.stopTapSeq.get() != stopSeqAtStart) return true
            val row = dao.get(taskId) ?: return true
            return row.cancelRequested || row.state !in ACTIVE_STATES
        }
    }

    // ── Device ──

    /** Also drives learned-workflow replays (WorkflowRunner.kt). */
    internal class AccessibilityDevice(private val context: Context) : OperatorDevice {
        private fun svc() = JarvisAccessibilityService.instance

        /** The whole display (status and nav bars included) — the area a screenshot covers. */
        private fun screenSize(): Pair<Int, Int> {
            // DisplayManager, not WindowManager: this is an app context, not a visual one.
            val dm = context.getSystemService(Context.DISPLAY_SERVICE) as android.hardware.display.DisplayManager
            val d = dm.getDisplay(android.view.Display.DEFAULT_DISPLAY) ?: return 0 to 0
            val m = android.util.DisplayMetrics()
            @Suppress("DEPRECATION") d.getRealMetrics(m)
            return m.widthPixels to m.heightPixels
        }

        override suspend fun observe(): OpObservation {
            val s = svc() ?: return OpObservation("", emptyList(), ready = false)
            val (screenW, screenH) = screenSize()
            val hardware = mapOf("model" to Build.MODEL, "manufacturer" to Build.MANUFACTURER,
                "android_version" to Build.VERSION.RELEASE, "sdk" to Build.VERSION.SDK_INT.toString())
            // JARVIS's own screen is never acted on (only left, with open_app), and its
            // WebView is the biggest tree on the phone: walking it cost 0.9–3s per task
            // start, and its ~5k chars slowed the first model call too.
            if (s.rootInActiveWindow?.packageName?.toString() == context.packageName) {
                CompanionOverlay.screen(passwordOnScreen = false)
                return OpObservation(context.packageName, emptyList(), screenW = screenW, screenH = screenH, hardwareFacts = hardware)
            }
            val snap = s.snapshot()
            // Blip shields its eyes over a password field: JARVIS won't type in one.
            CompanionOverlay.screen(passwordOnScreen = snap.nodes.any { it.password })
            return OpObservation(
                app = snap.app,
                generation = snap.generation,
                windowId = snap.windowId,
                screenW = screenW,
                screenH = screenH,
                hardwareFacts = hardware,
                nodes = snap.nodes.map { n ->
                    OpNode(
                        index = n.index,
                        text = n.text,
                        role = n.role,
                        description = n.description,
                        id = n.id,
                        selector = n.selector,
                        windowId = n.windowId,
                        enabled = n.enabled,
                        focused = n.focused,
                        clickable = n.clickable,
                        editable = n.editable,
                        scrollable = n.scrollable,
                        checked = if (n.checkable) n.checked else null,
                        selected = n.selected,
                        password = n.password,
                        bounds = OpBounds(n.bounds.left, n.bounds.top, n.bounds.width(), n.bounds.height()),
                        path = n.path,
                        state = n.stateDescription,
                    )
                },
            )
        }

        override suspend fun screenshot(): String? {
            val s = svc() ?: return null
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
            return withTimeoutOrNull(SCREENSHOT_TIMEOUT_MS) {
                suspendCancellableCoroutine { cont ->
                    s.captureScreenshotBase64 { b64 -> if (cont.isActive) cont.resume(b64) }
                }
            }
        }

        override suspend fun openApp(name: String): OpResult {
            val s = svc()
            if (s?.isDeviceLocked() == true) {
                return OpResult(false, "The phone is locked; task suspended until unlock.", "device_locked")
            }
            // The foreground package only — a full snapshot() here walked the whole tree (~1–2s
            // each) on every 150ms poll.
            fun foreground() = svc()?.rootInActiveWindow?.packageName?.toString().orEmpty()
            val before = foreground()
            // fresh: a task starts on the app's main screen, not wherever the last task left it.
            if (!withContext(Dispatchers.IO) { launchApp(context, name, fresh = true) }) {
                return OpResult(false, "Couldn't find an app called $name.")
            }
            // An accepted launch intent is not a launched app. Wait (briefly) for the
            // foreground to actually change, so the next step sees the app — on-device
            // the operator re-opened WhatsApp because it observed the launcher instead.
            val until = SystemClock.elapsedRealtime() + LAUNCH_SETTLE_MS
            while (SystemClock.elapsedRealtime() < until) {
                val now = foreground()
                if (now.isNotEmpty() && now != before) break
                delay(150)
            }
            // ...and let its first screen finish drawing: observing a splash screen costs a
            // whole model round-trip that only says "wait".
            val settleBy = SystemClock.elapsedRealtime() + LAUNCH_QUIET_MAX_MS
            while (SystemClock.elapsedRealtime() < settleBy && (svc()?.quietForMs() ?: Long.MAX_VALUE) < LAUNCH_QUIET_MS) {
                delay(100)
            }
            return OpResult(true, "Opened $name.")
        }

        private fun receipt(t: OpTarget) = JarvisAccessibilityService.TargetReceipt(
            index = t.index,
            generation = t.generation,
            selector = t.selector,
            expectedApp = t.expectedApp,
            windowId = t.windowId,
        )

        private suspend fun act(
            block: (JarvisAccessibilityService, (JarvisAccessibilityService.ActionReceipt) -> Unit) -> Unit,
        ): OpResult {
            val s = svc() ?: return OpResult(false, "The JARVIS accessibility service isn't enabled.", "service_off")
            val r = withTimeoutOrNull(ACTION_TIMEOUT_MS) {
                suspendCancellableCoroutine<JarvisAccessibilityService.ActionReceipt> { cont ->
                    block(s) { rec -> if (cont.isActive) cont.resume(rec) }
                }
            } ?: return OpResult(false, "The phone never reported the action finishing.", "native_timeout")
            return OpResult(r.ok, r.summary, r.code)
        }

        override suspend fun tap(target: OpTarget) = act { s, done -> s.tapIndex(receipt(target), done) }
        override suspend fun longPress(target: OpTarget) = act { s, done -> s.longPressIndex(receipt(target), done) }
        override suspend fun doubleTap(target: OpTarget) = act { s, done -> s.doubleTapIndex(receipt(target), done) }
        override suspend fun setText(target: OpTarget, text: String) =
            act { s, done -> s.setTextIndex(receipt(target), text, done) }
        override suspend fun typeText(target: OpTarget, text: String) =
            act { s, done -> s.typeFocused(receipt(target), text, done) }
        override suspend fun pressEnter(target: OpTarget) = act { s, done -> s.imeEnter(receipt(target), done) }
        override suspend fun tapXY(x: Int, y: Int, generation: Long, expectedApp: String) =
            act { s, done -> s.tapXY(x, y, generation, expectedApp, done) }
        override suspend fun drag(fromX: Int, fromY: Int, toX: Int, toY: Int, generation: Long, expectedApp: String) =
            act { s, done -> s.dispatchSwipe(fromX, fromY, toX, toY, 300L, generation, expectedApp, done) }
        override suspend fun scroll(direction: String) = act { s, done -> s.scrollDir(direction, done) }
        override suspend fun appNamedIn(goal: String): String? = withContext(Dispatchers.IO) {
            appNamedInGoal(context, goal)
        }
        override suspend fun musicActive(): Boolean? =
            (context.getSystemService(Context.AUDIO_SERVICE) as? android.media.AudioManager)?.isMusicActive
        override suspend fun mediaSaved(): Int? = MediaSaves.count
        override suspend fun back() = act { s, done -> s.goBack(done) }
        override suspend fun home() = act { s, done -> s.goHome(done) }
        override suspend fun quickSettings() = act { s, done -> s.openQuickSettings(done) }
    }

    // ── Model ladder ──

    /**
     * Walks the routes in the brain's order until one answers, paced by [RoutePacer]:
     * a route that is briefly rate-limited (or that Groq's own headers say is out of
     * tokens) is skipped until it's ready, and when EVERY route is only briefly out
     * the ladder waits — in 1s slices that honour STOP — instead of reporting the
     * quota spent. Failures are reported back through [onBench] so the brain's
     * persistent quota table learns them too.
     */
    private class HttpLadderModel(
        private val routes: List<RouteSpec>,
        private val onBench: (JSONObject) -> Unit,
        private val onWait: (String) -> Unit,
        private val shouldStop: suspend () -> Boolean,
        heldMs: List<Long> = emptyList(),
    ) : OperatorModelClient {
        companion object {
            /** The route that last beat the ladder's first choice in a hedge ("provider/model#key"),
             *  kept across tasks for this process; null = the brain's order. */
            @Volatile private var fastRoute: String? = null

            /** Wait for a route only when one returns within this long — a full
             *  per-minute window, since that's what a TPM/RPM bucket can take to refill. */
            private const val MAX_SINGLE_WAIT_MS = 65_000L
            /** …and never spend more than this waiting inside one model call. */
            private const val MAX_TOTAL_WAIT_MS = 90_000L
            /** Rough output allowance added to the prompt estimate (maxOutputTokens). */
            private const val OUTPUT_TOKENS = 800
            /** Hedge a call that hasn't answered by then: typical text steps take 1.3–2.5s,
             *  steps carrying a screenshot 3.5–8s (measured 2026-09-25). */
            private const val HEDGE_TEXT_MS = 5_000L
            private const val HEDGE_IMAGE_MS = 10_000L
            /** How often a model call in flight checks STOP (the overlay polls at 250 ms too). */
            private const val STOP_POLL_MS = 250L
            private const val NO_IMAGE_NOTE = "\n\n(NOTE: the screenshot could NOT be sent on this route — work " +
                "from the element list only, ignore any mention of an attached screenshot, and don't use tap_point.)"
        }

        override val wantsImages = routes.firstOrNull()?.format == "gemini"
        private val pacer = RoutePacer(routes.size) { SystemClock.elapsedRealtime() }.apply {
            heldMs.forEachIndexed { i, ms -> hold(i, ms) }
        }
        /** Answers by route index. */
        private val answered = IntArray(routes.size)

        /** "provider/model" of the model that answered most, or "" when none did. */
        fun mainRoute(): String {
            val names = routes.indices.groupBy { "${routes[it].provider}/${routes[it].model}" }
            return names.mapValues { (_, at) -> at.sumOf { answered[it] } }
                .filterValues { it > 0 }.maxByOrNull { it.value }?.key.orEmpty()
        }

        /** Hedged requests outlive the call that lost the race until they're cut off. */
        private val hedgeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        private class HttpFail(
            val status: Int,
            val detail: String,
            val retryAfterMs: Long?,
            val timedOut: Boolean = false,
        ) : Exception(detail)

        override suspend fun next(system: String, user: String, images: List<String>, timeoutMs: Long): String =
            withContext(Dispatchers.IO) {
                // ~4 chars a token, plus the output allowance: enough to skip a route
                // whose remaining-token header says this request won't fit.
                val estTokens = (system.length + user.length) / 4 + OUTPUT_TOKENS
                var waited = 0L
                while (true) {
                    // A route that just beat the ladder's first choice in a hedge goes first.
                    val order = routes.indices.sortedBy { if (routeId(routes[it]) == fastRoute) 0 else 1 }
                    val ready = order.firstOrNull { pacer.readyIn(it, estTokens) == 0L }
                    if (ready == null) {
                        val (soonest, wait) = routes.indices
                            .map { it to pacer.readyIn(it, estTokens) }
                            .minBy { it.second }
                        if (wait > MAX_SINGLE_WAIT_MS || waited + wait > MAX_TOTAL_WAIT_MS) {
                            Log.w(
                                TAG,
                                "no route ready (waited ${waited}ms): " + routes.indices.joinToString { i ->
                                    "${routes[i].provider}/${routes[i].model}=${pacer.readyIn(i, estTokens)}ms"
                                },
                            )
                            break
                        }
                        val r = routes[soonest]
                        onWait("(waiting ${(wait + 999) / 1000}s for ${r.provider}/${r.model})")
                        if (!sleepUnlessStopped(wait + 250)) {
                            // STOP during the wait: hand back no command. The loop treats
                            // it as an unclear reply and its own STOP check ends the task.
                            return@withContext ""
                        }
                        waited += wait + 250
                        continue
                    }
                    fun fail(i: Int, e: Throwable?) {
                        val r = routes[i]
                        if (e !is HttpFail) throw e ?: ModelException("${r.provider} failed")
                        // Optional work on a shortened clock: a timeout says nothing about
                        // the route, so neither bench it nor spend more routes on it.
                        if (e.timedOut && timeoutMs < OperatorLoop.MODEL_TIMEOUT_MS) {
                            throw ModelException("${r.provider} timed out after ${timeoutMs}ms")
                        }
                        if (!retryable(e.status)) {
                            throw ModelException("${r.provider} ${e.status}: ${e.detail.take(160)}")
                        }
                        bench(i, r, e)
                    }
                    val outcomes = hedged(ready, system, user, images, timeoutMs, estTokens)
                    // STOP cut the request off (hedged's watcher): no command, and the
                    // dropped connection says nothing about the route, so nothing is benched.
                    if (shouldStop()) return@withContext ""
                    outcomes.firstNotNullOfOrNull { (i, o) -> o.getOrNull()?.let { i to it } }?.let { (from, answer) ->
                        answered[from]++
                        // A route that failed before the answer arrived still failed.
                        outcomes.forEach { (i, o) ->
                            (o.exceptionOrNull() as? HttpFail)?.takeIf { retryable(it.status) }?.let { bench(i, routes[i], it) }
                        }
                        return@withContext answer
                    }
                    outcomes.forEach { (i, o) -> fail(i, o.exceptionOrNull()) }
                }
                val limited = pacer.allRateLimited(estTokens)
                throw ModelException(
                    if (limited) "All models are rate limited." else "No model could answer. Try again later.",
                    rateLimited = limited,
                    transient = true,
                )
            }

        private fun routeId(r: RouteSpec) = "${r.provider}/${r.model}#${r.keyIndex}"

        /** The in-flight connection of one request, so a hedge's loser can be cut off. */
        private class Call {
            @Volatile var conn: HttpURLConnection? = null
        }

        /**
         * Ask route [first]; if it hasn't answered within the hedge delay, also ask the next
         * ready route (preferring a different model) and take whichever answers first; the
         * loser is disconnected. Free-tier latency has a long tail — 2026-09-25 saw 20.9s and
         * 17.5s from a route that usually answers in ~2s — and a second request only goes
         * out on that tail. Returns outcomes in arrival order, ending at the first success.
         */
        private suspend fun hedged(
            first: Int,
            system: String,
            user: String,
            images: List<String>,
            timeoutMs: Long,
            estTokens: Int,
        ): List<Pair<Int, Result<String>>> {
            val callA = Call()
            val callB = Call()
            // STOP cuts the request(s) in flight off instead of waiting them out: a step's
            // call can take up to its 90s ceiling, and STOP used to wait for it. Disconnecting
            // makes the read throw; next() then sees STOP and returns no command.
            val stopWatch = hedgeScope.launch {
                while (true) {
                    delay(STOP_POLL_MS)
                    // A failed journal read must not crash the process from this child.
                    if (runCatching { shouldStop() }.getOrDefault(false)) {
                        callA.conn?.disconnect()
                        callB.conn?.disconnect()
                    }
                }
            }
            try {
                return hedgedRace(first, callA, callB, system, user, images, timeoutMs, estTokens)
            } finally {
                stopWatch.cancel()
            }
        }

        private suspend fun hedgedRace(
            first: Int,
            callA: Call,
            callB: Call,
            system: String,
            user: String,
            images: List<String>,
            timeoutMs: Long,
            estTokens: Int,
        ): List<Pair<Int, Result<String>>> {
            val a = hedgeScope.async { runCatching { post(first, routes[first], system, user, images, timeoutMs, callA) } }
            val delayMs = if (images.isEmpty()) HEDGE_TEXT_MS else HEDGE_IMAGE_MS
            // Optional work on a shortened clock is never worth a second request.
            val early = if (timeoutMs < OperatorLoop.MODEL_TIMEOUT_MS) a.await() else withTimeoutOrNull(delayMs) { a.await() }
            if (early != null) return listOf(first to early)
            val alt = routes.indices.filter { it != first && pacer.readyIn(it, estTokens) == 0L }
                .let { ready -> ready.firstOrNull { routes[it].model != routes[first].model } ?: ready.firstOrNull() }
                ?: return listOf(first to a.await())
            Log.i(TAG, "${routes[first].provider}/${routes[first].model} slow (>${delayMs}ms) — also asking ${routes[alt].provider}/${routes[alt].model}")
            val b = hedgeScope.async { runCatching { post(alt, routes[alt], system, user, images, timeoutMs, callB) } }
            val done = select<Pair<Int, Result<String>>> {
                a.onAwait { first to it }
                b.onAwait { alt to it }
            }
            if (done.second.isSuccess) {
                // The race winner goes first from now on — this task and the next ones: on
                // 2026-09-26 gemini-3.5-flash-lite took 5–13s on every call while
                // 2.5-flash-lite answered the hedge in ~1.4s, call after call. A promoted route
                // that turns slow gets hedged in turn and loses its seat to the next winner.
                fastRoute = routeId(routes[done.first])
                Log.i(TAG, "hedge won by ${routeId(routes[done.first])}")
                (if (done.first == first) callB else callA).conn?.disconnect()
                return listOf(done)
            }
            return listOf(done, if (done.first == first) alt to b.await() else first to a.await())
        }

        /** False if STOP arrived during the wait. */
        private suspend fun sleepUnlessStopped(ms: Long): Boolean {
            var left = ms
            while (left > 0) {
                if (shouldStop()) return false
                val slice = minOf(1_000L, left)
                delay(slice)
                left -= slice
            }
            return !shouldStop()
        }

        /** errorClass.isRetryable plus 400: a native body is model-specific, and a 400
         *  from the first route used to end the whole task (2026-09-25, thinkingBudget). */
        private fun retryable(status: Int) =
            status == 0 || status >= 500 || status in setOf(400, 401, 403, 404, 408, 409, 410, 413, 422, 429)

        private fun bench(i: Int, r: RouteSpec, e: HttpFail) {
            val sameModel = routes.indices.filter { routes[it].model == r.model }
            val forMs = pacer.noteFailure(i, e.status, e.detail, e.retryAfterMs, sameModel)
            val shown = if (forMs >= RoutePacer.GONE) "for this task" else "${forMs / 1000}s"
            // Which quota ran out (tokens vs requests per minute) decides whether shorter
            // prompts or fewer calls would help; Gemini names it in the body.
            val quota = Regex("\"quotaId\":\\s*\"([^\"]+)\"").find(e.detail)?.groupValues?.get(1).orEmpty()
            Log.w(
                TAG,
                "route ${r.provider}/${r.model}#${r.keyIndex} benched $shown: ${e.status} " +
                    "window=${RoutePacer.limitWindow(e.detail)} retryAfter=${e.retryAfterMs} quota=$quota " +
                    e.detail.replace(Regex("\\s+"), " ").take(240),
            )
            onBench(
                JSONObject()
                    .put("provider", r.provider)
                    .put("model", r.model)
                    .put("keyIndex", r.keyIndex)
                    .put("status", e.status)
                    // Long enough for the brain to see the quota window (limitWindow).
                    .put("detail", e.detail.take(2_000))
                    .put("retryAfterMs", e.retryAfterMs ?: JSONObject.NULL),
            )
        }

        private fun post(
            i: Int,
            r: RouteSpec,
            system: String,
            user: String,
            images: List<String>,
            timeoutMs: Long,
            call: Call? = null,
        ): String {
            // The screenshot only travels in the Gemini body. When the ladder falls through
            // to an OpenAI-format route, say so — the prompt promised one, and a model told
            // "attached" invents tap_point coordinates for an image it never got.
            val body = if (r.format == "gemini") {
                geminiBody(r.model, system, user, images)
            } else {
                openAiBody(r, system, if (images.isEmpty()) user else user + NO_IMAGE_NOTE)
            }
            val conn = try {
                (URL(LabNet.url(r.url)).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 15_000
                    readTimeout = timeoutMs.toInt()
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    r.headers.forEach { (k, v) -> setRequestProperty(k, v) }
                }.also { call?.conn = it }
            } catch (e: IOException) {
                throw HttpFail(0, "connection failed: ${e.message}", null)
            }
            try {
                conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                val code = conn.responseCode
                val tokensLeft = conn.getHeaderField("x-ratelimit-remaining-tokens")
                val tokensReset = conn.getHeaderField("x-ratelimit-reset-tokens")
                pacer.noteHeaders(i, tokensLeft, tokensReset)
                // Every response, not just Groq's: which route answered is the first
                // thing a failed run's log needs to say.
                Log.d(
                    TAG,
                    "${r.provider}/${r.model}#${r.keyIndex} HTTP $code" +
                        if (tokensLeft != null) " tokens left=$tokensLeft reset=$tokensReset" else "",
                )
                val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader()?.use { it.readText() }.orEmpty()
                if (code !in 200..299) {
                    val retryAfter = RoutePacer.retryAfterMs(conn.getHeaderField("Retry-After"), text)
                    throw HttpFail(code, text.take(2_000), retryAfter)
                }
                val json = JSONObject(text)
                val reply = if (r.format == "gemini") {
                    val parts = json.optJSONArray("candidates")?.optJSONObject(0)
                        ?.optJSONObject("content")?.optJSONArray("parts") ?: JSONArray()
                    // Skip thought parts: Gemma 4 returns them regardless of includeThoughts.
                    (0 until parts.length()).mapNotNull { parts.optJSONObject(it) }
                        .filterNot { it.optBoolean("thought") }
                        .joinToString("") { it.optString("text") }.trim()
                } else {
                    // optString, not getString: a JSON null content must read as "", not "null".
                    val msg = json.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")
                    if (msg == null || msg.isNull("content")) "" else msg.optString("content").trim()
                }
                // An empty 200 is a failed call, not an answer — OpenRouter's free nemotron
                // returned three in a row (2026-09-23) and each one burned a step as an
                // "unclear reply" until the task gave up with four routes still untried.
                if (reply.isEmpty()) throw HttpFail(502, "empty reply: $text", null)
                return reply
            } catch (e: HttpFail) {
                throw e
            } catch (e: java.net.SocketTimeoutException) {
                throw HttpFail(0, "timed out after ${timeoutMs}ms", null, timedOut = true)
            } catch (e: IOException) {
                throw HttpFail(0, "network: ${e.message}", null)
            } finally {
                conn.disconnect()
            }
        }

        private fun geminiBody(model: String, system: String, user: String, images: List<String>): JSONObject {
            val parts = JSONArray().put(JSONObject().put("text", user))
            images.forEach { parts.put(JSONObject().put("inlineData", JSONObject().put("mimeType", "image/jpeg").put("data", it))) }
            val gen = JSONObject().put("maxOutputTokens", 800)
            // One small JSON command per step is mechanical — thinking is pure latency.
            thinkingOff(model)?.let { gen.put("thinkingConfig", it) }
            return JSONObject()
                .put("contents", JSONArray().put(JSONObject().put("role", "user").put("parts", parts)))
                .put("systemInstruction", JSONObject().put("parts", JSONArray().put(JSONObject().put("text", system))))
                .put("generationConfig", gen)
        }

        private fun openAiBody(r: RouteSpec, system: String, user: String): JSONObject {
            val body = JSONObject()
                .put("model", r.model)
                .put(
                    "messages",
                    JSONArray()
                        .put(JSONObject().put("role", "system").put("content", system))
                        .put(JSONObject().put("role", "user").put("content", user)),
                )
                .put(r.maxTokensField, 800)
            // Only where the brain says the provider takes it — a plain llama 400s on it.
            if (r.reasoningEffort.isNotEmpty()) body.put("reasoning_effort", r.reasoningEffort)
            return body
        }
    }
}

/** The least-thinking config each Gemini generation accepts (measured 2026-09-25):
 *  2.5 takes thinkingBudget=0 and 400s on thinkingLevel; 3.x 400s on budget 0
 *  (3.5-flash-lite) and takes thinkingLevel="minimal". Gemma 4 takes minimal|high
 *  only (400s on a budget). Older models take neither. */
internal fun thinkingOff(model: String): JSONObject? = when {
    Regex("gemma-4", RegexOption.IGNORE_CASE).containsMatchIn(model) ->
        JSONObject().put("thinkingLevel", "minimal")
    Regex("gemini-2\\.5", RegexOption.IGNORE_CASE).containsMatchIn(model) ->
        JSONObject().put("thinkingBudget", 0)
    Regex("gemini-[3-9]", RegexOption.IGNORE_CASE).containsMatchIn(model) ->
        JSONObject().put("thinkingLevel", "minimal")
    else -> null
}

/** Launcher label → activity, built once per process and rebuilt when a lookup misses (an
 *  app installed since). `loadLabel` costs ~20–40 ms an app, so a scan of every app took
 *  ~3s on the M15 — and a task used to pay it twice (the goal's app name, then open_app). */
internal object LauncherApps {
    class App(val label: String, val packageName: String, val className: String)

    @Volatile private var cache: List<App>? = null

    @Synchronized
    fun all(context: Context, refresh: Boolean = false): List<App> {
        if (!refresh) cache?.let { return it }
        val pm = context.packageManager
        val launcher = Intent(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) }
        return pm.queryIntentActivities(launcher, 0).mapNotNull { r ->
            val info = r.activityInfo ?: return@mapNotNull null
            // Invisible format characters (direction marks) in a label defeat whole-word matching.
            App(r.loadLabel(pm).toString().replace(Regex("\\p{Cf}"), "").trim(), info.packageName, info.name)
        }.also { cache = it }
    }
}

/** The launchable app the goal's FIRST part names ("open Spotify and…"), or null when that part
 *  names none, or several without saying which to open — the matching is OperatorCore's
 *  [appToOpenFirst], unit-tested on the JVM. JARVIS itself never counts. */
internal fun appNamedInGoal(context: Context, goal: String): String? {
    val labels = LauncherApps.all(context).filter { it.packageName != context.packageName }.map { it.label }
    return appToOpenFirst(goal, labels).also { Log.i("JarvisOperator", "app the goal's first part names: $it") }
}

/** Resolve a user-facing app name (or package) to its launcher activity and start it.
 *  [fresh]: return to the app's main screen (CLEAR_TOP on its launcher activity) instead of
 *  resuming the page it was last on — Settings reopened on "Storage" left by the previous
 *  task, and the operator looped "home → open Settings" trying to get out (2026-09-26). The
 *  app keeps running (music keeps playing); only the screens above its main one close. */
internal fun launchApp(context: Context, name: String, fresh: Boolean = false): Boolean {
    val target = name.trim().lowercase()
    if (target.isEmpty()) return false
    fun find(apps: List<LauncherApps.App>) =
        apps.firstOrNull { it.label.lowercase() == target }
            ?: apps.firstOrNull { it.label.lowercase().contains(target) }
            ?: apps.firstOrNull { it.packageName.lowercase().contains(target) || it.className.lowercase().contains(target) }
    val cached = find(LauncherApps.all(context))
    fun start(app: LauncherApps.App): Boolean = try {
        context.startActivity(
            Intent(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_LAUNCHER)
                setClassName(app.packageName, app.className)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
                if (fresh) addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)
            },
        )
        true
    } catch (_: android.content.ActivityNotFoundException) {
        false // uninstalled since the cache was built
    }
    if (cached != null && start(cached)) return true
    val fresh = find(LauncherApps.all(context, refresh = true)) ?: return false
    return start(fresh)
}

/** The one terminal-transition path for the journal, shared by the task_finish
 *  command and the native operator. Returns whether the journal accepted it. */
internal suspend fun finishJournalTask(
    context: Context,
    dao: AutonomyTaskDao,
    taskId: String,
    state: String,
    result: String,
    verificationReceipt: String,
): Boolean {
    val safeResult = TaskJournalPayloadPolicy.safeText(result, 2_000)
        ?: "Sensitive result omitted from the durable journal."
    val now = System.currentTimeMillis()
    val changed = when (state) {
        "succeeded" -> dao.finishSucceeded(taskId, safeResult, verificationReceipt, sha256Hex(verificationReceipt), now)
        "cancelled" -> dao.cancel(taskId, now)
        else -> dao.finishWithoutSuccess(taskId, state, safeResult, now)
    }
    if (changed == 1) {
        if (state == "cancelled") {
            JarvisAccessibilityService.instance?.cancelAllActions()
            AutonomySupervisorService.cancel(context, taskId)
        } else {
            AutonomySupervisorService.finish(context, taskId)
        }
    }
    return changed == 1
}

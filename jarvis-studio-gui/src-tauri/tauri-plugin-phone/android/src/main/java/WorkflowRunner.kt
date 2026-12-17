package com.jarvis.phone

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * Runs a learned workflow natively ([WorkflowRun], WorkflowCore.kt) and keeps its
 * result until JS polls it (`workflow_run status`). Native for the same reason as the
 * operator: the replay drives another app, so JARVIS's WebView is paused while it runs
 * (CLAUDE.md rule 11). One replay at a time, and never alongside the operator or a
 * recording, since all three drive the same screen.
 */
internal object WorkflowRunner {
    private const val TAG = "JarvisWorkflow"

    private val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.Default + CoroutineExceptionHandler { _, e -> Log.e(TAG, "replay failed", e) },
    )

    private class Run(val runId: String) {
        val steps = CopyOnWriteArrayList<JSONObject>()
        @Volatile var outcome: WfOutcome? = null
        @Volatile var cancelled = false
    }

    @Volatile private var current: Run? = null

    fun isRunning(): Boolean = current?.let { it.outcome == null } ?: false

    /** The installed version of [packageName], which the JS store matches against the
     *  workflow's app constraint before it lets a replay start. */
    fun environment(context: Context, packageName: String): JSONObject = try {
        val info = context.packageManager.getPackageInfo(packageName, 0)
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
        JSONObject().put("ok", true).put("packageName", packageName).put("versionCode", code).put("versionName", info.versionName.orEmpty())
    } catch (_: PackageManager.NameNotFoundException) {
        JSONObject().put("ok", false).put("summary", "That app isn't installed.")
    }

    /** Starts a replay; returns null, or why it can't start. */
    fun start(
        context: Context,
        workflowJson: String,
        paramsJson: String,
        runId: String,
        routesJson: String = "",
        appLabel: String = "",
        /** The App Atlas switch (off by default): without it a brink is never asked
         *  about (the run stops before Send) and nothing is repaired. */
        atlas: Boolean = false,
    ): String? {
        if (JarvisAccessibilityService.instance == null) return "The JARVIS accessibility service isn't enabled."
        val workflow = try {
            Workflow.parse(JSONObject(workflowJson))
        } catch (e: Exception) {
            return "This workflow can't be replayed: ${e.message}"
        }
        val params = try {
            JSONObject(paramsJson).let { o -> o.keys().asSequence().associateWith { o.optString(it) } }
        } catch (_: Exception) {
            return "The workflow's values weren't readable."
        }
        val env = environment(context, workflow.packageName)
        if (!env.optBoolean("ok")) return env.optString("summary")
        val run = Run(runId)
        synchronized(this) {
            if (isRunning() || NativeOperator.isRunning() || DemoRecorder.active) return "Another phone task is running."
            current = run
        }
        val app = context.applicationContext
        val stopSeq = JarvisAccessibilityService.stopTapSeq.get()
        val routes = if (routesJson.isBlank()) emptyList() else NativeOperator.parseRoutes(routesJson)
        val stopped = { run.cancelled || JarvisAccessibilityService.stopTapSeq.get() != stopSeq }
        val onStep: (String, Boolean, String) -> Unit = { line, ok, kind ->
            run.steps += JSONObject().put("line", line).put("ok", ok).put("kind", kind)
            CompanionOverlay.step(kind, ok)
            if (ok) Log.i(TAG, line) else Log.w(TAG, line)
        }
        val approve: (suspend (String) -> OperatorAnswer)? = if (!atlas || workflow.brink == null) null else { reason ->
            Decisions.approveForTask(app, reason) { stopped() }
        }
        val repair: (suspend (WfStep, String) -> WfSelector?)? = if (!atlas || routes.isEmpty()) null else { step, intent ->
            NativeOperator.repairStep(app, routes, workflow.packageName, step, intent, stopped, onStep)
        }
        scope.launch {
            CompanionOverlay.reset()
            withContext(Dispatchers.Main) { JarvisAccessibilityService.instance?.showStopOverlay() }
            val outcome = WorkflowRun(
                device = NativeOperator.AccessibilityDevice(app),
                workflow = workflow,
                params = params,
                runId = runId,
                versionCode = env.optLong("versionCode"),
                versionName = env.optString("versionName"),
                shouldStop = stopped,
                onStep = onStep,
                // App Atlas: the step JARVIS asks about first (Send) is asked on an F4
                // decision, never pressed without that OK; unlock-required, private lock screen.
                approve = approve,
                // A step that no longer matches is worked out again by the operator, when
                // the brain handed over its model routes (App Atlas self-healing).
                repair = repair,
                appLabel = appLabel.trim().take(40).ifEmpty { workflow.packageName },
            ).run()
            withContext(Dispatchers.Main) { JarvisAccessibilityService.instance?.hideStopOverlay() }
            Log.i(TAG, "replay $runId ${outcome.kind}: ${outcome.summary}")
            run.outcome = outcome
            // The result is shown (and recorded) by JARVIS, so bring it back unless stopped,
            // or unless the playbook ends on a tap left to the user (Send): then the app
            // stays in front with it ready to press.
            val leftToUser = outcome.ok &&
                (workflow.handoffLabel.isNotEmpty() || (workflow.brink != null && outcome.brink !in setOf("pressed", "unverified")))
            if (outcome.kind != "cancelled" && !leftToUser) NativeOperator.bringToFront(app)
        }
        return null
    }

    fun cancel() {
        current?.cancelled = true
    }

    fun status(runId: String, since: Int): JSONObject {
        val run = current?.takeIf { it.runId == runId }
            ?: return JSONObject().put("ok", false).put("summary", "No such replay.")
        val steps = run.steps.toList()
        val out = JSONObject()
            .put("ok", true)
            .put("runId", runId)
            .put("stepCount", steps.size)
            .put("steps", JSONArray(steps.drop(since.coerceIn(0, steps.size))))
        val o = run.outcome ?: return out.put("done", false)
        return out.put("done", true).put(
            "result",
            JSONObject()
                .put("ok", o.ok)
                .put("kind", o.kind)
                .put("summary", o.summary)
                .put("driftReason", o.driftReason)
                .put("receipt", o.receipt ?: JSONObject.NULL)
                .put("brink", o.brink)
                .put("repairs", o.repairs)
                .put("stepsMs", o.stepsMs),
        )
    }
}

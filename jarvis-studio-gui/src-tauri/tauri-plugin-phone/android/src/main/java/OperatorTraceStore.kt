package com.jarvis.phone

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import java.io.File
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * Where finished operator traces wait (MASTERPLAN F6; OperatorTrace.kt says what one keeps),
 * until the user makes one a playbook or they expire.
 *
 *   • Off until the user turns on "Keep the steps for 14 days" in Automations ▸ After a phone task
 *     (`demonstration trace_config`). Turning it off deletes every trace.
 *   • Only a task the checker passed and the journal committed is kept (NativeOperator).
 *   • On this phone only: one JSON file in noBackupFilesDir, never in a backup, never sent.
 *   • The newest [MAX_TRACES], each for [MAX_AGE_MS]; the goal is cut to [MAX_GOAL] chars.
 *     `goalSlots` count words of the whole goal, so a reader needs that goal, not the cut
 *     one, to place them (atlasSkills.ts `learnFromTask` has it).
 *
 * Read and written only through the `demonstration` command's trace_* actions, which the
 * Memory view calls: no model tool or remote path reaches them.
 */
internal object OperatorTraceStore {
    private const val TAG = "JarvisTrace"
    private const val PREFS = "operator_traces_v1"
    private const val FILE = "operator_traces_v1.json"
    const val MAX_TRACES = 20
    const val MAX_AGE_MS = 14L * 24 * 60 * 60 * 1000
    const val MAX_GOAL = 120

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun file(ctx: Context) = File(ctx.noBackupFilesDir, FILE)

    fun enabled(ctx: Context): Boolean = prefs(ctx).getBoolean("enabled", false)

    @Synchronized
    fun setEnabled(ctx: Context, on: Boolean) {
        prefs(ctx).edit().putBoolean("enabled", on).apply()
        if (!on) clear(ctx)
    }

    @Synchronized
    fun list(ctx: Context, now: Long = System.currentTimeMillis()): JSONArray {
        val f = file(ctx)
        if (!f.exists()) return JSONArray()
        val all = try {
            JSONArray(f.readText())
        } catch (e: Exception) {
            Log.w(TAG, "unreadable traces dropped: ${e.message}")
            f.delete()
            return JSONArray()
        }
        val fresh = prune(all, now)
        if (fresh.length() != all.length()) write(ctx, fresh)
        return fresh
    }

    /** Keep the trace of a task that just passed the checker. No-op when learning is off. */
    @Synchronized
    fun save(ctx: Context, trace: OperatorTrace, goal: String, now: Long = System.currentTimeMillis()) {
        if (!enabled(ctx)) return
        val recording = trace.finish() ?: return
        val pkg = recording.optString("package")
        if (pkg.isEmpty() || pkg == ctx.packageName) return
        val (label, code) = try {
            val pm = ctx.packageManager
            val info = pm.getPackageInfo(pkg, 0)
            val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
            info.applicationInfo?.loadLabel(pm)?.toString().orEmpty() to code
        } catch (_: PackageManager.NameNotFoundException) {
            return
        }
        recording
            .put("id", "tr_" + UUID.randomUUID().toString().replace("-", "").take(16))
            .put("goal", goal.trim().take(MAX_GOAL))
            .put("finishedAt", now)
            .put("appLabel", label)
            .put("versionCode", code)
        val kept = JSONArray().put(recording)
        val old = list(ctx, now)
        for (i in 0 until old.length()) if (kept.length() < MAX_TRACES) kept.put(old.get(i))
        write(ctx, kept)
        Log.i(TAG, "kept a trace of ${recording.optJSONArray("events")?.length() ?: 0} steps in $pkg")
    }

    @Synchronized
    fun delete(ctx: Context, id: String): Boolean {
        val all = list(ctx)
        val out = JSONArray()
        for (i in 0 until all.length()) all.optJSONObject(i)?.takeIf { it.optString("id") != id }?.let(out::put)
        write(ctx, out)
        return out.length() != all.length()
    }

    @Synchronized
    fun clear(ctx: Context) {
        file(ctx).delete()
    }

    /** Newest first, at most [MAX_TRACES], none older than [MAX_AGE_MS]. */
    fun prune(all: JSONArray, now: Long): JSONArray {
        val items = (0 until all.length()).mapNotNull { all.optJSONObject(it) }
            .filter { now - it.optLong("finishedAt") in 0..MAX_AGE_MS }
            .sortedByDescending { it.optLong("finishedAt") }
            .take(MAX_TRACES)
        return JSONArray().apply { items.forEach(::put) }
    }

    private fun write(ctx: Context, traces: JSONArray) {
        val f = file(ctx)
        if (traces.length() == 0) {
            f.delete()
            return
        }
        val tmp = File(f.parentFile, "$FILE.tmp")
        tmp.writeText(traces.toString())
        if (!tmp.renameTo(f)) {
            f.delete()
            tmp.renameTo(f)
        }
    }

    /** The `demonstration` command's trace_* actions. */
    fun command(ctx: Context, action: String, options: JSONObject): JSONObject = when (action) {
        "trace_status" -> JSONObject().put("ok", true).put("enabled", enabled(ctx)).put("count", list(ctx).length())
        "trace_config" -> {
            val on = options.optBoolean("enabled", false)
            setEnabled(ctx, on)
            JSONObject().put("ok", true).put("enabled", on)
                .put("summary", if (on) "I'll keep the steps of phone tasks I finish." else "Off, and every kept task is deleted.")
        }
        "trace_list" -> JSONObject().put("ok", true).put("traces", list(ctx))
        "trace_delete" -> JSONObject().put("ok", delete(ctx, options.optString("id")))
        "trace_clear" -> {
            clear(ctx)
            JSONObject().put("ok", true)
        }
        else -> JSONObject().put("ok", false).put("summary", "Unknown trace action.")
    }
}

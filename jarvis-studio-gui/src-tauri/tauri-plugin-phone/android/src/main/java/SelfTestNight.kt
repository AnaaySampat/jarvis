package com.jarvis.phone

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.TimeZone
import java.util.concurrent.TimeUnit

/**
 * The overnight self-test (MASTERPLAN idea 11, first slice). Settings ▸ Diagnostics has a
 * switch beside Run self-test (off by default); when it's on, once a night between 01:00
 * and 05:00, while the phone charges and sits unused, this runs the checks that are safe
 * with nobody watching and JARVIS closed, and keeps the night's file beside the last six.
 *
 * One WorkManager job (charging + device idle), re-armed by itself for the next night.
 * The WebView is never needed: the probes are read here, and the verdicts, the file and
 * the morning notice come from the Rust core over JNI (`setup.overnight_test`, the
 * button's `setup.self_test` from the other side). When the core can't answer, the night
 * is recorded as a failure, never a pass (SelfTestNightCore.fallback).
 *
 * Nothing seen or heard at night: no torch, no sound, no vibration, no screen. The one
 * check that changes anything, the media volume, steps it once (only when nothing plays
 * and no call is up), reads it back and puts it back; the original is committed first,
 * so a process death mid-check still gets it put back on the next try, unless someone has
 * moved it since. Once a night: a night that was started and didn't finish is recorded
 * as stopped partway and never run again. Only a night with a failure leaves a notice,
 * posted at 08:00, silent and hidden on the lock screen.
 */
object SelfTestNight {
    private const val TAG = "SelfTestNight"
    private const val PREFS = "jarvis_self_test_night"
    private const val ENABLED = "enabled"
    private const val STARTED = "started"
    private const val FINISHED = "finished"
    private const val PENDING = "pending_volume"
    private const val NOTICE = "notice"
    private const val WAKE = "wake_wanted"
    private const val WORK = "jarvis-self-test-night"
    private const val NOTICE_WORK = "jarvis-self-test-notice"
    private const val DIR = "self_test"
    private const val CHANNEL_ID = "jarvis_self_test"
    private const val NOTIFICATION_ID = 7212

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun dir(ctx: Context) = File(ctx.noBackupFilesDir, DIR)

    // ── The switch (self_test_nightly) ──

    /** "on", "off" or "get": the switch afterwards. Turning it on arms tonight (or the
     *  next window); "get" re-arms only if WorkManager lost the job. Off keeps the nights. */
    fun config(ctx: Context, action: String): Boolean {
        val p = prefs(ctx)
        when (action) {
            "on" -> {
                p.edit().putBoolean(ENABLED, true).commit()
                arm(ctx, ExistingWorkPolicy.REPLACE)
            }
            "off" -> {
                p.edit().putBoolean(ENABLED, false).remove(NOTICE).commit()
                WorkManager.getInstance(ctx).cancelUniqueWork(WORK)
                WorkManager.getInstance(ctx).cancelUniqueWork(NOTICE_WORK)
            }
            else -> if (enabled(ctx)) arm(ctx, ExistingWorkPolicy.KEEP)
        }
        return enabled(ctx)
    }

    fun enabled(ctx: Context) = prefs(ctx).getBoolean(ENABLED, false)

    /** The kept nights' files, newest first. */
    fun nights(ctx: Context): JSONArray {
        val files = dir(ctx).listFiles()?.map { it.name }.orEmpty()
        return JSONArray().apply {
            SelfTestNightCore.kept(files).forEach { name ->
                runCatching { JSONObject(File(dir(ctx), name).readText()) }.getOrNull()?.let { put(it) }
            }
        }
    }

    /** start_wake_word / stop_wake_word: whether JARVIS wants the wake word listening, so
     *  a night that finds it deaf knows if that's a failure or just switched off. */
    fun noteWake(ctx: Context, on: Boolean) {
        prefs(ctx).edit().putBoolean(WAKE, on).apply()
    }

    private fun wakeWanted(ctx: Context): Boolean? =
        prefs(ctx).takeIf { it.contains(WAKE) }?.getBoolean(WAKE, false)

    // ── When ──

    /** One wake, at the next window (or now, if tonight's is open and not run), no earlier
     *  than [from]. */
    private fun arm(ctx: Context, policy: ExistingWorkPolicy, from: Long = System.currentTimeMillis()) {
        val now = System.currentTimeMillis()
        val started = prefs(ctx).getString(STARTED, "").orEmpty()
        val at = SelfTestNightCore.nextStart(maxOf(now, from), TimeZone.getDefault(), started)
        val request = OneTimeWorkRequestBuilder<SelfTestNightWorker>()
            .setInitialDelay((at - now).coerceAtLeast(0L), TimeUnit.MILLISECONDS)
            .setConstraints(
                Constraints.Builder()
                    .setRequiresCharging(true)
                    // Unused for a while (screen off): nobody is there to see or hear it.
                    .setRequiresDeviceIdle(true)
                    .build(),
            )
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork(WORK, policy, request)
    }

    /** The job woke (charging, idle). Put back what an interrupted run left, record that
     *  run, and run tonight if it's due and the screen is off. Answers whether tonight was
     *  put off because the screen was on. */
    internal suspend fun onWake(ctx: Context): Boolean {
        if (!enabled(ctx)) return false
        val restored = restorePending(ctx)
        val p = prefs(ctx)
        val started = p.getString(STARTED, "").orEmpty()
        SelfTestNightCore.interrupted(started, p.getString(FINISHED, "").orEmpty())?.let { night ->
            Log.i(TAG, "night $night stopped partway; recorded, not run again")
            val probes = JSONObject().put("interrupted", true).put("restore", restored)
            judge(ctx, night, probes)
            p.edit().putString(FINISHED, night).commit()
        }
        val now = System.currentTimeMillis()
        val night = SelfTestNightCore.toRun(now, TimeZone.getDefault(), started)
        if (night == null) return false
        val power = ctx.getSystemService(PowerManager::class.java)
        if (power?.isInteractive != false) return true
        run(ctx, night)
        return false
    }

    /** After a wake that ended (well or not; a stopped one is retried by WorkManager):
     *  the next one, [deferred] by a while when the screen was on. From inside the running
     *  job, so appended: it starts after this one ends. */
    internal fun rearm(ctx: Context, deferred: Boolean) {
        val from = System.currentTimeMillis() + if (deferred) SelfTestNightCore.DEFER_MS else 0L
        if (enabled(ctx)) arm(ctx, ExistingWorkPolicy.APPEND_OR_REPLACE, from)
    }

    // ── The run ──

    private suspend fun run(ctx: Context, night: String) {
        // Before anything is touched: this night is taken, whatever happens next.
        prefs(ctx).edit().putString(STARTED, night).commit()
        Log.i(TAG, "night $night: running")
        val ms = JSONObject()
        suspend fun <T> timed(id: String, probe: suspend () -> T): T {
            val t0 = System.nanoTime()
            try {
                return probe()
            } finally {
                ms.put(id, (System.nanoTime() - t0) / 1_000_000)
            }
        }
        val probes = JSONObject()
        probes.put("core_answers", timed("core") {
            JSONArray(SelfTestNightCore.CORE_QUESTIONS.map { (op, arg) ->
                SelfTestNightCore.answer(RustCore.bridge(SelfTestNightCore.request(op, arg)))
            })
        })
        probes.put("storage", timed("storage") { storageRoundTrip(ctx) })
        probes.put("readers", timed("plan_readers") {
            JSONArray(SelfTestNightCore.READER_PLANS.map { (plan, ok) ->
                JSONObject().put("plan", JSONObject(plan)).put("expect_ok", ok)
                    .put("kotlin", SelfTestNightCore.verdictJson(PlanCore.check(plan)))
            })
        })
        val health = runCatching { EcosystemHealth.status(ctx, accessibilityOn(ctx)) }.getOrNull()
        val perms = health?.optJSONObject("permissions")
        fun flag(o: JSONObject?, key: String): Any = o?.opt(key) as? Boolean ?: JSONObject.NULL
        probes.put("accessibility", flag(perms, "accessibility"))
            .put("microphone", flag(perms, "microphone"))
            .put("battery_exempt", flag(health, "batteryExempt"))
            .put("background_restricted", flag(health, "backgroundRestricted"))
            .put("wake_word_on", wakeWanted(ctx) ?: JSONObject.NULL)
            .put("wake_listening", WakeWordService.isListening)
        timed("keys") {
            probes.put("routes", ModelPlan.load(ctx).size)
                .put("usable_routes", runCatching { ModelPlan.routes(ctx).size }.getOrDefault(0))
        }
        val (volume, skip) = timed("volume") { volumeReadBack(ctx, night) }
        probes.put("volume", volume ?: JSONObject.NULL).put("volume_skip", skip)
        probes.put("interrupted", false).put("restore", "").put("ms", ms)
        judge(ctx, night, probes)
        prefs(ctx).edit().putString(FINISHED, night).commit()
    }

    /** The core's verdicts on [probes], kept as [night]'s file, and the morning notice. */
    private fun judge(ctx: Context, night: String, probes: JSONObject) {
        val buildId = buildId(ctx)
        val at = SelfTestNightCore.isoInstant(System.currentTimeMillis())
        val reply = RustCore.bridge(SelfTestNightCore.overnightRequest(probes, buildId, at, night))
        val out = SelfTestNightCore.outcome(reply)
            ?: SelfTestNightCore.fallback(buildId, at, night).also { Log.w(TAG, "the core didn't judge night $night") }
        save(ctx, night, out.file)
        if (out.notice) scheduleNotice(ctx, night, out.noticeTitle, out.noticeText)
    }

    /** As the button's file names the build (selfTest.ts). */
    private fun buildId(ctx: Context): String {
        val version = runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName }.getOrNull()
        return "JARVIS ${version.orEmpty()} (Android API ${Build.VERSION.SDK_INT})"
    }

    private fun save(ctx: Context, night: String, file: JSONObject) {
        try {
            val d = dir(ctx).apply { mkdirs() }
            val tmp = File(d, "${SelfTestNightCore.fileName(night)}.tmp")
            tmp.writeText(file.toString())
            if (!tmp.renameTo(File(d, SelfTestNightCore.fileName(night)))) tmp.delete()
            val names = d.listFiles()?.map { it.name }.orEmpty()
            SelfTestNightCore.pruned(names).forEach { File(d, it).delete() }
        } catch (e: Exception) {
            Log.w(TAG, "night $night not kept: ${e.message}")
        }
    }

    // ── Probes ──

    /** A file in no-backup storage (where the nights are kept) written, read back, removed. */
    private fun storageRoundTrip(ctx: Context): Boolean = try {
        val f = File(dir(ctx).apply { mkdirs() }, ".probe")
        val value = "probe-${System.nanoTime()}"
        f.writeText(value)
        val back = f.readText()
        f.delete()
        back == value && !f.exists()
    } catch (_: Exception) {
        false
    }

    /** PhonePlugin.accessibilityEnabled without an activity: the bound service, else the
     *  system's own list of enabled services. */
    private fun accessibilityOn(ctx: Context): Boolean {
        if (JarvisAccessibilityService.instance != null) return true
        val expected = "${ctx.packageName}/${JarvisAccessibilityService::class.java.name}"
        val list = Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
            ?: return false
        return list.split(':').any { it.equals(expected, ignoreCase = true) }
    }

    /**
     * One media-volume step through a routine's own path (DirectActions.quietVolume, no
     * panel, no sound), read back, then put back. Not run while anything plays or a call
     * is up (a change could be heard), on a muted or fixed stream, or at 0. The original is
     * committed before the change, and put back even if the job is stopped partway.
     */
    private suspend fun volumeReadBack(ctx: Context, night: String): Pair<JSONObject?, String> {
        val am = ctx.getSystemService(AudioManager::class.java) ?: return null to "unreadable"
        val s = AudioManager.STREAM_MUSIC
        try {
            when {
                am.isVolumeFixed -> return null to "fixed"
                am.isMusicActive -> return null to "playing"
                am.mode != AudioManager.MODE_NORMAL -> return null to "call"
                am.isStreamMute(s) -> return null to "muted"
            }
        } catch (_: Exception) {
            return null to "unreadable"
        }
        val max = am.getStreamMaxVolume(s)
        val min = if (Build.VERSION.SDK_INT >= 28) am.getStreamMinVolume(s) else 0
        val before = am.getStreamVolume(s)
        val target = SelfTestNightCore.volumeTarget(before, min, max)
            ?: return null to (if (before <= 0) "muted" else "fixed")
        val level = SelfTestNightCore.levelFor(target, max) ?: return null to "unreachable"
        val pending = SelfTestNightCore.Pending(night, before, target, System.currentTimeMillis())
        if (!prefs(ctx).edit().putString(PENDING, pending.toJson()).commit()) return null to "unreadable"
        var setOk = false
        var read = -1
        var after = -1
        try {
            setOk = DirectActions.quietVolume(ctx, level).optBoolean("ok")
            read = runCatching { am.getStreamVolume(s) }.getOrDefault(-1)
        } finally {
            withContext(NonCancellable) {
                after = putBack(am, before)
                prefs(ctx).edit().remove(PENDING).commit()
            }
        }
        val probe = JSONObject().put("before", before).put("target", target).put("set_ok", setOk)
            .put("read", read).put("after", after)
        return probe to ""
    }

    /** Set the media volume back to [before] if it isn't there; what it reads after, -1 unread. */
    private fun putBack(am: AudioManager, before: Int): Int = try {
        if (am.getStreamVolume(AudioManager.STREAM_MUSIC) != before) {
            am.setStreamVolume(AudioManager.STREAM_MUSIC, before, 0)
        }
        am.getStreamVolume(AudioManager.STREAM_MUSIC)
    } catch (e: Exception) {
        Log.w(TAG, "volume not put back: ${e.message}")
        -1
    }

    /** A volume change an interrupted run left: "" none, else restored, left or failed. */
    private fun restorePending(ctx: Context): String {
        val p = prefs(ctx)
        val pending = SelfTestNightCore.Pending.fromJson(p.getString(PENDING, null)) ?: return ""
        val am = ctx.getSystemService(AudioManager::class.java) ?: return "failed"
        val current = runCatching { am.getStreamVolume(AudioManager.STREAM_MUSIC) }.getOrDefault(-1)
        val outcome = when (SelfTestNightCore.restore(pending, current, System.currentTimeMillis())) {
            SelfTestNightCore.Restore.ALREADY_BACK -> "restored"
            SelfTestNightCore.Restore.LEAVE -> "left"
            SelfTestNightCore.Restore.PUT_BACK -> if (putBack(am, pending.before) == pending.before) "restored" else "failed"
        }
        p.edit().remove(PENDING).commit()
        Log.i(TAG, "volume left by night ${pending.night}: $outcome")
        return outcome
    }

    // ── The morning notice ──

    private fun scheduleNotice(ctx: Context, night: String, title: String, text: String) {
        prefs(ctx).edit()
            .putString(NOTICE, JSONObject().put("night", night).put("title", title).put("text", text).toString())
            .commit()
        val now = System.currentTimeMillis()
        val at = SelfTestNightCore.noticeTime(night, now, TimeZone.getDefault())
        WorkManager.getInstance(ctx).enqueueUniqueWork(
            NOTICE_WORK,
            ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<SelfTestNoticeWorker>()
                .setInitialDelay((at - now).coerceAtLeast(0L), TimeUnit.MILLISECONDS)
                .build(),
        )
    }

    /** The stored notice, posted once: silent, and hidden on the lock screen. */
    internal fun postNotice(ctx: Context) {
        val p = prefs(ctx)
        val n = runCatching { JSONObject(p.getString(NOTICE, null) ?: return) }.getOrNull() ?: return
        p.edit().remove(NOTICE).commit()
        val title = n.optString("title")
        val text = n.optString("text")
        if (title.isBlank()) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            if (nm?.getNotificationChannel(CHANNEL_ID) == null) {
                nm?.createNotificationChannel(
                    NotificationChannel(CHANNEL_ID, "Self-test results", NotificationManager.IMPORTANCE_LOW).apply {
                        description = "A morning note when a check of the overnight self-test failed."
                        lockscreenVisibility = android.app.Notification.VISIBILITY_SECRET
                    },
                )
            }
        }
        val b = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setSilent(true)
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_SECRET)
        ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let { open ->
            open.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            b.setContentIntent(
                PendingIntent.getActivity(
                    ctx, NOTIFICATION_ID, open,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
        }
        try {
            NotificationManagerCompat.from(ctx).notify(NOTIFICATION_ID, b.build())
        } catch (e: SecurityException) {
            Log.w(TAG, "self-test notice not permitted: ${e.message}")
        }
    }
}

/** One wake. A failure is logged, never retried: the next night is armed anyway. A wake
 *  stopped partway (unplugged, picked up) rethrows, and WorkManager runs it again later,
 *  which records the night as stopped partway rather than running it twice. */
class SelfTestNightWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val deferred = try {
            SelfTestNight.onWake(applicationContext)
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            Log.w("SelfTestNight", "night failed: ${e.message}")
            false
        }
        SelfTestNight.rearm(applicationContext, deferred)
        return Result.success()
    }
}

/** Posts the morning notice a night with a failure left. */
class SelfTestNoticeWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        runCatching { SelfTestNight.postNotice(applicationContext) }
        return Result.success()
    }
}

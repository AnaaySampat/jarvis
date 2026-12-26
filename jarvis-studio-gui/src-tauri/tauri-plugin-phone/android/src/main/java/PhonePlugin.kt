package com.jarvis.phone

import android.app.Activity
import android.app.ActivityManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Environment
import android.os.StatFs
import android.provider.AlarmClock
import android.provider.CalendarContract
import android.provider.OpenableColumns
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.MimeTypeMap
import android.webkit.WebView
import android.widget.TextView
import androidx.activity.result.ActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.documentfile.provider.DocumentFile
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.BufferedReader
import java.io.FileReader
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

@InvokeArg
internal class TapArgs {
    var index: Int = -1
    var observationGeneration: Long = -1L
    var selector: String = ""
    var expectedApp: String = ""
    var windowId: Int = -1
}

@InvokeArg
internal class TapXyArgs {
    var x: Int = 0
    var y: Int = 0
    var observationGeneration: Long = -1L
    var expectedApp: String = ""
}

@InvokeArg
internal class SetTextArgs {
    var index: Int = -1
    var text: String = ""
    var observationGeneration: Long = -1L
    var selector: String = ""
    var expectedApp: String = ""
    var windowId: Int = -1
}

@InvokeArg
internal class TypeTextArgs {
    var text: String = ""
    var index: Int = -1
    var observationGeneration: Long = -1L
    var selector: String = ""
    var expectedApp: String = ""
    var windowId: Int = -1
}

@InvokeArg
internal class CompanionConfigArgs {
    var enabled: Boolean = true
    var shell: String = "pearl"
    var eye: String = ""
}

@InvokeArg
internal class BackgroundConfigArgs {
    var answerClosed: Boolean = false
    var whatsappMode: String = "always"
    var pcOnline: Boolean = false
}

internal class WhatsAppConfigArgs {
    var enabled: Boolean = false
    var allowed: String = ""
}

@InvokeArg
internal class WhatsAppPollArgs {
    var since: Int = 0
}

@InvokeArg
internal class WhatsAppReplyArgs {
    var seq: Int = 0
    var text: String = ""
}

/** A hand-off from the paired PC to show (DeviceLink.handoff, devices-v1). */
@InvokeArg
internal class DeviceHandoffArgs {
    var handoffId: String = ""
    var kind: String = ""
    var title: String = ""
    var url: String = ""
    var text: String = ""
}

/** One step of a file arriving from the paired PC (DeviceLink.file, devices-v1). */
@InvokeArg
internal class DeviceFileArgs {
    var op: String = ""
    var transferId: String = ""
    var offset: Long = 0
    var data: String = ""
    var filename: String = ""
    var mediaType: String = ""
    var sha256: String = ""
    var size: Long = 0
}

@InvokeArg
internal class TelegramConfigArgs {
    var enabled: Boolean = false
    var allowed: String = ""
}

@InvokeArg
internal class TelegramPollArgs {
    var since: Int = 0
}

@InvokeArg
internal class TelegramReplyArgs {
    var seq: Int = 0
    var text: String = ""
}

@InvokeArg
internal class ScrollArgs {
    var direction: String = "down"
}

@InvokeArg
internal class OpenAppArgs {
    var name: String = ""
}

@InvokeArg
internal class OpenUrlArgs {
    var url: String = ""
}

@InvokeArg
internal class VolumeArgs {
    var level: Int = 50
}

@InvokeArg
internal class SystemSettingsArgs {
    var target: String = ""
}

@InvokeArg
internal class HealthExportArgs {
    var diagnosticsJson: String = ""
}

@InvokeArg
internal class TakeShareFileArgs {
    var seq: Int = 0
}

@InvokeArg
internal class SelfTestNightlyArgs {
    /** "get" reads the switch and the kept nights; "on"/"off" sets it (SelfTestNight.kt). */
    var action: String = "get"
}

@InvokeArg
internal class LessonsNightlyArgs {
    /** "get" reads the switch, "on"/"off" sets it, "sync" hands over [failures] and [active],
     *  "take" hands back what the night proposed, once (LessonsNight.kt). */
    var action: String = "get"
    /** JSON arrays as text (`proof.Failure`, `proof.Lesson`), for "sync" only. */
    var failures: String = ""
    var active: String = ""
}

@InvokeArg
internal class ArtifactArgs {
    var action: String = ""
    /** open: the title over the page. share, save: the file name. */
    var name: String = ""
    var content: String = ""
}

@InvokeArg
internal class ActionOptionsArgs {
    var action: String = "status"
    var options: String = "{}"
}

@InvokeArg
internal class AppUpdateArgs {
    var action: String = "status"
    var options: String = "{}"
}

@InvokeArg
internal class CloseAppArgs {
    var name: String = ""
}

@InvokeArg
internal class SpeakArgs {
    var text: String = ""
    /** An installed voice's exact name, from listVoices; null or "" = the default choice. */
    var voice: String? = null
}

@InvokeArg
internal class SwipeArgs {
    var startX: Int = 0
    var startY: Int = 0
    var endX: Int = 0
    var endY: Int = 0
    var duration: Long = 250
    var observationGeneration: Long = -1L
    var expectedApp: String = ""
}

@InvokeArg
internal class TaskBeginArgs {
    var taskId: String = ""
    var idempotencyKey: String = ""
    var goal: String = ""
    var deadlineAtMs: Long = 0L
    var risk: String = "R1"
    /** phone_task's declared consequence, read when [risk] is blank (see taskRisk). */
    var consequence: String = ""
    var sourceDeviceId: String = ""
    var capabilityProfileJson: String = ""
    var retryBudget: Int = 3
    var typedPlanJson: String = ""
}

@InvokeArg
internal class TaskCheckpointArgs {
    var taskId: String = ""
    var state: String = "executing"
    var step: Int = 0
    var receipt: String = ""
    var verifiedCheckpoint: String = ""
}

@InvokeArg
internal class TaskFinishArgs {
    var taskId: String = ""
    var state: String = "failed"
    var result: String = ""
    var verificationReceipt: String = ""
}

@InvokeArg
internal class TaskIdArgs {
    var taskId: String = ""
}

@InvokeArg
internal class ScheduleRoutinesArgs {
    /** [{name, hour, minute, days: [0-6, 0 = Sunday], lastRun}] — see RoutineAlarms. */
    var routinesJson: String = "[]"
}

@InvokeArg
internal class OperatorStartArgs {
    var taskId: String = ""
    var goal: String = ""
    /** The user approved an R2 (external side effect) goal up front. */
    var consent: Boolean = false
    /** phone_task's declared consequence: look, change, external or critical ("" asks first). */
    var consequence: String = ""
    /** Resolved model routes from the brain; see NativeOperator.RouteSpec. */
    var routesJson: String = ""
    /** The user wants to end up in the driven app (media, an open chat) — don't
     *  bring JARVIS back on success. */
    var stayInApp: Boolean = false
    /** Notes from the lessons the user turned on, `[{app, notes: []}]`; blank = none. */
    var lessonsJson: String = ""
}

@InvokeArg
internal class OperatorStatusArgs {
    var taskId: String = ""
    /** Step lines already delivered; only newer ones are returned. */
    var since: Int = 0
}

@InvokeArg
internal class ConfigSecretNameArgs {
    var name: String = ""
}

@InvokeArg
internal class ConfigSecretSetArgs {
    var name: String = ""
    var value: String = ""
}

@InvokeArg
internal class TvShellArgs {
    var host: String = ""
    var command: String = ""
}

// Google Cast (CastClient.kt): find devices, play a link, read / pause / stop it.
@InvokeArg
internal class CastDiscoverArgs {
    var timeoutMs: Int = 4000
}

@InvokeArg
internal class CastTargetArgs {
    var host: String = ""
    var port: Int = 8009
}

@InvokeArg
internal class CastPlayArgs {
    var host: String = ""
    var port: Int = 8009
    var receiver: String = ""
    var url: String = ""
    var contentType: String = ""
    var videoId: String = ""
    var title: String = ""
    var startS: Int = 0
    var kind: String = ""
}

@InvokeArg
internal class CastMediaArgs {
    var host: String = ""
    var port: Int = 8009
    var action: String = ""
}

@InvokeArg
internal class ArrivalSyncArgs {
    var namesJson: String = "[]"
}

@InvokeArg
internal class AssistCloseArgs {
    var full: Boolean = false
}

@InvokeArg
internal class HomeNetworkArgs {
    var action: String = "status"
}

@InvokeArg
internal class ReminderSetArgs {
    var id: String = ""
    var text: String = ""
    /** Epoch ms of the moment it's for. */
    var atMillis: Long = 0
}

@InvokeArg
internal class ReminderCancelArgs {
    var id: String = ""
}

@InvokeArg
internal class IntentsSyncArgs {
    var watchJson: String = "[]"
}

@InvokeArg
internal class IntentFiresArgs {
    var since: Int = 0
}

@InvokeArg
internal class DecisionOpenArgs {
    /** "message", "call" or "question" (which contact: "Which Priya?"). */
    var kind: String = ""
    var title: String = ""
    var body: String = ""
    /** The exact comm_action arguments the user approves. */
    var payloadJson: String = ""
}

@InvokeArg
internal class DecisionIdArgs {
    var id: String = ""
    /** decision_answer: "send" or "cancel"; a question's "pick:N", "cancel" or "park". */
    var answer: String = ""
    /** decision_answer: "list" from the Waiting list, otherwise the card. */
    var by: String? = null
    /** decision_answer: the row's "shown" as the user read it; a yes to anything else is
     *  refused. Absent: no such check. */
    var shown: String? = null
}

@InvokeArg
internal class DecisionEditArgs {
    var id: String = ""
    /** The new words for an open message (Edit). */
    var text: String = ""
}

@InvokeArg
internal class EventLogConfigArgs {
    /** "get" reads the switches; "on"/"off" sets one (off also forgets what it kept). */
    var action: String = "get"
    /** Which switch: "notifications", "calls", "calendar", "arrivals" or "screen". */
    var source: String = "notifications"
}

@InvokeArg
internal class EventLogQueryArgs {
    var sinceMs: Long = 0
    var app: String = ""
    var from: String = ""
    var limit: Int = 60
    /** A comma list of sources to read ("calls,calendar"); "" = every source. */
    var sources: String = ""
}

@InvokeArg
internal class EventLogForgetArgs {
    var app: String = ""
    var person: String = ""
    var about: String = ""
    var source: String = ""
    /** The last this many hours; 0 = everything the log holds. */
    var hours: Int = 0
    /** Required to forget with nothing named: never a wipe by accident. */
    var all: Boolean = false
}

@InvokeArg
internal class MissionSaveArgs {
    /** The mission as the core built it (schedule.mission_check); checked again here. */
    var missionJson: String = ""
}

@InvokeArg
internal class MissionIdArgs {
    var id: String = ""
}

@InvokeArg
internal class DigestArmArgs {
    var token: String = ""
    var night: String = ""
    var start: Long = 0
    var end: Long = 0
    var system: String = ""
    var user: String = ""
}

@InvokeArg
internal class ModelPlanArgs {
    var planJson: String = "[]"
    var placeJson: String = ""
}

@InvokeArg
internal class WolSendArgs {
    var mac: String = ""
    var near: String = ""
}

@InvokeArg
internal class IdentityAuthArgs {
    var hostId: String = ""
    var nonce: String = ""
}

@InvokeArg
internal class IdentityEnvelopeArgs {
    var connectionNonce: String = ""
    var messageType: String = ""
    var taskId: String = ""
    var payloadDigest: String = ""
}

@InvokeArg
internal class IdentityPairingArgs {
    var hostId: String = ""
    var challengeId: String = ""
    var connectionNonce: String = ""
    var deviceName: String = "Aura phone"
}

@InvokeArg
internal class IdentityVerifyHostChallengeArgs {
    var publicKey: String = ""
    var expectedFingerprint: String = ""
    var hostId: String = ""
    var nonce: String = ""
    var expiresAt: Long = 0L
    var connectionId: String = ""
    var signature: String = ""
}

@InvokeArg
internal class IdentityVerifyHostEnvelopeArgs {
    var publicKey: String = ""
    var expectedFingerprint: String = ""
    var hostId: String = ""
    var connectionNonce: String = ""
    var counter: Long = 0L
    var messageType: String = ""
    var taskId: String = ""
    var payloadDigest: String = ""
    var signature: String = ""
}

@InvokeArg
internal class FileOpArgs {
    var uri: String = ""
    var path: String = ""
}

@InvokeArg
internal class CalendarArgs {
    /** add | remove | show */
    var action: String = ""
    var title: String = ""
    var notes: String = ""
    var startMillis: Long = 0
    var endMillis: Long = 0
    /** Event id returned by a previous `add`, for `remove`. */
    var eventId: Long = 0
}

internal fun timerRequest(duration: String) = "Asked Clock to set a timer for $duration. Check Clock to confirm it started."

@InvokeArg
internal class ClockArgs {
    /** alarm | timer | show_alarms | show_timers | dismiss_timer */
    var action: String = ""
    var label: String = ""
    var hour: Int = -1
    var minute: Int = 0
    /** Timer length in seconds. */
    var seconds: Int = 0
    /** Repeat days for an alarm: "daily", "weekdays", "weekends", or "mon,wed,fri". */
    var days: String = ""
}

/** One-step actions — see DirectActions.device for the action names. */
@InvokeArg
internal class DeviceActionArgs {
    var action: String = ""
    /** Brightness 0-100 (-1 = auto) or volume steps. */
    var value: Int = 0
    /** navigate: destination; play: what to play. */
    var query: String = ""
    /** play: spotify | youtube_music | "" */
    var app: String = ""
    /** navigate: driving | walking | bicycling */
    var mode: String = ""
}

@InvokeArg
internal class CommActionArgs {
    /** resolve | message | call */
    var action: String = ""
    /** resolve: the name or number the user said. */
    var to: String = ""
    var text: String = ""
    /** whatsapp | sms | phone | another messaging app's name */
    var app: String = ""
    /** message/call: what `resolve` returned and the user approved. */
    var name: String = ""
    var number: String = ""
    /** message/call: `resolve`'s route; "search" = found only through WhatsApp's search. */
    var route: String = ""
    /** call on WhatsApp: video instead of voice. */
    var video: Boolean = false
    /** message on WhatsApp: a file JARVIS made, as Outbox.save wrote it (its path), or the
     *  folder of photos pickMedia copied (all of them are attached). */
    var file: String = ""
}

@InvokeArg
internal class NotificationActionArgs {
    /** read | request_access | mark_read | archive | mute (NoticeAct) */
    var action: String = ""
    var app: String = ""
    var from: String = ""
    /** For a press: every matching notification, not only the newest. */
    var all: Boolean = false
}

/** Boundary validation for durable journal content.
 *
 * Room intentionally has no screenshot/blob/evidence-text column. Structured values
 * are parsed and scanned again natively so a compromised WebView cannot smuggle a
 * credential, OTP, bearer, cookie or base64 screenshot into a JSON-shaped field.
 */
internal object TaskJournalPayloadPolicy {
    private val opaqueId = Regex("^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
    private val secretAssignment = Regex(
        // Raw strings take ONE backslash: this used to say `\\b`, a literal backslash,
        // so the filter never matched anything (fixed 2026-09-25).
        """(?i)\b(password|passwd|passcode|otp|one[-_ ]?time[-_ ]?password|secret|""" +
            """api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|authorization|cookie)""" +
            """\b\s*[:=]\s*\S+""",
    )
    private val dataImage = Regex("(?i)data:image/[^;]+;base64,")
    private val longBase64 = Regex("(?i)(?:[A-Za-z0-9+/]{256,}={0,2})")
    private val forbiddenKeys = setOf(
        "password", "passwd", "passcode", "otp", "onetimepassword", "secret",
        "apikey", "accesstoken", "refreshtoken", "authtoken", "authorization",
        "cookie", "cookies", "screenshot", "screenshotbase64", "image", "imagebase64",
        "base64", "clipboard",
    )

    fun safeId(value: String): String? = value.trim().takeIf { opaqueId.matches(it) }

    fun safeRisk(value: String): String? = value.trim().takeIf {
        it in setOf("R0", "R1", "R2", "R3")
    }

    fun safeText(value: String, maxChars: Int, allowEmpty: Boolean = true): String? {
        val text = value.trim()
        if (!allowEmpty && text.isEmpty()) return null
        if (text.length > maxChars) return null
        if (dataImage.containsMatchIn(text) || longBase64.containsMatchIn(text)) return null
        if (secretAssignment.containsMatchIn(text)) return null
        return text
    }

    fun capabilityProfile(raw: String): String? {
        val normalized = safeJson(raw, DEFAULT_CAPABILITY_PROFILE_JSON, 16_000) ?: return null
        val root = runCatching { JSONObject(normalized) }.getOrNull() ?: return null
        if (!root.has("version") || root.optJSONArray("capabilities") == null) return null
        return normalized
    }

    fun typedPlan(raw: String): String? {
        val normalized = safeJson(raw, DEFAULT_TYPED_PLAN_JSON, 64_000) ?: return null
        val root = runCatching { JSONObject(normalized) }.getOrNull() ?: return null
        if (!root.has("version") || root.optJSONArray("steps") == null) return null
        return normalized
    }

    fun verifiedCheckpoint(raw: String): String? {
        if (raw.isBlank()) return ""
        val normalized = safeJson(raw, "", 8_000) ?: return null
        val root = runCatching { JSONObject(normalized) }.getOrNull() ?: return null
        if (!root.has("version") || root.optString("kind").isBlank()) return null
        return normalized
    }

    private fun safeJson(raw: String, fallback: String, maxChars: Int): String? {
        val text = raw.trim().ifEmpty { fallback }
        if (text.isEmpty() || text.length > maxChars) return null
        val value = runCatching { JSONTokener(text).nextValue() }.getOrNull() ?: return null
        if (value !is JSONObject || unsafeJson(value)) return null
        return value.toString()
    }

    private fun unsafeJson(value: Any?): Boolean = when (value) {
        is JSONObject -> {
            val keys = value.keys()
            var unsafe = false
            while (keys.hasNext() && !unsafe) {
                val key = keys.next()
                val normalizedKey = key.lowercase(Locale.ROOT).replace(Regex("[^a-z0-9]"), "")
                unsafe = normalizedKey in forbiddenKeys || unsafeJson(value.opt(key))
            }
            unsafe
        }
        is JSONArray -> (0 until value.length()).any { unsafeJson(value.opt(it)) }
        is String -> dataImage.containsMatchIn(value) || longBase64.containsMatchIn(value) ||
            secretAssignment.containsMatchIn(value)
        else -> false
    }
}

/**
 * The Tauri bridge to the accessibility service. Each @Command maps to a JS
 * `invoke("plugin:phone|<command>")` call. Methods are named to match the camelCase
 * names the Rust mobile layer forwards (run_mobile_plugin("isEnabled", …) etc.).
 */
@InvokeArg
class GestureStartArgs {
    var holdMs: Int = 600
    var releaseMs: Int = 400
    var confidence: Float = 0.8f
}

@TauriPlugin
class PhonePlugin(private val activity: Activity) : Plugin(activity) {

    companion object {
        const val REMINDER_CHANNEL_ID = "jarvis_reminders"
        private val VERIFICATION_RECEIPT =
            Regex("^aura\\.verify\\.v1:(model|deterministic):[a-f0-9]{64}$")
    }

    // An exception escaping a launch would kill the process (and the wake word and STOP
    // with it); logged instead. Commands whose caller has no timeout use launchCommand.
    private val autonomyScope = CoroutineScope(
        SupervisorJob() + Dispatchers.IO + CoroutineExceptionHandler { _, e ->
            android.util.Log.e("PhonePlugin", "background command failed", e)
        },
    )

    /** A command whose caller waits with no timeout (the task journal, the operator): a
     *  throw answers with a failure instead of leaving the turn waiting forever. */
    private fun launchCommand(invoke: Invoke, body: suspend CoroutineScope.() -> Unit) =
        autonomyScope.launch {
            try {
                body()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                android.util.Log.e("PhonePlugin", "command failed", e)
                invoke.resolve(result(false, "The phone couldn't do that: ${e.message ?: e.javaClass.simpleName}"))
            }
        }
    @Command
    fun appUpdate(invoke: Invoke) {
        val args = invoke.parseArgs(AppUpdateArgs::class.java)
        autonomyScope.launch {
            try {
                val data = AppUpdates.command(activity.applicationContext, activity, args.action, JSONObject(args.options))
                invoke.resolve(JSObject().apply { data.keys().forEach { key -> put(key, data.get(key)) } })
            } catch (e: Exception) { invoke.reject(e.message ?: "Update service unavailable.") }
        }
    }
    private val autonomyDao by lazy { AutonomyTaskDatabase.get(activity).tasks() }
    private val deviceIdentity by lazy { DeviceIdentityManager(activity.applicationContext) }
    private val secureSecrets by lazy { SecureSecretStore(activity.applicationContext) }
    private val tvAdb by lazy { TvAdb(activity.applicationContext) }
    private val castClient by lazy { CastClient() }
    private val castDiscovery by lazy { CastDiscovery(activity.applicationContext) }

    override fun load(webView: WebView) {
        super.load(webView)
        AppUpdates.initialize(activity)
        AppUpdates.listener = { trigger("app-update", JSObject()) }
        // The floating STOP is for other apps: down while JARVIS is in front, up again when
        // it leaves with a STOP still wanted (AppFront).
        AppFront.initialize(activity)
        AppFront.listener = { inFront ->
            service()?.onFrontChanged(inFront)
            if (AppFront.shows(appOverlayWanted, inFront)) addAppStopOverlay() else removeAppStopOverlay()
        }
        createReminderChannel()
        requestNotificationPermission()
        AutonomyRecoveryWorker.enqueue(activity)
        autonomyScope.launch {
            StudyEvening.settle(activity.applicationContext) // the evening question
            Notices.settle(activity.applicationContext) // and what JARVIS notices by itself
        }
        DndRule.settle(activity.applicationContext)
        MediaSaves.watch(activity.applicationContext)
        TelegramBot.ensure(activity)
        // ~3s of loadLabel calls, paid now in the background instead of by the first task.
        Thread({ LauncherApps.all(activity.applicationContext) }, "launcher-apps-warmup").start()
    }

    /** Android 13+ drops notify() SILENTLY without this runtime grant — declaring it in
     *  the manifest is not enough. It was never requested, so phone-task results and
     *  reminders never showed (found 2026-09-23: granted=false, no log, no exception). */
    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val perm = android.Manifest.permission.POST_NOTIFICATIONS
        if (androidx.core.content.ContextCompat.checkSelfPermission(activity, perm) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            androidx.core.app.ActivityCompat.requestPermissions(activity, arrayOf(perm), 102)
        }
    }

    private fun createReminderChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = activity.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channel = NotificationChannel(
                REMINDER_CHANNEL_ID,
                "JARVIS Reminders",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply { description = "Reminders and timers you asked JARVIS to set." }
            nm.createNotificationChannel(channel)
        }
    }

    private fun service(): JarvisAccessibilityService? = JarvisAccessibilityService.instance

    // ── Native text-to-speech ───────────────────────────────────────────────────
    // Android System WebView does NOT implement window.speechSynthesis, so the JS
    // TTS is a no-op on-device. We speak through the platform TextToSpeech engine
    // (Google/Samsung TTS) instead. Initialised lazily; the first utterance queues
    // until the engine reports ready.
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var pendingSpeak: String? = null

    // True while an utterance is actually sounding. The engine has no
    // language-agnostic "duration" API, so JS previously held its "speaking" HUD
    // state (and the stop-until-done button) for an ESTIMATED duration instead of
    // real completion — on longer replies the estimate ran out early and the STOP
    // control vanished while JARVIS was still audibly talking. UtteranceProgressListener
    // gives the real start/end, polled by JS the same reliable way wake-word
    // detections are (pollSpeaking below) rather than the flaky Tauri event bridge.
    @Volatile
    private var speaking = false

    /** One reply is several utterances when it's longer than the engine takes
     *  (speechChunks): `jarvis-<n>-<piece>`. `speaking` turns on with any piece of the
     *  current reply and off only with its last, so the pause between two pieces never
     *  reads as the end; callbacks from a reply already replaced are ignored. */
    private val speechSeq = java.util.concurrent.atomic.AtomicInteger()
    @Volatile
    private var speechBatch = ""
    @Volatile
    private var lastUtterance = ""

    // Rolling /proc/stat sample for CPU % (needs two reads).
    private var lastCpuIdle = 0L
    private var lastCpuTotal = 0L
    private var lastCpuPct = 0

    // ── On-device wake word (openWakeWord — same family as desktop Python backend) ──
    // Runs in WakeWordService (a foreground service), NOT held directly here — a plain
    // object tied to this plugin/Activity died the instant the screen locked or the
    // app left the foreground (Android revokes mic access from backgrounded apps
    // outright unless a foreground service with the "microphone" type is holding it).

    private fun ensureTts() {
        if (tts != null) return
        tts = TextToSpeech(activity) { status ->
            if (status == TextToSpeech.SUCCESS) {
                ttsReady = true
                configureTtsVoice()
                pendingSpeak?.let { speakNow(it) }
                pendingSpeak = null
            }
        }
        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
                if (utteranceId != null && utteranceId.startsWith(speechBatch)) speaking = true
            }

            override fun onDone(utteranceId: String?) {
                if (utteranceId == lastUtterance) speaking = false
            }

            // An error in an earlier piece lets the rest play on; only the last one ends it.
            @Deprecated("Deprecated in Java", ReplaceWith(""))
            override fun onError(utteranceId: String?) {
                if (utteranceId == lastUtterance) speaking = false
            }

            override fun onError(utteranceId: String?, errorCode: Int) {
                if (utteranceId == lastUtterance) speaking = false
            }
        })
    }

    /** The voice chosen in Settings (an exact name from listVoices); "" = the default. */
    @Volatile
    private var chosenVoice = ""

    /** JARVIS's calmer, slightly lower delivery, on the voice chosen in Settings; with
     *  none chosen (or it was uninstalled), the best installed voice for the device's
     *  language, British English when that language is English. Picked by Android's own
     *  voice fields (locale, quality, offline), never by guessing at voice names. */
    private fun configureTtsVoice() {
        val engine = tts ?: return
        try {
            engine.setSpeechRate(0.92f)
            engine.setPitch(0.86f)
            val voices = installedVoices(engine)
            voices.firstOrNull { it.name == chosenVoice }?.let {
                engine.voice = it
                return
            }
            val device = Locale.getDefault()
            val want = if (device.language == Locale.ENGLISH.language) Locale.UK else device
            val best = compareByDescending<android.speech.tts.Voice> { it.quality }
                .thenBy { it.isNetworkConnectionRequired }
            val picked = voices.filter { it.locale.language == want.language && it.locale.country == want.country }
                .minWithOrNull(best)
                ?: voices.filter { it.locale.language == want.language }.minWithOrNull(best)
            if (picked != null) engine.voice = picked else engine.language = want
        } catch (_: Exception) {
        }
    }

    /** Voices ready to speak now: listed by the engine and not awaiting a download. */
    private fun installedVoices(engine: TextToSpeech): List<android.speech.tts.Voice> =
        engine.voices.orEmpty().filter {
            !it.features.orEmpty().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)
        }

    private fun speakNow(text: String) {
        val engine = tts ?: return
        // The engine rejects a text over its limit whole, so a long reply goes as pieces
        // cut at pauses, queued behind the first.
        val pieces = speechChunks(text, TextToSpeech.getMaxSpeechInputLength())
        if (pieces.isEmpty()) return
        val batch = "jarvis-${speechSeq.incrementAndGet()}-"
        speechBatch = batch
        lastUtterance = batch + pieces.lastIndex
        var queued = -1
        pieces.forEachIndexed { i, piece ->
            // QUEUE_FLUSH first, so a fresh reply (or a rapid double-greeting) replaces the last.
            val mode = if (i == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            if (engine.speak(piece, mode, null, batch + i) == TextToSpeech.SUCCESS) queued = i
        }
        when {
            // Nothing taken: the last reply's callbacks no longer count, so it must not
            // play on with `speaking` stuck on. Quiet, and JS lets go (it never sees a start).
            queued < 0 -> {
                speaking = false
                try {
                    engine.stop()
                } catch (_: Exception) {
                }
            }
            // The tail wasn't taken: the reply ends with the last piece that was.
            queued < pieces.lastIndex -> lastUtterance = batch + queued
        }
    }

    @Command
    fun speak(invoke: Invoke) {
        val args = invoke.parseArgs(SpeakArgs::class.java)
        val text = args.text.trim()
        if (text.isEmpty()) {
            invoke.resolve(result(true, "nothing to say"))
            return
        }
        ensureTts()
        val voice = args.voice.orEmpty()
        if (voice != chosenVoice) {
            chosenVoice = voice
            if (ttsReady) configureTtsVoice()
        }
        if (ttsReady) speakNow(text) else pendingSpeak = text
        invoke.resolve(result(true, "speaking"))
    }

    /** The installed voices, for the Settings picker. `ready` is false while the engine
     *  is still starting (the first call starts it): ask again shortly. */
    @Command
    fun listVoices(invoke: Invoke) {
        ensureTts()
        val engine = tts
        val out = JSArray()
        if (ttsReady && engine != null) {
            try {
                installedVoices(engine)
                    .sortedWith(compareBy<android.speech.tts.Voice> { it.locale.toLanguageTag() }
                        .thenByDescending { it.quality }.thenBy { it.name })
                    .forEach { v ->
                        out.put(JSObject().apply {
                            put("name", v.name)
                            put("language", v.locale.toLanguageTag())
                            put("quality", v.quality)
                            put("network", v.isNetworkConnectionRequired)
                        })
                    }
            } catch (_: Exception) {
            }
        }
        invoke.resolve(JSObject().apply {
            put("ready", ttsReady)
            put("voices", out)
        })
    }

    @Command
    fun stopSpeaking(invoke: Invoke) {
        pendingSpeak = null
        speaking = false
        try {
            tts?.stop()
        } catch (_: Exception) {
        }
        invoke.resolve(result(true, "stopped"))
    }

    /** Polled by JS (same reliable request/response pattern as pollWakeWord) so the
     *  "speaking" HUD state — and anything gated on it, like the phone-control STOP
     *  banner — tracks real TTS completion instead of an estimated duration. */
    @Command
    fun pollSpeaking(invoke: Invoke) {
        invoke.resolve(JSObject().apply { put("speaking", speaking) })
    }

    /** Where JARVIS's voice goes (AudioRoute.kt, AudioRouteWatch): polled by JS while hands-free with
     *  earbuds is on; `seq` grows when the route changes. Each device: kind and short name. */
    @Command
    fun pollAudioRoute(invoke: Invoke) {
        try {
            val (seq, route) = AudioRouteWatch.poll(activity.applicationContext)
            fun device(d: AudioRoute.Device) = JSObject().apply {
                put("type", d.type)
                put("name", d.name)
            }
            invoke.resolve(JSObject().apply {
                put("seq", seq)
                put("output", device(route.output))
                put("input", device(route.input))
                put("carMode", route.carMode)
            })
        } catch (e: Exception) {
            invoke.reject(e.message ?: "Couldn't read the audio route.")
        }
    }

    @Command
    fun startGestureRecognition(invoke: Invoke) {
        val options = invoke.parseArgs(GestureStartArgs::class.java)
        activity.runOnUiThread {
            if (activity.isFinishing || activity.isDestroyed || !activity.hasWindowFocus()) {
                invoke.resolve(result(false, "Open JARVIS to start the gesture camera."))
                return@runOnUiThread
            }
            if (ContextCompat.checkSelfPermission(activity, android.Manifest.permission.CAMERA)
                != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(activity, arrayOf(android.Manifest.permission.CAMERA), 103)
                invoke.resolve(result(false, "Grant camera permission, then tap Start camera again."))
                return@runOnUiThread
            }
            if (!Settings.canDrawOverlays(activity)) {
                activity.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:${activity.packageName}")))
                invoke.resolve(result(false, "Allow display over other apps, then tap Start camera again."))
                return@runOnUiThread
            }
            if (!GestureCameraService.prepareStart()) {
                invoke.resolve(result(true, "Gesture camera is already starting or running."))
                return@runOnUiThread
            }
            try {
                ContextCompat.startForegroundService(activity,
                    Intent(activity, GestureCameraService::class.java).setAction(GestureCameraService.ACTION_START)
                        .putExtra("holdMs", options.holdMs.coerceIn(200, 2000))
                        .putExtra("releaseMs", options.releaseMs.coerceIn(200, 1500))
                        .putExtra("confidence", if (options.confidence.isFinite()) options.confidence.coerceIn(0.65f, 0.98f) else 0.8f))
                invoke.resolve(result(true, "Starting gesture camera..."))
            } catch (_: Exception) {
                GestureCameraService.failedStart()
                invoke.resolve(result(false, GestureCameraService.state.summary))
            }
        }
    }

    @Command
    fun stopGestureRecognition(invoke: Invoke) {
        activity.stopService(Intent(activity, GestureCameraService::class.java))
        invoke.resolve(result(true, "Camera stop requested."))
    }

    @Command
    fun pollGestureRecognition(invoke: Invoke) {
        val state = GestureCameraService.state
        invoke.resolve(JSObject().apply {
            put("foreground", !activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus())
            put("running", state.running)
            put("starting", state.starting)
            put("seq", state.seq)
            put("gesture", state.gesture)
            put("detectedAt", state.detectedAt)
            put("summary", state.summary)
            put("idle", state.idle)
            put("frame", if (state.observedAt > 0) JSObject().apply {
                put("seq", state.frameSeq)
                put("observedAt", state.observedAt)
                put("pose", state.pose)
                put("score", state.score)
                put("runnerUpScore", state.runnerUpScore)
                put("handCount", state.handCount)
                put("landmarks", JSArray().apply {
                    state.landmarks.forEach { point ->
                        put(JSArray().apply { point.forEach { put(it) } })
                    }
                })
            } else JSONObject.NULL)
        })
    }

    @Command
    fun takeGesturePhoto(invoke: Invoke) {
        GestureCameraService.takePhoto { ok, summary -> invoke.resolve(result(ok, summary)) }
    }

    @Command
    fun startWakeWord(invoke: Invoke) {
        // Wanted on, whether or not it starts: a night that finds it deaf fails the check.
        SelfTestNight.noteWake(activity.applicationContext, true)
        if (androidx.core.content.ContextCompat.checkSelfPermission(activity, android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            androidx.core.app.ActivityCompat.requestPermissions(activity, arrayOf(android.Manifest.permission.RECORD_AUDIO), 101)
            invoke.resolve(result(false, "Microphone permission required. Please grant it and try again."))
            return
        }

        // (Re)bind the detection callback on EVERY call — including the "already
        // listening" path below. The WebView reloads several times at startup, and each
        // reload replaces the JS "wake-detected" listener with a fresh one; if we only
        // bound this on the first (soon-discarded) page context, detections would fire
        // natively but never reach the live page. `trigger`/`hasListener` resolve against
        // this Activity-scoped plugin's CURRENT listener registry, so rebinding here keeps
        // the event routed to whatever context is live now. We trigger unconditionally
        // (no hasListener gate — a stale/dead channel just no-ops) so a mis-reported
        // hasListener can't silently swallow the wake. Set BEFORE launch() since
        // startForegroundService() returns before the first detection can race in.
        WakeWordService.onDetected = {
            android.util.Log.i("JarvisWW", "wake-detected → JS (hasListener=${hasListener("wake-detected")})")
            trigger("wake-detected", JSObject())
        }

        if (WakeWordService.isListening) {
            invoke.resolve(result(true, "already listening for Hey Jarvis"))
            return
        }

        // Resolve from a CALLBACK the service fires once it actually knows success/
        // failure — NOT by blocking this thread waiting for it. Service lifecycle
        // callbacks (onCreate/onStartCommand) run on the main thread; an earlier
        // version of this polled with Thread.sleep() here, which — if this @Command
        // handler ALSO runs on the main thread — deadlocks outright: the service can
        // never reach onCreate() while the thread it needs is asleep waiting for
        // onCreate() to have already happened. Confirmed live: that version silently
        // failed every single time (no native log line even reached, so the JS retry
        // never had a chance).
        val resolved = java.util.concurrent.atomic.AtomicBoolean(false)
        val handler = android.os.Handler(android.os.Looper.getMainLooper())
        fun finish(ok: Boolean, reason: String?) {
            if (!resolved.compareAndSet(false, true)) return
            if (ok) {
                invoke.resolve(result(true, "listening for Hey Jarvis"))
                return
            }
            // Only blame "microphone access" when the failure actually looks like a
            // permission/hardware access problem — the OS permission check above
            // already passed, so a generic engine/asset failure calling this a
            // permission issue every time was misleading (and reported wrongly on
            // every launch even for users who'd already granted the mic).
            val looksLikePermission = reason != null &&
                Regex("permission|denied|securityexception|audiorecord", RegexOption.IGNORE_CASE)
                    .containsMatchIn(reason)
            val summary = when {
                looksLikePermission -> "Could not start wake word — allow microphone access for JARVIS."
                reason != null -> "Could not start wake word: $reason"
                else -> "Could not start wake word."
            }
            invoke.resolve(result(false, summary))
        }
        WakeWordService.onStartResult = { ok, reason -> handler.post { finish(ok, reason) } }
        // Safety net: if onStartResult somehow never fires (an unexpected service
        // failure before onStartCommand runs), don't leave the JS promise hanging.
        handler.postDelayed({ finish(false, WakeWordService.lastError) }, 3000)

        WakeWordService.launch(activity.applicationContext)
    }

    @Command
    fun stopWakeWord(invoke: Invoke) {
        SelfTestNight.noteWake(activity.applicationContext, false)
        WakeWordService.onDetected = null
        WakeWordService.shutdown(activity.applicationContext)
        invoke.resolve(result(true, "wake word stopped"))
    }

    /** Reliable, poll-based delivery of wake detections + engine liveness. The JS wake
     *  listener polls this ~3×/s instead of relying on the Tauri event/Channel bridge,
     *  which drops callbacks on this device during the WebView's startup reloads (so
     *  `trigger("wake-detected")` never reached the live page). `seq` is a monotonic
     *  detection counter; `listening` lets JS restart the engine if it ever dies. */
    @Command
    fun pollWakeWord(invoke: Invoke) {
        val res = JSObject()
        val seq = WakeWordService.wakeSeq.get()
        res.put("seq", seq)
        res.put("listening", WakeWordService.isListening)
        WakeWordService.voice()?.let { (rms, room) ->
            res.put("rms", rms.toDouble())
            res.put("room", room.toDouble())
        }
        // Once the command after the wake has ended, a poll also carries the clip (wake +
        // command, up to ~18 s / ~770 KB, sent once) for wakeword.ts to transcribe.
        WakeWordService.takePreRoll(seq)?.let {
            res.put("preRoll", it.wavBase64)
            res.put("speech", it.speech)
        }
        invoke.resolve(res)
    }

    /** "Hey Jarvis" came with no command: the same microphone goes on recording for it, and the
     *  clip comes with a later [pollWakeWord], under the same detection. */
    @Command
    fun wakeListenOn(invoke: Invoke) {
        val ok = WakeWordService.listenOn()
        invoke.resolve(result(ok, if (ok) "Listening for the command." else "The wake word isn't running."))
    }

    // ── Cross-app floating STOP overlay ──────────────────────────────────────────
    // JS shows/hides this whenever a phone_task is running or JARVIS is speaking
    // (mirrors the in-app banner's own condition) so there's an escape hatch even
    // while some OTHER app is in the foreground and the JARVIS HUD itself isn't
    // on screen to show its own banner.

    // The cross-app STOP can be drawn two ways. When the accessibility service is
    // running (phone-control users) it draws a TYPE_ACCESSIBILITY_OVERLAY for free —
    // no extra permission. Voice-only users never enable accessibility, so the
    // overlay used to silently no-op for them (the reported "STOP only shows on the
    // JARVIS screen" bug — only the in-app React banner remained). For that case we
    // fall back to a TYPE_APPLICATION_OVERLAY, which needs the "draw over other apps"
    // (SYSTEM_ALERT_WINDOW) grant. Both paths feed the SAME stopTapSeq counter, so
    // pollStopOverlay below is unchanged regardless of which one is showing.
    private var appOverlayView: View? = null

    /** The app-overlay STOP was asked for; it shows only while JARVIS isn't in front. */
    private var appOverlayWanted = false

    private fun canDrawOverlays(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(activity)

    /** Draw the STOP button as an app overlay (no accessibility service). Returns
     *  false if the "draw over other apps" permission hasn't been granted. */
    private fun showAppStopOverlay(): Boolean {
        if (!canDrawOverlays()) return false
        appOverlayWanted = true
        return !AppFront.shows(appOverlayWanted, AppFront.inFront) || addAppStopOverlay()
    }

    private fun addAppStopOverlay(): Boolean {
        if (appOverlayView != null) return true
        if (!canDrawOverlays()) return false
        return try {
            val ctx = activity.applicationContext
            fun dp(v: Int) = TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), ctx.resources.displayMetrics).toInt()
            val size = dp(48)
            val view = TextView(ctx).apply {
                text = "⏹"  // ⏹
                setTextColor(Color.WHITE)
                textSize = 18f
                gravity = Gravity.CENTER
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(Color.parseColor("#E5384D"))
                }
                elevation = dp(6).toFloat()
                setOnClickListener {
                    // Same counter the a11y overlay bumps → JS poll reacts identically.
                    JarvisAccessibilityService.stopTapSeq.incrementAndGet()
                    isEnabled = false
                    alpha = 0.5f
                }
            }
            val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            else
                @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
            val params = WindowManager.LayoutParams(
                size, size, type,
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.TRANSLUCENT,
            ).apply {
                gravity = Gravity.TOP or Gravity.END
                x = dp(8)
                y = dp(160)
            }
            val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
            wm.addView(view, params)
            appOverlayView = view
            true
        } catch (e: Exception) {
            android.util.Log.w("JarvisA11y", "showAppStopOverlay failed: ${e.message}")
            false
        }
    }

    private fun hideAppStopOverlay() {
        appOverlayWanted = false
        removeAppStopOverlay()
    }

    private fun removeAppStopOverlay() {
        val view = appOverlayView ?: return
        appOverlayView = null
        try {
            val wm = activity.applicationContext.getSystemService(Context.WINDOW_SERVICE) as WindowManager
            wm.removeView(view)
        } catch (_: Exception) {
        }
    }

    @Command
    fun showStopOverlay(invoke: Invoke) {
        // Prefer the accessibility overlay (free, no permission). Fall back to an app
        // overlay so the STOP still appears over other apps for voice-only users.
        val svc = service()
        if (svc != null) {
            svc.showStopOverlay()
            invoke.resolve(result(true, "overlay shown (accessibility)"))
            return
        }
        if (showAppStopOverlay()) {
            invoke.resolve(result(true, "overlay shown (app)"))
            return
        }
        // Neither path is available → tell JS a permission is needed so it can ask.
        invoke.resolve(JSObject().apply {
            put("ok", false)
            put("needsPermission", true)
            put("summary", "Allow “draw over other apps” so the STOP button can show while you're in another app.")
        })
    }

    @Command
    fun hideStopOverlay(invoke: Invoke) {
        // A delayed WebView update must not remove a native run's emergency stop.
        if (NativeOperator.isRunning() || WorkflowRunner.isRunning()) {
            invoke.resolve(result(true, "overlay retained for the active phone task"))
            return
        }
        service()?.hideStopOverlay()
        hideAppStopOverlay()
        invoke.resolve(result(true, "overlay hidden"))
    }

    /** Polled by JS (same pattern as pollWakeWord) while the overlay is visible. */
    @Command
    fun pollStopOverlay(invoke: Invoke) {
        invoke.resolve(JSObject().apply {
            put("seq", JarvisAccessibilityService.stopTapSeq.get())
            // Wanted, shown or not: it is down only because JARVIS is in front (AppFront).
            put("visible", service()?.stopOverlayWanted() == true || appOverlayWanted)
        })
    }

    // ── Timed routines: native alarm → notification → tap (RoutineAlarms.kt) ──

    /** JS hands over every timed routine whenever the list changes. The reply says what
     *  the phone can actually do, so JS never promises a notification it can't post. */
    @Command
    fun scheduleRoutines(invoke: Invoke) {
        val args = invoke.parseArgs(ScheduleRoutinesArgs::class.java)
        try {
            val s = RoutineAlarms.sync(activity.applicationContext, args.routinesJson)
            invoke.resolve(result(true, "${s.count} timed routine(s) scheduled.").apply {
                put("exact", s.exact)
                put("notifications", s.notifications)
                put("nextAt", s.nextAt)
            })
        } catch (e: Exception) {
            invoke.resolve(result(false, "Couldn't schedule routines: ${e.message}"))
        }
    }

    /** A reminder on a later day than a Clock alarm can reach (ReminderAlarms.kt). The
     *  reply says what the phone can really do: `exact` false means Android may hold it
     *  a few minutes, `notifications` false means nothing will show. */
    @Command
    fun reminderSet(invoke: Invoke) {
        val a = invoke.parseArgs(ReminderSetArgs::class.java)
        if (a.id.isEmpty() || a.text.isBlank() || a.atMillis <= System.currentTimeMillis()) {
            invoke.resolve(result(false, "That reminder has no text or its time has passed."))
            return
        }
        try {
            val s = ReminderAlarms.add(activity.applicationContext, a.id, a.text, a.atMillis)
            invoke.resolve(result(true, "Reminder scheduled (${s.count} waiting).").apply {
                put("exact", s.exact)
                put("notifications", s.notifications)
            })
        } catch (e: Exception) {
            invoke.resolve(result(false, "Couldn't schedule the reminder: ${e.message}"))
        }
    }

    /** The later-day reminders still to ring, soonest first, for Automations. */
    @Command
    fun reminderList(invoke: Invoke) {
        try {
            val list = ReminderAlarms.list(activity.applicationContext)
            invoke.resolve(result(true, "listed").apply {
                put("reminders", JSONArray(list.map { JSONObject().put("id", it.id).put("text", it.text).put("at", it.at) }))
            })
        } catch (e: Exception) {
            invoke.resolve(result(false, "Couldn't read the reminders: ${e.message}"))
        }
    }

    /** Drop a later-day reminder: its agenda row was removed. `cancelled` false when
     *  there was none with that id (it had already rung, or was a Clock alarm). */
    @Command
    fun reminderCancel(invoke: Invoke) {
        val a = invoke.parseArgs(ReminderCancelArgs::class.java)
        try {
            val dropped = ReminderAlarms.cancel(activity.applicationContext, a.id)
            invoke.resolve(result(true, if (dropped) "Reminder cancelled." else "No such reminder.").apply {
                put("cancelled", dropped)
            })
        } catch (e: Exception) {
            invoke.resolve(result(false, "Couldn't cancel the reminder: ${e.message}"))
        }
    }

    /** Polled by JS (same pattern as pollWakeWord): the last routine notification tapped. */
    @Command
    fun pollRoutineTap(invoke: Invoke) {
        val t = RoutineAlarms.tap
        invoke.resolve(JSObject().apply {
            put("seq", t.seq)
            put("name", t.name)
            put("date", t.date)
        })
    }

    /** Open the system "draw over other apps" screen for JARVIS so the user can grant
     *  it. There's no runtime-prompt for SYSTEM_ALERT_WINDOW — it's a settings toggle. */
    @Command
    fun requestOverlayPermission(invoke: Invoke) {
        if (canDrawOverlays()) {
            invoke.resolve(result(true, "already granted"))
            return
        }
        try {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:${activity.packageName}"),
            ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            activity.startActivity(intent)
            invoke.resolve(result(true, "settings opened"))
        } catch (e: Exception) {
            invoke.resolve(result(false, "Couldn't open the overlay-permission screen: ${e.message}"))
        }
    }

    override fun onDestroy() {
        AppUpdates.listener = null
        // Stop any in-flight speech when the app is closed/swiped away. Without this,
        // a reply already handed to the system TextToSpeech service keeps playing out
        // loud after the app is gone (the user had to force-stop to silence it) — the
        // utterance lives in the separate TTS process, not ours, so only an explicit
        // stop()/shutdown() ends it.
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Exception) {
        }
        tts = null
        ttsReady = false
        pendingSpeak = null
        speaking = false
        hideAppStopOverlay()  // don't leak the app-overlay window if we drew one
        autonomyScope.cancel()
        // Deliberately does NOT stop WakeWordService here — the whole point of a
        // foreground service is that "Hey Jarvis" keeps listening after the
        // Activity/plugin is gone (app backgrounded, screen locked). Only an
        // explicit stopWakeWord (the toggle) or the OS itself should end it.
        super.onDestroy()
    }

    /**
     * Live device stats for the HUD gauges (CPU/RAM/storage/battery). Every
     * section is independently guarded — this used to let a single subsystem
     * throw (e.g. an OEM quirk in BatteryManager/ActivityManager on a specific
     * device) take down the ENTIRE call before `invoke.resolve` ever ran, which
     * left the JS side's `fetchNativeStats()` seeing a permanent rejection and
     * every gauge frozen at its default forever ("dead dials") with no visible
     * error anywhere. Now a failing section just omits its fields; the rest of
     * the panel still updates.
     */
    @Command
    fun getDeviceStats(invoke: Invoke) {
        val out = JSObject()
        val ctx = activity.applicationContext

        // ── Battery ──
        try {
            val bm = ctx.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
            val level = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
            if (level in 0..100) out.put("batteryPct", level)
            val filter = IntentFilter(Intent.ACTION_BATTERY_CHANGED)
            val status = ctx.registerReceiver(null, filter)
            val plugged = status?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0
            val charging = plugged != 0
            out.put("charging", charging)
            val tempTenth = status?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0
            if (tempTenth > 0) out.put("temp", tempTenth / 10.0)
            // Time-to-full/empty isn't on all SDK levels — read sticky-broadcast extras when present.
            val remainSec = if (charging) {
                status?.getIntExtra("android.os.extra.CHARGING_TIME", -1) ?: -1
            } else {
                status?.getIntExtra("android.os.extra.DISCHARGING_TIME", -1) ?: -1
            }
            if (remainSec > 0) {
                val h = remainSec / 3600
                val m = (remainSec % 3600) / 60
                val t = if (h > 0) "${h}h ${m}m" else "${m}m"
                out.put("remaining", if (charging) "${t} to full" else "${t} left")
            }
        } catch (_: Exception) {
        }

        // ── RAM ──
        try {
            val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val mem = ActivityManager.MemoryInfo()
            am.getMemoryInfo(mem)
            val ramTotal = mem.totalMem
            val ramAvail = mem.availMem
            if (ramTotal > 0) {
                out.put("ramTotalGb", ramTotal / (1024.0 * 1024.0 * 1024.0))
                out.put("ram", ((ramTotal - ramAvail) * 100.0 / ramTotal).toInt().coerceIn(0, 100))
            }
        } catch (_: Exception) {
        }

        // ── Internal storage ──
        try {
            val stat = StatFs(Environment.getDataDirectory().absolutePath)
            val total = stat.totalBytes
            val free = stat.availableBytes
            if (total > 0) {
                out.put("diskTotalGb", total / (1024.0 * 1024.0 * 1024.0))
                out.put("diskUsedGb", (total - free) / (1024.0 * 1024.0 * 1024.0))
                out.put("disk", ((total - free) * 100.0 / total).toInt().coerceIn(0, 100))
            }
        } catch (_: Exception) {
        }

        // ── CPU (delta from /proc/stat) ──
        try {
            out.put("cpu", sampleCpu())
        } catch (_: Exception) {
        }

        invoke.resolve(out)
    }

    private fun result(ok: Boolean, summary: String): JSObject =
        JSObject().apply {
            put("ok", ok)
            put("summary", summary)
        }

    private fun actionResult(receipt: JarvisAccessibilityService.ActionReceipt): JSObject =
        JSObject().apply {
            put("ok", receipt.ok)
            put("summary", receipt.summary)
            put("code", receipt.code)
            put("generation", receipt.generation)
        }

    private fun targetReceipt(args: TapArgs) = JarvisAccessibilityService.TargetReceipt(
        index = args.index,
        generation = args.observationGeneration,
        selector = args.selector,
        expectedApp = args.expectedApp,
        windowId = args.windowId,
    )

    private fun targetReceipt(args: SetTextArgs) = JarvisAccessibilityService.TargetReceipt(
        index = args.index,
        generation = args.observationGeneration,
        selector = args.selector,
        expectedApp = args.expectedApp,
        windowId = args.windowId,
    )

    private fun targetReceipt(args: TypeTextArgs) = JarvisAccessibilityService.TargetReceipt(
        index = args.index,
        generation = args.observationGeneration,
        selector = args.selector,
        expectedApp = args.expectedApp,
        windowId = args.windowId,
    )

    private fun serviceOff() = result(false, "The JARVIS accessibility service isn't enabled.")

    private fun sampleCpu(): Int {
        return try {
            BufferedReader(FileReader("/proc/stat")).use { br ->
                val line = br.readLine() ?: return lastCpuPct
                val parts = line.split("\\s+".toRegex()).drop(1).take(7)
                if (parts.size < 4) return lastCpuPct
                val nums = parts.map { it.toLongOrNull() ?: 0L }
                val idle = nums[3]
                val total = nums.sum()
                val diffIdle = idle - lastCpuIdle
                val diffTotal = total - lastCpuTotal
                lastCpuIdle = idle
                lastCpuTotal = total
                if (diffTotal > 0) {
                    lastCpuPct = ((100.0 * (diffTotal - diffIdle) / diffTotal).toInt()).coerceIn(0, 100)
                }
                lastCpuPct
            }
        } catch (_: Exception) {
            lastCpuPct
        }
    }

    private fun identityFailure(summary: String) = JSObject().apply {
        put("ok", false)
        put("summary", summary)
    }

    @Command
    fun configSecretSet(invoke: Invoke) {
        val args = invoke.parseArgs(ConfigSecretSetArgs::class.java)
        autonomyScope.launch {
            try {
                secureSecrets.set(args.name, args.value)
                invoke.resolve(result(true, "Credential stored securely."))
            } catch (_: Exception) {
                invoke.resolve(result(false, "Credential could not be stored securely."))
            }
        }
    }

    @Command
    fun configSecretGet(invoke: Invoke) {
        val args = invoke.parseArgs(ConfigSecretNameArgs::class.java)
        autonomyScope.launch {
            try {
                val value = secureSecrets.get(args.name)
                invoke.resolve(JSObject().apply {
                    put("ok", true)
                    put("present", value != null)
                    if (value != null) put("value", value)
                    put(
                        "summary",
                        if (value != null) "Credential loaded securely."
                        else "Credential is not configured.",
                    )
                })
            } catch (_: Exception) {
                invoke.resolve(JSObject().apply {
                    put("ok", false)
                    put("present", false)
                    put("summary", "Credential could not be loaded securely.")
                })
            }
        }
    }

    /** One shell command on the user's TV over network ADB (see TvAdb). `ok` means the
     *  command ran; whether it did what was meant is for the caller to read back. */
    @Command
    fun tvShell(invoke: Invoke) {
        val args = invoke.parseArgs(TvShellArgs::class.java)
        autonomyScope.launch {
            val r = tvAdb.shell(args.host, args.command)
            invoke.resolve(JSObject().apply {
                put("ok", r.ok)
                put("output", r.output)
                put("exitCode", r.exitCode)
                put("summary", r.summary)
            })
        }
    }

    /** Wake-on-LAN for the TV or the PC (WakeOnLan.kt). ok = the packet left the phone. */
    @Command
    fun wolSend(invoke: Invoke) {
        val args = invoke.parseArgs(WolSendArgs::class.java)
        autonomyScope.launch {
            val (ok, summary) = WakeOnLan.send(args.mac, args.near)
            invoke.resolve(result(ok, summary))
        }
    }

    /** A screenshot of the TV (TvAdb.capture), for tv_control look / task. */
    @Command
    fun tvCapture(invoke: Invoke) {
        val args = invoke.parseArgs(TvShellArgs::class.java)
        autonomyScope.launch {
            val c = tvAdb.capture(args.host)
            invoke.resolve(JSObject().apply {
                put("ok", c.ok)
                put("image", c.image)
                put("blocked", c.blocked)
                put("blank", c.blank)
                put("sig", c.sig)
                put("summary", c.summary)
            })
        }
    }

    /** Cast devices on the home Wi-Fi (CastDiscovery: mDNS `_googlecast._tcp`). */
    @Command
    fun castDiscover(invoke: Invoke) {
        val args = invoke.parseArgs(CastDiscoverArgs::class.java)
        autonomyScope.launch {
            val scan = try {
                castDiscovery.scan(args.timeoutMs.toLong())
            } catch (e: Exception) {
                CastDiscovery.Scan(emptyList(), "Looking for Cast devices failed (${e.javaClass.simpleName}).")
            }
            invoke.resolve(JSObject().apply {
                put("ok", scan.error.isEmpty())
                put("devices", CastProtocol.devicesJson(scan.devices))
                put("summary", scan.error)
            })
        }
    }

    /** Play a link on a Cast device; `ok` only once the device reports it playing. */
    @Command
    fun castPlay(invoke: Invoke) {
        val a = invoke.parseArgs(CastPlayArgs::class.java)
        autonomyScope.launch {
            val r = try {
                castClient.play(
                    CastClient.Play(a.host, a.port, a.receiver, a.url, a.contentType, a.videoId, a.title, a.startS, a.kind),
                )
            } catch (e: Exception) {
                CastClient.fail("failed", "Casting failed (${e.javaClass.simpleName}).")
            }
            invoke.resolve(JSObject(r.toString()))
        }
    }

    /** What the Cast device is playing (its receiver and media status). */
    @Command
    fun castStatus(invoke: Invoke) {
        val a = invoke.parseArgs(CastTargetArgs::class.java)
        autonomyScope.launch {
            val r = try {
                castClient.status(a.host, a.port)
            } catch (e: Exception) {
                CastClient.fail("failed", "Reading the Cast device failed (${e.javaClass.simpleName}).")
            }
            invoke.resolve(JSObject(r.toString()))
        }
    }

    /** Stop casting: the app is closed, read back from the receiver. */
    @Command
    fun castStop(invoke: Invoke) {
        val a = invoke.parseArgs(CastTargetArgs::class.java)
        autonomyScope.launch {
            val r = try {
                castClient.stop(a.host, a.port)
            } catch (e: Exception) {
                CastClient.fail("failed", "Stopping the Cast device failed (${e.javaClass.simpleName}).")
            }
            invoke.resolve(JSObject(r.toString()))
        }
    }

    /** Pause or resume on the Cast device, read back from its media status. */
    @Command
    fun castMedia(invoke: Invoke) {
        val a = invoke.parseArgs(CastMediaArgs::class.java)
        autonomyScope.launch {
            val r = try {
                castClient.media(a.host, a.port, a.action)
            } catch (e: Exception) {
                CastClient.fail("failed", "The Cast device didn't take that (${e.javaClass.simpleName}).")
            }
            invoke.resolve(JSObject(r.toString()))
        }
    }

    @Command
    fun configSecretDelete(invoke: Invoke) {
        val args = invoke.parseArgs(ConfigSecretNameArgs::class.java)
        autonomyScope.launch {
            try {
                secureSecrets.delete(args.name)
                invoke.resolve(result(true, "Credential removed."))
            } catch (_: Exception) {
                invoke.resolve(result(false, "Credential could not be removed."))
            }
        }
    }

    @Command
    fun identityInfo(invoke: Invoke) {
        try {
            val info = deviceIdentity.info()
            invoke.resolve(JSObject().apply {
                put("ok", true)
                put("deviceId", info.deviceId)
                put("publicKey", info.publicKey)
                put("fingerprint", info.fingerprint)
            })
        } catch (_: Exception) {
            invoke.resolve(identityFailure("Android Keystore identity is unavailable."))
        }
    }

    @Command
    fun identitySignAuth(invoke: Invoke) {
        val args = invoke.parseArgs(IdentityAuthArgs::class.java)
        try {
            val signed = deviceIdentity.signAuth(args.hostId, args.nonce)
            invoke.resolve(JSObject().apply {
                put("ok", true)
                put("deviceId", signed.deviceId)
                put("counter", signed.counter)
                put("signature", signed.signature)
            })
        } catch (_: Exception) {
            invoke.resolve(identityFailure("Could not sign the PC authentication challenge."))
        }
    }

    @Command
    fun identitySignEnvelope(invoke: Invoke) {
        val args = invoke.parseArgs(IdentityEnvelopeArgs::class.java)
        try {
            val signed = deviceIdentity.signEnvelope(
                args.connectionNonce,
                args.messageType,
                args.taskId,
                args.payloadDigest,
            )
            invoke.resolve(JSObject().apply {
                put("ok", true)
                put("deviceId", signed.deviceId)
                put("counter", signed.counter)
                put("signature", signed.signature)
            })
        } catch (_: Exception) {
            invoke.resolve(identityFailure("Could not sign the remote protocol envelope."))
        }
    }

    @Command
    fun identitySignPairing(invoke: Invoke) {
        val args = invoke.parseArgs(IdentityPairingArgs::class.java)
        try {
            val signed = deviceIdentity.signPairing(
                args.hostId,
                args.challengeId,
                args.connectionNonce,
                args.deviceName,
            )
            invoke.resolve(JSObject().apply {
                put("ok", true)
                put("deviceId", signed.deviceId)
                put("publicKey", signed.publicKey)
                put("fingerprint", signed.fingerprint)
                put("deviceName", signed.deviceName)
                put("signature", signed.signature)
            })
        } catch (_: Exception) {
            invoke.resolve(identityFailure("Could not prove the phone identity for pairing."))
        }
    }

    @Command
    fun identityVerifyHostChallenge(invoke: Invoke) {
        val args = invoke.parseArgs(IdentityVerifyHostChallengeArgs::class.java)
        val verified = deviceIdentity.verifyHostChallenge(
            args.publicKey,
            args.expectedFingerprint,
            args.hostId,
            args.nonce,
            args.expiresAt,
            args.connectionId,
            args.signature,
        )
        invoke.resolve(JSObject().apply {
            put("ok", verified)
            put("verified", verified)
            put("summary", if (verified) "Host identity verified." else "Host identity verification failed.")
        })
    }

    @Command
    fun identityVerifyHostEnvelope(invoke: Invoke) {
        val args = invoke.parseArgs(IdentityVerifyHostEnvelopeArgs::class.java)
        val verified = deviceIdentity.verifyHostEnvelope(
            args.publicKey,
            args.expectedFingerprint,
            args.hostId,
            args.connectionNonce,
            args.counter,
            args.messageType,
            args.taskId,
            args.payloadDigest,
            args.signature,
        )
        invoke.resolve(JSObject().apply {
            put("ok", verified)
            put("verified", verified)
            put("summary", if (verified) "Host envelope verified." else "Host envelope verification failed.")
        })
    }

    @Command
    fun isEnabled(invoke: Invoke) {
        invoke.resolve(JSObject().apply { put("enabled", accessibilityEnabled()) })
    }

    @Command
    fun healthStatus(invoke: Invoke) {
        try {
            invoke.resolve(JSObject(EcosystemHealth.status(activity, accessibilityEnabled()).toString()))
        } catch (_: Exception) {
            invoke.reject("Health status is unavailable")
        }
    }

    @Command
    fun healthExport(invoke: Invoke) {
        try {
            EcosystemHealth.export(activity, invoke.parseArgs(HealthExportArgs::class.java).diagnosticsJson)
            invoke.resolve(result(true, "Choose where to save or share the diagnostics."))
        } catch (_: Exception) {
            invoke.resolve(result(false, "Diagnostics could not be exported."))
        }
    }

    /** The overnight self-test's switch and its kept nights (SelfTestNight.kt, MASTERPLAN
     *  idea 11). Read on demand by Settings; nothing is pushed to JS. */
    @Command
    fun selfTestNightly(invoke: Invoke) {
        val a = invoke.parseArgs(SelfTestNightlyArgs::class.java)
        launchCommand(invoke) {
            val on = SelfTestNight.config(activity.applicationContext, a.action.trim())
            invoke.resolve(result(true, if (on) "on" else "off").apply {
                put("enabled", on)
                put("nights", SelfTestNight.nights(activity.applicationContext))
            })
        }
    }

    /** The nightly look at what failed: its switch, the failures it reads and the lessons it
     *  proposes (LessonsNight.kt). JS asks; nothing is pushed to it. */
    @Command
    fun lessonsNightly(invoke: Invoke) {
        val a = invoke.parseArgs(LessonsNightlyArgs::class.java)
        launchCommand(invoke) {
            val ctx = activity.applicationContext
            val proposed = LessonsNight.command(ctx, a.action.trim(), a.failures, a.active)
            val on = LessonsNight.enabled(ctx)
            invoke.resolve(result(true, if (on) "on" else "off").apply {
                put("enabled", on)
                put("proposed", proposed)
            })
        }
    }

    /** A page JARVIS made runs in ArtifactViewer's sealed WebView; any artifact shares as a file;
     *  a document prints (Save as PDF). */
    @Command
    fun artifactAction(invoke: Invoke) {
        val args = invoke.parseArgs(ArtifactArgs::class.java)
        try {
            when (args.action) {
                "open" -> {
                    ArtifactViewer.open(activity, args.name, args.content)
                    invoke.resolve(result(true, "Opened ${args.name}."))
                }
                "share" -> {
                    ArtifactViewer.share(activity, args.name, args.content)
                    invoke.resolve(result(true, "Choose where to send ${args.name}."))
                }
                "print" -> {
                    ArtifactViewer.print(activity, args.name, args.content)
                    invoke.resolve(result(true, "Choose Save as PDF to keep ${args.name}."))
                }
                // A real file to attach to a message (Outbox.kt); nothing is shared or sent.
                "save" -> {
                    val file = Outbox.save(activity.cacheDir, args.name, args.content)
                    invoke.resolve(
                        result(true, "Saved ${file.name}.").apply {
                            put("path", file.absolutePath)
                            put("name", file.name)
                            put("bytes", file.length())
                        },
                    )
                }
                else -> invoke.resolve(result(false, "Unknown artifact action: ${args.action}."))
            }
        } catch (_: Exception) {
            val verb = when (args.action) { "share" -> "shared"; "print" -> "printed"; "save" -> "saved as a file"; else -> "opened" }
            invoke.resolve(result(false, "It couldn't be $verb."))
        }
    }

    @Command
    fun taskBegin(invoke: Invoke) {
        val args = invoke.parseArgs(TaskBeginArgs::class.java)
        val taskId = TaskJournalPayloadPolicy.safeId(args.taskId)
        val idempotencyKey = TaskJournalPayloadPolicy.safeId(
            args.idempotencyKey.ifBlank { args.taskId },
        )
        val goal = TaskJournalPayloadPolicy.safeText(args.goal, 2_000, allowEmpty = false)
        // Blank risk = classify here, with the same rule the operator enforces, rather
        // than keeping a second copy of it in the brain.
        val risk = if (args.risk.isBlank()) taskRisk(goal.orEmpty(), args.consequence, Locale.getDefault().language)
        else TaskJournalPayloadPolicy.safeRisk(args.risk)
        val capabilityProfile = TaskJournalPayloadPolicy.capabilityProfile(
            args.capabilityProfileJson,
        )
        val typedPlan = TaskJournalPayloadPolicy.typedPlan(args.typedPlanJson)
        if (taskId == null || idempotencyKey == null || goal == null || risk == null) {
            invoke.resolve(result(false, "A valid task id, goal, idempotency key, and R0-R3 risk are required."))
            return
        }
        if (capabilityProfile == null || typedPlan == null) {
            invoke.resolve(result(false, "Task metadata was invalid or contained sensitive material."))
            return
        }
        if (args.deadlineAtMs <= System.currentTimeMillis()) {
            invoke.resolve(result(false, "The task deadline has already expired."))
            return
        }
        launchCommand(invoke) {
            val nativeSourceDevice = deviceIdentity.info().deviceId
            if (
                args.sourceDeviceId.isNotBlank() &&
                args.sourceDeviceId.trim() != nativeSourceDevice
            ) {
                invoke.resolve(result(false, "The claimed task source did not match this device."))
                return@launchCommand
            }
            val now = System.currentTimeMillis()
            val outcome = autonomyDao.begin(
                AutonomyTaskEntity(
                    taskId = taskId,
                    idempotencyKey = idempotencyKey,
                    goal = goal,
                    state = "planning",
                    risk = risk,
                    deadlineAtMs = args.deadlineAtMs,
                    sourceDeviceId = nativeSourceDevice,
                    capabilityProfileJson = capabilityProfile,
                    retryBudget = args.retryBudget.coerceIn(0, 10),
                    typedPlanJson = typedPlan,
                    createdAtMs = now,
                    updatedAtMs = now,
                ),
            )
            val accepted = outcome.task
            if (accepted == null || outcome.conflict.isNotBlank()) {
                invoke.resolve(
                    result(
                        false,
                        if (outcome.conflict == "idempotency_conflict") {
                            "That idempotency key belongs to a different immutable task specification."
                        } else {
                            "That task id conflicts with an existing durable task."
                        },
                    ),
                )
                return@launchCommand
            }
            val terminal = accepted.state in setOf("succeeded", "failed", "cancelled") ||
                accepted.cancelRequested
            if (!terminal) {
                AutonomySupervisorService.start(activity, accepted.taskId)
            }
            invoke.resolve(JSObject().apply {
                put("ok", true)
                put(
                    "summary",
                    when {
                        outcome.created -> "Durable task accepted."
                        terminal -> "Existing terminal task returned idempotently."
                        else -> "Existing task resumed idempotently."
                    },
                )
                put("taskId", accepted.taskId)
                put("state", accepted.state)
                put("eventSeq", accepted.eventSeq)
                put("created", outcome.created)
                put("idempotent", !outcome.created)
                put("result", accepted.result)
                put("cancelRequested", accepted.cancelRequested)
                put(
                    "verified",
                    accepted.state == "succeeded" &&
                        accepted.verificationReceipt.isNotBlank() &&
                        accepted.verificationDigest.isNotBlank(),
                )
                put("verificationReceipt", accepted.verificationReceipt)
                put("verificationDigest", accepted.verificationDigest)
                put("verifiedAtMs", accepted.verifiedAtMs)
            })
        }
    }

    @Command
    fun taskCheckpoint(invoke: Invoke) {
        val args = invoke.parseArgs(TaskCheckpointArgs::class.java)
        val allowed = setOf("planning", "policy_check", "executing", "verifying", "suspended")
        if (args.taskId.isBlank() || args.state !in allowed) {
            invoke.resolve(result(false, "Invalid task checkpoint."))
            return
        }
        val receipt = TaskJournalPayloadPolicy.safeText(args.receipt, 800)
        val verifiedCheckpoint = TaskJournalPayloadPolicy.verifiedCheckpoint(
            args.verifiedCheckpoint,
        )
        if (receipt == null || verifiedCheckpoint == null) {
            invoke.resolve(result(false, "Checkpoint contained sensitive or malformed journal data."))
            return
        }
        launchCommand(invoke) {
            val changed = autonomyDao.checkpoint(
                args.taskId,
                args.state,
                args.step.coerceAtLeast(0),
                receipt,
                System.currentTimeMillis(),
                verifiedCheckpoint,
            )
            invoke.resolve(result(changed == 1, if (changed == 1) "Checkpoint persisted." else "Task is missing or cancelled."))
        }
    }

    @Command
    fun taskFinish(invoke: Invoke) {
        val args = invoke.parseArgs(TaskFinishArgs::class.java)
        val allowed = setOf("succeeded", "failed", "suspended", "cancelled")
        if (args.taskId.isBlank() || args.state !in allowed) {
            invoke.resolve(result(false, "Invalid terminal task state."))
            return
        }
        val verificationReceipt = args.verificationReceipt.trim()
        if (args.state == "succeeded" && !VERIFICATION_RECEIPT.matches(verificationReceipt)) {
            invoke.resolve(result(false, "Success rejected: a valid verification receipt is required."))
            return
        }
        launchCommand(invoke) {
            val accepted = finishJournalTask(
                activity,
                autonomyDao,
                args.taskId,
                args.state,
                args.result,
                verificationReceipt,
            )
            invoke.resolve(
                result(
                    accepted,
                    if (accepted) "Terminal result persisted."
                    else "Terminal transition rejected because the task is stale, cancelled, expired, or already terminal.",
                ),
            )
        }
    }

    @Command
    fun taskCancel(invoke: Invoke) {
        val args = invoke.parseArgs(TaskIdArgs::class.java)
        if (args.taskId.isBlank()) return invoke.resolve(result(false, "A task id is required."))
        service()?.cancelAllActions()
        launchCommand(invoke) {
            val changed = autonomyDao.cancel(args.taskId, System.currentTimeMillis())
            if (changed == 1) AutonomySupervisorService.cancel(activity, args.taskId)
            invoke.resolve(
                result(
                    changed == 1,
                    if (changed == 1) "Task cancelled and actuator lease invalidated."
                    else "Cancellation rejected because the task is missing or already terminal.",
                ),
            )
        }
    }

    // ── Recorded demonstrations and their replays ──────────────────────────────────
    // DemoRecorder records the user doing a task once (stable anchors only); the core's
    // memory.compile_demonstration turns it into a typed workflow; WorkflowRunner replays
    // it natively and reports a receipt only when every postcondition held.

    @Command
    fun demonstration(invoke: Invoke) {
        val args = invoke.parseArgs(ActionOptionsArgs::class.java)
        val options = try { JSONObject(args.options) } catch (_: Exception) { JSONObject() }
        val ctx = activity.applicationContext
        when (args.action) {
            // LauncherApps' first scan takes seconds, so off the main thread.
            "apps" -> autonomyScope.launch {
                val apps = LauncherApps.all(ctx).filter { it.packageName != ctx.packageName }
                    .distinctBy { it.packageName }.sortedBy { it.label.lowercase() }
                invoke.resolve(JSObject().apply {
                    put("ok", true)
                    put("apps", JSArray().apply {
                        apps.forEach { put(JSObject().apply { put("label", it.label); put("packageName", it.packageName) }) }
                    })
                })
            }
            "start" -> {
                val error = DemoRecorder.start(ctx, options.optString("packageName"))
                invoke.resolve(if (error == null) result(true, "Recording.") else result(false, error))
            }
            "finish" -> {
                activity.runOnUiThread { DemoRecorder.finish() }
                invoke.resolve(result(true, "Finishing."))
            }
            "cancel" -> {
                DemoRecorder.cancel()
                invoke.resolve(result(true, "Recording discarded."))
            }
            "take" -> invoke.resolve(JSObject(DemoRecorder.take().toString()))
            // Learn from my phone tasks (MASTERPLAN F6): the kept operator traces. Only the
            // Memory view calls these; file work, so off the main thread.
            "trace_status", "trace_config", "trace_list", "trace_delete", "trace_clear" -> autonomyScope.launch {
                invoke.resolve(JSObject(OperatorTraceStore.command(ctx, args.action, options).toString()))
            }
            else -> invoke.resolve(JSObject(DemoRecorder.status().toString()))
        }
    }

    @Command
    fun workflowRun(invoke: Invoke) {
        val args = invoke.parseArgs(ActionOptionsArgs::class.java)
        val options = try { JSONObject(args.options) } catch (_: Exception) { JSONObject() }
        val ctx = activity.applicationContext
        when (args.action) {
            "env" -> invoke.resolve(JSObject(WorkflowRunner.environment(ctx, options.optString("packageName")).toString()))
            "start" -> {
                val runId = TaskJournalPayloadPolicy.safeId(options.optString("runId"))
                if (runId == null) {
                    invoke.resolve(result(false, "A run id is required."))
                    return
                }
                val error = WorkflowRunner.start(
                    ctx,
                    options.optJSONObject("workflow")?.toString() ?: "{}",
                    options.optJSONObject("params")?.toString() ?: "{}",
                    runId,
                    // App Atlas: the model routes a repair may use, as a JSON string the
                    // brain resolved (the same shape operator_start takes), and the app's name.
                    routesJson = options.optString("routesJson"),
                    appLabel = options.optString("appLabel"),
                    atlas = options.optBoolean("atlas"),
                )
                invoke.resolve(if (error == null) result(true, "Replay started.") else result(false, error).apply { put("error", "busy_or_invalid") })
            }
            "cancel" -> {
                WorkflowRunner.cancel()
                invoke.resolve(result(true, "Stopping."))
            }
            else -> invoke.resolve(JSObject(WorkflowRunner.status(options.optString("runId"), options.optInt("since")).toString()))
        }
    }

    // ── Native operator ──────────────────────────────────────────────────────────
    // The whole phone_task loop runs natively (NativeOperator / OperatorCore) because
    // a hidden WebView is paused ~60s after JARVIS leaves the foreground. JS starts a
    // task and polls its progress; it never has to be awake for the task to finish.

    @Command
    fun operatorStart(invoke: Invoke) {
        val args = invoke.parseArgs(OperatorStartArgs::class.java)
        val taskId = TaskJournalPayloadPolicy.safeId(args.taskId)
        val goal = args.goal.trim()
        if (taskId == null || goal.isEmpty()) {
            invoke.resolve(result(false, "A task id and goal are required."))
            return
        }
        if (service() == null) {
            invoke.resolve(result(false, "The JARVIS accessibility service isn't enabled.").apply {
                put("error", "accessibility_disabled")
            })
            return
        }
        if (WorkflowRunner.isRunning() || DemoRecorder.active) {
            invoke.resolve(result(false, "A learned task or a recording is using the screen.").apply { put("error", "operator_busy") })
            return
        }
        // Consent for an external side effect (send, share, post, call) has to be taken
        // NOW, while JARVIS is on screen — mid-task, its UI is behind the driven app.
        val risk = taskRisk(goal, args.consequence, Locale.getDefault().language)
        if (risk == "R2" && !args.consent) {
            invoke.resolve(result(false, "This task has an external side effect and needs approval first.").apply {
                put("error", "needs_consent")
                put("needsConsent", true)
                put("risk", risk)
            })
            return
        }
        val routes = NativeOperator.parseRoutes(args.routesJson)
        if (routes.isEmpty()) {
            invoke.resolve(result(false, "No usable model route was supplied.").apply { put("error", "no_routes") })
            return
        }
        launchCommand(invoke) {
            val row = autonomyDao.get(taskId)
            if (row == null || row.cancelRequested || row.state !in setOf("planning", "policy_check", "executing", "verifying")) {
                invoke.resolve(result(false, "The task journal has no active task $taskId.").apply { put("error", "task_journal_unavailable") })
                return@launchCommand
            }
            val error = NativeOperator.start(
                activity, autonomyDao, taskId, goal, args.consent && risk == "R2", risk, routes, args.stayInApp,
                args.lessonsJson,
            )
            invoke.resolve(
                if (error == null) result(true, "Phone task started.")
                else result(false, error).apply { put("error", "operator_busy") },
            )
        }
    }

    @Command
    fun operatorStatus(invoke: Invoke) {
        val args = invoke.parseArgs(OperatorStatusArgs::class.java)
        invoke.resolve(JSObject(NativeOperator.status(args.taskId, args.since).toString()))
    }

    @Command
    fun taskStatus(invoke: Invoke) {
        val args = invoke.parseArgs(TaskIdArgs::class.java)
        launchCommand(invoke) {
            val row = autonomyDao.get(args.taskId)
            if (row == null) {
                // JS forgets a remembered id on this code (a shell with nothing behind it).
                invoke.resolve(result(false, "Task not found.").apply { put("error", "not_found") })
            } else {
                invoke.resolve(JSObject().apply {
                    put("ok", true)
                    put("summary", row.state)
                    put("taskId", row.taskId)
                    put("goal", row.goal)
                    put("state", row.state)
                    put("step", row.step)
                    put("receipt", row.receipt)
                    put("result", row.result)
                    put("eventSeq", row.eventSeq)
                    put("idempotencyKey", row.idempotencyKey)
                    put("sourceDeviceId", row.sourceDeviceId)
                    put("capabilityProfileJson", row.capabilityProfileJson)
                    put("retryBudget", row.retryBudget)
                    put("retryCount", row.retryCount)
                    put("typedPlanJson", row.typedPlanJson)
                    put("lastVerifiedCheckpoint", row.lastVerifiedCheckpoint)
                    put("cancelRequested", row.cancelRequested)
                    put("verified", row.state == "succeeded" && row.verificationDigest.isNotBlank())
                    put("verificationReceipt", row.verificationReceipt)
                    put("verificationDigest", row.verificationDigest)
                    put("verifiedAtMs", row.verifiedAtMs)
                    put("updatedAtMs", row.updatedAtMs)
                    put("events", JSArray().apply {
                        autonomyDao.events(row.taskId, 0L, 200).forEach { event ->
                            put(JSObject().apply {
                                put("taskId", event.taskId)
                                put("seq", event.seq)
                                put("eventType", event.eventType)
                                put("state", event.state)
                                put("step", event.step)
                                put("checkpointJson", event.checkpointJson)
                                put("evidenceDigest", event.evidenceDigest)
                                put("createdAtMs", event.createdAtMs)
                            })
                        }
                    })
                })
            }
        }
    }

    /**
     * `service() != null` only reflects whether the OS has ALREADY bound our
     * accessibility service instance in this process — right after a cold app
     * launch (or if the system briefly rebinds it), that can lag a few hundred ms
     * behind the user's actual Settings toggle, which reported "please enable
     * accessibility" even when it was already granted. Fall back to reading the
     * system's own enabled-services list (the same source Settings ▸ Accessibility
     * itself reads from) so a merely-not-yet-bound service still counts as enabled.
     */
    private fun accessibilityEnabled(): Boolean {
        if (service() != null) return true
        val expected = "${activity.packageName}/${JarvisAccessibilityService::class.java.name}"
        val enabledList = Settings.Secure.getString(
            activity.contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
        ) ?: return false
        return enabledList.split(':').any { it.equals(expected, ignoreCase = true) }
    }

    @Command
    fun observe(invoke: Invoke) {
        val out = JSObject()
        val svc = service()
        if (svc == null) {
            out.put("app", "")
            out.put("nodes", JSArray())
            out.put("ready", false)
            invoke.resolve(out)
            return
        }
        val snapshot = svc.snapshot()
        val arr = JSArray()
        for (n in snapshot.nodes) {
            val jn = JSObject()
            jn.put("index", n.index)
            jn.put("text", n.text)
            jn.put("description", n.description)
            jn.put("id", n.id)
            jn.put("role", n.role)
            jn.put("enabled", n.enabled)
            jn.put("focused", n.focused)
            jn.put("clickable", n.clickable)
            jn.put("editable", n.editable)
            jn.put("scrollable", n.scrollable)
            jn.put("checked", n.checked)
            jn.put("selected", n.selected)
            jn.put("password", n.password)
            jn.put("actions", JSArray().apply { n.actions.forEach { put(it) } })
            jn.put("windowId", n.windowId)
            jn.put("path", n.path)
            jn.put("collectionIndex", n.collectionIndex)
            jn.put("selector", n.selector)
            jn.put(
                "bounds",
                JSObject().apply {
                    put("x", n.bounds.left)
                    put("y", n.bounds.top)
                    put("w", n.bounds.width())
                    put("h", n.bounds.height())
                },
            )
            arr.put(jn)
        }
        out.put("app", snapshot.app)
        out.put("nodes", arr)
        out.put("ready", true)
        out.put("generation", snapshot.generation)
        out.put("windowId", snapshot.windowId)
        out.put("observedAtMs", snapshot.observedAtMs)
        invoke.resolve(out)
    }

    @Command
    fun tap(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(TapArgs::class.java)
        svc.tapIndex(targetReceipt(args)) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun tapXy(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(TapXyArgs::class.java)
        svc.tapXY(args.x, args.y, args.observationGeneration, args.expectedApp) {
            invoke.resolve(actionResult(it))
        }
    }

    @Command
    fun longPress(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(TapArgs::class.java)
        svc.longPressIndex(targetReceipt(args)) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun doubleTap(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(TapArgs::class.java)
        svc.doubleTapIndex(targetReceipt(args)) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun setText(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(SetTextArgs::class.java)
        svc.setTextIndex(targetReceipt(args), args.text) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun typeText(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(TypeTextArgs::class.java)
        svc.typeFocused(targetReceipt(args), args.text) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun scroll(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(ScrollArgs::class.java)
        svc.scrollDir(args.direction) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun back(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        svc.goBack { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun home(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        svc.goHome { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun swipe(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(SwipeArgs::class.java)
        svc.dispatchSwipe(
            args.startX,
            args.startY,
            args.endX,
            args.endY,
            args.duration,
            args.observationGeneration,
            args.expectedApp,
        ) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun captureScreenshot(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.R) {
            invoke.resolve(result(false, "Screenshot requires Android 11+."))
            return
        }
        svc.captureScreenshotBase64 { base64 ->
            if (base64 == null) {
                invoke.resolve(result(false, "Failed to capture screenshot (null)."))
            } else {
                val out = JSObject()
                out.put("ok", true)
                out.put("base64", base64)
                invoke.resolve(out)
            }
        }
    }

    @Command
    fun openApp(invoke: Invoke) {
        val args = invoke.parseArgs(OpenAppArgs::class.java)
        if (service()?.isDeviceLocked() == true) {
            invoke.resolve(JSObject().apply {
                put("ok", false)
                put("summary", "The phone is locked; task suspended until unlock.")
                put("code", "device_locked")
            })
            return
        }
        val ok = launchApp(activity, args.name)
        invoke.resolve(result(ok, if (ok) "Opened ${args.name}." else "Couldn't find an app called ${args.name}."))
    }

    @Command
    fun openUrl(invoke: Invoke) {
        val args = invoke.parseArgs(OpenUrlArgs::class.java)
        var url = args.url.trim()
        if (url.isEmpty()) {
            invoke.resolve(result(false, "No URL given."))
            return
        }
        if (!url.contains("://")) url = "https://$url"
        // The URL is model-authored, and web pages the model read can steer it. Only
        // web links: a deep-link scheme (upi:, intent:, content:, an app's own) would
        // let injected text drive another app straight from open_website.
        val scheme = Uri.parse(url).scheme?.lowercase()
        if (scheme != "https" && scheme != "http") {
            invoke.resolve(result(false, "I only open web links (http/https), not $scheme: links."))
            return
        }
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            activity.startActivity(intent)
            invoke.resolve(result(true, "Opened $url."))
        } catch (_: Exception) {
            invoke.resolve(result(false, "Couldn't open that link."))
        }
    }

    @Command
    fun setVolume(invoke: Invoke) {
        val args = invoke.parseArgs(VolumeArgs::class.java)
        val am = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        val level = args.level.coerceIn(0, 100)
        val vol = (level * max / 100.0).toInt().coerceIn(0, max)
        // What puts it back ("undo"), read before the change.
        val before = DirectActions.volumeNow(activity)
        val wasIndex = am.getStreamVolume(AudioManager.STREAM_MUSIC)
        am.setStreamVolume(AudioManager.STREAM_MUSIC, vol, 0)
        val observed = am.getStreamVolume(AudioManager.STREAM_MUSIC)
        val verified = observed == vol
        val actualPercent = if (max > 0) observed * 100 / max else 0
        invoke.resolve(result(verified, if (verified) "Media volume is $actualPercent%."
            else "The phone's volume did not reach the requested level.").apply {
            if (verified && before != null && observed != wasIndex) put("undo", before)
            put("verification", JSONObject()
                .put("status", if (verified) "verified" else "unverified")
                .put("method", "android_audio_manager_readback")
                .put("expected", JSONObject().put("streamIndex", vol))
                .put("observed", JSONObject().put("streamIndex", observed)))
        })
    }

    @Command
    fun setWakeSensitivity(invoke: Invoke) {
        val args = invoke.parseArgs(VolumeArgs::class.java)
        val level = WakeSensitivity.normalize(args.level)
        val saved = WakeWordManager.setSensitivity(activity.applicationContext, level)
        invoke.resolve(result(saved, if (saved) "Wake word sensitivity set to $level."
            else "Could not save wake word sensitivity. Please try again."))
    }

    @Command
    fun readClipboard(invoke: Invoke) {
        val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = cm.primaryClip
        if (clip == null || clip.itemCount == 0) {
            // Android 10+ hands an app that isn't in front no clip at all: that's not empty.
            val focused = activity.hasWindowFocus()
            invoke.resolve(
                result(
                    focused,
                    if (focused) "Your clipboard is empty."
                    else "Android only lets JARVIS read the clipboard while JARVIS is open on screen.",
                ),
            )
            return
        }
        val text = clip.getItemAt(0).coerceToText(activity)?.toString()?.trim().orEmpty()
        invoke.resolve(
            result(
                text.isNotEmpty(),
                if (text.isNotEmpty()) text else "Your clipboard is empty.",
            ),
        )
    }

    @Command
    fun openSystemSettings(invoke: Invoke) {
        val args = invoke.parseArgs(SystemSettingsArgs::class.java)
        val target = args.target.trim()
        // The screens the app's own buttons name, by code. An unknown code opens
        // nothing rather than some other screen reported as the one asked for.
        val action = when (target) {
            "app_permissions" -> Settings.ACTION_APPLICATION_DETAILS_SETTINGS
            "background" -> Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS
            "notifications" -> Settings.ACTION_APP_NOTIFICATION_SETTINGS
            // Where "Digital assistant app" is chosen; Android has no direct role request for it.
            "assistant" -> Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS
            "wifi" -> Settings.ACTION_WIFI_SETTINGS
            "bluetooth" -> Settings.ACTION_BLUETOOTH_SETTINGS
            "battery" -> Settings.ACTION_BATTERY_SAVER_SETTINGS
            "location" -> Settings.ACTION_LOCATION_SOURCE_SETTINGS
            "sound" -> Settings.ACTION_SOUND_SETTINGS
            "accessibility" -> Settings.ACTION_ACCESSIBILITY_SETTINGS
            "speech" -> "com.android.settings.TTS_SETTINGS"
            "", "settings" -> Settings.ACTION_SETTINGS
            else -> {
                invoke.resolve(result(false, "There's no \"$target\" settings screen to open."))
                return
            }
        }
        try {
            val intent = Intent(action).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            if (target == "app_permissions") intent.data = Uri.parse("package:${activity.packageName}")
            if (target == "notifications") intent.putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
            activity.startActivity(intent)
            invoke.resolve(result(true, "Opened ${target.ifEmpty { "system" }} settings."))
        } catch (_: Exception) {
            invoke.resolve(result(false, "Couldn't open settings."))
        }
    }

    @Command
    fun closeApp(invoke: Invoke) {
        // Without kill permissions we send the user home — honest partial close.
        val args = invoke.parseArgs(CloseAppArgs::class.java)
        val name = args.name.trim()
        val intent = Intent(Intent.ACTION_MAIN).apply {
            addCategory(Intent.CATEGORY_HOME)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK
        }
        activity.startActivity(intent)
        invoke.resolve(
            result(
                true,
                if (name.isEmpty()) "Went to the home screen."
                else "Left $name — switched to the home screen.",
            ),
        )
    }

    @Command
    fun openAccessibilitySettings(invoke: Invoke) {
        val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(intent)
        invoke.resolve(result(true, "Opened Accessibility settings."))
    }

    // ── Read-only file access (Storage Access Framework) ────────────────────────
    // Scoped to ONE user-granted folder tree at a time — no broad filesystem access.
    // The JS side persists the returned tree `uri` and passes it back on every
    // read_file/list_directory call; nothing here is stored natively.

    @Command
    fun pickFolder(invoke: Invoke) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }
        startActivityForResult(invoke, intent, "pickFolderResult")
    }

    @ActivityCallback
    private fun pickFolderResult(invoke: Invoke, activityResult: ActivityResult) {
        val uri = activityResult.data?.data
        if (activityResult.resultCode != Activity.RESULT_OK || uri == null) {
            invoke.resolve(result(false, "No folder was chosen."))
            return
        }
        try {
            activity.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (_: Exception) {
        }
        val name = DocumentFile.fromTreeUri(activity, uri)?.name ?: uri.lastPathSegment ?: "folder"
        val out = result(true, "Granted read access to \"$name\".")
        out.put("uri", uri.toString())
        out.put("name", name)
        invoke.resolve(out)
    }

    // ── Photos to send on WhatsApp (MediaPick.kt) ────────────────────────────────
    // Android's photo picker (the backported one, or a document picker, on older phones):
    // nothing to grant, and JARVIS reads only what the user ticks. What they pick is copied
    // into one Outbox folder at once: a send can wait 2 h on its notification (Decisions.kt),
    // longer than the picker's grant is sure to last. The folder's path is what a WhatsApp
    // message attaches (comms.ts, DirectActions.whatsappFile).

    @Command
    fun pickMedia(invoke: Invoke) {
        // Android starts no activity for an app that isn't in front (a WhatsApp or Telegram
        // command), and the picker's answer would never come.
        if (!AppFront.inFront) {
            invoke.resolve(pickFailure("Open JARVIS to pick the photos: nothing was attached or sent.", "needs_foreground"))
            return
        }
        val intent = ActivityResultContracts.PickMultipleVisualMedia()
            .createIntent(activity, PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
        startActivityForResult(invoke, intent, "pickMediaResult")
    }

    @ActivityCallback
    private fun pickMediaResult(invoke: Invoke, activityResult: ActivityResult) {
        val uris = ActivityResultContracts.PickMultipleVisualMedia()
            .parseResult(activityResult.resultCode, activityResult.data)
        if (uris.isEmpty()) {
            invoke.resolve(pickFailure("No photos were picked, so nothing was attached or sent.", "nothing_picked"))
            return
        }
        // Off the main thread: a video can take seconds to copy.
        launchCommand(invoke) { invoke.resolve(copyPicked(uris)) }
    }

    private fun pickFailure(summary: String, code: String): JSObject =
        result(false, summary).apply { put("code", code) }

    /** Copy what was picked, in the order picked, into a new Outbox folder. */
    private fun copyPicked(uris: List<Uri>): JSObject {
        val resolver = activity.contentResolver
        class Item(val uri: Uri, val name: String?, val size: Long, val type: String)
        val items = uris.map { uri ->
            var name: String? = null
            var size = 0L
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    name = if (c.isNull(0)) null else c.getString(0)
                    size = if (c.isNull(1)) 0L else c.getLong(1)
                }
            }
            Item(uri, name, size, resolver.getType(uri) ?: MediaPick.OCTET)
        }
        val label = MediaPick.label(items.map { it.type })
        val wanted = items.sumOf { it.size }
        if (!MediaPick.fits(wanted, activity.cacheDir.usableSpace)) {
            return pickFailure("What you picked comes to ${wanted / (1024 * 1024)} MB, more than the phone has room to copy. Pick fewer: nothing was attached or sent.", "too_large")
        }
        val dir = Outbox.newFolder(activity.cacheDir)
        return try {
            val types = MimeTypeMap.getSingleton()
            val names = JSArray()
            var bytes = 0L
            items.forEachIndexed { i, item ->
                val own = item.name?.substringAfterLast('.', "")?.lowercase()?.takeIf { it.isNotEmpty() }
                val saysItsType = own != null && types.getMimeTypeFromExtension(own) == item.type
                val saved = MediaPick.savedName(i, item.name, if (saysItsType) null else types.getExtensionFromMimeType(item.type))
                val input = resolver.openInputStream(item.uri) ?: throw java.io.IOException("couldn't open ${item.name ?: "a pick"}")
                input.use { from -> java.io.File(dir, saved).outputStream().use { bytes += from.copyTo(it) } }
                names.put(MediaPick.shownName(saved))
            }
            result(true, "Picked $label.").apply {
                put("path", dir.absolutePath)
                put("label", label)
                put("count", items.size)
                put("bytes", bytes)
                put("names", names)
            }
        } catch (e: Exception) {
            dir.deleteRecursively()
            android.util.Log.w("PhonePlugin", "copying the pick failed", e)
            pickFailure("I couldn't copy what you picked (${e.message ?: e.javaClass.simpleName}), so nothing was attached or sent.", "pick_failed")
        }
    }

    /** Walk from the granted tree root through `/`-separated path segments. */
    private fun resolveDoc(treeUri: Uri, path: String): DocumentFile? {
        var doc: DocumentFile? = DocumentFile.fromTreeUri(activity, treeUri) ?: return null
        for (seg in path.split("/").filter { it.isNotBlank() }) {
            doc = doc?.listFiles()?.firstOrNull { it.name == seg }
            if (doc == null) return null
        }
        return doc
    }

    @Command
    fun listDirectory(invoke: Invoke) {
        val args = invoke.parseArgs(FileOpArgs::class.java)
        if (args.uri.isBlank()) {
            invoke.resolve(result(false, "No folder has been granted yet — choose one in Settings."))
            return
        }
        val treeUri = Uri.parse(args.uri)
        val dir = resolveDoc(treeUri, args.path)
        if (dir == null || !dir.isDirectory) {
            invoke.resolve(result(false, "Couldn't find that folder."))
            return
        }
        val children = dir.listFiles()
        val entries = JSArray()
        for (c in children) {
            entries.put(
                JSObject().apply {
                    put("name", c.name ?: "")
                    put("isDir", c.isDirectory)
                },
            )
        }
        val out = result(true, if (children.isEmpty()) "This folder is empty." else "Found ${children.size} item(s).")
        out.put("entries", entries)
        invoke.resolve(out)
    }

    @Command
    fun readFile(invoke: Invoke) {
        val args = invoke.parseArgs(FileOpArgs::class.java)
        if (args.uri.isBlank()) {
            invoke.resolve(result(false, "No folder has been granted yet — choose one in Settings."))
            return
        }
        val treeUri = Uri.parse(args.uri)
        val file = resolveDoc(treeUri, args.path)
        if (file == null || file.isDirectory) {
            invoke.resolve(result(false, "Couldn't find that file."))
            return
        }
        val read = try {
            activity.contentResolver.openInputStream(file.uri)?.use { FileText.read(file.name ?: "That file", it) }
        } catch (_: Exception) {
            null
        }
        invoke.resolve(
            when {
                read == null -> result(false, "Couldn't open that file.")
                read.text == null -> result(false, read.problem)
                else -> result(true, "Read ${file.name}.").apply { put("content", read.text) }
            },
        )
    }

    // ── Clock: alarms and timers in the user's REAL Clock app ───────────────────
    // Everything time-based goes through android.provider.AlarmClock, which hands
    // the request to whichever Clock app the user actually uses. Deliberately NOT
    // an in-app AlarmManager alarm: those live and die with this process, don't
    // appear anywhere the user can see or edit them, and are silently lost on
    // reboot. And deliberately NOT the accessibility operator either — these are
    // documented public intents, so there's no screen-driving to go wrong.
    //
    // EXTRA_SKIP_UI asks the Clock to set it without coming to the foreground. Most
    // Clock apps honour it; the ones that don't will show their own UI, which is
    // the correct fallback rather than a failure.

    private fun calendarDays(spec: String): ArrayList<Int> {
        val days = ArrayList<Int>()
        val s = spec.trim().lowercase()
        if (s.isEmpty()) return days
        val byName = mapOf(
            "mon" to Calendar.MONDAY, "tue" to Calendar.TUESDAY, "wed" to Calendar.WEDNESDAY,
            "thu" to Calendar.THURSDAY, "fri" to Calendar.FRIDAY, "sat" to Calendar.SATURDAY,
            "sun" to Calendar.SUNDAY,
        )
        when (s) {
            "daily", "everyday", "every day" -> days.addAll(byName.values)
            "weekdays" -> days.addAll(listOf(Calendar.MONDAY, Calendar.TUESDAY, Calendar.WEDNESDAY, Calendar.THURSDAY, Calendar.FRIDAY))
            "weekends" -> days.addAll(listOf(Calendar.SATURDAY, Calendar.SUNDAY))
            else -> for (part in s.split(",")) {
                val key = part.trim().take(3)
                byName[key]?.let { if (!days.contains(it)) days.add(it) }
            }
        }
        return days
    }

    /** Fire a Clock intent, or report honestly that no Clock app accepted it.
     *
     * ponytail: Android 10+ blocks background activity starts silently (no throw),
     * so a wake-word request made while JARVIS is backgrounded could no-op. In
     * practice the SYSTEM_ALERT_WINDOW grant this app already asks for exempts it.
     * If that turns out not to hold on some OEM, the upgrade path is a foreground
     * service or a notification the user taps — not a retry loop here. */
    private fun startClockIntent(intent: Intent, okMessage: String): JSObject {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (intent.resolveActivity(activity.packageManager) == null) {
            return result(false, "I couldn't find a clock app on this phone that handles that.")
        }
        return try {
            activity.startActivity(intent)
            result(true, okMessage)
        } catch (exc: Exception) {
            result(false, "The clock app wouldn't accept that: ${exc.message}")
        }
    }

    // ── Calendar: agenda items in the user's REAL calendar ──────────────────────
    // Same reasoning as the Clock above: an entry the user can only see inside
    // JARVIS isn't on their calendar in any sense that matters. Writes go through
    // CalendarContract so they land silently in whatever calendar they actually
    // use, and sync to every other device that calendar is signed into.
    //
    // Permission is asked for, never assumed: with WRITE_CALENDAR we insert
    // directly; without it we fall back to ACTION_INSERT, which needs no
    // permission and opens the calendar's own prefilled new-event screen. That
    // fallback is a real answer, not a failure — the user still gets the event.

    private fun hasCalendarWrite(): Boolean =
        ContextCompat.checkSelfPermission(activity, android.Manifest.permission.WRITE_CALENDAR) ==
            PackageManager.PERMISSION_GRANTED &&
        ContextCompat.checkSelfPermission(activity, android.Manifest.permission.READ_CALENDAR) ==
            PackageManager.PERMISSION_GRANTED

    /** The calendar to write into: the account's primary one, else the first the
     *  user can actually contribute to. Null when none is usable. */
    private fun primaryCalendarId(): Long? {
        val projection = arrayOf(
            CalendarContract.Calendars._ID,
            CalendarContract.Calendars.IS_PRIMARY,
            CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL,
        )
        return try {
            activity.contentResolver.query(
                CalendarContract.Calendars.CONTENT_URI, projection,
                "${CalendarContract.Calendars.VISIBLE} = 1", null, null,
            )?.use { c ->
                var fallback: Long? = null
                while (c.moveToNext()) {
                    val id = c.getLong(0)
                    val access = c.getInt(2)
                    if (access < CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR) continue
                    if (c.getInt(1) == 1) return@use id
                    if (fallback == null) fallback = id
                }
                fallback
            }
        } catch (_: SecurityException) {
            null
        }
    }

    @Command
    fun calendarAction(invoke: Invoke) {
        val args = invoke.parseArgs(CalendarArgs::class.java)
        val title = args.title.trim().ifEmpty { "JARVIS" }
        // A zero-length event renders as a point in time in most calendar UIs and is
        // easy to miss, so give a bare agenda item a sensible half-hour block.
        val start = args.startMillis
        val end = if (args.endMillis > start) args.endMillis else start + 30 * 60 * 1000

        val response = when (args.action.trim().lowercase()) {
            "add" -> {
                if (start <= 0) {
                    result(false, "I need a time before I can put that in your calendar.")
                } else if (!hasCalendarWrite()) {
                    // No permission: hand the event to the calendar's own new-event
                    // screen, which needs none. Deliberately NOT also firing a
                    // permission request here — that dialog and this activity would
                    // race, and the dialog loses. Permission is asked for from the
                    // Settings toggle ("request_permission"), where nothing competes.
                    val intent = Intent(Intent.ACTION_INSERT)
                        .setData(CalendarContract.Events.CONTENT_URI)
                        .putExtra(CalendarContract.Events.TITLE, title)
                        .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, start)
                        .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, end)
                    if (args.notes.isNotBlank()) {
                        intent.putExtra(CalendarContract.Events.DESCRIPTION, args.notes)
                    }
                    startClockIntent(intent, "Opened your calendar to add it — tap save.")
                } else {
                    val calId = primaryCalendarId()
                    if (calId == null) {
                        result(false, "I couldn't find a calendar on this phone I'm allowed to write to.")
                    } else {
                        try {
                            val values = ContentValues().apply {
                                put(CalendarContract.Events.CALENDAR_ID, calId)
                                put(CalendarContract.Events.TITLE, title)
                                put(CalendarContract.Events.DTSTART, start)
                                put(CalendarContract.Events.DTEND, end)
                                put(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().id)
                                if (args.notes.isNotBlank()) {
                                    put(CalendarContract.Events.DESCRIPTION, args.notes)
                                }
                            }
                            val uri = activity.contentResolver
                                .insert(CalendarContract.Events.CONTENT_URI, values)
                            val id = uri?.lastPathSegment?.toLongOrNull()
                            if (id == null) {
                                result(false, "Your calendar refused that event.")
                            } else {
                                result(true, "Added to your calendar.").apply { put("eventId", id) }
                            }
                        } catch (exc: Exception) {
                            result(false, "Couldn't write to your calendar: ${exc.message}")
                        }
                    }
                }
            }

            "remove" -> {
                if (args.eventId <= 0) {
                    result(false, "I don't have a calendar event id for that.")
                } else if (!hasCalendarWrite()) {
                    result(false, "I don't have permission to change your calendar.")
                } else {
                    try {
                        val uri = ContentUris.withAppendedId(
                            CalendarContract.Events.CONTENT_URI, args.eventId,
                        )
                        val n = activity.contentResolver.delete(uri, null, null)
                        if (n > 0) result(true, "Removed from your calendar.")
                        else result(false, "That event was already gone from your calendar.")
                    } catch (exc: Exception) {
                        result(false, "Couldn't remove that event: ${exc.message}")
                    }
                }
            }

            "show" -> {
                val at = if (start > 0) start else System.currentTimeMillis()
                val uri = CalendarContract.CONTENT_URI.buildUpon()
                    .appendPath("time").appendPath(at.toString()).build()
                startClockIntent(Intent(Intent.ACTION_VIEW).setData(uri), "Opened your calendar.")
            }

            // Called when the user switches calendar sync on, so the dialog appears
            // with JARVIS in front and nothing else competing for the foreground.
            "request_permission" -> {
                if (hasCalendarWrite()) {
                    result(true, "Calendar access already granted.")
                } else {
                    ActivityCompat.requestPermissions(
                        activity,
                        arrayOf(
                            android.Manifest.permission.READ_CALENDAR,
                            android.Manifest.permission.WRITE_CALENDAR,
                        ),
                        104,
                    )
                    result(true, "Asked for calendar access.")
                }
            }

            else -> result(false, "I don't know the calendar action '${args.action}'.")
        }
        invoke.resolve(response)
    }

    // ── One-step Android actions (DirectActions.kt) ─────────────────────────────
    // Off the main thread: several wait for Android to report the new state back.

    @Command
    fun deviceAction(invoke: Invoke) {
        val args = invoke.parseArgs(DeviceActionArgs::class.java)
        autonomyScope.launch { invoke.resolve(DirectActions.device(activity, args)) }
    }

    /** "When I get home" routines ({name, lastRun} JSON) for ArrivalWatcher to watch for. */
    @Command
    fun arrivalSync(invoke: Invoke) {
        val args = invoke.parseArgs(ArrivalSyncArgs::class.java)
        autonomyScope.launch {
            ArrivalWatcher.sync(activity, args.namesJson)
            invoke.resolve(homeState(true, "ok"))
        }
    }

    /** Home Wi-Fi: "mark" the current one as home, "forget" them all, or "status". */
    @Command
    fun homeNetwork(invoke: Invoke) {
        val args = invoke.parseArgs(HomeNetworkArgs::class.java)
        autonomyScope.launch {
            when (args.action) {
                "mark" -> {
                    val (ok, summary, _) = ArrivalWatcher.markHome(activity)
                    invoke.resolve(homeState(ok, summary))
                }
                "forget" -> {
                    ArrivalWatcher.forgetHomes(activity)
                    invoke.resolve(homeState(true, "Forgot the home Wi-Fi."))
                }
                else -> invoke.resolve(homeState(true, "ok"))
            }
        }
    }

    /** The armed standing intents waiting for home or a message (StandingIntents), and
     *  whether each can fire here: a home Wi-Fi known, notification access on. */
    @Command
    fun intentsSync(invoke: Invoke) {
        val args = invoke.parseArgs(IntentsSyncArgs::class.java)
        autonomyScope.launch {
            StandingIntents.sync(activity, args.watchJson)
            invoke.resolve(result(true, "ok").apply {
                put("homes", ArrivalWatcher.homeCount(activity))
                put("access", JarvisNotificationListener.enabled(activity))
            })
        }
    }

    /** Arm tonight's memory digest, or cancel it with no `user` (OvernightDigest.kt). Its
     *  routes come from the synced model plan (model_plan_sync, MASTERPLAN F1); the job is
     *  kept Keystore-encrypted until its night is over. */
    @Command
    fun digestArm(invoke: Invoke) {
        val a = invoke.parseArgs(DigestArmArgs::class.java)
        launchCommand(invoke) {
            val why = OvernightDigest.arm(activity, a.token, a.night, a.start, a.end, a.system, a.user)
            invoke.resolve(result(why == null, why ?: "armed"))
        }
    }

    /** Store the keyless model plan background calls use (ModelPlan.kt, MASTERPLAN F1) and
     *  where routine briefings get their weather (RoutineBrief.kt; blank = forget it).
     *  Answers how many routes have a key in the Keystore now, and the benches native
     *  calls learned since the last sync, for the brain's quota table. */
    @Command
    fun modelPlanSync(invoke: Invoke) {
        val a = invoke.parseArgs(ModelPlanArgs::class.java)
        launchCommand(invoke) {
            val (kept, usable) = ModelPlan.sync(activity, a.planJson)
            // "keep": a briefing still wants a place, but the app couldn't look one up.
            if (a.placeJson != RoutineBrief.KEEP_PLACE) RoutineBrief.setPlace(activity, a.placeJson)
            val benches = NativeQuota.takePending(activity)
            invoke.resolve(result(true, "$usable of $kept routes ready").apply {
                put("routes", kept)
                put("usable", usable)
                put("benches", benches)
            })
        }
    }

    /** Open a native decision (Decisions.kt, MASTERPLAN F4) and post its Send / Cancel
     *  notification. Answers its id. */
    @Command
    fun decisionOpen(invoke: Invoke) {
        val a = invoke.parseArgs(DecisionOpenArgs::class.java)
        launchCommand(invoke) {
            val (id, why) = Decisions.open(activity, a.kind, a.title, a.body, a.payloadJson)
            invoke.resolve(result(id != null, why ?: "open").apply { put("id", id ?: "") })
        }
    }

    /** The in-app card's or Waiting list's answer to a decision. The first answer wins;
     *  "send" runs the approved action here and answers with its own result. */
    @Command
    fun decisionAnswer(invoke: Invoke) {
        val a = invoke.parseArgs(DecisionIdArgs::class.java)
        launchCommand(invoke) {
            val out = Decisions.answer(activity, activity, a.id, a.answer.trim(), DecisionCore.answeredFrom(a.by), a.shown)
            invoke.resolve(JSObject().apply { out.keys().forEach { key -> put(key, out.get(key)) } })
        }
    }

    /** The in-app card's Edit: an open message's new words. Never sends. */
    @Command
    fun decisionEdit(invoke: Invoke) {
        val a = invoke.parseArgs(DecisionEditArgs::class.java)
        launchCommand(invoke) {
            val out = Decisions.edit(activity, a.id, a.text, "app")
            invoke.resolve(JSObject().apply { out.keys().forEach { key -> put(key, out.get(key)) } })
        }
    }

    /** One decision as it stands (polled while its card is open). */
    @Command
    fun decisionStatus(invoke: Invoke) {
        val a = invoke.parseArgs(DecisionIdArgs::class.java)
        launchCommand(invoke) {
            val d = Decisions.status(activity, a.id)
            invoke.resolve(result(d != null, if (d == null) "not_found" else d.optString("state")).apply {
                put("decision", d ?: JSONObject.NULL)
            })
        }
    }

    /** What still waits for an answer (Decisions.waiting), for the app's Waiting list. */
    @Command
    fun decisionList(invoke: Invoke) {
        launchCommand(invoke) {
            invoke.resolve(result(true, "listed").apply { put("decisions", Decisions.waiting(activity)) })
        }
    }

    /** Decisions answered away from the app (or expired) since the last look, once. */
    @Command
    fun decisionTake(invoke: Invoke) {
        launchCommand(invoke) {
            invoke.resolve(result(true, "taken").apply { put("decisions", Decisions.take(activity)) })
        }
    }

    /** Routines PlanRunner ran with JARVIS closed (MASTERPLAN F2), handed over once, so
     *  JS counts each as that day's run and never runs it a second time. */
    @Command
    fun planTake(invoke: Invoke) {
        launchCommand(invoke) {
            invoke.resolve(result(true, "taken").apply { put("runs", PlanRunner.take(activity)) })
        }
    }

    /** Settings for the background turn (BackgroundTurn.kt, MASTERPLAN idea 1): "Answer
     *  with JARVIS closed" (off by default), the WhatsApp mode and whether the PC is
     *  online, kept in step by JS so the phone can decide while the WebView is paused. */
    @Command
    fun backgroundConfig(invoke: Invoke) {
        val args = invoke.parseArgs(BackgroundConfigArgs::class.java)
        BackgroundTurn.configure(activity, args.answerClosed, args.whatsappMode, args.pcOnline)
        invoke.resolve(result(true, if (args.answerClosed) "Answering with JARVIS closed." else "Not answering with JARVIS closed.").apply {
            put("core", RustCore.available())
        })
    }

    /** Messages and routines the phone answered by itself, handed over once (polled,
     *  ARCHITECTURE §5), for the chat and the agenda. */
    @Command
    fun backgroundTake(invoke: Invoke) {
        launchCommand(invoke) {
            invoke.resolve(result(true, "taken").apply { put("turns", BackgroundTurn.take(activity)) })
        }
    }

    /** Save a new mission (Missions.kt, MASTERPLAN idea 4) and arm its daily check. The
     *  reply says what the phone can really do: `exact` false means Android may run it a
     *  few minutes late, `notifications` false means its reports won't show. */
    @Command
    fun missionSave(invoke: Invoke) {
        val a = invoke.parseArgs(MissionSaveArgs::class.java)
        launchCommand(invoke) {
            val r = Missions.save(activity.applicationContext, a.missionJson)
            invoke.resolve(result(r.ok, r.summary).apply {
                put("nextAt", r.nextAt)
                put("exact", r.exact)
                put("notifications", r.notifications)
            })
        }
    }

    /** Every mission with its progress log (read only). */
    @Command
    fun missionList(invoke: Invoke) {
        launchCommand(invoke) {
            invoke.resolve(result(true, "listed").apply { put("missions", Missions.list(activity.applicationContext)) })
        }
    }

    /** Stop a mission's checks; its log is kept. Only when the user asks. */
    @Command
    fun missionStop(invoke: Invoke) {
        val a = invoke.parseArgs(MissionIdArgs::class.java)
        launchCommand(invoke) {
            val (ok, summary) = Missions.stop(activity.applicationContext, a.id)
            invoke.resolve(result(ok, summary))
        }
    }

    /** Delete a mission and its log. */
    @Command
    fun missionDelete(invoke: Invoke) {
        val a = invoke.parseArgs(MissionIdArgs::class.java)
        launchCommand(invoke) {
            val (ok, summary) = Missions.delete(activity.applicationContext, a.id)
            invoke.resolve(result(ok, summary))
        }
    }

    /** Queue today's check of a running mission now (ok = queued, not checked). */
    @Command
    fun missionRunNow(invoke: Invoke) {
        val a = invoke.parseArgs(MissionIdArgs::class.java)
        launchCommand(invoke) {
            val (ok, summary) = Missions.runNow(activity.applicationContext, a.id)
            invoke.resolve(result(ok, summary))
        }
    }

    /** The event log's switches, one per source (EventLog.kt, MASTERPLAN F3). */
    @Command
    fun eventLogConfig(invoke: Invoke) {
        val a = invoke.parseArgs(EventLogConfigArgs::class.java)
        launchCommand(invoke) {
            val switch = a.source.trim().ifEmpty { "notifications" }
            if (switch !in EventLogPolicy.SOURCE_OF) {
                invoke.resolve(result(false, "Unknown source: $switch"))
                return@launchCommand
            }
            when (a.action.trim()) {
                "on" -> EventLog.setOn(activity, switch, true)
                "off" -> EventLog.setOn(activity, switch, false)
            }
            val on = EventLog.notificationsOn(activity)
            val state = EventLog.state(activity)
            invoke.resolve(result(true, if (EventLog.isOn(activity, switch)) "on" else "off").apply {
                put("enabled", on)
                put("access", JarvisNotificationListener.enabled(activity))
                put("count", state.getInt("count"))
                put("switches", state.getJSONObject("switches"))
                put("calendarAccess", state.getBoolean("calendarAccess"))
                put("homes", state.getInt("homes"))
            })
        }
    }

    /** Logged events since a moment, newest first ("what did I miss"). Read only. */
    @Command
    fun eventLogQuery(invoke: Invoke) {
        val a = invoke.parseArgs(EventLogQueryArgs::class.java)
        launchCommand(invoke) {
            val items = EventLog.query(activity, a.sinceMs, a.app, a.from, a.limit, EventLogPolicy.sources(a.sources))
            val on = JSONObject()
            for (switch in EventLogPolicy.SOURCE_OF.keys) on.put(switch, EventLog.isOn(activity, switch))
            invoke.resolve(result(true, "${items.length()} events").apply {
                put("enabled", EventLog.notificationsOn(activity))
                put("access", JarvisNotificationListener.enabled(activity))
                put("on", on)
                put("items", items)
            })
        }
    }

    /** "Forget": delete matching entries and keep them from coming back (EventLog.forget). */
    @Command
    fun eventLogForget(invoke: Invoke) {
        val a = invoke.parseArgs(EventLogForgetArgs::class.java)
        launchCommand(invoke) {
            val r = EventLog.forget(activity, a.app, a.person, a.about, a.source, a.hours, a.all)
            if (!r.getBoolean("ok")) {
                invoke.resolve(result(false, "Say what to forget: an app, a person, some words, or everything.").apply {
                    put("error", r.getString("error"))
                })
                return@launchCommand
            }
            val n = r.getInt("removed")
            invoke.resolve(result(true, "Forgot $n ${if (n == 1) "entry" else "entries"}.").apply { put("removed", n) })
        }
    }

    /** The armed digest's token and a finished night's outcome, handed over once
     *  (polled, §5 — never the event bridge). */
    @Command
    fun digestTake(invoke: Invoke) {
        val (armed, outcome) = OvernightDigest.take(activity)
        invoke.resolve(JSObject().apply {
            put("armed", armed)
            put("outcome", outcome ?: JSONObject.NULL)
        })
    }

    /** Standing-intent fires after `since` (StandingIntents.poll; polled, §5). */
    @Command
    fun pollIntentFires(invoke: Invoke) {
        val args = invoke.parseArgs(IntentFiresArgs::class.java)
        val (seq, fires) = StandingIntents.poll(activity, args.since)
        invoke.resolve(JSObject().apply {
            put("seq", seq)
            put("fires", JSONArray(fires.map { f ->
                JSONObject().put("seq", f.seq).put("id", f.id).put("at", f.at)
            }))
        })
    }

    private fun homeState(ok: Boolean, summary: String) = result(ok, summary).apply {
        put("homes", ArrivalWatcher.homeCount(activity))
        put("here", ArrivalWatcher.atHome(activity))
    }

    /** What's playing on the phone (DirectActions.mediaNow), for "send this to the TV". */
    @Command
    fun mediaNow(invoke: Invoke) {
        launchCommand(invoke) {
            val reply = DirectActions.mediaNow(activity)
            val audio = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            reply.put("volumeReadback", JSONObject()
                .put("streamIndex", audio.getStreamVolume(AudioManager.STREAM_MUSIC))
                .put("maxStreamIndex", audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)))
            invoke.resolve(reply)
        }
    }

    /** Blip's look and on/off switch, for the copy beside the STOP during a phone task
     *  (CompanionOverlay.kt), which has to draw it with the WebView paused. */
    @Command
    fun companionConfig(invoke: Invoke) {
        val args = invoke.parseArgs(CompanionConfigArgs::class.java)
        CompanionOverlay.configure(activity.applicationContext, args.enabled, args.shell, args.eye)
        invoke.resolve(result(true, if (args.enabled) "Blip on." else "Blip off."))
    }

    /** WhatsApp on the phone (WhatsAppInbox): Settings ▸ PC & WhatsApp keeps it in step. */
    @Command
    fun whatsappConfig(invoke: Invoke) {
        val args = invoke.parseArgs(WhatsAppConfigArgs::class.java)
        WhatsAppInbox.configure(activity, args.enabled, args.allowed)
        invoke.resolve(result(true, if (args.enabled) "WhatsApp on." else "WhatsApp off.").apply {
            put("access", JarvisNotificationListener.enabled(activity))
        })
    }

    /** WhatsApp commands after `since` (WhatsAppInbox), and whether notification access
     *  is on (without it none arrive). */
    @Command
    fun pollWhatsapp(invoke: Invoke) {
        val args = invoke.parseArgs(WhatsAppPollArgs::class.java)
        invoke.resolve(JSObject().apply {
            put("boot", WhatsAppInbox.boot)
            put("seq", WhatsAppInbox.seq)
            put("access", JarvisNotificationListener.enabled(activity))
            put("commands", WhatsAppInbox.toJson(WhatsAppInbox.poll(args.since)))
        })
    }

    /** Answer one WhatsApp command in its chat, through WhatsApp's notification. */
    /** A link or text the paired PC handed over: a notification the user taps, never
     *  opened by itself (DeviceLink.kt, devices-v1). */
    @Command
    fun deviceHandoff(invoke: Invoke) {
        val args = invoke.parseArgs(DeviceHandoffArgs::class.java)
        autonomyScope.launch {
            val r = DeviceLink.handoff(activity.applicationContext, args.handoffId, args.kind, args.title, args.url, args.text)
            invoke.resolve(result(r.ok, r.summary).apply { if (r.code.isNotEmpty()) put("code", r.code) })
        }
    }

    /** A file arriving from the paired PC, one step at a time; saved only into
     *  Download/JARVIS once its SHA-256 checks out (DeviceLink.kt, devices-v1). */
    @Command
    fun deviceFile(invoke: Invoke) {
        val args = invoke.parseArgs(DeviceFileArgs::class.java)
        autonomyScope.launch {
            val r = DeviceLink.file(
                activity.applicationContext, args.op, args.transferId, args.offset, args.data,
                args.filename, args.mediaType, args.sha256, args.size,
            )
            invoke.resolve(
                result(r.ok, r.summary).apply {
                    if (r.code.isNotEmpty()) put("code", r.code)
                    if (r.savedAs.isNotEmpty()) put("savedAs", r.savedAs)
                    if (r.outboxPath.isNotEmpty()) put("outboxPath", r.outboxPath)
                    put("bytes", r.bytes)
                },
            )
        }
    }

    @Command
    fun whatsappReply(invoke: Invoke) {
        val args = invoke.parseArgs(WhatsAppReplyArgs::class.java)
        autonomyScope.launch {
            val (ok, summary) = WhatsAppInbox.reply(args.seq, args.text)
            invoke.resolve(result(ok, summary))
        }
    }

    /** Telegram on the phone (TelegramBot.kt): on/off and the allowed user ids. The
     *  bot token is read from Keystore, where JS saved it (config_secret_set). */
    @Command
    fun telegramConfig(invoke: Invoke) {
        val args = invoke.parseArgs(TelegramConfigArgs::class.java)
        autonomyScope.launch {
            TelegramBot.configure(activity, args.enabled, args.allowed)
            invoke.resolve(result(true, if (args.enabled) "Telegram on." else "Telegram off.").apply {
                put("state", TelegramBot.state)
                put("bot", TelegramBot.bot)
            })
        }
    }

    /** Telegram commands after `since`, who asked to be let in, and how the listener is
     *  doing (polled, §5). */
    @Command
    fun pollTelegram(invoke: Invoke) {
        val args = invoke.parseArgs(TelegramPollArgs::class.java)
        val (commands, strangers) = TelegramBot.poll(args.since)
        invoke.resolve(JSObject().apply {
            put("boot", TelegramBot.boot)
            put("seq", TelegramBot.seq)
            put("state", TelegramBot.state)
            put("bot", TelegramBot.bot)
            put("commands", TelegramBot.toJson(commands))
            put("strangers", TelegramBot.strangersJson(strangers))
        })
    }

    /** Answer one Telegram command in its chat. */
    @Command
    fun telegramReply(invoke: Invoke) {
        val args = invoke.parseArgs(TelegramReplyArgs::class.java)
        autonomyScope.launch {
            val (ok, summary) = TelegramBot.reply(args.seq, args.text)
            invoke.resolve(result(ok, summary))
        }
    }

    /** The last text shared to JARVIS (ShareInbox); `seq` bumps once per share. */
    @Command
    fun pollShare(invoke: Invoke) {
        val s = ShareInbox.shared
        invoke.resolve(JSObject().apply {
            put("seq", s.seq)
            put("text", s.text)
            put("boot", ShareInbox.boot)
        })
    }

    /** The last PDF shared to JARVIS (ShareInbox), without its bytes: `error` says why there
     *  is nothing to take ("too_big", "unreadable", "not_pdf"), empty when there is. */
    @Command
    fun pollShareFile(invoke: Invoke) {
        val f = ShareInbox.file
        invoke.resolve(JSObject().apply {
            put("seq", f.seq)
            put("boot", ShareInbox.boot)
            put("name", f.name)
            put("size", f.size)
            put("error", f.error)
        })
    }

    /** That PDF's bytes as base64, handed over once; `ok` false for any other share. */
    @Command
    fun takeShareFile(invoke: Invoke) {
        val seq = invoke.parseArgs(TakeShareFileArgs::class.java).seq
        launchCommand(invoke) {
            val taken = ShareInbox.takeFile(seq)
            invoke.resolve(
                if (taken == null) result(false, "That file isn't here any more.")
                else result(true, "taken").apply {
                    put("name", taken.first)
                    put("data", android.util.Base64.encodeToString(taken.second, android.util.Base64.NO_WRAP))
                },
            )
        }
    }

    /** The evening question (StudyEvening.kt). These three catch their own errors: a parse
     *  error quotes what it couldn't read, and topics stay out of the log. */
    private fun studyEvening(invoke: Invoke, body: (JSObject) -> JSObject) {
        autonomyScope.launch {
            invoke.resolve(
                try {
                    body(invoke.getArgs())
                } catch (e: Exception) {
                    result(false, "The evening question couldn't be updated (${e.javaClass.simpleName}).")
                },
            )
        }
    }

    private fun studyStatus(s: StudyEvening.Status) = result(true, if (s.on) "on" else "off").apply {
        put("on", s.on)
        put("askAt", s.askAt)
        put("nextAt", s.nextAt)
        put("exact", s.exact)
        put("notifications", s.notifications)
    }

    /** What may be asked on the coming evenings, and when. The reply says what the phone can
     *  really do, as reminderSet's does. */
    @Command
    fun studyEveningSet(invoke: Invoke) = studyEvening(invoke) { a ->
        val askAt = a.optInt("askAt", -1)
        if (!StudyEveningCore.validTime(askAt)) result(false, "That isn't a time of day.")
        else studyStatus(
            StudyEvening.set(
                activity.applicationContext, a.optBoolean("on", false), askAt,
                StudyEveningCore.days(a.optJSONArray("days")),
            ),
        )
    }

    /** The answers given on the notifications. Each stays until its `{id, at}` comes back in
     *  `ack`. */
    @Command
    fun studyEveningAnswers(invoke: Invoke) = studyEvening(invoke) { a ->
        val s = StudyEvening.answers(activity.applicationContext, StudyEveningCore.acks(a.optJSONArray("ack")))
        result(true, "listed").apply {
            put("answers", StudyEveningCore.answersJson(s.answers))
            put("on", s.on)
            put("askAt", s.askAt)
            put("nextAt", s.nextAt)
        }
    }

    /** These were answered in the app: not asked, and off the shade. */
    @Command
    fun studyEveningDone(invoke: Invoke) = studyEvening(invoke) { a ->
        studyStatus(StudyEvening.done(activity.applicationContext, StudyEveningCore.ids(a.optJSONArray("ids"))))
    }

    /** What JARVIS notices (Notices.kt). These catch their own errors too: what a notice says
     *  stays out of the log. Each answers with how things stand after it. */
    private fun notice(invoke: Invoke, body: (JSObject) -> JSONObject) {
        autonomyScope.launch {
            invoke.resolve(
                try {
                    val status = body(invoke.getArgs())
                    result(true, "ok").apply { status.keys().forEach { put(it, status.get(it)) } }
                } catch (e: Exception) {
                    result(false, "What I notice couldn't be updated (${e.javaClass.simpleName}).")
                },
            )
        }
    }

    /** The coming days, as the app has them. */
    @Command
    fun noticeSync(invoke: Invoke) = notice(invoke) { a ->
        Notices.sync(activity.applicationContext, a.getJSONObject("facts"))
    }

    /** The app has put these into the agenda, or found their hour taken. */
    @Command
    fun noticeTake(invoke: Invoke) = notice(invoke) { a ->
        Notices.take(
            activity.applicationContext, StudyEveningCore.ids(a.optJSONArray("done")).toSet(),
            StudyEveningCore.ids(a.optJSONArray("taken")).toSet(),
        )
    }

    /** What became of notices on the home card. */
    @Command
    fun noticeHeard(invoke: Invoke) = notice(invoke) { a ->
        Notices.heard(activity.applicationContext, a.getJSONArray("notices"), a.optString("what"))
    }

    /** The switches, the alarm's lead time, and the counts. */
    @Command
    fun noticeConfig(invoke: Invoke) = notice(invoke) { a ->
        Notices.config(activity.applicationContext, a.optString("action"), a.optString("kind"), a.optInt("lead"))
    }

    /** Whether the assistant button was pressed since the last poll, and whether JARVIS
     *  is showing as a sheet over another app (AssistInbox). */
    @Command
    fun pollAssist(invoke: Invoke) {
        invoke.resolve(JSObject().apply {
            put("pressed", AssistInbox.consume())
            put("compact", AssistInbox.compact)
        })
    }

    /** "This": the words of the app JARVIS was opened over, read before the sheet drew
     *  (AssistInbox.capture). Handed over once; `ok` false when there is none. */
    @Command
    fun assistScreen(invoke: Invoke) {
        val screen = AssistInbox.takeScreen()
        invoke.resolve(JSObject().apply {
            put("ok", screen != null)
            if (screen != null) {
                put("app", screen.first)
                put("label", screen.second)
                put("text", screen.third)
            }
        })
    }

    /** Leave the sheet: `full` turns it into the whole app, otherwise JARVIS steps back
     *  to the app it was opened over (moveTaskToBack; onStop then makes it opaque). */
    @Command
    fun assistClose(invoke: Invoke) {
        val args = invoke.parseArgs(AssistCloseArgs::class.java)
        activity.runOnUiThread {
            if (args.full) AssistInbox.setCompact(activity, false) else activity.moveTaskToBack(true)
            invoke.resolve(JSObject().apply { put("compact", AssistInbox.compact) })
        }
    }

    @Command
    fun commAction(invoke: Invoke) {
        val args = invoke.parseArgs(CommActionArgs::class.java)
        autonomyScope.launch { invoke.resolve(DirectActions.comm(activity, args)) }
    }

    @Command
    fun notificationAction(invoke: Invoke) {
        val args = invoke.parseArgs(NotificationActionArgs::class.java)
        autonomyScope.launch { invoke.resolve(DirectActions.notifications(activity, args)) }
    }

    @Command
    fun clockAction(invoke: Invoke) {
        val args = invoke.parseArgs(ClockArgs::class.java)
        val label = args.label.trim()
        if (args.action.trim().lowercase() == "dismiss_timer") {
            autonomyScope.launch {
                val clock = Intent(AlarmClock.ACTION_SHOW_TIMERS).resolveActivity(activity.packageManager)?.packageName
                val stopped = clock != null && JarvisNotificationListener.instance?.stopSingleTimer(clock) == true
                invoke.resolve(if (stopped) result(true, "Timer stopped.") else {
                    // ACTION_DISMISS_TIMER without a timer URI only dismisses
                    // expired timers. It cannot prove a running timer stopped.
                    val opened = startClockIntent(Intent(AlarmClock.ACTION_SHOW_TIMERS),
                        "Opened your timers — choose the timer and tap Cancel. I couldn't confirm it stopped automatically.")
                    result(false, opened.optString("summary")).apply { put("error", "timer_not_stopped") }
                })
            }
            return
        }

        val response = when (args.action.trim().lowercase()) {
            "alarm" -> {
                if (args.hour !in 0..23 || args.minute !in 0..59) {
                    result(false, "I need a valid time of day to set that alarm.")
                } else {
                    val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
                        putExtra(AlarmClock.EXTRA_HOUR, args.hour)
                        putExtra(AlarmClock.EXTRA_MINUTES, args.minute)
                        putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                        if (label.isNotEmpty()) putExtra(AlarmClock.EXTRA_MESSAGE, label)
                        // putIntegerArrayListExtra, not the generic putExtra: the
                        // Clock app reads this with getIntegerArrayListExtra, which
                        // only sees a value stored through the typed putter.
                        val days = calendarDays(args.days)
                        if (days.isNotEmpty()) putIntegerArrayListExtra(AlarmClock.EXTRA_DAYS, days)
                    }
                    val hhmm = String.format(Locale.US, "%02d:%02d", args.hour, args.minute)
                    val repeat = if (args.days.isNotBlank()) " (${args.days.trim()})" else ""
                    startClockIntent(intent, "Sent the $hhmm$repeat alarm request to your Clock app. Check there to confirm it was saved.").apply {
                        if (optBoolean("ok")) put("verification", JSONObject()
                            .put("status", "unverified").put("method", "android_clock_intent_accepted")
                            .put("expected", JSONObject().put("hour", args.hour).put("minute", args.minute)
                                .put("label", label).put("days", args.days)))
                    }
                }
            }

            "timer" -> {
                if (args.seconds <= 0) {
                    result(false, "I need a length for that timer.")
                } else {
                    val intent = Intent(AlarmClock.ACTION_SET_TIMER).apply {
                        putExtra(AlarmClock.EXTRA_LENGTH, args.seconds)
                        putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                        if (label.isNotEmpty()) putExtra(AlarmClock.EXTRA_MESSAGE, label)
                    }
                    val mins = args.seconds / 60
                    val secs = args.seconds % 60
                    val spoken = when {
                        mins > 0 && secs > 0 -> "$mins min $secs sec"
                        mins > 0 -> "$mins minute" + if (mins == 1) "" else "s"
                        else -> "$secs second" + if (secs == 1) "" else "s"
                    }
                    startClockIntent(intent, timerRequest(spoken)).apply {
                        if (optBoolean("ok")) put("verification", JSONObject()
                            .put("status", "unverified").put("method", "android_clock_intent_accepted")
                            .put("expected", JSONObject().put("seconds", args.seconds).put("label", label)))
                    }
                }
            }

            "show_alarms" ->
                startClockIntent(Intent(AlarmClock.ACTION_SHOW_ALARMS), "Opened your alarms.")

            "show_timers" ->
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startClockIntent(Intent(AlarmClock.ACTION_SHOW_TIMERS), "Opened your timers.")
                } else {
                    result(false, "This version of Android can't open the timer list directly.")
                }

            else -> result(false, "I don't know the clock action '${args.action}'.")
        }
        invoke.resolve(response)
    }
}

package com.jarvis.phone

import android.app.Activity
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.SearchManager
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.camera2.CameraAccessException
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.ContactsContract
import android.provider.MediaStore
import android.provider.Settings
import android.telephony.PhoneNumberUtils
import android.telephony.SmsManager
import android.telephony.TelephonyManager
import android.view.KeyEvent
import androidx.core.app.ActivityCompat
import androidx.core.content.FileProvider
import androidx.core.content.ContextCompat
import app.tauri.plugin.JSObject
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.runBlocking
import org.json.JSONArray

/**
 * One-step Android actions: what Gemini does in one call and JARVIS used to send
 * through the operator loop (Quick Settings, a Settings search, typing into WhatsApp).
 *
 * The rule that runs through every function here: the reply describes the state
 * Android reports AFTER the action (torch callback, interruption filter, ringer mode,
 * isMusicActive, the SMS sent-broadcast, WhatsApp's emptied box), never what was asked
 * for. Anything blocking is called from PhonePlugin's IO scope, not the main thread.
 */
internal object DirectActions {

    private const val SPOTIFY = "com.spotify.music"
    private const val YT_MUSIC = "com.google.android.apps.youtube.music"
    private const val MAPS = "com.google.android.apps.maps"
    private val WHATSAPP = listOf("com.whatsapp", "com.whatsapp.w4b")
    /** Phone rows read per lookup: far past any address book, short of a runaway one. */
    private const val MAX_CONTACT_ROWS = 20_000

    private fun res(ok: Boolean, summary: String, code: String = if (ok) "ok" else "action_failed") =
        JSObject().apply {
            put("ok", ok)
            put("summary", summary)
            put("code", code)
        }

    /** Poll [cond] every 50 ms until it holds or [timeoutMs] passes. */
    private fun waitFor(timeoutMs: Long, cond: () -> Boolean): Boolean {
        val deadline = SystemClock.elapsedRealtime() + timeoutMs
        while (true) {
            if (cond()) return true
            if (SystemClock.elapsedRealtime() >= deadline) return false
            Thread.sleep(50)
        }
    }

    private fun open(ctx: Context, intent: Intent): Boolean = try {
        ctx.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
    } catch (_: Exception) {
        false
    }

    private fun installed(ctx: Context, pkg: String) =
        ctx.packageManager.getLaunchIntentForPackage(pkg) != null

    /** Paused by parental controls or Digital Wellbeing. Starting it doesn't throw —
     *  Android shows "App isn't available" instead — so a start alone proves nothing
     *  (live 2026-10-18: parental controls had paused Maps, and navigate said it started). */
    private fun suspended(ctx: Context, pkg: String): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            try { ctx.packageManager.isPackageSuspended(pkg) } catch (_: Exception) { false }

    private fun pausedApp(name: String) = res(
        false,
        "$name is paused on this phone (parental controls or Digital Wellbeing), so I can't use it right now.",
        "app_suspended",
    )

    private fun granted(ctx: Context, perm: String) =
        ContextCompat.checkSelfPermission(ctx, perm) == PackageManager.PERMISSION_GRANTED

    private val asked = ConcurrentHashMap.newKeySet<String>()

    /**
     * Ask for a runtime permission the first time it's missing (this process), the way
     * the calendar does: nothing listens for the answer, the next request re-checks.
     * Returns true when the dialog was just shown, false when it was asked already.
     */
    private fun askOnce(act: Activity, perm: String, code: Int): Boolean {
        if (!asked.add(perm)) return false
        act.runOnUiThread { ActivityCompat.requestPermissions(act, arrayOf(perm), code) }
        return true
    }

    private fun openAppSettings(ctx: Context) = open(
        ctx,
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", ctx.packageName, null)),
    )

    private fun guarded(what: String, block: () -> JSObject): JSObject = try {
        block()
    } catch (e: SecurityException) {
        res(false, "Android refused that ($what): ${e.message}", "permission_denied")
    } catch (e: Exception) {
        res(false, "Couldn't $what: ${e.message}")
    }

    // ── Device controls ─────────────────────────────────────────────────────────

    fun device(act: Activity, a: DeviceActionArgs): JSObject {
        val action = a.action.trim().lowercase(Locale.ROOT)
        // What puts this change back, read before it: "undo" runs it (MASTERPLAN quick
        // win 9). Only on a change that worked, and only when it changed something.
        val restore = restoring(act, action)
        val reply = perform(act, action, a)
        val unchanged = restore != null && restore.optString("action") == action &&
            (action != "brightness" || restore.optInt("value") == a.value)
        if (restore != null && !unchanged && reply.optBoolean("ok")) reply.put("undo", restore)
        return reply
    }

    private fun perform(act: Activity, action: String, a: DeviceActionArgs): JSObject =
        guarded(action.replace('_', ' ')) {
            when (action) {
                "flashlight_on" -> torch(act, true)
                "flashlight_off" -> torch(act, false)
                "dnd_on" -> dnd(act, true)
                "dnd_off" -> dnd(act, false)
                "ringer_normal" -> ringer(act, AudioManager.RINGER_MODE_NORMAL, "Ringer on.")
                "ringer_vibrate" -> ringer(act, AudioManager.RINGER_MODE_VIBRATE, "Phone set to vibrate.")
                "ringer_silent" -> ringer(act, AudioManager.RINGER_MODE_SILENT, "Phone silenced.")
                "media_play" -> media(act, KeyEvent.KEYCODE_MEDIA_PLAY)
                "media_pause" -> media(act, KeyEvent.KEYCODE_MEDIA_PAUSE)
                "media_play_pause" -> media(act, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)
                "media_next" -> skip(act, KeyEvent.KEYCODE_MEDIA_NEXT, "next")
                "media_previous" -> skip(act, KeyEvent.KEYCODE_MEDIA_PREVIOUS, "previous")
                "volume_up" -> volumeStep(act, AudioManager.ADJUST_RAISE, a.value)
                "volume_down" -> volumeStep(act, AudioManager.ADJUST_LOWER, a.value)
                "mute" -> volumeStep(act, AudioManager.ADJUST_MUTE, 1)
                "unmute" -> volumeStep(act, AudioManager.ADJUST_UNMUTE, 1)
                "mute_toggle" -> {
                    val manager = act.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                    volumeStep(act, if (manager.isStreamMute(AudioManager.STREAM_MUSIC))
                        AudioManager.ADJUST_UNMUTE else AudioManager.ADJUST_MUTE, 1)
                }
                "microphone_mute", "microphone_unmute" -> {
                    val manager = act.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                    val mute = action == "microphone_mute"
                    manager.isMicrophoneMute = mute
                    if (manager.isMicrophoneMute == mute) res(true, "Android reports microphone ${if (mute) "muted" else "unmuted"}.")
                    else res(false, "Android did not change the microphone mute state.")
                }
                "brightness" -> brightness(act, a.value)
                "auto_rotate_on" -> autoRotate(act, true)
                "auto_rotate_off" -> autoRotate(act, false)
                "lock_screen" -> lockScreen()
                "navigate" -> navigate(act, a.query, a.mode)
                "play" -> play(act, a.query, a.app)
                else -> res(false, "I don't know the device action '${a.action}'.")
            }
        }

    // ── With nobody watching (PlanRunner, MASTERPLAN F2) ───────────────────────────

    /**
     * One of a compiled plan's device switches (PlanCore.SWITCHES), run with JARVIS closed
     * and nobody looking. The same Android calls as [device], with one difference: where
     * [device] would open a settings screen for a missing grant, this only says so
     * (`needs_access`), because nobody is there to switch anything on and an activity
     * started from the background is refused anyway. No volume panel either.
     */
    fun quietDevice(ctx: Context, action: String): JSObject = guarded(action.replace('_', ' ')) {
        val policy = ctx.getSystemService(NotificationManager::class.java).isNotificationPolicyAccessGranted
        when (action) {
            "flashlight_on" -> torch(ctx, true)
            "flashlight_off" -> torch(ctx, false)
            "dnd_on", "dnd_off" ->
                if (!policy) quietNeeds("Do Not Disturb access") else dnd(ctx, action == "dnd_on")
            "ringer_normal" -> quietRinger(ctx, AudioManager.RINGER_MODE_NORMAL, "Ringer on.", policy)
            "ringer_vibrate" -> quietRinger(ctx, AudioManager.RINGER_MODE_VIBRATE, "Phone set to vibrate.", policy)
            "ringer_silent" -> quietRinger(ctx, AudioManager.RINGER_MODE_SILENT, "Phone silenced.", policy)
            "volume_up", "volume_down" -> {
                val am = audio(ctx)
                am.adjustStreamVolume(
                    AudioManager.STREAM_MUSIC,
                    if (action == "volume_up") AudioManager.ADJUST_RAISE else AudioManager.ADJUST_LOWER,
                    0,
                )
                val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                res(true, "Media volume is now ${if (max > 0) am.getStreamVolume(AudioManager.STREAM_MUSIC) * 100 / max else 0}%.")
            }
            "auto_rotate_on", "auto_rotate_off" ->
                if (!Settings.System.canWrite(ctx)) quietNeeds("permission to change system settings")
                else autoRotate(ctx, action == "auto_rotate_on")
            else -> res(false, "A routine can't do '$action' by itself.", "not_allowed")
        }
    }

    /** A plan's media volume, set and read back ([PhonePlugin.setVolume] without the undo). */
    fun quietVolume(ctx: Context, level: Int): JSObject = guarded("set the volume") {
        val am = audio(ctx)
        val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        val vol = (level.coerceIn(0, 100) * max / 100.0).toInt().coerceIn(0, max)
        am.setStreamVolume(AudioManager.STREAM_MUSIC, vol, 0)
        val observed = am.getStreamVolume(AudioManager.STREAM_MUSIC)
        if (observed == vol) res(true, "Media volume is ${if (max > 0) observed * 100 / max else 0}%.")
        else res(false, "The phone's volume did not reach ${level.coerceIn(0, 100)}%.")
    }

    private fun quietNeeds(what: String) = res(
        false,
        "JARVIS needs $what to do that with the app closed. Open JARVIS and run the routine once to allow it.",
        "needs_access",
    )

    private fun quietRinger(ctx: Context, mode: Int, okText: String, policy: Boolean): JSObject {
        val am = audio(ctx)
        if (am.ringerMode == mode) return res(true, okText)
        // Going to or from silent changes Do Not Disturb state, which needs its access.
        if (!policy && (mode == AudioManager.RINGER_MODE_SILENT || am.ringerMode == AudioManager.RINGER_MODE_SILENT)) {
            return quietNeeds("Do Not Disturb access")
        }
        try {
            am.ringerMode = mode
        } catch (_: SecurityException) {
            return quietNeeds("Do Not Disturb access")
        }
        return if (waitFor(1_000) { am.ringerMode == mode }) res(true, okText)
        else res(false, "Android didn't take that ringer change.")
    }

    /**
     * Who a plan's call step means, found with nobody to ask: a number as said, or exactly
     * one match in Contacts (when already allowed) and the people learned from WhatsApp.
     * Unlike [resolve] it never asks for a permission, opens Settings or searches inside
     * WhatsApp, and it refuses an emergency number outright: a routine never dials one.
     * The answer only names someone; the call itself still waits for the user's OK
     * (Decisions.kt).
     */
    fun quietResolve(ctx: Context, to: String, app: String): JSObject = guarded("find $to") { findQuietly(ctx, to, appOf(app)) }

    private fun findQuietly(ctx: Context, to: String, app: String): JSObject {
        val who = to.trim()
        if (who.isEmpty()) return res(false, "The routine didn't say who to call.")
        if (app != "phone" && app != "whatsapp") return res(false, "A routine can only call by phone or WhatsApp.", "unsupported")
        val route = { name: String ->
            if (app == "phone") "call" else if (notificationReplyTarget(app, name) != null) "notification" else "chat"
        }
        val emergency = res(false, "A routine never calls an emergency number by itself.", "emergency")
        if (DirectMatch.looksLikeNumber(who) || DirectMatch.isDigitsOnly(who)) {
            if (isEmergencyNumber(ctx, who)) return emergency
            if (DirectMatch.looksLikeNumber(who)) return candidate(who, who, route(who), app)
        }
        val learned = WhatsAppDirectory.rows(WhatsAppDirectory.all(ctx))
        val contacts = granted(ctx, android.Manifest.permission.READ_CONTACTS)
        val rows = if (contacts) contactRows(ctx) + learned else learned
        return when (val pick = DirectMatch.pickContact(who, rows)) {
            is DirectMatch.Pick.One ->
                if (isEmergencyNumber(ctx, pick.number)) emergency
                else candidate(pick.name, pick.number, route(pick.name), app)
            is DirectMatch.Pick.Ambiguous -> res(
                false,
                "More than one contact matches \"$who\": ${pick.names.joinToString(", ")}.",
                "ambiguous",
            )
            is DirectMatch.Pick.None ->
                if (!contacts) res(false, "I couldn't find \"$who\" without Contacts access.", "needs_permission")
                else notInContacts(who, pick.closest)
        }
    }

    /**
     * What puts back the state [action] is about to change, read before it: a device
     * action (`{kind: "device", action, value?}`) or a media volume (`{kind: "volume",
     * level}`). Null for an action with nothing to put back, or a state Android won't say.
     */
    private fun restoring(ctx: Context, action: String): JSObject? = try {
        fun device(a: String, value: Int? = null) = JSObject().apply {
            put("kind", "device")
            put("action", a)
            if (value != null) put("value", value)
        }
        when (action) {
            "dnd_on", "dnd_off" -> when (ctx.getSystemService(NotificationManager::class.java).currentInterruptionFilter) {
                NotificationManager.INTERRUPTION_FILTER_UNKNOWN -> null
                NotificationManager.INTERRUPTION_FILTER_ALL -> device("dnd_off")
                else -> device("dnd_on")
            }
            "ringer_normal", "ringer_vibrate", "ringer_silent" -> when (audio(ctx).ringerMode) {
                AudioManager.RINGER_MODE_NORMAL -> device("ringer_normal")
                AudioManager.RINGER_MODE_VIBRATE -> device("ringer_vibrate")
                AudioManager.RINGER_MODE_SILENT -> device("ringer_silent")
                else -> null
            }
            "volume_up", "volume_down", "mute", "mute_toggle" -> volumeNow(ctx)
            "brightness" -> {
                val cr = ctx.contentResolver
                if (Settings.System.getInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE, -1) ==
                    Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC
                ) {
                    device("brightness", -1)
                } else {
                    // brightness() sets value × 255 / 100, so this comes back within a step.
                    Settings.System.getInt(cr, Settings.System.SCREEN_BRIGHTNESS, -1)
                        .takeIf { it >= 0 }?.let { device("brightness", (it * 100 + 254) / 255) }
                }
            }
            "auto_rotate_on", "auto_rotate_off" ->
                when (Settings.System.getInt(ctx.contentResolver, Settings.System.ACCELEROMETER_ROTATION, -1)) {
                    1 -> device("auto_rotate_on")
                    0 -> device("auto_rotate_off")
                    else -> null
                }
            else -> null
        }
    } catch (_: Exception) {
        null
    }

    /** The media volume now, as the level `set_volume` puts back exactly: rounded up,
     *  since it rounds down (index = level × max / 100). Null when Android has no range. */
    fun volumeNow(ctx: Context): JSObject? {
        val am = audio(ctx)
        val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        if (max <= 0) return null
        val index = am.getStreamVolume(AudioManager.STREAM_MUSIC)
        return JSObject().apply {
            put("kind", "volume")
            put("level", (index * 100 + max - 1) / max)
        }
    }

    // Android reports torch state per camera through a callback, never by a getter.
    private val torchState = ConcurrentHashMap<String, Boolean>()
    @Volatile private var torchCallback: CameraManager.TorchCallback? = null

    private fun torch(ctx: Context, on: Boolean): JSObject {
        val cm = ctx.getSystemService(Context.CAMERA_SERVICE) as CameraManager
        val id = cm.cameraIdList.firstOrNull {
            cm.getCameraCharacteristics(it).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
        } ?: return res(false, "This phone has no flashlight I can use.", "unsupported")
        if (torchCallback == null) {
            val cb = object : CameraManager.TorchCallback() {
                override fun onTorchModeChanged(cameraId: String, enabled: Boolean) {
                    torchState[cameraId] = enabled
                }
            }
            cm.registerTorchCallback(cb, Handler(Looper.getMainLooper()))
            torchCallback = cb
        }
        val word = if (on) "on" else "off"
        return try {
            cm.setTorchMode(id, on)
            if (waitFor(1_500) { torchState[id] == on }) res(true, "Flashlight $word.")
            else res(false, "Android didn't confirm the flashlight turned $word.")
        } catch (_: CameraAccessException) {
            res(false, "The camera is in use, so I can't switch the flashlight $word.", "camera_busy")
        }
    }

    private fun needsPolicyAccess(ctx: Context): JSObject {
        open(ctx, Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS))
        return res(
            false,
            "I need Do Not Disturb access first. I've opened the screen: switch JARVIS on there, then ask again.",
            "needs_access",
        )
    }

    private fun dnd(ctx: Context, on: Boolean): JSObject {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (!nm.isNotificationPolicyAccessGranted) return needsPolicyAccess(ctx)
        val reached = synchronized(DndRule.lock) {
            nm.setInterruptionFilter(
                if (on) NotificationManager.INTERRUPTION_FILTER_PRIORITY else NotificationManager.INTERRUPTION_FILTER_ALL,
            )
            waitFor(1_500) {
                val f = nm.currentInterruptionFilter
                if (on) f != NotificationManager.INTERRUPTION_FILTER_ALL && f != NotificationManager.INTERRUPTION_FILTER_UNKNOWN
                else f == NotificationManager.INTERRUPTION_FILTER_ALL
            }
        }
        val word = if (on) "on" else "off"
        if (reached) return res(true, "Do Not Disturb is $word.")
        // Android 15+ (for apps targeting 35+): setInterruptionFilter only toggles an
        // app-owned rule, "Do Not Disturb (JARVIS)". Turning on works (the strictest rule
        // wins); turning off ends only ours, never one the user or a schedule started.
        // Seen live 2026-10-18. Quick Settings can still end it, so hand that to phone_task.
        if (!on && Build.VERSION.SDK_INT >= 35) {
            return res(
                false,
                "Do Not Disturb is still on: it was turned on outside JARVIS (Quick Settings or a schedule), " +
                    "and Android only lets an app switch off its own. Use phone_task to turn it off from Quick Settings.",
                "dnd_not_ours",
            )
        }
        return res(false, "I asked for Do Not Disturb $word, but Android still reports it the other way.")
    }

    private fun ringer(ctx: Context, mode: Int, okText: String): JSObject {
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        if (am.ringerMode == mode) return res(true, okText)
        try {
            am.ringerMode = mode
        } catch (_: SecurityException) {
            // Going to or from silent changes Do Not Disturb state, which needs its access.
            return needsPolicyAccess(ctx)
        }
        return if (waitFor(1_000) { am.ringerMode == mode }) res(true, okText)
        else res(false, "Android didn't take that ringer change.")
    }

    private fun audio(ctx: Context) = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    private fun sendKey(am: AudioManager, code: Int) {
        am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
        am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
    }

    private fun media(ctx: Context, code: Int): JSObject {
        val am = audio(ctx)
        // The player's own state when its session is visible; isMusicActive otherwise
        // (it also counts brief system sounds, so it's the weaker signal).
        val session = sessions(ctx).firstOrNull()
        val isPlaying = { session?.playbackState?.let { it.state == PlaybackState.STATE_PLAYING } ?: am.isMusicActive }
        val wasPlaying = isPlaying()
        val wantPlaying = when (code) {
            KeyEvent.KEYCODE_MEDIA_PLAY -> true
            KeyEvent.KEYCODE_MEDIA_PAUSE -> false
            else -> !wasPlaying
        }
        if (wasPlaying == wantPlaying) {
            return res(true, if (wantPlaying) "Something is already playing." else "Nothing is playing.")
        }
        when {
            session == null -> sendKey(am, code)
            wantPlaying -> session.transportControls.play()
            else -> session.transportControls.pause()
        }
        return if (waitFor(2_000) { isPlaying() == wantPlaying }) {
            res(true, if (wantPlaying) "Playing." else "Paused.")
        } else if (wantPlaying) {
            res(false, "I sent play, but nothing started — no media app is ready to resume.")
        } else {
            res(false, "I sent pause, but audio is still playing.")
        }
    }

    /** Active media sessions, most recent first. Empty without notification access. */
    private fun sessions(ctx: Context): List<MediaController> = try {
        ctx.getSystemService(MediaSessionManager::class.java)
            .getActiveSessions(JarvisNotificationListener.component(ctx))
    } catch (_: SecurityException) {
        emptyList()
    }

    /** What's playing, for "send this to the TV": the playing session (else the most
     *  recent) with where it is now — PlaybackState's position plus the time since it
     *  was reported, while playing. Nothing is guessed without notification access. */
    fun mediaNow(ctx: Context): JSObject {
        if (!JarvisNotificationListener.enabled(ctx)) {
            return res(false, "Turn on notification access for JARVIS so I can see what's playing.", "no_access")
        }
        val all = sessions(ctx)
        val s = all.firstOrNull { it.playbackState?.state == PlaybackState.STATE_PLAYING } ?: all.firstOrNull()
            ?: return res(false, "Nothing is playing on the phone.", "nothing_playing")
        val st = s.playbackState
        val playing = st?.state == PlaybackState.STATE_PLAYING
        var position = st?.position ?: 0L
        if (playing && st != null && st.lastPositionUpdateTime > 0) {
            position += ((SystemClock.elapsedRealtime() - st.lastPositionUpdateTime) * st.playbackSpeed).toLong()
        }
        return res(true, "ok").apply {
            put("package", s.packageName)
            put("title", s.metadata?.getString(MediaMetadata.METADATA_KEY_TITLE) ?: "")
            put("artist", s.metadata?.getString(MediaMetadata.METADATA_KEY_ARTIST) ?: "")
            put("playing", playing)
            put("position", maxOf(position, 0L))
        }
    }

    /** The title of the active media session, when notification access lets us see it. */
    private fun nowPlaying(ctx: Context): String? =
        sessions(ctx).firstOrNull()?.metadata?.getString(MediaMetadata.METADATA_KEY_TITLE)

    private fun skip(ctx: Context, code: Int, which: String): JSObject {
        val am = audio(ctx)
        val session = sessions(ctx).firstOrNull()
        val before = session?.metadata?.getString(MediaMetadata.METADATA_KEY_TITLE)
        // The player's own session control, when we can see it: a media key sent to a
        // paused Spotify was dropped live (2026-10-18), skipToNext on its session isn't.
        when {
            session == null -> sendKey(am, code)
            code == KeyEvent.KEYCODE_MEDIA_NEXT -> session.transportControls.skipToNext()
            else -> session.transportControls.skipToPrevious()
        }
        if (before == null) {
            // Without notification access the track can't be read back: say only what was done.
            return res(true, "Sent '$which track' to the media player (I can't see what's playing to confirm).")
        }
        var after: String? = before
        val changed = waitFor(2_500) { after = nowPlaying(ctx); after != null && after != before }
        return if (changed) res(true, "Now playing: $after.")
        else res(false, "I sent '$which track', but the song didn't change.")
    }

    private fun volumeStep(ctx: Context, direction: Int, steps: Int): JSObject {
        val am = audio(ctx)
        val n = if (direction == AudioManager.ADJUST_MUTE) 1 else steps.coerceIn(1, 15)
        repeat(n) { i ->
            am.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, if (i == n - 1) AudioManager.FLAG_SHOW_UI else 0)
        }
        val pct = am.getStreamVolume(AudioManager.STREAM_MUSIC) * 100 / am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        val muted = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && am.isStreamMute(AudioManager.STREAM_MUSIC)
        return when {
            direction == AudioManager.ADJUST_MUTE ->
                if (muted || pct == 0) res(true, "Media muted.") else res(false, "Android didn't mute the media volume.")
            else -> res(true, "Media volume is now $pct%.")
        }
    }

    private fun needsWriteSettings(ctx: Context): JSObject {
        open(ctx, Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, Uri.parse("package:${ctx.packageName}")))
        return res(
            false,
            "I need permission to change system settings first. I've opened the screen: allow JARVIS there, then ask again.",
            "needs_access",
        )
    }

    // ponytail: linear 0-100 → 0-255. Phones map that number through their own
    // brightness curve, so "50%" won't look like half on every device.
    private fun brightness(ctx: Context, value: Int): JSObject {
        if (!Settings.System.canWrite(ctx)) return needsWriteSettings(ctx)
        val cr = ctx.contentResolver
        if (value < 0) {
            Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE, Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC)
            val auto = Settings.System.getInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE, -1) ==
                Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC
            return if (auto) res(true, "Auto-brightness on.") else res(false, "Android didn't turn auto-brightness on.")
        }
        val level = (value.coerceIn(0, 100) * 255 / 100).coerceAtLeast(1)
        Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE, Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL)
        Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS, level)
        val now = Settings.System.getInt(cr, Settings.System.SCREEN_BRIGHTNESS, -1)
        return if (now == level) res(true, "Brightness set to ${value.coerceIn(0, 100)}%.")
        else res(false, "Android kept the brightness at its own level.")
    }

    private fun autoRotate(ctx: Context, on: Boolean): JSObject {
        if (!Settings.System.canWrite(ctx)) return needsWriteSettings(ctx)
        val cr = ctx.contentResolver
        Settings.System.putInt(cr, Settings.System.ACCELEROMETER_ROTATION, if (on) 1 else 0)
        val now = Settings.System.getInt(cr, Settings.System.ACCELEROMETER_ROTATION, -1)
        return if (now == (if (on) 1 else 0)) res(true, "Auto-rotate ${if (on) "on" else "off"}.")
        else res(false, "Android didn't change auto-rotate.")
    }

    private fun lockScreen(): JSObject {
        val svc = JarvisAccessibilityService.instance
            ?: return res(false, "Locking the screen needs JARVIS's accessibility service switched on.", "accessibility_disabled")
        return if (svc.lockScreen()) res(true, "Screen locked.") else res(false, "Android didn't lock the screen.")
    }

    // The destination goes in as data (Uri.encode) and JARVIS builds the URI itself, so
    // a model-written string can never become a deep link — open_url's http-only rule
    // stays intact.
    private fun navigate(ctx: Context, destination: String, mode: String): JSObject {
        val dest = destination.trim()
        if (dest.isEmpty()) return res(false, "Where should I navigate to?")
        val m = when (mode.trim().lowercase(Locale.ROOT)) {
            "walking", "walk" -> "w"
            "bicycling", "cycling", "bike" -> "b"
            else -> "d"
        }
        if (suspended(ctx, MAPS)) return pausedApp("Google Maps")
        val nav = Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=${Uri.encode(dest)}&mode=$m"))
            .setPackage(MAPS)
        if (nav.resolveActivity(ctx.packageManager) != null && open(ctx, nav)) {
            return res(true, "Started Google Maps navigation to $dest.")
        }
        val geo = Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=${Uri.encode(dest)}"))
        val geoApp = geo.resolveActivity(ctx.packageManager)?.packageName
        if (geoApp != null && suspended(ctx, geoApp)) return pausedApp("Your maps app")
        return if (geoApp != null && open(ctx, geo)) {
            res(true, "Opened $dest in your maps app — tap Directions to start.")
        } else {
            res(false, "There's no maps app on this phone that takes directions.", "unsupported")
        }
    }

    private fun play(ctx: Context, query: String, app: String): JSObject {
        val q = query.trim()
        if (q.isEmpty()) return res(false, "What should I play?")
        val wanted = app.trim().lowercase(Locale.ROOT)
        val pkg = when {
            wanted.contains("spotify") -> SPOTIFY
            wanted.contains("youtube") -> YT_MUSIC
            else -> listOf(SPOTIFY, YT_MUSIC).firstOrNull { installed(ctx, it) } ?: SPOTIFY
        }
        val name = if (pkg == SPOTIFY) "Spotify" else "YouTube Music"
        if (!installed(ctx, pkg)) return res(false, "$name isn't installed.", "unsupported")
        if (suspended(ctx, pkg)) return pausedApp(name)
        val am = audio(ctx)
        // Something already playing would read as success below, so pause it first.
        if (am.isMusicActive) {
            sendKey(am, KeyEvent.KEYCODE_MEDIA_PAUSE)
            waitFor(1_000) { !am.isMusicActive }
        }
        // Spotify ignores MEDIA_PLAY_FROM_SEARCH now (opened, stayed paused — live
        // 2026-10-18) but its media session takes playFromSearch. With notification
        // access we can reach that session; open the app first if it has none yet.
        val access = JarvisNotificationListener.enabled(ctx)
        fun sessionOf() = sessions(ctx).firstOrNull {
            it.packageName == pkg &&
                ((it.playbackState?.actions ?: 0L) and PlaybackState.ACTION_PLAY_FROM_SEARCH) != 0L
        }
        val session = sessionOf() ?: if (access) {
            ctx.packageManager.getLaunchIntentForPackage(pkg)?.let { open(ctx, it) }
            waitFor(4_000) { sessionOf() != null }
            sessionOf()
        } else {
            null
        }
        if (session != null) {
            session.transportControls.playFromSearch(q, Bundle())
        } else {
            val intent = Intent(MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH)
                .setPackage(pkg)
                .putExtra(SearchManager.QUERY, q)
                .putExtra(MediaStore.EXTRA_MEDIA_FOCUS, "vnd.android.cursor.item/*")
            if (intent.resolveActivity(ctx.packageManager) == null || !open(ctx, intent)) {
                return res(false, "$name doesn't take play requests from other apps.", "unsupported")
            }
        }
        // Neither call proves playback. With the session, only the player's own PLAYING
        // counts: isMusicActive blipped true live while Spotify stayed idle (2026-10-18).
        val started = if (session != null) {
            waitFor(7_000) { session.playbackState?.state == PlaybackState.STATE_PLAYING }
        } else {
            waitFor(7_000) { am.isMusicActive }
        }
        if (!started) {
            val hint = if (access) "" else " (turn on notification access for JARVIS and I can start it directly)"
            return res(
                false,
                "I asked $name to play \"$q\", but nothing started playing$hint. phone_task can search and play it in the app.",
                "not_playing",
            )
        }
        val title = session?.metadata?.getString(MediaMetadata.METADATA_KEY_TITLE)
        return res(true, if (title != null) "Playing on $name: $title." else "Playing \"$q\" on $name.")
    }

    // ── Messages and calls ──────────────────────────────────────────────────────
    // Two calls from JS with the user's approval between them: `resolve` says who and
    // how, the user approves exactly that, then `message`/`call` uses the approved
    // number — never a second lookup that could land on someone else.

    fun comm(act: Activity, a: CommActionArgs): JSObject = guarded("reach ${a.to.ifBlank { a.name }}") {
        when (a.action.trim().lowercase(Locale.ROOT)) {
            "resolve" -> resolve(act, a.to, appOf(a.app))
            "message" -> message(act, a)
            "call" -> if (appOf(a.app) == "whatsapp") whatsappCall(act, a.name, a.number, a.route, a.video) else call(act, a.name, a.number)
            else -> res(false, "I don't know the contact action '${a.action}'.")
        }
    }

    /** whatsapp | sms | phone, or the other app's name as said ("telegram"). */
    private fun appOf(app: String): String {
        val s = app.trim().lowercase(Locale.ROOT)
        return when {
            s.isEmpty() || s.contains("whatsapp") -> "whatsapp"
            s == "sms" || s.contains("text") || s.contains("messages") -> "sms"
            s == "phone" || s == "call" -> "phone"
            else -> s
        }
    }

    private fun candidate(name: String, number: String, route: String, app: String) = res(true, name).apply {
        put("name", name)
        put("number", number)
        put("route", route)
        put("app", app)
    }

    private fun notificationReplyTarget(app: String, person: String) =
        JarvisNotificationListener.instance?.findReplyable(
            if (app == "whatsapp") WHATSAPP.toSet() else emptySet(),
            if (app == "whatsapp") "" else app,
            person,
        )

    private fun resolve(act: Activity, to: String, app: String): JSObject {
        val who = to.trim()
        if (who.isEmpty()) return res(false, "Who should I contact?")
        val usesContacts = app == "whatsapp" || app == "sms" || app == "phone"
        if (!usesContacts) {
            // Telegram, Instagram, Signal…: there's no public way in except replying to
            // a notification from that person.
            notificationReplyTarget(app, who)
                ?: return res(
                    false,
                    "I can only message on $app by replying to a notification from $who, and there isn't one showing" +
                        (if (JarvisNotificationListener.instance == null) " (notification access is off)." else "."),
                    "no_notification",
                )
            return candidate(who, "", "notification", app)
        }
        val route = { name: String ->
            when (app) {
                "sms" -> "sms"
                "phone" -> "call"
                else -> if (notificationReplyTarget(app, name) != null) "notification" else "chat"
            }
        }
        if (DirectMatch.looksLikeNumber(who)) return candidate(who, who, route(who), app)
        // "Call 112": too short for a number, and nobody's name. Searching Contacts for it
        // answered an emergency with "no contact called 112".
        if (app == "phone" && DirectMatch.isDigitsOnly(who) && isEmergencyNumber(act, who)) {
            return candidate(who, who, "call", app)
        }
        // People saved only in WhatsApp, learned from its notifications (WhatsAppDirectory),
        // are matched together with Contacts: one name in both with two numbers is a question.
        val learned = WhatsAppDirectory.rows(WhatsAppDirectory.all(act))
        if (!granted(act, android.Manifest.permission.READ_CONTACTS)) {
            val pick = DirectMatch.pickContact(who, learned)
            if (pick is DirectMatch.Pick.One) return candidate(pick.name, pick.number, route(pick.name), app)
            if (!askOnce(act, android.Manifest.permission.READ_CONTACTS, 110)) openAppSettings(act)
            return res(
                false,
                "I need access to your contacts to find $who. Allow Contacts for JARVIS, then ask again.",
                "needs_permission",
            )
        }
        return when (val pick = DirectMatch.pickContact(who, contactRows(act) + learned)) {
            is DirectMatch.Pick.One -> candidate(pick.name, pick.number, route(pick.name), app)
            is DirectMatch.Pick.Ambiguous -> res(
                false,
                "More than one contact matches \"$who\": ${pick.names.joinToString(", ")}. Which one?",
                "ambiguous",
            ).apply { put("names", JSONArray(pick.names)) }
            is DirectMatch.Pick.None -> when {
                // A WhatsApp group (or a chat not in Contacts) can still be answered from its notification.
                app == "whatsapp" && notificationReplyTarget(app, who) != null -> candidate(who, "", "notification", app)
                // Saved only in WhatsApp and never heard from: look in WhatsApp's own search.
                app == "whatsapp" -> findInWhatsApp(act, who, pick.closest)
                else -> notInContacts(who, pick.closest)
            }
        }
    }

    private fun notInContacts(who: String, closest: List<String>, where: String = "your contacts"): JSObject =
        if (closest.isNotEmpty()) res(
            false,
            "I couldn't find \"$who\" in $where. Did you mean ${closest.joinToString(" or ")}?",
            "not_found",
        ).apply { put("names", JSONArray(closest)) }
        else res(false, "I couldn't find \"$who\" in $where.", "not_found")

    // ── WhatsApp's own search, for people saved only in WhatsApp ────────────────
    // No app can read WhatsApp's contact list, so JARVIS types the name into WhatsApp's
    // search, the way the user would. `resolve` reads the results (nothing is sent) and
    // returns the exact name shown; the user approves that name; `message`/`call` then
    // search again, open only the one row with exactly that name, and act only once the
    // chat's own title is that name. WhatsApp renames its view ids between versions, so
    // each is a short list, and a screen that doesn't match fails with nothing sent.

    private val WA_SEARCH_BUTTON = listOf("menuitem_search", "my_search_bar", "search_bar", "search_icon")
    private val WA_SEARCH_BOX = listOf("search_input", "search_src_text", "search_view_edit_text")
    /** Result rows: chats first, then contacts without a chat. One tier is read at a time,
     *  so a person listed in both isn't mistaken for two people of the same name. */
    private val WA_CHAT_ROWS = listOf("conversations_row_contact_name")
    private val WA_CONTACT_ROWS = listOf("contactpicker_row_name")
    private val WA_CHAT_TITLE = listOf("conversation_contact_name")

    /** WhatsApp from its home screen (never a chat left open), its search open, [query] typed. */
    private fun openWhatsAppSearch(act: Activity, svc: JarvisAccessibilityService, pkg: String, query: String): Boolean {
        val home = act.packageManager.getLaunchIntentForPackage(pkg)
            ?.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK) ?: return false
        if (!open(act, home)) return false
        if (!svc.clickAnyInApp(pkg, WA_SEARCH_BUTTON, "Search", 3_000)) return false
        return svc.setTextInApp(pkg, WA_SEARCH_BOX, query, 1_500)
    }

    /** The search results once they stop changing: the chat rows, or else the contact rows. */
    private fun whatsappResults(svc: JarvisAccessibilityService, pkg: String): Pair<List<String>, List<String>> {
        var last: Pair<List<String>, List<String>> = emptyList<String>() to emptyList()
        waitFor(2_000) {
            val now = svc.textsInApp(pkg, WA_CHAT_ROWS) to svc.textsInApp(pkg, WA_CONTACT_ROWS)
            val settled = (now.first.isNotEmpty() || now.second.isNotEmpty()) && now == last
            last = now
            if (!settled) Thread.sleep(200)
            settled
        }
        return last
    }

    private fun whatsappForSearch(act: Activity): Pair<JarvisAccessibilityService, String>? {
        val svc = JarvisAccessibilityService.instance ?: return null
        if (svc.isDeviceLocked()) return null
        val pkg = WHATSAPP.firstOrNull { installed(act, it) && !suspended(act, it) } ?: return null
        return svc to pkg
    }

    private fun findInWhatsApp(act: Activity, who: String, closest: List<String>): JSObject {
        val (svc, pkg) = whatsappForSearch(act) ?: return notInContacts(who, closest).apply {
            if (JarvisAccessibilityService.instance == null) {
                put(
                    "summary",
                    "${getString("summary")} If they're saved only in WhatsApp, switch on JARVIS's accessibility service and I can look there too.",
                )
            }
        }
        val query = DirectMatch.queryWords(who).joinToString(" ").ifEmpty { who }
        val (chats, contacts) = try {
            if (!openWhatsAppSearch(act, svc, pkg, query)) {
                return res(false, "I couldn't find \"$who\" in your contacts, and WhatsApp's search didn't open for me.", "not_found")
            }
            whatsappResults(svc, pkg)
        } finally {
            runBlocking { NativeOperator.bringToFront(act) }
        }
        val pick = DirectMatch.pickName(who, chats).takeUnless { it is DirectMatch.Pick.None }
            ?: DirectMatch.pickName(who, contacts)
        return when (pick) {
            is DirectMatch.Pick.One -> candidate(pick.name, "", "search", "whatsapp")
            is DirectMatch.Pick.Ambiguous -> res(
                false,
                "More than one WhatsApp chat matches \"$who\": ${pick.names.joinToString(", ")}. Which one?",
                "ambiguous",
            ).apply { put("names", JSONArray(pick.names)) }
            is DirectMatch.Pick.None -> notInContacts(who, closest, "your contacts or on WhatsApp")
        }
    }

    /**
     * Open the chat with exactly [name] through WhatsApp's search. Null when it's open
     * and its title is [name]; otherwise why not (and nothing was typed anywhere).
     */
    private fun openChatBySearch(act: Activity, svc: JarvisAccessibilityService, pkg: String, name: String): String? {
        if (!openWhatsAppSearch(act, svc, pkg, name)) return "WhatsApp's search didn't open for me"
        val (chats, contacts) = whatsappResults(svc, pkg)
        val inChats = chats.count { it == name }
        val rows = when {
            inChats > 1 -> return "WhatsApp has more than one chat called $name"
            inChats == 1 -> WA_CHAT_ROWS
            contacts.count { it == name } == 1 -> WA_CONTACT_ROWS
            else -> return "WhatsApp's search didn't show exactly one $name"
        }
        if (!svc.clickOnlyTextInApp(pkg, rows, name)) return "I couldn't open $name's chat in WhatsApp"
        val opened = waitFor(2_500) { svc.textsInApp(pkg, WA_CHAT_TITLE).any { DirectMatch.titleMatches(it, name) } }
        return if (opened) null else "the chat WhatsApp opened didn't show $name's name, so I stopped"
    }

    /** A message to someone found only through WhatsApp's search (route "search"). */
    private fun whatsappChatBySearch(act: Activity, name: String, text: String): JSObject {
        val (svc, pkg) = whatsappForSearch(act)
            ?: return res(false, "I can't reach $name: their WhatsApp chat needs JARVIS's accessibility service and an unlocked phone. Nothing was sent.", "not_sent")
        openChatBySearch(act, svc, pkg, name)?.let { why ->
            runBlocking { NativeOperator.bringToFront(act) }
            return res(false, "I didn't send it: $why. Nothing was sent.", "not_sent")
        }
        if (!svc.setTextInApp(pkg, listOf("entry"), text, 1_500)) {
            runBlocking { NativeOperator.bringToFront(act) }
            return res(false, "I opened your chat with $name but couldn't type the message. Nothing was sent.", "not_sent")
        }
        val tapped = svc.clickInApp(pkg, "send", "Send", 1_500)
        val sent = tapped && waitFor(2_000) {
            val box = svc.textInApp(pkg, "entry")
            box != null && !box.contains(text.take(24))
        }
        runBlocking { NativeOperator.bringToFront(act) }
        return when {
            sent -> res(true, "Sent to $name on WhatsApp.")
            tapped -> res(false, "I pressed Send, but couldn't confirm the message left. Check your chat with $name.", "unverified")
            else -> res(false, "WhatsApp didn't show a Send button in $name's chat. The message is typed there but not sent.", "typed_not_sent")
        }
    }

    /**
     * Every contact with a number. Matching is done in DirectMatch, not by the provider's
     * `LIKE '%name%'`: that needed the name as typed, in order and spelt the same, so
     * "Sharma Rahul", "mom" for "Mummy ❤️" or "Jose" for "José" found nobody.
     */
    private fun contactRows(ctx: Context): List<DirectMatch.PhoneRow> {
        val projection = arrayOf(
            ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER,
            ContactsContract.CommonDataKinds.Phone.IS_SUPER_PRIMARY,
            ContactsContract.CommonDataKinds.Phone.TYPE,
        )
        val rows = ArrayList<DirectMatch.PhoneRow>()
        ctx.contentResolver.query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
            projection,
            null,
            null,
            null,
        )?.use { c ->
            while (c.moveToNext() && rows.size < MAX_CONTACT_ROWS) {
                rows += DirectMatch.PhoneRow(
                    contactId = c.getLong(0),
                    name = c.getString(1).orEmpty(),
                    number = c.getString(2).orEmpty(),
                    superPrimary = c.getInt(3) != 0,
                    mobile = c.getInt(4) == ContactsContract.CommonDataKinds.Phone.TYPE_MOBILE,
                )
            }
        }
        return rows.filter { it.number.isNotBlank() }
    }

    private fun message(act: Activity, a: CommActionArgs): JSObject {
        // A file goes before any reply-by-notification: a notification reply carries words only.
        if (a.file.isNotBlank()) return whatsappFile(act, a)
        val text = a.text.trim()
        if (text.isEmpty()) return res(false, "What should the message say?")
        val app = appOf(a.app)
        val name = a.name.ifBlank { a.number }
        if (app == "sms") return sms(act, name, a.number, text)
        // Nothing opens on screen when the person has a notification we can reply to.
        notificationReplyTarget(app, a.name)?.let { sbn ->
            val sent = JarvisNotificationListener.instance?.reply(sbn, text) == true
            return if (sent) res(true, "Replied to $name on ${label(app)} (through its notification).")
            else res(false, "${label(app)} didn't take the reply to $name. Nothing was confirmed sent.", "not_sent")
        }
        if (app != "whatsapp") {
            return res(false, "There's no notification from $name on $app to reply to any more.", "no_notification")
        }
        if (a.number.isBlank()) {
            if (a.route == "search") return whatsappChatBySearch(act, a.name, text)
            return res(false, "I don't have a phone number for $name to open a WhatsApp chat.", "not_found")
        }
        return whatsappChat(act, name, a.number, text)
    }

    private fun label(app: String) = when (app) {
        "whatsapp" -> "WhatsApp"
        "sms" -> "SMS"
        else -> app.replaceFirstChar { it.titlecase(Locale.ROOT) }
    }

    /** Android's own check (it knows the SIM's and the country's numbers), backed by the
     *  well-known list where telephony can't answer: no SIM, a tablet, the service down. */
    private fun isEmergencyNumber(ctx: Context, number: String): Boolean {
        if (DirectMatch.isWellKnownEmergencyNumber(number)) return true
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ctx.getSystemService(TelephonyManager::class.java)?.isEmergencyNumber(number) == true
            } else {
                @Suppress("DEPRECATION")
                PhoneNumberUtils.isEmergencyNumber(number)
            }
        } catch (_: Exception) {
            false
        }
    }

    /** The number as WhatsApp's click-to-chat wants it: country code + digits, no "+". */
    private fun internationalDigits(ctx: Context, number: String): String? {
        val tm = ctx.getSystemService(TelephonyManager::class.java)
        val iso = listOf(tm?.networkCountryIso, tm?.simCountryIso, Locale.getDefault().country)
            .firstOrNull { !it.isNullOrBlank() }?.uppercase(Locale.ROOT)
        val e164 = iso?.let { PhoneNumberUtils.formatNumberToE164(number, it) }
            ?: number.trim().takeIf { it.startsWith("+") }
        return e164?.filter { it.isDigit() }?.takeIf { it.length >= 8 }
    }

    /**
     * WhatsApp's official click-to-chat link opens the chat with the text typed; the
     * accessibility service presses Send. Sent = the message box emptied afterwards.
     */
    private fun whatsappChat(act: Activity, name: String, number: String, text: String): JSObject {
        val svc = JarvisAccessibilityService.instance
        if (svc?.isDeviceLocked() == true) return res(false, "The phone is locked, so I can't send that.", "device_locked")
        val pkg = WHATSAPP.firstOrNull { installed(act, it) } ?: return res(false, "WhatsApp isn't installed.", "unsupported")
        if (suspended(act, pkg)) return pausedApp("WhatsApp")
        val digits = internationalDigits(act, number)
            ?: return res(false, "I couldn't turn $number into an international number for WhatsApp.", "bad_number")
        val uri = Uri.parse("https://api.whatsapp.com/send?phone=$digits&text=${Uri.encode(text)}")
        if (!open(act, Intent(Intent.ACTION_VIEW, uri).setPackage(pkg))) return res(false, "WhatsApp wouldn't open.")
        if (svc == null) {
            return res(
                false,
                "I opened your WhatsApp chat with $name with the message typed. Tap Send (switch on JARVIS's accessibility service and I can send it myself).",
                "typed_not_sent",
            )
        }
        val tapped = svc.clickInApp(pkg, "send", "Send", 6_000)
        val sent = tapped && waitFor(2_000) {
            // No box read (another window in front) proves nothing: only an emptied box is sent.
            val box = svc.textInApp(pkg, "entry")
            box != null && !box.contains(text.take(24))
        }
        runBlocking { NativeOperator.bringToFront(act) }
        return when {
            sent -> res(true, "Sent to $name on WhatsApp.")
            tapped -> res(false, "I pressed Send, but couldn't confirm the message left. Check your chat with $name.", "unverified")
            else -> res(false, "WhatsApp didn't show a Send button — $name may not be on WhatsApp. Nothing was sent.", "not_sent")
        }
    }

    /**
     * A file JARVIS made, or the photos the user picked (Outbox.kt: one file, or a folder of
     * them), handed to WhatsApp as attachments: ACTION_SEND with a FileProvider URI, or
     * ACTION_SEND_MULTIPLE with one per photo (MediaPick.share), aimed at the approved number's
     * chat (WhatsApp's "jid" extra). Click-to-chat links carry words only, so this is the one
     * way in for a file.
     *
     * JARVIS doesn't press Send here: WhatsApp's preview screen is left for the user's tap,
     * and the result says it is attached and not sent. Without a number (a group, or someone
     * saved only in WhatsApp) WhatsApp asks which chat, and the user picks it.
     */
    private fun whatsappFile(act: Activity, a: CommActionArgs): JSObject {
        val name = a.name.ifBlank { a.number }.ifBlank { "them" }
        if (appOf(a.app) != "whatsapp") {
            return res(false, "I can only attach a file on WhatsApp. Nothing was sent.", "unsupported")
        }
        val outgoing = Outbox.attachments(act.cacheDir, a.file)
            ?: return res(false, "What I was to attach for $name isn't on the phone any more, so nothing was attached or sent. Ask me to send it again.", "file_missing")
        if (JarvisAccessibilityService.instance?.isDeviceLocked() == true) {
            return res(false, "The phone is locked, so I couldn't open WhatsApp. Nothing was attached or sent.", "device_locked")
        }
        val pkg = WHATSAPP.firstOrNull { installed(act, it) } ?: return res(false, "WhatsApp isn't installed.", "unsupported")
        if (suspended(act, pkg)) return pausedApp("WhatsApp")
        val digits = if (a.number.isBlank()) null else {
            internationalDigits(act, a.number)
                ?: return res(false, "I couldn't turn ${a.number} into an international number for WhatsApp. Nothing was attached or sent.", "bad_number")
        }
        val uris = outgoing.files.map { FileProvider.getUriForFile(act, "${act.packageName}.fileprovider", it) }
        // A page's own type first (Outbox.mimeOf), else the one Android gives its extension.
        val types = outgoing.files.mapIndexed { i, f ->
            Outbox.mimeOf(f.name).takeUnless { it == MediaPick.OCTET }
                ?: act.contentResolver.getType(uris[i]) ?: MediaPick.OCTET
        }
        val share = MediaPick.share(types, digits)
        val send = Intent(share.action)
            .setPackage(pkg)
            .setType(share.type)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        if (uris.size == 1) send.putExtra(Intent.EXTRA_STREAM, uris[0])
        else send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris))
        // The grant travels with the ClipData on Android 10+; EXTRA_STREAM alone may not carry it.
        send.clipData = ClipData.newRawUri(outgoing.files[0].name, uris[0]).apply {
            uris.drop(1).forEach { addItem(ClipData.Item(it)) }
        }
        if (a.text.isNotBlank()) send.putExtra(Intent.EXTRA_TEXT, a.text.trim())
        share.jid?.let { send.putExtra("jid", it) }
        val what = if (outgoing.folder) MediaPick.label(types) else outgoing.files[0].name
        if (!open(act, send)) {
            return res(false, "WhatsApp wouldn't take $what. Nothing was attached or sent.", "not_sent")
        }
        val summary = if (digits != null) {
            "I opened WhatsApp with $what attached for $name. It isn't sent yet: check it's $name's chat and tap Send."
        } else {
            "I opened WhatsApp with $what attached. It isn't sent yet: pick $name's chat and tap Send."
        }
        return res(true, summary).apply {
            put("attached", what)
            put("sent", false)
        }
    }

    private fun sms(act: Activity, name: String, number: String, text: String): JSObject {
        if (number.isBlank()) return res(false, "I don't have a phone number for $name.", "not_found")
        if (!granted(act, android.Manifest.permission.SEND_SMS)) {
            if (askOnce(act, android.Manifest.permission.SEND_SMS, 111)) {
                return res(false, "I need permission to send texts. Allow SMS for JARVIS, then ask again.", "needs_permission")
            }
            // Still not granted (declined, or a restricted setting on this install): hand
            // it to the Messages app with the text typed, and say that it isn't sent.
            val compose = Intent(Intent.ACTION_SENDTO, Uri.fromParts("smsto", number, null)).putExtra("sms_body", text)
            compose.resolveActivity(act.packageManager)?.packageName?.let { if (suspended(act, it)) return pausedApp("Messages") }
            return if (open(act, compose)) res(false, "I opened Messages with your text to $name typed. Tap Send.", "typed_not_sent")
            else res(false, "I'm not allowed to send texts, and no messaging app would take it.", "permission_denied")
        }
        val sms = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) act.getSystemService(SmsManager::class.java)
            else @Suppress("DEPRECATION") SmsManager.getDefault()
        val parts = sms.divideMessage(text)
        val action = "com.jarvis.phone.SMS_SENT.${SystemClock.elapsedRealtimeNanos()}"
        val latch = CountDownLatch(parts.size)
        val failed = AtomicBoolean(false)
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (resultCode != Activity.RESULT_OK) failed.set(true)
                latch.countDown()
            }
        }
        ContextCompat.registerReceiver(act, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
        try {
            val sent = ArrayList(parts.indices.map { i ->
                PendingIntent.getBroadcast(
                    act, i, Intent(action).setPackage(act.packageName),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT,
                )
            })
            sms.sendMultipartTextMessage(number, null, parts, sent, null)
            // The radio's own verdict on every part — not "the call didn't throw".
            val answered = latch.await(10, TimeUnit.SECONDS)
            return when {
                answered && !failed.get() -> res(true, "Text sent to $name.")
                answered -> res(false, "The text to $name failed to send (no signal or SMS refused).", "not_sent")
                else -> res(false, "The phone didn't confirm the text to $name went out.", "unverified")
            }
        } finally {
            act.unregisterReceiver(receiver)
        }
    }

    private fun call(act: Activity, name: String, number: String): JSObject {
        if (number.isBlank()) return res(false, "I don't have a phone number for $name.", "not_found")
        val tel = Uri.fromParts("tel", number, null)
        // Android lets only the person start an emergency call: ACTION_CALL from an app is
        // turned into the dialer with the number typed, and nothing rings. Saying "Calling"
        // then would be false exactly when it matters most, so open the dialer and say so.
        if (isEmergencyNumber(act, number)) {
            return if (open(act, Intent(Intent.ACTION_DIAL, tel))) {
                res(false, "I've opened the dialer with $number. Tap Call to connect: Android only lets you start an emergency call yourself.", "dial_only")
            } else {
                res(false, "No phone app would open $number. Dial it yourself now.", "unsupported")
            }
        }
        if (granted(act, android.Manifest.permission.CALL_PHONE)) {
            val am = audio(act)
            val before = am.mode
            if (!open(act, Intent(Intent.ACTION_CALL, tel))) return res(false, "The phone app wouldn't start the call.")
            // The intent is accepted with no SIM and in airplane mode too, where nothing rings.
            val started = DirectMatch.callStarted(before, { am.mode }, SystemClock::elapsedRealtime) { Thread.sleep(50) }
            return if (started) res(true, "Calling $name.")
            else res(false, "I asked the phone to call $name, but couldn't confirm the call started. Check the phone's screen.", "unverified")
        }
        if (askOnce(act, android.Manifest.permission.CALL_PHONE, 112)) {
            return res(false, "I need permission to place calls. Allow Phone for JARVIS, then ask again.", "needs_permission")
        }
        val dial = Intent(Intent.ACTION_DIAL, tel)
        dial.resolveActivity(act.packageManager)?.packageName?.let { if (suspended(act, it)) return pausedApp("The phone app") }
        return if (open(act, dial)) res(false, "I opened the dialer with $name's number. Tap Call.", "dial_only")
        else res(false, "No phone app would take that number.", "unsupported")
    }

    /**
     * A WhatsApp voice/video call, in one step. WhatsApp writes a "voice call" and a
     * "video call" row into Contacts for every WhatsApp contact (the rows Google
     * Assistant's "call X on WhatsApp" uses); opening one starts the call. The row is
     * matched to the approved number's WhatsApp id, so it can't ring someone else.
     * Started = the phone's audio enters call mode, not "the intent didn't throw".
     */
    private fun whatsappCall(act: Activity, name: String, number: String, route: String, video: Boolean): JSObject {
        if (number.isBlank() && route == "search") return whatsappCallBySearch(act, name, video)
        if (number.isBlank()) return res(false, "I don't have a phone number for $name.", "not_found")
        val pkg = WHATSAPP.firstOrNull { installed(act, it) } ?: return res(false, "WhatsApp isn't installed.", "unsupported")
        if (suspended(act, pkg)) return pausedApp("WhatsApp")
        val digits = internationalDigits(act, number)
            ?: return res(false, "I couldn't turn $number into an international number for WhatsApp.", "bad_number")
        val mime = "vnd.android.cursor.item/vnd.com.whatsapp.${if (video) "video" else "voip"}.call"
        val rowId = act.contentResolver.query(
            ContactsContract.Data.CONTENT_URI,
            arrayOf(ContactsContract.Data._ID),
            "${ContactsContract.Data.MIMETYPE} = ? AND ${ContactsContract.Data.DATA1} = ?",
            arrayOf(mime, "$digits@s.whatsapp.net"),
            null,
        )?.use { c -> if (c.moveToFirst()) c.getLong(0) else null }
        val inCall = callWatch(act)
        val kind = if (video) "video call" else "call"
        if (rowId != null) {
            val intent = Intent(Intent.ACTION_VIEW)
                .setDataAndType(ContentUris.withAppendedId(ContactsContract.Data.CONTENT_URI, rowId), mime)
                .setPackage(pkg)
            // WhatsApp guards this activity: live 2026-10-18 it was a "Permission Denial"
            // for JARVIS (only privileged callers like the system assistant get in). A
            // refused start falls through to the chat's own call button below.
            if (open(act, intent)) {
                return if (inCall(8_000)) res(true, "WhatsApp $kind to $name started.")
                else res(false, "I asked WhatsApp to start a $kind to $name, but couldn't confirm it started. Check the phone's screen.", "unverified")
            }
        }
        // Open the chat by the official link and press its call button.
        val svc = JarvisAccessibilityService.instance
            ?: return res(false, "A WhatsApp $kind needs JARVIS's accessibility service switched on.", "accessibility_disabled")
        if (svc.isDeviceLocked()) return res(false, "The phone is locked, so I can't start that call.", "device_locked")
        if (!open(act, Intent(Intent.ACTION_VIEW, Uri.parse("https://api.whatsapp.com/send?phone=$digits")).setPackage(pkg))) {
            return res(false, "WhatsApp wouldn't open.")
        }
        return pressCallButton(act, svc, pkg, name, video, inCall, 5_000)
    }

    /**
     * Whether the phone goes into call mode within the given ms. Every wait stays inside
     * the JS side's 15 s ceiling (PHONE_INVOKE_TIMEOUT_MS). JARVIS's own mic puts the phone
     * in the same mode (seen in the audio log 2026-10-18), so only a change INTO call mode
     * counts as the call starting.
     */
    private fun callWatch(act: Activity): (Long) -> Boolean {
        val am = audio(act)
        val wasInCommunication = am.mode == AudioManager.MODE_IN_COMMUNICATION
        return { ms -> !wasInCommunication && waitFor(ms) { am.mode == AudioManager.MODE_IN_COMMUNICATION } }
    }

    /** In an open WhatsApp chat: press its voice/video call button, and say only what happened. */
    private fun pressCallButton(
        act: Activity,
        svc: JarvisAccessibilityService,
        pkg: String,
        name: String,
        video: Boolean,
        inCall: (Long) -> Boolean,
        findMs: Long,
    ): JSObject {
        val kind = if (video) "video call" else "call"
        val pressed = svc.clickInApp(pkg, "", if (video) "Video call" else "Voice call", findMs)
        if (pressed && !inCall(3_000)) {
            // Some versions ask "Start voice call?" first.
            svc.clickInApp(pkg, "android:id/button1", "", 1_500)
        }
        if (pressed && inCall(4_000)) {
            return res(true, "WhatsApp $kind to $name started.")
        }
        runBlocking { NativeOperator.bringToFront(act) }
        return if (pressed) {
            res(false, "I pressed WhatsApp's $kind button for $name, but couldn't confirm the call started. Check the phone's screen.", "unverified")
        } else {
            res(false, "WhatsApp didn't show a $kind button for $name — they may not be on WhatsApp. No call was made.", "not_on_whatsapp")
        }
    }

    /** A WhatsApp call to someone found only through WhatsApp's search (route "search"). */
    private fun whatsappCallBySearch(act: Activity, name: String, video: Boolean): JSObject {
        val kind = if (video) "video call" else "call"
        val (svc, pkg) = whatsappForSearch(act)
            ?: return res(false, "I can't reach $name: their WhatsApp chat needs JARVIS's accessibility service and an unlocked phone. No call was made.", "not_sent")
        val inCall = callWatch(act)
        openChatBySearch(act, svc, pkg, name)?.let { why ->
            runBlocking { NativeOperator.bringToFront(act) }
            return res(false, "I didn't start the $kind: $why. No call was made.", "not_sent")
        }
        return pressCallButton(act, svc, pkg, name, video, inCall, 2_000)
    }

    // ── Notifications ───────────────────────────────────────────────────────────

    fun notifications(act: Activity, a: NotificationActionArgs): JSObject = guarded("read notifications") {
        val action = a.action.trim().lowercase(Locale.ROOT)
        val listener = JarvisNotificationListener.instance?.takeIf { JarvisNotificationListener.enabled(act) }
        if (listener == null) {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
                    .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, JarvisNotificationListener.component(act).flattenToString())
            } else {
                Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS")
            }
            open(act, intent)
            return@guarded res(
                false,
                "I need notification access first. I've opened the screen: switch JARVIS on there, then ask again.",
                "needs_access",
            )
        }
        if (action == "request_access") return@guarded res(true, "Notification access is already on.")
        NoticeAct.of(action)?.let { act -> return@guarded pressOn(listener, a, act) }
        if (action != "read") return@guarded res(false, "I don't know the notification action '${a.action}'.")
        val items = noticesFor(listener, a)
        val list = JSONArray()
        items.forEach { item ->
            list.put(JSObject().apply {
                put("app", item.app)
                put("title", item.title)
                put("text", item.text.take(400))
                put("time", item.postTime)
            })
        }
        res(true, if (items.isEmpty()) "No notifications." else "${items.size} notifications.").apply { put("items", list) }
    }

    /** The showing notifications from [a]'s app and person (either may be blank), newest first. */
    private fun noticesFor(listener: JarvisNotificationListener, a: NotificationActionArgs) =
        listener.items().filter { item ->
            (a.app.isBlank() || item.app.contains(a.app.trim(), ignoreCase = true) || item.pkg.contains(a.app.trim(), ignoreCase = true)) &&
                (a.from.isBlank() || item.title.contains(a.from.trim(), ignoreCase = true))
        }.take(15)

    /**
     * Press [act]'s button on the newest matching notification, or on each with `all`.
     * ok only when every one pressed was confirmed by its app, and none lacked the button.
     */
    private fun pressOn(listener: JarvisNotificationListener, a: NotificationActionArgs, act: NoticeAct): JSObject {
        val matches = noticesFor(listener, a)
        if (matches.isEmpty()) {
            val which = listOfNotNull(
                a.from.trim().takeIf { it.isNotEmpty() }?.let { "from $it" },
                a.app.trim().takeIf { it.isNotEmpty() }?.let { "in $it" },
            ).joinToString(" ")
            return res(false, "No notification ${if (which.isEmpty()) "" else "$which "}is showing.", "no_notification")
        }
        val done = mutableListOf<String>()
        val unanswered = mutableListOf<String>()
        val noButton = mutableListOf<String>()
        (if (a.all) matches else matches.take(1)).forEach { item ->
            val label = if (item.title.isBlank()) item.app else "${item.title} (${item.app})"
            when (listener.press(item.key, act)) {
                true -> done += label
                false -> unanswered += label
                null -> noButton += label
            }
        }
        val parts = mutableListOf<String>()
        if (done.isNotEmpty()) parts += "${act.done}: ${done.joinToString("; ")}."
        if (unanswered.isNotEmpty()) parts += "I pressed ${act.button} on ${unanswered.joinToString("; ")}, but the app didn't confirm it."
        if (noButton.isNotEmpty()) parts += "There's no ${act.button} button on ${noButton.joinToString("; ")}."
        val ok = done.isNotEmpty() && unanswered.isEmpty() && noButton.isEmpty()
        val code = when {
            ok -> "ok"
            // "unverified": the core counts it as an outcome unknown, so it isn't pressed again.
            unanswered.isNotEmpty() -> "unverified_press"
            done.isNotEmpty() -> "partial"
            else -> "no_button"
        }
        return res(ok, parts.joinToString(" "), code)
    }
}

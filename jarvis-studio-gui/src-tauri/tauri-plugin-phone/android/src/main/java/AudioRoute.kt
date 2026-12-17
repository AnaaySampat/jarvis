package com.jarvis.phone

import android.app.UiModeManager
import android.content.Context
import android.content.res.Configuration
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper

/**
 * Where JARVIS's voice goes (MASTERPLAN idea 7, hands-free with earbuds): the output a
 * reply plays on, the mic a recording opens, and whether the phone is in car mode (Android
 * Auto). Read with `AudioManager.getDevices` (and, on Android 13+, the device media is
 * actually routed to), kept fresh by an `AudioDeviceCallback`, and handed to JS by
 * `poll_audio_route` with a `seq` that grows on a change: polled, never pushed (CLAUDE.md
 * rule 4). Nothing about a device is kept beyond its kind and, for one that isn't the phone
 * itself, a short product name: no address, no id. What JARVIS does with the route is the
 * Rust core's call (`voice.hands_free`), not this file's.
 */
object AudioRoute {
    data class Device(val type: String, val name: String)

    data class Snapshot(val output: Device, val input: Device, val carMode: Boolean)

    /** The most of a product name that's kept, in UTF-16 units (the core cuts the same). */
    const val NAME_MAX = 40

    /** `AudioDeviceInfo.TYPE_*` → the name the core reads. Literal values (they're fixed
     *  by the SDK) so this runs on a plain JVM; `other` for one this doesn't know. */
    fun typeName(type: Int): String = when (type) {
        0 -> "unknown"
        1 -> "builtin_earpiece"
        2 -> "builtin_speaker"
        3 -> "wired_headset"
        4 -> "wired_headphones"
        5 -> "line_analog"
        6 -> "line_digital"
        7 -> "bluetooth_sco"
        8 -> "bluetooth_a2dp"
        9 -> "hdmi"
        10 -> "hdmi_arc"
        11 -> "usb_device"
        12 -> "usb_accessory"
        13 -> "dock"
        15 -> "builtin_mic"
        18 -> "telephony"
        19 -> "aux_line"
        22 -> "usb_headset"
        23 -> "hearing_aid"
        24 -> "builtin_speaker_safe"
        26 -> "ble_headset"
        27 -> "ble_speaker"
        29 -> "hdmi_earc"
        30 -> "ble_broadcast"
        31 -> "dock_analog"
        else -> "other"
    }

    /** The phone's own devices carry the phone's model as their product name: never kept. */
    private val OWN = setOf(
        "unknown", "builtin_earpiece", "builtin_speaker", "builtin_speaker_safe", "builtin_mic", "telephony",
    )

    /** A product name on one line, without control characters, at most [NAME_MAX] long. */
    fun shortName(raw: CharSequence?): String {
        val flat = raw?.toString().orEmpty()
            .map { if (it.isISOControl() || it.isWhitespace()) ' ' else it }
            .joinToString("")
            .split(' ')
            .filter { it.isNotEmpty() }
            .joinToString(" ")
        if (flat.length <= NAME_MAX) return flat
        // Never half an emoji.
        val end = if (flat[NAME_MAX - 1].isHighSurrogate()) NAME_MAX - 1 else NAME_MAX
        return flat.substring(0, end).trimEnd()
    }

    fun device(type: Int, name: CharSequence?): Device {
        val kind = typeName(type)
        return Device(kind, if (kind in OWN) "" else shortName(name))
    }

    /** Media's order when Android can't say which output a reply plays on (before Android
     *  13), as its audio policy picks for media: Bluetooth and LE audio first, then a
     *  hearing aid, wired, USB, HDMI and the rest, the phone's speaker last. A Bluetooth
     *  headset that's only on the call profile (SCO) doesn't carry media. */
    private val OUTPUT_ORDER = listOf(
        "ble_headset", "ble_speaker", "ble_broadcast", "bluetooth_a2dp", "hearing_aid",
        "wired_headphones", "wired_headset", "usb_headset", "line_analog", "line_digital",
        "usb_accessory", "usb_device", "hdmi", "hdmi_arc", "hdmi_earc", "dock", "dock_analog",
        "aux_line", "builtin_speaker",
    )

    private fun pickOrNull(devices: List<Device>, order: List<String>): Device? =
        devices.filter { it.type in order }.minByOrNull { order.indexOf(it.type) }

    fun pickOutput(outputs: List<Device>): Device =
        pickOrNull(outputs, OUTPUT_ORDER) ?: Device("builtin_speaker", "")

    /** The mic a WebView recording opens: a wired or USB headset's when one is in, else the
     *  phone's own. A Bluetooth headset's mic needs the call profile, which JARVIS never
     *  starts, so earbuds still record on the phone's mic. */
    private val INPUT_ORDER = listOf("wired_headset", "usb_headset", "builtin_mic")

    fun pickInput(inputs: List<Device>): Device =
        pickOrNull(inputs, INPUT_ORDER) ?: Device("builtin_mic", "")

    /** The seq JS polls: it grows each time a snapshot differs from the last one offered. */
    class Tracker {
        private var last: Snapshot? = null
        private var seq = 0

        @Synchronized
        fun offer(snapshot: Snapshot): Int {
            if (snapshot != last) {
                last = snapshot
                seq += 1
            }
            return seq
        }
    }

    internal fun pickRouted(devices: List<Device>): Device? = pickOrNull(devices, OUTPUT_ORDER)
}

/** The Android half of [AudioRoute]: reads the devices and car mode, and keeps the seq.
 *  Apart from the pure half, so that one runs on a plain JVM. */
object AudioRouteWatch {
    private val tracker = AudioRoute.Tracker()

    @Volatile
    private var watching = false

    /** Media's attributes, as the TTS engine speaks a reply. */
    private val MEDIA by lazy {
        AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
    }

    private fun audio(context: Context): AudioManager? =
        context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

    private fun carMode(context: Context): Boolean = try {
        (context.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager)
            ?.currentModeType == Configuration.UI_MODE_TYPE_CAR
    } catch (_: Exception) {
        false
    }

    private fun devices(list: Collection<AudioDeviceInfo>): List<AudioRoute.Device> =
        list.map { AudioRoute.device(it.type, it.productName) }

    /** The route now. */
    fun read(context: Context): AudioRoute.Snapshot {
        val unknown = AudioRoute.Device("unknown", "")
        val am = audio(context) ?: return AudioRoute.Snapshot(unknown, unknown, carMode(context))
        val outputs = devices(am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList())
        val inputs = devices(am.getDevices(AudioManager.GET_DEVICES_INPUTS).toList())
        // Android 13+ says where media goes, which also follows the output switcher.
        val routed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                AudioRoute.pickRouted(devices(am.getAudioDevicesForAttributes(MEDIA)))
            } catch (_: Exception) {
                null
            }
        } else {
            null
        }
        return AudioRoute.Snapshot(
            routed ?: AudioRoute.pickOutput(outputs),
            AudioRoute.pickInput(inputs),
            carMode(context),
        )
    }

    /** Earbuds connecting or going: read the route again at once, so the next poll's seq
     *  has moved. Registered once per process, on the first poll. */
    private fun watch(context: Context) {
        if (watching) return
        val app = context.applicationContext
        val am = audio(app) ?: return
        watching = true
        try {
            am.registerAudioDeviceCallback(object : AudioDeviceCallback() {
                override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
                    refresh(app)
                }

                override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
                    refresh(app)
                }
            }, Handler(Looper.getMainLooper()))
        } catch (e: Exception) {
            watching = false
            android.util.Log.w("JarvisAudioRoute", "no device callback: ${e.message}")
        }
    }

    private fun refresh(context: Context) {
        try {
            tracker.offer(read(context))
        } catch (e: Exception) {
            android.util.Log.w("JarvisAudioRoute", "route read failed: ${e.message}")
        }
    }

    /** What `poll_audio_route` answers: the seq, and the route now. Each poll reads it
     *  again, since car mode and the output switcher don't call the device callback. */
    fun poll(context: Context): Pair<Int, AudioRoute.Snapshot> {
        watch(context)
        val snapshot = read(context)
        return tracker.offer(snapshot) to snapshot
    }
}

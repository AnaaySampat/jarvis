package com.jarvis.phone

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

/**
 * The Rust core from Kotlin (the Rust side is `src-tauri/src/core_jni.rs`). The app's own
 * native library, which Tauri loads for the WebView, also carries the core's bridge, so
 * native code running with JARVIS closed can ask it the same questions the WebView asks
 * its WebAssembly copy.
 *
 * Kotlin keeps no copy of a decision it can ask for here. The app can't open without this
 * library, so "no answer" is a fault, not a mode: [bridge] and [ask] give null and the
 * caller takes the careful way out (a plan is left for a tap, a playbook isn't replayed,
 * the overnight self-test records a failed night). The unit tests load a build of the same
 * code for the computer they run on (`src-tauri/core-jni-host`, built by Gradle).
 */
object RustCore {
    private const val TAG = "RustCore"
    private const val LIB = "jarvis_studio_gui_lib"

    /** 0 not tried yet, 1 loaded, -1 unavailable in this process. */
    @Volatile
    private var state = 0

    /** What the last call cost (logged with each plan read). */
    @Volatile
    var lastMicros = -1L
        private set

    @JvmStatic
    private external fun call(request: String): String?

    fun available(): Boolean {
        if (state == 0) {
            synchronized(this) {
                if (state == 0) {
                    state = try {
                        System.loadLibrary(LIB)
                        1
                    } catch (e: Throwable) {
                        // UnsatisfiedLinkError, SecurityException: no core here.
                        log("core library unavailable: ${e.message}")
                        -1
                    }
                }
            }
        }
        return state == 1
    }

    /** The core's answer (`{"ok":…}` or `{"err":…}`) to a bridge request, or null when
     *  the core isn't loadable or the call failed. Never throws. */
    fun bridge(request: String): String? {
        if (!available()) return null
        val started = System.nanoTime()
        return try {
            call(request).also { lastMicros = (System.nanoTime() - started) / 1_000 }
        } catch (e: UnsatisfiedLinkError) {
            // The library loaded but has no core in it (an older build): stop asking.
            state = -1
            log("core call missing: ${e.message}")
            null
        } catch (e: Throwable) {
            log("core call failed: ${e.message}")
            null
        }
    }

    /** The core's answer to [op] (JSONObject.NULL for a null one), or null when it gave none. */
    fun ask(op: String, vararg args: Any): Any? {
        val request = JSONObject().put("op", op).put("args", JSONArray().apply { args.forEach { put(it) } })
        return answer(bridge(request.toString()))
    }

    /** The `ok` value of a bridge reply; null for an error, no reply, or anything else. */
    internal fun answer(reply: String?): Any? =
        runCatching { JSONObject(reply ?: return null) }.getOrNull()?.opt("ok")

    private fun log(msg: String) {
        try {
            Log.w(TAG, msg)
        } catch (_: Throwable) {
            // android.util.Log is a stub off-device.
        }
    }
}

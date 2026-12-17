package com.jarvis.phone

import android.util.Log

/**
 * The Rust core from Kotlin (MASTERPLAN F2's JNI spike; the Rust side is
 * `src-tauri/src/core_jni.rs`). The app's own native library, which Tauri loads for the
 * WebView, also carries the core's bridge, so native code running with JARVIS closed can
 * ask it the same questions the WebView asks its WebAssembly copy.
 *
 * Measured, not trusted: PlanRunner asks only as a second reader of a plan Kotlin has
 * already read (PlanCore.agreed). When the library can't load (a build without it, a
 * desktop JVM test), [bridge] answers null and Kotlin decides alone; a plan the two
 * readers disagree on is never run. The overnight self-test (SelfTestNight.kt) asks it
 * for its verdicts, and records a failed night when it answers null.
 */
object RustCore {
    private const val TAG = "RustCore"
    private const val LIB = "jarvis_studio_gui_lib"

    /** 0 not tried yet, 1 loaded, -1 unavailable in this process. */
    @Volatile
    private var state = 0

    /** What the last call cost, for the spike's numbers (logged, and in a plan run's record). */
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

    private fun log(msg: String) {
        try {
            Log.w(TAG, msg)
        } catch (_: Throwable) {
            // android.util.Log is a stub off-device.
        }
    }
}

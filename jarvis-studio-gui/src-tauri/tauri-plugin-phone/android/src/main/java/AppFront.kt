package com.jarvis.phone

import android.app.Activity
import android.app.Application
import android.os.Bundle
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner

/**
 * Whether JARVIS's own screen is in front, from MainActivity's lifecycle. The floating STOP
 * (and Blip above it) is for other apps: over JARVIS's home it sat beside the bar's own Stop
 * and covered the send card's words (device run 2026-12-17). Decided here, natively, because
 * the WebView that asks for the STOP is paused once JARVIS leaves the front (rule 11).
 */
internal object AppFront {
    private const val MAIN = "com.jarvis.app.MainActivity"

    /** JARVIS's screen is resumed. Main thread. */
    @Volatile var inFront = false
        private set

    /** Told on the main thread whenever [inFront] changes. */
    var listener: ((Boolean) -> Unit)? = null

    private var registered = false

    @Synchronized fun initialize(activity: Activity) {
        if (activity.javaClass.name == MAIN) {
            inFront = (activity as? LifecycleOwner)?.lifecycle?.currentState
                ?.isAtLeast(Lifecycle.State.RESUMED) ?: activity.hasWindowFocus()
        }
        if (registered) return
        registered = true
        activity.application.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityResumed(a: Activity) = changed(a, true)
            override fun onActivityPaused(a: Activity) = changed(a, false)
            override fun onActivityCreated(a: Activity, b: Bundle?) {}
            override fun onActivityStarted(a: Activity) {}
            override fun onActivityStopped(a: Activity) {}
            override fun onActivitySaveInstanceState(a: Activity, b: Bundle) {}
            override fun onActivityDestroyed(a: Activity) {}
        })
    }

    private fun changed(a: Activity, front: Boolean) {
        if (a.javaClass.name != MAIN || inFront == front) return
        inFront = front
        runCatching { listener?.invoke(front) }
    }

    /** Whether a STOP the app wants shows now: only while JARVIS isn't in front. */
    fun shows(wanted: Boolean, inFront: Boolean): Boolean = wanted && !inFront
}

package com.jarvis.phone

import android.content.Context
import android.content.Intent

/**
 * Whether a removed task is JARVIS's own window, i.e. the user swiped JARVIS away. Android calls
 * onTaskRemoved for every task of the app, and the one-tap screens behind a notification's Send or
 * Allow each have one: finishing over the home screen, theirs stopped the wake word and suspended
 * the very task the user had just approved (lab, 2026-12-21).
 */
internal fun closesJarvis(context: Context, rootIntent: Intent?): Boolean = closesJarvis(
    rootIntent?.component?.className,
    context.packageManager.getLaunchIntentForPackage(context.packageName)?.component?.className,
)

/** Not knowing which one went counts as closed: stopping is the safe side. */
internal fun closesJarvis(removed: String?, main: String?): Boolean =
    removed == null || main == null || removed == main

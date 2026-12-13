package com.jarvis.phone

import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * "Talk to Jarvis", a Quick Settings tile (MASTERPLAN quick win 10): JARVIS comes up as
 * the sheet over the app the user was in, already listening, as the assistant gesture
 * does, without JARVIS having to be the phone's assistant app. Only the system binds a
 * tile service (BIND_QUICK_SETTINGS_TILE), so no other app can open the mic this way. On
 * a locked phone Android asks for the unlock first: the mic never opens over the lock
 * screen from here.
 */
class TalkTile : TileService() {
    override fun onStartListening() {
        qsTile?.apply {
            state = Tile.STATE_INACTIVE
            updateTile()
        }
    }

    override fun onClick() {
        if (isLocked) unlockAndRun { open() } else open()
    }

    private fun open() {
        val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        AssistInbox.pressFromTile(this)
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startActivityAndCollapse(
                    PendingIntent.getActivity(
                        this, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                    ),
                )
            } else {
                @Suppress("DEPRECATION") // the PendingIntent form is API 34+
                startActivityAndCollapse(launch)
            }
        } catch (_: RuntimeException) {
            // Refused: no press may wait for a JARVIS the user didn't see open.
            AssistInbox.clearPress()
        }
    }
}

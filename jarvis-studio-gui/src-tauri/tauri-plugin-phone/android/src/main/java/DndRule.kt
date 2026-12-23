package com.jarvis.phone

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log

/**
 * Do Not Disturb that JARVIS turned on and a person turned off by hand stays off.
 *
 * On Android 15+ JARVIS's Do Not Disturb is a rule of its own that Android keeps on disk.
 * Turning it off outside JARVIS can leave that rule on and only "snoozed", and a snooze
 * isn't kept over a restart: the phone came back with Do Not Disturb on, every time, until
 * JARVIS was next asked to turn it off (reported 2026-12-23). Android tells the rule's
 * owner when that happens; ending the rule then makes the off permanent. One left on
 * still comes back on after a restart, as it should.
 */
internal object DndRule {
    /** Held while JARVIS switches Do Not Disturb, so [settle] can't undo an "on" it just asked for. */
    val lock = Any()

    /** Off now, by whoever's hand: only then is ending JARVIS's rule sure to change nothing.
     *  Before Android 15 the same call is the phone's own switch, so it's left alone. */
    fun canEnd(sdk: Int, access: Boolean, filter: Int): Boolean =
        sdk >= 35 && access && filter == NotificationManager.INTERRUPTION_FILTER_ALL

    /** Ends JARVIS's rule if Do Not Disturb is off. True when it did. */
    fun settle(context: Context): Boolean = try {
        val nm = context.getSystemService(NotificationManager::class.java)
        synchronized(lock) {
            canEnd(Build.VERSION.SDK_INT, nm.isNotificationPolicyAccessGranted, nm.currentInterruptionFilter)
                .also { if (it) nm.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_ALL) }
        }
    } catch (e: Exception) {
        Log.w("JarvisDnd", "couldn't end the Do Not Disturb rule: ${e.message}")
        false
    }
}

/** Android's word that JARVIS's Do Not Disturb rule was switched off. */
class DndRuleReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != NotificationManager.ACTION_AUTOMATIC_ZEN_RULE_STATUS_CHANGED) return
        val status = intent.getIntExtra(NotificationManager.EXTRA_AUTOMATIC_ZEN_RULE_STATUS, -1)
        if (status != NotificationManager.AUTOMATIC_RULE_STATUS_DEACTIVATED) return
        val pending = goAsync()
        Thread({
            try {
                // The message can come just before the phone's state changes.
                for (i in 0 until 10) {
                    if (DndRule.settle(context.applicationContext)) break
                    Thread.sleep(200)
                }
            } finally {
                pending.finish()
            }
        }, "dnd-rule").start()
    }
}

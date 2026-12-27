package com.jarvis.phone

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class AutonomyBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action == Intent.ACTION_BOOT_COMPLETED || intent?.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            AutonomyRecoveryWorker.enqueue(context)
            RoutineAlarms.onAlarm(context) // a reboot drops alarms; re-arming after an update is harmless
            ReminderAlarms.onAlarm(context) // …later-day reminders too, posting any that came due while off
            ArrivalWatcher.rearm(context) // …and network callbacks
            Missions.onAlarm(context) // …and mission checks (a late one is skipped and logged)
            DndRule.settle(context) // …a Do Not Disturb rule an older build left behind
            StudyEvening.settle(context) // …and the evening question, asked now if it came due while off
            Notices.settle(context, restarted = true) // …and what JARVIS notices by itself
        }
    }
}

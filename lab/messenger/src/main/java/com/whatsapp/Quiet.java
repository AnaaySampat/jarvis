package com.whatsapp;

import android.app.Notification;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

/**
 * Clears other apps' notifications off the lab phone. With Google Play services switched off they
 * nag, and Android folds JARVIS's cards up, buttons and all, to make room for them.
 */
public class Quiet extends NotificationListenerService {
    private static Quiet on;

    @Override public void onListenerDisconnected() { on = null; }

    /** Swipes away JARVIS's notifications with this title. False when there's none to swipe. */
    static boolean dismiss(String title) {
        boolean found = false;
        if (on != null) for (StatusBarNotification n : on.getActiveNotifications()) {
            if (!n.getPackageName().equals("com.jarvis.app") || !n.isClearable() ||
                !title.equals(String.valueOf(n.getNotification().extras.getCharSequence(Notification.EXTRA_TITLE)))) continue;
            on.cancelNotification(n.getKey());
            found = true;
        }
        return found;
    }

    @Override public void onListenerConnected() {
        on = this;
        for (StatusBarNotification n : getActiveNotifications()) onNotificationPosted(n);
    }

    @Override public void onNotificationPosted(StatusBarNotification n) {
        String pkg = n.getPackageName();
        if (!pkg.equals("com.jarvis.app") && !pkg.equals(getPackageName()) && n.isClearable()) cancelNotification(n.getKey());
    }
}

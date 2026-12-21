package com.whatsapp;

import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

/**
 * Clears other apps' notifications off the lab phone. With Google Play services switched off they
 * nag, and Android folds JARVIS's cards up, buttons and all, to make room for them.
 */
public class Quiet extends NotificationListenerService {
    @Override public void onListenerConnected() {
        for (StatusBarNotification n : getActiveNotifications()) onNotificationPosted(n);
    }

    @Override public void onNotificationPosted(StatusBarNotification n) {
        String pkg = n.getPackageName();
        if (!pkg.equals("com.jarvis.app") && !pkg.equals(getPackageName()) && n.isClearable()) cancelNotification(n.getKey());
    }
}

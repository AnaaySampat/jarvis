package com.whatsapp;

import android.app.*;
import android.content.*;
import android.database.Cursor;
import java.util.Arrays;

/** A chat's notification: its newest message, or with `history` on its last seven, the user's own too, as WhatsApp keeps them. */
final class Notices {
    static boolean history(Context c) {
        return "on".equals(c.getSharedPreferences("lab", 0).getString("history", "off"));
    }

    static void post(Context c, String chat) {
        int index = Arrays.asList(State.CHATS).indexOf(chat);
        NotificationManager manager = c.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("lab", "Lab messages", NotificationManager.IMPORTANCE_DEFAULT));
        Notification.MessagingStyle style = new Notification.MessagingStyle("Lab");
        String newest = "";
        try (Cursor m = State.db.rawQuery("SELECT direction,text,at FROM messages WHERE chat=? ORDER BY _id DESC LIMIT " +
                (history(c) ? 7 : 1), new String[]{chat})) {
            for (boolean more = m.moveToLast(); more; more = m.moveToPrevious()) {
                newest = m.getString(1);
                // No sender is the user's own. The time is the message's, the same each time it's shown.
                style.addMessage(newest, m.getLong(2), "in".equals(m.getString(0)) ? (CharSequence) chat : null);
            }
        }
        if (index == 3) style.setConversationTitle(chat);
        Intent reply = new Intent(c, ReplyReceiver.class).putExtra("chat", chat);
        PendingIntent pending = PendingIntent.getBroadcast(c, index, reply,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
        Notification.Action action = new Notification.Action.Builder(null, "Reply", pending)
            .addRemoteInput(new RemoteInput.Builder("reply").setLabel("Reply").build()).build();
        manager.notify(index, new Notification.Builder(c, "lab")
            .setSmallIcon(android.R.drawable.ic_dialog_email).setCategory(Notification.CATEGORY_MESSAGE)
            .setContentTitle(chat).setContentText(newest).setStyle(style).addAction(action).build());
    }
}

package com.whatsapp;

import android.app.*;
import android.content.*;
import android.provider.ContactsContract.*;
import android.provider.ContactsContract.CommonDataKinds.*;
import java.util.*;

public class LabReceiver extends BroadcastReceiver {
    static MainActivity active;

    @Override public void onReceive(Context c, Intent i) {
        if (!"com.jarvis.lab.SET".equals(i.getAction())) return;
        if (i.getBooleanExtra("contacts", false)) {
            seedContacts(c, Arrays.copyOf(State.CHATS, State.NUMBERS.length), State.NUMBERS);
            setResultCode(1);
        }
        if (i.getBooleanExtra("rahuls", false)) {
            seedContacts(c, new String[]{"Rahul Mehta", "Rahul Shah", "Rahul Das", "Rahul Roy"},
                new String[]{"+1 555 0111", "+1 555 0112", "+1 555 0113", "+1 555 0114"});
            setResultCode(1);
        }
        String drift = i.getStringExtra("drift");
        if (Arrays.asList("none","moved","renamed","textonly").contains(drift)) {
            c.getSharedPreferences("lab", 0).edit().putString("drift", drift).apply();
            if (active != null) active.render();
            setResultCode(1);
        }
        String title = i.getStringExtra("dismiss");
        if (title != null && Quiet.dismiss(title)) setResultCode(1);
        String text = i.getStringExtra("incoming"), from = i.getStringExtra("from");
        int index = Arrays.asList(State.CHATS).indexOf(from);
        if (text == null || index < 0) return;
        State.message(c, from, "in", text, 0);
        NotificationManager manager = c.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("lab", "Lab messages", NotificationManager.IMPORTANCE_DEFAULT));
        Notification.MessagingStyle style = new Notification.MessagingStyle("Lab")
            .addMessage(text, System.currentTimeMillis(), from);
        if (index == 3) style.setConversationTitle(from);
        Intent reply = new Intent(c, ReplyReceiver.class).putExtra("chat", from);
        PendingIntent pending = PendingIntent.getBroadcast(c, index, reply,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
        Notification.Action action = new Notification.Action.Builder(null, "Reply", pending)
            .addRemoteInput(new RemoteInput.Builder("reply").setLabel("Reply").build()).build();
        manager.notify(index, new Notification.Builder(c, "lab")
            .setSmallIcon(android.R.drawable.ic_dialog_email).setCategory(Notification.CATEGORY_MESSAGE)
            .setContentTitle(from).setContentText(text).setStyle(style).addAction(action).build());
        setResultCode(1);
    }

    private void seedContacts(Context c, String[] names, String[] numbers) {
        ContentResolver resolver = c.getContentResolver();
        for (int n = 0; n < numbers.length; n++) {
            ContentValues local = new ContentValues();
            local.putNull(RawContacts.ACCOUNT_NAME);
            local.putNull(RawContacts.ACCOUNT_TYPE);
            long id = ContentUris.parseId(resolver.insert(RawContacts.CONTENT_URI, local));
            ContentValues row = new ContentValues();
            row.put(Data.RAW_CONTACT_ID, id);
            row.put(Data.MIMETYPE, StructuredName.CONTENT_ITEM_TYPE);
            row.put(StructuredName.DISPLAY_NAME, names[n]);
            resolver.insert(Data.CONTENT_URI, row);
            row.put(Data.MIMETYPE, Phone.CONTENT_ITEM_TYPE);
            row.put(Phone.NUMBER, numbers[n]);
            row.put(Phone.TYPE, Phone.TYPE_MOBILE);
            resolver.insert(Data.CONTENT_URI, row);
        }
    }
}

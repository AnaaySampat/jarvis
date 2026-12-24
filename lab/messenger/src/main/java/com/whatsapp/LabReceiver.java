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
        // The ringer put back to normal, which has Android switch off every app's Do Not Disturb.
        if ("normal".equals(i.getStringExtra("ringer"))) {
            c.getSystemService(android.media.AudioManager.class)
                .setRingerMode(android.media.AudioManager.RINGER_MODE_NORMAL);
            setResultCode(1);
        }
        String sheet = i.getStringExtra("sheet");
        if (Sheet.KINDS.contains(sheet)) {
            Files.put(c, sheet);
            if (active != null) active.render();
            setResultCode(1);
        }
        String title = i.getStringExtra("dismiss");
        if (title != null && Quiet.dismiss(title)) setResultCode(1);
        String history = i.getStringExtra("history");
        if (Arrays.asList("on", "off").contains(history)) {
            c.getSharedPreferences("lab", 0).edit().putString("history", history).apply();
            setResultCode(1);
        }
        // The user answering from the shade.
        String own = i.getStringExtra("replied"), to = i.getStringExtra("to");
        if (own != null && Arrays.asList(State.CHATS).contains(to)) {
            State.message(c, to, "out", own, 0);
            Notices.post(c, to);
            setResultCode(1);
        }
        String text = i.getStringExtra("incoming"), from = i.getStringExtra("from");
        int index = Arrays.asList(State.CHATS).indexOf(from);
        if (text == null || index < 0) return;
        State.message(c, from, "in", text, 0);
        Notices.post(c, from);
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

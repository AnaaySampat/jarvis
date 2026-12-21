package com.whatsapp;

import android.app.RemoteInput;
import android.content.*;
import android.os.Bundle;

public class ReplyReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        Bundle response = RemoteInput.getResultsFromIntent(i);
        CharSequence text = response == null ? null : response.getCharSequence("reply");
        if (text != null && text.length() > 0)
            State.message(c, i.getStringExtra("chat"), "out", text.toString(), 0);
    }
}

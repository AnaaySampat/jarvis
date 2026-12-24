package com.whatsapp;

import android.app.Activity;
import android.content.Intent;
import android.database.*;
import android.net.Uri;
import android.os.*;
import android.text.*;
import android.view.*;
import android.widget.*;
import java.util.*;

public class MainActivity extends Activity {
    private String chat = "", draft = "", drift;
    private int attachments;
    private boolean preview, searching;
    private LinearLayout page;
    private final ContentObserver observer = new ContentObserver(new Handler(Looper.getMainLooper())) {
        @Override public void onChange(boolean self) { if (!chat.isEmpty()) render(); }
    };

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getContentResolver().registerContentObserver(State.MESSAGES, false, observer);
        LabReceiver.active = this;
        if (saved == null) route(getIntent());
        else {
            draft = saved.getString("draft", "");
            chat = saved.getString("chat", "");
            attachments = saved.getInt("attachments");
            preview = saved.getBoolean("preview");
            render();
        }
    }

    @Override protected void onSaveInstanceState(Bundle b) {
        super.onSaveInstanceState(b);
        b.putString("draft", draft);
        b.putString("chat", chat);
        b.putInt("attachments", attachments);
        b.putBoolean("preview", preview);
    }

    @Override protected void onDestroy() {
        if (LabReceiver.active == this) LabReceiver.active = null;
        getContentResolver().unregisterContentObserver(observer);
        super.onDestroy();
    }

    @Override protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        // Opened again from the launcher, it's where it was left, as WhatsApp is.
        if (i.getData() == null && !preview && Intent.ACTION_MAIN.equals(Objects.toString(i.getAction(), Intent.ACTION_MAIN))) render();
        else route(i);
    }

    @Override public void onBackPressed() {
        if (chat.isEmpty() && !searching && !preview) super.onBackPressed();
        else route(new Intent());
    }

    private void route(Intent i) {
        searching = false;
        chat = draft = "";
        attachments = 0;
        preview = Intent.ACTION_SEND.equals(i.getAction()) || Intent.ACTION_SEND_MULTIPLE.equals(i.getAction());
        String number = null;
        Uri uri = i.getData();
        if (preview) {
            number = i.getStringExtra("jid");
            CharSequence caption = i.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (caption != null) draft = caption.toString();
            if (Intent.ACTION_SEND_MULTIPLE.equals(i.getAction())) {
                List<Uri> streams = i.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (streams != null) attachments = streams.size();
            } else if (i.hasExtra(Intent.EXTRA_STREAM)) attachments = 1;
            if (attachments == 0 && i.getClipData() != null) {
                for (int n = 0; n < i.getClipData().getItemCount(); n++)
                    if (i.getClipData().getItemAt(n).getUri() != null) attachments++;
            }
        } else if (uri != null && uri.isHierarchical()) {
            number = "wa.me".equals(uri.getHost()) ? uri.getLastPathSegment() : uri.getQueryParameter("phone");
            draft = Objects.toString(uri.getQueryParameter("text"), "");
        }
        if (number != null) {
            String digits = number.split("@", 2)[0].replaceAll("\\D", "");
            for (int n = 0; n < State.NUMBERS.length; n++)
                if (digits.equals(State.NUMBERS[n].replaceAll("\\D", ""))) chat = State.CHATS[n];
        }
        render();
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    private int id(int normal, int renamed) {
        if ("textonly".equals(drift)) return View.NO_ID;
        return "renamed".equals(drift) ? renamed : normal;
    }

    private TextView label(String value, int size) {
        TextView v = new TextView(this);
        v.setText(value);
        v.setTextSize(size);
        v.setTextColor(0xff242149);
        v.setPadding(dp(12), dp(10), dp(12), dp(10));
        page.addView(v);
        return v;
    }

    private Button button(ViewGroup parent, int id, String title, Runnable click) {
        Button v = new Button(this);
        v.setId(id);
        v.setText(title);
        v.setAllCaps(false);
        // Android sends a click's event after its listener, and sends none for a button the listener took off
        // the screen. Changing the page right there hid every such press from accessibility services.
        v.setOnClickListener(x -> v.post(click));
        parent.addView(v);
        return v;
    }

    private EditText field(int id, String hint, String text, java.util.function.Consumer<String> change) {
        EditText v = new EditText(this);
        v.setId(id);
        v.setHint(hint);
        v.setText(text);
        v.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            public void onTextChanged(CharSequence s, int start, int before, int count) {}
            public void afterTextChanged(Editable s) { change.accept(s.toString()); }
        });
        page.addView(v);
        return v;
    }

    private void record() {
        String screen = chat.isEmpty() ? (searching ? "search" : "home") : preview ? "preview" : "chat";
        State.screen(screen, chat, draft, attachments);
    }

    void render() {
        drift = getSharedPreferences("lab", 0).getString("drift", "none");
        boolean moved = drift.equals("moved");
        page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(16), dp(44), dp(16), dp(40));
        // Android 15 and later draw an app behind the keyboard; a chat app keeps its text box above it.
        page.setOnApplyWindowInsetsListener((v, insets) -> {
            if (android.os.Build.VERSION.SDK_INT >= 30)
                v.setPadding(dp(16), dp(44), dp(16), Math.max(dp(40), insets.getInsets(WindowInsets.Type.ime()).bottom));
            return insets;
        });
        page.setBackgroundColor(0xfff1efff);
        TextView banner = label("LAB   /   MESSENGER", 18);
        banner.setBackgroundColor(0xff342679);
        banner.setTextColor(0xffffdc7a);
        if (chat.isEmpty()) {
            LinearLayout rows = new LinearLayout(this);
            rows.setOrientation(LinearLayout.VERTICAL);
            if (searching) {
                field(id(R.id.search_input, R.id.find), "Search chats", "", s -> {
                    for (int n = 0; n < rows.getChildCount(); n++) {
                        Button row = (Button) rows.getChildAt(n);
                        boolean match = row.getText().toString().toLowerCase(Locale.ROOT).contains(s.toLowerCase(Locale.ROOT));
                        row.setVisibility(match ? View.VISIBLE : View.GONE);
                    }
                });
            } else {
                button(page, id(R.id.search, R.id.find), "Search", () -> { searching = true; render(); })
                    .setContentDescription("Search");
            }
            button(page, id(R.id.menu, R.id.options), "Menu", () -> Toast.makeText(this, "LAB • Offline", Toast.LENGTH_SHORT).show());
            if (preview) label("Choose a chat for the preview", 16);
            page.addView(rows);
            for (int n = 0; n < State.CHATS.length; n++) {
                String name = State.CHATS[moved ? State.CHATS.length - 1 - n : n];
                button(rows, id(R.id.conversations_row_contact_name, R.id.title), name, () -> {
                    chat = name;
                    searching = false;
                    render();
                });
            }
        } else {
            label(chat, 24).setId(id(R.id.conversation_contact_name, R.id.title));
            if (preview) label("Share preview", 18);
            LinearLayout actions = new LinearLayout(this);
            if (moved) page.addView(actions);
            ScrollView history = new ScrollView(this);
            LinearLayout lines = new LinearLayout(this);
            lines.setOrientation(LinearLayout.VERTICAL);
            history.addView(lines);
            page.addView(history, new LinearLayout.LayoutParams(-1, 0, 1));
            try (Cursor c = State.db.rawQuery("SELECT direction,text,attachments FROM messages WHERE chat=? ORDER BY _id", new String[]{chat})) {
                while (c.moveToNext()) {
                    TextView line = new TextView(this);
                    line.setTextSize(18);
                    line.setGravity("out".equals(c.getString(0)) ? Gravity.END : Gravity.START);
                    line.setText(c.getString(1) + (c.getInt(2) > 0 ? " · Files " + c.getInt(2) : ""));
                    lines.addView(line);
                }
            }
            history.post(() -> history.fullScroll(View.FOCUS_DOWN));
            if (chat.equals("Class Group") && Files.has(this))
                button(page, View.NO_ID, "Share " + Files.NAME, () -> startActivity(Files.share()));
            if (attachments > 0) label("Attachments  " + attachments, 16);
            field(id(R.id.entry, R.id.compose), "Message", draft, s -> { draft = s; record(); }).setMaxLines(4);
            if (!moved) page.addView(actions);
            button(actions, id(R.id.attach, R.id.files), "Attach", () -> { attachments++; render(); });
            button(actions, id(R.id.delete, R.id.remove), "Delete", () -> { draft = ""; attachments = 0; render(); });
            button(actions, id(R.id.send, R.id.post), "Send", () -> {
                if (draft.trim().isEmpty() && attachments == 0) return;
                State.message(this, chat, "out", draft, attachments);
                draft = "";
                attachments = 0;
                preview = false;
                render();
            }).setContentDescription("Send");
        }
        setContentView(page);
        record();
    }
}

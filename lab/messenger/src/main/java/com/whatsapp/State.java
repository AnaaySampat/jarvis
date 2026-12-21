package com.whatsapp;

import android.content.*;
import android.database.*;
import android.database.sqlite.SQLiteDatabase;
import android.net.Uri;

public class State extends ContentProvider {
    static final String[] CHATS = {"Papa", "Priya Shah", "Priya Mehta", "Class Group"};
    static final String[] NUMBERS = {"+1 555 0100", "+1 555 0101", "+1 555 0102"};
    static final Uri MESSAGES = Uri.parse("content://com.jarvis.lab.messenger/messages");
    static SQLiteDatabase db;

    @Override public boolean onCreate() {
        db = getContext().openOrCreateDatabase("lab.db", Context.MODE_PRIVATE, null);
        db.execSQL("CREATE TABLE IF NOT EXISTS messages (_id INTEGER PRIMARY KEY, chat TEXT, direction TEXT, text TEXT, attachments INTEGER, at INTEGER)");
        db.execSQL("CREATE TABLE IF NOT EXISTS screen (screen TEXT, chat TEXT, draft TEXT, attachments INTEGER)");
        db.execSQL("INSERT INTO screen SELECT 'home','','',0 WHERE NOT EXISTS(SELECT 1 FROM screen)");
        return true;
    }

    static void message(Context ctx, String chat, String direction, String text, int attachments) {
        db.execSQL("INSERT INTO messages VALUES(NULL,?,?,?,?,?)",
            new Object[]{chat, direction, text, attachments, System.currentTimeMillis()});
        ctx.getContentResolver().notifyChange(MESSAGES, null);
    }

    static void screen(String name, String chat, String draft, int attachments) {
        db.execSQL("UPDATE screen SET screen=?,chat=?,draft=?,attachments=?",
            new Object[]{name, chat, draft, attachments});
    }

    @Override public Cursor query(Uri uri, String[] projection, String where, String[] args, String order) {
        String table = uri.getLastPathSegment();
        if ("eyes".equals(table)) return Eyes.look();
        if (!"messages".equals(table) && !"screen".equals(table)) throw new IllegalArgumentException();
        // adb content query has no escaping for embedded commas or newlines.
        if ("hex".equals(uri.getQueryParameter("format"))) {
            String fields = table.equals("messages")
                ? "_id,hex(chat) AS chat,direction,hex(text) AS text,attachments,at"
                : "screen,hex(chat) AS chat,hex(draft) AS draft,attachments";
            return db.rawQuery("SELECT " + fields + " FROM " + table, null);
        }
        return db.query(table, projection, where, args, null, null, order);
    }

    @Override public int delete(Uri uri, String where, String[] args) {
        if (!MESSAGES.equals(uri)) throw new IllegalArgumentException();
        int count = db.delete("messages", where, args);
        getContext().getContentResolver().notifyChange(MESSAGES, null);
        return count;
    }
    @Override public String getType(Uri uri) { return "vnd.android.cursor.dir/vnd.lab." + uri.getLastPathSegment(); }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
}

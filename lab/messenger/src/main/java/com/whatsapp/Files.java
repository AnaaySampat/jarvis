package com.whatsapp;

import android.content.*;
import android.database.*;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.*;
import java.util.Calendar;

/** The PDF in Class Group. Another app reads it only with the permission a share gives, as with WhatsApp's. */
public class Files extends ContentProvider {
    static final String NAME = "Timetable.pdf";
    private static final Uri URI = Uri.parse("content://com.jarvis.lab.files/" + NAME);

    private static File file(Context c) { return new File(c.getFilesDir(), NAME); }

    static void put(Context c, String kind) {
        try (OutputStream out = new FileOutputStream(file(c))) {
            out.write(Sheet.pdf(kind, Calendar.getInstance()));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    static boolean has(Context c) { return file(c).exists(); }

    static Intent share() {
        return new Intent(Intent.ACTION_SEND).setType("application/pdf").setPackage("com.jarvis.app")
            .putExtra(Intent.EXTRA_STREAM, URI).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "application/pdf"; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!URI.equals(uri) || !"r".equals(mode)) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file(getContext()), ParcelFileDescriptor.MODE_READ_ONLY);
    }
    @Override public Cursor query(Uri uri, String[] projection, String where, String[] args, String order) {
        MatrixCursor out = new MatrixCursor(new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
        if (URI.equals(uri)) out.addRow(new Object[]{NAME, file(getContext()).length()});
        return out;
    }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
}

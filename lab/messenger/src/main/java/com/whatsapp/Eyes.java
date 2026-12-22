package com.whatsapp;

import android.accessibilityservice.AccessibilityService;
import android.database.MatrixCursor;
import android.graphics.Rect;
import android.view.accessibility.*;

/**
 * Reads what is on the screen for the lab runner, any app's and the system's. `uiautomator dump`
 * does the same but switches JARVIS's accessibility service off while it runs, which breaks the
 * phone task under test. It only reads: the runner taps with `input tap`.
 */
public class Eyes extends AccessibilityService {
    private static Eyes on;

    @Override protected void onServiceConnected() { on = this; }
    @Override public void onDestroy() { on = null; super.onDestroy(); }
    @Override public void onAccessibilityEvent(AccessibilityEvent event) {}
    @Override public void onInterrupt() {}

    /** One row per element with words, top window first. Null until Android has connected it. */
    static MatrixCursor look() {
        Eyes eyes = on;
        if (eyes == null) return null;
        MatrixCursor out = new MatrixCursor(new String[]{"pkg", "window", "text", "left", "top", "right", "bottom", "enabled", "field"});
        for (AccessibilityWindowInfo w : eyes.getWindows()) add(out, w.getType(), w.getRoot(), 0);
        return out;
    }

    private static void add(MatrixCursor out, int window, AccessibilityNodeInfo n, int depth) {
        if (n == null || depth > 60 || !n.isVisibleToUser()) return;
        CharSequence words = n.getText() != null && n.getText().length() > 0 ? n.getText() : n.getContentDescription();
        if (words == null || words.length() == 0) words = n.getHintText();
        if (words != null && words.length() > 0) {
            Rect r = new Rect();
            n.getBoundsInScreen(r);
            out.addRow(new Object[]{n.getPackageName(), window, hex(words.toString()), r.left, r.top, r.right, r.bottom, n.isEnabled() ? 1 : 0, n.isEditable() ? 1 : 0});
        }
        for (int i = 0; i < n.getChildCount(); i++) add(out, window, n.getChild(i), depth + 1);
    }

    private static String hex(String s) {
        StringBuilder b = new StringBuilder();
        for (byte x : s.getBytes(java.nio.charset.StandardCharsets.UTF_8)) b.append(String.format("%02X", x));
        return b.toString();
    }
}

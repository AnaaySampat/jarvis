package com.jarvis.app

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Process
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import com.jarvis.phone.AssistInbox
import com.jarvis.phone.Notices
import com.jarvis.phone.RoutineAlarms
import com.jarvis.phone.ShareInbox

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // The UI is always dark. The default (auto) style follows the SYSTEM theme, so a
    // phone in light mode drew dark status-bar icons on the dark HUD — unreadable.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
    RoutineAlarms.takeTap(intent)
    Notices.takeTap(this, intent)
    ShareInbox.take(this, intent)
    if (AssistInbox.take(this, intent) || AssistInbox.takeWake()) AssistInbox.setCompact(this, true)
  }

  // A routine notification's tap is taken here, not in PhonePlugin: Tauri registers its
  // plugins only after the WebView starts, and a tap that brings a killed JARVIS back
  // arrives as onNewIntent before that, so the plugin never saw it (2026-10-18, live).
  // A share from another app's Share sheet and an assistant press arrive the same way.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    RoutineAlarms.takeTap(intent)
    Notices.takeTap(this, intent)
    ShareInbox.take(this, intent)
    // The assistant gesture, or "Hey Jarvis" said over another app (WakeWordService).
    if (AssistInbox.take(this, intent) || AssistInbox.takeWake()) AssistInbox.setCompact(this, true)
  }

  // wry paints its configured background on the WebView right after this hook: repaint
  // after it, or a gesture that cold-starts JARVIS covers the screen in the app's dark.
  override fun onWebViewCreate(webView: WebView) {
    webView.post { AssistInbox.paint(this) }
  }

  // Back with nothing left to close (no open panel listening, no web history) goes to the
  // background, as Android 12+ does for launcher apps. The default finished the activity,
  // and the Exit event that follows ends the whole process (lib.rs `_exit`): the wake word
  // and accessibility service restarted and the next open was a cold start (live
  // 2026-11-29). Tauri's AppPlugin and WryActivity call this as their fallback once they
  // have disabled their own callbacks, so it only runs when nobody else wants Back.
  @Suppress("OVERRIDE_DEPRECATION") // the callers above still use onBackPressed()
  override fun onBackPressed() {
    if (onBackPressedDispatcher.hasEnabledCallbacks()) super.onBackPressed() else moveTaskToBack(true)
  }

  // Once this activity is gone, Tauri ends the process (lib.rs `_exit`), normally within half
  // a second. But the page's last polls wait in wry's queue to this activity, which holds 8 and
  // is no longer read: full, it blocks Tauri's loop before it gets to that exit. The exit then
  // came when JARVIS was next opened, and closed it a second later (lab run 14: seven seconds
  // after the swipe). Off the main thread, which can block on the same queue.
  override fun onDestroy() {
    Thread {
      Thread.sleep(500)
      Process.killProcess(Process.myPid()) // like `_exit`, runs no native destructors
    }.start()
    super.onDestroy()
  }

  // Left for another app, Home or the lock screen: come back as the full app. A return
  // from Recents carries no intent that could say otherwise.
  override fun onStart() {
    super.onStart()
    AssistInbox.shown = true
  }

  override fun onStop() {
    super.onStop()
    AssistInbox.shown = false
    AssistInbox.setCompact(this, false)
  }
}

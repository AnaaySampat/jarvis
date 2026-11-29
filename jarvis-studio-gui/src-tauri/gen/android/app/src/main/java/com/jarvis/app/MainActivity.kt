package com.jarvis.app

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import com.jarvis.phone.AssistInbox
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
    ShareInbox.take(intent)
    if (AssistInbox.take(this, intent) || AssistInbox.takeWake()) AssistInbox.setCompact(this, true)
  }

  // A routine notification's tap is taken here, not in PhonePlugin: Tauri registers its
  // plugins only after the WebView starts, and a tap that brings a killed JARVIS back
  // arrives as onNewIntent before that, so the plugin never saw it (2026-10-18, live).
  // A share from another app's Share sheet and an assistant press arrive the same way.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    RoutineAlarms.takeTap(intent)
    ShareInbox.take(intent)
    // The assistant gesture, or "Hey Jarvis" said over another app (WakeWordService).
    if (AssistInbox.take(this, intent) || AssistInbox.takeWake()) AssistInbox.setCompact(this, true)
  }

  // wry paints its configured background on the WebView right after this hook: repaint
  // after it, or a gesture that cold-starts JARVIS covers the screen in the app's dark.
  override fun onWebViewCreate(webView: WebView) {
    webView.post { AssistInbox.paint(this) }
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

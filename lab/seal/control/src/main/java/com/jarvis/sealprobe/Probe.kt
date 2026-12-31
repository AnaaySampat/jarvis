package com.jarvis.sealprobe

import android.app.Activity
import android.os.Bundle
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient

/** Plain WebView control, always using the same bundled synthetic test as the viewer. */
class Probe : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val html = assets.open("probe.html").bufferedReader().use { it.readText() }
        val web = WebView(this)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        web.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(m: android.webkit.ConsoleMessage): Boolean {
                android.util.Log.i("SealProbe", "page: ${m.message()}")
                return true
            }
        }
        web.webViewClient = WebViewClient()
        setContentView(web)
        web.loadDataWithBaseURL("https://open.invalid/", html, "text/html", "utf-8", null)
    }
}

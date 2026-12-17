package com.jarvis.phone

import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.print.PrintAttributes
import android.print.PrintManager
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import java.util.Locale

/**
 * Runs a web page JARVIS made (make_artifact, brain/artifacts.ts) and shares artifacts as files.
 *
 * The page gets a WebView of its own, never JARVIS's: Tauri injects its IPC scripts into every
 * frame of the app's WebView (wry registers them with addDocumentStartJavaScript for "*"), so
 * an iframe there could call phone commands. This one has no JavaScript interface, no file or
 * content access, and an origin of its own, so it can't read JARVIS's storage either.
 * docs/SECURITY.md.
 */
internal object ArtifactViewer {
    /** Never fetched: it only gives the page an origin. Not tauri.localhost, whose storage is JARVIS's. */
    private const val ORIGIN = "https://artifact.jarvis.invalid/"

    fun open(activity: Activity, title: String, html: String) {
        activity.runOnUiThread {
            val dp = { v: Float ->
                TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, activity.resources.displayMetrics).toInt()
            }
            val dialog = Dialog(activity, android.R.style.Theme_Black_NoTitleBar)
            val web = WebView(activity)
            web.settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true // pages keep their own data in localStorage
                allowFileAccess = false
                allowContentAccess = false
            }
            web.webChromeClient = WebChromeClient() // alert() and confirm(); permission requests stay denied
            web.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val scheme = request.url.scheme?.lowercase()
                    val webLink = scheme == "http" || scheme == "https"
                    if (!request.isForMainFrame) return !webLink
                    // A tapped link opens in the browser. Any other scheme (intent:, tel:, an
                    // app's own) is dropped, so a page can't drive another app.
                    if (webLink) {
                        runCatching {
                            activity.startActivity(Intent(Intent.ACTION_VIEW, request.url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                        }
                    }
                    return true
                }
            }
            val name = TextView(activity).apply {
                text = title
                setTextColor(Color.WHITE)
                textSize = 16f
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(16f), 0, dp(8f), 0)
            }
            val close = TextView(activity).apply {
                text = "✕"
                setTextColor(Color.WHITE)
                textSize = 20f
                gravity = Gravity.CENTER
                setPadding(dp(18f), 0, dp(18f), 0)
                contentDescription = "Close"
                setOnClickListener { dialog.dismiss() }
            }
            val bar = LinearLayout(activity).apply {
                orientation = LinearLayout.HORIZONTAL
                addView(name, LinearLayout.LayoutParams(0, MATCH_PARENT, 1f))
                addView(close, LinearLayout.LayoutParams(WRAP_CONTENT, MATCH_PARENT))
            }
            val root = LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                setBackgroundColor(Color.parseColor("#0e1116"))
                addView(bar, LinearLayout.LayoutParams(MATCH_PARENT, dp(48f)))
                addView(web, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
            }
            // Edge-to-edge (Android 15+) would put the bar under the status bar.
            ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
                val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
                v.setPadding(0, bars.top, 0, bars.bottom)
                insets
            }
            dialog.setContentView(root)
            dialog.setOnDismissListener { web.destroy() }
            web.loadDataWithBaseURL(ORIGIN, html, "text/html", "utf-8", null)
            dialog.show()
            dialog.window?.setLayout(MATCH_PARENT, MATCH_PARENT)
        }
    }

    /** Held until the print job has the page: a WebView collected mid-print prints blank. */
    private var printing: WebView? = null

    /**
     * A document (already HTML, every bit of text escaped by artifacts.ts documentHtml) to
     * Android's print screen, whose Save as PDF writes the file. Android has no public way for
     * an app to render a WebView to a PDF file itself. JavaScript stays off here.
     */
    fun print(activity: Activity, title: String, html: String) {
        activity.runOnUiThread {
            val web = WebView(activity)
            web.settings.apply {
                javaScriptEnabled = false
                allowFileAccess = false
                allowContentAccess = false
            }
            web.webViewClient = object : WebViewClient() {
                private var sent = false
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                override fun onPageFinished(view: WebView, url: String) {
                    if (sent) return
                    sent = true
                    val manager = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager
                    // The paper the user's country uses (PaperSize): the print service's own
                    // pick was Letter on an Indian phone.
                    val media = if (PaperSize.isLetter(Locale.getDefault().country)) {
                        PrintAttributes.MediaSize.NA_LETTER
                    } else {
                        PrintAttributes.MediaSize.ISO_A4
                    }
                    manager.print(
                        title,
                        view.createPrintDocumentAdapter(title),
                        PrintAttributes.Builder().setMediaSize(media).build(),
                    )
                }
            }
            printing = web
            web.loadDataWithBaseURL(ORIGIN, html, "text/html", "utf-8", null)
        }
    }

    fun share(activity: Activity, name: String, content: String) {
        val dir = File(activity.cacheDir, "artifacts").apply { mkdirs() }
        val file = File(dir, name.replace(Regex("[^\\w.-]"), "_").trimStart('.').ifEmpty { "jarvis.txt" })
        file.writeText(content)
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
        val send = Intent(Intent.ACTION_SEND)
            .setType(if (file.extension == "html") "text/html" else "text/plain")
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        activity.startActivity(Intent.createChooser(send, "Share ${file.name}").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}

package com.jarvis.phone

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import java.io.File
import java.util.UUID
import org.json.JSONObject

/**
 * A page JARVIS made that may see the user's days (a mini-app). It is model-written code, so it
 * is treated as hostile: what it is given goes in, and nothing comes out.
 *
 * - Its own process (`:page`), whose every connection goes to a proxy that isn't there. A strict
 *   content policy alone still let preconnect, navigation and WebRTC out (docs/SECURITY.md).
 * - A dedicated APK without INTERNET is the boundary. The script guard misses some child frames.
 * - No JavaScript interface: the page gets a frozen `jarvis` object and has no way to answer.
 * - A site of its own per page, in storage JARVIS's own WebView never opens.
 *
 * A phone whose WebView can't do all of this doesn't open the page. `lab/seal` is the test.
 */
internal object SealedPage {
    private const val PROCESS = ":page"
    private const val EXTRA = "page"

    /** Port 1 can't be opened by an app, so no one on the phone can answer as the proxy. */
    private const val NOWHERE = "http://127.0.0.1:1"

    const val POLICY =
        "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; " +
            "img-src data: blob:; font-src data:; media-src data: blob:; " +
            "form-action 'none'; base-uri 'none'; frame-ancestors 'none'"

    /** Best effort only. A child window can expose WebRTC before this script runs. */
    const val GUARD =
        "for(const k of ['RTCPeerConnection','webkitRTCPeerConnection','RTCIceTransport','RTCDtlsTransport'," +
            "'RTCSctpTransport','WebTransport'])" +
            "Object.defineProperty(window,k,{value:undefined,writable:false,configurable:false});"

    fun origin(id: String): String {
        require(Regex("[a-z0-9]{1,40}").matches(id)) { "Not a page's id" }
        return "https://page-$id.invalid"
    }

    /** Parsed, not written as an object literal: there a "__proto__" in the data would be code. */
    fun handOver(data: String): String =
        "if(window===top){const f=(o)=>{if(o&&typeof o==='object'){Object.values(o).forEach(f);Object.freeze(o)}return o};" +
            "Object.defineProperty(window,'jarvis',{value:f(JSON.parse(${JSONObject.quote(data)}))," +
            "writable:false,configurable:false})}"

    fun canSeal(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
        WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE) &&
        WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)

    /** False when this phone can't seal it: nothing opened. */
    fun open(activity: Activity, id: String, title: String, html: String, data: String): Boolean {
        origin(id)
        if (!canSeal()) return false
        // A page is bigger than what an Intent may carry. The viewer reads it once and deletes it.
        val dir = folder(activity).apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val file = File(dir, UUID.randomUUID().toString())
        file.writeText(
            JSONObject().put("id", id).put("title", title).put("html", html).put("data", data).toString(),
        )
        activity.startActivity(Intent(activity, SealedPageActivity::class.java).putExtra(EXTRA, file.name))
        return true
    }

    private fun folder(context: Context) = File(context.noBackupFilesDir, "sealed-page")

    internal fun take(activity: Activity): JSONObject? {
        val name = activity.intent.getStringExtra(EXTRA) ?: return null
        val file = File(folder(activity), File(name).name)
        return runCatching { JSONObject(file.readText()) }.getOrNull().also { file.delete() }
    }

    private var ownStorage = false

    /** Never in JARVIS's own process: the dead proxy would cut JARVIS itself off. */
    internal fun prepare() {
        check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && Application.getProcessName().endsWith(PROCESS)) {
            "Not the page's process"
        }
        if (ownStorage) return
        WebView.setDataDirectorySuffix("pages")
        ownStorage = true
    }

    internal fun cutOff(then: () -> Unit) {
        val nowhere = ProxyConfig.Builder()
            .addProxyRule(NOWHERE)
            .removeImplicitRules() // or the phone itself and its neighbours would go round it
            .build()
        ProxyController.getInstance().setProxyOverride(nowhere, { it.run() }, { then() })
    }
}

/** The page, full screen under a bar with its name. */
class SealedPageActivity : Activity() {
    private var web: WebView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // A process suffix alone shares the host UID. Fail closed on any manifest regression.
        if (checkSelfPermission(android.Manifest.permission.INTERNET) !=
            android.content.pm.PackageManager.PERMISSION_DENIED) return finish()
        SealedPage.prepare() // before anything asks about the WebView, which would open JARVIS's storage
        val page = SealedPage.take(this)
        // Null after Android brings back a page whose process was gone: JARVIS opens it afresh.
        if (page == null || !SealedPage.canSeal()) return finish()
        val root = pageFrame(this, page.getString("title")) { finish() }
        setContentView(root)
        SealedPage.cutOff { runOnUiThread { if (!isDestroyed) show(root, page) } }
    }

    private fun show(root: LinearLayout, page: JSONObject) {
        val address = "${SealedPage.origin(page.getString("id"))}/"
        val html = page.getString("html").toByteArray()
        CookieManager.getInstance().setAcceptCookie(false)
        val view = WebView(this)
        view.settings.apply {
            blockNetworkLoads = true
            javaScriptEnabled = true
            domStorageEnabled = true // a page keeps its own ticks and scores
            javaScriptCanOpenWindowsAutomatically = false
            allowFileAccess = false
            allowContentAccess = false
            safeBrowsingEnabled = false // it would ask Google about the page's address
            setGeolocationEnabled(false)
        }
        WebViewCompat.addDocumentStartJavaScript(view, SealedPage.GUARD, setOf("*"))
        WebViewCompat.addDocumentStartJavaScript(view, SealedPage.handOver(page.getString("data")), setOf("*"))
        view.webChromeClient = WebChromeClient() // alert() and confirm(); permission requests stay denied
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                if (request.isForMainFrame && request.url.toString() == address) {
                    WebResourceResponse(
                        "text/html",
                        "utf-8",
                        200,
                        "OK",
                        mapOf(
                            "Content-Security-Policy" to SealedPage.POLICY,
                            "X-DNS-Prefetch-Control" to "off",
                            "Referrer-Policy" to "no-referrer",
                            "Cache-Control" to "no-store",
                        ),
                        ByteArrayInputStream(html),
                    )
                } else {
                    WebResourceResponse("text/plain", "utf-8", 403, "Sealed", emptyMap(), ByteArrayInputStream(ByteArray(0)))
                }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                finish()
                return true
            }
        }
        web = view
        root.addView(view, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        view.loadUrl(address)
    }

    override fun onDestroy() {
        web?.destroy()
        web = null
        super.onDestroy()
    }
}

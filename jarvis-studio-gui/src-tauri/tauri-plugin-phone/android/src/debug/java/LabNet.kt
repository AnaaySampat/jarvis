package com.jarvis.phone

/**
 * Where a request really goes, in a debug build. In a lab build (JARVIS_LAB=1 when it was
 * made) https goes to the laptop's stand-in server, which plays the host named first in the
 * path; `wireUrl` in httpClient.ts is the same rule for the WebView. Called at the connection
 * itself, after every check on the address, so those still judge the real one.
 *
 * The release build has its own LabNet, in src/release, which can't do this.
 */
object LabNet {
    fun url(url: String): String = rewrite(url, BuildConfig.LAB)

    internal fun rewrite(url: String, lab: Boolean): String =
        if (lab && url.startsWith(HTTPS, ignoreCase = true)) SERVER + url.substring(HTTPS.length) else url

    private const val HTTPS = "https://"
    private const val SERVER = "http://127.0.0.1:8787/"
}

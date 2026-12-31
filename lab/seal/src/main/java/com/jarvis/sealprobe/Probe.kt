package com.jarvis.sealprobe

import android.app.Activity
import android.os.Bundle
import com.jarvis.phone.SealedPage

/** Test-only launcher. Only two bundled fixtures can be opened. */
class Probe : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val name = if (intent.getStringExtra("page") == "other.html") "other.html" else "probe.html"
        val html = assets.open(name).bufferedReader().use { it.readText() }
        if (intent.getStringExtra("how") == "sealed") {
            val id = name.substringBefore(".")
            val ok = SealedPage.open(this, id, "Seal probe", html, "{\"secret\":\"Vectors 7:30\"}")
            android.util.Log.i("SealProbe", "opened=$ok")
            return finish()
        }
        finish()
    }
}

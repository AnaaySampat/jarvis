package com.jarvis.phone

import android.app.Activity
import android.graphics.Color
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/** The bar over a page JARVIS made, its name and a ✕; the page goes under it. */
internal fun pageFrame(activity: Activity, title: String, onClose: () -> Unit): LinearLayout {
    val dp = { v: Float ->
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, activity.resources.displayMetrics).toInt()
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
        setOnClickListener { onClose() }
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
    }
    // Edge-to-edge (Android 15+) would put the bar under the status bar.
    ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
        v.setPadding(0, bars.top, 0, bars.bottom)
        insets
    }
    return root
}

package com.jarvis.phone

import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.view.inputmethod.InputMethodManager
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject

/**
 * Records the user doing a task once, so it can become a typed workflow
 * (`core/src/memory/demonstration.rs` compiles the recording; WorkflowRunner replays it).
 *
 * WHAT IT KEEPS. Only stable anchors: the resource id and content description of each
 * control the user acted on, and of the controls on screen at that moment (for
 * postconditions). A description is kept only when it reads like a control's name (short,
 * no digits, not something the user typed), like OperatorTrace's. Never visible text,
 * never what was typed, never coordinates, and nothing at all from password fields beyond
 * the fact that one was used (so the compile step can refuse it). The recording lives in
 * memory until JS takes it; nothing is written to disk here.
 *
 * WHAT IT HOLDS WHILE RECORDING, AND DROPS. What each field holds and the words on the
 * screen the user last saw stay in memory only while recording, so a tapped row can be
 * named by the value it showed ([DemoMatching.textRef]: "the row that says what step 2
 * typed"). Only which value matched goes into the recording; finish and cancel forget the
 * words.
 *
 * WHO CAN START IT. Only the `demonstration start` command, which the Memory view's
 * Record button calls. It is not a model tool, and no remote path (PC link, WhatsApp,
 * wake word) reaches it. A red "Recording · Finish" pill stays on screen the whole time,
 * and recording ends by itself after [MAX_MS] or [MAX_EVENTS].
 *
 * Events arrive on the main thread from JarvisAccessibilityService.onAccessibilityEvent.
 */
internal object DemoRecorder {
    private const val TAG = "JarvisDemo"
    private const val MAX_EVENTS = 40
    private const val MAX_MS = 5 * 60_000L
    private const val MAX_ANCHORS = 120
    /** A list that moves right after a tap was moved by the app, not by a finger. */
    // A tap that switches a tab or page scrolls its pager for a while afterwards (the
    // emulator's Clock: well past 800 ms once the tap's own snapshot was counted).
    private const val SCROLL_AFTER_ACTION_MS = 1500L

    @Volatile var active = false
        private set
    private var pkg = ""
    private var label = ""
    private var versionCode = 0L
    private var startedAt = 0L
    private var lastActionAt = 0L
    /** How many steps there were when a text field last took the focus; -1 before one has. */
    private var fieldFocusedAt = -1
    private var keyboardUp = false
    private var truncated = false
    private val events = ArrayList<JSONObject>()
    private var finished: JSONObject? = null
    private var pill: TextView? = null
    private var imePackages: Set<String> = emptySet()
    private val main = Handler(Looper.getMainLooper())
    private val timeLimit = Runnable { if (active) { truncated = true; finish() } }

    // The screen a step acts on is the one the user saw, taken once the previous step
    // settled. An event's own moment is too late: TYPE_VIEW_CLICKED arrives after the
    // click has run, so Stopwatch's "Start" was once recorded as Timer's result.
    private const val SETTLE_MS = 1000L
    /** A first look, for someone who does the next step before the screen has settled. */
    private const val QUICK_LOOK_MS = 400L

    /** The screen as it was at [at]: its anchors, and its words for [DemoMatching] (memory
     *  only, never recorded). */
    private class Look(val at: Long, val anchors: JSONArray, val nodes: List<DemoNode>)
    private val nothing = Look(0L, JSONArray(), emptyList())
    private var look = nothing
    private var lookBefore = nothing
    /** What each typing step left in its field, by key, with its event index. Memory only. */
    private val typed = ArrayList<Pair<String, Int>>()
    private val settle = object : Runnable {
        override fun run() {
            val service = JarvisAccessibilityService.instance ?: return
            if (!active) return
            val nodes = appNodes(service)
            if (nodes.isNotEmpty()) {
                lookBefore = look
                look = Look(SystemClock.uptimeMillis(), anchors(nodes), nodes.map(::demoNode))
            }
            // Until the first step the app is still opening, for as long as that takes. One look
            // at 2 s missed the screen a user tapped at 1.7 s (Clock, live 2026-12-23).
            if (events.isEmpty()) main.postDelayed(this, QUICK_LOOK_MS)
        }
    }
    private val quickLook = Runnable { settle.run() }

    private fun typedKeys(): Set<String> = typed.map { it.first }.toSet()

    private fun forgetWords() {
        typed.clear()
        look = nothing
        lookBefore = nothing
    }

    /** Starts recording [packageName], opened fresh. Returns null, or why it can't start. */
    fun start(context: Context, packageName: String): String? {
        val service = JarvisAccessibilityService.instance
            ?: return "The JARVIS accessibility service isn't enabled."
        if (active) return "Already recording."
        if (NativeOperator.isRunning() || WorkflowRunner.isRunning()) return "A phone task is running; wait for it to finish."
        if (packageName == context.packageName) return "Pick another app; JARVIS can't record itself."
        val pm = context.packageManager
        val info = try {
            pm.getPackageInfo(packageName, 0)
        } catch (_: PackageManager.NameNotFoundException) {
            return "That app isn't installed."
        }
        pkg = packageName
        label = info.applicationInfo?.loadLabel(pm)?.toString().orEmpty()
        versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
        imePackages = try {
            (context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager)
                .enabledInputMethodList.map { it.packageName }.toSet()
        } catch (_: Exception) {
            emptySet()
        }
        events.clear()
        finished = null
        truncated = false
        startedAt = SystemClock.elapsedRealtime()
        lastActionAt = 0L
        fieldFocusedAt = -1
        keyboardUp = false
        forgetWords()
        active = true
        main.post {
            // Fresh, like the replay will: the demonstration starts where a replay starts.
            if (!launchApp(context, packageName, fresh = true)) {
                active = false
                Log.w(TAG, "couldn't open $packageName")
                return@post
            }
            showPill(service)
            main.postDelayed(timeLimit, MAX_MS)
            main.postDelayed(settle, QUICK_LOOK_MS)   // the freshly opened app's first screen
        }
        Log.i(TAG, "recording $packageName")
        return null
    }

    /** Ends the recording and keeps it for JS ([take]); brings JARVIS back. */
    fun finish() {
        if (!active) return
        active = false
        main.removeCallbacks(timeLimit)
        main.removeCallbacks(settle)
        main.removeCallbacks(quickLook)
        val service = JarvisAccessibilityService.instance
        val end = service?.let { anchors(appNodes(it)) } ?: JSONArray()
        // A screen taken before the user typed a name may show it as a description.
        val keys = typedKeys()
        for (e in events) {
            e.optJSONArray("before")?.let { e.put("before", scrub(it, keys)) }
            val t = e.optJSONObject("target")
            if (t != null && wordsKey(t.optString("contentDescription")) in keys) e.put("target", JSONObject.NULL)
        }
        finished = JSONObject()
            .put("package", pkg)
            .put("appLabel", label)
            .put("versionCode", versionCode)
            .put("events", JSONArray(events))
            .put("end", scrub(end, keys))
            .put("truncated", truncated)
        events.clear()
        forgetWords()
        hidePill()
        Log.i(TAG, "recording finished: ${finished?.optJSONArray("events")?.length()} events")
        service?.let { s ->
            s.packageManager.getLaunchIntentForPackage(s.packageName)?.let { intent ->
                intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK or android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP)
                try { s.startActivity(intent) } catch (e: RuntimeException) { Log.w(TAG, "couldn't return: ${e.message}") }
            }
        }
    }

    fun cancel() {
        active = false
        main.removeCallbacks(timeLimit)
        main.removeCallbacks(settle)
        main.removeCallbacks(quickLook)
        events.clear()
        forgetWords()
        finished = null
        main.post { hidePill() }
    }

    fun status(): JSONObject = JSONObject()
        .put("ok", true)
        .put("recording", active)
        .put("package", pkg)
        .put("appLabel", label)
        .put("steps", events.size)
        .put("finished", finished != null)

    /** Hands the finished recording to JS once, then forgets it. */
    fun take(): JSONObject {
        val out = finished ?: return JSONObject().put("ok", false).put("summary", "No finished recording.")
        finished = null
        return JSONObject().put("ok", true).put("recording", out)
    }

    fun onEvent(service: JarvisAccessibilityService, event: AccessibilityEvent) {
        if (!active) return
        // The keyboard coming or going moves the page too, and its Done key sends no click.
        if (event.eventType == AccessibilityEvent.TYPE_WINDOWS_CHANGED) {
            val up = try {
                service.windows.any { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
            } catch (_: Exception) {
                keyboardUp
            }
            if (up != keyboardUp) {
                keyboardUp = up
                lastActionAt = maxOf(lastActionAt, event.eventTime)
            }
            return
        }
        val eventPkg = event.packageName?.toString().orEmpty()
        if (eventPkg.isEmpty() || eventPkg == service.packageName || eventPkg in imePackages || eventPkg == "com.android.systemui") return
        // A first tap in a text field only focuses it: no click arrives. The keyboard then
        // scrolls the page to keep the field in view, which was recorded as the user's own
        // scroll (Clock, live 2026-12-23).
        if (event.eventType == AccessibilityEvent.TYPE_VIEW_FOCUSED) {
            if (event.source?.isEditable == true) {
                lastActionAt = maxOf(lastActionAt, event.eventTime)
                fieldFocusedAt = events.size
            }
            return
        }
        val kind = when (event.eventType) {
            AccessibilityEvent.TYPE_VIEW_CLICKED -> "tap"
            AccessibilityEvent.TYPE_VIEW_LONG_CLICKED -> "long_press"
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> "set_text"
            AccessibilityEvent.TYPE_VIEW_SCROLLED -> "scroll"
            else -> return
        }
        // When it happened, not when it reached us: this handler's own snapshots delay the next event.
        val now = event.eventTime
        var direction = ""
        if (kind == "scroll") {
            if (now - lastActionAt < SCROLL_AFTER_ACTION_MS || Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
            direction = when {
                event.scrollDeltaY > 0 -> "down"
                event.scrollDeltaY < 0 -> "up"
                event.scrollDeltaX > 0 -> "right"
                event.scrollDeltaX < 0 -> "left"
                else -> return
            }
        }
        // First: a click arrives after it ran, and the control may be going away.
        val source = event.source
        val password = source?.isPassword == true || event.isPassword
        val keys = typedKeys()
        val tap = kind == "tap" || kind == "long_press"
        // A look taken after the step ran already shows its result: use the one before it.
        val seenScreen = if (look.at <= now) look else lookBefore
        // The control's own anchor; or, when it was gone before its click arrived (a row that
        // opened another screen, Send swapping back to the mic), the click's description.
        val target = source?.let { anchorOf(it, keys) }
            ?: if (tap) {
                DemoMatching.anchorFromEvent(event.contentDescription?.toString().orEmpty(), seenScreen.nodes, keys)
                    ?.let { JSONObject().put("resourceId", it.first).put("contentDescription", it.second) }
            } else null
        val value = if (kind == "set_text" && !password) wordsKey(event.text.joinToString(" ")) else ""
        val last = events.lastOrNull()
        val lastTarget = last?.optJSONObject("target")
        // Typing sends an event per keystroke; one field is one step. (The last target
        // carries its count, so compare the anchor fields themselves.)
        if (last != null && last.optString("kind") == kind && (kind == "set_text" || kind == "scroll") &&
            sameAnchor(lastTarget, target) && last.optString("direction") == direction
        ) {
            if (kind == "set_text") {
                remember(events.size - 1, value)
                lastActionAt = now   // each letter can nudge the page, not only the first
            }
            return
        }
        // Android holds back quick keystrokes, so the nudge the first letter gives the page may
        // arrive before the letter does.
        if (kind == "set_text" && DemoMatching.scrolledByTyping(last?.optString("kind"), events.size - 1, fieldFocusedAt)) {
            events.removeAt(events.size - 1)
            Log.i(TAG, "dropped a scroll the keyboard made")
        }
        if (kind != "scroll") lastActionAt = now
        if (events.size >= MAX_EVENTS) {
            truncated = true
            finish()
            return
        }
        // A step taken before the last one settled keeps the last look: older, so less looks
        // new, but never the effect of this step.
        main.removeCallbacks(settle)
        main.removeCallbacks(quickLook)
        val before = seenScreen.anchors
        main.postDelayed(quickLook, QUICK_LOOK_MS)
        main.postDelayed(settle, SETTLE_MS)
        if (target != null && kind == "set_text") {
            // Only what can be typed into counts, as in the replay.
            val id = target.optString("resourceId")
            val desc = target.optString("contentDescription")
            target.put(
                "count",
                DemoMatching.count(seenScreen.nodes, id, desc, typing = true).takeIf { it > 0 }
                    ?: DemoMatching.count(screenNodes(service), id, desc, typing = true),
            )
        } else if (target != null) {
            val seen = (0 until before.length()).map { before.getJSONObject(it) }.firstOrNull {
                it.optString("resourceId") == target.optString("resourceId") &&
                    it.optString("contentDescription") == target.optString("contentDescription")
            }
            target.put("count", seen?.optInt("count") ?: countMatching(service, target))
        }
        // A row that no anchor names alone (every row shares one id, or it was gone): the
        // row that showed a value the user typed. Only which value is kept.
        val textRef = if (tap && !password && (target == null || target.optInt("count") != 1)) {
            val clicked = event.text.map { it.toString() } +
                listOfNotNull(event.contentDescription?.toString()) +
                (source?.let(::wordsInside) ?: emptyList())
            DemoMatching.textRef(clicked, typed, listOf(seenScreen.nodes, screenNodes(service)), pkg)
        } else null
        val at = events.size
        events += JSONObject()
            .put("kind", kind)
            .put("package", eventPkg)
            .put("target", target ?: JSONObject.NULL)
            .put("password", password)
            .put("direction", direction)
            .put("before", before)
            .also { o -> textRef?.let { o.put("textRef", it) } }
        if (kind == "set_text") remember(at, value)
        updatePill()
    }

    /** What typing step [at] left in its field (the latest keystroke's), in memory only. */
    private fun remember(at: Int, key: String) {
        typed.removeAll { it.second == at }
        if (key.isNotEmpty()) typed += key to at
    }

    private fun sameAnchor(a: JSONObject?, b: JSONObject?): Boolean =
        if (a == null || b == null) a == null && b == null
        else a.optString("resourceId") == b.optString("resourceId") &&
            a.optString("contentDescription") == b.optString("contentDescription")

    /** [anchors] without any whose description equals something the user typed. */
    private fun scrub(list: JSONArray, keys: Set<String>): JSONArray {
        if (keys.isEmpty()) return list
        val out = JSONArray()
        for (i in 0 until list.length()) {
            val a = list.optJSONObject(i) ?: continue
            if (wordsKey(a.optString("contentDescription")) !in keys) out.put(a)
        }
        return out
    }

    /** The words of [node] and its children within two levels (a row's name), for
     *  [DemoMatching.textRef]. Compared in memory, never recorded. */
    private fun wordsInside(node: AccessibilityNodeInfo): List<String> {
        val out = ArrayList<String>()
        fun add(n: AccessibilityNodeInfo) {
            if (n.isPassword || n.isEditable) return
            n.text?.toString()?.let(out::add)
            n.contentDescription?.toString()?.let(out::add)
        }
        add(node)
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            add(child)
            for (j in 0 until child.childCount) child.getChild(j)?.let(::add)
        }
        return out
    }

    /** The recorded app's controls with their words, for [DemoMatching]. Memory only. */
    private fun screenNodes(service: JarvisAccessibilityService): List<DemoNode> =
        appNodes(service).map(::demoNode)

    private fun demoNode(n: JarvisAccessibilityService.NodeRef) = DemoNode(n.id, n.description, n.text, n.editable, n.password)

    /** The node's own stable anchor, or (for an icon button whose label sits on a child
     *  image) the first descendant's within two levels. Text is never an anchor. */
    private fun anchorOf(node: AccessibilityNodeInfo, typedKeys: Set<String>): JSONObject? {
        fun own(n: AccessibilityNodeInfo): JSONObject? {
            if (n.isPassword) return null
            val id = n.viewIdResourceName.orEmpty()
            val desc = DemoMatching.keptDescription(n.contentDescription?.toString().orEmpty(), typedKeys)
            return if (id.isEmpty() && desc.isEmpty()) null
            else JSONObject().put("resourceId", id).put("contentDescription", desc.take(128))
        }
        own(node)?.let { return it }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            own(child)?.let { return it }
            for (j in 0 until child.childCount) child.getChild(j)?.let(::own)?.let { return it }
        }
        return null
    }

    /** Nodes in the recorded app's own windows (not the status bar, keyboard or JARVIS). */
    private fun appNodes(service: JarvisAccessibilityService): List<JarvisAccessibilityService.NodeRef> {
        val snap = service.snapshot()
        val appWindows = try {
            service.windows.filter { it.root?.packageName?.toString() == pkg }.map { it.id }.toSet()
        } catch (_: Exception) {
            emptySet()
        }
        return snap.nodes.filter { it.windowId in appWindows || (appWindows.isEmpty() && snap.app == pkg) }
    }

    /** How many on-screen controls a selector with these fields would match (the replay's rule). */
    private fun countMatching(service: JarvisAccessibilityService, anchor: JSONObject): Int {
        val id = anchor.optString("resourceId")
        val desc = anchor.optString("contentDescription")
        return appNodes(service).count { (id.isEmpty() || it.id == id) && (desc.isEmpty() || it.description.trim() == desc) }
    }

    private fun anchors(nodes: List<JarvisAccessibilityService.NodeRef>): JSONArray {
        val out = JSONArray()
        val seen = HashSet<Pair<String, String>>()
        val keys = typedKeys()
        for (n in nodes) {
            if (out.length() >= MAX_ANCHORS) break
            if (n.password) continue
            val key = n.id to DemoMatching.keptDescription(n.description, keys)
            if ((key.first.isEmpty() && key.second.isEmpty()) || !seen.add(key)) continue
            val count = nodes.count {
                (key.first.isEmpty() || it.id == key.first) && (key.second.isEmpty() || it.description.trim() == key.second)
            }
            out.put(JSONObject().put("resourceId", key.first).put("contentDescription", key.second).put("count", count))
        }
        return out
    }

    // ── The always-visible recording pill ──

    /** It sits in the status bar's strip, over the clock: just below, it covered the
     *  toolbar button the task needed (the messenger's Search, in the lab 2026-12-21). */
    private fun showPill(service: JarvisAccessibilityService) {
        if (pill != null) return
        try {
            val dp = { v: Int -> TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), service.resources.displayMetrics).toInt() }
            val barId = service.resources.getIdentifier("status_bar_height", "dimen", "android")
            val bar = maxOf(dp(24), if (barId == 0) 0 else service.resources.getDimensionPixelSize(barId))
            val view = TextView(service).apply {
                text = "● Recording · Finish"
                setTextColor(Color.WHITE)
                textSize = 12f
                includeFontPadding = false
                gravity = Gravity.CENTER
                setPadding(dp(12), 0, dp(12), 0)
                background = GradientDrawable().apply {
                    cornerRadius = bar / 2f
                    setColor(Color.parseColor("#E5384D"))
                }
                contentDescription = "Finish recording"
                setOnClickListener { finish() }
            }
            val params = WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                bar,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT,
            ).apply {
                // The start side: a camera hole is usually in the middle, the battery at the end.
                gravity = Gravity.TOP or Gravity.START
                x = dp(20)
                // Without these Android moves the window below the bar and the camera hole.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    fitInsetsTypes = 0
                    layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                }
            }
            (service.getSystemService(Context.WINDOW_SERVICE) as WindowManager).addView(view, params)
            pill = view
        } catch (e: Exception) {
            Log.w(TAG, "recording pill failed: ${e.message}")
        }
    }

    private fun updatePill() {
        pill?.text = "● Recording · ${events.size} step${if (events.size == 1) "" else "s"} · Finish"
    }

    private fun hidePill() {
        val view = pill ?: return
        pill = null
        try {
            (view.context.getSystemService(Context.WINDOW_SERVICE) as WindowManager).removeView(view)
        } catch (_: Exception) {}
    }
}

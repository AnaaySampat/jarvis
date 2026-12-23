package com.jarvis.phone

import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

/**
 * The forward operator trace (MASTERPLAN F6): what the operator did on a phone task, kept
 * at the moment it did it, so a task the checker passed can become a playbook (Memory ▸
 * Playbooks ▸ Learn from my phone tasks).
 *
 * The task journal can't be mined for this: it keeps each step as a line of words, with
 * element indices that renumber on every screen. A trace keeps, for every action that
 * worked, what `DemoRecorder.kt` keeps for a demonstration, in the same shape
 * (`core/src/memory/demonstration.rs` compiles both):
 *   • the kind of action, and the app it happened in,
 *   • the control acted on, by its resource id and content description only,
 *   • the ids and descriptions on screen when it happened (and at the end), with how many
 *     controls carried each (the replay's own matching rule),
 *   • the risk the operator's policy gave the step (a step that needed the user's OK is
 *     never learned),
 *   • whether the field was a password field (never what was in it).
 *
 * Never kept: typed text, the words on screen, anything from a password field, coordinates.
 * A description is kept only when it reads like a control's name (short, no digits, not
 * something the task typed), because apps put message previews, names and times into
 * descriptions too. Where a tapped row's words equalled a value the task typed earlier or
 * a phrase of its goal, the trace says only that (`textRef`: which value, and the id of
 * the view that showed it), which compiles to "the row whose text equals {parameter}".
 *
 * Android-free (pure Kotlin) like OperatorCore, so it is unit-tested on the JVM
 * (OperatorTraceTest). [TracingDevice] feeds it; OperatorTraceStore.kt keeps finished
 * traces on the phone when the user has turned learning on.
 */
class OperatorTrace(goal: String, private val selfPackage: String = "") {
    /** The operator policy's verdict for the step about to run (OperatorOptions.onPolicy). */
    @Volatile var risk: String = ""

    private val goalKey = wordsKey(goal)
    private val events = mutableListOf<Raw>()
    private val observations = ArrayDeque<OpObservation>()
    /** Typed values this run, by key, with the event that typed them. Memory only. */
    private val typed = mutableListOf<Pair<String, Int>>()
    /** Words of the goal a tapped row matched, by event. Memory only, like [typed]. */
    private val goalRefs = mutableMapOf<Int, String>()
    private var truncated = false

    private class Raw(
        val kind: String,
        var pkg: String,
        val node: OpNode?,
        val obs: OpObservation?,
        val risk: String,
        val direction: String = "",
        val password: Boolean = false,
        val textRef: JSONObject? = null,
    )

    val size: Int get() = events.size

    /** Every observation the operator made. The last one is the end screen. */
    @Synchronized
    fun seen(obs: OpObservation) {
        if (!obs.ready || obs.app.isEmpty()) return
        observations.addLast(obs)
        while (observations.size > KEEP_OBSERVATIONS) observations.removeFirst()
        // A launch's package is the app that came up, not the name the model gave.
        events.lastOrNull()?.takeIf { it.kind == "open_app" && it.pkg.isEmpty() && obs.app != selfPackage }
            ?.let { it.pkg = obs.app }
    }

    /** The observation an action's target was taken from. */
    private fun obsFor(target: OpTarget?): OpObservation? = when {
        target == null -> observations.lastOrNull()
        target.generation == -1L -> observations.lastOrNull { it.app == target.expectedApp }
        else -> observations.lastOrNull { it.generation == target.generation }
            ?: observations.lastOrNull { it.app == target.expectedApp }
    }

    private fun nodeFor(target: OpTarget, obs: OpObservation?): OpNode? =
        obs?.nodes?.firstOrNull { it.index == target.index && (target.selector.isEmpty() || it.selector == target.selector) }

    @Synchronized
    fun opened() = add(Raw("open_app", "", null, null, risk))

    /** An action on a control that worked. [text] is what set_text/type put in it. */
    @Synchronized
    fun acted(kind: String, target: OpTarget, text: String? = null) {
        val obs = obsFor(target)
        if (obs != null && obs.app == selfPackage) return
        val node = nodeFor(target, obs)
        val k = when {
            kind == "type" -> if (node == null || node.text.isNotEmpty()) "type_more" else "set_text"
            else -> kind
        }
        val found = if (k in setOf("tap", "long_press") && node != null && obs != null) textRef(node, obs) else null
        val ref = found?.first
        val at = events.size
        if (ref?.optString("source") == "goal" && events.size < MAX_EVENTS) goalRefs[at] = found.second
        add(Raw(k, obs?.app ?: target.expectedApp, node, obs, risk, password = node?.password == true, textRef = ref))
        if (k == "set_text" && text != null && node?.password != true) {
            val key = wordsKey(text)
            if (key.isNotEmpty()) typed += key to at
        }
    }

    /** A global action: scroll, back, home, a point or a drag, the quick-settings panel. */
    @Synchronized
    fun global(kind: String, direction: String = "") {
        val obs = observations.lastOrNull()
        if (obs != null && obs.app == selfPackage) return
        // The replay finds the list it scrolls before scrolling: the biggest scrollable
        // control the app named.
        val node = if (kind == "scroll" && obs != null) {
            obs.nodes.filter { it.scrollable && anchorOf(it, obs) != null }
                .maxByOrNull { it.bounds.w.toLong() * it.bounds.h }
        } else null
        add(Raw(kind, obs?.app.orEmpty(), node, obs, risk, direction = direction))
    }

    private fun add(raw: Raw) {
        if (events.size >= MAX_EVENTS) {
            truncated = true
            return
        }
        events += raw
    }

    /** The tapped row's words equal a value the task typed, or a phrase of its goal. */
    private fun textRef(node: OpNode, obs: OpObservation): Pair<JSONObject, String>? {
        val candidates = (listOf(node) + labelsInside(node, obs)).filter {
            !it.editable && !it.password && it.id.isNotEmpty() && ownId(it.id, obs.app)
        }
        for (c in candidates) {
            for (key in listOf(wordsKey(c.text), wordsKey(c.description)).filter { it.isNotEmpty() }.distinct()) {
                val count = obs.nodes.count { n -> n.id == c.id && textMatches(n, key) }
                val typedAt = typed.lastOrNull { it.first == key }?.second
                if (typedAt != null) {
                    return JSONObject().put("source", "typed").put("event", typedAt).put("resourceId", c.id).put("count", count) to key
                }
                if (key.length >= 2 && key.any(Char::isLetter) && " $goalKey ".contains(" $key ")) {
                    return JSONObject().put("source", "goal").put("resourceId", c.id).put("count", count) to key
                }
            }
        }
        return null
    }

    /** The trace as a recording (`demonstration.rs` `Recording`), or null when nothing
     *  happened in an app. [end] defaults to the last observation the operator made. */
    @Synchronized
    fun finish(end: OpObservation? = observations.lastOrNull()): JSONObject? {
        // Every event stays, in order: a text reference points at a typing step by index.
        val kept = events
        val pkg = kept.firstOrNull { it.kind != "open_app" }?.pkg?.ifEmpty { null }
            ?: kept.firstOrNull()?.pkg?.ifEmpty { null }
            ?: return null
        if (pkg == selfPackage) return null
        val typedKeys = typed.map { it.first }.toSet()
        val out = JSONArray()
        var anchors = 0
        for (e in kept) {
            val before = e.obs?.let { anchorList(it, e.node?.windowId ?: it.windowId, typedKeys, MAX_ANCHORS - anchors) } ?: JSONArray()
            anchors += before.length()
            val o = JSONObject()
                .put("kind", e.kind)
                .put("package", e.pkg)
                .put("password", e.password)
                .put("direction", e.direction)
                .put("risk", e.risk)
                .put("before", before)
            e.node?.let { n -> e.obs?.let { obs -> anchorOf(n, obs, typedKeys, typing = e.kind == "set_text")?.let { o.put("target", it) } } }
            e.textRef?.let { o.put("textRef", it) }
            out.put(o)
        }
        val endList = end?.takeIf { it.app == pkg }
            ?.let { anchorList(it, it.windowId, typedKeys, maxOf(0, MAX_ANCHORS - anchors)) } ?: JSONArray()
        return JSONObject()
            .put("source", "trace")
            .put("package", pkg)
            .put("events", out)
            .put("end", endList)
            .put("truncated", truncated)
            .put("goalSlots", goalSlots())
    }

    /**
     * Where each value sits in the goal's words (App Atlas, `demonstration.rs` GoalSlot):
     * a typed value, or a goal phrase a tapped row matched, by word positions (`to`
     * exclusive). Positions only, never the words; a value found twice, or not at all,
     * has no slot, and then the skill gets no request template.
     */
    private fun goalSlots(): JSONArray {
        val words = goalKey.split(" ").filter { it.isNotEmpty() }
        val out = JSONArray()
        val taken = mutableSetOf<Int>()
        fun place(source: String, event: Int, key: String) {
            val k = key.split(" ").filter { it.isNotEmpty() }
            if (k.isEmpty()) return
            val at = (0..words.size - k.size).filter { words.subList(it, it + k.size) == k }
            if (at.size != 1) return
            val span = at[0] until at[0] + k.size
            if (span.any { it in taken }) return
            taken += span
            out.put(JSONObject().put("source", source).put("event", event).put("from", span.first).put("to", span.last + 1))
        }
        for ((key, event) in typed.reversed().distinctBy { it.first }) place("typed", event, key)
        for ((event, key) in goalRefs.toSortedMap()) place("goal", event, key)
        return out
    }

    // ── Anchors: the same as DemoRecorder.kt's, with descriptions vetted ──

    /** A description worth keeping: a control's name, not content (see the class doc). */
    private fun keptDescription(desc: String, typedKeys: Set<String>): String {
        val d = desc.trim()
        if (d.isEmpty() || d.length > MAX_DESCRIPTION || d.any { it.isDigit() || it == '\n' }) return ""
        if (d.split(Regex("\\s+")).size > MAX_DESCRIPTION_WORDS) return ""
        if (wordsKey(d) in typedKeys) return ""
        return d
    }

    private fun anchor(n: OpNode, obs: OpObservation, typedKeys: Set<String>): Pair<String, String>? {
        if (n.password) return null
        val id = n.id.takeIf { ownId(it, obs.app) }.orEmpty()
        val desc = keptDescription(n.description, typedKeys)
        return if (id.isEmpty() && desc.isEmpty()) null else id to desc
    }

    /** The replay's rule: every named field must match ([WfSelector.matches]). */
    private fun count(obs: OpObservation, a: Pair<String, String>, typing: Boolean): Int {
        val named = obs.nodes.filter { (a.first.isEmpty() || it.id == a.first) && (a.second.isEmpty() || it.description == a.second) }
        return (if (typing) DemoMatching.typable(named, OpNode::editable) else named).size
    }

    private fun json(a: Pair<String, String>, obs: OpObservation, typing: Boolean = false) =
        JSONObject().put("resourceId", a.first).put("contentDescription", a.second).put("count", count(obs, a, typing))

    /** The node's own anchor, or (an icon button whose label is on a child) the first
     *  descendant's within two levels, like DemoRecorder. Text is never an anchor. */
    internal fun anchorOf(n: OpNode, obs: OpObservation, typedKeys: Set<String> = emptySet(), typing: Boolean = false): JSONObject? {
        anchor(n, obs, typedKeys)?.let { return json(it, obs, typing) }
        if (n.path.isEmpty()) return null
        val depth = n.path.count { it == '.' }
        return obs.nodes.asSequence()
            .filter { it.path.startsWith(n.path + ".") && it.path.count { c -> c == '.' } - depth <= 2 }
            .mapNotNull { anchor(it, obs, typedKeys) }
            .firstOrNull()
            ?.let { json(it, obs) }
    }

    /** The anchors in the window acted in (not the status bar or keyboard), once each. */
    private fun anchorList(obs: OpObservation, windowId: Int, typedKeys: Set<String>, room: Int): JSONArray {
        val out = JSONArray()
        val seen = HashSet<Pair<String, String>>()
        for (n in obs.nodes) {
            if (out.length() >= minOf(room, MAX_ANCHORS_PER_SCREEN)) break
            if (windowId != -1 && n.windowId != -1 && n.windowId != windowId) continue
            val a = anchor(n, obs, typedKeys) ?: continue
            if (seen.add(a)) out.put(json(a, obs))
        }
        return out
    }

    companion object {
        const val MAX_EVENTS = 40
        const val MAX_ANCHORS = 600
        const val MAX_ANCHORS_PER_SCREEN = 60
        const val MAX_DESCRIPTION = 40
        const val MAX_DESCRIPTION_WORDS = 5
        private const val KEEP_OBSERVATIONS = 6

        /** An id the app (or Android's own widgets) gave the view: the replay can rely on it. */
        fun ownId(id: String, app: String): Boolean =
            id.isNotEmpty() && (id.startsWith("$app:id/") || id.startsWith("android:id/") || !id.contains(":id/"))
    }
}

/** Words compared the way a person reads them: case, punctuation and spacing ignored, in
 *  any script, vowel signs included (normalizeText keeps only a–z and digits, which erases Hindi or Tamil names). */
internal fun wordsKey(s: String): String =
    s.lowercase(Locale.ROOT).replace(Regex("[^\\p{L}\\p{M}\\p{N}]+"), " ").trim()

/** A view whose words equal [key]: what "the row whose text equals {parameter}" matches. */
internal fun textMatches(n: OpNode, key: String): Boolean =
    key.isNotEmpty() && !n.editable && !n.password && (wordsKey(n.text) == key || wordsKey(n.description) == key)

/**
 * The operator's device, recording into [trace] every action that worked. Observations
 * pass through untouched; nothing is recorded for an action the device refused.
 */
class TracingDevice(private val inner: OperatorDevice, private val trace: OperatorTrace) : OperatorDevice by inner {
    override suspend fun observe(): OpObservation = inner.observe().also(trace::seen)

    private inline fun OpResult.kept(record: () -> Unit): OpResult {
        if (ok) record()
        return this
    }

    override suspend fun openApp(name: String) = inner.openApp(name).kept { trace.opened() }
    override suspend fun tap(target: OpTarget) = inner.tap(target).kept { trace.acted("tap", target) }
    override suspend fun longPress(target: OpTarget) = inner.longPress(target).kept { trace.acted("long_press", target) }
    override suspend fun doubleTap(target: OpTarget) = inner.doubleTap(target).kept { trace.acted("double_tap", target) }
    override suspend fun setText(target: OpTarget, text: String) =
        inner.setText(target, text).kept { trace.acted("set_text", target, text) }
    override suspend fun typeText(target: OpTarget, text: String) =
        inner.typeText(target, text).kept { trace.acted("type", target, text) }
    override suspend fun pressEnter(target: OpTarget) = inner.pressEnter(target).kept { trace.acted("press_enter", target) }
    override suspend fun tapXY(x: Int, y: Int, generation: Long, expectedApp: String) =
        inner.tapXY(x, y, generation, expectedApp).kept { trace.global("tap_point") }
    override suspend fun drag(fromX: Int, fromY: Int, toX: Int, toY: Int, generation: Long, expectedApp: String) =
        inner.drag(fromX, fromY, toX, toY, generation, expectedApp).kept { trace.global("drag") }
    override suspend fun scroll(direction: String) = inner.scroll(direction).kept { trace.global("scroll", direction) }
    override suspend fun back() = inner.back().kept { trace.global("back") }
    override suspend fun home() = inner.home().kept { trace.global("home") }
    override suspend fun quickSettings() = inner.quickSettings().kept { trace.global("quick_settings") }
}

package com.jarvis.phone

import org.json.JSONObject

/** One control on a screen the user saw while recording, held in memory only. Its words
 *  are compared ([DemoMatching.textRef]) and never put into a recording. */
data class DemoNode(
    val id: String,
    val description: String,
    val text: String,
    val editable: Boolean,
    val password: Boolean,
)

/**
 * How DemoRecorder names what the user acted on when Android no longer has the control.
 *
 * A click reaches the recorder after it has run. When the tap closed the screen (a search
 * result opening a chat) or swapped the control out (WhatsApp's Send turning back into the
 * mic), `event.source` is already gone, so the step used to be "an unnamed control" and the
 * playbook could never be saved. Two things survive the click:
 *   • the event's own content description ("Send"), whose id the screen the user saw tells
 *     when one control there had it ([anchorFromEvent]);
 *   • the event's words, which for a list row equal a value the user typed a moment ago
 *     (the contact they searched for). That becomes the trace's "text reference", "the row
 *     whose text equals {that typed value}", so only which value matched is kept ([textRef]).
 *
 * Android-free, so it is unit-tested on the JVM (DemoMatchingTest).
 */
internal object DemoMatching {
    /** Whether step [index], the last before typing, is a scroll made while the field being
     *  typed into already had the focus: the keyboard's doing, or no use to a replay, which
     *  finds the field by its anchor. */
    fun scrolledByTyping(kind: String?, index: Int, fieldFocusedAt: Int): Boolean =
        kind == "scroll" && fieldFocusedAt in 0..index

    /** [matches] for a step that types into one: the text fields among them, if any. A label can
     *  share its field's id (Samsung Clock's alarm name, live 2026-12-23), and nothing can be
     *  typed into a label. */
    fun <T> typable(matches: List<T>, editable: (T) -> Boolean): List<T> =
        matches.filter(editable).ifEmpty { matches }

    const val MAX_DESCRIPTION = 40
    const val MAX_DESCRIPTION_WORDS = 5

    /** A description worth keeping as an anchor: a control's name, not content. Apps put
     *  names, message previews and times into descriptions too, so a long one, one with a
     *  digit, or one that equals something the user typed is dropped (OperatorTrace's rule). */
    fun keptDescription(desc: String, typedKeys: Set<String>): String {
        val d = desc.trim()
        if (d.isEmpty() || d.length > MAX_DESCRIPTION || d.any { it.isDigit() || it == '\n' }) return ""
        if (d.split(Regex("\\s+")).size > MAX_DESCRIPTION_WORDS) return ""
        if (wordsKey(d) in typedKeys) return ""
        return d
    }

    /** The anchor (id to description) of a clicked control that was gone when its click
     *  arrived, from the click's own [description] and the [screen] the user saw. The id is
     *  kept only when every control there with that description shared it. */
    fun anchorFromEvent(description: String, screen: List<DemoNode>, typedKeys: Set<String>): Pair<String, String>? {
        val desc = keptDescription(description, typedKeys)
        if (desc.isEmpty()) return null
        val ids = screen.filter { !it.password && it.description.trim() == desc }.map { it.id }.distinct()
        return ids.singleOrNull().orEmpty() to desc
    }

    /** How many controls on [screen] a selector with these fields would match (the replay's
     *  rule). [typing]: for a step that types, only text fields count, if there is one. */
    fun count(screen: List<DemoNode>, id: String, desc: String, typing: Boolean = false): Int {
        val matches = screen.filter { (id.isEmpty() || it.id == id) && (desc.isEmpty() || it.description.trim() == desc) }
        return (if (typing) typable(matches, DemoNode::editable) else matches).size
    }

    /**
     * The tapped row's words equal a value the user typed earlier in the recording: which
     * value, and the id of the view that showed it on the screen the user tapped
     * (`demonstration.rs` `TextRef`). [clicked] is the click event's words (a row's event
     * carries its children's); [typed] is each typing step's value by key, with its event
     * index, oldest first; [screens] are the screens to look on, the one the user saw first.
     * Without the click's own words, a value is trusted only where exactly one view shows it.
     */
    fun textRef(
        clicked: List<String>,
        typed: List<Pair<String, Int>>,
        screens: List<List<DemoNode>>,
        app: String,
    ): JSONObject? {
        val words = clicked.map(::wordsKey).filter { it.isNotEmpty() }.toSet()
        for ((key, at) in typed.asReversed()) {
            if (key.isEmpty() || (words.isNotEmpty() && key !in words)) continue
            for (screen in screens) {
                val showing = screen.filter {
                    !it.editable && !it.password && OperatorTrace.ownId(it.id, app) &&
                        (wordsKey(it.text) == key || wordsKey(it.description) == key)
                }
                if (showing.isEmpty() || (words.isEmpty() && showing.size != 1)) continue
                // Where several kinds of view show the words, the one fewest rows share.
                val (id, rows) = showing.groupBy { it.id }.entries.minByOrNull { it.value.size } ?: continue
                return JSONObject()
                    .put("source", "typed")
                    .put("event", at)
                    .put("resourceId", id)
                    .put("count", rows.size)
            }
        }
        return null
    }
}

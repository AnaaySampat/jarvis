package com.jarvis.phone

/**
 * A reply cut into pieces Android's TextToSpeech will take. `speak()` rejects a text
 * longer than `TextToSpeech.getMaxSpeechInputLength()` (4000 chars on most engines)
 * whole, without a word: a long reply was never spoken at all. PhonePlugin queues the
 * pieces as one reply.
 *
 * Each piece ends where a reader would pause anyway: after a sentence (Hindi's danda
 * included), else at a line break, a clause, a word; only a run with no space in it
 * longer than half of [max] (a long link) is cut mid-way, and never inside a surrogate
 * pair. A cut is looked for in the second half of the window, so no piece is a sliver.
 * Pure, for the JVM tests (SpeechChunksTest).
 */
internal fun speechChunks(text: String, max: Int): List<String> {
    val limit = max.coerceAtLeast(2)
    val out = mutableListOf<String>()
    var rest = text.trim()
    while (rest.length > limit) {
        val cut = cutPoint(rest, limit)
        rest.substring(0, cut).trim().takeIf { it.isNotEmpty() }?.let(out::add)
        rest = rest.substring(cut).trim()
    }
    if (rest.isNotEmpty()) out += rest
    return out
}

/** Sentence ends: the mark (and any closing quote or bracket), with a space after it;
 *  CJK marks need no space. */
private val SENTENCE_END = Regex("[.!?…।॥][\"'”’)\\]]*(?=\\s)|[。！？]")
private val CLAUSE_END = Regex("[,;:—–](?=\\s)")

/** Where the next piece of [s] (longer than [max]) ends: the last pause in the second
 *  half of its first [max] characters, best kind first. */
private fun cutPoint(s: String, max: Int): Int {
    // One past the window, so a mark at its very end can see the space after it.
    val window = s.substring(0, max + 1)
    val from = max / 2
    fun lastEnd(re: Regex) = re.findAll(window).map { it.range.last + 1 }.lastOrNull { it in from..max }
    fun lastAt(c: (Char) -> Boolean) = (max downTo from).firstOrNull { c(window[it]) }
    return lastEnd(SENTENCE_END)
        ?: lastAt { it == '\n' }
        ?: lastEnd(CLAUSE_END)
        ?: lastAt { it.isWhitespace() }
        ?: if (Character.isHighSurrogate(s[max - 1])) max - 1 else max
}

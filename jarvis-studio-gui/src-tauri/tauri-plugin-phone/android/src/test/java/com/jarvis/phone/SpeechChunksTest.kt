package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechChunksTest {
    /** Nothing lost or repeated: the same characters once the spaces are gone. */
    private fun squash(s: String) = s.replace(Regex("\\s+"), "")

    private fun assertWhole(text: String, pieces: List<String>, max: Int) {
        assertEquals(squash(text), squash(pieces.joinToString("")))
        pieces.forEach { assertTrue("piece of ${it.length} > $max", it.length <= max) }
        pieces.forEach { assertEquals(it.trim(), it) }
    }

    @Test
    fun aReplyWithinTheLimitIsOnePieceAsItIs() {
        assertEquals(listOf("Bromoacetic acid is BrCH2COOH."), speechChunks("  Bromoacetic acid is BrCH2COOH. ", 4000))
        val exact = "a".repeat(4000)
        assertEquals(listOf(exact), speechChunks(exact, 4000))
        assertEquals(emptyList<String>(), speechChunks("   ", 4000))
    }

    @Test
    fun aLongReplyIsCutAtTheEndsOfSentences() {
        val sentence = "An alpha-bromo acid has a bromine atom on the carbon next to the carboxyl group. "
        val text = sentence.repeat(120) // ~9,800 chars: three pieces under Android's 4000
        val pieces = speechChunks(text, 4000)
        assertEquals(3, pieces.size)
        assertWhole(text, pieces, 4000)
        pieces.forEach { assertTrue(it, it.endsWith("group.")) }
    }

    @Test
    fun aSentenceEndInsideQuotesOrBracketsKeepsItsCloser() {
        val text = "He said \"it reacts.\" Then it stops (as expected.) ".repeat(40)
        val pieces = speechChunks(text, 300)
        assertWhole(text, pieces, 300)
        pieces.dropLast(1).forEach { assertTrue(it, it.endsWith("\"") || it.endsWith(")")) }
    }

    @Test
    fun hindiSentencesEndAtTheDanda() {
        val text = "यह एक अम्ल है जिसमें ब्रोमीन होता है। ".repeat(60)
        val pieces = speechChunks(text, 500)
        assertWhole(text, pieces, 500)
        pieces.forEach { assertTrue(it, it.endsWith("।")) }
    }

    @Test
    fun withoutSentencesItCutsAtALineThenAClauseThenAWord() {
        val lines = (1..200).joinToString("\n") { "step $it heat the acid with bromine" }
        assertWhole(lines, speechChunks(lines, 1000), 1000)
        speechChunks(lines, 1000).forEach { assertTrue(it, it.endsWith("bromine")) }

        val clauses = (1..200).joinToString(", ") { "item $it of the list" }
        val byClause = speechChunks(clauses, 1000)
        assertWhole(clauses, byClause, 1000)
        byClause.dropLast(1).forEach { assertTrue(it, it.endsWith(",")) }

        val words = "bromine ".repeat(600)
        val byWord = speechChunks(words, 1000)
        assertWhole(words, byWord, 1000)
        byWord.forEach { assertTrue(it, it.endsWith("bromine")) }
    }

    @Test
    fun noPieceIsASliverWhenAPauseComesEarly() {
        // A sentence end 10 characters in, then nothing but words: cut at a word near the
        // limit, not at the early full stop.
        val text = "Bromine. " + "word ".repeat(400)
        val pieces = speechChunks(text, 1000)
        assertWhole(text, pieces, 1000)
        assertTrue(pieces.first().length > 500)
    }

    @Test
    fun aRunWithNoSpaceIsCutHardButNeverInsideASurrogatePair() {
        val link = "https://example.com/" + "x".repeat(5000)
        val pieces = speechChunks(link, 4000)
        assertEquals(listOf(4000, 1020), pieces.map { it.length })
        assertEquals(link, pieces.joinToString(""))

        val emoji = "😀".repeat(3000) // 6000 UTF-16 units; an odd limit lands mid-pair
        val parts = speechChunks(emoji, 3999)
        assertEquals(emoji, parts.joinToString(""))
        parts.forEach {
            assertTrue(it.length <= 3999)
            assertFalse(Character.isHighSurrogate(it.last()))
            assertFalse(Character.isLowSurrogate(it.first()))
        }
    }

    @Test
    fun aTinyLimitStillEnds() {
        val pieces = speechChunks("ab cd", 0)
        assertEquals(squash("ab cd"), squash(pieces.joinToString("")))
    }
}

package com.jarvis.phone

import com.jarvis.phone.DirectMatch.PhoneRow
import com.jarvis.phone.DirectMatch.Pick
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DirectMatchTest {

    private fun row(id: Long, name: String, number: String, primary: Boolean = false, mobile: Boolean = false) =
        PhoneRow(id, name, number, primary, mobile)

    @Test
    fun exactNameBeatsLongerMatches() {
        val rows = listOf(row(1, "Mom Office", "111"), row(2, "Mom", "222"), row(3, "Mommy Sharma", "333"))
        assertEquals(Pick.One("Mom", "222"), DirectMatch.pickContact("mom", rows))
    }

    @Test
    fun twoPeopleAtTheSameRankIsAQuestionNotAGuess() {
        val rows = listOf(row(1, "Rahul Mehta", "111"), row(2, "Rahul Shah", "222"))
        assertEquals(Pick.Ambiguous(listOf("Rahul Mehta", "Rahul Shah")), DirectMatch.pickContact("rahul", rows))
    }

    @Test
    fun oneContactWithSeveralNumbersPrefersPrimaryThenMobile() {
        val rows = listOf(row(1, "Dad", "home"), row(1, "Dad", "mob", mobile = true), row(1, "Dad", "pri", primary = true))
        assertEquals(Pick.One("Dad", "pri"), DirectMatch.pickContact("Dad", rows))
        assertEquals(Pick.One("Dad", "mob"), DirectMatch.pickContact("Dad", rows.dropLast(1)))
    }

    @Test
    fun surnameMatchesAsAWordPrefix() {
        val rows = listOf(row(1, "Priya Kapoor", "111"))
        assertEquals(Pick.One("Priya Kapoor", "111"), DirectMatch.pickContact("kapoor", rows))
        assertEquals(Pick.None(), DirectMatch.pickContact("zed", rows))
    }

    @Test
    fun anyCaseAccentOrEmojiFindsTheContact() {
        val rows = listOf(row(1, "José Álvarez", "111"), row(2, "Mom ❤️", "222"), row(3, "PRIYA", "333"))
        assertEquals(Pick.One("José Álvarez", "111"), DirectMatch.pickContact("jose alvarez", rows))
        assertEquals(Pick.One("Mom ❤️", "222"), DirectMatch.pickContact("MOM", rows))
        assertEquals(Pick.One("PRIYA", "333"), DirectMatch.pickContact("priya", rows))
    }

    @Test
    fun wordsInAnyOrderAndTheWordsAroundANameDontMatter() {
        val rows = listOf(row(1, "Sharma Rahul", "111"), row(2, "Ananya Iyer", "222"))
        assertEquals(Pick.One("Sharma Rahul", "111"), DirectMatch.pickContact("Rahul Sharma", rows))
        assertEquals(Pick.One("Ananya Iyer", "222"), DirectMatch.pickContact("my Ananya", rows))
        assertEquals(Pick.One("Ananya Iyer", "222"), DirectMatch.pickContact("ananya on WhatsApp", rows))
    }

    @Test
    fun familyIsFoundByWhatTheyAreCalled() {
        val rows = listOf(row(1, "Mummy", "111"), row(2, "Papa Ji", "222"), row(3, "Maahi Kapoor", "333"))
        assertEquals(Pick.One("Mummy", "111"), DirectMatch.pickContact("mom", rows))
        assertEquals(Pick.One("Papa Ji", "222"), DirectMatch.pickContact("dad", rows))
        // Through an alias only a whole word counts: "maa" must not start "Maahi".
        assertEquals(Pick.One("Mummy", "111"), DirectMatch.pickContact("my mother", rows))
        assertEquals(Pick.None(), DirectMatch.pickContact("sister", rows))
    }

    @Test
    fun theWordsSaidBeatAnAlias() {
        val rows = listOf(row(1, "Mother", "111"), row(2, "Mom", "222"))
        assertEquals(Pick.One("Mom", "222"), DirectMatch.pickContact("mom", rows))
    }

    @Test
    fun aSmallMisspellingStillFindsThePerson() {
        val rows = listOf(row(1, "Shreya Nair", "111"), row(2, "Mohammed Ali", "222"))
        assertEquals(Pick.One("Shreya Nair", "111"), DirectMatch.pickContact("shriya", rows))
        assertEquals(Pick.One("Mohammed Ali", "222"), DirectMatch.pickContact("muhammad", rows))
        // A different first letter is a different name, not a typo: asked, never picked.
        assertEquals(Pick.None(listOf("Shreya Nair")), DirectMatch.pickContact("Threya", rows))
    }

    @Test
    fun anExactWordBeatsANearMiss() {
        val rows = listOf(row(1, "Rahul", "111"), row(2, "Rahil", "222"))
        assertEquals(Pick.One("Rahul", "111"), DirectMatch.pickContact("rahul", rows))
    }

    @Test
    fun theSamePersonSavedTwiceIsOnePerson() {
        val rows = listOf(row(1, "Mom", "+91 98200 12345"), row(2, "Mom", "098200 12345"))
        assertEquals(Pick.One("Mom", "+91 98200 12345"), DirectMatch.pickContact("mom", rows))
    }

    @Test
    fun nobodyMatchingSuggestsTheNearestNames() {
        val rows = listOf(row(1, "Rahul Mehta", "111"), row(2, "Priya Kapoor", "222"))
        assertEquals(Pick.None(listOf("Rahul Mehta")), DirectMatch.pickContact("rahool", rows))
    }

    @Test
    fun numbersAreRecognised() {
        assertTrue(DirectMatch.looksLikeNumber("+91 98200 12345"))
        assertTrue(DirectMatch.looksLikeNumber("(022) 555-0100"))
        assertFalse(DirectMatch.looksLikeNumber("Mom"))
        assertFalse(DirectMatch.looksLikeNumber("123"))
    }

    @Test
    fun shortEmergencyNumbersAreRecognisedButNotOrdinaryShortNumbers() {
        // "call 112" used to search Contacts for someone called 112 (too short for a number).
        for (n in listOf("112", "911", "999", "000", "108", "1 1 2", "15")) {
            assertTrue(n, DirectMatch.isWellKnownEmergencyNumber(n))
        }
        for (n in listOf("113", "1234", "Mom", "", "+112", "11 2a")) {
            assertFalse(n, DirectMatch.isWellKnownEmergencyNumber(n))
        }
        assertTrue(DirectMatch.isDigitsOnly("1 0 8"))
        assertFalse(DirectMatch.isDigitsOnly("Dr 108"))
        assertFalse(DirectMatch.isDigitsOnly(""))
    }

    @Test
    fun notificationTitlesMatchThePersonExactly() {
        assertTrue(DirectMatch.titleMatches("Mom", "mom"))
        assertTrue(DirectMatch.titleMatches("Mom (2 messages)", "Mom"))
        assertTrue(DirectMatch.titleMatches("Mom:", "Mom"))
        // A group message from Mom is the group, not a chat with her.
        assertFalse(DirectMatch.titleMatches("Mom @ Family", "Mom"))
        assertFalse(DirectMatch.titleMatches("Alice", "Al"))
        assertFalse(DirectMatch.titleMatches("Mom", ""))
    }

    /** The phone's audio mode over time: in call mode from [from] until [until]. */
    private fun called(from: Long, until: Long, before: Int = 0): Pair<Boolean, Long> {
        var t = 0L
        val started = DirectMatch.callStarted(
            before,
            mode = { if (t in from until until) DirectMatch.IN_CALL else 0 },
            now = { t },
            pause = { t += 50 },
        )
        return started to t
    }

    @Test
    fun aCallStartedOnlyWhenThePhoneWentIntoItAndStayed() {
        // The lab's phone, 2026-12-22: call mode 1.1 s after the intent, for 7.6 s.
        assertTrue(called(1_100, 8_700).first)
        // Accepted, and nothing rang.
        assertFalse(called(Long.MAX_VALUE, Long.MAX_VALUE).first)
        // No SIM or airplane mode: in and straight out again.
        assertFalse(called(900, 1_400).first)
        // Already on a call: nothing here shows a second one.
        assertFalse(called(0, Long.MAX_VALUE, before = DirectMatch.IN_CALL).first)
        // JS gives up on the phone after 15 s, so every answer comes well before.
        assertTrue(called(Long.MAX_VALUE, Long.MAX_VALUE).second < 10_000)
        assertTrue(called(7_900, Long.MAX_VALUE).second < 10_000)
    }
}

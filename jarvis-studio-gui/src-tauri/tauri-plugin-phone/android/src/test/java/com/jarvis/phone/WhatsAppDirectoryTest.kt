package com.jarvis.phone

import com.jarvis.phone.DirectMatch.Pick
import com.jarvis.phone.WhatsAppDirectory.Entry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WhatsAppDirectoryTest {

    @Test
    fun aPersonsWhatsAppIdIsTheirInternationalNumber() {
        assertEquals("+919876543210", WhatsAppDirectory.numberFromId("919876543210@s.whatsapp.net"))
        assertEquals("+447700900123", WhatsAppDirectory.numberFromId("tel:+44 7700 900123"))
        assertNull(WhatsAppDirectory.numberFromId("120363025@g.us"))            // a group
        assertNull(WhatsAppDirectory.numberFromId("123456789012345@lid"))       // a privacy id
        assertNull(WhatsAppDirectory.numberFromId("tel:98765 43210"))            // no country code
        assertNull(WhatsAppDirectory.numberFromId("12@s.whatsapp.net"))
        assertNull(WhatsAppDirectory.numberFromId(null))
    }

    @Test
    fun onlyANameTheUserSavedIsLearned() {
        assertEquals("Rahul Gym", WhatsAppDirectory.learnableName("Rahul Gym"))
        assertEquals("Asha", WhatsAppDirectory.learnableName("Asha (3 messages)"))
        assertEquals("Mummy ❤️", WhatsAppDirectory.learnableName("Mummy ❤️"))
        assertNull(WhatsAppDirectory.learnableName("+91 98765 43210"))           // unsaved: shown as a number
        assertNull(WhatsAppDirectory.learnableName("~ Rahul"))                  // unsaved: their own name
        assertNull(WhatsAppDirectory.learnableName("+91 98765 43210 ~Rahul"))
        assertNull(WhatsAppDirectory.learnableName("Family @ Dad"))             // a group
        assertNull(WhatsAppDirectory.learnableName("Family: Dad"))
        assertNull(WhatsAppDirectory.learnableName("  "))
        assertNull(WhatsAppDirectory.learnableName("🎉🎉"))
    }

    @Test
    fun aKnownNumberTakesItsNewestNameAndTheListStaysBounded() {
        val before = listOf(Entry("Rahul", "+911111111111", 1), Entry("Asha", "+912222222222", 2))
        val renamed = WhatsAppDirectory.remember(before, "Rahul Gym", "+911111111111", 3)
        assertEquals(listOf(Entry("Rahul Gym", "+911111111111", 3), Entry("Asha", "+912222222222", 2)), renamed)
        val capped = WhatsAppDirectory.remember(before, "Dev", "+913333333333", 4, cap = 2)
        assertEquals(listOf("Dev", "Rahul"), capped.map { it.name })
    }

    @Test
    fun twoNumbersUnderOneNameAreAQuestionNotAGuess() {
        val people = WhatsAppDirectory.remember(
            listOf(Entry("Rahul", "+911111111111", 1)), "Rahul", "+912222222222", 2,
        )
        assertEquals(2, people.size)
        assertEquals(Pick.Ambiguous(listOf("Rahul")), DirectMatch.pickContact("rahul", WhatsAppDirectory.rows(people)))
    }

    @Test
    fun aWhatsAppOnlyPersonIsFoundNextToContacts() {
        val contacts = listOf(DirectMatch.PhoneRow(7, "Mom", "+91 98200 12345", superPrimary = false, mobile = true))
        val learned = WhatsAppDirectory.rows(listOf(Entry("Rahul Gym", "+919876543210", 1)))
        assertEquals(Pick.One("Rahul Gym", "+919876543210"), DirectMatch.pickContact("rahul", contacts + learned))
        assertEquals(Pick.One("Mom", "+91 98200 12345"), DirectMatch.pickContact("mom", contacts + learned))
        // The same person in Contacts and learned from WhatsApp is still one person.
        val same = WhatsAppDirectory.rows(listOf(Entry("Mom", "+919820012345", 1)))
        assertEquals(Pick.One("Mom", "+91 98200 12345"), DirectMatch.pickContact("mom", contacts + same))
    }

    @Test
    fun theStoredListSurvivesARoundTripAndDropsJunk() {
        val people = listOf(Entry("Rahul Gym", "+919876543210", 5))
        assertEquals(people, WhatsAppDirectory.fromJson(WhatsAppDirectory.toJson(people)))
        assertEquals(emptyList<Entry>(), WhatsAppDirectory.fromJson("""[{"name":"X","number":"12"},{"name":"","number":"+919876543210"}]"""))
        assertEquals(emptyList<Entry>(), WhatsAppDirectory.fromJson("not json"))
    }

    @Test
    fun searchResultsPickOneNameOrAsk() {
        assertEquals(Pick.One("Rahul Gym", ""), DirectMatch.pickName("rahul gym", listOf("Rahul Gym", "Rahul's Birthday")))
        assertEquals(Pick.One("Rahul Gym", ""), DirectMatch.pickName("rahul", listOf("Rahul Gym", "Gym Buddies")))
        assertEquals(
            Pick.Ambiguous(listOf("Rahul Gym", "Rahul Verma")),
            DirectMatch.pickName("rahul", listOf("Rahul Gym", "Rahul Verma")),
        )
        // The same name twice is two people WhatsApp shows alike.
        assertEquals(Pick.Ambiguous(listOf("Rahul")), DirectMatch.pickName("rahul", listOf("Rahul", "Rahul")))
        assertEquals(Pick.None(), DirectMatch.pickName("priya", listOf("Rahul Gym")))
    }
}

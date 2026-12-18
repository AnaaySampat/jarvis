package com.jarvis.phone

import java.util.Locale
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PaperSizeTest {
    private val letter = { _: Locale -> 279 to 216 }
    private val a4 = { _: Locale -> 297 to 210 }
    private val unused = { _: Locale -> error("ICU isn't there before Android 9") }

    @Test fun androidNineAndLaterAskTheLocalesOwnData() {
        // ICU's answer wins over the list either way.
        assertTrue(PaperSize.isLetter(Locale("en", "IN"), sdk = 28, platform = letter))
        assertFalse(PaperSize.isLetter(Locale.US, sdk = 34, platform = a4))
        // ICU is given the whole locale, region included.
        var asked: Locale? = null
        PaperSize.isLetter(Locale("en", "IN"), sdk = 34, platform = { asked = it; a4(it) })
        assertTrue(asked == Locale("en", "IN"))
    }

    @Test fun olderPhonesUseCldrsLetterList() {
        assertTrue(PaperSize.isLetter(Locale.US, sdk = 26, platform = unused))
        assertTrue(PaperSize.isLetter(Locale("es", "MX"), sdk = 24, platform = unused))
        // The device run's phone was en-IN: A4, as in the rest of the world.
        assertFalse(PaperSize.isLetter(Locale("en", "IN"), sdk = 27, platform = unused))
        assertFalse(PaperSize.isLetter(Locale("en"), sdk = 27, platform = unused))
    }

    @Test fun aFailingIcuFallsBackToTheList() {
        val broken = { _: Locale -> throw IllegalStateException("no data") }
        assertTrue(PaperSize.isLetter(Locale.US, sdk = 30, platform = broken))
        assertFalse(PaperSize.isLetter(Locale.UK, sdk = 30, platform = broken))
    }

    @Test fun theListItself() {
        for (country in listOf("US", "CA", "MX", "PH", "PR", "CL", "CO", "VE", "us", " ca ")) {
            assertTrue(country, PaperSize.isLetterCountry(country))
        }
        for (country in listOf("IN", "GB", "DE", "AU", "JP", "BR", "AR", "", null)) {
            assertFalse("$country", PaperSize.isLetterCountry(country))
        }
    }
}

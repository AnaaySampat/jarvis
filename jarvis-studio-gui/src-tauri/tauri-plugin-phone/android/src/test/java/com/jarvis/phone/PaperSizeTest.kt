package com.jarvis.phone

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PaperSizeTest {
    @Test fun letterOnlyWhereItIsTheCustom() {
        for (country in listOf("US", "CA", "MX", "PH", "PR", "CL", "CO", "VE", "us", " ca ")) {
            assertTrue(country, PaperSize.isLetter(country))
        }
        // The device run's phone was en-IN: A4, as in the rest of the world.
        for (country in listOf("IN", "GB", "DE", "AU", "JP", "BR", "AR", "", null)) {
            assertFalse("$country", PaperSize.isLetter(country))
        }
    }
}

package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class LabNetTest {
    @Test fun theReleaseBuildNeverRewrites() {
        val url = "https://api.telegram.org/bot1:x/getUpdates"
        assertEquals(url, LabNet.url(url))
    }
}

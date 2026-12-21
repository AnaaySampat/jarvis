package com.jarvis.phone

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class JarvisClosedTest {
    private val main = "com.jarvis.app.MainActivity"

    @Test fun onlyTheAppsOwnWindowGoingIsTheUserClosingIt() {
        assertTrue(closesJarvis(main, main))
        for (screen in listOf("DecisionActivity", "BackgroundTaskActivity", "DeviceLinkActivity"))
            assertFalse(screen, closesJarvis("com.jarvis.phone.$screen", main))
    }

    @Test fun notKnowingWhichOneWentCountsAsClosed() {
        assertTrue(closesJarvis(null, main))
        assertTrue(closesJarvis(main, null))
    }
}

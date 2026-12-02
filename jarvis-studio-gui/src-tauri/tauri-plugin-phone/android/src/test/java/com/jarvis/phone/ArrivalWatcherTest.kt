package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ArrivalWatcherTest {

    @Test
    fun aNetworkIsItsGatewayAndSubnet() {
        assertEquals("192.168.1.1|192.168.1.0/24", ArrivalWatcher.fingerprint("192.168.1.1", "192.168.1.37", 24))
        assertEquals("10.0.0.1|10.0.0.0/16", ArrivalWatcher.fingerprint("10.0.0.1", "10.0.12.9", 16))
        assertEquals("", ArrivalWatcher.fingerprint("", "192.168.1.37", 24))
        assertEquals("", ArrivalWatcher.fingerprint("192.168.1.1", "fe80::1", 64))
    }

    @Test
    fun onlyComingBackFromAwayIsArriving() {
        val homes = setOf("192.168.1.1|192.168.1.0/24", "192.168.0.1|192.168.0.0/24")
        assertTrue(ArrivalWatcher.isArrival("192.168.0.1|192.168.0.0/24", homes, "away"))
        assertFalse(ArrivalWatcher.isArrival("192.168.1.1|192.168.1.0/24", homes, "home")) // a blip at home
        assertFalse(ArrivalWatcher.isArrival("192.168.1.1|192.168.1.0/24", homes, "")) // nothing known yet
        assertFalse(ArrivalWatcher.isArrival("10.0.0.1|10.0.0.0/24", homes, "away")) // a café
    }

    @Test
    fun theSamplerArrivesTooWhenTheOneShotCallbackWasSpentElsewhere() {
        val homes = setOf("192.168.1.1|192.168.1.0/24")
        assertEquals("away" to false, ArrivalWatcher.sighting("", homes, "home")) // Wi-Fi off: arm
        assertEquals("away" to false, ArrivalWatcher.sighting("10.0.0.1|10.0.0.0/24", homes, "away")) // a café
        assertEquals("home" to true, ArrivalWatcher.sighting("192.168.1.1|192.168.1.0/24", homes, "away"))
        assertEquals("home" to false, ArrivalWatcher.sighting("192.168.1.1|192.168.1.0/24", homes, "home"))
    }

    @Test
    fun aRoutineThatRanTodayIsNotAnnouncedOnASecondArrival() {
        val routines = ArrivalWatcher.parseRoutines(
            """[{"name":"Welcome","lastRun":"2026-12-01"},{"name":"Lights","lastRun":"2026-11-30"},"Old"]""",
        )
        assertEquals(listOf("Welcome" to "2026-12-01", "Lights" to "2026-11-30", "Old" to ""), routines)
        assertEquals(listOf("Lights", "Old"), ArrivalWatcher.toAnnounce(routines, "2026-12-01"))
        assertEquals(emptyList<Pair<String, String>>(), ArrivalWatcher.parseRoutines("not json"))
    }
}

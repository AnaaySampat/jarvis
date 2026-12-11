package com.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OvernightDigestTest {
    private val route = NativeOperator.RouteSpec("gemini", "m", 0, "https://x", emptyMap(), "gemini")
    private val hour = 3_600_000L
    private val job = OvernightDigest.Job("t1", "2026-12-02", 2 * hour, 6 * hour, "sys", "user", listOf(route))

    @Test
    fun runsOnlyInsideItsOwnWindow() {
        assertEquals(OvernightDigest.Step.RUN, OvernightDigest.step(3 * hour, job, "t1"))
        assertEquals(OvernightDigest.Step.EARLY, OvernightDigest.step(hour, job, "t1"))
        assertEquals(OvernightDigest.Step.MISSED, OvernightDigest.step(6 * hour, job, "t1"))
        // A restart lost the prompt and keys, or a newer arm replaced this one.
        assertEquals(OvernightDigest.Step.LOST, OvernightDigest.step(3 * hour, null, "t1"))
        assertEquals(OvernightDigest.Step.LOST, OvernightDigest.step(3 * hour, job, "t0"))
    }

    @Test
    fun retriesOnlyWhileTheWindowLeavesRoom() {
        assertTrue(OvernightDigest.mayRetry(3 * hour, job, 0))
        // 20 minutes before the end is too late for another try.
        assertFalse(OvernightDigest.mayRetry(6 * hour - 20 * 60_000L, job, 0))
        assertFalse(OvernightDigest.mayRetry(3 * hour, job, 3))
    }

    @Test
    fun outcomeCarriesWhatJsApplies() {
        val bench = JSONObject().put("provider", "gemini").put("status", 429)
        val out = OvernightDigest.outcome("t1", "2026-12-02", "done", "{\"facts\": []}", "", 5L, listOf(bench))
        assertEquals("t1", out.getString("token"))
        assertEquals("done", out.getString("state"))
        assertEquals("{\"facts\": []}", out.getString("reply"))
        assertEquals(429, out.getJSONArray("benches").getJSONObject(0).getInt("status"))
    }
}

package com.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The keyless plan (MASTERPLAN F1): what's kept, what's dropped, and where a key may go. */
class ModelPlanTest {
    private val k1 = "AIza-one"
    private val k2 = "AIza-two"

    private fun row(
        secret: String = "geminiKey",
        url: String = "https://generativelanguage.googleapis.com/v1beta/models/g:generateContent",
        headers: Map<String, String> = mapOf("x-goog-api-key" to ModelPlan.PLACEHOLDER),
        fingerprint: String = ModelPlan.fingerprint(k2),
        format: String = "gemini",
        model: String = "g",
    ) = JSONObject()
        .put("provider", "gemini").put("model", model).put("keyIndex", 1)
        .put("url", url).put("headers", JSONObject(headers as Map<*, *>))
        .put("secret", secret).put("fingerprint", fingerprint).put("format", format)
        .put("readyAt", 5L)

    private fun plan(vararg rows: JSONObject) = JSONArray(rows.toList()).toString()

    @Test fun fingerprintMatchesTheJsSide() {
        // modelPlan.test.ts pins the same value for "abc".
        assertEquals("ba7816bf8f01cfea", ModelPlan.fingerprint("abc"))
    }

    @Test fun splitsStoredKeysLikeResolveConfig() {
        assertEquals(listOf("a", "b"), ModelPlan.splitKeys(" a ,\nb,a,, "))
        assertEquals(emptyList<String>(), ModelPlan.splitKeys(null))
    }

    @Test fun aKeyOnlyGoesToItsOwnProvidersHosts() {
        assertTrue(ModelPlan.hostAllowed("geminiKey", "generativelanguage.googleapis.com"))
        assertTrue(ModelPlan.hostAllowed("geminiKey", "us-central1-aiplatform.googleapis.com"))
        assertFalse(ModelPlan.hostAllowed("geminiKey", "evil.us-central1-aiplatform.googleapis.com"))
        assertFalse(ModelPlan.hostAllowed("geminiKey", "api.groq.com"))
        assertTrue(ModelPlan.hostAllowed("groqKey", "API.GROQ.COM"))
        assertFalse(ModelPlan.hostAllowed("groqKey", "api.groq.com.evil.net"))
        assertFalse(ModelPlan.hostAllowed("tavilyKey", "api.tavily.com"))
    }

    @Test fun keepsAGoodRowAndRoundTrips() {
        val list = ModelPlan.parse(plan(row()))
        assertEquals(1, list.size)
        assertEquals("gemini/g#1", list[0].id)
        assertEquals(5L, list[0].readyAt)
        assertEquals(list, ModelPlan.parse(ModelPlan.toJson(list)))
    }

    @Test fun dropsRowsThatCouldLeakAKey() {
        val bad = listOf(
            row(secret = "telegramToken"),
            row(url = "http://generativelanguage.googleapis.com/x"),
            row(url = "https://generativelanguage.googleapis.com/x?key={key}"),
            row(url = "https://example.com/x"),
            row(headers = mapOf("x-goog-api-key" to "{key}", "X-Copy" to "{key}")),
            row(headers = mapOf("x-goog-api-key" to "prefix {key}")),
            row(headers = mapOf("Authorization" to "{key}")),
            row(headers = mapOf("X-Other" to "{key}")),
            row(headers = mapOf("x-goog-api-key" to "{key}", "X-Bad" to "a\r\nb")),
            row(headers = emptyMap()),
            row(fingerprint = "nothex"),
            row(format = "xml"),
            row(model = " "),
        )
        bad.forEach { assertEquals(it.toString(), 0, ModelPlan.parse(plan(it)).size) }
        assertEquals(0, ModelPlan.parse("not json").size)
    }

    @Test fun putsTheFingerprintedKeyIntoItsHeaderOnly() {
        val list = ModelPlan.parse(plan(row()))
        val out = ModelPlan.resolve(list) { if (it == "geminiKey") "$k1\n$k2" else null }
        assertEquals(1, out.size)
        val spec = out[0].second
        assertEquals(k2, spec.headers["x-goog-api-key"])
        assertFalse(spec.url.contains(k2))
        // The stored entry never holds it.
        assertFalse(ModelPlan.toJson(list).contains(k2))
    }

    @Test fun dropsARouteWhoseKeyIsGoneOrChanged() {
        val list = ModelPlan.parse(plan(row()))
        assertEquals(0, ModelPlan.resolve(list) { k1 }.size)
        assertEquals(0, ModelPlan.resolve(list) { null }.size)
        assertEquals(0, ModelPlan.resolve(list) { throw IllegalStateException("keystore") }.size)
    }
}

class NativeQuotaTest {
    @Test fun holdsForTheLongerOfTheAppsWaitAndItsOwnLedger() {
        assertEquals(0L, NativeQuota.heldMs(0, 0, 100))
        assertEquals(50L, NativeQuota.heldMs(150, 0, 100))
        assertEquals(70L, NativeQuota.heldMs(150, 170, 100))
        assertEquals(0L, NativeQuota.heldMs(50, 80, 100))
    }

    @Test fun aRouteOutForGoodIsHeldSixHoursInTheBackground() {
        assertEquals(100 + NativeQuota.BACKGROUND_GONE_MS, NativeQuota.ledgerUntil(RoutePacer.GONE, 100))
        assertEquals(1_100L, NativeQuota.ledgerUntil(1_000, 100))
    }

    @Test fun prunesWhatHasRunOut() {
        val l = JSONObject().put("a", 50L).put("b", 500L)
        val p = NativeQuota.pruned(l, 100)
        assertFalse(p.has("a"))
        assertEquals(500L, p.getLong("b"))
    }
}

package com.jarvis.phone

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.security.MessageDigest

/**
 * Native model calls (MASTERPLAN F1): native code resolves its own routes and builds its
 * own requests, so a background job still has a model after Android restarts the app.
 *
 * WHY. Only the WebView knew how to turn a key and a model into a request, and the
 * routes it handed native code carried the keys, so they lived in memory only: a
 * restart left a job armed for the night with nothing to call ("lost"). Now JS syncs a
 * KEYLESS plan (operator/modelPlan.ts): each route's provider, model, endpoint and
 * headers, with the key written as [PLACEHOLDER] and named by the Keystore secret that
 * holds it plus a fingerprint of the one key meant. The plan is stored here; at call
 * time each route's key is read from [SecureSecretStore] (Keystore-encrypted, where it
 * already lives: SECURITY H2) and put into its header, in memory, for that one request.
 * No key is written anywhere new, and none travels over the bridge for this.
 *
 * A route is dropped rather than guessed at when: its key isn't in the store (a key the
 * user removed since), no stored key has its fingerprint (keys edited since the sync),
 * its secret isn't a provider key, its host isn't that provider's (a key only ever goes
 * to the host it belongs to), or the key would sit anywhere but its auth header.
 *
 * The quota ledger mirrors what the brain's quota table knew at the sync (each route's
 * `readyAt`) plus what native calls learned since; those benches go back to JS at the
 * next sync ([NativeQuota.takePending]), so chat skips a route a background call found
 * spent.
 */
object ModelPlan {
    private const val TAG = "ModelPlan"
    private const val PREFS = "jarvis_model_plan"
    private const val KEY = "plan"
    const val PLACEHOLDER = "{key}"
    private const val MAX_ROUTES = 24

    /** The Keystore secret each provider's key lives in, and the hosts it may go to. */
    private val HOSTS: Map<String, List<String>> = mapOf(
        "geminiKey" to listOf("generativelanguage.googleapis.com", "aiplatform.googleapis.com", "*-aiplatform.googleapis.com"),
        "groqKey" to listOf("api.groq.com"),
        "openrouterKey" to listOf("openrouter.ai"),
        "mistralKey" to listOf("api.mistral.ai"),
        "nvidiaKey" to listOf("integrate.api.nvidia.com"),
    )
    private val HEADER_NAME = Regex("^[A-Za-z0-9-]{1,64}$")
    private val FINGERPRINT = Regex("^[0-9a-f]{16}$")

    /** One stored route: everything but the key. */
    data class Entry(
        val provider: String,
        val model: String,
        val keyIndex: Int,
        val url: String,
        val headers: Map<String, String>,
        val secret: String,
        val fingerprint: String,
        val format: String,
        val maxTokensField: String,
        val reasoningEffort: String,
        /** Wall-clock ms the brain's quota table said this route is usable again (0 = now). */
        val readyAt: Long,
    ) {
        val id: String get() = "$provider/$model#$keyIndex"
    }

    // ── Pure (JVM-tested) ──

    /** resolveConfig.splitKeys: one stored secret may hold several keys, newline- or
     *  comma-separated; order kept, blanks and repeats dropped. */
    fun splitKeys(raw: String?): List<String> {
        if (raw.isNullOrEmpty()) return emptyList()
        val out = mutableListOf<String>()
        for (part in raw.split('\n', ',')) {
            val key = part.trim()
            if (key.isNotEmpty() && key !in out) out += key
        }
        return out
    }

    /** The first 16 hex digits of the key's SHA-256: enough to tell keys apart, nothing
     *  to recover one from. modelPlan.ts computes the same. */
    fun fingerprint(key: String): String =
        MessageDigest.getInstance("SHA-256").digest(key.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }.take(16)

    /** May [secret]'s key go to [host]? */
    fun hostAllowed(secret: String, host: String): Boolean {
        val h = host.lowercase()
        return HOSTS[secret].orEmpty().any { allowed ->
            if (allowed.startsWith("*-")) h.endsWith(allowed.substring(1)) && h.length > allowed.length - 1 &&
                !h.removeSuffix(allowed.substring(1)).contains('.')
            else h == allowed
        }
    }

    /** The key goes in exactly one header, as the provider takes it: "Bearer {key}" in
     *  Authorization, or "{key}" in x-goog-api-key. */
    private fun authHeaderOk(name: String, value: String): Boolean = when (name.lowercase()) {
        "authorization" -> value == "Bearer $PLACEHOLDER"
        "x-goog-api-key" -> value == PLACEHOLDER
        else -> false
    }

    /** JS's plan, checked. Bad rows are dropped, never repaired. */
    fun parse(json: String): List<Entry> {
        val arr = try { JSONArray(json) } catch (_: Exception) { return emptyList() }
        return (0 until minOf(arr.length(), MAX_ROUTES)).mapNotNull { i -> entry(arr.optJSONObject(i)) }
    }

    private fun entry(o: JSONObject?): Entry? {
        o ?: return null
        val secret = o.optString("secret")
        if (secret !in HOSTS) return null
        val url = o.optString("url")
        if (!url.startsWith("https://") || url.contains(PLACEHOLDER)) return null
        val host = runCatching { URI(url).host }.getOrNull() ?: return null
        if (!hostAllowed(secret, host)) return null
        val format = o.optString("format")
        if (format !in setOf("gemini", "openai")) return null
        val fp = o.optString("fingerprint")
        if (!FINGERPRINT.matches(fp)) return null
        val h = o.optJSONObject("headers") ?: return null
        val headers = mutableMapOf<String, String>()
        var auth = 0
        for (name in h.keys()) {
            val value = h.optString(name)
            if (!HEADER_NAME.matches(name) || value.length > 200 || value.any { it == '\r' || it == '\n' }) return null
            if (value.contains(PLACEHOLDER)) {
                if (!authHeaderOk(name, value)) return null
                auth++
            }
            headers[name] = value
        }
        if (auth != 1) return null
        val model = o.optString("model").trim()
        if (model.isEmpty() || model.length > 200) return null
        return Entry(
            provider = o.optString("provider"),
            model = model,
            keyIndex = o.optInt("keyIndex"),
            url = url,
            headers = headers,
            secret = secret,
            fingerprint = fp,
            format = format,
            maxTokensField = o.optString("maxTokensField").takeIf { it in setOf("max_tokens", "max_completion_tokens") }
                ?: "max_completion_tokens",
            reasoningEffort = o.optString("reasoningEffort").take(32),
            readyAt = o.optLong("readyAt", 0L).coerceAtLeast(0L),
        )
    }

    fun toJson(list: List<Entry>): String = JSONArray(list.map { e ->
        JSONObject()
            .put("provider", e.provider).put("model", e.model).put("keyIndex", e.keyIndex)
            .put("url", e.url).put("headers", JSONObject(e.headers as Map<*, *>))
            .put("secret", e.secret).put("fingerprint", e.fingerprint).put("format", e.format)
            .put("maxTokensField", e.maxTokensField).put("reasoningEffort", e.reasoningEffort)
            .put("readyAt", e.readyAt)
    }).toString()

    /** The stored plan with each route's key put in, from [secretOf] (a secret's stored
     *  value). Routes whose key can't be found are left out; so is a route whose key a
     *  read failed for. The keys exist only in the returned specs. */
    fun resolve(entries: List<Entry>, secretOf: (String) -> String?): List<Pair<Entry, NativeOperator.RouteSpec>> {
        val cache = mutableMapOf<String, List<String>>()
        return entries.mapNotNull { e ->
            val keys = cache.getOrPut(e.secret) { splitKeys(runCatching { secretOf(e.secret) }.getOrNull()) }
            val key = keys.firstOrNull { fingerprint(it) == e.fingerprint } ?: return@mapNotNull null
            e to NativeOperator.RouteSpec(
                provider = e.provider,
                model = e.model,
                keyIndex = e.keyIndex,
                url = e.url,
                headers = e.headers.mapValues { (_, v) -> v.replace(PLACEHOLDER, key) },
                format = e.format,
                maxTokensField = e.maxTokensField,
                reasoningEffort = e.reasoningEffort,
            )
        }
    }

    // ── Android ──

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun load(ctx: Context): List<Entry> = parse(prefs(ctx).getString(KEY, null) ?: "[]")

    /** Replace the plan. Answers how many routes it kept and how many of those have a key
     *  in the store right now. */
    fun sync(ctx: Context, json: String): Pair<Int, Int> {
        val list = parse(json)
        prefs(ctx).edit().putString(KEY, toJson(list)).apply()
        val usable = resolve(list, secrets(ctx)).size
        Log.i(TAG, "plan synced: ${list.size} routes, $usable with a key (ids only: ${list.joinToString { it.id }})")
        return list.size to usable
    }

    private fun secrets(ctx: Context): (String) -> String? {
        val store = SecureSecretStore(ctx.applicationContext)
        return { name -> store.get(name) }
    }

    /** The routes a background call can use now, best first. */
    fun routes(ctx: Context): List<Pair<Entry, NativeOperator.RouteSpec>> = resolve(load(ctx), secrets(ctx))

    /**
     * One plain model call on the stored plan, for work that runs with the WebView asleep.
     * Each route starts benched for whatever the ledger says is left. Benches it learns go
     * into the ledger; with [report] they're also queued for JS (a caller that hands its
     * benches back itself, like the overnight digest, passes false). Throws when no route
     * has a key or none answers.
     */
    suspend fun complete(
        ctx: Context,
        system: String,
        user: String,
        report: Boolean = true,
        onBench: (JSONObject) -> Unit = {},
    ): String {
        val resolved = routes(ctx)
        if (resolved.isEmpty()) throw ModelException("no model route with a key to call in the background")
        val now = System.currentTimeMillis()
        val held = resolved.map { (e, _) -> NativeQuota.heldMs(ctx, e.id, e.readyAt, now) }
        return NativeOperator.complete(resolved.map { it.second }, system, user, held) { b ->
            NativeQuota.note(ctx, b, report)
            onBench(b)
        }
    }
}

/**
 * Native code's own quota memory (MASTERPLAN F1): how long each route stays out, kept in
 * SharedPreferences so a bench a 07:00 briefing learned still holds for the 07:30 one,
 * across a restart. Route ids and times only; no key, no prompt.
 */
object NativeQuota {
    private const val PREFS = "jarvis_model_quota"
    private const val UNTIL = "until"
    private const val PENDING = "pending"
    private const val MAX_PENDING = 50

    /** A bench that would last the rest of a task (bad key, missing model, a spent day)
     *  keeps a background route out this long; the brain's own table, sent at the next
     *  sync, knows the provider's real reset. */
    const val BACKGROUND_GONE_MS = 6 * 60 * 60_000L

    // ── Pure (JVM-tested) ──

    /** How long a route stays out from [now]: the later of the brain's [readyAt] and the
     *  ledger's [until]. 0 = ready. */
    fun heldMs(readyAt: Long, until: Long, now: Long): Long = maxOf(0L, readyAt - now, until - now)

    /** The ledger's end for a failure that [RoutePacer] would bench for [forMs]. */
    fun ledgerUntil(forMs: Long, now: Long): Long =
        now + if (forMs >= RoutePacer.GONE) BACKGROUND_GONE_MS else forMs

    /** The ledger without entries that ended before [now]. */
    fun pruned(ledger: JSONObject, now: Long): JSONObject {
        val out = JSONObject()
        ledger.keys().forEach { k -> ledger.optLong(k).takeIf { it > now }?.let { out.put(k, it) } }
        return out
    }

    // ── Android ──

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun ledger(ctx: Context): JSONObject =
        runCatching { JSONObject(prefs(ctx).getString(UNTIL, null) ?: "{}") }.getOrDefault(JSONObject())

    fun heldMs(ctx: Context, routeId: String, readyAt: Long, now: Long): Long =
        heldMs(readyAt, ledger(ctx).optLong(routeId, 0L), now)

    /** Record a bench from a native call (NativeOperator's onBench shape). */
    @Synchronized
    fun note(ctx: Context, bench: JSONObject, report: Boolean) {
        val now = System.currentTimeMillis()
        val id = "${bench.optString("provider")}/${bench.optString("model")}#${bench.optInt("keyIndex")}"
        val retry = if (bench.isNull("retryAfterMs")) null else bench.optLong("retryAfterMs")
        val forMs = RoutePacer.benchMs(bench.optInt("status"), bench.optString("detail"), retry)
        val l = pruned(ledger(ctx), now)
        l.put(id, maxOf(l.optLong(id, 0L), ledgerUntil(forMs, now)))
        val edit = prefs(ctx).edit().putString(UNTIL, l.toString())
        if (report) {
            val pending = runCatching { JSONArray(prefs(ctx).getString(PENDING, null) ?: "[]") }.getOrDefault(JSONArray())
            pending.put(bench)
            val kept = JSONArray()
            for (i in maxOf(0, pending.length() - MAX_PENDING) until pending.length()) kept.put(pending.get(i))
            edit.putString(PENDING, kept.toString())
        }
        edit.apply()
    }

    /** Benches native calls learned since the last take, for the brain's quota table. */
    @Synchronized
    fun takePending(ctx: Context): JSONArray {
        val p = prefs(ctx)
        val raw = p.getString(PENDING, null) ?: return JSONArray()
        p.edit().remove(PENDING).apply()
        return runCatching { JSONArray(raw) }.getOrDefault(JSONArray())
    }
}

package com.jarvis.phone

import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import org.json.JSONArray
import org.json.JSONObject

/** One Cast v2 message: a JSON string on a namespace, from one virtual endpoint to another. */
internal data class CastMessage(
    val sourceId: String,
    val destinationId: String,
    val namespace: String,
    val payload: String,
)

/** An app running on a Cast device (its receiver's RECEIVER_STATUS). */
internal data class CastApp(
    val appId: String,
    val sessionId: String,
    val transportId: String,
    val displayName: String,
    /** The device's own idle screen (Backdrop / ambient), not something the user cast. */
    val idle: Boolean,
    val namespaces: List<String>,
)

/** One media session's state (MEDIA_STATUS). */
internal data class CastMedia(
    val mediaSessionId: Int,
    /** IDLE, PLAYING, PAUSED or BUFFERING ("" when the receiver reported none). */
    val playerState: String,
    /** Why it's IDLE: FINISHED, CANCELLED, INTERRUPTED, ERROR ("" otherwise). */
    val idleReason: String,
    /** The URL (Default Media Receiver) or video id (YouTube), when the status carried it. */
    val contentId: String,
    val title: String,
)

/** A Cast device found on the network (`_googlecast._tcp`). */
internal data class CastDevice(
    val id: String,
    val name: String,
    val model: String,
    val host: String,
    val port: Int,
)

/**
 * The pure half of Google Cast (docs/DEVICES.md ▸ Google Cast): the CastMessage protobuf
 * encoded and decoded by hand (no Play services, no protobuf library), its 4-byte
 * big-endian length framing, the JSON each namespace speaks, reading the receiver's
 * statuses, and which addresses a Cast socket may go to. Free of Android types, so the
 * JVM tests drive all of it; CastClient.kt does the socket and NsdManager.
 *
 * Everything a device sends is untrusted: its name and its statuses are read as data,
 * capped and stripped of control characters before they reach JS.
 */
internal object CastProtocol {
    const val PORT = 8009
    const val SENDER = "sender-0"
    const val RECEIVER = "receiver-0"
    const val NS_CONNECTION = "urn:x-cast:com.google.cast.tp.connection"
    const val NS_HEARTBEAT = "urn:x-cast:com.google.cast.tp.heartbeat"
    const val NS_RECEIVER = "urn:x-cast:com.google.cast.receiver"
    const val NS_MEDIA = "urn:x-cast:com.google.cast.media"
    const val NS_YOUTUBE = "urn:x-cast:com.google.youtube.mdx"
    const val DEFAULT_MEDIA_RECEIVER = "CC1AD845"
    const val YOUTUBE_RECEIVER = "233637DE"

    /** The biggest message taken from a device (its statuses are a few KB). */
    const val MAX_MESSAGE = 256 * 1024

    // ── CastMessage, protobuf (cast_channel.proto) ──────────────────────────────────
    // 1 protocol_version (enum, CASTV2_1_0 = 0), 2 source_id, 3 destination_id,
    // 4 namespace, 5 payload_type (enum, STRING = 0, BINARY = 1), 6 payload_utf8,
    // 7 payload_binary.

    fun encode(m: CastMessage): ByteArray {
        val out = ByteArrayOutputStream()
        varintField(out, 1, 0)
        stringField(out, 2, m.sourceId)
        stringField(out, 3, m.destinationId)
        stringField(out, 4, m.namespace)
        varintField(out, 5, 0)
        stringField(out, 6, m.payload)
        return out.toByteArray()
    }

    /** The message as it goes on the wire: its length (4 bytes, big-endian), then it. */
    fun frame(m: CastMessage): ByteArray {
        val body = encode(m)
        val n = body.size
        return byteArrayOf(
            (n ushr 24).toByte(),
            (n ushr 16).toByte(),
            (n ushr 8).toByte(),
            n.toByte(),
        ) + body
    }

    /** A frame's length from its 4-byte header; -1 when it's out of range. */
    fun frameLength(header: ByteArray): Int {
        if (header.size < 4) return -1
        val n = ((header[0].toInt() and 0xFF) shl 24) or
            ((header[1].toInt() and 0xFF) shl 16) or
            ((header[2].toInt() and 0xFF) shl 8) or
            (header[3].toInt() and 0xFF)
        return if (n in 1..MAX_MESSAGE) n else -1
    }

    /** A message from its protobuf bytes; null when malformed. A binary payload (no Cast
     *  namespace this client speaks uses one) decodes with an empty payload. */
    fun decode(bytes: ByteArray): CastMessage? {
        var i = 0
        var source = ""
        var dest = ""
        var ns = ""
        var payload = ""
        try {
            while (i < bytes.size) {
                val (tag, afterTag) = readVarint(bytes, i) ?: return null
                i = afterTag
                val field = (tag ushr 3).toInt()
                when ((tag and 7L).toInt()) {
                    0 -> i = (readVarint(bytes, i) ?: return null).second
                    1 -> i += 8
                    5 -> i += 4
                    2 -> {
                        val (len, afterLen) = readVarint(bytes, i) ?: return null
                        if (len < 0 || len > bytes.size - afterLen) return null
                        val end = afterLen + len.toInt()
                        val text = { String(bytes, afterLen, len.toInt(), Charsets.UTF_8) }
                        when (field) {
                            2 -> source = text()
                            3 -> dest = text()
                            4 -> ns = text()
                            6 -> payload = text()
                        }
                        i = end
                    }
                    else -> return null
                }
                if (i > bytes.size) return null
            }
        } catch (_: IndexOutOfBoundsException) {
            return null
        }
        if (ns.isEmpty()) return null
        return CastMessage(source, dest, ns, payload)
    }

    private fun writeVarint(out: ByteArrayOutputStream, value: Long) {
        var v = value
        while (true) {
            if ((v and 0x7FL.inv()) == 0L) {
                out.write(v.toInt())
                return
            }
            out.write(((v and 0x7F) or 0x80).toInt())
            v = v ushr 7
        }
    }

    private fun varintField(out: ByteArrayOutputStream, field: Int, value: Long) {
        writeVarint(out, (field.toLong() shl 3) or 0L)
        writeVarint(out, value)
    }

    private fun stringField(out: ByteArrayOutputStream, field: Int, value: String) {
        val bytes = value.toByteArray(Charsets.UTF_8)
        writeVarint(out, (field.toLong() shl 3) or 2L)
        writeVarint(out, bytes.size.toLong())
        out.write(bytes, 0, bytes.size)
    }

    /** (value, index after it), or null when it runs off the end or past 10 bytes. */
    private fun readVarint(bytes: ByteArray, start: Int): Pair<Long, Int>? {
        var result = 0L
        var shift = 0
        var i = start
        while (i < bytes.size && shift < 70) {
            val b = bytes[i].toInt() and 0xFF
            result = result or ((b and 0x7F).toLong() shl shift)
            i++
            if ((b and 0x80) == 0) return result to i
            shift += 7
        }
        return null
    }

    // ── The JSON each namespace speaks ──────────────────────────────────────────────

    fun connect(): String = JSONObject()
        .put("type", "CONNECT")
        .put("origin", JSONObject())
        .put("userAgent", "JARVIS")
        .toString()

    fun close(): String = JSONObject().put("type", "CLOSE").toString()
    fun ping(): String = JSONObject().put("type", "PING").toString()
    fun pong(): String = JSONObject().put("type", "PONG").toString()

    fun getStatus(requestId: Int): String =
        JSONObject().put("type", "GET_STATUS").put("requestId", requestId).toString()

    fun launch(appId: String, requestId: Int): String =
        JSONObject().put("type", "LAUNCH").put("appId", appId).put("requestId", requestId).toString()

    fun stop(sessionId: String, requestId: Int): String =
        JSONObject().put("type", "STOP").put("sessionId", sessionId).put("requestId", requestId).toString()

    /**
     * Default Media Receiver LOAD. `kind` (video / audio / image) picks the metadata type
     * the receiver draws (generic, music track, photo). An HLS or DASH link is streamed
     * the same way; `streamType` BUFFERED is what the receiver accepts for both.
     */
    fun load(
        requestId: Int,
        sessionId: String,
        url: String,
        contentType: String,
        title: String,
        kind: String,
        startS: Int,
    ): String {
        val metadataType = when (kind) {
            "audio" -> 3
            "image" -> 4
            else -> 0
        }
        val media = JSONObject()
            .put("contentId", url)
            .put("contentUrl", url)
            .put("contentType", contentType)
            .put("streamType", "BUFFERED")
            .put("metadata", JSONObject().put("metadataType", metadataType).put("title", title))
        return JSONObject()
            .put("type", "LOAD")
            .put("requestId", requestId)
            .put("sessionId", sessionId)
            .put("media", media)
            .put("autoplay", true)
            .put("currentTime", startS.coerceAtLeast(0))
            .toString()
    }

    /** PLAY / PAUSE / STOP for one media session. */
    fun mediaCommand(type: String, mediaSessionId: Int, requestId: Int): String =
        JSONObject()
            .put("type", type)
            .put("mediaSessionId", mediaSessionId)
            .put("requestId", requestId)
            .toString()

    /** The YouTube receiver's own namespace: asks for its lounge screen id. */
    fun mdxSessionStatus(): String = JSONObject().put("type", "getMdxSessionStatus").toString()

    // ── Reading what the device says ────────────────────────────────────────────────

    fun json(payload: String): JSONObject? = try {
        JSONObject(payload)
    } catch (_: Exception) {
        null
    }

    fun type(json: JSONObject): String = json.optString("type", "")

    fun requestId(json: JSONObject): Int = json.optInt("requestId", 0)

    /** A refusal of a request: the receiver's or the media channel's error types. */
    fun isError(json: JSONObject): Boolean = type(json) in ERRORS

    private val ERRORS = setOf(
        "LAUNCH_ERROR",
        "INVALID_REQUEST",
        "LOAD_FAILED",
        "LOAD_CANCELLED",
        "INVALID_PLAYER_STATE",
    )

    /** The apps in a RECEIVER_STATUS; null for any other message. */
    fun receiverApps(json: JSONObject): List<CastApp>? {
        if (type(json) != "RECEIVER_STATUS") return null
        val apps = json.optJSONObject("status")?.optJSONArray("applications") ?: return emptyList()
        val out = mutableListOf<CastApp>()
        for (i in 0 until apps.length()) {
            val a = apps.optJSONObject(i) ?: continue
            val nsList = a.optJSONArray("namespaces")
            val names = mutableListOf<String>()
            if (nsList != null) {
                for (j in 0 until nsList.length()) {
                    val n = nsList.optJSONObject(j)?.optString("name", "") ?: nsList.optString(j, "")
                    if (n.isNotEmpty()) names.add(n)
                }
            }
            out.add(
                CastApp(
                    appId = a.optString("appId", ""),
                    sessionId = a.optString("sessionId", ""),
                    transportId = a.optString("transportId", ""),
                    displayName = clean(a.optString("displayName", ""), 60),
                    idle = a.optBoolean("isIdleScreen", false) || a.optString("appId", "") == BACKDROP,
                    namespaces = names,
                ),
            )
        }
        return out
    }

    /** The device's own idle screen app. */
    const val BACKDROP = "E8C28D3C"

    /** The app the user cast (not the idle screen), if one is running. */
    fun castingApp(apps: List<CastApp>): CastApp? = apps.firstOrNull { !it.idle && it.appId.isNotEmpty() }

    /** The receiver's volume (`{level 0..1, muted}`) in a RECEIVER_STATUS, if it says. */
    fun volume(json: JSONObject): Pair<Double, Boolean>? {
        val v = json.optJSONObject("status")?.optJSONObject("volume") ?: return null
        if (!v.has("level")) return null
        return v.optDouble("level", 0.0) to v.optBoolean("muted", false)
    }

    /** The first media session in a MEDIA_STATUS; null for any other message or none. */
    fun mediaState(json: JSONObject): CastMedia? {
        if (type(json) != "MEDIA_STATUS") return null
        val s = json.optJSONArray("status")?.optJSONObject(0) ?: return null
        val media = s.optJSONObject("media")
        return CastMedia(
            mediaSessionId = s.optInt("mediaSessionId", 0),
            playerState = s.optString("playerState", ""),
            idleReason = s.optString("idleReason", ""),
            contentId = clean(media?.optString("contentId", "") ?: "", 2048),
            title = clean(media?.optJSONObject("metadata")?.optString("title", "") ?: "", 120),
        )
    }

    /** Whether a MEDIA_STATUS is a status message at all (it may carry no session). */
    fun isMediaStatus(json: JSONObject): Boolean = type(json) == "MEDIA_STATUS"

    /** The YouTube receiver's lounge screen id, from its `mdxSessionStatus`. */
    fun screenId(json: JSONObject): String? {
        if (type(json) != "mdxSessionStatus") return null
        val id = json.optJSONObject("data")?.optString("screenId", "") ?: ""
        return id.takeIf { it.isNotEmpty() && it.length <= 256 }
    }

    // ── Where a Cast socket may go ──────────────────────────────────────────────────

    private val IPV4 = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")

    /**
     * True only for a literal address on the home network: IPv4 10/8, 172.16/12,
     * 192.168/16, 169.254/16; IPv6 link-local fe80::/10 and unique-local fc00::/7. A host
     * name is never one (no DNS is asked), and neither is a Tailscale 100.x address. The
     * Cast socket trusts any certificate (Cast devices sign their own), so it may only
     * ever go here.
     */
    fun isPrivateLan(host: String): Boolean {
        val h = host.trim().removePrefix("[").removeSuffix("]").substringBefore('%').lowercase()
        IPV4.matchEntire(h)?.let { m ->
            val o = m.groupValues.drop(1).map { it.toInt() }
            if (o.any { it > 255 }) return false
            return o[0] == 10 ||
                (o[0] == 172 && o[1] in 16..31) ||
                (o[0] == 192 && o[1] == 168) ||
                (o[0] == 169 && o[1] == 254)
        }
        if (!h.contains(':') || !h.all { it.isDigit() || it in 'a'..'f' || it == ':' || it == '.' }) return false
        val first = h.substringBefore(':')
        if (first.isEmpty()) return false
        val word = first.padStart(4, '0').toIntOrNull(16) ?: return false
        return (word and 0xFFC0) == 0xFE80 || (word and 0xFE00) == 0xFC00
    }

    // ── Discovery (mDNS TXT records) ────────────────────────────────────────────────

    /** Text from the network made safe to show: no control characters, at most [max]. */
    fun clean(s: String, max: Int): String =
        s.filter { !it.isISOControl() && it != '\u2028' && it != '\u2029' }.trim().take(max)

    /**
     * A device from its resolved service: TXT `id` (its stable id), `fn` (the name the
     * user gave it), `md` (the model). Null when it isn't on the home network: no Cast
     * socket can go anywhere else.
     */
    fun device(attrs: Map<String, ByteArray?>, serviceName: String, host: String, port: Int): CastDevice? {
        if (!isPrivateLan(host) || port !in 1..65535) return null
        fun txt(k: String) = attrs[k]?.let { String(it, Charsets.UTF_8) } ?: ""
        fun idChars(s: String) =
            s.filter { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '-' }.take(64)
        val id = idChars(txt("id")).ifEmpty { idChars(serviceName) }
        if (id.isEmpty()) return null
        val name = clean(txt("fn"), 60).ifEmpty { clean(serviceName, 60) }.ifEmpty { "Cast device" }
        return CastDevice(id, name, clean(txt("md"), 60), host, port)
    }

    fun devicesJson(devices: List<CastDevice>): JSONArray {
        val out = JSONArray()
        for (d in devices) {
            out.put(
                JSONObject()
                    .put("id", d.id)
                    .put("name", d.name)
                    .put("model", d.model)
                    .put("host", d.host)
                    .put("port", d.port),
            )
        }
        return out
    }
}

/**
 * The YouTube receiver takes a video through YouTube's "lounge" API, the way known
 * open-source Cast clients do it (casttube, used by pychromecast): the receiver gives its
 * screen id on the mdx namespace, the phone swaps it for a lounge token, binds a remote
 * session, and asks for a one-video playlist. Undocumented by Google, so best effort:
 * whether the video plays is read back from the TV's media status, never assumed.
 */
internal object CastYoutube {
    const val TOKEN_URL = "https://www.youtube.com/api/lounge/pairing/get_lounge_token_batch"
    const val BIND_URL = "https://www.youtube.com/api/lounge/bc/bind"
    const val LOUNGE_HEADER = "X-YouTube-LoungeId-Token"

    private val SID = Regex("\"c\",\"(.*?)\",\"")
    private val GSESSION = Regex("\"S\",\"(.*?)\"]")
    private val VIDEO_ID = Regex("^[A-Za-z0-9_-]{11}$")

    fun validVideoId(id: String): Boolean = VIDEO_ID.matches(id)

    fun form(params: List<Pair<String, String>>): String =
        params.joinToString("&") { (k, v) -> "${enc(k)}=${enc(v)}" }

    private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8")

    fun tokenRequest(screenId: String): String = form(listOf("screen_ids" to screenId))

    /** The lounge token from the token batch's JSON, or null. */
    fun loungeToken(body: String): String? = try {
        JSONObject(body).optJSONArray("screens")?.optJSONObject(0)?.optString("loungeToken", "")
            ?.takeIf { it.isNotEmpty() }
    } catch (_: Exception) {
        null
    }

    fun bindRequest(): String = form(
        listOf(
            "device" to "REMOTE_CONTROL",
            "id" to "jarvisjarvisjarvisjarvis00",
            "name" to "JARVIS",
            "mdx-version" to "3",
            "pairing_type" to "cast",
            "app" to "android-phone-13.14.55",
        ),
    )

    /** The bind reply's session id and gsessionid, or null when it carried neither. */
    fun bindIds(body: String): Pair<String, String>? {
        val sid = SID.find(body)?.groupValues?.get(1) ?: return null
        val gsession = GSESSION.find(body)?.groupValues?.get(1) ?: return null
        if (sid.isEmpty() || gsession.isEmpty()) return null
        return sid to gsession
    }

    fun bindQuery(rid: Int): String = form(listOf("RID" to "$rid", "VER" to "8", "CVER" to "1"))

    fun sessionQuery(sid: String, gsession: String, rid: Int): String = form(
        listOf("SID" to sid, "gsessionid" to gsession, "RID" to "$rid", "VER" to "8", "CVER" to "1"),
    )

    /** "Play this one video" as the lounge's first request of the session (`req0`). */
    fun setPlaylist(videoId: String, startS: Int): String = form(
        listOf(
            "count" to "1",
            "req0__sc" to "setPlaylist",
            "req0__listId" to "",
            "req0__currentTime" to "${startS.coerceAtLeast(0)}",
            "req0__currentIndex" to "-1",
            "req0__audioOnly" to "false",
            "req0__videoId" to videoId,
        ),
    )
}

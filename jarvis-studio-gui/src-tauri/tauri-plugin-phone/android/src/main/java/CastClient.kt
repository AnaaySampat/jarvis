package com.jarvis.phone

import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NoRouteToHostException
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URL
import java.security.SecureRandom
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509TrustManager
import org.json.JSONObject

/** The link to one Cast device: whole CastMessages in and out. */
internal interface CastWire {
    fun send(m: CastMessage)

    /** The next message, or null when none came within [timeoutMs]. Throws when the
     *  link is gone. */
    fun receive(timeoutMs: Int): CastMessage?

    fun close()
}

/**
 * Cast v2 over TLS to port 8009. Cast devices present a certificate they signed
 * themselves, so this one socket trusts any certificate — and so it is opened only to a
 * literal home-network address ([CastProtocol.isPrivateLan]): never a host name, never
 * a public or Tailscale address (docs/SECURITY.md ▸ Google Cast). Nothing secret is
 * sent over it: a link to play and the receiver's commands.
 */
internal class TlsCastWire private constructor(private val socket: SSLSocket) : CastWire {
    private val input: InputStream = socket.inputStream
    private val output: OutputStream = socket.outputStream

    override fun send(m: CastMessage) {
        synchronized(output) {
            output.write(CastProtocol.frame(m))
            output.flush()
        }
    }

    override fun receive(timeoutMs: Int): CastMessage? {
        socket.soTimeout = timeoutMs.coerceAtLeast(1)
        val first = try {
            input.read()
        } catch (_: SocketTimeoutException) {
            return null
        }
        if (first < 0) throw EOFException("The Cast device closed the connection.")
        // A frame that has started arrives whole; a stall inside one is a dead link.
        socket.soTimeout = FRAME_TIMEOUT_MS
        val header = ByteArray(4)
        header[0] = first.toByte()
        readFully(header, 1, 3)
        val n = CastProtocol.frameLength(header)
        if (n < 0) throw EOFException("The Cast device sent a message that's too big.")
        val body = ByteArray(n)
        readFully(body, 0, n)
        return CastProtocol.decode(body) ?: throw EOFException("The Cast device sent a malformed message.")
    }

    private fun readFully(buf: ByteArray, offset: Int, length: Int) {
        var done = 0
        while (done < length) {
            val r = input.read(buf, offset + done, length - done)
            if (r < 0) throw EOFException("The Cast device closed the connection.")
            done += r
        }
    }

    override fun close() {
        try {
            socket.close()
        } catch (_: Exception) {
        }
    }

    companion object {
        const val CONNECT_TIMEOUT_MS = 5_000
        const val FRAME_TIMEOUT_MS = 5_000

        fun open(host: String, port: Int): TlsCastWire {
            if (!CastProtocol.isPrivateLan(host)) {
                throw IllegalArgumentException("Cast only connects to devices on the home network.")
            }
            // A literal address: getByName parses it and asks no DNS server.
            val address = InetAddress.getByName(host.trim().removePrefix("[").removeSuffix("]"))
            // And what it parsed to is private too (nothing that slipped through as a name).
            if (!CastProtocol.isPrivateLan(address.hostAddress ?: "")) {
                throw IllegalArgumentException("Cast only connects to devices on the home network.")
            }
            val raw = Socket()
            try {
                raw.connect(InetSocketAddress(address, port), CONNECT_TIMEOUT_MS)
                val context = SSLContext.getInstance("TLS")
                context.init(null, arrayOf<X509TrustManager>(TrustCastDevice), SecureRandom())
                val ssl = context.socketFactory.createSocket(raw, address.hostAddress, port, true) as SSLSocket
                ssl.soTimeout = FRAME_TIMEOUT_MS
                ssl.startHandshake()
                return TlsCastWire(ssl)
            } catch (e: Exception) {
                try {
                    raw.close()
                } catch (_: Exception) {
                }
                throw e
            }
        }
    }
}

/**
 * Accepts the certificate a Cast device signed itself. Used by [TlsCastWire] alone, which
 * only ever connects to a home-network address; every other TLS connection in the app
 * keeps the system's checks.
 */
private object TrustCastDevice : X509TrustManager {
    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
    override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
}

/** YouTube's lounge API (CastYoutube): true once the video was handed over. */
internal fun interface YoutubeLounge {
    fun play(screenId: String, videoId: String, startS: Int): Boolean
}

/** The lounge over HTTPS (HttpURLConnection; the system's normal certificate checks). */
internal object HttpYoutubeLounge : YoutubeLounge {
    override fun play(screenId: String, videoId: String, startS: Int): Boolean {
        val token = CastYoutube.loungeToken(post(CastYoutube.TOKEN_URL, CastYoutube.tokenRequest(screenId), null))
            ?: return false
        val bind = post(
            "${CastYoutube.BIND_URL}?${CastYoutube.bindQuery(1)}",
            CastYoutube.bindRequest(),
            token,
        )
        val (sid, gsession) = CastYoutube.bindIds(bind) ?: return false
        post(
            "${CastYoutube.BIND_URL}?${CastYoutube.sessionQuery(sid, gsession, 2)}",
            CastYoutube.setPlaylist(videoId, startS),
            token,
        )
        return true
    }

    private fun post(url: String, body: String, loungeToken: String?): String {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.requestMethod = "POST"
            c.connectTimeout = 5_000
            c.readTimeout = 5_000
            c.doOutput = true
            c.setRequestProperty("Origin", "https://www.youtube.com/")
            c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            if (loungeToken != null) c.setRequestProperty(CastYoutube.LOUNGE_HEADER, loungeToken)
            c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            if (c.responseCode !in 200..299) throw java.io.IOException("YouTube answered ${c.responseCode}.")
            return c.inputStream.use { s -> s.readBytes().toString(Charsets.UTF_8).take(64 * 1024) }
        } finally {
            c.disconnect()
        }
    }
}

/**
 * One conversation with a Cast device: virtual connections, requests matched to their
 * replies by requestId, heartbeat PINGs answered while waiting. Waits are bounded by the
 * deadline the caller gives; nothing here waits forever.
 */
internal class CastSession(
    private val wire: CastWire,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private var nextId = 1
    private val connected = mutableListOf<String>()
    private var lastPing = now()

    fun connect(dest: String) {
        if (dest in connected) return
        send(CastProtocol.NS_CONNECTION, dest, CastProtocol.connect())
        connected.add(dest)
    }

    fun send(namespace: String, dest: String, payload: String) {
        wire.send(CastMessage(CastProtocol.SENDER, dest, namespace, payload))
    }

    fun newId(): Int = nextId++

    /**
     * Messages until [accept] takes one (its JSON returned) or [deadline] passes (null).
     * A PING is answered on the way; everything else that isn't taken is skipped.
     */
    fun await(deadline: Long, accept: (CastMessage, JSONObject) -> Boolean): JSONObject? {
        while (true) {
            val left = deadline - now()
            if (left <= 0) return null
            // Our own heartbeat: a device drops a sender it hasn't heard from for a while.
            if (now() - lastPing >= HEARTBEAT_MS) {
                lastPing = now()
                send(CastProtocol.NS_HEARTBEAT, CastProtocol.RECEIVER, CastProtocol.ping())
            }
            val m = wire.receive(left.coerceAtMost(1_000L).toInt()) ?: continue
            val json = CastProtocol.json(m.payload) ?: continue
            if (m.namespace == CastProtocol.NS_HEARTBEAT && CastProtocol.type(json) == "PING") {
                wire.send(CastMessage(CastProtocol.SENDER, m.sourceId, CastProtocol.NS_HEARTBEAT, CastProtocol.pong()))
                continue
            }
            if (accept(m, json)) return json
        }
    }

    /** Send a request and wait for the reply that carries its requestId. */
    fun request(namespace: String, dest: String, build: (Int) -> String, deadline: Long): JSONObject? {
        val id = newId()
        send(namespace, dest, build(id))
        return await(deadline) { m, json ->
            m.namespace == namespace && m.sourceId == dest && CastProtocol.requestId(json) == id
        }
    }

    /** The receiver's status (GET_STATUS), or null when it didn't answer in time. */
    fun receiverStatus(deadline: Long): JSONObject? =
        request(CastProtocol.NS_RECEIVER, CastProtocol.RECEIVER, CastProtocol::getStatus, deadline)

    companion object {
        const val HEARTBEAT_MS = 5_000L
    }

    /** CLOSE every virtual connection (the app keeps running), then the socket. */
    fun close() {
        for (dest in connected.reversed()) {
            try {
                send(CastProtocol.NS_CONNECTION, dest, CastProtocol.close())
            } catch (_: Exception) {
            }
        }
        wire.close()
    }
}

/**
 * Google Cast for "put this on the TV" (docs/ARCHITECTURE.md §6a ▸ Cast): play a link,
 * read what's playing, pause / resume, stop. Every answer is read back from the device:
 * `ok` true for a play only when the receiver's MEDIA_STATUS says PLAYING or BUFFERING
 * (a picture: shown), or for YouTube when the TV's YouTube app is running (`verified`
 * says which). One operation at a time; each has its own deadline.
 */
internal class CastClient(
    private val open: (String, Int) -> CastWire = { h, p -> TlsCastWire.open(h, p) },
    private val lounge: YoutubeLounge = HttpYoutubeLounge,
    private val now: () -> Long = System::currentTimeMillis,
    private val pause: (Long) -> Unit = { Thread.sleep(it) },
) {
    data class Play(
        val host: String,
        val port: Int,
        /** `media` (Default Media Receiver) or `youtube`. */
        val receiver: String,
        val url: String,
        val contentType: String,
        val videoId: String,
        val title: String,
        val startS: Int,
        /** video / audio / image (media only). */
        val kind: String,
    )

    @Synchronized
    fun play(p: Play): JSONObject = session(p.host, p.port, PLAY_MS) { s, deadline ->
        when (p.receiver) {
            "media" -> playMedia(s, p, deadline)
            "youtube" -> playYoutube(s, p, deadline)
            else -> fail("bad_request", "That isn't something I can cast.")
        }
    }

    @Synchronized
    fun status(host: String, port: Int): JSONObject = session(host, port, STATUS_MS) { s, deadline ->
        val rs = s.receiverStatus(deadline) ?: return@session fail("no_answer", "The Cast device didn't answer.")
        val app = CastProtocol.castingApp(CastProtocol.receiverApps(rs) ?: emptyList())
        val out = JSONObject().put("ok", true).put("summary", "")
        CastProtocol.volume(rs)?.let { (level, muted) -> out.put("volume", level).put("muted", muted) }
        if (app == null) return@session out.put("app", "").put("appId", "")
        out.put("app", app.displayName).put("appId", app.appId)
        val media = mediaNow(s, app, deadline)
        if (media != null) {
            out.put("playerState", media.playerState).put("title", media.title).put("contentId", media.contentId)
        }
        out
    }

    /** Stop casting: the app the user cast is closed and the TV goes back to its idle screen. */
    @Synchronized
    fun stop(host: String, port: Int): JSONObject = session(host, port, STATUS_MS) { s, deadline ->
        val rs = s.receiverStatus(deadline) ?: return@session fail("no_answer", "The Cast device didn't answer.")
        val app = CastProtocol.castingApp(CastProtocol.receiverApps(rs) ?: emptyList())
            ?: return@session JSONObject().put("ok", true).put("verified", "nothing_casting").put("summary", "")
        val id = s.newId()
        s.send(CastProtocol.NS_RECEIVER, CastProtocol.RECEIVER, CastProtocol.stop(app.sessionId, id))
        val after = s.await(deadline) { m, json ->
            m.namespace == CastProtocol.NS_RECEIVER &&
                ((CastProtocol.isError(json) && CastProtocol.requestId(json) == id) ||
                    CastProtocol.receiverApps(json)?.none { it.sessionId == app.sessionId } == true)
        }
        when {
            after == null -> fail("unverified", "I asked the Cast device to stop, but it didn't confirm it stopped.")
            CastProtocol.isError(after) -> fail("refused", "The Cast device refused to stop ${app.displayName}.")
            else -> JSONObject().put("ok", true).put("verified", "stopped").put("app", app.displayName).put("summary", "")
        }
    }

    /** Pause or resume what's playing (`pause` / `play`), read back from MEDIA_STATUS. */
    @Synchronized
    fun media(host: String, port: Int, action: String): JSONObject = session(host, port, STATUS_MS) { s, deadline ->
        val command = when (action) {
            "pause" -> "PAUSE"
            "play" -> "PLAY"
            else -> return@session fail("bad_request", "I can only pause or resume on the Cast device.")
        }
        val rs = s.receiverStatus(deadline) ?: return@session fail("no_answer", "The Cast device didn't answer.")
        val app = CastProtocol.castingApp(CastProtocol.receiverApps(rs) ?: emptyList())
            ?: return@session fail("nothing_casting", "Nothing is playing on the Cast device.")
        val before = mediaNow(s, app, deadline)
            ?: return@session fail("no_media", "${app.displayName} on the Cast device isn't playing anything I can control.")
        val want = if (command == "PAUSE") setOf("PAUSED") else setOf("PLAYING", "BUFFERING")
        if (before.playerState in want) {
            return@session JSONObject().put("ok", true).put("verified", "already").put("playerState", before.playerState)
                .put("title", before.title).put("summary", "")
        }
        val id = s.newId()
        s.send(CastProtocol.NS_MEDIA, app.transportId, CastProtocol.mediaCommand(command, before.mediaSessionId, id))
        var state = s.await(deadline) { m, json ->
            m.namespace == CastProtocol.NS_MEDIA && m.sourceId == app.transportId &&
                (CastProtocol.isMediaStatus(json) || (CastProtocol.isError(json) && CastProtocol.requestId(json) == id))
        }?.let { if (CastProtocol.isError(it)) null else CastProtocol.mediaState(it) }
        while (state?.playerState !in want && now() < deadline) {
            pause(POLL_MS)
            state = mediaNow(s, app, deadline) ?: state
        }
        if (state?.playerState in want) {
            JSONObject().put("ok", true).put("verified", "read_back").put("playerState", state?.playerState)
                .put("title", state?.title ?: "").put("summary", "")
        } else {
            fail("unverified", "I asked the Cast device to ${action}, but it still reports ${state?.playerState?.lowercase() ?: "nothing"}.")
        }
    }

    // ── Playing ─────────────────────────────────────────────────────────────────────

    private fun playMedia(s: CastSession, p: Play, deadline: Long): JSONObject {
        val app = launched(s, CastProtocol.DEFAULT_MEDIA_RECEIVER, deadline)
            ?: return fail("launch_failed", "The Cast device didn't open its media player.")
        s.connect(app.transportId)
        val loadId = s.newId()
        s.send(
            CastProtocol.NS_MEDIA,
            app.transportId,
            CastProtocol.load(loadId, app.sessionId, p.url, p.contentType, p.title, p.kind, p.startS),
        )
        val reply = s.await(deadline) { m, json ->
            m.namespace == CastProtocol.NS_MEDIA && m.sourceId == app.transportId &&
                CastProtocol.requestId(json) == loadId
        } ?: return fail("no_answer", "The Cast device didn't answer when I sent it the link.")
        if (CastProtocol.isError(reply)) {
            return fail("load_failed", "The Cast device couldn't play that link (${CastProtocol.type(reply).lowercase()}).")
        }
        var state = CastProtocol.mediaState(reply)
        while (now() < deadline) {
            val st = state
            if (st != null && shown(st, p)) {
                return JSONObject().put("ok", true).put("verified", "playing").put("playerState", st.playerState)
                    .put("title", st.title).put("app", app.displayName).put("summary", "")
            }
            if (st != null && st.playerState == "IDLE" && st.idleReason == "ERROR") {
                return fail("media_error", "The Cast device tried to play it, but the link didn't play.")
            }
            pause(POLL_MS)
            state = mediaNow(s, app, deadline) ?: state
        }
        return fail(
            "unverified",
            "The Cast device took the link, but it didn't report it playing" +
                (state?.playerState?.let { " (it says ${it.lowercase()})" } ?: "") + ".",
        )
    }

    /** Playing (or buffering) this link; a picture is "shown" once the receiver holds it. */
    private fun shown(st: CastMedia, p: Play): Boolean {
        val same = st.contentId.isEmpty() || st.contentId == p.url
        if (!same) return false
        if (st.playerState == "PLAYING" || st.playerState == "BUFFERING") return true
        return p.kind == "image" && st.playerState == "PAUSED"
    }

    private fun playYoutube(s: CastSession, p: Play, deadline: Long): JSONObject {
        if (!CastYoutube.validVideoId(p.videoId)) return fail("bad_request", "That isn't a YouTube video I can cast.")
        val app = launched(s, CastProtocol.YOUTUBE_RECEIVER, deadline)
            ?: return fail("launch_failed", "The Cast device didn't open YouTube.")
        s.connect(app.transportId)
        s.send(CastProtocol.NS_YOUTUBE, app.transportId, CastProtocol.mdxSessionStatus())
        val screen = s.await(minOf(deadline, now() + SCREEN_MS)) { m, json ->
            m.namespace == CastProtocol.NS_YOUTUBE && CastProtocol.screenId(json) != null
        }?.let { CastProtocol.screenId(it) }
        val sent = screen != null && try {
            lounge.play(screen, p.videoId, p.startS)
        } catch (_: Exception) {
            false
        }
        if (!sent) {
            return fail("youtube_send_failed", "YouTube opened on the Cast device, but I couldn't hand it the video.")
                .put("app", app.displayName)
        }
        // Read back: the YouTube receiver reports its player on the media namespace.
        while (now() < deadline) {
            val st = mediaNow(s, app, deadline)
            if (st != null && st.contentId == p.videoId && (st.playerState == "PLAYING" || st.playerState == "BUFFERING")) {
                return JSONObject().put("ok", true).put("verified", "playing").put("playerState", st.playerState)
                    .put("title", st.title).put("app", app.displayName).put("summary", "")
            }
            pause(POLL_MS)
        }
        val rs = s.receiverStatus(now() + 3_000)
        val running = rs != null &&
            CastProtocol.receiverApps(rs)?.any { it.appId == CastProtocol.YOUTUBE_RECEIVER } == true
        return if (running) {
            JSONObject().put("ok", true).put("verified", "app_running").put("app", app.displayName).put("summary", "")
        } else {
            fail("unverified", "I sent the video, but YouTube isn't running on the Cast device any more.")
        }
    }

    /** The app running with a transport to talk to: already running, or launched now. */
    private fun launched(s: CastSession, appId: String, deadline: Long): CastApp? {
        val rs = s.receiverStatus(deadline) ?: return null
        CastProtocol.receiverApps(rs)?.firstOrNull { it.appId == appId && it.transportId.isNotEmpty() }
            ?.let { return it }
        val id = s.newId()
        s.send(CastProtocol.NS_RECEIVER, CastProtocol.RECEIVER, CastProtocol.launch(appId, id))
        var found: CastApp? = null
        s.await(minOf(deadline, now() + LAUNCH_MS)) { m, json ->
            if (m.namespace != CastProtocol.NS_RECEIVER) return@await false
            if (CastProtocol.isError(json) && CastProtocol.requestId(json) == id) return@await true
            found = CastProtocol.receiverApps(json)?.firstOrNull { it.appId == appId && it.transportId.isNotEmpty() }
            found != null
        }
        return found
    }

    /** The app's current media session, if it reports one. */
    private fun mediaNow(s: CastSession, app: CastApp, deadline: Long): CastMedia? {
        if (app.transportId.isEmpty()) return null
        if (app.namespaces.isNotEmpty() && CastProtocol.NS_MEDIA !in app.namespaces) return null
        s.connect(app.transportId)
        val reply = s.request(
            CastProtocol.NS_MEDIA,
            app.transportId,
            CastProtocol::getStatus,
            minOf(deadline, now() + 3_000),
        ) ?: return null
        return CastProtocol.mediaState(reply)
    }

    // ── One connection per operation ────────────────────────────────────────────────

    private fun session(host: String, port: Int, budgetMs: Long, body: (CastSession, Long) -> JSONObject): JSONObject {
        if (!CastProtocol.isPrivateLan(host)) {
            return fail("not_lan", "That Cast device isn't on the home network, so I won't connect to it.")
        }
        val wire = try {
            open(host, port)
        } catch (e: Exception) {
            return fail("unreachable", describe(e, host))
        }
        val s = CastSession(wire, now)
        return try {
            s.connect(CastProtocol.RECEIVER)
            body(s, now() + budgetMs)
        } catch (e: Exception) {
            fail("unreachable", describe(e, host))
        } finally {
            s.close()
        }
    }

    companion object {
        const val PLAY_MS = 25_000L
        const val STATUS_MS = 8_000L
        const val LAUNCH_MS = 15_000L
        const val SCREEN_MS = 6_000L
        const val POLL_MS = 1_000L

        fun fail(error: String, summary: String): JSONObject =
            JSONObject().put("ok", false).put("error", error).put("summary", summary)

        /** Why a Cast device couldn't be reached, in the words TvAdb.describe uses. */
        fun describe(e: Exception, host: String): String = when (e) {
            is SocketTimeoutException -> "The Cast device at $host didn't answer in time."
            is ConnectException, is NoRouteToHostException -> "I can't reach the Cast device at $host. Is it on, and on the same Wi-Fi?"
            is EOFException -> "The Cast device at $host closed the connection."
            is IllegalArgumentException -> e.message ?: "That isn't a Cast device address."
            else -> "I can't reach the Cast device at $host (${e.javaClass.simpleName})."
        }
    }
}

package com.jarvis.phone

import java.net.ConnectException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A pretend Cast device behind a [CastWire]: it answers the receiver, media and YouTube
 *  namespaces the way a Chromecast does, from a script of player states. Time is fake:
 *  an empty receive moves the clock on, so every deadline is reached at once. */
private class FakeCastDevice(
    /** The player states GET_STATUS / LOAD report, in turn (the last one repeats). */
    states: List<String> = listOf("BUFFERING", "PLAYING"),
    private val launchOk: Boolean = true,
    private val loadError: String = "",
    private val stopWorks: Boolean = true,
    /** The YouTube receiver reports its player (contentId = the video id). */
    private val youtubeReports: Boolean = true,
    private val pingFirst: Boolean = false,
) : CastWire {
    var t = 0L
    val sent = mutableListOf<CastMessage>()
    private val inbox = ArrayDeque<CastMessage>()
    private val states = ArrayDeque(states)
    private var state = ""
    private var contentId = ""
    val apps = mutableListOf<JSONObject>()
    var closed = false

    init {
        if (pingFirst) inbox.add(msg("receiver-0", CastProtocol.NS_HEARTBEAT, JSONObject().put("type", "PING")))
    }

    fun running(appId: String, transport: String = "t-$appId") {
        val ns = JSONArray().put(JSONObject().put("name", CastProtocol.NS_MEDIA))
        if (appId == CastProtocol.YOUTUBE_RECEIVER) ns.put(JSONObject().put("name", CastProtocol.NS_YOUTUBE))
        apps.add(
            JSONObject().put("appId", appId).put("displayName", if (appId == CastProtocol.YOUTUBE_RECEIVER) "YouTube" else "Default Media Receiver")
                .put("sessionId", "s-$appId").put("transportId", transport).put("namespaces", ns),
        )
    }

    private fun msg(from: String, ns: String, json: JSONObject) = CastMessage(from, "sender-0", ns, json.toString())

    private fun receiverStatus(id: Int) = JSONObject().put("type", "RECEIVER_STATUS").put("requestId", id)
        .put("status", JSONObject().put("applications", JSONArray(apps)).put("volume", JSONObject().put("level", 0.5).put("muted", false)))

    private fun nextState(): String {
        if (states.isNotEmpty()) state = states.removeFirst()
        return state
    }

    private fun mediaStatus(id: Int, s: String) = JSONObject().put("type", "MEDIA_STATUS").put("requestId", id).put(
        "status",
        JSONArray().put(
            JSONObject().put("mediaSessionId", 1).put("playerState", s).put(
                "media",
                JSONObject().put("contentId", contentId).put("metadata", JSONObject().put("title", "Clip")),
            ),
        ),
    )

    override fun send(m: CastMessage) {
        sent.add(m)
        val j = JSONObject(m.payload)
        val id = j.optInt("requestId", 0)
        when (m.namespace) {
            CastProtocol.NS_RECEIVER -> when (j.getString("type")) {
                "GET_STATUS" -> inbox.add(msg("receiver-0", m.namespace, receiverStatus(id)))
                "LAUNCH" -> if (launchOk) {
                    running(j.getString("appId"))
                    inbox.add(msg("receiver-0", m.namespace, receiverStatus(0)))
                    inbox.add(msg("receiver-0", m.namespace, receiverStatus(id)))
                } else {
                    inbox.add(msg("receiver-0", m.namespace, JSONObject().put("type", "LAUNCH_ERROR").put("requestId", id)))
                }
                "STOP" -> {
                    if (stopWorks) apps.removeAll { it.getString("sessionId") == j.getString("sessionId") }
                    inbox.add(msg("receiver-0", m.namespace, receiverStatus(id)))
                }
            }
            CastProtocol.NS_MEDIA -> {
                val app = apps.firstOrNull { it.getString("transportId") == m.destinationId } ?: return
                val youtube = app.getString("appId") == CastProtocol.YOUTUBE_RECEIVER
                when (j.getString("type")) {
                    "LOAD" -> if (loadError.isNotEmpty()) {
                        inbox.add(msg(m.destinationId, m.namespace, JSONObject().put("type", loadError).put("requestId", id)))
                    } else {
                        contentId = j.getJSONObject("media").getString("contentId")
                        inbox.add(msg(m.destinationId, m.namespace, mediaStatus(id, nextState())))
                    }
                    "GET_STATUS" -> if (youtube && !youtubeReports) {
                        inbox.add(msg(m.destinationId, m.namespace, JSONObject().put("type", "MEDIA_STATUS").put("requestId", id).put("status", JSONArray())))
                    } else {
                        inbox.add(msg(m.destinationId, m.namespace, mediaStatus(id, nextState())))
                    }
                    "PAUSE" -> {
                        state = "PAUSED"
                        states.clear()
                        inbox.add(msg(m.destinationId, m.namespace, mediaStatus(id, state)))
                    }
                    "PLAY" -> {
                        state = "PLAYING"
                        states.clear()
                        inbox.add(msg(m.destinationId, m.namespace, mediaStatus(id, state)))
                    }
                }
            }
            CastProtocol.NS_YOUTUBE -> if (j.optString("type") == "getMdxSessionStatus") {
                contentId = "dQw4w9WgXcQ"
                inbox.add(
                    msg(m.destinationId, m.namespace, JSONObject().put("type", "mdxSessionStatus").put("data", JSONObject().put("screenId", "screen-1"))),
                )
            }
        }
    }

    override fun receive(timeoutMs: Int): CastMessage? {
        val m = inbox.removeFirstOrNull()
        if (m == null) t += timeoutMs
        return m
    }

    override fun close() {
        closed = true
    }
}

class CastClientTest {

    private fun client(dev: FakeCastDevice, lounge: YoutubeLounge = YoutubeLounge { _, _, _ -> true }) =
        CastClient(open = { _, _ -> dev }, lounge = lounge, now = { dev.t }, pause = { dev.t += it })

    private fun media(url: String = "http://192.168.1.9/a.mp4", kind: String = "video") =
        CastClient.Play("192.168.1.30", 8009, "media", url, "video/mp4", "", "Clip", 0, kind)

    private val youtube = CastClient.Play("192.168.1.30", 8009, "youtube", "https://youtu.be/dQw4w9WgXcQ", "", "dQw4w9WgXcQ", "", 30, "")

    @Test
    fun playsALinkAndOnlySaysSoOnceTheTvReportsPlaying() {
        val dev = FakeCastDevice(states = listOf("BUFFERING"))
        val r = client(dev).play(media())
        assertTrue(r.toString(), r.getBoolean("ok"))
        assertEquals("playing", r.getString("verified"))
        assertEquals("BUFFERING", r.getString("playerState"))
        // Launched the Default Media Receiver, connected to its transport, then loaded.
        val types = dev.sent.map { JSONObject(it.payload).optString("type") }
        assertEquals(listOf("CONNECT", "GET_STATUS", "LAUNCH", "CONNECT", "LOAD"), types.take(5))
        assertEquals("CC1AD845", JSONObject(dev.sent[2].payload).getString("appId"))
        assertEquals("t-CC1AD845", dev.sent[3].destinationId)
        assertTrue(dev.closed)
        assertEquals("CLOSE", JSONObject(dev.sent.last().payload).getString("type"))
    }

    @Test
    fun aRunningMediaReceiverIsReused() {
        val dev = FakeCastDevice(states = listOf("PLAYING")).also { it.running(CastProtocol.DEFAULT_MEDIA_RECEIVER) }
        val r = client(dev).play(media())
        assertTrue(r.getBoolean("ok"))
        assertFalse(dev.sent.any { JSONObject(it.payload).optString("type") == "LAUNCH" })
    }

    @Test
    fun aLinkThatNeverPlaysIsNotASuccess() {
        val dev = FakeCastDevice(states = listOf("IDLE"))
        val r = client(dev).play(media())
        assertFalse(r.getBoolean("ok"))
        assertEquals("unverified", r.getString("error"))
        val failed = client(FakeCastDevice(loadError = "LOAD_FAILED")).play(media())
        assertFalse(failed.getBoolean("ok"))
        assertEquals("load_failed", failed.getString("error"))
        val noLaunch = client(FakeCastDevice(launchOk = false)).play(media())
        assertEquals("launch_failed", noLaunch.getString("error"))
    }

    @Test
    fun aPictureCountsOnceTheReceiverHoldsIt() {
        val dev = FakeCastDevice(states = listOf("PAUSED"))
        val r = client(dev).play(media("http://192.168.1.9/qr.png", "image"))
        assertTrue(r.getBoolean("ok"))
        val video = client(FakeCastDevice(states = listOf("PAUSED"))).play(media())
        assertFalse(video.getBoolean("ok"))
    }

    @Test
    fun youtubeIsLaunchedHandedTheVideoAndReadBack() {
        val dev = FakeCastDevice(states = listOf("PLAYING"))
        var asked: Triple<String, String, Int>? = null
        val r = client(dev, YoutubeLounge { s, v, t -> asked = Triple(s, v, t); true }).play(youtube)
        assertTrue(r.toString(), r.getBoolean("ok"))
        assertEquals("playing", r.getString("verified"))
        assertEquals(Triple("screen-1", "dQw4w9WgXcQ", 30), asked)
        assertEquals("233637DE", JSONObject(dev.sent.first { JSONObject(it.payload).optString("type") == "LAUNCH" }.payload).getString("appId"))
    }

    @Test
    fun youtubeRunningWithoutAPlayerReportIsSaidAsSuch() {
        val r = client(FakeCastDevice(youtubeReports = false)).play(youtube)
        assertTrue(r.getBoolean("ok"))
        assertEquals("app_running", r.getString("verified"))
        val refused = client(FakeCastDevice(), YoutubeLounge { _, _, _ -> false }).play(youtube)
        assertFalse(refused.getBoolean("ok"))
        assertEquals("youtube_send_failed", refused.getString("error"))
        val thrown = client(FakeCastDevice(), YoutubeLounge { _, _, _ -> throw java.io.IOException("403") }).play(youtube)
        assertEquals("youtube_send_failed", thrown.getString("error"))
        val bad = client(FakeCastDevice()).play(youtube.copy(videoId = "nope"))
        assertEquals("bad_request", bad.getString("error"))
    }

    @Test
    fun statusSaysWhatIsCasting() {
        val idle = client(FakeCastDevice()).status("192.168.1.30", 8009)
        assertTrue(idle.getBoolean("ok"))
        assertEquals("", idle.getString("app"))
        assertEquals(0.5, idle.getDouble("volume"), 0.001)
        val dev = FakeCastDevice(states = listOf("PLAYING")).also { it.running(CastProtocol.DEFAULT_MEDIA_RECEIVER) }
        val busy = client(dev).status("192.168.1.30", 8009)
        assertEquals("Default Media Receiver", busy.getString("app"))
        assertEquals("PLAYING", busy.getString("playerState"))
        assertEquals("Clip", busy.getString("title"))
    }

    @Test
    fun stopIsReadBackFromTheReceiver() {
        val dev = FakeCastDevice().also { it.running(CastProtocol.DEFAULT_MEDIA_RECEIVER) }
        val r = client(dev).stop("192.168.1.30", 8009)
        assertTrue(r.getBoolean("ok"))
        assertEquals("stopped", r.getString("verified"))
        assertEquals("nothing_casting", client(FakeCastDevice()).stop("192.168.1.30", 8009).getString("verified"))
        val stuck = FakeCastDevice(stopWorks = false).also { it.running(CastProtocol.DEFAULT_MEDIA_RECEIVER) }
        assertFalse(client(stuck).stop("192.168.1.30", 8009).getBoolean("ok"))
    }

    @Test
    fun pauseAndResumeAreReadBack() {
        val dev = FakeCastDevice(states = listOf("PLAYING")).also { it.running(CastProtocol.DEFAULT_MEDIA_RECEIVER) }
        val paused = client(dev).media("192.168.1.30", 8009, "pause")
        assertTrue(paused.getBoolean("ok"))
        assertEquals("PAUSED", paused.getString("playerState"))
        val again = client(dev).media("192.168.1.30", 8009, "pause")
        assertEquals("already", again.getString("verified"))
        val resumed = client(dev).media("192.168.1.30", 8009, "play")
        assertEquals("PLAYING", resumed.getString("playerState"))
        assertEquals("nothing_casting", client(FakeCastDevice()).media("192.168.1.30", 8009, "pause").getString("error"))
        assertEquals("bad_request", client(dev).media("192.168.1.30", 8009, "rewind").getString("error"))
    }

    @Test
    fun onlyTheHomeNetworkAndHonestFailures() {
        var opened = false
        val c = CastClient(open = { _, _ -> opened = true; FakeCastDevice() })
        assertEquals("not_lan", c.play(media().copy(host = "8.8.8.8")).getString("error"))
        assertEquals("not_lan", c.status("100.101.1.2", 8009).getString("error"))
        assertFalse(opened)
        val down = CastClient(open = { _, _ -> throw ConnectException("refused") })
        val r = down.status("192.168.1.30", 8009)
        assertFalse(r.getBoolean("ok"))
        assertEquals("unreachable", r.getString("error"))
        assertTrue(r.getString("summary").contains("192.168.1.30"))
    }

    @Test
    fun answersTheDevicesHeartbeat() {
        val dev = FakeCastDevice(pingFirst = true)
        client(dev).status("192.168.1.30", 8009)
        assertTrue(dev.sent.any { it.namespace == CastProtocol.NS_HEARTBEAT && JSONObject(it.payload).getString("type") == "PONG" })
    }

    @Test
    fun theTrustAllSocketOpensOnlyToALiteralHomeAddress() {
        for (host in listOf("8.8.8.8", "100.64.0.1", "example.com", "localhost", "fe80:example")) {
            val refused = try {
                TlsCastWire.open(host, 8009)
                false
            } catch (e: IllegalArgumentException) {
                true
            }
            assertTrue(host, refused)
        }
    }
}

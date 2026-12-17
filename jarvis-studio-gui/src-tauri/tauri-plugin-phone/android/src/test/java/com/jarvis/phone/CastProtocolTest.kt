package com.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CastProtocolTest {

    private val connect = CastMessage(
        CastProtocol.SENDER,
        CastProtocol.RECEIVER,
        CastProtocol.NS_CONNECTION,
        "{\"type\":\"CONNECT\"}",
    )

    @Test
    fun encodesTheCastMessageProtobufByHand() {
        val bytes = CastProtocol.encode(connect)
        val expected = byteArrayOf(0x08, 0x00, 0x12, 8) + "sender-0".toByteArray() +
            byteArrayOf(0x1a, 10) + "receiver-0".toByteArray() +
            byteArrayOf(0x22, CastProtocol.NS_CONNECTION.length.toByte()) + CastProtocol.NS_CONNECTION.toByteArray() +
            byteArrayOf(0x28, 0x00, 0x32, 18) + "{\"type\":\"CONNECT\"}".toByteArray()
        assertArrayEquals(expected, bytes)
        assertEquals(connect, CastProtocol.decode(bytes))
    }

    @Test
    fun framesWithAFourByteBigEndianLength() {
        val long = connect.copy(payload = "x".repeat(300))
        val frame = CastProtocol.frame(long)
        val body = CastProtocol.encode(long)
        assertEquals(body.size + 4, frame.size)
        assertEquals(body.size, CastProtocol.frameLength(frame.copyOfRange(0, 4)))
        assertArrayEquals(body, frame.copyOfRange(4, frame.size))
        // 300 bytes needs a two-byte varint length.
        assertEquals(long, CastProtocol.decode(body))
        assertEquals(-1, CastProtocol.frameLength(byteArrayOf(0, 0, 0, 0)))
        assertEquals(-1, CastProtocol.frameLength(byteArrayOf(0x7f, 0, 0, 0)))
        assertEquals(-1, CastProtocol.frameLength(byteArrayOf(1, 2)))
    }

    @Test
    fun decodesUnknownFieldsAndRefusesBrokenOnes() {
        // An unknown varint field (9) and fixed64 (10) before the namespace are skipped.
        val extra = byteArrayOf(0x48, 0x05, 0x51, 1, 2, 3, 4, 5, 6, 7, 8) + CastProtocol.encode(connect)
        assertEquals(connect, CastProtocol.decode(extra))
        val cut = CastProtocol.encode(connect).copyOfRange(0, 20)
        assertNull(CastProtocol.decode(cut))
        assertNull(CastProtocol.decode(byteArrayOf(0x12, 0x7f, 0x01)))
        // No namespace: not a Cast message.
        assertNull(CastProtocol.decode(byteArrayOf(0x08, 0x00)))
        assertNull(CastProtocol.decode(byteArrayOf(0x0b)))
    }

    @Test
    fun buildsTheNamespaceMessages() {
        assertEquals("GET_STATUS", JSONObject(CastProtocol.getStatus(4)).getString("type"))
        assertEquals(4, JSONObject(CastProtocol.getStatus(4)).getInt("requestId"))
        val launch = JSONObject(CastProtocol.launch(CastProtocol.DEFAULT_MEDIA_RECEIVER, 2))
        assertEquals("LAUNCH", launch.getString("type"))
        assertEquals("CC1AD845", launch.getString("appId"))
        val load = JSONObject(CastProtocol.load(7, "s1", "http://192.168.1.9/a.mp3", "audio/mpeg", "Song", "audio", 12))
        assertEquals("LOAD", load.getString("type"))
        assertEquals("s1", load.getString("sessionId"))
        assertEquals(12, load.getInt("currentTime"))
        assertTrue(load.getBoolean("autoplay"))
        val media = load.getJSONObject("media")
        assertEquals("http://192.168.1.9/a.mp3", media.getString("contentId"))
        assertEquals("audio/mpeg", media.getString("contentType"))
        assertEquals(3, media.getJSONObject("metadata").getInt("metadataType"))
        assertEquals(4, JSONObject(CastProtocol.load(1, "s", "u", "image/png", "", "image", 0))
            .getJSONObject("media").getJSONObject("metadata").getInt("metadataType"))
        val pause = JSONObject(CastProtocol.mediaCommand("PAUSE", 3, 9))
        assertEquals(3, pause.getInt("mediaSessionId"))
        assertEquals("STOP", JSONObject(CastProtocol.stop("s1", 1)).getString("type"))
    }

    @Test
    fun readsTheReceiverAndMediaStatuses() {
        val rs = JSONObject(
            """{"type":"RECEIVER_STATUS","requestId":3,"status":{"volume":{"level":0.4,"muted":false},
            "applications":[{"appId":"E8C28D3C","displayName":"Backdrop","isIdleScreen":true,"sessionId":"b","transportId":"tb"},
            {"appId":"CC1AD845","displayName":"Default\u0007 Media Receiver","sessionId":"s1","transportId":"t1",
            "namespaces":[{"name":"urn:x-cast:com.google.cast.media"}]}]}}""",
        )
        val apps = CastProtocol.receiverApps(rs)!!
        assertEquals(2, apps.size)
        assertTrue(apps[0].idle)
        val casting = CastProtocol.castingApp(apps)!!
        assertEquals("t1", casting.transportId)
        assertEquals("Default Media Receiver", casting.displayName)
        assertEquals(listOf(CastProtocol.NS_MEDIA), casting.namespaces)
        assertEquals(0.4 to false, CastProtocol.volume(rs))
        assertEquals(3, CastProtocol.requestId(rs))
        assertNull(CastProtocol.receiverApps(JSONObject("{\"type\":\"MEDIA_STATUS\"}")))
        assertEquals(emptyList<CastApp>(), CastProtocol.receiverApps(JSONObject("{\"type\":\"RECEIVER_STATUS\",\"status\":{}}")))

        val ms = JSONObject(
            """{"type":"MEDIA_STATUS","requestId":5,"status":[{"mediaSessionId":2,"playerState":"PLAYING",
            "media":{"contentId":"abc","metadata":{"title":"Clip"}}}]}""",
        )
        val m = CastProtocol.mediaState(ms)!!
        assertEquals(2, m.mediaSessionId)
        assertEquals("PLAYING", m.playerState)
        assertEquals("abc", m.contentId)
        assertEquals("Clip", m.title)
        assertNull(CastProtocol.mediaState(JSONObject("{\"type\":\"MEDIA_STATUS\",\"status\":[]}")))
        assertTrue(CastProtocol.isError(JSONObject("{\"type\":\"LOAD_FAILED\"}")))
        assertFalse(CastProtocol.isError(ms))
        assertEquals("sc1", CastProtocol.screenId(JSONObject("{\"type\":\"mdxSessionStatus\",\"data\":{\"screenId\":\"sc1\"}}")))
        assertNull(CastProtocol.screenId(JSONObject("{\"type\":\"mdxSessionStatus\",\"data\":{}}")))
        assertNull(CastProtocol.json("not json"))
    }

    @Test
    fun aCastSocketGoesOnlyToTheHomeNetwork() {
        for (ok in listOf("192.168.1.20", "10.0.0.5", "172.16.4.1", "172.31.255.1", "169.254.3.3", "fe80::1", "[fe80::1%wlan0]", "fd12:3456::9")) {
            assertTrue(ok, CastProtocol.isPrivateLan(ok))
        }
        for (no in listOf("8.8.8.8", "172.32.0.1", "100.101.1.2", "chromecast.local", "evil.example", "::1", "2001:db8::1", "999.168.1.1", "", "192.168.1")) {
            assertFalse(no, CastProtocol.isPrivateLan(no))
        }
    }

    @Test
    fun aDeviceIsReadFromItsTxtRecord() {
        val attrs = mapOf<String, ByteArray?>(
            "id" to "a1b2c3d4e5f6".toByteArray(),
            "fn" to "Living\nRoom TV".toByteArray(),
            "md" to "Chromecast".toByteArray(),
        )
        val d = CastProtocol.device(attrs, "Chromecast-a1b2", "192.168.1.30", 8009)!!
        assertEquals(CastDevice("a1b2c3d4e5f6", "LivingRoom TV", "Chromecast", "192.168.1.30", 8009), d)
        val bare = CastProtocol.device(emptyMap(), "Chromecast-a1b2", "192.168.1.30", 8009)!!
        assertEquals("Chromecast-a1b2", bare.name)
        assertEquals("Chromecast-a1b2", bare.id)
        assertNull(CastProtocol.device(attrs, "x", "8.8.8.8", 8009))
        assertNull(CastProtocol.device(attrs, "x", "192.168.1.30", 0))
        val long = CastProtocol.device(mapOf("fn" to "y".repeat(500).toByteArray()), "x", "10.0.0.2", 8009)!!
        assertEquals(60, long.name.length)
        // The id is what the app keys the chosen device on: plain ASCII letters, digits, '-'.
        val odd = CastProtocol.device(mapOf("id" to "ab cd/é-9".toByteArray()), "x", "10.0.0.2", 8009)!!
        assertEquals("abcd-9", odd.id)
        assertEquals("Living Room", CastProtocol.device(emptyMap(), "Living Room", "10.0.0.2", 8009)!!.name)
        assertEquals("LivingRoom", CastProtocol.device(emptyMap(), "Living Room", "10.0.0.2", 8009)!!.id)
        assertNull(CastProtocol.device(emptyMap(), "é", "10.0.0.2", 8009))
        val json = CastProtocol.devicesJson(listOf(d)).getJSONObject(0)
        assertEquals("LivingRoom TV", json.getString("name"))
        assertEquals(8009, json.getInt("port"))
    }

    @Test
    fun youtubeLoungeRequestsAndReplies() {
        assertTrue(CastYoutube.validVideoId("dQw4w9WgXcQ"))
        assertFalse(CastYoutube.validVideoId("dQw4w9WgXc"))
        assertFalse(CastYoutube.validVideoId("dQw4w9WgXc&"))
        assertEquals("screen_ids=abc+d", CastYoutube.tokenRequest("abc d"))
        assertEquals("tok", CastYoutube.loungeToken("{\"screens\":[{\"loungeToken\":\"tok\"}]}"))
        assertNull(CastYoutube.loungeToken("{\"screens\":[]}"))
        assertNull(CastYoutube.loungeToken("<html>"))
        val bind = "123\n[[0,[\"c\",\"SID123\",\"\",8]],[1,[\"S\",\"GS456\"]]]"
        assertEquals("SID123" to "GS456", CastYoutube.bindIds(bind))
        assertNull(CastYoutube.bindIds("nothing"))
        val playlist = CastYoutube.setPlaylist("dQw4w9WgXcQ", 30)
        assertTrue(playlist.contains("req0__sc=setPlaylist"))
        assertTrue(playlist.contains("req0__videoId=dQw4w9WgXcQ"))
        assertTrue(playlist.contains("req0__currentTime=30"))
        assertTrue(CastYoutube.bindRequest().contains("pairing_type=cast"))
        assertEquals("SID=a&gsessionid=b&RID=2&VER=8&CVER=1", CastYoutube.sessionQuery("a", "b", 2))
        assertNotNull(CastYoutube.bindQuery(1))
    }
}

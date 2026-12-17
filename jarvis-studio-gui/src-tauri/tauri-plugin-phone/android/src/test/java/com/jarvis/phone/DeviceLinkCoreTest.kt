package com.jarvis.phone

import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceLinkCoreTest {

    @Test
    fun appsInstallersAndScriptsAreRefusedByNameOrType() {
        assertTrue(DeviceLinkCore.blocked("JARVIS.APK", "application/octet-stream"))
        assertTrue(DeviceLinkCore.blocked("setup.exe. ", "application/octet-stream"))
        assertTrue(DeviceLinkCore.blocked("notes.txt", "application/x-msdownload"))
        assertTrue(DeviceLinkCore.blocked("run.ps1", "text/plain"))
        assertFalse(DeviceLinkCore.blocked("circular.pdf", "application/pdf"))
        assertFalse(DeviceLinkCore.blocked("README", "text/plain"))
        assertEquals(35, DeviceLinkCore.BLOCKED_EXTENSIONS.size)
        assertEquals(11, DeviceLinkCore.BLOCKED_MEDIA_TYPES.size)
    }

    @Test
    fun aNameWithAPathIsRefusedNotRenamed() {
        assertEquals("circular.pdf", DeviceLinkCore.plainName("circular.pdf"))
        assertNull(DeviceLinkCore.plainName("../../evil.pdf"))
        assertNull(DeviceLinkCore.plainName("C:evil.pdf"))
        assertNull(DeviceLinkCore.plainName("a\\b.pdf"))
        assertNull(DeviceLinkCore.plainName(".."))
        assertNull(DeviceLinkCore.plainName("a\u0007b.pdf"))
        assertNull(DeviceLinkCore.plainName("x".repeat(201)))
        assertEquals("hidden", DeviceLinkCore.plainName(".hidden."))
    }

    @Test
    fun aSavedNameNeverReplacesAnother() {
        val taken = setOf("photo.jpg", "photo (2).jpg")
        assertEquals("photo (3).jpg", DeviceLinkCore.uniqueName("photo.jpg") { it in taken })
        assertEquals("notes", DeviceLinkCore.uniqueName("notes") { false })
        assertEquals("notes (2)", DeviceLinkCore.uniqueName("notes") { it == "notes" })
    }

    @Test
    fun onlyHttpLinksAreOpened() {
        assertTrue(DeviceLinkCore.isHttpUrl("https://school.example/circular.pdf"))
        assertFalse(DeviceLinkCore.isHttpUrl("file:///C:/Windows/system32"))
        assertFalse(DeviceLinkCore.isHttpUrl("javascript:alert(1)"))
        assertFalse(DeviceLinkCore.isHttpUrl("intent://scan#Intent;end"))
        assertFalse(DeviceLinkCore.isHttpUrl("https://a.example/x y"))
        assertFalse(DeviceLinkCore.isHttpUrl("https://a.example/" + "x".repeat(2_040)))
    }

    @Test
    fun theTitleIsOneLine() {
        assertEquals("Notes for today", DeviceLinkCore.title("Notes\nfor\ttoday"))
        assertEquals("x".repeat(80) + "…", DeviceLinkCore.title("x".repeat(100)))
    }

    @Test
    fun theChecksumIsLowerHex() {
        val digest = MessageDigest.getInstance("SHA-256").digest("abc".toByteArray())
        val hex = DeviceLinkCore.hex(digest)
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", hex)
        assertTrue(DeviceLinkCore.validSha256(hex))
        assertFalse(DeviceLinkCore.validSha256(hex.uppercase()))
        assertTrue(DeviceLinkCore.validId("art_golden_1"))
        assertFalse(DeviceLinkCore.validId("..\\x"))
    }
}

package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MediaPickTest {

    @Test
    fun oneAttachmentIsASendAndSeveralASendMultiple() {
        val one = MediaPick.share(listOf("image/jpeg"), "919800000000")
        assertEquals("android.intent.action.SEND", one.action)
        assertEquals("image/jpeg", one.type)
        assertEquals("919800000000@s.whatsapp.net", one.jid)
        val three = MediaPick.share(listOf("image/jpeg", "image/png", "image/jpeg"), "15550100")
        assertEquals("android.intent.action.SEND_MULTIPLE", three.action)
        assertEquals("image/*", three.type)
    }

    @Test
    fun withoutANumberWhatsAppAsksWhichChat() {
        assertNull(MediaPick.share(listOf("image/jpeg"), null).jid)
        assertNull(MediaPick.share(listOf("image/jpeg"), " ").jid)
    }

    @Test
    fun theShareCarriesTheTypeTheyAllHave() {
        assertEquals("video/mp4", MediaPick.commonType(listOf("video/mp4", "VIDEO/MP4")))
        assertEquals("*/*", MediaPick.commonType(listOf("image/jpeg", "video/mp4")))
        assertEquals("text/html", MediaPick.commonType(listOf("text/html")))
        assertEquals(MediaPick.OCTET, MediaPick.commonType(emptyList()))
    }

    @Test
    fun whatWasPickedIsSaidPlainly() {
        assertEquals("1 photo", MediaPick.label(listOf("image/jpeg")))
        assertEquals("3 photos", MediaPick.label(listOf("image/jpeg", "image/png", "image/heic")))
        assertEquals("2 videos", MediaPick.label(listOf("video/mp4", "video/3gpp")))
        assertEquals("2 photos and 1 video", MediaPick.label(listOf("image/jpeg", "video/mp4", "image/png")))
        assertEquals("2 files", MediaPick.label(listOf("image/jpeg", "application/pdf")))
    }

    @Test
    fun savedNamesKeepThePickOrderAndATypeTheNameSays() {
        assertEquals("001-IMG_2041.jpg", MediaPick.savedName(0, "IMG_2041.jpg", null))
        assertEquals("002-1000012345.jpg", MediaPick.savedName(1, "1000012345", "jpg"))
        assertEquals("010-item.mp4", MediaPick.savedName(9, null, ".mp4"))
        assertEquals("003-passwd", MediaPick.savedName(2, "../../etc/passwd", null))
        assertEquals("IMG_2041.jpg", MediaPick.shownName("001-IMG_2041.jpg"))
        assertEquals("abc.jpg", MediaPick.shownName("abc.jpg"))
        // Sorting the folder's names gives back the order picked.
        val names = (0 until 12).map { MediaPick.savedName(it, "p", "jpg") }.shuffled().sorted()
        assertEquals((0 until 12).map { MediaPick.savedName(it, "p", "jpg") }, names)
    }

    @Test
    fun aPickIsCopiedOnlyWithRoomToSpare() {
        assertTrue(MediaPick.fits(400, 1_000))
        assertFalse(MediaPick.fits(600, 1_000))
    }
}

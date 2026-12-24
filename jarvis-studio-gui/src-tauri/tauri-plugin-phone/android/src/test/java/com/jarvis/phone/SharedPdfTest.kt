package com.jarvis.phone

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream

class SharedPdfTest {
    private val own = setOf("com.jarvis.app.fileprovider", "com.jarvis.app.androidx-startup")

    private fun pdf(size: Int, before: Int = 0) =
        ByteArray(before + size).also { "%PDF-1.7".toByteArray().copyInto(it, before) }

    private fun copy(bytes: ByteArray, max: Long): Pair<SharedPdf.Copied, ByteArray> {
        val out = ByteArrayOutputStream()
        return SharedPdf.copy(ByteArrayInputStream(bytes), out, max) to out.toByteArray()
    }

    @Test fun theTypeIsAPdfHoweverItIsWritten() {
        for (t in listOf("application/pdf", "Application/PDF", "application/pdf; charset=binary")) assertTrue(t, SharedPdf.isPdfType(t))
        for (t in listOf(null, "", "text/plain", "application/pdfx", "*/*")) assertFalse("$t", SharedPdf.isPdfType(t))
    }

    @Test fun onlyAnotherAppsContentLinkIsRead() {
        assertTrue(SharedPdf.mayRead("content", "com.chat.provider.media", own))
        for (scheme in listOf("file", "http", "android.resource", "CONTENT", null)) {
            assertFalse("$scheme", SharedPdf.mayRead(scheme, "com.chat.provider.media", own))
        }
        for (authority in listOf(null, "", "0@")) assertFalse("$authority", SharedPdf.mayRead("content", authority, own))
    }

    @Test fun aLinkToJarvissOwnFilesIsRefusedWithAUserNumberToo() {
        for (a in listOf("com.jarvis.app.fileprovider", "0@com.jarvis.app.fileprovider", "a@0@com.jarvis.app.fileprovider")) {
            assertFalse(a, SharedPdf.mayRead("content", a, own))
        }
    }

    @Test fun theMarkCountsOnlyWholeAndNearTheStart() {
        assertTrue(SharedPdf.isPdf(pdf(20)))
        assertTrue(SharedPdf.isPdf(pdf(20, before = 1019))) // its last byte is the 1024th
        assertFalse(SharedPdf.isPdf(pdf(20, before = 1020)))
        assertFalse(SharedPdf.isPdf("%PDF".toByteArray()))
        assertFalse(SharedPdf.isPdf("%pdf-1.7".toByteArray()))
        assertFalse(SharedPdf.isPdf(ByteArray(0)))
        // Bytes past what was read aren't the file's.
        assertFalse(SharedPdf.isPdf(pdf(20), length = 4))
    }

    @Test fun aPdfIsCopiedWhole() {
        for (size in listOf(8, 1024, 1025, 200_000)) {
            val bytes = pdf(size)
            val (got, out) = copy(bytes, 1_000_000)
            assertEquals(SharedPdf.Copied(size.toLong(), ""), got)
            assertArrayEquals(bytes, out)
        }
    }

    @Test fun aStreamThatComesInCrumbsIsStillReadWhole() {
        val bytes = pdf(5_000, before = 900)
        val crumbs = object : InputStream() {
            private val from = ByteArrayInputStream(bytes)
            override fun read() = from.read()
            override fun read(b: ByteArray, off: Int, len: Int) = from.read(b, off, minOf(len, 7))
        }
        val out = ByteArrayOutputStream()
        assertEquals(SharedPdf.Copied(5_900, ""), SharedPdf.copy(crumbs, out))
        assertArrayEquals(bytes, out.toByteArray())
    }

    @Test fun tooBigStopsAtTheLimitWhateverTheSenderSaid() {
        assertEquals("", copy(pdf(100_000), 100_000).first.error)
        val (got, out) = copy(pdf(300_000), 100_000)
        assertEquals(SharedPdf.TOO_BIG, got.error)
        assertTrue(out.size <= 100_000)
        assertEquals(SharedPdf.TOO_BIG, copy(pdf(500), 100).first.error)
    }

    @Test fun anythingElseIsNotAPdf() {
        for (bytes in listOf(ByteArray(0), "hello".toByteArray(), pdf(20, before = 1100))) {
            val (got, out) = copy(bytes, 1_000_000)
            assertEquals(SharedPdf.NOT_PDF, got.error)
            assertEquals(0, out.size)
        }
    }

    @Test fun theNameIsOneCleanLine() {
        assertEquals("Class Week (1).pdf", SharedPdf.cleanName("Class  Week\n(1).pdf"))
        assertEquals("passwd", SharedPdf.cleanName("../../etc/passwd"))
        assertEquals("b.pdf", SharedPdf.cleanName("C:\\a\\b.pdf"))
        assertEquals("week fdp.exe", SharedPdf.cleanName("week\u202Efdp.exe"))
        for (blank in listOf(null, "", " \u0000\t", "a/")) assertEquals("Shared file.pdf", SharedPdf.cleanName(blank))
    }

    @Test fun aLongNameIsCutBetweenCharacters() {
        assertEquals(120, SharedPdf.cleanName("x".repeat(500)).length)
        // The 120th would be half of an emoji.
        assertEquals("x".repeat(119), SharedPdf.cleanName("x".repeat(119) + "\uD83D\uDE00.pdf"))
    }
}

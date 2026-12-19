package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FileTextTest {
    private fun read(bytes: ByteArray, name: String = "notes.txt") = FileText.read(name, bytes.inputStream())
    private fun bytes(vararg b: Int) = ByteArray(b.size) { b[it].toByte() }

    @Test
    fun textReadsWithOrWithoutAByteOrderMark() {
        val text = "Maths: 9 am\r\nरसायन 11 बजे 😀"
        assertEquals(text, read(text.toByteArray()).text)
        assertEquals(text, read(bytes(0xEF, 0xBB, 0xBF) + text.toByteArray()).text)
        // Notepad's UTF-16 LE and BE.
        assertEquals(text, read(bytes(0xFF, 0xFE) + text.toByteArray(Charsets.UTF_16LE)).text)
        assertEquals(text, read(bytes(0xFE, 0xFF) + text.toByteArray(Charsets.UTF_16BE)).text)
        assertEquals("", read(ByteArray(0)).text)
        assertEquals("a".repeat(FileText.MAX_BYTES), read(ByteArray(FileText.MAX_BYTES) { 'a'.code.toByte() }).text)
    }

    @Test
    fun aPdfIsNamedAndPointedAtTheChatsPaperclip() {
        val small = "%PDF-1.7\n%".toByteArray() + bytes(0xE2, 0xE3, 0xCF, 0xD3) + "\n1 0 obj".toByteArray()
        // Plain ASCII through and through, and one past the size limit: still PDFs.
        val ascii = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>".toByteArray()
        val large = small + ByteArray(FileText.MAX_BYTES) { 'x'.code.toByte() }
        for (pdf in listOf(small, ascii, large)) {
            val r = read(pdf, "timetable.pdf")
            assertNull(r.text)
            assertTrue(r.problem, r.problem.contains("“timetable.pdf” is a PDF") && r.problem.contains("paperclip"))
        }
        assertEquals("About %PDF- headers", read("About %PDF- headers".toByteArray()).text)
    }

    @Test
    fun otherBinaryFilesFailInsteadOfReadingAsRubbish() {
        val jpeg = bytes(0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10) + "JFIF".toByteArray()
        val zip = bytes(0x50, 0x4B, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00) // .docx: ASCII and NULs
        val halfUtf16 = bytes(0xFF, 0xFE, 0x41, 0x00, 0x42)
        val utf32 = bytes(0xFF, 0xFE, 0x00, 0x00, 0x41, 0x00, 0x00, 0x00)
        val cutUtf8 = "caf".toByteArray() + bytes(0xC3)
        val ansi = "caf".toByteArray() + bytes(0xE9, 0x20)
        for (b in listOf(jpeg, zip, halfUtf16, utf32, cutUtf8, ansi)) {
            val r = read(b, "thing.bin")
            assertNull(r.text)
            assertTrue(r.problem, r.problem.startsWith("“thing.bin” isn't text I can read"))
        }
        val big = read(ByteArray(FileText.MAX_BYTES + 1) { 'a'.code.toByte() })
        assertNull(big.text)
        assertEquals("That file is too large to read here (over 200 KB).", big.problem)
    }
}

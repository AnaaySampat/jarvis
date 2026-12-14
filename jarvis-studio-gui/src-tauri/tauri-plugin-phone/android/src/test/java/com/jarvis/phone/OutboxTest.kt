package com.jarvis.phone

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OutboxTest {

    private fun cache(): File = Files.createTempDirectory("outbox").toFile()

    @Test
    fun namesCantClimbOutOrHide() {
        assertEquals("passwd", Outbox.safeName("../../etc/passwd"))
        assertEquals("Fighter-jet.html", Outbox.safeName("Fighter-jet.html"))
        assertEquals("a_b.md", Outbox.safeName(".a b.md"))
        assertEquals("jarvis.txt", Outbox.safeName("..."))
    }

    @Test
    fun eachSaveGetsItsOwnFolderAndIsFoundAgain() {
        val c = cache()
        val one = Outbox.save(c, "Jet.html", "<p>one</p>")
        val two = Outbox.save(c, "Jet.html", "<p>two</p>")
        assertNotEquals(one.parentFile, two.parentFile)
        assertEquals("<p>one</p>", one.readText())
        assertEquals(one.canonicalFile, Outbox.find(c, one.absolutePath))
    }

    @Test
    fun onlyFilesInsideTheOutboxAreAttached() {
        val c = cache()
        val secret = File(c, "secrets.db").apply { writeText("key") }
        val saved = Outbox.save(c, "Jet.html", "x")
        assertNull(Outbox.find(c, secret.absolutePath))
        assertNull(Outbox.find(c, "${saved.parentFile.absolutePath}/../../../secrets.db"))
        assertNull(Outbox.find(c, saved.parentFile.absolutePath)) // a folder isn't a file
        assertNull(Outbox.find(c, ""))
        saved.delete()
        assertNull(Outbox.find(c, saved.absolutePath)) // gone
    }

    @Test
    fun oldFoldersAreClearedOnTheNextSave() {
        val c = cache()
        val old = Outbox.save(c, "Old.html", "x")
        old.parentFile.setLastModified(System.currentTimeMillis() - Outbox.KEEP_MS - 1_000)
        Outbox.save(c, "New.html", "y")
        assertFalse(old.exists())
    }

    @Test
    fun tooLargeIsRefused() {
        val ok = runCatching { Outbox.save(cache(), "Big.html", "x".repeat(Outbox.MAX_BYTES + 1)) }
        assertTrue(ok.isFailure)
    }

    @Test
    fun typesWhatsAppIsTold() {
        assertEquals("text/html", Outbox.mimeOf("Jet.html"))
        assertEquals("text/markdown", Outbox.mimeOf("Notes.md"))
        assertEquals("application/octet-stream", Outbox.mimeOf("main.py"))
    }
}

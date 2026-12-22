package com.jarvis.phone

import com.jarvis.phone.WhatsAppQueue.Chat
import com.jarvis.phone.WhatsAppQueue.Message
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** No WhatsApp command runs twice, over Android ending the process: a new WhatsAppQueue on
 *  the same disk. */
class WhatsAppQueueTest {
    private class FakeDisk(override var marks: String = "") : WhatsAppQueue.Disk {
        var full = false
        override fun save(marks: String): Boolean {
            if (full) return false
            this.marks = marks
            return true
        }
    }

    private val t = 1_700_000_000_000L
    private val minute = 60_000L

    private fun said(text: String, at: Long) = Message(at, text, mine = false)
    private fun replied(at: Long) = Message(at, "🤖 Done.", mine = true)
    private fun chat(vararg m: Message, who: String = "Asha") =
        Chat("0|com.whatsapp|1|$who@s.whatsapp.net|10123", "com.whatsapp", who, m.toList())

    /** A process that starts at [now], on an install that has kept marks since before [t]. */
    private fun started(disk: FakeDisk, now: Long = t) = WhatsAppQueue(disk, now)
    private fun disk() = FakeDisk().also { WhatsAppQueue(it, t - 60 * minute) }

    private val torch = said("Jarvis, torch on", t)

    @Test
    fun aCommandAnsweredBeforeARestartIsNotRunAgainWhenItsChatUpdates() {
        // By JS, and by the phone itself.
        for (native in listOf(false, true)) {
            val disk = disk()
            val q = started(disk)
            assertEquals(listOf("torch on"), q.offer(chat(torch), t).map { it.text })
            if (native) assertTrue(q.claim(1)) else assertEquals(1, q.poll(0).size)
            q.remove(1)

            val again = started(disk, t + minute)
            val history = chat(torch, replied(t + 5_000), said("thanks", t + 2 * minute))
            assertTrue(again.offer(history, t + 2 * minute).isEmpty())
            assertTrue(again.poll(0).isEmpty())
            // The next command in the same notification runs, alone.
            val more = chat(torch, replied(t + 5_000), said("Jarvis, torch off", t + 3 * minute))
            assertEquals(listOf("torch off"), again.offer(more, t + 3 * minute).map { it.text })
        }
    }

    @Test
    fun aCommandThatWasRunningWhenTheProcessEndedIsNotRunAgain() {
        val disk = disk()
        val q = started(disk)
        q.offer(chat(torch), t)
        assertTrue(q.claim(1))
        assertTrue(started(disk, t + minute).offer(chat(torch), t + minute).isEmpty())
    }

    @Test
    fun jsIsGivenACommandOnce() {
        val q = started(disk())
        q.offer(chat(torch), t)
        assertEquals(1, q.poll(0).size)
        // The page loaded again, so its cursor is back at the start.
        assertTrue(q.poll(0).isEmpty())
        assertFalse(q.claim(1))
        assertNotNull(q.find(1)) // still there to be answered
    }

    @Test
    fun jsIsGivenOneCommandAtATime() {
        val disk = disk()
        val q = started(disk)
        val two = chat(torch, said("Jarvis, torch off", t + 1_000))
        q.offer(two, t + 1_000)
        assertEquals(listOf("torch on"), q.poll(0).map { it.text })
        // JARVIS is closed while that one runs: nothing had taken the other, so it comes back.
        val again = started(disk, t + minute).connected(listOf(two), t + minute)
        assertEquals(listOf("torch off"), again.map { it.text })
        assertEquals(listOf("torch off"), q.poll(0).map { it.text })
        assertTrue(q.poll(0).isEmpty())
    }

    @Test
    fun aCommandThatCantBeMarkedOnDiskIsNotHandedOver() {
        val disk = disk()
        val q = started(disk)
        q.offer(chat(torch), t)
        disk.full = true
        assertTrue(q.poll(0).isEmpty())
        assertFalse(q.claim(1))
        disk.full = false
        assertEquals(1, q.poll(0).size)
    }

    @Test
    fun oneThePhoneCouldNotAnswerWaitsForTheAppOverARestart() {
        val disk = disk()
        val q = started(disk)
        q.offer(chat(torch), t)
        q.claim(1)
        assertEquals(2, q.unclaim(1)?.seq)
        assertEquals(1, started(disk, t + minute).offer(chat(torch), t + minute).size)
        assertEquals(listOf(2), q.poll(0).map { it.seq })
        assertNull(q.unclaim(1))

        // Two in the same second: the one that ran keeps its mark.
        val both = disk()
        val p = started(both)
        val pair = chat(torch, said("Jarvis, message Mum", t))
        p.offer(pair, t)
        assertTrue(p.claim(1))
        assertTrue(p.claim(2))
        p.remove(1)
        p.unclaim(2)
        assertTrue(started(both, t + minute).offer(pair, t + minute).isEmpty())
        // Nor does an earlier one come back past a later one that ran.
        val order = disk()
        val r = started(order)
        val two = chat(torch, said("Jarvis, volume 30", t + 1_000))
        r.offer(two, t + 1_000)
        r.claim(1)
        r.claim(2)
        r.unclaim(1)
        r.remove(2)
        assertTrue(started(order, t + minute).offer(two, t + minute).isEmpty())
    }

    @Test
    fun theFirstStartWithNothingKeptRunsNothingAlreadySent() {
        val q = started(FakeDisk(), t + minute)
        val more = chat(torch, said("Jarvis, torch off", t + 3 * minute))
        assertEquals(listOf("torch off"), q.offer(more, t + 3 * minute).map { it.text })
        // Unreadable marks are no marks.
        assertTrue(started(FakeDisk("{oops"), t + minute).offer(chat(torch), t + minute).isEmpty())
    }

    @Test
    fun switchingItOnRunsNothingSentBefore() {
        val disk = disk()
        val q = started(disk)
        q.startFrom(t + minute)
        assertTrue(q.offer(chat(torch, said("ok", t + 2 * minute)), t + 2 * minute).isEmpty())
        assertTrue(started(disk, t + 2 * minute).offer(chat(torch), t + 2 * minute).isEmpty())
        assertEquals(1, q.offer(chat(said("Jarvis, torch off", t + 3 * minute)), t + 3 * minute).size)
        // The phone's clock was a day ahead then: once it's right, commands count again.
        q.startFrom(t + 24 * 60 * minute)
        assertEquals(1, q.offer(chat(said("Jarvis, weather", t + 5 * minute)), t + 4 * minute).size)
    }

    @Test
    fun aCommandLeftToThePcDoesNotComeBack() {
        val disk = disk()
        val q = started(disk)
        q.offer(chat(torch), t)
        q.leave(1)
        assertTrue(started(disk, t + minute).offer(chat(torch), t + minute).isEmpty())
        assertEquals(1, q.poll(0).size) // JS decides for itself, as before
    }

    @Test
    fun whatIsKeptIsBoundedAndSaysNothingOfWhoOrWhat() {
        val disk = disk()
        val q = started(disk)
        for (i in 0 until 200) {
            q.offer(chat(said("Jarvis, torch on", t + i), who = "91987654${1000 + i}"), t + i)
            q.poll(0).forEach { q.remove(it.seq) }
        }
        assertFalse(disk.marks, disk.marks.contains("91987654") || disk.marks.contains("torch") || disk.marks.contains("whatsapp"))
        assertTrue("${disk.marks.length}", disk.marks.length < 3_000)
        // Not even the first one, whose own mark is long gone.
        val again = started(disk, t + minute)
        for (i in listOf(0, 100, 199)) {
            assertTrue(again.offer(chat(said("Jarvis, torch on", t + i), who = "91987654${1000 + i}"), t + minute).isEmpty())
        }
    }

    @Test
    fun theUsersOwnMessagesAreNotCommands() {
        val q = started(disk())
        assertTrue(q.offer(chat(Message(t, "Jarvis, torch on", mine = true)), t).isEmpty())
    }

    // ── What is showing when the listener connects ──

    @Test
    fun aCommandNothingHadTakenComesBackOnce() {
        val disk = disk()
        started(disk).offer(chat(torch), t)

        val again = started(disk, t + minute)
        val back = again.connected(listOf(chat(torch)), t + minute)
        assertEquals(listOf("torch on" to t), back.map { it.text to it.at })
        assertTrue(again.connected(listOf(chat(torch)), t + minute).isEmpty()) // bound again, same process
        assertEquals(back, again.poll(0))
        assertTrue(started(disk, t + 2 * minute).connected(listOf(chat(torch)), t + 2 * minute).isEmpty())
        // Too old by then: not run at all.
        val late = disk()
        started(late).offer(chat(torch), t)
        assertTrue(started(late, t + 11 * minute).connected(listOf(chat(torch)), t + 11 * minute).isEmpty())
    }

    @Test
    fun oneThatCameWhileTheListenerWasAwayRunsNextToOneAlreadyAnswered() {
        val disk = disk()
        val q = started(disk)
        q.offer(chat(torch), t)
        q.poll(0)
        q.remove(1)
        val showing = chat(torch, replied(t + 5_000), said("Jarvis, torch off", t + minute))
        val back = started(disk, t + minute).connected(listOf(showing, chat(said("hi", t), who = "Mum")), t + minute)
        assertEquals(listOf("torch off"), back.map { it.text })
    }

    @Test
    fun whatIsShowingOnTheFirstStartNeverRunsEvenWithTheClockBehind() {
        val disk = FakeDisk()
        val q = started(disk, t)
        // Answered by the version before this one, and sent a minute from now by this phone's clock.
        val ahead = said("Jarvis, torch on", t + minute)
        assertTrue(q.connected(listOf(chat(ahead)), t).isEmpty())
        assertTrue(q.offer(chat(ahead, said("thanks", t + 2 * minute)), t + 2 * minute).isEmpty())
        assertTrue(started(disk, t + 3 * minute).connected(listOf(chat(ahead)), t + 3 * minute).isEmpty())
        // Only that once: from then on a waiting command is known to be waiting.
        q.offer(chat(ahead, said("Jarvis, torch off", t + 3 * minute)), t + 3 * minute)
        val again = started(disk, t + 4 * minute).connected(listOf(chat(ahead, said("Jarvis, torch off", t + 3 * minute))), t + 4 * minute)
        assertEquals(listOf("torch off"), again.map { it.text })
    }
}

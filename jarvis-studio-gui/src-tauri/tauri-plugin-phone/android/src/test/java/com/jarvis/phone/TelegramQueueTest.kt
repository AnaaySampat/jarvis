package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The waiting commands over Android killing the process: a new TelegramQueue on the same disk. */
class TelegramQueueTest {
    private class FakeDisk(
        override var botId: String = "",
        override var offset: Long = 0L,
        override var queue: String = "",
    ) : TelegramQueue.Disk {
        var full = false
        override fun save(botId: String, offset: Long, queue: String): Boolean {
            if (full) return false
            this.botId = botId
            this.offset = offset
            this.queue = queue
            return true
        }
    }

    private val asha = 123456L
    private val ravi = 98765L
    private val everyone = listOf(asha, ravi)

    private fun message(id: Long, text: String, user: Long = asha, at: Long = 1_700_000_000_000L) =
        TelegramBot.Update(id, user, true, user, false, if (user == asha) "Asha" else "Ravi", text, at)

    private fun started(disk: FakeDisk, allowed: List<Long> = everyone, bot: String = "111") =
        TelegramQueue(disk).also { it.open(bot, allowed) }

    @Test
    fun aWaitingCommandIsStoredWithTheOffsetAndQueuedAgainAfterARestart() {
        val disk = FakeDisk()
        started(disk).add(listOf(message(10, " set a timer "), message(11, "lights off", ravi)), 12)
        assertEquals(12L, disk.offset)

        val q = TelegramQueue(disk)
        val back = q.open("111", everyone)
        assertEquals(12L, q.offset)
        // seq starts again with the process; who, what and when (the staleness rule) don't change.
        assertEquals(
            listOf(
                TelegramBot.Command(1, asha, asha, "Asha", "set a timer", 1_700_000_000_000L),
                TelegramBot.Command(2, ravi, ravi, "Ravi", "lights off", 1_700_000_000_000L),
            ),
            back,
        )
        assertEquals(2, q.seq)
        assertTrue(q.interrupted.isEmpty())
        // Opened once a process: a settings change doesn't queue them twice.
        assertTrue(q.open("111", everyone).isEmpty())
        assertEquals(back, q.poll(0) + q.poll(0))
        assertTrue(q.poll(0).isEmpty())
    }

    @Test
    fun jsIsGivenOneCommandAtATimeAndEachOnce() {
        val disk = FakeDisk()
        val q = started(disk)
        q.add(listOf(message(10, "send Mom hello"), message(11, "weather")), 12)
        assertEquals(listOf(1), q.poll(0).map { it.seq })
        // JARVIS is closed while that one runs: nothing had taken the other.
        val after = FakeDisk(disk.botId, disk.offset, disk.queue)
        assertEquals(listOf("weather"), started(after).poll(0).map { it.text })
        // The page loaded again, so its cursor is back at the start.
        assertEquals(listOf(2), q.poll(0).map { it.seq })
        assertTrue(q.poll(0).isEmpty())
        // Both are still there to be answered.
        assertEquals("send Mom hello", q.remove(1)?.text)
        assertEquals("weather", q.remove(2)?.text)
    }

    @Test
    fun aCommandHandedToJsIsNeverRunAgainAndItsSenderIsToldOnce() {
        val disk = FakeDisk()
        val first = started(disk)
        first.add(listOf(message(10, "send Mom hello")), 11)
        assertEquals(1, first.poll(0).size)
        assertFalse("its words stay on disk: ${disk.queue}", disk.queue.contains("hello"))
        first.add(listOf(message(12, "what time is it")), 13)
        assertEquals(listOf(2), first.poll(0).map { it.seq })
        first.add(listOf(message(13, "later")), 14)

        val second = started(disk)
        assertEquals(listOf("later"), second.poll(0).map { it.text })
        assertEquals(listOf(asha, asha), second.interrupted.map { it.chatId })
        // Not told yet (offline): the next start still knows, and still runs nothing.
        val third = started(disk)
        assertTrue(third.poll(0).isEmpty())
        assertEquals(3, third.interrupted.size)
        third.told(asha)
        assertEquals("", disk.queue)
        assertTrue(started(disk).interrupted.isEmpty())
        assertEquals("I restarted before I could answer that. Please send it again.", TelegramBot.restartReply(1))
    }

    @Test
    fun aCommandThePhoneWasAnsweringIsNeverRunAgain() {
        val disk = FakeDisk()
        val q = started(disk)
        q.add(listOf(message(10, "set a timer"), message(11, "weather")), 12)
        assertTrue(q.claim(1))
        assertFalse(q.claim(1))
        assertEquals(listOf(2), q.poll(0).map { it.seq }) // not JS's while the phone has it
        assertFalse(q.claim(2)) // nor the phone's once JS has it
        // The phone gave up on it: JS gets it under a new seq, past its cursor.
        val back = q.unclaim(1)!!
        assertEquals(3, back.seq)
        assertEquals(listOf(3), q.poll(2).map { it.seq })
        assertTrue(q.poll(0).isEmpty()) // once, that one too
        assertNull(q.unclaim(1))

        val restarted = started(disk)
        assertTrue(restarted.poll(0).isEmpty())
        assertEquals(2, restarted.interrupted.size)
    }

    @Test
    fun aCommandThatCantBeMarkedOnDiskIsntHandedOver() {
        val disk = FakeDisk()
        val q = started(disk)
        q.add(listOf(message(10, "send Mom hello")), 11)
        disk.full = true
        assertTrue(q.poll(0).isEmpty())
        assertFalse(q.claim(1))
        disk.full = false
        assertEquals(1, q.poll(0).size)
    }

    @Test
    fun anAnsweredOrDroppedCommandLeavesNothingStored() {
        val disk = FakeDisk()
        val q = started(disk)
        q.add(listOf(message(10, "set a timer")), 11)
        q.poll(0)
        assertEquals("set a timer", q.remove(1)?.text)
        assertNull(q.remove(1))
        q.settle()
        assertEquals("", disk.queue)
        assertEquals(11L, disk.offset)
        // The queue is bounded, and switching Telegram off empties it but keeps the place.
        q.add((1L..30L).map { message(10 + it, "command $it") }, 41)
        assertEquals(TelegramQueue.KEPT, (1..30).sumOf { q.poll(0).size })
        q.add((1L..5L).map { message(40 + it, "new $it") }, 46)
        q.clear()
        assertEquals("", disk.queue)
        assertEquals(46L, disk.offset)
    }

    @Test
    fun someoneNoLongerAllowedIsntServedAfterARestart() {
        val disk = FakeDisk()
        val q = started(disk)
        q.add(listOf(message(10, "lights off", ravi)), 11)
        q.poll(0)
        q.add(listOf(message(11, "lights on", ravi), message(12, "set a timer")), 13)

        val restarted = started(disk, listOf(asha))
        assertEquals(listOf("set a timer"), restarted.poll(0).map { it.text })
        assertTrue(restarted.interrupted.isEmpty())
        assertFalse(disk.queue.contains("$ravi"))
        // Nor once they're removed while it runs.
        restarted.allow(emptyList())
        assertTrue(restarted.poll(0).isEmpty())
        assertEquals("", disk.queue)
    }

    @Test
    fun anotherBotStartsFromItsOwnFirstMessage() {
        val disk = FakeDisk()
        val q = started(disk)
        q.add(listOf(message(900, "set a timer")), 901)
        // The same bot with a new token (revoked, made again) goes on where it was.
        assertTrue(q.open("111", everyone).isEmpty())
        assertEquals(901L, q.offset)
        // While it runs, or over a restart, another one's place and commands aren't this one's.
        q.open("222", everyone)
        assertEquals(0L, q.offset)
        assertTrue(q.poll(0).isEmpty())
        assertEquals("222", disk.botId)
        assertEquals("", disk.queue)
        q.add(listOf(message(5, "weather")), 6)
        assertEquals(2, q.poll(0).single().seq) // JS's cursor is per process, not per bot
        val third = started(disk, bot = "333")
        assertEquals(0L, third.offset)
        assertTrue(third.interrupted.isEmpty())
    }

    @Test
    fun anInstallFromBeforeTheBotWasKeptGoesOnFromItsOffset() {
        val disk = FakeDisk(offset = 501L)
        val q = started(disk)
        assertEquals(501L, q.offset)
        assertEquals("111", disk.botId)
        assertEquals(501L, disk.offset)
        // A token that can't be read yet touches nothing.
        val unread = FakeDisk("111", 501L)
        started(unread, bot = "")
        assertEquals(501L, unread.offset)
        // Nor does a damaged store stop it.
        assertTrue(started(FakeDisk("111", 501L, "{oops")).poll(0).isEmpty())
    }
}

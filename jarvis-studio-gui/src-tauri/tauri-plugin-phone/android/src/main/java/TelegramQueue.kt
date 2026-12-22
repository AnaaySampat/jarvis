package com.jarvis.phone

import com.jarvis.phone.TelegramBot.Command
import org.json.JSONArray
import org.json.JSONObject

/**
 * The Telegram commands waiting for an answer, and how far into the bot's messages JARVIS
 * has read, kept on disk in one write: the offset makes Telegram forget a message, so a
 * command saved any other way could be lost when Android kills the process. No Android here
 * ([Disk] is TelegramBot's preferences), so plain JVM tests hold its rules. Every call is
 * made under TelegramBot's lock.
 *
 * A command handed over (to JS's poll, or to a BackgroundTurn) may already have sent or
 * changed something. It's marked on disk before it's handed over, its words go from there,
 * and after a restart it never runs again: its sender is asked to send it again
 * ([interrupted]). One never handed over is queued again.
 */
internal class TelegramQueue(private val disk: Disk) {
    interface Disk {
        /** The bot the rest belongs to; "" on an install from before it was kept. */
        val botId: String
        val offset: Long
        val queue: String

        /** All three at once; true only when they're on disk. */
        fun save(botId: String, offset: Long, queue: String): Boolean
    }

    var offset = disk.offset
        private set
    var seq = 0
        private set
    /** Handed over before a restart and never answered, until their senders are told. */
    var interrupted: List<Command> = emptyList()
        private set
    private var botId = disk.botId
    private var opened = false
    private val list = ArrayDeque<Command>()
    private val handed = HashSet<Int>()
    /** Given to JS's poll, this process. */
    private val given = HashSet<Int>()
    /** Being answered natively (BackgroundTurn): not for JS's poll. */
    private val claimed = HashSet<Int>()

    /** [bot] is the one being read now. The first time, what a restart left waiting is
     *  queued again, for the people still [allowed], and returned. Another bot numbers its
     *  own messages, so nothing of the last one's carries over. */
    fun open(bot: String, allowed: List<Long>): List<Command> {
        if (bot.isEmpty() || (opened && bot == botId)) return emptyList()
        opened = true
        if (botId.isNotEmpty() && bot != botId) {
            botId = bot
            offset = 0L
            empty()
            save()
            return emptyList()
        }
        val rows = read(disk.queue)
        val kept = rows.filter { it.first.userId in allowed }
        interrupted = kept.filter { it.second }.map { it.first }.takeLast(KEPT)
        for ((c, wasHanded) in kept) if (!wasHanded) list.addLast(c.copy(seq = ++seq))
        val changed = bot != botId || kept.size != rows.size
        botId = bot
        if (changed) save()
        return list.toList()
    }

    /** Queue these messages and read on from [next]: on disk before anything can run one. */
    fun add(messages: List<TelegramBot.Update>, next: Long): List<Command> {
        val fresh = messages.map { Command(++seq, it.chatId, it.userId, it.name, it.text.trim().take(MAX_TEXT), it.at) }
        list.addAll(fresh)
        while (list.size > KEPT) remove(list.first().seq)
        offset = next
        save()
        return fresh
    }

    /** What JS may answer next after [since], given to it once in this process: a page that
     *  loaded again must not run what the one before it did. One at a time, so that nothing
     *  is taken before its turn. One that can't be marked as handed over on disk stays here,
     *  since a restart would run it a second time. */
    fun poll(since: Int): List<Command> {
        val next = list.firstOrNull { it.seq > since && it.seq !in given && it.seq !in claimed } ?: return emptyList()
        if (!handOver(next.seq)) return emptyList()
        given.add(next.seq)
        return listOf(next)
    }

    /** Nothing has been given this command yet. */
    fun waiting(cmdSeq: Int): Boolean = cmdSeq !in handed && list.any { it.seq == cmdSeq }

    /** Take a waiting command for a native answer. */
    fun claim(cmdSeq: Int): Boolean = waiting(cmdSeq) && handOver(cmdSeq) && claimed.add(cmdSeq)

    /** The phone couldn't answer it: JS's under a new `seq` (it may have moved its cursor
     *  past the old one meanwhile), still counted as handed over. Null when it's gone. */
    fun unclaim(cmdSeq: Int): Command? {
        val c = remove(cmdSeq)?.copy(seq = ++seq) ?: return null
        handed.add(c.seq)
        list.addLast(c)
        return c
    }

    /** Take a command out to answer it; [settle] once that's done. */
    fun remove(cmdSeq: Int): Command? {
        claimed.remove(cmdSeq)
        handed.remove(cmdSeq)
        given.remove(cmdSeq)
        return list.firstOrNull { it.seq == cmdSeq }?.also { list.remove(it) }
    }

    /** What was answered or dropped goes from disk. */
    fun settle() {
        save()
    }

    /** Only these people's commands may still be answered. */
    fun allow(allowed: List<Long>) {
        val before = list.size + interrupted.size
        list.filter { it.userId !in allowed }.forEach { remove(it.seq) }
        interrupted = interrupted.filter { it.userId in allowed }
        if (list.size + interrupted.size != before) save()
    }

    /** [chatId] knows its interrupted commands won't be answered. */
    fun told(chatId: Long) {
        interrupted = interrupted.filter { it.chatId != chatId }
        save()
    }

    /** Switched off: nothing waits any more. The offset stays, for when it's on again. */
    fun clear() {
        empty()
        if (disk.queue.isNotEmpty()) save()
    }

    private fun empty() {
        list.clear()
        handed.clear()
        given.clear()
        claimed.clear()
        interrupted = emptyList()
    }

    private fun handOver(cmdSeq: Int): Boolean {
        if (!handed.add(cmdSeq) || save()) return true
        handed.remove(cmdSeq)
        return false
    }

    private fun save(): Boolean {
        val rows = interrupted.map { row(it, true) } + list.map { row(it, it.seq in handed) }
        return disk.save(botId, offset, if (rows.isEmpty()) "" else JSONArray(rows).toString())
    }

    private fun row(c: Command, wasHanded: Boolean) = JSONObject()
        .put("chat", c.chatId).put("user", c.userId).put("at", c.at).put("handed", wasHanded)
        .apply { if (!wasHanded) put("name", c.sender).put("text", c.text) }

    /** Each stored command, and whether it had been handed over (so it must not run). */
    private fun read(json: String): List<Pair<Command, Boolean>> = runCatching {
        val rows = JSONArray(json.ifEmpty { "[]" })
        (0 until rows.length()).mapNotNull { rows.optJSONObject(it) }.map { o ->
            Command(0, o.getLong("chat"), o.getLong("user"), o.optString("name"), o.optString("text"), o.getLong("at")) to
                o.optBoolean("handed", true)
        }
    }.getOrDefault(emptyList())

    companion object {
        const val KEPT = 20
        /** Telegram's own limit on a message. */
        private const val MAX_TEXT = 4_096
    }
}

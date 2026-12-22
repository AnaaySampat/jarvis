package com.jarvis.phone

import com.jarvis.phone.WhatsAppInbox.Command
import org.json.JSONObject

/**
 * The WhatsApp commands waiting for an answer, and how far each chat's were handed over,
 * kept on disk so that a restart runs none of them twice. No Android here ([Disk] is
 * WhatsAppInbox's preferences), so plain JVM tests hold its rules. Every call is made under
 * WhatsAppInbox's lock.
 *
 * WhatsApp shows a chat's earlier messages again with each new one, so a command that was
 * answered keeps coming back. One handed over (to JS's poll, or to a BackgroundTurn) may
 * already have changed something: its chat is marked up to it on disk before it's handed
 * over, and nothing up to there runs again. One that never was is read again from the
 * notification, which still has its words. So no words or names are stored: a mark is a
 * hash of the chat's notification key, and the message's time.
 */
internal class WhatsAppQueue(private val disk: Disk, now: Long) {
    interface Disk {
        /** What [save] last took; "" when nothing was. */
        val marks: String

        /** True only when it's on disk. */
        fun save(marks: String): Boolean
    }

    /** A message as its chat's notification shows it. [mine]: the user's own. */
    data class Message(val at: Long, val text: String, val mine: Boolean)

    /** A one-to-one chat's notification. */
    data class Chat(val key: String, val pkg: String, val title: String, val messages: List<Message>)

    /** What a claim changed, to put back when nothing of the command ran. */
    private data class Before(val mark: Long?, val last: Int?)

    var seq = 0
        private set
    /** Nothing sent up to here is run, in any chat. */
    private var since = 0L
    /** Per chat: the newest command handed over. */
    private val marks = HashMap<String, Long>()
    /** Nothing was stored: what an earlier version answered isn't known. */
    private var first = true
    /** Per chat, this process: the newest message looked at, and the last command handed over. */
    private val seen = HashMap<String, Long>()
    private val last = HashMap<String, Int>()
    private val list = ArrayDeque<Command>()
    private val handed = HashSet<Int>()
    /** Being answered natively (BackgroundTurn). */
    private val claimed = HashMap<Int, Before>()

    init {
        runCatching {
            val o = JSONObject(disk.marks)
            val chats = o.getJSONObject("chats")
            for (k in chats.keys()) marks[k] = chats.getLong(k)
            since = o.getLong("since")
            first = false
        }
        if (first) startFrom(now, known = false)
    }

    /** The commands in [chat] not looked at before, queued. */
    fun offer(chat: Chat, now: Long): List<Command> {
        // The phone's clock was ahead and is right again: don't sit out the difference.
        if (since > now) since = now
        val newest = chat.messages.maxOfOrNull { it.at } ?: return emptyList()
        val id = id(chat.key)
        val upTo = maxOf(since, marks[id] ?: 0L, seen[id] ?: 0L)
        seen[id] = maxOf(seen[id] ?: 0L, newest)
        val fresh = chat.messages.mapNotNull { m ->
            if (m.mine || m.at <= upTo || now - m.at > WhatsAppInbox.STALE_MS) return@mapNotNull null
            val text = WhatsAppInbox.addressed(m.text)?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            Command(++seq, chat.key, chat.pkg, chat.title, text.take(1_000), m.at)
        }
        list.addAll(fresh)
        while (list.size > KEPT) remove(list.first().seq)
        return fresh
    }

    /** The listener is connected, with these [chats] showing: the commands that came while
     *  it was away, or that nothing had taken when the process ended. The first time there's
     *  no telling which of them were answered, so none are run. */
    fun connected(chats: List<Chat>, now: Long): List<Command> {
        if (!first) return chats.flatMap { offer(it, now) }
        first = false
        for (c in chats) c.messages.maxOfOrNull { it.at }?.let { mark(id(c.key), it) }
        save()
        return emptyList()
    }

    /** Only what is sent after [now] counts: WhatsApp was just switched on, or who may
     *  command JARVIS changed. */
    fun startFrom(now: Long) = startFrom(now, known = true)

    private fun startFrom(now: Long, known: Boolean) {
        since = maxOf(since, now)
        if (known) first = false
        save()
    }

    /** What JS may answer next after [after], given to it once. One at a time: a command
     *  handed over while another runs would be lost if JARVIS closed before its turn. One
     *  that can't be marked on disk stays here, since a restart would run it a second time. */
    fun poll(after: Int): List<Command> {
        val next = list.firstOrNull { it.seq > after && it.seq !in handed } ?: return emptyList()
        return if (handOver(next)) listOf(next) else emptyList()
    }

    /** Take a command nothing has taken yet for a native answer. */
    fun claim(cmdSeq: Int): Boolean {
        val c = list.firstOrNull { it.seq == cmdSeq && it.seq !in handed } ?: return false
        val before = Before(marks[id(c.key)], last[id(c.key)])
        if (!handOver(c)) return false
        claimed[cmdSeq] = before
        return true
    }

    /** The phone couldn't answer it, and nothing of it ran: back to JS under a new `seq` (JS
     *  may have moved its cursor past the old one meanwhile). A restart may bring it back
     *  too, unless a later one of its chat was handed over. Null when it's gone. */
    fun unclaim(cmdSeq: Int): Command? {
        val before = claimed[cmdSeq]
        val c = remove(cmdSeq) ?: return null
        val id = id(c.key)
        if (before != null && last[id] == cmdSeq) {
            if (before.mark == null) marks.remove(id) else marks[id] = before.mark
            if (before.last == null) last.remove(id) else last[id] = before.last
            save()
        }
        return c.copy(seq = ++seq).also { list.addLast(it) }
    }

    /** The PC answers this one. JS may still look at it, but no restart brings it back. */
    fun leave(cmdSeq: Int) {
        val c = find(cmdSeq) ?: return
        mark(id(c.key), c.at)
        last[id(c.key)] = cmdSeq
        save()
    }

    fun find(cmdSeq: Int): Command? = list.firstOrNull { it.seq == cmdSeq }

    /** Answered, or dropped. */
    fun remove(cmdSeq: Int): Command? {
        claimed.remove(cmdSeq)
        handed.remove(cmdSeq)
        return find(cmdSeq)?.also { list.remove(it) }
    }

    /** Switched off: nothing waits any more. */
    fun clear() {
        list.clear()
        handed.clear()
        claimed.clear()
    }

    private fun handOver(c: Command): Boolean {
        val marksBefore = HashMap(marks)
        val sinceBefore = since
        mark(id(c.key), c.at)
        if (!save()) {
            marks.clear()
            marks.putAll(marksBefore)
            since = sinceBefore
            return false
        }
        handed.add(c.seq)
        last[id(c.key)] = c.seq
        return true
    }

    private fun mark(id: String, at: Long) {
        marks[id] = maxOf(marks[id] ?: 0L, at)
        // The oldest mark goes, and still holds: what it covered is older than [since] now.
        while (marks.size > CHATS) {
            val oldest = marks.minByOrNull { it.value } ?: return
            marks.remove(oldest.key)
            since = maxOf(since, oldest.value)
        }
    }

    private fun save(): Boolean =
        disk.save(JSONObject().put("since", since).put("chats", JSONObject(marks.toMap())).toString())

    private fun id(key: String) = BackgroundCore.sha256(key).take(16)

    companion object {
        const val KEPT = 20
        const val CHATS = 50
    }
}

package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class TelegramBotTest {
    private fun update(id: Long, from: String, chat: String, text: String = "set a timer") =
        """{"update_id":$id,"message":{"message_id":1,"from":$from,"chat":$chat,"date":1700000000,"text":"$text"}}"""

    private val me = """{"id":123456,"is_bot":false,"first_name":"Asha","last_name":"R","username":"asha"}"""
    private val privateChat = """{"id":123456,"type":"private"}"""

    @Test
    fun readsUpdatesAndKeepsTheOffsetMovingPastOthers() {
        val body = """{"ok":true,"result":[${update(10, me, privateChat)},{"update_id":11,"edited_message":{}}]}"""
        val got = TelegramBot.parseUpdates(body)
        assertEquals(listOf(10L, 11L), got.map { it.updateId })
        val first = got[0]
        assertEquals("Asha R", first.name)
        assertEquals(123456L, first.userId)
        assertEquals(1_700_000_000_000L, first.at)
        assertEquals(TelegramBot.Kind.SKIP, TelegramBot.sort(got[1], listOf(123456L)))
        assertEquals(emptyList<TelegramBot.Update>(), TelegramBot.parseUpdates("not json"))
    }

    @Test
    fun onlyAllowedPeopleInPrivateChatsGetThrough() {
        val allowed = TelegramBot.parseAllowed("123456, 98765\n12")
        assertEquals(listOf(123456L, 98765L), allowed)
        fun kind(from: String, chat: String, text: String = "set a timer") =
            TelegramBot.sort(TelegramBot.parseUpdates("""{"result":[${update(1, from, chat, text)}]}""")[0], allowed)
        assertEquals(TelegramBot.Kind.RUN, kind(me, privateChat))
        assertEquals(TelegramBot.Kind.START, kind(me, privateChat, "/start"))
        // A group, even with an allowed person in it, and other bots, are never read.
        assertEquals(TelegramBot.Kind.SKIP, kind(me, """{"id":-100,"type":"group"}"""))
        val bot = """{"id":98765,"is_bot":true,"first_name":"B"}"""
        assertEquals(TelegramBot.Kind.SKIP, kind(bot, """{"id":98765,"type":"private"}"""))
        // Anyone else is listed for the user to allow.
        val other = """{"id":555555,"is_bot":false,"username":"stranger"}"""
        assertEquals(TelegramBot.Kind.STRANGER, kind(other, """{"id":555555,"type":"private"}"""))
        assertEquals("@stranger", TelegramBot.parseUpdates("""{"result":[${update(1, other, privateChat)}]}""")[0].name)
    }

    @Test
    fun statusCodesReadAsTheSetupCheckExpects() {
        assertEquals("ok", TelegramBot.stateFor(200))
        assertEquals("unauthorized", TelegramBot.stateFor(401))
        assertEquals("unauthorized", TelegramBot.stateFor(404))
        assertEquals("conflict", TelegramBot.stateFor(409))
        assertEquals("offline", TelegramBot.stateFor(0))
        assertEquals("offline", TelegramBot.stateFor(502))
    }
}

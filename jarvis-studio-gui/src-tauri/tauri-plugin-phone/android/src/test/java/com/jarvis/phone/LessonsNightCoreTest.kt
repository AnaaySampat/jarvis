package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The night's prompt and reading, through the real core over JNI. */
class LessonsNightCoreTest {
    private val now = 1_800_000_000_000L
    private val none = LessonsNightCore.list("[]")

    private fun failures(n: Int) = LessonsNightCore.list(
        (1..n).joinToString(",", "[", "]") { i ->
            """{"at":${now - i * 1000},"app":"Clock","action":"phone_task","route":"groq/a","cause":"screen","code":"gave_up"}"""
        },
    )

    private val pick = """[{"kind":"app_note","app":"Clock","action":"phone_task","route":"","issue":"needs_scroll"}]"""

    @Test fun oneFailureIsNothingToAskAbout() {
        assertNull(LessonsNightCore.prompt(none, none, now))
        assertNull(LessonsNightCore.prompt(failures(1), none, now))
        assertNotNull(LessonsNightCore.prompt(failures(2), none, now))
    }

    @Test fun aLessonIsOnlyEverProposed() {
        val found = LessonsNightCore.read(pick, failures(2), none, now)
        assertEquals(1, found.length())
        assertEquals("proposed", found.getJSONObject(0).getString("state"))
        assertEquals("Clock", found.getJSONObject(0).getString("app"))
        // One fence around the whole answer comes off; words beside it don't.
        val fenced = "```json\n$pick\n```"
        assertEquals(1, LessonsNightCore.read(fenced, failures(2), none, now).length())
        assertEquals(0, LessonsNightCore.read("Here you go:\n$fenced", failures(2), none, now).length())
    }

    @Test fun aBadReplyProposesNothing() {
        for (reply in listOf("", "I think you should scroll.", "{}", pick.replace("app_note", "allow_send"), pick.replace("Clock", "Maps"))) {
            assertEquals(reply, 0, LessonsNightCore.read(reply, failures(2), none, now).length())
        }
    }

    @Test fun proposalsNobodyTookAreKeptOnce() {
        val a = LessonsNightCore.list("""[{"id":"a"},{"id":"b"}]""")
        val b = LessonsNightCore.list("""[{"id":"b"},{"id":"c"}]""")
        val all = LessonsNightCore.merged(a, b)
        assertEquals(listOf("a", "b", "c"), (0 until all.length()).map { all.getJSONObject(it).getString("id") })
        assertTrue(LessonsNightCore.list("not json").length() == 0)
        assertTrue(LessonsNightCore.list(null).length() == 0)
    }
}

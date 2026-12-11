package com.jarvis.phone

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Chained goals ("do X in one app, then Y in another") through the native operator: the
 *  defects a 2026-12 audit reproduced on the JVM, each pinned here. */
class OperatorChainTest {

    // ── Fakes ──

    /** Each successful actuation moves the story on one screen; audio follows the screen. */
    private class StoryDevice(
        private val screens: List<OpObservation>,
        private val audioAt: (Int) -> Boolean? = { null },
    ) : OperatorDevice {
        var at = 0
        val actions = mutableListOf<String>()
        override suspend fun observe() = screens[minOf(at, screens.size - 1)]
        override suspend fun screenshot(): String? = null
        override suspend fun musicActive() = audioAt(at)
        private fun go(a: String): OpResult {
            actions += a
            at++
            return OpResult(true, "did $a")
        }
        override suspend fun openApp(name: String) = go("open:$name")
        override suspend fun tap(target: OpTarget) = go("tap:${target.index}")
        override suspend fun longPress(target: OpTarget) = go("long:${target.index}")
        override suspend fun doubleTap(target: OpTarget) = go("double:${target.index}")
        override suspend fun setText(target: OpTarget, text: String) = go("set:${target.index}:$text")
        override suspend fun typeText(target: OpTarget, text: String) = go("type:$text")
        override suspend fun pressEnter(target: OpTarget) = go("enter:${target.index}")
        override suspend fun tapXY(x: Int, y: Int, generation: Long, expectedApp: String) = go("xy")
        override suspend fun drag(fromX: Int, fromY: Int, toX: Int, toY: Int, generation: Long, expectedApp: String) = go("drag")
        override suspend fun scroll(direction: String) = go("scroll:$direction")
        override suspend fun back() = go("back")
        override suspend fun home() = go("home")
        override suspend fun quickSettings() = go("qs")
    }

    private class Scripted(vararg replies: String) : OperatorModelClient {
        override val wantsImages = false
        private val queue = ArrayDeque(replies.toList())
        val prompts = mutableListOf<String>()
        override suspend fun next(system: String, user: String, images: List<String>, timeoutMs: Long): String {
            prompts += user
            return queue.removeFirstOrNull() ?: throw ModelException("script exhausted")
        }
    }

    private class Journal : OperatorJournal {
        val states = mutableListOf<String>()
        override suspend fun checkpoint(state: String, step: Int, receipt: String, verifiedCheckpoint: String): Boolean {
            states += "$state:$receipt"
            return true
        }
        override suspend fun isStopped() = false
    }

    private fun n(
        i: Int,
        text: String,
        editable: Boolean = false,
        sel: String = "s$i",
        id: String = "",
        clickable: Boolean = true,
        checked: Boolean? = null,
    ) = OpNode(i, text, if (editable) "EditText" else "Button", id = id, clickable = clickable, editable = editable,
        checked = checked, selector = sel, windowId = 3, bounds = OpBounds(0, i * 100, 200, 90))

    private fun s(app: String, gen: Long, vararg nodes: OpNode) = OpObservation(app, nodes.toList(), generation = gen, windowId = 3)

    private fun run(
        goal: String,
        dev: OperatorDevice,
        model: OperatorModelClient,
        verifier: OperatorModelClient,
        r2: Boolean = false,
        journal: Journal = Journal(),
    ) = runBlocking {
        OperatorLoop(
            dev, model, journal,
            OperatorOptions(taskId = "t", goal = goal, preAuthorizedR2 = r2, plan = false, sleep = {}),
            verifier,
        ).run()
    }

    private val pass = """{"checks":[{"need":"all","evidence":"seen","met":true}],"verdict":"pass","summary":"Done."}"""

    // ── Parts of a goal ──

    @Test fun aGoalSplitsIntoItsPartsOnlyWhereAnActionFollows() {
        assertEquals(
            listOf("Open YouTube", "play lofi", "open WhatsApp", "message Priya hi"),
            goalClauses("Open YouTube and play lofi, then open WhatsApp and message Priya hi"),
        )
        assertEquals(
            listOf("Turn on Bluetooth", "tell me my security patch level"),
            goalClauses("Turn on Bluetooth and tell me my security patch level"),
        )
        // Names and titles joined by "and" are one part.
        assertEquals(1, goalClauses("Message Priya and Rahul on WhatsApp: I'm running late").size)
        assertEquals(1, goalClauses("play rock and roll").size)
        assertEquals(1, goalClauses("check which apps have camera and microphone permission").size)
        // Every joiner the core splits on: Hinglish ones and "also" too.
        assertEquals(
            listOf("open YouTube", "message Priya hi"),
            goalClauses("open YouTube aur message Priya hi"),
        )
        assertEquals(listOf("turn on wifi", "open Maps"), goalClauses("turn on wifi also open Maps"))
        // A lead-in that asks nothing belongs to the part after it.
        assertEquals(
            listOf("on my phone, check in Settings what the security patch level is"),
            goalClauses("on my phone, check in Settings what the security patch level is"),
        )
    }

    // ── 1. Play X, then do something in another app ──

    @Test fun aPlayPartFollowedByAnotherAppsPartIsJudgedByTheCheckerNotRejectedForSilence() {
        // Live shape: YouTube pauses once WhatsApp is in front, so at the end nothing is playing.
        val yt = "com.google.android.youtube"
        val wa = "com.whatsapp"
        val title = "com.whatsapp:id/conversation_contact_name"
        val screens = listOf(
            s("com.launcher", 1, n(0, "YouTube"), n(1, "WhatsApp")),
            s(yt, 2, n(0, "Search", editable = true)),
            s(yt, 3, n(0, "lofi hip hop radio - beats to relax"), n(1, "Search")),
            s(yt, 4, n(0, "Pause video"), n(1, "lofi hip hop radio - beats to relax")),
            s(wa, 5, n(0, "Priya"), n(1, "Rahul")),
            s(wa, 6, n(0, "Priya", id = title, clickable = false), n(1, "Message", editable = true, sel = "msg")),
            s(wa, 7, n(0, "Priya", id = title, clickable = false), n(1, "hi", editable = true, sel = "msg"), n(2, "Send")),
            s(wa, 8, n(0, "Priya", id = title, clickable = false), n(1, "Message", editable = true, sel = "msg"), n(3, "hi", clickable = false)),
        )
        val dev = StoryDevice(screens) { at -> at == 3 }
        val model = Scripted(
            """{"do":"open_app","name":"YouTube"}""",
            """{"do":"set_text","target":0,"text":"lofi"}""",
            """{"do":"tap","target":0}""",
            """{"do":"open_app","name":"WhatsApp"}""",
            """{"do":"tap","target":0}""",
            """{"do":"set_text","target":1,"text":"hi"}""",
            """{"do":"tap","target":2}""",
            """{"do":"done","summary":"Lofi played on YouTube and I messaged Priya hi."}""",
        )
        val verifier = Scripted(pass)
        val out = run("Open YouTube and play lofi, then open WhatsApp and message Priya hi", dev, model, verifier, r2 = true)
        assertTrue(out.summary, out.ok)
        assertEquals(1, verifier.prompts.size) // the checker was asked, not bypassed by the audio reject
        assertTrue(verifier.prompts[0], verifier.prompts[0].contains("\"audio_playing_now\":false"))
        assertTrue(verifier.prompts[0], verifier.prompts[0].contains("\"audio_played_earlier_in_task\":true"))
        // The nudge after the play tap no longer says "emit done" for a part that isn't the last.
        assertTrue(model.prompts[3], model.prompts[3].contains("if that was the last thing the goal asked for, emit done"))
        // Once heard, the paused audio in WhatsApp isn't reported as "nothing audible" (it would pull the operator back).
        assertTrue(model.prompts.drop(4).none { it.contains("AUDIO: nothing audible") })
        assertTrue(VERIFY_SYSTEM.contains("audio_played_earlier_in_task"))
    }

    @Test fun aGoalThatEndsOnPlaybackIsStillRejectedWhenNothingPlays() {
        val wa = "com.whatsapp"
        val yt = "com.google.android.youtube"
        val screens = listOf(
            s(wa, 1, n(0, "Message", editable = true, sel = "msg")),
            s(wa, 2, n(0, "hello there", editable = true, sel = "msg"), n(1, "Send")),
            s(yt, 3, n(0, "lofi hip hop radio")),
            s(yt, 4, n(0, "Play video"), n(1, "lofi hip hop radio")),
        )
        val verifier = Scripted(pass, pass)
        val out = run("Message Priya hello there on WhatsApp, then play lofi on YouTube",
            StoryDevice(screens) { false },
            Scripted(
                """{"do":"set_text","target":0,"text":"hello there"}""", """{"do":"tap","target":1}""",
                """{"do":"open_app","name":"YouTube"}""", """{"do":"tap","target":0}""",
                """{"do":"done","summary":"Playing."}""", """{"do":"done","summary":"Playing."}""",
            ),
            verifier, r2 = true)
        assertFalse(out.ok)
        assertTrue(out.summary, out.summary.contains("nothing is playing"))
        assertEquals(0, verifier.prompts.size)
    }

    @Test fun playbackIsTheLastPartUnlessAnotherPartFollowsIt() {
        assertTrue(playbackIsLastPart("open Spotify and play Back in Black by AC/DC"))
        assertTrue(playbackIsLastPart("play some jazz on Spotify"))
        assertTrue(playbackIsLastPart("play rock and roll on YouTube"))
        assertTrue(playbackIsLastPart("Message Priya hi, then play lofi on YouTube"))
        assertFalse(playbackIsLastPart("Open YouTube and play lofi, then open WhatsApp and message Priya hi"))
        assertFalse(playbackIsLastPart("Play lofi on YouTube and send the link to Priya"))
        // No part singles out the playback: read strictly, as ending on it.
        assertTrue(playbackIsLastPart("Open Spotify, then resume"))
    }

    // ── 2. The same text to two people ──

    private val wa = "com.whatsapp"
    private val titleId = "com.whatsapp:id/conversation_contact_name"

    private fun chat(who: String, gen: Long, field: String = "Message", sent: Boolean = false) = s(
        wa, gen,
        n(0, who, id = titleId, clickable = false),
        n(1, field, editable = true, sel = "msg"),
        n(2, "Send", sel = "send"),
        *(if (sent) arrayOf(n(3, "I'm running late", clickable = false)) else emptyArray()),
    )

    @Test fun theSameTextToTwoChatsIsNotADuplicate() {
        val list = s(wa, 2, n(0, "Priya"), n(1, "Rahul"))
        val screens = listOf(
            s("com.launcher", 1, n(0, "WhatsApp")),
            list,
            chat("Priya", 3), chat("Priya", 4, "I'm running late"), chat("Priya", 5, sent = true),
            list.copy(generation = 6),
            chat("Rahul", 7), chat("Rahul", 8, "I'm running late"), chat("Rahul", 9, sent = true),
        )
        val dev = StoryDevice(screens)
        val out = run("Message Priya and Rahul on WhatsApp: I'm running late", dev,
            Scripted(
                """{"do":"open_app","name":"WhatsApp"}""", """{"do":"tap","target":0}""",
                """{"do":"set_text","target":1,"text":"I'm running late"}""", """{"do":"tap","target":2}""",
                """{"do":"back"}""", """{"do":"tap","target":1}""",
                """{"do":"set_text","target":1,"text":"I'm running late"}""", """{"do":"tap","target":2}""",
                """{"do":"done","summary":"Sent it to Priya and Rahul."}""",
            ),
            Scripted(pass), r2 = true)
        assertTrue(out.summary, out.ok)
        assertEquals(2, dev.actions.count { it == "tap:2" }) // both sends went out
    }

    @Test fun theSameTextTwiceInOneChatIsStillRefusedAndSaysWhatWasSent() {
        val screens = listOf(
            chat("Priya", 3), chat("Priya", 4, "I'm running late"), chat("Priya", 5, sent = true),
        )
        val dev = StoryDevice(screens)
        val out = run("Message Priya and Rahul on WhatsApp: I'm running late", dev,
            Scripted(
                """{"do":"set_text","target":1,"text":"I'm running late"}""", """{"do":"tap","target":2}""",
                """{"do":"set_text","target":1,"text":"I'm running late"}""",
            ),
            Scripted(pass), r2 = true)
        assertFalse(out.ok)
        assertEquals(listOf("set:1:I'm running late", "tap:2"), dev.actions) // never typed twice
        assertTrue(out.summary, out.summary.contains("already entered \"I'm running late\" in the chat with Priya"))
        assertTrue(out.summary, out.summary.contains("Sent before I stopped: \"I'm running late\" to Priya"))
    }

    @Test fun aChatIsOnlyTakenFromTheScreenWhenItIsReallyNamed() {
        val goal = "Message Priya and Rahul: I'm running late"
        val list = OpNode(5, "", "RecyclerView", scrollable = true, selector = "list", windowId = 3, bounds = OpBounds(0, 300, 1080, 1700))
        fun screenWith(vararg top: OpNode) = OpObservation(
            "org.telegram", listOf(*top, list,
                OpNode(6, "Rahul said hi", "TextView", selector = "b1", windowId = 3, bounds = OpBounds(40, 400, 600, 80)),
                OpNode(7, "Message", "EditText", editable = true, selector = "msg", windowId = 3, bounds = OpBounds(0, 2200, 900, 100))),
            windowId = 3, screenW = 1080, screenH = 2400,
        )
        val name = OpNode(1, "Priya Sharma", "TextView", selector = "t", windowId = 3, bounds = OpBounds(150, 60, 400, 50))
        val status = OpNode(2, "online", "TextView", selector = "st", windowId = 3, bounds = OpBounds(150, 115, 400, 40))
        // A toolbar title that names someone the goal names — never a bubble in the list.
        assertEquals("Priya Sharma", chatTitle(screenWith(name, status), goal))
        // A status line ("online", "last seen today") is not a chat.
        assertEquals("", chatTitle(screenWith(status), goal))
        // Words of the message itself don't name a chat.
        assertEquals("", chatTitle(screenWith(name.copy(text = "late")), goal, "I'm running late"))
        // A chat-title view by id needs no goal match.
        assertEquals("Mom", chatTitle(screenWith(name.copy(text = "Mom", id = "com.whatsapp:id/conversation_contact_name")), goal))
    }

    @Test fun aChatTheScreenDoesntNameIsTreatedAsTheSameOneAndNoSendIsClaimedOffAnUnlabelledTap() {
        // No title anywhere: the old text-only guard, and an unlabelled icon tap (R2 in a
        // messaging goal) is not reported as a send.
        val field = n(0, "Message", editable = true, sel = "msg")
        val icon = n(1, "", sel = "fab")
        val screens = listOf(
            s(wa, 1, field, icon),
            s(wa, 2, field.copy(text = "I'm running late"), icon),
            s(wa, 3, field, icon, n(2, "I'm running late", clickable = false)),
        )
        val dev = StoryDevice(screens)
        val out = run("Message Priya and Rahul: I'm running late", dev,
            Scripted(
                """{"do":"set_text","target":0,"text":"I'm running late"}""", """{"do":"tap","target":1}""",
                """{"do":"set_text","target":0,"text":"I'm running late"}""",
            ),
            Scripted(pass), r2 = true)
        assertFalse(out.ok)
        assertEquals(listOf("set:0:I'm running late", "tap:1"), dev.actions)
        assertTrue(out.summary, out.summary.contains("already entered \"I'm running late\" once"))
        assertFalse(out.summary, out.summary.contains("Sent before I stopped"))
        // What counts as a send: Enter, or a control that says it sends.
        val obs = s(wa, 1, n(0, "Send"), n(1, "", id = "com.whatsapp:id/send_button"), icon.copy(index = 2))
        fun cmd(j: String) = parseCommand(j)!!
        assertTrue(sendsMessage(cmd("""{"do":"enter","target":0}"""), obs))
        assertTrue(sendsMessage(cmd("""{"do":"tap","target":0}"""), obs))
        assertTrue(sendsMessage(cmd("""{"do":"tap","target":1}"""), obs))
        assertFalse(sendsMessage(cmd("""{"do":"tap","target":2}"""), obs))
    }

    // ── 3. A change plus a lookup in a sensitive area ──

    @Test fun aChangeJoinedToASensitiveLookupIsNotCritical() {
        assertEquals("R1", classifyGoalRisk("Turn on Bluetooth and tell me my security patch level"))
        assertEquals("R1", classifyGoalRisk("Turn on Wi-Fi and check which apps have camera permission"))
        // A part that changes something in a sensitive area keeps it critical — also when it
        // only points back at what the reading part found…
        assertEquals("R3", classifyGoalRisk("Turn off the security updates and tell me the patch level"))
        assertEquals("R3", classifyGoalRisk("Show me which apps have device administrator access and revoke it"))
        assertEquals("R3", classifyGoalRisk("Find the security setting for unknown sources and turn it on"))
        assertEquals("R3", classifyGoalRisk("Check which apps have camera permission and deny them"))
        // …and critical acts stay R3 in every goal.
        assertEquals("R3", classifyGoalRisk("Turn on Bluetooth and tell me my Wi-Fi password"))
        assertEquals("R3", classifyGoalRisk("Delete the old photos and check the security patch level"))
        assertEquals("R3", classifyGoalRisk("Check my bank balance and turn on dark mode"))
        // The lookup alone, as before.
        assertEquals("R1", classifyGoalRisk("on my phone, check in Settings what the security patch level is"))

        val obs = s("com.android.settings", 2, n(0, "Security and privacy"), n(1, "Delete account"))
        fun cmd(j: String) = parseCommand(j)!!
        val chain = "Turn on Bluetooth and tell me my security patch level"
        assertEquals("R1", classifyAction(chain, cmd("""{"do":"tap","target":0}"""), obs).risk)
        assertEquals("R3", classifyAction(chain, cmd("""{"do":"tap","target":1}"""), obs).risk)
        assertEquals("R3", classifyAction("Turn off security updates and tell me the patch level", cmd("""{"do":"tap","target":0}"""), obs).risk)
        assertEquals("R3", classifyAction("Find the security setting for unknown sources and turn it on", cmd("""{"do":"tap","target":0}"""), obs).risk)
    }

    @Test fun theChainRunsThroughTheSecurityPageWithoutSuspending() {
        val settings = "com.android.settings"
        val screens = listOf(
            s(settings, 1, n(0, "Bluetooth", checked = false), n(1, "Security and privacy")),
            s(settings, 2, n(0, "Bluetooth", checked = true), n(1, "Security and privacy")),
            s(settings, 3, n(0, "Security update"), n(1, "Security patch level 1 November 2026", clickable = false)),
        )
        val dev = StoryDevice(screens)
        val out = run("Turn on Bluetooth and tell me my security patch level", dev,
            Scripted(
                """{"do":"tap","target":0}""", """{"do":"tap","target":1}""",
                """{"do":"done","summary":"Bluetooth is on; the security patch level is 1 November 2026."}""",
            ),
            Scripted(pass))
        assertTrue(out.summary, out.ok)
        assertFalse(out.needsApproval)
        assertEquals(listOf("tap:0", "tap:1"), dev.actions)
    }

    // ── 4. The app opened without a model call is the first part's ──

    @Test fun theAppPreOpenedIsTheOneTheGoalsFirstPartNames() {
        val apps = listOf(
            "YouTube", "YouTube Music", "WhatsApp", "Settings", "Clock", "Camera", "Gallery", "Chrome Beta",
            "Gmail", "Amazon", "Spotify", "Google", "Phone", "Messages",
        )
        fun open(goal: String) = appToOpenFirst(goal, apps)
        assertEquals("YouTube", open("Search YouTube for lofi and send the link to Priya on WhatsApp"))
        assertEquals("Gmail", open("Copy the tracking number from Gmail and search it in Chrome"))
        assertEquals("YouTube", open("Open YouTube and play lofi, then open WhatsApp and message Priya hi"))
        assertEquals("YouTube", open("Open YouTube and search for lofi beats then play the first one"))
        assertEquals("Settings", open("Open settings, turn on dark mode, then go back home"))
        assertEquals("Settings", open("on my phone, check in Settings what the security patch level is"))
        assertEquals("YouTube Music", open("play lofi on YouTube Music"))
        assertEquals("WhatsApp", open("message Priya hi on WhatsApp"))
        // "Chrome" names "Chrome Beta"; the opened app wins over the searched-with one.
        assertEquals("Chrome Beta", open("open Chrome and search Google for the weather"))
        assertEquals("Chrome Beta", open("search Google for the weather in Chrome"))
        // The first part names no app (the camera isn't named) or two without saying which: the model decides.
        assertNull(open("Turn on Bluetooth and play my liked songs on Spotify"))
        assertNull(open("Take a selfie and send it to Priya on WhatsApp"))
        assertNull(open("Share the Spotify song to WhatsApp"))
        assertNull(open("what time is it"))
    }

    // ── 5. A chain that stops halfway says which parts landed ──

    private val halfDone = """{"checks":[{"need":"lofi playing on YouTube","evidence":"Pause video seen after the tap","met":true},""" +
        """{"need":"message Priya hi","evidence":"no sent bubble","met":false}],"verdict":"fail","reason":"no message to Priya"}"""

    @Test fun theCheckersPerPartVerdictIsKept() {
        val v = parseVerdict(halfDone)!!
        assertFalse(v.pass)
        assertEquals(listOf("lofi playing on YouTube"), v.met)
        assertEquals(listOf("message Priya hi"), v.unmet)
        assertEquals("Done: lofi playing on YouTube; not done: message Priya hi.", partsLine(v.met, v.unmet))
        assertEquals("", partsLine(emptyList(), listOf("x")))
        // A "pass" listing an unmet check still keeps both lists.
        val contradicted = parseVerdict(halfDone.replace("\"verdict\":\"fail\"", "\"verdict\":\"pass\""))!!
        assertFalse(contradicted.pass)
        assertEquals(listOf("lofi playing on YouTube"), contradicted.met)
        assertTrue(VERIFY_SYSTEM.contains("one check per part of the goal"))
        assertFalse(VERIFY_SYSTEM.contains("one to four"))
    }

    @Test fun aGiveUpSaysWhichPartsLanded() {
        val screens = listOf(s("com.x", 1, n(0, "Go")), s("com.x", 2, n(0, "Went")))
        val out = run("Open YouTube and play lofi, then open WhatsApp and message Priya hi", StoryDevice(screens),
            Scripted("""{"do":"tap","target":0}""", """{"do":"fail","summary":"I couldn't find Priya."}"""),
            Scripted(halfDone))
        assertFalse(out.ok)
        assertEquals("I couldn't find Priya. Done: lofi playing on YouTube; not done: message Priya hi.", out.summary)
    }

    @Test fun anUnverifiedEndingSaysWhichPartsLanded() {
        val screens = listOf(s("com.x", 1, n(0, "Go")), s("com.x", 2, n(0, "Went")))
        val out = run("Open YouTube and play lofi, then open WhatsApp and message Priya hi", StoryDevice(screens),
            Scripted("""{"do":"tap","target":0}""", """{"do":"done","summary":"All done."}""", """{"do":"done","summary":"All done."}"""),
            Scripted(halfDone, halfDone))
        assertFalse(out.ok)
        assertEquals("unverified", out.error)
        assertTrue(out.summary, out.summary.contains("Done: lofi playing on YouTube; not done: message Priya hi."))
    }

    @Test fun theFirstAppOfALongChainStaysInTheHistory() {
        val steps = listOf("open_app YouTube — ok → now in com.google.android.youtube", "tap[3] \"lofi\" — ok → new: \"Pause video\"") +
            (1..23).map { "tap[$it] \"Row $it\" — ok" }
        val forChecker = checkerSteps(steps)
        assertEquals(OperatorLoop.VERIFY_LAST_STEPS + 1, forChecker.size)
        assertTrue(forChecker[0], forChecker[0].contains("open_app YouTube → now in com.google.android.youtube"))
        assertTrue(forChecker[0], forChecker[0].contains("tap[3] \"lofi\" → new: \"Pause video\""))
        assertEquals(steps.takeLast(4), checkerSteps(steps.takeLast(4)))
        // The per-step prompt keeps its short window, but says which apps the omitted part opened.
        val prompt = stepPrompt("goal", steps, s("com.whatsapp", 1, n(0, "Priya")))
        assertTrue(prompt, prompt.contains("earlier steps omitted; they opened YouTube)"))
    }
}

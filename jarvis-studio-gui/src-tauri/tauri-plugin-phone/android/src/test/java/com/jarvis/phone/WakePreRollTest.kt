package com.jarvis.phone

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WakePreRollTest {
    @Test
    fun `ring keeps the newest samples, oldest first`() {
        val ring = PreRollRing(4)
        ring.write(shortArrayOf(1, 2))
        assertArrayEquals(shortArrayOf(1, 2), ring.snapshot()) // not yet full
        ring.write(shortArrayOf(3, 4, 5))
        assertArrayEquals(shortArrayOf(2, 3, 4, 5), ring.snapshot())
        ring.write(shortArrayOf(6, 7, 8, 9, 10))
        assertArrayEquals(shortArrayOf(7, 8, 9, 10), ring.snapshot())
    }

    /** Feed 80 ms chunks (1280 samples) of [pattern]: 'L' loud, '.' quiet. Returns the
     *  chunk index the capture ended on (-1 = never) and the capture. */
    private fun run(pattern: String, seed: ShortArray = ShortArray(0)): Pair<Int, CommandCapture> {
        val c = CommandCapture(seed, 16_000)
        pattern.forEachIndexed { i, ch ->
            if (c.add(ShortArray(1280) { i.toShort() }, ch == 'L')) return i to c
        }
        return -1 to c
    }

    @Test
    fun `one breath - a command right after the wake is kept, from its first word`() {
        // "Hey Jarvis open YouTube": the tail of "Jarvis", then the command at once.
        val (end, c) = run("LLLLLLLLLLLL" + ".".repeat(20), seed = ShortArray(48_000) { 7 })
        assertTrue(c.speech)
        assertEquals(11 + 18, end) // 1.4 s (18 chunks) after the last loud one
        val audio = c.audio()
        assertEquals(7, audio[0].toInt()) // the pre-roll leads the clip
        assertEquals(48_000 + 30 * 1280, audio.size)
        assertEquals(0, audio[48_000].toInt()) // then every chunk after the wake, none lost
    }

    @Test
    fun `two breaths - a pause after the wake doesn't end it before the command`() {
        // wake tail, ~1.5 s waiting for the beep, then the command. The wake's own tail
        // isn't speech, so the command after the pause is not a resume: 1.4 s still ends it.
        val (end, c) = run("LL" + ".".repeat(18) + "LLLLLL" + ".".repeat(20))
        assertTrue(c.speech)
        assertEquals(25 + 18, end)
    }

    @Test
    fun `a first pause of 1_2 s survives, and the speaker going on earns the 2 s window`() {
        // "turn on the torch … and set an alarm": cut at its first breath with a 1 s window
        // (2026-12-04).
        val (end, c) = run("LLLLLLLLLLLL" + ".".repeat(15) + "LLLLLL" + ".".repeat(30))
        assertTrue(c.speech)
        assertEquals(32 + 25, end) // 2 s (25 chunks) after the last loud one
    }

    @Test
    fun `after a resume, 1_2 s and 1_8 s pauses between the parts of a chain survive`() {
        val (end, c) = run(
            "LLLLLLLLLLLL" + ".".repeat(6) + // a 480 ms breath, then the speaker goes on: a resume
                "LLLLLL" + ".".repeat(15) + // 1.2 s
                "LLLLLL" + ".".repeat(23) + // 1.84 s
                "LLLLLL" + ".".repeat(30),
        )
        assertTrue(c.speech)
        assertEquals(73 + 25, end)
    }

    @Test
    fun `a breath inside a phrase is not a resume - 1_4 s still ends it`() {
        val (end, _) = run("LLLLLL" + "..." + "LLLLLL" + ".".repeat(30)) // 240 ms
        assertEquals(14 + 18, end)
    }

    @Test
    fun `before any resume a pause over 1_4 s ends the command`() {
        val (end, _) = run("LLLLLLLLLLLL" + ".".repeat(18) + "LLLLLL" + ".".repeat(30))
        assertEquals(11 + 18, end)
    }

    @Test
    fun `nothing said - ends at 4 s with no speech, and the wake's own tail doesn't count`() {
        val (end, c) = run("LLL" + ".".repeat(60))
        assertFalse(c.speech)
        assertEquals(49, end) // 50 chunks = 4 s
    }

    /** Live 2026-12-23: "Hey Jarvis", its beep in the mic, a 1.8 s pause, then the command. */
    @Test
    fun `JARVIS's own beep isn't the command - a pause after it doesn't end the recording`() {
        val (end, c) = run("LLLLLL" + ".".repeat(23) + "LLLLLLLLLL" + ".".repeat(30))
        assertTrue(c.speech)
        assertEquals(38 + 18, end)
    }

    @Test
    fun `a one-word command in the wake's breath still goes out, after a longer quiet`() {
        val (end, c) = run("LLLLLLLL" + ".".repeat(60)) // "Hey Jarvis, stop"
        assertTrue(c.speech)
        assertEquals(7 + 32, end) // 2.5 s
    }

    private fun heard(pattern: String) =
        pattern.mapIndexed { i, ch -> ShortArray(1280) { i.toShort() } to (ch == 'L') }

    /** Live 2026-12-23: the command was said while the bare "Hey Jarvis" was transcribed. */
    @Test
    fun `listening on keeps what was already said, then ends on a pause as usual`() {
        val (c, over) = CommandCapture.after(heard("....LLLL"), 16_000)
        assertFalse(over)
        var more = 0
        while (!c.add(ShortArray(1280), more < 4)) more++
        assertEquals(3 + 18, more) // four more loud chunks, then 1.4 s
        assertTrue(c.speech)
        assertEquals(4, c.audio()[4 * 1280].toInt()) // the first words are in it
    }

    @Test
    fun `listening on - a command already over is handed over at once`() {
        val (c, over) = CommandCapture.after(heard("LLL" + ".".repeat(18)), 16_000)
        assertTrue(over)
        assertTrue(c.speech)
    }

    @Test
    fun `listening on waits 8 s for the first word`() {
        val (c, over) = CommandCapture.after(heard("."), 16_000)
        assertFalse(over)
        var more = 1
        while (!c.add(ShortArray(1280), false)) more++
        assertEquals(99, more) // 100 chunks = 8 s
        assertFalse(c.speech)
    }

    @Test
    fun `scattered room blips are not speech - a silent wake ends at 4 s`() {
        val (end, c) = run("L" + ".L..".repeat(20))
        assertFalse(c.speech)
        assertEquals(49, end)
    }

    @Test
    fun `a long command is cut at the 15 s ceiling`() {
        val (end, c) = run("L".repeat(200))
        assertTrue(c.speech)
        assertEquals(187, end) // 188 chunks = 15.04 s (the buffer fills half-way into the last)
    }

    private fun chunk(rms: Double) =
        ShortArray(1280) { ((if (it % 2 == 0) 1 else -1) * (rms * 32768).toInt()).toShort() }

    @Test
    fun `noise floor - steady room noise is quiet, speech over it is loud`() {
        val f = NoiseFloor()
        repeat(20) { assertFalse(f.loud(chunk(0.009))) }
        assertTrue(f.loud(chunk(0.09)))
    }

    @Test
    fun `noise floor - a long command at 2-3x a noisy room stays loud throughout`() {
        // Live 2026-10-11: room 0.020, the command 0.040-0.060 for ~1.6 s.
        val f = NoiseFloor()
        repeat(35) { f.loud(chunk(0.020)) }
        repeat(15) { f.loud(chunk(0.060)) } // "Hey Jarvis" in the pre-roll
        f.hold()
        repeat(30) { assertTrue("speech chunk $it", f.loud(chunk(0.048))) }
        assertFalse(f.loud(chunk(0.022)))
    }

    @Test
    fun `noise floor - one unusually quiet chunk doesn't make the room count as speech`() {
        val f = NoiseFloor()
        repeat(20) { f.loud(chunk(0.020)) }
        f.loud(chunk(0.004))
        f.hold()
        repeat(10) { assertFalse("room chunk $it", f.loud(chunk(0.022))) }
    }

    @Test
    fun `noise floor - the near-silent chunks of a mic just opening don't stick`() {
        // Live 2026-10-11: a floor seeded from them sat at 0.003, the room (0.020) counted as
        // speech, and every capture ran to 10 s.
        val f = NoiseFloor()
        repeat(5) { f.loud(chunk(0.0)) }
        repeat(3) { f.loud(chunk(0.003)) }
        repeat(50) { f.loud(chunk(0.020)) }
        f.hold()
        assertFalse(f.loud(chunk(0.022)))
        assertTrue(f.loud(chunk(0.05)))
    }

    @Test
    fun `wav header describes 16-bit mono PCM and the samples follow little-endian`() {
        val wav = pcm16Wav(shortArrayOf(1, -2, 300), 16_000)
        val b = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals("RIFF", String(wav, 0, 4, Charsets.US_ASCII))
        assertEquals(36 + 6, b.getInt(4))
        assertEquals("WAVEfmt ", String(wav, 8, 8, Charsets.US_ASCII))
        assertEquals(1, b.getShort(20).toInt()) // PCM
        assertEquals(1, b.getShort(22).toInt()) // mono
        assertEquals(16_000, b.getInt(24))
        assertEquals(32_000, b.getInt(28)) // byte rate
        assertEquals(16, b.getShort(34).toInt())
        assertEquals("data", String(wav, 36, 4, Charsets.US_ASCII))
        assertEquals(6, b.getInt(40))
        assertEquals(listOf<Short>(1, -2, 300), listOf(b.getShort(44), b.getShort(46), b.getShort(48)))
        assertEquals(50, wav.size)
    }
}

package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Stand-in models that say what they were given. */
class WakeModelTest {
    private val heard = mutableListOf<FloatArray>()
    private val seen = mutableListOf<FloatArray>()
    private val scored = mutableListOf<FloatArray>()
    private var row = 0f
    private var embedding = 0f

    private fun stream() = WakeStream(
        mel = { sound ->
            heard += sound.copyOf()
            // The real model's count: one row per 160 samples, less the window's edges.
            val n = (sound.size - 400) / 160
            FloatArray(n * WakeStream.MEL) { if (it % WakeStream.MEL == 0) ++row else row }
        },
        embed = { rows -> seen += rows.copyOf(); embedding++; FloatArray(WakeStream.EMBEDDING) { embedding } },
        score = { steps -> scored += steps.copyOf(); steps.last() },
    )

    private fun chunk(from: Int, size: Int = WakeStream.CHUNK) = ShortArray(size) { (from + it).toShort() }

    @Test
    fun `it starts full of noise, not of zeros`() {
        stream()
        assertEquals(1, heard.size)
        assertEquals(64_000, heard[0].size)
        assertTrue(heard[0].any { it > 500f } && heard[0].any { it < -500f })
        assertEquals(WakeStream.STEPS, seen.size)
        // The last window ends on the last row, each 8 rows after the one before.
        assertEquals(row, seen.last().last())
        assertEquals(8f, seen[1].last() - seen[0].last())
    }

    @Test
    fun `each chunk is heard with the 480 samples before it`() {
        val s = stream()
        heard.clear()
        s.hear(chunk(0)); s.hear(chunk(1280)); s.hear(chunk(2560))
        assertEquals(listOf(1280, 1760, 1760), heard.map { it.size })
        assertEquals((1280 - 480) / 32768f, heard[1].first())
        assertEquals((2560 - 480) / 32768f, heard[2].first())
        assertEquals(3839 / 32768f, heard[2].last())
    }

    @Test
    fun `the newest rows and embeddings are last, in order`() {
        val s = stream()
        seen.clear(); scored.clear()
        repeat(20) { s.hear(chunk(it * 100)) }
        val rows = seen.last().filterIndexed { i, _ -> i % WakeStream.MEL == 0 }
        assertEquals(WakeStream.ROWS, rows.size)
        assertEquals((0 until WakeStream.ROWS).map { row - WakeStream.ROWS + 1 + it }, rows)
        val steps = scored.last().filterIndexed { i, _ -> i % WakeStream.EMBEDDING == 0 }
        assertEquals((0 until WakeStream.STEPS).map { embedding - WakeStream.STEPS + 1 + it }, steps)
    }

    @Test
    fun `a short read waits for the rest of its chunk`() {
        val s = stream()
        heard.clear(); scored.clear()
        val before = s.hear(chunk(0))
        assertEquals(before, s.hear(chunk(1280, 700)))
        assertEquals(1, scored.size)
        assertTrue(s.hear(chunk(1980, 580)) > before)
        assertEquals(1280 / 32768f, heard[1][480])
        assertEquals(2559 / 32768f, heard[1].last())
    }
}

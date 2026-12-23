package com.jarvis.phone

import java.util.ArrayDeque
import org.junit.Assert.assertEquals
import org.junit.Test

class WakeHistoryTest {
    @Test
    fun `the library reads the same samples from a trimmed history`() {
        val whole = ArrayDeque<Float>()
        val trimmed = ArrayDeque<Float>()
        var n = 0
        repeat(6) {
            repeat(1280) { n++; whole.offer(n.toFloat()); trimmed.offer(n.toFloat()) }
            // What AudioProcessor.streamingMelSpectrogram hands to the model.
            assertEquals(whole.toList().takeLast(1280 + 480), trimmed.toList().takeLast(1280 + 480))
            WakeHistory.trim(trimmed)
            assertEquals(WakeHistory.KEEP, trimmed.size)
        }
        WakeHistory.trim(null)
    }

    @Test
    fun `the library still keeps its history where we look for it`() {
        val field = Class.forName("com.rementia.openwakeword.lib.audio.AudioProcessor", false, javaClass.classLoader)
            .getDeclaredField("rawDataBuffer")
        assertEquals(ArrayDeque::class.java, field.type)
    }
}

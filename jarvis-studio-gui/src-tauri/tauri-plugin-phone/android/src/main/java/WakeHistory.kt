package com.jarvis.phone

import java.util.ArrayDeque

/**
 * openWakeWord 0.1.5 keeps the last 10 s of sound as 160,000 boxed floats and, for every 80 ms
 * chunk, copies all of them to read the newest 1,760 (the chunk plus [KEEP] before it). That was
 * most of what listening cost (measured on the phone 2026-12-23). It never looks further back,
 * so what is older is dropped after each chunk and the scores stay exactly the same.
 */
internal object WakeHistory {
    /** What the library's melspectrogram reads from before the new chunk: 160 * 3 samples. */
    const val KEEP = 480

    /** The library's private buffer; null if an update renamed it, which only costs the saving. */
    fun of(processor: Any): ArrayDeque<*>? =
        try {
            processor.javaClass.getDeclaredField("rawDataBuffer").apply { isAccessible = true }
                .get(processor) as? ArrayDeque<*>
        } catch (e: Exception) {
            android.util.Log.w("JarvisWW", "can't trim the library's history: ${e.message}")
            null
        }

    fun trim(history: ArrayDeque<*>?) {
        while (history != null && history.size > KEEP) history.poll()
    }
}

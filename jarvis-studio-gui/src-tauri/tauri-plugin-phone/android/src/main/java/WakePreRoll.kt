package com.jarvis.phone

import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * The last few seconds the wake-word model heard. On a detection they go to a real speech
 * recogniser, which must hear "Hey Jarvis" in them before the command counts: the small
 * on-device model also fires on conversation that only sounds close (live 2026-09-26, it
 * typed a nearby conversation into JARVIS), and scores alone can't separate the two —
 * genuine wakes on this phone scored as low as 0.37. Android-free, so it's JVM-tested.
 */
class PreRollRing(private val capacity: Int) {
    private val buf = ShortArray(capacity)
    private var pos = 0
    private var filled = false

    // Written by the listen loop, read by WakeWordManager.stop() on the main thread.
    @Synchronized
    fun write(samples: ShortArray) {
        for (s in samples) {
            buf[pos] = s
            pos = (pos + 1) % capacity
            if (pos == 0) filled = true
        }
    }

    /** Everything held, oldest first. */
    @Synchronized
    fun snapshot(): ShortArray =
        if (filled) buf.copyOfRange(pos, capacity) + buf.copyOfRange(0, pos) else buf.copyOfRange(0, pos)
}

/**
 * The command after a wake, recorded from the same microphone stream the wake came from.
 * The old flow stopped this engine and opened the WebView's mic instead, and the ~0.5–1 s
 * handoff lost the start of "Hey Jarvis, open X" said in one breath. Seeded with the
 * pre-roll, so one clip holds "Hey Jarvis" and the command (one transcription, which also
 * serves as the wake check). Ends on a pause after speech, no speech at all, or a ceiling.
 */
class CommandCapture(
    seed: ShortArray,
    private val sampleRate: Int,
    /** False when listening on ([after]): no "Jarvis" tail and no beep to leave out. */
    private val cued: Boolean = true,
) {
    companion object {
        /** The model fires before "Jarvis" has ended; loud audio this soon is its tail. */
        const val GRACE_MS = 300L
        /** JARVIS's own beep (and buzz) reaches the mic up to about here. Counted as speech, it
         *  ended the command 1.4 s later, before the user had said a word (live 2026-12-23).
         *  Sound that stops this early may also be a short command said in one breath ... */
        const val CUE_MS = 800L
        /** ... so it takes this long a quiet to end on it alone. */
        const val EARLY_SILENCE_MS = 2_500L
        /** Speech comes in runs; a lone loud chunk is a room blip (live 2026-10-11: scattered
         *  single blips added up to "speech" and kept a silent wake recording for 6–8 s). */
        const val MIN_RUN_CHUNKS = 2
        /** The pause that ends a command. At 1 s, "turn on the torch … and set an alarm"
         *  was cut at its first breath (2026-12-04 audit: the longest pause that survived
         *  was 880 ms, and 1.2 s between the parts of a chain always cut it). 1.4 s is
         *  tap-to-talk's window (stt.ts). A one-breath command is sent 0.4 s later:
         *  accepted, chained commands matter more. */
        const val SILENCE_MS = 1_400L
        /** Speech again after a pause this long: the speaker is going on to another part ... */
        const val RESUME_GAP_MS = 400L
        /** ... so from then on it takes this long a pause to end the command: the speaker
         *  may stop to pick the next part again (2026-12-04). */
        const val LONG_SILENCE_MS = 2_000L
        const val NO_SPEECH_MS = 4_000L
        /** Listening on after a bare "Hey Jarvis": tap-to-talk's wait (stt.ts). */
        const val LISTEN_ON_MS = 8_000L
        /** 10 s cut a 12 s chain (2026-12-04); the pre-roll adds up to 3 s to the clip. */
        const val MAX_MS = 15_000L

        /** A capture for the command a wake came without, starting with the chunks [heard]
         *  since the wake's own ended; true when the command is already over in them. */
        fun after(heard: Iterable<Pair<ShortArray, Boolean>>, sampleRate: Int): Pair<CommandCapture, Boolean> {
            val c = CommandCapture(ShortArray(0), sampleRate, cued = false)
            return c to heard.any { (chunk, loud) -> c.add(chunk, loud) }
        }
    }

    private val buf = ShortArray(seed.size + (sampleRate * MAX_MS / 1000).toInt()).also { seed.copyInto(it) }
    private var size = seed.size
    private var afterWake = 0L // samples since the wake
    private var run = 0 // consecutive loud chunks
    private var runStartMs = 0L // where the current run of loud chunks began
    private var lastLoudMs = 0L
    private var said = false // speech past the beep
    private var resumed = false // the speaker went on after a pause: LONG_SILENCE_MS ends it

    /** Whether anything past the wake word sounded like speech (the beep can). */
    var speech = false
        private set

    /** Add the next chunk; true once the command is over. */
    fun add(chunk: ShortArray, loud: Boolean): Boolean {
        val n = minOf(chunk.size, buf.size - size)
        chunk.copyInto(buf, size, 0, n)
        size += n
        val startMs = afterWake * 1000 / sampleRate
        afterWake += chunk.size
        val ms = afterWake * 1000 / sampleRate
        if (loud && run == 0) runStartMs = startMs
        run = if (loud) run + 1 else 0
        if (run >= MIN_RUN_CHUNKS && (!cued || ms > GRACE_MS)) {
            // The quiet before this run, measured from the last speech to its first chunk.
            if (said && runStartMs - lastLoudMs >= RESUME_GAP_MS) resumed = true
            lastLoudMs = ms
            speech = true
            if (!cued || ms > CUE_MS) said = true
        }
        val silence = if (resumed) LONG_SILENCE_MS else if (said) SILENCE_MS else EARLY_SILENCE_MS
        return ms >= MAX_MS || size == buf.size ||
            if (speech) ms - lastLoudMs >= silence else ms >= (if (cued) NO_SPEECH_MS else LISTEN_ON_MS)
    }

    fun audio(): ShortArray = buf.copyOf(size)
}

/**
 * Energy VAD against the room's level, per 80 ms chunk. The level is the 30th-percentile
 * chunk of the last 4 s before the wake, held fixed while the command records, so neither
 * the command nor one odd chunk can move it. Loud = [ratio]× the level. Tuned live
 * 2026-10-11 on the raw MIC source (no AGC): a room at ~0.020 put a spoken command at
 * 0.040–0.060, so the WebView capture's old 3× never fired; a tracked floor that dropped
 * instantly fell to a 0.004 chunk, and one that only rose on quiet chunks stuck at the
 * near-silent first chunks after the mic opened — either way the room counted as speech
 * and every capture ran to its 10 s ceiling.
 * ponytail: plain energy VAD — swap for a model VAD (Silero) if loud rooms keep commands
 * from ending. Tune [ratio]/[minRms] from the "command end" logcat line.
 */
class NoiseFloor(
    private val minRms: Float = 0.005f,
    private val ratio: Float = 2f,
    window: Int = 50,
) {
    private val recent = FloatArray(window)
    private var count = 0
    private var pos = 0
    @Volatile private var held = -1f // the level frozen for a command (-1 = idle)

    @Volatile var lastRms = 0f // read by the poll, for the orb
        private set

    /** The room's level: held during a command, else the last few seconds'. */
    val floor: Float
        get() = if (held >= 0f) held else level()

    private fun level(): Float {
        if (count == 0) return 0f
        val sorted = recent.copyOf(count).sorted()
        return sorted[(count - 1) * 3 / 10]
    }

    /** At a wake: judge the command against the room as it was just before. */
    fun hold() {
        held = level()
    }

    fun release() {
        held = -1f
    }

    fun loud(chunk: ShortArray): Boolean {
        var sum = 0.0
        for (s in chunk) sum += (s / 32768.0) * (s / 32768.0)
        val rms = if (chunk.isEmpty()) 0f else kotlin.math.sqrt(sum / chunk.size).toFloat()
        lastRms = rms
        // Exact zeros are the mic still opening, not the room.
        if (held < 0f && rms > 0f) {
            recent[pos] = rms
            pos = (pos + 1) % recent.size
            if (count < recent.size) count++
        }
        return rms > maxOf(minRms, floor * ratio)
    }
}

/** 16-bit mono PCM as a WAV file (what the recognisers accept without a codec). */
fun pcm16Wav(samples: ShortArray, sampleRate: Int): ByteArray {
    val data = samples.size * 2
    val out = ByteBuffer.allocate(44 + data).order(ByteOrder.LITTLE_ENDIAN)
    out.put("RIFF".toByteArray(Charsets.US_ASCII)).putInt(36 + data).put("WAVE".toByteArray(Charsets.US_ASCII))
    out.put("fmt ".toByteArray(Charsets.US_ASCII)).putInt(16)
        .putShort(1).putShort(1) // PCM, mono
        .putInt(sampleRate).putInt(sampleRate * 2)
        .putShort(2).putShort(16) // block align, bits per sample
    out.put("data".toByteArray(Charsets.US_ASCII)).putInt(data)
    for (s in samples) out.putShort(s)
    return out.array()
}

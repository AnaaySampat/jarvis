package com.jarvis.phone

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import java.nio.FloatBuffer
import kotlin.random.Random

/**
 * How openWakeWord scores sound, 80 ms at a time: sound → mel rows → one embedding of the last
 * 76 rows → a score from the last 16 embeddings. The three models are functions here, so the
 * bookkeeping between them is tested without a phone; [WakeModel] runs the real ones.
 *
 * Every array is flat, row after row. Not thread-safe: one listening loop owns it.
 */
internal class WakeStream(
    /** Sound in, mel rows out ([MEL] numbers each). */
    private val mel: (FloatArray) -> FloatArray,
    /** [ROWS] mel rows in, [EMBEDDING] numbers out. */
    private val embed: (FloatArray) -> FloatArray,
    /** [STEPS] embeddings in, 0..1 out. */
    private val score: (FloatArray) -> Float,
    random: Random = Random.Default,
) {
    companion object {
        const val CHUNK = 1280
        /** What the mel model needs from before the chunk: 160 * 3 samples. */
        const val BEFORE = 480
        const val MEL = 32
        const val ROWS = 76
        const val EMBEDDING = 96
        const val STEPS = 16
        private const val ROW_STEP = 8
        /** Mel rows that make exactly [STEPS] embeddings. */
        private const val WARM_ROWS = ROWS + ROW_STEP * (STEPS - 1)
        private const val WARM_SAMPLES = 64_000
    }

    private var before = FloatArray(0)
    private val rows = FloatArray(ROWS * MEL) { 1f }
    private val steps = FloatArray(STEPS * EMBEDDING)
    private val pending = FloatArray(CHUNK)
    private var filled = 0
    private var last = 0f

    init {
        // Start from the embeddings of noise, as openWakeWord does: zeros can score as a wake.
        val noise = mel(FloatArray(WARM_SAMPLES) { random.nextFloat() * 2000f - 1000f })
        val first = noise.size / MEL - WARM_ROWS
        check(first >= 0) { "the mel model gave too few rows" }
        for (i in 0 until STEPS) {
            val from = (first + i * ROW_STEP) * MEL
            push(steps, embed(noise.copyOfRange(from, from + ROWS * MEL)))
        }
    }

    /** The score after this sound (16-bit samples); a short read waits for the rest of its chunk. */
    fun hear(chunk: ShortArray): Float {
        for (s in chunk) {
            pending[filled++] = s / 32768f
            if (filled == CHUNK) {
                filled = 0
                last = step()
            }
        }
        return last
    }

    private fun step(): Float {
        val sound = before + pending
        push(rows, mel(sound))
        before = sound.copyOfRange(maxOf(0, sound.size - BEFORE), sound.size)
        push(steps, embed(rows))
        return score(steps)
    }

    /** Drop the oldest of [into] and put [new] at its end. */
    private fun push(into: FloatArray, new: FloatArray) {
        val n = minOf(new.size, into.size)
        into.copyInto(into, 0, n, into.size)
        new.copyInto(into, into.size - n, new.size - n, new.size)
    }
}

/**
 * The three openWakeWord models, each loaded once and kept open. The library this replaced
 * (xyz.rementia:openwakeword 0.1.5) read and built two of them again for every 80 ms of sound,
 * 25 times a second, and let ONNX's worker threads spin in between: most of a core, all day
 * (2026-12-26). One thread is plenty: a chunk takes a few ms.
 *
 * [close] must wait until no [hear] is running: closing a session in use kills the process.
 */
internal class WakeModel(asset: (String) -> ByteArray) : AutoCloseable {
    private val env = OrtEnvironment.getEnvironment()
    private val open = mutableListOf<OrtSession>()
    private val stream: WakeStream

    init {
        try {
            val mel = load(asset("melspectrogram.onnx"))
            val embedding = load(asset("embedding_model.onnx"))
            val wake = load(asset("hey_jarvis.onnx"))
            stream = WakeStream(
                mel = { sound ->
                    val out = run(mel, sound, 1, sound.size.toLong())
                    for (i in out.indices) out[i] = out[i] / 10f + 2f
                    out
                },
                embed = { run(embedding, it, 1, WakeStream.ROWS.toLong(), WakeStream.MEL.toLong(), 1) },
                score = { run(wake, it, 1, WakeStream.STEPS.toLong(), WakeStream.EMBEDDING.toLong())[0] },
            )
        } catch (e: Throwable) {
            close()
            throw e
        }
    }

    fun hear(chunk: ShortArray): Float = stream.hear(chunk)

    private fun load(model: ByteArray): OrtSession =
        OrtSession.SessionOptions().use { options ->
            options.setIntraOpNumThreads(1)
            options.setInterOpNumThreads(1)
            env.createSession(model, options)
        }.also { open += it }

    private fun run(session: OrtSession, input: FloatArray, vararg shape: Long): FloatArray =
        OnnxTensor.createTensor(env, FloatBuffer.wrap(input), shape).use { tensor ->
            session.run(mapOf(session.inputNames.first() to tensor)).use { result ->
                val out = (result.get(0) as OnnxTensor).floatBuffer
                FloatArray(out.remaining()).also { out.get(it) }
            }
        }

    override fun close() {
        open.forEach { it.close() }
        open.clear()
    }
}

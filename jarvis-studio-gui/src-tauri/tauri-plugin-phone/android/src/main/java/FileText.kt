package com.jarvis.phone

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset

/**
 * What read_file makes of a file's bytes (PhonePlugin.readFile): its text, or why there is
 * none. Decoded strictly: `String(bytes)` never fails, it turns a PDF or a photo into
 * replacement characters that read as a file's contents. Pure, so the JVM tests hold it.
 */
object FileText {
    const val MAX_BYTES = 200_000

    /** [text] when it could be read; otherwise [problem] says why, for the user. */
    data class Read(val text: String?, val problem: String = "")

    fun read(name: String, input: InputStream): Read {
        val bytes = upTo(MAX_BYTES + 1, input)
        return when {
            // Before the size: most PDFs are past it, and a smaller one wouldn't read either.
            starts(bytes, '%'.code, 'P'.code, 'D'.code, 'F'.code, '-'.code) -> Read(
                null,
                "“$name” is a PDF, and I can't read PDFs from your folder. Attach it in the chat with the " +
                    "paperclip and ask there (that needs a Gemini or Vertex AI key).",
            )
            bytes.size > MAX_BYTES -> Read(null, "That file is too large to read here (over ${MAX_BYTES / 1000} KB).")
            else -> text(bytes)?.let { Read(it) } ?: Read(
                null,
                "“$name” isn't text I can read: it may be a photo, an Office document or another binary file, " +
                    "or text saved in an old encoding (saving it again as UTF-8 fixes that).",
            )
        }
    }

    /** UTF-8, or UTF-16 that says so (Windows Notepad's); null when it's neither. */
    private fun text(bytes: ByteArray): String? {
        val (charset, mark) = when {
            starts(bytes, 0xEF, 0xBB, 0xBF) -> Charsets.UTF_8 to 3
            starts(bytes, 0xFF, 0xFE) -> Charsets.UTF_16LE to 2
            starts(bytes, 0xFE, 0xFF) -> Charsets.UTF_16BE to 2
            else -> Charsets.UTF_8 to 0
        }
        // Text never holds a NUL; a binary file that happens to decode nearly always does.
        return decode(bytes, mark, charset)?.takeIf { '\u0000' !in it }
    }

    /** A new decoder reports what it can't read instead of replacing it. */
    private fun decode(bytes: ByteArray, from: Int, charset: Charset): String? = try {
        charset.newDecoder().decode(ByteBuffer.wrap(bytes, from, bytes.size - from)).toString()
    } catch (_: CharacterCodingException) {
        null
    }

    private fun starts(bytes: ByteArray, vararg head: Int): Boolean =
        bytes.size >= head.size && head.indices.all { bytes[it] == head[it].toByte() }

    private fun upTo(max: Int, input: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8_192)
        while (out.size() < max) {
            val n = input.read(buffer, 0, minOf(buffer.size, max - out.size()))
            if (n < 0) break
            out.write(buffer, 0, n)
        }
        return out.toByteArray()
    }
}

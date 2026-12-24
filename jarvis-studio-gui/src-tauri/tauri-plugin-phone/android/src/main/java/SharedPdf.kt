package com.jarvis.phone

import java.io.InputStream
import java.io.OutputStream

/**
 * The rules for a PDF shared to JARVIS (ShareInbox.kt), without Android in them: which
 * link may be read, how much of it, whether it is a PDF, and what to call it. The sender
 * is any app on the phone, so nothing it says is trusted.
 */
internal object SharedPdf {
    const val MAX_BYTES = 10L * 1024 * 1024
    const val NAME_CHARS = 120
    /** A PDF may have other bytes first; readers look for its mark this far in. */
    const val HEAD_BYTES = 1024
    private val MARK = "%PDF-".toByteArray(Charsets.US_ASCII)

    const val TOO_BIG = "too_big"
    const val UNREADABLE = "unreadable"
    const val NOT_PDF = "not_pdf"

    fun isPdfType(type: String?) = type?.substringBefore(';')?.trim().equals("application/pdf", ignoreCase = true)

    /** Only another app's `content://`. JARVIS can open its own providers without being
     *  asked, so a link to one of those would hand over JARVIS's own files. The part before
     *  the last `@` is a user number Android takes off before it looks the provider up. */
    fun mayRead(scheme: String?, authority: String?, own: Set<String>): Boolean {
        val name = authority?.substringAfterLast('@').orEmpty()
        return scheme == "content" && name.isNotEmpty() && own.none { it.equals(name, ignoreCase = true) }
    }

    /** The mark starts within the first [HEAD_BYTES] of [head]'s [length] bytes, whole. */
    fun isPdf(head: ByteArray, length: Int = head.size): Boolean {
        val end = minOf(length, head.size, HEAD_BYTES)
        return (0..end - MARK.size).any { at -> MARK.indices.all { head[at + it] == MARK[it] } }
    }

    data class Copied(val bytes: Long, val error: String)

    /** Copies at most [max] bytes, stopping at the first sign it isn't wanted. */
    fun copy(from: InputStream, to: OutputStream, max: Long = MAX_BYTES): Copied {
        val head = ByteArray(HEAD_BYTES)
        var held = 0
        while (held < head.size) {
            val n = from.read(head, held, head.size - held)
            if (n < 0) break
            held += n
        }
        if (!isPdf(head, held)) return Copied(held.toLong(), NOT_PDF)
        var total = held.toLong()
        if (total > max) return Copied(total, TOO_BIG)
        to.write(head, 0, held)
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val n = from.read(buffer)
            if (n < 0) return Copied(total, "")
            total += n
            if (total > max) return Copied(total, TOO_BIG)
            to.write(buffer, 0, n)
        }
    }

    /** The file's own name for showing: no path, no control or text-direction characters
     *  (one can make a name read as another), one line, at most [NAME_CHARS]. */
    fun cleanName(raw: String?): String {
        val shown = raw.orEmpty().map { if (it.isISOControl() || it.category == CharCategory.FORMAT) ' ' else it }
            .joinToString("").substringAfterLast('/').substringAfterLast('\\')
            .split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")
        val cut = shown.take(NAME_CHARS)
        val whole = if (cut.isNotEmpty() && cut.last().isHighSurrogate()) cut.dropLast(1) else cut
        return whole.trim().ifEmpty { "Shared file.pdf" }
    }
}

package com.jarvis.phone

import java.io.File
import java.util.UUID

/**
 * Files JARVIS made (make_artifact, brain/artifacts.ts) written out to be attached to a
 * message: `<cache>/artifacts/outbox/<random>/<name>`. Artifacts live in the WebView's
 * IndexedDB, which no other app can read; a real file here is what a FileProvider URI
 * can hand to WhatsApp (DirectActions.whatsappFile).
 *
 * A send can wait on its notification for up to 2 h (Decisions.kt), so each file gets a
 * folder of its own: a later share of the same title can't change what was approved.
 * Native only ever attaches a path that resolves inside this folder, so a payload can't
 * name JARVIS's other files (the key store, the databases).
 *
 * Pure java.io, so the JVM tests can hold it.
 */
object Outbox {
    const val DIR = "outbox"
    /** Older folders are deleted on the next save: past the 2 h a send can wait, with room. */
    const val KEEP_MS = 24L * 60 * 60 * 1000
    /** The same cap as an artifact's content (artifacts.ts MAX_CONTENT), in UTF-8 bytes. */
    const val MAX_BYTES = 1_600_000

    fun root(cacheDir: File): File = File(File(cacheDir, "artifacts"), DIR)

    /** A name safe to write: no folders, no leading dot, never empty. */
    fun safeName(name: String): String =
        name.substringAfterLast('/').substringAfterLast('\\')
            .replace(Regex("[^\\p{L}\\p{N}._-]"), "_")
            .trimStart('.')
            .take(100)
            .ifEmpty { "jarvis.txt" }

    /** Write [content] as [name] in a new folder of its own; the file. */
    fun save(cacheDir: File, name: String, content: String, now: Long = System.currentTimeMillis()): File {
        val bytes = content.toByteArray(Charsets.UTF_8)
        require(bytes.size <= MAX_BYTES) { "too large to attach" }
        val root = root(cacheDir)
        prune(root, now)
        val dir = File(root, UUID.randomUUID().toString()).apply { mkdirs() }
        val file = File(dir, safeName(name))
        file.writeBytes(bytes)
        return file
    }

    /** The file at [path] if it is one this folder holds, else null (gone, or anywhere else). */
    fun find(cacheDir: File, path: String): File? {
        if (path.isBlank()) return null
        val root = runCatching { root(cacheDir).canonicalFile }.getOrNull() ?: return null
        val file = runCatching { File(path).canonicalFile }.getOrNull() ?: return null
        val inside = generateSequence(file.parentFile) { it.parentFile }.any { it == root }
        return file.takeIf { inside && it.isFile }
    }

    /** The type WhatsApp is told; it sends anything with a stream as a document. */
    fun mimeOf(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "html", "htm" -> "text/html"
        "md" -> "text/markdown"
        "txt" -> "text/plain"
        "json" -> "application/json"
        "csv" -> "text/csv"
        else -> "application/octet-stream"
    }

    private fun prune(root: File, now: Long) {
        root.listFiles()?.forEach { dir ->
            if (now - dir.lastModified() > KEEP_MS) dir.deleteRecursively()
        }
    }
}

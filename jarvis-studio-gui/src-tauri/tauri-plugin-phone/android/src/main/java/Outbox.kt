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
 * Photos and videos the user picks to send (PhonePlugin.pickMedia, MediaPick.kt) are
 * copied into a folder of their own too, and a message names the folder: it attaches all
 * of them.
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
        val file = File(newFolder(cacheDir, now), safeName(name))
        file.writeBytes(bytes)
        return file
    }

    /** A new empty folder for one send (older ones pruned first). */
    fun newFolder(cacheDir: File, now: Long = System.currentTimeMillis()): File {
        val root = root(cacheDir)
        prune(root, now)
        return File(root, UUID.randomUUID().toString()).apply { mkdirs() }
    }

    /** What a message naming [path] attaches: [files] in name order, and whether [path] was
     *  a whole folder (photos picked) rather than one file. */
    data class Attachment(val files: List<File>, val folder: Boolean)

    /** The file at [path], or every file in the folder at [path] (one [newFolder] made),
     *  if this outbox holds it; else null (gone, empty, or anywhere else). */
    fun attachments(cacheDir: File, path: String): Attachment? {
        find(cacheDir, path)?.let { return Attachment(listOf(it), folder = false) }
        if (path.isBlank()) return null
        val root = runCatching { root(cacheDir).canonicalFile }.getOrNull() ?: return null
        val dir = runCatching { File(path).canonicalFile }.getOrNull() ?: return null
        if (dir.parentFile != root || !dir.isDirectory) return null
        val files = dir.listFiles()?.filter { it.isFile }?.sortedBy { it.name }.orEmpty()
        return if (files.isEmpty()) null else Attachment(files, folder = true)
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

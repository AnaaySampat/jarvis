package com.jarvis.phone

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.content.IntentCompat
import java.io.File

/**
 * What another app's Share sheet hands JARVIS: text (a YouTube or Netflix link, to play on
 * the TV) and, in a slot of its own, one PDF (a class timetable). MainActivity hands every
 * intent here, like a routine tap: Tauri registers plugins only after the WebView starts,
 * so a share that launches JARVIS would never reach PhonePlugin. JS polls [shared]
 * (`poll_share`) and [file] (`poll_share_file`) — `seq` bumps once per share — instead of
 * the event bridge (ARCHITECTURE §5).
 *
 * The PDF is copied into the app's private cache while the sender's permission lasts, and
 * the copy goes once JS takes it (`take_share_file`), when a newer one arrives, or at the
 * next start.
 */
object ShareInbox {
    data class Shared(val seq: Int, val text: String)

    /** [error]: empty for a PDF that is here to take, else why it isn't (SharedPdf). */
    data class SharedFile(val seq: Int, val name: String, val size: Long, val error: String)

    /** When this process started: `seq` restarts with it, so JS keys a share it has
     *  handled by both, and a WebView reload doesn't replay the last one. */
    val boot: Long = System.currentTimeMillis()

    @Volatile
    var shared = Shared(0, "")
        private set

    @Volatile
    var file = SharedFile(0, "", 0L, "")
        private set

    /** The copy behind [file]; null when there is none to take. */
    private var held: File? = null
    /** Counts PDFs as they arrive, so a slow one can't replace a newer one. */
    private var arrived = 0
    private var swept = false

    fun take(context: Context, intent: Intent?) {
        sweep(context)
        if (intent?.action != Intent.ACTION_SEND) return
        if (SharedPdf.isPdfType(intent.type)) return takeFile(context.applicationContext, intent)
        if (intent.type?.startsWith("text/") != true) return
        val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()?.take(2_000) ?: return
        intent.action = null          // a config change re-delivers the intent: take it once
        if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0 || text.isEmpty()) return
        synchronized(this) { shared = Shared(shared.seq + 1, text) }
    }

    private fun takeFile(context: Context, intent: Intent) {
        // Another app packed these extras: whatever is wrong with them mustn't close JARVIS.
        val uri = runCatching {
            IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
        }.getOrNull()
        intent.action = null
        if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return
        val mine = synchronized(this) { ++arrived }
        // The sender's provider answers as slowly as it likes.
        Thread({ read(context, uri, mine) }, "share-file").start()
    }

    private fun read(context: Context, uri: Uri?, mine: Int) {
        val own = ownProviders(context)
        if (uri == null || own == null || !SharedPdf.mayRead(uri.scheme, uri.authority, own)) {
            return publish(context, mine, "", 0L, SharedPdf.UNREADABLE, null)
        }
        val (name, said) = describe(context, uri)
        if (said > SharedPdf.MAX_BYTES) return publish(context, mine, name, said, SharedPdf.TOO_BIG, null)
        val copy = File(dir(context), "$mine.pdf")
        val got = try {
            copy.parentFile?.mkdirs()
            context.contentResolver.openInputStream(uri)?.use { from ->
                copy.outputStream().use { SharedPdf.copy(from, it) }
            }
        } catch (_: Exception) {
            null // no permission, gone, or the sender's provider failed
        } ?: SharedPdf.Copied(0L, SharedPdf.UNREADABLE)
        publish(context, mine, name, got.bytes, got.error, copy)
    }

    @Synchronized
    private fun publish(context: Context, mine: Int, name: String, size: Long, error: String, copy: File?) {
        if (mine != arrived) {
            copy?.delete()
            return
        }
        held = copy?.takeIf { error.isEmpty() }
        dir(context).listFiles()?.forEach { if (it != held) it.delete() }
        file = SharedFile(file.seq + 1, SharedPdf.cleanName(name), size, error)
    }

    /** The PDF of share [seq], once: its name and bytes, and the copy is gone. Null when that
     *  share isn't the one held, was taken already, or Android cleared the cache. */
    @Synchronized
    fun takeFile(seq: Int): Pair<String, ByteArray>? {
        val copy = held?.takeIf { file.seq == seq } ?: return null
        held = null
        return try {
            file.name to copy.readBytes()
        } catch (_: Exception) {
            null
        } finally {
            copy.delete()
        }
    }

    /** The sender's name and size for the file; it may give neither. */
    private fun describe(context: Context, uri: Uri): Pair<String, Long> = try {
        val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        context.contentResolver.query(uri, columns, null, null, null)?.use { c ->
            if (!c.moveToFirst()) return@use null
            val name = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            val size = c.getColumnIndex(OpenableColumns.SIZE)
            (if (name >= 0) c.getString(name).orEmpty() else "") to
                (if (size >= 0 && !c.isNull(size)) c.getLong(size) else 0L)
        }
    } catch (_: Exception) {
        null
    } ?: ("" to 0L)

    /** The names of JARVIS's own providers; null when Android won't say. */
    private fun ownProviders(context: Context): Set<String>? = try {
        @Suppress("DEPRECATION") // the replacement needs Android 13
        val info = context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PROVIDERS)
        info.providers.orEmpty().flatMap { it.authority.orEmpty().split(';') }.toSet()
    } catch (_: Exception) {
        null
    }

    private fun dir(context: Context) = File(context.cacheDir, "share-in")

    /** Once per process, before anything is read: a copy an earlier run never took. */
    private fun sweep(context: Context) {
        if (swept) return
        swept = true
        dir(context).deleteRecursively()
    }
}

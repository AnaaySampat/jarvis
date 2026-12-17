package com.jarvis.phone

import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * The pure rules of what the phone takes from the paired PC (devices-v1, docs/DEVICES.md):
 * the same blocked extensions and media types as `contracts/devices-v1/bundle.json`
 * `limits` (the Rust core decides first, `core/src/remote/devices.rs`; this is native's own
 * second look before a byte is saved), names without paths, unique names, http(s) only.
 * No Android here, so the JVM tests hold it (DeviceLinkCoreTest.kt).
 */
object DeviceLinkCore {
    const val MAX_FILE_BYTES = 52_428_800L
    const val CHUNK_BYTES = 262_144
    const val URL_CHARS = 2_048
    const val TEXT_CHARS = 20_000

    val BLOCKED_EXTENSIONS = setOf(
        "apk", "aab", "xapk", "apks", "exe", "msi", "msix", "appx", "bat", "cmd", "com", "scr",
        "pif", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "jar", "dll", "sys",
        "lnk", "reg", "sh", "bash", "cpl", "inf", "iso", "img", "vhd", "vhdx",
    )
    val BLOCKED_MEDIA_TYPES = setOf(
        "application/vnd.android.package-archive",
        "application/x-msdownload",
        "application/x-msdos-program",
        "application/x-ms-installer",
        "application/x-msi",
        "application/x-sh",
        "application/x-bat",
        "application/java-archive",
        "application/x-executable",
        "application/hta",
        "application/x-ms-shortcut",
    )
    private val ID = Regex("^[A-Za-z0-9_-]{1,128}$")
    private val HEX64 = Regex("^[a-f0-9]{64}$")
    private val URL = Regex("^https?://\\S+$")

    fun validId(id: String): Boolean = ID.matches(id)

    fun validSha256(hex: String): Boolean = HEX64.matches(hex)

    /** The extension a receiver goes by: the last one, after trailing dots and spaces. */
    fun extension(name: String): String {
        val trimmed = name.trimEnd('.', ' ')
        val dot = trimmed.lastIndexOf('.')
        return if (dot < 0) "" else trimmed.substring(dot + 1).lowercase()
    }

    fun blocked(name: String, mediaType: String): Boolean =
        extension(name) in BLOCKED_EXTENSIONS || mediaType.trim().lowercase() in BLOCKED_MEDIA_TYPES

    /** A name the PC gave, kept only if it is a plain name: no folder, no drive, no control
     *  character, not "." or "..". Null when it isn't one (the file is refused, not renamed). */
    fun plainName(name: String): String? {
        val n = name.trim()
        if (n.isEmpty() || n.length > 200 || n == "." || n == "..") return null
        if (n.any { it == '/' || it == '\\' || it == ':' || it.isISOControl() }) return null
        return n.trimStart('.').trimEnd('.', ' ').ifEmpty { null }
    }

    /** [name], or "name (2).ext", "name (3).ext"… the first that [taken] says is free. */
    fun uniqueName(name: String, taken: (String) -> Boolean): String {
        if (!taken(name)) return name
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        for (i in 2..999) {
            val candidate = "$stem ($i)$ext"
            if (!taken(candidate)) return candidate
        }
        return "$stem (${UUID.randomUUID().toString().take(8)})$ext"
    }

    fun isHttpUrl(url: String): Boolean = url.length <= URL_CHARS && URL.matches(url)

    /** The PC's words as a one-line notification title: control characters out, cut. */
    fun title(raw: String, max: Int = 80): String {
        val one = raw.map { if (it.isISOControl()) ' ' else it }.joinToString("")
            .split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")
        return if (one.length <= max) one else one.take(max) + "…"
    }

    fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it.toInt() and 0xFF) }
}

/**
 * Phone and PC as one, native half (devices-v1). Two things, each asked for by the JS
 * client (src/brain/remote/deviceLink.ts), which holds the link and every decision:
 *
 * - [handoff]: a link or text the PC handed over becomes a notification "From your PC:
 *   <title>". Its tap opens the http(s) link in the browser, or copies the text
 *   ([DeviceLinkActivity]). Nothing opens by itself.
 * - [file]: a file the PC offered arrives in steps, `begin` → `append`… → `finish`, into a
 *   temp file under the cache; `finish` checks its size and SHA-256 (hashed as it arrived),
 *   refuses a blocked type again, then saves it under a unique name in Download/JARVIS
 *   (MediaStore on Android 10+, the app's own Downloads/JARVIS before), keeps a copy in
 *   the Outbox so a WhatsApp send can attach it (Outbox.find), and posts "<name> from
 *   your PC" with Open. Nothing is saved anywhere else, and no path from the PC is used.
 */
object DeviceLink {
    private const val TAG = "JarvisDeviceLink"
    const val CHANNEL_ID = "jarvis_devices"
    const val EXTRA_TEXT = "com.jarvis.phone.DEVICE_TEXT"
    private const val NOTE_BASE = 0x4D00_0000
    /** A transfer that hasn't moved in this long is dropped on the next `begin`. */
    private const val STALE_MS = 10 * 60_000L

    private class Transfer(
        val file: File,
        val size: Long,
        val digest: MessageDigest,
        var written: Long = 0,
        var touched: Long = System.currentTimeMillis(),
    )

    private val transfers = ConcurrentHashMap<String, Transfer>()

    data class Reply(
        val ok: Boolean,
        val summary: String,
        val code: String = "",
        val savedAs: String = "",
        val outboxPath: String = "",
        val bytes: Long = 0,
    )

    private fun ensureChannel(ctx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "From your other devices", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "Links, text and files your PC sends to this phone."
                lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
            },
        )
    }

    private fun notify(ctx: Context, key: String, title: String, text: String, tap: PendingIntent?): Boolean {
        if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return false
        return try {
            ensureChannel(ctx)
            val public = NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle("JARVIS")
                .setContentText("Something arrived from your PC")
                .build()
            val n = NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(public)
                .setAutoCancel(true)
                .apply { tap?.let { setContentIntent(it); addAction(0, "Open", it) } }
                .build()
            NotificationManagerCompat.from(ctx).notify(NOTE_BASE + (key.hashCode() and 0xFFFFF), n)
            true
        } catch (e: SecurityException) {
            Log.w(TAG, "notification not permitted: ${e.message}")
            false
        }
    }

    // ── Hand-offs ──

    fun handoff(ctx: Context, handoffId: String, kind: String, title: String, url: String, text: String): Reply {
        if (!DeviceLinkCore.validId(handoffId)) return Reply(false, "That hand-off had no usable id.", "bad_request")
        val code = NOTE_BASE + (handoffId.hashCode() and 0xFFFFF)
        val tap: PendingIntent
        val body: String
        when (kind) {
            "url" -> {
                if (!DeviceLinkCore.isHttpUrl(url)) return Reply(false, "Only an http or https link is shown.", "bad_request")
                val open = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                    .addCategory(Intent.CATEGORY_BROWSABLE)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                tap = PendingIntent.getActivity(ctx, code, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
                body = "Tap to open ${DeviceLinkCore.title(url, 200)}"
            }
            "text" -> {
                if (text.isEmpty() || text.length > DeviceLinkCore.TEXT_CHARS) return Reply(false, "That text can't be shown.", "bad_request")
                val copy = Intent(ctx, DeviceLinkActivity::class.java)
                    .putExtra(EXTRA_TEXT, text)
                    .setData(Uri.parse("jarvis-device://handoff/$handoffId"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_HISTORY)
                tap = PendingIntent.getActivity(ctx, code, copy, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
                body = "Tap to copy: ${DeviceLinkCore.title(text, 300)}"
            }
            else -> return Reply(false, "A hand-off is a link or text.", "bad_request")
        }
        val shown = notify(ctx, handoffId, "From your PC: ${DeviceLinkCore.title(title)}", body, tap)
        return if (shown) Reply(true, "Shown as a notification.")
        else Reply(false, "Notifications are off for JARVIS, so it couldn't be shown.", "failed")
    }

    // ── Files ──

    private fun inbox(ctx: Context): File = File(ctx.cacheDir, "devices-in").apply { mkdirs() }

    fun file(
        ctx: Context,
        op: String,
        transferId: String,
        offset: Long,
        data: String,
        filename: String,
        mediaType: String,
        sha256: String,
        size: Long,
    ): Reply {
        if (!DeviceLinkCore.validId(transferId)) return Reply(false, "That file had no usable id.", "bad_request")
        return try {
            when (op) {
                "begin" -> begin(ctx, transferId, filename, mediaType, size)
                "append" -> append(transferId, offset, data)
                "finish" -> finish(ctx, transferId, filename, mediaType, sha256)
                "abort" -> {
                    transfers.remove(transferId)?.file?.delete()
                    Reply(true, "Dropped.")
                }
                else -> Reply(false, "Unknown file step: $op.", "bad_request")
            }
        } catch (e: Exception) {
            Log.w(TAG, "file $op failed: ${e.message}")
            transfers.remove(transferId)?.file?.delete()
            Reply(false, "The phone couldn't save the file.", "failed")
        }
    }

    private fun begin(ctx: Context, id: String, filename: String, mediaType: String, size: Long): Reply {
        val name = DeviceLinkCore.plainName(filename) ?: return Reply(false, "The file's name isn't a plain name.", "bad_request")
        if (DeviceLinkCore.blocked(name, mediaType)) return Reply(false, "Apps, installers and scripts aren't taken.", "blocked_type")
        if (size < 0 || size > DeviceLinkCore.MAX_FILE_BYTES) return Reply(false, "The file is over 50 MB.", "too_large")
        val now = System.currentTimeMillis()
        transfers.entries.removeIf { (_, t) -> (now - t.touched > STALE_MS).also { stale -> if (stale) t.file.delete() } }
        transfers.remove(id)?.file?.delete()
        val file = File(inbox(ctx), "$id.part")
        file.delete()
        file.createNewFile()
        transfers[id] = Transfer(file, size, MessageDigest.getInstance("SHA-256"))
        return Reply(true, "Receiving.")
    }

    private fun append(id: String, offset: Long, data: String): Reply {
        val t = transfers[id] ?: return Reply(false, "No file is being received under that id.", "unknown_artifact")
        if (offset != t.written) return Reply(false, "A piece arrived out of order.", "bad_request")
        val bytes = Base64.decode(data, Base64.NO_WRAP)
        if (bytes.size > DeviceLinkCore.CHUNK_BYTES || t.written + bytes.size > t.size) {
            transfers.remove(id)?.file?.delete()
            return Reply(false, "More arrived than the file's size.", "too_large")
        }
        FileOutputStream(t.file, true).use { it.write(bytes) }
        t.digest.update(bytes)
        t.written += bytes.size
        t.touched = System.currentTimeMillis()
        return Reply(true, "Received ${t.written} of ${t.size} bytes.", bytes = t.written)
    }

    private fun finish(ctx: Context, id: String, filename: String, mediaType: String, sha256: String): Reply {
        val t = transfers.remove(id) ?: return Reply(false, "No file is being received under that id.", "unknown_artifact")
        try {
            val name = DeviceLinkCore.plainName(filename) ?: return Reply(false, "The file's name isn't a plain name.", "bad_request")
            if (DeviceLinkCore.blocked(name, mediaType)) return Reply(false, "Apps, installers and scripts aren't taken.", "blocked_type")
            if (t.written != t.size || t.file.length() != t.size) return Reply(false, "Not all of the file arrived.", "failed")
            val want = sha256.lowercase()
            if (!DeviceLinkCore.validSha256(want) || DeviceLinkCore.hex(t.digest.digest()) != want) {
                return Reply(false, "The file arrived damaged (its checksum doesn't match), so it wasn't kept.", "checksum_mismatch")
            }
            val mime = mediaType.ifBlank { "application/octet-stream" }
            val (savedAs, uri) = saveToDownloads(ctx, name, mime, t.file)
            // A copy JARVIS can attach to a WhatsApp send (DirectActions.whatsappFile).
            val outbox = File(Outbox.root(ctx.cacheDir), UUID.randomUUID().toString()).apply { mkdirs() }
            val kept = File(outbox, Outbox.safeName(savedAs))
            t.file.copyTo(kept, overwrite = true)
            val open = Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, mime)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            val tap = PendingIntent.getActivity(
                ctx, NOTE_BASE + (id.hashCode() and 0xFFFFF), open,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            notify(ctx, id, "${DeviceLinkCore.title(savedAs)} from your PC", "Saved in Download/JARVIS. Tap to open.", tap)
            return Reply(true, "Saved $savedAs in Download/JARVIS.", savedAs = savedAs, outboxPath = kept.absolutePath, bytes = t.size)
        } finally {
            t.file.delete()
        }
    }

    /** Into Download/JARVIS under a name of its own; the name it got and a URI to open it. */
    private fun saveToDownloads(ctx: Context, name: String, mime: String, source: File): Pair<String, Uri> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = ctx.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, mime)
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/JARVIS")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("MediaStore refused the file")
            try {
                resolver.openOutputStream(uri)?.use { out -> source.inputStream().use { it.copyTo(out) } }
                    ?: throw IllegalStateException("no stream")
                resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
            } catch (e: Exception) {
                resolver.delete(uri, null, null)
                throw e
            }
            // MediaStore makes the name unique itself ("name (1).pdf"): read back what it chose.
            val saved = resolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            } ?: name
            return saved to uri
        }
        // cacheDir, not filesDir, as the fallback: the app's FileProvider paths cover external
        // storage and the cache only (gen/android res/xml/file_paths.xml).
        val dir = File(ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: ctx.cacheDir, "JARVIS").apply { mkdirs() }
        val unique = DeviceLinkCore.uniqueName(name) { File(dir, it).exists() }
        val target = File(dir, unique)
        source.copyTo(target, overwrite = false)
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", target)
        return unique to uri
    }
}

/** A text hand-off's tap: the text goes on the clipboard, then this closes. No UI. */
class DeviceLinkActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val text = intent?.getStringExtra(DeviceLink.EXTRA_TEXT).orEmpty()
        if (text.isNotEmpty()) {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("From your PC", text))
            // Android 13+ shows its own "Copied" note.
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                Toast.makeText(this, "Copied the text from your PC", Toast.LENGTH_SHORT).show()
            }
        }
        finish()
    }
}

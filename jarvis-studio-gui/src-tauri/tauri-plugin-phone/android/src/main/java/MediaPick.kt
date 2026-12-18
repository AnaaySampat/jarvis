package com.jarvis.phone

import android.content.Intent

/**
 * Photos and videos the user picks in Android's photo picker to send on WhatsApp
 * (PhonePlugin.pickMedia copies them into one Outbox folder; DirectActions.whatsappFile hands
 * the folder to WhatsApp). What they're called, the names they're saved under and the share
 * that carries them are decided here, before any Intent is built. Pure, so the JVM tests hold it.
 */
object MediaPick {
    /** What the share to WhatsApp carries, decided before the Intent is built. */
    data class Share(val action: String, val type: String, val jid: String?)

    /**
     * One attachment is ACTION_SEND, several ACTION_SEND_MULTIPLE (EXTRA_STREAM then holds
     * their list). The type is the one all of them share: exact when they're all one type,
     * `image/*` for photos of different kinds, `*/*` for a mix. [digits] is the approved
     * number in international form; WhatsApp's "jid" extra opens that person's chat, and
     * without it WhatsApp asks which chat.
     */
    fun share(types: List<String>, digits: String?): Share = Share(
        action = if (types.size > 1) Intent.ACTION_SEND_MULTIPLE else Intent.ACTION_SEND,
        type = commonType(types),
        jid = digits?.takeIf { it.isNotBlank() }?.let { "$it@s.whatsapp.net" },
    )

    fun commonType(types: List<String>): String {
        val all = types.map { it.trim().lowercase().ifEmpty { OCTET } }.distinct()
        if (all.isEmpty()) return OCTET
        if (all.size == 1) return all[0]
        val families = all.map { it.substringBefore('/') }.distinct()
        return if (families.size == 1) "${families[0]}/*" else "*/*"
    }

    /** "1 photo", "3 photos", "2 videos", "2 photos and 1 video"; "4 files" for anything else. */
    fun label(types: List<String>): String {
        val photos = types.count { it.startsWith("image/", ignoreCase = true) }
        val videos = types.count { it.startsWith("video/", ignoreCase = true) }
        fun n(count: Int, one: String) = "$count $one${if (count == 1) "" else "s"}"
        return when {
            types.isEmpty() -> n(0, "file")
            photos + videos < types.size -> n(types.size, "file")
            videos == 0 -> n(photos, "photo")
            photos == 0 -> n(videos, "video")
            else -> "${n(photos, "photo")} and ${n(videos, "video")}"
        }
    }

    /**
     * The name the [index]th item picked is saved under: its place first, so the folder lists
     * in the order picked, then its own name made safe. [extension] (its type's) is added when
     * its own name doesn't already say that type; null means it does.
     */
    fun savedName(index: Int, display: String?, extension: String?): String {
        val own = display.orEmpty().substringAfterLast('/').substringAfterLast('\\').trim()
        val base = if (own.isEmpty()) "item" else Outbox.safeName(own)
        val ext = extension?.trim()?.trimStart('.')?.takeIf { it.isNotEmpty() }
        // padStart, not format: a locale's own digits would break the order and shownName.
        return "${(index + 1).toString().padStart(3, '0')}-${if (ext == null) base else "$base.$ext"}"
    }

    /** The name a saved item is shown by: [savedName] without its place. */
    fun shownName(saved: String): String = saved.replaceFirst(Regex("^\\d{3}-"), "")

    /** A pick of [bytes] may be copied while it takes no more than half of what's [free]. */
    fun fits(bytes: Long, free: Long): Boolean = bytes <= free / 2

    const val OCTET = "application/octet-stream"
}

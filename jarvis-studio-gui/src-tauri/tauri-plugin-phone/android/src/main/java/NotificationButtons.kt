package com.jarvis.phone

import android.app.Notification
import java.util.Locale

/** One of a notification's buttons, as [noticeButton] sees it. `semantic`: the app's
 *  typed `Notification.Action.semanticAction` (0 when it set none, or below Android 9). */
internal data class NoticeButton(val title: String, val semantic: Int, val takesInput: Boolean)

/**
 * What "act on a notification" may press (MASTERPLAN quick win 12): only these, all of
 * them undoable in the app. Never a reply (that goes through send_message, with its
 * approval), delete or call. [button] names it to the user; [done] says it happened.
 */
internal enum class NoticeAct(val semantic: Int, val titles: Set<String>, val button: String, val done: String) {
    MARK_READ(Notification.Action.SEMANTIC_ACTION_MARK_AS_READ, setOf("mark as read", "mark read"), "Mark as read", "Marked as read"),
    ARCHIVE(Notification.Action.SEMANTIC_ACTION_ARCHIVE, setOf("archive"), "Archive", "Archived"),
    MUTE(Notification.Action.SEMANTIC_ACTION_MUTE, setOf("mute"), "Mute", "Muted");

    companion object {
        /** The tool's `action` (`act_on_notification`). */
        fun of(action: String): NoticeAct? = when (action) {
            "mark_read" -> MARK_READ
            "archive" -> ARCHIVE
            "mute" -> MUTE
            else -> null
        }
    }
}

/**
 * The index of the button that does [act], or null when the notification has none. The
 * app's typed semantic action decides; an exact English title counts only on a button the
 * app gave no type. A button that takes typed input (a reply box) is never pressed.
 */
internal fun noticeButton(buttons: List<NoticeButton>, act: NoticeAct): Int? {
    val pressable = buttons.withIndex().filter { !it.value.takesInput }
    val typed = pressable.firstOrNull { it.value.semantic == act.semantic }
    val titled = pressable.firstOrNull {
        it.value.semantic == 0 && it.value.title.trim().lowercase(Locale.ROOT) in act.titles
    }
    return (typed ?: titled)?.index
}

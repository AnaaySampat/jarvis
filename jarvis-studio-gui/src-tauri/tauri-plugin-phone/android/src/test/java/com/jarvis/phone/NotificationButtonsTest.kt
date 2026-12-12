package com.jarvis.phone

import org.junit.Assert.*
import org.junit.Test

class NotificationButtonsTest {
    private val reply = NoticeButton("Reply", 1, takesInput = true)

    @Test fun pressesTheTypedButton() {
        // WhatsApp: Reply, then Mark as read, typed.
        val buttons = listOf(reply, NoticeButton("Mark as read", NoticeAct.MARK_READ.semantic, false))
        assertEquals(1, noticeButton(buttons, NoticeAct.MARK_READ))
        // Typed, in any language.
        assertEquals(0, noticeButton(listOf(NoticeButton("Archivar", NoticeAct.ARCHIVE.semantic, false)), NoticeAct.ARCHIVE))
    }

    @Test fun fallsBackToAnUntypedEnglishTitle() {
        val buttons = listOf(NoticeButton("Reply", 0, true), NoticeButton("Archive", 0, false))
        assertEquals(1, noticeButton(buttons, NoticeAct.ARCHIVE))
        assertEquals(0, noticeButton(listOf(NoticeButton(" mark as read ", 0, false)), NoticeAct.MARK_READ))
    }

    @Test fun neverPressesTheWrongButton() {
        // No such button.
        assertNull(noticeButton(listOf(reply, NoticeButton("Delete", 4, false)), NoticeAct.ARCHIVE))
        // A title that says one thing on a button typed as another.
        assertNull(noticeButton(listOf(NoticeButton("Archive", 4, false)), NoticeAct.ARCHIVE))
        // A reply box, even one typed or titled as the act.
        assertNull(noticeButton(listOf(NoticeButton("Mute", NoticeAct.MUTE.semantic, true)), NoticeAct.MUTE))
        // Not a near title.
        assertNull(noticeButton(listOf(NoticeButton("Mark all as read", 0, false)), NoticeAct.MARK_READ))
        assertNull(noticeButton(emptyList(), NoticeAct.MUTE))
    }

    @Test fun onlyTheThreeActs() {
        assertEquals(NoticeAct.MARK_READ, NoticeAct.of("mark_read"))
        assertNull(NoticeAct.of("delete"))
        assertNull(NoticeAct.of("reply"))
    }
}

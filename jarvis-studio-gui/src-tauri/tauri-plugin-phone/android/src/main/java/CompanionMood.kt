package com.jarvis.phone

/**
 * Blip on the STOP overlay: what its face shows while a phone task drives another app.
 *
 * The home's Blip is decided in the Rust core (`core/src/pet.rs`), which runs in the
 * WebView. A phone task runs with the WebView paused (ARCHITECTURE §4), so this small
 * table lives here instead, next to the loop that reports the steps. Pure: no Android,
 * no clock, so it is tested on a plain JVM (CompanionMoodTest).
 *
 * It follows the brain's rule 3: the face only repeats what a step reported. A step that
 * failed shows a stuck face until a later step succeeds; nothing here celebrates (the
 * home's Blip does that, once the task's own result says it worked).
 */
enum class CompanionFace {
    /** Reading the screen and acting on it: the eyes sweep. */
    WORKING,
    /** Took a screenshot to look closer: wide eyes. */
    LOOKING,
    /** The last step failed or was refused: a worried face. */
    STUCK,
    /** Waiting for a model or the app: half-closed eyes. */
    WAITING,
    /** A password field is on screen: hands over its eyes. JARVIS never types into one
     *  (the accessibility service refuses), and says so. */
    GUARDED,
    /** STOP was tapped: eyes closed, dimmed, until the overlay goes. */
    STOPPING,
}

data class CompanionState(
    val face: CompanionFace = CompanionFace.WORKING,
    val passwordOnScreen: Boolean = false,
    val stopping: Boolean = false,
)

object CompanionMood {
    /** After the loop reports a step of [kind] (OperatorCore's [StepKind], or a workflow
     *  action name) that did ([ok]) or didn't work. */
    fun afterStep(s: CompanionState, kind: String, ok: Boolean): CompanionState = s.copy(
        face = when {
            kind == StepKind.WAIT -> CompanionFace.WAITING
            kind == StepKind.LOOK -> CompanionFace.LOOKING
            !ok || kind == StepKind.WARN -> CompanionFace.STUCK
            else -> CompanionFace.WORKING
        },
    )

    /** After a fresh read of the screen: whether it holds a password field. */
    fun afterScreen(s: CompanionState, passwordOnScreen: Boolean): CompanionState =
        s.copy(passwordOnScreen = passwordOnScreen)

    fun afterStop(s: CompanionState): CompanionState = s.copy(stopping = true)

    /** The face to draw: STOP first, then a password on screen, then the last step. */
    fun shown(s: CompanionState): CompanionFace = when {
        s.stopping -> CompanionFace.STOPPING
        s.passwordOnScreen -> CompanionFace.GUARDED
        else -> s.face
    }

    /** What TalkBack reads for [face]. */
    fun describe(face: CompanionFace): String = "Blip, JARVIS's companion: " + when (face) {
        CompanionFace.WORKING -> "JARVIS is reading this screen and working on your task."
        CompanionFace.LOOKING -> "JARVIS took a screenshot to look closer."
        CompanionFace.STUCK -> "the last step didn't work; JARVIS is trying another way."
        CompanionFace.WAITING -> "JARVIS is waiting for the app or for a model."
        CompanionFace.GUARDED -> "there's a password field on screen. JARVIS won't type in it."
        CompanionFace.STOPPING -> "stopping the task."
    }

    /** A shell's colours as ARGB (top, bottom, trim), the same as `src/pet/pet.css`. */
    fun shellColors(shell: String): Triple<Int, Int, Int> = when (shell) {
        "graphite" -> Triple(0xFF5D6675.toInt(), 0xFF2A3039.toInt(), 0xFF1D222A.toInt())
        "titanium" -> Triple(0xFFD4D9E0.toInt(), 0xFF8B929D.toInt(), 0xFF5F6672.toInt())
        "copper" -> Triple(0xFFF0A578.toInt(), 0xFFA85A33.toInt(), 0xFF6E3A20.toInt())
        "cobalt" -> Triple(0xFF6E9BF0.toInt(), 0xFF2B4C9C.toInt(), 0xFF1C3270.toInt())
        "mint" -> Triple(0xFFA8F0D8.toInt(), 0xFF4EA98D.toInt(), 0xFF2E7560.toInt())
        "sunset" -> Triple(0xFFFFB48F.toInt(), 0xFFD2557A.toInt(), 0xFF8E2F52.toInt())
        "prism" -> Triple(0xFFB9F3FF.toInt(), 0xFFD9A2FF.toInt(), 0xFF7B6FD6.toInt())
        else -> Triple(0xFFEEF2F7.toInt(), 0xFFB5C0CE.toInt(), 0xFF7D8899.toInt()) // pearl
    }

    /** `#rrggbb` as opaque ARGB, or [fallback] for anything else. */
    fun parseColor(hex: String, fallback: Int = 0xFF00E5FF.toInt()): Int {
        val m = Regex("^#([0-9a-fA-F]{6})$").find(hex.trim()) ?: return fallback
        return (0xFF000000 or m.groupValues[1].toLong(16)).toInt()
    }
}

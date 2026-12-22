package com.jarvis.phone

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import kotlin.math.sin

/**
 * Blip beside the floating STOP while a phone task drives another app, so the user can
 * see how it's going without opening JARVIS. What its face shows is [CompanionMood]'s
 * answer to the steps the loop reports (NativeOperator, WorkflowRunner) and to whether
 * the screen holds a password field (NativeOperator.AccessibilityDevice.observe).
 *
 * Its own overlay window, NOT touchable: a touch on it reaches the app underneath, so it
 * takes nothing away from the screen the user or the task is using. Like the STOP, it is
 * filtered out of the element list (another JARVIS window) and painted out of screenshots
 * (JarvisAccessibilityService.ownOverlayRects), so the model never takes it for part of
 * the app. Its look (shell, eye colour) and the on/off switch come from the WebView
 * (`companion_config`), kept in SharedPreferences so a task with the WebView paused has them.
 *
 * Threading: [step], [screen] and [stopTapped] may come from any thread; [show] and
 * [hide] run on the main thread, as the STOP's own show/hide do.
 */
internal object CompanionOverlay {
    private const val TAG = "JarvisCompanion"
    private const val PREFS = "jarvis_companion_v1"

    private val main = Handler(Looper.getMainLooper())
    private val lock = Any()
    private var state = CompanionState()
    private var view: CompanionView? = null // main thread only

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** From the WebView: whether Blip shows, and this install's look. */
    fun configure(ctx: Context, enabled: Boolean, shell: String, eye: String) {
        prefs(ctx).edit()
            .putBoolean("enabled", enabled)
            .putString("shell", shell.take(16))
            .putString("eye", eye.take(9))
            .apply()
    }

    fun step(kind: String, ok: Boolean) = update { CompanionMood.afterStep(it, kind, ok) }

    fun screen(passwordOnScreen: Boolean) = update { CompanionMood.afterScreen(it, passwordOnScreen) }

    fun stopTapped() = update(CompanionMood::afterStop)

    /** A new run starts with a fresh face, even if the last run's window is still up. */
    fun reset() = update { CompanionState() }

    private fun update(change: (CompanionState) -> CompanionState) {
        val face = synchronized(lock) {
            state = change(state)
            CompanionMood.shown(state)
        }
        main.post { view?.setFace(face) }
    }

    /** Shows Blip just above the STOP, which sits [stopTopPx] from the top at [endPx]
     *  from the right edge and is [stopSizePx] wide. Main thread. */
    fun show(ctx: Context, wm: WindowManager, endPx: Int, stopTopPx: Int, stopSizePx: Int, sizePx: Int) {
        if (view != null) return
        val p = prefs(ctx)
        // On unless switched off, like the home's (pet.ts petEnabled).
        if (!p.getBoolean("enabled", true)) return
        synchronized(lock) { state = CompanionState() }
        try {
            val v = CompanionView(ctx, p.getString("shell", "pearl").orEmpty(), p.getString("eye", "").orEmpty())
            v.setFace(CompanionFace.WORKING)
            val params = WindowManager.LayoutParams(
                sizePx,
                sizePx,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                PixelFormat.TRANSLUCENT,
            ).apply {
                title = "Blip" // `dumpsys window` names it by this; no screen reader lists it
                gravity = Gravity.TOP or Gravity.END
                x = endPx + (stopSizePx - sizePx) / 2
                y = (stopTopPx - sizePx - sizePx / 10).coerceAtLeast(0)
            }
            wm.addView(v, params)
            view = v
        } catch (e: Exception) {
            Log.w(TAG, "couldn't show Blip: ${e.message}")
        }
    }

    /** Main thread. */
    fun hide(wm: WindowManager) {
        val v = view ?: return
        view = null
        try { wm.removeView(v) } catch (_: Exception) {}
    }

    /** Where Blip is on screen, or null when it isn't showing. Main thread. */
    fun rect(): Rect? {
        val v = view ?: return null
        if (v.width <= 0 || v.height <= 0) return null
        val loc = IntArray(2).also(v::getLocationOnScreen)
        return Rect(loc[0], loc[1], loc[0] + v.width, loc[1] + v.height)
    }
}

/** Blip, drawn on a 100×100 grid (the same shapes as `src/pet/Blip.jsx`, simplified). */
internal class CompanionView(context: Context, shell: String, eye: String) : View(context) {
    private val colors = CompanionMood.shellColors(shell)
    private val eyeColor = CompanionMood.parseColor(eye)
    private val visorColor = 0xFF08111B.toInt()
    private var face = CompanionFace.WORKING
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val shellPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val r = RectF()
    private val started = SystemClock.uptimeMillis()

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    }

    fun setFace(next: CompanionFace) {
        if (next == face && contentDescription != null) return
        face = next
        contentDescription = CompanionMood.describe(next)
        alpha = if (next == CompanionFace.STOPPING) 0.6f else 1f
        invalidate()
    }

    /** Off when the user turned animations off (Remove animations / developer scale 0). */
    private fun moving(): Boolean = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        ValueAnimator.areAnimatorsEnabled()
    } else {
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        val k = w / 100f
        shellPaint.shader = LinearGradient(0f, 25 * k, 0f, 79 * k, colors.first, colors.second, Shader.TileMode.CLAMP)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val k = width / 100f
        canvas.save()
        canvas.scale(k, k)
        val t = (SystemClock.uptimeMillis() - started) / 1000.0
        val anim = moving()
        // A gentle hover, like the home's.
        val bob = if (anim) (sin(t * 2.4) * 1.6).toFloat() else 0f
        canvas.translate(0f, bob)

        // Thruster glow, fins, antenna.
        fill.color = (eyeColor and 0x00FFFFFF) or 0x55000000
        r.set(39f, 78f, 61f, 89f); canvas.drawOval(r, fill)
        fill.color = colors.third
        r.set(16f, 44f, 27f, 63f); canvas.drawRoundRect(r, 5.5f, 5.5f, fill)
        r.set(73f, 44f, 84f, 63f); canvas.drawRoundRect(r, 5.5f, 5.5f, fill)
        line.color = colors.third; line.strokeWidth = 2.2f
        canvas.drawLine(50f, 26f, 52f, 11f, line)
        fill.color = eyeColor
        canvas.drawCircle(52f, 10f, 3.4f, fill)

        // Shell and visor.
        r.set(24f, 25f, 76f, 79f); canvas.drawRoundRect(r, 24f, 24f, shellPaint)
        line.color = colors.third; line.strokeWidth = 1.2f
        canvas.drawRoundRect(r, 24f, 24f, line)
        fill.color = visorColor
        r.set(30f, 38f, 70f, 63f); canvas.drawRoundRect(r, 12.5f, 12.5f, fill)

        drawEyes(canvas, t, anim)
        canvas.restore()
        // Only the sweep and the hover move; nothing to redraw when they're off.
        if (anim) postInvalidateDelayed(33)
    }

    private fun drawEyes(canvas: Canvas, t: Double, anim: Boolean) {
        fill.color = eyeColor
        line.color = eyeColor
        line.strokeWidth = 2.6f
        for (cx in floatArrayOf(42f, 58f)) {
            when (face) {
                CompanionFace.WORKING -> {
                    // Reading the screen: the eyes sweep side to side.
                    val dx = if (anim) (sin(t * 3.2) * 3.0).toFloat() else 0f
                    r.set(cx - 4.5f + dx, 48.2f, cx + 4.5f + dx, 51.8f)
                    canvas.drawRoundRect(r, 1.8f, 1.8f, fill)
                }
                CompanionFace.LOOKING -> canvas.drawCircle(cx, 50f, 5.4f, fill)
                CompanionFace.STUCK -> canvas.drawCircle(cx, 51f, 3f, fill)
                CompanionFace.WAITING -> {
                    r.set(cx - 4.5f, 50f, cx + 4.5f, 52f)
                    canvas.drawRoundRect(r, 1f, 1f, fill)
                }
                CompanionFace.GUARDED -> canvas.drawCircle(cx, 50f, 3f, fill)
                CompanionFace.STOPPING -> canvas.drawLine(cx - 4f, 51f, cx + 4f, 51f, line)
            }
        }
        when (face) {
            CompanionFace.STUCK -> {
                // A sweat drop.
                fill.color = 0xFF7FD3FF.toInt()
                canvas.drawCircle(77f, 36f, 3.2f, fill)
                canvas.drawCircle(77f, 33f, 1.8f, fill)
            }
            CompanionFace.GUARDED -> {
                // Its fins up over the visor: a password is on screen, hands off.
                fill.color = colors.second
                line.color = colors.third; line.strokeWidth = 1.4f
                r.set(28f, 40f, 50.5f, 61f); canvas.drawRoundRect(r, 8f, 8f, fill); canvas.drawRoundRect(r, 8f, 8f, line)
                r.set(49.5f, 40f, 72f, 61f); canvas.drawRoundRect(r, 8f, 8f, fill); canvas.drawRoundRect(r, 8f, 8f, line)
            }
            else -> {}
        }
    }
}

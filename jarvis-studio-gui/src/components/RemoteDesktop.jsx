import { useCallback, useEffect, useRef, useState } from "react";
import { mapPointToScreen } from "../brain/remote/webrtcScreen";
import { useAndroidBack } from "../hooks/useAndroidBack";
import Icon from "./Icon";
import "../pages/devices/devices.css";

/* ANDROID FORK — Remote Desktop (live view + direct control).
 *
 * Shows the paired PC's screen (a WebRTC video track from the desktop) and turns
 * touch into mouse/keyboard input:
 *   • single tap        → left click at that point
 *   • double tap        → double click
 *   • long-press (held) → right click
 *   • hold + drag       → real mouse drag (down → streamed move → up), e.g.
 *                         selecting text or moving a window
 *   • two-finger drag    → scroll (vertical)
 *   • keyboard toggle    → the device keyboard types into the PC
 *
 * Every gesture also drops an immediate visual ripple where the finger landed —
 * before, a tap gave no feedback until the NEXT video frame showed a UI change
 * (or didn't, if it missed), which is exactly what made control feel untrustworthy.
 *
 * Coordinates are sent NORMALIZED 0–1000 over the whole desktop — the exact frame
 * the video covers — so the PC's computer.click_xy lands DPI/resolution-independent.
 * Direct input only takes effect while the PC is "armed" (its consent window); until
 * then "Control it" is the call to action and taps are refused server-side.
 */

const TAP_MOVE_TOL = 12; // px — movement under this (with a quick release) is a tap
const TAP_MS = 320; // ms — press shorter than this is a tap
const DOUBLE_MS = 320; // ms — two taps within this window = double click
const SCROLL_STEP = 44; // px of two-finger travel per scroll notch
const LONG_PRESS_MS = 480; // ms — held still this long (no drag) = right-click
const DRAG_MOVE_THROTTLE_MS = 40; // min gap between streamed "move" events during a drag
let _rippleId = 0;

const minutes = (seconds) => {
  const n = Math.ceil(seconds / 60);
  return n === 1 ? "1 minute" : `${n} minutes`;
};

// One game-pad button: HOLDS its key while pressed (key_down on touch, key_up on
// release) so movement/modifiers behave like a real keyboard in games. Pointer
// capture guarantees the release fires even if the finger slides off the button.
function GameKey({ label, keyName, onKey, wide }) {
  const [down, setDown] = useState(false);
  const press = (e) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (!down) {
      setDown(true);
      onKey("key_down", keyName);
    }
  };
  const release = (e) => {
    e.preventDefault();
    if (down) {
      setDown(false);
      onKey("key_up", keyName);
    }
  };
  return (
    <button
      type="button"
      onPointerDown={press}
      onPointerUp={release}
      onPointerCancel={release}
      onContextMenu={(e) => e.preventDefault()}
      className={`rd-key${wide ? " is-wide" : ""}${down ? " is-down" : ""}`}
    >
      {label}
    </button>
  );
}

// Floating touch game-pad: WASD on the left, common action keys on the right. It
// overlays the video (pointerEvents:none so it never eats a tap outside a button)
// and only shows while control is armed. Keys inject real scancodes on the PC
// (computer.key_down/up), so DirectInput games see them.
function GamePad({ onKey }) {
  return (
    <div className="rd-pad">
      <div>
        <div className="rd-pad__row">
          <GameKey label="W" keyName="w" onKey={onKey} />
        </div>
        <div className="rd-pad__row">
          <GameKey label="A" keyName="a" onKey={onKey} />
          <GameKey label="S" keyName="s" onKey={onKey} />
          <GameKey label="D" keyName="d" onKey={onKey} />
        </div>
      </div>
      <div className="rd-pad__keys">
        <GameKey label="Space" keyName="space" onKey={onKey} wide />
        <GameKey label="Shift" keyName="shift" onKey={onKey} wide />
        <GameKey label="Ctrl" keyName="ctrl" onKey={onKey} />
        <GameKey label="E" keyName="e" onKey={onKey} />
        <GameKey label="R" keyName="r" onKey={onKey} />
        <GameKey label="F" keyName="f" onKey={onKey} />
        <GameKey label="Esc" keyName="esc" onKey={onKey} />
        <GameKey label="Enter" keyName="enter" onKey={onKey} />
      </div>
    </div>
  );
}

export default function RemoteDesktop({
  hostLabel,
  screenState,
  screenDetail,
  screenStream,
  controlArmed,
  controlSecondsLeft,
  onArm,
  onDisarm,
  onInput,
  onStop,
  onClose,
  hudStatus,
  onSendMessage,
  onTriggerListen,
  onCommandMode,
}) {
  useAndroidBack(true, onClose);
  const videoRef = useRef(null);
  const surfaceRef = useRef(null);
  const kbdRef = useRef(null);
  const gesture = useRef({
    startX: 0,
    startY: 0,
    startT: 0,
    moved: false,
    lastTapT: 0,
    twoFingerY: 0,
    scrollAcc: 0,
    dragging: false,
    longPressFired: false,
    lastMoveSentT: 0,
  });
  const longPressTimer = useRef(null);
  const [cmdText, setCmdText] = useState("");
  const [gamepad, setGamepad] = useState(false);
  // Immediate visual feedback for taps/right-clicks (fading dots) and a live dot
  // that tracks a finger while dragging — the fix for "did that even register?".
  const [ripples, setRipples] = useState([]);
  const [dragPoint, setDragPoint] = useState(null);

  const clearLongPress = useCallback(() => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }, []);

  /** A CLIENT point → coordinates relative to the video surface (for absolute positioning). */
  const toSurfaceRelative = useCallback((clientX, clientY) => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

  /** Drop a fading ripple at a CLIENT point, positioned relative to the video surface. */
  const spawnRipple = useCallback(
    (clientX, clientY, kind) => {
      const rel = toSurfaceRelative(clientX, clientY);
      if (!rel) return;
      const id = ++_rippleId;
      setRipples((prev) => [...prev, { id, left: rel.x, top: rel.y, kind }]);
      setTimeout(() => setRipples((prev) => prev.filter((r) => r.id !== id)), 500);
    },
    [toSurfaceRelative],
  );

  // While this view is open, every command (typed in the bar OR spoken via the
  // mic) is for the PC on screen — flip the brain into PC-command mode so it
  // forwards them to the desktop directly instead of letting the phone LLM
  // decide (which is how "open Windows Explorer" once got refused as web-only).
  useEffect(() => {
    onCommandMode?.(true);
    return () => onCommandMode?.(false);
  }, [onCommandMode]);

  // Bind the incoming MediaStream to the <video>.
  useEffect(() => {
    const v = videoRef.current;
    if (v && screenStream && v.srcObject !== screenStream) {
      v.srcObject = screenStream;
      v.play?.().catch(() => {});
    }
  }, [screenStream]);

  /** Map a touch point to normalized 0–1000 over the video content (letterbox-aware). */
  const toNormalized = useCallback((clientX, clientY) => {
    const v = videoRef.current;
    if (!v) return null;
    const rect = v.getBoundingClientRect();
    return mapPointToScreen(
      rect,
      v.videoWidth || rect.width,
      v.videoHeight || rect.height,
      clientX,
      clientY,
    );
  }, []);

  const onTouchStart = useCallback(
    (e) => {
      const g = gesture.current;
      if (e.touches.length === 1) {
        const t = e.touches[0];
        g.startX = t.clientX;
        g.startY = t.clientY;
        g.startT = e.timeStamp;
        g.moved = false;
        g.dragging = false;
        g.longPressFired = false;
        clearLongPress();
        // Held still (no drag, no quick release) → right-click. Cancelled by
        // onTouchMove (once it becomes a drag) or onTouchEnd (once it's a tap).
        longPressTimer.current = setTimeout(() => {
          longPressTimer.current = null;
          if (g.moved || g.dragging) return;
          const pt = toNormalized(g.startX, g.startY);
          if (!pt) return;
          g.longPressFired = true;
          spawnRipple(g.startX, g.startY, "right");
          onInput({ action: "right_click", x: pt.x, y: pt.y });
        }, LONG_PRESS_MS);
      } else if (e.touches.length === 2) {
        clearLongPress();
        g.twoFingerY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        g.scrollAcc = 0;
        g.moved = true; // a two-finger gesture is never a tap
      }
    },
    [clearLongPress, onInput, spawnRipple, toNormalized],
  );

  const onTouchMove = useCallback(
    (e) => {
      const g = gesture.current;
      if (e.touches.length === 2) {
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        g.scrollAcc += midY - g.twoFingerY;
        g.twoFingerY = midY;
        while (Math.abs(g.scrollAcc) >= SCROLL_STEP) {
          const dir = g.scrollAcc > 0 ? 1 : -1; // drag down (positive) → scroll up content
          onInput({ action: "scroll", amount: -dir }); // wheel notch; negative = up
          g.scrollAcc -= dir * SCROLL_STEP;
        }
        return;
      }
      if (e.touches.length === 1) {
        const t = e.touches[0];
        const past =
          Math.abs(t.clientX - g.startX) > TAP_MOVE_TOL ||
          Math.abs(t.clientY - g.startY) > TAP_MOVE_TOL;
        if (past && !g.moved) {
          g.moved = true;
          clearLongPress(); // real movement rules out a long-press
        }
        if (!g.moved || g.longPressFired) return;
        const now = e.timeStamp;
        if (!g.dragging) {
          // Movement just crossed the tap tolerance — this is now a DRAG. Press
          // down at the ORIGINAL point (not the current one), matching how a
          // physical drag starts, then stream live positions below.
          const startPt = toNormalized(g.startX, g.startY);
          if (!startPt) return;
          g.dragging = true;
          g.lastMoveSentT = now;
          g.lastX = t.clientX;
          g.lastY = t.clientY;
          onInput({ action: "down", x: startPt.x, y: startPt.y });
          setDragPoint(toSurfaceRelative(t.clientX, t.clientY));
          return;
        }
        g.lastX = t.clientX;
        g.lastY = t.clientY;
        if (now - g.lastMoveSentT < DRAG_MOVE_THROTTLE_MS) return;
        const pt = toNormalized(t.clientX, t.clientY);
        if (!pt) return;
        g.lastMoveSentT = now;
        setDragPoint(toSurfaceRelative(t.clientX, t.clientY));
        onInput({ action: "move", x: pt.x, y: pt.y });
      }
    },
    [clearLongPress, onInput, toNormalized, toSurfaceRelative],
  );

  const onTouchEnd = useCallback(
    (e) => {
      const g = gesture.current;
      clearLongPress();
      if (g.dragging) {
        g.dragging = false;
        setDragPoint(null);
        const last = e.changedTouches?.[0];
        const pt = last ? toNormalized(last.clientX, last.clientY) : null;
        if (pt) onInput({ action: "up", x: pt.x, y: pt.y });
        return;
      }
      if (g.longPressFired) return; // already handled by the long-press timer
      // Only treat a quick, still, single-finger release as a click.
      if (g.moved || e.timeStamp - g.startT > TAP_MS) return;
      const pt = toNormalized(g.startX, g.startY);
      if (!pt) return;
      const isDouble = e.timeStamp - g.lastTapT < DOUBLE_MS;
      g.lastTapT = isDouble ? 0 : e.timeStamp; // consume so a triple-tap isn't two doubles
      spawnRipple(g.startX, g.startY, isDouble ? "double" : "tap");
      onInput({ action: isDouble ? "double" : "click_xy", x: pt.x, y: pt.y });
    },
    [clearLongPress, onInput, spawnRipple, toNormalized],
  );

  // A held-down finger dragged off-screen (or the browser cancelled the touch) —
  // release the mouse button on the PC so it doesn't stay stuck down forever.
  const onTouchCancel = useCallback(() => {
    const g = gesture.current;
    clearLongPress();
    if (g.dragging) {
      g.dragging = false;
      setDragPoint(null);
      // Release wherever the finger last WAS, not the drag's starting point —
      // mouseUp(x, y) moves the cursor there before releasing, so using the
      // start point would snap the cursor back before letting go.
      const pt = toNormalized(g.lastX ?? g.startX, g.lastY ?? g.startY);
      if (pt) onInput({ action: "up", x: pt.x, y: pt.y });
    }
  }, [clearLongPress, onInput, toNormalized]);

  const focusKeyboard = useCallback(() => {
    kbdRef.current?.focus();
  }, []);

  const onKeyDown = useCallback(
    (e) => {
      const map = { Enter: "enter", Backspace: "backspace", Tab: "tab", Escape: "esc" };
      const key = map[e.key];
      if (key) {
        onInput({ action: "key", key });
        e.preventDefault();
      }
    },
    [onInput],
  );

  const onKbdInput = useCallback(
    (e) => {
      const data = e.nativeEvent?.data;
      if (data) onInput({ action: "type", text: data });
      e.target.value = ""; // keep the hidden field empty so it never grows
    },
    [onInput],
  );

  // Game-pad key events → the same remote-input channel as touch (held keys).
  const sendKey = useCallback((action, key) => onInput({ action, key }), [onInput]);

  // Give JARVIS a task on THIS PC without leaving the live view — goes through the
  // normal chat pipeline (same sendMessage the main HUD uses) so pc_task routing,
  // the conversation log, and spoken replies all work exactly as they do elsewhere.
  const submitCommand = useCallback(() => {
    const t = cmdText.trim();
    if (!t) return;
    onSendMessage?.(t);
    setCmdText("");
  }, [cmdText, onSendMessage]);

  const listening = hudStatus === "listening";
  const thinking = hudStatus === "thinking";

  const streaming = screenState === "streaming";
  const now =
    screenState === "connecting"
      ? "Connecting"
      : streaming
        ? controlArmed
          ? `You control it${controlSecondsLeft ? `, ${minutes(controlSecondsLeft)} left` : ""}`
          : "Live, watching only"
        : screenState === "failed"
          ? "Not connected"
          : "Starting";

  return (
    <div className={`rd${controlArmed ? " is-armed" : ""}`}>
      <div className="rd-top">
        <button type="button" className="rd-back" aria-label="Back" onClick={onClose}>
          <Icon name="arrowLeft" size={24} />
        </button>
        <h2 title={hostLabel}>
          Your PC’s screen
          <small role="status">{now}</small>
        </h2>
        {/* Cancels whatever JARVIS is doing and ends control, armed or not. */}
        <button type="button" className="rd-stop" onClick={onStop}>
          Stop
        </button>
      </div>

      <div ref={surfaceRef} className="rd-view">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          onTouchCancel={onTouchCancel}
        />

        {/* Tap/right-click feedback + a live dot tracking an in-progress drag —
            without this, a touch gave no confirmation until the next video frame
            happened to show a change (or silently didn't, if it missed). */}
        {ripples.map((r) => (
          <div
            key={r.id}
            className={`remote-tap-ripple ${r.kind === "right" ? "is-right" : ""}`}
            style={{ left: r.left, top: r.top }}
          />
        ))}
        {dragPoint && (
          <div className="remote-drag-dot" style={{ left: dragPoint.x, top: dragPoint.y }} />
        )}

        {controlArmed && gamepad && <GamePad onKey={sendKey} />}

        {!streaming && (
          <div className="rd-wait">
            {screenState === "connecting" && (
              <div className="remote-progress-track">
                <div className="remote-progress-fill" />
              </div>
            )}
            {screenState === "connecting"
              ? screenDetail || "Connecting to your PC…"
              : screenState === "failed"
                ? `I couldn’t show your PC’s screen. Check that it’s on. If you’re on another network, both need Tailscale.${screenDetail ? ` (${screenDetail})` : ""}`
                : "Starting…"}
          </div>
        )}

        {/* Hidden input that raises the soft keyboard and forwards keystrokes. */}
        <input
          ref={kbdRef}
          className="rd-hidden"
          aria-label="Type on your PC"
          tabIndex={-1}
          value=""
          onKeyDown={onKeyDown}
          onInput={onKbdInput}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>

      {streaming && (
        <p className="rd-says">
          {controlArmed
            ? "Tap to click, hold for a right click, two fingers to scroll."
            : "Nothing you tap reaches the PC until you choose to control it."}
        </p>
      )}
      <div className="rd-keys">
        {controlArmed ? (
          <>
            <button type="button" onClick={focusKeyboard}>
              Keyboard
            </button>
            <button type="button" aria-pressed={gamepad} onClick={() => setGamepad((v) => !v)}>
              Game keys
            </button>
            <button type="button" className="rd-end" onClick={onDisarm}>
              Stop controlling
            </button>
          </>
        ) : (
          <button type="button" className="rd-go" onClick={() => onArm(15)} disabled={!streaming}>
            Control it for 15 minutes
          </button>
        )}
      </div>

      {/* Tell JARVIS what to do on THIS PC, without leaving the live view. */}
      <div className="sp-bar">
        <input
          value={cmdText}
          onChange={(e) => setCmdText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submitCommand();
          }}
          aria-label="Tell your PC what to do"
          placeholder={
            thinking ? "Working on it…" : listening ? "Listening…" : "Or tell it what to do"
          }
          enterKeyHint="send"
          disabled={thinking}
        />
        {cmdText.trim() ? (
          <button
            type="button"
            className="rd-send"
            aria-label="Send"
            onClick={submitCommand}
            disabled={thinking}
          >
            <Icon name="arrowUp" size={22} strokeWidth={2} />
          </button>
        ) : (
          <button
            type="button"
            className={`rd-talk${listening ? " is-listening" : ""}`}
            aria-label={listening ? "Stop and send" : "Talk"}
            onClick={onTriggerListen}
          >
            <Icon name="mic" size={22} />
          </button>
        )}
      </div>
    </div>
  );
}

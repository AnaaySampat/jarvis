/* ── Remote desktop (live WebRTC screen view + direct control) ────────────────
 * The RemoteScreen owns a WebRTC PeerConnection whose signalling rides pcRef's
 * socket. Its inbound answer/ICE events arrive through the pc onEvent stream
 * (pcEvents.js) and get routed into it. `controlArmed`/`controlSecondsLeft` mirror
 * the desktop's control_state so the UI knows when direct input is permitted.
 * Also the PC's hands on the phone side: arming control, direct input, PC gestures
 * and the emergency hard stop. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RemoteScreen } from "../../brain/remote/webrtcScreen";
import { createControlLeaseTracker } from "../controlLease";
import { isPrivateLanHost, requireBiometric } from "./links";

export function useRemoteScreen({ pcRef, gestureRequestsRef, pcPasskeyGateRef, pushWarning }) {
  const [screenState, setScreenState] = useState("idle"); // idle|connecting|streaming|failed|closed
  const [screenDetail, setScreenDetail] = useState(""); // human-readable connecting sub-stage
  const [screenStream, setScreenStream] = useState(null); // MediaStream or null
  const [controlArmed, setControlArmed] = useState(false);
  const [controlSecondsLeft, setControlSecondsLeft] = useState(0);
  const remoteScreenRef = useRef(null);
  const controlLeaseRef = useRef(createControlLeaseTracker());
  // The user has the live view open (between startScreen and stopScreen). The PC
  // tears the stream down whenever the link drops, so a reconnect restarts it.
  const wantScreenRef = useRef(false);
  const startScreenRef = useRef(null);

  const clearControlLease = useCallback(() => {
    controlLeaseRef.current.clear();
    setControlArmed(false);
    setControlSecondsLeft(0);
  }, []);

  useEffect(() => {
    if (!controlArmed) return undefined;
    const tick = () => {
      const remaining = controlLeaseRef.current.remainingSeconds;
      if (remaining == null) return;
      setControlSecondsLeft(remaining);
      if (remaining === 0) clearControlLease();
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [controlArmed, clearControlLease]);

  const nextControlLeaseEnvelope = useCallback(() => {
    const envelope = controlLeaseRef.current.nextEnvelope();
    if (!envelope) return envelope;
    // The host binds every armed-control lease to the screen session that
    // armed it (main.py's handle_disarm_control/_remote_control_error) and
    // rejects disarm/remote_input messages that don't echo it back.
    const screen = remoteScreenRef.current;
    return {
      ...envelope,
      ...(screen?.sessionId ? { screen_session_id: screen.sessionId } : {}),
      ...(screen?.taskId ? { task_id: screen.taskId } : {}),
    };
  }, []);

  // Optional TURN relay from the pairing config → ICE servers for internet use.
  const iceServers = useMemo(() => [], []);

  // Start the live screen: a fresh RemoteScreen whose signalling rides pcRef's socket.
  const startScreen = useCallback(async () => {
    if (!pcRef.current?.isOnline) {
      pushWarning("Pair and connect to your PC first, sir.");
      return;
    }
    try {
      await remoteScreenRef.current?.close(false);
    } catch {
      /* ignore */
    }
    setScreenStream(null);
    setScreenDetail("");
    // Match the stream weight to the path. A LAN link (private 192.168/10/172.16-31
    // IP) has the headroom for a smooth stream; a Tailscale/remote hop (100.64/10
    // CGNAT, a public IP, or a hostname) has far less uplink+jitter budget, and a
    // heavy stream over it is exactly what makes the video flicker (packet loss →
    // corrupt VP8 inter-frames) — visible ONLY off-LAN, which is the report. A
    // lighter stream keeps the picture stable there.
    //
    // Resolution is capped lower than before (1280/1000, not 1600/1200): software VP8
    // encode cost scales with pixel count, so a smaller frame is the cheapest way to
    // cut glass-to-glass latency for interactive control. fps is nudged up slightly
    // for a more responsive feel — the wall-clock pts fix (webrtc_screen.py) drops
    // frames under load instead of letting latency pile up, so a higher target is safe.
    const host = pcRef.current?.activeHost || "";
    const onLan = isPrivateLanHost(host);
    const quality = onLan ? { fps: 15, maxSide: 1280 } : { fps: 12, maxSide: 1000 };
    const screen = new RemoteScreen({
      signaller: { signal: (type, data) => pcRef.current?.signal(type, data) ?? false },
      iceServers,
      fps: quality.fps,
      maxSide: quality.maxSide,
      onStream: setScreenStream,
      onState: (next) => {
        setScreenState(next);
        if (next === "failed" || next === "closed") {
          clearControlLease();
          setScreenStream(null);
        }
      },
      onDetail: setScreenDetail,
    });
    remoteScreenRef.current = screen;
    wantScreenRef.current = true;
    try {
      await screen.start();
    } catch (err) {
      // The live screen says it in its own place, with why.
      setScreenDetail(err?.message || String(err));
      setScreenState("failed");
    }
  }, [iceServers, pushWarning, clearControlLease, pcRef]);
  useEffect(() => {
    startScreenRef.current = startScreen;
  }, [startScreen]);

  const stopScreen = useCallback(async () => {
    wantScreenRef.current = false;
    const lease = nextControlLeaseEnvelope();
    if (lease) pcRef.current?.signal("disarm_control", lease);
    clearControlLease();
    try {
      await remoteScreenRef.current?.close(true);
    } catch {
      /* ignore */
    }
    remoteScreenRef.current = null;
    setScreenStream(null);
    setScreenDetail("");
    setScreenState("idle");
  }, [clearControlLease, nextControlLeaseEnvelope, pcRef]);

  // Open/close the PC's bounded control window (its arm() consent) from the phone.
  const armControl = useCallback(
    async (minutes) => {
      const screen = remoteScreenRef.current;
      if (!screen?.sessionId) {
        pushWarning("Start viewing your PC's screen before arming control, sir.");
        return;
      }
      if (!(await requireBiometric("Confirm it's you to control your PC"))) {
        pushWarning("I need your fingerprint to control your PC, sir.");
        return;
      }
      clearControlLease();
      pcRef.current?.signal("arm_control", {
        ...(minutes ? { minutes } : {}),
        screen_session_id: screen.sessionId,
        ...(screen.taskId ? { task_id: screen.taskId } : {}),
      });
    },
    [pushWarning, clearControlLease, pcRef],
  );
  const disarmControl = useCallback(() => {
    const lease = nextControlLeaseEnvelope();
    pcRef.current?.signal("disarm_control", lease || {});
    clearControlLease();
  }, [clearControlLease, nextControlLeaseEnvelope, pcRef]);

  const gesturePcAction = useCallback(
    (action) => {
      const lease = nextControlLeaseEnvelope();
      if (!lease || !pcRef.current?.isOnline)
        return Promise.resolve({
          ok: false,
          summary: "Open the PC live view and arm control before using PC gestures.",
        });
      return gestureRequestsRef.current.request(
        (data) => pcRef.current?.signal("gesture_action", { ...data, ...lease }) || false,
        action,
      );
    },
    [nextControlLeaseEnvelope, pcRef, gestureRequestsRef],
  );

  // Emergency stop for the remote-desktop view: halts the PC's hands NOW — disarms
  // direct touch control AND breaks any running pc_task/autopilot loop at its next
  // step (mirrors the desktop HUD's own "STOP CONTROL" button, handle_stop_control
  // in main.py). Clears controlArmed locally right away so the UI updates instantly
  // instead of waiting on the control_state round-trip.
  const stopRemoteControl = useCallback(() => {
    pcPasskeyGateRef.current.respond(null);
    const lease = nextControlLeaseEnvelope();
    // Cancel the in-flight PC task too — stop_control alone only disarms direct
    // input; a running browser/autopilot task (incl. live-view command-mode tasks,
    // which aren't in agentTasks) needs the correlated task.cancel to actually stop.
    // Disarm locally straight away — that part is ours and can't fail.
    clearControlLease();
    // Wait for the envelopes to actually reach the socket before claiming the PC was
    // told. These used to be fire-and-forget `send()`s that returned true the moment
    // they were queued, so a dropped native signing callback left the user reading
    // "hard stop sent" while the PC carried on running the task.
    const pc = pcRef.current;
    Promise.all([
      pc?.cancelTaskConfirmed("user_stop") ?? Promise.resolve(false),
      pc?.signalConfirmed("stop_control", lease || {}) ?? Promise.resolve(false),
    ]).then(([cancelled, disarmed]) => {
      pushWarning(
        cancelled || disarmed
          ? "Hard stop sent to your PC, sir — halting any running task and disarming control."
          : "I couldn't reach your PC to stop it, sir — the link looks down. Check it's on and paired.",
      );
    });
  }, [pushWarning, clearControlLease, nextControlLeaseEnvelope, pcPasskeyGateRef, pcRef]);

  // One direct input event from the live-view canvas (guarded server-side by arm()).
  // Drag moves arrive every 40ms, but each signed envelope costs a Keystore
  // signature plus a counter commit on the phone — often longer than that — so a
  // long drag queued moves faster than they could be signed and the PC cursor
  // trailed ever further behind the finger. Keep ONE move in flight and send only
  // the newest; any other action supersedes a waiting move (it carries its own x/y).
  const moveSlotRef = useRef({ busy: false, next: null });
  const sendRemoteInput = useCallback(
    (input) => {
      if (!input?.action) return false;
      const slot = moveSlotRef.current;
      if (input.action !== "move") {
        slot.next = null;
        const lease = nextControlLeaseEnvelope();
        if (!lease) return false;
        return pcRef.current?.signal("remote_input", { ...input, ...lease }) || false;
      }
      if (slot.busy) {
        slot.next = input;
        return true;
      }
      const pump = (move) => {
        const lease = nextControlLeaseEnvelope();
        const sent = lease && pcRef.current?.signalConfirmed("remote_input", { ...move, ...lease });
        if (!sent) {
          slot.busy = false;
          slot.next = null;
          return false;
        }
        slot.busy = true;
        sent.finally(() => {
          const next = slot.next;
          slot.next = null;
          if (next) pump(next);
          else slot.busy = false;
        });
        return true;
      };
      return pump(input);
    },
    [nextControlLeaseEnvelope, pcRef],
  );

  return {
    screenState,
    screenDetail,
    screenStream,
    controlArmed,
    controlSecondsLeft,
    startScreen,
    stopScreen,
    armControl,
    disarmControl,
    gesturePcAction,
    stopRemoteControl,
    sendRemoteInput,
    clearControlLease,
    nextControlLeaseEnvelope,
    // For the connection in usePcLink (link state → screen and lease).
    remoteScreenRef,
    controlLeaseRef,
    wantScreenRef,
    startScreenRef,
    setScreenState,
    setScreenDetail,
    setControlArmed,
    setControlSecondsLeft,
  };
}

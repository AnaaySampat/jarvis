/* ── Remote PC (Phase 3) ─────────────────────────────────────────────────────
 * A paired Windows PC is reached over a WebSocket to its (unchanged) Python
 * backend. The RemotePC client keeps a live connection; `pc_task` forwards a
 * whole goal to it, and its step events stream into the activity feed.
 *
 * Owns the pairing record and the live link (reconnects, redials on resume or a
 * network change), the task passkey + fingerprint gate in front of `runPcTask`,
 * the PC's approval/clarification dialogs, and — through useRemoteScreen — the
 * live view and direct control. Memory sync and PC commands are other hooks'; the
 * link reaches them through the refs it is handed. The PC's read-only tools
 * (remote/pcTools.ts) ride the same link: their client lives here, for as long as
 * the app does. So does phone-and-PC-as-one (remote/deviceLink.ts, devices-v1): nodes,
 * hand-offs and files both ways. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readJson, writeJson } from "../../brain/memory/store";
import { noteApproval } from "../../brain/memory/approvals";
import { wolSend } from "../../brain/platform";
import { RemotePC, sanitizeWakeTargets } from "../../brain/remote/pc";
import { PcToolsClient } from "../../brain/remote/pcTools";
import { DeviceLinkClient } from "../../brain/remote/deviceLink";
import { TaskPasskeyPrompt } from "../../brain/remote/taskPasskeyPrompt";
import { GestureRequests } from "../../gestures/request";
import { clearKnownRemoteTaskCursors, loadKnownRemoteTaskCursors } from "../taskCenter";
import { PC_WAKE_KEY, kv, loadPcConfig, savePcConfig, sanitizePcConfig } from "./storage";
import { markHomeNetwork, requireBiometric } from "./links";
import { handlePcEvent } from "./pcEvents";
import { useRemoteScreen } from "./useRemoteScreen";

export function usePcLink({
  pushWarning,
  setAgentTasks,
  phoneTaskStopRef,
  memorySyncExchangeRef,
  syncMemoryRef,
  memorySyncedRef,
  pcCommandRef,
}) {
  const [permissionRequest, setPermissionRequest] = useState(null);
  const [clarifyRequest, setClarifyRequest] = useState(null);
  const [pcPasskeyRequest, setPcPasskeyRequest] = useState(null);
  const pcPasskeyGateRef = useRef(null);
  if (pcPasskeyGateRef.current === null)
    pcPasskeyGateRef.current = new TaskPasskeyPrompt(setPcPasskeyRequest);
  const respondPcPasskey = useCallback((value) => pcPasskeyGateRef.current.respond(value), []);
  useEffect(() => () => pcPasskeyGateRef.current.dispose(), []);

  const [pcConfig, setPcConfig] = useState(loadPcConfig);
  const [pcState, setPcState] = useState("idle");
  const [pcVersion, setPcVersion] = useState("");
  const pcRef = useRef(null);
  const gestureRequestsRef = useRef(null);
  if (gestureRequestsRef.current === null) gestureRequestsRef.current = new GestureRequests();
  // The one-shot pairing PIN. Kept in a ref (never persisted to storage) and fed to
  // the RemotePC below; it's only needed for the first pairing.claim, after which
  // reconnects authenticate with a signed auth.response.
  const pcPinRef = useRef("");
  const pcConfigured = Boolean(pcConfig && pcConfig.host);
  const pcWakeRef = useRef(sanitizeWakeTargets(readJson(kv, PC_WAKE_KEY, [])));
  // One client for the app's life; the effect below hands it each live RemotePC.
  const [pcTools] = useState(() => new PcToolsClient(null, kv));
  const [deviceLink] = useState(
    () =>
      new DeviceLinkClient(null, kv, {
        present: () => typeof document !== "undefined" && document.visibilityState === "visible",
      }),
  );

  const screen = useRemoteScreen({ pcRef, gestureRequestsRef, pcPasskeyGateRef, pushWarning });
  const {
    clearControlLease,
    stopScreen,
    remoteScreenRef,
    controlLeaseRef,
    wantScreenRef,
    startScreenRef,
    setScreenState,
    setScreenDetail,
    setControlArmed,
    setControlSecondsLeft,
  } = screen;

  // A new pairing starts from idle — reset during render, not in the effect below.
  const [pcStateFor, setPcStateFor] = useState(pcConfig);
  if (pcConfig !== pcStateFor) {
    setPcStateFor(pcConfig);
    setPcState("idle");
  }

  useEffect(() => {
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (!pcConfigured) return undefined;
    const events = {
      gestureRequestsRef,
      memorySyncedRef,
      pcCommandRef,
      setAgentTasks,
      setPermissionRequest,
      setClarifyRequest,
      remoteScreenRef,
      controlLeaseRef,
      clearControlLease,
      setControlArmed,
      setControlSecondsLeft,
      setScreenState,
      pushWarning,
    };
    const pc = new RemotePC({
      host: pcConfig.host,
      altHost: pcConfig.altHost,
      port: pcConfig.port,
      secure: pcConfig.secure,
      hostId: pcConfig.hostId,
      hostFingerprint: pcConfig.hostFingerprint,
      hostPublicKey: pcConfig.hostPublicKey,
      pairingChallengeId: pcConfig.pairingChallengeId,
      pin: pcPinRef.current,
      deviceName: pcConfig.deviceName,
      onPeerInfo: (info) => setPcVersion(info.appVersion),
      onWakeTargets: (targets) => {
        if (JSON.stringify(targets) === JSON.stringify(pcWakeRef.current)) return;
        pcWakeRef.current = targets;
        writeJson(kv, PC_WAKE_KEY, targets);
      },
      onStateChange: (s) => {
        setPcState(s);
        if (s !== "online") {
          pcTools.linkDown();
          deviceLink.linkDown();
          memorySyncExchangeRef.current.reset();
          gestureRequestsRef.current.close();
          setPcVersion("");
          clearControlLease();
          if (wantScreenRef.current && s === "offline") {
            setScreenState("connecting");
            setScreenDetail("Lost the link to your PC — reconnecting…");
          }
        } else {
          pcPinRef.current = "";
          // The original React promise does not survive Activity/WebView death,
          // but the accepted host task does. Restore each opaque subscription and
          // request its current status; replay starts strictly after our cursor.
          // Defer one microtask because RemotePC emits `online` immediately before
          // it sends protocol.hello. The hello must bind the stable device identity
          // before the host authorizes any restored subscription.
          queueMicrotask(() => {
            if (pcRef.current !== pc || !pc.isOnline) return;
            void syncMemoryRef.current?.();
            void pcTools.linkUp();
            void deviceLink.linkUp();
            // Reached over its home address, not Tailscale: the phone is home.
            if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(pc.activeHost || "")) {
              markHomeNetwork();
            }
            for (const { taskId, lastSeq } of loadKnownRemoteTaskCursors()) {
              pc.signal("task.subscribe", { task_id: taskId, resume_after_seq: lastSeq });
              pc.signal("task.status", { task_id: taskId });
            }
            if (wantScreenRef.current) void startScreenRef.current?.();
          });
        }
      },
      onEvent: (ev) => {
        if (pcRef.current === pc && pcTools.receive(ev)) return;
        if (pcRef.current === pc && deviceLink.receive(ev)) return;
        handlePcEvent(ev, pc, events);
      },
    });
    pcRef.current = pc;
    pcTools.setLink({
      online: () => pc.isOnline,
      hostId: () => pc.hostId,
      send: (type, data) => pc.signalConfirmed(type, data),
      verify: (input) => pc.verifyHostSigned(input),
    });
    deviceLink.setLink({
      online: () => pc.isOnline,
      hostId: () => pc.hostId,
      send: (type, data) => pc.signalConfirmed(type, data),
    });
    pc.connect();
    return () => {
      pcTools.setLink(null);
      deviceLink.setLink(null);
      pc.close();
      gestureRequestsRef.current.close();
      clearControlLease();
      if (pcRef.current === pc) pcRef.current = null;
    };
    // Everything after clearControlLease is a ref or a state setter: stable, so it
    // never rebuilds the link — listed because they arrive as arguments.
  }, [
    pcConfig,
    pcConfigured,
    pcTools,
    deviceLink,
    pushWarning,
    clearControlLease,
    setAgentTasks,
    memorySyncExchangeRef,
    syncMemoryRef,
    memorySyncedRef,
    pcCommandRef,
    remoteScreenRef,
    controlLeaseRef,
    wantScreenRef,
    startScreenRef,
    setScreenState,
    setScreenDetail,
    setControlArmed,
    setControlSecondsLeft,
  ]);

  // Android freezes the WebView in the background, and the reconnect backoff (up to
  // 15s) freezes with it — so coming back to the app, or the network coming back,
  // redials NOW. A real network switch (Wi-Fi ↔ cellular) also leaves the old socket
  // half-open, so that drops it outright. navigator.connection fires "change" on
  // every bandwidth estimate too; only a change of network TYPE counts.
  useEffect(() => {
    const conn = typeof navigator !== "undefined" ? navigator.connection : undefined;
    let lastType = conn?.type;
    const onVisible = () => {
      if (document.visibilityState === "visible") pcRef.current?.nudge();
    };
    const onOnline = () => pcRef.current?.nudge(true);
    const onConnChange = () => {
      if (conn.type === lastType) return;
      lastType = conn.type;
      pcRef.current?.nudge(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    conn?.addEventListener?.("change", onConnChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      conn?.removeEventListener?.("change", onConnChange);
    };
  }, []);

  // Single chokepoint for "send a task to the PC": both the brain's pc_task tool and
  // the manual PC-command mode go through here for fresh passkey entry and the
  // fingerprint check. The laptop independently enforces the passkey.
  const runPcTask = useCallback(
    async (goal, kind = "browser", activity) => {
      const pc = pcRef.current;
      if (!pc) return { ok: false, summary: "No PC is paired yet, sir." };
      activity?.onApproval(true);
      const entry = { passkey: await pcPasskeyGateRef.current.request(goal) };
      if (entry.passkey === null)
        return {
          ok: false,
          error: "cancelled",
          summary: "The PC task was cancelled. Nothing was sent.",
        };
      try {
        if (!(await requireBiometric("Confirm it's you to run a task on your PC"))) {
          // Keep the location explicit: approval happens on this phone.
          return {
            ok: false,
            summary:
              "Nothing was sent to the PC: the fingerprint check on this phone was cancelled. " +
              "Ask again and touch the phone's sensor when it asks, sir.",
          };
        }
        if (pcRef.current !== pc || phoneTaskStopRef.current) {
          return {
            ok: false,
            error: "cancelled",
            summary: "The PC task was cancelled. Nothing was sent.",
          };
        }
        activity?.onApproval(false);
        const result = pc.runTask(goal, kind, entry.passkey, activity?.onProgress);
        entry.passkey = null;
        return await result;
      } finally {
        entry.passkey = null;
      }
    },
    [phoneTaskStopRef],
  );

  // A stable handle for the brain: null when no PC is paired (so `pc_task` isn't
  // even advertised), else delegates to the live RemotePC instance. `online` is read
  // each turn: while the link is down only `wake_pc` is offered and a picked PC agent
  // works on the phone, so nothing is handed to a PC that can't take it. dispatch passes
  // kind ("browser"|"computer") as the 2nd arg — thread it through so a desktop task
  // ("open notepad") actually runs on the desktop instead of being forced into the
  // browser autopilot (which then Google-searches "online notepad" and fails).
  const remote = useMemo(() => {
    if (!pcConfigured) return null;
    return {
      runTask: (goal, kind, activity) => runPcTask(goal, kind, activity),
      wake: () =>
        pcRef.current
          ? pcRef.current.wake(pcWakeRef.current, wolSend)
          : Promise.resolve({ ok: false, summary: "The PC link isn't running." }),
      online: () => Boolean(pcRef.current?.isOnline),
      // The PC's read-only tools: `pc_tool` is offered only while their listing verifies.
      tools: pcTools,
      // Hand-offs and files with the PC (devices-v1): acted on only through `devices`.
      devices: deviceLink,
    };
  }, [pcConfigured, runPcTask, pcTools, deviceLink]);

  // ── Pairing controls (Phase 3) ──────────────────────────────────────────────
  // Pair (or re-pair) only from a complete expiring QR identity claim.
  const pairPC = useCallback(
    (cfg) => {
      const next = sanitizePcConfig(cfg);
      const before = loadPcConfig()?.hostId;
      if (!next || !savePcConfig(next)) return false;
      // The switch for its read-only tools was the user's word about that PC, not a new one.
      if (before && before !== next.hostId) {
        pcTools.forget();
        deviceLink.forget();
      }
      // Hold the PIN in memory only (sanitizePcConfig deliberately drops it, so it's
      // never written to storage). Used once for pairing.claim; reconnects don't need it.
      pcPinRef.current = String(cfg?.pin || "").trim();
      setPcConfig(next);
      return true;
    },
    [pcTools, deviceLink],
  );
  const unpairPC = useCallback(() => {
    pcPasskeyGateRef.current.respond(null);
    void stopScreen();
    pcPinRef.current = "";
    pcTools.forget();
    deviceLink.forget();
    savePcConfig(null);
    kv.remove(PC_WAKE_KEY);
    pcWakeRef.current = [];
    clearKnownRemoteTaskCursors();
    setPcConfig(null);
    setAgentTasks((prev) => prev.filter((task) => task.source !== "pc"));
    setPermissionRequest(null);
    setClarifyRequest(null);
  }, [stopScreen, setAgentTasks, pcTools, deviceLink]);

  // Denials are immediate. Approvals require a fresh biometric and are cleared
  // only after RemotePC accepts an exact, unexpired challenge correlation.
  const respondPermission = useCallback(
    async (id, approved) => {
      const pc = pcRef.current;
      if (!pc) return false;
      if (approved && !(await requireBiometric("Approve this exact consequential PC action"))) {
        pushWarning("Approval was not sent because biometric verification failed.");
        return false;
      }
      const accepted = pc.respondPermission(id, approved);
      // Recorded only once the PC took the answer (memory/approvals.ts).
      if (accepted) noteApproval({ kind: "pc", app: "pc", yes: Boolean(approved), via: "app" });
      if (accepted) setPermissionRequest(null);
      else {
        // The exact challenge is gone (expired or superseded) — leaving the dialog
        // up with silently-dead buttons is how approvals get "lost". Say so.
        pushWarning("That approval window had already closed, sir — please submit the task again.");
        setPermissionRequest(null);
      }
      return accepted;
    },
    [pushWarning],
  );
  const respondClarify = useCallback((id, answer, taskId) => {
    if (pcRef.current && taskId) {
      pcRef.current.signal("task.answer", {
        task_id: taskId,
        prompt_id: id,
        answer,
      });
    } else if (pcRef.current) {
      pcRef.current.respondClarify(id, answer);
    }
    setClarifyRequest(null);
  }, []);

  return {
    pcRef,
    pcPasskeyGateRef,
    pcConfig,
    pcState,
    pcVersion,
    pairPC,
    unpairPC,
    remote,
    pcTools,
    deviceLink,
    pcPasskeyRequest,
    respondPcPasskey,
    permissionRequest,
    respondPermission,
    clarifyRequest,
    respondClarify,
    // The live view and direct control (useRemoteScreen).
    screenState: screen.screenState,
    screenDetail: screen.screenDetail,
    screenStream: screen.screenStream,
    controlArmed: screen.controlArmed,
    controlSecondsLeft: screen.controlSecondsLeft,
    startScreen: screen.startScreen,
    stopScreen,
    armControl: screen.armControl,
    disarmControl: screen.disarmControl,
    gesturePcAction: screen.gesturePcAction,
    stopRemoteControl: screen.stopRemoteControl,
    sendRemoteInput: screen.sendRemoteInput,
    clearControlLease,
    nextControlLeaseEnvelope: screen.nextControlLeaseEnvelope,
  };
}

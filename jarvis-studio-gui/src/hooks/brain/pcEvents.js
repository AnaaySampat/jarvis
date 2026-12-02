/* One event from the paired PC's RemotePC stream, routed into the hook's state: task
 * rows and their cursors, the PC's approval/clarification dialogs, gesture results,
 * memory sync and PC commands (handed to their hooks through refs), WebRTC signalling
 * for the live view, and the direct-control lease. Plain function, not a hook: the
 * connection effect in usePcLink calls it with what it captured. */

import { agentImageSrc } from "../agentActivity";
import {
  loadKnownRemoteTaskCursors,
  reduceRemoteTaskEvent,
  reduceRemoteTaskSnapshot,
  reduceTaskCenterAgentEvent,
  rememberRemoteTaskCursor,
} from "../taskCenter";

export function handlePcEvent(ev, pc, on) {
  const {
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
  } = on;
  const e = ev.event;
  if (e === "gesture_result") {
    gestureRequestsRef.current.receive(ev.data);
    return;
  }
  if (e === "memory.synced") void memorySyncedRef.current?.(ev.data);
  if (e === "phone.command") void pcCommandRef.current?.(ev.data);
  if (
    [
      "task.accepted",
      "task.status",
      "task.event",
      "task.cancelled",
      "approval.challenge",
      "approval.resolved",
      "clarification.challenge",
      "clarification.resolved",
    ].includes(e)
  ) {
    rememberRemoteTaskCursor(ev.taskId, ev.seq);
    setAgentTasks((prev) => reduceRemoteTaskEvent(prev, ev));
  }
  if (e === "task.snapshot") {
    const rows = Array.isArray(ev.data?.tasks) ? ev.data.tasks : [];
    const cursors = new Map(
      loadKnownRemoteTaskCursors().map(({ taskId, lastSeq }) => [taskId, lastSeq]),
    );
    setAgentTasks((prev) => reduceRemoteTaskSnapshot(prev, ev));
    for (const row of rows) {
      const taskId = row?.task_id || row?.taskId || row?.id;
      if (!taskId) continue;
      pc.signal("task.subscribe", {
        task_id: taskId,
        resume_after_seq: cursors.get(taskId) || 0,
      });
    }
  }
  if (e === "task.event" && ev.data && typeof ev.data === "object") {
    const kind = String(ev.data.kind || "").toLowerCase();
    const payload = ev.data.payload && typeof ev.data.payload === "object" ? ev.data.payload : {};
    if (kind === "approval.challenge") {
      setPermissionRequest({
        ...payload,
        id: payload.step_id,
        approvalId: payload.approval_id || payload.challenge_id,
        taskId: ev.taskId,
        description:
          payload.description ||
          payload.consequence ||
          payload.reason ||
          "perform a consequential action",
      });
    } else if (kind === "approval.resolved") {
      setPermissionRequest(null);
    } else if (kind === "clarification.challenge") {
      setClarifyRequest({
        ...payload,
        id: payload.prompt_id || payload.id || payload.request_id || ev.taskId,
        taskId: ev.taskId,
        question: payload.question || payload.reason || "Aura needs more information to continue.",
      });
    } else if (kind === "clarification.resolved") {
      setClarifyRequest(null);
    }
  }
  if (typeof e === "string" && e.startsWith("agent_")) {
    setAgentTasks((prev) => reduceTaskCenterAgentEvent(prev, ev, { imageSrc: agentImageSrc }));
    // The task ended → clear any dialog the PC left up.
    if (e === "agent_task_end") {
      setPermissionRequest(null);
      setClarifyRequest(null);
    }
  } else if (e === "approval.challenge") {
    const data = ev.data && typeof ev.data === "object" ? ev.data : {};
    setPermissionRequest({
      ...data,
      id: data.step_id,
      approvalId: data.approval_id || data.challenge_id,
      taskId: ev.taskId,
      description:
        data.description || data.consequence || data.reason || "perform a consequential action",
    });
  } else if (e === "approval.resolved") {
    setPermissionRequest(null);
  } else if (e === "clarification.challenge") {
    const data = ev.data && typeof ev.data === "object" ? ev.data : {};
    setClarifyRequest({
      ...data,
      id: data.prompt_id || data.id || data.request_id || ev.taskId,
      taskId: ev.taskId,
      question: data.question || data.reason || "Aura needs more information to continue.",
    });
  } else if (e === "clarification.resolved") {
    setClarifyRequest(null);
  } else if (e === "permission_request") {
    // Legacy prompts are not bound to an exact signed task/step/digest and
    // therefore cannot become an actionable approval dialog.
    setPermissionRequest(null);
  } else if (e === "clarify_request") {
    setClarifyRequest(ev.data || null);
  } else if (e === "remote_task_settled") {
    // Synthetic event from RemotePC when a task ends ANY way (incl. timeouts) —
    // tidy up dialogs the PC never got to dismiss.
    setPermissionRequest(null);
    setClarifyRequest(null);
  } else if (e === "webrtc_answer" || e === "webrtc_ice") {
    // WebRTC signalling for the live-view PeerConnection → hand to RemoteScreen.
    void remoteScreenRef.current?.onSignal(e, ev.data);
  } else if (e === "control_state") {
    // The PC's arm/disarm state — direct input is only allowed while armed.
    const d = ev.data || {};
    const leaseId = d.lease_id || d.leaseId;
    if (!d.armed) {
      clearControlLease();
    } else if (leaseId) {
      controlLeaseRef.current.acquire(leaseId, d.seconds_left);
      setControlArmed(true);
      setControlSecondsLeft(Number(d.seconds_left) || 0);
    } else if (controlLeaseRef.current.leaseId) {
      setControlArmed(true);
      setControlSecondsLeft(Number(d.seconds_left) || 0);
    }
  } else if (e === "remote_input_ack") {
    // A direct-input result. Surface only failures (e.g. "not armed") so the
    // user isn't spammed on every successful click.
    const d = ev.data || {};
    const action = String(d.action || "").toLowerCase();
    const leaseId = d.lease_id || d.leaseId;
    if ((action === "arm" || action === "arm_control") && d.ok !== false && leaseId) {
      controlLeaseRef.current.acquire(leaseId, d.seconds_left);
      setControlArmed(true);
      if (d.seconds_left != null) setControlSecondsLeft(Number(d.seconds_left) || 0);
    } else if (
      d.ok === false ||
      action === "disarm" ||
      action === "disarm_control" ||
      action === "stop" ||
      action === "release"
    ) {
      clearControlLease();
    }
    if (d.ok === false && d.message) pushWarning(d.message);
  } else if (e === "warning" && typeof ev.data === "string") {
    pushWarning(ev.data);
  } else if (e === "webrtc_error") {
    // The PC rejected screen/ICE/stop signalling (stale session, no lease,
    // etc.) — previously silent; surface it and stop spinning on "connecting".
    const d = ev.data || {};
    if (d.message) pushWarning(d.message);
    setScreenState((prev) => (prev === "idle" || prev === "closed" ? prev : "failed"));
    clearControlLease();
  }
}

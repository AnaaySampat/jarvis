/* STOP, at every scope: one phone/TV task, one task (phone, PC or saved workflow) by
 * id, or everything at once — plus the cross-app floating STOP overlay that offers
 * the global one while some other app is in front. Phone tasks stop through the
 * operator's flag and the native journal; PC tasks through the link's correlated
 * task.cancel and stop_control (which also releases the direct-control lease). */

import { useCallback, useEffect } from "react";
import { WorkflowJournal } from "../../brain/workflow";
import { syncStopOverlay } from "../../brain/platform/stopOverlay";
import { TERMINAL_TASK_STATES, markTaskStopping } from "../taskCenter";

export function useTaskStops({
  journaledPhone,
  requestPhoneStop,
  agentTasksRef,
  setAgentTasks,
  pcRef,
  turnAbortRef,
  pcPasskeyGateRef,
  nextControlLeaseEnvelope,
  clearControlLease,
  pushWarning,
  taskCenterActive,
  status,
  stopSpeech,
  userInteractedRef,
}) {
  const stopPhoneTask = useCallback(() => {
    requestPhoneStop();
    const tasks = agentTasksRef.current.filter(
      (task) =>
        (task.kind === "phone" || task.kind === "tv") && !TERMINAL_TASK_STATES.has(task.status),
    );
    setAgentTasks((prev) => tasks.reduce((next, task) => markTaskStopping(next, task.id), prev));
    const nativeIds = [...new Set(tasks.map((task) => task.nativeTaskId).filter(Boolean))];
    void Promise.all(nativeIds.map((taskId) => journaledPhone.cancelTask?.(taskId)));
  }, [journaledPhone, requestPhoneStop, agentTasksRef, setAgentTasks]);

  const stopTask = useCallback(
    (id) => {
      if (id.startsWith("workflow:")) {
        let pendingTool;
        try {
          const journal = new WorkflowJournal();
          const workflowId = id.slice("workflow:".length);
          pendingTool = journal.list().find((run) => run.id === workflowId)?.pending?.tool;
          if (!journal.requestStop(workflowId)) return;
        } catch {
          pushWarning(
            "Workflow storage could not record STOP. Stopping active executors directly.",
          );
        }
        requestPhoneStop();
        if (pendingTool === "phone_task" || pendingTool === "tv_control") stopPhoneTask();
        if (pendingTool === "pc_task") {
          pcRef.current?.cancelTask("user_cancelled");
          const lease = nextControlLeaseEnvelope();
          pcRef.current?.signal("stop_control", lease || {});
          clearControlLease();
        }
        return;
      }
      const task = agentTasksRef.current.find((item) => item.id === id || item.nativeTaskId === id);
      if (!task || TERMINAL_TASK_STATES.has(task.status)) return;
      if (task.kind === "phone" || task.kind === "tv" || task.source === "phone") {
        setAgentTasks((prev) => markTaskStopping(prev, task.id));
        requestPhoneStop();
        if (task.nativeTaskId) void journaledPhone.cancelTask?.(task.nativeTaskId);
        return;
      }
      // RemotePC serializes one accepted PC task at a time. cancelTask sends the
      // correlated durable task.cancel; stop_control additionally revokes any
      // outstanding direct-input lease on the host.
      const sent =
        pcRef.current?.cancelTask("user_cancelled") ||
        pcRef.current?.signal("task.cancel", {
          task_id: task.id,
          reason: "user_cancelled",
        });
      if (sent) setAgentTasks((prev) => markTaskStopping(prev, task.id));
      else pushWarning("That PC task is still reconnecting; STOP could not reach the host yet.");
      const lease = nextControlLeaseEnvelope();
      pcRef.current?.signal("stop_control", lease || {});
      clearControlLease();
    },
    [
      journaledPhone,
      requestPhoneStop,
      stopPhoneTask,
      clearControlLease,
      nextControlLeaseEnvelope,
      pushWarning,
      agentTasksRef,
      setAgentTasks,
      pcRef,
    ],
  );

  const stopAllTasks = useCallback(() => {
    // The chat turn first: its model call is cancelled now, not waited out.
    turnAbortRef.current?.abort();
    pcPasskeyGateRef.current.respond(null);
    const journal = new WorkflowJournal();
    try {
      for (const run of journal.list()) journal.requestStop(run.id);
    } catch {
      pushWarning("Workflow storage could not record STOP. Stopping active executors directly.");
    }
    requestPhoneStop();
    const active = agentTasksRef.current.filter((task) => !TERMINAL_TASK_STATES.has(task.status));
    const phoneTasks = active.filter(
      (task) => task.kind === "phone" || task.kind === "tv" || task.source === "phone",
    );
    setAgentTasks((prev) =>
      phoneTasks.reduce((next, task) => markTaskStopping(next, task.id), prev),
    );
    const nativeIds = [...new Set(active.map((task) => task.nativeTaskId).filter(Boolean))];
    void Promise.all(nativeIds.map((taskId) => journaledPhone.cancelTask?.(taskId)));
    let cancelledPc = pcRef.current?.cancelTask("global_stop") || false;
    const stoppedPcIds = [];
    for (const task of active.filter((item) => item.source === "pc")) {
      const sent = pcRef.current?.signal("task.cancel", {
        task_id: task.id,
        reason: "global_stop",
      });
      if (sent) {
        cancelledPc = true;
        stoppedPcIds.push(task.id);
      }
    }
    if (stoppedPcIds.length) {
      setAgentTasks((prev) =>
        stoppedPcIds.reduce((next, taskId) => markTaskStopping(next, taskId), prev),
      );
    }
    const lease = nextControlLeaseEnvelope();
    const releasedPc = pcRef.current?.signal("stop_control", lease || {}) || false;
    clearControlLease();
    if (active.length || cancelledPc || releasedPc) {
      pushWarning(
        "Global STOP requested: native phone leases invalidated and the PC control lease released.",
      );
    }
  }, [
    journaledPhone,
    pushWarning,
    requestPhoneStop,
    clearControlLease,
    nextControlLeaseEnvelope,
    pcPasskeyGateRef,
    agentTasksRef,
    setAgentTasks,
    pcRef,
    turnAbortRef,
  ]);

  // Cross-app floating STOP: wanted under the exact same condition as the in-app
  // banner (App.jsx), but backed by a native overlay so it still shows while some
  // OTHER app is in the foreground driving phone_task's actions. Native floats it only
  // while JARVIS isn't in front (AppFront.kt): over the home the bar's Stop is there.
  useEffect(() => {
    syncStopOverlay(
      taskCenterActive || status === "speaking",
      () => {
        stopAllTasks();
        stopSpeech();
      },
      {
        // Only offer the "draw over other apps" grant after the user has really used
        // JARVIS (so the launch greeting never pulls them into system settings), and
        // never mid phone-task (that path already has the free accessibility overlay).
        promptPermission: userInteractedRef.current && !taskCenterActive,
        onNeedsPermission: () =>
          pushWarning(
            "Opening a system setting so JARVIS can show a STOP button over other apps — turn on “Draw over other apps”, then it'll appear whenever JARVIS is speaking or busy.",
          ),
      },
    );
  }, [taskCenterActive, status, stopAllTasks, stopSpeech, pushWarning, userInteractedRef]);

  return { stopPhoneTask, stopTask, stopAllTasks };
}

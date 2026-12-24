/* The Tasks sheet's state: agent tasks (phone, TV, PC) and saved workflows, the phone
 * operator's STOP flag, its R2/R3 approval prompt, and the native task journal —
 * every phone task's opaque Room id is bound into its row and reconciled with
 * native status, including after the Activity/WebView is recreated. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WorkflowJournal, subscribeWorkflows } from "../../brain/workflow";
import { androidPlatform } from "../../brain/platform";
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../../brain/tools/httpClient";
import { APPROVAL_PROMPT_TIMEOUT_MS } from "../../brain/operator/limits";
import { workflowTask } from "../workflowTasks";
import { coalesced } from "./shared";
import { collectDecisions } from "../../brain/decisions";
import { noteApproval } from "../../brain/memory/approvals";
import {
  ACTIVE_TASK_STATES,
  TERMINAL_TASK_STATES,
  bindNativeTask,
  forgetNativeTaskIds,
  loadKnownNativeTaskIds,
  loadRecoveredTaskShells,
  markTaskStopping,
  reduceNativeCheckpoint,
  reduceNativeStatus,
  reduceTaskCenterAgentEvent,
  rememberNativeTaskId,
} from "../taskCenter";

// Nothing that parks a task on a promise may park it FOREVER. A prompt can go
// unanswered for reasons that have nothing to do with the user ignoring it — most
// importantly, a phone task drives another app, so an in-app prompt can sit behind
// WhatsApp where nobody can see it. Without a deadline that isn't a slow task, it's
// a permanently wedged one: the operator is stuck inside the await, so it never
// reaches its own STOP check either, and only a force-stop clears it. At the deadline
// the answer is "unanswered", not "deny": nothing runs, the reply says no answer came
// (never that the user refused), and the request waits under Needs you in Tasks.
// Shared with the phone task's journal deadline, which must outlast this wait.
const PROMPT_TIMEOUT_MS = APPROVAL_PROMPT_TIMEOUT_MS;
// While the user edits a card's words its 90 s wait is held: the card parked mid-edit and
// lost the edit (device run 2026-12-17). Still bounded, so it never waits forever; after
// the edit a fresh PROMPT_TIMEOUT_MS starts.
const EDITING_TIMEOUT_MS = 10 * 60_000;
// How often an open card checks whether its notification was answered first.
const DECISION_POLL_MS = 700;

export function useTaskCenter() {
  const [agentTasks, setAgentTasks] = useState(loadRecoveredTaskShells);
  const [workflowTasks, setWorkflowTasks] = useState([]);
  const [dismissedWorkflows, setDismissedWorkflows] = useState(new Set());
  useEffect(() => {
    const refresh = () => {
      try {
        setWorkflowTasks(new WorkflowJournal().list().map(workflowTask));
      } catch {
        setWorkflowTasks([
          {
            id: "workflow-storage-error",
            source: "workflow",
            kind: "workflow",
            goal: "Saved workflow recovery",
            status: "suspended",
            summary: "Saved work could not be read. Repair storage before running more actions.",
          },
        ]);
      }
    };
    // Once per burst of saves, after the save that asked: a turn saves just before each
    // tool runs, and the read here (the whole journal) used to hold the tool back.
    const refreshSoon = coalesced(refresh);
    const unsubscribe = subscribeWorkflows(refreshSoon);
    refresh();
    return () => {
      refreshSoon.cancel();
      unsubscribe();
    };
  }, []);
  const visibleWorkflowTasks = workflowTasks.filter(
    (task) =>
      (task.hasWork || task.id === "workflow-storage-error") && !dismissedWorkflows.has(task.id),
  );

  // A running phone_task polls this ref once per step so a HUD STOP button can
  // interrupt it (mirrors the desktop's stop-control path for pc_task, which the
  // on-phone accessibility operator never had). Reset false at the start of every
  // new phone task so a stale "stop" from a previous run can't cancel the next one.
  const phoneTaskStopRef = useRef(false);
  const requestPhoneStop = useCallback(() => {
    phoneTaskStopRef.current = true;
  }, []);

  // ── Consequential-action approval (R2/R3) ───────────────────────────────────
  // The operator classifies each action's risk and refuses to run an R2 (external
  // side effect: send/share/post/call) or R3 (payment, credentials, deletion,
  // security) one without an explicit human decision. Nothing used to supply that
  // decision, so the operator's `: "deny"` default fired every time and those
  // tasks dead-ended. This is the missing half: surface the request, park the
  // task on a promise, resolve it with whatever the user taps.
  const [phoneApproval, setPhoneApproval] = useState(null);
  const phoneApprovalResolveRef = useRef(null);

  // The open request, for the approval ledger (memory/approvals.ts).
  const phoneApprovalRequestRef = useRef(null);

  // `byUser` false: the prompt closed because its task ended, which is no answer.
  const closePhoneApproval = useCallback((decision, byUser) => {
    const resolve = phoneApprovalResolveRef.current;
    const request = phoneApprovalRequestRef.current;
    phoneApprovalResolveRef.current = null;
    phoneApprovalRequestRef.current = null;
    setPhoneApproval(null);
    // Anything that isn't an explicit allow is a denial — including dismissal.
    const answer = decision === "allow" || decision === "allow_task" ? decision : "deny";
    if (resolve && byUser && request) {
      noteApproval({
        kind: request.action,
        contact: request.contact || "",
        app: request.app || "",
        yes: answer !== "deny",
        via: "app",
      });
    }
    if (resolve) resolve(answer);
  }, []);
  const resolvePhoneApproval = useCallback(
    (decision) => closePhoneApproval(decision, true),
    [closePhoneApproval],
  );

  // Edit on a message's card (Decisions.kt): the new words go to the native row first, so
  // the Send that follows sends exactly what the card now shows. Never sends by itself.
  // The open card's hold: editing (true) swaps its wait for EDITING_TIMEOUT_MS, done
  // (false) starts a fresh PROMPT_TIMEOUT_MS. Set by authorizePhoneAction per card.
  const phoneApprovalHoldRef = useRef(null);
  const holdPhoneApproval = useCallback((editing) => phoneApprovalHoldRef.current?.(editing), []);

  const editPhoneApproval = useCallback(async (text) => {
    const request = phoneApprovalRequestRef.current;
    const router = androidPlatform.direct?.decisions;
    if (!request?.decisionId || !router?.edit)
      return { ok: false, summary: "Can't edit this one." };
    const res = await router.edit(request.decisionId, text).catch(() => null);
    if (!res?.ok) return res ?? { ok: false, summary: "Can't edit this one." };
    const words = String(res.decision?.payload?.text ?? text);
    if (phoneApprovalRequestRef.current === request) {
      request.text = words;
      setPhoneApproval((prev) => (prev ? { ...prev, text: words } : prev));
    }
    return res;
  }, []);

  const authorizePhoneAction = useCallback((request) => {
    // A second request while one is already open would orphan the first task on a
    // promise that never settles. Tasks are single-flight, so this is defensive:
    // deny the newcomer rather than lose the pending one.
    if (phoneApprovalResolveRef.current) return Promise.resolve("deny");
    return new Promise((resolve) => {
      const expire = () => {
        if (phoneApprovalResolveRef.current !== settle) return;
        phoneApprovalResolveRef.current = null;
        phoneApprovalRequestRef.current = null;
        phoneApprovalHoldRef.current = null;
        setPhoneApproval(null);
        resolve("unanswered");
      };
      let timer = setTimeout(expire, PROMPT_TIMEOUT_MS);
      // A card with a native decision behind it (Decisions.kt, F4) also closes when its
      // Send / Cancel notification is answered first: polled, never the event bridge (§5).
      const router = androidPlatform.direct?.decisions;
      const watch =
        request.decisionId && router
          ? setInterval(async () => {
              const view = await router.status(request.decisionId).catch(() => null);
              if (!view) return;
              if (view.state === "open") {
                // Edited on the notification: the card shows the words that would go.
                const words = view.payload?.text;
                if (
                  typeof words === "string" &&
                  words !== request.text &&
                  phoneApprovalResolveRef.current === settle
                ) {
                  request.text = words;
                  setPhoneApproval((prev) => (prev ? { ...prev, text: words } : prev));
                }
                return;
              }
              if (phoneApprovalResolveRef.current !== settle) return;
              phoneApprovalResolveRef.current = null;
              phoneApprovalRequestRef.current = null;
              setPhoneApproval(null);
              // Answered on the notification: decisions.ts records it when handed over.
              settle("elsewhere");
            }, DECISION_POLL_MS)
          : null;
      const settle = (decision) => {
        clearTimeout(timer);
        if (watch) clearInterval(watch);
        if (phoneApprovalHoldRef.current === hold) phoneApprovalHoldRef.current = null;
        resolve(decision);
      };
      const hold = (editing) => {
        if (phoneApprovalResolveRef.current !== settle) return;
        clearTimeout(timer);
        timer = setTimeout(expire, editing ? EDITING_TIMEOUT_MS : PROMPT_TIMEOUT_MS);
      };
      phoneApprovalResolveRef.current = settle;
      phoneApprovalRequestRef.current = request;
      phoneApprovalHoldRef.current = hold;
      setPhoneApproval({
        risk: request.risk,
        action: request.action,
        target: request.target,
        reason: request.reason,
        text: request.text,
        // The file a send attaches (name, kind and size), so the card shows what goes.
        ...(request.file ? { file: request.file } : {}),
        // "as before for “Priya”": the remembered pick, so the card says why it chose.
        ...(request.usual ? { usual: request.usual } : {}),
        decisionId: request.decisionId,
        // Words can be changed before the yes only where a native row holds them.
        editable: Boolean(request.decisionId && request.action === "message" && request.text),
      });
    });
  }, []);

  // ── "Which Priya?" (comms.ts) ──────────────────────────────────────────────
  // A name that matches several people is a choice on a card (and on a notification with a
  // button per person, Decisions.kt). Picking sends nothing: the send still has its own
  // card. Same deadline as an approval; no answer is "unanswered", never a guess.
  const [phoneChoice, setPhoneChoice] = useState(null);
  const phoneChoiceResolveRef = useRef(null);

  const resolvePhoneChoice = useCallback((answer) => {
    const resolve = phoneChoiceResolveRef.current;
    phoneChoiceResolveRef.current = null;
    setPhoneChoice(null);
    if (resolve) resolve(Number.isInteger(answer) ? { pick: answer } : "cancel");
  }, []);

  const askPhoneChoice = useCallback((request) => {
    // One question at a time; a second can't be shown, so it isn't answered either.
    if (phoneChoiceResolveRef.current || phoneApprovalResolveRef.current)
      return Promise.resolve("unanswered");
    return new Promise((resolve) => {
      const close = (answer) => {
        if (phoneChoiceResolveRef.current !== settle) return;
        phoneChoiceResolveRef.current = null;
        setPhoneChoice(null);
        settle(answer);
      };
      const timer = setTimeout(() => close("unanswered"), PROMPT_TIMEOUT_MS);
      const router = androidPlatform.direct?.decisions;
      const watch =
        request.decisionId && router
          ? setInterval(async () => {
              const view = await router.status(request.decisionId).catch(() => null);
              if (view && view.state !== "open") close("elsewhere");
            }, DECISION_POLL_MS)
          : null;
      const settle = (answer) => {
        clearTimeout(timer);
        if (watch) clearInterval(watch);
        resolve(answer);
      };
      phoneChoiceResolveRef.current = settle;
      setPhoneChoice({
        question: request.question,
        options: request.options,
        detail: request.detail,
      });
    });
  }, []);

  // Sends approved later on their notification ran natively; take them when JARVIS is
  // looked at again (polled on visibility, §5). Focus too: the window that answers a
  // notification is see-through, and the page never hides under it.
  useEffect(() => {
    if (!inTauri()) return undefined;
    const look = () => {
      if (document.visibilityState === "visible") void collectDecisions().catch(() => {});
    };
    look();
    document.addEventListener("visibilitychange", look);
    window.addEventListener("focus", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("focus", look);
    };
  }, []);

  const onAgentEvent = useCallback((ev) => {
    if (ev.event === "agent_message") {
      // Specialist work is grouped by its request-owned tool activity observer.
      return;
    }
    if (ev.event === "agent_task" && (ev.data?.kind === "phone" || ev.data?.kind === "tv")) {
      phoneTaskStopRef.current = false;
    }
    setAgentTasks((prev) => reduceTaskCenterAgentEvent(prev, ev));
  }, []);

  const phoneTaskActive = agentTasks.some(
    (task) => task.kind === "phone" && ACTIVE_TASK_STATES.has(task.status),
  );

  // A task that ends while an approval prompt is still open (STOP, timeout, crash)
  // must not leave the sheet stranded on screen with nothing listening behind it.
  useEffect(() => {
    if (!phoneTaskActive && phoneApprovalResolveRef.current) closePhoneApproval("deny", false);
  }, [phoneTaskActive, closePhoneApproval]);
  const taskCenterActive = [...agentTasks, ...visibleWorkflowTasks].some((task) =>
    ACTIVE_TASK_STATES.has(task.status),
  );

  // Intercept the native journal boundary inside the hook so the control panel
  // learns the opaque Room id even though the operator's legacy activity id is
  // intentionally separate. All calls still delegate to the same native plugin.
  const journaledPhone = useMemo(() => {
    const native = androidPlatform.phone;
    return {
      ...native,
      beginTask: native.beginTask
        ? async (spec) => {
            const result = await native.beginTask(spec);
            const resolvedTaskId = String(result?.data?.taskId || spec?.taskId || "");
            const durableSpec = { ...spec, taskId: resolvedTaskId };
            rememberNativeTaskId(resolvedTaskId);
            setAgentTasks((prev) => bindNativeTask(prev, durableSpec));
            const nativeState = String(result?.data?.state || "");
            if (result?.ok && ["succeeded", "failed", "cancelled"].includes(nativeState)) {
              setAgentTasks((prev) =>
                reduceNativeStatus(prev, {
                  ok: true,
                  ...result.data,
                  taskId: resolvedTaskId,
                  state: nativeState,
                }),
              );
            }
            if (!result?.ok && resolvedTaskId) {
              setAgentTasks((prev) =>
                reduceNativeStatus(prev, {
                  ok: true,
                  taskId: resolvedTaskId,
                  state: "failed",
                  result: result?.summary || "The native task journal rejected this task.",
                }),
              );
            }
            return result;
          }
        : undefined,
      checkpointTask: native.checkpointTask
        ? async (checkpoint) => {
            const result = await native.checkpointTask(checkpoint);
            if (result?.ok) {
              setAgentTasks((prev) => reduceNativeCheckpoint(prev, checkpoint));
            }
            return result;
          }
        : undefined,
      finishTask: native.finishTask
        ? async (taskId, state, resultText, verificationReceipt = "") => {
            const result = await native.finishTask(taskId, state, resultText, verificationReceipt);
            if (result?.ok) {
              setAgentTasks((prev) =>
                reduceNativeStatus(prev, {
                  ok: true,
                  taskId,
                  state,
                  result: resultText,
                  verified: state === "succeeded",
                  verificationReceipt: state === "succeeded" ? verificationReceipt : "",
                }),
              );
            }
            return result;
          }
        : undefined,
      cancelTask: native.cancelTask
        ? async (taskId) => {
            setAgentTasks((prev) => markTaskStopping(prev, taskId));
            const result = await native.cancelTask(taskId);
            if (result?.ok) {
              setAgentTasks((prev) =>
                reduceNativeStatus(prev, {
                  ok: true,
                  taskId,
                  state: "cancelled",
                  cancelRequested: true,
                  result: result.summary,
                }),
              );
            }
            return result;
          }
        : undefined,
    };
  }, []);

  const taskPlatform = useMemo(
    () => ({ ...androidPlatform, phone: journaledPhone }),
    [journaledPhone],
  );

  // Keep a current snapshot for STOP callbacks and the native-status poll without
  // rebuilding either callback for every streamed step/screenshot.
  const agentTasksRef = useRef(agentTasks);
  useEffect(() => {
    agentTasksRef.current = agentTasks;
  }, [agentTasks]);

  const reconcileNativeTasks = useCallback(async (recovered = false) => {
    if (!inTauri()) return;
    const ids = recovered
      ? loadKnownNativeTaskIds()
      : agentTasksRef.current
          .filter(
            (task) =>
              task.nativeTaskId &&
              (ACTIVE_TASK_STATES.has(task.status) || task.status === "recovering"),
          )
          .map((task) => task.nativeTaskId);
    const uniqueIds = [...new Set(ids)];
    if (!uniqueIds.length) return;
    const statuses = await Promise.all(
      uniqueIds.map(async (taskId) => {
        try {
          return await invoke("plugin:phone|task_status", { taskId });
        } catch {
          return null;
        }
      }),
    );
    // A remembered id with no native row: nothing to recover, so it goes.
    const gone = uniqueIds.filter((_, i) => statuses[i]?.error === "not_found");
    forgetNativeTaskIds(gone);
    setAgentTasks((prev) =>
      statuses
        .reduce(
          (tasks, taskStatus) =>
            taskStatus ? reduceNativeStatus(tasks, taskStatus, { recovered }) : tasks,
          prev,
        )
        .filter((task) => !(task.recovered && gone.includes(task.nativeTaskId))),
    );
  }, []);

  // Activity/WebView recreation cannot be a state reset. Reconcile every retained
  // opaque id once, then poll only non-terminal tasks while this UI is mounted.
  useEffect(() => {
    let disposed = false;
    void reconcileNativeTasks(true);
    const timer = setInterval(() => {
      if (!disposed) void reconcileNativeTasks(false);
    }, 2500);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [reconcileNativeTasks]);

  const clearAgentTasks = useCallback(() => {
    setAgentTasks((prev) => prev.filter((task) => !TERMINAL_TASK_STATES.has(task.status)));
    setDismissedWorkflows(
      (prev) =>
        new Set([
          ...prev,
          ...workflowTasks
            .filter((task) => TERMINAL_TASK_STATES.has(task.status))
            .map((task) => task.id),
        ]),
    );
  }, [workflowTasks]);

  return {
    agentTasks,
    setAgentTasks,
    agentTasksRef,
    visibleWorkflowTasks,
    clearAgentTasks,
    phoneTaskStopRef,
    requestPhoneStop,
    phoneApproval,
    resolvePhoneApproval,
    editPhoneApproval,
    holdPhoneApproval,
    phoneChoice,
    askPhoneChoice,
    resolvePhoneChoice,
    authorizePhoneAction,
    onAgentEvent,
    phoneTaskActive,
    taskCenterActive,
    journaledPhone,
    taskPlatform,
  };
}

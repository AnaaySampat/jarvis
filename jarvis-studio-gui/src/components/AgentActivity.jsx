import { useState } from "react";
import StateMessage from "./StateMessage";
import ModalPanel from "./ModalPanel";
import SaveCase from "./SaveCase";
import WhatWorks from "./WhatWorks";
import { stepIcon } from "../hooks/agentActivity";
import { ACTIVE_TASK_STATES, TERMINAL_TASK_STATES } from "../hooks/taskCenter";
import { taskDisplayState, TASK_LABELS } from "../hooks/workflowTasks";
import { toolPerformance } from "../brain/toolMetrics";

const STATUS = {
  accepted: { label: "accepted", cls: "activity-pill--run" },
  queued: { label: "queued", cls: "activity-pill--run" },
  recovering: { label: "recovering…", cls: "activity-pill--run" },
  planning: { label: "planning…", cls: "activity-pill--run" },
  policy_check: { label: "safety check…", cls: "activity-pill--run" },
  executing: { label: "working…", cls: "activity-pill--run" },
  verifying: { label: "checking…", cls: "activity-pill--run" },
  waiting_for_unlock: { label: "waiting for unlock", cls: "activity-pill--wait" },
  waiting_for_approval: { label: "approval needed", cls: "activity-pill--wait" },
  suspended: { label: "suspended safely", cls: "activity-pill--wait" },
  cancelling: { label: "stopping…", cls: "activity-pill--fail" },
  cancelled: { label: "cancelled", cls: "activity-pill--fail" },
  succeeded: { label: "verified ✓", cls: "activity-pill--ok" },
  running: { label: "running…", cls: "activity-pill--run" },
  done: { label: "done ✓", cls: "activity-pill--ok" },
  failed: { label: "failed ✕", cls: "activity-pill--fail" },
  stopped: { label: "stopped", cls: "activity-pill--fail" },
};

function taskIcon(task) {
  if (task.kind === "workflow") return "WF";
  if (task.kind === "phone" || task.source === "phone") return "PH";
  if (task.kind === "browser") return "WEB";
  return "PC";
}

function printable(value) {
  if (typeof value === "string") return value;
  try {
    const text = JSON.stringify(value);
    return text.length > 600 ? `${text.slice(0, 600)}…` : text;
  } catch {
    return String(value || "");
  }
}

function planLines(plan) {
  if (!Array.isArray(plan)) return [];
  return plan.map((step, index) => {
    if (typeof step === "string") return step;
    if (!step || typeof step !== "object") return `Step ${index + 1}`;
    return step.description || step.action || step.type || step.step_id || `Step ${index + 1}`;
  });
}

function approvalExpiry(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

function updatedTime(value) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? date : null;
}

export default function AgentActivity({
  tasks,
  timings = [],
  onClose,
  onClear,
  onStopTask,
  onStopAll,
  onReview,
  onCheckWorkflow,
  onResumeWorkflow,
}) {
  const [zoom, setZoom] = useState(null);
  const [reports, setReports] = useState({});
  const [busy, setBusy] = useState(null);
  const performance = toolPerformance(tasks || []);
  const recoveryAction = async (task, resume = false) => {
    if (busy) return;
    setBusy(task.id);
    try {
      if (resume) {
        const reply = await onResumeWorkflow(task, reports[task.id].token);
        setReports((prev) => ({ ...prev, [task.id]: { reason: reply } }));
      } else {
        const report = await onCheckWorkflow(task);
        setReports((prev) => ({ ...prev, [task.id]: report }));
      }
    } catch (error) {
      setReports((prev) => ({ ...prev, [task.id]: { reason: error?.message || String(error) } }));
    } finally {
      setBusy(null);
    }
  };
  const ordered = [...(tasks || [])].sort(
    (a, b) =>
      (updatedTime(b.updatedAt)?.getTime() || 0) - (updatedTime(a.updatedAt)?.getTime() || 0),
  );
  const hasActive = ordered.some((task) => ACTIVE_TASK_STATES.has(task.status));

  return (
    <ModalPanel
      title="Tasks"
      onClose={onClose}
      className="activity-panel"
      actions={
        <div className="activity-hdr-actions">
          {hasActive && onStopAll && (
            <button className="activity-stop-all" onClick={onStopAll}>
              STOP ALL
            </button>
          )}
          {ordered.length > 0 && (
            <button className="activity-clear" onClick={onClear}>
              Clear finished
            </button>
          )}
        </div>
      }
    >
      <>
        {(performance.tasks > 0 || timings.length > 0) && (
          <details className="activity-notice">
            <summary>
              Tool performance · {performance.verified}/{performance.tasks} tasks verified
            </summary>
            {timings.length > 0 && <p>Recent requests, newest first:</p>}
            {[...timings].reverse().map((line, i) => (
              <p key={i}>{line}</p>
            ))}
            <p>
              Choosing: {performance.choosing_ms} ms · Executing: {performance.executing_ms} ms ·
              Verifying: {performance.verifying_ms} ms
            </p>
            <p>
              {performance.invalid}/{performance.proposed} proposed calls invalid ·{" "}
              {performance.duplicates} duplicate actions prevented
            </p>
            <p>
              {performance.requests} model requests · {performance.fallbacks} fallback replies ·{" "}
              {performance.hedges} hedges
            </p>
            <p>
              Measured tasks in this list. Execution time sums tool durations, including overlapping
              reads. Tool-selection accuracy requires labelled evaluations.
            </p>
          </details>
        )}
        <WhatWorks />
        {ordered.length === 0 ? (
          <StateMessage variant="empty" icon="inbox" title="No tasks yet">
            Conversations, PC and phone work appear here with live progress, recovery details and
            the evidence it verified against.
          </StateMessage>
        ) : (
          <div className="activity-list">
            {ordered.map((task) => {
              const status = STATUS[task.status] || STATUS.running;
              const displayState = taskDisplayState(task);
              const updated = updatedTime(task.updatedAt);
              const plan = planLines(task.plan);
              const canStop =
                ACTIVE_TASK_STATES.has(task.status) ||
                (task.source !== "workflow" && !TERMINAL_TASK_STATES.has(task.status));
              return (
                <article key={task.id} className="activity-task">
                  <div className="activity-task-hd">
                    <span className="activity-task-ico">{taskIcon(task)}</span>
                    <span className="activity-task-goal">{task.goal || "Task"}</span>
                    <span className={`activity-pill ${status.cls}`}>
                      {TASK_LABELS[displayState]}
                    </span>
                    {canStop && onStopTask && (
                      <button
                        className="activity-task-stop"
                        onClick={() => onStopTask(task.id)}
                        aria-label={`Stop ${task.goal || "task"}`}
                      >
                        Stop
                      </button>
                    )}
                  </div>

                  <div className="activity-meta">
                    <span>
                      {task.deviceLabel ||
                        (task.source === "phone" || task.kind === "phone"
                          ? "On this phone"
                          : "Windows host")}
                    </span>
                    {updated && (
                      <time dateTime={updated.toISOString()}>
                        Updated {updated.toLocaleString()}
                      </time>
                    )}
                    {Number.isFinite(Number(task.currentStep)) && Number(task.currentStep) > 0 && (
                      <span>
                        Step {task.currentStep}
                        {plan.length ? ` of ${plan.length}` : ""}
                      </span>
                    )}
                    {task.risk && <span>{task.risk}</span>}
                  </div>

                  {task.recoveryInfo && (
                    <div className="activity-notice activity-notice--recovery">
                      Recovery: {task.recoveryInfo}
                    </div>
                  )}
                  {task.retryInfo && <div className="activity-notice">Retry: {task.retryInfo}</div>}
                  {task.completed?.length > 0 && (
                    <div className="activity-notice">
                      <strong>Completed</strong>
                      <ul>
                        {task.completed.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {task.uncertain?.length > 0 && (
                    <div className="activity-notice">
                      <strong>Uncertain</strong>
                      <ul>
                        {task.uncertain.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {task.remaining?.length > 0 && (
                    <div className="activity-notice">
                      <strong>Remaining</strong>
                      <ul>
                        {task.remaining.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {task.canCheck && onCheckWorkflow && (
                    <button
                      className="activity-clear"
                      disabled={!!busy}
                      onClick={() => recoveryAction(task)}
                    >
                      {busy === task.id ? "Checking…" : "Check outcomes"}
                    </button>
                  )}
                  {task.canCheck && reports[task.id]?.canResume && onResumeWorkflow && (
                    <button
                      className="activity-clear"
                      disabled={!!busy}
                      onClick={() => recoveryAction(task, true)}
                    >
                      Continue remaining work
                    </button>
                  )}
                  {reports[task.id] && (
                    <div className="activity-notice" role="status">
                      {reports[task.id].reason}
                    </div>
                  )}
                  {["needs_you", "partial"].includes(displayState) && onReview && (
                    <button className="activity-clear" onClick={() => onReview(task)}>
                      Review saved work
                    </button>
                  )}
                  {["failed", "partial"].includes(displayState) && (
                    <SaveCase id={task.workflowId} />
                  )}
                  {task.waitingReason && (
                    <div className="activity-notice activity-notice--waiting">
                      Waiting: {task.waitingReason}
                    </div>
                  )}

                  {task.approval && (
                    <div className="activity-approval" role="status">
                      <div className="activity-approval-title">
                        {task.approval.risk || "R2"} approval required
                      </div>
                      {task.approval.action && <div>Action: {task.approval.action}</div>}
                      {task.approval.target && <div>Target: {task.approval.target}</div>}
                      {task.approval.consequence && (
                        <div>Consequence: {task.approval.consequence}</div>
                      )}
                      {task.approval.expiresAt && (
                        <div>Expires: {approvalExpiry(task.approval.expiresAt)}</div>
                      )}
                      <div className="activity-approval-note">
                        Display only — approve this exact action on the trusted host.
                      </div>
                    </div>
                  )}

                  {/* A phone task's plan from the model (agent_plan). Its progress isn't
                      tracked against it, so no step is marked done. */}
                  {!plan.length && task.outline?.length > 0 && (
                    <div className="activity-notice">
                      <strong>Plan</strong>
                      <ol aria-label="Plan">
                        {task.outline.map((line, i) => (
                          <li key={`${i}:${line}`}>{line}</li>
                        ))}
                      </ol>
                    </div>
                  )}
                  {plan.length > 0 && (
                    <ol className="activity-plan" aria-label="Current plan">
                      {plan.map((line, index) => (
                        <li
                          key={`${index}:${line}`}
                          className={
                            index < Number(task.currentStep || 0) ? "activity-plan--done" : ""
                          }
                        >
                          {line}
                        </li>
                      ))}
                    </ol>
                  )}

                  {task.summary && task.status !== "running" && (
                    <div className="activity-summary">{task.summary}</div>
                  )}
                  {/* The receipt is a 64-hex digest: proof, but noise to read. Say what
                      it means and keep it one tap away. Only the phone's `verified` flag
                      (receipt-checked in taskCenter) earns the plain claim. */}
                  {task.proof && (
                    <div className="activity-proof">
                      <span>
                        {task.verified ? "Verified against the screen" : "Verification evidence"}
                      </span>
                      <details className="activity-proof-details">
                        <summary>Details</summary>
                        <code>{printable(task.proof)}</code>
                      </details>
                    </div>
                  )}

                  <div className="activity-timeline">
                    {(task.items || []).map((item, index) =>
                      item.kind === "shot" ? (
                        <img
                          key={item.receiptKey || index}
                          className="activity-shot"
                          src={item.image}
                          alt="Task evidence screenshot"
                          loading="lazy"
                          onClick={() => setZoom(item.image)}
                        />
                      ) : (
                        <div
                          key={item.receiptKey || index}
                          className={`activity-step${item.ok === false ? " activity-step--fail" : ""}`}
                        >
                          <span className="activity-step-ico">{stepIcon(item)}</span>
                          <span className="activity-step-txt">{item.line}</span>
                        </div>
                      ),
                    )}
                    {ACTIVE_TASK_STATES.has(task.status) && (
                      <div className="activity-step activity-step--live">
                        <span className="activity-step-ico">⏳</span>
                        <span className="activity-step-txt">
                          {task.status === "verifying"
                            ? "Checking the result…"
                            : task.status === "cancelling"
                              ? "Stopping…"
                              : "Working…"}
                        </span>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        <div className="activity-foot">
          A task is marked done only after JARVIS has checked the result. Closing this screen
          doesn&apos;t stop anything; use Stop for that.
        </div>

        {zoom && (
          <div
            className="activity-lightbox"
            onClick={(event) => {
              event.stopPropagation();
              setZoom(null);
            }}
          >
            <img src={zoom} alt="Task evidence" onClick={(event) => event.stopPropagation()} />
            <button
              className="activity-lightbox-x"
              onClick={(event) => {
                event.stopPropagation();
                setZoom(null);
              }}
              aria-label="Close evidence preview"
            >
              ✕
            </button>
          </div>
        )}
      </>
    </ModalPanel>
  );
}
